import { NextRequest, NextResponse } from "next/server";
import { cronAuth } from "@/lib/server/cronAuth";
import { runCohortExportDue } from "@/lib/server/cohortRepo";

export const dynamic = "force-dynamic";

/**
 * Zamanlanmış kohort dışa aktarımı — cron giriş noktası (h-cohort).
 *
 * Bir zamanlayıcı (systemd timer, k8s CronJob) POST eder; vade hesabı ve
 * çalıştırma `runCohortExportDue` içindedir (desen: his/results/sweep).
 * Kimlik: `cronAuth` — Bearer CRON_SECRET ya da hesap modunda yönetici oturumu.
 * Yanıt yalnız sayaçlar + kohort başına durum taşır (veri/metin dönmez).
 * `dryRun` vadesi gelenleri listeler, çalıştırmaz ve dokunmaz.
 */
export async function POST(req: NextRequest) {
  const gate = await cronAuth(req, ["yonetici"]);
  if (!gate.ok) return NextResponse.json({ error: gate.error }, { status: gate.status });
  const body = (await req.json().catch(() => ({}))) as { dryRun?: boolean; force?: boolean };
  const actor = gate.actor ? { id: gate.actor.id, username: gate.actor.username } : null;
  const summary = await runCohortExportDue(actor, {
    dryRun: body.dryRun === true,
    force: body.force === true,
  });
  return NextResponse.json({ ok: true, ...summary });
}
