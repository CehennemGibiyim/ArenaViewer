/**
 * 4D perfüzyon serisinden eğri çıkarma, hareket düzeltmesi ve hacim tahmini — a-stroke.
 *
 * Bu modül, `ctp.ts` içindeki dekonvolüsyon çekirdeğini **seri düzeyine** taşır:
 *
 *  1. hareket düzeltmesi (öteleme, SAD en küçükleme) — hasta hareketi eğrileri
 *     bozar ve Tmax/CBF'i yanlı yapar,
 *  2. ROI eğrisi çıkarma (4D karelerden ortalama yoğunluk),
 *  3. otomatik arteriyel giriş fonksiyonu (AIF) adayı seçimi,
 *  4. tek SVD ile tüm voksel haritaları (rCBF/Tmax) ve eşikli **hacim** tahmini
 *     (mL) — voksel geometrisi verilirse.
 *
 * ## Dürüst sınırlar
 * - Değerler **rölatif**: mutlak mL/100 g/dk için dansite (ρ) kalibrasyonu ve
 *   venöz çıkış ölçümü gerekir; bu modül onu YAPMAZ.
 * - Hacimler, eşiği geçen voksellerin **geometrik** hacmidir (piksel aralığı ×
 *   kesit kalınlığı). Segmentasyon hekim doğrulaması ister; otomatik karar yok.
 * - Hareket düzeltmesi yalnız **öteleme** (x,y) içindir; rotasyon/elastik
 *   deformasyon ve kontrast sonrası parlaklık değişimi düzeltilmez.
 * - Klinik karar aracı DEĞİLDİR.
 */
import { bolusOnset, deconvolve, jacobiEigen, type Curve } from "./ctp";

export const MAX_VOXELS = 65_536;
export const MAX_FRAMES = 256;
export const DEFAULT_SECONDS_PER_FRAME = 1;
export const DEFAULT_MAX_SHIFT = 4;

export interface Series4D {
  width: number;
  height: number;
  /** Her kare `width*height` uzunluğunda (satır-major). */
  frames: Float32Array[];
}

export interface MotionShift {
  dx: number;
  dy: number;
  /** Düzeltme öncesi/sonrası ortalama mutlak fark (SAD, 0–1 normalize). */
  sad: number;
}

export interface MotionResult {
  frames: Float32Array[];
  shifts: MotionShift[];
  /** Düzeltme öncesi ve sonrası ortalama SAD — iyileşme görünür olsun. */
  beforeMeanSad: number;
  afterMeanSad: number;
  note: string;
}

/** Seri boyut/veri tutarlılığı. Hata metni ya da `null`. */
export function validateSeries(s: Series4D | null | undefined): string | null {
  if (!s) return "Seri yok.";
  if (!Number.isInteger(s.width) || !Number.isInteger(s.height) || s.width < 2 || s.height < 2) return "Geçersiz kare boyutu.";
  if (s.width * s.height > MAX_VOXELS) return `Kare çok büyük (${s.width}×${s.height} > ${MAX_VOXELS} voksel).`;
  if (!Array.isArray(s.frames) || s.frames.length < 3) return "En az 3 kare gerekir.";
  if (s.frames.length > MAX_FRAMES) return `Kare sayısı sınırı aşıldı (${s.frames.length} > ${MAX_FRAMES}).`;
  const n = s.width * s.height;
  for (const [i, f] of s.frames.entries()) {
    if (!(f instanceof Float32Array) || f.length !== n) return `Kare ${i + 1} boyutu uyuşmuyor.`;
  }
  return null;
}

const meanOf = (v: ArrayLike<number>, idx?: number[]): number => {
  let sum = 0;
  if (idx) {
    for (const i of idx) sum += v[i];
    return idx.length ? sum / idx.length : 0;
  }
  for (let i = 0; i < v.length; i++) sum += v[i];
  return v.length ? sum / v.length : 0;
};

/** Karelerin piksel bazlı ortalaması — hareket düzeltmesinde referans. */
export function meanFrame(frames: Float32Array[], n: number): Float32Array {
  const out = new Float32Array(n);
  if (!frames.length) return out;
  for (const f of frames) for (let i = 0; i < n; i++) out[i] += f[i];
  for (let i = 0; i < n; i++) out[i] /= frames.length;
  return out;
}

