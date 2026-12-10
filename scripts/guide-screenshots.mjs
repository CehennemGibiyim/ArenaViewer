#!/usr/bin/env node
/**
 * Kılavuz ekran görüntüsü **yakalama aracı** (a7).
 *
 * Bu betik CI'da **koşmaz** (tarayıcı ikilisi gerekir). İnsan, kılavuz görseli
 * gerektiğinde çalıştırır:
 *
 *   1) npm run build && npm start          # ya da: npm run demo:local
 *   2) npm run guide:screenshots -- --url http://127.0.0.1:3000 [--interactive]
 *   3) docs/img/ ve public/kilavuz/ altına ekran-*.jpg yazılır
 *      (`--interactive`: her kare öncesi hazırlığı elle yapıp ENTER'a basılır)
 *   4) npm run test:guide-images           # görselleri bulur
 *
 * Kurallar (bilinçli):
 *  - **Hasta verisi yok**: yalnız uygulamanın sentetik demo serileri kullanılır.
 *    Betik, sayfada hasta verisi görünüp görünmediğini denetlemez (bunu
 *    yapamaz); çekim sonrası görseli **insan** gözden geçirmek zorundadır.
 *  - **Uydurma yok**: adım için gerçek ekran yakalanamıyorsa betik o görseli
 *    atlar ve nedenini yazar; boş/sahte görsel yazmaz.
 *  - **Doğrulama**: her görselde, planda belirtilen çapalardan en az biri DOM'da
 *    gerçekten bulunur; bulunamazsa görsel yazılmaz (yanlış düğmeyi gösteren bir
 *    "kanıt" hiç yoktan kötüdür).
 */
import { existsSync, mkdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..");

// Adres **yalnız** `--url` ile verilir: ortam değişkeni okumak .env.example
// belge-senkron testini gereksiz yere büyütür (bkz. tests/env-docs.test.ts).
const argUrl = (() => {
  const i = process.argv.indexOf("--url");
  return i >= 0 ? process.argv[i + 1] : "http://127.0.0.1:3000";
})();
const interactive = process.argv.includes("--interactive");
const only = (() => {
  const i = process.argv.indexOf("--only");
  return i >= 0 ? process.argv[i + 1] : null;
})();

let chromium;
try {
  ({ chromium } = await import("playwright"));
} catch {
  console.error(
    "Playwright bulunamadı. Kurulum: npm i -D playwright && npx playwright install chromium\n" +
      "Bu araç CI'da koşmaz; kılavuz görseli üretmek için yerelde çalıştırılır.",
  );
  process.exit(2);
}

// Plan TypeScript'te; betik onu derlenmiş hâlden okumak yerine tsx ile çalıştırılmalı.
let plan, unplanned;
try {
  const mod = await import(path.join(root, "src/lib/guideScreenshotPlan.ts"));
  plan = mod.SCREENSHOT_PLAN;
  unplanned = mod.UNPLANNED_STEPS;
} catch {
  console.error("Plan okunamadı. Betiği şöyle çalıştırın: npx tsx scripts/guide-screenshots.mjs");
  process.exit(2);
}

const targets = only ? plan.filter((p) => p.image.includes(only)) : plan;
if (targets.length === 0) {
  console.error(`Eşleşen plan yok (--only ${only ?? "yok"}).`);
  process.exit(2);
}

for (const dir of [path.join(root, "docs/img"), path.join(root, "public/kilavuz")]) {
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
}

let browser;
try {
  browser = await chromium.launch({ args: ["--no-sandbox"] });
} catch (err) {
  console.error(
    `Tarayıcı başlatılamadı: ${err?.message?.split("\n")[0] ?? err}\n` +
      "Kurulum: npx playwright install chromium (bu araç CI'da koşmaz).",
  );
  process.exit(2);
}
const page = await browser.newPage({
  serviceWorkers: "block",
  viewport: { width: 1600, height: 900 },
  deviceScaleFactor: 1,
});
page.setDefaultTimeout(15000);
const pageErrors = [];
page.on("pageerror", (e) => pageErrors.push(e.message));
page.on("dialog", (d) => d.dismiss());

const skipped = [];
let written = 0;

for (const t of targets) {
  process.stdout.write(`\n▶ ${t.image} — ${t.stepTitle}\n  hazırlık: ${t.setup}\n`);
  try {
    await page.goto(argUrl, { waitUntil: "domcontentloaded" });
    await page.locator('[data-testid="workstation"]').waitFor();

    // Plan adımları **insan** hazırlığı tarif eder; otomasyon yalnız doğrular.
    // Bu yüzden yakalama öncesi kullanıcıya bekleme fırsatı verilir.
    if (interactive) {
      process.stdout.write("  … hazırlığı yapın, ENTER'a basın\n");
      await new Promise((res) => process.stdin.once("data", res));
    }

    // Çapalardan en az biri ekranda olmalı: aksi hâlde görsel yanlış ekranı
    // "kanıt" olarak gösterir.
    const found = [];
    for (const a of t.anchors) {
      const el = page.locator(`[data-help-id="${a}"]`);
      if (await el.count()) found.push(a);
    }
    if (found.length === 0) {
      skipped.push({ image: t.image, reason: `çapa bulunamadı (${t.anchors.join(", ")}) — hazırlık yapılmamış olabilir` });
      process.stdout.write(`  ✗ atlandı: hiçbir çapa (${t.anchors.join(", ")}) ekranda değil\n`);
      continue;
    }

    // Vurgu halkası görsele sızmasın: yardım paneli kapalıysa temiz kalır.
    const out = path.join(root, "docs/img", t.image);
    await page.screenshot({
      path: out,
      type: "jpeg",
      quality: 82,
      animations: "disabled",
      caret: "hide",
      clip: { x: 0, y: 0, width: 1600, height: 900 },
    });
    const { copyFileSync } = await import("node:fs");
    copyFileSync(out, path.join(root, "public/kilavuz", t.image));
    written++;
    process.stdout.write(`  ✓ yazıldı: docs/img/${t.image} (çapalar: ${found.join(", ")})\n`);
  } catch (err) {
    skipped.push({ image: t.image, reason: String(err?.message ?? err) });
    process.stdout.write(`  ✗ atlandı: ${err?.message ?? err}\n`);
  }
}

await browser.close();

console.log("\n──────── ÖZET ────────");
console.log(`yazılan: ${written} · atlanan: ${skipped.length} · plan: ${plan.length}`);
for (const s of skipped) console.log(`  atlandı ${s.image}: ${s.reason}`);
if (pageErrors.length) {
  console.log(`\nSayfa hataları (${pageErrors.length}):`);
  for (const e of pageErrors.slice(0, 10)) console.log(`  ${e}`);
}
console.log("\nGörselleri **elle** gözden geçirin: hasta verisi olmamalı, düğme adları okunmalı.");
console.log("Sonra: adımın `image` alanına dosya adını yazın (src/lib/guideStory.ts) ve");
console.log("`npm run test:guide-images` çalıştırın. Görselsiz kalması bilinçli olan adımlar:");
for (const u of unplanned ?? []) console.log(`  ${u.section} / ${u.stepTitle} — ${u.reason}`);
