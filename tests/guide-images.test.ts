/**
 * Kılavuz görseli ↔ adım ↔ arayüz çapası testi (`help-center-live`, a6).
 *
 * Neden: kılavuzun ekran görüntüleri "hangi bölgede ne var" sorusunu
 * yanıtlıyor, yardım kayıtları ise "hangi düğme ne yapar" sorusunu. İkisi
 * birbirine bağlı değildi: kullanıcı görselde gördüğü bölgeyi menü
 * kılavuzunda bulamıyor ya da yardım kaydından görsele geçemiyordu.
 *
 * Bu test dört bağı kilitler:
 *  1. **Görsel gerçek**: her `image` dosyası diskte ve `GUIDE_IMAGE_WIDTHS`
 *     içinde; alt metni var (uydurma görsel yok).
 *  2. **Bölge gerçek**: `zone` alanı `docs/MENU_KILAVUZU.md` içinde birebir
 *     geçiyor — görsel etiketi var olmayan bir bölgeye işaret edemez.
 *  3. **Çapa gerçek**: adımın `anchors` değerleri yardım kayıtlarında tanımlı
 *     (yani arayüzde gerçekten basılan `data-help-id`'ler). Kılavuzdan
 *     "ekranda bul" var olmayan öğeye gitmez.
 *  4. **Karşılıklı bağ kurulu**: panel kaydın adımının görselini gösterir
 *     (`stepImageFor` + `help-step-image-<kayıt>`), kılavuz adımı arayüz
 *     çapalarını basar (`guide-find-<bölüm>-<sıra>`) ve `?yardim=<çapa>`
 *     isteği görüntüleyicide okunup temizlenir.
 */
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import {
  GUIDE_IMAGE_WIDTHS, GUIDE_SECTIONS, GUIDE_SECTIONS_PLANNED, guideImageIndex, guideImageState,
  isScreenshot, stepAnchors, stepImageFor,
} from "../src/lib/guideStory";
import { SCREENSHOT_PLAN } from "../src/lib/guideScreenshotPlan";
import { HELP_ENTRIES } from "../src/lib/helpEntries";

let failed = 0;
const ok = (cond: boolean, msg: string) => {
  if (cond) console.log(`PASS ${msg}`);
  else { failed++; console.error(`FAIL ${msg}`); }
};
const root = path.resolve(__dirname, "..");
const read = (p: string) => readFileSync(path.join(root, p), "utf8");

// Ham içerik (çekilmiş görseller) + planlı içerik (yer tutucu dosya adları).
const steps = GUIDE_SECTIONS.flatMap((s) => s.steps.map((st, i) => ({ ...st, section: s.id, index: i })));
const plannedSteps = GUIDE_SECTIONS_PLANNED.flatMap((s) => s.steps.map((st, i) => ({ ...st, section: s.id, index: i })));
const withImage = steps.filter((s) => s.image);
/**
 * **Planlı** görseller: dosya henüz çekilmemiş olabilir. Kural:
 *  - dosya varsa iki klasörde de olmalı (bayt bayt aynı) ve adım görseli gösterilir,
 *  - dosya yoksa adımda `image` **yer tutucu**dur ve sayfa "henüz çekilmedi" yazar,
 *  - eksik dosya mutlaka yakalama planında tanımlı olmalı (sessiz boşluk yok).
 */
const plannedImageSteps = plannedSteps.filter((s) => s.image && !withImage.some((w) => w.section === s.section && w.title === s.title));
const plannedMissing = plannedImageSteps.filter((s) => !existsSync(path.join(root, "public/kilavuz", s.image!)));
const plannedPresent = plannedImageSteps.filter((s) => existsSync(path.join(root, "public/kilavuz", s.image!)));
ok(
  plannedMissing.every((s) => SCREENSHOT_PLAN.some((p) => p.image === s.image && p.section === s.section && p.stepTitle === s.title)),
  `çekilmemiş her görsel yakalama planında tanımlı${plannedMissing.length > SCREENSHOT_PLAN.length ? " (fazla eksik var)" : ""}`,
);
ok(
  plannedPresent.every((s) => existsSync(path.join(root, "docs/img", s.image!))),
  "çekilmiş planlı görsel docs/img altında da var",
);
ok(
  plannedMissing.every((s) => !existsSync(path.join(root, "docs/img", s.image!))),
  "yarım kopya yok (bir klasörde olup diğerinde olmayan görsel bırakılmaz)",
);

