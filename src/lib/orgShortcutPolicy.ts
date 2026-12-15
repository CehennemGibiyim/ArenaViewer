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
 * Politika **varsayılan** olarak uygulanır: kullanıcı kendi atamasını
 * kaydettiğinde o geçerlidir. Kurum isterse tek tek eylemleri **kilitler**
 * (`locked`): kilitli eylemin tuşu her zaman kurum politikasından gelir,
 * kişisel kayıt o eylemi ezemez. Kilit bilinçli bir kurum kararıdır ve panel
 * bunu açıkça yazar (sessiz zorlama yok); kilidi kurum yöneticisi kaldırır.
 * Politikadan silme (`DELETE`) kullanıcıları yerleşik varsayılana döndürür.
 *
 * Kurum `""` ise politika **kurum atanmamış** hesaplara uygulanır (demo/tek
 * kurulum); yanıtta bu açıkça yazılır.
 */
import { DEFAULT_SHORTCUTS, SHORTCUT_ACTIONS, type ShortcutAction } from "./shortcuts";
import { mergeShortcutPatch, shortcutMapConflicts, shortcutMapFromStored, type ShortcutMap } from "./prefsShortcuts";

export const ORG_SHORTCUT_POLICY_KEY = "shortcuts";
export type ShortcutSource = "hesap" | "kurum" | "varsayilan";

export interface OrgShortcutPolicy {
  org: string;
  shortcuts: ShortcutMap;
  /** Kişisel kaydın ezemeyeceği eylemler (kurum kilidi). */
  locked: ShortcutAction[];
  updatedByName: string;
  updatedAt: string;
}

/** `locked` dizisini doğrular: bilinmeyen eylem atılır, sıra korunur, tekrarsız. */
export function parseLockedActions(raw: unknown): ShortcutAction[] {
  if (!Array.isArray(raw)) return [];
  const out: ShortcutAction[] = [];
  for (const v of raw) {
    if (typeof v !== "string") continue;
    const action = (SHORTCUT_ACTIONS as readonly string[]).includes(v) ? (v as ShortcutAction) : null;
    if (action && !out.includes(action)) out.push(action);
  }
  return out;
}

/** Politika değerini (`{ shortcuts, locked }`) çözer; eski kayıt yalnız haritadır. */
export function parsePolicyValue(raw: unknown): { shortcuts: ShortcutMap; locked: ShortcutAction[] } {
  const rec = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  // Eski kayıtlar doğrudan haritaydı; `shortcuts` yoksa gövde harita sayılır.
  const mapSource = "shortcuts" in rec ? rec.shortcuts : rec;
  return { shortcuts: shortcutMapFromStored(mapSource), locked: parseLockedActions(rec.locked) };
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
  const parsed = parsePolicyValue(row.value);
  return {
    org: row.org ?? "",
    shortcuts: parsed.shortcuts,
    locked: parsed.locked,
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
  /** Kurumun kilitlediği eylemler: kişisel kayıt bunları ezemez. */
  locked?: readonly ShortcutAction[];
}): { shortcuts: ShortcutMap; source: ShortcutSource; locked: ShortcutAction[] } {
  if (!input.personal && !input.policy) {
    return { shortcuts: copyMap(DEFAULT_SHORTCUTS), source: "varsayilan", locked: [] };
  }
  const base = input.personal ? copyMap(input.personal) : copyMap(input.policy ?? DEFAULT_SHORTCUTS);
  const source: ShortcutSource = input.personal ? "hesap" : "kurum";
  // Kilit yalnız **kurum politikası** varken anlamlıdır; politika yoksa kilit de yok.
  if (!input.policy) return { shortcuts: base, source, locked: [] };
  const locked = (input.locked ?? []).filter((a) => (SHORTCUT_ACTIONS as readonly string[]).includes(a));
  if (locked.length === 0) return { shortcuts: base, source, locked: [] };
  const merged = copyMap(base);
  for (const action of locked) merged[action] = [...input.policy[action]];
  return { shortcuts: merged, source, locked };
}

/**
 * Kilidin kişisel haritaya etkisi: kilitli eylemler kurum değerine döner ve
 * hangi eylemlerin yok sayıldığı **açıkça** raporlanır.
 */
export function applyShortcutLock(personal: ShortcutMap, policy: ShortcutMap, locked: readonly ShortcutAction[]): {
  shortcuts: ShortcutMap;
  ignored: ShortcutAction[];
} {
  const out = copyMap(personal);
  const ignored: ShortcutAction[] = [];
  for (const action of locked) {
    const same = out[action].join(",") === policy[action].join(",");
    out[action] = [...policy[action]];
    if (!same) ignored.push(action);
  }
  return { shortcuts: out, ignored };
}

/** Kilitli yamaları kişisel kayda yazmadan etkin ve kişisel haritayı doğrula. */
export function planShortcutWrite(input: {
  personal: ShortcutMap | null;
  patch: Partial<ShortcutMap>;
  policy: OrgShortcutPolicy | null;
}) {
  const locked = input.policy?.locked ?? [];
  const accepted: Partial<ShortcutMap> = {};
  const ignored: ShortcutAction[] = [];
  for (const action of SHORTCUT_ACTIONS) {
    const keys = input.patch[action];
    if (!keys) continue;
    if (locked.includes(action) && input.policy) {
      if (keys.join(",") !== input.policy.shortcuts[action].join(",")) ignored.push(action);
    } else {
      accepted[action] = keys;
    }
  }
  // İlk kişisel kaydın başlangıcı etkin kurum haritasıdır. Yalnız kilitli
  // alanlara dokunulduğunda hiç kişisel kayıt oluşturulmaz.
  const personal = Object.keys(accepted).length
    ? mergeShortcutPatch(input.personal ?? input.policy?.shortcuts ?? DEFAULT_SHORTCUTS, accepted)
    : input.personal;
  const effective = effectiveShortcuts({ personal, policy: input.policy?.shortcuts ?? null, locked });
  // Kilit kalktığında da saklı kişisel harita çakışmasız olmalı. Ayrıca kurum
  // kilidi ile birleşmiş anlık harita da her koşulda denetlenir.
  const conflicts = shortcutMapConflicts(effective.shortcuts);
  const personalConflicts = personal ? shortcutMapConflicts(personal) : [];
  return { personal, effective, ignored, conflicts: conflicts.length ? conflicts : personalConflicts };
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
