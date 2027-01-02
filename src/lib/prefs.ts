/**
 * Kullanıcı tercihleri (F3): sunucuda saklanan, doğrulanmış uygulama ayarları.
 *
 * Yalnızca beyaz listedeki alanlar kabul edilir; bilinmeyen/kötü niyetli anahtarlar
 * sessizce atılır. İstemci tarafı (localStorage) buradaki kopyayla senkronize
 * tutulabilir.
 */

import { isContrastScale, isFontScale, type ContrastScale, type FontScale } from "./displayScale";

export const THEMES = ["koyu", "clinic-blue", "slate-light", "high-contrast"] as const;
export type ThemeName = (typeof THEMES)[number];

export const LAYOUTS = ["1x1", "1x2", "2x1", "2x2", "1x3", "3x1", "2x3", "3x2"] as const;
export type LayoutPref = (typeof LAYOUTS)[number];

/** Pencere ön ayarı adları (CT/MR/WL-WW) — boş = varsayılan yok. */
/** İstasyondaki pencere ön ayar adlarıyla birebir (küçük harf, kısaltmalar). */
export const WINDOW_PRESETS = [
  "", "beyin", "akciğer", "kemik", "yumuşak doku", "karaciğer", "mediasten", "meme", "pelvis",
] as const;

export interface UserPrefs {
  /** Açılış düzeni */
  layout: LayoutPref;
  /** Varsayılan pencere ön ayarı */
  defaultWindow: string;
  /** Seri yüklendiğinde otomatik hanging protocol uygulanmasın */
  autoHangingProtocol: boolean;
  /** Görünüm teması (globals.css [data-theme] ile uygulanır) */
  theme: ThemeName;
  /** Çalışma listesinde son raporlanan çalışmayı otomatik seç */
  autoSelectLatest: boolean;
  /** i-mobile: arayüz yazı tipi ölçeği (1 = normal, 1.4 = en büyük) */
  fontScale: FontScale;
  /** i-mobile: bölgesel kontrast kademesi (`hc` temasından bağımsız) */
  contrast: ContrastScale;
  /** Şablon favorileri (şablon kimlikleri) — seçim listesinde başa alınır. */
  templateFavorites: string[];
}

export const DEFAULT_PREFS: UserPrefs = {
  layout: "1x2",
  defaultWindow: "",
  autoHangingProtocol: true,
  theme: "koyu",
  autoSelectLatest: false,
  fontScale: 1,
  contrast: "normal",
  templateFavorites: [],
};

const isStr = (v: unknown): v is string => typeof v === "string";

/** Ham girdiden yalnız geçerli alanları çıkarır (beyaz liste). */
export function sanitizePrefs(input: unknown): Partial<UserPrefs> {
  if (!input || typeof input !== "object") return {};
  const o = input as Record<string, unknown>;
  const out: Partial<UserPrefs> = {};
  if (isStr(o.layout) && (LAYOUTS as readonly string[]).includes(o.layout)) out.layout = o.layout as LayoutPref;
  if (isStr(o.defaultWindow) && (WINDOW_PRESETS as readonly string[]).includes(o.defaultWindow)) out.defaultWindow = o.defaultWindow;
  if (typeof o.autoHangingProtocol === "boolean") out.autoHangingProtocol = o.autoHangingProtocol;
  if (typeof o.autoSelectLatest === "boolean") out.autoSelectLatest = o.autoSelectLatest;
  if (isStr(o.theme) && (THEMES as readonly string[]).includes(o.theme)) out.theme = o.theme as ThemeName;
  // Ölçek alanları: yalnız tanımlı kademeler kabul edilir (uydurma değer sessizce atılır).
  if (isFontScale(o.fontScale)) out.fontScale = Number(o.fontScale) as FontScale;
  if (isContrastScale(o.contrast)) out.contrast = o.contrast;
  if (Array.isArray(o.templateFavorites)) out.templateFavorites = sanitizeTemplateFavorites(o.templateFavorites);
  return out;
}

/** Favori kimlik üst sınırı (liste şişmesi yok). */
export const TEMPLATE_FAVORITES_MAX = 200;

/** Kimlik listesini temizler: dizgi olmayan/boş/64 karakter üstü atılır, tekilleştirilir, tavan uygulanır. */
export function sanitizeTemplateFavorites(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const v of raw) {
    if (typeof v !== "string") continue;
    const id = v.trim();
    if (!id || id.length > 64 || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
    if (out.length >= TEMPLATE_FAVORITES_MAX) break;
  }
  return out;
}

export function isTemplateFavorite(favs: readonly string[], id: string): boolean {
  return favs.includes(id);
}

/** Favoriyi ekler/kaldırır; yeni liste döner (girdi değişmez). */
export function toggleTemplateFavorite(favs: readonly string[], id: string): string[] {
  const clean = sanitizeTemplateFavorites(favs);
  const t = (id ?? "").trim();
  if (!t || t.length > 64) return clean;
  if (clean.includes(t)) return clean.filter((x) => x !== t);
  return [...clean, t].slice(0, TEMPLATE_FAVORITES_MAX);
}

/** Mevcut tercihlere yamayı uygular; eksik alanlar korunur. */
export function mergePrefs(base: UserPrefs, patch: Partial<UserPrefs>): UserPrefs {
  return { ...base, ...sanitizePrefs(patch) };
}
