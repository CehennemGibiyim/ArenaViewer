/**
 * Model değişikliği onay taleplerinin DB katmanı (a-modelops — dört göz).
 *
 * Tablo çalışma anında `CREATE TABLE IF NOT EXISTS` ile de hazırlanır
 * (`modelServingRepo` deseni); drizzle şemasında tanımlıdır. DDL yetkisi
 * yoksa (RLS/uygulama rolü) DDL denenmez — migration sorumluluğu kurumdadır.
 */
import { and, desc, eq } from "drizzle-orm";
import { canRunDdl } from "./schemaDdl";
import { cleanQualityRef, expiresAt as computeExpires, type ChangeDiff, type ChangeRequest, type ChangeStatus } from "@/lib/modelChangeApproval";
import type { ModelStage } from "@/lib/modelRegistry";

let tableReady = false;
let dbRef: typeof import("@/db")["db"] | null = null;
let schemaRef: typeof import("@/db/schema") | null = null;
let sqlRef: typeof import("drizzle-orm")["sql"] | null = null;

async function db() {
  if (!dbRef) dbRef = (await import("@/db")).db;
  return dbRef;
}
async function schema() {
  if (!schemaRef) schemaRef = await import("@/db/schema");
  return schemaRef;
}
async function sql() {
  if (!sqlRef) sqlRef = (await import("drizzle-orm")).sql;
  return sqlRef;
}

export async function ensureModelChangeTable(): Promise<void> {
  if (tableReady) return;
  if (!(await canRunDdl())) {
    tableReady = true;
    return;
  }
  const s = await sql();
  const d = await db();
  try {
    await d.execute(s.raw(`CREATE TABLE IF NOT EXISTS model_change_requests (
      id serial PRIMARY KEY,
      org text NOT NULL DEFAULT '',
      name text NOT NULL,
      version text NOT NULL,
      task text NOT NULL DEFAULT '',
      from_stage text NOT NULL DEFAULT 'aday',
      to_stage text NOT NULL,
      from_traffic real NOT NULL DEFAULT 0,
      to_traffic real NOT NULL DEFAULT 0,
      reason text NOT NULL DEFAULT '',
      status text NOT NULL DEFAULT 'bekliyor',
      requested_by integer,
      requested_by_name text NOT NULL DEFAULT '',
      quality_ref text NOT NULL DEFAULT '',
      approvals jsonb NOT NULL DEFAULT '[]'::jsonb,
      created_at timestamp NOT NULL DEFAULT now(),
      expires_at timestamp NOT NULL,
      decided_at timestamp,
      applied_at timestamp
    )`));
    // Eski dağıtım: kalite dosyası bağı sütunu sonradan eklenir (satırlar '' kalır).
    await d.execute(s.raw(`ALTER TABLE model_change_requests ADD COLUMN IF NOT EXISTS quality_ref text NOT NULL DEFAULT ''`));
    await d.execute(s.raw(`CREATE INDEX IF NOT EXISTS model_change_requests_status_idx ON model_change_requests (org, status, created_at)`));
    await d.execute(s.raw(`CREATE INDEX IF NOT EXISTS model_change_requests_model_idx ON model_change_requests (name, version)`));
  } catch {
    // DDL başarısızsa sorgular yine denenir; hata istekte görünür.
  }
  tableReady = true;
}

type Row = typeof import("@/db/schema")["modelChangeRequests"]["$inferSelect"];

function toRequest(r: Row): ChangeRequest {
  return {
    id: r.id,
    org: r.org,
    name: r.name,
    version: r.version,
    task: r.task,
    fromStage: (r.fromStage as ModelStage) ?? "aday",
    toStage: (r.toStage as ModelStage) ?? "aday",
    fromTraffic: r.fromTraffic,
    toTraffic: r.toTraffic,
    reason: r.reason,
    status: (r.status as ChangeStatus) ?? "bekliyor",
    requestedById: r.requestedBy ?? 0,
    requestedByName: r.requestedByName,
    qualityRef: cleanQualityRef(r.qualityRef ?? ""),
    approvals: r.approvals ?? [],
    createdAt: r.createdAt.toISOString(),
    expiresAt: r.expiresAt.toISOString(),
    decidedAt: r.decidedAt ? r.decidedAt.toISOString() : null,
    appliedAt: r.appliedAt ? r.appliedAt.toISOString() : null,
  };
}