/** Kutu (box) bulanıklaştırma — yüksek geçiren süzgecin temeli. */
const boxBlur = (f: Float32Array, w: number, h: number, r: number): Float32Array => {
  const tmp = new Float32Array(f.length);
  const out = new Float32Array(f.length);
  for (let y = 0; y < h; y++) {
    let sum = 0;
    let cnt = 0;
    for (let x = -r; x <= r; x++) { const sx = Math.min(w - 1, Math.max(0, x)); sum += f[y * w + sx]; cnt++; }
    for (let x = 0; x < w; x++) {
      tmp[y * w + x] = sum / cnt;
      const add = Math.min(w - 1, x + r + 1);
      const rem = Math.max(0, x - r);
      sum += f[y * w + add] - f[y * w + rem];
    }
  }
  for (let x = 0; x < w; x++) {
    let sum = 0;
    let cnt = 0;
    for (let y = -r; y <= r; y++) { const sy = Math.min(h - 1, Math.max(0, y)); sum += tmp[sy * w + x]; cnt++; }
    for (let y = 0; y < h; y++) {
      out[y * w + x] = sum / cnt;
      const add = Math.min(h - 1, y + r + 1);
      const rem = Math.max(0, y - r);
      sum += tmp[add * w + x] - tmp[rem * w + x];
    }
  }
  return out;
};

/**
 * Yüksek geçiren görüntü (kare − yerel ortalama). Kontrast gelişi parlaklığı
 * değiştirdiği için hizalama **yapı** üzerinden yapılır: düz (henüz kontrast
 * almamış) karelerde fark ~0 kalır ve gereksiz kaydırma üretilmez.
 */
export function highPass(f: Float32Array, w: number, h: number, radius = 2): Float32Array {
  const blur = boxBlur(f, w, h, radius);
  const out = new Float32Array(f.length);
  for (let i = 0; i < f.length; i++) out[i] = f[i] - blur[i];
  return out;
}

/**
 * `mov` karesinin `ref`e göre ötelemesini kestirir: `mov(x,y) ≈ ref(x+dx, y+dy)`.
 * Karşılaştırma yüksek geçiren görüntüde yapılır; küçük arama penceresinde SAD
 * en küçüklenir (kenar pikselleri dışarıda bırakılır).
 */
export function estimateTranslation(
  ref: Float32Array,
  mov: Float32Array,
  width: number,
  height: number,
  maxShift = DEFAULT_MAX_SHIFT,
): MotionShift {
  const m = Math.max(0, Math.floor(maxShift));
  const hpRef = highPass(ref, width, height);
  const hpMov = highPass(mov, width, height);
  let best: MotionShift = { dx: 0, dy: 0, sad: Infinity };
  for (let dy = -m; dy <= m; dy++) {
    for (let dx = -m; dx <= m; dx++) {
      let sum = 0;
      let count = 0;
      for (let y = Math.max(0, -dy); y < Math.min(height, height - dy); y += 1) {
        for (let x = Math.max(0, -dx); x < Math.min(width, width - dx); x += 1) {
          sum += Math.abs(hpMov[y * width + x] - hpRef[(y + dy) * width + (x + dx)]);
          count++;
        }
      }
      if (!count) continue;
      const sad = sum / count;
      // Eşit SAD'de merkez (0,0) tercih edilir: gereksiz kaydırma yapılmaz.
      if (sad < best.sad - 1e-9 || (Math.abs(sad - best.sad) <= 1e-9 && Math.abs(dx) + Math.abs(dy) < Math.abs(best.dx) + Math.abs(best.dy))) {
        best = { dx, dy, sad };
      }
    }
  }
  return Number.isFinite(best.sad) ? best : { dx: 0, dy: 0, sad: 0 };
}

/**
 * Kareyi `(dx,dy)` kadar geri kaydırır: `out(x,y) = f(x+dx, y+dy)`.
 * Sınır dışı pikseller en yakın kenar değeriyle doldurulur (sabit sıfır yerine).
 */
