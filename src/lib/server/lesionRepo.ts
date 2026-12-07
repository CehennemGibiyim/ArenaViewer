/**
 * Nodül/lezyon kayıt defteri — PostgreSQL deposu (a-track).
 *
 * - Kurallar `src/lib/lesionRegistry.ts` içinde (saf, testli). Bu dosya yalnız
 *   SQL ve kurum kapsamı uygular.
 * - Kapsam **her zaman** oturumdan gelir (`scopeForUser`); kurum dışı satır ne
 *   listelenir ne güncellenir (çağıran 404/403 üretir).
 * - Eşzamanlı düzenleme `updatedAt` ile korunur: istemcinin gördüğü sürüm
 *   sunucudaki sürümden eskiyse **çakışma** döner, yazım yapılmaz.
 * - Silme **kalıcıdır**; denetim kaydı çağıran uçta yazılır (burada hasta
 *   anahtarı denetime sızmaz).
 */
import { and, asc, eq, sql, type SQL } from "drizzle-orm";
import { db } from "@/db";
import { lesionRegistry } from "@/db/schema";
import { canRunDdl } from "./schemaDdl";
import { dbDownRecently } from "./dbGuard";
import type { TenantScope } from "@/lib/tenant";
import type { LesionRecord } from "@/lib/lesionRegistry";

export interface LesionRow extends Omit<LesionRecord, "updatedAt"> {
  createdByName: string;
  updatedByName: string;
  createdAt: string;
  updatedAt: string;
}

let schemaState: boolean | null = null;

export async function ensureLesionSchema(): Promise<boolean> {
  if (schemaState === true) return true;
  if (dbDownRecently()) return false;
  try {
    const probe = await db.execute(sql`select to_regclass('public.lesion_registry') is not null as ok`);
    const row = ((probe as unknown as { rows?: { ok?: boolean }[] }).rows ?? [])[0] ?? {};
    if (row.ok === true) { schemaState = true; return true; }
  } catch {
    return false;
  }
  if (!(await canRunDdl())) return false;
  try {
    await db.execute(sql.raw(`
      CREATE TABLE IF NOT EXISTS lesion_registry (
        id serial PRIMARY KEY,
        patient_key text NOT NULL,
        client_id text NOT NULL,
        label text NOT NULL,
        location text NOT NULL DEFAULT '',
        kind text NOT NULL DEFAULT 'solid',
        points jsonb NOT NULL DEFAULT '[]'::jsonb,
        org text NOT NULL DEFAULT '',
        created_by integer REFERENCES users(id) ON DELETE SET NULL,
        created_by_name text NOT NULL DEFAULT '',
        updated_by integer REFERENCES users(id) ON DELETE SET NULL,
        updated_by_name text NOT NULL DEFAULT '',
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now()
      )`));
    await db.execute(sql.raw(
      `CREATE UNIQUE INDEX IF NOT EXISTS lesion_registry_org_patient_client_uq ON lesion_registry (org, patient_key, client_id)`,
    ));
    await db.execute(sql.raw(
      `CREATE INDEX IF NOT EXISTS lesion_registry_org_patient_idx ON lesion_registry (org, patient_key)`,
    ));
    schemaState = true;
    return true;
  } catch {
    return false;
  }
}

/** Kapsam → SQL koşulu. `undefined` = koşul yok (izolasyon kapalı). */
export function lesionOrgCondition(scope: TenantScope): SQL | undefined {
  if (scope.mode === "tum") return undefined;
  if (scope.mode === "yok") return sql`false`;
  return scope.includeUnassigned
    ? sql`(${lesionRegistry.org} = ${scope.org} or ${lesionRegistry.org} = '')`
    : eq(lesionRegistry.org, scope.org);
}

/** Yazılacak satırın kurumu: izolasyon açıksa etkin kurum, kapalıysa boş. */
export function writeOrg(scope: TenantScope): string {
  return scope.mode === "org" ? scope.org : "";
}

type Row = typeof lesionRegistry.$inferSelect;

export const mapLesion = (r: Row): LesionRow => ({
  clientId: r.clientId,
  label: r.label,
  location: r.location,
  kind: r.kind as LesionRecord["kind"],
  points: Array.isArray(r.points) ? r.points : [],
  createdByName: r.createdByName,
  updatedByName: r.updatedByName,
  createdAt: r.createdAt.toISOString(),
  updatedAt: r.updatedAt.toISOString(),
});

