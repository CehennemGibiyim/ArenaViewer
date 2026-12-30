"use client";

/**
 * Nükleer tıp paneli (a-nm).
 *
 * PET/SPECT serisinden (SuvInfo.factor ile) **eşik tabanlı MTV ve SUVpeak/SUVmean**
 * üretir; hekimin girdiği zaman-aktivite noktalarından **TIC** (wash-out / plato /
 * progresif) sınıflandırması yapar. TIC ve MTV, klinik karar aracı değildir;
 * mutlak kalibrasyon (doz, decay, atenüasyon) seri meta verisine bağlıdır.
 */
import { useMemo, useState, useRef } from "react";
import type { SeriesData } from "@/lib/types";
import {
  metabolicTumorVolume, mtvPerSlice, resolveSuvThreshold, sampleSuvVoxels, suvMeanAbove, ticCurve,
} from "@/lib/nuclear";
import { useEscapeKey } from "@/lib/useEscapeKey";
import { suvVariants, type Sex } from "@/lib/suvVariants";
import { suvPeakSphere } from "@/lib/suvPeakSphere";
import { useFocusTrap } from "@/lib/useFocusTrap";
import { apiFetch } from "@/lib/csrfClient";

interface Props {
  series: SeriesData;
  onClose: () => void;
  onAddToFindings?: (text: string) => void;
}

interface TicRow { t: string; v: string }

const patternTone: Record<string, string> = {
  washout: "text-[var(--ac-rose200)] border-rose-400/40 bg-rose-400/10",
  progressif: "text-[var(--ac-emerald200)] border-emerald-400/40 bg-emerald-400/10",
  plateau: "text-[var(--ac-amber200)] border-amber-400/40 bg-amber-400/10",
  yetersiz: "text-[var(--sl300)] border-[var(--t35)]",
};
const patternLabel: Record<string, string> = {
  washout: "wash-out", progressif: "progresif", plateau: "plato", yetersiz: "yetersiz veri",
};

