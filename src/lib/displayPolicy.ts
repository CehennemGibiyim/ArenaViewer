/**
 * f-prefs: kurum düzeyinde **görünüm politikası** (tema, yazı tipi ölçeği,
 * bölgesel kontrast).
 *
 * Neden: kısayol politikasının (`orgShortcutPolicy.ts`) aynısı görünüm için de
 * gerekiyordu. Kurum, ortak okuma koşullarında (ör. teşhis monitöründe yüksek
 * kontrast, küçük ekranda büyük yazı) tek bir görünüm standardı belirlemek
 * isteyebilir; her hekimin cihaz cihaz ayar yapması beklenemez.
 *
 * Katman sırası (aynı desen):
 *  1. **hesap** — kullanıcının kendi kaydı (`user_preferences.prefs`)
 *  2. **kurum** — etkin kurumun politikası (`org_preference_policies`, `key="display"`)
 *  3. **varsayilan** — yerleşik `DEFAULT_PREFS`
 *
 * Politika **varsayılan** olarak uygulanır: kullanıcı bir alanı kendisi
 * kaydettiyse («kişisel alan» o alan için açıkça yazılmışsa) o kazanır. Kurum
 * isterse alanı **kilitler** (`locked`): kilitli alanın değeri her zaman kurum
 * politikasından gelir, kişisel kayıt o alanı ezemez ve panel bunu **açıkça**
 * yazar (sessiz zorlama yok). Kilitli alanın bir varsayılan değeri olmak
 * zorundadır («kilitli ama değersiz» çelişkisi reddedilir).
 *
 * Modül saftır: `document`/`localStorage`/DB erişimi yoktur (SSR güvenli).
 */
import { DEFAULT_PREFS, THEMES, mergePrefs, type ThemeName, type UserPrefs } from "./prefs";
import {
  CONTRAST_SCALES, FONT_SCALES, isContrastScale, isFontScale,
  type ContrastScale, type FontScale,
} from "./displayScale";

export const ORG_DISPLAY_POLICY_KEY = "display";

/** Politikaya konu üç alan; kilit listesi ve yanıtlar bu sırayı kullanır. */
export const DISPLAY_FIELDS = ["theme", "fontScale", "contrast"] as const;
export type DisplayField = (typeof DISPLAY_FIELDS)[number];

export const DISPLAY_FIELD_LABELS: Record<DisplayField, string> = {
  theme: "Görünüm teması",
  fontScale: "Yazı tipi ölçeği",
  contrast: "Kontrast ölçeği",
};

export type DisplayValues = Pick<UserPrefs, "theme" | "fontScale" | "contrast">;

export const DEFAULT_DISPLAY_VALUES: DisplayValues = {
  theme: DEFAULT_PREFS.theme,
  fontScale: DEFAULT_PREFS.fontScale,
  contrast: DEFAULT_PREFS.contrast,
};

export interface OrgDisplayPolicy {
  org: string;
  /** Alan bazında kurum varsayılanı (yalnız tanımlı alanlar). */
  defaults: Partial<DisplayValues>;
  /** Kişisel kaydın ezemeyeceği alanlar. */
  locked: DisplayField[];
  updatedByName: string;
  updatedAt: string;
}

const isThemeName = (v: unknown): v is ThemeName =>
  typeof v === "string" && (THEMES as readonly string[]).includes(v);

/** Geçerli alan değerlerini süzer; bilinmeyen/bozuk alan sessizce atılır. */
export function sanitizeDisplayDefaults(raw: unknown): Partial<DisplayValues> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const o = raw as Record<string, unknown>;
  const out: Partial<DisplayValues> = {};
  if (isThemeName(o.theme)) out.theme = o.theme;
  if (isFontScale(o.fontScale)) out.fontScale = Number(o.fontScale) as FontScale;
  if (isContrastScale(o.contrast)) out.contrast = o.contrast;
  return out;
}

/** Kilit listesini doğrular: bilinmeyen alan atılır, sıra korunur, tekrarsız. */
export function parseLockedDisplayFields(raw: unknown): DisplayField[] {
  if (!Array.isArray(raw)) return [];
  const out: DisplayField[] = [];
  for (const v of raw) {
    if (typeof v !== "string") continue;
    const field = (DISPLAY_FIELDS as readonly string[]).includes(v) ? (v as DisplayField) : null;
    if (field && !out.includes(field)) out.push(field);
  }
  return out;
}

/** DB değerini (`{ defaults, locked }`) çözer; eski kayıt doğrudan defaults sayılır. */
export function parseDisplayPolicyValue(raw: unknown): { defaults: Partial<DisplayValues>; locked: DisplayField[] } {
  const rec = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const defaults = "defaults" in rec ? sanitizeDisplayDefaults(rec.defaults) : sanitizeDisplayDefaults(rec);
  return { defaults, locked: parseLockedDisplayFields(rec.locked) };
}

