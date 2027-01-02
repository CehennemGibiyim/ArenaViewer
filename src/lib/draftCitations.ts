/**
 * Taslak izlenimin **kesit alıntıları** (r-style-cite).
 *
 * Neden: LLM (ya da kural) taslağı hangi bulguya/keside dayandığını söylemiyordu;
 * hekim taslağı denetlemek için metni kesitlerle elle eşleştiriyordu. Bu modül
 * alıntıyı **tahminle değil** doğrulanmış bulgu kaydından üretir:
 *
 *  - Bir bulgu yalnız şu durumda alıntılanır: (a) taslakta **kesit numarası**
 *    geçiyorsa (`Kesit 42`) ya da (b) bulgu etiketinin anlamlı sözcüklerinin
 *    çoğu taslakta geçiyorsa.
 *  - Eşleşmeyen bulgu **alıntılanmaz** (uydurma kesit yazılmaz); kaç bulgunun
 *    alıntılandığı ayrıca döner ki kapsam dürüstçe görünsün.
 *  - Aynı kesit iki kez yazılmaz; geçersiz kesit numarası (≤0, tam sayı değil)
 *    atlanır.
 *
 * Dürüst sınır: bu **tıbbi doğrulama değildir**, yalnız hangi metnin hangi
 * kayıtlı bulguya yüzeysel olarak denk düştüğünü gösterir. LLM taslağı bir
 * bulgunun sözcüklerini kullanmadan yazdıysa o bulgu alıntısız kalır.
 *
 * **Görüntü kanıtına bağlama (r-style-cite devamı):** bulgu bir `id` ve bir
 * `roi` bayrağıyla gelirse alıntı bunları taşır. `roi`, bulgunun cited
 * kesitte görüntü kutusu olduğunu söyler (bkz. `findingHasRoi`); arayüz
 * çipi o bulguyu etkinleştirip kutuyu vurgulayabilir. `id`/`roi` yoksa
 * alıntı yalnız kesit numarasıdır — eski davranış birebir korunur ve satır
 * biçimi değişmez (ROI'li alıntıda `(ROI)` eki çıkar).
 */

import { normalizeStyleText, STYLE_MATCH_STOPWORDS } from "./styleMatch";

export interface CiteFinding {
  label: string;
  slice: number;
  /** Bulguyu görüntü kodaki kayda bağlayan kimlik (görüntüde vurgulama için). */
  id?: string | null;
  /** Bulguda cited kesitte görüntü kutusu (ROI) var mı? Bkz. `findingHasRoi`. */
  roi?: boolean;
}

export interface Citation {
  label: string;
  slice: number;
  /** `kesit`: numara taslakta geçiyordu; `metin`: etiket sözcükleri geçiyordu. */
  via: "kesit" | "metin";
  /** `matchCitations` doldurur: bulgu kimliği (yoksa null). */
  id?: string | null;
  /** `matchCitations` doldurur: bulguda görüntü kutusu var mı? */
  roi?: boolean;
}

/**
 * Bulguda görüntü kutusu (ROI) var mı? — saf yardımcı.
 *
 * Kural görüntüleyicinin kutu seçim kuralıyla aynıdır: kesit kutusu
 * (`sliceBoxes[sliceIndex]`) varsa o, yoksa genel kutu (`bbox`) kullanılır.
 * Yani `bbox` doluysa kutu her kesitte görünür; `sliceBoxes` yalnız kendi
 * kesitinde görünür. İkisi de yoksa kanıt yalnız kesit numarasıdır.
 */
export function findingHasRoi(f: {
  bbox?: { x: number; y: number; w: number; h: number } | null;
  sliceIndex?: number;
  sliceBoxes?: Record<number, { x: number; y: number; w: number; h: number }>;
} | null | undefined): boolean {
  if (!f) return false;
  if (f.bbox) return true;
  const si = f.sliceIndex;
  return si !== undefined && Number.isInteger(si) && si >= 0 && !!f.sliceBoxes?.[si];
}

/** Bulgu kimliği: boşluk/etiket dışı metin yoksa null (çipse yalnız kesite gider). */
function usableId(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const t = v.trim();
  return t.length >= 1 && t.length <= 128 && !/\s/.test(t) ? t : null;
}

export interface CiteResult {
  text: string;
  citations: Citation[];
  /** Tek satır özet (`Kesit alıntıları: …`), alıntı yoksa boş. */
  line: string;
  cited: number;
  total: number;
  /** Alıntılananlardan görüntü kutusu taşıyanların sayısı (ROI'li). */
  withRoi: number;
  /** Hiçbir doğrulanmış bulguyla eşleşmeyen taslak cümle sayısı (r-genai). */
  uncitedSentences: number;
  groundedSentences: number;
  totalSentences: number;
}

export interface SentenceGrounding {
  total: number;
  grounded: number;
  uncited: number;
}

/**
 * Taslağın kaç cümlesi doğrulanmış bulgulara dayanıyor (yüzeysel denetim):
 * cümle, bulduğu kesit numarasını yazıyorsa ya da bulgu etiketinin anlamlı
 * sözcüklerinin çoğunluğunu taşıyorsa "dayalı" sayılır. Alıntı satırının
 * kendisi hesaptan düşülür. Bu tıbbi doğrulama değildir.
 */
