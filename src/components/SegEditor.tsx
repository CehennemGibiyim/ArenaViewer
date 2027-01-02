"use client";
/**
 * Segmentasyon editörü (m-seg) — elle fırça/silgi, eşik dolgusu, tohumdan bölge
 * büyütme, kesit kopyalama ve hacim (mL) okuması.
 *
 * Çekirdek mantık `src/lib/segmentation.ts` içindedir ve testlidir; bu bileşen
 * yalnız çizim ve etkileşim yapar. Maske seri kimliğiyle tarayıcıda saklanır
 * (`segmask:<seriesId>`); DICOM SEG / RTSTRUCT indirme hasta geometrisi
 * doğrulandığında (`segGeometry`) açılır, PACS gönderimi kapalıdır.
 *
 * UYARI: Üretilen maske hekim düzenlemesine açıktır, tıbbi cihaz değildir.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useFocusTrap } from "@/lib/useFocusTrap";
import type { SeriesData } from "@/lib/types";
import {
  copySlice, cutEnclosed, emptyMask, fillEnclosed, growRegion, maskFromJson, maskPixelCount, maskStorageKey, maskToJson,
  maxAxes, paint, thresholdFill, volume, type SegMask, type SegmentDef,
} from "@/lib/segmentation";
import { buildRtStruct, buildSegDocument, sliceNestingSummary } from "@/lib/dicomSeg";
import { verifySegGeometry } from "@/lib/segGeometry";
import { allSlices, canRedo, canUndo, capturePatch, commitHistory, emptyHistory, redoMask, undoMask, type MaskHistory } from "@/lib/maskHistory";
import { interpolateSlices } from "@/lib/segInterpolate";
import { aiSeedNote, confirmAiSeed, isAiSeedConfirmed, seedFromModelMask, type SeedProvenance } from "@/lib/segAiSeed";
import { buildWindowLUT } from "@/lib/window";

interface Props {
  series: SeriesData | null;
  slice: number;
  wl: number;
  ww: number;
  invert: boolean;
  pxMm: number;
  onClose: () => void;
  toast: (m: string, ms?: number) => void;
}

type Tool = "brush" | "erase" | "threshold" | "grow" | "fill" | "island";

function downloadBytes(bytes: Uint8Array, name: string) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([bytes as BlobPart], { type: "application/dicom" }));
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}

const MASK_COLOR = "rgba(34,211,238,0.45)";

export default function SegEditor({ series, slice: activeSlice, wl, ww, invert, pxMm, onClose, toast }: Props) {
  const [slice, setSlice] = useState(activeSlice);
  const [tool, setTool] = useState<Tool>("brush");
  const [radius, setRadius] = useState(6);
  const [lo, setLo] = useState(Math.round(wl - ww / 2));
  const [hi, setHi] = useState(Math.round(wl + ww / 2));
  const [label, setLabel] = useState("Hedef alan");
  // AI tohumu kökeni: onay, geometri kaynaklı dışa aktarım kilidini kaldırmaz.
  const [seed, setSeed] = useState<SeedProvenance | null>(null);
  const seedInputRef = useRef<HTMLInputElement>(null);
  // Maske durumda tutulur (ref değil): React kuralları ve lint için tek kaynak.
  // Kesit dizileri yerinde güncellenir, üst nesne değiştirilerek render tetiklenir.
  const [mask, setMask] = useState<SegMask>(() => emptyMask(1, 1));
  // Geri al/yinele yalnız değişen kesitlerin önceki baytlarını saklar (bellek).
  const [history, setHistory] = useState<MaskHistory>(emptyHistory);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const painting = useRef<{ down: boolean; last: { x: number; y: number } | null }>({ down: false, last: null });

  const W = series?.width ?? 0;
  const H = series?.height ?? 0;
  const sliceCount = series?.slices.length ?? 0;

  // Geometri kapısı: yazıcıların varsaydığı eksenel geometri doğrulanırsa
  // indirme açılır; tohum onayı bu doğrulamanın yerine geçmez.
  const geo = useMemo(() => (series ? verifySegGeometry(series) : null), [series]);

  const downloadDerived = (kind: "seg" | "rtstruct") => {
    if (!series || !geo?.ok || !geo.geometry) return;
    if (maskPixelCount(mask) === 0) { toast("Maske boş; önce segmentasyon çizin.", 5000); return; }
    const def: SegmentDef = {
      segmentNumber: 1,
      label: label.trim() || "Hedef alan",
      color: [34, 211, 238],
      algorithmType: seed ? "AUTOMATIC" : "MANUAL",
      algorithmName: seed ? `${seed.modelId} ${seed.modelVersion}` : "hekim fırça",
    };
    const base = {
      patientName: series.patientName, patientId: series.patientId, patientSex: series.patientSex,
      studyUid: series.studyUid, studyDate: series.studyDate, institution: series.institution,
      source: { seriesUid: geo.seriesUid ?? "", sopClassUid: geo.sopClassUid ?? "", sopUids: geo.sourceSopUids },
      frameOfReferenceUid: geo.frameOfReferenceUid, geometry: geo.geometry,
      width: W, height: H,
    };
    try {
      if (kind === "seg") {
        downloadBytes(buildSegDocument({ ...base, segments: [{ def, mask }] }), "segmentasyon-seg.dcm");
      } else {
        downloadBytes(buildRtStruct({ ...base, rois: [{ def, mask }], sliceSopUids: geo.sliceSopUids }), "segmentasyon-rtstruct.dcm");
      }
      toast(`${kind === "seg" ? "DICOM SEG" : "RTSTRUCT"} indirildi (geometri doğrulandı).`, 5000);
    } catch {
      toast("DICOM üretilemedi.", 5000);
    }
  };

  // Maske yükle (seri değişince) ve kesit sınırla.
  useEffect(() => {
    if (!series) return;
    void (async () => {
      let m = emptyMask(series.width, series.height);
      try {
        const raw = localStorage.getItem(maskStorageKey(series.id));
        if (raw) {
          const parsed = maskFromJson(JSON.parse(raw));
          if (parsed.width === series.width && parsed.height === series.height) m = parsed;
        }
      } catch { /* bozuk kayıt: boş maskeyle başla */ }
      setMask(m);
      setHistory(emptyHistory());
      setSlice(Math.max(0, Math.min(activeSlice, series.slices.length - 1)));
    })();
    // activeSlice yalnız ilk açılışta başlangıç değeridir; sonraki değişimleri
    // editör içi gezinme yönetir.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [series?.id]);

  // Kalıcılık: maske değiştikçe tarayıcıya yaz (seri kimliğiyle).
  const persist = useCallback((m: SegMask) => {
    if (!series) return;
    try { localStorage.setItem(maskStorageKey(series.id), JSON.stringify(maskToJson(m))); } catch { /* kota dolu */ }
  }, [series]);

  /**
   * Maskeyi değiştirir: kesit haritasını kopyalar, `fn` yerinde günceller,
   * yeni üst nesne ile render tetikler ve tarayıcıya yazar.
   */
  const mutate = useCallback((fn: (m: SegMask) => number | void, touched: number[] = [slice]): number => {
    const next: SegMask = { ...mask, slices: new Map(mask.slices) };
    const before = capturePatch(next, touched);
    const r = fn(next);
    setMask(next);
    persist(next);
    setHistory((h) => commitHistory(h, before));
    return typeof r === "number" ? r : 0;
  }, [mask, persist, slice]);

  const undo = () => {
    const next: SegMask = { ...mask, slices: new Map(mask.slices) };
    const out = undoMask(next, history);
    if (!out) return;
    setMask(next); persist(next); setHistory(out.history);
  };
  const redo = () => {
    const next: SegMask = { ...mask, slices: new Map(mask.slices) };
    const out = redoMask(next, history);
    if (!out) return;
    setMask(next); persist(next); setHistory(out.history);
  };

  const vol = useMemo(() => {
    if (!series) return null;
    return volume(mask, {
      px: pxMm > 0 ? pxMm : 1,
      py: series.pixelSpacing > 0 ? series.pixelSpacing : 1,
      sliceThickness: series.sliceThickness,
      sliceSpacing: series.sliceSpacing,
    });
  }, [series, pxMm, mask]);

  // Otomatik çap (c-recist-full): maskeden uzun/kısa eksen — hedef lezyon ölçüsü adayı.
  const axes = useMemo(() => {
    if (!series) return null;
    return maxAxes(mask, {
      px: pxMm > 0 ? pxMm : 1,
      py: series.pixelSpacing > 0 ? series.pixelSpacing : 1,
      sliceThickness: series.sliceThickness,
      sliceSpacing: series.sliceSpacing,
    });
  }, [series, pxMm, mask]);

  const pixels = sliceCount > 0 ? mask.slices.get(slice) : undefined;
  const sliceMarked = useMemo(() => {
    if (!pixels) return 0;
    let n = 0;
    for (let i = 0; i < pixels.length; i++) if (pixels[i]) n++;
    return n;
  }, [pixels]);

  // ── Çizim: kesit + maske örtüsü ──
  useEffect(() => {
    const cv = canvasRef.current;
    if (!cv || !series) return;
    const s = series.slices[slice];
    if (!s) return;
    const cssW = cv.clientWidth || 640;
    const scale = Math.min(cssW / W, 1);
    cv.width = Math.max(1, Math.round(W * scale));
    cv.height = Math.max(1, Math.round(H * scale));
    const ctx = cv.getContext("2d");
    if (!ctx) return;
    ctx.imageSmoothingEnabled = false;

    const base = document.createElement("canvas");
    base.width = W; base.height = H;
    const bctx = base.getContext("2d");
    if (!bctx) return;
    const img = bctx.createImageData(W, H);
    const u32 = new Uint32Array(img.data.buffer);
    const { lut, lo: llo } = buildWindowLUT(wl, ww, invert);
    for (let i = 0; i < s.length; i++) {
      let t = (s[i] - llo) | 0;
      if (t < 0) t = 0; else if (t > lut.length - 1) t = lut.length - 1;
      const g = lut[t];
      u32[i] = 0xff000000 | (g << 16) | (g << 8) | g;
    }
    bctx.putImageData(img, 0, 0);

    const m = mask.slices.get(slice);
    if (m) {
      const ov = bctx.createImageData(W, H);
      const ovu = new Uint32Array(ov.data.buffer);
      const r = 34, g2 = 211, b = 238;
      const fill = (0.45 * 255) | 0;
      for (let i = 0; i < m.length; i++) {
        if (!m[i]) continue;
        ovu[i] = (fill << 24) | (b << 16) | (g2 << 8) | r;
      }
      const ovc = document.createElement("canvas");
      ovc.width = W; ovc.height = H;
      const octx = ovc.getContext("2d");
      if (octx) { octx.putImageData(ov, 0, 0); bctx.drawImage(ovc, 0, 0); }
    }
    ctx.drawImage(base, 0, 0, cv.width, cv.height);
    void MASK_COLOR;
  }, [series, slice, wl, ww, invert, mask, W, H]);

  const totalPx = useMemo(() => maskPixelCount(mask), [mask]);
  // İç içelik özeti: kontur/delik sayısı ve düzey (delik içinde ada = 3+).
  const nesting = useMemo(() => {
    const m = mask.slices.get(slice);
    if (!m || !W || !H) return { total: 0, holes: 0, levels: 0 };
    return sliceNestingSummary(m, W, H);
  }, [mask, slice, W, H]);

  if (!series) {
    return (
      <Shell onClose={onClose} title="Segmentasyon">
        <p className="p-4 text-sm text-[var(--sl300)]">Segmentasyon için önce bir görüntü serisi açın.</p>
      </Shell>
    );
  }

  const toImage = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const cv = e.currentTarget;
    const r = cv.getBoundingClientRect();
    const x = ((e.clientX - r.left) / r.width) * W;
    const y = ((e.clientY - r.top) / r.height) * H;
    return { x, y };
  };

  const stroke = (from: { x: number; y: number }, to: { x: number; y: number }) => {
    const erase = tool === "erase";
    const steps = Math.max(1, Math.round(Math.hypot(to.x - from.x, to.y - from.y) / Math.max(1, radius / 2)));
    mutate((m) => {
      for (let i = 0; i <= steps; i++) {
        const x = from.x + ((to.x - from.x) * i) / steps;
        const y = from.y + ((to.y - from.y) * i) / steps;
        paint(m, slice, Math.round(x), Math.round(y), radius, erase);
      }
    });
  };

  const onDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!series.slices[slice]) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    const p = toImage(e);
    if (tool === "threshold") {
      const n = mutate((m) => thresholdFill(m, slice, series.slices[slice], lo, hi));
      toast(n ? `Eşik dolgusu: ${n} piksel eklendi (${lo}…${hi} HU).` : "Eşik aralığında piksel yok.", 5000);
      return;
    }
    if (tool === "grow") {
      const n = mutate((m) => growRegion(m, slice, series.slices[slice], { x: Math.round(p.x), y: Math.round(p.y) }, lo, hi));
      toast(n ? `Bölge büyütme: ${n} piksel eklendi.` : "Tohum noktası eşik dışında ya da bağlantılı alan yok.", 5000);
      return;
    }
    if (tool === "fill") {
      // Delik içinde ada: kapalı boşluğa tıklanınca o boşluk doldurulur.
      const n = mutate((m) => fillEnclosed(m, slice, Math.round(p.x), Math.round(p.y)));
      toast(n
        ? `Delik dolduruldu: ${n} piksel eklendi — delik içinde ada (iç içe düzey ${nesting.levels + 1}).`
        : "Nokta dolu ya da boşluk görüntü kenarına açık (delik değil); doldurulmadı.", 6000);
      return;
    }
    if (tool === "island") {
      // Delik içindeki adayı (dışa değmeyen dolu bileşen) siler.
      const n = mutate((m) => cutEnclosed(m, slice, Math.round(p.x), Math.round(p.y)));
      toast(n ? `Ada silindi: ${n} piksel (delik korunur).` : "Noktada silinebilir ada yok (dış sınıra bağlı bileşen silinmez).", 6000);
      return;
    }
    painting.current = { down: true, last: p };
    stroke(p, p);
  };

  const onMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!painting.current.down) return;
    const p = toImage(e);
    const last = painting.current.last ?? p;
    painting.current.last = p;
    stroke(last, p);
  };

  const endStroke = () => { painting.current = { down: false, last: null }; };

  const clearSlice = () => {
    if (!window.confirm(`Kesit ${slice + 1} maskesi silinsin mi?`)) return;
    mutate((m) => { m.slices.delete(slice); });
  };

  const clearAll = () => {
    if (!window.confirm("Tüm kesitlerdeki maske silinsin mi? Geri al ile kurtarılabilir.")) return;
    const before = capturePatch(mask, allSlices(mask, [slice]));
    const cleared = emptyMask(W, H);
    setMask(cleared);
    persist(cleared);
    setHistory((h) => commitHistory(h, before));
  };

  /**
   * İki boyalı kesit arasındaki boş kesitleri şekil tabanlı doldurur. Üretilen
   * kesitler sıradan maskedir: hekim düzenleyebilir, geri al tek adımda siler.
   */
  const interpolate = () => {
    const next: SegMask = { ...mask, slices: new Map(mask.slices) };
    const before = capturePatch(next, allSlices(next, [slice]));
    const res = interpolateSlices(next);
    if (!res.filled.length) {
      toast(
        res.annotatedBefore < 2
          ? "Enterpolasyon için en az iki boyalı kesit gerekir."
          : res.skipped.length
            ? `Doldurulacak kesit yok — ${res.skipped[0].reason}.`
            : "Doldurulacak boş kesit yok.",
        6000,
      );
      return;
    }
    setMask(next);
    persist(next);
    setHistory((h) => commitHistory(h, before));
    toast(`${res.filled.length} kesit enterpolasyonla dolduruldu (öneri — kontrol edin; geri alınabilir).${res.skipped.length ? ` ${res.skipped.length} boşluk sınırı aştığı için atlandı.` : ""}`, 8000);
  };

  /**
   * AI tohumu: modelin ürettiği maskeyi (JSON + RLE) mevcut maskeye katar.
   * Model ağırlıkları bu araçta değildir; dosya dışarıdaki model servisinden
   * gelir. Tohum onayı hasta geometrisi kaynaklı dışa aktarım kilidini kaldırmaz.
   */
  const importSeed = async (file: File) => {
    try {
      const payload = JSON.parse(await file.text()) as {
        width?: number; height?: number; slices?: { slice: number; rle: string }[];
        modelId?: string; modelVersion?: string; confidence?: number; segmentLabel?: string;
      };
      if (!Array.isArray(payload.slices) || !payload.slices.length) {
        toast("AI tohumu dosyasında `slices` yok.", 7000);
        return;
      }
      const next: SegMask = { ...mask, slices: new Map(mask.slices) };
      const touched = payload.slices.map((x) => x.slice).filter((n) => Number.isInteger(n));
      const before = capturePatch(next, touched);
      const res = seedFromModelMask(next, {
        width: payload.width ?? W,
        height: payload.height ?? H,
        slices: payload.slices,
        modelId: payload.modelId,
        modelVersion: payload.modelVersion,
        confidence: payload.confidence,
        segmentLabel: payload.segmentLabel,
      });
      if (res.error || !res.provenance) {
        toast(`AI tohumu alınamadı: ${res.error ?? "bilinmeyen hata"}`, 8000);
        return;
      }
      if (!res.added) {
        toast("AI tohumu maskeye yeni piksel eklemedi (maske zaten kapsıyor olabilir).", 7000);
        return;
      }
      setMask(next);
      persist(next);
      setHistory((h) => commitHistory(h, before));
      setSeed(res.provenance);
      // Üretici etiketi verdiyse segment adı ondan gelir; vermediyse mevcut ad korunur.
      if (res.provenance.segmentLabel) setLabel(res.provenance.segmentLabel);
      toast(`${aiSeedNote(res.provenance)} — ${res.added} piksel / ${res.slices} kesit eklendi. ${geo?.ok ? "SEG/RTSTRUCT dışa aktarımı hazır." : "SEG/RTSTRUCT dışa aktarımı geometri doğrulanmadığı için kapalıdır."}`, 9000);
    } catch {
      toast("AI tohumu dosyası okunamadı (geçerli JSON değil).", 7000);
    }
  };

  const confirmSeed = () => {
    if (!seed) return;
    const who = window.prompt("Tohumu onaylayan (ad/kullanıcı):", "") ?? "";
    if (!who.trim()) { toast("Onay için onaylayan adı gerekir.", 5000); return; }
    const confirmed = confirmAiSeed(seed, who.trim());
    setSeed(confirmed);
    toast(`AI tohumu onaylandı (${confirmed.confirmedBy}). Düzenlemeler yine hekim sorumluluğundadır.`, 7000);
  };

  const copyToNext = () => {
    if (slice + 1 >= sliceCount) { toast("Son kesitten sonrasına kopyalanamaz.", 4000); return; }
    if (!mask.slices.get(slice)) { toast("Bu kesitte maske yok.", 4000); return; }
    mutate((m) => { copySlice(m, slice, slice + 1); }, [slice, slice + 1]);
    setSlice(slice + 1);
  };

  return (
    <Shell onClose={onClose} title="Segmentasyon editörü">
      <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-auto p-3 md:flex-row">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
            {([
              ["brush", "🖌 Fırça"], ["erase", "🧽 Silgi"], ["threshold", "📏 Eşik dolgusu"], ["grow", "🌊 Bölge büyüt"],
              ["fill", "⭕ Deliği doldur"], ["island", "⧄ Adayı sil"],
            ] as [Tool, string][]).map(([t, tLabel]) => (
              <button key={t} data-help-id="seg-araclari" onClick={() => setTool(t)}
                className={`rounded border px-2 py-1 ${tool === t ? "border-cyan-400 bg-cyan-400/15 text-[var(--ac-cyan200)]" : "border-[var(--t35)] text-[var(--sl300)] hover:border-cyan-400/50"}`}>{tLabel}</button>
            ))}
            <label className="ml-2 flex items-center gap-1 text-[var(--sl400)]">Yarıçap
              <input type="range" min={1} max={40} value={radius} onChange={(e) => setRadius(Number(e.target.value))} className="w-24" />
              <b className="w-6 text-right font-mono text-[var(--sl200)]">{radius}</b>
            </label>
            <span className="ml-auto flex items-center gap-1">
              <button type="button" data-help-id="seg-kesit-onceki" aria-label="Önceki kesit" className="rounded border border-[var(--t35)] px-2 py-1 text-[var(--sl300)] hover:border-cyan-400/50" onClick={() => setSlice(Math.max(0, slice - 1))} disabled={slice <= 0}>◀</button>
              <span className="font-mono text-[var(--sl300)]">{slice + 1}/{sliceCount}</span>
              <button type="button" data-help-id="seg-kesit-sonraki" aria-label="Sonraki kesit" className="rounded border border-[var(--t35)] px-2 py-1 text-[var(--sl300)] hover:border-cyan-400/50" onClick={() => setSlice(Math.min(sliceCount - 1, slice + 1))} disabled={slice >= sliceCount - 1}>▶</button>
            </span>
          </div>
          <canvas
            ref={canvasRef}
            onPointerDown={onDown}
            onPointerMove={onMove}
            onPointerUp={endStroke}
            onPointerCancel={endStroke}
            onPointerLeave={endStroke}
            className="mt-2 w-full cursor-crosshair rounded border border-[var(--t25)] bg-black"
            style={{ touchAction: "none", imageRendering: "pixelated" }}
          />
          <p className="mt-1 text-[10px] text-[var(--sl500)]">
            WL {Math.round(wl)} / WW {Math.round(ww)} · Bu kesitte <b className="text-[var(--ac-cyan300)]">{sliceMarked}</b> piksel · Tüm seride <b className="text-[var(--ac-cyan300)]">{totalPx}</b> piksel
            {vol?.sliceRange ? ` (kesit ${vol.sliceRange[0] + 1}–${vol.sliceRange[1] + 1})` : ""}.
            <span className="block" data-testid="seg-nesting">
              Kontur {nesting.total}{nesting.holes ? ` · delik ${nesting.holes}` : ""}{nesting.levels > 1 ? ` · iç içe düzey ${nesting.levels}` : ""}
              {" "}— iç içe delikler (delik içinde ada) desteklenir; konturlar ebeveyn-önce yazılır.
            </span>
          </p>
        </div>

        <aside className="w-full shrink-0 space-y-2 text-[11px] md:w-72">
          <div className="rounded border border-[var(--t25)] p-2">
            <div className="text-[var(--sl400)]">Hacim</div>
            <div className="text-lg font-bold text-[var(--ac-cyan200)]">{vol ? vol.ml.toFixed(2) : "0.00"} mL</div>
            <div className="text-[var(--sl500)]">{vol ? vol.voxelCount.toLocaleString("tr-TR") : 0} piksel · {vol?.mm3 ? Math.round(vol.mm3).toLocaleString("tr-TR") : 0} mm³</div>
            <div className="mt-1 border-t border-[var(--t25)] pt-1 text-[var(--sl400)]" data-testid="seg-axes">
              Eksen: {axes ? (
                <>
                  uzun <span className="font-mono text-[var(--ac-cyan200)]">{axes.longMm.toFixed(1)}</span> mm · kısa{" "}
                  <span className="font-mono text-[var(--ac-cyan200)]">{axes.shortMm.toFixed(1)}</span> mm
                  <span className="text-[var(--sl500)]"> (kesit {axes.slice + 1}{axes.zExtentMm ? `, z ${axes.zExtentMm} mm` : ""})</span>
                </>
              ) : "—"}
            </div>
            <div className="mt-1 text-[10px] text-[var(--ac-amber300)]/80">Hacim ve eksen piksel aralığına göredir; RECIST için uzun eksen adayıdır, hekim onayına tabidir.</div>
          </div>

          <div className="rounded border border-[var(--t25)] p-2" data-help-id="seg-araclari">
            <div className="text-[var(--sl400)]">Eşik (HU) — dolgu ve bölge büyütme</div>
            <div className="mt-1 flex items-center gap-1">
              <input aria-label="Eşik alt sınırı (HU)" type="number" value={lo} onChange={(e) => setLo(Number(e.target.value))} className="w-20 rounded border border-[var(--t35)] bg-[var(--t05)] px-1 py-0.5 text-[var(--sl200)]" />
              <span className="text-[var(--sl500)]">…</span>
              <input aria-label="Eşik üst sınırı (HU)" type="number" value={hi} onChange={(e) => setHi(Number(e.target.value))} className="w-20 rounded border border-[var(--t35)] bg-[var(--t05)] px-1 py-0.5 text-[var(--sl200)]" />
              <button className="ml-auto rounded border border-[var(--t35)] px-1.5 py-0.5 text-[var(--sl300)] hover:border-cyan-400/50"
                data-help-id="seg-wlww" onClick={() => { setLo(Math.round(wl - ww / 2)); setHi(Math.round(wl + ww / 2)); }}>WL/WW</button>
            </div>
          </div>

          <div className="rounded border border-[var(--t25)] p-2" data-testid="seg-ai-seed">
            <div className="flex items-center gap-1 text-[var(--sl400)]">
              AI tohumu (model çıktısı)
              <button className="ml-auto rounded border border-[var(--t35)] px-1.5 py-0.5 text-[var(--sl300)] hover:border-cyan-400/50"
                data-help-id="seg-json-yukle" onClick={() => seedInputRef.current?.click()}>JSON yükle</button>
              <input aria-label="JSON dosyasından segment yükle" ref={seedInputRef} type="file" accept="application/json,.json" className="hidden"
                onChange={(e) => { const f = e.target.files?.[0]; if (f) void importSeed(f); e.target.value = ""; }} />
            </div>
            {seed ? (
              <div className="mt-1 space-y-1">
                <div className="text-[10px] leading-relaxed text-[var(--ac-amber200)]">{aiSeedNote(seed)}</div>
                {isAiSeedConfirmed(seed) ? (
                  <div className="text-[10px] text-[var(--ac-emerald200)]">Tohum onaylandı — {geo?.ok ? "SEG/RTSTRUCT dışa aktarımı hazır." : "SEG/RTSTRUCT dışa aktarımı geometri doğrulanmadığı için kapalı."}</div>
                ) : (
                  <button data-help-id="seg-tohumu-onayla" className="w-full rounded border border-amber-400/50 px-1.5 py-0.5 text-[var(--ac-amber200)] hover:bg-amber-400/10" onClick={confirmSeed}>✔ Tohumu onayla</button>
                )}
              </div>
            ) : (
              <div className="mt-1 text-[10px] text-[var(--sl500)]">
                Model servisinin ürettiği <code>{`{ width, height, slices:[{slice, rle}] }`}</code> JSON&apos;u tohum olarak ekler; köken kaydı tutulur. Tohum onayı geometri doğrulamasının yerine geçmez.
              </div>
            )}
          </div>

          <div className="rounded border border-[var(--t25)] p-2">
            <div className="text-[var(--sl400)]">Segment adı</div>
            <input aria-label="Segment adı" value={label} onChange={(e) => setLabel(e.target.value)} maxLength={64} className="mt-1 w-full rounded border border-[var(--t35)] bg-[var(--t05)] px-1.5 py-1 text-[var(--sl200)]" />
          </div>

          <div className="grid grid-cols-3 gap-1">
            <button data-help-id="seg-geri-al" data-testid="seg-undo" disabled={!canUndo(history)} title="Son maske değişikliğini geri al" className="rounded border border-[var(--t35)] px-2 py-1 text-[var(--sl300)] hover:border-cyan-400/50 disabled:opacity-40" onClick={undo}>↶ Geri al</button>
            <button data-help-id="seg-yinele" data-testid="seg-redo" disabled={!canRedo(history)} title="Geri alınan değişikliği yeniden uygula" className="rounded border border-[var(--t35)] px-2 py-1 text-[var(--sl300)] hover:border-cyan-400/50 disabled:opacity-40" onClick={redo}>↷ Yinele</button>
            <button data-help-id="seg-arasi-doldur" data-testid="seg-interpolate" title="İki boyalı kesit arasındaki boş kesitleri şekil tabanlı doldurur (en çok 20 kesitlik boşluk; öneridir)" className="rounded border border-amber-400/40 px-2 py-1 text-[var(--ac-amber200)] hover:bg-amber-400/10" onClick={interpolate}>⟳ Arası doldur</button>
          </div>

          <div className="grid grid-cols-2 gap-1">
            <button className="rounded border border-[var(--t35)] px-2 py-1 text-[var(--sl300)] hover:border-cyan-400/50" data-help-id="seg-kesite-kopyala" onClick={copyToNext}>Sonraki kesite kopyala</button>
            <button className="rounded border border-[var(--t35)] px-2 py-1 text-[var(--sl300)] hover:border-cyan-400/50" data-help-id="seg-kesit-sil" onClick={clearSlice}>Bu kesiti sil</button>
            <button className="rounded border border-rose-400/40 px-2 py-1 text-[var(--ac-rose300)] hover:bg-rose-400/10" data-help-id="seg-tumunu-sil" onClick={clearAll}>Tümünü sil</button>
            <button className="rounded border border-[var(--t35)] px-2 py-1 text-[var(--sl300)] hover:border-cyan-400/50" data-help-id="seg-kaydet" onClick={() => { persist(mask); toast("Maske bu tarayıcıda kaydedildi.", 4000); }}>Kaydet</button>
          </div>

          {geo?.ok ? (
            <div className="grid grid-cols-1 gap-1" data-testid="seg-export-ready">
              <button type="button" data-help-id="seg-indir" onClick={() => downloadDerived("seg")} className="rounded border border-emerald-400/50 px-2 py-1 text-emerald-300 hover:bg-emerald-400/10">🧩 DICOM SEG indir</button>
              <button type="button" data-help-id="seg-indir" onClick={() => downloadDerived("rtstruct")} className="rounded border border-emerald-400/50 px-2 py-1 text-emerald-300 hover:bg-emerald-400/10">🧩 RTSTRUCT indir</button>
              <button type="button" data-help-id="seg-indir" disabled title="PACS gönderimi kapalı" className="rounded border border-[var(--t35)] px-2 py-1 opacity-40">☁ SEG → PACS (STOW)</button>
              <button type="button" data-help-id="seg-indir" disabled title="PACS gönderimi kapalı" className="rounded border border-[var(--t35)] px-2 py-1 opacity-40">☁ RTSTRUCT → PACS (STOW)</button>
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-1" data-testid="seg-export-blocked">
              <button type="button" data-help-id="seg-indir" disabled title="Hasta geometrisi doğrulanmadı" className="rounded border border-[var(--t35)] px-2 py-1 opacity-40">🧩 DICOM SEG indir</button>
              <button type="button" data-help-id="seg-indir" disabled title="Hasta geometrisi doğrulanmadı" className="rounded border border-[var(--t35)] px-2 py-1 opacity-40">🧩 RTSTRUCT indir</button>
              <button type="button" data-help-id="seg-indir" disabled title="Hasta geometrisi doğrulanmadı" className="rounded border border-[var(--t35)] px-2 py-1 opacity-40">☁ SEG → PACS (STOW)</button>
              <button type="button" data-help-id="seg-indir" disabled title="Hasta geometrisi doğrulanmadı" className="rounded border border-[var(--t35)] px-2 py-1 opacity-40">☁ RTSTRUCT → PACS (STOW)</button>
            </div>
          )}

          <p className="rounded border border-amber-400/30 bg-amber-400/5 p-2 text-[10px] leading-relaxed text-[var(--ac-amber200)]">
            Maske tarayıcıda saklanır.{" "}
            {geo?.ok
              ? "Hasta geometrisi doğrulandı (eksenel kesitler, tekdüze aralık, tutarlı referans çerçeve); SEG/RTSTRUCT indirebilirsiniz. PACS gönderimi kapalıdır."
              : `Hasta geometrisi doğrulanmadığı için bu editörden SEG/RTSTRUCT indirme ve PACS gönderimi kapalıdır.${geo?.reasons.length ? ` Nedenler: ${geo.reasons.slice(0, 3).join(" · ")}` : ""}`}{" "}
            AI aday örtüsü düzenlenebilir maske değildir. Bu araç tıbbi cihaz değildir; klinik karar için kullanılamaz.
          </p>
        </aside>
      </div>
    </Shell>
  );
}

function Shell({ title, onClose, children }: { title: string; onClose: () => void; children: React.ReactNode }) {
  const dialogRef = useRef<HTMLDivElement>(null);
  // Odak tuzağı: düzenleyici açıkken Tab döngüsü panel içinde kalır (i-a11y).
  useFocusTrap(dialogRef);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  return (
    <div ref={dialogRef} tabIndex={-1} role="dialog" aria-modal="true" aria-label="Segmentasyon düzenleyici" className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-3">
      <div className="flex max-h-[92vh] w-full max-w-5xl flex-col overflow-hidden rounded-xl border border-[var(--t35)] bg-[var(--t05)]">
        <header className="flex items-center gap-2 border-b border-[var(--t25)] px-3 py-2">
          <h2 className="text-sm font-bold text-[var(--sl100)]">{title}</h2>
          <button onClick={onClose} className="ml-auto rounded border border-[var(--t35)] px-2 py-0.5 text-xs text-[var(--sl300)] hover:border-rose-400/60 hover:text-[var(--ac-rose200)]">Kapat (Esc)</button>
        </header>
        {children}
      </div>
    </div>
  );
}
