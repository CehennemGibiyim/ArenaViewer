/**
 * Önceki tetkikle karşılaştırma (a-prior) — ölçüm farkı + interval değişim özeti.
 *
 * İki fark türü bir arada:
 * 1) **Finding düzeyi ölçüm farkı** — aynı kategoriden nicelli bir bulgunun
 *    çap/hacim ölçümünü geçmiş rapor kayıtlarıyla karşılaştırır, insan okunur
 *    bir fark cümlesi üretir.
 * 2) **Interval değişim özeti** — hastanın tracking kayıtları (nodül/lezyon
 *    ölçümleri) üzerinden, belirli iki çalışma tarihi (bazal → izlem) arasındaki
 *    değişimi özetler: eşleşen lezyon çiftler Δ mm/Δ %, yeni/kaybolan
 *    sinyali, lenf nodu tablosu.
 *
 * SINIR: Bu modül iki serinin piksel/kesit HİZALAMASINI (registration) yapmaz;
 * ölçüm karşılaştırması hizalamadan bağımsızdır, ROI eşlemesi otomatik
 * yapılmaz. Eşleştirme anatomi + konum kuralına dayalı yardımcıdır; klinik
 * karar radyologa aittir.
 */
import type { Finding, SavedReport } from "./types";
import {
  matchLesions,
  lesionsAt,
  lymphNodeTable,
  isLymphNode,
  type LymphNodeRow,
  type NoduleLike,
  type NodulePair,
  type TrackingResult,
} from "./lesionTracking";

// ─────────────── Finding düzeyi ölçüm farkı ───────────────

/**
 * Ölçüm farkı metninin sınırı. Görsel hizalama (registration) karşılaştırma
 * panelinde önceki seri seçilince **otomatik** denenir; «Hizala» ile yeniden
 * çalıştırılabilir (src/lib/registration.ts). Ölçüm karşılaştırması hizalamaya
 * bağlı değildir: iki tetkikin ölçümleri doğrudan karşılaştırılır, ROI eşlemesi
 * otomatik yapılmaz.
 */
export const PRIOR_COMPARE_NOTE = "Ölçüm karşılaştırması hizalamadan bağımsızdır; görsel hizalama önceki seri seçilince otomatik denenir, «Hizala» ile yenilenir.";

/** Önceki raporlarda, bu bulguyla aynı kategoriden nicelli bulgu. */
export function priorFinding(f: Finding, priors: SavedReport[]): { report: SavedReport; finding: Finding } | null {
  if (!f.metrics || f.category === "Sistem") return null;
  for (const r of priors) {
    const pf = r.findingsJson.find((x) => x.category === f.category && x.metrics && x.source !== "manual");
    if (pf?.metrics) return { report: r, finding: pf };
  }
  return null;
}

/**
 * Bulgunun geçmişe göre değişimi: "Önceki (12.03.2026): çap 5 → 8 mm (+3.0).
 * ...\" Not metni null ise karşılaştırılacak ölçüm yoktur.
 */
export function priorDelta(f: Finding, priors: SavedReport[]): string | null {
  const hit = priorFinding(f, priors);
  if (!hit) return null;
  const m = f.metrics!;
  const pm = hit.finding.metrics!;
  const parts: string[] = [];
  if (m.maxDiameterMm !== undefined && pm.maxDiameterMm !== undefined) {
    const d = m.maxDiameterMm - pm.maxDiameterMm;
    parts.push(`çap ${pm.maxDiameterMm.toFixed(0)} → ${m.maxDiameterMm.toFixed(0)} mm (${d >= 0 ? "+" : ""}${d.toFixed(1)})`);
  }
  if (m.volumeMl !== undefined && pm.volumeMl) {
    const pct = ((m.volumeMl - pm.volumeMl) / pm.volumeMl) * 100;
    parts.push(`hacim ${pm.volumeMl} → ${m.volumeMl} mL (${pct >= 0 ? "+" : ""}${pct.toFixed(0)}%)`);
  }
  if (!parts.length) return null;
  return `Önceki (${new Date(hit.report.createdAt).toLocaleDateString("tr-TR")}): ${parts.join(" · ")}. ${PRIOR_COMPARE_NOTE}`;
}

// ─────────────── Interval değişim özeti ───────────────

