/**
 * Hasta kimlik eşleştirmesi deposu (r-dose).
 *
 * `dose_records` / `dose_drl_history` ile aynı desen: tablo çalışma anında
 * **yalnız DDL yetkisi varsa** hazırlanır; üretimde (RLS, tablo sahibi olmayan
 * rol) tablo migration ile gelir. Tablo yoksa özellik "çalışıyor" görünmez:
 * `listPatientAliases` boş liste + `available:false`, uç 503 döner.
 *
 * Gizlilik: hasta numarası kimlik verisidir. Denetime **numara yazılmaz**;
 * yalnız kurum, eylem ve gerekçe uzunluğu yazılır.
 */
import { and, asc, eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { patientAliases } from "@/db/schema";
import { audit } from "./audit";
import { canRunDdl } from "./schemaDdl";
import { dbDownRecently } from "./dbGuard";
import {
  parseAliasInput,
  validateAliasChange,
  type PatientAlias,
} from "@/lib/patientIdentity";

export type { PatientAlias };

let schemaState: boolean | null = null;

export async function ensurePatientAliasSchema(): Promise<boolean> {
  if (schemaState === true) return true;
  if (dbDownRecently()) return false;
  try {
    const probe = await db.execute(sql`select to_regclass('public.patient_aliases') is not null as ok`);
    const row = ((probe as unknown as { rows?: { ok?: boolean }[] }).rows ?? [])[0] ?? {};
    if (row.ok === true) {
      schemaState = true;
      return true;
    }
  } catch {
    return false;
  }
  if (!(await canRunDdl())) return false;
  try {
    await db.execute(sql.raw(`
      CREATE TABLE IF NOT EXISTS patient_aliases (
        id serial PRIMARY KEY,
        org text NOT NULL DEFAULT '',
        alias text NOT NULL,
        canonical text NOT NULL,
        reason text NOT NULL DEFAULT '',
        created_by integer,
        created_by_name text NOT NULL DEFAULT '',
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now()
      )`));
    await db.execute(sql.raw(`CREATE UNIQUE INDEX IF NOT EXISTS patient_aliases_org_alias_uq ON patient_aliases (org, alias)`));
    await db.execute(sql.raw(`CREATE INDEX IF NOT EXISTS patient_aliases_org_canonical_idx ON patient_aliases (org, canonical)`));
    schemaState = true;
    return true;
  } catch {
    return false;
  }
}

function orgOf(v: string | null | undefined): string {
  return (v ?? "").trim();
}

/** Kurumun eşleştirmeleri (en eski önce). Tablo yoksa `null` döner. */
export async function listPatientAliases(org: string | null | undefined): Promise<PatientAlias[] | null> {
  if (!(await ensurePatientAliasSchema())) return null;
  const rows = await db
    .select()
    .from(patientAliases)
    .where(eq(patientAliases.org, orgOf(org)))
    .orderBy(asc(patientAliases.id))
    .limit(500);
  return rows.map((r) => ({
    alias: r.alias,
    canonical: r.canonical,
    reason: r.reason,
    createdByName: r.createdByName,
    createdAt: r.createdAt instanceof Date ? r.createdAt.toISOString() : String(r.createdAt ?? ""),
  }));
}

export type SaveAliasResult =
  | { ok: true; created: boolean; aliases: PatientAlias[] }
  | { ok: false; status: 400 | 409 | 503; code: string; error: string };

/**
 * Eşleştirmeyi ekler/günceller.
 *
 * - Aynı alias farklı bir hedefe yönlendirilirse **güncelleme**dir; gerekçe
 *   yine zorunludur ve denetime değişim olarak yazılır.
 * - Döngü 409 ile reddedilir (sessizce düzeltilmez).
 */
export async function savePatientAlias(p: {
  input: unknown;
  actor: { id: number; username: string; org?: string };
  org?: string | null;
}): Promise<SaveAliasResult> {
  const parsed = parseAliasInput(p.input);
  if (!parsed.ok) return { ok: false, status: 400, code: "gecersiz", error: parsed.error };
  const org = orgOf(p.org ?? p.actor.org);
  const existing = await listPatientAliases(org);
  if (existing === null) {
    return { ok: false, status: 503, code: "depo-yok", error: "Eşleştirme deposu hazır değil (migration gerekli)" };
  }
  const check = validateAliasChange(existing, { alias: parsed.alias, canonical: parsed.canonical });
  if (!check.ok) return { ok: false, status: 409, code: check.code, error: check.error };

  const prev = existing.find((a) => a.alias === parsed.alias);
  const now = new Date();
  await db
    .insert(patientAliases)
    .values({
      org,
      alias: parsed.alias,
      canonical: parsed.canonical,
      reason: parsed.reason,
      createdBy: p.actor.id,
      createdByName: p.actor.username,
      createdAt: now,
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: [patientAliases.org, patientAliases.alias],
      set: {
        canonical: parsed.canonical,
        reason: parsed.reason,
        createdBy: p.actor.id,
        createdByName: p.actor.username,
        updatedAt: now,
      },
    });

  // Denetimde numara yok: entity kimliği boş, yalnız kurum/eylem/gerekçe uzunluğu.
  await audit(p.actor, "dose.patient_alias_save", "patient_alias", "", {
    org,
    created: !prev,
    reasonChars: parsed.reason.length,
    // Numara yazılmaz: hasta kimliği denetime sızmaz.
    retargeted: Boolean(prev && prev.canonical !== parsed.canonical),
  }).catch(() => {});

  const aliases = (await listPatientAliases(org)) ?? [];
  return { ok: true, created: !prev, aliases };
}

/** Eşleştirmeyi kaldırır (toplamlar yeniden ayrışır). */
export async function removePatientAlias(p: {
  alias: string;
  actor: { id: number; username: string; org?: string };
  org?: string | null;
}): Promise<{ ok: boolean; status: 200 | 400 | 404 | 503; aliases: PatientAlias[] }> {
  const alias = p.alias.trim();
  if (!alias) return { ok: false, status: 400, aliases: [] };
  const org = orgOf(p.org ?? p.actor.org);
  const existing = await listPatientAliases(org);
  if (existing === null) return { ok: false, status: 503, aliases: [] };
  if (!existing.some((a) => a.alias === alias)) return { ok: false, status: 404, aliases: existing };
  await db.delete(patientAliases).where(and(eq(patientAliases.org, org), eq(patientAliases.alias, alias)));
  await audit(p.actor, "dose.patient_alias_remove", "patient_alias", "", { org }).catch(() => {});
  return { ok: true, status: 200, aliases: (await listPatientAliases(org)) ?? [] };
}