/** Veritabanı satırını politikaya çevirir; boş/bozuk değer «politika yok» sayılır. */
export function displayPolicyFromRow(row: {
  org: string; value: unknown; updatedByName?: string; updatedAt?: Date | string | null;
} | null | undefined): OrgDisplayPolicy | null {
  if (!row || !row.value || typeof row.value !== "object" || Array.isArray(row.value)) return null;
  const parsed = parseDisplayPolicyValue(row.value);
  if (Object.keys(parsed.defaults).length === 0) return null;
  return {
    org: row.org ?? "",
    defaults: parsed.defaults,
    locked: parsed.locked,
    updatedByName: row.updatedByName ?? "",
    updatedAt: row.updatedAt ? new Date(row.updatedAt).toISOString() : "",
  };
}

/** Politikayı yerleşik varsayılanlarla doldurur (gösterim ve karşılaştırma için). */
export function displayPolicyValues(policy: OrgDisplayPolicy | null | undefined): DisplayValues {
  return { ...DEFAULT_DISPLAY_VALUES, ...(policy?.defaults ?? {}) };
}

/**
 * Kurumun **kendi içinde tutarlılığı**: kilitli her alanın bir varsayılanı
 * olmalıdır. Dönen liste boşsa politika yazılabilir.
 */
export function displayPolicyProblems(
  defaults: Partial<DisplayValues>,
  locked: readonly DisplayField[],
): Array<{ field: DisplayField; reason: string }> {
  return locked
    .filter((f) => (defaults as Record<string, unknown>)[f] === undefined)
    .map((f) => ({ field: f, reason: `${DISPLAY_FIELD_LABELS[f]} kilitli ama kurum varsayılanı tanımlı değil` }));
}

/**
 * Etkin görünüm değerleri.
 *
 * - `personalFields`: kullanıcının **kendi kaydında açıkça yazdığı** alanlar.
 *   Boşsa (kayıt yok) kurum varsayılanları geçerlidir.
 * - Kilitli alan her durumda kurum değerini alır.
 * - `sources` alan bazında «hesap» / «kurum» kaynağını söyler (panel gösterir).
 */
export function effectiveDisplay(input: {
  personal: DisplayValues;
  personalFields?: readonly DisplayField[];
  policy?: OrgDisplayPolicy | null;
}): {
  values: DisplayValues;
  sources: Record<DisplayField, "hesap" | "kurum">;
  locked: DisplayField[];
  policyApplied: DisplayField[];
} {
  const policy = input.policy ?? null;
  const personalFields = new Set<DisplayField>(input.personalFields ?? []);
  const values: DisplayValues = { ...input.personal };
  const sources: Record<DisplayField, "hesap" | "kurum"> = { theme: "hesap", fontScale: "hesap", contrast: "hesap" };
  const policyApplied: DisplayField[] = [];
  const locked = (policy?.locked ?? []).filter((f) => policy?.defaults[f] !== undefined);
  for (const field of DISPLAY_FIELDS) {
    const orgValue = policy?.defaults[field];
    if (orgValue === undefined) continue;
    const isLocked = locked.includes(field);
    // Kilit her zaman kazanır; kilit yoksa yalnız kullanıcı alanı hiç yazmamışsa uygulanır.
    if (isLocked || !personalFields.has(field)) {
      (values as Record<string, unknown>)[field] = orgValue;
      sources[field] = "kurum";
      policyApplied.push(field);
    }
  }
  return { values, sources, locked, policyApplied };
}

/**
 * Kişisel yazma isteğinin kilitli alanlara etkisi: değer kuruma döner ve hangi
 * alanların yok sayıldığı **açıkça** raporlanır (sessiz yutma yok).
 */
export function applyDisplayLock(
  patch: Partial<DisplayValues>,
  policy: OrgDisplayPolicy | null | undefined,
): { values: Partial<DisplayValues>; ignored: DisplayField[] } {
  const values: Partial<DisplayValues> = { ...patch };
  const ignored: DisplayField[] = [];
  if (!policy) return { values, ignored };
  for (const field of policy.locked) {
    const orgValue = policy.defaults[field];
    if (orgValue === undefined) continue;
    if (!(field in values)) {
      // İstekte olmayan kilitli alan yine de bildirilmez; yalnız denenen yazma sayılır.
      continue;
    }
    const attempted = (patch as Record<string, unknown>)[field];
    (values as Record<string, unknown>)[field] = orgValue;
    if (attempted !== orgValue) ignored.push(field);
  }
  return { values, ignored };
}

