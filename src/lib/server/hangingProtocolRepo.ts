/**
 * Özel asma protokollerinin sunucu saklaması (v-hanging kalanı).
 *
 * Depo: `app_settings` KV (sonuç çekimi zamanlamasıyla aynı desen; yeni tablo yok).
 * Anahtarlar:
 *  - `hanging.user.<userId>` — kullanıcının kendi protokolleri (JSON dizi)
 *  - `hanging.shared.<org>`  — kurumla paylaşılanlar (sahip bilgili JSON dizi)
 * Liste bütün olarak yazılır (son yazan kazanır) — tercih niteliğinde veridir.
 * Doğrulama/kısıtlar saf çekirdekte (`hangingProtocols.ts`); burada yalnız KV okunur/yazılır.
 * Bozuk saklı veri sessizce boş listeye düşer (uydurma kural üretilmez).
 */
import { getSetting, setSetting } from "./settings";
import { cleanOrgLabel } from "@/lib/resultPullSchedule";
import { parseSharedList, sanitizeMineForSave } from "@/lib/hangingProtocols";
import type { HangingProtocolRule, HangingProtocolShare } from "@/lib/types";

export function hangingUserKey(userId: number): string {
  return `hanging.user.${userId}`;
}

/** Etkin kurum yoksa (boş/geçersiz kod) null — paylaşım kurumsuz yapılamaz. */
export function hangingSharedKey(org: string): string | null {
  const o = cleanOrgLabel(org);
  return o ? `hanging.shared.${o}` : null;
}

function parseJsonArray(raw: string): unknown {
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

export async function loadMine(userId: number): Promise<HangingProtocolRule[]> {
  return sanitizeMineForSave(parseJsonArray(await getSetting(hangingUserKey(userId), ""))) ?? [];
}

export async function saveMine(userId: number, protocols: HangingProtocolRule[]): Promise<void> {
  await setSetting(hangingUserKey(userId), JSON.stringify(protocols));
}

export async function loadShared(org: string): Promise<HangingProtocolShare[]> {
  const key = hangingSharedKey(org);
  if (!key) return [];
  return parseSharedList(parseJsonArray(await getSetting(key, ""))).shares;
}

export async function saveShared(org: string, list: HangingProtocolShare[]): Promise<boolean> {
  const key = hangingSharedKey(org);
  if (!key) return false;
  await setSetting(key, JSON.stringify(list));
  return true;
}
