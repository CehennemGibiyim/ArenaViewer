/**
 * g-audit-export — denetim arşivini **gerçekten** yazan/doğrulayan yürütücü.
 *
 * İki kısıt birlikte çalışır:
 *  1. Denetim tablosu DB tetikleyicisiyle **DELETE'e kapalıdır** (değiştirilemezlik).
 *     Bu yüzden fiziksel silme yapılmaz: kayıtlar **arşive kopyalanır** (şifreli,
 *     imzalı manifestolu) ve istenirse partisyon/saklama politikası DB tarafında
 *     uygulanır. Canlı tablodan silmeye çalışmak sessizce başarısız olurdu — bu
 *     modül o tuzağa düşmez, `purge` seçeneği verilse bile `blocked` döndürür.
 *  2. Arşiv **doğrulanabilir**: manifesto HMAC ile imzalı, içerik AES-256-GCM
 *     (`encryptBuffer`) ile şifreli, `cipherSha256` içerik kanıtı. Doğrulama
 *     şifreyi çözer, satır hash'lerini `computeAuditHash` ile yeniden üretir ve
 *     arşivlerin birbirine boşluksuz bağlandığını denetler.
 *
 * Her koşu son arşivin bittiği yerden sürer. Kayıtlar canlı tablodan silinmediği
 * için "en eski N satır" her seferinde aynı satırlardır.
 */
import { createHash, createHmac } from "node:crypto";
import { asc, gt } from "drizzle-orm";
import { db } from "@/db";
import { auditLogs } from "@/db/schema";
import { getKeyring } from "@/lib/server/crypto";
import { decryptBuffer, encryptBuffer } from "@/lib/server/crypto";
import { fileStorage } from "@/lib/server/storage";
import type { StorageAdapter } from "@/lib/storageAdapter";
import {
  cutoffIso, manifestName, retentionConfig, selectForArchive, sha256Hex, signManifest,
  toJsonl, verifyArchive, verifyManifest, type ArchiveManifest, type ArchiveRow, type ChainStatus,
} from "@/lib/auditArchivePlan";
import { verifyChain } from "@/lib/server/audit";
import { withTenantScope } from "./tenantContext";
import { systemTenantScope } from "@/lib/tenant";

/** Denetim satır hash'ini yeniden üretir (arşiv doğrulaması buna dayanır). */
export function computeAuditHash(r: {
  ts: Date | string; userId: number | null; username: string; action: string;
  entityType: string; entityId: string; details: string;
}, prev: string): string {
  const ts = (r.ts instanceof Date ? r.ts : new Date(r.ts)).toISOString();
  return createHash("sha256")
    .update([prev, ts, r.userId ?? "", r.username, r.action, r.entityType, r.entityId, r.details].join("|"))
    .digest("hex");
}

const derivedKey = (key: Buffer) => createHmac("sha256", key).update("audit-archive").digest();

/** İmza anahtarı: `AUDIT_ARCHIVE_KEY` yoksa aktif veri anahtarından türetilir (ayrı sır gerekmez). */
export function archiveKey(env: Record<string, string | undefined> = process.env): Buffer | null {
  const explicit = (env.AUDIT_ARCHIVE_KEY ?? "").trim();
  if (explicit) return Buffer.from(explicit, "utf8");
  try {
    const ring = getKeyring();
    return derivedKey(ring.keys.get(ring.current)!.key);
  } catch {
    return null;
  }
}

/**
 * Doğrulamada denenen anahtarlar. İmza, arşiv yazıldığı anda geçerli olan anahtarladır:
 * sonradan `AUDIT_ARCHIVE_KEY` tanımlanması ya da veri anahtarı rotasyonu eski arşivi
 * geçersiz kılmamalı. Sonuncusu önceki sürümün türetimidir; anahtar **kimliğine**
 * dayandığı için sır değildir, o arşivlerin kanıtı satırların kendisidir.
 */
function verifyKeys(deps: ArchiveDeps): Buffer[] {
  if (deps.key !== undefined) return deps.key ? [deps.key] : [];
  const out: Buffer[] = [];
  const current = archiveKey();
  if (current) out.push(current);
  try {
    for (const { key, kid } of getKeyring().keys.values()) out.push(derivedKey(key), Buffer.from(`audit-archive:${kid}`, "utf8"));
  } catch {
    /* halka yok: yalnız AUDIT_ARCHIVE_KEY ile denenir */
  }
  return out;
}

