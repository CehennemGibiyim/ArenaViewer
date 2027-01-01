/**
 * Fotometrik yorum (Photometric Interpretation) yardımcıları — `f-pixel`.
 *
 * DICOM renkli görüntülerde piksel verisi farklı düzenlerde gelir:
 *  - **MONOCHROME1/2**: tek örnek (gri). MONOCHROME1'de düşük değer beyazdır.
 *  - **RGB / YBR_FULL / YBR_FULL_422 / YBR_PARTIAL_422 / YBR_PARTIAL_420**: 3 örnek;
 *    YBR olanlar önce RGB'ye çevrilir. 4:2:2/4:2:0'da renk örnekleri yatay/dikey
 *    olarak seyreltilmiştir (piksel başına 2 ya da 1,5 bayt).
 *  - **PALETTE COLOR**: 1 örnek + (0028,1101–1103)/(0028,1201–1203) LUT tablosu.
 *  - **Planar Configuration = 1**: R/G/B düzlemleri art arda (piksel değil düzlem sıralı).
 *
 * Bu modül saf fonksiyonlardır; DICOM ayrıştırıcı (`dicom.ts`) buradan çağırır ve
 * testler doğrudan bu fonksiyonları sınar. Çıktı her zaman **32-bit RGBA**
 * (`0xAABBGGRR`) tamponudur — görüntüleyici tuvali doğrudan bu tamponu yazar.
 */
import type { PaletteColorLUT } from "./types";

/** Renkli mi? (3 örnek ya da palet) */
export function isColorPhotometric(photometric: string, samples: number): boolean {
  return samples >= 3 || photometric === "PALETTE COLOR";
}

/** 4:2:2 / 4:2:0 seyreltilmiş mi? */
export function isSubsampled(photometric: string): boolean {
  return /_422$|_420$/.test(photometric);
}

/** YBR ailesi mi? */
export function isYbr(photometric: string): boolean {
  return photometric.startsWith("YBR");
}
/** Nadir YBR türevleri (JPEG 2000 renk dönüşümleri) mi? YBR_RCT (dönüştürülebilir) ya da YBR_ICT (dönüştürülmez). */
export function isYbrDerivative(photometric: string): boolean {
  return photometric === "YBR_RCT" || photometric === "YBR_ICT";
}

/** YBR_RCT (reversible color transform) mi? */
export function isRct(photometric: string): boolean {
  return photometric === "YBR_RCT";
}

/** YBR_ICT (irreversible color transform) mi? */
export function isIct(photometric: string): boolean {
  return photometric === "YBR_ICT";
}

/**
 * Standart YBR (BT.601 tabanlı, 4:2:2/4:2:0 dahil) mi? Nadir türevler
 * (YBR_RCT/YBR_ICT) bu taşıma fonksiyonundan yararlanır ama farklı matrisle
 * dönüştürülür, bu yüzden ayrı tanımak gerekir.
 */
export function isStandardYbr(photometric: string): boolean {
  return isYbr(photometric) && !isYbrDerivative(photometric);
}

/** Dar aralıklı (partial range) YBR mi? (JPEG/native 4:2:2 çoğunlukla partial) */
export function isPartialRange(photometric: string): boolean {
  return photometric.includes("PARTIAL") || photometric.includes("422") || photometric.includes("420");
}

/** 16 bit renk değerini 8 bite indirger (bitsStored 8 ise dokunmaz). */
export function scaleTo8(v: number, bitsStored = 8): number {
  if (!(v > 0)) return 0;
  const shift = Math.max(0, Math.min(8, (bitsStored || 8) - 8));
  const x = shift > 0 ? v / (1 << shift) : v;
  return Math.max(0, Math.min(255, Math.round(x)));
}

/**
 * YBR → RGB. `full` = Y/Cb/Cr tam aralıklı (0–255); partial'da Y 16–235,
 * Cb/Cr 16–240 aralığındadır (BT.601).
 */
