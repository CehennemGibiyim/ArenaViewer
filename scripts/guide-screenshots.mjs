#!/usr/bin/env node
/**
 * Kılavuz ekran görüntüsü **yakalama aracı** (a7).
 *
 * Bu betik CI'da **koşmaz** (tarayıcı ikilisi gerekir). İnsan, kılavuz görseli
 * gerektiğinde çalıştırır:
 *
 *   1) npm run build && npm start          # ya da: npm run demo:local
 *   2) npm run guide:screenshots -- --url http://127.0.0.1:3000 [--interactive] [--exclude <parça>]
 *   3) docs/img/ ve public/kilavuz/ altına ekran-*.jpg yazılır
 *      (varsayılan: **otomatik hazırlık** — PREP haritası her kare için seriyi
 *      seçer, paneli/menüyü açar, analizi koşturur; `--interactive`: hazırlığı
 *      insan yapar ve ENTER'a basar)
 *
 * CI'da `.github/workflows/guide-screenshots.yml` (workflow_dispatch) aynı
 * betiği koşturur: önce fixtures'sız derleme (`ekran-dosya-yukle`), sonra
 * `NEXT_PUBLIC_E2E_FIXTURES=true NEXT_PUBLIC_GUIDE_CAPTURE=true` derlemesi
 * (kalan kareler; kimlik alanları nötr demo değerleriyle çekilir).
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
const exclude = (() => {
  const i = process.argv.indexOf("--exclude");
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

const targets = plan.filter(
  (p) => (!only || p.image.includes(only)) && (!exclude || !p.image.includes(exclude)),
);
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

// ── Otomatik hazırlık (PREP) ───────────────────────────────────────────────
// Her kare için ekranda olması gereken durum, betik tarafından kurulur
// (sentetik örnek serilerle; bkz. NOT: hasta verisi kullanılmaz — yalnız
// uygulamanın demo serileri ve yalnız onlar). Çapa doğrulaması her kareden
// sonra yine yapılır: hazırlık tutmazsa görsel yazılmaz, atlanır.
const seriesPanel = (page) => page.locator('aside[aria-label="Seri listesi"]');
const reviewPanel = (page) => page.locator('aside[aria-label="İnceleme paneli"]');

async function selectBrain(page) {
  await seriesPanel(page).getByText("Beyin BT (kontrastsız)", { exact: true }).click();
  // Asma protokolü düzeni (1×2) ve «Düzen uygulandı» bildirimi otursun;
  // bildirim kareye sızmasın diye geçici metnin geçmesini bekle.
  await page.waitForTimeout(3000);
}

async function runAnalysis(page) {
  await page.locator('[data-help-id="panel-ai"]').click();
  await reviewPanel(page).getByRole("button", { name: /Analizi başlat/ }).click();
  // Kural tabanlı analiz (statik demo/CI): adaylar gelince akış bitti sayılır.
  await reviewPanel(page).getByText(/kesit işlendi|aday odakları/).first().waitFor({ timeout: 120000 });
  await page.waitForTimeout(800);
}

const PREP = {
  // Boş görüntüleyici: fixtures'sız derlemede kendiliğinden böyle açılır.
  "ekran-dosya-yukle.jpg": async () => {},
  "ekran-seri-pencere.jpg": async (page) => {
    await selectBrain(page);
    const sel = page.locator('[data-help-id="pencere-onayari"]');
    const values = await sel.locator("option").evaluateAll((els) => els.map((e) => e.value).filter(Boolean));
    if (values[0]) await sel.selectOption(values[0]);
    await page.waitForTimeout(700);
  },
  "ekran-olcum-anahtar-kesit.jpg": async (page) => {
    await selectBrain(page);
    await page.locator('[data-help-id="olcum-length"]').click();
    await page.waitForTimeout(400);
    // Görüntü alanında tek ölçüm çizgisi: beyin BT'si 1×2 düzende sol
    // paneldedir; sürükleme sol panel görüntüsünün içinde kalmalı
    // (sağ panel referanstır, çizim kabul etmez).
    await page.mouse.move(390, 500);
    await page.mouse.down();
    await page.mouse.move(540, 600, { steps: 12 });
    await page.mouse.up();
    await page.waitForTimeout(800);
  },
  "ekran-sunucuya-kaydet.jpg": async (page) => {
    await selectBrain(page);
    // Seri panelini gizle: kare, üst çubuktaki düğmeye odaklanır ve
    // diğer karelerin aynısı olmaz.
    await page.locator('[data-help-id="seriler-paneli"]').click();
    await page.waitForTimeout(800);
  },
  "ekran-analiz-baslat.jpg": async (page) => {
    await selectBrain(page);
    await page.locator('[data-help-id="panel-ai"]').click();
    await page.waitForTimeout(500);
  },
  "ekran-aday-bulgular.jpg": async (page) => {
    await selectBrain(page);
    await runAnalysis(page);
  },
  "ekran-rapor-ac.jpg": async (page) => {
    await selectBrain(page);
    await page.locator('[data-help-id="panel-rapor"]').click();
    await page.waitForTimeout(600);
  },
  "ekran-rapor-onay.jpg": async (page) => {
    await selectBrain(page);
    await runAnalysis(page);
    await page.getByRole("button", { name: /Raporu aç/ }).click();
    const modal = page.locator("div.fixed.inset-0").filter({ hasText: "Radyoloji raporu" }).first();
    await modal.getByText(/AI aday bulguları/).waitFor({ timeout: 30000 });
    // Tüm bulguları «Onay bekliyor → onaylandı» durumuna getir (gerçek onay
    // verilmez; «Onayla ve kilitle» yalnızca görünür ve etkin bırakılır).
    const pend = modal.getByRole("button", { name: "Onay bekliyor" });
    let guard = 0;
    while ((await pend.count()) > 0 && guard++ < 60) await pend.first().click();
    await modal.getByText(/bulgu henüz gözden geçirilmedi/).waitFor({ state: "detached", timeout: 15000 }).catch(() => {});
    await modal.getByRole("button", { name: "✓ Onayla", exact: true }).click();
    await modal.getByRole("button", { name: "✓ Onayla ve kilitle" }).waitFor({ state: "visible", timeout: 15000 });
    await page.waitForTimeout(600);
  },
  "ekran-disa-aktar-paylas.jpg": async (page) => {
    await selectBrain(page);
    await page.locator('[data-help-id="disa-aktar-menu"]').click();
    await page.locator('[data-help-id="dis-zip"]').waitFor({ timeout: 10000 });
    await page.waitForTimeout(500);
  },
  "ekran-dil-sec.jpg": async (page) => {
    await page.locator('[data-help-id="dil-sec"]').click();
    await page.locator('input[aria-label="Dil ara"]').waitFor({ timeout: 10000 });
    await page.waitForTimeout(500);
  },
  "ekran-baglaamsal-yardim.jpg": async (page) => {
    await selectBrain(page);
    await page.locator('[data-testid="help-toggle"]').click();
    await page.getByPlaceholder(/Ara: düğme adı/).fill("Uzunluk");
    const hl = page.locator('[data-testid="help-highlight-olcum-length"]');
    await hl.waitFor({ timeout: 15000 });
    await hl.click();
    // Vurgu halkası ~6 sn görünür; script hemen ardından kareyi alır.
  },
};

// Boş hekim profili onay görselinde imza satırını boş bırakır; yalnız boşsa
// nötr demo adıyla doldur (tanımlı profil ezilmez — report-flow ile aynı kural).
if (!interactive) {
  try {
    const profRes = await page.request.get(`${argUrl.replace(/\/$/, "")}/api/profile`);
    if (profRes.ok()) {
      const prof = await profRes.json();
      if (!String(prof?.user?.fullName ?? "").trim()) {
        await page.request.patch(`${argUrl.replace(/\/$/, "")}/api/profile`, {
          data: { fullName: "Demo Radyolog", title: "Uzm. Dr." },
        });
      }
    }
  } catch { /* statik demo: profil ucu yok, görseller yine çekilir */ }
}

