/**
 * Kurum düzeyinde **varsayılan kısayol politikası** (f-prefs kalanı).
 *
 * Neden: kısayollar hesaba bağlıydı ama kurumun ortak varsayılanı yoktu. Yeni
 * hekim/kullanıcı her cihazda yerleşik tuşlarla başlıyor, kurumun standart
 * tuş düzenini yönetici tanımlayamıyordu.
 *
 * Katman sırası (kişisel kazanır):
 *  1. **hesap** — kullanıcının kendi kaydı (`user_preferences.prefs.shortcuts`)
 *  2. **kurum** — etkin kurumun politikası (`org_preference_policies`)
 *  3. **varsayilan** — yerleşik `DEFAULT_SHORTCUTS`
 *
 * Politikayı **kilit değil, varsayılan** olarak uygularız: kullanıcı kendi
 * atamasını kaydettiğinde o geçerlidir. Kilit (zorunlu tuşlar) bilinçli olarak
 * yoktur; klinik akışta kullanıcıyı tuşlara mahkûm etmek erişilebilirliği bozar.
 * Politikadan silme (`DELETE`) kullanıcıları yerleşik varsayılana döndürür.
 *
 * Kurum `""` ise politika **kurum atanmamış** hesaplara uygulanır (demo/tek
 * kurulum); yanıtta bu açıkça yazılır.
 */
import { DEFAULT_SHORTCUTS, type ShortcutAction } from "./shortcuts";
import { shortcutMapFromStored, type ShortcutMap } from "./prefsShortcuts";

export const ORG_SHORTCUT_POLICY_KEY = "shortcuts";
export type ShortcutSource = "hesap" | "kurum" | "varsayilan";

export interface OrgShortcutPolicy {
  org: string;
  shortcuts: ShortcutMap;
  updatedByName: string;
  updatedAt: string;
}

/** Veritabanı satırının değerini doğrulanmış haritaya çevirir. */
export function parseOrgShortcutPolicy(raw: unknown): ShortcutMap {
  return shortcutMapFromStored(raw);
}

/** Boş/bozuk değer politikayı «yok» sayar (sessiz varsayılan yazılmaz). */
export function policyFromRow(row: {
  org: string; value: unknown; updatedByName?: string; updatedAt?: Date | string | null;
} | null | undefined): OrgShortcutPolicy | null {
  if (!row || !row.value || typeof row.value !== "object" || Array.isArray(row.value)) return null;
  const shortcuts = parseOrgShortcutPolicy(row.value);
  return {
    org: row.org ?? "",
    shortcuts,
    updatedByName: row.updatedByName ?? "",
    updatedAt: row.updatedAt ? new Date(row.updatedAt).toISOString() : "",
  };
}

/**
 * Etkin kısayol haritası ve kaynağı. `personal` **yoksa** (anahtar hiç
 * yazılmamış) politika, o da yoksa yerleşik varsayılan kullanılır. Kişisel kayıt
 * boş harita olsa bile «hesap» kazanır (kullanıcı tüm tuşları kapatmış olabilir).
 */
export function effectiveShortcuts(input: {
  personal: ShortcutMap | null;
  policy: ShortcutMap | null;
}): { shortcuts: ShortcutMap; source: ShortcutSource } {
  if (input.personal) return { shortcuts: copyMap(input.personal), source: "hesap" };
  if (input.policy) return { shortcuts: copyMap(input.policy), source: "kurum" };
  return { shortcuts: copyMap(DEFAULT_SHORTCUTS), source: "varsayilan" };
}

function copyMap(map: ShortcutMap): ShortcutMap {
  const out = {} as ShortcutMap;
  for (const k of Object.keys(map) as ShortcutAction[]) out[k] = [...map[k]];
  return out;
}

/** Yöneticiye gösterilecek kurum etiketi. */
export function policyOrgLabel(org: string): string {
  const o = (org ?? "").trim();
  return o ? `Kurum: ${o}` : "Kurum atanmamış hesaplar (org tanımsız)";
}

/** Politika özeti (denetim ve panel; tuş içerikleri dışında kimlik yok). */
export function policySummary(map: ShortcutMap): { actions: number; keys: number; emptyActions: number } {
  let keys = 0;
  let empty = 0;
  for (const action of Object.keys(map) as ShortcutAction[]) {
    const n = map[action]?.length ?? 0;
    keys += n;
    if (n === 0) empty++;
  }
  return { actions: Object.keys(map).length, keys, emptyActions: empty };
}