export function ybrToRgb(y: number, cb: number, cr: number, partial = false): [number, number, number] {
  let r: number, g: number, b: number;
  if (partial) {
    const yy = Math.max(0, Math.min(255, (y - 16) * 1.164));
    const cbb = cb - 128, crr = cr - 128;
    r = yy + 1.596 * crr;
    g = yy - 0.813 * crr - 0.391 * cbb;
    b = yy + 2.018 * cbb;
  } else {
    const cbb = cb - 128, crr = cr - 128;
    r = y + 1.402 * crr;
    g = y - 0.344136 * cbb - 0.714136 * crr;
    b = y + 1.772 * cbb;
  }
  return [Math.max(0, Math.min(255, Math.round(r))), Math.max(0, Math.min(255, Math.round(g))), Math.max(0, Math.min(255, Math.round(b)))];
}

/**
 * YBR_RCT → RGB (dönüştürülebilir renk dönüşümü, JPEG 2000).
 * `y`, `cb`, `cr` 0–255 tam aralıklı (Cb/Cr nötr noktası 128).
 * Matris, DICOM PS3.3 / JPEG 2000 RCT ters dönüşümüdür.
 */
export function rctToRgb(y: number, cb: number, cr: number): [number, number, number] {
  const yy = Math.max(0, Math.min(255, y));
  const cbN = cb - 128, crN = cr - 128;
  const r = yy + crN + cbN;
  const g = yy - crN;
  const b = yy + crN - cbN;
  return [Math.max(0, Math.min(255, Math.round(r))), Math.max(0, Math.min(255, Math.round(g))), Math.max(0, Math.min(255, Math.round(b)))];
}

/**
 * YBR_ICT → RGB (dönüştürülmez renk dönüşümü, JPEG 2000 / BT.709 tabanlı).
 * `y`, `cb`, `cr` 0–255 tam aralıklı (Cb/Cr nötr noktası 128).
 */
export function ictToRgb(y: number, cb: number, cr: number): [number, number, number] {
  const yy = Math.max(0, Math.min(255, y));
  const cbN = cb - 128, crN = cr - 128;
  const r = yy + 1.5748 * crN;
  const g = yy - 0.1873 * cbN - 0.4681 * crN;
  const b = yy + 1.8556 * cbN;
  return [Math.max(0, Math.min(255, Math.round(r))), Math.max(0, Math.min(255, Math.round(g))), Math.max(0, Math.min(255, Math.round(b)))];
}

/**
 * Renkli bir seri için pencere/renk haritası denetimi (f-pixel).
 * `colorToRgba`'nın hangi yolu kullanacağını ve renk haritasının doğasını
 * özetleyen bilgisel nesne döndürür — görüntüleyici rozeti/denetim için.
 * `measurements` renkli serilerde ölçüm pencere uygulanmadığını belirtir
 * (renkli seriler pencere yerine doğrudan renk haritası kullanır).
 */
export interface ColorMapInfo {
  family: "YBR" | "YBR_RCT" | "YBR_ICT" | "RGB" | "PALETTE";
  /** Renk haritası yolu: "ybr-601" | "rct" | "ict" | "rgb-direct" | "palette-lut" */
  path: "ybr-601" | "rct" | "ict" | "rgb-direct" | "palette-lut";
  /** YBR ise dar aralıklı (partial) mi */
  partial: boolean;
  /** Renkli seride ölçüm pencere uygulanmaz (renk haritası kendi penceredir) */
  windowApplied: false;
  /** Kullanılan matris/karma kısa notu */
  note: string;
}

export function colorMapInfo(photometric: string, samples: number): ColorMapInfo {
  if (photometric === "PALETTE COLOR") {
    return { family: "PALETTE", path: "palette-lut", partial: false, windowApplied: false, note: "LUT indeks → RGB (firstMapped/8-16 bit)" };
  }
  if (isRct(photometric)) {
    return { family: "YBR_RCT", path: "rct", partial: false, windowApplied: false, note: "RCT (dönüştürülebilir) YBR→RGB matrisi" };
  }
  if (isIct(photometric)) {
    return { family: "YBR_ICT", path: "ict", partial: false, windowApplied: false, note: "ICT (BT.709) YBR→RGB matrisi" };
  }
  if (isStandardYbr(photometric)) {
    const partial = isPartialRange(photometric);
    return {
      family: "YBR", path: "ybr-601", partial, windowApplied: false,
      note: partial ? "BT.601 dar aralık (partial) YBR→RGB" : "BT.601 tam aralık YBR→RGB",
    };
  }
  return { family: "RGB", path: "rgb-direct", partial: false, windowApplied: false, note: "RGB doğrudan harita (codec RGB verdi)" };
}

