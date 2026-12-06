import { NextRequest, NextResponse } from "next/server";
import { cronAuth } from "@/lib/server/cronAuth";
import { loadPullSchedule, pullState, runResultPull, savePullSchedule } from "@/lib/server/resultPullRepo";

export const dynamic = "force-dynamic";

/**
 * Sonuç çekiminin **zamanlanmış** giriş noktası (d-followup kalanı).
 *
 * Neden ayrı uç: çekim yalnız elle çalışan köprü sürecine bağlı olamaz.
 * Bir cron/zamanlayıcı (systemd timer, k8s CronJob, HBYS zamanlayıcısı) bu uca
 * POST eder; uç **vade** kontrolünü kendisi yapar ve tur kaydını yazar.
 *
 * Kimlik: `cronAuth` (Bearer CRON_SECRET ya da hesap modunda radyolog/yönetici).
 * Demo modunda yalnız Bearer yolu açıktır (parolasız zamanlayıcı ucu yok).
 *
 * Yanıt kişisel veri içermez: sayaçlar, aralık ve son tur özeti döner.
 */
export async function GET() {
  return NextResponse.json({
    ok: true,
    cronConfigured: (process.env.CRON_SECRET ?? "").trim().length > 0,
    ...(await pullState()),
  });
}

export async function POST(req: NextRequest) {
  const gate = await cronAuth(req);
  if (!gate.ok) return NextResponse.json({ error: gate.error }, { status: gate.status });
  const actor = gate.actor;

  const body = (await req.json().catch(() => ({}))) as {
    dryRun?: boolean;
    force?: boolean;
    schedule?: unknown;
  };

  // Zamanlama ayarı da buradan kaydedilebilir (yönetici paneliyle aynı uç):
  // ayrı yazma yolu açmak yerine tek kapı + tek denetim.
  if (body.schedule !== undefined) {
    const saved = await savePullSchedule(body.schedule, actor);
    if (!saved.ok) return NextResponse.json({ error: saved.error }, { status: 400 });
    if (body.dryRun !== true && body.force !== true) {
      return NextResponse.json({ ok: true, saved: saved.schedule, ...(await pullState()) });
    }
  }

  if (body.schedule === undefined && body.dryRun !== true && body.force !== true) {
    // Zamanlayıcı çağrısı: yalnız zamanlama açık ve vadesi geldiyse çeker.
    const { schedule } = await loadPullSchedule();
    if (!schedule.enabled) {
      return NextResponse.json({
        ok: true, ran: false, reason: "kapalı",
        hint: "Zamanlama kapalı. Açmak için { schedule: { enabled: true, intervalMin } } gönderin ya da force:true ile elle çalıştırın.",
        ...(await pullState()),
      });
    }
  }

  const result = await runResultPull({
    dryRun: body.dryRun === true,
    force: body.force === true,
    actor: actor ? { id: actor.id, username: actor.username } : null,
    via: gate.via,
  });

  if (!result.ok) {
    const status = result.configured ? 502 : 503;
    return NextResponse.json(
      { ok: false, error: result.error, ...(result.configured ? {} : { missingEnv: result.missing }), ...(await pullState()) },
      { status },
    );
  }
  if (!result.ran) {
    return NextResponse.json({ ok: true, ran: false, reason: result.reason, nextDueAt: result.nextDueAt, ...(await pullState()) });
  }
  return NextResponse.json({
    ok: true,
    ran: true,
    dryRun: result.dryRun,
    accepted: result.accepted,
    skipped: result.skipped,
    matched: result.matched,
    unmatched: result.unmatched,
    batchId: result.batchId,
    durationMs: result.durationMs,
    nextDueAt: result.nextDueAt,
    ...(await pullState()),
  });
}
