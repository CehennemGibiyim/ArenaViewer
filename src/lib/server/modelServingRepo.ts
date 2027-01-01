/**
 * Hizmet veren model koşularının DB katmanı (a-modelops).
 *
 * `ai_model_runs` tablosu çalışma anında `CREATE TABLE IF NOT EXISTS` ile de
 * hazırlanır (`batchImportRepo` deseni); drizzle şemasında tanımlıdır. Kayıt
 * yalnız sunucu analizinde ve **erişilebilir** çalışmalar için yazılır.
 *
 * DÜRÜST SINIR: koşu kaydı "bu çalışmada bu sürüm kullanıldı" demektir; sürümün
 * doğru bulduğunu göstermez. Onay durumu raporun `onayli` olmasından okunur.
 */
import { and, desc, eq, gte, inArray, or } from "drizzle-orm";
import { canRunDdl } from "./schemaDdl";
import type { ModelRunRow } from "@/lib/modelServing";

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

export async function ensureModelRunsTable(): Promise<void> {
  if (tableReady) return;
  if (!(await canRunDdl())) {
    tableReady = true;
    return;
  }
  const { sql } = await import("drizzle-orm");
  const d = await db();
  await d.execute(sql.raw(`CREATE TABLE IF NOT EXISTS ai_model_runs (
    id serial PRIMARY KEY,
    org text NOT NULL DEFAULT '',
    study_uid text NOT NULL DEFAULT '',
    task text NOT NULL DEFAULT '',
    model_name text NOT NULL,
    model_version text NOT NULL,
    bucket integer NOT NULL DEFAULT 0,
    engine text NOT NULL DEFAULT '',
    created_at timestamp NOT NULL DEFAULT now()
  )`));
  // Eski dağıtım: kurum bağı sütunu sonradan eklenir (satırlar '' kalır).
  await d.execute(sql.raw(`ALTER TABLE ai_model_runs ADD COLUMN IF NOT EXISTS org text NOT NULL DEFAULT ''`));
  await d.execute(sql.raw(`CREATE INDEX IF NOT EXISTS ai_model_runs_task_idx ON ai_model_runs (task, model_name, model_version)`));
  await d.execute(sql.raw(`CREATE INDEX IF NOT EXISTS ai_model_runs_study_idx ON ai_model_runs (study_uid, created_at)`));
  tableReady = true;
}

export interface RecordRunInput {
  studyUid: string;
  task: string;
  modelName: string;
  modelVersion: string;
  bucket: number;
  engine: string;
  /** Atamayı isteyen etkin kurum ("" = platform/eski). */
  org?: string;
}

/**
 * Koşuyu yazar; aynı çalışma/görev/sürüm 24 saat içinde tekrar gelirse
 * **yeni satır açmaz** (yeniden analiz sayıyı şişirmez).
 *
 * Dönen değer: `"yazildi" | "yinelenen" | "yok"` (DB yoksa sessizce `yok`).
 */
export async function recordModelRun(input: RecordRunInput): Promise<"yazildi" | "yinelenen" | "yok"> {
  await ensureModelRunsTable();
  const s = await schema();
  const d = await db();
  try {
    const since = new Date(Date.now() - 24 * 60 * 60 * 1000);
    const recent = await d
      .select({ id: s.aiModelRuns.id })
      .from(s.aiModelRuns)
      .where(and(
        eq(s.aiModelRuns.studyUid, input.studyUid),
        eq(s.aiModelRuns.task, input.task),
        eq(s.aiModelRuns.modelName, input.modelName),
        eq(s.aiModelRuns.modelVersion, input.modelVersion),
        gte(s.aiModelRuns.createdAt, since),
      ))
      .orderBy(desc(s.aiModelRuns.id))
      .limit(1);
    if (recent[0]) return "yinelenen";
    await d.insert(s.aiModelRuns).values({
      org: (input.org ?? "").slice(0, 120),
      studyUid: input.studyUid.slice(0, 120),
      task: input.task.slice(0, 60),
      modelName: input.modelName.slice(0, 80),
      modelVersion: input.modelVersion.slice(0, 40),
      bucket: input.bucket,
      engine: input.engine.slice(0, 40),
    });
    return "yazildi";
  } catch (e) {
    console.error("model koşusu yazılamadı:", e);
    return "yok";
  }
}

