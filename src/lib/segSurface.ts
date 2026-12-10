/**
 * Segmentasyon maskesinden yüzey (v-vr'ın kalan parçası): DICOM SEG/RTSTRUCT ve
 * düzenleyici maskeleri 0/1 hacimdir. Eşik yüzeyiyle **aynı** marching
 * tetrahedra çekirdeğini (`volume.ts::marchingTets`) kullanır; böylece iki
 * çıktının geometrisi ve normal yönü aynı kuralla üretilir.
 *
 * Neden ayrı dosya: maske tarayıcıda `localStorage`'ta tutulur ve seri piksel
 * değerlerinden bağımsızdır; eşik yolu maskeyi bilmez. Karıştırılırsa hekim
 * "segmentasyon" derken komşu yapıların eşik yüzeyini indirir.
 *
 * SINIR: yüzey voksel sınırlarından üretilir (yarım voksel yumuşatma yok);
 * ince/tek kesitli yapılar ağ altında kaybolabilir. Radyoterapi doz hesabı için
 * DEĞİLDİR — yalnız görselleştirme ve STL çıktısı.
 */
import type { SeriesData } from "./types";
import { maskFromJson, maskStorageKey, type SegMask } from "./segmentation";
import { marchingTets, volGeo, voxelToRas, type Mesh } from "./volume";

/**
 * Maskeyi tarayıcıdan okur. Depolama yoksa (SSR/test) veya kayıt bozuksa `null`
 * döner; çağıran bunu "maske yok" olarak **görünür** biçimde bildirmelidir.
 */
export function loadStoredMask(seriesId: string): SegMask | null {
  if (typeof localStorage === "undefined") return null;
  try {
    const raw = localStorage.getItem(maskStorageKey(seriesId));
    if (!raw) return null;
    return maskFromJson(JSON.parse(raw) as Parameters<typeof maskFromJson>[0]);
  } catch {
    return null;
  }
}

/**
 * Maskede boyanmış (≠0) voksel sayısı. `measureMesh`/`compareWithVoxels` için
 * **hacim tabanı**dır: voksel sayısı × voksel hacmi = maskenin beklenen hacmi.
 * Yüzey voksel sınırlarını kırptığı için mesh hacmi bu tabandan küçük çıkar;
 * aradaki fark raporlanır, gizlenmez.
 */
export function maskVoxelCount(mask: SegMask): number {
  let n = 0;
  for (const sl of mask.slices.values()) for (let i = 0; i < sl.length; i++) if (sl[i]) n++;
  return n;
}

/**
 * Binary maskeden yüzey üretir. Maske boyutu seriyle uyuşmazsa sessizce
 * yanlış konumda yüzey üretmek yerine açık hata verir; boş maske boş mesh döner.
 */
export function surfaceFromMask(mask: SegMask, s: SeriesData, maxDim = 128, onTick?: () => void): Mesh {
  if (mask.width !== s.width || mask.height !== s.height) {
    throw new Error(`Segmentasyon maskesi seri boyutuyla uyuşmuyor (${mask.width}×${mask.height} ≠ ${s.width}×${s.height}).`);
  }
  if (mask.slices.size === 0) return { tris: new Float32Array(0), count: 0 };
  const g = volGeo(s);
  const f = Math.max(1, Math.ceil(Math.max(g.w, g.h) / maxDim));
  const fz = Math.max(1, Math.ceil(g.n / maxDim));
  const gx = Math.floor((g.w - 1) / f) + 1, gy = Math.floor((g.h - 1) / f) + 1, gz = Math.floor((g.n - 1) / fz) + 1;
  const grid = new Float32Array(gx * gy * gz);
  for (let z = 1; z < gz - 1; z++) {
    const sl = mask.slices.get(Math.min(g.n - 1, z * fz));
    if (!sl) continue;
    for (let y = 1; y < gy - 1; y++) {
      for (let x = 1; x < gx - 1; x++) {
        if (sl[Math.min(g.h - 1, y * f) * mask.width + Math.min(g.w - 1, x * f)]) grid[(z * gy + y) * gx + x] = 1;
      }
    }
  }
  // Sınır hücreleri 0 kalır: maske hacmin kenarına değse bile yüzey kapanır.
  return marchingTets(grid, gx, gy, gz, f, f, fz, voxelToRas(s, g), 0.5, onTick);
}
