/**
 * Bağlamsal yardım kapsam testi (`help-center-live`).
 *
 * Neden: bir yardım kaydı **var olmayan** bir kılavuz bölümüne/adımına, var
 * olmayan bir depo dosyasına ya da var olmayan bir menü bölgesine bağlanırsa
 * kullanıcı "?" düğmesine basar ve boş/yanlış sayfaya düşer. Bu test kayıtları
 * kılavuzun **gerçek içeriğine** bağlar ve panelin sayfayla sözleşmesini kilitler.
 *
 * Denetimler:
 *  1. Kayıt tutarlılığı: kimlik benzersiz, zorunlu alanlar dolu, alan geçerli.
 *  2. Hedef bölüm/adım gerçekten var (`GUIDE_SECTIONS`), menü bölgesi
 *     `docs/MENU_KILAVUZU.md` içinde birebir geçiyor.
 *  3. `source` dosyaları diskte var; kılavuz bağlantıları alt yolu koruyor,
 *     API/DB çağrısı yok (statik demoda çalışır).
 *  4. Arama/süzgeç deterministik ve dürüst: eşleşme yoksa boş döner, ipucu
 *     eşleşmesi kaydı öne alır.
 *  5. Sayfa sözleşmesi: adım çapaları basılıyor, İçindekiler bölüm çapalarına
 *     gidiyor, panel `helpStepHref` kullanıyor, düğme `aria-pressed` taşıyor.
 *  6. Çeviri: panel metinleri ve kayıt etiketleri tek kaynakta; `TOOL_HINTS`
 *     kılavuzdaki ipucu metinleriyle birebir.
 */
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { GUIDE_SECTIONS } from "../src/lib/guideStory";
import {
  HELP_AREAS, HELP_AREA_LABELS, HELP_ENTRIES, HELP_PANEL_TEXT, TOOL_HINTS,
  helpEntry, helpEntryHref, helpSection, helpStepHref, searchHelp, stepAnchor,
} from "../src/lib/helpCenter";

let failed = 0;
const ok = (cond: boolean, msg: string) => {
  if (cond) console.log(`PASS ${msg}`);
  else { failed++; console.error(`FAIL ${msg}`); }
};
const root = path.resolve(__dirname, "..");
const read = (p: string) => readFileSync(path.join(root, p), "utf8");

// ── 1. Kayıt tutarlılığı ──
ok(HELP_ENTRIES.length >= 20, `yeterli sayıda yardım kaydı (${HELP_ENTRIES.length})`);
ok(new Set(HELP_ENTRIES.map((e) => e.id)).size === HELP_ENTRIES.length, "kayıt kimlikleri benzersiz");
ok(HELP_ENTRIES.every((e) => /^[a-z0-9-]{3,40}$/.test(e.id)), "kimlikler çapa/URL güvenli (küçük harf, tire)");
ok(HELP_ENTRIES.every((e) => e.title.length >= 4 && e.title.length <= 60), "başlık okunur uzunlukta");
ok(HELP_ENTRIES.every((e) => e.summary.length >= 40 && e.summary.length <= 700), "özet okunur uzunlukta (40–700 karakter)");
ok(HELP_ENTRIES.filter((e) => !e.id.startsWith("olcum-")).every((e) => e.summary.length >= 60), "şemsiye/alan kayıtları iki–dört cümle (≥60 karakter)");
ok(HELP_ENTRIES.every((e) => e.when.length >= 15), "her kayıtta \"ne zaman\" satırı var");
ok(HELP_ENTRIES.every((e) => HELP_AREAS.includes(e.area)), "her kayıt geçerli bir alanda");
ok(HELP_AREAS.every((a) => !!HELP_AREA_LABELS[a]), "her alanın okunur etiketi var");
ok(HELP_AREAS.every((a) => HELP_ENTRIES.some((e) => e.area === a)), "her alanın en az bir kaydı var (boş sekme yok)");
ok(new Set(HELP_ENTRIES.map((e) => e.summary)).size === HELP_ENTRIES.length, "özetler kopyala-yapıştır değil");