export async function listChangeRequests(org: string, limit = 50): Promise<ChangeRequest[]> {
  await ensureModelChangeTable();
  const sc = await schema();
  const d = await db();
  const rows = await d
    .select()
    .from(sc.modelChangeRequests)
    .where(eq(sc.modelChangeRequests.org, org))
    .orderBy(desc(sc.modelChangeRequests.createdAt))
    .limit(Math.min(Math.max(limit, 1), 200));
  return rows.map(toRequest);
}

/** Kurumun **bekleyen** talepleri (yinelenen talep denetimi için ham liste). */
export async function listPendingChangeRequests(org: string): Promise<ChangeRequest[]> {
  await ensureModelChangeTable();
  const sc = await schema();
  const d = await db();
  const rows = await d
    .select()
    .from(sc.modelChangeRequests)
    .where(and(eq(sc.modelChangeRequests.org, org), eq(sc.modelChangeRequests.status, "bekliyor")))
    .orderBy(desc(sc.modelChangeRequests.createdAt))
    .limit(200);
  return rows.map(toRequest);
}

export async function getChangeRequest(org: string, id: number): Promise<ChangeRequest | null> {
  await ensureModelChangeTable();
  const sc = await schema();
  const d = await db();
  const [row] = await d
    .select()
    .from(sc.modelChangeRequests)
    .where(and(eq(sc.modelChangeRequests.id, id), eq(sc.modelChangeRequests.org, org)))
    .limit(1);
  return row ? toRequest(row) : null;
}

export async function insertChangeRequest(
  org: string,
  diff: ChangeDiff,
  actor: { id: number; name: string },
  ttlHours: number,
  qualityRef = "",
): Promise<ChangeRequest> {
  await ensureModelChangeTable();
  const sc = await schema();
  const d = await db();
  const now = new Date();
  const [row] = await d
    .insert(sc.modelChangeRequests)
    .values({
      org,
      name: diff.name,
      version: diff.version,
      task: diff.task,
      fromStage: diff.fromStage,
      toStage: diff.toStage,
      fromTraffic: diff.fromTraffic,
      toTraffic: diff.toTraffic,
      reason: diff.reason,
      status: "bekliyor",
      requestedBy: actor.id,
      requestedByName: actor.name.slice(0, 80),
      qualityRef: cleanQualityRef(qualityRef),
      approvals: [],
      createdAt: now,
      expiresAt: new Date(computeExpires(now, ttlHours)),
    })
    .returning();
  return toRequest(row!);
}

/** Kararı yazar (durum + onay imzası). Uygulama ayrı adımdır. */
export async function saveDecision(req: ChangeRequest): Promise<ChangeRequest> {
  const sc = await schema();
  const d = await db();
  const [row] = await d
    .update(sc.modelChangeRequests)
    .set({
      status: req.status,
      approvals: req.approvals,
      // Karar anında tamamlanan kalite bağı da kalıcıdır (boşsa dokunulmaz).
      ...(req.qualityRef ? { qualityRef: cleanQualityRef(req.qualityRef) } : {}),
      decidedAt: req.decidedAt ? new Date(req.decidedAt) : null,
    })
    .where(eq(sc.modelChangeRequests.id, req.id))
    .returning();
  return toRequest(row!);
}

export async function markApplied(id: number, at: Date): Promise<void> {
  const sc = await schema();
  const d = await db();
  await d
    .update(sc.modelChangeRequests)
    .set({ status: "uygulandi", appliedAt: at })
    .where(eq(sc.modelChangeRequests.id, id));
}
