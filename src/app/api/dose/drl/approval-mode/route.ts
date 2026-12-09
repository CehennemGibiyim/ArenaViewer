import { NextRequest, NextResponse } from "next/server";
import { authorize } from "@/lib/server/auth";
import { enterTenantScope } from "@/lib/server/tenantContext";
import { scopeForUser } from "@/lib/server/tenantRepo";
import { loadApprovalMode, saveApprovalMode } from "@/lib/server/doseDrlRepo";
import { DRL_APPROVAL_MODES, parseApprovalMode } from "@/lib/doseDrl";

export const dynamic = "force-dynamic";

/**
 * Kurum DRL onay politikası.
 *
 * GET — oturumlu herkes (panel hangi modda olduğunu bilmeli).
 * PUT — yalnız radyolog/yönetici. `izin`: kayıt hemen geçerli (varsayılan);
 *       `zorunlu`: kayıt onaya gider, canlı DRL onayla yazılır ve **ikinci bir
 *       kişi şarttır**. Değişiklik `dose.drl_approval_mode` denetimine yazılır.
 */
export async function GET(req: NextRequest) {
  const a = await authorize(req);
  if ("error" in a) return a.error;
  enterTenantScope(scopeForUser(a.user)); // kurum kapsamı → bağlantı GUC'u (RLS)
  return NextResponse.json(
    { mode: await loadApprovalMode(a.user.org), modes: DRL_APPROVAL_MODES },
    { headers: { "Cache-Control": "no-store" } }
  );
}

export async function PUT(req: NextRequest) {
  const a = await authorize(req, ["yonetici", "radyolog"]);
  if ("error" in a) return a.error;
  enterTenantScope(scopeForUser(a.user)); // kurum kapsamı → bağlantı GUC'u (RLS)
  const body = (await req.json().catch(() => null)) as { mode?: unknown } | null;
  const mode = parseApprovalMode(body?.mode);
  if (!mode) return NextResponse.json({ error: "Geçersiz mod (izin | zorunlu)" }, { status: 400 });
  const ok = await saveApprovalMode({ mode, actor: { id: a.user.id, username: a.user.username, org: a.user.org }, org: a.user.org });
  if (!ok) return NextResponse.json({ error: "Onay politikası yazılamadı" }, { status: 503 });
  return NextResponse.json(
    {
      mode,
      note: mode === "zorunlu"
        ? "Kayıtlar onaya gider. Bu modda onay için ikinci bir radyolog gerekir; bekleyen sürüm kalite oranına girmez."
        : "Kayıtlar hemen geçerli olur; onay yalnız gözden geçirme izi olarak tutulur.",
    },
    { headers: { "Cache-Control": "no-store" } }
  );
}