// ───────────── Segmentli palet LUT (DICOM PS3.3 C.7.9.2) ─────────────
//
// Bazı dosyalar (özellikle DICOM'un yayımladığı renk paletleri) palet verisini
// **segmentli** sözdizimiyle taşır: (0028,1221–1223) bir *komut/değer* akışıdır.
// Her segment iki birimle başlar: `opcode` ve `length`.
//   0 — **kesikli (discrete)**: ardından `length` adet giriş değeri gelir.
//   1 — **doğrusal (linear)**: ardından **tek** değer gelir; önceki girişten bu
//       değere `length` adımda doğrusal geçiş üretilir (ilk adım hariç).
//   2 — **dolaylı (indirect)**: ardından bir konum gelir (8-bit: 4 bayt,
//       16-bit: 2 sözcük); oradan başlayarak `length` segment okunur.
// Diğer opcode'lar standarda aykırıdır; çözüm o noktada durur ve `error` yazılır
// (sessizce yanlış renk üretilmez).
//
// 8-bit paletlerde akış **bayt**, 16-bit paletlerde **16-bit sözcük** akışıdır;
// bu yüzden çözücü birim akışı üzerinde çalışır, bayt/sözcük ayrımını çağıran yapar.

export interface SegmentedLutResult {
  /** Çözülen LUT girişleri (palet değerleri, bit derinliğine göre 0–255 / 0–65535). */
  values: number[];
  /** Çözülen segment (opcode) adedi. */
  segments: number;
  /** Simple/linear ilk segment ya da bilinmeyen opcode gibi durumlarda kısa açıklama. */
  error?: string;
}

/**
 * Segmentli palet LUT verisini düz giriş listesine açar (saf fonksiyon).
 * `data` birim akışıdır (8 bit → bayt, 16 bit → sözcük). Kesik/bozuk veri
 * istisna fırlatmaz; o ana kadar çözülen değerleri ve `error` alanını döndürür.
 */
