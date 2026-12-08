/**
 * Kurum kodlama veritabanı (d-icd).
 *
 * Neden: `icd10.ts` yalnız kodda sabit ~25 yaklaşık eşleme ve 10 gömülü
 * uygunluk kuralı taşır. Kurumun kendi kısa listesi (kendi kullandığı ICD-10
 * kodları + kendi ACR uygunluk eşlemesi) için merkezî bir yer yoktu. Bu modül
 * **saf** kural katmanıdır: doğrulama, tekilleştirme, sınır denetimi, öneri
 * birleştirme. Depolama/sunucu tarafı `src/lib/server/icdRepo.ts` içinde.
 *
 * Dürüst sınır (değişmez):
 *  - Öneriler **kesin kodlama değildir**; hekim onayı zorunludur ve her satır
 *    \"yaklaşık eşleme\" olarak etiketlenir.
 *  - ICD-10-CM/WHO tam tablosu ve ACR Appropriateness Criteria tablosu
 *    **lisanslıdır**; bu yazılımla kopyalanmaz. Kurum kendi girdilerini
 *    (kod + etiket + düz metin terimler, kural + puan) yönetir.
 *  - Kural terimleri **düz metindir**, regex olarak derlenmez: sunucudan gelen
 *    metin regex motoruna verilmez (ReDoS/kaza riski yok).
 */
import {
  isValidIcd10, suggestIcd10, termMatches,
  type IcdSuggestion, type InstitutionRuleLike,
} from "./icd10";
import { isCatalogModality } from "./indicationCatalog";

/** Bir kurumun toplam kod sayısı sınırı: liste UI'da taranabilir kalmalı. */
export const MAX_ICD_ENTRIES = 300;
/** Bir kodun eşleme terimi sayısı sınırı. */
export const MAX_ICD_TERMS = 6;
/** Tek terim uzunluğu sınırı. */
export const MAX_ICD_TERM = 60;
/** Kod etiketi uzunluğu sınırı. */
export const MAX_ICD_LABEL = 120;
/** Kurum uygunluk kuralı sayısı sınırı. */
export const MAX_ICD_RULES = 200;
/** Kural gerekçesi uzunluğu sınırı. */
export const MAX_RULE_NOTE = 160;
/** Uygunluk puanı aralığı (ACR yaklaşımı: 1–9, ≥7 uygun). */
export const MIN_SCORE = 1;
export const MAX_SCORE = 9;
/** Rapor ekranında gösterilen en fazla öneri sayısı. */
export const SUGGESTION_LIMIT = 6;

export interface InstitutionIcdEntry {
  /** ICD-10 kodu, büyük harf (ör. `S52.5`). */
  code: string;
  /** Türkçe tanı etiketi (ör. \"Radius distali kırığı\"). */
  label: string;
  /** Rapor metninde aranacak düz metin terimler (küçük harf). */
  terms: string[];
}

export interface InstitutionAppropriatenessRule extends InstitutionRuleLike {
  score: number;
}

export interface InstitutionIcdCatalog {
  entries: InstitutionIcdEntry[];
  rules: InstitutionAppropriatenessRule[];
}

export type IcdError =
  | "kod-gecersiz"
  | "etiket-bos"
  | "etiket-uzun"
  | "terim-yok"
  | "terim-kisa"
  | "terim-uzun"
  | "terim-cok"
  | "modalite-gecersiz"
  | "puan-gecersiz"
  | "not-uzun"
  | "sinir"
  | "yinelenen";

