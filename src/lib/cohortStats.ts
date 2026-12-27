/**
 * Kohort istatistikleri — saf fonksiyonlar (h-cohort kademesi).
 *
 * Kohort süzgeciyle eşleşen çalışmaların **anlam işleme** özeti: modalite,
 * bölge, durum, rapor durumu dağılımları, kesit sayısı ve triyaj skoru
 * özeti, tarih aralığı. Yalnızca de-identified manifest satırları üzerinde
 * çalışır (hasta adı/numarası yok); DB'ye/DICOM'a dokunmaz, karar test edilebilir.
 *
 * Gizlilik: istatistikler manifest alanlarından üretilir; hasta kimliği
 * içerirmiyorum. Bölge dağılımı serbest metinden türetilmiştir, kurum
 * sözlüğüne dayalı kategorizasyon değildir.
 */
import type { CohortManifestRow } from "./cohort";

export interface CohortStats {
  /** Toplam eşleşen çalışma sayısı (kırpma öncesi gerçek sayı). */
  total: number;
  /** Dışa aktarım üst sınırı aşıldı mı (istatistikler sınırlı koleksiyonda). */
  truncated: boolean;
  /** En erken çalışma tarihi (YYYY-MM-DD), yoksa boş. */
  dateFrom: string;
  /** En geç çalışma tarihi (YYYY-MM-DD), yoksa boş. */
  dateTo: string;
  /** Modalite başına çalışma sayısı (sıralanmış). */
  byModality: Record<string, number>;
  /** Bölge başına çalışma sayısı (ilk 20, squrtlanmıştır). */
  byBodyPart: { label: string; count: number }[];
  /** Çalışma durumu dağılımı. */
  byWorkStatus: Record<string, number>;
  /** Rapor durumu dağılımı. */
  byReportStatus: Record<string, number>;
  /** Kesit sayısı özeti. */
  slices: { total: number; min: number; max: number; median: number };
  /** Triyaj skoru özeti (0–1). */
  triage: { min: number; max: number; mean: number; high: number };
}

const TOP_BODY_PARTS = 20;

/** Satırlar üzerinden kohort istatistikleri üretir. */
export function computeCohortStats(rows: CohortManifestRow[], truncated: boolean): CohortStats {
  const total = rows.length;

  const dateFrom = rows.length ? rows.map((r) => r.studyDate).filter(Boolean).sort()[0] ?? "" : "";
  const dateTo = rows.length ? rows.map((r) => r.studyDate).filter(Boolean).sort().reverse()[0] ?? "" : "";

  const byModality: Record<string, number> = {};
  const byWorkStatus: Record<string, number> = {};
  const byReportStatus: Record<string, number> = {};
  const byBodyPartMap: Record<string, number> = {};

  const slices = rows.map((r) => r.sliceCount);
  const triages = rows.map((r) => r.triageScore);

  for (const r of rows) {
    byModality[r.modality] = (byModality[r.modality] ?? 0) + 1;
    byWorkStatus[r.workStatus] = (byWorkStatus[r.workStatus] ?? 0) + 1;
    const rs = r.reportStatus || "—";
    byReportStatus[rs] = (byReportStatus[rs] ?? 0) + 1;
    if (r.bodyPart) byBodyPartMap[r.bodyPart] = (byBodyPartMap[r.bodyPart] ?? 0) + 1;
  }

  const byBodyPart = Object.entries(byBodyPartMap)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, TOP_BODY_PARTS)
    .map(([label, count]) => ({ label, count }));

  const minSlices = slices.length ? Math.min(...slices) : 0;
  const maxSlices = slices.length ? Math.max(...slices) : 0;
  const sumSlices = slices.reduce((s, v) => s + v, 0);
  const medianSlices = slices.length
    ? (() => { const sorted = [...slices].sort((a, b) => a - b); const mid = Math.floor(sorted.length / 2); return sorted.length % 2 ? sorted[mid] : Math.round((sorted[mid - 1] + sorted[mid]) / 2); })()
    : 0;

  const minTriage = triages.length ? Math.min(...triages) : 0;
  const maxTriage = triages.length ? Math.max(...triages) : 0;
  const meanTriage = triages.length ? triages.reduce((s, v) => s + v, 0) / triages.length : 0;
  // Triyaj "yüksek": ≥0.5 (triyaj eşiği convention ile tutarlı).
  const highTriage = triages.filter((t) => t >= 0.5).length;

  return {
    total,
    truncated,
    dateFrom,
    dateTo,
    byModality,
    byBodyPart,
    byWorkStatus,
    byReportStatus,
    slices: { total: sumSlices, min: minSlices, max: maxSlices, median: medianSlices },
    triage: { min: Number(minTriage.toFixed(2)), max: Number(maxTriage.toFixed(2)), mean: Number(meanTriage.toFixed(2)), high: highTriage },
  };
}

/** İstatistikleri insan okur metin özetine çevirir (panel gösterimi için). */
export function cohortStatsSummary(s: CohortStats): string {
  if (s.total === 0) return "Eşleşen çalışma yok.";
  const parts: string[] = [];
  parts.push(`${s.total} çalışma`);
  if (s.truncated) parts.push("(üst sınır, istatistikler sınırlı koleksiyonda)");
  if (s.dateFrom || s.dateTo) parts.push(`${s.dateFrom || "…"} → ${s.dateTo || "…"}`);
  const mods = Object.entries(s.byModality).sort((a, b) => b[1] - a[1]).map(([m, n]) => `${m}:${n}`);
  if (mods.length) parts.push(mods.join(" "));
  parts.push(`toplam ${s.slices.total} kesit (ort ${s.slices.median}, ${s.slices.min}–${s.slices.max})`);
  parts.push(`triyaj ort ${s.triage.mean.toFixed(2)} (yüksek ${s.triage.high})`);
  return parts.join(" · ");
}
