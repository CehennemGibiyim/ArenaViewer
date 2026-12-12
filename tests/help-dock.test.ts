/**
 * Yardım paneli **dock** testi (`help-center-live`, a5).
 *
 * Neden: panel `Workstation` içine monteydi; `/yonetim`, `/tercihler`, `/yardim`,
 * `/resimlianlatim` sayfalarındaki `data-help-id` çapaları hiçbir panel
 * tarafından görülemiyordu. Dock bu boşluğu kapatıyor — ama yalnız "düğme var"
 * demek yetmez. Bu test üç şeyi kilitler:
 *
 *  1. **Tek kaynak**: yönetim sekmeleri `ADMIN_TABS`'tan üretilir; `AdminPanel`
 *     listeyi elle yazmaz, her sekme kendi çapasını basar ve her sekmenin
 *     yardım kaydı **vardır**.
 *  2. **Sayfa haritası dürüst**: kayıtlı her yol gerçek bir sayfa dosyasına
 *     karşılık gelir ve o sayfa `HelpDock`'u gerçekten monte eder; bilinmeyen
 *     yol `null` döner (uydurma bağ yok).
 *  3. **Seçim dürüst**: bilinmeyen sekme kayıt uydurmaz; alt yol
 *     (`/ArenaViewer/yonetim`) kök göreli yolla aynı kaydı bulur.
 */
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import {
  ADMIN_TABS, DOCK_HINT, DOCK_TOGGLE_TESTID, PAGE_HELP_ENTRY, adminTabEntryId,
  adminTabLabel, dockSelection, normalizePath, pageHelpEntry, pagePath, routeFamily,
} from "../src/lib/helpDock";
import { HELP_ENTRIES, helpEntry } from "../src/lib/helpEntries";

let failed = 0;
const ok = (cond: boolean, msg: string) => {
  if (cond) console.log(`PASS ${msg}`);
  else { failed++; console.error(`FAIL ${msg}`); }
};
const root = path.resolve(__dirname, "..");
const read = (p: string) => readFileSync(path.join(root, p), "utf8");

