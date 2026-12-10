/**
 * Segmentasyon yüzeyinden **alan / hacim raporlaması** (v-vr kalan madde).
 *
 * Neden ayrı modül: `meshVolumeMm3` (meshSmooth.ts) imzalı tetra toplamıyla
 * hacmi verir ama **alan** vermez ve sahne biriminin mm olduğunu varsayar.
 * 3B baskı ve cerrahi planlama konuşmalarında iki sayı birlikte istenir:
 * "kaç mL?" ve "yüzey alanı kaç cm²?" — ayrıca bu sayıların **güvenilirliği**.
 *
 * Dürüstlük kuralları (klinik iddia yok):
 *  - Yüzey **voksel sınırlarından** üretilir; yarım voksel yumuşatma yok. Bu
 *    yüzden hacim, maskenin (voksel sayısı × voksel hacmi) değerinden biraz
 *    **küçük** çıkar (marching tetrahedra köşeleri izo-yüzeyde kırpar). Fark
 *    ölçülür ve raporda **açıkça** yazılır; sessizce "gerçek hacim" denmez.
 *  - Mesh düzleştirme (Taubin) hacmi hafifçe kaydırır; bu yüzden rapor
 *    düzleştirilmiş mesh'te de hesaplanır ama **ham** değerle karşılaştırılır.
 *  - Ölçek birimi: mesh mm'dir; kullanıcıya cm² / mL gösterilir (1 mL = 1 cm³).
 *  - Kapalı olmayan (bozuk) mesh'te hacim anlamsızdır: `closed` denetimi
 *    yapılır, kapalı değilse hacim `null` döner — uydurma sayı yok.
 *
 * Radyoterapi doz hesabı için DEĞİLDİR — yalnız görselleştirme, 3B baskı
 * hazırlığı ve takip amaçlı **yaklaşık** ölçüm.
 */

import { volGeo, type Mesh } from "./volume";
import type { SeriesData } from "./types";

/** Rapor için gereken en küçük arayüz (testler sahte mesh besler). */
export interface MeshLike {
  tris: Float32Array;
  count: number;
}

export interface SurfaceMeasurement {
  /** Üçgen sayısı. */
  triangles: number;
  /** Yüzey alanı, mm² (ham mesh). */
  areaMm2: number;
  /** Yüzey alanı, cm². */
  areaCm2: number;
  /** İmzalı tetra toplamıyla hacim, mm³; kapalı değilse `null`. */
  volumeMm3: number | null;
  /** Hacim, mL (1 mL = 1 cm³); kapalı değilse `null`. */
  volumeMl: number | null;
  /**
   * Mesh kapalı mı? Her kenar tam olarak **iki** üçgende geçiyorsa kapalı
   * sayılır. Bu, tetra toplamının anlamlı olması için gereken en zayıf koşuldur
   * (yön/orientasyon kontrolü yapılmaz — ayrı bir iş).
   */
  closed: boolean;
  /** Kapalı olmadığında kaç kenarın tek sayıda geçtiği (tanı için). */
  openEdges: number;
  /** Sınır kutusu boyutları, mm (3B baskı yatak sığma denetimi için). */
  bboxMm: { x: number; y: number; z: number };
}

/** Eşik/maske hacminden beklenen hacim (mm³) — karşılaştırma tabanı. */
export interface VoxelBasis {
  /** Maskede boyanmış voksel sayısı. */
  voxels: number;
  /** Tek vokselin hacmi, mm³ (sx·sy·sz). */
  voxelMm3: number;
}

export interface VolumeComparison {
  /** Maskeden beklenen hacim, mm³. */
  basisMm3: number;
  /** Mesh hacminin tabana oranı (1'e ne kadar yakın). */
  ratio: number;
  /** Yüzde fark (işaretli: mesh tabandan küçükse negatif). */
  deltaPct: number;
  /**
   * Örnekleme yüzünden beklenen sapma sınırı (%). Kaba örneklemede (kalite
   * düşük) yüzey voksel sınırlarını daha çok keser; bu sınır test/raporda
   * "normal" kabul edilen aralığı belirtir — garanti değil, uyarı eşiği.
   */
  tolerancePct: number;
  /** Sapma toleransın dışında mı? (rapor bunu görünür yazar) */
  outsideTolerance: boolean;
}

