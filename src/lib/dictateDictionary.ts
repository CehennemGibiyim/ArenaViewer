/**
 * Dikte için **kurum sözlüğü** (r-dictate) — saf doğrulama ve uygulama.
 *
 * Neden: tarayıcı konuşma tanıma motoru kuruma özgü kısaltmaları (ör. hekim
 * adları, protokol kısaltmaları, cihaz adları) tanımıyor; her hekim aynı
 * düzeltmeyi elle yapıyordu. Bu modül kurumun tanımladığı "yanlış → doğru"
 * çiftlerini saklar ve metne uygular.
 *
 * Dürüst sınırlar:
 *  - Bu bir **konuşma tanıma motoru değildir**; yalnız yazı düzeltmesidir.
 *  - Sözlük girdisi **serbest metindir**; kullanıcı ad/hasta numarası gibi
 *    kimlik yazmamalıdır (sunucu bunu tespit edemez, yalnız uzunluk/denetim
 *    uygular). Girdiler denetime **içerik olarak yazılmaz**, yalnız sayı.
 *  - Eşleşme Türkçe harf sınırlarına saygı duyar; "mm" → "milimetre"
 *    dönüşümü "mmm" içinde yakalanmaz.
 */
export const DICT_LIMITS = { entries: 200, from: 40, to: 60 } as const;
/** `from` çok kısa olursa metnin her yerinde yanlış eşleşir. */
export const DICT_MIN_FROM = 2;

export interface DictEntry {
  from: string;
  to: string;
}

export type DictErrorCode = "bos" | "kisa" | "uzun" | "ayni" | "gecersiz-karakter" | "yinelenen" | "cok-fazla" | "gecersiz-girdi" | "dizi-degil";
export interface DictError {
  ok: false;
  code: DictErrorCode;
  error: string;
}

const fail = (code: DictErrorCode, error: string): DictError => ({ ok: false, code, error });
const TR = "a-zçğıöşüâîû";

const clean = (v: unknown) => String(v ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim();

/** Anahtar: Türkçe büyük/küçük harf ve İ/I/ı farkı eşleşmeyi bozmaz. */
export function dictKey(v: unknown): string {
  return clean(v).replace(/[İIı]/g, "i").toLowerCase();
}

export function normalizeEntry(raw: unknown): { ok: true; value: DictEntry } | DictError {
  const r = (raw ?? {}) as Partial<DictEntry>;
  const from = clean(r.from);
  const to = clean(r.to);
  if (!from || !to) return fail("bos", "Her iki alan da gerekli (yanlış → doğru).");
  if ([...from].length < DICT_MIN_FROM) return fail("kisa", `Aranan metin en az ${DICT_MIN_FROM} karakter olmalı.`);
  if (from.length > DICT_LIMITS.from) return fail("uzun", `Aranan metin en fazla ${DICT_LIMITS.from} karakter olabilir.`);
  if (to.length > DICT_LIMITS.to) return fail("uzun", `Karşılık en fazla ${DICT_LIMITS.to} karakter olabilir.`);
  if (dictKey(from) === dictKey(to)) return fail("ayni", "Yanlış ve doğru metin aynı olamaz.");
  // Yalnız harf/rakam/boşluk ve tıbbi kısaltmalarda geçen işaretler.
  if (!/^[A-Za-zÇĞİÖŞÜçğıöşüâîû0-9 .,%/+-]+$/.test(from)) {
    return fail("gecersiz-karakter", "Aranan metinde özel karakter kullanılamaz.");
  }
  return { ok: true, value: { from, to } };
}

/**
 * Sözlüğün tamamını doğrular. Yinelenen `from` (aynı anahtar) **reddedilir**:
 * hangi karşılığın geçerli olduğu belirsiz kalmamalı.
 */
export function normalizeDictionary(raw: unknown): { ok: true; value: DictEntry[] } | DictError {
  if (raw === undefined || raw === null) return { ok: true, value: [] };
  if (!Array.isArray(raw)) return fail("dizi-degil", "Sözlük giriş listesi olmalı.");
  if (raw.length > DICT_LIMITS.entries) return fail("cok-fazla", `Sözlük en fazla ${DICT_LIMITS.entries} giriş taşıyabilir.`);
  const out: DictEntry[] = [];
  const seen = new Set<string>();
  for (const r of raw) {
    const e = normalizeEntry(r);
    if (!e.ok) return e;
    const k = dictKey(e.value.from);
    if (seen.has(k)) return fail("yinelenen", `Aynı yanlış metin iki kez tanımlanamaz (${e.value.from}).`);
    seen.add(k);
    out.push(e.value);
  }
  return { ok: true, value: out };
}

/**
 * Sözlüğü metne uygular: **uzun anahtar önce** (kısa anahtar uzunun içini
 * bozmasın), Türkçe harf sınırıyla, büyük/küçük harf duyarsız. Boş sözlük
 * metni aynen döndürür.
 */
export function applyDictionary(text: string, entries: DictEntry[]): string {
  const src = String(text ?? "");
  if (!src || !Array.isArray(entries) || entries.length === 0) return src;
  const sorted = [...entries]
    .filter((e) => e && e.from && e.to)
    .sort((a, b) => b.from.length - a.from.length);
  let out = src;
  for (const e of sorted) {
    const from = e.from.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const re = new RegExp(`(?<![${TR}])${from}(?![${TR}])`, "gi");
    out = out.replace(re, () => e.to);
  }
  return out;
}

/** Kayıt özeti: sayı + en uzun anahtar (içerik denetime yazılmazken panel için). */
export function dictionarySummary(entries: DictEntry[]): string {
  if (entries.length === 0) return "Kurum sözlüğü boş.";
  const longest = entries.reduce((a, b) => (b.from.length > a.from.length ? b : a), entries[0]);
  return `${entries.length} giriş · en uzun anahtar ${longest.from.length} karakter`;
}
