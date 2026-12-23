/**
 * Anahtar rotasyonunun **yürütme** katmanı (g-kms).
 *
 * Neden ayrı modül: plan/karar mantığı `src/lib/keyRotation.ts` içinde saf
 * tutuluyor; burası ise veritabanına ve depoya dokunan ince kabuk. Aynı yol üç
 * yerden çağrılır ve üçü de **aynı** davranışı gösterir:
 *   1. Yönetim paneli (`POST /api/admin/keyring` → action "rotate")
 *   2. Zamanlanmış uç (`POST /api/admin/keyring/rotate-sweep`, CRON_SECRET)
 *   3. Cron betiği (`scripts/key-rotate.mjs --direct`)
 *
 * Kapsam `encryptText`/`encryptBuffer` ile yazılan **her şeydir**: aşağıdaki
 * sütunlar, ayarlardaki sırlar (JSON içindekiler dahil), DICOM dosyaları ve
 * görüntü paylaşımları. Kapsamda olmayan bir alan, eski anahtar atılınca kalıcı
 * olarak okunamaz hâle gelir; `tests/key-rotation-run.test.ts` yeni bir şifreleme
 * çağrısı eklendiğinde bu listenin gözden geçirilmesini zorlar.
 *
 * GÜVENLİK KURALLARI (test edilir):
 *  - Çözülemeyen tek bir kayıt varsa rotasyon **DURUR** (anahtar kaybı sinyali);
 *    yarım kalan rotasyon veri kaybına yol açmaz çünkü eski anahtar halkadadır.
 *  - Satır yalnız okunduğu hâliyle duruyorsa yazılır: rotasyon sürerken kaydedilen
 *    bir değişikliğin üstüne eski içerik yazılmaz.
 *  - Denetim arşivleri imzalı delildir, yeniden şifrelenmez; eski anahtarla
 *    yazılmış arşiv varken "eski anahtar atılabilir" denmez.
 *  - Her çalıştırma denetim kaydına düşer (`security.key_rotate` /
 *    `security.rotation_blocked` / `security.key_rotate_auto`).
 */
import { and, asc, count, eq, gt, isNull, sql } from "drizzle-orm";
import type { PgColumn, PgTable } from "drizzle-orm/pg-core";
import { db } from "@/db";
import {
  appSettings, batchImportQueue, cstoreQueue, doseRecords, hisResults, pushSubscriptions,
  reports, shareLinks, storedFiles, stowQueue, studies, studyState, users,
} from "@/db/schema";
import { retentionConfig } from "@/lib/auditArchivePlan";
import { shareImageKey } from "@/lib/shareImage";
import { withTenantScope } from "./tenantContext";
import { systemTenantScope } from "@/lib/tenant";
import {
  decryptBuffer, decryptText, encryptBuffer, encryptText, encryptionKeyId, getKeyring,
  isBufferOnCurrentKey, isEncrypted, UNREADABLE_TEXT,
} from "./crypto";
import { getSetting, setSetting } from "./settings";
import { fileStorage } from "./storage";
import {
  describeRotation, planRotation, rotationProgress, validateKey, verifyRoundtrip,
  type RotationPlan, type RotationRow, type RotationTarget,
} from "@/lib/keyRotation";

interface EncryptedColumn {
  target: RotationTarget;
  /** Drizzle alan adı (güncelleme bu adla yazılır). */
  field: string;
  table: PgTable;
  id: PgColumn;
  column: PgColumn;
}

