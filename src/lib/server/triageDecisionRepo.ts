/**
 * Bağımsız triyaj karar kayıt repo (a-triage) — PostgreSQL deposu.
 *
 * - Tablo `triage_decisions`; kurulum sırasında kendiliğinden oluşturulur
 *   (`ensureTriageDecisionSchema`).
 * - Kurum kapsamı uygulanır (`org` koşulu); kurum dışı satır görünmez.
 * - Aynı `(org, study_id)` için yeniden kayıt eklenmez — eski kayıt
 *   değiştirilmez (geçmiş oranlar yeniden etiketlenmez).
 */
import { and, asc, eq, sql, type SQL } from "drizzle-orm";
import { db } from "@/db";
import { triageDecisions } from "@/db/schema";
import { canRunDdl } from "./schemaDdl";
import { dbDownRecently } from "./dbGuard";
import type { TenantScope } from "@/lib/tenant";
import { audit } from "./audit";
import type { TriageDecision } from "@/lib/triageDecision";

let schemaState: boolean | null = null;

export async function ensureTriageDecisionSchema(): Promise<boolean> {
  if (schemaState === true) return true;
  if (dbDownRecently()) return false;
  try {
    const probe = await db.execute(sql`select to_regclass('public.triage_decisions') is not null as ok`);
    const row = ((probe as unknown as { rows?: { ok?: boolean }[] }).rows ?? [])[0] ?? {};
    if (row.ok === true) { schemaState = true; return true; }
  } catch {
    return false;
  }
  if (!(await canRunDdl())) return false;
  try {
    await db.execute(sql.raw(`
      CREATE TABLE IF NOT EXISTS triage_decisions (
        id serial PRIMARY KEY,
        study_id integer NOT NULL,
        study_uid text NOT NULL DEFAULT '',
        patient_id text NOT NULL DEFAULT '',
        score real NOT NULL DEFAULT 0,
        engine text NOT NULL DEFAULT '',
        thresholds_kritik real NOT NULL DEFAULT 0,
        thresholds_yuksek real NOT NULL DEFAULT 0,
        group text NOT NULL DEFAULT '',
        reason text NOT NULL DEFAULT '',
        model_version text NOT NULL DEFAULT '',
        org text NOT NULL DEFAULT '',
        created_by integer REFERENCES users(id) ON DELETE SET NULL,
        created_by_name text NOT NULL DEFAULT '',
        created_at timestamptz NOT NULL DEFAULT now()
      )`));
    await db.execute(sql.raw(
      `CREATE UNIQUE INDEX IF NOT EXISTS triage_decisions_org_study_uq ON triage_decisions (org, study_id)`
    ));
    await db.execute(sql.raw(`CREATE INDEX IF NOT EXISTS triage_decisions_org_idx ON triage_decisions (org)`));
    schemaState = true;
    return true;
  } catch {
    return false;
  }
}

/** Kapsam → SQL koşulu. `undefined` = koşul yok (izolasyon kapalı). */
export function triageDecisionOrgCondition(scope: TenantScope): SQL | undefined {
  if (scope.mode === "tum") return undefined;
  if (scope.mode === "yok") return sql`false`;
  return scope.includeUnassigned
    ? sql`(${triageDecisions.org} = ${scope.org} or ${triageDecisions.org} = '')`
    : eq(triageDecisions.org, scope.org);
}

export interface TriageDecisionRow extends TriageDecision {
  createdByName: string;
}

const mapDecision = (r: typeof triageDecisions.$inferSelect): TriageDecisionRow => ({
  studyId: r.studyId,
  studyUid: r.studyUid,
  patientId: r.patientId,
  score: r.score,
  engine: r.engine,
  thresholds: { kritik: r.thresholdsKritik, yuksek: r.thresholdsYuksek },
  group: r.group as TriageDecision["group"],
  reason: r.reason,
  modelVersion: r.modelVersion,
  recordedAt: r.createdAt.toISOString(),
  createdByName: r.createdByName,
});

/** Kurum kapsamı triyaj karar kayıtlarını listeler (en yeni önce). */
export async function listTriageDecisions(scope: TenantScope): Promise<TriageDecisionRow[]> {
  if (!(await ensureTriageDecisionSchema())) return [];
  const cond = triageDecisionOrgCondition(scope);
  const rows = await db.select().from(triageDecisions).where(cond).orderBy(asc(triageDecisions.createdAt));
  return rows.map(mapDecision);
}

/** Belirli bir çalışmanın triyaj karar kaydını döndürür (varsa). */
export async function getTriageDecision(
  studyId: number,
  scope: TenantScope
): Promise<TriageDecisionRow | null> {
  if (!(await ensureTriageDecisionSchema())) return null;
  const cond = triageDecisionOrgCondition(scope);
  const base = cond ? and(eq(triageDecisions.studyId, studyId), cond) : eq(triageDecisions.studyId, studyId);
  const rows = await db.select().from(triageDecisions).where(base).limit(1);
  return rows[0] ? mapDecision(rows[0]) : null;
}

/**
 * Triyaj karar kaydını yazar.
 *
 * `(org, study_id)` zaten varsa **çakışma**: geçmiş kayıt değiştirilmez,
 * yeni kayıt yazılmaz — gerçek geri dönük etki hesaplanmalı.
 */
export async function upsertTriageDecision(
  input: TriageDecision & { actor: { id: number | null; username: string; org?: string }; org?: string | null },
  scope: TenantScope
): Promise<{ ok: true; decision: TriageDecisionRow } | { ok: false; conflict: true; existing: TriageDecisionRow } | { ok: false; error: string }> {
  if (!(await ensureTriageDecisionSchema())) return { ok: false, error: "Tablo hazır değil" };
  const org = (input.org ?? input.actor.org ?? "").trim();
  const cond = triageDecisionOrgCondition(scope);
  const existing = await db
    .select()
    .from(triageDecisions)
    .where(cond ? and(eq(triageDecisions.studyId, input.studyId), cond) : eq(triageDecisions.studyId, input.studyId))
    .limit(1);
  if (existing[0]) {
    return { ok: false, conflict: true, existing: mapDecision(existing[0]) };
  }
  const [row] = await db
    .insert(triageDecisions)
    .values({
      studyId: input.studyId,
      studyUid: input.studyUid,
      patientId: input.patientId,
      score: input.score,
      engine: input.engine,
      thresholdsKritik: input.thresholds.kritik,
      thresholdsYuksek: input.thresholds.yuksek,
      group: input.group,
      reason: input.reason,
      modelVersion: input.modelVersion,
      org,
      createdBy: input.actor.id,
      createdByName: input.actor.username,
    })
    .returning();
  await audit(input.actor, "ai.triage_decision", "triage_decision", String(input.studyId), {
    org,
    group: input.group,
    score: input.score,
  });
  return { ok: true, decision: mapDecision(row) };
}
