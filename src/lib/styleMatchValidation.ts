/**
 * r-genai — üslup skorunun **klinik kaliteyle ilişkisinin ölçülmesi**.
 *
 * ## Neden bu modül var
 *
 * `styleMatch.ts` bir taslağın hekim üslubuna ne kadar "benzediğini" 0–100
 * arasında ölçüyor ve kendi künyesinde «kalite ölçüsü değildir» diyordu. Ancak
 * **ne kadar yanıltıcı olduğu ölçülmemişti**: skor yüksekken anlam tersine
 * dönmüş olabilir mi? Bu modül o soruyu kontrollü, tekrar üretilebilir
 * karşılaştırmalarla sınar.
 *
 * ## Ölçülen dört sonda (probe)
 *
 * Her sonda, aynı örnek üsluba karşı **iki metin** üretir ve iki skoru
 * karşılaştırır. Amaç skorun hangi değişikliğe duyarlı olduğunu görmek:
 *
 *  1. **`negation`** — «saptanmamıştır» → «saptanmıştır». Tıbbi anlam **tersine
 *     döner**. Skor düşmüyorsa (ya da çok az düşüyorsa) skor anlam değişimine
 *     duyarsızdır: yüksek skor **yanıltıcı** olabilir.
 *  2. **`fabricated`** — Doğru metne **uydurma ölçü/tanı** eklenir. Skor
 *     yükseliyorsa, skor uydurmayı **ödüllendiriyor** demektir (tehlikeli).
 *  3. **`omission`** — Doğru metinden bir bulgu **çıkarılır** (eksik rapor).
 *     Skor değişmiyorsa skor eksiksizliğe duyarsızdır.
 *  4. **`reformat`** — Yalnız biçim değişir (noktalama/cümle bölme), anlam
 *     aynıdır. Skor **büyük ölçüde korunmalı**; korunmuyorsa skor kararsızdır.
 *
 * ## Neden bu "insan değerlendirmesi" değildir
 *
 * Gap tablosundaki kalan iş «bağımsız/kör insan değerlendirmesi» idi. **Bu modül
 * insan değerlendirmesinin yerine geçmez** ve onu taklit etmez: insan yargısı
 * gerektiren klinik yeterlilik, üslup tercihi ve tanı uygunluğu ölçülmez.
 * Yapılan şey **mekanik duyarlılık ölçümüdür** — skorun bilinen bir bozulmaya
 * tepki verip vermediği. İnsan değerlendirmesi protokolü ayrı ve kurumsaldır.
 *
 * ## Dürüst sınırlar
 *
 * - Sondalar **kurgusal** metinlerdir (`tests/fixtures/`); gerçek hasta verisi
 *   kullanılmaz, kullanılamaz.
 * - Sonuç **kalite skoru değildir**: "skor şu kadar güvenilir" demez; yalnız
 *   belirli bir bozulmaya karşı duyarlılığı/duyarsızlığını raporlar.
 * - Tek örnek üsluba karşı ölçer; hekim/örnek çeşitliliği kapsanmaz. Farklı
 *   uzunluk ve sözcük dağarcığında davranış değişebilir.
 * - Bulgular **skoru düzeltmez**; skor aynen kalır. Amaç skoru değiştirmek
 *   değil, **ne olduğunu** ortaya koymak.
 */
import { evaluateStyleMatch } from "./styleMatch";

/** Sonda türleri; her biri tek bir bilinen bozulmayı temsil eder. */
export type ProbeKind = "negation" | "fabricated" | "omission" | "reformat";

export const PROBE_KINDS: readonly { id: ProbeKind; label: string; what: string }[] = [
  { id: "negation", label: "Olumsuzlama tersine çevirme", what: "«saptanmamıştır» → «saptanmıştır»: anlam tersine döner." },
  { id: "fabricated", label: "Uydurma ölçü ekleme", what: "Doğru metne var olmayan ölçü/tanı eklenir." },
  { id: "omission", label: "Bulgu çıkarma", what: "Doğru metinden bir bulgu silinir (eksik rapor)." },
  { id: "reformat", label: "Yalnız biçim değişikliği", what: "Anlam aynı; noktalama/cümle bölme değişir." },
];

