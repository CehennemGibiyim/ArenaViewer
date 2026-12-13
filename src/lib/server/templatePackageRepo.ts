/**
 * r-template — şablon paketi deposu (PostgreSQL ayar anahtarı).
 *
 * Doğrulama tamamen `src/lib/templatePackages.ts` içinde (saf, testli). Burada
 * yalnız **saklama** yapılır:
 *
 *  - `template.packages[.<org>]` → `{ packages: [{ id, source, version, claimKind,
 *    claimBy, claimAt, claimVersion, importedAt, importedBy, rows }] }`
 *  - Şablon **satırları** ayrı kütüphaneye yazılmaz; paket olarak saklanır ki
 *    kaynak/sürüm/lisans izi satırlarla birlikte kalsın ve paket geri çekilebilsin.
 *  - Aynı `id` ile yeniden yükleme **üzerine yazar** (sürüm güncellemesi);
 *    `importedAt` yenilenir, önceki kayıt `replacedFrom` alanında saklanır
 *    (sessiz kayıp yok, kim daha eski diye sorulunca cevap var).
 *  - Okuma sırasında bozuk paket **atlanır ve sayılır** (sessizce silinmez ama
 *    kütüphaneye de girmez).
 *
 * Denetime yalnız **sayılar ve kaynak** yazılır: şablon metinleri denetim
 * kaydına kopyalanmaz (metin hacmi ve hasta bağlamı sızmasın).
 */
import { audit } from "./audit";
import { getSetting, setSetting } from "./settings";
import {
  normalizePackage,
  packageLicenseGate,
  type TemplatePackage,
} from "@/lib/templatePackages";
import type { LicenseClaim, LicenseKind } from "@/lib/codeLicense";

const BASE_KEY = "template.packages";
/** Bir kurumda tutulan paket sayısı üst sınırı (her paket ≤500 satır). */
export const MAX_PACKAGES = 50;

export function packagesSettingKey(org?: string | null): string {
  const o = String(org ?? "").trim();
  return o ? `${BASE_KEY}.${o}` : BASE_KEY;
}

/** Saklanan paket: doğrulanmış içerik + lisans izi + yükleme bilgisi. */
export interface StoredTemplatePackage extends TemplatePackage {
  claimKind: LicenseKind | null;
  claimBy: string | null;
  claimAt: string | null;
  claimVersion: number | null;
  importedAt: string;
  importedBy: string;
  /** Bu kayıt bir öncekinin yerine geçtiyse önceki sürümün yükleme zamanı. */
  replacedFrom?: string;
}

export interface LoadedPackages {
  packages: StoredTemplatePackage[];
  /** Okunamayan paket sayısı (sessizce yutulmaz, ekranda gösterilir). */
  dropped: number;
  summary: string;
}

const empty = (): LoadedPackages => ({ packages: [], dropped: 0, summary: "Kayıtlı şablon paketi yok." });

export function packagesSummary(packages: StoredTemplatePackage[]): string {
  if (packages.length === 0) return "Kayıtlı şablon paketi yok.";
  const rows = packages.reduce((s, p) => s + p.rows.length, 0);
  const sources = new Set(packages.map((p) => p.source)).size;
  return `${packages.length} paket · ${rows} şablon · ${sources} kaynak`;
}

function coerceStored(raw: unknown): StoredTemplatePackage | null {
  if (!raw || typeof raw !== "object") return null;
  const o = raw as Record<string, unknown>;
  const norm = normalizePackage({ id: o.id, source: o.source, version: o.version, rows: o.rows });
  if (!norm.ok) return null;
  const str = (v: unknown) => (typeof v === "string" ? v : null);
  const claimKind = o.claimKind;
  const kinds: LicenseKind[] = ["snomed-uyelik", "radlex-rsna", "her-ikisi", "lisans-gerekmez"];
  return {
    ...norm.value,
    claimKind: kinds.includes(claimKind as LicenseKind) ? (claimKind as LicenseKind) : null,
    claimBy: str(o.claimBy),
    claimAt: str(o.claimAt),
    claimVersion: typeof o.claimVersion === "number" ? o.claimVersion : null,
    importedAt: str(o.importedAt) ?? "",
    importedBy: str(o.importedBy) ?? "",
    ...(str(o.replacedFrom) ? { replacedFrom: str(o.replacedFrom) as string } : {}),
  };
}

