/**
 * PWA / mobil hazırık testleri: manifest, hizmet işçisi kapsamı ve kayıt bekçisi.
 * Klinik verinin önbelleğe alınmaması açısından hizmet işçisi içeriği denetlenir.
 */
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

let failed = 0;
const ok = (cond: boolean, msg: string) => {
  if (cond) console.log(`PASS ${msg}`);
  else { failed++; console.error(`FAIL ${msg}`); }
};
const root = path.resolve(__dirname, "..");
const read = (p: string) => readFileSync(path.join(root, p), "utf8");

// ── manifest ──
ok(existsSync(path.join(root, "public/manifest.webmanifest")), "manifest dosyası var");
const m = JSON.parse(read("public/manifest.webmanifest"));
ok(m.name && m.short_name === "AtikViewer", `ad/short_name (${m.short_name})`);
ok(m.lang === "tr-TR" && m.dir === "ltr", "dil/tr ve yön/ltr");
ok(["standalone", "fullscreen"].includes(m.display), `display = ${m.display}`);
ok(m.start_url.startsWith("/"), `start_url = ${m.start_url}`);
ok(m.background_color && m.theme_color, "arka plan/tema rengi tanımlı");
ok(Array.isArray(m.icons) && m.icons.some((i: { sizes?: string }) => i.sizes === "192x192") && m.icons.some((i: { sizes?: string }) => i.sizes === "512x512"),
  "192 ve 512 simgeleri listeli");
for (const ic of m.icons) ok(existsSync(path.join(root, "public", ic.src.replace(/^\//, ""))), `simge dosyası mevcut: ${ic.src}`);

// ── hizmet işçisi ──
ok(existsSync(path.join(root, "public/sw.js")), "sw.js var");
const sw = read("public/sw.js");
ok(sw.includes('"/api"'), "API yolları önbellek kurulardan çıkarılıyor");
ok(!/caches\.put\(\s*req/.test(sw), "bilinmeyen istekler önbelleğe yazılmıyor");
ok(sw.includes('"/offline.html"') || sw.includes("/offline.html"), "çevrimdışı sayfasına düşüş var");
ok(sw.includes("skipWaiting") && sw.includes("clients.claim"), "yeni sürüm devralmayı uygular");
// GitHub Pages'te site /ArenaViewer/ altındadır: kabuk yolları kök mutlak
// yazılırsa kurulum sessizce 404 verir (kayıt olur, çevrimdışı hiç kurulmaz).
ok(sw.includes("self.registration.scope") && /const BASE =/.test(sw), "kabuk yolları hizmet işçisi kapsamından türetiliyor (basePath)");
ok(!/const SHELL = \["\/giris"/.test(sw), "kabuk kök mutlak yol içermiyor");
ok(sw.includes("c.add(BASE + p).catch") || sw.includes("catch(() => undefined)"), "tek dosya 404 kurulumu düşürmüyor");

// ── çevrimdışı sayfası ──
const off = read("public/offline.html");
ok(off.includes("Çevrimdışı") && off.includes("/giris"), "çevrimdışı sayfası Türkçe ve yeniden deneme bağlantısı içeriyor");
ok(!off.includes("fetch(") && !off.includes("/api/"), "çevrimdışı sayfa hasta verisi istemiyor");
// GitHub Pages'te site /<repo>/ altında: kök mutlak "/giris" orada 404 verir,
// yani çevrimdışı sayfadaki «Tekrar dene» bağlantısı ölü olurdu.
// Sayfada DOM'a yol yazan betik YOK (CodeQL: "DOM text reinterpreted as HTML");
// basePath yeniden yazımı hizmet işçisinde, sunum sırasında ve sabit metinle yapılır.
ok(off.includes("data-retry-link") && !off.includes("<script"), "çevrimdışı sayfada betik yok (yeniden yazım hizmet işçisinde)");
ok(sw.includes("offlinePage") && sw.includes('replace(/href="\\//g'), "hizmet işçisi çevrimdışı sayfayı basePath ile sunuyor");

// ── çevrimdışı kopya: kalan süre görünürlüğü ──
// Süre dolduğunda liste sessizce kaybolmamalı: modal kalan süreyi yazar ve
// «kopya yok» ile «süresi doldu» ayrı mesajlarla anlatılır.
const wl = read("src/components/WorklistModal.tsx");
ok(/offlineCopyStatus\(offlineMeta\?\.savedAt/.test(wl), "çalışma listesi kalan süreyi kopya durumundan hesaplıyor");
ok(wl.includes("formatRemaining(offlineKalan.remainingMs)"), "kalan süre insan okunur biçimde gösteriliyor");
ok(wl.includes("kopyanın süresi doldu"), "süresi dolmuş kopya ayrı durum olarak yazılıyor");
ok(wl.includes("peekOfflineCache") && /expired[\s\S]{0,400}Süresi doldu|süresi doldu/.test(wl), "süresi dolan kopya «kopya yok»tan ayrılıyor (silmeden bakan okuma)");
ok(wl.includes("data-offline-remaining"), "kalan süre durumu işaretli (test/otomasyon için)");
ok(/setInterval\(\(\) => setNowTick/.test(wl) && /clearInterval/.test(wl), "sayaç 30 sn'de bir tazelenir ve kapanışta temizlenir");

// ── kayıt ve meta ──
const reg = read("src/components/ServiceWorkerRegister.tsx");
ok(reg.includes('process.env.NODE_ENV !== "production"'), "hizmet işçisi yalnızca üretimde kaydediliyor");
ok(/register\(swUrl/.test(reg) && reg.includes("/sw.js`"), "sw.js basePath'li kaydediliyor (Pages alt yolunda 404 yok)");
ok(/scope: `\$\{process\.env\.NEXT_PUBLIC_BASE_PATH/.test(reg), "service worker kapsamı basePath'e ayarlı");
const layout = read("src/app/layout.tsx");
// GitHub Pages alt yolunda kök mutlak yol 404 verir → basePath ön eki zorunlu.
ok(/manifest: `\$\{BASE\}\/manifest\.webmanifest`/.test(layout), "layout manifest bağlantısını veriyor (basePath'li)");
ok(/const BASE = process\.env\.NEXT_PUBLIC_BASE_PATH/.test(layout), "manifest/ikon yolları basePath'ten türetiliyor");
ok(layout.includes("viewportFit: \"cover\"") && layout.includes("themeColor:"), "viewport/themeColor tanımlı");
ok(layout.includes("<ServiceWorkerRegister />"), "kayıt bileşeni yerleştirilmiş");
ok(layout.includes("<OfflineCacheCleanup />") && read("src/components/OfflineCacheCleanup.tsx").includes("clearLegacyOfflineCaches"), "açılışta riskli eski kopyalar temizlenir");

if (failed) { console.error(`${failed} PWA testi başarısız`); process.exit(1); }
console.log("Tüm PWA/mobil testleri geçti.");
