/**
 * Kuruma özel endikasyon kataloğu — PostgreSQL ayar deposu (r-template).
 *
 * Kural tamamen `src/lib/indicationCatalog.ts` içinde (saf, testli). Ayar
 * anahtarı `template.indications[.<org>]`; değer JSON dizi. Bozuk satırlar
 * okuma sırasında **atlanır** ve sayılır (sessizce silinmez ama skora da
 * girmez). Yazımda denetime yalnız **giriş sayısı ve modalite dağılımı**
 * yazılır — endikasyon metinleri kurum içi olabilir, denetim kaydına
 * kopyalanmaz.
 */
import { audit } from "./audit";
import { getSetting, setSetting } from "./settings";
import {
  catalogSummary,
  normalizeCatalog,
  type InstitutionIndication,
} from "@/lib/indicationCatalog";

const BASE_KEY = "template.indications";

export function indicationCatalogSettingKey(org?: string | null): string {
  const o = String(org ?? "").trim();
  return o ? `${BASE_KEY}.${o}` : BASE_KEY;
}

export interface LoadedCatalog {
  entries: InstitutionIndication[];
  dropped: number;
  duplicates: number;
  summary: string;
}

export async function loadCatalog(org?: string | null): Promise<LoadedCatalog> {
  let raw = "";
  try {
    raw = await getSetting(indicationCatalogSettingKey(org));
  } catch {
    return { entries: [], dropped: 0, duplicates: 0, summary: catalogSummary([]) };
  }
  if (!raw) return { entries: [], dropped: 0, duplicates: 0, summary: catalogSummary([]) };
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    // Bozuk JSON: boş katalog + 1 atlanan (uydurma girdi üretilmez).
    return { entries: [], dropped: 1, duplicates: 0, summary: catalogSummary([]) };
  }
  const norm = normalizeCatalog(parsed);
  return { ...norm, summary: catalogSummary(norm.entries) };
}

export async function saveCatalog(p: {
  entries: InstitutionIndication[];
  actor: { id: number; username: string; org?: string | null };
  org?: string | null;
}): Promise<boolean> {
  const key = indicationCatalogSettingKey(p.org);
  try {
    await setSetting(key, JSON.stringify(p.entries));
  } catch {
    return false;
  }
  const byModality: Record<string, number> = {};
  for (const e of p.entries) byModality[e.modality] = (byModality[e.modality] ?? 0) + 1;
  await audit(p.actor, "template.indications_save", "setting", key, {
    scope: (p.org ?? "") ? "kurum" : "genel",
    entries: p.entries.length,
    modalities: Object.keys(byModality).sort(),
  });
  return true;
}
