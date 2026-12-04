/**
 * PACS geri çekme (DIMSE C-FIND/C-MOVE) işlerinin DB katmanı — w-pacs.
 *
 * Tablo çalışma anında `CREATE TABLE IF NOT EXISTS` ile hazırlanır
 * (`cstoreRepo`/`stowQueueRepo` deseni): kurulumda ek geçiş adımı gerekmez;
 * `pacs_retrieval_jobs` drizzle şemasında da tanımlıdır.
 *
 * Saklananlar yalnız **meta veri**: çalışma UID listesi, hedef AET, sorgu özeti,
 * sayaçlar. Hasta kimliği ve DICOM baytı saklanmaz. Köprü süreci
 * (`npm run dimse:bridge`) gerçeği dcm4che `findscu`/`movescu` ile konuşur;
 * API sonucu `applyCMoveReport` ile sınıflandırır.
 */
import { canRunDdl } from "./schemaDdl";
import {
  applyCMoveReport,
  buildCFindQuery,
  planCMove,
  retrievalProgress,
  validateRetrievalRequest,
  type CMoveReportInput,
  type RetrievalJob,
  type RetrievalStatus,
} from "@/lib/dimse";

let tableReady = false;
let dbRef: typeof import("@/db")["db"] | null = null;
let schemaRef: typeof import("@/db/schema") | null = null;

async function db() {
  if (!dbRef) dbRef = (await import("@/db")).db;
  return dbRef;
}
async function schema() {
  if (!schemaRef) schemaRef = await import("@/db/schema");
  return schemaRef;
}
async function audit() {
  return (await import("@/lib/server/audit")).audit;
}

export async function ensureRetrievalTable(): Promise<void> {
  if (tableReady) return;
  // DDL **sahip rolün** işidir (migration). Uygulama rolü şema kuramıyorsa
  // denemeyiz: `42501` istek yolunu kilitliyordu (RLS yazma ölçümünde görüldü).
  if (!(await canRunDdl())) {
    tableReady = true;
    return;
  }
  const { sql } = await import("drizzle-orm");
  const d = await db();
  await d.execute(sql.raw(`CREATE TABLE IF NOT EXISTS pacs_retrieval_jobs (\n    id serial PRIMARY KEY,\n    batch_id text NOT NULL,\n    destination_aet text NOT NULL,\n    query_text text NOT NULL DEFAULT '',\n    level text NOT NULL DEFAULT 'STUDY',\n    study_uids text NOT NULL DEFAULT '[]',\n    total integer NOT NULL DEFAULT 0,\n    completed integer NOT NULL DEFAULT 0,\n    failed integer NOT NULL DEFAULT 0,\n    warning integer NOT NULL DEFAULT 0,\n    remaining integer NOT NULL DEFAULT 0,\n    status text NOT NULL DEFAULT 'queued',\n    status_code integer NOT NULL DEFAULT 0,\n    attempts integer NOT NULL DEFAULT 0,\n    last_error text NOT NULL DEFAULT '',\n    owner text NOT NULL DEFAULT '',\n    last_attempt_at timestamp,\n    created_at timestamp NOT NULL DEFAULT now()\n  )`));
  await d.execute(sql.raw(`CREATE INDEX IF NOT EXISTS pacs_retrieval_batch_idx ON pacs_retrieval_jobs (batch_id, status)`));
  tableReady = true;
}

/** İş kaydının satır biçimi (DB → saf model). */
interface JobRow {
  id: number;
  batchId: string;
  destinationAet: string;
  queryText: string;
  level: string;
  studyUids: string;
  total: number;
  completed: number;
  failed: number;
  warning: number;
  remaining: number;
  status: string;
  statusCode: number;
  attempts: number;
  lastError: string;
  createdAt: Date;
  lastAttemptAt: Date | null;
}

const toJob = (r: JobRow): RetrievalJob => ({
  batchId: r.batchId,
  destinationAet: r.destinationAet,
  queryText: r.queryText,
  studyUids: parseUids(r.studyUids),
  total: r.total,
  counters: { completed: r.completed, failed: r.failed, warning: r.warning, remaining: r.remaining },
  status: r.status as RetrievalStatus,
  statusCode: r.statusCode,
  attempts: r.attempts,
  lastError: r.lastError,
  createdAt: r.createdAt,
  lastAttemptAt: r.lastAttemptAt,
});

