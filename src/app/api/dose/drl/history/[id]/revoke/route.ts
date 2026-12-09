import { NextRequest, NextResponse } from "next/server";
import { authorize } from "@/lib/server/auth";
import { enterTenantScope } from "@/lib/server/tenantContext";
import { scopeForUser } from "@/lib/server/tenantRepo";
import { revokeDrlHistory } from "@/lib/server/doseDrlRepo";

export const dynamic = "force-dynamic";

/**
 * Onaylanmış DRL sürümünün **onayını geri alır**.
 *
 * POST /api/dose/drl/history/:id/revoke { reason } — yalnız radyolog/yönetici.
 *
 * - Gerekçe zorunlu (3–300), yoksa 400.
 * - Yalnız `onaylandi` sürüm geri alınabilir (409), kurum dışı sürüm 404.
 * - Bu sürümden daha yeni onaylı sürüm varsa 409 (canlı DRL ondan geliyor).
 * - Canlı DRL **önceki parse edilebilir onaylı sürüme** döner; önceki yoksa
 *   kurum anahtarı silinir (`liveCleared: true`) — eski değerde bırakıp
 *   «onaylı sürüm yok» demek yalan olurdu. Yazılamazsa geri alma iptal (503).
 * - Denetim `dose.drl_revoke`; hasta verisi yok.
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
  const res = await revokeDrlHistory({
    id,
    reason: typeof body?.reason === "string" ? body.reason : "",
    actor: { id: a.user.id, username: a.user.username, org: a.user.org },
    org: a.user.org,
  });
  if (!res.ok) return NextResponse.json({ error: res.error }, { status: res.status });

  return NextResponse.json(
    {
      row: res.row,
      restoredFromId: res.restoredFromId,
      liveCleared: res.liveCleared,
      note: res.liveCleared
        ? "Onay geri alındı; canlı kurum DRL'si silindi (genel/örnek değerlere düşüldü)."
        : `Onay geri alındı; canlı DRL önceki onaylı sürüme (#${res.restoredFromId}) döndü.`,
    },
    { headers: { "Cache-Control": "no-store" } }
  );
}