const signatureValid = (m: ArchiveManifest, sig: string | null, keys: Buffer[]) => !!sig && keys.some((k) => verifyManifest(m, sig, k).ok);

/** Son arşivin bittiği yer. İmzası tutmayan bir manifestoya dayanıp satır atlanmaz. */
async function lastArchived(storage: StorageAdapter, dir: string, deps: ArchiveDeps): Promise<{ id: number; hash: string } | { error: string } | null> {
  const keys = new Set((await storage.list(`${dir}/`)).map((o) => o.key));
  let last: { key: string; id: number } | null = null;
  for (const k of keys) {
    const id = Number(/-(\d+)\.jsonl\.enc$/.exec(k)?.[1] ?? 0);
    // Manifestosu yazılamamış arşiv tamamlanmamış sayılır: aynı satırlar yeniden yazılır.
    if (id && keys.has(`${k}.manifest.json`) && (!last || id > last.id)) last = { key: k, id };
  }
  if (!last) return null;
  try {
    const { manifest, signature } = JSON.parse((await storage.get(`${last.key}.manifest.json`))!.toString("utf8")) as { manifest: ArchiveManifest; signature: string | null };
    if (manifest.lastId === last.id && signatureValid(manifest, signature, verifyKeys(deps))) return { id: last.id, hash: manifest.lastHash };
  } catch {
    /* aşağıdaki hata */
  }
  return { error: `Son arşivin manifestosu doğrulanamadı (${last.key.split("/").pop()}) — arşivleme yapılmadı, önce arşivi inceleyin.` };
}

/**
 * Bağımlılık enjeksiyonu (test/gömülü kullanım): DB, depo, anahtar ve zincir
 * doğrulayıcı dışarıdan verilebilir. Üretimde varsayılanlar kullanılır; testte
 * gerçek dosya sistemi + gerçek AES ile DB taklidi birleştirilebilsin diye var.
 */
export interface ArchiveDeps {
  db?: typeof db;
  storage?: StorageAdapter;
  key?: Buffer | null;
  chain?: () => Promise<ChainStatus>;
}

export interface ArchiveRun {
  enabled: boolean;
  days: number;
  dir: string;
  /** Taşınan (arşive yazılan) kayıt sayısı. */
  archived: number;
  /** Silme istendiyse neden yapılmadığı. */
  purge: "kapali" | "istendi-ama-engellendi" | "uygulanmadi";
  manifest: ArchiveManifest | null;
  signature: string | null;
  summary: string;
}

function rowToArchive(r: typeof auditLogs.$inferSelect): ArchiveRow {
  return {
    id: r.id, ts: r.ts, userId: r.userId, username: r.username, action: r.action, entityType: r.entityType,
    entityId: r.entityId, details: r.details, hash: r.hash, prevHash: r.prevHash,
  };
}

/**
 * Saklama koşusu: eşik dışındaki **bitişik en eski blok** şifreli arşive yazılır.
 * Zincir bozuksa yazmaz (delil korunur) ve neden döner.
 */
export async function runArchive(now = new Date(), deps: ArchiveDeps = {}): Promise<ArchiveRun> {
  // Zamanlanmış sistem işi: tüm kurumlar (bugün yalnız `audit_logs` okur, ama
  // kapsam açıkça sistem kapsamıdır — RLS ileride bu tabloya da uzanabilir).
  return withTenantScope(systemTenantScope(), () => runArchiveInner(now, deps));
}

