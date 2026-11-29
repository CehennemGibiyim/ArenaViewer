/**
 * Kapanış döngüsü zamanlanmış taraması (d-close-loop).
 *
 * Kullanım — systemd timer / k8s CronJob / Windows Görev Zamanlayıcı:
 *   CRON_SECRET=... APP_URL=https://atikviewer.kurum.local node scripts/close-loop-sweep.mjs
 *
 * Alternatif (uygulama sunucusunda, HTTP'siz): doğrudan veritabanına bağlanır.
 *   DATABASE_URL=postgresql://... node scripts/close-loop-sweep.mjs --direct
 *
 * Çıkış kodu: 0 = tarama yapıldı ve gönderimler başarılı (ya da kanal yok),
 * 1 = tarama yapılamadı veya bir kanal gönderimi başarısız.
 *
 * Not: bu betik hasta verisi yazdırmaz; çıktı yalnız sayaçlardan oluşur.
 */

const args = new Set(process.argv.slice(2));
const direct = args.has("--direct");
const appUrl = (process.env.APP_URL ?? "http://127.0.0.1:3000").replace(/\/$/, "");
const cronSecret = (process.env.CRON_SECRET ?? "").trim();
const role = process.env.ESCALATION_ROLE ?? "ikinci-hekim";
const contact = process.env.ESCALATION_CONTACT ?? "";

async function viaHttp() {
  if (!cronSecret) {
    console.error(
      "CRON_SECRET tanımlı değil. Zamanlanmış tarama için CRON_SECRET verin " +
        "(sunucuda da aynı değer olmalı) veya --direct kullanın.",
    );
    process.exit(1);
  }
  const res = await fetch(`${appUrl}/api/notifications/sweep`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${cronSecret}` },
    body: JSON.stringify({ escalationRole: role, escalationContact: contact }),
    signal: AbortSignal.timeout(60_000),
  }).catch((e) => {
    console.error(`Sunucuya ulaşılamadı (${appUrl}): ${e instanceof Error ? e.message : e}`);
    process.exit(1);
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    console.error(`Tarama başarısız (HTTP ${res.status}): ${body.error ?? "bilinmeyen hata"}`);
    process.exit(1);
  }
  return body;
}

async function viaDirect() {
  if (!process.env.DATABASE_URL) {
    console.error("--direct için DATABASE_URL gerekli.");
    process.exit(1);
  }
  const { runCloseLoopSweep } = await import("../src/lib/server/closeLoopSweep.ts");
  const { pool } = await import("../src/db/index.ts");
  try {
    return await runCloseLoopSweep({ target: { role, contact }, actor: null });
  } finally {
    await pool.end().catch(() => {});
  }
}

const out = direct ? await viaDirect() : await viaHttp();
const sent = out.sent ?? {};
const failed = Array.isArray(sent.failed) ? sent.failed.length : 0;
console.log(
  [
    `Kapanış döngüsü: ${out.scanned ?? "-"} açık kayıt tarandı`,
    `${out.escalated ?? 0} eskalasyon`,
    `${out.reminded ?? 0} hatırlatma`,
    `${out.followupAlerts ?? 0} takip uyarısı`,
    `${sent.channels ?? 0} kanal / ${failed} hata`,
  ].join(" · "),
);
if (failed > 0) {
  console.error(`Kanal hataları: ${(sent.failed ?? []).join(", ")}`);
  process.exit(1);
}