// ── 1. Görseller gerçek ve envanterde ──────────────────────────────────────
ok(withImage.length >= 8, `görselli adım sayısı (${withImage.length})`);
const missingFile = withImage.filter((s) => !existsSync(path.join(root, "docs/img", s.image!)));
ok(missingFile.length === 0, `her görsel docs/img altında var${missingFile.length ? `: ${missingFile.map((m) => m.image).join(", ")}` : ""}`);
const missingPublic = withImage.filter((s) => !existsSync(path.join(root, "public/kilavuz", s.image!)));
ok(missingPublic.length === 0, "her görsel public/kilavuz altında da var (sayfa oradan sunar)");
const missingWidth = withImage.filter((s) => !GUIDE_IMAGE_WIDTHS[s.image!]);
ok(missingWidth.length === 0, `her görselin genişliği tanımlı${missingWidth.length ? `: ${missingWidth.map((m) => m.image).join(", ")}` : ""}`);
ok(withImage.every((s) => (s.alt ?? "").length >= 10), "her görselin anlamlı alt metni var (erişilebilirlik)");
// Bayt eşitliği: sayfadaki görsel ile belgedeki görsel aynı olmalı.
const notIdentical = withImage.filter((s) => {
  const a = readFileSync(path.join(root, "docs/img", s.image!));
  const b = readFileSync(path.join(root, "public/kilavuz", s.image!));
  return a.length !== b.length || !a.equals(b);
});
ok(notIdentical.length === 0, `docs/img ve public/kilavuz bayt bayt aynı${notIdentical.length ? `: ${notIdentical.map((m) => m.image).join(", ")}` : ""}`);

// ── 2. Bölge etiketi menü kılavuzunda birebir ──────────────────────────────
const menu = read("docs/MENU_KILAVUZU.md");
// Şema/diyagram kavram anlatır, arayüz bölgesi **değildir**: onlara bölge
// yazmak kullanıcıyı yanlış yere gönderir. Kural yalnız ekran görüntülerinde.
const shots = withImage.filter((s) => isScreenshot(s.image!));
ok(shots.length >= 2, `ekran görüntüsü sayısı (${shots.length})`);
for (const s of plannedImageSteps.filter((x) => x.zone)) {
  ok(menu.includes(s.zone!), `planlı görselin bölgesi menü kılavuzunda geçiyor (${s.image})`);
}
for (const s of shots) {
  ok(!!s.zone, `ekran görüntüsü "${s.image}" için menü bölgesi yazılı`);
  if (s.zone) ok(menu.includes(s.zone), `"${s.image}" bölgesi menü kılavuzunda geçiyor (${s.zone})`);
}
ok(withImage.filter((s) => !isScreenshot(s.image!) && s.zone).length === 0, "şema/diyagrama bölge yazılmaz (yanlış yönlendirme yok)");
const indexed = guideImageIndex();
ok(indexed.length === withImage.length, `görsel dizini tüm görselli adımları içerir (${indexed.length})`);
ok(indexed.every((x) => x.anchor === `bolum-${x.section}-adim-${GUIDE_SECTIONS.find((s) => s.id === x.section)!.steps.findIndex((st) => st.title === x.step) + 1}`), "dizin çapası adımdan türetiliyor");

// ── 3. Adım çapaları gerçek arayüz öğeleri ─────────────────────────────────
const declaredAnchors = new Set(HELP_ENTRIES.flatMap((e) => e.anchors ?? []));
const stepWithAnchors = steps.filter((s) => s.anchors?.length);
ok(stepWithAnchors.length >= 4, `arayüz çapası taşıyan adım sayısı (${stepWithAnchors.length})`);
const badAnchors = stepWithAnchors.flatMap((s) => (s.anchors ?? []).filter((a) => !declaredAnchors.has(a)).map((a) => `${s.section}/${s.title}→${a}`));
ok(badAnchors.length === 0, `her adım çapası bir yardım kaydında tanımlı${badAnchors.length ? `: ${badAnchors.join(", ")}` : ""}`);
ok(stepWithAnchors.every((s) => new Set(s.anchors).size === s.anchors!.length), "bir adım aynı çapayı iki kez taşımaz");
ok(stepAnchors("ilk-acilis", "Ana arayüz").includes("dosya-ac"), "adım → çapa çözümlemesi çalışır");
ok(stepAnchors("ilk-acilis", "olmayan-adım").length === 0, "olmayan adım için çapa uydurulmaz");
// Ekran görüntüsü bir arayüz bölgesinin kanıtıdır: çapası olmadan "ekranda bul"
// diyemez. Şema için çapa zorunlu değil (kavram anlatır, düğme göstermez).
const shotWithoutAnchor = shots.filter((s) => !s.anchors?.length);
ok(shotWithoutAnchor.length === 0, `her ekran görüntüsü adımı arayüz çapası taşır${shotWithoutAnchor.length ? `: ${shotWithoutAnchor.map((m) => m.image).join(", ")}` : ""}`);

