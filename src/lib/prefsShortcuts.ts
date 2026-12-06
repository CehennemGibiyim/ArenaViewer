/**
 * Kısayolların **hesaba** bağlanması — saf kurallar.
 *
 * Neden: kısayollar yalnız tarayıcıda (`localStorage`) tutuluyordu; kullanıcı
 * başka bir cihaza geçtiğinde tüm tuş atamaları kayboluyordu. Artık harita
 * `user_preferences.prefs.shortcuts` içinde **ayrı bir anahtar** olarak
 * saklanır (mevcut tercih alanlarına dokunmadan), cihaz kopyası yedek kalır.
 *
 * Sınırlar (bilinçli):
 *  - Harita sunucuda **doğrulanır**: bilinmeyen eylem yok sayılır, tuş adları
 *    normalize edilir, eylem başına en çok `MAX_KEYS_PER_ACTION` tuş.
 *  - **Çakışma reddedilir**: aynı tuş iki eyleme atanırsa 409 döner ve kayıt
 *    yazılmaz — «ilk eylem kazanır» sessiz davranışı hesap kopyasına taşınmaz.
 *  - Boş liste **geçerlidir** (eylem için kısayol atanmamış); bu, eylemi
 *    devre dışı bırakmanın bilinçli yoludur.
 *  - Sunucu kopyası cihaz kopyasını **sessizce ezmez**: panel hangi katmandan
 *    okunduğunu yazar.
 */
import {
  DEFAULT_SHORTCUTS, MAX_KEYS_PER_ACTION, SHORTCUT_ACTIONS, normalizeKey, shortcutConflicts,
  type ShortcutAction,
} from "./shortcuts";

export type ShortcutMap = Record<ShortcutAction, string[]>;

/** Kayıtlı değeri tam haritaya çevirir; eksik/bozuk eylem varsayılanda kalır. */
export function shortcutMapFromStored(raw: unknown): ShortcutMap {
  const out: ShortcutMap = { ...DEFAULT_SHORTCUTS };
  if (!raw || typeof raw !== "object") return out;
  const rec = raw as Record<string, unknown>;
  for (const action of SHORTCUT_ACTIONS) {
    const v = rec[action];
    if (!Array.isArray(v)) continue;
    const keys = v
      .map((x) => (typeof x === "string" ? normalizeKey(x) : ""))
      .filter(Boolean);
    const uniq = [...new Set(keys)].slice(0, MAX_KEYS_PER_ACTION);
    // Boş dizi de kaydedilir: «bu eylemde kısayol yok» bilinçli bir seçimdir.
    if (uniq.length === 0 && v.length > 0) continue; // tamamen geçersiz giriş: varsayılan kalsın
    out[action] = uniq;
  }
  return out;
}

/**
 * Kısmi güncelleme: **yalnız gönderilen eylemler** değişir, diğerleri korunur.
 * Geçerli tek eylem yoksa `null` (uç 400 döner, sessiz yazma yok).
 */
export function sanitizeShortcutPatch(raw: unknown): Partial<ShortcutMap> | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const rec = raw as Record<string, unknown>;
  const out: Partial<ShortcutMap> = {};
  for (const action of SHORTCUT_ACTIONS) {
    if (!(action in rec)) continue;
    const v = rec[action];
    if (!Array.isArray(v)) continue;
    const keys = v
      .map((x) => (typeof x === "string" ? normalizeKey(x) : ""))
      .filter(Boolean);
    out[action] = [...new Set(keys)].slice(0, MAX_KEYS_PER_ACTION);
  }
  return Object.keys(out).length > 0 ? out : null;
}

/** Haritaya kısmi yamayı uygular (yeni nesne döner; girdiler değişmez). */
export function mergeShortcutPatch(base: ShortcutMap, patch: Partial<ShortcutMap>): ShortcutMap {
  const out: ShortcutMap = { ...base };
  for (const action of SHORTCUT_ACTIONS) {
    const keys = patch[action];
    if (keys) out[action] = [...keys];
  }
  return out;
}

/** Haritada çakışan tuşlar (ör. `r` hem döndür hem yatay çevir). */
export function shortcutMapConflicts(map: ShortcutMap): { key: string; actions: ShortcutAction[] }[] {
  return shortcutConflicts(map);
}

/** Kullanıcıya gösterilecek çakışma metni (eylem adlarıyla). */
export function conflictMessage(conflicts: { key: string; actions: ShortcutAction[] }[]): string {
  if (conflicts.length === 0) return "";
  return conflicts
    .slice(0, 5)
    .map((c) => `«${c.key}» → ${c.actions.join(", ")}`)
    .join(" · ");
}

/** İki harita aynı mı (panel «değişiklik yok» diyebilsin). */
export function sameShortcutMap(a: ShortcutMap, b: ShortcutMap): boolean {
  return SHORTCUT_ACTIONS.every((action) => {
    const x = [...(a[action] ?? [])].sort().join(",");
    const y = [...(b[action] ?? [])].sort().join(",");
    return x === y;
  });
}
