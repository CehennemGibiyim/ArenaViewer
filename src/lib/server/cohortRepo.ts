/**
 * Kohort deposu ve sorgusu (h-cohort).
 *
 * - Tanım kuralları `src/lib/cohort.ts` içinde (saf, testli).
 * - Sorgu **her zaman** kullanıcının kurum kapsamıyla sınırlanır (`studyOrgCondition`).
 * - Dışa aktarım satırları hasta adı/numarası içermez; UID PACS'te yeniden
 *   kimliklendirilebilir olduğu için dışa aktarım yetki + denetim altındadır.
 * - Sonuç en çok `COHORT_MAX_ROWS` satır taşır; sınır aşılırsa `truncated=true`
 *   (sessiz kırpma yok, yanıt başlığında da bildirilir).
 */
import { and, desc, eq, inArray, lte, gte, sql, type SQL } from "drizzle-orm";
import { db } from "@/db";
import { cohorts, studies } from "@/db/schema";
import { canRunDdl } from "./schemaDdl";
import { dbDownRecently } from "./dbGuard";
import { COHORT_MAX_ROWS, toManifestRow, type CohortDefinition, type CohortManifestRow } from "@/lib/cohort";
import { studyOrgCondition } from "./tenantRepo";
import type { TenantScope } from "@/lib/tenant";

let schemaState: boolean | null = null;

export async function ensureCohortSchema(): Promise<boolean> {
  if (schemaState === true) return true;
  if (dbDownRecently()) return false;
  try {
    const probe = await db.execute(sql`select to_regclass('public.cohorts') is not null as ok`);
    const row = ((probe as unknown as { rows?: { ok?: boolean }[] }).rows ?? [])[0] ?? {};
    if (row.ok === true) { schemaState = true; return true; }
  } catch {
    return false;
  }
  if (!(await canRunDdl())) return false;
  try {
    await db.execute(sql.raw(`
      CREATE TABLE IF NOT EXISTS cohorts (
        id serial PRIMARY KEY,
        name text NOT NULL,
        definition jsonb NOT NULL,
        created_by integer REFERENCES users(id) ON DELETE SET NULL,
        created_by_name text NOT NULL DEFAULT '',
        org text NOT NULL DEFAULT '',
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now()
      )`));
    await db.execute(sql.raw(`CREATE UNIQUE INDEX IF NOT EXISTS cohorts_org_name_uq ON cohorts (org, name)`));
    await db.execute(sql.raw(`CREATE INDEX IF NOT EXISTS cohorts_org_idx ON cohorts (org)`));
    schemaState = true;
    return true;
  } catch {
    return false;
  }
}

export interface SavedCohort {
  id: number;
  name: string;
  definition: CohortDefinition;
  createdBy: number | null;
  createdByName: string;
  createdAt: string;
}

type Row = typeof cohorts.$inferSelect;
const mapCohort = (r: Row): SavedCohort => ({
  id: r.id,
  name: r.name,
  definition: r.definition,
  createdBy: r.createdBy,
  createdByName: r.createdByName,
  createdAt: r.createdAt.toISOString(),
});

const cohortOrgCondition = (scope: TenantScope): SQL | undefined => {
  if (scope.mode === "tum") return undefined;
  if (scope.mode === "yok") return sql`false`;
  return eq(cohorts.org, scope.org);
};

export async function listCohorts(scope: TenantScope): Promise<SavedCohort[] | null> {
  if (!(await ensureCohortSchema())) return null;
  const cond = cohortOrgCondition(scope);
  const q = db.select().from(cohorts);
  const rows = await (cond ? q.where(cond) : q).orderBy(desc(cohorts.createdAt), desc(cohorts.id)).limit(200);
  return rows.map(mapCohort);
}

