/**
 * Segmentasyon maskesi için geri al / yinele (m-seg).
 *
 * Neden tam maske kopyası değil: 512² × 300 kesitlik bir maskede her fırça
 * darbesinde tüm hacmi kopyalamak belleği hızla tüketir. Bunun yerine **değişen
 * kesitlerin önceki baytları** saklanır; ilgili kesitler çağıran tarafından
 * bildirilir (`paint` → geçerli kesit, `copySlice` → hedef kesit). Bilinmeyen
 * durumlarda tüm boyalı kesitler güvenli tarafta kalınarak saklanır.
 *
 * `Uint8Array` kopyaları sahiplenilir; geri yüklemede aynı dizi paylaşılmaz.
 */
import type { SegMask } from "./segmentation";

export interface MaskPatch {
  slices: { slice: number; /** null = kesit yoktu */ before: Uint8Array | null }[];
}

export interface MaskHistory {
  undo: MaskPatch[];
  redo: MaskPatch[];
}

export const MASK_HISTORY_LIMIT = 40;

export const emptyHistory = (): MaskHistory => ({ undo: [], redo: [] });

/** Verilen kesitlerin **şimdiki** durumunu yama olarak yakalar. */
export function capturePatch(mask: SegMask, slices: number[]): MaskPatch {
  const uniq = [...new Set(slices.filter((s) => Number.isInteger(s) && s >= 0))].sort((a, b) => a - b);
  return {
    slices: uniq.map((slice) => {
      const cur = mask.slices.get(slice);
      return { slice, before: cur ? Uint8Array.from(cur) : null };
    }),
  };
}

/** Maskedeki tüm boyalı kesitler + istenen ek kesitler (güvenli tam yakalama). */
export function allSlices(mask: SegMask, extra: number[] = []): number[] {
  return [...new Set([...mask.slices.keys(), ...extra])].sort((a, b) => a - b);
}

function apply(mask: SegMask, patch: MaskPatch): void {
  for (const { slice, before } of patch.slices) {
    if (before && before.some((v) => v)) mask.slices.set(slice, Uint8Array.from(before));
    else mask.slices.delete(slice);
  }
}

function push(list: MaskPatch[], patch: MaskPatch): MaskPatch[] {
  const next = [...list, patch];
  return next.length > MASK_HISTORY_LIMIT ? next.slice(next.length - MASK_HISTORY_LIMIT) : next;
}

/**
 * Değişiklikten **önce** yakalanan yamayı geçmişe ekler; yineleme yığını temizlenir
 * (yeni değişiklik eski yinelemeyi geçersiz kılar).
 */
export function commitHistory(h: MaskHistory, before: MaskPatch): MaskHistory {
  if (!before.slices.length) return h;
  return { undo: push(h.undo, before), redo: [] };
}

/** Son değişikliği geri alır; uygulanan yamanın tersini yineleme yığınına koyar. */
export function undoMask(mask: SegMask, h: MaskHistory): { history: MaskHistory; applied: MaskPatch } | null {
  const last = h.undo[h.undo.length - 1];
  if (!last) return null;
  const current = capturePatch(mask, last.slices.map((s) => s.slice));
  apply(mask, last);
  return {
    applied: last,
    history: { undo: h.undo.slice(0, -1), redo: push(h.redo, current) },
  };
}

/** Son geri almayı yeniden uygular. */
export function redoMask(mask: SegMask, h: MaskHistory): { history: MaskHistory; applied: MaskPatch } | null {
  const last = h.redo[h.redo.length - 1];
  if (!last) return null;
  const current = capturePatch(mask, last.slices.map((s) => s.slice));
  apply(mask, last);
  return {
    applied: last,
    history: { undo: push(h.undo, current), redo: h.redo.slice(0, -1) },
  };
}

export function canUndo(h: MaskHistory): boolean { return h.undo.length > 0; }
export function canRedo(h: MaskHistory): boolean { return h.redo.length > 0; }