async function runArchiveInner(now: Date, deps: ArchiveDeps): Promise<ArchiveRun> {
  const conn = deps.db ?? db;
  const cfg = retentionConfig();
  const base: ArchiveRun = { enabled: cfg.days > 0, days: cfg.days, dir: cfg.dir, archived: 0, purge: "uygulanmadi", manifest: null, signature: null, summary: "" };
  if (!cfg.days) return { ...base, purge: "kapali", summary: "Saklama politikası kapalı (AUDIT_RETENTION_DAYS yok)." };

  const cutoff = cutoffIso(cfg, now)!;
  const chain = (deps.chain ? await deps.chain() : await verifyChain()) as ChainStatus;
  if (!chain.ok) {
    return { ...base, summary: `Zincir bozuk (id ${chain.brokenAtId ?? "?"}) — arşivleme yapılmadı, delil korundu.` };
  }

  const storage = deps.storage ?? fileStorage();
  const last = await lastArchived(storage, cfg.dir, deps);
  if (last && "error" in last) return { ...base, summary: last.error };

  // Adaylar: son arşivden sonraki satırlar, artan sırada. Tarihe göre süzülmez: araya
  // giren daha yeni bir satır atlanırsa arşivin zinciri kopardı (`selectForArchive` durur).
  const candidates = await conn.select().from(auditLogs).where(gt(auditLogs.id, last?.id ?? 0)).orderBy(asc(auditLogs.id)).limit(cfg.batch);
  const rows = selectForArchive(candidates.map(rowToArchive), cutoff, cfg.batch, chain);
  if (rows.length === 0) return { ...base, summary: `Arşivlenecek kayıt yok (eşik ${cutoff}${last ? `, son arşivlenen kayıt ${last.id}` : ""}).` };
  if (last && rows[0].prevHash !== last.hash) {
    return { ...base, summary: `Canlı tablo son arşive bağlanmıyor (arşiv ${last.id}, sonraki kayıt ${rows[0].id}) — arşivleme yapılmadı, inceleme gerekli.` };
  }

  const jsonl = toJsonl(rows);
  const cipher = encryptBuffer(Buffer.from(jsonl, "utf8"));
  const name = manifestName(now, rows[rows.length - 1].id);
  const key = `${cfg.dir}/${name}`;
  await storage.put(key, cipher);

  const manifest: ArchiveManifest = {
    version: 1, createdAt: now.toISOString(), cutoff, count: rows.length,
    firstId: rows[0].id, lastId: rows[rows.length - 1].id,
    prevHash: rows[0].prevHash, lastHash: rows[rows.length - 1].hash,
    cipherSha256: sha256Hex(cipher), dir: cfg.dir, name,
  };
  const k = deps.key !== undefined ? deps.key : archiveKey();
  const signature = k ? signManifest(manifest, k) : null;
  // Manifesto ayrı nesne: arşiv dosyası değişirse `cipherSha256` doğrulamada yakalar.
  await storage.put(`${cfg.dir}/${name}.manifest.json`, Buffer.from(JSON.stringify({ manifest, signature }), "utf8"));

  return {
    ...base, archived: rows.length, purge: "istendi-ama-engellendi", manifest, signature,
    summary: `${rows.length} kayıt şifreli arşive yazıldı (${key}). Canlı tablodan SİLME YAPILMADI: denetim tablosu değiştirilemezlik tetikleyicisiyle DELETE'e kapalı — saklama DB tarafında (partisyon/bakım penceresi) uygulanmalı.`,
  };
}

export interface VerifiedArchive {
  name: string;
  rows: number;
  signatureOk: boolean;
  chainOk: boolean;
  firstId: number | null;
  lastId: number | null;
  /** Ay (`YYYY-MM`) → satır sayısı; önceki arşivlerde de bulunan satır yeniden sayılmaz. */
  months: Record<string, number>;
}

export interface ArchiveVerify {
  ok: boolean;
  reason: string;
  /** Doğrulanan arşivler ve satır sayıları. */
  archives: VerifiedArchive[];
  summary: string;
}