export function decodeSegmentedLut(
  data: ArrayLike<number>,
  bits: number = 8,
  opts: { maxDepth?: number } = {}
): SegmentedLutResult {
  const wide = bits === 16;
  const clip = (v: number) => {
    const n = Math.round(Number.isFinite(v) ? v : 0);
    return wide ? Math.max(0, Math.min(65535, n)) : Math.max(0, Math.min(255, n));
  };
  const unit = (i: number) => {
    const v = data[i];
    return typeof v === "number" && Number.isFinite(v) ? v : 0;
  };
  const values: number[] = [];
  const maxDepth = opts.maxDepth ?? 6;
  let error: string | undefined;
  const fail = (msg: string) => { if (!error) error = msg; };

  /** 8-bit akışta 4 bayt, 16-bit akışta 2 sözcük: dolaylı segment konumu. */
  const readOffset = (i: number): number => {
    if (!wide) {
      return ((unit(i) | (unit(i + 1) << 8) | (unit(i + 2) << 16) | (unit(i + 3) << 24)) >>> 0);
    }
    return (((unit(i + 1) << 16) | unit(i)) >>> 0);
  };
  const offsetUnits = wide ? 2 : 4;

  /**
   * `start` biriminden başlayarak en çok `limit` segment okur. Dolaylı segment
   * kendini özyinelemeli çağırır; `prev` son üretilen giriş değeridir.
   */
  const run = (start: number, limit: number | null, prevIn: number | null, depth: number): void => {
    let o = start;
    let prev = prevIn;
    let read = 0;
    while (o + 1 < data.length && (limit === null || read < limit)) {
      const opcode = unit(o);
      const len = unit(o + 1);
      o += 2;
      if (opcode === 0) {
        // Kesikli segment: `len` adet düz giriş
        const n = Math.max(0, Math.min(len, data.length - o));
        for (let i = 0; i < n; i++) values.push(clip(unit(o + i)));
        o += n;
        if (n < len) fail(`kesikli segment kısa (${n}/${len} giriş)`);
        if (n > 0) prev = values[values.length - 1];
      } else if (opcode === 1) {
        // Doğrusal segment: önceki değerden `y1`'e `len` adımda geçiş
        if (o >= data.length) { fail("doğrusal segment verisi kesik"); break; }
        const y1 = clip(unit(o));
        o += 1;
        if (prev === null) {
          // Standarda göre ilk segment doğrusal olamaz; sıfırdan başlatıp uyarırız.
          fail("ilk segment doğrusal olamaz");
          for (let i = 0; i < len; i++) values.push(y1);
        } else if (prev === y1) {
          for (let i = 0; i < len; i++) values.push(y1);
        } else {
          const step = (y1 - prev) / len;
          for (let k = 1; k <= len; k++) values.push(clip(prev + step * k));
        }
        prev = values[values.length - 1] ?? prev;
      } else if (opcode === 2) {
        // Dolaylı segment: başka bir konumdaki `len` segmenti buraya eklenir
        if (prev === null) { fail("ilk segment dolaylı olamaz"); break; }
        if (depth >= maxDepth) { fail("dolaylı segment derinliği aşıldı"); break; }
        const raw = readOffset(o);
        o += offsetUnits;
        // Standarda göre konum bayt ofsetidir; 16-bit akışta sözcük indeksine çevrilir.
        const target = raw < data.length ? raw : wide ? Math.floor(raw / 2) : -1;
        if (!(target >= 0 && target < data.length)) { fail("dolaylı segment konumu aralık dışı"); break; }
        const before = values.length;
        run(target, len, prev, depth + 1);
        if (values.length === before) fail("dolaylı segment boş döndü");
        prev = values[values.length - 1] ?? prev;
        // Dolaylı segment akışın sonudur: konumun gösterdiği blok ayrı yerde
        // durur, kaldığımız yerden okumaya devam etmek aynı girişleri ikinci kez
        // eklerdi. Bu yüzden bu akış burada biter.
        break;
      } else {
        fail(`bilinmeyen segment türü ${opcode}`);
        break;
      }
      read += 1;
    }
    if (limit !== null && read < limit && !error) fail(`beklenen ${limit} segmentten ${read} tanesi okundu`);
  };

  run(0, null, null, 0);
  return { values, segments: countSegments(data, bits), ...(error ? { error } : {}) };
}

/** Akıştaki üst düzey segment adedini sayar (dolaylı segmentlere girmez). */
function countSegments(data: ArrayLike<number>, bits: number): number {
  const wide = bits === 16;
  let o = 0, n = 0;
  while (o + 1 < data.length) {
    const opcode = data[o], len = data[o + 1];
    n += 1;
    if (opcode === 0) o += 2 + len;
    else if (opcode === 1) o += 3;
    else if (opcode === 2) break; // dolaylı segment akışın sonudur
    else break;
  }
  return n;
}

/** LUT'un sonundan geriye doğru (0,0,0) olan giriş sayısı (tanımsız kuyruk). */
function emptyTail(lut: PaletteColorLUT): number {
  const n = Math.max(1, lut.numEntries);
  let tail = 0;
  for (let i = n - 1; i >= 0; i--) {
    if (lut.r[i] || lut.g[i] || lut.b[i]) break;
    tail += 1;
  }
  return tail;
}

/** Palet LUT'unun arayüzde gösterilecek özeti (giriş sayısı, bit, segment, örnek renkler). */
export interface PaletteLutInfo {
  entries: number;
  firstMapped: number;
  bits: number;
  segments: number;
  segmented: boolean;
  decodedSegments?: number;
  /**
   * Sondan başlayarak (0,0,0) olan giriş sayısı — kesik/eksik LUT göstergesi.
   * Siyah **geçerli** bir palet rengi olabildiği için ortadaki siyah girişler
   * sayılmaz; yalnız kuyruk (tanımlanmamış alan) boş sayılır.
   */
  empty: number;
  /** Alfa kanalı giriş sayısı (f-pixel); alfa LUT yoksa undefined. */
  alphaEntries?: number;
  /** En çok 16 örnek renk (indeks + 0–255 RGB). */
  swatches: { index: number; r: number; g: number; b: number }[];
  note: string;
}

