/**
 * Yerinde piksel doldurma (lazy-pixel Adım 2): decode edilmiş tek kesiti
 * iskeletin sıfır Int16Array'ine kopyalar. Boyut uyuşmazlığında dizi
 * DEĞİŞTİRİLMEZ; çağıran «uyumsuz» sayacını artırır.
 *
 * Not: decode çıktısı Pixels birleşimidir; Float32/Uint16 diziler
 * Int16Array'e zorlanmaz — iskelet slotuna kendi dizisi yazılır
 * (dilim türü bağımsız kalır, render yolları üçünü de destekler).
 */
import type { Pixels } from "./types";

export type FillResult = "int16" | "replaced" | "incompatible";

/** Çok kareli (N kare) bir indirmenin iskelete yazılmasının sonucu. */
export interface FramesFillResult {
  /** Yazılan kesit (kare) sayısı */
  filled: number;
  /** Boyut/aralık uyuşmazlığı nedeniyle yazılamayan kare sayısı */
  incompatible: number;
  /** Aralık tamamen dolduruldu mu (kısmi dolum ayrı raporlanır) */
  complete: boolean;
}

/** Hedef Int16Array slota kaynak dizisini mümkün olduğunca yerinde kopyalar. */
export function fillSkeletonSlice(dst: Pixels[], index: number, src: Pixels): FillResult {
  const target = dst[index];
  if (!target || !src) return "incompatible";
  if (src.length !== target.length) return "incompatible";
  if (target instanceof Int16Array && src instanceof Int16Array) {
    target.set(src);
    return "int16";
  }
  // Uint16/Float32: yerinde kopya anlamsız (yanlış kesim/arpı); slotu değiştir
  dst[index] = src.slice() as Pixels;
  return "replaced";
}

/**
 * Çok kareli örneği iskelete yazar (`start`'tan itibaren ardışık kesitler).
 *
 * Kare sayısı aralığa sığmazsa yalnız sığan kısım yazılır ve kalan
 * `incompatible` olarak döner — sessizce «doldu» sayılmaz. Kesit boyutu
 * uyuşmazlığında `fillSkeletonSlice` gereği diziye dokunulmaz.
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
