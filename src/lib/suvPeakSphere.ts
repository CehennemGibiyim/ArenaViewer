/**
 * SUVpeak — **1 cm³ küre** tanımı (a-nm).
 *
 * Neden: panel bugüne kadar `SUVpeak` olarak **tek vokselin maksimumunu**
 * (SUVmaks) gösteriyordu. Kılavuzlarda (EANM/EARL) SUVpeak, 1 cm³ hacimli bir
 * kürenin içindeki ortalama SUV'ların en yükseğidir ve gürültüye SUVmaks'tan
 * daha dayanıklıdır. İkisi aynı sayı değildir; ikisi de raporlanır.
 *
 * Yöntem (dürüst sınırlarla):
 *  1. Küre yarıçapı hacimden türetilir: V = 4/3·π·r³ → 1 mL için r ≈ 6,2 mm.
 *  2. Küreye giren vokseller **voksel merkezleri** üzerinden seçilir; küre
 *     kesikleşirse (kenar, kaba kesit) gerçek hacim `effectiveMl` olarak döner ve
 *     1 mL'den sapma uyarısı verilir.
 *  3. Merkez adayları: serideki en yüksek SUV değerlerinin bulunduğu vokseller
 *     (≥ %90 · SUVmaks, en fazla 200 aday) tam çözünürlükte değerlendirilir.
 *     **Tam 3B kaydırma (sliding window) yapılmaz** — bu bir yaklaşımdır.
 *  4. Örnekleme (stride) kullanılmaz; değerler tam çözünürlükte okunur.
 *
 * Bu bir **klinik kalibrasyon değildir**: doz/decay/atenüasyon düzeltmesi seri
 * meta verisine (SuvInfo) bağlıdır ve burada yeniden yapılmaz.
 */

export interface SliceSource {
  /** Kesit piksel dizisi (width × height); yoksa undefined. */
  getSlice: (z: number) => ArrayLike<number> | undefined;
  width: number;
  height: number;
  sliceCount: number;
}

export interface VoxelSpacingMm {
  x: number;
  y: number;
  z: number;
}

export interface SpherePeakOptions {
  /** Hedef küre hacmi (mL). Varsayılan 1 mL (EANM). */
  targetMl?: number;
  /** Piksel → SUV çarpanı. */
  factor: number;
  /** Değerlendirilecek en fazla aday merkez. */
  maxCandidates?: number;
}

export interface SpherePeak {
  /** 1 cm³ küre içi ortalama SUV'ların en yükseği. */
  suvPeak: number;
  /** Tek voksel maksimumu (eski davranış; karşılaştırma için). */
  suvMax: number;
  /** Küreye giren voksel sayısı (tam çözünürlük). */
  voxelCount: number;
  /** Kürenin gerçekten kapsadığı hacim (mL). */
  effectiveMl: number;
  radiusMm: number;
  /** En iyi merkezin voksel koordinatı. */
  center: { x: number; y: number; z: number };
  /** Kürenin kesit sınırlarını aşıp aşmadığı (kırpıldı). */
  clipped: boolean;
  /** 1 mL'den sapma yüzdesi (|effectiveMl − targetMl| / targetMl · 100). */
  volumeErrorPct: number;
  note: string;
}

export interface SpherePeakResult {
  peak: SpherePeak | null;
  /** Ölçüm yapılamıyorsa insan-okur neden. */
  reason: string;
}

const round = (v: number, d = 2) => Number(v.toFixed(d));

/** Hacimden (mL) küre yarıçapı (mm). */
export function sphereRadiusMm(targetMl: number): number {
  const ml = Number.isFinite(targetMl) && targetMl > 0 ? targetMl : 1;
  // 1 mL = 1000 mm³
  return Math.cbrt((3 * ml * 1000) / (4 * Math.PI));
}

/** Yarıçap içindeki voksel merkez ofsetleri (voksel biriminde). */
export function sphereOffsets(
  radiusMm: number,
  spacing: VoxelSpacingMm,
): { dx: number; dy: number; dz: number }[] {
  const sx = Math.abs(spacing.x) || 1;
  const sy = Math.abs(spacing.y) || 1;
  const sz = Math.abs(spacing.z) || 1;
  const kx = Math.floor(radiusMm / sx);
  const ky = Math.floor(radiusMm / sy);
  const kz = Math.floor(radiusMm / sz);
  const out: { dx: number; dy: number; dz: number }[] = [];
  for (let dz = -kz; dz <= kz; dz++) {
    for (let dy = -ky; dy <= ky; dy++) {
      for (let dx = -kx; dx <= kx; dx++) {
        const d2 = (dx * sx) ** 2 + (dy * sy) ** 2 + (dz * sz) ** 2;
        if (d2 <= radiusMm * radiusMm) out.push({ dx, dy, dz });
      }
    }
  }
  return out;
}

/**
 * Seriden 1 cm³ küre SUVpeak'ini hesaplar. Değerler tam çözünürlükte okunur;
 * yalnızca en yüksek değerli aday merkezler değerlendirilir.
 */
