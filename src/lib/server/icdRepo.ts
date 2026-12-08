/**
 * Kurum kodlama veritabanı — PostgreSQL ayar deposu (d-icd).
 *
 * Kural tamamen `src/lib/icdCatalog.ts` içinde (saf, testli). Ayar anahtarı
 * `template.icd[.<org>]`; değer `{ entries: [...], rules: [...] }` JSON'u.
 * Bozuk satırlar okuma sırasında **atlanır ve sayılır** (sessizce silinmez ama
 * öneriye/puana da girmez). Yazımda denetime yalnız **sayılar ve modalite
 * dağılımı** yazılır — kod/etiket metinleri ve hasta bağlamı denetim kaydına
 * kopyalanmaz.
 */
import { audit } from "./audit";
import { getSetting, setSetting } from "./settings";
import {
  emptyIcdCatalog, icdCatalogSummary, normalizeIcdCatalog,
  type InstitutionIcdCatalog,
} from "@/lib/icdCatalog";

const BASE_KEY = "template.icd";

export function icdCatalogSettingKey(org?: string | null): string {
  const o = String(org ?? "").trim();
  return o ? `${BASE_KEY}.${o}` : BASE_KEY;
}

export interface LoadedIcdCatalog extends InstitutionIcdCatalog {
  dropped: number;
  duplicates: number;
  summary: string;
}

const empty = (): LoadedIcdCatalog => ({
  ...emptyIcdCatalog(),
  dropped: 0,
  duplicates: 0,
  summary: icdCatalogSummary(emptyIcdCatalog()),
});

export async function loadIcdCatalog(org?: string | null): Promise<LoadedIcdCatalog> {
  let raw = "";
  try {
    raw = await getSetting(icdCatalogSettingKey(org));
  } catch {
    return empty();
  }
  if (!raw) return empty();
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    // Bozuk JSON: boş katalog + 1 atlanan (uydurma kod/kural üretilmez).
    return { ...empty(), dropped: 1 };
  }
  const norm = normalizeIcdCatalog(parsed);
  const catalog: InstitutionIcdCatalog = { entries: norm.entries, rules: norm.rules };
  return {
    ...catalog,
    dropped: norm.dropped,
    duplicates: norm.duplicates,
    summary: icdCatalogSummary(catalog),
  };
}

export async function saveIcdCatalog(p: {
  catalog: InstitutionIcdCatalog;
  actor: { id: number; username: string; org?: string | null };
  org?: string | null;
}): Promise<boolean> {
  const key = icdCatalogSettingKey(p.org);
  try {
    await setSetting(key, JSON.stringify({ entries: p.catalog.entries, rules: p.catalog.rules }));
  } catch {
    return false;
  }
  const byModality: Record<string, number> = {};
  for (const r of p.catalog.rules) byModality[r.modality] = (byModality[r.modality] ?? 0) + 1;
  await audit(p.actor, "template.icd_save", "setting", key, {
    scope: (p.org ?? "") ? "kurum" : "genel",
    entries: p.catalog.entries.length,
    rules: p.catalog.rules.length,
    modalities: Object.keys(byModality).sort(),
  });
  return true;
}