export function shiftFrame(f: Float32Array, width: number, height: number, dx: number, dy: number): Float32Array {
  if (!dx && !dy) return f.slice();
  const out = new Float32Array(f.length);
  for (let y = 0; y < height; y++) {
    const sy = Math.min(height - 1, Math.max(0, y + dy));
    for (let x = 0; x < width; x++) {
      const sx = Math.min(width - 1, Math.max(0, x + dx));
      out[y * width + x] = f[sy * width + sx];
    }
  }
  return out;
}

const meanSad = (ref: Float32Array, frames: Float32Array[], refFrames?: Float32Array[]): number => {
  let total = 0;
  for (let i = 0; i < frames.length; i++) {
    const target = refFrames ? refFrames[i] : ref;
    let sum = 0;
    for (let k = 0; k < target.length; k++) sum += Math.abs(frames[i][k] - target[k]);
    total += sum / target.length;
  }
  return frames.length ? total / frames.length : 0;
};

/**
 * Kareleri zaman-ortalama referansa göre hizalar. İlk kare de referansa göre
 * kaydırılır (referans ortalamadır, ilk kare değil).
 */
export function correctMotion(s: Series4D, opts: { maxShift?: number } = {}): MotionResult {
  const err = validateSeries(s);
  if (err) throw new Error(err);
  const { width: w, height: h, frames } = s;
  const maxShift = opts.maxShift ?? DEFAULT_MAX_SHIFT;

  // Referans: ilk kare (kontrast öncesi). Kontrast gelişi referansı
  // bulanıklaştırıp hizalamayı kaydırabildiği için zamansal ortalama yerine
  // ilk kare + yüksek geçiren karşılaştırma kullanılır.
  const ref = frames[0];
  const shifts: MotionShift[] = [];
  const corrected: Float32Array[] = [];
  const beforeSads: number[] = [];
  for (const f of frames) {
    const est = estimateTranslation(ref, f, w, h, maxShift);
    // estimateTranslation `mov(x,y) ≈ ref(x+dx,y+dy)` verir; düzeltme ters yönde.
    shifts.push({ dx: est.dx, dy: est.dy, sad: est.sad });
    // Önce/sonra ölçütü: yüksek geçiren (yapısal) fark.
    beforeSads.push(meanSad(highPass(ref, w, h), [highPass(f, w, h)]));
    corrected.push(est.dx || est.dy ? shiftFrame(f, w, h, -est.dx, -est.dy) : f);
  }
  const beforeMeanSad = beforeSads.length ? beforeSads.reduce((a, b) => a + b, 0) / beforeSads.length : 0;
  const afterMeanSad = meanSad(highPass(ref, w, h), corrected.map((f) => highPass(f, w, h)));
  const moved = shifts.filter((x) => x.dx !== 0 || x.dy !== 0).length;
  return {
    frames: corrected,
    shifts,
    beforeMeanSad,
    afterMeanSad,
    note:
      `${moved}/${shifts.length} kare kaydırıldı (öteleme; ±${maxShift} px, ilk kare referansı). ` +
      `Yapısal ortalama fark ${beforeMeanSad.toFixed(2)} → ${afterMeanSad.toFixed(2)}. ` +
      "Rotasyon/elastik deformasyon ve parlaklık değişimi düzeltilmez.",
  };
}

/** Voksel bazlı zamansal ortanca (harekete dayanıklı referans). */
export function medianFrame(frames: readonly Float32Array[], n: number): Float32Array {
  const out = new Float32Array(n);
  if (!frames.length) return out;
  const col = new Float32Array(frames.length);
  const mid = frames.length >> 1;
  for (let i = 0; i < n; i++) {
    for (let k = 0; k < frames.length; k++) col[k] = frames[k][i];
    const arr = Array.prototype.slice.call(col).sort((a: number, b: number) => a - b);
    out[i] = frames.length % 2 ? arr[mid] : (arr[mid - 1] + arr[mid]) / 2;
  }
  return out;
}

export interface RoiVoxel { x: number; y: number }

