"use client";

import { useEffect, useRef, useState } from "react";
import { apiFetch } from "@/lib/csrfClient";
import { useFocusTrap } from "@/lib/useFocusTrap";
import {
  summarizePriorCompare,
  pairDeltaText,
  lesionLabel,
  type PriorCompareSummary as Summary,
} from "@/lib/priorCompare";
import type { NoduleLike } from "@/lib/lesionTracking";

interface Props {
  /** Ana (güncel) seri — izlem tarihi bu seriden. */
  currentSeries: { patientId: string; patientName: string; studyDate: string };
  /** Karşılaştırma panelinde açılan önceki seri — bazal tarih bu seriden. */
  priorSeries: { patientId: string; studyDate: string };
  /** Panel kapatıldığında çağrılır. */
  onClose: () => void;
}

/**
 * Önceki tetkikle karşılaştırma — interval değişim özeti (a-prior).
 *
 * İki seri aynı hastaya ait ve farklı çalışma tarihlerinde ise hastanın
 * tracking kayıtlarını sunucuda çekip, bazal → izlem aralık değişimini
 * özetler: eşleşen lezyon çiftler Δ mm/Δ %, yeni/kaybolan sinyali, lenf
 * nodu tablosu. Tracking verisisi yoksa "ölçüm kayıtları yok" neutral
 * mesajı gösterir. Eşleştirme anatomi + konum kuralına dayalı; hekim
 * doğrulaması gerekir — klinik karar aracı değildir.
 */
