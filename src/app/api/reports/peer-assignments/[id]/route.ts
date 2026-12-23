import { NextRequest, NextResponse } from "next/server";
import { authorize } from "@/lib/server/auth";
import { closeAssignment, safeAudit } from "@/lib/server/peerAssignRepo";
import { enterTenantScope } from "@/lib/server/tenantContext";
import { scopeForUser } from "@/lib/server/tenantRepo";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

/**
 * Atamayı kapatır: `tamamlandi` (rapor okundu) veya `iptal` (atama geri alındı).
 *
 * Hedef hekim kendi atamasını kapatabilir; yönetici herkesinkini. Yalnız
 * `bekliyor` satırlar kapanır (kapanmış atama 409). İptal satırı **silinmez**.
 */
export async function PATCH(req: NextRequest, { params }: Ctx) {
  const a = await authorize(req, ["radyolog", "yonetici"]);
  if ("error" in a) return a.error;
  const id = Number((await params).id);
  if (!Number.isInteger(id) || id <= 0) return NextResponse.json({ error: "Geçersiz atama" }, { status: 400 });

  const body = (await req.json().catch(() => null)) as { status?: unknown } | null;
  const status = body?.status;
  if (status !== "tamamlandi" && status !== "iptal") {
    return NextResponse.json({ error: "status 'tamamlandi' veya 'iptal' olmalı" }, { status: 400 });
  }

  const isAdmin = a.user.role === "yonetici";
  const scope = scopeForUser(a.user);
  enterTenantScope(scope); // kurum kapsamı → bağlantı GUC'u (RLS)
  const updated = await closeAssignment(id, status, { scope, ...(isAdmin ? {} : { assignedTo: a.user.id }) });
  if (!updated) {
    return NextResponse.json(
      { error: isAdmin ? "Atama bulunamadı ya da zaten kapanmış" : "Bu atama size ait değil ya da zaten kapanmış" },
      { status: 409 }
    );
  }
  await safeAudit(a.user, status === "iptal" ? "report.peer_assign_cancel" : "report.peer_assign_done", updated.reportId, {
    assignmentId: updated.id,
  });
  return NextResponse.json({ ok: true, assignment: updated });
}
