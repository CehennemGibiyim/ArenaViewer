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
import {
  parseHistory, planRestore, pushVersion,
  type CatalogVersion,
} from "@/lib/catalogHistory";

const BASE_KEY = "template.indications";

export function indicationCatalogSettingKey(org?: string | null): string {
  const o = String(org ?? "").trim();
  return o ? `${BASE_KEY}.${o}` : BASE_KEY;
}

/**
 * Sürüm geçmişi anahtarı. Katalogla **aynı org kapsamı**; geçmiş ayrı anahtarda
 * durur ki katalog yazımı geçmişi ezmesin.
 */
export function indicationHistorySettingKey(org?: string | null): string {
  const o = String(org ?? "").trim();
  return o ? `${BASE_KEY}.history.${o}` : `${BASE_KEY}.history`;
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

/** Sürüm yığınını okur (bozuk kayıtlar atlanır ve sayılır). */
export async function loadHistory(org?: string | null): Promise<{ versions: CatalogVersion[]; dropped: number }> {
  let raw = "";
  try {
    raw = await getSetting(indicationHistorySettingKey(org));
  } catch {
    return { versions: [], dropped: 0 };
  }
  if (!raw) return { versions: [], dropped: 0 };
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { versions: [], dropped: 1 };
  }
  return parseHistory(parsed);
}

async function writeHistory(versions: CatalogVersion[], org?: string | null): Promise<boolean> {
  try {
    await setSetting(indicationHistorySettingKey(org), JSON.stringify(versions));
    return true;
  } catch {
    return false;
  }
}

/**
 * Yeni değeri yazar; **yazmadan önce** mevcut kataloğu sürüm yığınına iter.
 *
 * Sıra önemlidir: geçmiş yazılamazsa katalog da yazılmaz — aksi hâlde "geri
 * dönülebilir" denip geri dönülemeyen bir değişiklik oluşurdu (sessiz kayıp).
 * Aynı içerik art arda yazılırsa yığın büyümez (bkz. `pushVersion`).
 */
export async function saveCatalog(p: {
  entries: InstitutionIndication[];
  actor: { id: number; username: string; org?: string | null };
  org?: string | null;
  reason?: CatalogVersion["reason"];
}): Promise<boolean> {
  const key = indicationCatalogSettingKey(p.org);
  const before = await loadCatalog(p.org);
  const history = await loadHistory(p.org);
  const pushed = pushVersion(history.versions, before.entries, {
    at: new Date().toISOString(),
    by: p.actor.username || "—",
    reason: p.reason ?? "kaydet",
  });
  // Geçmiş **önce** yazılır: yazılamazsa katalog da değişmez. Aksi hâlde
  // "geri dönülebilir" denip geri dönülemeyen bir değişiklik oluşurdu.
  if (!(await writeHistory(pushed.versions, p.org))) return false;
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
    versions: pushed.versions.length,
  });
  return true;
}

export type RestoreResult =
  | { ok: true; entries: InstitutionIndication[]; summary: string; versions: number }
  | { ok: false; code: "sürüm-yok" | "aynı-içerik" | "yazılamadı"; error: string };

/**
 * Sürüm geçmişinden geri yükler.
 *
 * `planRestore` katalog **değişmeden** karar verir: aralık dışı indeks ve
 * "zaten bu içerik" durumu 400'e döner (sessiz no-op yok). Geri yükleme yeni bir
 * sürüm olarak yığına **yazılmaz** — mevcut hâl zaten yığında; yığın yalnız
 * `reason: "geri-yukle"` notuyla başına eklenir ki "ne zaman kim geri döndü"
 * görünsün.
 */
export async function restoreCatalogVersion(p: {
  index: number;
  actor: { id: number; username: string; org?: string | null };
  org?: string | null;
}): Promise<RestoreResult> {
  const current = await loadCatalog(p.org);
  const history = await loadHistory(p.org);
  const plan = planRestore(history.versions, current.entries, p.index);
  if (!plan.ok) {
    const same = /aynı/.test(plan.error);
    return { ok: false, code: same ? "aynı-içerik" : "sürüm-yok", error: plan.error };
  }
  const key = indicationCatalogSettingKey(p.org);
  const next = pushVersion(history.versions, current.entries, {
    at: new Date().toISOString(),
    by: p.actor.username || "—",
    reason: "geri-yukle",
  });
  if (!(await writeHistory(next.versions, p.org))) {
    return { ok: false, code: "yazılamadı", error: "Sürüm geçmişi yazılamadı; katalog değişmedi." };
  }
  try {
    await setSetting(key, JSON.stringify(plan.entries));
  } catch {
    return { ok: false, code: "yazılamadı", error: "Katalog yazılamadı." };
  }
  await audit(p.actor, "template.indications_restore", "setting", key, {
    scope: (p.org ?? "") ? "kurum" : "genel",
    entries: plan.entries.length,
    fromVersion: p.index,
    versions: next.versions.length,
  });
  return {
    ok: true,
    entries: plan.entries,
    summary: catalogSummary(plan.entries),
    versions: next.versions.length,
  };
}
