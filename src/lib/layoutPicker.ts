/**
 * i-mobile: kaydırmalı (yatay) düzen seçicinin saf kuralları.
 *
 * Neden ayrı modül: seçicinin sırası, etiketi ve klavye gezinmesi tarayıcı
 * olmadan test edilebilsin. Bileşen (`LayoutPicker.tsx`) yalnız bu kuralları
 * çizer; düzen listesi tek kaynaktan (`prefs.LAYOUTS`) gelir.
 */
import { LAYOUTS, type LayoutPref } from "./prefs";

export interface LayoutOption {
  value: LayoutPref;
  /** Sütun sayısı (yatay panel). */
  cols: number;
  /** Satır sayısı (dikey panel). */
  rows: number;
  /** Toplam panel sayısı. */
  cells: number;
  /** Okunur etiket: «2×2». */
  label: string;
  /** Ekran okuyucu/düğme ipucu: «2×2 — 4 panel». */
  title: string;
}

/** «2x3» → { cols: 3, rows: 2 }. Geçersiz değerde 1×1 döner (çökme yok). */
export function layoutParts(value: string): { cols: number; rows: number } {
  const m = /^([1-3])x([1-3])$/.exec(value);
  if (!m) return { cols: 1, rows: 1 };
  return { cols: Number(m[2]), rows: Number(m[1]) };
}

/** Tek bir düzenin seçici girdisi. */
export function layoutOption(value: LayoutPref): LayoutOption {
  const { cols, rows } = layoutParts(value);
  const label = `${rows}×${cols}`;
  return { value, cols, rows, cells: cols * rows, label, title: `${label} — ${cols * rows} panel` };
}

/** Seçicideki tüm düzenler (sabit sıra: tek panelden çok panele). */
export function layoutOptions(): LayoutOption[] {
  return LAYOUTS.map((l) => layoutOption(l));
}

/**
 * Klavye/ok gezinmesi: listede döngüsel ilerler.
 * `delta` pozitif → sağa, negatif → sola; sınırda başa/ sona sarar.
 */
export function nextLayout(current: LayoutPref, delta: number): LayoutPref {
  const list = layoutOptions();
  const idx = list.findIndex((o) => o.value === current);
  if (idx < 0) return list[0].value;
  const step = delta === 0 ? 0 : delta > 0 ? 1 : -1;
  const next = (idx + step + list.length) % list.length;
  return list[next].value;
}

/** Okunur kısa etiket («2×3»), kayıt/rozet metinlerinde kullanılır. */
export function layoutShortLabel(value: string): string {
  const { cols, rows } = layoutParts(value);
  return `${rows}×${cols}`;
}

/** Dokunmatik hedef ve kaydırma ipucu metinleri (arayüz ve test ortak kullanır). */
export const LAYOUT_PICKER_LABEL = "Izgara düzeni";
export const LAYOUT_PICKER_HINT =
  "Dar ekranda seçenekler yatay kaydırılır (kaydırma iç içe sayfa kaydırmasını kilitlemez); ok tuşlarıyla da gezilebilir.";
/** Dokunmatik hedef en az 36 px (WCAG 2.5.8 hedefi 24 px; biz daha güvenli eşik seçtik). */
export const LAYOUT_PICKER_MIN_PX = 36;
