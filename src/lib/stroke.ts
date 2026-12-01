/**
 * İnme analiz yardımcıları: ASPECTS bölge skoru ve kural/bağlam tabanlı
 * perfüzyon özetleri (CTP).
 *
 * ÖNEMLİ: Bu modül **klinik karar aracı değildir** ve gerçek CTP yazılımı
 * (devolüsyon/deconvolution) değildir. Ölçümler hekimin belirlediği zaman-yoğunluk
 * eğrilerine dayalı basitleştirilmiş indekslerdir; tanı ve tedavi seçimi
 * radyolog/klinisyen sorumluluğundadır.
 */

// ─────────────── ASPECTS ───────────────

/** ASPECTS 10 bölgesi ( MCA territory, insular ribbon dahil). */
export const ASPECTS_REGIONS = [
  "caudate", "lentiform", "internalCapsule", "insularRibbon",
  "M1", "M2", "M3", "M4", "M5", "M6",
] as const;

export type AspectsRegion = (typeof ASPECTS_REGIONS)[number];

export const ASPECTS_LABELS: Record<AspectsRegion, string> = {
  caudate: "Caudatus",
  lentiform: "Lentiformis",
  internalCapsule: "İç kapsül",
  insularRibbon: "İnsüler bant",
  M1: "M1 (ön kortikal)",
  M2: "M2 (MDA ön temporal)",
  M3: "M3 (MDA arka temporal)",
  M4: "M4 (MDA parietal ön)",
  M5: "M5 (MDA parietal arka)",
  M6: "M6 (MDA oksipital)",
};

export interface AspectsResult {
  score: number;
  abnormal: string[];
  normal: string[];
  note: string;
}

/** ASPECTS: 10 üzerinden, anormal işaretli her bölge 1 puan düşer. */
export function aspectsScore(abnormal: readonly string[]): AspectsResult {
  const set = new Set(abnormal.filter((r) => (ASPECTS_REGIONS as readonly string[]).includes(r)));
  const score = 10 - set.size;
  const note =
    score >= 8
      ? "ASPECTS ≥8: geniş MDA alanında erken dönem lezyon sınırlı sayılabilir (seçilmiş hasta grubunda intrakanüler tedavi yanıtı ile korelasyon gösterilmiştir)."
      : score >= 6
        ? "ASPECTS 6–7: orta büyüklükte alan tutulumu."
        : "ASPECTS ≤5: geniş alan tutulumu; mortalite/morbidite riski artar.";
  return {
    score,
    abnormal: [...set],
    normal: ASPECTS_REGIONS.filter((r) => !set.has(r)),
    note: `${note} Skor yalnızca işaretlenen bölgelerden hesaplanır; bölge sınırlandırması radyologa aittir.`,
  };
}

/** Bölgelerin damar alanı kırılımı (rapor ve denetim için). */
export const ASPECTS_TERRITORY: Record<AspectsRegion, "derin-mca" | "insuler" | "kortikal-mca"> = {
  caudate: "derin-mca",
  lentiform: "derin-mca",
  internalCapsule: "derin-mca",
  insularRibbon: "insuler",
  M1: "kortikal-mca",
  M2: "kortikal-mca",
  M3: "kortikal-mca",
  M4: "kortikal-mca",
  M5: "kortikal-mca",
  M6: "kortikal-mca",
};

export const ASPECTS_TERRITORY_LABELS: Record<"derin-mca" | "insuler" | "kortikal-mca", string> = {
  "derin-mca": "Derin MDA (kaudat, lentiformis, iç kapsül)",
  insuler: "İnsüler bant",
  "kortikal-mca": "Kortikal MDA (M1–M6)",
};

export interface AspectsAssessment {
  /** Skor YALNIZCA 10 bölgenin tamamı değerlendirildiyse sayıdır; eksikse `null`. */
  score: number | null;
  /** Değerlendirilen bölgeler üzerinden geçici skor (eksikse 10'dan küçük tavan). */
  assessedScore: number;
  maxScore: number;
  assessedCount: number;
  complete: boolean;
  abnormal: AspectsRegion[];
  normal: AspectsRegion[];
  unassessed: AspectsRegion[];
  /** Tanınmayan/tekrarlanan girişler (sessizce yutulmaz). */
  invalid: string[];
  territories: Record<"derin-mca" | "insuler" | "kortikal-mca", { abnormal: number; total: number }>;
  band: "iyi" | "orta" | "geniş" | "belirsiz";
  note: string;
  text: string;
}

