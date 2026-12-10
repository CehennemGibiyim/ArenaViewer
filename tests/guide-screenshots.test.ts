/**
 * Kılavuz görseli **yakalama planı** testi (`help-center-live`, a7).
 *
 * Neden: kılavuzdaki adımların bir kısmı görselsiz. Görsel uydurmak (şema
 * çizip "ekran görüntüsü" demek) kullanıcıyı yanlış düğmeye gönderir. Bu test
 * "görsel üretme" davranışını değil, **üretim akışının sözleşmesini** kilitler:
 *
 *  1. Plan, kılavuzdaki **gerçek** adımlara bağlı (bölüm + başlık birebir).
 *  2. Her plan bir menü bölgesi ve en az bir arayüz çapası taşır — görsel,
 *     aranan düğmeyi göstermek zorunda.
 *  3. Plan çapaları kayıtlarda tanımlı ve arayüzde basılı (uydurma çapa yok).
 *  4. Zaten görseli olan adım yeniden planlanmaz; görselsiz kalan her adım
 *     **ya planda ya da dürüst gerekçe listesinde** (sessiz boşluk yok).
 *  5. Betik gerçekten var, `ekran-` önekiyle yazıyor, hasta verisi uyarısı
 *     içeriyor ve çapası bulunamayan görseli **yazmıyor**.
 */
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { GUIDE_SECTIONS } from "../src/lib/guideStory";
import { HELP_ENTRIES } from "../src/lib/helpEntries";
import { PLAN_RULES, SCREENSHOT_PLAN, UNPLANNED_STEPS } from "../src/lib/guideScreenshotPlan";

let failed = 0;
const ok = (cond: boolean, msg: string) => {
  if (cond) console.log(`PASS ${msg}`);
  else { failed++; console.error(`FAIL ${msg}`); }
};
const root = path.resolve(__dirname, "..");
const read = (p: string) => readFileSync(path.join(root, p), "utf8");

const steps = GUIDE_SECTIONS.flatMap((s) => s.steps.map((st) => ({ ...st, section: s.id })));
const byTitle = new Map(steps.map((s) => [`${s.section}/${s.title}`, s]));
const imageSteps = new Set(steps.filter((s) => s.image).map((s) => `${s.section}/${s.title}`));

// ── 1. Plan gerçek adımlara bağlı ──────────────────────────────────────────
ok(SCREENSHOT_PLAN.length >= 8, `planda ${SCREENSHOT_PLAN.length} görsel var`);
for (const p of SCREENSHOT_PLAN) {
  const key = `${p.section}/${p.stepTitle}`;
  ok(byTitle.has(key), `plan adımı kılavuzda var (${key})`);
  ok(!imageSteps.has(key), `zaten görselli adım yeniden planlanmaz (${key})`);
}
ok(new Set(SCREENSHOT_PLAN.map((p) => p.image)).size === SCREENSHOT_PLAN.length, "görsel adları benzersiz");
ok(SCREENSHOT_PLAN.every((p) => p.image.startsWith(PLAN_RULES.imagePrefix)), `her görsel adı "${PLAN_RULES.imagePrefix}" ile başlar (şemayla karışmaz)`);
ok(SCREENSHOT_PLAN.every((p) => p.image.endsWith(".jpg")), "görseller JPEG (depo boyutu)");

// ── 2. Bölge + çapa zorunlu ────────────────────────────────────────────────
const menu = read("docs/MENU_KILAVUZU.md");
for (const p of SCREENSHOT_PLAN) {
  ok(!!p.zone && menu.includes(p.zone), `plan bölgesi menü kılavuzunda geçiyor (${p.image})`);
  ok(p.anchors.length >= PLAN_RULES.minAnchors, `plan en az bir çapa taşır (${p.image})`);
  ok(p.setup.length >= 40, `yakalama hazırlığı tarif edilmiş (${p.image})`);
  ok(p.why.length >= 30, `görselin neden gerektiği yazılı (${p.image})`);
}

// ── 3. Çapalar gerçek ──────────────────────────────────────────────────────
const declared = new Set(HELP_ENTRIES.flatMap((e) => e.anchors ?? []));
const sources = ["src/components/Workstation.tsx", "src/components/AdminPanel.tsx", "src/components/RightPanel.tsx", "src/components/ExportMenu.tsx", "src/components/ReportPrintModal.tsx", "src/components/LanguageMenu.tsx", "src/components/FileSelectControl.tsx"]
  .map(read).join("\n");
