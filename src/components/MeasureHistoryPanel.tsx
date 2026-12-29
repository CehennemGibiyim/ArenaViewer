"use client";

/**
 * Ölçüm geçmişi paneli (c-measure-history).
 *
 * Sunucudaki yapılandırılmış ölçümleri (`/api/measurements`) lezyon bazlı zaman
 * serisi olarak gösterir: çap/HU trendi, ilk–son değişim ve CSV indirme.
 * Veri sunucudan gelir; tarayıcı kaydı (localStorage) yalnız yedek yoldur.
 */
import { useEffect, useMemo, useState, useRef } from "react";
import {
  buildSeries, historyCsv, metricPoints, seriesSummary, sparkLine,
  type MeasurementRecord, type TrendMetric,
} from "@/lib/measureHistory";
import { useEscapeKey } from "@/lib/useEscapeKey";
import { useFocusTrap } from "@/lib/useFocusTrap";

interface Props {
  patientId: string;
  /** Panel her açıldığında artar; değişince liste yeniden çekilir. */
  refreshKey?: number;
  onClose: () => void;
}

export default function MeasureHistoryPanel({ patientId, refreshKey = 0, onClose }: Props) {
  const dialogRef = useRef<HTMLDivElement>(null);
  useFocusTrap(dialogRef);

  const [records, setRecords] = useState<MeasurementRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [msg, setMsg] = useState("");
  useEscapeKey(onClose);

  useEffect(() => {
    let live = true;
    void (async () => {
      try {
        const r = await fetch(`/api/measurements?patientId=${encodeURIComponent(patientId)}`, { credentials: "same-origin" });
        if (!r.ok) {
          const body = (await r.json().catch(() => ({}))) as { error?: string };
          if (live) setMsg(r.status === 401 ? "Oturum gerekli; ölçüm geçmişi sunucudan okunamadı." : body.error || `Sunucu hatası (${r.status}).`);
          if (live) setRecords([]);
          return;
        }
        const data = (await r.json()) as { measurements?: MeasurementRecord[] };
        if (live) {
          setRecords(Array.isArray(data.measurements) ? data.measurements : []);
          setMsg("");
        }
      } catch {
        if (live) setMsg("Sunucuya ulaşılamadı; geçmiş yüklenemedi.");
      } finally {
        if (live) setLoading(false);
      }
    })();
    return () => { live = false; };
  }, [patientId, refreshKey]);

  const series = useMemo(() => buildSeries(records), [records]);
  // Trend ölçütü: çap (mm), HU veya SUV. Eksik ölçütte nokta uydurulmaz.
  const [metric, setMetric] = useState<TrendMetric>("longMm");
  const metricLabel: Record<TrendMetric, string> = { longMm: "Çap (mm)", hu: "HU", suv: "SUV" };
  const hasMetric = useMemo(
    () => new Set(series.filter((s) => metricPoints(s.points, metric).length >= 2).map((s) => s.key)),
    [series, metric],
  );

  const downloadCsv = () => {
    const body = historyCsv(series);
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob(["\ufeff" + body], { type: "text/csv;charset=utf-8" }));
    a.download = `olcum-gecmisi-${patientId}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 3000);
  };

  return (
    <div ref={dialogRef} tabIndex={-1} className="fixed inset-0 z-[60] flex items-center justify-center bg-black/60 p-4" data-testid="measure-history-panel" role="dialog" aria-modal="true" aria-label="Sunucu ölçüm geçmişi">
      <div className="flex max-h-[85vh] w-full max-w-2xl flex-col overflow-hidden rounded-xl border border-[var(--t39)] bg-[var(--t05)] text-xs text-[var(--sl200)] shadow-2xl">
        <div className="flex items-center justify-between border-b border-[var(--t25)] px-4 py-2">
          <b className="text-sm text-[var(--sl100)]">Ölçüm geçmişi · sunucu</b>
          <div className="flex items-center gap-2">
            <button data-help-id="gecmis-csv-indir" onClick={downloadCsv} disabled={series.length === 0} className="cursor-pointer rounded border border-[var(--t39)] px-2 py-0.5 hover:bg-[var(--t26)] disabled:opacity-40">CSV indir</button>
            <button onClick={onClose} aria-label="Kapat" className="cursor-pointer rounded border border-[var(--t39)] px-2 py-0.5 hover:bg-[var(--t26)]">✕</button>
          </div>
        </div>
        <div className="min-h-0 flex-1 overflow-auto px-4 py-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="text-[10.5px] text-[var(--sl500)]">Hasta: {patientId} · {series.length} lezyon · {records.length} ölçüm</div>
            <label className="flex items-center gap-1 text-[10.5px] text-[var(--sl400)]">
              Trend ölçütü
              <select
                value={metric}
                onChange={(e) => setMetric(e.target.value as TrendMetric)}
                aria-label="Trend ölçütü"
                className="rounded border border-[var(--t34)] bg-[var(--t17)] px-1 py-0.5 text-[var(--sl100)]"
              >
                <option value="longMm">Çap (mm)</option>
                <option value="hu">HU</option>
                <option value="suv">SUV</option>
              </select>
            </label>
          </div>
          {loading && <div className="mt-3 text-[var(--sl400)]">Yükleniyor…</div>}
          {!loading && msg && <div className="mt-3 rounded border border-amber-400/40 bg-amber-400/10 px-2 py-1 text-[var(--ac-amber200)]">{msg}</div>}
          {!loading && !msg && series.length === 0 && (
            <div className="mt-3 rounded border border-[var(--t25)] px-2 py-2 text-[var(--sl400)]">
              Bu hasta için sunucuda kayıtlı ölçüm yok. Nodül takibi panelinde ölçüm eklenince otomatik yazılır.
            </div>
          )}
          {series.map((s) => (
            <div key={s.key} className="mt-2 rounded-lg border border-[var(--t25)] p-2">
              <div className="flex items-center justify-between gap-2">
                <b className="text-[var(--sl100)]">{s.label}{s.anatomy ? <span className="text-[var(--sl400)]"> · {s.anatomy}</span> : null}</b>
                <span className="text-[10px] text-[var(--sl500)]">{s.points.length} ölçüm{s.spanDays !== null ? ` · ${s.spanDays} gün` : ""}</span>
              </div>
              <div className="mt-1 flex items-center gap-3">
                {hasMetric.has(s.key) ? (
                  <svg viewBox="0 0 120 28" className="h-7 w-28 shrink-0" role="img" aria-label={`${s.label} ${metricLabel[metric]} trendi`}>
                    <polyline points={sparkLine(s.points, metric)} fill="none" stroke="#22d3ee" strokeWidth="1.5" />
                  </svg>
                ) : (
                  <span className="w-28 shrink-0 text-[10px] text-[var(--sl500)]">{metricLabel[metric]} için ≥2 kayıt yok</span>
                )}
                <div className="min-w-0 flex-1 truncate text-[11px] text-[var(--sl300)]">{seriesSummary(s)}</div>
              </div>
              <table className="mt-1 w-full text-left text-[11px]">
                <thead>
                  <tr className="text-[10px] uppercase tracking-wider text-[var(--sl500)]">
                    <th className="py-0.5 font-semibold">Tarih</th>
                    <th className="py-0.5 text-right font-semibold">Çap (mm)</th>
                    <th className="py-0.5 text-right font-semibold">HU</th>
                    <th className="py-0.5 text-right font-semibold">SUV</th>
                  </tr>
                </thead>
                <tbody>
                  {s.points.map((p) => (
                    <tr key={p.date} className="border-t border-[var(--t20)]">
                      <td className="py-0.5 text-[var(--sl300)]">{p.date}</td>
                      <td className="py-0.5 text-right font-mono text-[var(--sl200)]">{p.longMm.toFixed(1)}</td>
                      <td className="py-0.5 text-right font-mono text-[var(--sl400)]">{p.hu === null ? "—" : p.hu}</td>
                      <td className="py-0.5 text-right font-mono text-[var(--sl400)]">{p.suv === null ? "—" : p.suv}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ))}
          <div className="mt-2 text-[10px] leading-relaxed text-[var(--sl500)]">
            Kayıtlar hasta + tarih + lezyon adına göre tekildir; yeniden gönderim mükerrer nokta üretmez. Trend yalnız girilen
            ölçümlere dayanır; seçilen ölçütte en az iki kayıt yoksa çizgi çizilmez (nokta uydurulmaz). Klinik karar aracı değildir.
          </div>
        </div>
      </div>
    </div>
  );
}