export function paletteLutInfo(lut: PaletteColorLUT, maxSwatches = 16): PaletteLutInfo {
  const entries = Math.max(1, lut.numEntries);
  const to8 = (v: number) => (lut.bits === 16 ? Math.min(255, Math.round(v / 256)) : Math.max(0, Math.min(255, v)));
  const empty = emptyTail(lut);
  const swatches: PaletteLutInfo["swatches"] = [];
  const step = Math.max(1, Math.floor(entries / maxSwatches));
  for (let i = 0; i < entries && swatches.length < maxSwatches; i += step) {
    swatches.push({ index: lut.firstMapped + i, r: to8(lut.r[i] ?? 0), g: to8(lut.g[i] ?? 0), b: to8(lut.b[i] ?? 0) });
  }
  const parts = [`${lut.bits}-bit`, `${entries} giriş`, `ilk eşlenen ${lut.firstMapped}`];
  if (lut.segmented) parts.push(`segmentli (${lut.decodedSegments ?? "?"} segment)`);
  else if ((lut.segments ?? 1) > 1) parts.push(`${lut.segments} tanımlayıcı üçlüsü`);
  if (lut.a && lut.a.length > 0) parts.push(`alfa kanalı (${lut.a.length} giriş)`);
  if (empty > 0) parts.push(`${empty} boş giriş`);
  if (lut.problem) parts.push(lut.problem);
  return {
    entries, firstMapped: lut.firstMapped, bits: lut.bits,
    segments: lut.segments ?? 1, segmented: !!lut.segmented, ...(lut.decodedSegments !== undefined ? { decodedSegments: lut.decodedSegments } : {}),
    empty, ...(lut.a && lut.a.length > 0 ? { alphaEntries: lut.a.length } : {}), swatches, note: parts.join(" · "),
  };
}

/**
 * Palet serisinde gerçekten hangi indekslerin kullanıldığını özetler.
 * `outOfRange`: LUT aralığının dışında kalan (kırpılan) piksel sayısı; `unmapped`:
 * LUT'ta karşılığı boş (0,0,0) olan kullanılan indeks sayısı — renk haritası
 * denetiminde «eksik eşleme» uyarısı için.
 */
export function paletteCoverage(
  indices: ArrayLike<number>,
  lut: PaletteColorLUT
): { min: number; max: number; used: number; outOfRange: number; unmapped: number } {
  const entries = Math.max(1, lut.numEntries);
  const defined = entries - emptyTail(lut);
  const seen = new Uint8Array(entries);
  let min = Number.POSITIVE_INFINITY, max = Number.NEGATIVE_INFINITY, outOfRange = 0;
  for (let i = 0; i < indices.length; i++) {
    const raw = indices[i] | 0;
    if (raw < min) min = raw;
    if (raw > max) max = raw;
    const m = raw - lut.firstMapped;
    if (m < 0 || m >= entries) { outOfRange += 1; continue; }
    seen[m] = 1;
  }
  let used = 0, unmapped = 0;
  for (let i = 0; i < entries; i++) {
    if (!seen[i]) continue;
    used += 1;
    if (i >= defined) unmapped += 1; // tanımsız kuyrukta kalan giriş
  }
  if (!Number.isFinite(min)) { min = 0; max = 0; }
  return { min, max, used, outOfRange, unmapped };
}

/** Planar (düzlem sıralı) veriyi piksel sıralı hâle getirir. */
export function deplanarize<T extends ArrayLike<number>>(
  src: T,
  pixels: number,
  samples: number,
  out?: Float32Array | Uint8Array | Uint16Array
): ArrayLike<number> {
  if (samples < 2) return src;
  const dst = out ?? new Uint8Array(pixels * samples);
  for (let s = 0; s < samples; s++) {
    const base = s * pixels;
    for (let i = 0; i < pixels; i++) dst[i * samples + s] = src[base + i];
  }
  return dst;
}