export const PRIOR_COMPARE_MAX_NODES = 10;

/** Karşılaştırmalı iki çalışma tarihi (YYYY-MM-DD). */
export interface PriorCompareInput {
  /** Önceki (bazal) çalışma tarihi. */
  priorDate: string;
  /** Güncel (izlem) çalışma tarihi. */
  currentDate: string;
  /** Hastanın tracking kayıtları (nodül/lezyon izleme). */
  tracks: NoduleLike[];
}

export interface PriorCompareSummary {
  /** Bazal çalışma tarihi. */
  baselineDate: string | null;
  /** İzlem (güncel) çalışma tarihi. */
  followUpDate: string | null;
  /** Aralık gün sayısı (bazal → izlem); tarihler geçersiz/eşitse null. */
  intervalDays: number | null;
  /** Eşleşme sonucu (eşleşen/yeni/kaybolan). */
  result: TrackingResult;
  /** Eşleşen lezyon çiftleri ölçüm farkı. */
  pairs: NodulePair[];
  /** En güncel lenf nodu tablosu. */
  nodes: LymphNodeRow[];
  /** Toplam eşleşen / yeni / kaybolan sayısı (özet gösterim için). */
  counts: { matched: number; new: number; disappeared: number };
  /** İnsan okur özet metni. */
  note: string;
}

const DAY = 86400000;

/**
 * Tarih string'ini normalizasyonu: DICOM/PACS'ten `YYYYMMDD` formatında
 * gelen çalışma tarihlerini `YYYY-MM-DD`'ye çevirir; zaten doğru format
 * olduğunda olduğu gibi döner. Boş/geçersizse boş döner.
 */
export function normalizeStudyDate(s: string): string {
  if (!s) return "";
  const compact = s.replace(/-/g, "").replace(/\D/g, "");
  if (compact.length >= 8) return `${compact.slice(0, 4)}-${compact.slice(4, 6)}-${compact.slice(6, 8)}`;
  return s;
}

function daysBetween(a: string, b: string): number | null {
  const d1 = new Date(`${a}T00:00:00Z`).getTime();
  const d2 = new Date(`${b}T00:00:00Z`).getTime();
  if (!Number.isFinite(d1) || !Number.isFinite(d2)) return null;
  const diff = Math.round((d2 - d1) / DAY);
  return diff >= 0 ? diff : null;
}

/**
 * Belirli iki çalışma tarihi arasındaki interval değişimi özetler.
 *
 * - Tarihlerden biri tracking kayıtlarında ölçüm yoksa boş karşılaştırma döner.
 * - Aynı tarihse aralık 0 değil, `null` (karşılaştırma gereksiz).
 * - Eşleştirme `matchLesions` kuralı ile yapılır; anatomi + konum metni esastır.
 */
