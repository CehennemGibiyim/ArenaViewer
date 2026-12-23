import { NextRequest, NextResponse } from "next/server";
import { audit } from "@/lib/server/audit";
import { authorize } from "@/lib/server/auth";
import { deleteShareImages, revokeShare } from "@/lib/server/shareRepo";
import { enterTenantScope } from "@/lib/server/tenantContext";
import { scopeForUser } from "@/lib/server/tenantRepo";

export const dynamic = "force-dynamic";

/**
 * Bağlantıyı kapatır: oluşturan kullanıcı ya da yönetici.
 * Görüntü paylaşımında **blob da silinir** — kapalı bağlantının görüntüsü depoda kalmaz.
 */
export async function DELETE(req: NextRequest, { params }: { params: Promise<{ token: string }> }) {
  const a = await authorize(req, ["radyolog", "yonetici"]);
  if ("error" in a) return a.error;
  const token = (await params).token;
  if (!/^[0-9a-f]{48}$/.test(token)) return NextResponse.json({ error: "Geçersiz bağlantı" }, { status: 400 });
  const scope = scopeForUser(a.user);
  enterTenantScope(scope); // kurum kapsamı → bağlantı GUC'u (RLS)
  const r = await revokeShare(token, a.user, scope);
  if (!r.ok) return NextResponse.json({ error: r.error }, { status: r.status });
  const imagesDeleted = r.row.kind === "image";
  if (imagesDeleted) await deleteShareImages(token);
  await audit(a.user, "share.revoke", "share", token.slice(0, 8), { alreadyClosed: r.alreadyClosed, imagesDeleted });
  return NextResponse.json({ ok: true, revoked: true, imagesDeleted });
}
