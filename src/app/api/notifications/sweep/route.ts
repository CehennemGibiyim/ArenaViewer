import { NextRequest, NextResponse } from "next/server";
import { timingSafeEqual } from "node:crypto";
import { authRequired, authorize } from "@/lib/server/auth";
import { audit } from "@/lib/server/audit";
import { parseEscalationTarget, runCloseLoopSweep } from "@/lib/server/closeLoopSweep";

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
 * Yanıt kişisel veri içermez: yalnız sayaçlar ve bildirim kimlikleri.
 */
export async function POST(req: NextRequest) {
  const secret = (process.env.CRON_SECRET ?? "").trim();
  const bearer = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "").trim();

  let actor: { id: number; username: string; fullName: string } | null = null;
  let authorized = false;

  if (secret && bearer) {
    const a = Buffer.from(bearer);
    const b = Buffer.from(secret);
    // Uzunluk farkı erken döner; içerik karşılaştırması sabit zamanlıdır.
    authorized = a.length === b.length && timingSafeEqual(a, b);
  }
  if (!authorized) {
    // ÖNEMLİ: demo modunda (AUTH_MODE≠hesap) `authorize()` herkese sahte bir
    // "operatör" döndürür — kapı açık olduğu için kimlik doğrulaması kanıtı
    // sayılmaz. Zamanlanmış eskalasyon ucu bu yüzden oturum yolunu YALNIZ
    // hesap modunda kabul eder; demo/kurulumsuz kurulumda tek yol CRON_SECRET'tir.
    if (!authRequired()) {
      return NextResponse.json(
        { error: "Yetkisiz: demo modunda bu uç yalnız Bearer CRON_SECRET ile çağrılabilir (AUTH_MODE=hesap değil)." },
        { status: 401 },
      );
    }
    const sess = await authorize(req, ["radyolog", "yonetici"]);
    if ("error" in sess) {
      // CRON_SECRET tanımlı değilse operatöre ne yapacağını söyle (sır sızdırmaz).
      const hint = secret
        ? "Yetkisiz: CRON_SECRET eşleşmedi (ve geçerli radyolog/yonetici oturumu yok)."
        : "Yetkisiz: CRON_SECRET tanımlı değil ve oturum yok. Zamanlanmış tarama için CRON_SECRET verin.";
      return NextResponse.json({ error: hint }, { status: 401 });
    }
    actor = sess.user;
    authorized = true;
  }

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
  await audit(
    actor ?? { id: null, username: "cron" },
    "notify.sweep",
    "notification",
    0,
    { escalated: result.escalated, reminded: result.reminded, followupAlerts: result.followupAlerts, overdue: result.overdue, via: actor ? "session" : "cron" },
  );
  return NextResponse.json({
    ok: true,
    scanned: result.scanned,
    overdue: result.overdue,
    escalated: result.escalated,
    reminded: result.reminded,
    followupAlerts: result.followupAlerts,
    sent: result.sent,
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