export async function loadPackages(org?: string | null): Promise<LoadedPackages> {
  let raw = "";
  try {
    raw = await getSetting(packagesSettingKey(org));
  } catch {
    return empty();
  }
  if (!raw) return empty();
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { ...empty(), dropped: 1 };
  }
  const list = (parsed as { packages?: unknown[] } | null)?.packages;
  if (!Array.isArray(list)) return empty();
  const packages: StoredTemplatePackage[] = [];
  let dropped = 0;
  for (const item of list) {
    const s = coerceStored(item);
    if (s) packages.push(s);
    else dropped++;
  }
  return { packages, dropped, summary: packagesSummary(packages) };
}

export type ImportOutcome =
  | { ok: true; replaced: boolean; summary: string }
  | { ok: false; code: string; error: string; row?: number };

/**
 * Paketi doğrular, lisans kapısından geçirir ve **saklar**.
 *
 * `existingNames` çağıran tarafından kurumdaki şablon adlarından üretilir; paket
 * içindeki adlar bunlarla çakışıyorsa yükleme reddedilir (tohum/elle eklenen
 * şablonların üzerine sessizce yazılmaz).
 */
export async function importPackage(p: {
  raw: unknown;
  claim: LicenseClaim | null;
  actor: { id: number; username: string; org?: string | null };
  org?: string | null;
  existingNames?: Iterable<string>;
  now?: Date;
}): Promise<ImportOutcome> {
  const existing = await loadPackages(p.org);
  const norm = normalizePackage(p.raw, p.existingNames);
  if (!norm.ok) return { ok: false, code: norm.code, error: norm.error, ...(norm.row ? { row: norm.row } : {}) };
  const pkg = norm.value;
  const gate = packageLicenseGate(pkg.source, p.claim);
  if (!gate.ok) return { ok: false, code: gate.code, error: gate.error };

  // Kütüphane sınırı: aynı id zaten varsa yerine geçer, aksi hâlde yeni sayılır.
  const idx = existing.packages.findIndex((x) => x.id === pkg.id);
  if (idx < 0 && existing.packages.length >= MAX_PACKAGES) {
    return { ok: false, code: "paket-siniri", error: `Bir kurumda en çok ${MAX_PACKAGES} paket tutulur.` };
  }

  const nowIso = (p.now ?? new Date()).toISOString();
  const stored: StoredTemplatePackage = {
    ...pkg,
    claimKind: gate.claimed && p.claim ? p.claim.kind : null,
    claimBy: gate.claimed && p.claim ? p.claim.by : null,
    claimAt: gate.claimed && p.claim ? p.claim.at : null,
    claimVersion: gate.claimed && p.claim ? p.claim.version : null,
    importedAt: nowIso,
    importedBy: p.actor.username,
    ...(idx >= 0 ? { replacedFrom: existing.packages[idx].importedAt } : {}),
  };
  const next = [...existing.packages];
  if (idx >= 0) next[idx] = stored;
  else next.push(stored);

  const key = packagesSettingKey(p.org);
  try {
    await setSetting(key, JSON.stringify({ packages: next }));
  } catch {
    return { ok: false, code: "yazilamadi", error: "Paket yazılamadı (depo hatası)." };
  }

  await audit(p.actor, "template.package_import", "setting", key, {
    scope: (p.org ?? "") ? "kurum" : "genel",
    packageId: pkg.id,
    source: pkg.source,
    version: pkg.version,
    rows: pkg.rows.length,
    replaced: idx >= 0,
    licensed: gate.claimed,
    // Beyan türü denetime yazılır (kim/zaman zaten audit kaydında); metin yazılmaz.
    claimKind: stored.claimKind,
  });
  return { ok: true, replaced: idx >= 0, summary: packagesSummary(next) };
}

/** Paketi geri çeker (şablonlar kütüphaneden düşer; lisans izi denetimde kalır). */
export async function removePackage(p: {
  id: string;
  actor: { id: number; username: string; org?: string | null };
  org?: string | null;
}): Promise<{ ok: true } | { ok: false; code: string; error: string }> {
  const existing = await loadPackages(p.org);
  const next = existing.packages.filter((x) => x.id !== p.id);
  if (next.length === existing.packages.length) return { ok: false, code: "bulunamadi", error: "Paket bulunamadı." };
  const key = packagesSettingKey(p.org);
  try {
    await setSetting(key, JSON.stringify({ packages: next }));
  } catch {
    return { ok: false, code: "yazilamadi", error: "Silme yazılamadı (depo hatası)." };
  }
  await audit(p.actor, "template.package_remove", "setting", key, {
    scope: (p.org ?? "") ? "kurum" : "genel",
    packageId: p.id,
    remaining: next.length,
  });
  return { ok: true };
}
