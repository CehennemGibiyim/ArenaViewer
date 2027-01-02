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
import { randomBytes, createHash } from "node:crypto";
import { and, desc, eq, inArray, lte, gte, sql, type SQL } from "drizzle-orm";
import { db } from "@/db";
import { cohortExports, cohorts, studies } from "@/db/schema";
import { canRunDdl } from "./schemaDdl";
import { dbDownRecently } from "./dbGuard";
import { COHORT_MAX_ROWS, toManifestRow, type CohortDefinition, type CohortManifestRow } from "@/lib/cohort";
import { studyOrgCondition, scopeForUser } from "./tenantRepo";
import { enterTenantScope } from "./tenantContext";
import { audit, type Actor } from "./audit";
import { deleteSetting, getSetting, listSettingKeys, setSetting } from "./settings";
import { fileStorage } from "./storage";
import { decryptBuffer, encryptBuffer } from "./crypto";
import {
  COHORT_SCHEDULE_PREFIX, buildCohortExportText, cohortScheduleKey, isDue,
  parseCohortSchedule, validateScheduleInput, type CohortSchedule,
} from "@/lib/cohortSchedule";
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
    await db.execute(sql.raw(`
      CREATE TABLE IF NOT EXISTS cohort_exports (
        id serial PRIMARY KEY,
        cohort_id integer NOT NULL REFERENCES cohorts(id) ON DELETE CASCADE,
        org text NOT NULL DEFAULT '',
        format text NOT NULL,
        file_name text NOT NULL,
        object_key text NOT NULL,
        size integer NOT NULL,
        sha256 text NOT NULL,
        row_count integer NOT NULL,
        truncated boolean NOT NULL DEFAULT false,
        created_at timestamptz NOT NULL DEFAULT now()
      )`));
    await db.execute(sql.raw(`CREATE INDEX IF NOT EXISTS cohort_exports_cohort_idx ON cohort_exports (cohort_id, created_at)`));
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
  org: string;
  createdAt: string;
}