/** ROI içindeki voksellerin ortalama yoğunluk eğrisi (HU). */
export function roiCurve(s: Series4D, roi: readonly RoiVoxel[], opts: { secondsPerFrame?: number } = {}): Curve {
  const err = validateSeries(s);
  if (err) throw new Error(err);
  if (!roi.length) throw new Error("ROI boş.");
  const idx: number[] = [];
  for (const p of roi) {
    if (!Number.isInteger(p.x) || !Number.isInteger(p.y) || p.x < 0 || p.y < 0 || p.x >= s.width || p.y >= s.height) {
      throw new Error(`ROI vokseli sınır dışında (${p.x},${p.y}).`);
    }
    idx.push(p.y * s.width + p.x);
  }
  const spf = opts.secondsPerFrame ?? DEFAULT_SECONDS_PER_FRAME;
  const t = s.frames.map((_, i) => i * spf);
  const v = s.frames.map((f) => meanOf(f, idx));
  return { t, v };
}

export interface AifResult {
  curve: Curve;
  /** Seçilen voksellerin doğrusal indeksleri (ilk `count` tanesi ortalama için). */
  voxelIndices: number[];
  peak: number;
  timeToPeakSec: number;
  note: string;
}

/**
 * Otomatik AIF adayı: her voksel için genlik/zirve zamanı/genişlik skoru
 * hesaplanır, en iyi `pick` vokselin ortalama eğrisi AIF sayılır.
 *
 * Sezgiseldir: gerçek klinik yazılımlar arter maskesi/atlas kullanır. Seçim
 * arayüzde gösterilir ve hekim değiştirebilir (bkz. `selectAif`).
 */
export function autoAifCurve(
  s: Series4D,
  opts: { secondsPerFrame?: number; pick?: number; maxShift?: number; stride?: number } = {},
): AifResult | null {
  const err = validateSeries(s);
  if (err) throw new Error(err);
  const { width: w, height: h } = s;
  const n = s.frames.length;
  const nv = w * h;
  const onset = Math.max(1, Math.min(3, n));
  const baseline = new Float32Array(nv);
  for (let k = 0; k < nv; k += 1) {
    let b = 0;
    for (let i = 0; i < onset; i++) b += s.frames[i][k];
    baseline[k] = b / onset;
  }
  const stride = Math.max(1, Math.floor(opts.stride ?? 1));
  const scores: { idx: number; score: number }[] = [];
  for (let y = 0; y < h; y += stride) {
    for (let x = 0; x < w; x += stride) {
      const k = y * w + x;
      let peak = -Infinity;
      let iPeak = 0;
      for (let i = 0; i < n; i++) {
        if (s.frames[i][k] > peak) { peak = s.frames[i][k]; iPeak = i; }
      }
      const amp = peak - baseline[k];
      if (!(amp > 0)) continue;
      const half = baseline[k] + amp / 2;
      let a = iPeak;
      let b = iPeak;
      while (a > 0 && s.frames[a][k] > half) a--;
      while (b < n - 1 && s.frames[b][k] > half) b++;
      const width = b - a;
      if (width > n * 0.6) continue; // çok geniş eğri venöz/geç faz
      const score = amp * (1 / (1 + iPeak / 3)) * (1 / (1 + width / 4));
      scores.push({ idx: k, score });
    }
  }
  if (!scores.length) return null;
  scores.sort((p, q) => q.score - p.score);
  const pick = Math.max(1, Math.min(opts.pick ?? 8, scores.length));
  const chosen = scores.slice(0, pick).map((x) => x.idx);
  const spf = opts.secondsPerFrame ?? DEFAULT_SECONDS_PER_FRAME;
  const t = s.frames.map((_, i) => i * spf);
  const v = s.frames.map((f) => meanOf(f, chosen));
  let peak = -Infinity;
  let iPeak = 0;
  v.forEach((val, i) => { if (val > peak) { peak = val; iPeak = i; } });
  return {
    curve: { t, v },
    voxelIndices: chosen,
    peak,
    timeToPeakSec: t[iPeak],
    note:
      `AIF adayı ${pick} vokselin ortalaması (otomatik seçim; sezgisel). ` +
      "Arter maskesi/atlas kullanılmaz — hekim doğrulaması gerekir.",
  };
}

export interface PerfusionOptions {
  secondsPerFrame?: number;
  /** Tekil değer kesme oranı (0–1). Gürültülü veride 0,05–0,15. */
  truncation?: number;
  /** Eşik: rölatif CBF (normal dokuya göre) altı core. */
  coreRelCbf?: number;
  /** Eşik: Tmax (sn) üstü penumbra. */
  penumbraTmaxSec?: number;
  /** Voksel boyutu (mm). Verilirse hacim mL olarak hesaplanır. */
  pixelSpacingMm?: [number, number];
  sliceThicknessMm?: number;
  /** Hız için voksel atlama (1 = tümü). Hacimler stride² ile ölçeklenir. */
  sampleStride?: number;
}