export const ICD_ERROR_TEXT: Record<IcdError, string> = {
  "kod-gecersiz": "ICD-10 kodu geçersiz (ör. S52.5, J18.9).",
  "etiket-bos": "Tanı etiketi boş olamaz.",
  "etiket-uzun": `Tanı etiketi en fazla ${MAX_ICD_LABEL} karakter olabilir.`,
  "terim-yok": "En az bir eşleme terimi gerekli.",
  "terim-kisa": "Eşleme terimi en az 2 karakter olmalı.",
  "terim-uzun": `Eşleme terimi en fazla ${MAX_ICD_TERM} karakter olabilir.`,
  "terim-cok": `Bir kod en fazla ${MAX_ICD_TERMS} eşleme terimi tutabilir.`,
  "modalite-gecersiz": "Geçersiz modalite kodu.",
  "puan-gecersiz": `Uygunluk puanı ${MIN_SCORE}–${MAX_SCORE} arası tam sayı olmalı.`,
  "not-uzun": `Gerekçe en fazla ${MAX_RULE_NOTE} karakter olabilir.`,
  sinir: `Kurum kodlama veritabanı en fazla ${MAX_ICD_ENTRIES} kod / ${MAX_ICD_RULES} kural tutabilir.`,
  yinelenen: "Bu kayıt bu kapsamda zaten var.",
};

export type IcdResult<T> = { ok: true; value: T } | { ok: false; code: IcdError; error: string };

const fail = (code: IcdError): IcdResult<never> => ({ ok: false, code, error: ICD_ERROR_TEXT[code] });

/** Metni kontrol karakterlerinden arındırır; **kırpma yapmaz** (aşan metin reddedilir). */
function clean(v: unknown): string {
  return String(v ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim();
}

/** Kod normalizasyonu: boşluk atılır, büyük harf, `I`/`l` karışması düzeltilmez. */
export function normalizeIcdCode(v: unknown): string {
  return clean(v).toUpperCase();
}

/** Terimleri tek tek doğrular (küçük harf, tek boşluk, tekilleştirilmiş). */
export function normalizeTerms(raw: unknown): IcdResult<string[]> {
  const list = Array.isArray(raw)
    ? raw
    : String(raw ?? "").split(/[,;\n]/);
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of list) {
    const t = clean(item).toLocaleLowerCase("tr-TR");
    if (!t) continue;
    if (t.length < 2) return fail("terim-kisa");
    if (t.length > MAX_ICD_TERM) return fail("terim-uzun");
    if (seen.has(t)) continue;
    seen.add(t);
    out.push(t);
  }
  if (out.length === 0) return fail("terim-yok");
  if (out.length > MAX_ICD_TERMS) return fail("terim-cok");
  return { ok: true, value: out };
}

/** Tekilleştirme anahtarı: aynı kod + aynı etiket (yazım/boşluk farkı eşleşmez). */
export function icdKey(e: Pick<InstitutionIcdEntry, "code" | "label">): string {
  return `${normalizeIcdCode(e.code)}|${clean(e.label).toLocaleLowerCase("tr-TR")}`;
}

/** Tek kodu doğrular ve normalize eder. */
export function normalizeIcdEntry(raw: unknown): IcdResult<InstitutionIcdEntry> {
  const r = (raw ?? {}) as Record<string, unknown>;
  const code = normalizeIcdCode(r.code ?? "");
  if (!isValidIcd10(code)) return fail("kod-gecersiz");
  const label = clean(r.label ?? r.diagnosis ?? r.text ?? "");
  if (!label) return fail("etiket-bos");
  if (label.length > MAX_ICD_LABEL) return fail("etiket-uzun");
  const terms = normalizeTerms(r.terms ?? r.keywords ?? r.term);
  if (!terms.ok) return fail(terms.code);
  return { ok: true, value: { code, label, terms: terms.value } };
}

/** Kararlı sıra: kod → etiket. */
export function compareIcdEntries(a: InstitutionIcdEntry, b: InstitutionIcdEntry): number {
  return normalizeIcdCode(a.code).localeCompare(normalizeIcdCode(b.code), "tr")
    || clean(a.label).localeCompare(clean(b.label), "tr");
}

export interface NormalizedIcd {
  entries: InstitutionIcdEntry[];
  rules: InstitutionAppropriatenessRule[];
  dropped: number;
  duplicates: number;
}

