import { NextRequest, NextResponse } from "next/server";
import { authorize } from "@/lib/server/auth";
import { audit } from "@/lib/server/audit";
import { enterTenantScope } from "@/lib/server/tenantContext";
import { scopeForUser } from "@/lib/server/tenantRepo";
import { deleteCohort, getCohort } from "@/lib/server/cohortRepo";

export const dynamic = "force-dynamic";
type Ctx = { params: Promise<{ id: string }> };
const noStore = { "Cache-Control": "no-store" } as const;

export async function DELETE(req: NextRequest, { params }: Ctx) {
  const a = await authorize(req, ["radyolog", "yonetici"]);
  if ("error" in a) return a.error;
  const id = Number((await params).id);
  if (!Number.isInteger(id) || id <= 0) return NextResponse.json({ error: "Geçersiz kohort" }, { status: 400, headers: noStore });
  const scope = scopeForUser(a.user);
  enterTenantScope(scope);
  const cohort = await getCohort(id, scope);
  if (!cohort) return NextResponse.json({ error: "Kohort bulunamadı" }, { status: 404, headers: noStore });
  if (cohort.createdBy !== a.user.id && a.user.role !== "yonetici") {
    return NextResponse.json({ error: "Yalnız kohort sahibi veya yönetici silebilir" }, { status: 403, headers: noStore });
  }
  const ok = await deleteCohort(id, scope);
  if (!ok) return NextResponse.json({ error: "Kohort silinemedi" }, { status: 503, headers: noStore });
  await audit(a.user, "cohort.delete", "cohort", id, { name: cohort.name });
  return NextResponse.json({ ok: true }, { headers: noStore });
}
