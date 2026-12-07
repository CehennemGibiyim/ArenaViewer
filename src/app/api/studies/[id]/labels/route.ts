import { NextRequest, NextResponse } from "next/server";
import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { studies } from "@/db/schema";
import { authorize } from "@/lib/server/auth";
import { audit } from "@/lib/server/audit";
import { enterTenantScope } from "@/lib/server/tenantContext";
import { scopeForUser, studyOrgCondition } from "@/lib/server/tenantRepo";
import { STUDY_LABEL_DEFS, isStudyLabelId, studyLabelDef, type StudyLabelAction } from "@/lib/studyLabels";
import { mutateStudyLabel, readStudyLabels } from "@/lib/server/studyLabelRepo";

export const dynamic = "force-dynamic";
type Ctx = { params: Promise<{ id: string }> };

const noStore = { "Cache-Control": "no-store" } as const;

/** Çalışma, kullanıcının kurum kapsamında mı? Görünmüyorsa varlık sızıntısı olmasın diye 404. */
async function visibleStudy(req: NextRequest, idRaw: string) {
  const a = await authorize(req);
  if ("error" in a) return { error: a.error };
  const id = Number(idRaw);
  if (!Number.isInteger(id) || id <= 0) return { error: NextResponse.json({ error: "Geçersiz çalışma" }, { status: 400 }) };
  const scope = scopeForUser(a.user);
  enterTenantScope(scope);
  if (scope.mode === "yok") return { error: NextResponse.json({ error: "Çalışma bulunamadı" }, { status: 404 }) };
  const orgCond = studyOrgCondition(scope);
  const cond = orgCond ? and(eq(studies.id, id), orgCond) : eq(studies.id, id);
  const rows = await db.select({ id: studies.id }).from(studies).where(cond).limit(1);
  if (!rows.length) return { error: NextResponse.json({ error: "Çalışma bulunamadı" }, { status: 404 }) };
  return { a, id };
}

export async function GET(req: NextRequest, { params }: Ctx) {
  const v = await visibleStudy(req, (await params).id);
  if ("error" in v) return v.error;
  const snapshot = await readStudyLabels(v.id);
  if (!snapshot) return NextResponse.json({ error: "Etiket deposu kullanılamıyor" }, { status: 503, headers: noStore });
  return NextResponse.json(
    { ok: true, studyId: v.id, version: snapshot.state.version, labels: snapshot.state.labels, lastChangedAt: snapshot.state.lastChangedAt, lastChangedBy: snapshot.state.lastChangedBy, history: snapshot.history,
      vocabulary: STUDY_LABEL_DEFS },
    { headers: noStore },
  );
}

async function mutate(req: NextRequest, idRaw: string, action: StudyLabelAction, bodyLabelId?: unknown) {
  // Etiket yazmak klinik iş akışı kaydıdır: teknisyen/araştırmacı yazamaz.
  const a = await authorize(req, ["radyolog", "yonetici"]);
  if ("error" in a) return a.error;
  const id = Number(idRaw);
  if (!Number.isInteger(id) || id <= 0) return NextResponse.json({ error: "Geçersiz çalışma" }, { status: 400 });
  const labelId = typeof bodyLabelId === "string" ? bodyLabelId : "";
  if (!isStudyLabelId(labelId)) return NextResponse.json({ error: "Geçersiz etiket" }, { status: 400 });
  const scope = scopeForUser(a.user);
  enterTenantScope(scope);
  if (scope.mode === "yok") return NextResponse.json({ error: "Çalışma bulunamadı" }, { status: 404 });
  const orgCond = studyOrgCondition(scope);
  const cond = orgCond ? and(eq(studies.id, id), orgCond) : eq(studies.id, id);
  const rows = await db.select({ id: studies.id }).from(studies).where(cond).limit(1);
  if (!rows.length) return NextResponse.json({ error: "Çalışma bulunamadı" }, { status: 404 });

  const r = await mutateStudyLabel({ studyId: id, labelId, action, authorId: a.user.id, authorName: a.user.fullName });
  if (!r) return NextResponse.json({ error: "Etiket deposu kullanılamıyor" }, { status: 503, headers: noStore });
  if (r.changed) {
    await audit(a.user, action === "ekle" ? "study.label_add" : "study.label_remove", "study", id, {
      labelId, version: r.snapshot.state.version,
    });
  } else if (r.reason === "limit") {
    return NextResponse.json({ error: "Etiket geçmişi sınırına ulaşıldı; yeni kayıt için yöneticiye başvurun", code: "limit" }, { status: 409, headers: noStore });
  }
  return NextResponse.json(
    { ok: true, changed: r.changed, reason: r.reason ?? null, studyId: id, version: r.snapshot.state.version,
      labels: r.snapshot.state.labels, history: r.snapshot.history, label: studyLabelDef(labelId)?.label ?? labelId },
    { headers: noStore },
  );
}

export async function POST(req: NextRequest, { params }: Ctx) {
  const b = (await req.json().catch(() => ({}))) as { labelId?: unknown };
  return mutate(req, (await params).id, "ekle", b.labelId);
}

export async function DELETE(req: NextRequest, { params }: Ctx) {
  const labelId = req.nextUrl.searchParams.get("labelId") ?? "";
  return mutate(req, (await params).id, "kaldir", labelId);
}