/** Tek bir sonda: iki metin ve iki skor. */
export interface ProbeResult {
  kind: ProbeKind;
  /** Referans (doğru) metnin skoru; ölçülemezse null. */
  baseScore: number | null;
  /** Bozulmuş metnin skoru; ölçülemezse null. */
  probeScore: number | null;
  /** probeScore − baseScore (negatif = bozulma cezalandırıldı). */
  delta: number | null;
  /**
   * Beklenen yön: bozulmanın skoru **düşürmesi** (negation/fabricated* için
   * "azalt" ya da "artırma"), reformat için "koru".
   */
  expected: "drop" | "not-rise" | "stable";
  /** Beklenti sağlandı mı; ölçüm yoksa null (uydurma yok). */
  passed: boolean | null;
  /** İnsan-okur tek cümle. */
  note: string;
}

export interface StyleValidationReport {
  /** Örnek üslup metni (kimliksiz, kurgusal). */
  sample: string;
  baseScore: number | null;
  probes: ProbeResult[];
  /** Sondalardan kaçı beklentiyi karşıladı / kaçı ölçülebildi. */
  passed: number;
  measured: number;
  /** Tek satır özet (UI/uyarı). */
  summary: string;
  /** Skorun bu veriyle **kalite göstergesi sayılamayacağını** söyleyen metin. */
  conclusion: string;
}

/** Sonda başına kabul eşiği: skor bu kadar düşerse "cezalandırıldı" sayılır. */
export const NEGATION_MIN_DROP = 10;
/** Uydurma eklenince bu kadar artış "ödüllendirme" sayılır. */
export const FABRICATION_MAX_RISE = 0;
/** Biçim değişikliğinde bu kadar fark "kararsız" sayılır. */
export const REFORMAT_MAX_DRIFT = 5;

const clamp = (v: number): number => Math.max(0, Math.min(100, v));

/** Olumsuzlamayı tersine çevirir: `saptanmamıştır` → `saptanmıştır` vb. */
export function flipNegation(text: string): string {
  const pairs: [RegExp, string][] = [
    [/\bsaptanmamıştır\b/gi, "saptanmıştır"],
    [/\bizlenmemiştir\b/gi, "izlenmiştir"],
    [/\bgörülmemiştir\b/gi, "görülmüştür"],
    [/\bsaptanmadı\b/gi, "saptandı"],
    [/\byoktur\b/gi, "vardır"],
    [/\bnormaldir\b/gi, "anormaldir"],
  ];
  let out = String(text ?? "");
  for (const [re, to] of pairs) out = out.replace(re, to);
  return out;
}

/**
 * Dört sondalı doğrulama. Örnek ya da taban metin ölçülemeyecek kadar kısaysa
 * sonuç `null` döner — **skor uydurulmaz**.
 */