/**
 * Depodan gelen veriyi normalize eder: bozuk satırlar **atlanır ve sayılır**,
 * yinelenenler tekilleştirilir (ilk yazım korunur), sınır aşımı kırpılmaz —
 * fazlası atılır ve `dropped` içinde raporlanır. Eski biçim (düz dizi) yalnız
 * kod listesi olarak kabul edilir.
 */
export function normalizeIcdCatalog(raw: unknown): NormalizedIcd {
  const src = (raw ?? {}) as Record<string, unknown>;
  const entryList = Array.isArray(raw) ? raw : Array.isArray(src.entries) ? src.entries : [];
  const ruleList = Array.isArray(src.rules) ? src.rules : [];
  const entries: InstitutionIcdEntry[] = [];
  const rules: InstitutionAppropriatenessRule[] = [];
  const seen = new Set<string>();
  const seenRules = new Set<string>();
  let dropped = 0;
  let duplicates = 0;
  for (const item of entryList) {
    const r = normalizeIcdEntry(item);
    if (!r.ok) { dropped++; continue; }
    const k = icdKey(r.value);
    if (seen.has(k)) { duplicates++; continue; }
    if (entries.length >= MAX_ICD_ENTRIES) { dropped++; continue; }
    seen.add(k);
    entries.push(r.value);
  }
  for (const item of ruleList) {
    const r = normalizeAppropriatenessRule(item);
    if (!r.ok) { dropped++; continue; }
    const k = ruleKey(r.value);
    if (seenRules.has(k)) { duplicates++; continue; }
    if (rules.length >= MAX_ICD_RULES) { dropped++; continue; }
    seenRules.add(k);
    rules.push(r.value);
  }
  entries.sort(compareIcdEntries);
  rules.sort(compareRules);
  return { entries, rules, dropped, duplicates };
}

/** Kural anahtarı: modalite + bölge + puan + gerekçe (terim sırasından bağımsız). */
export function ruleKey(r: Pick<InstitutionAppropriatenessRule, "modality" | "bodyPart" | "score" | "note" | "terms">): string {
  return [
    String(r.modality).toUpperCase(),
    clean(r.bodyPart).toUpperCase(),
    r.score,
    clean(r.note).toLocaleLowerCase("tr-TR"),
    [...r.terms].map((t) => t.toLocaleLowerCase("tr-TR")).sort().join("+"),
  ].join("|");
}

export function normalizeAppropriatenessRule(raw: unknown): IcdResult<InstitutionAppropriatenessRule> {
  const r = (raw ?? {}) as Record<string, unknown>;
  const modality = clean(r.modality).toUpperCase();
  if (!isCatalogModality(modality)) return fail("modalite-gecersiz");
  const score = Number(r.score);
  if (!Number.isInteger(score) || score < MIN_SCORE || score > MAX_SCORE) return fail("puan-gecersiz");
  const terms = normalizeTerms(r.terms ?? r.indications ?? r.term);
  if (!terms.ok) return fail(terms.code);
  const note = clean(r.note ?? r.rationale ?? "");
  if (note.length > MAX_RULE_NOTE) return fail("not-uzun");
  const bodyPart = clean(r.bodyPart ?? r.body_part ?? "").toUpperCase();
  if (bodyPart.length > 40) return fail("etiket-uzun");
  return {
    ok: true,
    value: {
      modality, bodyPart, score,
      note: note || `Kurum kuralı: ${modality} ${bodyPart || "genel"} · ${score}/9`,
      terms: terms.value,
    },
  };
}

