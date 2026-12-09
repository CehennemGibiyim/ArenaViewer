import { NextRequest, NextResponse } from "next/server";
import { authorize } from "@/lib/server/auth";
import { enterTenantScope } from "@/lib/server/tenantContext";
import { scopeForUser } from "@/lib/server/tenantRepo";
import { rejectDrlHistory } from "@/lib/server/doseDrlRepo";

export const dynamic = "force-dynamic";

/**
 * DRL sürümünü **gerekçeyle** reddeder.
 *
 * POST /api/dose/drl/history/:id/reject { reason } — yalnız radyolog/yönetici;
 * kaydeden kendi sürümünü reddedemez (409), gerekçe zorunlu (400), kurum dışı
 * sürüm 404. Canlı DRL **değişmez** (red kaydı geri almaz); red gerekçesi
 * geçmişte saklanır ve `dose.drl_reject` denetimine yazılır.
 */
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const a = await authorize(req, ["yonetici", "radyolog"]);
  if ("error" in a) return a.error;
  enterTenantScope(scopeForUser(a.user)); // kurum kapsamı → bağlantı GUC'u (RLS)

  const raw = (await params).id;
  const id = /^\d+$/.test(raw) ? Number(raw) : NaN;
  if (!Number.isFinite(id) || id <= 0) {
    return NextResponse.json({ error: "Geçersiz sürüm kimliği" }, { status: 400 });
  }
  const body = (await req.json().catch(() => null)) as { reason?: unknown } | null;
  const res = await rejectDrlHistory({
    id,
    reason: typeof body?.reason === "string" ? body.reason : "",
    actor: { id: a.user.id, username: a.user.username, org: a.user.org },
    org: a.user.org,
  });
  if (!res.ok) return NextResponse.json({ error: res.error }, { status: res.status });

  return NextResponse.json(
    { row: res.row, note: "Sürüm reddedildi; canlı DRL değişmedi." },
    { headers: { "Cache-Control": "no-store" } }
  );
}
