import { NextRequest, NextResponse } from "next/server";
import { authorize } from "@/lib/server/auth";
import { enterTenantScope } from "@/lib/server/tenantContext";
import { scopeForUser } from "@/lib/server/tenantRepo";
import { approveDrlHistory } from "@/lib/server/doseDrlRepo";

export const dynamic = "force-dynamic";

/**
 * DRL sürümünü ikinci kişi onayıyla işaretler.
 *
 * POST /api/dose/drl/history/:id/approve — yalnız radyolog/yönetici;
 * **kaydeden kendi sürümünü onaylayamaz** (409). Kurum kapsamı dışındaki
 * sürüm 404 döner (başka kurumun kaydı varlığını sızdırmaz).
 *
 * Dürüst sınır: onay teknik kapı **değildir** — DRL kaydedildiği anda
 * geçerlidir. Onay, «ikinci radyolog gördü» izidir; kalite panosu bekleyen
 * sürümü amber uyarıyla gösterir.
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

  const res = await approveDrlHistory({ id, actor: { id: a.user.id, username: a.user.username, org: a.user.org }, org: a.user.org });
  if (!res.ok) return NextResponse.json({ error: res.error }, { status: res.status });

  return NextResponse.json(
    { row: res.row, note: "Sürüm onaylandı; onay kaydı denetime yazıldı." },
    { headers: { "Cache-Control": "no-store" } }
  );
}