/** Satır düzeyinde şifreli metin sütunları (tek kaynak; plan ve yazma aynı listeyi kullanır). */
const COLUMNS: readonly EncryptedColumn[] = [
  { target: "studies", field: "patientName", table: studies, id: studies.id, column: studies.patientName },
  { target: "studies", field: "patientId", table: studies, id: studies.id, column: studies.patientId },
  { target: "reports", field: "clinicalInfo", table: reports, id: reports.id, column: reports.clinicalInfo },
  { target: "reports", field: "keyImageDataUrl", table: reports, id: reports.id, column: reports.keyImageDataUrl },
  { target: "study_state", field: "keyImages", table: studyState, id: studyState.id, column: studyState.keyImages },
  { target: "users", field: "emailCipher", table: users, id: users.id, column: users.emailCipher },
  { target: "dose_records", field: "patientId", table: doseRecords, id: doseRecords.id, column: doseRecords.patientId },
  { target: "his_results", field: "textCipher", table: hisResults, id: hisResults.id, column: hisResults.textCipher },
  { target: "push_subscriptions", field: "endpointEnc", table: pushSubscriptions, id: pushSubscriptions.id, column: pushSubscriptions.endpointEnc },
  { target: "push_subscriptions", field: "p256dhEnc", table: pushSubscriptions, id: pushSubscriptions.id, column: pushSubscriptions.p256dhEnc },
  { target: "push_subscriptions", field: "authEnc", table: pushSubscriptions, id: pushSubscriptions.id, column: pushSubscriptions.authEnc },
  { target: "stow_queue", field: "payloadCipher", table: stowQueue, id: stowQueue.id, column: stowQueue.payloadCipher },
  { target: "cstore_queue", field: "payloadCipher", table: cstoreQueue, id: cstoreQueue.id, column: cstoreQueue.payloadCipher },
  { target: "batch_import_queue", field: "payloadCipher", table: batchImportQueue, id: batchImportQueue.id, column: batchImportQueue.payloadCipher },
];

/** Rotasyonun kapsadığı alanlar (panel ve cron yanıtı gösterir). */
export const ROTATION_FIELDS: readonly { target: RotationTarget; field: string }[] = [
  ...COLUMNS.map(({ target, field }) => ({ target, field })),
  { target: "settings", field: "value" },
  { target: "files", field: "dicom" },
  { target: "files", field: "share-image" },
];

/** Yönetim panelinde gösterilen kapsam özeti. */
export function rotationScope(): string[] {
  return ROTATION_FIELDS.map((f) => `${f.target}.${f.field}`);
}

/** Ayar değeri düz metin, tek şifreli metin ya da içinde şifreli alanlar olan JSON olabilir. */
const CIPHER_RE = /enc:v2:[0-9a-f]{8}:[A-Za-z0-9+/]+=*|enc:v1:[A-Za-z0-9+/]+=*/g;

/**
 * Şifreli alanları **sınıflandırmak** için okur. Sütunların yalnız anahtar kimliğini
 * taşıyan ilk 16 karakteri gelir: görüntü ve kuyruk yükleri belleğe alınmaz. Şifresiz
 * ayarlar sır değildir, plana girmez.
 */
export async function collectRotationRows(): Promise<RotationRow[]> {
  // Sistem işi: **tüm kurumların** şifreli alanları döndürülür. Kapsam
  // bildirilmezse RLS altında yalnız görünür satırlar taranır ve rotasyon
  // sessizce eksik kalırdı (ölçüldü).
  return withTenantScope(systemTenantScope(), async () => {
    const rows: RotationRow[] = [];
    for (const c of COLUMNS) {
      const heads = await db
        .select({ id: sql<number>`${c.id}`, head: sql<string>`left(${c.column}, 16)` })
        .from(c.table)
        .where(sql`${c.column} <> ''`);
      for (const h of heads) rows.push({ target: c.target, id: Number(h.id), field: c.field, value: h.head });
    }
    const current = getKeyring().current;
    for (const a of await db.select({ key: appSettings.key, value: appSettings.value }).from(appSettings)) {
      const found = a.value.match(CIPHER_RE);
      if (!found) continue;
      // Bir ayarda birden çok sır olabilir: eski anahtarda kalan biri satırı bekletir.
      rows.push({ target: "settings", id: 0, field: a.key, value: found.find((x) => encryptionKeyId(x) !== current) ?? found[0]! });
    }
    return rows;
  });
}

function planFrom(rows: RotationRow[]): RotationPlan {
  const ring = getKeyring();
  return planRotation(rows, {
    currentKid: ring.current, isEncrypted, keyIdOf: encryptionKeyId, ringKids: new Set(ring.keys.keys()),
  });
}

// ───────────────────────── Dosyalar ─────────────────────────

/**
 * Dosya biçimi anahtar kimliği taşımaz; hangi anahtarla yazıldığı ancak okunup
 * denenerek anlaşılır. İmleç, denetlenen son satırı aktif anahtarla birlikte tutar:
 * tarama kaldığı yerden sürer ve anahtar değişince baştan başlar.
 */