/** Kararlı sıra: modalite → bölge (boş önce) → puan (yüksek önce) → gerekçe. */
export function compareRules(a: InstitutionAppropriatenessRule, b: InstitutionAppropriatenessRule): number {
  if (a.modality !== b.modality) return a.modality.localeCompare(b.modality, "tr");
  if (a.bodyPart !== b.bodyPart) {
    if (!a.bodyPart) return -1;
    if (!b.bodyPart) return 1;
    return a.bodyPart.localeCompare(b.bodyPart, "tr");
  }
  if (a.score !== b.score) return b.score - a.score;
  return a.note.localeCompare(b.note, "tr");
}

/** Katalog iki parçalıdır; panel ve API tek nesne taşır. */
export function emptyIcdCatalog(): InstitutionIcdCatalog {
  return { entries: [], rules: [] };
}

export function addIcdEntry(catalog: InstitutionIcdCatalog, raw: unknown): IcdResult<InstitutionIcdCatalog> {
  const r = normalizeIcdEntry(raw);
  if (!r.ok) return fail(r.code);
  const k = icdKey(r.value);
  if (catalog.entries.some((e) => icdKey(e) === k)) return fail("yinelenen");
  if (catalog.entries.length >= MAX_ICD_ENTRIES) return fail("sinir");
  const entries = [...catalog.entries, r.value].sort(compareIcdEntries);
  return { ok: true, value: { ...catalog, entries } };
}

export function removeIcdEntry(catalog: InstitutionIcdCatalog, raw: unknown): IcdResult<InstitutionIcdCatalog> {
  const code = normalizeIcdCode((raw as { code?: unknown })?.code ?? raw);
  const label = clean((raw as { label?: unknown })?.label ?? "");
  if (!code) return fail("kod-gecersiz");
  const key = label ? `${code}|${label.toLocaleLowerCase("tr-TR")}` : "";
  const entries = catalog.entries.filter((e) => (key ? icdKey(e) !== key : normalizeIcdCode(e.code) !== code));
  if (entries.length === catalog.entries.length) return fail("yinelenen");
  return { ok: true, value: { ...catalog, entries } };
}

export function addRule(catalog: InstitutionIcdCatalog, raw: unknown): IcdResult<InstitutionIcdCatalog> {
  const r = normalizeAppropriatenessRule(raw);
  if (!r.ok) return fail(r.code);
  const k = ruleKey(r.value);
  if (catalog.rules.some((x) => ruleKey(x) === k)) return fail("yinelenen");
  if (catalog.rules.length >= MAX_ICD_RULES) return fail("sinir");
  const rules = [...catalog.rules, r.value].sort(compareRules);
  return { ok: true, value: { ...catalog, rules } };
}

export function removeRule(catalog: InstitutionIcdCatalog, raw: unknown): IcdResult<InstitutionIcdCatalog> {
  const r = normalizeAppropriatenessRule(raw);
  if (!r.ok) return fail(r.code);
  const k = ruleKey(r.value);
  const rules = catalog.rules.filter((x) => ruleKey(x) !== k);
  if (rules.length === catalog.rules.length) return fail("yinelenen");
  return { ok: true, value: { ...catalog, rules } };
}

/**
 * Öneri listesi: **kurum kodları önce** (daha çok terim eşleşen önce), sonra
 * yerleşik yaklaşık eşleme. Aynı kod+etiket iki kez yazılmaz; kurum yazımı
 * korunur. Kaynak her satırda işaretlidir (`kurum` / `yerlesik`).
 */