// ── 2. Hedefler gerçek içeriğe bağlı ──
const menu = read("docs/MENU_KILAVUZU.md");
for (const e of HELP_ENTRIES) {
  const sec = helpSection(e.target.section);
  ok(!!sec, `"${e.id}" var olan kılavuz bölümüne bağlı (${e.target.section})`);
  if (e.target.step) {
    ok(!!sec?.steps.some((s) => s.title === e.target.step), `"${e.id}" adımı o bölümde var (${e.target.step})`);
  }
  if (e.target.menu) ok(menu.includes(e.target.menu), `"${e.id}" menü bölgesi kılavuzda geçiyor (${e.target.menu})`);
}
// Adım hedefleri sıra numarasını içerikten alır: her adım hedefi gerçek bir çapaya döner.
const stepTargets = HELP_ENTRIES.filter((e) => e.target.step);
ok(stepTargets.length >= 8, `adım düzeyinde hedef var (${stepTargets.length})`);
for (const e of stepTargets) {
  const sec = helpSection(e.target.section)!;
  const idx = sec.steps.findIndex((s) => s.title === e.target.step);
  ok(helpStepHref(e.id).endsWith(`#${stepAnchor(e.target.section, idx)}`), `"${e.id}" adım çapası içerikten türetiliyor`);
}