interface FileCursor {
  kid: string;
  file: number;
  share: number;
}
const CURSOR_KEY = "keyRotation.files";
/** Bir çağrıda dosyalara ayrılan en uzun süre (büyük arşivde istek zaman aşımına düşmesin). */
const FILE_BUDGET_MS = 20_000;

async function readCursor(kid: string): Promise<FileCursor> {
  try {
    const c = JSON.parse(await getSetting(CURSOR_KEY, "")) as Partial<FileCursor>;
    if (c.kid === kid) return { kid, file: Number(c.file) || 0, share: Number(c.share) || 0 };
  } catch {
    /* ilk koşu ya da bozuk kayıt: baştan taranır */
  }
  return { kid, file: 0, share: 0 };
}

const liveShares = (after: number) =>
  and(gt(shareLinks.id, after), eq(shareLinks.kind, "image"), isNull(shareLinks.revokedAt), gt(shareLinks.expiresAt, new Date()));

/** Denetlenmeyi bekleyen dosya sayısı. Halkada tek anahtar varsa taşınacak dosya yoktur. */
async function filesRemaining(cursor: FileCursor): Promise<number> {
  if (getKeyring().keys.size < 2) return 0;
  const files = await db.select({ n: count() }).from(storedFiles).where(gt(storedFiles.id, cursor.file));
  const shares = await db.select({ n: count() }).from(shareLinks).where(liveShares(cursor.share));
  return (files[0]?.n ?? 0) + (shares[0]?.n ?? 0);
}

type FileOutcome = { written: number; checked: number; unreadable: { target: string; id: number; field: string } | null };

/** Dosyaları süre bütçesi içinde sırayla denetler; eski anahtarla yazılmış olanı yeniden şifreler. */
async function rotateFiles(cursor: FileCursor, limit: number): Promise<FileOutcome> {
  const out: FileOutcome = { written: 0, checked: 0, unreadable: null };
  if (getKeyring().keys.size < 2) return out;
  const store = fileStorage();
  const deadline = Date.now() + FILE_BUDGET_MS;

  const step = async (kind: "file" | "share", id: number, key: string): Promise<boolean> => {
    const raw = await store.get(key);
    // Kayıtlı ama depoda olmayan nesne: taşınacak içerik yok (eksik dosyayı yedek denetimi raporlar).
    if (raw && !isBufferOnCurrentKey(raw)) {
      let plain: Buffer;
      try {
        plain = decryptBuffer(raw);
      } catch {
        out.unreadable = { target: "files", id, field: key };
        return false;
      }
      await store.put(key, encryptBuffer(plain));
      out.written++;
    }
    out.checked++;
    cursor[kind] = id;
    return out.checked < limit && Date.now() < deadline;
  };

  try {
    const files = await db.select({ id: storedFiles.id, path: storedFiles.path }).from(storedFiles)
      .where(gt(storedFiles.id, cursor.file)).orderBy(asc(storedFiles.id)).limit(limit);
    for (const f of files) if (!(await step("file", f.id, f.path))) return out;
    const shares = await db.select({ id: shareLinks.id, token: shareLinks.token }).from(shareLinks)
      .where(liveShares(cursor.share)).orderBy(asc(shareLinks.id)).limit(limit);
    for (const s of shares) if (!(await step("share", s.id, shareImageKey(s.token)))) return out;
    return out;
  } finally {
    if (out.checked) await setSetting(CURSOR_KEY, JSON.stringify(cursor));
  }
}

/** Aktif anahtarla açılamayan denetim arşivi sayısı; bunlar için eski anahtar halkada kalmalıdır. */
async function archivesOnOldKeys(): Promise<number> {
  if (getKeyring().keys.size < 2) return 0;
  const store = fileStorage();
  let n = 0;
  for (const o of await store.list(`${retentionConfig().dir}/`)) {
    if (!o.key.endsWith(".enc")) continue;
    const raw = await store.get(o.key);
    if (raw && !isBufferOnCurrentKey(raw)) n++;
  }
  return n;
}

// ───────────────────────── Durum ve yürütme ─────────────────────────

