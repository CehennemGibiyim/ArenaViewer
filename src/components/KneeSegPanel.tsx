"use client";

/**
 * Diz MR segmentasyonu paneli (a-knee) — araştırma amaçlı.
 *
 * Yapılandırılan diz worker'ı ile 9 yapının (medial/
 * lateral menisküs, 4 kıkırdak, femur/tibia/patella kemiği) maskesini üretir:
 * mL hacimleri ve araştırma amaçlı rapor satırı. Diz DICOM dışa aktarımı kapalıdır.
 * **Yırtık tanısı konmaz.** Tıbbi cihaz değildir; radyoloji uzmanı onayı olmadan
 * klinik olarak kullanılamaz.
 */
import { useEffect, useState, useRef } from "react";
import type { SeriesData } from "@/lib/types";
import { useEscapeKey } from "@/lib/useEscapeKey";
import KneeDicomExportNotice from "./KneeDicomExportNotice";
import { DEEP_KNEE_MODEL_CARD } from "@/lib/modelCards";
import {
  kneeSegEligible,
  kneeSegSummaryText,
  kneeScan,
  kneeVolumeStats,
  splitKneeLabels,
  type KneeVolumeStat,
} from "@/lib/kneeSeg";
import { useFocusTrap } from "@/lib/useFocusTrap";

interface Props {
  series: SeriesData;
  onClose: () => void;
  /** Özet satırını rapora/akışa ekler. */
  onAddToFindings?: (text: string) => void;
  toast?: (m: string, ms?: number) => void;
}

