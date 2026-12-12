/**
 * Endikasyon kataloğu **sürüm geçmişi** (r-template).
 *
 * Neden: katalog satır bazında düzenleniyordu ama eski hâle dönüş yoktu; yanlış
 * bir toplu değişiklik (ya da bir meslektaşın sildiği satırlar) geri alınamıyor,
 * "dünkü liste neydi?" sorusu cevapsız kalıyordu. Uyum/denetim açısından da
 * yapılandırma değişikliğinin **önceki hâli** görülebilir olmalı (ISO 13485
 * §4.2.5 kayıt denetimi).
 *
 * Tasarım:
 *  - Her yazma öncesi katalog hâli yığına **itilir** (en yeni başta).
 *  - Yığın `MAX_HISTORY` ile sınırlıdır; sınır aşılırsa **en eski** düşer ve bu
 *    sayı (`trimmed`) çağırana bildirilir — sessiz kayıp yok.
 *  - Aynı içerik art arda iki kez yığına **girmez** (kaydet düğmesine iki kez
 *    basmak geçmişi kirletmez).
 *  - Her sürüm bir `hash` taşır: geri dönmeden önce "şu anki hâl gerçekten bu
 *    sürümden farklı mı" sorusu içerik karşılaştırmasıyla cevaplanır; özet
 *    dizesine güvenilmez.
 *  - Girdiler `normalizeCatalog` ile **yeniden doğrulanır**: geri dönüş, bozuk
 *    bir kaydı diriltemez (bozuk sürüm reddedilir, katalog değişmez).
 *
 * Dürüst sınırlar:
 *  - Bu bir sürüm kontrol sistemi değildir: kimin ne zaman yazdığını yalnız
 *    denetim kaydı (`template.indications_save` / `_restore`) taşır; yığın
 *    yalnız **içerik** saklar.
 *  - Saklama ayar anahtarında (`template.indications.history[.<org>]`), yani
 *    veritabanı yedeğiyle gider; ayrı bir arşiv/immutable kayıt değildir.
 *  - Endikasyon metinleri kurum içi olabilir; denetim kaydına yine **yazılmaz**,
 *    yalnız sürüm sayısı ve giriş sayısı yazılır.
 */
import { normalizeCatalog, type InstitutionIndication } from "./indicationCatalog";

/** Saklanan en fazla sürüm sayısı (onlarca değişiklik geri alınabilir kalsın). */
export const MAX_HISTORY = 20;

export interface CatalogVersion {
  /** ISO zaman damgası. */
  at: string;
  /** Yazımı yapan kullanıcı adı (denetimle aynı bilgi; metin değil). */
  by: string;
  /**
   * `kaydet` = tam liste yazımı, `ekle` / `sil` = tek satır işlemi,
   * `talep` = onay akışına talep düştü (liste değişmedi, bkz. `catalogApproval`).
   */
  reason: "kaydet" | "ekle" | "sil" | "geri-yukle" | "talep";
  /** O andaki giriş sayısı (özet; tam liste `entries`). */
  count: number;
  /** İçerik özeti — 8 haneli, yalnız "aynı mı" sorusu için (kripto kanıt değil). */
  hash: string;
  entries: InstitutionIndication[];
}

export type TrimmedNote = { trimmed: number };

/**
 * İçerik karma'sı (FNV-1a 32-bit, 8 hex hane).
 *
 * Kriptografik değildir ve **olmak zorunda da değil**: burada tek soru "iki
 * liste aynı mı?"; kimlik doğrulama/kanıt için denetim zinciri kullanılır.
 * Kripto karma kullanmak, imzasız bir özeti imzalıymış gibi gösterme riski
 * taşırdı — bu yüzden adı ve yorumu açıkça "özet"tir.
 */