/** Kullanıcının kaydında hangi görünüm alanları açıkça yazılmış? */
export function storedDisplayFields(stored: unknown): DisplayField[] {
  if (!stored || typeof stored !== "object" || Array.isArray(stored)) return [];
  const rec = stored as Record<string, unknown>;
  // Yeni kayıtlar hangi alanı kullanıcının **açıkça** seçtiğini `displaySet` ile
  // taşır: kayıt tam tercih nesnesi olarak yazıldığı için `theme in prefs` her
  // zaman doğrudur ve kurum varsayılanını sessizce kapatırdı.
  if (Array.isArray(rec.displaySet)) {
    const declared = rec.displaySet.filter((v): v is DisplayField =>
      typeof v === "string" && (DISPLAY_FIELDS as readonly string[]).includes(v));
    return DISPLAY_FIELDS.filter((f) => declared.includes(f));
  }
  // Eski kayıt: alan anahtarı varsa kullanıcı seçmiş sayılır (geriye dönük uyum).
  return DISPLAY_FIELDS.filter((f) => rec[f] !== undefined);
}

/** Panelden yalnız açıkça değiştirilen görünüm alanlarını gönder. */
export function prefsPatchForSave(prefs: UserPrefs, changed: readonly DisplayField[]): Partial<UserPrefs> {
  const { theme, fontScale, contrast, ...other } = prefs;
  return {
    ...other,
    ...(changed.includes("theme") ? { theme } : {}),
    ...(changed.includes("fontScale") ? { fontScale } : {}),
    ...(changed.includes("contrast") ? { contrast } : {}),
  };
}

/**
 * Kilitleri kişisel kayıt üzerinde uygulama: kilitli yamaları YAZMA, önceki
 * kişisel değer ve displaySet korunsun. Etkin görünüm ayrıca hesaplanır.
 */
export function planDisplayWrite(input: {
  base: UserPrefs;
  stored: unknown;
  patch: Partial<UserPrefs>;
  policy: OrgDisplayPolicy | null;
}) {
  const locked = DISPLAY_FIELDS.filter((f) => input.policy?.locked.includes(f) && input.policy.defaults[f] !== undefined);
  const attempted = DISPLAY_FIELDS.filter((f) => f in input.patch);
  const accepted = attempted.filter((f) => !locked.includes(f));
  const ignored = attempted.filter((f) => locked.includes(f) && input.patch[f] !== input.policy?.defaults[f]);
  const writable = { ...input.patch };
  for (const field of locked) delete writable[field];
  const prefs = mergePrefs(input.base, writable);
  const personalFields = DISPLAY_FIELDS.filter((f) => storedDisplayFields(input.stored).includes(f) || accepted.includes(f));
  const display = effectiveDisplay({ personal: displayValuesFromPrefs(prefs), personalFields, policy: input.policy });
  return { prefs, personalFields, display, ignored };
}

/** Kayıttan görünüm değerleri (eksik/bozuk alan varsayılana iner). */
export function displayValuesFromPrefs(prefs: UserPrefs | null | undefined): DisplayValues {
  return {
    theme: prefs?.theme ?? DEFAULT_PREFS.theme,
    fontScale: prefs?.fontScale ?? DEFAULT_PREFS.fontScale,
    contrast: prefs?.contrast ?? DEFAULT_PREFS.contrast,
  };
}

/** Panel/denetim için özet (içerik değil, kapsam). */
export function displayPolicySummary(policy: OrgDisplayPolicy | null | undefined): { fields: number; locked: number } {
  return { fields: Object.keys(policy?.defaults ?? {}).length, locked: policy?.locked.length ?? 0 };
}

/** Yöneticiye gösterilecek kurum etiketi (kısayol politikasıyla aynı sözleşme). */
export function displayPolicyOrgLabel(org: string): string {
  const o = (org ?? "").trim();
  return o ? `Kurum: ${o}` : "Kurum atanmamış hesaplar (org tanımsız)";
}

/** Yönetici panosunun sunduğu seçenekler (gerçek uçla aynı liste). */
export const DISPLAY_POLICY_CHOICES = {
  fields: DISPLAY_FIELDS,
  themes: THEMES,
  fontScales: FONT_SCALES,
  contrasts: CONTRAST_SCALES,
} as const;

/** Seçeneklerin okunur etiketleri (panel ve test ortak kullanır). */
export const THEME_LABELS: Record<ThemeName, string> = {
  "koyu": "Koyu (varsayılan)",
  "clinic-blue": "Klinik mavi",
  "slate-light": "Açık tema",
  "high-contrast": "Yüksek kontrast",
};

/** Tür güvenliği: dışarıdan gelen değerin geçerli tema olup olmadığı. */
export function isThemeChoice(v: unknown): v is ThemeName {
  return isThemeName(v);
}

/** Yardımcı: kilitli alanların insan okur listesi («Yazı tipi ölçeği, Kontrast ölçeği»). */
export function lockedFieldsLabel(locked: readonly DisplayField[]): string {
  return locked.map((f) => DISPLAY_FIELD_LABELS[f]).join(", ");
}

/** Kontrast/tema değerlerinin kısa özeti (denetim kaydı; PHI yok). */
export function displayValuesSummary(values: DisplayValues): string {
  return `${values.theme}/${Math.round(values.fontScale * 100)}%/${values.contrast}`;
}
