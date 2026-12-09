/**
 * Segmentasyon editörü çekirdeği (c-seg-rtstruct).
 *
 * Klinik yazılımlarda maske düzenleme (fırça/silgi) ve hacim hesabı buradadır.
 * Maskeler kesit başına 0/1 bayt dizisidir (width×height); dışa aktarım
 * `dicomSeg.ts` (DICOM SEG) ve `rtstruct.ts` (RTSTRUCT) ile yapılır.
 *
 * ÖNEMLİ: Üretilen maskeler hekim düzenlemesine açıktır; motor çıktısı yalnızca
 * başlangıç önerisidir. Hacim, piksel aralığından hesaplanır ve raporda
 * "hekim onayına tabidir" notuyla görünür.
 */

export interface SegMask {
  /** Kesit indeksi → binary maske (1 = segment) */
  slices: Map<number, Uint8Array>;
  width: number;
  height: number;
}

export const SEG_LABEL_MAX = 64;

/**
 * Segmentasyon maskesinin tarayıcıdaki anahtarı. Düzenleyici (`SegEditor`) ve
 * 3B yüzey üreticisi (`segSurface`) **aynı** anahtarı kullanmalı; ayrı yazılırsa
 * hekimin çizdiği maske sessizce "yok" sayılır.
 */
export const maskStorageKey = (seriesId: string) => `segmask:${seriesId}`;

export function emptyMask(width: number, height: number): SegMask {
  return { slices: new Map(), width, height };
}

/** Maske pikselini güvenli biçimde okur. */
export function getPixel(m: SegMask, slice: number, x: number, y: number): 0 | 1 {
  if (x < 0 || y < 0 || x >= m.width || y >= m.height) return 0;
  const s = m.slices.get(slice);
  return s && s[y * m.width + x] ? 1 : 0;
}

/**
 * Dairesel fırça: yarıçap `r` piksel, `erase` ise siler.
 * Maske yoksa oluşturulur (yeni katman gibi davranır).
 */
export function paint(m: SegMask, slice: number, cx: number, cy: number, r: number, erase = false): void {
  if (r <= 0) return;
  let s = m.slices.get(slice);
  if (!s) {
    if (erase) return;
    s = new Uint8Array(m.width * m.height);
    m.slices.set(slice, s);
  }
  const r2 = r * r;
  const x0 = Math.max(0, Math.floor(cx - r)), x1 = Math.min(m.width - 1, Math.ceil(cx + r));
  const y0 = Math.max(0, Math.floor(cy - r)), y1 = Math.min(m.height - 1, Math.ceil(cy + r));
  for (let y = y0; y <= y1; y++) {
    const dy = y - cy;
    for (let x = x0; x <= x1; x++) {
      const dx = x - cx;
      if (dx * dx + dy * dy <= r2) s[y * m.width + x] = erase ? 0 : 1;
    }
  }
}

/**
 * Eşik tabanlı dolgu: verilen HU aralığındaki pikselleri maske içine alır
 * (yalnızca `region` içindeki pikseller; bölge verilmezse tüm görüntü).
 * `grow` bölgesi tohum noktasından bağlantılı bileşen (flood fill) olarak büyür.
 */
export function thresholdFill(
  m: SegMask, slice: number, hu: ArrayLike<number>,
  lo: number, hi: number,
  region?: { x: number; y: number; w: number; h: number },
): number {
  let s = m.slices.get(slice);
  if (!s) { s = new Uint8Array(m.width * m.height); m.slices.set(slice, s); }
  const x0 = Math.max(0, region?.x ?? 0), y0 = Math.max(0, region?.y ?? 0);
  const x1 = Math.min(m.width - 1, (region ? region.x + region.w : m.width) - 1);
  const y1 = Math.min(m.height - 1, (region ? region.y + region.h : m.height) - 1);
  let added = 0;
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const v = hu[y * m.width + x];
      if (v >= lo && v <= hi) { s[y * m.width + x] = 1; added++; }
    }
  }
  return added;
}

