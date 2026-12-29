"use client";

/**
 * Koroner kalsiyum paneli (a-calcium).
 *
 * Gerçek piksellerden **eşik + 8-komşuluk bağlantı analizi** ile kalsifikasyon
 * odaklarını bulur, her odak için alan (mm²), tepe HU, Agatston ağırlığı ve skoru
 * üretir; toplam skor `structuredReport.agatston()` eşikleriyle sınıflanır.
 *
 * SINIR: eğitilmiş segmentasyon modeli ve damar merkez çizgisi takibi yoktur;
 * damar ataması kullanıcının ROI kutusundan gelir, DEXA korelasyonu yoktur.
 * Sonuç ön rapordur; hekim doğrulaması gerekir.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { SeriesData } from "@/lib/types";
import { useEscapeKey } from "@/lib/useEscapeKey";
import { useFocusTrap } from "@/lib/useFocusTrap";
import {
  detectCalciumLesions, calciumScanReportLine, centerBoxRoi,
  CALCIUM_THRESHOLD_HU, MIN_LESION_MM2,
  type CalciumScanResult, type CalciumVessel,
} from "@/lib/calciumDetect";

interface Props {
  series: SeriesData;
  /** Görüntüleyicide açık kesit (yerel tarama penceresi için). */
  slice?: number;
  onClose: () => void;
  onAddToFindings?: (text: string) => void;
}

const VESSELS: { id: Exclude<CalciumVessel, "diger">; label: string }[] = [
  { id: "LAD", label: "LAD (sol ön inen)" },
  { id: "LM", label: "LM (sol ana)" },
  { id: "LCx", label: "LCx (sirkumfleks)" },
  { id: "RCA", label: "RCA (sağ koroner)" },
];

const catTone = (category: string) => {
  if (category.startsWith("≥300") || category.startsWith("100")) return "text-[var(--ac-rose300)] border-rose-400/50 bg-rose-400/10";
  if (category.startsWith("10–99")) return "text-[var(--ac-amber300)] border-amber-400/50 bg-amber-400/10";
  if (category.startsWith("1–9")) return "text-[var(--ac-yellow200)] border-yellow-400/40 bg-yellow-400/10";
  return "text-[var(--ac-emerald300)] border-emerald-400/40 bg-emerald-400/10";
};

