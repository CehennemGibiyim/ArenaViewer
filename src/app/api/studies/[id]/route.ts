import { NextRequest, NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { storedFiles, studies } from "@/db/schema";
import { authorize } from "@/lib/server/auth";
import { enterTenantScope } from "@/lib/server/tenantContext";
import { canAccessStudyId, scopeForUser } from "@/lib/server/tenantRepo";
import { can } from "@/lib/rbac";
import { audit } from "@/lib/server/audit";
import { fileStorage } from "@/lib/server/storage";

export const dynamic = "force-dynamic";
const STATUSES = ["bekliyor", "okunuyor", "taslak", "onayli"];
type Ctx = { params: Promise<{ id: string }> };
/** Olmayan ve başka kurumdaki çalışma aynı yanıtı alır (varlık sızdırmaz). */
const notFound = () => NextResponse.json({ error: "Çalışma bulunamadı" }, { status: 404 });

export async function PATCH(req: NextRequest, { params }: Ctx) {
  const a = await authorize(req);
  if ("error" in a) return a.error;
  const scope = scopeForUser(a.user);
  enterTenantScope(scope); // kurum kapsamı → bağlantı GUC'u (RLS)
  const id = Number((await params).id);
  if (!Number.isInteger(id) || id <= 0 || !(await canAccessStudyId(id, scope))) return notFound();
  const b = (await req.json().catch(() => ({}))) as Record<string, unknown>;
  const set: Partial<typeof studies.$inferInsert> = { updatedAt: new Date() };
  const changed: string[] = [];
  const canAssign = can(a.user.role, "study.assign");

  if (typeof b.workStatus === "string") {
    if (!STATUSES.includes(b.workStatus)) return NextResponse.json({ error: "Geçersiz durum" }, { status: 400 });
    if (b.workStatus === "onayli" && !canAssign) return NextResponse.json({ error: "Yetkiniz yok" }, { status: 403 });
    set.workStatus = b.workStatus; changed.push("workStatus");
  }
  if ("assignTo" in b) {
    if (!canAssign) return NextResponse.json({ error: "Atama için yetkiniz yok" }, { status: 403 });
    set.assignedTo = b.assignTo === "me" ? a.user.id : typeof b.assignTo === "number" ? b.assignTo : null;
    changed.push("assignedTo");
  }
  if (changed.length === 0) return NextResponse.json({ error: "Değişiklik yok" }, { status: 400 });
  const updated = await db.update(studies).set(set).where(eq(studies.id, id)).returning({ id: studies.id });
  if (updated.length === 0) return notFound();
  await audit(a.user, "study.update", "study", id, { fields: changed, ...(set.assignedTo !== undefined ? { assignedTo: set.assignedTo } : {}), ...(set.workStatus ? { workStatus: set.workStatus } : {}) });
  return NextResponse.json({ ok: true });
}

export async function DELETE(req: NextRequest, { params }: Ctx) {
  const a = await authorize(req, ["yonetici"]);
  if ("error" in a) return a.error;
  const scope = scopeForUser(a.user);
  enterTenantScope(scope); // kurum kapsamı → bağlantı GUC'u (RLS)
  const id = Number((await params).id);
  if (!Number.isInteger(id) || id <= 0 || !(await canAccessStudyId(id, scope))) return notFound();
  const files = await db.select({ p: storedFiles.path }).from(storedFiles).where(eq(storedFiles.studyId, id));
  const deleted = await db.delete(studies).where(eq(studies.id, id)).returning({ id: studies.id });
  if (deleted.length === 0) return notFound();
  // Önce kayıt, sonra dosya: silinemeyen dosya kaydı olmayan şifreli bir artıktır;
  // tersi, listede duran ama açılamayan bir çalışma bırakırdı. Sayı kullanıcıya döner.
  let failed = 0;
  for (const f of files) await fileStorage().delete(f.p).catch(() => { failed++; });
  await audit(a.user, "study.delete", "study", id, { files: files.length, ...(failed ? { filesNotDeleted: failed } : {}) });
  return NextResponse.json({ ok: true, files: files.length, filesNotDeleted: failed });
}
