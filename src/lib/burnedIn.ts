/**
 * Köşe yazısı **şüphesi** taraması (w-deid) — otomatik tespit DEĞİL,
 * üçleme (triage) sinyalidir.
 *
 * Gerekçe: Modem konsolundan basılan ad/tarih yazısı genelde köşelerde,
 * koyu (veya açık) düz zemin üstüne parlak/koyu küçük işaretler olarak
 * durur. Tarama her köşe bloğunda zemin tekdüzeliğini (IQR) ve zemin dışına
 * taşan azınlık kuyruk kesrini ölçer: tekdüze zeminde azınlık parlak/koyu
 * işaret varsa "yazıya benzeyebilir" der. Anatomi içeren (tekdüze olmayan)
 * köşe **atlanır** — sonuç "temiz" demek değildir; şüphe yoksa
 * bile elle inceleme zorunludur (docs/VERI_SAHIBI_BASVURUSU.md §5).
 *
 * Sentetik test mekanizmayı doğrular; gerçek burned-in yazı üzerinde
 * doğrulama yapılmamıştır (korpus yok).
 */
import type { Pixels } from "./types";

export type CornerName = "sol-ust" | "sag-ust" | "sol-alt" | "sag-alt";

export interface CornerSuspicion {
  corner: CornerName;
  sliceIndex: number;
  /** Zeminden taşan azınlık işaretlerin blok içindeki kesri (brüt kuyruk). */
  tailFraction: number;
  /** Kuyruk yönü: parlak işaretler (+) ya da koyu işaretler (−). */
  tailSign: "+" | "-";
}

export interface BurnedInScanResult {
  suspect: boolean;
  corners: CornerSuspicion[];
  /** Gerçekten taranan kesit indeksleri (ilk/orta/son; en çok 3). */
  sampledSlices: number[];
  note: string;
}

const MIN_DIM = 64; // bundan küçük görüntüde köşe bloğu anlamlı değil
const RANGE_MIN = 5; // bu aralığın altı gürültü sayılır, taranmaz
const IQR_RATIO_MAX = 0.15; // zemin tekdüzeliği eşiği (IQR/dizi aralığı)
const TAIL_MIN = 0.002; // kuyruk kesri alt sınırı (rastgele sıcak piksel elenir)
const TAIL_MAX = 0.35; // üstü artık "azınlık işaret" değildir (anatomi/zemin)

const NOTE = "Köşe taraması otomatiktir ve yalnızca üçler; şüphe yoksa bile elle inceleme gerekir.";

/** Kesit örneklemi: ilk, orta, son (benzersiz) — pahalı tarama yapılmaz. */
export function sampledSliceIndices(count: number): number[] {
  if (count <= 0) return [];
  const idx = [0, Math.floor((count - 1) / 2), count - 1];
  return [...new Set(idx)];
}

interface BlockStat {
  tailFraction: number;
  tailSign: "+" | "-";
}

/** Tek köşe bloğunu ölçer; şüphe yoksa null. */
function analyzeBlock(values: number[]): BlockStat | null {
  const finite = values.filter((v) => Number.isFinite(v));
  if (finite.length < 16) return null;
  const sorted = [...finite].sort((a, b) => a - b);
  const at = (q: number) => sorted[Math.min(sorted.length - 1, Math.max(0, Math.floor(q * sorted.length)))];
  const min = sorted[0] as number, max = sorted[sorted.length - 1] as number;
  const range = max - min;
  if (range < RANGE_MIN) return null;
  const q1 = at(0.25), median = at(0.5), q3 = at(0.75);
  if (q3 - q1 > IQR_RATIO_MAX * range) return null; // tekdüze olmayan zemin: anatomi olabilir, susulur
  const hiThr = median + 0.5 * (max - median);
  const loThr = median - 0.5 * (median - min);
  let hi = 0, lo = 0;
  for (const v of finite) {
    if (v > hiThr) hi++;
    else if (v < loThr) lo++;
  }
  const hiFrac = hi / finite.length;
  const loFrac = lo / finite.length;
  if (hiFrac >= TAIL_MIN && hiFrac <= TAIL_MAX) return { tailFraction: hiFrac, tailSign: "+" };
  if (loFrac >= TAIL_MIN && loFrac <= TAIL_MAX) return { tailFraction: loFrac, tailSign: "-" };
  return null;
}

/**
 * Serinin köşelerini burned-in yazı şüphesiyle tarar. Küçük görüntüde
 * tarama yapılmaz (`sampledSlices` boş, `note` söyler). Hiçbir durumda
 * "temiz" sonucu üretmez; `suspect=false` yalnız "köşelerde yazı benzeri
 * işaret bulunamadı" demektir.
 */
export function scanCornersForBurnedIn(
  slices: readonly (Pixels | null | undefined)[],
  width: number,
  height: number,
): BurnedInScanResult {
  if (!(width >= MIN_DIM) || !(height >= MIN_DIM)) {
    return { suspect: false, corners: [], sampledSlices: [], note: `Görüntü küçük (${width}×${height}); köşe taraması yapılmadı. ${NOTE}` };
  }
  const bw = Math.max(8, Math.floor(width * 0.25));
  const bh = Math.max(8, Math.floor(height * 0.12));
  const corners: { name: CornerName; x0: number; y0: number }[] = [
    { name: "sol-ust", x0: 0, y0: 0 },
    { name: "sag-ust", x0: width - bw, y0: 0 },
    { name: "sol-alt", x0: 0, y0: height - bh },
    { name: "sag-alt", x0: width - bw, y0: height - bh },
  ];
  const sampled = sampledSliceIndices(slices.length);
  const found: CornerSuspicion[] = [];
  for (const si of sampled) {
    const sl = slices[si];
    if (!sl || sl.length < width * height) continue;
    for (const c of corners) {
      const values: number[] = [];
      for (let y = c.y0; y < c.y0 + bh; y++) {
        const row = y * width;
        for (let x = c.x0; x < c.x0 + bw; x++) values.push(sl[row + x] as number);
      }
      const st = analyzeBlock(values);
      if (st) found.push({ corner: c.name, sliceIndex: si, tailFraction: st.tailFraction, tailSign: st.tailSign });
    }
  }
  return {
    suspect: found.length > 0,
    corners: found,
    sampledSlices: sampled,
    note: found.length
      ? `Köşede yazıya benzeyen işaret şüphesi (${found.map((f) => `kesit ${f.sliceIndex + 1}/${f.corner}`).join(", ")}); bu kesitler elle incelenmeli. ${NOTE}`
      : `Köşelerde yazı benzeri işaret bulunamadı (taranan kesit: ${sampled.map((s) => s + 1).join(", ") || "yok"}). ${NOTE}`,
  };
}