/**
 * ASPECTS değerlendirmesi — `aspectsScore`un **güvenli** sürümü.
 *
 * Fark: değerlendirilmemiş bölge "normal" sayılmaz. 10 bölgenin tamamı
 * işaretlenmedikçe `score` `null` döner ve metin "kesinleşmedi" yazar; böylece
 * eksik işaretleme yüksek skor gibi görünmez. Tanınmayan/tekrarlanan bölgeler
 * `invalid` listesinde raporlanır.
 */
export function aspectsAssessment(
  abnormal: readonly string[],
  assessed: readonly string[] = ASPECTS_REGIONS,
): AspectsAssessment {
  const known = new Set<string>(ASPECTS_REGIONS);
  const invalid: string[] = [];
  const seen = new Set<string>();
  const bad: AspectsRegion[] = [];
  for (const raw of abnormal) {
    if (!known.has(raw)) { invalid.push(String(raw)); continue; }
    if (seen.has(raw)) { invalid.push(`${raw} (tekrar)`); continue; }
    seen.add(raw);
    bad.push(raw as AspectsRegion);
  }
  const assessedSet = new Set<string>();
  for (const raw of assessed) {
    if (!known.has(raw)) { invalid.push(`değerlendirme: ${String(raw)}`); continue; }
    assessedSet.add(raw);
  }
  const assessedRegions = ASPECTS_REGIONS.filter((r) => assessedSet.has(r));
  const unassessed = ASPECTS_REGIONS.filter((r) => !assessedSet.has(r));
  const normal = assessedRegions.filter((r) => !seen.has(r));
  const assessedScore = Math.max(0, assessedRegions.length - bad.filter((r) => assessedSet.has(r)).length);
  const complete = unassessed.length === 0;
  const score = complete ? assessedScore : null;
  const territories = (Object.keys(ASPECTS_TERRITORY_LABELS) as (keyof typeof ASPECTS_TERRITORY_LABELS)[]).reduce(
    (acc, key) => {
      const regions = ASPECTS_REGIONS.filter((r) => ASPECTS_TERRITORY[r] === key);
      acc[key] = { abnormal: regions.filter((r) => seen.has(r)).length, total: regions.length };
      return acc;
    },
    {} as AspectsAssessment["territories"],
  );
  const band = score === null ? "belirsiz" : score >= 8 ? "iyi" : score >= 6 ? "orta" : "geniş";
  const base = complete
    ? aspectsScore(bad).note
    : `Skor kesinleşmedi: ${unassessed.length} bölge değerlendirilmedi (${unassessed.map((r) => ASPECTS_LABELS[r]).join(", ")}). ` +
      "Eksik bölge normal sayılmaz; tamamlanmadan ASPECTS raporlanmamalıdır.";
  const note = invalid.length ? `${base} Geçersiz giriş: ${invalid.join(", ")}.` : base;
  const text = [
    `ASPECTS: ${score === null ? "kesinleşmedi" : `${score}/10`}` +
      `${complete ? "" : ` (değerlendirilen ${assessedRegions.length}/10 bölgede geçici ${assessedScore})`}`,
    `Anormal: ${bad.length ? bad.map((r) => ASPECTS_LABELS[r]).join(", ") : "yok"}`,
    `Kırılım: ${(Object.keys(territories) as (keyof typeof territories)[]).map((k) => `${ASPECTS_TERRITORY_LABELS[k]} ${territories[k].abnormal}/${territories[k].total}`).join(" · ")}`,
    complete ? "" : `Değerlendirilmemiş: ${unassessed.map((r) => ASPECTS_LABELS[r]).join(", ")}`,
    "Skor yalnızca işaretlenen bölgelerden hesaplanır; bölge sınırlandırması ve nihai yorum radyologa aittir.",
  ].filter(Boolean).join("\n");
  return {
    score, assessedScore, maxScore: 10, assessedCount: assessedRegions.length, complete,
    abnormal: bad, normal, unassessed, invalid, territories, band, note, text,
  };
}

// ─────────────── CTP / perfüzyon indeksleri ───────────────

export interface TimeCurve {
  /** Saniye cinsinden örnekleme zamanları (artan) */
  t: number[];
  /** Bu zamanlardaki yoğunluk (HU) */
  v: number[];
}

export interface PerfusionIndex {
  /** Zirve yoğunluk farkı */
  peak: number;
  /** Zirveye kaç saniyede ulaşıldı */
  timeToPeakSec: number;
  /** Eğrinin altındaki alan (özet ölçü) */
  auc: number;
  /** Basit yerel faz kalanıyla yaklaşık MTT (saniye) */
  mttApproxSec: number | null;
}