export function catalogHash(entries: readonly InstitutionIndication[]): string {
  const canonical = [...entries]
    .map((e) => `${e.modality}\u0001${e.bodyPart}\u0001${e.label}`)
    .sort()
    .join("\u0002");
  let h = 0x811c9dc5;
  for (let i = 0; i < canonical.length; i++) {
    h ^= canonical.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, "0");
}

/** Geçmişi dışarıdan gelen ham değerden okur; bozuk kayıt **atlanır ve sayılır**. */
export function parseHistory(raw: unknown): { versions: CatalogVersion[]; dropped: number } {
  if (!Array.isArray(raw)) return { versions: [], dropped: raw == null ? 0 : 1 };
  const out: CatalogVersion[] = [];
  let dropped = 0;
  for (const r of raw) {
    const o = (r ?? {}) as Partial<CatalogVersion>;
    const entries = o.entries;
    if (!Array.isArray(entries) || typeof o.at !== "string" || !o.at.trim()) { dropped++; continue; }
    const norm = normalizeCatalog(entries);
    if (norm.dropped > 0) { dropped++; continue; }
    out.push({
      at: o.at,
      by: String(o.by ?? "").trim() || "—",
      reason: (["kaydet", "ekle", "sil", "geri-yukle", "talep"] as const).includes(o.reason as never)
        ? (o.reason as CatalogVersion["reason"])
        : "kaydet",
      count: typeof o.count === "number" && Number.isFinite(o.count) ? o.count : norm.entries.length,
      hash: typeof o.hash === "string" && /^[0-9a-f]{8}$/.test(o.hash) ? o.hash : catalogHash(norm.entries),
      entries: norm.entries,
    });
  }
  return { versions: out.slice(0, MAX_HISTORY), dropped };
}

/**
 * Yeni sürüm ekler. Aynı karma en başta duruyorsa **eklenmez** (tekrar kaydetme
 * geçmişi şişirmez). Sınır aşılırsa en eski düşer ve `trimmed` bildirilir.
 */
export function pushVersion(
  history: readonly CatalogVersion[],
  entries: readonly InstitutionIndication[],
  meta: { at: string; by: string; reason: CatalogVersion["reason"] },
): { versions: CatalogVersion[]; added: boolean; trimmed: number } {
  const hash = catalogHash(entries);
  if (history.length > 0 && history[0].hash === hash) {
    return { versions: [...history], added: false, trimmed: 0 };
  }
  const v: CatalogVersion = {
    at: meta.at,
    by: meta.by,
    reason: meta.reason,
    count: entries.length,
    hash,
    entries: [...entries],
  };
  const all = [v, ...history];
  const trimmed = Math.max(0, all.length - MAX_HISTORY);
  return { versions: all.slice(0, MAX_HISTORY), added: true, trimmed };
}

/** Belirtilen sürümü geri yükleme kararı — katalog **değişmez**, yalnız plan döner. */
export function planRestore(
  history: readonly CatalogVersion[],
  current: readonly InstitutionIndication[],
  index: number,
): { ok: true; entries: InstitutionIndication[]; version: CatalogVersion } | { ok: false; error: string } {
  if (!Number.isInteger(index) || index < 0 || index >= history.length) {
    return { ok: false, error: "Sürüm bulunamadı (liste yenilenmiş olabilir; yenileyip tekrar deneyin)." };
  }
  const version = history[index];
  if (version.hash === catalogHash(current)) {
    return { ok: false, error: "Seçilen sürüm şu anki katalogla aynı; geri dönülecek bir değişiklik yok." };
  }
  return { ok: true, entries: [...version.entries], version };
}

/** Panel için tek satır özet: "3 sürüm · en yeni 2026-12-10 14:02 (ayse, ekle)". */
export function historySummary(versions: readonly CatalogVersion[]): string {
  if (versions.length === 0) return "Sürüm geçmişi boş (bu katalog henüz değiştirilmedi).";
  const v = versions[0];
  return `${versions.length} sürüm · en yeni ${v.at} (${v.by}, ${v.reason})`;
}
