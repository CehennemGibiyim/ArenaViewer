#!/usr/bin/env node
/**
 * Denetim arşivini WORM (S3 Object Lock) kovasına aktarır — systemd timer /
 * Kubernetes CronJob için. Arşivlemeden **sonra** koşmalıdır
 * (`npm run audit-archive -- --until-done` ardından `npm run audit-worm`).
 *
 * Kullanım:
 *   CRON_SECRET=... APP_URL=https://atikviewer.kurum.local npm run audit-worm
 *
 * Çıkış kodları: 0 = koşu tamam (yükleme olmasa bile yapılandırma kapalıysa 3),
 * 1 = ulaşılamadı/hata, 2 = yapılandırma kapalı (409).
 */
const secret = (process.env.CRON_SECRET ?? "").trim();
const appUrl = (process.env.APP_URL ?? "http://127.0.0.1:3000").replace(/\/$/, "");

if (!secret) {
  console.error("CRON_SECRET tanımlı değil; WORM aktarımı çalıştırılamaz.");
  process.exit(1);
}

let res;
try {
  res = await fetch(`${appUrl}/api/audit/archive/worm`, {
    method: "POST",
    headers: { Authorization: `Bearer ${secret}` },
    signal: AbortSignal.timeout(600_000),
  });
} catch (e) {
  console.error(`WORM ucuna ulaşılamadı (${appUrl}): ${e instanceof Error ? e.message : String(e)}`);
  process.exit(1);
}

const body = await res.json().catch(() => ({}));
if (!res.ok) {
  // 409 = WORM hedefi yapılandırılmadı: sessizce "tamam" demeyiz, ayrı kodla çıkarız.
  if (res.status === 409) {
    console.error(`WORM yapılandırılmadı: ${body.reason ?? body.summary ?? "neden bildirilmedi"}`);
    process.exit(2);
  }
  console.error(`WORM aktarımı başarısız (HTTP ${res.status}): ${body.reason ?? body.summary ?? "bilinmeyen hata"}`);
  process.exit(1);
}

console.log(body.summary ?? "WORM aktarımı tamamlandı.");
for (const u of body.uploaded ?? []) console.log(`  ↑ ${u.key} (${u.bytes} bayt, ${u.mode}, ${u.retainUntil})`);
for (const f of body.failed ?? []) console.error(`  ✗ ${f.sourceKey}: ${f.error}`);
process.exit((body.failed ?? []).length > 0 ? 1 : 0);