export default function KneeSegPanel({ series, onClose, onAddToFindings }: Props) {
  const dialogRef = useRef<HTMLDivElement>(null);
  useFocusTrap(dialogRef);

  const [busy, setBusy] = useState(true);
  const [err, setErr] = useState("");
  const [storedStats, setStats] = useState<KneeVolumeStat[] | null>(null);
  const [elapsedMs, setElapsedMs] = useState(0);
  const [model, setModel] = useState("");
  const [resultSeries, setResultSeries] = useState<SeriesData | null>(null);
  const [cardOpen, setCardOpen] = useState(false);
  useEscapeKey(onClose);

  // Başlık ve hacim hesabı yalnızca bu çıkarım için işçiye gerçekten
  // gönderilen aralıkları kullanır. Bu, geometrinin doğru olduğunu kanıtlamaz.
  const [storedSpacing, setSpacing] = useState<[number, number, number] | null>(null);
  const spacing = resultSeries === series ? storedSpacing : null;
  const stats = resultSeries === series ? storedStats : null;
  const [dz, pyMm, pxMm] = spacing ?? [0, 0, 0];

  useEffect(() => {
    let cancelled = false;
    const controller = new AbortController();
    const t = setTimeout(() => {
      setBusy(true); setErr(""); setStats(null); setSpacing(null);
      void (async () => {
        try {
          const reason = kneeSegEligible(series);
          if (reason) { if (!cancelled) { setErr(`Uygun değil: ${reason}`); setBusy(false); } return; }
          const out = await kneeScan(series, controller.signal);
          if (cancelled) return;
          const m = splitKneeLabels(out.labels, out.dims);
          setResultSeries(series);
          setSpacing(out.spacing);
          setStats(kneeVolumeStats(m, out.spacing));
          setElapsedMs(out.elapsedMs);
          setModel(out.model);
          setBusy(false);
        } catch (e) {
          if (!cancelled) {
            setErr(e instanceof Error ? e.message : "Diz segmentasyonu çalıştırılamadı.");
            setBusy(false);
          }
        }
      })();
    }, 30);
    return () => { cancelled = true; clearTimeout(t); controller.abort(); };
  }, [series]);

  const totalMl = stats?.reduce((a, s) => a + s.ml, 0) ?? 0;

  return (
    <div ref={dialogRef} tabIndex={-1} className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4" data-help-id="diz-panel" data-testid="knee-seg-panel" role="dialog" aria-modal="true" aria-label="Diz MR segmentasyonu">
      <div className="flex max-h-[90vh] w-full max-w-3xl flex-col overflow-hidden rounded-xl border border-amber-400/40 bg-[var(--t05)] text-xs text-[var(--sl200)] shadow-2xl">
        <div className="flex items-center justify-between border-b border-[var(--t25)] px-4 py-2">
          <div>
            <div className="text-sm font-bold text-[var(--ac-amber300)]">🦴 Diz MR segmentasyonu — araştırma amaçlı</div>
            <div className="text-[10px] text-[var(--sl500)]">
              {series.description || series.modality} · {series.slices.length} kesit · {spacing ? `${pxMm.toFixed(4)}×${pyMm.toFixed(4)}×${dz.toFixed(4)} mm (işçiye gönderilen)` : "aralık bekleniyor"} · çalışan model kimliği doğrulanmadı
            </div>
          </div>
          <div className="flex items-center gap-2">
            {stats && spacing && onAddToFindings && (
              <button
                data-help-id="diz-rapora-ekle" onClick={() => onAddToFindings(kneeSegSummaryText(stats, { elapsedMs, model, spacing }))}
                className="cursor-pointer rounded border border-cyan-400/50 px-2 py-0.5 text-[var(--ac-cyan200)] hover:bg-cyan-400/10"
              >
                Rapora ekle
              </button>
            )}
            <button onClick={onClose} aria-label="Kapat" className="cursor-pointer rounded border border-[var(--t39)] px-2 py-0.5 hover:bg-[var(--t26)]">✕</button>
          </div>
        </div>

        <div className="min-h-0 flex-1 overflow-auto px-4 py-3">
          <div className="rounded border border-amber-400/50 bg-amber-400/10 px-2 py-1.5 text-[11px] leading-snug text-[var(--ac-amber200)]">
            ⚠ <b>Yırtık tanısı konmaz.</b> Bu araç anatomik yapıların (menisküs/kıkırdak/kemik) maskesinden tahmini hacim hesaplar.
            Tıbbi cihaz değildir; klinik karar için kullanılamaz. Hasta yönelimi ve fiziksel geometri çıkarımda doğrulanmamıştır;
            maske konumu ve hacimler hatalı olabilir. Araştırma çıktısını bağımsız geometri incelemesi olmadan kullanmayın.
          </div>

          {busy && <div className="mt-3 text-[var(--sl400)]">nnU-Net çıkarımı çalışıyor… (ilk çağrıda model yüklenir; CPU&apos;da dakikalar sürebilir — kapamayın)</div>}
          {!busy && err && <div className="mt-3 rounded border border-rose-400/40 bg-rose-400/10 px-2 py-1.5 text-[var(--ac-rose200)]">{err}</div>}

          {!busy && stats && (
            <>
              <table className="mt-3 w-full border-collapse text-[11px]">
                <thead>
                  <tr className="text-left text-[var(--sl500)]">
                    <th className="border-b border-[var(--t25)] py-1 pr-2">Yapı</th>
                    <th className="border-b border-[var(--t25)] py-1 pr-2 text-right">Tahmini hacim</th>
                    <th className="border-b border-[var(--t25)] py-1 pr-2 text-right">Voksel</th>
                    <th className="border-b border-[var(--t25)] py-1 text-right">Kesit</th>
                  </tr>
                </thead>
                <tbody>
                  {stats.map((s) => (
                    <tr key={s.id} className={s.voxels > 0 ? "text-[var(--sl200)]" : "text-[var(--sl600)]"}>
                      <td className="border-b border-[var(--t13)] py-1 pr-2">
                        <span className="mr-1.5 inline-block h-2 w-2 rounded-sm align-middle" style={{ background: s.id >= 5 && s.id <= 6 ? "#ff9f1c" : s.id >= 7 ? "#4cc9f0" : "#2ee6a8" }} />
                        {s.label}
                      </td>
                      <td className="border-b border-[var(--t13)] py-1 pr-2 text-right font-mono">{s.ml.toFixed(2)} mL</td>
                      <td className="border-b border-[var(--t13)] py-1 pr-2 text-right font-mono">{s.voxels.toLocaleString("tr-TR")}</td>
                      <td className="border-b border-[var(--t13)] py-1 text-right font-mono">{s.slices}</td>
                    </tr>
                  ))}
                </tbody>
                <tfoot>
                  <tr className="text-[var(--sl400)]">
                    <td className="py-1 pr-2 font-semibold">Toplam (maskelenen)</td>
                    <td className="py-1 pr-2 text-right font-mono font-semibold">{totalMl.toFixed(1)} mL</td>
                    <td className="py-1 pr-2"></td>
                    <td className="py-1"></td>
                  </tr>
                </tfoot>
              </table>

              <div className="mt-2 text-[10px] text-[var(--sl500)]">
                Süre: {(elapsedMs / 1000).toFixed(1)} sn · Model bilgisi: {model || "çalışan model kimliği doğrulanmadı"} · Bu çıktı için performans doğrulanmadı.
              </div>

              <KneeDicomExportNotice />
              <button data-help-id="diz-model-karti" onClick={() => setCardOpen((v) => !v)} className="mt-2 cursor-pointer rounded border border-[var(--t39)] px-2 py-1 text-[var(--sl300)] hover:bg-[var(--t26)]">
                {cardOpen ? "Model kartını gizle" : "Model kartını göster"}
              </button>
              {cardOpen && (
                <div className="mt-2 rounded border border-[var(--t25)] bg-[var(--t45)] p-2">
                  <div className="font-bold text-[var(--sl200)]">{DEEP_KNEE_MODEL_CARD.name}</div>
                  <div className="text-[10px] text-[var(--sl500)]">{DEEP_KNEE_MODEL_CARD.version}</div>
                  <div className="mt-1 text-[var(--sl300)]"><b>Amaçlanan kullanım:</b> {DEEP_KNEE_MODEL_CARD.intendedUse}</div>
                  <div className="mt-1 text-[var(--sl300)]"><b>Yöntem:</b> {DEEP_KNEE_MODEL_CARD.method}</div>
                  <ul className="mt-1 list-disc pl-4 text-[var(--sl400)]">
                    {DEEP_KNEE_MODEL_CARD.limitations.map((l) => <li key={l}>{l}</li>)}
                  </ul>
                  <div className="mt-1 text-[var(--ac-amber200)]/90"><b>Doğrulama:</b> {DEEP_KNEE_MODEL_CARD.validation}</div>
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
