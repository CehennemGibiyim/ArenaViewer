/** Kullanıcı tercihleri doğrulaması testleri. */
import { DEFAULT_PREFS, LAYOUTS, TEMPLATE_FAVORITES_MAX, WINDOW_PRESETS, isTemplateFavorite, mergePrefs, sanitizePrefs, sanitizeTemplateFavorites, toggleTemplateFavorite } from "../src/lib/prefs";

let failed = 0;
const ok = (cond: boolean, msg: string) => {
  if (cond) console.log(`PASS ${msg}`);
  else { failed++; console.error(`FAIL ${msg}`); }
};

ok(sanitizePrefs(null).constructor === Object || Object.keys(sanitizePrefs(null)).length === 0, "null girdisi boş patch");
ok(Object.keys(sanitizePrefs({ layout: "9x9", defaultWindow: "uçak" })).length === 0, "Beyaz liste dışı alanlar atılır");
ok(Object.keys(sanitizePrefs({ layout: "2x2" })).length === 1 && sanitizePrefs({ layout: "2x2" }).layout === "2x2", "Geçerli düzen kabul edilir");
const winName = WINDOW_PRESETS[1];
ok(winName !== undefined && (sanitizePrefs({ defaultWindow: winName }) as { defaultWindow?: string }).defaultWindow === winName, "Pencere ön ayarı beyaz listede");
ok(WINDOW_PRESETS.length >= 6, "Pencere ön ayarı seçenekleri mevcut");
ok(LAYOUTS.length >= 8, "Düzen seçenekleri mevcut");
ok(sanitizePrefs({ autoHangingProtocol: true, theme: "aydinlik" }).theme === undefined, "Bilinmeyen tema geçersiz sayılmalı");
ok(sanitizePrefs({ theme: "slate-light" }).theme === "slate-light", "Açık tema kabul edilmeli");
ok(mergePrefs(DEFAULT_PREFS, { layout: "3x2" }).layout === "3x2" && mergePrefs(DEFAULT_PREFS, { layout: "3x2" }).defaultWindow === "", "mergePrefs korur + uygular");

// ── şablon favorileri ──
ok(Array.isArray(DEFAULT_PREFS.templateFavorites) && DEFAULT_PREFS.templateFavorites.length === 0, "favori varsayılanı boş liste");
ok(JSON.stringify(sanitizePrefs({ templateFavorites: ["3", " 7 ", "3", "", 42, "x".repeat(65)] }).templateFavorites) === JSON.stringify(["3", "7"]), "favoriler temizlenir: trim + tekil + dizgi olmayan/uzun atılır");
ok(sanitizeTemplateFavorites("3").length === 0, "dizi olmayan girdi boş liste");
ok(sanitizeTemplateFavorites(Array.from({ length: TEMPLATE_FAVORITES_MAX + 50 }, (_, i) => String(i))).length === TEMPLATE_FAVORITES_MAX, "favori tavanı uygulanır");
ok(JSON.stringify(toggleTemplateFavorite(["1", "2"], "3")) === JSON.stringify(["1", "2", "3"]), "favori eklenir");
ok(JSON.stringify(toggleTemplateFavorite(["1", "2"], "1")) === JSON.stringify(["2"]), "favori kaldırılır");
ok(JSON.stringify(toggleTemplateFavorite(["1"], "  ")) === JSON.stringify(["1"]), "boş kimlik favoriyi değiştirmez");
const favSrc = ["1", "2"];
toggleTemplateFavorite(favSrc, "3");
ok(favSrc.length === 2, "toggle girdiyi değiştirmez");
ok(isTemplateFavorite(["5"], "5") && !isTemplateFavorite(["5"], "6"), "isTemplateFavorite");
ok(mergePrefs(DEFAULT_PREFS, { templateFavorites: ["9"] }).templateFavorites[0] === "9", "merge favorileri taşır");

if (failed) { console.error(`${failed} tercih testi başarısız`); process.exit(1); }
console.log("Tüm tercih testleri geçti.");
