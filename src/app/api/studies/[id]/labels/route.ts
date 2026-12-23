import { NextRequest, NextResponse } from "next/server";
import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { studies } from "@/db/schema";
import { authorize } from "@/lib/server/auth";
import { audit } from "@/lib/server/audit";
import { enterTenantScope } from "@/lib/server/tenantContext";
import { scopeForUser, studyOrgCondition } from "@/lib/server/tenantRepo";
import { isKnownLabelId, labelDefIn, type StudyLabelAction } from "@/lib/studyLabels";
import {
  dispatchLabelNotice,
  mutateStudyLabel,
  notifyLabelAdded,
  readStudyLabels,
  studyForLabelNotify,
} from "@/lib/server/studyLabelRepo";
import { vocabularyForOrg } from "@/lib/server/studyLabelVocabularyRepo";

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
  return { a, id, scope };
}

export async function GET(req: NextRequest, { params }: Ctx) {
  const v = await visibleStudy(req, (await params).id);
  if ("error" in v) return v.error;
  enterTenantScope(v.scope); // yardımcının içinde bildirilen kapsam buraya dönmez
  // Sözlük yerleşik **ve** kuruma özel etiketleri taşır; katlama bununla yapılır.
  const vocabulary = await vocabularyForOrg(v.a.user.org ?? "");
  const snapshot = await readStudyLabels(v.id, vocabulary);
  if (!snapshot) return NextResponse.json({ error: "Etiket deposu kullanılamıyor" }, { status: 503, headers: noStore });
  return NextResponse.json(
    { ok: true, studyId: v.id, version: snapshot.state.version, labels: snapshot.state.labels, lastChangedAt: snapshot.state.lastChangedAt, lastChangedBy: snapshot.state.lastChangedBy, history: snapshot.history,
      vocabulary },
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
  const scope = scopeForUser(a.user);
  enterTenantScope(scope); // sözlükten önce: RLS altında kuruma özel etiketler görünmezdi
  const vocabulary = await vocabularyForOrg(a.user.org ?? "");
  if (!isKnownLabelId(labelId, vocabulary)) return NextResponse.json({ error: "Geçersiz etiket" }, { status: 400 });
  if (scope.mode === "yok") return NextResponse.json({ error: "Çalışma bulunamadı" }, { status: 404 });
  const orgCond = studyOrgCondition(scope);
  const cond = orgCond ? and(eq(studies.id, id), orgCond) : eq(studies.id, id);
  const rows = await db.select({ id: studies.id }).from(studies).where(cond).limit(1);
  if (!rows.length) return NextResponse.json({ error: "Çalışma bulunamadı" }, { status: 404 });

  const r = await mutateStudyLabel({
    studyId: id, labelId, action, authorId: a.user.id, authorName: a.user.fullName, defs: vocabulary,
  });
  if (!r) return NextResponse.json({ error: "Etiket deposu kullanılamıyor" }, { status: 503, headers: noStore });

  // Ekleme bildirimi (h-label kalanı): yalnız yüksek/orta önemli etiketlerde
  // (acil, ikinci okuma) zil + tanımlı dış kanallar. Mesaj kimliksizdir.
  let notified: boolean | undefined;
  let dispatched: Record<string, unknown> | undefined;
  if (r.changed && action === "ekle") {
    const info = await studyForLabelNotify(id);
    if (info) {
      const labelText = labelDefIn(labelId, vocabulary)?.label ?? labelId;
      notified = await notifyLabelAdded({
        studyUid: info.studyUid, modality: info.modality, labelId, label: labelText, byName: a.user.fullName,
      });
      dispatched = await dispatchLabelNotice({
        studyUid: info.studyUid, modality: info.modality, labelId, label: labelText, byName: a.user.fullName,
      });
    }
  }

  if (r.changed) {
    await audit(a.user, action === "ekle" ? "study.label_add" : "study.label_remove", "study", id, {
      labelId, version: r.snapshot.state.version,
      ...(notified === undefined ? {} : { notified }),
      ...(dispatched ? { dispatched } : {}),
    });
  } else if (r.reason === "limit") {
    return NextResponse.json({ error: "Etiket geçmişi sınırına ulaşıldı; yeni kayıt için yöneticiye başvurun", code: "limit" }, { status: 409, headers: noStore });
  }
  return NextResponse.json(
    { ok: true, changed: r.changed, reason: r.reason ?? null, studyId: id, version: r.snapshot.state.version,
      labels: r.snapshot.state.labels, history: r.snapshot.history,
      label: labelDefIn(labelId, vocabulary)?.label ?? labelId,
      vocabulary,
      ...(notified === undefined ? {} : { notified, dispatched }) },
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
