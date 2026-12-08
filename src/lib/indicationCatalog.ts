/**
 * Kuruma özel endikasyon kataloğu (r-template).
 *
 * Neden: `templateIndications.ts` önerileri kodda sabittir; kurumun kendi
 * etiketleri ("Onkoloji konseyi", "Preoperatif değerlendirme" …) için merkezî
 * yönetim yoktu. Bu modül **saf** kural katmanıdır: doğrulama, tekilleştirme,
 * sınır denetimi ve öneri listesine birleştirme. Depolama/sunucu tarafı
 * `src/lib/server/indicationCatalogRepo.ts` içinde.
 *
 * Dürüst sınır: buradaki metinler kurumun kendi etiketleridir; **RSNA
 * RadReport/ACR seçim listesi veya standart endikasyon sözlüğü değildir**
 * (onların lisansı/kurum onayı gerekir). Katalog klinik sınıflama üretmez,
 * yalnız şablon seçiminde kısayol sağlar.
 */
import { INDICATION_MAX, indicationKey } from "./templateIndications";

/** Katalogda kullanılabilen modalite kodları (şablon motorunun desteklediği küme). */
export const CATALOG_MODALITIES = ["CT", "MR", "US", "MG", "NM", "PT", "CR", "DX", "RF", "XA", "OT"] as const;
export type CatalogModality = (typeof CATALOG_MODALITIES)[number];

/** Bir kurumun toplam endikasyon sayısı sınırı: liste UI'da taranabilir kalmalı. */
export const MAX_CATALOG_ENTRIES = 200;
/** Gövde bölgesi etiketi sınırı. */
export const MAX_BODY_PART = 40;

export interface InstitutionIndication {
  modality: CatalogModality;
  /** Boş metin = modalite geneli (bölgeye bağlı değil). */
  bodyPart: string;
  label: string;
}

export type CatalogError =
  | "modalite-gecersiz"
  | "etiket-bos"
  | "etiket-uzun"
  | "bolge-uzun"
  | "sinir"
  | "yinelenen";

export const CATALOG_ERROR_TEXT: Record<CatalogError, string> = {
  "modalite-gecersiz": "Geçersiz modalite kodu.",
  "etiket-bos": "Endikasyon metni boş olamaz.",
  "etiket-uzun": `Endikasyon en fazla ${INDICATION_MAX} karakter olabilir.`,
  "bolge-uzun": `Gövde bölgesi en fazla ${MAX_BODY_PART} karakter olabilir.`,
  sinir: `Kurum kataloğu en fazla ${MAX_CATALOG_ENTRIES} endikasyon tutabilir.`,
  yinelenen: "Bu endikasyon bu kapsamda zaten var.",
};

export type CatalogResult<T> = { ok: true; value: T } | { ok: false; code: CatalogError; error: string };

const fail = (code: CatalogError): CatalogResult<never> => ({ ok: false, code, error: CATALOG_ERROR_TEXT[code] });

