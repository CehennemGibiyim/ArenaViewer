import { NextRequest, NextResponse } from "next/server";
import { authorize } from "@/lib/server/auth";
import { audit } from "@/lib/server/audit";
import { removeSubscription } from "@/lib/server/pushSubscriptions";
import { subscriptionTag } from "@/lib/webPush";

export const dynamic = "force-dynamic";

/**
 * Kullanıcı kendi push aboneliğini siler (a-notify).
 *
 * Gövde: `{ endpoint }` ya da `{ tag }`. Uç adresi istemciden gelir; sunucu
 * yalnız **kendi** satırını silebilir (`user_id` koşulu). Bilinmeyen uç →
 * 404 yerine 200 `{ removed:false }`: abonelik zaten yoksa istemci hatası
 * üretilmemeli (idempotent).
 */
export async function POST(req: NextRequest) {
  const a = await authorize(req);
  if ("error" in a) return a.error;
  let body: { endpoint?: string; tag?: string } = {};
  try {
    body = (await req.json()) as { endpoint?: string; tag?: string };
  } catch {
    /* gövde boş olabilir */
  }
  const tag = String(body.tag ?? "").trim() || (body.endpoint ? subscriptionTag(String(body.endpoint).trim()) : "");
  if (!tag) return NextResponse.json({ error: "tag ya da endpoint gerekli" }, { status: 400 });

  const removed = await removeSubscription(a.user.id, tag);
  await audit(a.user, "notify.push_unsubscribe", "notification", tag, { removed });
  return NextResponse.json({ ok: true, removed }, { headers: { "Cache-Control": "no-store" } });
}
