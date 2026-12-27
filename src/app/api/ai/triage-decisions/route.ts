import { NextRequest, NextResponse } from "next/server";
import { and, eq, type SQL } from "drizzle-orm";
import { db } from "@/db";
import { studies } from "@/db/schema";
import { authorize } from "@/lib/server/auth";
import { scopeForUser, studyOrgCondition } from "@/lib/server/tenantRepo";
import { enterTenantScope } from "@/lib/server/tenantContext";
import { loadTriagePolicy } from "@/lib/server/triagePolicyRepo";
import {
  buildTriageDecision,
  type TriageDecision,
} from "@/lib/triageDecision";
import {
  getTriageDecision,
  listTriageDecisions,
  upsertTriageDecision,
} from "@/lib/server/triageDecisionRepo";

export const dynamic = "force-dynamic";

/**
 * Bağımsız triyaj karar kayıtları (a-triage).
 *
 *  GET    /api/ai/triage-decisions            → kurum kapsamlı liste (en yeni önce)
 *  GET    /api/ai/triage-decisions?studyId=N  → belirli çalışmanın karar kaydı
 *  POST   /api/ai/triage-decisions            → karar kaydı (radyolog/yönetici)
 *
 * POST `(org, study_id)` çakışırsa 409 — geçmiş kayıt değiştirilmez.
 * Denetim: `ai.triage_decision`.
 */
export async function GET(req: NextRequest) {
  const a = await authorize(req);
  if ("error" in a) return a.error;
  const scope = scopeForUser(a.user);
  enterTenantScope(scope);

  const studyIdParam = req.nextUrl.searchParams.get("studyId");
  if (studyIdParam) {
    const studyId = Number(studyIdParam);
    if (!Number.isFinite(studyId)) {
      return NextResponse.json({ error: "studyId sayı olmalı" }, { status: 400 });
    }
    const decision = await getTriageDecision(studyId, scope);
    if (!decision) {
      return NextResponse.json({ decision: null }, { headers: { "Cache-Control": "no-store" } });
    }
    return NextResponse.json({ decision }, { headers: { "Cache-Control": "no-store" } });
  }

  const decisions = await listTriageDecisions(scope);
  return NextResponse.json(
    { decisions, count: decisions.length },
    { headers: { "Cache-Control": "no-store" } }
  );
}

export async function POST(req: NextRequest) {
  const a = await authorize(req, ["yonetici", "radyolog"]);
  if ("error" in a) return a.error;
  const scope = scopeForUser(a.user);
  enterTenantScope(scope);

  const body = (await req.json().catch(() => null)) as unknown;
  if (!body || typeof body !== "object") {
    return NextResponse.json({ error: "Gönderi nesne olmalı" }, { status: 400 });
  }
  const o = body as Record<string, unknown>;
  const studyId = Number(o.studyId);
  if (!Number.isFinite(studyId) || studyId <= 0) {
    return NextResponse.json({ error: "studyId geçerli sayı olmalı" }, { status: 400 });
  }

  // Çalışma mevcut mu ve kurum kapsamında mı?
  const orgCond = studyOrgCondition(scope);
  const cond: SQL | undefined = orgCond ? and(eq(studies.id, studyId), orgCond) : eq(studies.id, studyId);
  const rows = await db
    .select({
      id: studies.id,
      studyUid: studies.studyUid,
      patientId: studies.patientId,
      triageLevel: studies.triageLevel,
      triageScore: studies.triageScore,
      aiEngine: studies.aiEngine,
    })
    .from(studies)
    .where(cond)
    .limit(1);
  const study = rows[0];
  if (!study) {
    return NextResponse.json({ error: "Çalışma yok veya kurum kapsamı dışında" }, { status: 404 });
  }

  // Eşikler kurum politikasından; politika geçersizse varsayılan.
  const { policy } = await loadTriagePolicy(a.user.org);
  const decision: TriageDecision = buildTriageDecision(
    {
      id: study.id,
      studyUid: study.studyUid,
      patientId: study.patientId,
      triageLevel: study.triageLevel,
      triageScore: study.triageScore,
      aiEngine: study.aiEngine,
    },
    policy,
    { modelVersion: typeof o.modelVersion === "string" ? o.modelVersion : "" }
  );

  const res = await upsertTriageDecision(
    { ...decision, actor: { id: a.user.id, username: a.user.username, org: a.user.org }, org: a.user.org },
    scope
  );
  if (!res.ok) {
    if ("conflict" in res) {
      return NextResponse.json(
        { error: "Bu çalışma için triyaj kararı zaten kayıtlı; geçmiş kayıt değiştirilmez", existing: res.existing },
        { status: 409 }
      );
    }
    return NextResponse.json({ error: res.error }, { status: 503 });
  }
  return NextResponse.json({ decision: res.decision }, { status: 201, headers: { "Cache-Control": "no-store" } });
}