export function suvPeakSphere(
  src: SliceSource,
  spacing: VoxelSpacingMm,
  opts: SpherePeakOptions,
): SpherePeakResult {
  const factor = Number.isFinite(opts.factor) ? opts.factor : 0;
  const targetMl = opts.targetMl ?? 1;
  if (factor <= 0) return { peak: null, reason: "SUV çarpanı yok; piksel değerleri SUV'a çevrilemiyor." };
  if (src.width <= 0 || src.height <= 0 || src.sliceCount <= 0) {
    return { peak: null, reason: "Seri boyutları geçersiz." };
  }
  const sx = Math.abs(spacing.x) || 0;
  const sy = Math.abs(spacing.y) || 0;
  const sz = Math.abs(spacing.z) || 0;
  if (sx <= 0 || sy <= 0 || sz <= 0) return { peak: null, reason: "Piksel/kesit aralığı (mm) bilinmiyor; hacim hesaplanamaz." };

  const voxelMl = (sx * sy * sz) / 1000;
  const radiusMm = sphereRadiusMm(targetMl);
  const offsets = sphereOffsets(radiusMm, { x: sx, y: sy, z: sz });

  // ── 1. Geçiş (tek geçiş): SUVmaks + aday merkezler ──
  // Aday eşiği yürüyen maksimuma göre güncellenir; liste ara ara budanır ki
  // bellekte en fazla ~4×maxCandidates voksel tutulsun.
  let maxVal = 0;
  let candidates: { x: number; y: number; z: number; v: number }[] = [];
  const maxCand = Math.max(1, Math.round(opts.maxCandidates ?? 200));
  const slices: ArrayLike<number>[] = [];
  // Budama: en yüksek yarı korunur, geri kalan **hacme yayılarak** seyreltilir.
  // Yalnız ilk N'i tutmak, düz (homojen) fantomda tüm adayları köşede toplayıp
  // küreyi sınırdan kırpardı.
  const prune = () => {
    if (candidates.length <= maxCand * 4) return;
    candidates.sort((a, b) => b.v - a.v);
    const half = Math.max(1, Math.floor(maxCand / 2));
    const head = candidates.slice(0, half);
    const rest = candidates.slice(half);
    const step = Math.max(1, Math.ceil(rest.length / half));
    const spread = rest.filter((_, i) => i % step === 0);
    candidates = head.concat(spread).slice(0, maxCand);
  };
  for (let z = 0; z < src.sliceCount; z++) {
    const s = src.getSlice(z);
    if (!s || s.length < src.width * src.height) {
      slices.push(undefined as unknown as ArrayLike<number>);
      continue;
    }
    slices.push(s);
    for (let i = 0; i < src.width * src.height; i++) {
      const p = s[i];
      if (!Number.isFinite(p) || p <= 0) continue;
      if (p > maxVal) maxVal = p;
      if (p >= maxVal * 0.9) {
        const y = Math.floor(i / src.width);
        candidates.push({ x: i - y * src.width, y, z, v: p });
      }
    }
    prune();
  }
  if (maxVal <= 0) return { peak: null, reason: "Pozitif piksel yok; SUV hesaplanamaz." };
  candidates = candidates.filter((c) => c.v >= maxVal * 0.9);
  candidates.sort((a, b) => b.v - a.v);
  if (candidates.length > maxCand) candidates = candidates.slice(0, maxCand);
  if (candidates.length === 0) return { peak: null, reason: "Aday merkez bulunamadı." };

  // ── 2. Her aday için küre ortalaması ──
  let best: { mean: number; count: number; clipped: boolean; c: { x: number; y: number; z: number } } | null = null;
  for (const c of candidates) {
    let sum = 0;
    let count = 0;
    let clipped = false;
    for (const o of offsets) {
      const x = c.x + o.dx;
      const y = c.y + o.dy;
      const z = c.z + o.dz;
      if (x < 0 || y < 0 || z < 0 || x >= src.width || y >= src.height || z >= src.sliceCount) {
        clipped = true;
        continue;
      }
      const s = slices[z];
      if (!s) { clipped = true; continue; }
      const p = s[y * src.width + x];
      if (!Number.isFinite(p) || p <= 0) continue;
      sum += p;
      count += 1;
    }
    if (count === 0) continue;
    const mean = sum / count;
    if (
      best === null ||
      mean > best.mean + 1e-9 ||
      (Math.abs(mean - best.mean) <= 1e-9 && count > best.count)
    ) {
      best = { mean, count, clipped, c: { x: c.x, y: c.y, z: c.z } };
    }
  }
  if (best === null) return { peak: null, reason: "Küre içinde geçerli voksel yok." };

  const effectiveMl = best.count * voxelMl;
  const volumeErrorPct = targetMl > 0 ? (Math.abs(effectiveMl - targetMl) / targetMl) * 100 : 0;
  const parts = [
    `SUVpeak ${round(best.mean * factor, 2)} (1 cm³ küre, ${best.count} voksel ≈ ${round(effectiveMl, 2)} mL; yarıçap ${round(radiusMm, 1)} mm)`,
    `SUVmaks ${round(maxVal * factor, 2)}`,
  ];
  if (volumeErrorPct > 25) parts.push(`küre hacmi hedeften %${round(volumeErrorPct, 0)} sapıyor (çözünürlük/kenar)`);
  if (best.clipped) parts.push("küre seri sınırında kırpıldı");
  parts.push("merkez yalnız en yüksek adaylar arasında arandı");

  return {
    peak: {
      suvPeak: round(best.mean * factor, 2),
      suvMax: round(maxVal * factor, 2),
      voxelCount: best.count,
      effectiveMl: round(effectiveMl, 2),
      radiusMm: round(radiusMm, 1),
      center: best.c,
      clipped: best.clipped,
      volumeErrorPct: round(volumeErrorPct, 1),
      note: parts.join(" · "),
    },
    reason: "",
  };
}