export function suggestIcdWithInstitution(
  text: string,
  entries: InstitutionIcdEntry[],
  limit = SUGGESTION_LIMIT,
): IcdSuggestion[] {
  const out: IcdSuggestion[] = [];
  const seen = new Set<string>();
  const hits = new Map<InstitutionIcdEntry, number>();
  for (const e of entries) {
    const n = e.terms.reduce((acc, t) => acc + (termMatches(t, text) ? 1 : 0), 0);
    if (n > 0) hits.set(e, n);
  }
  const ordered = [...hits.entries()]
    .sort((a, b) => b[1] - a[1] || compareIcdEntries(a[0], b[0]));
  // Tekilleştirme **kod** üzerinden: aynı kod iki farklı etiketle iki kez
  // önerilmez (seçim listesinde gürültü olur); kurum yazımı korunur.
  for (const [e, n] of ordered) {
    const k = normalizeIcdCode(e.code);
    if (seen.has(k)) continue;
    seen.add(k);
    out.push({ code: e.code, label: e.label, hits: n, source: "kurum" });
    if (out.length >= limit) return out;
  }
  for (const s of suggestIcd10(text, limit)) {
    const k = normalizeIcdCode(s.code);
    if (seen.has(k)) continue;
    seen.add(k);
    out.push({ ...s, source: "yerlesik" });
    if (out.length >= limit) break;
  }
  return out;
}

/** Uygunluk için kural listesini `icd10.ts` biçimine indirger (saf aktarım). */
export function rulesForScoring(rules: InstitutionAppropriatenessRule[]): InstitutionRuleLike[] {
  return rules.map((r) => ({ modality: r.modality, bodyPart: r.bodyPart, terms: r.terms, score: r.score, note: r.note }));
}

/** Panel/uyarı özeti. */
export function icdCatalogSummary(catalog: InstitutionIcdCatalog): string {
  const { entries, rules } = catalog;
  if (entries.length === 0 && rules.length === 0) {
    return "Kurum kodlama veritabanı boş (yalnız yerleşik yaklaşık eşleme).";
  }
  const parts = [
    `${entries.length} kurum kodu`,
    `${rules.length} uygunluk kuralı`,
  ];
  const scored = rules.filter((r) => r.score >= 7).length;
  if (rules.length > 0) parts.push(`${scored} yüksek uygunluk (≥7)`);
  return parts.join(" · ");
}

/** Yönetim ekranı için gruplama: kodun ilk harfi (ICD-10 bölümü). */
export function groupIcdEntries(entries: InstitutionIcdEntry[]): Array<{ chapter: string; items: InstitutionIcdEntry[] }> {
  const map = new Map<string, InstitutionIcdEntry[]>();
  for (const e of [...entries].sort(compareIcdEntries)) {
    const ch = normalizeIcdCode(e.code).slice(0, 1) || "#";
    const arr = map.get(ch);
    if (arr) arr.push(e);
    else map.set(ch, [e]);
  }
  return [...map.entries()].map(([chapter, items]) => ({ chapter, items }));
}

/** Uygunluk kuralı gruplaması: modalite → bölge. */
export function groupRules(rules: InstitutionAppropriatenessRule[]): Array<{ modality: string; items: InstitutionAppropriatenessRule[] }> {
  const map = new Map<string, InstitutionAppropriatenessRule[]>();
  for (const r of [...rules].sort(compareRules)) {
    const arr = map.get(r.modality);
    if (arr) arr.push(r);
    else map.set(r.modality, [r]);
  }
  return [...map.entries()].map(([modality, items]) => ({ modality, items }));
}

/** Rapor/bası satırı: `S52.5 — Radius distali kırığı (yaklaşık eşleme)`. */
export function icdDisplayLine(s: Pick<IcdSuggestion, "code" | "label" | "source">): string {
  const tag = s.source === "kurum" ? "kurum kodu · yaklaşık eşleme" : "yaklaşık eşleme";
  return `${s.code} — ${s.label} (${tag})`;
}

/** Değişmez dürüstlük etiketi: öneriler kesin kodlama değildir. */
export const ICD_APPROX_LABEL = "Yaklaşık eşleme — kesin kodlama değildir; hekim onayı zorunlu.";
/** ACR/ICD tam tablolarının lisans sınırı (panelde görünür). */
export const ICD_LICENCE_NOTE =
  "ACR Appropriateness Criteria ve ICD-10 tam tabloları lisanslıdır; bu ekran yalnız kurumun kendi girdilerini tutar. Puanlar öneri niteliğindedir.";
