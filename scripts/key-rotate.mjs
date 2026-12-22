/**
 * Zamanlanmış anahtar rotasyonu (g-kms).
 *
 * Kullanım — systemd timer / k8s CronJob / Windows Görev Zamanlayıcı:
 *   CRON_SECRET=... APP_URL=https://atikviewer.kurum.local node scripts/key-rotate.mjs
 *
 * Uygulama sunucusunda HTTP'siz:
 *   DATABASE_URL=postgresql://... node scripts/key-rotate.mjs --direct
 *
 * Ne yapar: yeni anahtar `DATA_ENCRYPTION_KEYS` içine eklendikten sonra kalan
 * kayıtları gruplar hâlinde "eski anahtarla çöz → yeniyle şifrele" ile taşır.
 * `--until-done` verilirse kalan kayıt bitene kadar devam eder.
 *
 * Çıkış kodu: 0 = grup işlendi (kalan olabilir), 1 = rotasyon durduruldu
 * (çözülemeyen kayıt = anahtar kaybı sinyali) veya sunucuya ulaşılamadı.
 * Çıktıda hasta verisi ve anahtar YOKTUR; yalnız sayaçlar.
 */

const args = new Set(process.argv.slice(2));
const direct = args.has("--direct");
const untilDone = args.has("--until-done");
const limitArg = process.argv.find((a) => a.startsWith("--limit="));
const limit = limitArg ? Number(limitArg.split("=")[1]) : 200;
const appUrl = (process.env.APP_URL || "http://127.0.0.1:3000").replace(/\/$/, "");
const cronSecret = (process.env.CRON_SECRET ?? "").trim();

async function viaHttp() {
  if (!cronSecret) {
    console.error(
      "CRON_SECRET tanımlı değil. Zamanlanmış rotasyon için CRON_SECRET verin " +
        "(sunucuda da aynı değer olmalı) veya --direct kullanın.",
    );
    process.exit(1);
  }
  const res = await fetch(`${appUrl}/api/admin/keyring/rotate-sweep`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${cronSecret}` },
    body: JSON.stringify({ limit }),
    signal: AbortSignal.timeout(120_000),
  }).catch((e) => {
    console.error(`Sunucuya ulaşılamadı (${appUrl}): ${e instanceof Error ? e.message : e}`);
    process.exit(1);
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    console.error(`Rotasyon durduruldu (HTTP ${res.status}): ${body.error ?? "bilinmeyen hata"}`);
    if (Array.isArray(body.unreadable) && body.unreadable.length) {
      for (const u of body.unreadable.slice(0, 10)) console.error(`  - ${u.target}#${u.id}.${u.field}`);
    }
    process.exit(1);
  }
  return body;
}

async function viaDirect() {
  if (!process.env.DATABASE_URL) {
    console.error("--direct için DATABASE_URL gerekli.");
    process.exit(1);
  }
  // Uygulama koduyla AYNI yürütücü (tek yol).
  const { runKeyRotation } = await import("../src/lib/server/keyRotationRun.ts");
  const { ensureKeyring } = await import("../src/lib/server/kmsKeyring.ts");
  await ensureKeyring();
  const run = await runKeyRotation({ limit });
  if (!run.ok) {
    console.error(`Rotasyon durduruldu: ${run.blocked?.reason ?? "bilinmeyen"}`);
    for (const u of run.blocked?.unreadable ?? []) console.error(`  - ${u.target}#${u.id}.${u.field}`);
    process.exit(1);
  }
  return run;
}

async function main() {
  let total = 0;
  let tur = 0;
  let oncekiKalan = Infinity;
  let ilerlemesiz = 0;
  for (;;) {
    tur++;
    const r = direct ? await viaDirect() : await viaHttp();
    total += Number(r.written ?? 0);
    const kalan = Number(r.remaining ?? 0);
    console.log(
      `Tur ${tur}: ${r.written ?? 0} kayıt/dosya yeniden şifrelendi, kalan ${kalan}` +
        (r.percent !== undefined ? ` (%${r.percent})` : "") +
        (r.safeToDropOldKeys ? " · eski anahtarlar atılabilir" : ""),
    );
    if (!untilDone || kalan === 0) {
      if (kalan > 0) console.log("Tamamlanmadı; aynı komutu tekrar çalıştırın veya --until-done kullanın.");
      if (r.note) console.log(r.note);
      console.log(`Toplam ${total} kayıt taşındı.`);
      return;
    }
    // Sonsuz döngü koruması: kalan sayı artık azalmıyorsa dur (büyük arşiv çok tur sürebilir).
    ilerlemesiz = kalan < oncekiKalan ? 0 : ilerlemesiz + 1;
    oncekiKalan = Math.min(oncekiKalan, kalan);
    if (ilerlemesiz >= 5) {
      console.error(`5 turdur ilerleme yok (kalan ${kalan}); elle inceleyin.`);
      process.exit(1);
    }
  }
}

main().catch((e) => {
  console.error("Rotasyon hatası:", e instanceof Error ? e.message : e);
  process.exit(1);
});
