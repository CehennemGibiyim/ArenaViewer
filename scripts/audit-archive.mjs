#!/usr/bin/env node
/**
 * Zamanlanmış denetim arşivi — systemd timer / Kubernetes CronJob / Task Scheduler.
 *
 * Kullanım:
 *   CRON_SECRET=... APP_URL=https://atikviewer.kurum.local npm run audit-archive
 *   ... npm run audit-archive -- --until-done
 *
 * Her çağrı en çok AUDIT_ARCHIVE_BATCH sayıda eski kaydı kopyalar. --until-done
 * aynı koşuyu arşivlenecek kayıt kalmayana kadar tekrarlar (en çok 50 tur).
 */
const args = new Set(process.argv.slice(2));
const untilDone = args.has("--until-done");
const secret = (process.env.CRON_SECRET ?? "").trim();
const appUrl = (process.env.APP_URL ?? "http://127.0.0.1:3000").replace(/\/$/, "");

async function runOnce() {
  if (!secret) {
    console.error("CRON_SECRET tanımlı değil; zamanlanmış arşivleme çalıştırılamaz.");
    process.exit(1);
  }
  let response;
  try {
    response = await fetch(`${appUrl}/api/audit/archive/sweep`, {
      method: "POST",
      headers: { Authorization: `Bearer ${secret}` },
      signal: AbortSignal.timeout(120_000),
    });
  } catch (error) {
    console.error(`Arşiv uç noktasına ulaşılamadı (${appUrl}): ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  }
  const result = await response.json().catch(() => ({}));
  if (!response.ok) {
    console.error(`Arşiv koşusu başarısız (HTTP ${response.status}): ${result.error ?? result.summary ?? "bilinmeyen hata"}`);
    process.exit(1);
  }
  return result;
}

async function main() {
  let total = 0;
  for (let turn = 1; turn <= (untilDone ? 50 : 1); turn++) {
    const result = await runOnce();
    const count = Number(result.archived ?? 0);
    total += count;
    console.log(`Tur ${turn}: ${count} kayıt arşivlendi. ${result.summary ?? ""}`);
    if (!untilDone || count === 0 || !result.enabled) {
      console.log(`Toplam ${total} kayıt arşivlendi.`);
      return;
    }
  }
  console.error("50 turda tamamlanmadı; operatör incelemesi gerekli.");
  process.exitCode = 1;
}

main().catch((error) => {
  console.error("Arşiv koşusu başarısız:", error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
