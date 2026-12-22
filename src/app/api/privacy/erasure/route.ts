import { NextRequest, NextResponse } from "next/server";
import { authorize } from "@/lib/server/auth";
import { createErasureRequest, erasureRowsWithNames } from "@/lib/server/erasureRepo";
import { enterTenantScope } from "@/lib/server/tenantContext";
import { scopeForUser } from "@/lib/server/tenantRepo";
import { canDecideErasure } from "@/lib/erasurePolicy";

export const dynamic = "force-dynamic";

/**
 * Veri sahibi silme/anonimleştirme başvuruları (t-privacy).
 *
 * - `GET`: yönetici kurumundaki tüm başvuruları; diğer roller **yalnız kendi**
 *   açtığı başvuruların durumunu görür (hasta kimliği listesi sızdırılmaz).
 * - `POST`: başvuru açar (gerekçe zorunlu, en az 10 karakter).
 */
export async function GET(req: NextRequest) {
  // KVKK başvurusu klinik kayıt sahibi rollerin işidir; teknisyen liste göremez.
  const a = await authorize(req, ["radyolog", "yonetici"]);
  if ("error" in a) return a.error;
  const scope = scopeForUser(a.user);
  enterTenantScope(scope);
  const isAdmin = canDecideErasure(a.user.role);
  const rows = await erasureRowsWithNames(scope, 200);
  const visible = isAdmin ? rows : rows.filter((r) => r.requestedBy === a.user.id);
  return NextResponse.json({ rows: visible, canDecide: isAdmin });
}

export async function POST(req: NextRequest) {
  const a = await authorize(req, ["radyolog", "yonetici"]);
  if ("error" in a) return a.error;
  enterTenantScope(scopeForUser(a.user));
  const body = await req.json().catch(() => null);
  const r = await createErasureRequest(a.user, body);
  if (!r.ok) return NextResponse.json({ error: r.error }, { status: 400 });
  return NextResponse.json({ ok: true, id: r.id, duplicate: r.duplicate,
    note: r.duplicate ? "Bu hasta için açık bir başvuru var; yönetici kararı bekleniyor." : "Başvuru kaydedildi; karar yönetici tarafından verilir." }, { status: r.duplicate ? 200 : 201 });
}
