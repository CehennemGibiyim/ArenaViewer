/**
 * Taslak izlenimin hekim üslubuna **ölçülebilir** yakınlığı (r-genai).
 *
 * Neden: üslup uyumu bugüne kadar yalnız "LLM'e örnek ver" umuduydu; ne kadar
 * uyduğu ölçülmüyordu. Bu modül üretilen taslağı hekimin geçmiş (kimliksiz)
 * örnek cümlesiyle **sözcüksel/yapısal** olarak karşılaştırır.
 *
 * Dürüst sınırlar (UI'da da yazılır):
 *  - Bu bir **kalite ölçüsü değildir**: tıbbi doğruluk, eksiksizlik veya tanı
 *    uygunluğu hakkında hiçbir şey söylemez.
 *  - Yalnız **yüzeysel** benzerliktir (sözcük örtüşmesi, uzunluk, cümle uzunluğu,
 *    temkin kalıpları). Kısa örnekte güven düşer; örnek yoksa ölçüm yapılmaz.
 *  - Skor 0–100 arasıdır ama "geçti/kaldı" eşiği **değildir**; hekim kararını
 *    değiştirmez, yalnız taslağın ne kadar "başka bir hekim gibi" durduğunu
 *    gösterir.
 */

export const STYLE_MATCH_STOPWORDS = new Set([
  "ve", "ile", "bir", "bu", "da", "de", "için", "olan", "olarak", "gibi", "daha",
  "çok", "az", "var", "yok", "the", "and", "for", "with", "from", "that",
]);

/** Türkçe duyarlı küçük harf + noktalama temizliği. */
export function normalizeStyleText(v: unknown): string {
  return String(v ?? "")
    .replace(/[İIı]/g, "i")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function styleTokens(text: string): string[] {
  return normalizeStyleText(text)
    .split(" ")
    .filter((t) => t.length >= 3 && !STYLE_MATCH_STOPWORDS.has(t));
}

const jaccard = (a: Set<string>, b: Set<string>): number => {
  if (a.size === 0 || b.size === 0) return 0;
  let inter = 0;
  for (const t of a) if (b.has(t)) inter++;
  return inter / (a.size + b.size - inter);
};

const sentences = (text: string): string[] =>
  String(text ?? "").split(/[.!?…]+|\n+/).map((s) => s.trim()).filter((s) => s.length > 1);

const avgSentenceLen = (text: string): number => {
  const s = sentences(text);
  if (s.length === 0) return 0;
  return s.reduce((a, x) => a + normalizeStyleText(x).split(" ").filter(Boolean).length, 0) / s.length;
};

/** Temkin/öneri kalıpları: hekim üslubunun en belirgin yüzeyi. */
const HEDGES = ["klinik korelasyon", "onerilir", "degerlendirilmelidir", "suphe", "ayirici tani", "takip"];

const hedgeCount = (text: string): number => {
  const t = normalizeStyleText(text);
  return HEDGES.reduce((a, h) => a + (t.includes(h) ? 1 : 0), 0);
};

export type StyleVerdict = "yakin" | "orta" | "uzak";

export interface StyleMatch {
  /** 0–100; yüzeysel benzerlik (kalite değil). */
  score: number;
  verdict: StyleVerdict;
  /** Örnek güvenilirliği: sözcük sayısına göre düşük/orta/yüksek. */
  confidence: "dusuk" | "orta" | "yuksek";
  sampleTokens: number;
  draftTokens: number;
  /** Sözcük kümesi örtüşmesi (Jaccard, 0–1). */
  overlap: number;
  lengthRatio: number;
  sentenceDelta: number;
  hedgeDelta: number;
  /** İnsan-okur açıklama; UI'da aynen gösterilir. */
  note: string;
}

const round = (n: number, d = 2) => Math.round(n * 10 ** d) / 10 ** d;

/**
 * Taslak ile örnek arasındaki yüzeysel uyumu ölçer. Örnek boş/çok kısaysa
 * `null` döner — **ölçüm uydurulmaz**.
 */
export function evaluateStyleMatch(draft: string, sample: string): StyleMatch | null {
  const d = String(draft ?? "").trim();
  const s = String(sample ?? "").trim();
  if (d.length < 10 || s.length < 10) return null;
  const dt = styleTokens(d);
  const st = styleTokens(s);
  if (dt.length < 3 || st.length < 3) return null;

  const overlap = jaccard(new Set(dt), new Set(st));
  const lengthRatio = d.length / Math.max(1, s.length);
  const sentenceDelta = Math.abs(avgSentenceLen(d) - avgSentenceLen(s));
  const hedgeDelta = Math.abs(hedgeCount(d) - hedgeCount(s));

  // Bileşenler: örtüşme %50, uzunluk yakınlığı %20, cümle uzunluğu %20, temkin %10.
  const lengthFit = Math.max(0, 1 - Math.abs(Math.log(Math.max(0.05, lengthRatio))) / Math.log(3));
  const sentenceFit = Math.max(0, 1 - sentenceDelta / 20);
  const hedgeFit = Math.max(0, 1 - hedgeDelta / 4);
  const score = Math.round(100 * (0.5 * overlap + 0.2 * lengthFit + 0.2 * sentenceFit + 0.1 * hedgeFit));
  const verdict: StyleVerdict = score >= 70 ? "yakin" : score >= 50 ? "orta" : "uzak";
  const confidence = st.length >= 40 ? "yuksek" : st.length >= 20 ? "orta" : "dusuk";
  const note =
    `Üslup uyumu %${score} (${verdict === "yakin" ? "yakın" : verdict === "orta" ? "orta" : "uzak"}; ` +
    `örnek ${st.length} sözcük → güven ${confidence}). Sözcük örtüşmesi %${Math.round(overlap * 100)}; ` +
    `bu **kalite/doğruluk ölçüsü değildir**, yalnız yüzeysel benzerliktir.`;
  return {
    score,
    verdict,
    confidence,
    sampleTokens: st.length,
    draftTokens: dt.length,
    overlap: round(overlap, 3),
    lengthRatio: round(lengthRatio, 2),
    sentenceDelta: round(sentenceDelta, 1),
    hedgeDelta,
    note,
  };
}

/** Denetime yazılacak kimliksiz özet (metin taşımaz). */
export function styleMatchAudit(m: StyleMatch | null): { score: number; verdict: StyleVerdict; confidence: string } | null {
  return m ? { score: m.score, verdict: m.verdict, confidence: m.confidence } : null;
}
