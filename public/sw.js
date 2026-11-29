/* AtikViewer hizmet işçisi (PWA): yalnızca statik varlıkları önbelleğe alır.
 *
 * Klinik veri asla önbelleğe alınmaz: /api, /paylas ve rapor sayfaları ağdan
 * gelir. Bu sayede çevrimdışı açılışta eski hasta bilgisi gösterilmez; açılış
 * kabuğu (statik shell) çevrimdışı da çalışır.
 *
 * Yollar hizmet işçisinin **kapsamından** türetilir: GitHub Pages'te site
 * `/ArenaViewer/` altında yayımlanır ve kök mutlak yollar (`/giris`,
 * `/icons/...`) orada 404 verir — bu yüzden kabuk kurulumu sessizce
 * başarısız olurdu (kayıt olur, çevrimdışı destek hiç kurulmazdı).
 */
const VERSION = "atikviewer-v2";
const STATIC_CACHE = `${VERSION}-static`;
const RUNTIME_CACHE = `${VERSION}-runtime`;
/** Kapsam: "/" veya "/ArenaViewer/" → sondaki eğik çizgi atılır ("", "/ArenaViewer"). */
const BASE = new URL(self.registration.scope).pathname.replace(/\/+$/, "");
const SHELL = ["/offline.html", "/icons/icon-192.png", "/icons/icon-512.png"];
const STATIC_PREFIXES = ["/_next/static/", "/wasm/", "/codecs/", "/icons/", "/kilavuz/"];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(STATIC_CACHE)
      // Her dosya ayrı denenir: biri 404/eksikse kurulum tamamen düşmez.
      .then((c) => Promise.all(SHELL.map((p) => c.add(BASE + p).catch(() => undefined))))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => !k.startsWith(VERSION)).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

/** basePath ön ekini atar: "/ArenaViewer/api/x" → "/api/x" */
function rel(pathname) {
  return BASE && (pathname === BASE || pathname.startsWith(`${BASE}/`)) ? pathname.slice(BASE.length) || "/" : pathname;
}

function isStaticAsset(pathname) {
  return STATIC_PREFIXES.some((p) => pathname.startsWith(p));
}

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET" || new URL(req.url).origin !== self.location.origin) return;
  const path = rel(new URL(req.url).pathname);

  // Klinik/uzak kaynak: hiçbir şekilde önbelleğe yazma.
  if (path.startsWith("/api") || path.startsWith("/paylas") || path === "/cevrimdisi") return;

  if (isStaticAsset(path)) {
    event.respondWith(
      caches.match(req, { ignoreSearch: true }).then((hit) =>
        hit ||
        fetch(req).then((res) => {
          if (res.ok) {
            const copy = res.clone();
            caches.open(RUNTIME_CACHE).then((c) => c.put(req, copy));
          }
          return res;
        }),
      ),
    );
    return;
  }

  // Sayfa gezinmesi: ağdan al; yalnız statik kabuk çevrimdışı kullanılabilir.
  if (req.mode === "navigate") {
    event.respondWith(
      fetch(req).catch(() => caches.match(req).then((r) => r || offlinePage())),
    );
  }
});

/**
 * Çevrimdışı sayfası — basePath'e göre sunulur.
 *
 * `public/offline.html` içindeki «Tekrar dene» bağlantısı kök mutlaktır
 * (`/giris`); GitHub Pages'te site `/<repo>/` altında olduğu için o bağlantı
 * 404 verirdi. Sayfa sunulurken kök mutlak yollar kapsam ön ekiyle yeniden
 * yazılır. Sabit metin değişimi (DOM'a kullanıcı girdisi yazılmaz).
 */
function offlinePage() {
  return caches.match(BASE + "/offline.html").then(async (r) => {
    if (!r) return new Response("Çevrimdışı", { status: 503, headers: { "Content-Type": "text/plain; charset=utf-8" } });
    if (!BASE) return r;
    const html = (await r.text()).replace(/href="\//g, `href="${BASE}/`);
    return new Response(html, { status: 200, headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" } });
  });
}
