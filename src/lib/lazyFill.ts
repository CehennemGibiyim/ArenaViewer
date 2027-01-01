/**
 * Dolum (lazy-pixel Adım 2): decode edilmiş tek kesiti iskelete yazar.
 *
 * **Seyrek iskelet sözleşmesi:** Dolmamış slotlar tek PAYLAŞILAN sıfır
 * Int16Array'i gösterir; bu yüzden dolum slotun İÇERİĞİNE asla yazmaz
 * (`.set()` paylaşılan diziyi bozar) — her tipte slot, kaynağın kopyasıyla
 * DEĞİŞTİRİLİR. Boyut uyuşmazlığında slot değiştirilmez; çağıran
 * «uyumsuz» sayacını artırır.
 *
 * Kopya bilinçlidir: kaynak dizinin sahipliği çağıranda kalır (decode
 * arabelleği yeniden kullanılabilir); iskelet kendi kopyasını tutar.
 * Geçici kopya dolum sonrası serbest kalır.
 */
import type { Pixels } from "./types";

export type FillResult = "filled" | "incompatible";

/** Çok kareli (N kare) bir indirmenin iskelete yazılmasının sonucu. */
export interface FramesFillResult {
  /** Yazılan kesit (kare) sayısı */
  filled: number;
  /** Boyut/aralık uyuşmazlığı nedeniyle yazılamayan kare sayısı */
  incompatible: number;
  /** Aralık tamamen dolduruldu mu (kısmi dolum ayrı raporlanır) */
  complete: boolean;
}

/** Hedef slotu kaynak dizisinin kopyasıyla değiştirir (içeriğe dokunmaz). */
export function fillSkeletonSlice(dst: Pixels[], index: number, src: Pixels): FillResult {
  const target = dst[index];
  if (!target || !src) return "incompatible";
  if (src.length !== target.length) return "incompatible";
  dst[index] = src.slice() as Pixels;
  return "filled";
}

/**
 * Renkli seride RGBA slotunu aynı sözleşmeyle doldurur: paylaşılan sıfır
 * dizi asla yazılmaz, slot kaynağın kopyasıyla değiştirilir; boyut
 * uyuşmazlığında slota dokunulmaz.
 */
export function fillSkeletonRgbaSlice(dst: Uint32Array[], index: number, src: Uint32Array): FillResult {
  const target = dst[index];
  if (!target || !src) return "incompatible";
  if (src.length !== target.length) return "incompatible";
  dst[index] = src.slice();
  return "filled";
}

/**
 * Çok kareli örneği iskelete yazar (`start`'tan itibaren ardışık kesitler).
 *
 * Kare sayısı aralığa sığmazsa yalnız sığan kısım yazılır ve kalan
 * `incompatible` olarak döner — sessizce «doldu» sayılmaz. Kesit boyutu
 * uyuşmazlığında `fillSkeletonSlice` gereği slota dokunulmaz.
 */
export function fillSkeletonFrames(dst: Pixels[], start: number, frames: Pixels[]): FramesFillResult {
  if (!Number.isInteger(start) || start < 0 || !frames?.length) {
    return { filled: 0, incompatible: Math.max(0, frames?.length ?? 0), complete: false };
  }
  let filled = 0, incompatible = 0;
  for (let k = 0; k < frames.length; k++) {
    const r = fillSkeletonSlice(dst, start + k, frames[k]);
    if (r === "incompatible") incompatible += 1;
    else filled += 1;
  }
  return { filled, incompatible, complete: incompatible === 0 && start + frames.length <= dst.length };
}