/**
 * Native (sıkıştırılmamış) 8 bit 4:2:2 / 4:2:0 veriyi Y,Cb,Cr üçlülerine açar.
 * 4:2:2: 4 bayt = 2 piksel (Y0,Cb,Y1,Cr). 4:2:0: 6 bayt = 4 piksel (Y0..Y3,Cb,Cr).
 */
export function upsampleSubsampled(src: ArrayLike<number>, pixels: number, rows420 = false): Uint8Array {
  const out = new Uint8Array(pixels * 3);
  if (!rows420) {
    for (let i = 0; i < pixels; i += 2) {
      const o = i * 2;
      const y0 = src[o] ?? 0, cb = src[o + 1] ?? 128, y1 = src[o + 2] ?? y0, cr = src[o + 3] ?? 128;
      out[i * 3] = y0; out[i * 3 + 1] = cb; out[i * 3 + 2] = cr;
      if (i + 1 < pixels) { out[(i + 1) * 3] = y1; out[(i + 1) * 3 + 1] = cb; out[(i + 1) * 3 + 2] = cr; }
    }
    return out;
  }
  // 4:2:0: her 2×2 blok için tek Cb/Cr çifti (bayt sayısı: 4 Y + 1 Cb + 1 Cr = 6)
  for (let p = 0; p < pixels; p += 4) {
    const o = (p / 4) * 6;
    const cb = src[o + 4] ?? 128, cr = src[o + 5] ?? 128;
    for (let k = 0; k < 4 && p + k < pixels; k++) {
      out[(p + k) * 3] = src[o + k] ?? 0;
      out[(p + k) * 3 + 1] = cb;
      out[(p + k) * 3 + 2] = cr;
    }
  }
  return out;
}

export interface ColorOptions {
  photometric: string;
  /** Örnek başına bit (8 ya da 16) */
  bitsStored?: number;
  /** YBR ise RGB'ye çevir (JPEG codec RGB veriyorsa false) */
  convertYbr?: boolean;
}

/**
 * Piksel sıralı renk verisini 32-bit RGBA tamponuna çevirir.
 * `raw` 3 örnek/piksel içermelidir.
 */
export function colorToRgba(raw: ArrayLike<number>, pixels: number, opts: ColorOptions): Uint32Array {
  const rgba = new Uint32Array(pixels);
  const bits = opts.bitsStored ?? 8;
  const convert = opts.convertYbr ?? true;
  const rct = convert && isRct(opts.photometric);
  const ict = convert && isIct(opts.photometric);
  const ybr = convert && isStandardYbr(opts.photometric);
  const partial = ybr && isPartialRange(opts.photometric);
  for (let i = 0; i < pixels; i++) {
    let r = scaleTo8(raw[i * 3], bits);
    let g = scaleTo8(raw[i * 3 + 1], bits);
    let b = scaleTo8(raw[i * 3 + 2], bits);
    if (rct) [r, g, b] = rctToRgb(r, g, b);
    else if (ict) [r, g, b] = ictToRgb(r, g, b);
    else if (ybr) [r, g, b] = ybrToRgb(r, g, b, partial);
    rgba[i] = 0xff000000 | (b << 16) | (g << 8) | r;
  }
  return rgba;
}

/** Çözülmüş renkli karenin gri + RGBA çifti (`colorFrameToGrayRgba` çıktısı). */
export interface ColorFrameConversion {
  gray: Float32Array;
  rgba: Uint32Array;
}

/**
 * Çözülmüş renkli karenin (ardışık R,G,B örnekleri) gri + RGBA karşılığı —
 * `dicom.ts toPixels` renk dalının kare-yolu aynısı: `ybrRaw` ve YBR
 * fotometriyse gri Y kanalı, değilse BT.601 parlaklık; RGBA `colorToRgba`
 * ile aynı bayrakla (codec RGB ürettiyse dönüşüm kapalı, RLE ham YBR'de açık).
 * Kare kısa gelirse `null` döner — çağıran uyumsuz sayar (sessiz kısa dizi yok).
 * Rescale uygulanmaz: kare yolu monokromda da uygulamıyor (varsayılan 1/0).
 */