export default function CalciumPanel({ series, slice, onClose, onAddToFindings }: Props) {
  const dialogRef = useRef<HTMLDivElement>(null);
  useFocusTrap(dialogRef);
  useEscapeKey(onClose);

  const [vessel, setVessel] = useState<Exclude<CalciumVessel, "diger">>("LAD");
  const [roiOn, setRoiOn] = useState(true);
  const [roiW, setRoiW] = useState("60");
  const [roiH, setRoiH] = useState("60");
  const [cxPct, setCxPct] = useState("50");
  const [cyPct, setCyPct] = useState("50");
  const [scope, setScope] = useState<"series" | "local">("series");
  const [busy, setBusy] = useState(true);
  const [result, setResult] = useState<CalciumScanResult | null>(null);
  const [err, setErr] = useState("");

  const spacing = useMemo(() => {
    const px = series.pixelSpacingX && series.pixelSpacingX > 0 ? series.pixelSpacingX : series.pixelSpacing > 0 ? series.pixelSpacing : 1;
    const py = series.pixelSpacing > 0 ? series.pixelSpacing : px;
    const dz = series.sliceSpacing && series.sliceSpacing > 0 ? series.sliceSpacing : series.sliceThickness > 0 ? series.sliceThickness : 1;
    return { px, py, dz };
  }, [series]);

  const run = useCallback(() => {
    setBusy(true);
    setErr("");
    if (!series.slices || series.slices.length === 0) {
      setErr("Kalsiyum taraması için görüntü kesiti gerekir.");
      setResult(null);
      setBusy(false);
      return;
    }
    try {
      const num = (v: string, fallback: number) => {
        const n = Number(v.replace(",", "."));
        return Number.isFinite(n) && n > 0 ? n : fallback;
      };
      const wMm = num(roiW, 60);
      const hMm = num(roiH, 60);
      const center = {
        x: (Math.min(100, Math.max(0, num(cxPct, 50))) / 100) * series.width,
        y: (Math.min(100, Math.max(0, num(cyPct, 50))) / 100) * series.height,
      };
      const roi = centerBoxRoi(series.width, series.height, { w: wMm, h: hMm }, [spacing.py, spacing.px], center);
      const local = scope === "local" && typeof slice === "number";
      const r = detectCalciumLesions({
        slices: series.slices,
        width: series.width,
        height: series.height,
        pixelSpacingMm: [spacing.py, spacing.px],
        sliceThicknessMm: spacing.dz,
        rois: roiOn ? { [vessel]: roi } : undefined,
        sliceRange: local ? { from: slice - 10, to: slice + 10 } : undefined,
      });
      setResult(r);
    } catch {
      setErr("Tarama sırasında hata oluştu.");
      setResult(null);
    } finally {
      setBusy(false);
    }
  }, [series, spacing, roiOn, roiW, roiH, cxPct, cyPct, vessel, scope, slice]);

  useEffect(() => {
    // Ağır piksel taramasını ilk boyamadan sonra çalıştır.
    const t = setTimeout(run, 30);
    return () => clearTimeout(t);
  }, [run]);

  const addLine = () => {
    if (!result || !onAddToFindings) return;
    onAddToFindings(calciumScanReportLine(result, { vesselLabel: roiOn ? VESSELS.find((v) => v.id === vessel)?.label : undefined }));
  };

  const vesselChips = ["LM", "LAD", "LCx", "RCA"] as const;
  const shown = result?.lesions.slice(0, 15) ?? [];

  return (
    <div
      ref={dialogRef}
      tabIndex={-1}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4"
      data-testid="calcium-panel"
      role="dialog"
      aria-modal="true"
      data-help-id="kalsiyum-panel" aria-label="Koroner kalsiyum taraması"
    >
      <div className="flex max-h-[90vh] w-full max-w-3xl flex-col overflow-hidden rounded-xl border border-[var(--t39)] bg-[var(--t05)] text-xs text-[var(--sl200)] shadow-2xl">
        <div className="flex items-center justify-between border-b border-[var(--t25)] px-4 py-2">
          <div>
            <div className="text-sm font-bold text-[var(--sl100)]">Koroner kalsiyum · piksel taraması</div>
            <div className="text-[10px] text-[var(--sl500)]">
              {series.description || series.modality} · {series.width}×{series.height}×{series.slices.length} · {spacing.px.toFixed(2)}×{spacing.py.toFixed(2)}×{spacing.dz.toFixed(2)} mm
            </div>
          </div>
          <div className="flex items-center gap-2">
            {result && onAddToFindings && (
              <button data-help-id="kalsiyum-rapora-ekle" onClick={addLine} data-testid="calcium-add" className="cursor-pointer rounded border border-cyan-400/50 px-2 py-0.5 text-[var(--ac-cyan200)] hover:bg-cyan-400/10">Rapora ekle</button>
            )}
            <button onClick={onClose} aria-label="Kapat" className="cursor-pointer rounded border border-[var(--t39)] px-2 py-0.5 hover:bg-[var(--t26)]">✕</button>
          </div>
        </div>

        <div className="min-h-0 flex-1 overflow-auto px-4 py-3">
          <div className="grid gap-2 sm:grid-cols-2 md:grid-cols-4">
            <label className="text-[10px] text-[var(--sl500)]">Damar ROI
              <select value={roiOn ? vessel : ""} onChange={(e) => { if (!e.target.value) { setRoiOn(false); return; } setVessel(e.target.value as Exclude<CalciumVessel, "diger">); setRoiOn(true); }}
                className="mt-0.5 w-full rounded border border-[var(--t34)] bg-[var(--t10)] px-1 py-1 text-[11px] text-[var(--sl200)]">
                {VESSELS.map((v) => <option key={v.id} value={v.id}>{v.label}</option>)}
                <option value="">ROI yok (tüm kesit)</option>
              </select>
            </label>
            <label className="text-[10px] text-[var(--sl500)]">ROI boyutu (mm)
              <span className="mt-0.5 flex gap-1">
                <input value={roiW} onChange={(e) => setRoiW(e.target.value)} inputMode="decimal" aria-label="ROI genişliği mm" className="w-1/2 rounded border border-[var(--t34)] bg-[var(--t10)] px-1 py-1 text-[11px]" />
                <input value={roiH} onChange={(e) => setRoiH(e.target.value)} inputMode="decimal" aria-label="ROI yüksekliği mm" className="w-1/2 rounded border border-[var(--t34)] bg-[var(--t10)] px-1 py-1 text-[11px]" />
              </span>
            </label>
            <label className="text-[10px] text-[var(--sl500)]">ROI merkezi (%)
              <span className="mt-0.5 flex gap-1">
                <input value={cxPct} onChange={(e) => setCxPct(e.target.value)} inputMode="decimal" aria-label="ROI merkezi x yüzde" className="w-1/2 rounded border border-[var(--t34)] bg-[var(--t10)] px-1 py-1 text-[11px]" />
                <input value={cyPct} onChange={(e) => setCyPct(e.target.value)} inputMode="decimal" aria-label="ROI merkezi y yüzde" className="w-1/2 rounded border border-[var(--t34)] bg-[var(--t10)] px-1 py-1 text-[11px]" />
              </span>
            </label>
            <label className="text-[10px] text-[var(--sl500)]">Tarama kapsamı
              <select value={scope} onChange={(e) => setScope(e.target.value as "series" | "local")}
                className="mt-0.5 w-full rounded border border-[var(--t34)] bg-[var(--t10)] px-1 py-1 text-[11px] text-[var(--sl200)]">
                <option value="series">tüm seri</option>
                <option value="local">mevcut kesit ±10</option>
              </select>
            </label>
          </div>

          <div className="mt-1.5 flex flex-wrap items-center gap-2 text-[10px] text-[var(--sl500)]">
            <span>Eşik ≥{CALCIUM_THRESHOLD_HU} HU · en küçük odak {MIN_LESION_MM2} mm² · 8-komşuluk bağlantı · kenar şeridi {2} px dışlanır</span>
            <button data-help-id="kalsiyum-yeniden-tara" onClick={run} className="cursor-pointer rounded border border-[var(--t39)] px-2 py-0.5 text-[var(--sl200)] hover:bg-[var(--t26)]">Yeniden tara</button>
          </div>

          {busy && <div className="mt-2 text-[var(--sl400)]">Pikseller taranıyor…</div>}
          {!busy && err && <div className="mt-2 rounded border border-amber-400/40 bg-amber-400/10 px-2 py-1 text-[var(--ac-amber200)]">{err}</div>}

          {!busy && result && (
            <>
              <div className="mt-2 grid grid-cols-2 gap-2 md:grid-cols-4">
                <div className="rounded border border-[var(--t25)] p-2">
                  <div className="text-[var(--sl500)]">Agatston</div>
                  <div className="text-lg font-bold text-[var(--ac-cyan200)]" data-testid="calcium-total">{result.total}</div>
                </div>
                <div className="rounded border border-[var(--t25)] p-2">
                  <div className="text-[var(--sl500)]">Odak</div>
                  <div className="text-lg font-bold text-[var(--sl100)]">{result.lesions.length}</div>
                </div>
                <div className="rounded border border-[var(--t25)] p-2">
                  <div className="text-[var(--sl500)]">Kalsifiye hacim</div>
                  <div className="text-lg font-bold text-[var(--sl100)]">{result.volumeMm3 > 0 ? `${result.volumeMm3} mm³` : "—"}</div>
                </div>
                <div className="rounded border border-[var(--t25)] p-2">
                  <div className="text-[var(--sl500)]">Taranan kesit</div>
                  <div className="text-lg font-bold text-[var(--sl100)]">{result.slicesScanned}</div>
                </div>
              </div>

              <div className={`mt-2 rounded border p-2 ${catTone(result.category)}`} data-testid="calcium-category">
                <div className="font-bold">{result.category}</div>
                <div className="text-[11px] leading-relaxed">{result.advice}</div>
              </div>

              <div className="mt-2 flex flex-wrap gap-1.5 text-[10.5px]">
                {vesselChips.map((v) => (
                  <span key={v} className={`rounded border px-1.5 py-0.5 ${result.perVessel[v] ? "border-cyan-400/50 text-[var(--ac-cyan200)]" : "border-[var(--t30)] text-[var(--sl500)]"}`}>
                    {v} {result.perVessel[v] ?? 0}
                  </span>
                ))}
                <span className="text-[var(--sl500)]">damar bazlı skor (ROI ataması)</span>
              </div>

              <div className="mt-3 rounded border border-[var(--t25)] p-2">
                <div className="flex items-center justify-between">
                  <span className="text-[var(--sl400)]">Odaklar (ilk 15)</span>
                  <span className="text-[10px] text-[var(--sl500)]">{result.excluded.small} gürültü · {result.excluded.edge} kenar dışlandı</span>
                </div>
                {shown.length === 0 ? (
                  <div className="mt-1 text-[10.5px] text-[var(--sl500)]">Eşik üstünde skorlanabilir odak yok.</div>
                ) : (
                  <table className="mt-1 w-full text-left text-[10.5px]">
                    <thead className="text-[var(--sl500)]">
                      <tr><th className="font-normal">Kesit</th><th className="font-normal">Damar</th><th className="font-normal">Alan mm²</th><th className="font-normal">Tepe HU</th><th className="font-normal">Ağ.</th><th className="font-normal">Skor</th><th className="font-normal">Merkez</th></tr>
                    </thead>
                    <tbody>
                      {shown.map((l, i) => (
                        <tr key={`${l.z}-${i}`} className="border-t border-[var(--t15)] text-[var(--sl300)]">
                          <td>{l.z + 1}</td><td>{l.vessel}</td><td>{l.areaMm2.toFixed(2)}</td><td>{l.peakHu}</td><td>{l.weight}</td><td>{l.score}</td><td className="text-[var(--sl500)]">{l.centroid.x},{l.centroid.y}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </div>

              {result.warnings.length > 0 && (
                <ul className="mt-2 list-disc space-y-0.5 rounded border border-amber-400/30 bg-amber-400/5 py-1 pl-6 pr-2 text-[10px] text-[var(--ac-amber200)]">
                  {result.warnings.map((w) => <li key={w}>{w}</li>)}
                </ul>
              )}
            </>
          )}

          <div className="mt-3 rounded border border-amber-400/30 bg-amber-400/5 p-2 text-[10px] leading-relaxed text-[var(--ac-amber200)]">
            <b>Eşik tabanlı tarama, eğitilmiş model değildir:</b> damar ataması ROI kutusundan gelir, merkez çizgisi takibi yoktur;
            kaburga/kemik odakları kenar şeridiyle kısmen dışlanır. Skor kesit kalınlığına duyarlıdır, kontrastlı serilerde kullanılmaz.
            DEXA korelasyonu yoktur; ön rapor niteliğindedir, hekim doğrulaması gerekir.
          </div>
        </div>
      </div>
    </div>
  );
}