export interface PerfusionSummary {
  frames: number;
  secondsPerFrame: number;
  /** Normal doku referansı (üst %10 medyanı) — rölatif CBF buna bölünür. */
  referenceCbf: number;
  coreVoxels: number;
  penumbraVoxels: number;
  coreMl: number;
  penumbraMl: number;
  mismatchRatio: number | null;
  voxelVolumeMl: number;
  thresholds: { coreRelCbf: number; penumbraTmaxSec: number };
  /** Haritalar (rölatif CBF ve Tmax) — arayüz/QA için. */
  maps: { relCbf: Float32Array; tmax: Float32Array };
  note: string;
}

const median = (arr: number[]): number => {
  if (!arr.length) return 0;
  const s = [...arr].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
};

/**
 * Voksel düzeyinde dekonvolüsyon: AIF'ten kurulan Toeplitz matrisi **bir kez**
 * ayrıştırılır, her voksele aynı sözde-ters uygulanır (O(n²) voksel başına).
 * Eşikleri geçen voksellerin geometrik hacmi mL olarak döner.
 */
export function perfusionMaps(s: Series4D, aif: Curve, opts: PerfusionOptions = {}): PerfusionSummary {
  const err = validateSeries(s);
  if (err) throw new Error(err);
  const { width: w, height: h } = s;
  const n = s.frames.length;
  const dt = opts.secondsPerFrame ?? DEFAULT_SECONDS_PER_FRAME;
  const nv = w * h;
  const onset = Math.max(1, Math.min(8, bolusOnset(aif)));
  let aifBase = 0;
  for (let i = 0; i < onset; i++) aifBase += aif.v[i];
  aifBase /= onset;

  const a = new Array<number>(n).fill(0);
  for (let i = 0; i < n; i++) a[i] = Math.max(0, (aif.v[i] ?? 0) - aifBase);
  // A Toeplitz (n×n): A[i][j] = a[i-j], i>=j.
  const A: number[][] = Array.from({ length: n }, (_, i) => Array.from({ length: n }, (_, j) => (i >= j ? a[i - j] : 0)));
  const AtA: number[][] = Array.from({ length: n }, (_, i) => Array.from({ length: n }, (_, j) => {
    let sum = 0;
    for (let k = 0; k < n; k++) sum += A[k][i] * A[k][j];
    return sum;
  }));
  const { values, vectors } = jacobiEigen(AtA);
  const maxVal = Math.max(...values.map((v) => Math.abs(v)), 1e-12);
  const trunc = Math.min(0.9, Math.max(0, opts.truncation ?? 0.05));
  const inv = values.map((lam) => (Math.abs(lam) < trunc * maxVal || Math.abs(lam) < 1e-12 ? 0 : 1 / lam));

  const coreRelCbf = opts.coreRelCbf ?? 0.3;
  const penumbraTmaxSec = opts.penumbraTmaxSec ?? 6;
  const stride = Math.max(1, Math.floor(opts.sampleStride ?? 1));
  const relCbf = new Float32Array(nv);
  const tmax = new Float32Array(nv);
  const cbfs: number[] = [];
  const tissueCbf = new Float32Array(nv);

  for (let y = 0; y < h; y += stride) {
    for (let x = 0; x < w; x += stride) {
      const k = y * w + x;
      let base = 0;
      for (let i = 0; i < onset; i++) base += s.frames[i][k];
      base /= onset;
      // c = doku konsantrasyonu; sözde-ters: h = V Λ⁻¹ Vᵀ (dt Aᵀ c)
      const Atc = new Array<number>(n).fill(0);
      for (let i = 0; i < n; i++) {
        let sum = 0;
        for (let kk = 0; kk < n; kk++) sum += A[kk][i] * Math.max(0, (s.frames[kk][k] ?? 0) - base);
        Atc[i] = sum * dt;
      }
      const proj = new Array<number>(n).fill(0);
      for (let i = 0; i < n; i++) {
        let sum = 0;
        for (let j = 0; j < n; j++) sum += vectors[j][i] * Atc[j];
        proj[i] = sum * inv[i];
      }
      const hh = new Array<number>(n).fill(0);
      for (let i = 0; i < n; i++) {
        let sum = 0;
        for (let j = 0; j < n; j++) sum += vectors[i][j] * proj[j];
        hh[i] = Math.max(0, sum);
      }
      let cbf = 0;
      let cbv = 0;
      for (let i = 0; i < n; i++) {
        cbf = Math.max(cbf, hh[i]);
        cbv += hh[i] * dt;
      }
      const mtt = cbf > 0 ? cbv / cbf : 0;
      void mtt;
      // Tmax: kalıntı fonksiyonu ilk kez 0.9'un altına indiği an (ctp.deconvolve ile aynı tanım).
      let tmaxSec = 0;
      if (cbv > 0) {
        let cum = 0;
        for (let i = 0; i < n; i++) {
          cum += hh[i] * dt;
          const r = 1 - cum / cbv;
          if (r < 0.9) { tmaxSec = i * dt; break; }
        }
      }
      tissueCbf[k] = cbf;
      cbfs.push(cbf);
      tmax[k] = tmaxSec;
    }
  }

  const sorted = [...cbfs].filter((v) => v > 0).sort((p, q) => q - p);
  const refCount = Math.max(1, Math.ceil(sorted.length * 0.1));
  const referenceCbf = median(sorted.slice(0, refCount)) || 0;

  let coreVoxels = 0;
  let penumbraVoxels = 0;
  for (let y = 0; y < h; y += stride) {
    for (let x = 0; x < w; x += stride) {
      const k = y * w + x;
      const rc = referenceCbf > 0 ? tissueCbf[k] / referenceCbf : 0;
      relCbf[k] = rc;
      const isCore = rc > 0 && rc < coreRelCbf;
      const isPenumbra = !isCore && tmax[k] >= penumbraTmaxSec;
      if (isCore) coreVoxels++;
      else if (isPenumbra) penumbraVoxels++;
    }
  }

  const [sx, sy] = opts.pixelSpacingMm ?? [1, 1];
  const tz = opts.sliceThicknessMm ?? 1;
  const voxelVolumeMl = (sx * sy * tz * stride * stride) / 1000;
  const coreMl = coreVoxels * voxelVolumeMl;
  const penumbraMl = penumbraVoxels * voxelVolumeMl;
  const mismatchRatio = coreMl > 0 ? penumbraMl / coreMl : null;

  return {
    frames: n,
    secondsPerFrame: dt,
    referenceCbf,
    coreVoxels,
    penumbraVoxels,
    coreMl,
    penumbraMl,
    mismatchRatio,
    voxelVolumeMl,
    thresholds: { coreRelCbf, penumbraTmaxSec },
    maps: { relCbf, tmax },
    note:
      `Eşikler: rölatif CBF < ${Math.round(coreRelCbf * 100)}% (core), Tmax ≥ ${penumbraTmaxSec} sn (penumbra). ` +
      `Hacimler ${sx}×${sy} mm piksel, ${tz} mm kesit varsayımıyla geometriktir${stride > 1 ? ` (${stride}× örnekleme)` : ""}. ` +
      "Değerler deneysel ve rölatiftir; mutlak akım hesaplanmaz, segmentasyon klinik olarak doğrulanmadı ve hekim doğrulaması gerektirir.",
  };
}