/** Tohum noktasından bağlantılı bölge büyütme (4-komşuluk). */
export function growRegion(m: SegMask, slice: number, hu: ArrayLike<number>, seed: { x: number; y: number }, lo: number, hi: number): number {
  const inRange = (x: number, y: number) => {
    const v = hu[y * m.width + x];
    return v >= lo && v <= hi;
  };
  if (seed.x < 0 || seed.y < 0 || seed.x >= m.width || seed.y >= m.height || !inRange(seed.x, seed.y)) return 0;
  let s = m.slices.get(slice);
  if (!s) { s = new Uint8Array(m.width * m.height); m.slices.set(slice, s); }
  const stack: number[] = [seed.y * m.width + seed.x];
  let added = 0;
  while (stack.length) {
    const p = stack.pop()!;
    if (s[p]) continue;
    const x = p % m.width, y = (p - x) / m.width;
    if (!inRange(x, y)) continue;
    s[p] = 1; added++;
    if (x > 0) stack.push(p - 1);
    if (x < m.width - 1) stack.push(p + 1);
    if (y > 0) stack.push(p - m.width);
    if (y < m.height - 1) stack.push(p + m.width);
  }
  return added;
}

/**
 * Kapalı boşluk bölgesini doldurur — **delik içinde ada** (çok düzeyli iç içelik)
 * oluşturmanın editör karşılığı. `(x,y)` boşlukta olmalı ve o boşluk bölgesi
 * görüntü kenarına değmemeli (değiyorsa delik değildir; hiçbir şey yapılmaz).
 *
 * Dönen değer eklenen piksel sayısı; 0 ise nokta dolu ya da bölge dışa açık.
 */
export function fillEnclosed(m: SegMask, slice: number, x: number, y: number): number {
  if (x < 0 || y < 0 || x >= m.width || y >= m.height) return 0;
  const s = m.slices.get(slice);
  if (!s || s[y * m.width + x]) return 0;
  const seen = new Uint8Array(m.width * m.height);
  const region: number[] = [];
  const stack: number[] = [y * m.width + x];
  seen[stack[0]] = 1;
  let touchesBorder = false;
  while (stack.length) {
    const p = stack.pop()!;
    region.push(p);
    const px = p % m.width, py = (p - px) / m.width;
    if (px === 0 || py === 0 || px === m.width - 1 || py === m.height - 1) touchesBorder = true;
    const push = (nx: number, ny: number) => {
      if (nx < 0 || ny < 0 || nx >= m.width || ny >= m.height) return;
      const ni = ny * m.width + nx;
      if (seen[ni] || s[ni]) return;
      seen[ni] = 1;
      stack.push(ni);
    };
    push(px + 1, py); push(px - 1, py); push(px, py + 1); push(px, py - 1);
  }
  if (touchesBorder) return 0;
  for (const p of region) s[p] = 1;
  return region.length;
}

/**
 * Delik **içindeki adayı** siler. Ada olmak için dolu bileşen görüntü kenarına
 * değmemeli **ve** çevresindeki boşluk da dışarıya açılmamalı (yani gerçekten
 * bir halkanın deliğinin içinde olmalı). Dış gövde ve dışa açık bölgeler
 * silinmez — bunun için fırça/silgi kullanılır.
 *
 * Dönen değer silinen piksel sayısı (0 = ada değil / nokta boş).
 */
export function cutEnclosed(m: SegMask, slice: number, x: number, y: number): number {
  const s = m.slices.get(slice);
  if (!s || x < 0 || y < 0 || x >= m.width || y >= m.height || !s[y * m.width + x]) return 0;
  const idx = (px: number, py: number) => py * m.width + px;
  // Deliği olan bileşen: bileşenin komşu boşluğu dışarıya (kenara) ulaşıyorsa ada değildir.
  const outside = floodToBorder(s, m.width, m.height);
  const seen = new Uint8Array(m.width * m.height);
  const region: number[] = [];
  const stack: number[] = [idx(x, y)];
  seen[stack[0]] = 1;
  let touchesOutside = false;
  while (stack.length) {
    const p = stack.pop()!;
    region.push(p);
    const px = p % m.width, py = (p - px) / m.width;
    const push = (nx: number, ny: number) => {
      if (nx < 0 || ny < 0 || nx >= m.width || ny >= m.height) return;
      const ni = ny * m.width + nx;
      if (s[ni]) {
        if (seen[ni]) return;
        seen[ni] = 1;
        stack.push(ni);
      } else if (outside[ni]) {
        touchesOutside = true;
      }
    };
    push(px + 1, py); push(px - 1, py); push(px, py + 1); push(px, py - 1);
  }
  if (touchesOutside) return 0;
  for (const p of region) s[p] = 0;
  return region.length;
}

