/**
 * Kesitler arası segmentasyon enterpolasyonu (m-seg).
 *
 * İki boyalı kesit arasındaki boş kesitler **şekil tabanlı** doldurulur: her iki
 * sınır kesitin işaretli uzaklık haritası hesaplanır, aradaki kesitte doğrusal
 * karıştırılır ve sıfır eşiği ile maskeye çevrilir. Basit kopyalamadan farkı,
 * yapının daralıp genişlemesini kesitler arasında yumuşatmasıdır.
 *
 * Dürüst kurallar:
 *  - Var olan boyalı kesit **ezilmez**,
 *  - çok büyük boşluklar (`maxGap`) körlemesine doldurulmaz, atlanır ve raporlanır,
 *  - üretilen kesitler sıradan maskedir; hekim onayına tabidir (kaynak etiketi yok).
 */
import type { SegMask } from "./segmentation";

export interface InterpolateOptions {
  /** İki boyalı kesit arasında doldurulacak en çok boş kesit (varsayılan 20). */
  maxGap?: number;
  /** Bu çağrıda en çok üretilecek kesit (varsayılan 200). */
  maxSlices?: number;
}

export interface InterpolateResult {
  filled: number[];
  skipped: { from: number; to: number; gap: number; reason: string }[];
  /** Maskede gerçekten dolu (en az bir piksel) kesit sayısı. */
  annotatedBefore: number;
}

const INF = 1e20;
const D = Math.SQRT2;

/**
 * İşaretli uzaklık: içeride pozitif (sınıra uzaklık), dışarıda negatif
 * (maskeye uzaklık). İki geçişli şamfer (1, √2) — yaklaşık Öklid, deterministik.
 */
export function signedDistance(bin: Uint8Array, width: number, height: number): Float32Array {
  const n = width * height;
  const inside = new Float32Array(n);
  const outside = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    if (bin[i]) { inside[i] = INF; outside[i] = 0; }
    else { inside[i] = 0; outside[i] = INF; }
  }
  const pass = (d: Float32Array, forward: boolean) => {
    const start = forward ? 0 : n - 1, end = forward ? n : -1, step = forward ? 1 : -1;
    for (let i = start; i !== end; i += step) {
      const x = i % width;
      let best = d[i];
      if (best === 0) continue;
      const neighbor = (dx: number, dy: number): number => {
        const nx = x + dx, ny = Math.floor(i / width) + dy;
        if (nx < 0 || nx >= width || ny < 0 || ny >= height) return best;
        return d[ny * width + nx] + (dx !== 0 && dy !== 0 ? D : 1);
      };
      // Yön ilerledikçe yalnız geriden gelen komşular kullanılır.
      if (forward) {
        best = Math.min(best, neighbor(-1, 0), neighbor(0, -1), neighbor(-1, -1), neighbor(1, -1));
      } else {
        best = Math.min(best, neighbor(1, 0), neighbor(0, 1), neighbor(1, 1), neighbor(-1, 1));
      }
      d[i] = best;
    }
  };
  for (const d of [inside, outside]) { pass(d, true); pass(d, false); }
  // Sınırdaki piksellerin uzaklığı 0 kalsın diye dışarıda negatif taraf kullanılır.
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) out[i] = bin[i] ? inside[i] : -outside[i];
  return out;
}

function isEmpty(s: Uint8Array | undefined): boolean {
  if (!s) return true;
  for (let i = 0; i < s.length; i++) if (s[i]) return false;
  return true;
}

/** Maskeyi yerinde doldurur; üretilen ve atlanan kesitleri döndürür. */
export function interpolateSlices(m: SegMask, opts: InterpolateOptions = {}): InterpolateResult {
  const maxGap = Math.max(1, Math.trunc(opts.maxGap ?? 20));
  const maxSlices = Math.max(1, Math.trunc(opts.maxSlices ?? 200));
  const annotated = [...m.slices.keys()].filter((i) => !isEmpty(m.slices.get(i))).sort((a, b) => a - b);
  const filled: number[] = [];
  const skipped: InterpolateResult["skipped"] = [];
  let budget = maxSlices;
  const cache = new Map<number, Float32Array>();
  const dist = (i: number): Float32Array => {
    let d = cache.get(i);
    if (!d) { d = signedDistance(m.slices.get(i)!, m.width, m.height); cache.set(i, d); }
    return d;
  };
  for (let a = 0; a < annotated.length - 1; a++) {
    const from = annotated[a], to = annotated[a + 1];
    const gap = to - from - 1;
    if (gap <= 0) continue;
    if (gap > maxGap) {
      skipped.push({ from, to, gap, reason: `boşluk ${gap} kesit, sınır ${maxGap}` });
      continue;
    }
    const d0 = dist(from), d1 = dist(to);
    let gapFilled = 0, budgetHit = false;
    for (let k = 1; k <= gap; k++) {
      const idx = from + k;
      // Var olan boyalı kesite dokunulmaz (kullanıcı emeği ezilmez).
      if (!isEmpty(m.slices.get(idx))) continue;
      if (budget <= 0) {
        skipped.push({ from, to, gap, reason: `çağrı sınırı ${maxSlices} kesit doldu` });
        budgetHit = true;
        break;
      }
      const t = k / (to - from);
      const out = new Uint8Array(m.width * m.height);
      let any = false;
      for (let p = 0; p < out.length; p++) {
        if ((1 - t) * d0[p] + t * d1[p] > 0) { out[p] = 1; any = true; }
      }
      if (any) { m.slices.set(idx, out); filled.push(idx); budget--; gapFilled++; }
    }
    // İki şekil hiç örtüşmüyorsa birleşik uzaklık alanı boş kalır; sessiz "iş yok"
    // yerine gerekçe raporlanır (kullanıcı boşluk sınırını mı aştığını ayırt eder).
    if (!budgetHit && gapFilled === 0) skipped.push({ from, to, gap, reason: "şekiller örtüşmüyor, boş kesit üretilmedi" });
  }
  return { filled, skipped, annotatedBefore: annotated.length };
}