// ── 3. Kaynak dosyalar + bağlantı biçimi ──
const missingSources = HELP_ENTRIES.filter((e) => e.source && !existsSync(path.join(root, e.source)));
ok(missingSources.length === 0, `tüm kaynak dosyalar mevcut${missingSources.length ? `: ${missingSources.map((e) => `${e.id}→${e.source}`).join(", ")}` : ""}`);
ok(HELP_ENTRIES.filter((e) => e.source).length >= 15, "kayıtların çoğu kaynak dosyaya bağlı (denetim izi)");
ok(helpEntryHref("ai-analiz") === "/resimlianlatim#bolum-ai", `resimli anlatım adresi (${helpEntryHref("ai-analiz")})`);
ok(helpEntryHref("dil", "/ArenaViewer").startsWith("/ArenaViewer/resimlianlatim#"), "alt yol (GitHub Pages) korunur");
ok(helpEntryHref("yok-boyle-kayit") === "/resimlianlatim", "bilinmeyen kimlik kılavuz köküne düşer (çökmez)");
ok(helpEntry("ai-analiz")?.title === "Vision AI — analiz protokolü ve başlatma", "helpEntry kaydı döndürür");
ok(helpEntry("yok-boyle-kayit") === null, "bilinmeyen kimlik null (uydurma kayıt yok)");
const lib = read("src/lib/helpCenter.ts") + read("src/lib/helpEntries.ts");
ok(!/from "@\/db|server\/|fetch\(|axios/.test(lib), "yardım verisi API/DB'ye bağlanmaz (statik demoda çalışır)");

// ── 4. Arama deterministik ve dürüst ──
ok(searchHelp().length === HELP_ENTRIES.length, "süzgeçsiz arama tüm kayıtları döndürür");
ok(searchHelp({ area: "measure" }).every((h) => h.entry.area === "measure"), "alan süzgeci yalnız o alanı döndürür");
ok(searchHelp({ query: "zzzz-yok-boyle" }).length === 0, "eşleşmeyen sorgu boş döner (uydurma sonuç yok)");
const aiHits = searchHelp({ query: "ai analiz" }).map((h) => h.entry.id);
ok(aiHits.includes("ai-analiz"), `"ai analiz" araması AI kaydını bulur (${aiHits.join(", ")})`);
ok(searchHelp({ query: "pac" }).some((h) => h.entry.id === "pacs-gonder"), "Türkçe küçük harf/aksan bağımsız arama (pacs)");
const hintHit = searchHelp({ hint: TOOL_HINTS.wl });
ok(hintHit[0].entry.id === "wl-pencere" && hintHit[0].hintMatch, "açık öğenin ipucu eşleşen kaydı öne alır");
ok(hintHit.length === HELP_ENTRIES.length, "ipucu süzgeci kayıtları gizlemez (yalnız sıralar)");
const stable = JSON.stringify(searchHelp({ query: "rapor" }));
ok(stable === JSON.stringify(searchHelp({ query: "rapor" })), "aynı sorgu aynı sırayı verir (deterministik)");

// ── 5. Sayfa / panel sözleşmesi ──
const page = read("src/app/resimlianlatim/page.tsx");
ok(page.includes("id={stepAnchor(section.id, i)}"), "kılavuz sayfası her adımı adım çapasıyla işaretler");
ok(page.includes("id={helpAnchor(section.id)}"), "bölüm çapaları korunuyor");
ok(page.includes("stepAnchor") && page.includes("helpAnchor") && page.includes("from \"@/lib/guideStory\""), "çapa üreticileri tek kaynaktan gelir");
const panel = read("src/components/HelpCenter.tsx");
ok(panel.includes("helpStepHref(entry.id, base)"), "panel adım çapasına bağlantı üretir (elle URL yok)");
ok(panel.includes("role=\"complementary\"") && panel.includes("aria-label={HELP_PANEL_TEXT.title}"), "panel bölge olarak işaretli ve adlandırılmış");
ok(!/aria-modal="true"/.test(panel), "panel modal gibi davranmaz (arkadaki görüntüleyici kullanılabilir kalır)");
ok(panel.includes("useEscapeKey(close, open)"), "Escape ile kapanır (i-a11y sözleşmesi)");
ok(panel.includes("const close = () =>") && panel.includes("clearHelpHighlight(document)"), "kapanış vurguyu da temizler (ekranda iz kalmaz)");
ok(panel.includes("max-h-[72vh]") && panel.includes("overflow-y-auto"), "panel ekrana sığar ve kaydırılır");
ok(panel.includes("HELP_PANEL_TEXT.empty") && panel.includes("HELP_PANEL_TEXT.search"), "boş sonuç ve arama metinleri tek kaynaktan");
const ws = read("src/components/Workstation.tsx");
ok(ws.includes("aria-pressed={helpOpen}") && ws.includes("aria-controls=\"help-center\""), "? düğmesi durum/durum hedefini bildirir (erişilebilirlik)");
// `aria-controls` duyurulan kimlik gerçekten var olmalı: kırık bağ sessiz hatadır
// (i-a11y `aria-ref` kuralı; burada panelin kendi kimliği doğrudan denetlenir).
ok(panel.includes('id="help-center"'), "panel aria-controls hedefini (id=help-center) gerçekten taşıyor");
const dockSrc = read("src/components/HelpDock.tsx");
ok(dockSrc.includes("aria-controls=\"help-center\"") && panel.includes('id="help-center"'), "dock düğmesi de panelin gerçek kimliğine bağlanıyor");
ok(ws.includes("const [helpOpen, setHelpOpen] = useState(false)"), "panel varsayılan kapalı (kendiliğinden açılmaz)");
ok(/hint=\{TOOL_HINTS\[tool\]/.test(ws), "açık araç ölçüm ipucu panelin eşleştirmesine aktarılır");

// ── 6. Menü ipuçları tek kaynakta ──
ok(Object.keys(TOOL_HINTS).length === 15, `ölçüm araç ipucu sayısı 15 (${Object.keys(TOOL_HINTS).length})`);
for (const [id, hint] of Object.entries(TOOL_HINTS)) {
  ok(menu.includes(hint), `TOOL_HINTS.${id} menü kılavuzunda birebir geçiyor`);
}
ok(!/hint: "Sürükle: pencere\/seviye"/.test(ws), "ipucu metinleri Workstation'da kopyalanmıyor (tek kaynak)");
// Öne çıkan konular (guideStory → HELP_TOPICS) da bu kayıtlardan türer.
const story = read("src/lib/guideStory.ts");
ok(story.includes("from \"./helpEntries\"") && !story.includes("from \"./helpCenter\""), "guideStory veri katmanını içe aktarır (döngüsel bağımlılık yok)");
ok(HELP_PANEL_TEXT.title.length >= 8 && HELP_PANEL_TEXT.noTarget.length > 10, "panel metinleri dolu");

if (failed) { console.error(`${failed} bağlamsal yardım testi başarısız`); process.exit(1); }
console.log(`Bağlamsal yardım kapsam testleri geçti (${HELP_ENTRIES.length} kayıt, ${GUIDE_SECTIONS.length} kılavuz bölümü).`);