/**
 * Maskedeki boşluklardan görüntü kenarına ulaşabilenleri işaretler (1 = dış).
 * Yerel yardımcı: `dicomSeg.floodOutside` ile aynı işi yapar; döngüsel import
 * olmaması için burada tutulur.
 */
function floodToBorder(s: Uint8Array, width: number, height: number): Uint8Array {
  const outside = new Uint8Array(width * height);
  const stack: number[] = [];
  const push = (x: number, y: number) => {
    if (x < 0 || y < 0 || x >= width || y >= height) return;
    const i = y * width + x;
    if (s[i] || outside[i]) return;
    outside[i] = 1;
    stack.push(i);
  };
  for (let x = 0; x < width; x++) { push(x, 0); push(x, height - 1); }
  for (let y = 0; y < height; y++) { push(0, y); push(width - 1, y); }
  while (stack.length) {
    const p = stack.pop()!;
    const px = p % width, py = (p - px) / width;
    push(px + 1, py); push(px - 1, py); push(px, py + 1); push(px, py - 1);
  }
  return outside;
}

/** Kesitler arası kopyalama (açısal düzeltme yok; aynı koordinat). */
export function copySlice(m: SegMask, from: number, to: number): boolean {
  const s = m.slices.get(from);
  if (!s) return false;
  m.slices.set(to, Uint8Array.from(s));
  return true;
}

/** Maskeyi temizler (boş kesitler haritadan çıkarılır). */
export function prune(m: SegMask): void {
  for (const [i, s] of [...m.slices]) if (!s.some((v) => v)) m.slices.delete(i);
}

/**
 * İki maskeyi birleştirir (elle çizilen + işaretlerden üretilen). Sonuç yeni
 * bir maskedir; girdiler değişmez. Boyut uyuşmazsa `null` döner (sessiz
 * bozulma yerine açık hata).
 */
export function unionMasks(a: SegMask, b: SegMask): SegMask | null {
  if (a.width !== b.width || a.height !== b.height) return null;
  const out = emptyMask(a.width, a.height);
  for (const src of [a, b]) {
    for (const [idx, bytes] of src.slices) {
      let dst = out.slices.get(idx);
      if (!dst) { dst = new Uint8Array(bytes.length); out.slices.set(idx, dst); }
      for (let i = 0; i < bytes.length; i++) if (bytes[i]) dst[i] = 1;
    }
  }
  return out;
}

/** Maskedeki toplam işaretli piksel sayısı (hacim öncesi hızlı özet). */
export function maskPixelCount(m: SegMask): number {
  let n = 0;
  for (const s of m.slices.values()) for (let i = 0; i < s.length; i++) if (s[i]) n++;
  return n;
}

export interface VolumeResult {
  /** Segment hacmi (mm³) */
  mm3: number;
  /** mL */
  ml: number;
  voxelCount: number;
  /** Maske bulunan kesit aralığı [ilk, son] */
  sliceRange: [number, number] | null;
  /** Kesit başına piksel sayısı (profili) */
  perSlice: { slice: number; pixels: number; mm3: number }[];
}

/**
 * Hacim: Σ (piksel × pixelSpacingX × pixelSpacingY × kesit kalınlığı).
 * Kesitler arası boşluk (sliceSpacing) verilirse o kullanılır.
 */
export function volume(m: SegMask, spacing: { px: number; py?: number; sliceThickness: number; sliceSpacing?: number }): VolumeResult {
  const px = spacing.px > 0 ? spacing.px : 1;
  const py = spacing.py && spacing.py > 0 ? spacing.py : px;
  const dz = spacing.sliceSpacing && spacing.sliceSpacing > 0 ? spacing.sliceSpacing : spacing.sliceThickness > 0 ? spacing.sliceThickness : 1;
  const areaMm2 = px * py;
  const perSlice: VolumeResult["perSlice"] = [];
  let voxelCount = 0;
  const idx = [...m.slices.keys()].sort((a, b) => a - b);
  for (const i of idx) {
    const s = m.slices.get(i)!;
    let n = 0;
    for (let k = 0; k < s.length; k++) if (s[k]) n++;
    if (!n) continue;
    voxelCount += n;
    perSlice.push({ slice: i, pixels: n, mm3: n * areaMm2 * dz });
  }
  const mm3 = voxelCount * areaMm2 * dz;
  return {
    mm3,
    ml: mm3 / 1000,
    voxelCount,
    sliceRange: perSlice.length ? [perSlice[0].slice, perSlice[perSlice.length - 1].slice] : null,
    perSlice,
  };
}