/** Tek bir zaman-yoğunluk eğrisinin basit özellikleri. */
export function curveFeatures(c: TimeCurve): PerfusionIndex {
  const n = Math.min(c.t.length, c.v.length);
  if (n === 0) return { peak: 0, timeToPeakSec: 0, auc: 0, mttApproxSec: null };
  let peak = -Infinity;
  let iPeak = 0;
  for (let i = 0; i < n; i++) if (c.v[i] > peak) { peak = c.v[i]; iPeak = i; }
  let auc = 0;
  for (let i = 1; i < n; i++) {
    const dt = c.t[i] - c.t[i - 1];
    if (dt <= 0) continue;
    auc += ((c.v[i] + c.v[i - 1]) / 2) * dt;
  }
  // Residue yaklaşımı: MTT ≈ AUC/peak (AIF düzeltilmemiş basit versiyon)
  const mtt = peak > 0 ? auc / peak : null;
  return { peak, timeToPeakSec: c.t[iPeak], auc, mttApproxSec: mtt };
}

export interface CtpInput {
  /** Doku eğrisi */
  tissue: TimeCurve;
  /** Arter giriş fonksiyonu (AIF) eğrisi */
  aif: TimeCurve;
}

export interface CtpSummary {
  ttpTissueSec: number;
  mttApproxSec: number | null;
  /** Doku/AIF zirve oranı — basit CBF göstergesi */
  cbfRatio: number | null;
  /** Doku/AIF alan oranı — basit CBV göstergesi */
  cbvRatio: number | null;
  /** Tmax benzeri gecikme: AIF zirvesine göre doku zirve gecikmesi (saniye) */
  delaySec: number | null;
  coreLikely: boolean;
  penumbraLikely: boolean;
  caveat: string;
}

/**
 * CTP yamuklaştırması: doku eğrisi AIF'e göre gecikirirse penumbra adayı,
 * zirve çok düşükse core adayı olarak işaretlenir. Gerçek dekonvolüsyon DEĞİLDİR.
 */
export function ctpSummary(input: CtpInput): CtpSummary {
  const t = curveFeatures(input.tissue);
  const a = curveFeatures(input.aif);

  const delaySec = Math.abs(t.timeToPeakSec - a.timeToPeakSec) || null;
  const cbfRatio = a.peak > 0 ? t.peak / a.peak : null;
  const cbvRatio = a.auc > 0 ? t.auc / a.auc : null;
  const mttApproxSec = t.mttApproxSec !== null && a.mttApproxSec !== null ? Math.max(0, t.mttApproxSec - a.mttApproxSec) : null;

  const coreLikely = cbfRatio !== null && cbfRatio < 0.3;
  const penumbraLikely = delaySec !== null && delaySec > 6 && !coreLikely;

  return {
    ttpTissueSec: t.timeToPeakSec,
    mttApproxSec,
    cbfRatio,
    cbvRatio,
    delaySec,
    coreLikely,
    penumbraLikely,
    caveat:
      "Bu ölçümler basitleştirilmiş residue/gorunur eğri özellikleridir; gerçek CBF/CBV/MTT/Tmax için AIF seçimi, hareket düzeltmesi ve dekonvolüsyon gereklidir.",
  };
}

/** CSV satırı (inme protokol çıktısı için). */
export function strokeCsv(p: { aspects?: AspectsResult; ctp?: CtpSummary }): string {
  const rows: string[][] = [["İnme analizi", ""]];
  if (p.aspects) {
    rows.push(["ASPECTS", String(p.aspects.score)]);
    rows.push(["Anormal bölgeler", p.aspects.abnormal.join(", ") || "yok"]);
    rows.push(["Not", p.aspects.note]);
  }
  if (p.ctp) {
    rows.push(["Doku TTP (sn)", p.ctp.ttpTissueSec.toFixed(1)]);
    rows.push(["Gecikme (sn)", p.ctp.delaySec === null ? "" : p.ctp.delaySec.toFixed(1)]);
    rows.push(["CBF oranı", p.ctp.cbfRatio === null ? "" : p.ctp.cbfRatio.toFixed(2)]);
    rows.push(["CBV oranı", p.ctp.cbvRatio === null ? "" : p.ctp.cbvRatio.toFixed(2)]);
    rows.push(["Core adayı", p.ctp.coreLikely ? "evet" : "hayır"]);
    rows.push(["Penumbra adayı", p.ctp.penumbraLikely ? "evet" : "hayır"]);
  }
  return rows.map((r) => r.join(";")).join("\n");
}