/** Üç noktanın oluşturduğu üçgenin alanı (mm²). */
function triArea(ax: number, ay: number, az: number, bx: number, by: number, bz: number, cx: number, cy: number, cz: number): number {
  const ux = bx - ax, uy = by - ay, uz = bz - az;
  const vx = cx - ax, vy = cy - ay, vz = cz - az;
  const nx = uy * vz - uz * vy;
  const ny = uz * vx - ux * vz;
  const nz = ux * vy - uy * vx;
  return Math.hypot(nx, ny, nz) / 2;
}

/**
 * Mesh'i ölçer: alan (her zaman), hacim (yalnız kapalıysa), kenar bütünlüğü.
 *
 * Boş mesh güvenli: alan 0, hacim 0 (kapalı sayılır — boş küme kapalıdır),
 * `triangles: 0`. Bozuk (eksik bayt) mesh'te `count` ile `tris` uyuşmazsa
 * okunabilen üçgen sayısı kullanılır.
 */
export function measureMesh(m: MeshLike): SurfaceMeasurement {
  const T = m.tris;
  const declared = Math.max(0, Math.floor(m.count));
  const readable = Math.max(0, Math.floor(T.length / 9));
  const n = Math.min(declared, readable);

  let area = 0;
  let vol6 = 0;
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  // Kenar sayacı: nicelenmiş koordinat anahtarı (mm'de 1e-4 tolerans).
  const edges = new Map<string, number>();
  const q = (v: number) => Math.round(v * 1e4);
  const key = (a: number, b: number) => `${q(a)},${q(b)}`;

  for (let f = 0; f < n; f++) {
    const b = f * 9;
    const ax = T[b], ay = T[b + 1], az = T[b + 2];
    const bx = T[b + 3], by = T[b + 4], bz = T[b + 5];
    const cx = T[b + 6], cy = T[b + 7], cz = T[b + 8];
    area += triArea(ax, ay, az, bx, by, bz, cx, cy, cz);
    for (const [px, py, pz] of [[ax, ay, az], [bx, by, bz], [cx, cy, cz]] as const) {
      if (px < minX) minX = px; if (px > maxX) maxX = px;
      if (py < minY) minY = py; if (py > maxY) maxY = py;
      if (pz < minZ) minZ = pz; if (pz > maxZ) maxZ = pz;
    }
    vol6 += ax * (by * cz - bz * cy) - ay * (bx * cz - bz * cx) + az * (bx * cy - by * cx);
    // Üç kenar; yön bağımsız (küçük koordinat önce) — kapalılık için yön önemsiz.
    const pts: [number, number, number][] = [
      [ax, ay, az], [bx, by, bz], [cx, cy, cz],
    ];
    for (let i = 0; i < 3; i++) {
      const p = pts[i], r = pts[(i + 1) % 3];
      const direct = `${key(p[0], p[1])}|${key(p[1], p[2])}`;
      const reverse = `${key(r[0], r[1])}|${key(r[1], r[2])}`;
      const k = direct <= reverse ? direct : reverse;
      edges.set(k, (edges.get(k) ?? 0) + 1);
    }
  }

  let openEdges = 0;
  for (const c of edges.values()) if (c % 2 !== 0) openEdges++;
  // Kenar sayacı 2'den fazla da olabilir (T-dikişi); kapalılık "tek sayıda geçen
  // kenar yok" olarak tanımlanır — tetra toplamı için yeterli, tekillik değil.
  const closed = openEdges === 0;
  const volumeMm3 = closed ? Math.abs(vol6) / 6 : null;

  return {
    triangles: n,
    areaMm2: area,
    areaCm2: area / 100,
    volumeMm3,
    volumeMl: volumeMm3 === null ? null : volumeMm3 / 1000,
    closed,
    openEdges,
    bboxMm: n === 0 ? { x: 0, y: 0, z: 0 } : { x: maxX - minX, y: maxY - minY, z: maxZ - minZ },
  };
}

/**
 * Mesh hacmini maskeden beklenen hacimle karşılaştırır.
 *
 * `tolerancePct` kaba örnekleme payı: varsayılan %5, `quality` (örnekleme
 * adımı) büyüdükçe artar (adım 1 → %2, her ek adım +%1,5, tavan %12).
 * Bu **uyarı eşiğidir**, doğruluk garantisi değil.
 */