export default function PriorCompareSummary({ currentSeries, priorSeries, onClose }: Props) {
  const [summary, setSummary] = useState<Summary | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const dialogRef = useRef<HTMLDivElement>(null);

  // Modal dialog — odak tuzağı + arka plan etkisizleştirme (erişilebilirlik).
  // Bileşen yalnız gösterildiğinde mount edilir (priorSummary && series),
  // bu yüzden tuzak mount süresince aktiftir.
  useFocusTrap(dialogRef);

  const samePatient = currentSeries.patientId === priorSeries.patientId;

  useEffect(() => {
    if (!samePatient) return;
    let live = true;
    void (async () => {
      setLoading(true);
      setError("");
      try {
        const r = await apiFetch(`/api/lesions?patientKey=${encodeURIComponent(currentSeries.patientId)}`);
        if (!r.ok) {
          if (live) setError("Tracking kayıtları yüklenemedi.");
          if (live) setLoading(false);
          return;
        }
        const d = (await r.json()) as { lesions?: Array<{ clientId: string; label: string; location: string; points: Array<{ date: string; diameterMm: number }> }> };
        const tracks: NoduleLike[] = (d.lesions ?? []).map((l) => ({
          id: l.clientId,
          label: l.label,
          location: l.location,
          points: l.points,
        }));
        const s = summarizePriorCompare({
          priorDate: priorSeries.studyDate,
          currentDate: currentSeries.studyDate,
          tracks,
        });
        if (live) setSummary(s);
      } catch {
        if (live) setError("Ağ hatası — tracking kayıtları çekilemedi.");
      } finally {
        if (live) setLoading(false);
      }
    })();
    return () => { live = false; };
  }, [samePatient, currentSeries.patientId, currentSeries.studyDate, priorSeries.studyDate]);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 print:hidden"
      role="presentation"
      onClick={onClose}
    >
      <div
        ref={dialogRef}
        className="flex max-h-[85vh] w-full max-w-2xl flex-col rounded-xl border border-[var(--t30)] bg-[var(--t08)] shadow-2xl"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        data-help-id="onceki-ozet" aria-label="Önceki tetkikle interval değişim özeti"
        tabIndex={-1}
      >
        <div className="flex items-center justify-between border-b border-[var(--t30)] px-4 py-2">
          <h2 className="text-sm font-black uppercase tracking-wide text-[var(--sl100)]">
            Önceki tetkikle interval değişim özeti
          </h2>
          <button type="button" onClick={onClose} className="cursor-pointer rounded px-2 py-0.5 text-xs text-[var(--sl500)] hover:bg-[var(--t20)] hover:text-white" aria-label="Kapat">✕</button>
        </div>

        <div className="flex-1 overflow-y-auto px-4 py-3 text-xs">
          <div className="mb-2 flex flex-wrap items-center gap-2 text-[10.5px] text-[var(--sl400)]">
            <span>İzlem: <b className="text-[var(--sl200)]">{currentSeries.patientName}</b> · {currentSeries.studyDate}</span>
            <span>·</span>
            <span>Bazal: {priorSeries.studyDate}</span>
          </div>

          {loading && samePatient && <div className="py-4 text-center text-[var(--sl500)]">Tracking kayıtları yükleniyor…</div>}

          {!loading && !samePatient && (
            <div className="rounded border border-amber-400/40 bg-amber-400/10 px-3 py-2 text-[11px] text-[var(--ac-amber200)]">
              İki seri farklı hastalara ait; interval değişimi değerlendirilmez.
            </div>
          )}

          {!loading && error && (
            <div className="rounded border border-amber-400/40 bg-amber-400/10 px-3 py-2 text-[11px] text-[var(--ac-amber200)]">{error}</div>
          )}

          {!loading && !error && summary && samePatient && (
            <>
              <div className="mb-3 rounded border border-cyan-400/30 bg-cyan-500/[0.06] px-3 py-2 text-[11px] text-[var(--sl300)]">
                {summary.note}
                {summary.intervalDays !== null && summary.intervalDays > 0 && (
                  <span className="ml-1 font-mono text-[10.5px] text-[var(--ac-cyan300)]">aralık {summary.intervalDays} gün</span>
                )}
              </div>

              {/* Eşleşen lezyon çiftleri */}
              {summary.pairs.length > 0 && (
                <div className="mb-3">
                  <h3 className="mb-1 text-[11px] font-bold uppercase tracking-wide text-[var(--sl500)]">Eşleşen lezyonlar (Δ mm)</h3>
                  <table className="w-full border-collapse text-left text-[11px]">
                    <thead className="bg-[var(--t10)] text-[var(--sl500)]">
                      <tr>
                        <th className="px-2 py-1 font-semibold">Lezyon</th>
                        <th className="px-2 py-1 font-semibold">Bölge</th>
                        <th className="px-2 py-1 text-right font-semibold">Bazal</th>
                        <th className="px-2 py-1 text-right font-semibold">İzlem</th>
                        <th className="px-2 py-1 text-right font-semibold">Δ</th>
                      </tr>
                    </thead>
                    <tbody>
                      {summary.pairs.map((p, i) => (
                        <tr key={`${p.label}-${i}`} className="border-t border-[var(--t20)]">
                          <td className="px-2 py-1 text-[var(--sl200)]">{p.label}</td>
                          <td className="px-2 py-1 text-[var(--sl400)]">{p.anatomy}</td>
                          <td className="px-2 py-1 text-right font-mono text-[var(--sl300)]">{p.fromMm === null ? "—" : `${p.fromMm.toFixed(1)}`}</td>
                          <td className="px-2 py-1 text-right font-mono text-[var(--sl300)]">{p.toMm === null ? "—" : `${p.toMm.toFixed(1)}`}</td>
                          <td className={`px-2 py-1 text-right font-mono ${p.deltaMm && p.deltaMm > 0 ? "text-[var(--ac-amber300)]" : p.deltaMm && p.deltaMm < 0 ? "text-[var(--ac-emerald300)]" : "text-[var(--sl400)]"}`}>
                            {pairDeltaText(p)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}

              {/* Yeni / kaybolan */}
              {(summary.result.newOnes.length > 0 || summary.result.disappeared.length > 0) && (
                <div className="mb-3 flex flex-wrap gap-2">
                  {summary.result.newOnes.length > 0 && (
                    <span className="rounded border border-rose-400/40 bg-rose-400/10 px-2 py-1 text-[10.5px] text-[var(--ac-rose200)]">
                      Yeni: {summary.result.newOnes.map((r) => lesionLabel(r)).join(", ")}
                    </span>
                  )}
                  {summary.result.disappeared.length > 0 && (
                    <span className="rounded border border-[var(--t35)] bg-[var(--t20)] px-2 py-1 text-[10.5px] text-[var(--sl400)]">
                      Görüntülenmedi: {summary.result.disappeared.map((r) => lesionLabel(r)).join(", ")}
                    </span>
                  )}
                </div>
              )}

              {/* Lenf nodları */}
              {summary.nodes.length > 0 && (
                <div className="mb-3">
                  <h3 className="mb-1 text-[11px] font-bold uppercase tracking-wide text-[var(--sl500)]">Lenf nodları (kısa eksen)</h3>
                  <div className="flex flex-wrap gap-1">
                    {summary.nodes.map((n) => (
                      <span
                        key={n.id}
                        className={`rounded border px-2 py-0.5 text-[10px] ${
                          n.category === "patolojik" ? "border-rose-400/50 text-[var(--ac-rose200)]"
                          : n.category === "takip" ? "border-amber-400/50 text-[var(--ac-amber200)]"
                          : "border-[var(--t35)] text-[var(--sl300)]"
                        }`}
                      >
                        {n.label} · {n.shortAxisMm === null ? "—" : `${n.shortAxisMm} mm`}
                      </span>
                    ))}
                  </div>
                </div>
              )}

              {/* Özet sayaçları */}
              <div className="flex flex-wrap gap-2 text-[10.5px] text-[var(--sl500)]">
                <span>Eşleşti: <b className="text-[var(--sl200)]">{summary.counts.matched}</b></span>
                <span>Yeni: <b className="text-[var(--ac-rose200)]">{summary.counts.new}</b></span>
                <span>Görüntülenmedi: <b className="text-[var(--sl300)]">{summary.counts.disappeared}</b></span>
              </div>

              <div className="mt-3 rounded border border-amber-400/30 bg-amber-400/5 px-3 py-2 text-[10px] leading-relaxed text-[var(--ac-amber200)]">
                Eşleştirme anatomi + konum metnine dayalı kuralıdır; aynı lezyonun takip edildiği hekim tarafından doğrulanmalıdır.
                Ölçümler radyolog tarafından yapılır. Klinik karar aracı değildir; sonuç radyoloji uzmanı tarafından değerlendirilmelidir.
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