export function summarizePriorCompare(input: PriorCompareInput): PriorCompareSummary {
  const priorDate = normalizeStudyDate(input.priorDate);
  const currentDate = normalizeStudyDate(input.currentDate);
  const tracks = input.tracks;
  const empty: TrackingResult = { matched: [], newOnes: [], disappeared: [], note: "Karşılaştırılacak ölçüm kayıtları yok." };

  const isValidDate = (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(new Date(`${s}T00:00:00Z`).getTime());
  if (!isValidDate(priorDate) || !isValidDate(currentDate)) {
    return {
      baselineDate: null, followUpDate: null, intervalDays: null,
      result: empty, pairs: [], nodes: [],
      counts: { matched: 0, new: 0, disappeared: 0 },
      note: "Geçerli bir çalışma tarihi girin (YYYY-MM-DD).",
    };
  }
  if (priorDate === currentDate) {
    return {
      baselineDate: priorDate, followUpDate: currentDate, intervalDays: 0,
      result: empty, pairs: [], nodes: [],
      counts: { matched: 0, new: 0, disappeared: 0 },
      note: "Karşılaştırılan çalışma tarihleri aynı; interval değişimi değerlendirilmez.",
    };
  }

  const baseline = lesionsAt(tracks, priorDate);
  const followUp = lesionsAt(tracks, currentDate);

  // Lenf nodu tablosu her durumda hesaplanır (en güncel ölçüm üzerinden).
  const nodes = lymphNodeTable(
    tracks.map((t) => {
      const latest = [...t.points].sort((a, b) => b.date.localeCompare(a.date))[0];
      return { id: t.id, anatomy: t.location || "", location: t.label, shortMm: latest?.diameterMm ?? null };
    }),
  )
    .filter((n) => isLymphNode(n.label))
    .sort((a, b) => (b.shortAxisMm ?? -1) - (a.shortAxisMm ?? -1))
    .slice(0, PRIOR_COMPARE_MAX_NODES);

  if (baseline.length === 0 && followUp.length === 0) {
    return {
      baselineDate: priorDate, followUpDate: currentDate, intervalDays: daysBetween(priorDate, currentDate),
      result: empty, pairs: [], nodes,
      counts: { matched: 0, new: 0, disappeared: 0 },
      note: `${priorDate} ve ${currentDate} tarihlerinde ölçüm kayıtları yok.`,
    };
  }
  if (baseline.length === 0) {
    return {
      baselineDate: priorDate, followUpDate: currentDate, intervalDays: daysBetween(priorDate, currentDate),
      result: { matched: [], newOnes: followUp, disappeared: [], note: "Önceki çalışmada ölçüm yok; tüm lezyonlar yeni görünür." },
      pairs: [], nodes,
      counts: { matched: 0, new: followUp.length, disappeared: 0 },
      note: `Önceki çalışmada (${priorDate}) ölçüm yok; izlemde ${followUp.length} lezyon görüntüleniyor.`,
    };
  }
  if (followUp.length === 0) {
    return {
      baselineDate: priorDate, followUpDate: currentDate, intervalDays: daysBetween(priorDate, currentDate),
      result: { matched: [], newOnes: [], disappeared: baseline, note: "İzlem çalışmasında ölçüm yok; bazal lezyonlar görünmüyor." },
      pairs: [], nodes,
      counts: { matched: 0, new: 0, disappeared: baseline.length },
      note: `İzlem çalışmasında (${currentDate}) ölçüm yok; bazaldaki ${baseline.length} lezyon görüntülenmiyor.`,
    };
  }

  const result = matchLesions(baseline, followUp);
  const pairs: NodulePair[] = result.matched.map((m) => {
    const from = m.baseline.longMm ?? null;
    const to = m.followUp.longMm ?? null;
    const delta = from !== null && to !== null ? Number((to - from).toFixed(1)) : null;
    const pct = from !== null && to !== null && from > 0 ? Number((((to - from) / from) * 100).toFixed(0)) : null;
    return { label: m.followUp.location, anatomy: m.followUp.anatomy, fromMm: from, toMm: to, deltaMm: delta, pctChange: pct };
  });

  const intervalDays = daysBetween(priorDate, currentDate);
  const parts: string[] = [`${priorDate} → ${currentDate}`];
  if (intervalDays !== null) parts.push(`aralık ${intervalDays} gün`);
  parts.push(`${result.matched.length} eşleşti`);
  if (result.newOnes.length) parts.push(`${result.newOnes.length} yeni`);
  if (result.disappeared.length) parts.push(`${result.disappeared.length} görüntülenmedi`);
  const note = parts.join(" · ") + ". Eşleştirme anatomi + konum kuralına dayalı; hekim tarafından doğrulanmalıdır.";

  return {
    baselineDate: priorDate,
    followUpDate: currentDate,
    intervalDays,
    result,
    pairs,
    nodes,
    counts: { matched: result.matched.length, new: result.newOnes.length, disappeared: result.disappeared.length },
    note,
  };
}

/** Lezyon ölçümünü (mm) insan okur cümleye çevirir — panel gösterimi için. */
export function pairDeltaText(p: NodulePair): string {
  if (p.deltaMm === null) return "ölçüm yok";
  const sign = p.deltaMm > 0 ? "+" : "";
  const pct = p.pctChange !== null ? ` (${p.pctChange >= 0 ? "+" : ""}${p.pctChange}%)` : "";
  return `${sign}${p.deltaMm.toFixed(1)} mm${pct}`;
}

/** Lezyon gruplama adını (anatomi + konum) basit metne çevirir. */
export function lesionLabel(r: Pick<{ anatomy: string; location: string }, "anatomy" | "location">): string {
  return `${r.anatomy}${r.location ? ` ${r.location}` : ""}`;
}
