/**
 * i-mobile: bölgesel yazı tipi ve kontrast ölçeği.
 *
 * **Neden «bölgesel»?** Görüntü tuvali (kesitler, ölçüm çizgileri, DICOM
 * yerleşimleri) kendi piksel ölçüleriyle çizilir; tıbbi görüntünün ölçeğini
 * kullanıcı tercihine bağlamak ölçüm güvenilirliğini bozar. Bu yüzden ölçek
 * yalnız **arayüz metnine** uygulanır: kök yazı tipi büyür, rem tabanlı
 * tipografi/boşluk ölçeklenir, tuval değişmez.
 *
 * Kontrast ölçeği `hc` temasından farklıdır: `hc` tüm sayfalarda geçerli tam
 * kontrast sınıfıdır (i-a11y); buradaki kademe yalnız ikincil/etiket metin
 * değişkenlerini (`--sl300..--sl600`) belirginleştirir ve üç kademelidir.
 *
 * Modül saftır: `document`/`localStorage` erişimi yoktur (SSR güvenli), böylece
 * kurallar birim testiyle doğrulanabilir.
 */

/** Kök yazı tipi ölçek kademeleri (çarpan). */
export const FONT_SCALES = [1, 1.1, 1.25, 1.4] as const;
export type FontScale = (typeof FONT_SCALES)[number];

/** Kontrast kademeleri; `normal` = hiçbir değişken ezilmez. */
export const CONTRAST_SCALES = ["normal", "artan", "yuksek"] as const;
export type ContrastScale = (typeof CONTRAST_SCALES)[number];

export const FONT_SCALE_LABELS: Record<FontScale, string> = {
  1: "Normal",
  1.1: "Büyük",
  1.25: "Çok büyük",
  1.4: "En büyük",
};

export const CONTRAST_SCALE_LABELS: Record<ContrastScale, string> = {
  normal: "Normal",
  artan: "Etiketler belirgin",
  yuksek: "En belirgin",
};

/** Kısa açıklama (düğme `title` ve panel notu aynı metni kullanır). */
export const FONT_SCALE_NOTE =
  "Arayüz metnini büyütür; görüntü tuvali ve ölçüm çizgileri kendi piksel ölçüsünde kalır.";
export const CONTRAST_SCALE_NOTE =
  "Yalnız ikincil/etiket metnini belirginleştirir. Tüm sayfalar için tam kontrast «◐ Kontrast» (hc) ayrı bir tercihtir.";

/** Kök yazı tipi tabanı (px) — tarayıcı varsayılanı. */
export const BASE_ROOT_FONT_PX = 16;

/** Belge üzerinde ölçeği taşıyan nitelik adları (globals.css bunları okur). */
export const FONT_SCALE_ATTR = "data-font-scale";
export const CONTRAST_ATTR = "data-contrast";

const FONT_SET: readonly number[] = FONT_SCALES;
const CONTRAST_SET: readonly string[] = CONTRAST_SCALES;

/** Sayı ya da sayısal dizgi kabul edilir ("1.25" gibi JSON/HTML kaynaklı). */
export function isFontScale(v: unknown): v is FontScale {
  if (typeof v === "number") return FONT_SET.includes(v);
  if (typeof v === "string" && v.trim() !== "") return FONT_SET.includes(Number(v));
  return false;
}

export function isContrastScale(v: unknown): v is ContrastScale {
  return typeof v === "string" && CONTRAST_SET.includes(v);
}

/** Geçersiz/kayıp değeri varsayılana indirger (kayıt okurken). */
export function normalizeFontScale(v: unknown): FontScale {
  if (typeof v === "number" && FONT_SET.includes(v)) return v as FontScale;
  if (typeof v === "string") {
    const n = Number(v);
    if (FONT_SET.includes(n)) return n as FontScale;
  }
  return 1;
}

export function normalizeContrastScale(v: unknown): ContrastScale {
  return isContrastScale(v) ? v : "normal";
}

/** Ölçeğin kök yazı tipi pikseli; tarayıcı yuvarlamasına bırakmadan 0.1 px'e yuvarlanır. */
export function rootFontSizePx(scale: FontScale, base: number = BASE_ROOT_FONT_PX): number {
  return Math.round(base * scale * 10) / 10;
}

/** İki tercih alanını güvenli biçimde okur (kayıt/eksik alan toleranslı). */
export function displayScaleFrom(raw: unknown): { fontScale: FontScale; contrast: ContrastScale } {
  const rec = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  return {
    fontScale: normalizeFontScale(rec.fontScale),
    contrast: normalizeContrastScale(rec.contrast),
  };
}

/**
 * Kontrast kademesinin ezeceği CSS değişkenleri.
 *
 * Değerler `globals.css` içindeki `[data-contrast]` bloklarıyla **birebir**
 * aynıdır; burada da tutulmasının nedeni panelin önizleme göstergesi ve
 * birim testinin gerçek değişkenleri doğrulamasıdır.
 */
export function contrastOverrides(scale: ContrastScale): Record<string, string> {
  if (scale === "artan") return { "--sl500": "#cbd5e1", "--sl400": "#e2e8f0" };
  if (scale === "yuksek") {
    return { "--sl600": "#cbd5e1", "--sl500": "#e2e8f0", "--sl400": "#f8fafc", "--sl300": "#ffffff" };
  }
  return {};
}

/** Ölçek etiketini tek satırda özetler (panel düğmesi/başlığı). */
export function fontScaleLabel(scale: FontScale): string {
  return `${FONT_SCALE_LABELS[scale]} (%${Math.round(scale * 100)})`;
}

/** Kaydırılabilir seçicide gösterilecek kısa etiket. */
export function contrastScaleLabel(scale: ContrastScale): string {
  return CONTRAST_SCALE_LABELS[scale];
}
