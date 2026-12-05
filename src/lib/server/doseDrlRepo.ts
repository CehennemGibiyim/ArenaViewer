import { audit } from "./audit";
import { getSetting, setSetting } from "./settings";
import {
  DRL_SETTING_KEY,
  drlChanges,
  drlSettingKey,
  parseDrlSetting,
  serializeDrlSet,
  type DrlSet,
} from "@/lib/doseDrl";
import type { DrlEntry } from "@/lib/dose";

export type DrlScope = "kurum" | "genel" | "yok";
export interface LoadedDrl extends DrlSet {
  scope: DrlScope;
  updatedAt?: string;
  updatedBy?: string;
}

/**
 * Kurumun DRL setini okur.
 *
 * Sıra: **kurum anahtarı** → genel anahtar (`dose.drl`) → yok. Böylece çok
 * kurumlu kurulumda her kurum kendi setini tutar; tek kurumlu kurulumda eski
 * (genel) kayıt aynen çalışmaya devam eder ve panel bunu «genel» diye işaretler.
 *
 * Bozuk JSON sessizce «yok» sayılmaz: `yok` döner ve panel örnek değerlere
 * düşerken kaynağı yazar (kullanıcı kaydettiği değeri görmezse nedeni bellidir).
 */
export async function loadDrl(org?: string | null): Promise<LoadedDrl> {
  const key = drlSettingKey(org);
  const own = parseDrlSetting(await getSetting(key));
  if (own) return { ...own, entries: own.entries, scope: key === DRL_SETTING_KEY ? "genel" : "kurum" };
  if (key !== DRL_SETTING_KEY) {
    const global = parseDrlSetting(await getSetting(DRL_SETTING_KEY));
    if (global) return { ...global, scope: "genel" };
  }
  return { entries: [], scope: "yok" };
}

/**
 * DRL setini yazar ve denetime **yalnız sayısal** değişiklikleri yazar.
 *
 * Kayıt anahtarı kurum kapsamlıdır (`dose.drl.<org>`); hasta verisi yoktur,
 * bu yüzden denetimde bölge + eski/yeni değer tutulabilir (kalite denetimi
 * için gerekli: "eşiği kim ne zaman değiştirdi").
 */
export async function saveDrl(p: {
  entries: DrlEntry[];
  actor: { id: number; username: string; org?: string };
  org?: string | null;
}): Promise<LoadedDrl> {
  const org = p.org ?? p.actor.org ?? "";
  const prev = await loadDrl(org);
  const updatedAt = new Date().toISOString();
  const updatedBy = p.actor.username;
  await setSetting(drlSettingKey(org), serializeDrlSet({ entries: p.entries, updatedAt, updatedBy }));

  const changes = drlChanges(prev.scope === "yok" ? null : prev, p.entries);
  await audit(p.actor, "dose.drl_save", "setting", 0, {
    org: org || "",
    scope: drlSettingKey(org) === DRL_SETTING_KEY ? "genel" : "kurum",
    regions: p.entries.map((e) => e.region),
    changes: changes.slice(0, 24),
    changeCount: changes.length,
  });
  return { entries: p.entries, updatedAt, updatedBy, scope: drlSettingKey(org) === DRL_SETTING_KEY ? "genel" : "kurum" };
}

/** Panelin kaydetme yetkisi: DRL kalite referansıdır (radyolog/yönetici). */
export const DRL_EDIT_ROLES = ["yonetici", "radyolog"] as const;
