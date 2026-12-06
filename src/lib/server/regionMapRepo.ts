/**
 * Kurum bölge eşlemesi deposu (`dose.regionMap`).
 *
 * Desen `doseDrlRepo` ile aynı: kurum anahtarı → genel anahtar → yok.
 * Kurallar (doğrulama/sıra) `src/lib/regionMap.ts`; burası yalnız saklar.
 */
import { audit } from "./audit";
import { getSetting, setSetting } from "./settings";
import {
  REGION_MAP_SETTING_KEY,
  parseRegionMapSetting,
  regionMapSettingKey,
  serializeRegionMap,
  type RegionMapEntry,
  type RegionMapSet,
} from "@/lib/regionMap";

export const REGION_MAP_EDIT_ROLES = ["yonetici", "radyolog"] as const;

export type RegionMapScope = "kurum" | "genel" | "yok";
export interface LoadedRegionMap extends RegionMapSet {
  scope: RegionMapScope;
}

/**
 * Kurumun eşlemelerini okur.
 *
 * Bozuk JSON **sessizce «yok» sayılmaz**: `yok` döner ve kalite panosu bunu
 * «kurum eşlemesi tanımlı değil» diye yazar — kullanıcı kaydının neden yok
 * sayıldığını görsün diye ayrıca `broken` bayrağı taşınır.
 */
export async function loadRegionMap(org?: string | null): Promise<LoadedRegionMap & { broken?: "kurum" | "genel" }> {
  const key = regionMapSettingKey(org);
  const ownRaw = await getSetting(key);
  const own = parseRegionMapSetting(ownRaw);
  if (own) return { ...own, scope: key === REGION_MAP_SETTING_KEY ? "genel" : "kurum" };
  const broken = (ownRaw ?? "").trim() ? (key === REGION_MAP_SETTING_KEY ? "genel" : "kurum") : undefined;
  if (key !== REGION_MAP_SETTING_KEY) {
    const globalRaw = await getSetting(REGION_MAP_SETTING_KEY);
    const global = parseRegionMapSetting(globalRaw);
    if (global) return { ...global, scope: "genel" };
    return { entries: [], scope: "yok", broken: broken ?? ((globalRaw ?? "").trim() ? "genel" : undefined) };
  }
  return { entries: [], scope: broken ? "yok" : "yok", broken };
}

/** Eşlemeyi kaydeder; denetime **yalnız metin/bölge değişiklikleri** yazılır. */
export async function saveRegionMap(p: {
  entries: RegionMapEntry[];
  previous: RegionMapEntry[];
  actor: { id: number; username: string };
  org?: string | null;
}): Promise<{ entries: RegionMapEntry[]; updatedAt: string; updatedBy: string } | null> {
  const key = regionMapSettingKey(p.org);
  const now = new Date().toISOString();
  const prev = new Set(p.previous.map((e) => `${e.match}→${e.region}`));
  const next = new Set(p.entries.map((e) => `${e.match}→${e.region}`));
  const added = [...next].filter((x) => !prev.has(x));
  const removed = [...prev].filter((x) => !next.has(x));
  if (!added.length && !removed.length) {
    return { entries: p.entries, updatedAt: now, updatedBy: p.actor.username };
  }
  try {
    await setSetting(key, serializeRegionMap({ entries: p.entries, updatedAt: now, updatedBy: p.actor.username }));
  } catch {
    return null;
  }
  await audit(p.actor, "dose.region_map_save", "setting", undefined, {
    scope: key === REGION_MAP_SETTING_KEY ? "genel" : "kurum",
    added, removed,
  });
  return { entries: p.entries, updatedAt: now, updatedBy: p.actor.username };
}