// ── 4. Panel → görsel bağı ─────────────────────────────────────────────────
ok(stepImageFor("ilk-acilis", "Ana arayüz") === "ekran-ana-arayuz.jpg", "yardım kaydının adımı gerçek görseli çözer");
ok(stepImageFor("ilk-acilis", "Menü haritası") === "ekran-menu-haritasi.jpg", "ikinci adım kendi görselini çözer");
ok(stepImageFor("mimari", "AI worker (Python)") === "sema-ai-worker.svg", "terminal adımı ekran görüntüsüyle değil özgün şemayla temsil edilir");
ok(stepImageFor("sorun", "AI düğmeleri yanıt vermiyor") === "sema-ai-dugmeler.svg", "hata durumu adımı kendi sorun giderme şemasını çözer");
ok(stepImageFor("sorun", "DICOM açılmıyor") === "sema-dicom-acilmiyor.svg", "DICOM hata adımı kendi şemasını çözer");
ok(stepImageFor("calisma-acma", "Dosya / klasör / ZIP yükle", GUIDE_SECTIONS) === null, "ham listede görseli olmayan adım için null (uydurma yok)");
ok(stepImageFor("olmayan-bolum", "Ana arayüz") === null, "olmayan bölüm null döner");
ok(stepImageFor("ilk-acilis", undefined) === null, "adım verilmezse görsel iddia edilmez");
// Çekilmiş **planlı** görseller de adımın görselidir: yardım kartı bunlara
// "henüz görseli yok" diyemez (yalnız GUIDE_SECTIONS'a bakmak gizlerdi).
ok(stepImageFor("calisma-acma", "Seriyi seç ve pencerele") === "ekran-seri-pencere.jpg", "çekilmiş planlı görsel yardım kartından çözülür");
for (const s of plannedPresent) {
  ok(stepImageFor(s.section, s.title) === s.image, `çekilmiş planlı görsel çözülür (${s.image})`);
}
// Görsel durumu: üç durum ayrı ayrı ayırt edilir (kırık img üretilmez).
ok(guideImageState({}, () => true).state === "yok", "görsel alanı yoksa durum 'yok'");
ok(guideImageState({ image: "ekran-x.jpg" }, () => false).state === "planli", "dosya yoksa durum 'planli' (yer tutucu)");
const st = guideImageState({ image: "ekran-x.jpg" }, () => true);
ok(st.state === "var" && st.file === "ekran-x.jpg", "dosya varsa durum 'var' ve dosya adı döner");

const panel = read("src/components/HelpCenter.tsx");
ok(panel.includes("stepImageFor("), "panel kaydın adım görselini çözer");
ok(panel.includes("help-step-image-"), "panel görsele test edilebilir bağlantı basar");
ok(panel.includes("HELP_PANEL_TEXT.stepImage"), "bağlantı metni tek kaynaktan gelir");
ok(panel.includes("showAnchor") && panel.includes("onAnchorApplied"), "panel dış isteği (çapa) kabul eder ve uygulandığını bildirir");
ok(panel.includes("highlightHelpInContext([showAnchor], document)") && panel.includes('where === "blocked"'), "dış istek de modal kuralına uyar (bağlam-duyarlı vurgu)");

// ── 5. Kılavuz → arayüz bağı ───────────────────────────────────────────────
const page = read("src/app/resimlianlatim/page.tsx");
ok(page.includes("GUIDE_SECTIONS_PLANNED"), "sayfa planlı görselleri kullanır (tek kaynak planda)");
ok(page.includes("guideImageState("), "sayfa görsel durumunu ayırt eder (var / planlı)");
ok(page.includes("guide-image-pending-"), "çekilmemiş görsel için dürüst not basılır (kırık img yok)");
ok(!/step\.image && \(\s*<figure/.test(page), "kırık görsel üretilmez: figure yalnız dosya varken");
ok(page.includes("guide-find-"), "kılavuz adımı \'ekranda bul\' bloğunu basar");
ok(page.includes("guide-zone-"), "kılavuz görselinin bölgesini yazar");
ok(/href=\{`\/\?yardim=\$\{a\}`\}/.test(page), "bağlantı görüntüleyiciye çapa parametresiyle gider");
ok(page.includes("step.anchors?.length"), "çapası olmayan adımda blok çizilmez");

const sync = read("src/components/HelpQuerySync.tsx");
ok(sync.includes('HELP_QUERY_PARAM = "yardim"'), "parametre adı tek yerde");
ok(sync.includes("replaceState"), "parametre okunduktan sonra adresten temizlenir");
ok(/\^\[a-z0-9-\]\{3,40\}\$/.test(sync), "çapa biçimi doğrulanır (güvenli)");
const ws = read("src/components/Workstation.tsx");
ok(ws.includes("<HelpQuerySync onRequest=") && ws.includes("setHelpOpen(true)"), "görüntüleyici isteği paneli açarak karşılar");
ok(/<Suspense[^>]*>\s*<HelpQuerySync/.test(ws), "useSearchParams Suspense sınırı içinde (statik Pages derlemesi kırılmaz)");
ok(ws.includes("showAnchor={helpAnchorQuery}") && ws.includes("onAnchorApplied={clearHelpAnchorQuery}"), "çapa bir kez uygulanır (tekrar tetiklenmez)");

// ── 6. Belge hizası ────────────────────────────────────────────────────────
const gorsel = read("docs/GORSEL_ANLATIM.md");
ok(gorsel.includes("menü bölgesi"), "GORSEL_ANLATIM menü bölgesi bağını yazar");
ok(menu.includes("Bu adımın görseli") || menu.includes("adımın görseli"), "menü kılavuzu görsel bağını anıyor");

if (failed) { console.error(`${failed} "kılavuz görseli" testi başarısız`); process.exit(1); }
console.log(`Kılavuz görseli testleri geçti (${withImage.length} görselli adım, ${stepWithAnchors.length} çapalı adım).`);
