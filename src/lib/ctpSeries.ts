/**
 * Yüklü DICOM serisinden CTP bölge eğrileri (a-stroke).
 *
 * Serinin kesitleri zaman ekseni olarak ele alınır: her kesit bir zaman karesi,
 * kutu (ROI) içindeki voksellerin ortalaması bölge eğrisini verir. Kesit
 * değerleri decode aşamasında modality LUT (slope/intercept) uygulanmış HU
 * değerleridir; dönüşüm burada yalnız tip normalize eder (Float32Array kopyası).
 *
 * Dürüst sınırlar:
 * - Zaman aralığı DICOM'dan çıkarılmaz; varsayılan 1 sn/kare etiketlenir ve
 *   panel bunu kullanıcıya yazar. Gerçek CTP akışı (AcquisitionTime farkları)
 *   bu dilimin kapsamı dışındadır.
 * - Yalnız tek kesit konumundan gelen seriler (aynı x,y kutusu her karede)
 *   anlamlıdır; hacimsel (z yönünde yayvan) serilerde kutu her kesitte aynı
 *   piksel konumuna düşer — konum seçimi kullanıcı sorumluluğundadır.
 * - Hareket düzeltmesi `correctMotion` ile yapılır; başarısız olursa eğriler
 *   düzeltmesiz üretilmez, hata döndürülür.
 */
import {
  correctMotion,
  roiCurve,
  validateSeries,
  DEFAULT_SECONDS_PER_FRAME,
  type RoiVoxel,
  type Series4D,
} from "./perfusionSeries";
import type { Curve } from "./ctp";
import type { RegionCurve } from "./perfusionSeries";

/** Panelin kabul ettiği yüklü seri görünümü (SeriesData'nın ilgili alanları). */
export interface LoadedCtpSeries {
  slices: readonly (Float32Array | Int16Array | Uint16Array)[];
  width: number;
  height: number;
  pixelSpacing: number;
  pixelSpacingX?: number;
  sliceThickness: number;
}

export type SeriesBuild = { series: Series4D } | { error: string };

/**
 * Kesit dizisini 4D seriye çevirir. Kesit sayısında alt sınır `validateSeries`
 * ile aynıdır (≥3 kare); boyut uyuşmazlığı ve kare boyutu farkı hata döner —
 * sessizce kırpma/doldurma yapılmaz.
 */
export function buildSeries4D(input: {
  slices: readonly (Float32Array | Int16Array | Uint16Array)[];
  width: number;
  height: number;
}): SeriesBuild {
  const { slices, width, height } = input;
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 2 || height < 2) {
    return { error: "Geçersiz kare boyutu." };
  }
  if (!Array.isArray(slices) || slices.length < 3) {
    return { error: "Üçten az kesit var; zaman serisi kurulamaz." };
  }
  const n = width * height;
  const frames: Float32Array[] = [];
  for (const [i, s] of slices.entries()) {
    if (!s || s.length !== n) {
      return { error: `Kesit ${i + 1} boyutu uyuşmuyor (${s?.length ?? 0} ≠ ${n}).` };
    }
    frames.push(Float32Array.from(s));
  }
  const series: Series4D = { width, height, frames };
  const err = validateSeries(series);
  if (err) return { error: err };
  return { series };
}

export interface RoiDef {
  label: string;
  /** Kutu merkezi, normalize (0..1) görüntü koordinatı. */
  cx: number;
  cy: number;
  /** Kutu yarı genişliği (normalize; varsayılan 0.08). */
  half?: number;
}

export interface RoiBox {
  label: string;
  voxels: RoiVoxel[];
}

export type RoiBoxesResult = { boxes: RoiBox[] } | { error: string };

/**
 * Normalize merkez + yarı genişlikten piksel kutuları kurar; görüntü
 * sınırlarına sıkıştırır. Hiç piksel içermeyen (tamamen sınır dışı) kutu
 * sessizce atlanmaz — hangi etiketin boş olduğu hata olarak döner.
 */
export function roiBoxes(defs: readonly RoiDef[], width: number, height: number): RoiBoxesResult {
  const boxes: RoiBox[] = [];
  for (const d of defs) {
    const half = d.half ?? 0.08;
    const cxPx = d.cx * (width - 1);
    const cyPx = d.cy * (height - 1);
    const hx = Math.max(1, Math.round(half * width));
    const hy = Math.max(1, Math.round(half * height));
    const x0 = Math.max(0, Math.floor(cxPx - hx));
    const x1 = Math.min(width - 1, Math.ceil(cxPx + hx));
    const y0 = Math.max(0, Math.floor(cyPx - hy));
    const y1 = Math.min(height - 1, Math.ceil(cyPx + hy));
    const voxels: RoiVoxel[] = [];
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) voxels.push({ x, y });
    if (!voxels.length) return { error: `“${d.label}” ROI'si görüntü sınırları dışında kaldı.` };
    boxes.push({ label: d.label, voxels });
  }
  if (!boxes.length) return { error: "Geçerli ROI tanımı yok." };
  return { boxes };
}

export interface RegionCurvesResult {
  regions: RegionCurve[];
  /** Hareket düzeltmesi ve zaman varsayımı notu (kullanıcıya aynen gösterilir). */
  note: string;
}
export type RegionCurvesOutcome = RegionCurvesResult | { error: string };

/**
 * Hareket düzeltmeli seriden her kutu için bölge eğrisi çıkarır.
 * `secondsPerFrame` verilmezse 1 sn/kare varsayılır ve nota yazılır.
 */
export function seriesRegionCurves(
  series: Series4D,
  boxes: readonly RoiBox[],
  opts: { secondsPerFrame?: number } = {},
): RegionCurvesOutcome {
  const spf = opts.secondsPerFrame ?? DEFAULT_SECONDS_PER_FRAME;
  if (!Number.isFinite(spf) || spf <= 0) return { error: "Kare başına süre geçersiz." };
  try {
    const motion = correctMotion(series);
    const corrected: Series4D = { width: series.width, height: series.height, frames: motion.frames };
    const regions: RegionCurve[] = boxes.map((b) => ({
      label: b.label,
      voxels: b.voxels.length,
      curve: roiCurve(corrected, b.voxels, { secondsPerFrame: spf }),
    }));
    const note = [
      `Hareket düzeltmesi: ${motion.note}`,
      `Zaman ekseni: ${spf} sn/kare varsayımı (DICOM'dan çıkarılmadı).`,
    ].join(" ");
    return { regions, note };
  } catch (e) {
    return { error: e instanceof Error ? e.message : "Eğri üretilemedi." };
  }
}

const fmtCurve = (c: Curve) =>
  `${c.t.map((x) => Number(x.toFixed(2))).join(",")} | ${c.v.map((x) => Number(x.toFixed(1))).join(",")}`;

/** Panel metin alanına yazılacak `ad | t | HU | [voksel]` satırları. */
export function formatCtpRegions(regions: readonly RegionCurve[]): string {
  return regions.map((r) => `${r.label} | ${fmtCurve(r.curve)} | ${r.voxels}`).join("\n");
}
