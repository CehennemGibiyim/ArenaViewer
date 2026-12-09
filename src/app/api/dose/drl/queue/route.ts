import { NextRequest, NextResponse } from "next/server";
import { authorize } from "@/lib/server/auth";
import { enterTenantScope } from "@/lib/server/tenantContext";
import { scopeForUser } from "@/lib/server/tenantRepo";
import { loadDrlQueue } from "@/lib/server/doseDrlRepo";
import { loadDrlAssignee, loadDrlNotifyState } from "@/lib/server/doseDrlNotifyRepo";
import { drlQueueNote } from "@/lib/doseDrlQueue";

export const dynamic = "force-dynamic";

/**
 * DRL onay kuyruğu — yalnız radyolog/yönetici.
 *
 * «Onay zorunlu» modda bekleyen sürüm kimse fark etmezse kalite eşiği sessizce
 * eski değerde kalır. Bu uç bekleyenleri **yaşıyla** döner: `pending`, `mine`
 * (bu kullanıcının onaylayabilecekleri), `others` (ikinci kişi bekleyenler),
 * `stale` (3 günü aşan), `oldestDays`. Yanıt hasta/çalışma kimliği taşımaz;
 * yalnız sürüm kimliği, kaydeden adı ve sayılar döner.
 */
export async function GET(req: NextRequest) {
  const a = await authorize(req, ["yonetici", "radyolog"]);
  if ("error" in a) return a.error;
  enterTenantScope(scopeForUser(a.user)); // kurum kapsamı → bağlantı GUC'u (RLS)
  const { queue, ready } = await loadDrlQueue({ org: a.user.org, actorId: a.user.id });
  const state = await loadDrlNotifyState(a.user.org);
  return NextResponse.json(
    {
      ...queue, ready, note: drlQueueNote(queue),
      lastNotifyAt: state?.at ?? null, notifyChannels: state?.channels ?? 0,
      // Kişi bazlı atama: kuyruğun kime yönlendirildiği (yetki devri değil).
      assignee: await loadDrlAssignee(a.user.org),
    },
    { headers: { "Cache-Control": "no-store" } }
  );
}