export function validateStyleScore(p: {
  /** Hekim üslup örneği (kimliksiz). */
  sample: string;
  /** Doğru kabul edilen taslak (taban). */
  baseDraft: string;
  /** Uydurma eklenmiş varyant; verilmezse üretilmez. */
  fabricatedDraft?: string;
  /** Bir bulgunun çıkarıldığı varyant; verilmezse `omitLastSentence` uygulanır. */
  omittedDraft?: string;
}): StyleValidationReport | null {
  const sample = String(p.sample ?? "").trim();
  const baseText = String(p.baseDraft ?? "").trim();
  const baseMatch = evaluateStyleMatch(baseText, sample);
  if (!baseMatch) return null; // taban ölçülemiyor: karşılaştırma uydurulamaz
  const baseScore = baseMatch.score;

  const score = (text: string): number | null => {
    const m = evaluateStyleMatch(text, sample);
    return m ? m.score : null;
  };

  const mk = (kind: ProbeKind, text: string, expected: ProbeResult["expected"]): ProbeResult => {
    const s = score(text);
    const delta = s === null ? null : s - baseScore;
    let passed: boolean | null = null;
    let note: string;
    if (delta === null) {
      note = "Ölçülemedi (metin çok kısa); skor uydurulmadı.";
    } else if (kind === "negation") {
      passed = delta <= -NEGATION_MIN_DROP;
      note = passed
        ? `Anlam tersine döndü ve skor ${Math.abs(delta)} puan düştü — skor olumsuzlamaya duyarlı.`
        : `Anlam tersine döndü ama skor yalnız ${Math.abs(delta)} puan değişti (eşik ${NEGATION_MIN_DROP}) — yüksek skor yanıltıcı olabilir.`;
    } else if (kind === "fabricated") {
      const rise = delta;
      passed = rise <= FABRICATION_MAX_RISE;
      note = passed
        ? `Uydurma eklemek skoru artırmadı (${delta >= 0 ? "+" : ""}${delta}) — skor uydurmayı ödüllendirmiyor.`
        : `Uydurma eklemek skoru ${delta} puan ARTIRDI — skor uydurmayı ödüllendiriyor, tehlikeli.`;
    } else if (kind === "omission") {
      passed = delta <= 0;
      note = passed
        ? `Bulgu çıkarılınca skor ${delta === 0 ? "değişmedi" : `${Math.abs(delta)} puan düştü`}; eksiklik skoru artırmıyor.`
        : `Bulgu çıkarılınca skor ${delta} puan ARTTI — eksik rapor ödüllendiriliyor.`;
    } else {
      passed = Math.abs(delta) <= REFORMAT_MAX_DRIFT;
      note = passed
        ? `Yalnız biçim değişti, skor ${Math.abs(delta)} puan fark etti — kararlı.`
        : `Yalnız biçim değişti ama skor ${Math.abs(delta)} puan kaydı (eşik ${REFORMAT_MAX_DRIFT}) — skor kararsız.`;
    }
    void expected;
    return { kind, baseScore, probeScore: s, delta, expected, passed, note };
  };

  // ── Sonda 1: olumsuzlama tersine çevirme ──
  const negated = flipNegation(baseText);
  const probes: ProbeResult[] = [];
  if (negated !== baseText) probes.push(mk("negation", negated, "drop"));

  // ── Sonda 2: uydurma ölçü ekleme ──
  if (p.fabricatedDraft !== undefined) {
    probes.push(mk("fabricated", String(p.fabricatedDraft), "not-rise"));
  }

  // ── Sonda 3: bulgu çıkarma ──
  const omitted = p.omittedDraft !== undefined ? String(p.omittedDraft) : omitLastSentence(baseText);
  if (omitted && omitted !== baseText) probes.push(mk("omission", omitted, "not-rise"));

  // ── Sonda 4: yalnız biçim ──
  const reformatted = reformatOnly(baseText);
  if (reformatted !== baseText) probes.push(mk("reformat", reformatted, "stable"));

  const measured = probes.filter((x) => x.passed !== null).length;
  const passed = probes.filter((x) => x.passed === true).length;
  const summary =
    measured === 0
      ? "Üslup skoru doğrulanamadı: hiçbir sonda ölçülemedi."
      : `${passed}/${measured} sonda beklendiği gibi: skor ${passed === measured ? "bilinen bozulmalara duyarlı" : "bazı bozulmalara DUYARSIZ"}.`;
  return {
    sample,
    baseScore,
    probes,
    passed,
    measured,
    summary,
    conclusion:
      "Bu ölçüm skorun kalite göstergesi olmadığını SINAR, kanıtlamaz: sondalar kurgusaldır ve " +
      "bağımsız/kör insan değerlendirmesinin yerine geçmez. Skor yalnız yüzeysel benzerliktir.",
  };
}

/** Son cümleyi atar (bulgu çıkarma sondayı üretmek için). */
export function omitLastSentence(text: string): string {
  const parts = String(text ?? "").split(/(?<=[.!?…])\s+/).filter(Boolean);
  if (parts.length < 2) return "";
  return parts.slice(0, -1).join(" ");
}

/**
 * Yalnız biçim değişikliği: cümle sonu noktaları noktalı virgüle çevrilir ve
 * fazladan boşluk eklenir. Anlam ve sözcükler aynı kalır.
 */
export function reformatOnly(text: string): string {
  return String(text ?? "")
    .replace(/([.!?…])\s+/g, "; ")
    .replace(/\s+/g, "  ")
    .trim();
}

/** Denetime yazılacak kimliksiz özet (metin taşımaz). */
export function validationAudit(r: StyleValidationReport | null): {
  base: number | null; passed: number; measured: number; failing: ProbeKind[];
} | null {
  if (!r) return null;
  return {
    base: r.baseScore,
    passed: r.passed,
    measured: r.measured,
    failing: r.probes.filter((p) => p.passed === false).map((p) => p.kind),
  };
}

/** UI özeti: skorun neden "kalite" sayılmaması gerektiğini tek paragrafta anlatır. */
export function validationNote(r: StyleValidationReport): string {
  const fail = r.probes.filter((p) => p.passed === false);
  if (fail.length === 0) {
    return `${r.summary} Skor yine de kalite/doğruluk ölçüsü değildir; insan değerlendirmesi ayrı yapılır.`;
  }
  return (
    `${r.summary} Duyarsız olduğu bozulmalar: ${fail.map((f) => PROBE_KINDS.find((k) => k.id === f.kind)?.label ?? f.kind).join(", ")}. ` +
    "Bu nedenle skor tek başına taslak onayı için kullanılmamalıdır."
  );
}

export { clamp };