for (const t of targets) {
  process.stdout.write(`\n▶ ${t.image} — ${t.stepTitle}\n  hazırlık: ${t.setup}\n`);
  try {
    await page.goto(argUrl, { waitUntil: "domcontentloaded" });
    await page.locator('[data-testid="workstation"]').waitFor();

    // Hazırlık: etkileşimli modda insan yapar (ENTER beklenir), otomatik
    // modda PREP haritası kurar. İkisinde de çapa doğrulaması belirleyicidir.
    if (interactive) {
      process.stdout.write("  … hazırlığı yapın, ENTER'a basın\n");
      await new Promise((res) => process.stdin.once("data", res));
    } else if (PREP[t.image]) {
      try {
        await PREP[t.image](page);
      } catch (err) {
        // Hazırlık tutmadıysa ekran yanlış kare olabilir: yazma, atla.
        // (Boş arayüzde çapaların DOM'da bulunması kanıt değildir.)
        const reason = `otomatik hazırlık başarısız: ${err?.message?.split("\n")[0] ?? err}`;
        skipped.push({ image: t.image, reason });
        process.stdout.write(`  ✗ atlandı: ${reason}\n`);
        continue;
      }
    }

    // Çapalardan en az biri **görünür** olmalı: aksi hâlde görsel yanlış
    // ekranı "kanıt" olarak gösterir. (DOM'da var olmak yetmez; gizli sekme
    // düğmesi ekranda değildir.)
    const found = [];
    for (const a of t.anchors) {
      const el = page.locator(`[data-help-id="${a}"]`);
      if (await el.first().isVisible().catch(() => false)) found.push(a);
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
console.log("Dosya bulunca adım görseli kendiliğinden görünür (GUIDE_SECTIONS_PLANNED);");
console.log("sonra `npm run test:guide-images` çalıştırın. Görselsiz kalması bilinçli olan adımlar:");
for (const u of unplanned ?? []) console.log(`  ${u.section} / ${u.stepTitle} — ${u.reason}`);
