import { NextRequest, NextResponse } from "next/server";
import { authorize } from "@/lib/server/auth";
import { audit } from "@/lib/server/audit";
import { saveSubscription } from "@/lib/server/pushSubscriptions";
import { loadVapidConfig } from "@/lib/server/webPushSender";
import { subscriptionLabel } from "@/lib/pushAlerts";
import { keyFingerprint, normalizeSubscription, subscriptionTag, validateSubscription } from "@/lib/webPush";

export const dynamic = "force-dynamic";

/**
 * Push aboneliği kaydı (a-notify).
 *
 * Tarayıcı `PushSubscription.toJSON()` gövdesini yollar. Uç adresi **bearer
 * sırdır**: yanıtta geri dönmez, denetime yazılmaz; kimlik olarak 12 hex `tag`
 * kullanılır. VAPID tanımlı değilse kayıt anlamsızdır (gönderim yapılamaz),
 * bu yüzden 409 ile açıkça reddedilir.
 *
 * Herhangi bir oturum açmış kullanıcı kendi cihazını kaydedebilir; kayıt
 * kişiye bağlıdır (`user_id`), kurum bağlamı oturumdan gelir.
 */
export async function POST(req: NextRequest) {
  const a = await authorize(req);
  if ("error" in a) return a.error;

  const vapid = await loadVapidConfig();
  if (!vapid.ok) {
    return NextResponse.json({
      error: "Push yapılandırılmamış: VAPID anahtarları tanımlı değil",
      vapidConfigured: false,
    }, { status: 409 });
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "geçersiz JSON" }, { status: 400 });
  }
  const norm = normalizeSubscription(body);
  if (!norm.ok) {
    return NextResponse.json({ error: "abonelik geçersiz", details: norm.errors }, { status: 400 });
  }
  const check = validateSubscription(norm.sub);
  if (!check.ok) {
    return NextResponse.json({ error: "abonelik geçersiz", details: check.errors }, { status: 400 });
  }

  const tag = subscriptionTag(norm.sub.endpoint);
  const keyFp = keyFingerprint(norm.sub.p256dh, norm.sub.auth);
  const result = await saveSubscription({
    userId: a.user.id,
    username: a.user.username,
    org: a.user.org ?? "",
    tag,
    endpoint: norm.sub.endpoint,
    p256dh: norm.sub.p256dh,
    auth: norm.sub.auth,
    label: subscriptionLabel(req.headers.get("user-agent") ?? ""),
    keyFp,
  });

  if (result === "ddl-yok") {
    return NextResponse.json({
      error: "Veritabanı şeması güncellenemedi; push aboneliği kalıcı saklanamıyor",
    }, { status: 503 });
  }
  if (result === "hata") {
    return NextResponse.json({ error: "abonelik kaydedilemedi" }, { status: 500 });
  }

  await audit(a.user, "notify.push_subscribe", "notification", tag, {
    action: result, label: subscriptionLabel(req.headers.get("user-agent") ?? ""), keyFp,
  });
  // Uç/anahtar dönmez — yalnız kimlik ve durum.
  return NextResponse.json({ ok: true, tag, result }, { headers: { "Cache-Control": "no-store" } });
}