export async function getCohort(id: number, scope: TenantScope): Promise<SavedCohort | null> {
  if (!(await ensureCohortSchema())) return null;
  const cond = cohortOrgCondition(scope);
  const where = cond ? and(eq(cohorts.id, id), cond) : eq(cohorts.id, id);
  const rows = await db.select().from(cohorts).where(where).limit(1);
  return rows[0] ? mapCohort(rows[0]) : null;
}

export async function createCohort(p: {
  name: string; definition: CohortDefinition; userId: number | null; userName: string; org: string;
}): Promise<SavedCohort | null> {
  if (!(await ensureCohortSchema())) return null;
  try {
    const rows = await db.insert(cohorts).values({
      name: p.name,
      definition: p.definition,
      createdBy: p.userId,
      createdByName: p.userName.slice(0, 120),
      org: p.org,
    }).returning();
    return rows[0] ? mapCohort(rows[0]) : null;
  } catch {
    // Aynı kurumda aynı ad (unique) → null; çağıran 409 verir.
    return null;
  }
}

export async function deleteCohort(id: number, scope: TenantScope): Promise<boolean> {
  if (!(await ensureCohortSchema())) return false;
  const cond = cohortOrgCondition(scope);
  const where = cond ? and(eq(cohorts.id, id), cond) : eq(cohorts.id, id);
  const rows = await db.delete(cohorts).where(where).returning({ id: cohorts.id });
  return rows.length > 0;
}

export interface CohortQueryResult {
  rows: CohortManifestRow[];
  count: number;
  truncated: boolean;
}

/**
 * Kohort sorgusu. `reportStatus` için **en son rapor** (id sırası) esas alınır;
 * "yok" hiç raporu olmayan çalışmaları verir.
 */
export async function queryCohort(def: CohortDefinition, scope: TenantScope): Promise<CohortQueryResult> {
  if (scope.mode === "yok") return { rows: [], count: 0, truncated: false };
  const conds: SQL[] = [];
  const org = studyOrgCondition(scope);
  if (org) conds.push(org);
  if (def.modalities.length) conds.push(inArray(studies.modality, def.modalities));
  if (def.bodyPart) {
    // Türkçe büyük/küçük harf katlaması SQL'de tam değildir; kullanıcı araması
    // için yeterli, kimlik eşleştirme için kullanılmaz.
    conds.push(sql`lower(${studies.bodyPart}) like ${`%${def.bodyPart.toLocaleLowerCase("tr-TR")}%`}`);
  }
  if (def.from) conds.push(gte(studies.studyDate, def.from));
  if (def.to) conds.push(lte(studies.studyDate, def.to));
  if (def.workStatus) conds.push(eq(studies.workStatus, def.workStatus));
  if (def.triageMin > 0) conds.push(gte(studies.triageScore, def.triageMin));
  if (def.minSlices > 0) conds.push(gte(studies.sliceCount, def.minSlices));
  if (def.reportStatus === "yok") {
    conds.push(sql`not exists (select 1 from reports r where r.study_id = ${studies.id})`);
  } else if (def.reportStatus) {
    conds.push(sql`(select r.status from reports r where r.study_id = ${studies.id} order by r.id desc limit 1) = ${def.reportStatus}`);
  }

  const base = db
    .select({
      studyUid: studies.studyUid,
      modality: studies.modality,
      bodyPart: studies.bodyPart,
      studyDate: studies.studyDate,
      sliceCount: studies.sliceCount,
      workStatus: studies.workStatus,
      triageScore: studies.triageScore,
      reportStatus: sql<string>`coalesce((select r.status from reports r where r.study_id = ${studies.id} order by r.id desc limit 1), '')`,
    })
    .from(studies);
  const q = conds.length ? base.where(and(...conds)) : base;
  const rows = await q.orderBy(desc(studies.studyDate), desc(studies.id)).limit(COHORT_MAX_ROWS + 1);
  const truncated = rows.length > COHORT_MAX_ROWS;
  const kept = truncated ? rows.slice(0, COHORT_MAX_ROWS) : rows;
  return { rows: kept.map(toManifestRow), count: kept.length, truncated };
}