export interface RotationStatus {
  summary: string;
  /** Yeniden şifrelenecek kayıt + denetlenmeyi bekleyen dosya. */
  pending: number;
  current: number;
  plaintext: number;
  unreadable: number;
  /** Denetlenmeyi bekleyen dosya sayısı (DICOM + görüntü paylaşımı). */
  files: number;
}

/** Yönetim panelinin gösterdiği durum (hiçbir şey yazmaz). */
export async function rotationStatus(): Promise<RotationStatus> {
  return withTenantScope(systemTenantScope(), async () => {
    const plan = planFrom(await collectRotationRows());
    const files = await filesRemaining(await readCursor(getKeyring().current));
    return {
      summary: describeRotation(plan) + (files ? ` / ${files} dosya denetlenecek` : ""),
      pending: plan.pending.length + files,
      current: plan.current,
      plaintext: plan.plaintext.length,
      unreadable: plan.unreadable.length,
      files,
    };
  });
}

/** Eski anahtar neden atılamaz? Boş dizi = atılabilir. */
export async function dropOldKeyBlockers(): Promise<string[]> {
  return withTenantScope(systemTenantScope(), async () => {
    const st = await rotationStatus();
    const out: string[] = [];
    if (st.unreadable) out.push(`${st.unreadable} kayıt çözülemiyor`);
    if (st.pending - st.files) out.push(`${st.pending - st.files} kayıt hâlâ eski anahtarda`);
    if (st.files) out.push(`${st.files} dosya henüz denetlenmedi`);
    if (out.length === 0) {
      const archives = await archivesOnOldKeys();
      if (archives) out.push(archiveNote(archives));
    }
    return out;
  });
}

const archiveNote = (n: number) =>
  `${n} denetim arşivi eski anahtarla şifreli; imzalı delil oldukları için yeniden şifrelenmezler ve saklandıkları sürece eski anahtar halkada kalmalı`;

export interface RotationRunResult {
  ok: boolean;
  /** Rotasyon durdurulduysa nedeni (çözülemeyen kayıt vb.). */
  blocked: { reason: string; unreadable: { target: string; id: number; field: string }[] } | null;
  written: number;
  pending: number;
  remaining: number;
  percent: number;
  summary: string;
  /** Rotasyon bittiyse eski anahtarın atılabileceği bilgisi. */
  safeToDropOldKeys: boolean;
  note: string;
  newKey?: { kid: string; valid: boolean };
}

/**
 * Rotasyonu **bir grup** için yürütür. `limit` kadar kayıt yeniden şifrelenir;
 * çağıran dilerse kalan bitene kadar tekrar çağırır (zamanlanmış uç tamamlar).
 */
export async function runKeyRotation(opts: { limit?: number } = {}): Promise<RotationRunResult> {
  // Okuma **ve** yazma sistem kapsamında: RLS altında kapsamsız UPDATE 0 satır
  // eşler ve rotasyon "yazdım" sanıp sessizce eksik kalırdı.
  return withTenantScope(systemTenantScope(), () => runKeyRotationInner(opts));
}