export function colorFrameToGrayRgba(
  raw: ArrayLike<number>,
  pixels: number,
  opts: { photometric: string; bitsStored?: number; ybrRaw: boolean },
): ColorFrameConversion | null {
  if (!raw || !(pixels > 0) || raw.length < pixels * 3) return null;
  const useY = opts.ybrRaw && (opts.photometric ?? "").toUpperCase().startsWith("YBR");
  const gray = new Float32Array(pixels);
  for (let i = 0; i < pixels; i++) {
    const r = raw[i * 3];
    gray[i] = useY ? r : 0.299 * r + 0.587 * raw[i * 3 + 1] + 0.114 * raw[i * 3 + 2];
  }
  const rgba = colorToRgba(raw, pixels, {
    photometric: opts.photometric,
    bitsStored: opts.bitsStored ?? 8,
    convertYbr: opts.ybrRaw,
  });
  return { gray, rgba };
}

/** PALETTE COLOR: indeks → RGBA (firstMapped ofseti ve 8/16-bit LUT destekli). Alfa LUT varsa opaklık alfa kanalından gelir (f-pixel); yoksa 255. */
export function paletteToRgba(indices: ArrayLike<number>, lut: PaletteColorLUT): Uint32Array {
  const rgba = new Uint32Array(indices.length);
  const n = Math.max(1, lut.numEntries);
  const aFirst = lut.alphaFirstMapped ?? lut.firstMapped;
  const aLen = lut.a ? lut.a.length : 0;
  for (let i = 0; i < indices.length; i++) {
    const mapped = Math.max(0, Math.min(n - 1, (indices[i] | 0) - lut.firstMapped));
    const r = lut.r[mapped] ?? 0, g = lut.g[mapped] ?? 0, b = lut.b[mapped] ?? 0;
    const r8 = lut.bits === 16 ? Math.min(255, Math.round(r / 256)) : r;
    const g8 = lut.bits === 16 ? Math.min(255, Math.round(g / 256)) : g;
    const b8 = lut.bits === 16 ? Math.min(255, Math.round(b / 256)) : b;
    const aMapped = Math.max(0, Math.min(Math.max(0, aLen - 1), (indices[i] | 0) - aFirst));
    const a8 = aLen > 0 ? (lut.a?.[aMapped] ?? 255) : 255;
    rgba[i] = (a8 << 24) | (b8 << 16) | (g8 << 8) | r8;
  }
  return rgba;
}

/**
 * MONOCHROME1 → MONOCHROME2: `k = max + min`, `v' = k − v`.
 * Görüntüleyici her yerde MONOCHROME2 (düşük = siyah) varsayar; ters çevirme
 * pencere/ölçüm öncesinde, tüm kesitler için **tek** sabit ile yapılır (kesitler
 * arasında parlaklık sıçraması olmaması için).
 */
export function monochrome1Invert<T extends ArrayLike<number>>(frames: T[]): { k: number; frames: T[] } {
  let mn = Infinity, mx = -Infinity;
  for (const f of frames) for (let i = 0; i < f.length; i++) { const v = f[i]; if (v < mn) mn = v; if (v > mx) mx = v; }
  if (!Number.isFinite(mn) || !Number.isFinite(mx)) return { k: 0, frames };
  const k = mx + mn;
  const out = frames.map((f) => {
    const Ctor = (f as unknown as { constructor: new (n: number) => T }).constructor;
    const dst = new Ctor(f.length);
    for (let i = 0; i < f.length; i++) (dst as unknown as number[])[i] = k - f[i];
    return dst;
  });
  return { k, frames: out };
}

/** Görüntüleyicide gösterilecek kısa fotometri etiketi. */
export function photometricLabel(photometric: string, samples: number): string {
  if (photometric === "PALETTE COLOR") return "Palet renkli";
  if (samples >= 3) {
    if (isRct(photometric)) return `${photometric} (dönüştürülebilir renk)`;
    if (isIct(photometric)) return `${photometric} (BT.709 renk)`;
    if (isYbr(photometric)) return `${photometric} (renkli)`;
    return "RGB (renkli)";
  }
  return photometric === "MONOCHROME1" ? "MONOCHROME1 (ters)" : photometric === "MONOCHROME2" ? "MONOCHROME2" : photometric || "—";
}