/** Eksen ölçümü sonucu: en büyük kesitte uzun/kısa eksen (RECIST için çap adayı). */
export interface AxisResult {
  /** Uzun eksen (mm): düzlemdeki en büyük nokta çifti mesafesi. */
  longMm: number;
  /** Kısa eksen (mm): dışbükey zarfın minimum genişliği (uzun eksene dik). */
  shortMm: number;
  /** En büyük uzun eksenin görüldüğü kesit indeksi. */
  slice: number;
  /** Maske kesit aralığının z yüksekliği (mm); null = tek kesit. */
  zExtentMm: number | null;
}

/** Monoton zincir ile dışbükey zarf (mm uzayında; nokta listesi saat yönü tersi). */
function convexHull(pts: { x: number; y: number }[]): { x: number; y: number }[] {
  const p = [...pts].sort((a, b) => (a.x === b.x ? a.y - b.y : a.x - b.x));
  if (p.length <= 2) return p;
  const cross = (o: { x: number; y: number }, a: { x: number; y: number }, b: { x: number; y: number }) =>
    (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
  const lower: { x: number; y: number }[] = [];
  for (const q of p) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], q) <= 0) lower.pop();
    lower.push(q);
  }
  const upper: { x: number; y: number }[] = [];
  for (let i = p.length - 1; i >= 0; i--) {
    const q = p[i];
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], q) <= 0) upper.pop();
    upper.push(q);
  }
  return [...lower.slice(0, -1), ...upper.slice(0, -1)];
}

/** Bir kesitin eksenleri (mm): uzun = en uzak zarf çifti, kısa = zarfın min genişliği. */
export function sliceAxes(points: readonly { x: number; y: number }[], mmPerPxX = 1, mmPerPxY?: number): { longMm: number; shortMm: number } | null {
  if (points.length === 0) return null;
  const sx = mmPerPxX > 0 ? mmPerPxX : 1;
  const sy = mmPerPxY && mmPerPxY > 0 ? mmPerPxY : sx;
  const mm = points.map((p) => ({ x: p.x * sx, y: p.y * sy }));
  const hull = convexHull(mm);
  if (hull.length === 1) return { longMm: 0, shortMm: 0 };
  // Uzun eksen: zarf üzerinde en uzak çift (zarf küçüktür → kaba kuvvet yeterli).
  let longMm = 0;
  for (let i = 0; i < hull.length; i++) {
    for (let j = i + 1; j < hull.length; j++) {
      const d = Math.hypot(hull[i].x - hull[j].x, hull[i].y - hull[j].y);
      if (d > longMm) longMm = d;
    }
  }
  // Kısa eksen: her zarf kenarı için en büyük dik uzaklık (min alınır) = min genişlik.
  let shortMm = Number.POSITIVE_INFINITY;
  for (let i = 0; i < hull.length; i++) {
    const a = hull[i];
    const b = hull[(i + 1) % hull.length];
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    if (len === 0) continue;
    let far = 0;
    for (const q of hull) {
      const d = Math.abs((b.x - a.x) * (a.y - q.y) - (a.x - q.x) * (b.y - a.y)) / len;
      if (d > far) far = d;
    }
    if (far < shortMm) shortMm = far;
  }
  if (!Number.isFinite(shortMm)) shortMm = 0;
  return { longMm: Number(longMm.toFixed(2)), shortMm: Number(shortMm.toFixed(2)) };
}

/**
 * Segmentasyon maskesinden lezyon çapları (c-recist-full: otomatik ölçüm).
 *
 * Kesit başına uzun/kısa eksen hesaplanır; **en uzun eksenin** bulunduğu kesit
 * raporlanır (RECIST hedef lezyon ölçümü tek düzlemde yapılır). Kısa eksen lenf
 * nodu kuralı (≥15 mm) için kullanılabilir. Değerler piksel merkezleri arasındaki
 * mesafedir; maske sınırındaki yarım piksel payı eklenmez.
 */