export function sentenceGrounding(draft: string, findings: readonly CiteFinding[]): SentenceGrounding {
  const text = String(draft ?? "").replace(/\n+Kesit alıntıları:[^\n]*$/, "");
  const usable = (findings ?? [])
    .map((f) => ({ slice: usableSlice(f?.slice), tokens: citeTokens(shortLabel(String(f?.label ?? ""))) }))
    .filter((f) => f.slice !== null || f.tokens.length > 0);
  const sentences = text
    .split(/[.!?\n]+/)
    .map((s) => s.trim())
    .filter((s) => s.length >= 12 && s.split(/\s+/).filter(Boolean).length >= 3);
  let grounded = 0;
  for (const s of sentences) {
    const words = new Set(normalizeStyleText(s).split(" ").filter(Boolean));
    const slices = citedSlices(s);
    const hit = usable.some((f) => {
      if (f.slice !== null && slices.has(f.slice)) return true;
      if (f.tokens.length === 0) return false;
      const need = Math.max(1, Math.ceil(f.tokens.length * 0.6));
      return f.tokens.filter((t) => words.has(t)).length >= need;
    });
    if (hit) grounded++;
  }
  return { total: sentences.length, grounded, uncited: sentences.length - grounded };
}

const LABEL_MAX = 60;

function citeTokens(text: string): string[] {
  return normalizeStyleText(text)
    .split(" ")
    .filter((t) => t.length >= 3 && !STYLE_MATCH_STOPWORDS.has(t));
}

function shortLabel(label: string): string {
  const t = String(label ?? "").replace(/\s+/g, " ").trim();
  return t.length > LABEL_MAX ? `${t.slice(0, LABEL_MAX - 1)}…` : t;
}

/** Taslakta geçen `Kesit 42` / `kesit 42` / `Kesit: 42` numaraları. */
export function citedSlices(draft: string): Set<number> {
  const out = new Set<number>();
  // Türkçe büyük harf: `KESİT` / `Kesit` aynı sayılır (İ→i katlanır).
  const hay = String(draft ?? "")
    .replace(/[İIı]/g, "i")
    .toLowerCase();
  const re = /kesit\s*:?\s*(\d{1,5})/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(hay))) {
    const n = Number(m[1]);
    if (Number.isInteger(n) && n > 0) out.add(n);
  }
  return out;
}

function usableSlice(v: unknown): number | null {
  const n = Number(v);
  return Number.isInteger(n) && n > 0 && n <= 99999 ? n : null;
}

/** Taslak metnine hangi doğrulanmış bulgular denk düşüyor? */
export function matchCitations(draft: string, findings: readonly CiteFinding[]): Citation[] {
  const text = normalizeStyleText(draft);
  const words = new Set(text.split(" ").filter(Boolean));
  const slices = citedSlices(draft);
  const out: Citation[] = [];
  const seenSlice = new Set<number>();
  const seenLabel = new Set<string>();

  for (const f of findings ?? []) {
    const slice = usableSlice(f?.slice);
    const label = shortLabel(String(f?.label ?? ""));
    if (slice === null || !label) continue;
    const key = label.toLowerCase();
    if (seenLabel.has(key)) continue;

    const tokens = citeTokens(label);
    // Etiket tamamen durak sözcüklerden oluşuyorsa yalnız kesit numarasıyla eşleşir.
    const need = Math.max(1, Math.ceil(tokens.length * 0.6));
    const hits = tokens.filter((t) => words.has(t)).length;
    const viaText = tokens.length > 0 && hits >= need;
    const viaSlice = slices.has(slice);
    if (!viaText && !viaSlice) continue;
    if (seenSlice.has(slice)) continue;

    seenSlice.add(slice);
    seenLabel.add(key);
    out.push({ label, slice, via: viaSlice ? "kesit" : "metin", id: usableId(f.id), roi: f.roi === true });
  }
  return out;
}

/** `Kesit 42 — Posterobazal nodül; Kesit 31 — …` (+N kısaltması). */
export function citationLine(citations: readonly Citation[], max = 6): string {
  const list = citations ?? [];
  if (list.length === 0) return "";
  const shown = list.slice(0, Math.max(1, max));
  const parts = shown.map((c) => `Kesit ${c.slice} — ${shortLabel(c.label)}${c.roi ? " (ROI)" : ""}`);
  const rest = list.length - shown.length;
  return `Kesit alıntıları: ${parts.join("; ")}${rest > 0 ? `; +${rest} bulgu` : ""}`;
}

/**
 * Taslağa alıntı satırını ekler. Aynı satır zaten varsa ya da taslak kesitleri
 * kendisi yazıyorsa (`Kesit 42 …`) **tekrar yazılmaz** — butona iki kez basmak
 * metni şişirmez.
 */
export function appendCitations(
  draft: string,
  findings: readonly CiteFinding[],
  opts: { max?: number } = {},
): CiteResult {
  const text = String(draft ?? "");
  const citations = matchCitations(text, findings);
  const line = citationLine(citations, opts.max ?? 6);
  const already = line.length > 0 && text.includes(line);
  // Taslak kesitleri zaten kendisi yazıyorsa (`Kesit 42 …`) satırı tekrarlamayız;
  // eşleme yine `citations` ile döner (arayüzde çip olarak gösterilir).
  const explicit = citations.length > 0 && citations.every((c) => c.via === "kesit");
  const grounding = sentenceGrounding(text, findings);
  return {
    text: line.length === 0 || already || explicit ? text : `${text}${text.endsWith("\n") ? "" : "\n"}\n${line}`,
    citations,
    line,
    cited: citations.length,
    total: (findings ?? []).filter((f) => usableSlice(f?.slice) !== null).length,
    withRoi: citations.filter((c) => c.roi === true).length,
    uncitedSentences: grounding.uncited,
    groundedSentences: grounding.grounded,
    totalSentences: grounding.total,
  };
}