/** Metni kontrol karakterlerinden arındırır; **kırpma yapmaz** (aşan metin reddedilir). */
function clean(v: unknown): string {
  return String(v ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim();
}

export function isCatalogModality(v: unknown): v is CatalogModality {
  return (CATALOG_MODALITIES as readonly string[]).includes(String(v ?? "").trim().toUpperCase());
}

/** Kapsam anahtarı: modalite + bölge + metin (yazım/boşluk farkı eşleşmeyi bozmaz). */
export function catalogKey(e: Pick<InstitutionIndication, "modality" | "bodyPart" | "label">): string {
  return `${String(e.modality).toUpperCase()}|${indicationKey(e.bodyPart)}|${indicationKey(e.label)}`;
}

/** Tek girişi doğrular ve normalize eder (modalite büyük harf, metin tek boşluklu). */
export function normalizeCatalogEntry(raw: unknown): CatalogResult<InstitutionIndication> {
  const r = (raw ?? {}) as Record<string, unknown>;
  const mod = String(r.modality ?? "").trim().toUpperCase();
  if (!isCatalogModality(mod)) return { ok: false, code: "modalite-gecersiz", error: CATALOG_ERROR_TEXT["modalite-gecersiz"] };
  const label = clean(r.label ?? r.indication ?? "");
  if (!label) return { ok: false, code: "etiket-bos", error: CATALOG_ERROR_TEXT["etiket-bos"] };
  if (label.length > INDICATION_MAX) return { ok: false, code: "etiket-uzun", error: CATALOG_ERROR_TEXT["etiket-uzun"] };
  const bodyPart = clean(r.bodyPart ?? r.body_part ?? "").toUpperCase();
  if (bodyPart.length > MAX_BODY_PART) return { ok: false, code: "bolge-uzun", error: CATALOG_ERROR_TEXT["bolge-uzun"] };
  return { ok: true, value: { modality: mod as CatalogModality, bodyPart, label } };
}

export interface NormalizedCatalog {
  entries: InstitutionIndication[];
  dropped: number;
  duplicates: number;
}

/**
 * Depodan gelen listeyi normalize eder: bozuk satırlar **atlanır ve sayılır**,
 * aynı kapsam anahtarındaki yinelenenler tekilleştirilir (ilk yazım korunur).
 * Sınır aşımı da kırpılmaz — fazlası atılır ve `dropped` içinde raporlanır.
 */
export function normalizeCatalog(raw: unknown): NormalizedCatalog {
  const out: InstitutionIndication[] = [];
  const seen = new Set<string>();
  let dropped = 0;
  let duplicates = 0;
  const list = Array.isArray(raw) ? raw : [];
  for (const item of list) {
    const r = normalizeCatalogEntry(item);
    if (!r.ok) { dropped++; continue; }
    const k = catalogKey(r.value);
    if (seen.has(k)) { duplicates++; continue; }
    if (out.length >= MAX_CATALOG_ENTRIES) { dropped++; continue; }
    seen.add(k);
    out.push(r.value);
  }
  return { entries: out, dropped, duplicates };
}

/** Kataloğa giriş ekler; yinelenen/sınır/geçersiz giriş reddedilir (sessiz yazma yok). */
export function addCatalogEntry(entries: InstitutionIndication[], raw: unknown): CatalogResult<InstitutionIndication[]> {
  const r = normalizeCatalogEntry(raw);
  if (!r.ok) return fail(r.code);
  if (entries.some((e) => catalogKey(e) === catalogKey(r.value))) return fail("yinelenen");
  if (entries.length >= MAX_CATALOG_ENTRIES) return fail("sinir");
  const next = [...entries, r.value];
  next.sort(compareEntries);
  return { ok: true, value: next };
}

/** Kataloğa göre kararlı sıra: modalite → bölge (boş önce) → etiket. */
export function compareEntries(a: InstitutionIndication, b: InstitutionIndication): number {
  if (a.modality !== b.modality) return a.modality.localeCompare(b.modality, "tr");
  if (a.bodyPart !== b.bodyPart) {
    if (!a.bodyPart) return -1;
    if (!b.bodyPart) return 1;
    return a.bodyPart.localeCompare(b.bodyPart, "tr");
  }
  return a.label.localeCompare(b.label, "tr");
}

/** Katalogdan giriş siler (kapsam anahtarıyla). */
export function removeCatalogEntry(entries: InstitutionIndication[], raw: unknown): CatalogResult<InstitutionIndication[]> {
  const r = normalizeCatalogEntry(raw);
  if (!r.ok) return fail(r.code);
  const k = catalogKey(r.value);
  const next = entries.filter((e) => catalogKey(e) !== k);
  if (next.length === entries.length) return fail("yinelenen");
  return { ok: true, value: next };
}

/**
 * Öneri listesine kurum girişlerini ekler.
 *
 * Sıra: taban öneriler (kodda sabit) → o modalite/bölgeye uyan kurum girişleri
 * (bölgeye özel olanlar önce, sonra modalite geneli; her grup alfabetik) →
 * çağıran tarafın eklediği veri kaynaklı metinler. Yinelenen anahtar **tek
 * kez** yazılır: taban yazımı korunur, kurumun farklı yazımı listeye sokulmaz.
 */
export function mergeIndications(
  base: string[],
  entries: InstitutionIndication[],
  modality: string,
  bodyPart = "",
): string[] {
  const mod = String(modality ?? "").trim().toUpperCase();
  const part = String(bodyPart ?? "").trim().toUpperCase();
  const out: string[] = [];
  const seen = new Set<string>();
  const push = (v: string) => {
    const k = indicationKey(v);
    if (!k || seen.has(k)) return;
    seen.add(k);
    out.push(v);
  };
  base.forEach(push);
  // Yalnız kurum girişleri eklenir; yerleşik öneriler (`PICKS`/`GENERIC`) burada
  // yeniden üretilmez — çağıran tabanı zaten verir.
  entries
    .filter((e) => e.modality === mod && (!e.bodyPart || e.bodyPart === part))
    .sort((a, b) => {
      const sa = a.bodyPart ? 0 : 1;
      const sb = b.bodyPart ? 0 : 1;
      if (sa !== sb) return sa - sb;
      return a.label.localeCompare(b.label, "tr");
    })
    .forEach((e) => push(e.label));
  return out;
}

/** Panel/uyarı özeti: kaç giriş, kaç modalite, kaç bölge. */
export function catalogSummary(entries: InstitutionIndication[]): string {
  if (entries.length === 0) return "Kurum endikasyonu yok (yalnız yerleşik öneriler).";
  const mods = new Set(entries.map((e) => e.modality)).size;
  const parts = new Set(entries.filter((e) => e.bodyPart).map((e) => e.bodyPart)).size;
  const general = entries.filter((e) => !e.bodyPart).length;
  return `${entries.length} kurum endikasyonu · ${mods} modalite · ${parts} bölge${general ? ` · ${general} modalite geneli` : ""}`;
}

/** Aynı metin farklı bölgelerde olabilir; yönetim ekranı için gruplama. */
export function groupCatalog(entries: InstitutionIndication[]): Array<{ modality: string; items: InstitutionIndication[] }> {
  const map = new Map<string, InstitutionIndication[]>();
  for (const e of [...entries].sort(compareEntries)) {
    const arr = map.get(e.modality);
    if (arr) arr.push(e);
    else map.set(e.modality, [e]);
  }
  return [...map.entries()].map(([modality, items]) => ({ modality, items }));
}
