import { NextRequest, NextResponse } from "next/server";
import { audit } from "@/lib/server/audit";
import { cronAuth } from "@/lib/server/cronAuth";
import { parseEscalationTarget, runCloseLoopSweep } from "@/lib/server/closeLoopSweep";
import { sweepDrlQueueNotify } from "@/lib/server/doseDrlNotifyRepo";
import { withTenantScope } from "@/lib/server/tenantContext";
import { systemTenantScope } from "@/lib/tenant";

export const dynamic = "force-dynamic";

/**
 * Kapanış döngüsü taraması — ZAMANLANMIŞ giriş noktası (d-close-loop).
 *
 * Neden ayrı uç: eskalasyon/hatırlatma yalnız birinin zil düğmesine basmasına
 * bağlı olamaz. Bu uç bir cron/zamanlayıcı (systemd timer, k8s CronJob, HBYS
 * zamanlayıcısı, `npm run sweep:close-loop`) tarafından çağrılır.
 *
 * Kimlik doğrulama iki yoldan biriyle:
 *  1. `Authorization: Bearer <CRON_SECRET>` — sabit zamanlı karşılaştırma.
 *     `CRON_SECRET` tanımlı değilse bu yol KAPALIDIR (varsayılan parolasız
 *     zamanlayıcı yoktur: düşük yetkili bir bağlantı noktası açmayalım).
 *  2. Oturum çerezi + `radyolog`/`yonetici` rolü (elle tetikleme).
 *
 * Aynı turda **DRL onay kuyruğu** da taranır: bekleyen sürümü olan kurumların
 * kuyruğu, kurumun bildirim kanallarına iletilir (`sweepDrlQueueNotify`). Tekrar
 * koruması orada: aynı sürüm kümesi 24 saat, her durumda 60 dakika. `dryRun`
 * bu iletimi de kapatır.
 *
 * Yanıt kişisel veri içermez: yalnız sayaçlar ve bildirim kimlikleri.
 */
export async function POST(req: NextRequest) {
  // Kimlik kapısı tek modülde (`server/cronAuth`): Bearer CRON_SECRET ya da
  // hesap modunda radyolog/yönetici oturumu. Demo modu oturum yolunu kapatır.
  const gate = await cronAuth(req);
  if (!gate.ok) return NextResponse.json({ error: gate.error }, { status: gate.status });
  const actor = gate.actor;

  const body = (await req.json().catch(() => ({}))) as {
    escalationRole?: string;
    escalationContact?: string;
    dryRun?: boolean;
  };
  const target = parseEscalationTarget(body);
  if (!target.ok) return NextResponse.json({ error: target.error }, { status: 400 });

  const result = await runCloseLoopSweep({
    target: target.target,
    actor: actor ? { id: actor.id, username: actor.username, fullName: actor.fullName } : null,
    dispatch: body.dryRun !== true,
  });
  // DRL onay kuyruğu: yalnız gerçek turda (dryRun'da dış çağrı yapılmaz).
  const drlQueue = body.dryRun === true
    ? { orgs: 0, sent: 0, ok: 0, skipped: [], failed: 0 }
    : await withTenantScope(systemTenantScope(), () => sweepDrlQueueNotify());
  await audit(
    actor ?? { id: null, username: "cron" },
    "notify.sweep",
    "notification",
    0,
    {
      escalated: result.escalated, reminded: result.reminded, followupAlerts: result.followupAlerts,
      overdue: result.overdue, via: gate.via,
      drlOrgs: drlQueue.orgs, drlSent: drlQueue.sent, drlOk: drlQueue.ok, drlFailed: drlQueue.failed,
    },
  );
  return NextResponse.json({
    ok: true,
    scanned: result.scanned,
    overdue: result.overdue,
    escalated: result.escalated,
    reminded: result.reminded,
    followupAlerts: result.followupAlerts,
    sent: result.sent,
    drlQueue: { orgs: drlQueue.orgs, sent: drlQueue.sent, ok: drlQueue.ok, failed: drlQueue.failed },
  });
}

/** Sağlık/zamanlayıcı kontrolü: uç ayakta mı ve zamanlanmış yol açık mı. */
export async function GET() {
  return NextResponse.json({
    ok: true,
    cronConfigured: (process.env.CRON_SECRET ?? "").trim().length > 0,
    hint: "POST /api/notifications/sweep çağırın (Bearer CRON_SECRET veya radyolog/yonetici oturumu).",
  });
}
