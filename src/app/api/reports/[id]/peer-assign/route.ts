import { NextRequest, NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { reports, users } from "@/db/schema";
import { authorize } from "@/lib/server/auth";
import {
  assignmentForReport,
  createAssignment,
  dispatchAssignmentNotice,
  notifyAssignment,
  reassign,
  safeAudit,
  studyUidForReport,
} from "@/lib/server/peerAssignRepo";
import { canAssign, validateAssignment } from "@/lib/peerAssign";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

const displayName = (u: { title?: string | null; fullName: string }) => `${u.title ? u.title + " " : ""}${u.fullName}`;

/** Raporun ikinci okuma ataması (yoksa `null`). */
export async function GET(req: NextRequest, { params }: Ctx) {
  const a = await authorize(req, ["radyolog", "yonetici"]);
  if ("error" in a) return a.error;
  const id = Number((await params).id);
  const assignment = await assignmentForReport(id);
  return NextResponse.json({ assignment }, { headers: { "cache-control": "no-store" } });
}

/**
 * Örneklenen raporu **başka bir hekime** ikinci okuma olarak atar (d-peer).
 *
 * Kurallar `src/lib/peerAssign.ts` içinde (kendine/rapora yazana atanamaz, tek
 * bekleyen atama). Atama bildirimi zil listesine yazılır; bildirim yazılamazsa
 * atama **yine** geçerlidir ve denetimde `notified: false` görünür.
 */
export async function POST(req: NextRequest, { params }: Ctx) {
  const a = await authorize(req, ["radyolog", "yonetici"]);
  if ("error" in a) return a.error;
  const id = Number((await params).id);
  if (!Number.isInteger(id) || id <= 0) return NextResponse.json({ error: "Geçersiz rapor" }, { status: 400 });

  const r = (await db.select({ status: reports.status, createdBy: reports.createdBy }).from(reports).where(eq(reports.id, id)).limit(1))[0];
  if (!r) return NextResponse.json({ error: "Rapor bulunamadı" }, { status: 404 });
  if (r.status !== "onaylandi") return NextResponse.json({ error: "İkinci okuma ataması yalnız onaylı rapora yapılır" }, { status: 409 });

  const existing = await assignmentForReport(id);
  const gate = canAssign(existing?.status);
  if (!gate.ok) return NextResponse.json({ error: gate.reason }, { status: 409 });

  const v = validateAssignment(await req.json().catch(() => null), { actorId: a.user.id, authorId: r.createdBy ?? null });
  if (!v.ok) return NextResponse.json({ error: v.error }, { status: 400 });

  const target = (await db.select({ id: users.id, fullName: users.fullName, title: users.title, role: users.role, active: users.active })
    .from(users).where(eq(users.id, v.value.assignedTo)).limit(1))[0];
  if (!target || !target.active) return NextResponse.json({ error: "Hedef hesap bulunamadı veya pasif" }, { status: 400 });
  if (target.role !== "radyolog" && target.role !== "yonetici") return NextResponse.json({ error: "İkinci okuma yalnız radyolog/yöneticiye atanır" }, { status: 400 });

  const payload = {
    assignedTo: target.id,
    assignedToName: displayName(target),
    assignedBy: a.user.id,
    assignedByName: displayName(a.user),
    note: v.value.note,
  };
  // İptal edilmiş atama varsa **aynı satır** yeniden açılır (rapor başına tek satır).
  const created = existing
    ? await reassign(existing.id, payload).catch(() => null)
    : await createAssignment({ reportId: id, ...payload }).catch(() => null);
  if (!created) return NextResponse.json({ error: "Atama kaydedilemedi (şema/yarış)" }, { status: 409 });

  const uid = await studyUidForReport(id);
  const notified = await notifyAssignment({
    reportId: id,
    studyUid: uid,
    assignedToName: created.assignedToName,
    byName: created.assignedByName,
    note: created.note,
  });
  // Dış kanallar (e-posta/SMS/webhook): tanımlı kanal yoksa no-op; hata atamayı düşürmez.
  const dispatched = await dispatchAssignmentNotice({
    reportId: id,
    studyUid: uid,
    assignedToName: created.assignedToName,
    byName: created.assignedByName,
  });
  await safeAudit(a.user, "report.peer_assign", id, {
    assignmentId: created.id,
    assignedTo: created.assignedTo,
    notified,
    dispatched,
    // Hasta kimliği/not içeriği denetime yazılmaz; yalnız uzunluk.
    noteLength: created.note.length,
  });
  const channelOk = Number(dispatched.ok ?? 0);
  const channelCount = Number(dispatched.channels ?? 0);
  return NextResponse.json(
    { ok: true, assignment: created, notified, dispatched: { channels: channelCount, ok: channelOk } },
    { status: 201 }
  );
}