/** Tek arşivi okur: imza → şifreli içerik özeti → manifesto/satır uyumu → satır zinciri. */
async function readArchive(storage: StorageAdapter, manifestKey: string, keys: Buffer[]): Promise<{ out: VerifiedArchive; rows: ArchiveRow[] }> {
  const out: VerifiedArchive = { name: manifestKey, rows: 0, signatureOk: false, chainOk: false, firstId: null, lastId: null, months: {} };
  try {
    const raw = await storage.get(manifestKey);
    if (!raw) return { out, rows: [] };
    const { manifest: m, signature } = JSON.parse(raw.toString("utf8")) as { manifest: ArchiveManifest; signature: string | null };
    out.name = m.name;
    // İmza yoksa/anahtar yoksa "geçerli" DENMEZ.
    out.signatureOk = signatureValid(m, signature, keys);
    const cipher = await storage.get(`${m.dir}/${m.name}`);
    if (!cipher || sha256Hex(cipher) !== m.cipherSha256) return { out, rows: [] };
    const rows = decryptBuffer(cipher).toString("utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as ArchiveRow);
    const first = rows[0];
    const lastRow = rows[rows.length - 1];
    out.rows = rows.length;
    out.firstId = first?.id ?? null;
    out.lastId = lastRow?.id ?? null;
    out.chainOk = rows.length === m.count
      && (!first || (first.id === m.firstId && lastRow!.id === m.lastId && first.prevHash === m.prevHash && lastRow!.hash === m.lastHash))
      && verifyArchive(rows, null).ok
      && rows.every((r) => r.userId === undefined || computeAuditHash({ ...r, userId: r.userId }, r.prevHash) === r.hash);
    return { out, rows: out.chainOk ? rows : [] };
  } catch {
    return { out, rows: [] };
  }
}

/** Depodaki arşivleri doğrular: her arşiv tek tek, sonra aralarındaki süreklilik. */
export async function verifyArchiveDir(deps: ArchiveDeps = {}): Promise<ArchiveVerify> {
  const cfg = retentionConfig();
  const storage = deps.storage ?? fileStorage();
  const docs = "docs/YEDEK_VE_DR.md";
  let objects;
  try {
    objects = await storage.list(`${cfg.dir}/`);
  } catch (e) {
    return { ok: false, reason: `Arşiv listelenemedi: ${e instanceof Error ? e.message : "bilinmeyen hata"}`, archives: [], summary: `Arşiv deposu okunamadı (${docs}).` };
  }
  const manifests = objects.filter((o) => o.key.endsWith(".manifest.json"));
  if (manifests.length === 0) return { ok: true, reason: "", archives: [], summary: "Arşiv yok (politika kapalı ya da henüz koşmadı)." };

  const keys = verifyKeys(deps);
  const out: VerifiedArchive[] = [];
  const seen = new Set<number>();
  const spans: { first: ArchiveRow; last: ArchiveRow }[] = [];
  for (const m of manifests) {
    const { out: a, rows } = await readArchive(storage, m.key, keys);
    for (const r of rows) {
      if (seen.has(r.id)) continue;
      seen.add(r.id);
      const month = new Date(r.ts).toISOString().slice(0, 7);
      a.months[month] = (a.months[month] ?? 0) + 1;
    }
    if (rows.length) spans.push({ first: rows[0]!, last: rows[rows.length - 1]! });
    out.push(a);
  }

  // Arada bir arşiv silinmişse kalanlar tek tek sağlam görünür; boşluğu bağlantı ele verir.
  const gaps: string[] = [];
  let end: ArchiveRow | null = null;
  for (const s of spans.sort((x, y) => x.first.id - y.first.id)) {
    if (end && s.first.id > end.id && s.first.prevHash !== end.hash) gaps.push(`${end.id} → ${s.first.id}`);
    if (!end || s.last.id > end.id) end = s.last;
  }
  const bad = out.filter((a) => !(a.signatureOk && a.chainOk)).length;
  const okAll = bad === 0 && gaps.length === 0;
  return {
    ok: okAll,
    reason: bad ? "En az bir arşivde imza veya zincir doğrulanamadı." : gaps.length ? `Arşivler arasında eksik kayıt var: ${gaps.join(", ")}.` : "",
    archives: out,
    summary: okAll
      ? `${out.length} arşiv doğrulandı (imza + içerik + zincir).`
      : bad
        ? `${bad}/${out.length} arşiv doğrulanamadı — inceleme gerekli.`
        : `${out.length} arşiv tek tek sağlam, ama aralarında eksik kayıt var — inceleme gerekli.`,
  };
}

/** Arşiv durumu (panel): politikayı ve son arşivleri döner. */
export async function archiveStatus(deps: ArchiveDeps = {}) {
  const cfg = retentionConfig();
  const storage = deps.storage ?? fileStorage();
  let list: { key: string; size: number }[] = [];
  try {
    list = (await storage.list(`${cfg.dir}/`)).filter((o) => o.key.endsWith(".enc")).map((o) => ({ key: o.key, size: o.size }));
  } catch {
    list = [];
  }
  // WORM durumu burada taşınır: yönetici "kilitli depoya aktarım açık mı" sorusunu
  // ayrı bir ekran açmadan görür (sır sızdırmaz: yalnız host/kova/mod/gün).
  const { wormPosture } = await import("./auditWorm");
  return { days: cfg.days, batch: cfg.batch, dir: cfg.dir, archives: list.slice(-10), storage: storage.describe(), worm: wormPosture() };
}