// ── 1. Yönetim sekmeleri tek kaynaktan ─────────────────────────────────────
const admin = read("src/components/AdminPanel.tsx");
ok(new Set(ADMIN_TABS.map((t) => t.id)).size === ADMIN_TABS.length, `sekme kimlikleri benzersiz (${ADMIN_TABS.length} sekme)`);
ok(ADMIN_TABS.every((t) => /^[a-z]+$/.test(t.id)), "sekme kimlikleri URL/çapa güvenli");
ok(ADMIN_TABS.every((t) => t.label.length >= 4), "her sekmenin okunur etiketi var");
ok(admin.includes("ADMIN_TABS.map("), "AdminPanel sekme listesini elle yazmaz (tek kaynak)");
ok(!/const tabs: \[Tab, string\]\[\] = \[\["profile"/.test(admin), "eski elle yazılmış sekme listesi kalmadı");
ok(admin.includes("data-help-id={`yonetim-${id}`}"), "her sekme düğmesi kendi çapasını basar");
ok(admin.includes('aria-current={tab === id ? "true" : undefined}'), "seçili sekme erişilebilir biçimde bildirilir");

// Her sekmenin yardım kaydı var ve kayıt tam olarak o sekmeyi gösterir.
const missingEntries = ADMIN_TABS.filter((t) => !helpEntry(t.entry));
ok(missingEntries.length === 0, `her sekmenin yardım kaydı var${missingEntries.length ? `: ${missingEntries.map((m) => m.id).join(", ")}` : ""}`);
const badAnchors = ADMIN_TABS.filter((t) => {
  const e = helpEntry(t.entry);
  return !e || !(e.anchors ?? []).includes(`yonetim-${t.id}`);
});
ok(badAnchors.length === 0, "sekme kaydı yalnız kendi sekmesini vurgular");
ok(
  ADMIN_TABS.every((t) => adminTabEntryId(t.id) === t.entry && adminTabLabel(t.id) === t.label),
  "sekme → kayıt eşlemesi iki yönde tutarlı",
);
ok(ADMIN_TABS.every((t) => (helpEntry(t.entry)?.summary.length ?? 0) >= 80), "sekme kayıtları kısa etiket değil, açıklama taşır");
ok(adminTabEntryId("olmayan-sekme") === null && adminTabLabel("olmayan-sekme") === "olmayan-sekme", "bilinmeyen sekme kayıt uydurmaz");

// ── 2. Sayfa haritası gerçek sayfalara bağlı ───────────────────────────────
const pageFile: Record<string, string> = {
  "/yonetim": "src/app/yonetim/page.tsx",
  "/tercihler": "src/app/tercihler/page.tsx",
  "/yardim": "src/app/yardim/page.tsx",
  "/resimlianlatim": "src/app/resimlianlatim/page.tsx",
  // Panelsiz sayfalar (a5 kalanı): değişken yollu paylaşım aile olarak eşlenir.
  "/giris": "src/app/giris/page.tsx",
  "/paylas": "src/app/paylas/[token]/page.tsx",
  "/ayna": "src/app/ayna/page.tsx",
};
for (const [route, entryId] of Object.entries(PAGE_HELP_ENTRY)) {
  ok(!!pageFile[route], `kayıtlı yol bir sayfaya karşılık gelir (${route})`);
  ok(!!helpEntry(entryId), `"${route}" kaydı defterde var (${entryId})`);
}
// Dock iki yerde monte edilir: sayfanın kendisinde ya da sayfanın ana panelinde
// (`/yonetim` → AdminPanel, `/tercihler` → PreferencesPanel). Test **etkin
// bileşeni** denetler: çapa basılan dosyada panel olmasa "Ekranda göster" ölü olurdu.
const dockHost: Record<string, string> = {
  "/yonetim": "src/components/AdminPanel.tsx",
  "/tercihler": "src/components/PreferencesPanel.tsx",
  "/yardim": "src/app/yardim/page.tsx",
  "/resimlianlatim": "src/app/resimlianlatim/page.tsx",
  "/giris": "src/app/giris/page.tsx",
  "/paylas": "src/app/paylas/[token]/page.tsx",
  "/ayna": "src/app/ayna/page.tsx",
};
for (const [route, file] of Object.entries(pageFile)) {
  ok(existsSync(path.join(root, file)), `sayfa dosyası diskte (${route})`);
  ok(pageHelpEntry(route) !== null, `"${route}" için kayıt eşleşiyor`);
  ok(read(dockHost[route]).includes("HelpDock"), `"${route}" sayfasında yardım paneli monte edilir`);
}
// Değişken yollu aile (`/paylas/<token>`) tek kayda indirgenir; uydurma eşleşme yok.
ok(routeFamily("/paylas/abc123") === "/paylas", "paylaşım jetonu aile köküne indirgenir");
ok(routeFamily("/paylas") === "/paylas" && routeFamily("/giris") === "/giris", "aile dışı yollar değişmez");
ok(pageHelpEntry("/paylas/abc123") === "paylas-sayfasi", "jeton yolu aile kaydını bulur");
ok(pageHelpEntry("/bilinmeyen/abc") === null, "tanınmayan değişken yol null (uydurma yok)");
ok(dockSelection("/paylas/abc123").label === "Süreli paylaşım", "aile yolunda panel etiketi aile adından gelir");
ok(dockSelection("/giris").entryId === "giris-sayfasi" && dockSelection("/ayna").entryId === "ayna-sayfasi", "giriş ve ayna sayfaları kendi kayıtlarına bağlı");

// Panel gerçekten `HelpCenter`'ı kullanır (ikinci bir kopya panel yok).
const dock = read("src/components/HelpDock.tsx");
ok(dock.includes("<HelpCenter"), "dock panelin kendisini (HelpCenter) kullanır — ikinci kopya yok");
ok(dock.includes('data-testid={DOCK_TOGGLE_TESTID}') && DOCK_TOGGLE_TESTID === "help-dock-toggle", "sayfa düğmesi görüntüleyici düğmesinden ayrı kimlik taşır");
ok(dock.includes('data-help-id="yardim-dock"'), "dock düğmesinin kendisi de çapalı (panel kendini gösterebilir)");
ok(!/aria-modal=/.test(dock), "dock modal değildir (sayfa kullanılabilir kalır)");
ok(DOCK_HINT === "", "dock'ta uydurma ipucu metni yok");

// Çapa **görünür** bir öğeye basılmalı: sr-only bir kutuya konan çapa vurguyu
// görünmez yapar ve "ekranda göster" yalan söyler.
const prefs = read("src/components/PreferencesPanel.tsx");
ok(/<select\s+data-help-id="tercihler-tema"/.test(prefs) || /data-help-id="tercihler-tema"[^>]*aria-label="Görünüm teması"/.test(prefs), "tercihler-tema çapası görünür tema seçicide");
ok(/<h2[^>]*data-help-id="tercihler-kisayol"/.test(prefs), "tercihler-kisayol çapası görünür başlıkta");
ok(!/data-help-id="[a-z-]+"\s+className="sr-only"/.test(prefs), "görünmez (sr-only) çapa yok");

// Kayıtların söz verdiği çapalar gerçekten basılı.
const pageAnchors = ["yardim-dock", "yonetim"];
for (const a of pageAnchors) {
  const owners = HELP_ENTRIES.filter((e) => (e.anchors ?? []).includes(a));
  ok(owners.length > 0, `"${a}" çapası bir kayda bağlı`);
}

// ── 3. Yol normalizasyonu ve alt yol (GitHub Pages) ─────────────────────────
ok(normalizePath("/yonetim/") === "/yonetim" && normalizePath("/yonetim?x=1") === "/yonetim", "sondaki eğik çizgi ve sorgu atılır");
ok(normalizePath("") === "/" && normalizePath("/") === "/", "kök yol '/' olur");
ok(pagePath("/ArenaViewer/yonetim", "/ArenaViewer") === "/yonetim", "alt yol öneki ayıklanır");
ok(pageHelpEntry("/ArenaViewer/tercihler", "/ArenaViewer") === "tercihler-sayfasi", "alt yolda da sayfa kaydı bulunur");
ok(pageHelpEntry("/ArenaViewer/") === null, "alt yol öneki verilmezse eşleşme uydurulmaz");
ok(pageHelpEntry("/bilinmeyen") === null, "bilinmeyen yol null (uydurma kayıt yok)");

// ── 4. Seçim: sayfa bağlamı → panel "şu an seçili" ─────────────────────────
const selAdmin = dockSelection("/yonetim", { tabId: "audit" });
ok(selAdmin.entryId === "yonetim-denetim" && selAdmin.label === "Denetim kaydı", "yönetimde açık sekme 'şu an seçili' olur");
const selAdminNoTab = dockSelection("/yonetim", { tabId: null });
ok(selAdminNoTab.entryId === "yonetim-panosu", "sekme verilmezse sayfanın kendi kaydı gösterilir");
const selUnknownTab = dockSelection("/yonetim", { tabId: "olmayan" });
ok(selUnknownTab.entryId === "yonetim-panosu", "bilinmeyen sekmede sayfa kaydına düşer (bağ kopmaz)");
const selTercihler = dockSelection("/tercihler");
ok(selTercihler.entryId === "tercihler-sayfasi" && selTercihler.label === "Kullanıcı tercihleri", "tercihler sayfası kendi kaydına bağlanır");
ok(dockSelection("/bilinmeyen").kind === "yok", "tanınmayan sayfada seçim yok (uydurma yok)");
ok(dockSelection("/ArenaViewer/yardim", { basePath: "/ArenaViewer" }).entryId === "yardim-sayfasi", "alt yolda seçim doğru");
ok(
  ADMIN_TABS.every((t) => dockSelection("/yonetim", { tabId: t.id }).entryId === t.entry),
  "her yönetim sekmesi kendi kaydını seçer",
);

// ── 5. Çekirdek kayıtlar bozulmadı ─────────────────────────────────────────
ok(HELP_ENTRIES.length >= 60 + ADMIN_TABS.length + Object.keys(PAGE_HELP_ENTRY).length - 4, `kayıt defteri büyüdü (${HELP_ENTRIES.length})`);
ok(new Set(HELP_ENTRIES.map((e) => e.id)).size === HELP_ENTRIES.length, "kayıt kimlikleri hâlâ benzersiz");
ok(
  new Set(HELP_ENTRIES.map((e) => e.id)).size === HELP_ENTRIES.length,
  "sekmeler + sayfalar + çekirdek kayıtlar çakışmıyor",
);

if (failed) { console.error(`${failed} "dock" testi başarısız`); process.exit(1); }
console.log(`Yardım dock testleri geçti (${ADMIN_TABS.length} sekme, ${Object.keys(PAGE_HELP_ENTRY).length} sayfa, ${HELP_ENTRIES.length} kayıt).`);
