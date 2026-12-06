import { NextRequest, NextResponse } from "next/server";
import { authorize } from "@/lib/server/auth";
import { loadDrlQueue } from "@/lib/server/doseDrlRepo";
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
  const { queue, ready } = await loadDrlQueue({ org: a.user.org, actorId: a.user.id });
  return NextResponse.json(
    { ...queue, ready, note: drlQueueNote(queue) },
    { headers: { "Cache-Control": "no-store" } }
  );
}