const bad = SCREENSHOT_PLAN.flatMap((p) => p.anchors.filter((a) => !declared.has(a)).map((a) => `${p.image}→${a}`));
ok(bad.length === 0, `her plan çapası bir kayıtta tanımlı${bad.length ? `: ${bad.join(", ")}` : ""}`);
// Araç çubuğu/panel çapaları şablonla basıldığı için yalnız literal olanlar aranır.
// `helpId="x"` alt bileşene prop olarak geçen çapalar (FileSelectControl) da
// arayüzde gerçekten basılıyor; ikisi de kabul edilir.
const literalInSource = SCREENSHOT_PLAN.flatMap((p) =>
  p.anchors.filter((a) => !/^(olcum|panel)-/.test(a) && !sources.includes(`data-help-id="${a}"`) && !sources.includes(`helpId="${a}"`)),
);
ok(literalInSource.length === 0, `literal çapalar arayüzde basılı${literalInSource.length ? `: ${literalInSource.join(", ")}` : ""}`);

// ── 4. Görselsiz adımların hesabı kapanıyor ────────────────────────────────
const planned = new Set(SCREENSHOT_PLAN.map((p) => `${p.section}/${p.stepTitle}`));
const unplanned = new Set(UNPLANNED_STEPS.map((u) => `${u.section}/${u.stepTitle}`));
const silent = steps.filter((s) => !s.image && !planned.has(`${s.section}/${s.title}`) && !unplanned.has(`${s.section}/${s.title}`));
ok(silent.length === 0, `görselsiz her adım ya planda ya gerekçeli${silent.length ? `: ${silent.map((s) => s.title).join(", ")}` : ""}`);
ok(UNPLANNED_STEPS.every((u) => byTitle.has(`${u.section}/${u.stepTitle}`)), "gerekçe listesi gerçek adımlara bağlı");
ok(UNPLANNED_STEPS.every((u) => u.reason.length >= 40), "her gerekçe okunur ve dürüst");
ok(UNPLANNED_STEPS.every((u) => !planned.has(`${u.section}/${u.stepTitle}`)), "aynı adım hem planda hem gerekçede değil");

// ── 5. Betik sözleşmesi ────────────────────────────────────────────────────
const script = read("scripts/guide-screenshots.mjs");
ok(existsSync(path.join(root, "scripts/guide-screenshots.mjs")), "yakalama betiği depoda");
ok(script.includes("data-help-id"), "betik görseli çapaya göre doğrular");
ok(script.includes("skipped.push"), "çapası bulunamayan görsel yazılmaz (atlanır ve raporlanır)");
ok(script.includes("hasta verisi"), "betik hasta verisi uyarısını yazar");
ok(script.includes("viewport: { width: 1600, height: 900 }"), "yakalama boyutu sabit (kılavuz genişlikleriyle tutarlı)");
ok(script.includes("public/kilavuz"), "dosya public/kilavuz altına da kopyalanır");
ok(script.includes("Playwright bulunamadı") || script.includes("Tarayıcı başlatılamadı"), "tarayıcı yoksa anlaşılır hata (sessiz çökme yok)");
// Ortam değişkeni okumaz: adres `--url`, etkileşim `--interactive` ile gelir
// (aksi hâlde `.env.example` belge-senkron testi haklı olarak düşer).
ok(!script.includes("process.env.BASE_URL") && !script.includes("process.env.GUIDE_SCREENSHOT"), "betik ortam değişkeni okumaz (argüman kullanır)");
const pkg = read("package.json");
ok(pkg.includes('"guide:screenshots"'), "npm betiği tanımlı (guide:screenshots)");

// ── 6. Çekim belgesi planla ayrışmaz ───────────────────────────────────────
// Kullanıcının yerelde izleyeceği kontrol listesi, plan dosyasındaki her görseli
// ve her gerekçeli adımı anmalı; belge ile plan ayrışırsa kişi yanlış kare çeker.
const cekim = read("docs/KILAVUZ_GORSEL_CEKIMI.md");
ok(cekim.length > 800, "çekim belgesi dolu (adım adım)");
for (const p of SCREENSHOT_PLAN) {
  ok(cekim.includes(p.image), `çekim belgesi "${p.image}" görselini listeliyor`);
}
for (const u of UNPLANNED_STEPS) {
  ok(cekim.includes(u.stepTitle), `çekim belgesi çekilmeyecek adımı anıyor (${u.stepTitle})`);
}
ok(cekim.includes("--interactive"), "belge etkileşimli modu tarif ediyor");
ok(cekim.includes("pip") === false || cekim.includes("guide:screenshots"), "belge doğru komutu veriyor");
ok(/hasta (adı|verisi)/i.test(cekim), "belge hasta verisi uyarısını içeriyor");

// ── 7. Kart düzeyi çapalar belgelenmiş ─────────────────────────────────────
ok(read("docs/MENU_KILAVUZU.md").includes("Kart düzeyi"), "menü kılavuzu kart düzeyi çapaları anıyor");

if (failed) { console.error(`${failed} "görsel yakalama planı" testi başarısız`); process.exit(1); }
console.log(`Görsel yakalama planı testleri geçti (${SCREENSHOT_PLAN.length} plan, ${UNPLANNED_STEPS.length} gerekçeli adım).`);