export interface RegionCurve { label: string; voxels: number; curve: Curve }

export interface RegionPerfusionSummary {
  regions: { label: string; voxels: number; relCbf: number; relCbv: number; mttSec: number; tmaxSec: number; core: boolean; penumbra: boolean }[];
  coreMl: number;
  penumbraMl: number;
  mismatchRatio: number | null;
  voxelVolumeMl: number;
  thresholds: { coreRelCbf: number; penumbraTmaxSec: number };
  note: string;
}

/**
 * Bölge (ROI) düzeyinde özet: her bölgenin eğrisi AIF ile dekonvolve edilir,
 * referans normal doku en yüksek rCBF'li bölgedir; `voxels` alanı bölgenin
 * voksel sayısıdır. Hacim yalnız `pixelSpacingMm` + `sliceThicknessMm` verilirse
 * mL olur, aksi hâlde 0 döner ve not bunu yazar.
 */
export function perfusionFromRegions(
  regions: readonly RegionCurve[],
  aif: Curve,
  opts: PerfusionOptions = {},
): RegionPerfusionSummary | null {
  if (regions.length === 0) return null;
  const coreRelCbf = opts.coreRelCbf ?? 0.3;
  const penumbraTmaxSec = opts.penumbraTmaxSec ?? 6;
  const calc = regions.map((r) => {
    const d = deconvolve(r.curve, aif, { truncation: opts.truncation ?? 0.05, subtractBaseline: true });
    return { r, d };
  });
  const refCbf = Math.max(...calc.map((c) => c.d.cbf), 0);
  const refCbv = Math.max(...calc.map((c) => c.d.cbv), 0);
  // Geçersiz referansta sıfır değerle normalmiş gibi rapor üretme.
  if (!Number.isFinite(refCbf) || !Number.isFinite(refCbv) || refCbf <= 1e-12 || refCbv <= 1e-12) return null;
  const rel = calc.map((c) => ({
    label: c.r.label,
    voxels: Math.max(0, Math.round(c.r.voxels)),
    relCbf: refCbf > 0 ? c.d.cbf / refCbf : 0,
    relCbv: refCbv > 0 ? c.d.cbv / refCbv : 0,
    mttSec: c.d.mttSec,
    tmaxSec: c.d.tmaxSec,
  }));
  const coreRegions = rel.filter((r) => r.relCbf > 0 && r.relCbf < coreRelCbf);
  const penumbraRegions = rel.filter((r) => r.tmaxSec >= penumbraTmaxSec && !coreRegions.includes(r));
  const hasGeom = !!opts.pixelSpacingMm && (opts.sliceThicknessMm ?? 0) > 0;
  const [sx, sy] = opts.pixelSpacingMm ?? [1, 1];
  const tz = opts.sliceThicknessMm ?? 1;
  const voxelVolumeMl = hasGeom ? (sx * sy * tz) / 1000 : 0;
  const coreMl = coreRegions.reduce((a, r) => a + r.voxels, 0) * voxelVolumeMl;
  const penumbraMl = penumbraRegions.reduce((a, r) => a + r.voxels, 0) * voxelVolumeMl;
  const mismatchRatio = coreMl > 0 ? penumbraMl / coreMl : null;
  return {
    regions: rel.map((r) => ({ ...r, core: coreRegions.includes(r), penumbra: penumbraRegions.includes(r) })),
    coreMl,
    penumbraMl,
    mismatchRatio,
    voxelVolumeMl,
    thresholds: { coreRelCbf, penumbraTmaxSec },
    note:
      `Bölge bazlı dekonvolüsyon (kesilmiş SVD); core: rCBF < ${Math.round(coreRelCbf * 100)}%, penumbra: Tmax ≥ ${penumbraTmaxSec} sn. ` +
      (hasGeom
        ? `Hacimler ${sx}×${sy} mm piksel ve ${tz} mm kesit ile geometriktir.`
        : "Voksel geometrisi (piksel aralığı/kesit kalınlığı) verilmediği için hacim mL olarak hesaplanmadı.") +
      " Rölatif değerlerdir; hekim doğrulaması gerekir.",
  };
}

/** Rapor metni (kısa, sayılarla). */
export function perfusionText(p: { coreMl: number; penumbraMl: number; mismatchRatio: number | null; note: string }): string {
  const fmt = (v: number) => (Number.isFinite(v) ? v.toFixed(1) : "-");
  return [
    `CTP hacimleri — core ${fmt(p.coreMl)} mL · penumbra ${fmt(p.penumbraMl)} mL · mismatch ${p.mismatchRatio === null ? "hesaplanamadı" : p.mismatchRatio.toFixed(1)}`,
    "Deneysel rölatif dekonvolüsyon ve geometrik hacimdir; seçilen referansın normal doku olduğu doğrulanmamıştır. Tmax adıyla gösterilen süre gerçek Tmax değil, düşüş başlangıcı yaklaşımıdır. Klinik olarak doğrulanmamıştır; tanı ve tedavide kullanılmamalıdır.",
  ].join("\n");
}
