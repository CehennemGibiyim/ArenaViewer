/**
 * Dikte kurum sözlüğü — PostgreSQL ayar deposu (r-dictate).
 *
 * Kural `src/lib/dictateDictionary.ts` içinde (saf, testli). Ayar anahtarı
 * `dictate.dict[.<org>]`; değer JSON dizi. Yazımda yalnız **giriş sayısı**
 * denetime yazılır (girdi metinleri kimlik taşıyabilir, denetim kaydına
 * kopyalanmaz). Bozuk satırlar okuma sırasında **atlanır** ve sayılır.
 */
import { audit } from "./audit";
import { getSetting, setSetting } from "./settings";
import {
  applyDictionary,
  normalizeDictionary,
  type DictEntry,
} from "@/lib/dictateDictionary";

const BASE_KEY = "dictate.dict";

export function dictateDictSettingKey(org?: string | null): string {
  const o = String(org ?? "").trim();
  return o ? `${BASE_KEY}.${o}` : BASE_KEY;
}

export interface LoadedDictionary {
  entries: DictEntry[];
  skipped: number;
}

export async function loadDictionary(org?: string | null): Promise<LoadedDictionary> {
  let raw = "";
  try {
    raw = await getSetting(dictateDictSettingKey(org));
  } catch {
    return { entries: [], skipped: 0 };
  }
  if (!raw) return { entries: [], skipped: 0 };
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { entries: [], skipped: 1 };
  }
  const norm = normalizeDictionary(parsed);
  if (!norm.ok) return { entries: [], skipped: Array.isArray(parsed) ? parsed.length : 1 };
  return { entries: norm.value, skipped: 0 };
}

export async function saveDictionary(p: {
  entries: DictEntry[];
  actor: { id: number; username: string; org?: string | null };
  org?: string | null;
}): Promise<boolean> {
  try {
    await setSetting(dictateDictSettingKey(p.org), JSON.stringify(p.entries));
  } catch {
    return false;
  }
  await audit(p.actor, "dictate.dict_save", "setting", dictateDictSettingKey(p.org), {
    scope: (p.org ?? "") ? "kurum" : "genel",
    entries: p.entries.length,
  });
  return true;
}

/** Sunucu tarafı normalize akışı: metne kurum sözlüğünü uygular. */
export function applyOrgDictionary(text: string, loaded: LoadedDictionary): { text: string; entries: number } {
  return { text: applyDictionary(text, loaded.entries), entries: loaded.entries.length };
}