export function maxAxes(
  m: SegMask,
  spacing: { px: number; py?: number; sliceThickness: number; sliceSpacing?: number },
): AxisResult | null {
  const dz = spacing.sliceSpacing && spacing.sliceSpacing > 0 ? spacing.sliceSpacing : spacing.sliceThickness > 0 ? spacing.sliceThickness : 1;
  let best: (AxisResult & { longMm: number }) | null = null;
  let zMin: number | null = null;
  let zMax: number | null = null;
  for (const [i, s] of m.slices) {
    const pts: { x: number; y: number }[] = [];
    for (let k = 0; k < s.length; k++) if (s[k]) pts.push({ x: k % m.width, y: Math.floor(k / m.width) });
    if (pts.length === 0) continue;
    zMin = zMin === null ? i : Math.min(zMin, i);
    zMax = zMax === null ? i : Math.max(zMax, i);
    const ax = sliceAxes(pts, spacing.px, spacing.py);
    if (!ax) continue;
    if (!best || ax.longMm > best.longMm) best = { ...ax, slice: i, zExtentMm: null };
  }
  if (!best) return null;
  const zExtent = zMin === null || zMax === null ? null : zMax > zMin ? Number(((zMax - zMin) * dz).toFixed(2)) : null;
  return { longMm: best.longMm, shortMm: best.shortMm, slice: best.slice, zExtentMm: zExtent };
}

/** Maskeyi çalışma durumuna yazılabilir JSON'a çevirir (base64, kesit başına). */
export function maskToJson(m: SegMask): { width: number; height: number; slices: { slice: number; data: string }[] } {
  const enc = (b: Uint8Array) => {
    let s = "";
    for (let i = 0; i < b.length; i++) s += String.fromCharCode(b[i]);
    return typeof btoa === "function" ? btoa(s) : Buffer.from(b).toString("base64");
  };
  return { width: m.width, height: m.height, slices: [...m.slices.entries()].sort((a, b) => a[0] - b[0]).map(([slice, d]) => ({ slice, data: enc(d) })) };
}

/** `maskToJson` çıktısını geri okur (bozuk veri → boş maske). */
export function maskFromJson(j: { width?: number; height?: number; slices?: { slice?: number; data?: string }[] }): SegMask {
  const width = Math.max(1, Number(j?.width) || 1), height = Math.max(1, Number(j?.height) || 1);
  const m = emptyMask(width, height);
  for (const s of j?.slices ?? []) {
    if (!Number.isInteger(s.slice) || !s.data) continue;
    let bin: Uint8Array;
    try {
      const raw = typeof atob === "function" ? atob(s.data) : Buffer.from(s.data, "base64").toString("binary");
      bin = Uint8Array.from(raw, (c) => c.charCodeAt(0));
    } catch { continue; }
    if (bin.length !== width * height) continue;
    m.slices.set(s.slice as number, bin);
  }
  return m;
}

/** Segment tanımı (SEG/RTSTRUCT başlığı ve rapor). */
export interface SegmentDef {
  segmentNumber: number;
  label: string;
  /** Anahtar renk [r,g,b] 0–255 */
  color: [number, number, number];
  algorithmType: "MANUAL" | "SEMIAUTOMATIC" | "AUTOMATIC";
  /** Kaynak (ör. "hekim fırça" / "AI aday maskesi") */
  algorithmName?: string;
}

export const DEFAULT_SEGMENT_COLORS: [number, number, number][] = [
  [255, 59, 48], [52, 199, 89], [0, 122, 255], [255, 204, 0], [175, 82, 222], [90, 200, 250],
];

export function makeSegmentDef(n: number, label: string, algorithmType: SegmentDef["algorithmType"] = "MANUAL"): SegmentDef {
  return {
    segmentNumber: n,
    label: label.slice(0, SEG_LABEL_MAX),
    color: DEFAULT_SEGMENT_COLORS[(n - 1) % DEFAULT_SEGMENT_COLORS.length],
    algorithmType,
  };
}

/** Rapor satırı: hacim + kesit aralığı + segment sayısı. */
export function segmentSummary(label: string, v: VolumeResult): string {
  const r = v.sliceRange ? `kesit ${v.sliceRange[0] + 1}–${v.sliceRange[1] + 1}` : "boş";
  return `${label}: ${v.ml.toFixed(2)} mL (${v.voxelCount} voksel, ${r})`;
}