/**
 * Son koşular (pano). `studyUid` döndürülür; uç yalnız yetkiliye gösterir.
 * `org` verilirse yalnız platform (org="") ve o kurumun koşuları döner.
 */
export async function listRecentRuns(limit = 20, org?: string): Promise<Array<ModelRunRow & { id: number; modelName: string; modelVersion: string; engine: string; bucket: number }>> {
  await ensureModelRunsTable();
  const s = await schema();
  const d = await db();
  const where = org === undefined
    ? undefined
    : or(eq(s.aiModelRuns.org, ""), eq(s.aiModelRuns.org, org.trim()));
  const rows = await d.select().from(s.aiModelRuns).where(where).orderBy(desc(s.aiModelRuns.id)).limit(Math.max(1, Math.min(200, limit)));
  return rows.map((r) => ({
    id: r.id,
    studyUid: r.studyUid,
    task: r.task,
    modelName: r.modelName,
    modelVersion: r.modelVersion,
    bucket: r.bucket,
    engine: r.engine,
    org: r.org ?? "",
    createdAt: r.createdAt,
  }));
}

/**
 * Görev için son `days` günün koşuları (en çok `MAX_RUNS`).
 * `org` verilirse yalnız platform (org="") ve o kurumun koşuları sayılır;
 * verilmezse (cron/platform kapsamı) tüm koşular.
 */
export async function loadRunsForTask(task: string, days = 90, max = 5000, org?: string): Promise<ModelRunRow[]> {
  await ensureModelRunsTable();
  const s = await schema();
  const d = await db();
  const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000);
  const conds = [eq(s.aiModelRuns.task, task), gte(s.aiModelRuns.createdAt, since)];
  if (org !== undefined) conds.push(or(eq(s.aiModelRuns.org, ""), eq(s.aiModelRuns.org, org.trim()))!);
  const rows = await d
    .select({
      studyUid: s.aiModelRuns.studyUid,
      task: s.aiModelRuns.task,
      modelName: s.aiModelRuns.modelName,
      modelVersion: s.aiModelRuns.modelVersion,
      org: s.aiModelRuns.org,
      createdAt: s.aiModelRuns.createdAt,
    })
    .from(s.aiModelRuns)
    .where(and(...conds))
    .orderBy(desc(s.aiModelRuns.id))
    .limit(Math.max(1, Math.min(5000, max)));
  return rows;
}

/**
 * Çalışma UID'leri için **son rapor durumu** (en yüksek sürüm).
 *
 * Rapor yoksa haritada yer almaz → koşu "onaysız" sayılır (dürüst davranış:
 * rapor yazılmamış çalışma onay kanıtı değildir).
 */
export async function loadReportOutcomes(studyUids: readonly string[]): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  const uids = [...new Set(studyUids.filter((u) => u))];
  if (uids.length === 0) return out;
  const s = await schema();
  const d = await db();
  const rows = await d
    .select({ id: s.reports.id, studyUid: s.studies.studyUid, status: s.reports.status })
    .from(s.reports)
    .innerJoin(s.studies, eq(s.reports.studyId, s.studies.id))
    .where(inArray(s.studies.studyUid, uids.slice(0, 2000)));
  // Aynı çalışmada birden çok revizyon olabilir: **en son yazılan** rapor esastır
  // (id monoton artar; sürüm numarası çalışma başına yeniden başlayabilir).
  const best: Record<string, { id: number; status: string }> = {};
  for (const r of rows) {
    const prev = best[r.studyUid];
    if (!prev || r.id > prev.id) best[r.studyUid] = { id: r.id, status: r.status };
  }
  for (const [uid, v] of Object.entries(best)) out[uid] = v.status;
  return out;
}
