/**
 * Anahtar rotasyonunun **yürütme** katmanı (g-kms).
 *
 * Neden ayrı modül: plan/karar mantığı `src/lib/keyRotation.ts` içinde saf
 * tutuluyor; burası ise veritabanına dokunan ince kabuk. Ayrı olması sayesinde
 * aynı yol üç yerden çağrılabiliyor ve üçü de **aynı** davranışı gösteriyor:
 *   1. Yönetim paneli (`POST /api/admin/keyring` → action "rotate")
 *   2. Zamanlanmış uç (`POST /api/admin/keyring/rotate-sweep`, CRON_SECRET)
 *   3. Cron betiği (`scripts/key-rotate.mjs --direct`)
 *
 * GÜVENLİK KURALLARI (test edilir):
 *  - Çözülemeyen tek bir kayıt varsa rotasyon **DURUR** (anahtar kaybı sinyali);
 *    yarım kalan rotasyon veri kaybına yol açmaz çünkü her kayıt kendi
 *    anahtar kimliğini taşır.
 *  - Kapsam **tüm** alanları gezer: studies.patientName/patientId,
 *    reports.clinicalInfo/keyImageDataUrl, app_settings.value (şifreli olanlar).
 *    Ayar tablosu daha önce rotasyon planına hiç girmiyordu — "eski anahtar
 *    atıldı" dendikten sonra bu satırlar okunamaz hale gelebilirdi.
 *  - Her çalıştırma denetim kaydına düşer (`security.key_rotate` /
 *    `security.rotation_blocked` / `security.key_rotate_auto`).
 */
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { appSettings, reports, studies } from "@/db/schema";
import { withTenantScope } from "./tenantContext";
import { systemTenantScope } from "@/lib/tenant";
import {
  decryptText, encryptText, encryptionKeyId, getKeyring, isEncrypted, keyringInfo,
} from "./crypto";
import {
  describeRotation, planRotation, rotationProgress, validateKey, verifyRoundtrip,
  type RotationRow,
} from "@/lib/keyRotation";

/** Rotasyonun kapsadığı alanlar (tek kaynak; plan ve yazma aynı listeyi kullanır). */
export const ROTATION_FIELDS = [
  { target: "studies", field: "patientName" },
  { target: "studies", field: "patientId" },
  { target: "reports", field: "clinicalInfo" },
  { target: "reports", field: "keyImageDataUrl" },
  { target: "settings", field: "value" },
] as const;

/** Yönetim panelinde gösterilen kapsam özeti. */
export function rotationScope(): string[] {
  return ROTATION_FIELDS.map((f) => `${f.target}.${f.field}`);
}

/**
 * Tüm şifrelenebilir alanları okur. `settings` satırlarının tamamı alınır;
 * şifreli olmayanlar planda "açık" olarak görünür (rapor bilgilendirir).
 */
export async function collectRotationRows(): Promise<RotationRow[]> {
  // Sistem işi: **tüm kurumların** şifreli alanları döndürülür. Kapsam
  // bildirilmezse RLS altında yalnız görünür satırlar taranır ve rotasyon
  // sessizce eksik kalırdı (ölçüldü).
  return withTenantScope(systemTenantScope(), () => collectRotationRowsInner());
}

async function collectRotationRowsInner(): Promise<RotationRow[]> {
  const rows: RotationRow[] = [];
  for (const s of await db.select({ id: studies.id, n: studies.patientName, p: studies.patientId }).from(studies)) {
    rows.push({ target: "studies", id: s.id, field: "patientName", value: s.n });
    rows.push({ target: "studies", id: s.id, field: "patientId", value: s.p });
  }
  for (const r of await db.select({ id: reports.id, k: reports.keyImageDataUrl, c: reports.clinicalInfo }).from(reports)) {
    rows.push({ target: "reports", id: r.id, field: "keyImageDataUrl", value: r.k });
    rows.push({ target: "reports", id: r.id, field: "clinicalInfo", value: r.c });
  }
  for (const a of await db.select({ key: appSettings.key, value: appSettings.value }).from(appSettings)) {
    rows.push({ target: "settings", id: 0, field: a.key, value: a.value });
  }
  return rows;
}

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
export async function runKeyRotation(opts: { limit?: number; strict?: boolean } = {}): Promise<RotationRunResult> {
  // Okuma **ve** yazma sistem kapsamında: RLS altında kapsamsız UPDATE 0 satır
  // eşler ve rotasyon "yazdım" sanıp sessizce eksik kalırdı.
  return withTenantScope(systemTenantScope(), () => runKeyRotationInner(opts));
}

async function runKeyRotationInner(opts: { limit?: number; strict?: boolean } = {}): Promise<RotationRunResult> {
  const limit = Math.max(1, Math.min(500, opts.limit ?? 200));
  const info = keyringInfo();
  const rows = await collectRotationRows();
  const plan = planRotation(rows, {
    currentKid: info.current, isEncrypted, keyIdOf: encryptionKeyId, decrypt: decryptText,
  });

  if (plan.unreadable.length > 0) {
    return {
      ok: false,
      blocked: {
        reason: `${plan.unreadable.length} kayıt çözülemiyor; anahtar halkası eksik olabilir. Rotasyon veri kaybı riski nedeniyle DURDURULDU.`,
        unreadable: plan.unreadable.slice(0, 20).map((u) => ({ target: u.row.target, id: u.row.id, field: u.row.field })),
      },
      written: 0, pending: plan.pending.length, remaining: plan.pending.length, percent: rotationProgress(plan, 0).percent,
      summary: describeRotation(plan), safeToDropOldKeys: false,
      note: "Çözülemeyen kaydı düzeltmeden devam etmeyin: hangi anahtarın eksik olduğunu belirleyin.",
    };
  }

  const batch = plan.pending.slice(0, limit);
  let written = 0;
  for (const row of batch) {
    const plain = decryptText(row.value);
    if (plain === "[çözülemedi]") continue;  // plan bunu yakalamış olmalı; yine de yazmayız
    const next = encryptText(plain);
    if (row.target === "studies") {
      await db.update(studies)
        .set(row.field === "patientName" ? { patientName: next } : { patientId: next })
        .where(eq(studies.id, row.id));
    } else if (row.target === "reports") {
      await db.update(reports)
        .set(row.field === "clinicalInfo" ? { clinicalInfo: next } : { keyImageDataUrl: next })
        .where(eq(reports.id, row.id));
    } else if (row.target === "settings") {
      // `id` alanı ayar tablosunda anahtar metnidir (field).
      await db.update(appSettings).set({ value: next }).where(eq(appSettings.key, row.field));
    }
    written++;
  }

  const progress = rotationProgress(plan, written);
  const bitti = progress.remaining === 0;
  return {
    ok: true,
    blocked: null,
    written,
    pending: plan.pending.length,
    remaining: progress.remaining,
    percent: progress.percent,
    summary: describeRotation(plan),
    safeToDropOldKeys: progress.safeToDropOldKeys,
    note: plan.pending.length === 0
      ? "Yeniden şifrelenecek kayıt yok."
      : bitti
        ? "Rotasyon tamamlandı. Eski anahtarı DATA_ENCRYPTION_KEYS'ten çıkarmak için 'drop-old' çağırın."
        : `${progress.remaining} kayıt kaldı; aynı çağrıyı tekrarlayın.`,
  };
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