export default function NuclearPanel({ series, onClose, onAddToFindings }: Props) {
  const dialogRef = useRef<HTMLDivElement>(null);
  useFocusTrap(dialogRef);

  useEscapeKey(onClose);
  const factor = series.suv?.factor ?? null;
  const [manualFactor, setManualFactor] = useState("");
  // SUVlbm/SUVbsa: boy ve cinsiyet DICOM'da yoksa elle girilebilir (hesap, tahmin gizlenmez).
  const [heightInput, setHeightInput] = useState<string>(
    series.suv?.heightCm ? String(series.suv.heightCm) : "",
  );
  const [sexSel, setSexSel] = useState<Sex>(series.suv?.sex ?? "unknown");
  const [mode, setMode] = useState<"mutlak" | "yuzde">("mutlak");
  const [thresholdInput, setThresholdInput] = useState("2.5");
  const [tic, setTic] = useState<TicRow[]>([
    { t: "60", v: "" }, { t: "120", v: "" }, { t: "300", v: "" },
  ]);
  // c-measure-history: SUV'lu ölçümü hasta geçmişine yazma
  const [histLabel, setHistLabel] = useState("PET lezyon");
  const [histMm, setHistMm] = useState("");
  const [histSuv, setHistSuv] = useState("");
  const [histBusy, setHistBusy] = useState(false);
  const [histMsg, setHistMsg] = useState("");
  const [histErr, setHistErr] = useState("");

  const effFactor = useMemo(() => {
    if (factor && factor > 0) return factor;
    const m = Number(manualFactor.replace(",", "."));
    return Number.isFinite(m) && m > 0 ? m : 0;
  }, [factor, manualFactor]);

  const suvVariantsInfo = useMemo(() => {
    const s = series.suv;
    if (!s || s.weightKg === undefined || s.doseBq === undefined || s.halfLifeS === undefined || s.deltaS === undefined) return null;
    const h = Number(heightInput.replace(",", "."));
    return suvVariants({
      weightKg: s.weightKg, heightCm: Number.isFinite(h) && h > 0 ? h : null, sex: sexSel,
      doseBq: s.doseBq, halfLifeS: s.halfLifeS, deltaS: s.deltaS,
    });
  }, [series.suv, heightInput, sexSel]);

  const spacingMm3 = useMemo(() => {
    const px = series.pixelSpacingX && series.pixelSpacingX > 0 ? series.pixelSpacingX : series.pixelSpacing > 0 ? series.pixelSpacing : 1;
    const py = series.pixelSpacing > 0 ? series.pixelSpacing : px;
    const dz = series.sliceSpacing && series.sliceSpacing > 0 ? series.sliceSpacing : series.sliceThickness > 0 ? series.sliceThickness : 1;
    return px * py * dz;
  }, [series]);

  /** Piksel/kesit aralığı (mm) — 1 cm³ küre için eksen bazında gerekir. */
  const spacingMm = useMemo(() => {
    const px = series.pixelSpacingX && series.pixelSpacingX > 0 ? series.pixelSpacingX : series.pixelSpacing > 0 ? series.pixelSpacing : 1;
    const py = series.pixelSpacing > 0 ? series.pixelSpacing : px;
    const dz = series.sliceSpacing && series.sliceSpacing > 0 ? series.sliceSpacing : series.sliceThickness > 0 ? series.sliceThickness : 1;
    return { x: px, y: py, z: dz };
  }, [series]);

  // SUV örnekleri (senkron; örnekleme 2 piksel / ≤64 kesit olduğu için hızlı).
  const sample = useMemo(() => {
    if (effFactor <= 0 || series.slices.length === 0) return null;
    return sampleSuvVoxels((z) => series.slices[z], series.width, series.height, series.slices.length, spacingMm3, { factor: effFactor });
  }, [effFactor, series, spacingMm3]);

  const threshold = useMemo(
    () => (sample ? resolveSuvThreshold(sample.values, mode, Number(thresholdInput.replace(",", "."))) : 0),
    [sample, mode, thresholdInput],
  );
  const mtv = useMemo(
    () => (sample ? metabolicTumorVolume(sample.values, sample.voxelMl, threshold) : null),
    [sample, threshold],
  );
  const meanAbove = useMemo(() => (sample ? suvMeanAbove(sample.values, threshold) : null), [sample, threshold]);
  // Kesit başına MTV kırılımı: aynı örneklem/eşik; toplam yukarıdaki MTV ile aynıdır.
  const mtvSlices = useMemo(
    () => (sample ? mtvPerSlice(sample.bySlice, sample.voxelMl, threshold) : null),
    [sample, threshold],
  );
  // SUVpeak (1 cm³ küre, EANM yaklaşımı): tam çözünürlükte, aday merkezler
  // üzerinde. Panel eskiden SUVpeak diye **tek voksel maksimumunu** gösteriyordu.
  const sphere = useMemo(() => {
    if (effFactor <= 0 || series.slices.length === 0) return null;
    return suvPeakSphere(
      { getSlice: (z) => series.slices[z], width: series.width, height: series.height, sliceCount: series.slices.length },
      spacingMm,
      { factor: effFactor },
    );
  }, [effFactor, series, spacingMm]);
  // Kullanıcı elle değiştirmediyse alan hesaplanan SUVpeak'i gösterir (uydurma değil).
  const suvValue = histSuv.trim()
    ? histSuv
    : sphere?.peak
      ? sphere.peak.suvPeak.toFixed(1)
      : mtv
        ? mtv.suvPeak.toFixed(1)
        : "";

  const saveHistory = async () => {
    setHistErr(""); setHistMsg("");
    if (!series.patientId) { setHistErr("Seride hasta kimliği yok; ölçüm geçmişe yazılamaz."); return; }
    const mm = Number(histMm.replace(",", "."));
    const suv = Number(suvValue.replace(",", "."));
    if (!Number.isFinite(mm) || mm <= 0 || mm > 500) { setHistErr("Çap 0–500 mm arasında olmalı (mm)."); return; }
    if (!Number.isFinite(suv) || suv < 0) { setHistErr("SUV negatif olamaz."); return; }
    setHistBusy(true);
    try {
      const r = await apiFetch("/api/measurements", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          entries: [{
            patientId: series.patientId,
            patientName: series.patientName,
            studyDate: series.studyDate,
            label: histLabel.trim() || "PET lezyon",
            anatomy: series.bodyPart,
            kind: "pet",
            longMm: mm,
            suv,
          }],
        }),
      });
      const d = (await r.json().catch(() => ({}))) as { ok?: boolean; saved?: number; error?: string };
      if (!r.ok || !d.ok) throw new Error(d.error ?? `Sunucu hatası (${r.status})`);
      setHistMsg(`${d.saved ?? 1} ölçüm sunucuya yazıldı. Aynı etiketi sonraki tetkikte de kullanın.`);
    } catch (e) {
      setHistErr(e instanceof Error ? e.message : "Ölçüm yazılamadı");
    } finally {
      setHistBusy(false);
    }
  };

  const ticResult = useMemo(() => {
    const t: number[] = [];
    const v: number[] = [];
    for (const r of tic) {
      const tn = Number(r.t.replace(",", "."));
      const vn = Number(r.v.replace(",", "."));
      if (Number.isFinite(tn) && Number.isFinite(vn) && r.v.trim()) { t.push(tn); v.push(vn); }
    }
    return ticCurve(t, v);
  }, [tic]);

  const addLine = () => {
    if (!mtv || !onAddToFindings) return;
    const ticPart = ticResult.pattern === "yetersiz" ? "" : ` TIC: ${patternLabel[ticResult.pattern]} (zirve ${ticResult.peakValue.toFixed(1)} @ ${ticResult.peakTimeSec} sn).`;
    // SUVlbm/SUVbsa varyantları: küre SUVmaks'ı (effFactor ile ölçekli) varyant çarpanına oranla.
    const rawMax = sphere?.peak && effFactor > 0 ? sphere.peak.suvMax / effFactor : null;
    const variantPart = rawMax !== null && suvVariantsInfo
      ? `${suvVariantsInfo.lbm.factor ? ` SUVlbm maks ${(rawMax * suvVariantsInfo.lbm.factor).toFixed(1)}` : ""}${suvVariantsInfo.bsa.factor ? ` SUVbsa maks ${(rawMax * suvVariantsInfo.bsa.factor).toFixed(1)}` : ""}`
      : "";
    onAddToFindings(
      `Nükleer tıp: SUV ≥${threshold} eşiğinde MTV ${mtv.mtvMl} mL${sphere?.peak ? `, SUVpeak ${sphere.peak.suvPeak.toFixed(1)} (1 cm³ küre, SUVmaks ${sphere.peak.suvMax.toFixed(1)})` : `, SUVmaks ${mtv.suvPeak.toFixed(1)}`}${meanAbove !== null ? `, SUVmean ${meanAbove}` : ""}.${variantPart}${ticPart} Eşik tabanlı ölçümdür; protokol ve kalibrasyon hekim denetimindedir.`,
    );
  };

  const noise = Math.max(1, ...(sample?.values.slice(0, 1) ?? [1]));

  return (
    <div ref={dialogRef} tabIndex={-1} className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4" data-help-id="nukleer-panel" data-testid="nuclear-panel" role="dialog" aria-modal="true" aria-label="Nükleer tıp analizi">
      <div className="flex max-h-[90vh] w-full max-w-3xl flex-col overflow-hidden rounded-xl border border-[var(--t39)] bg-[var(--t05)] text-xs text-[var(--sl200)] shadow-2xl">
        <div className="flex items-center justify-between border-b border-[var(--t25)] px-4 py-2">
          <div>
            <div className="text-sm font-bold text-[var(--sl100)]">Nükleer tıp · MTV / SUV / TIC</div>
            <div className="text-[10px] text-[var(--sl500)]">{series.description || series.modality} · {series.slices.length} kesit · SUV birimi {series.suv?.units || "bilinmiyor"}</div>
          </div>
          <div className="flex items-center gap-2">
            {mtv && onAddToFindings && (
              <button data-help-id="nukleer-rapora-ekle" onClick={addLine} className="cursor-pointer rounded border border-cyan-400/50 px-2 py-0.5 text-[var(--ac-cyan200)] hover:bg-cyan-400/10">Rapora ekle</button>
            )}
            <button onClick={onClose} aria-label="Kapat" className="cursor-pointer rounded border border-[var(--t39)] px-2 py-0.5 hover:bg-[var(--t26)]">✕</button>
          </div>
        </div>

        <div className="min-h-0 flex-1 overflow-auto px-4 py-3">
          {factor === null && (
            <div className="rounded border border-amber-400/40 bg-amber-400/10 px-2 py-1 text-[var(--ac-amber200)]">
              Seride SUV çarpanı yok ({series.suv?.note || "SuvInfo eksik"}). Ölçmek için piksel → SUV çarpanını elle girin.
              <input aria-label="SUV çarpanı (elle)" value={manualFactor} onChange={(e) => setManualFactor(e.target.value)} placeholder="çarpan" className="ml-2 w-24 rounded border border-[var(--t34)] bg-[var(--t17)] px-1.5 py-0.5 text-[var(--sl100)]" />
            </div>
          )}
          {/* SUV varyantları: SUVbw seriden; SUVlbm/SUVbsa boy+cinsiyet gerektirir. */}
          <div className="mt-2 rounded border border-[var(--t35)] bg-[var(--t09)] px-2 py-1.5" data-testid="suv-variants">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-bold text-[var(--sl200)]">SUV varyantları</span>
              <span className="text-[10px] text-[var(--sl500)]">{series.suv?.note || "SUVbw bilgisi yok"}</span>
            </div>
            <div className="mt-1 flex flex-wrap items-center gap-2 text-[10px] text-[var(--sl400)]">
              <label className="flex items-center gap-1">
                Boy (cm)
                <input value={heightInput} onChange={(e) => setHeightInput(e.target.value)} placeholder={series.suv?.heightCm ? String(series.suv.heightCm) : "ör. 175"} aria-label="Hasta boyu (cm)" className="w-16 rounded border border-[var(--t34)] bg-[var(--t17)] px-1.5 py-0.5 text-[var(--sl100)]" />
              </label>
              <label className="flex items-center gap-1">
                Cinsiyet
                <select value={sexSel} onChange={(e) => setSexSel(e.target.value as Sex)} aria-label="Hasta cinsiyeti" className="rounded border border-[var(--t34)] bg-[var(--t17)] px-1.5 py-0.5 text-[var(--sl100)]">
                  <option value="unknown">bilinmiyor</option>
                  <option value="M">erkek</option>
                  <option value="F">kadın</option>
                </select>
              </label>
              {series.suv?.heightAssumed === "m" && <span className="text-[var(--sl500)]">(DICOM boyu metre olarak yorumlandı)</span>}
            </div>
            {suvVariantsInfo ? (
              <ul className="mt-1 space-y-0.5 text-[10.5px] text-[var(--sl400)]">
                <li>SUVbw: <b className="text-[var(--sl200)]">{factor ? factor.toPrecision(3) : "—"}</b> çarpan</li>
                <li>SUVlbm: <b className="text-[var(--sl200)]">{suvVariantsInfo.lbm.factor ? suvVariantsInfo.lbm.factor.toPrecision(3) : "—"}</b> — {suvVariantsInfo.lbm.note}</li>
                <li>SUVbsa: <b className="text-[var(--sl200)]">{suvVariantsInfo.bsa.factor ? suvVariantsInfo.bsa.factor.toPrecision(3) : "—"}</b> — {suvVariantsInfo.bsa.note}</li>
              </ul>
            ) : (
              <p className="mt-1 text-[10.5px] text-[var(--sl500)]">Seride ağırlık/doz/yarı ömür/gecikme bilgisi yok; varyantlar hesaplanamaz.</p>
            )}
            <p className="mt-1 text-[10px] text-[var(--sl500)]">SUVlbm (Janmahasatian) ve SUVbsa (Du Bois) hesaplanmış değerlerdir; klinik karar için ölçüm değildir.</p>
            <p className="mt-1 text-[10px] text-[var(--sl500)]">
              SUV factor varsa pencere çubuğuna SUV ön ayarları eklenir (SUV 0–2,5 / 0–5 / 0–10 / 0–15); factor yoksa gösterilmez.
            </p>
          </div>

          {sample && sample.sampledVoxels === 0 && (
            <div className="mt-2 rounded border border-rose-400/40 bg-rose-400/10 px-2 py-1 text-[var(--ac-rose200)]">
              Seride pozitif piksel yok; SUV haritası oluşturulamadı.
            </div>
          )}

          {sample && sample.sampledVoxels > 0 && mtv && (
            <>
              <div className="mt-2 flex flex-wrap items-center gap-2">
                <span className="text-[var(--sl400)]">Eşik:</span>
                <select aria-label="Eşik modu (mutlak/yüzde)" value={mode} onChange={(e) => setMode(e.target.value as "mutlak" | "yuzde")} className="rounded border border-[var(--t34)] bg-[var(--t17)] px-1.5 py-0.5">
                  <option value="mutlak">mutlak SUV</option>
                  <option value="yuzde">maksimumun %</option>
                </select>
                <input value={thresholdInput} onChange={(e) => setThresholdInput(e.target.value)} aria-label="Eşik değeri" className="w-20 rounded border border-[var(--t34)] bg-[var(--t17)] px-1.5 py-0.5" />
                <span className="text-[var(--sl500)]">→ SUV ≥ {threshold}</span>
                <span className="ml-auto text-[10px] text-[var(--sl500)]">{sample.sliceStep} kesitte bir, {sample.pixelStride} pikselde bir örneklendi</span>
              </div>

              <div className="mt-2 grid grid-cols-2 gap-2 md:grid-cols-4">
                <div className="rounded border border-[var(--t25)] p-2"><div className="text-[var(--sl500)]">MTV</div><div className="text-lg font-bold text-[var(--ac-cyan200)]">{mtv.mtvMl} mL</div></div>
                <div className="rounded border border-[var(--t25)] p-2" data-testid="suvpeak-sphere">
                  <div className="text-[var(--sl500)]">SUVpeak (1 cm³ küre)</div>
                  <div className="text-lg font-bold text-[var(--sl100)]">{sphere?.peak ? sphere.peak.suvPeak.toFixed(2) : "—"}</div>
                  <div className="text-[9.5px] text-[var(--sl500)]">{sphere?.peak ? `SUVmaks ${sphere.peak.suvMax.toFixed(1)}` : sphere?.reason ?? "hesaplanamadı"}</div>
                </div>
                <div className="rounded border border-[var(--t25)] p-2"><div className="text-[var(--sl500)]">SUVmean (eşik üstü)</div><div className="text-lg font-bold text-[var(--sl100)]">{meanAbove ?? "—"}</div></div>
                <div className="rounded border border-[var(--t25)] p-2"><div className="text-[var(--sl500)]">Eşik üstü voksel</div><div className="text-lg font-bold text-[var(--sl100)]">{mtv.voxelCount.toLocaleString("tr-TR")}</div></div>
              </div>
              <div className="mt-1 text-[10.5px] leading-relaxed text-[var(--sl400)]">{mtv.advice}</div>
              {sphere?.peak && (
                <div className="mt-1 rounded border border-[var(--t25)] bg-[var(--t05)] px-2 py-1 text-[10px] leading-relaxed text-[var(--sl400)]" data-testid="suvpeak-note">
                  {sphere.peak.note}. Küre merkezi voksel ({sphere.peak.center.x}, {sphere.peak.center.y}, kesit {sphere.peak.center.z + 1}); yöntem EANM 1 cm³ küre yaklaşımıdır, tam 3B kaydırma değildir.
                </div>
              )}
              <div className="mt-1 text-[10px] text-[var(--sl500)]">Örneklenen voksel: {sample.sampledVoxels.toLocaleString("tr-TR")} · örnek hacmi {sample.voxelMl.toFixed(4)} mL · toplam ölçek {noise.toFixed(0)} (ilk SUV değerleri)</div>
              {mtvSlices && mtvSlices.positiveSlices > 0 && (
                <div className="mt-1 rounded border border-[var(--t25)] p-2" data-testid="mtv-per-slice">
                  <div className="text-[11px] font-bold text-[var(--sl200)]">Kesit başına MTV</div>
                  <p className="mt-0.5 text-[10px] leading-relaxed text-[var(--sl500)]">
                    {mtvSlices.sampledSlices} örneklenen kesitten {mtvSlices.positiveSlices} kesitte eşik üstü voksel var; toplam {mtvSlices.totalMl} mL
                    yukarıdaki MTV ile aynıdır (aynı örneklem ve eşik). Kesit no serinin z sırasıdır, anatomik konum değildir.
                  </p>
                  <ul className="mt-1 space-y-0.5 text-[10.5px]">
                    {mtvSlices.rows.slice(0, 12).map((r) => (
                      <li key={r.sliceIndex} className="flex flex-wrap gap-x-3 gap-y-0.5">
                        <span className="font-bold text-[var(--sl200)]">kesit {r.sliceIndex + 1}</span>
                        <span className="text-[var(--sl400)]">{r.volumeMl.toFixed(2)} mL</span>
                        <span className="text-[var(--sl500)]">{r.voxelCount.toLocaleString("tr-TR")} voksel</span>
                        <span className="text-[var(--sl500)]">SUVmaks {r.suvMax.toFixed(1)}</span>
                        {r.suvMeanAbove !== null && <span className="text-[var(--sl500)]">SUVmean {r.suvMeanAbove}</span>}
                      </li>
                    ))}
                    {mtvSlices.rows.length > 12 && <li className="text-[var(--sl500)]">… ve {mtvSlices.rows.length - 12} kesit daha</li>}
                  </ul>
                </div>
              )}
            </>
          )}

          <div className="mt-3 rounded border border-cyan-400/30 bg-cyan-400/5 p-2" data-testid="pet-measure-history">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <b className="text-[var(--sl200)]">SUV ölçümünü geçmişe yaz</b>
              <span className="text-[10px] text-[var(--sl500)]">{series.patientId ? `hasta ${series.patientId}` : "hasta kimliği yok"}</span>
            </div>
            <p className="mt-1 text-[10px] leading-relaxed text-[var(--sl400)]">
              Lezyon çapı (mm) ve SUV değeri hasta geçmişine yazılır; trend panelinde aynı etiketle eşleşir.
              SUV değeri kullanıcı tarafından doğrulanmalıdır.
            </p>
            <div className="mt-1.5 flex flex-wrap items-end gap-2 text-[10.5px]">
              <label className="flex flex-col gap-0.5">
                Etiket
                <input value={histLabel} onChange={(e) => setHistLabel(e.target.value)} maxLength={128} aria-label="Lezyon etiketi" className="w-40 rounded border border-[var(--t34)] bg-[var(--t17)] px-1.5 py-0.5 text-[var(--sl100)]" />
              </label>
              <label className="flex flex-col gap-0.5">
                Çap (mm)
                <input value={histMm} onChange={(e) => setHistMm(e.target.value)} inputMode="decimal" aria-label="Lezyon çapı (mm)" className="w-20 rounded border border-[var(--t34)] bg-[var(--t17)] px-1.5 py-0.5 text-[var(--sl100)]" />
              </label>
              <label className="flex flex-col gap-0.5">
                SUV
                <input value={suvValue} onChange={(e) => setHistSuv(e.target.value)} inputMode="decimal" aria-label="SUV değeri" className="w-20 rounded border border-[var(--t34)] bg-[var(--t17)] px-1.5 py-0.5 text-[var(--sl100)]" />
              </label>
              <button
                type="button"
                data-help-id="nukleer-gecmise-yaz" onClick={() => void saveHistory()}
                disabled={histBusy || !series.patientId || !histMm.trim()}
                className="cursor-pointer rounded bg-cyan-500 px-2.5 py-1 font-bold text-[var(--sl950)] hover:bg-cyan-400 disabled:cursor-not-allowed disabled:opacity-50"
              >{histBusy ? "Yazılıyor…" : "☁ Geçmişe yaz"}</button>
            </div>
            {!series.patientId && <p className="mt-1 text-[10px] text-[var(--ac-amber300)]">Hasta kimliği olmadan kayıt yazılmaz; trend eşleşmesi buna bağlıdır.</p>}
            {histMsg && <p className="mt-1 text-[10.5px] text-[var(--ac-emerald300)]" role="status">✓ {histMsg}</p>}
            {histErr && <p className="mt-1 text-[10.5px] text-[var(--ac-rose300)]" role="alert">{histErr}</p>}
          </div>

          <div className="mt-3 rounded border border-[var(--t25)] p-2">
            <div className="flex items-center justify-between">
              <b className="text-[var(--sl200)]">Zaman-aktivite eğrisi (TIC)</b>
              <button data-help-id="tic-nokta-ekle" onClick={() => setTic((r) => [...r, { t: "", v: "" }])} className="cursor-pointer rounded border border-[var(--t39)] px-2 py-0.5 hover:bg-[var(--t26)]">+ nokta</button>
            </div>
            <div className="mt-1 space-y-1">
              {tic.map((r, i) => (
                <div key={i} className="flex items-center gap-1">
                  <span className="w-6 text-[var(--sl500)]">#{i + 1}</span>
                  <input value={r.t} onChange={(e) => setTic((rows) => rows.map((x, k) => (k === i ? { ...x, t: e.target.value } : x)))} placeholder="sn" aria-label={`${i + 1}. nokta zamanı (sn)`} className="w-20 rounded border border-[var(--t34)] bg-[var(--t17)] px-1.5 py-0.5" />
                  <input value={r.v} onChange={(e) => setTic((rows) => rows.map((x, k) => (k === i ? { ...x, v: e.target.value } : x)))} placeholder="SUV/aktivite" aria-label={`${i + 1}. nokta değeri`} className="w-28 rounded border border-[var(--t34)] bg-[var(--t17)] px-1.5 py-0.5" />
                  {tic.length > 3 && (
                    <button data-help-id="tic-nokta-sil" onClick={() => setTic((rows) => rows.filter((_, k) => k !== i))} aria-label={`${i + 1}. noktayı sil`} className="cursor-pointer text-[var(--ac-rose300)]">✕</button>
                  )}
                </div>
              ))}
            </div>
            <div className={`mt-2 rounded border p-2 ${patternTone[ticResult.pattern]}`}>
              <div className="font-bold">{patternLabel[ticResult.pattern]}</div>
              <div className="text-[11px] leading-relaxed">{ticResult.advice}</div>
              <div className="mt-0.5 text-[10px]">
                zirve {ticResult.peakValue.toFixed(2)} @ {ticResult.peakTimeSec} sn
                {ticResult.washIn !== null ? ` · wash-in ${ticResult.washIn.toFixed(3)}/sn` : ""}
                {ticResult.washOutPct !== null ? ` · wash-out %${ticResult.washOutPct.toFixed(1)}` : ""}
              </div>
            </div>
          </div>

          <div className="mt-3 rounded border border-amber-400/30 bg-amber-400/5 p-2 text-[10px] leading-relaxed text-[var(--ac-amber200)]">
            MTV eşik tabanlıdır ve örnekleme (piksel/kesit adımı) ile hızlandırılmıştır; SUV kalibrasyonu doz, decay ve atenüasyon düzeltmesine bağlıdır.
            TIC için en az 3 zaman noktası gerekir; eğri yorumu klinik ve diğer tetkiklerle birlikte yapılır. Klinik karar aracı değildir.
          </div>
        </div>
      </div>
    </div>
  );
}