export async function listLesions(patientKey: string, scope: TenantScope): Promise<LesionRow[]> {
  if (!(await ensureLesionSchema())) return [];
  const cond = lesionOrgCondition(scope);
  const rows = await db
    .select()
    .from(lesionRegistry)
    .where(cond ? and(eq(lesionRegistry.patientKey, patientKey), cond) : eq(lesionRegistry.patientKey, patientKey))
    .orderBy(asc(lesionRegistry.label), asc(lesionRegistry.id))
    .limit(500);
  return rows.map(mapLesion);
}

export interface WriteActor {
  id: number | null;
  name: string;
}

export type UpsertResult =
  | { ok: true; lesion: LesionRow; created: boolean }
  | { ok: false; conflict: true; lesion: LesionRow }
  | { ok: false; conflict: false; reason: string };

/**
 * Lezyon ekler/günceller. `incoming.updatedAt` doluysa **beklenen sürüm** sayılır:
 * sunucudaki sürüm daha yeniyse yazım reddedilir (409). `updatedAt` boşsa yalnız
 * yoksa oluşturur — varolan satırı sessizce ezmez.
 */
export async function upsertLesion(
  patientKey: string,
  incoming: LesionRecord,
  scope: TenantScope,
  actor: WriteActor,
  source: "create" | "import" = "create",
): Promise<UpsertResult> {
  if (!(await ensureLesionSchema())) return { ok: false, conflict: false, reason: "şema hazır değil" };
  const org = writeOrg(scope);
  const existingRows = await db
    .select()
    .from(lesionRegistry)
    .where(and(eq(lesionRegistry.org, org), eq(lesionRegistry.patientKey, patientKey), eq(lesionRegistry.clientId, incoming.clientId)))
    .limit(1);
  const existing = existingRows[0];
  if (existing) {
    const current = mapLesion(existing);
    const incomingTime = incoming.updatedAt ? new Date(incoming.updatedAt).getTime() : NaN;
    if (incoming.updatedAt && Number.isFinite(incomingTime) && incomingTime < existing.updatedAt.getTime()) {
      return { ok: false, conflict: true, lesion: current };
    }
    const [row] = await db
      .update(lesionRegistry)
      .set({
        label: incoming.label,
        location: incoming.location,
        kind: incoming.kind,
        points: incoming.points,
        updatedBy: actor.id,
        updatedByName: actor.name,
        updatedAt: new Date(),
      })
      .where(eq(lesionRegistry.id, existing.id))
      .returning();
    return { ok: true, lesion: mapLesion(row), created: false };
  }
  const [row] = await db
    .insert(lesionRegistry)
    .values({
      patientKey,
      clientId: incoming.clientId,
      label: incoming.label,
      location: incoming.location,
      kind: incoming.kind,
      points: incoming.points,
      org,
      createdBy: actor.id,
      createdByName: source === "import" ? (actor.name ? `${actor.name} (içe aktarma)` : "içe aktarma") : actor.name,
      updatedBy: actor.id,
      updatedByName: actor.name,
    })
    .returning();
  return { ok: true, lesion: mapLesion(row), created: true };
}

export async function deleteLesion(
  patientKey: string,
  clientId: string,
  expectedUpdatedAt: string | undefined,
  scope: TenantScope,
): Promise<{ deleted: boolean; conflict?: LesionRow }> {
  if (!(await ensureLesionSchema())) return { deleted: false };
  const org = writeOrg(scope);
  const rows = await db
    .select()
    .from(lesionRegistry)
    .where(and(eq(lesionRegistry.org, org), eq(lesionRegistry.patientKey, patientKey), eq(lesionRegistry.clientId, clientId)))
    .limit(1);
  const existing = rows[0];
  if (!existing) return { deleted: false };
  if (expectedUpdatedAt) {
    const t = new Date(expectedUpdatedAt).getTime();
    if (Number.isFinite(t) && t < existing.updatedAt.getTime()) return { deleted: false, conflict: mapLesion(existing) };
  }
  await db.delete(lesionRegistry).where(eq(lesionRegistry.id, existing.id));
  return { deleted: true };
}