type Row = typeof cohorts.$inferSelect;
const mapCohort = (r: Row): SavedCohort => ({
  id: r.id,
  name: r.name,
  definition: r.definition,
  createdBy: r.createdBy,
  createdByName: r.createdByName,
  org: r.org,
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
/** Tanım + kurum kapsamı → WHERE koşullarının tek kaynağı. */
function cohortConds(def: CohortDefinition, scope: TenantScope): SQL[] {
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
  return conds;
}

function manifestQuery() {
  return db
    .select({
      id: studies.id,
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
}

export async function queryCohort(def: CohortDefinition, scope: TenantScope): Promise<CohortQueryResult> {
  if (scope.mode === "yok") return { rows: [], count: 0, truncated: false };
  const conds = cohortConds(def, scope);
  const base = manifestQuery();
  const q = conds.length ? base.where(and(...conds)) : base;
  const rows = await q.orderBy(desc(studies.studyDate), desc(studies.id)).limit(COHORT_MAX_ROWS + 1);
  const truncated = rows.length > COHORT_MAX_ROWS;
  const kept = truncated ? rows.slice(0, COHORT_MAX_ROWS) : rows;
  return { rows: kept.map(toManifestRow), count: kept.length, truncated };
}

/** Eşleşen toplam çalışma sayısı (satır malzemeleştirmeden; üst sınırsız). */
export async function countCohort(def: CohortDefinition, scope: TenantScope): Promise<number> {
  if (scope.mode === "yok") return 0;
  const conds = cohortConds(def, scope);
  const base = db.select({ n: sql<number>`count(*)::int` }).from(studies);
  const rows = await (conds.length ? base.where(and(...conds)) : base);
  return rows[0]?.n ?? 0;
}

/**
 * Akışlı kohort satırları (h-cohort): keyset sayfalama ile **parti parti**
 * çeker; bellek kullanımı parti boyutu kadardır (tüm sonuç değil).
 *
 * Sıra `queryCohort` ile birebir aynıdır (studyDate DESC, id DESC); aynı
 * tarihli çalışmalarda id kırıcıdır, atlama/yinelenme olmaz. Akış sırasında
 * eklenen satırlar imleç konumuna göre görünebilir ya da görünmeyebilir —
 * dışa aktarma tutarlı bir anlık görüntü değildir; başlık sayısı ayrı bir
 * `countCohort` ile alınır (küçük sapma olabilir).
 */
export async function* streamCohortRows(
  def: CohortDefinition,
  scope: TenantScope,
  opts: { batchSize?: number; maxRows?: number } = {},
): AsyncGenerator<CohortManifestRow[]> {
  if (scope.mode === "yok") return;
  const batchSize = Number.isInteger(opts.batchSize) && (opts.batchSize as number) > 0
    ? Math.min(opts.batchSize as number, COHORT_MAX_ROWS)
    : 500;
  const maxRows = Number.isInteger(opts.maxRows) && (opts.maxRows as number) > 0
    ? (opts.maxRows as number)
    : COHORT_MAX_ROWS;
  const conds = cohortConds(def, scope);
  let delivered = 0;
  let cursor: { date: string; id: number } | null = null;
  while (delivered < maxRows) {
    const limit = Math.min(batchSize, maxRows - delivered);
    const pageConds: SQL[] = cursor
      ? [...conds, sql`(${studies.studyDate}, ${studies.id}) < (${cursor.date}, ${cursor.id})`]
      : conds;
    const base = manifestQuery();
    const q = pageConds.length ? base.where(and(...pageConds)) : base;
    const rows = await q.orderBy(desc(studies.studyDate), desc(studies.id)).limit(limit);
    if (rows.length === 0) return;
    yield rows.map(toManifestRow);
    delivered += rows.length;
    const last = rows[rows.length - 1];
    cursor = { date: last.studyDate, id: last.id };
    if (rows.length < limit) return;
  }
}

// ── Zamanlanmış dışa aktarım (h-cohort) ─────────────────────────────────────
// Ayarlar settings KV'de (`cohort.schedule.<id>`); politika `cohortSchedule.ts`.
// Çalıştırma cron-auth'lu sweep ucundadır; çıktı şifreli nesne + meta satırı.

export async function loadCohortSchedule(cohortId: number): Promise<CohortSchedule | null> {
  const raw = await getSetting(cohortScheduleKey(cohortId)).catch(() => "");
  return parseCohortSchedule(raw);
}

export async function saveCohortSchedule(
  cohortId: number,
  input: unknown,
  actor: Actor | null,
): Promise<{ ok: true; schedule: CohortSchedule } | { ok: false; error: string }> {
  const parsed = validateScheduleInput(input);
  if (!parsed.ok) return parsed;
  const prev = await loadCohortSchedule(cohortId);
  const schedule: CohortSchedule = {
    ...parsed.value,
    lastRunAt: prev?.lastRunAt ?? null,
    lastStatus: prev?.lastStatus ?? null,
    lastError: prev?.lastError ?? null,
  };
  await setSetting(cohortScheduleKey(cohortId), JSON.stringify(schedule));
  await audit(actor, "cohort.schedule_save", "cohort", cohortId, {
    enabled: schedule.enabled, format: schedule.format, intervalHours: schedule.intervalHours,
  }).catch(() => undefined);
  return { ok: true, schedule };
}

export async function clearCohortSchedule(cohortId: number, actor: Actor | null): Promise<boolean> {
  const prev = await loadCohortSchedule(cohortId);
  if (!prev) return false;
  await deleteSetting(cohortScheduleKey(cohortId));
  await audit(actor, "cohort.schedule_clear", "cohort", cohortId, {}).catch(() => undefined);
  return true;
}

export async function listCohortSchedules(): Promise<Array<{ cohortId: number; schedule: CohortSchedule }>> {
  const keys = await listSettingKeys(COHORT_SCHEDULE_PREFIX).catch(() => [] as string[]);
  const out: Array<{ cohortId: number; schedule: CohortSchedule }> = [];
  for (const k of keys) {
    const m = /^cohort\.schedule\.(\d+)$/.exec(k);
    if (!m) continue;
    const schedule = await loadCohortSchedule(Number(m[1]));
    if (schedule) out.push({ cohortId: Number(m[1]), schedule });
  }
  return out;
}

async function touchCohortSchedule(cohortId: number, status: "basarili" | "hata", error?: string): Promise<void> {
  const prev = await loadCohortSchedule(cohortId);
  if (!prev) return;
  const next: CohortSchedule = {
    ...prev,
    lastRunAt: new Date().toISOString(),
    lastStatus: status,
    lastError: status === "hata" ? (error ?? "bilinmeyen hata").slice(0, 200) : null,
  };
  await setSetting(cohortScheduleKey(cohortId), JSON.stringify(next)).catch(() => undefined);
}

export type CohortExportRow = typeof cohortExports.$inferSelect;

async function recordCohortExport(input: {
  cohortId: number; org: string; format: "csv" | "json"; fileName: string; objectKey: string;
  size: number; sha256: string; rowCount: number; truncated: boolean;
}): Promise<CohortExportRow> {
  if (!(await ensureCohortSchema())) throw new Error("şema kurulamadı");
  const rows = await db.insert(cohortExports).values(input).returning();
  return rows[0];
}

export async function listCohortExports(cohortId: number): Promise<CohortExportRow[]> {
  if (!(await ensureCohortSchema())) return [];
  const rows = await db.select().from(cohortExports)
    .where(eq(cohortExports.cohortId, cohortId))
    .orderBy(desc(cohortExports.createdAt), desc(cohortExports.id))
    .limit(50);
  return rows;
}

export async function getCohortExport(exportId: number): Promise<CohortExportRow | null> {
  if (!(await ensureCohortSchema())) return null;
  const rows = await db.select().from(cohortExports).where(eq(cohortExports.id, exportId)).limit(1);
  return rows[0] ?? null;
}

/** Nesneyi okuyup çözer; nesne yoksa `null`, şifre hatası fırlatılır (üst katman dürüstçe hata verir). */
export async function readCohortExportBytes(row: CohortExportRow): Promise<Buffer | null> {
  const enc = await fileStorage().get(row.objectKey);
  if (!enc) return null;
  return decryptBuffer(enc);
}

export interface CohortScheduleRunSummary {
  due: number;
  exported: number;
  errors: number;
  dryRun: boolean;
  results: Array<{
    cohortId: number;
    status: "exported" | "hata" | "atlandi";
    count?: number;
    truncated?: boolean;
    exportId?: number;
    error?: string;
  }>;
}

/**
 * Vadesi gelen (ya da `force` ile tüm etkin) zamanlamaları çalıştırır.
 * Kapsam kohortun kurumundan kurulur — elle dışa aktarımla aynı kuralla
 * (`scopeForUser`): izolasyon açık ve kurum boşsa akış boştur, genişletme yok.
 * Hata kohort bazında izole edilir: biri düşerse diğerleri sürer ve sayaçlar döner.
 */
export async function runCohortExportDue(
  actor: Actor | null,
  opts: { dryRun?: boolean; force?: boolean } = {},
): Promise<CohortScheduleRunSummary> {
  const all = await listCohortSchedules();
  const now = Date.now();
  const due = all.filter(({ schedule }) => (opts.force ? schedule.enabled : isDue(schedule, now)));
  const results: CohortScheduleRunSummary["results"] = [];
  let exported = 0;
  let errors = 0;
  for (const { cohortId, schedule } of due) {
    if (opts.dryRun) {
      results.push({ cohortId, status: "atlandi" });
      continue;
    }
    try {
      const rows = await db.select().from(cohorts).where(eq(cohorts.id, cohortId)).limit(1);
      const raw = rows[0];
      if (!raw) throw new Error("kohort bulunamadı");
      const cohort = mapCohort(raw);
      const scope = scopeForUser({ org: cohort.org });
      enterTenantScope(scope);
      const total = await countCohort(cohort.definition, scope);
      const capped = Math.min(total, COHORT_MAX_ROWS);
      const truncated = total > COHORT_MAX_ROWS;
      const text = await buildCohortExportText(
        streamCohortRows(cohort.definition, scope),
        schedule.format,
        { cohortId, name: cohort.name, count: capped, truncated },
      );
      const bytes = Buffer.from(text, "utf8");
      const sha256 = createHash("sha256").update(bytes).digest("hex");
      const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
      const fileName = `kohort-${cohortId}-${stamp}.${schedule.format}`;
      const objectKey = `cohort-exports/${cohortId}/${stamp}-${randomBytes(4).toString("hex")}.${schedule.format}.enc`;
      await fileStorage().put(objectKey, encryptBuffer(bytes));
      const rec = await recordCohortExport({
        cohortId, org: cohort.org, format: schedule.format, fileName, objectKey,
        size: bytes.length, sha256, rowCount: capped, truncated,
      });
      await audit(actor, "cohort.export_scheduled", "cohort", cohortId, {
        name: cohort.name, format: schedule.format, count: capped, truncated, bytes: bytes.length, exportId: rec.id,
      }).catch(() => undefined);
      await touchCohortSchedule(cohortId, "basarili");
      exported++;
      results.push({ cohortId, status: "exported", count: capped, truncated, exportId: rec.id });
    } catch (e) {
      errors++;
      const msg = (e instanceof Error ? e.message : "bilinmeyen hata").slice(0, 200);
      await touchCohortSchedule(cohortId, "hata", msg).catch(() => undefined);
      await audit(actor, "cohort.export_scheduled", "cohort", cohortId, { error: msg.slice(0, 160) }).catch(() => undefined);
      results.push({ cohortId, status: "hata", error: msg });
    }
  }
  await audit(actor, "cohort.schedule_sweep", "cohort", "", {
    due: due.length, exported, errors, dryRun: opts.dryRun === true, force: opts.force === true,
  }).catch(() => undefined);
  return { due: due.length, exported, errors, dryRun: opts.dryRun === true, results };
}