export function compareWithVoxels(m: SurfaceMeasurement, basis: VoxelBasis, step = 1): VolumeComparison | null {
  const basisMm3 = basis.voxels * basis.voxelMm3;
  if (!(basisMm3 > 0) || m.volumeMm3 === null) return null;
  const s = Math.max(1, Math.floor(step));
  const tolerancePct = Math.min(12, 2 + (s - 1) * 1.5);
  const ratio = m.volumeMm3 / basisMm3;
  const deltaPct = (ratio - 1) * 100;
  return {
    basisMm3,
    ratio,
    deltaPct,
    tolerancePct,
    outsideTolerance: Math.abs(deltaPct) > tolerancePct,
  };
}

/** Yaygın masaüstü FDM yatağı (mm) — varsayılan baskı denetimi sınırı. */
export const DEFAULT_BED_MM = { x: 220, y: 220, z: 250 } as const;

/**
 * 3B baskı ön denetimi: yüzey su geçirmez mi (dilimleyici için), sınır kutusu
 * yatağa sığıyor mu, en ince boyut dilimleyicinin güvenle bastığı sınırın
 * altında mı. **Baskı başarısı garantisi değildir** — yalnız ön kontrol.
 */
export interface PrintCheck {
  watertight: boolean;
  dimsMm: { x: number; y: number; z: number };
  fitsBed: boolean;
  /** En küçük boyut 1 mm'nin altındaysa dilimleyici kaybedebilir. */
  thin: boolean;
  note: string;
}

export function printCheck(m: SurfaceMeasurement, bed: { x: number; y: number; z: number } = DEFAULT_BED_MM): PrintCheck {
  const d = m.bboxMm;
  const fitsBed = d.x <= bed.x && d.y <= bed.y && d.z <= bed.z;
  const minDim = Math.min(d.x, d.y, d.z);
  const thin = m.triangles > 0 && minDim > 0 && minDim < 1;
  const nf = (v: number) => v.toLocaleString("tr-TR", { maximumFractionDigits: 1 });
  const parts: string[] = [];
  parts.push(m.closed ? "yüzey kapalı (dilimleyici için su geçirmez)" : `yüzey kapalı değil — ${m.openEdges} açık kenar (dilimleyici onaramayabilir)`);
  parts.push(`sınır kutusu ${nf(d.x)}×${nf(d.y)}×${nf(d.z)} mm`);
  parts.push(fitsBed ? `yatağa sığar (${nf(bed.x)}×${nf(bed.y)}×${nf(bed.z)})` : `YATAĞA SIĞMIYOR (${nf(bed.x)}×${nf(bed.y)}×${nf(bed.z)}) — ölçekleyin ya da bölün`);
  if (thin) parts.push(`en ince boyut ${nf(minDim)} mm — çok ince, baskıda kaybolabilir`);
  return { watertight: m.closed, dimsMm: d, fitsBed, thin, note: parts.join(" · ") };
}

/** Ölçümü insan okunur metne çevirir (panel ve STL raporu aynı metni kullanır). */
export function formatMeasurement(m: SurfaceMeasurement, c?: VolumeComparison | null): string {
  const nf = (v: number, d = 1) => v.toLocaleString("tr-TR", { minimumFractionDigits: d, maximumFractionDigits: d });
  const parts = [
    `alan ${nf(m.areaCm2, 2)} cm²`,
    m.volumeMl === null ? "hacim hesaplanamadı (yüzey kapalı değil)" : `hacim ${nf(m.volumeMl, 2)} mL`,
  ];
  if (c) {
    parts.push(`voksel tabanına göre ${nf(c.deltaPct, 1)}% (uyarı eşiği ±%${nf(c.tolerancePct, 1)})`);
    if (c.outsideTolerance) parts.push("SAPMA EŞİĞİN DIŞINDA — kaliteyi artırın ya da maskeyi denetleyin");
  }
  return parts.join(" · ");
}

/** Seri geometrisinden voksel tabanı (maske voksel sayısı × voksel hacmi). */
export function voxelBasis(s: SeriesData, voxels: number): VoxelBasis {
  const g = volGeo(s);
  return { voxels, voxelMm3: g.sx * g.sy * g.sz };
}

/**
 * Eşik üstünde kalan voksel sayısı — eşik yolu için hacim tabanı. Maske yolu
 * `maskVoxelCount` kullanır; ikisi de aynı `compareWithVoxels` karşılaştırmasına
 * girer, böylece "mesh hacmi neden küçük?" sorusu iki yolda da yanıtlanır.
 */
export function countVoxelsAbove(s: SeriesData, thr: number): number {
  let n = 0;
  for (const sl of s.slices) for (let i = 0; i < sl.length; i++) if (sl[i] > thr) n++;
  return n;
}