const parseUids = (s: string): string[] => {
  try {
    const v = JSON.parse(s) as unknown;
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
};

/**
 * Geri çekme işini doğrular + kuyruğa yazar. Aynı batch tekrar gönderilirse
 * mevcut iş **ezilmez** (idempotent): `duplicate: true` döner.
 */
export async function enqueueRetrieval(
  body: unknown,
  owner: string
): Promise<{ ok: true; batchId: string; total: number; duplicate: boolean; command: string } | { ok: false; error: string }> {
  const v = validateRetrievalRequest(body);
  if (!v.ok) return { ok: false, error: v.error };
  const { createHash } = await import("node:crypto");
  const batchId =
    v.request.batchId ??
    `move.${createHash("sha256").update(`${v.plan.destinationAet}|${v.plan.studyUids.join(",")}`).digest("hex").slice(0, 12)}`;
  await ensureRetrievalTable();
  const t = await schema();
  const d = await db();
  const { eq } = await import("drizzle-orm");
  const existing = await d.select({ id: t.pacsRetrievalJobs.id }).from(t.pacsRetrievalJobs).where(eq(t.pacsRetrievalJobs.batchId, batchId)).limit(1);
  if (existing.length) {
    const rows = await d.select().from(t.pacsRetrievalJobs).where(eq(t.pacsRetrievalJobs.batchId, batchId)).limit(1);
    return { ok: true, batchId, total: rows[0]?.total ?? v.plan.studyUids.length, duplicate: true, command: v.plan.command };
  }
  await d.insert(t.pacsRetrievalJobs).values({
    batchId,
    destinationAet: v.plan.destinationAet,
    queryText: v.queryText,
    level: String((v.request.query as { level?: unknown }).level ?? "STUDY"),
    studyUids: JSON.stringify(v.plan.studyUids),
    total: v.plan.studyUids.length,
    remaining: v.plan.studyUids.length,
    owner,
    createdAt: new Date(),
  });
  return { ok: true, batchId, total: v.plan.studyUids.length, duplicate: false, command: v.plan.command };
}

/** İş kaydını getirir (yoksa null). */
export async function getRetrievalJob(batchId: string): Promise<(RetrievalJob & { id: number; level: string }) | null> {
  await ensureRetrievalTable();
  const { eq } = await import("drizzle-orm");
  const t = await schema();
  const d = await db();
  const rows = await d.select().from(t.pacsRetrievalJobs).where(eq(t.pacsRetrievalJobs.batchId, batchId)).limit(1);
  if (!rows.length) return null;
  return { ...toJob(rows[0] as JobRow), id: rows[0].id, level: rows[0].level };
}

/** Son işler (en yeni önce), hasta kimliği içermez. */
export async function listRetrievalJobs(limit = 20): Promise<Array<RetrievalJob & { id: number; level: string; percent: number }>> {
  await ensureRetrievalTable();
  const { desc } = await import("drizzle-orm");
  const t = await schema();
  const d = await db();
  const rows = await d.select().from(t.pacsRetrievalJobs).orderBy(desc(t.pacsRetrievalJobs.id)).limit(Math.min(100, Math.max(1, limit)));
  return rows.map((r) => {
    const job = toJob(r as JobRow);
    return { ...job, id: r.id, level: r.level, percent: retrievalProgress(job).percent };
  });
}

/**
 * Köprü sürecinin C-MOVE raporunu işe uygular; rapor + sayaçlar denetlenir,
 * tutarsızlık başarı üretmez. Sonuç denetime yazılır.
 */
export async function applyRetrievalReportToQueue(
  batchId: string,
  report: CMoveReportInput,
  owner = ""
): Promise<{ job: RetrievalJob; issues: string[]; percent: number } | null> {
  const current = await getRetrievalJob(batchId);
  if (!current) return null;
  const { job, issues, percent } = applyCMoveReport(current, report);
  const { eq } = await import("drizzle-orm");
  const t = await schema();
  const d = await db();
  await d.update(t.pacsRetrievalJobs).set({
    completed: job.counters.completed,
    failed: job.counters.failed,
    warning: job.counters.warning,
    remaining: job.counters.remaining,
    status: job.status,
    statusCode: job.statusCode,
    attempts: job.attempts,
    lastError: job.lastError,
    lastAttemptAt: job.lastAttemptAt,
  }).where(eq(t.pacsRetrievalJobs.batchId, batchId));
  const a = await audit();
  await a(null, "pacs.retrieve_report", "pacs_retrieval_jobs", "", {
    batch: batchId,
    status: job.status,
    statusCode: job.statusCode,
    completed: job.counters.completed,
    failed: job.counters.failed,
    warning: job.counters.warning,
    remaining: job.counters.remaining,
    consistent: issues.length === 0,
    owner,
  });
  return { job, issues, percent };
}

/** Köprü sürecine verilecek iş listesi (kuyrukta/süren işler, emir metniyle). */
export async function pendingRetrievalWork(limit = 20): Promise<Array<{ batchId: string; destinationAet: string; studyUids: string[]; command: string }>> {
  const jobs = await listRetrievalJobs(limit);
  return jobs
    .filter((j) => j.status === "queued" || j.status === "running" || j.status === "partial")
    .map((j) => {
      const plan = planCMove(j.studyUids.map((u) => ({ studyUid: u })), j.destinationAet);
      return {
        batchId: j.batchId,
        destinationAet: j.destinationAet,
        studyUids: j.studyUids,
        command: plan.ok ? plan.plan.command : "",
      };
    });
}

/** API yanıtı için güvenli görünüm (hasta kimliği yok, sorgu metni var). */
export function publicRetrievalJob(job: RetrievalJob & { id?: number; level?: string }) {
  const p = retrievalProgress(job);
  return {
    id: job.id ?? null,
    batchId: job.batchId,
    destinationAet: job.destinationAet,
    level: job.level ?? "STUDY",
    queryText: job.queryText,
    studyUids: job.studyUids,
    total: p.total,
    completed: p.completed,
    failed: p.failed,
    warning: p.warning,
    remaining: p.remaining,
    percent: p.percent,
    status: job.status,
    statusCode: job.statusCode,
    statusCodeHex: `0x${job.statusCode.toString(16).toUpperCase().padStart(4, "0")}`,
    attempts: job.attempts,
    lastError: job.lastError,
    createdAt: job.createdAt.toISOString(),
    lastAttemptAt: job.lastAttemptAt ? job.lastAttemptAt.toISOString() : null,
  };
}

/** Sorgu metnini yalnız anahtar adlarıyla üretir (hasta kimliği maskeli). */
export function maskQueryText(q: unknown): string {
  const b = q as { level?: string } & Record<string, unknown>;
  if (!b || typeof b !== "object") return "";
  const cloned: Record<string, unknown> = { ...b };
  for (const secret of ["patientId", "accession"]) if (typeof cloned[secret] === "string" && cloned[secret]) cloned[secret] = "MASKED";
  const built = buildCFindQuery(cloned as unknown as Parameters<typeof buildCFindQuery>[0]);
  return built.ok ? built.text : "sorgu doğrulanamadı";
}