async function runKeyRotationInner(opts: { limit?: number }): Promise<RotationRunResult> {
  const limit = Math.max(1, Math.min(500, opts.limit ?? 200));
  const kid = getKeyring().current;
  const plan = planFrom(await collectRotationRows());
  const cursor = await readCursor(kid);
  const filesBefore = await filesRemaining(cursor);
  const pending = plan.pending.length + filesBefore;

  const stop = (unreadable: { target: string; id: number; field: string }[], total: number, written: number): RotationRunResult => ({
    ok: false,
    blocked: {
      reason: `${total} kayıt çözülemiyor; anahtar halkası eksik olabilir. Rotasyon veri kaybı riski nedeniyle DURDURULDU.`,
      unreadable: unreadable.slice(0, 20),
    },
    written, pending, remaining: Math.max(0, pending - written), percent: pending ? Math.round((written / pending) * 100) : 0,
    summary: describeRotation(plan), safeToDropOldKeys: false,
    note: "Çözülemeyen kaydı düzeltmeden devam etmeyin: hangi anahtarın eksik olduğunu belirleyin.",
  });
  if (plan.unreadable.length > 0) {
    return stop(plan.unreadable.map((u) => ({ target: u.row.target, id: u.row.id, field: u.row.field })), plan.unreadable.length, 0);
  }

  // Önce grubun tamamı çözülür: bozuk bir satır varsa grup yazılmadan durulur.
  const work: { row: RotationRow; old: string; next: string }[] = [];
  const broken: RotationRow[] = [];
  for (const row of plan.pending.slice(0, limit)) {
    const old = await readValue(row);
    if (old === null) continue; // satır bu arada silindi
    const next = old.replace(CIPHER_RE, (x) => {
      if (encryptionKeyId(x) === kid) return x;
      const plain = decryptText(x);
      if (plain === UNREADABLE_TEXT) { broken.push(row); return x; }
      return encryptText(plain);
    });
    work.push({ row, old, next });
  }
  if (broken.length) return stop(broken, broken.length, 0);

  let written = 0;
  for (const w of work) {
    await writeValue(w.row, w.old, w.next);
    written++;
  }
  // Silinen satır da bekleyenlerden düşer.
  const { remaining: dbRemaining } = rotationProgress(plan, Math.min(limit, plan.pending.length));

  let filesLeft = filesBefore;
  if (dbRemaining === 0) {
    const files = await rotateFiles(cursor, limit);
    written += files.written;
    if (files.unreadable) return stop([files.unreadable], 1, written);
    filesLeft = await filesRemaining(cursor);
  }

  const remaining = dbRemaining + filesLeft;
  const archives = remaining === 0 ? await archivesOnOldKeys() : 0;
  return {
    ok: true,
    blocked: null,
    written,
    pending,
    remaining,
    percent: pending === 0 ? 100 : Math.max(0, Math.min(100, Math.round(((pending - remaining) / pending) * 100))),
    summary: describeRotation(plan),
    safeToDropOldKeys: remaining === 0 && archives === 0,
    note: remaining
      ? `${remaining} kayıt/dosya kaldı; aynı çağrıyı tekrarlayın.`
      : archives
        ? `Kayıtlar güncel anahtarda. Eski anahtar yine de atılamaz: ${archiveNote(archives)}.`
        : pending === 0
          ? "Yeniden şifrelenecek kayıt yok."
          : "Rotasyon tamamlandı. Eski anahtarı halkadan çıkarmak için 'drop-old' çağırın.",
  };
}

const columnOf = (row: RotationRow) => COLUMNS.find((c) => c.target === row.target && c.field === row.field);

async function readValue(row: RotationRow): Promise<string | null> {
  if (row.target === "settings") {
    // `field` alanı ayar tablosunda anahtar metnidir.
    return (await db.select({ v: appSettings.value }).from(appSettings).where(eq(appSettings.key, row.field)).limit(1))[0]?.v ?? null;
  }
  const c = columnOf(row)!;
  return (await db.select({ v: sql<string>`${c.column}` }).from(c.table).where(eq(c.id, row.id)).limit(1))[0]?.v ?? null;
}

/** Yalnız okunan değer hâlâ duruyorsa yazar; araya giren kayıt zaten yeni anahtarladır. */
async function writeValue(row: RotationRow, old: string, next: string): Promise<void> {
  if (row.target === "settings") {
    await db.update(appSettings).set({ value: next }).where(and(eq(appSettings.key, row.field), eq(appSettings.value, old)));
    return;
  }
  const c = columnOf(row)!;
  await db.update(c.table).set({ [c.field]: next } as never).where(and(eq(c.id, row.id), eq(c.column, old)));
}

/** Yeni anahtar önerisi/doğrulaması (gizli değer yalnız yanıtta, denetimde yalnız kid). */
export function verifyNewKey(base64: string): { ok: boolean; kid?: string; error?: string } {
  const v = validateKey(base64);
  if (!v.ok) return { ok: false, error: String(v.error) };
  const rt = verifyRoundtrip(Buffer.from(base64, "base64"), ["rotasyon-ornek-1", "Türkçe örnek", "12345"]);
  if (!rt.ok) return { ok: false, error: `Anahtar doğrulanamadı: ${rt.failures.join(", ")}` };
  return { ok: true, kid: v.kid };
}

/** Aktif anahtar kimliği (yanıtta sır yok). */
export function currentKid(): string {
  return getKeyring().current;
}
