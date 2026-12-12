import { NextRequest, NextResponse } from "next/server";
import { authorize } from "@/lib/server/auth";
import { listSubscriptions, subscriptionSummary } from "@/lib/server/pushSubscriptions";
import { loadVapidConfig, loadPushSettings } from "@/lib/server/webPushSender";
import { PUSH_LIMITS, pushReadiness } from "@/lib/pushAlerts";

export const dynamic = "force-dynamic";

/**
 * Kullanıcının push durumu (a-notify).
 *
 * Dönen: VAPID tanımlı mı, açık anahtar (tarayıcı aboneliği için gerekli),
 * kullanıcının abonelikleri (**uç adresi yok** — yalnız tag/etiket/sayaç),
 * kurum toplamı ve **dürüst sınırlar**.
 *
 * `readiness.reason` yöneticiye "neden push gitmiyor" sorusunun cevabını verir;
 * "abonelik var" demek teslim garantisi değildir, hazırlık ayrıca raporlanır.
 */
export async function GET(req: NextRequest) {
  const a = await authorize(req);
  if ("error" in a) return a.error;

  const vapid = await loadVapidConfig();
  const settings = await loadPushSettings();
  const [subs, summary] = await Promise.all([listSubscriptions(a.user.id), subscriptionSummary()]);
  const readiness = pushReadiness({
    hasVapid: vapid.ok,
    enabled: settings.enabled,
    activeSubscriptions: summary.active,
  });

  return NextResponse.json({
    vapidConfigured: vapid.ok,
    publicKey: vapid.ok && vapid.config ? vapid.config.publicKey : "",
    vapidErrors: vapid.ok ? [] : vapid.errors,
    settings,
    subscriptions: subs,
    summary,
    readiness,
    limits: PUSH_LIMITS,
  }, { headers: { "Cache-Control": "no-store" } });
}
