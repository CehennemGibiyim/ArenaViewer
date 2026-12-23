/**
 * Erişim kapısı (`ACCESS_TOKEN`), CSRF ve yönlendirme adresi — `src/proxy.ts`.
 *
 * Üç hata sınıfını sabitler:
 *  1. Kapı açıkken zamanlayıcı, HBYS, modalite, paylaşım alıcısı ve SSO dönüşü
 *     401 alıyordu: bu istekler ACCESS_TOKEN taşımaz, kendi kanıtını taşır.
 *  2. IdP'nin tarayıcı üzerinden gönderdiği SAML yanıtı CSRF denetimine takılıyordu.
 *  3. Yönlendirme ve bağlantılar sunucunun dinlediği adresle (0.0.0.0) üretiliyordu.
 */
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { NextRequest } from "next/server";

process.env.ACCESS_TOKEN = "kapi-anahtari";
process.env.SESSION_SECRET = "test-oturum-anahtari";
process.env.CRON_SECRET = "cron-anahtari";
process.env.HIS_API_KEY = "his-anahtari";
process.env.INGEST_API_KEY = "ingest-anahtari";
process.env.METRICS_TOKEN = "metrik-anahtari";
process.env.AV_RATE_LIMIT = "off";

async function main() {
  const { proxy } = await import("../src/proxy");
  const { MACHINE_ENDPOINTS } = await import("../src/lib/server/access");
  const { issueSessionCookie, SESSION_COOKIE } = await import("../src/lib/server/session");
  const { appOrigin, clientIp, externalOrigin, mailOrigin, redirectLocal, requestOrigin } = await import("../src/lib/server/requestOrigin");

  const call = async (path: string, headers: Record<string, string> = {}, method = "GET") =>
    (await proxy(new NextRequest(`http://0.0.0.0:3000${path}`, { method, headers: { host: "pacs.kurum.local", ...headers } }))).status;
  const passes = async (path: string, headers: Record<string, string> = {}, method = "GET") => (await call(path, headers, method)) === 200;

  // ── 1) Kapı: kanıt yoksa kapalı ──
  assert.equal(await call("/api/studies"), 401);
  assert.equal(await call("/yonetim"), 303);
  assert.ok(await passes("/api/studies", { authorization: "Bearer kapi-anahtari" }), "ACCESS_TOKEN başlığı");
  assert.ok(await passes("/api/studies", { cookie: "atik_session=kapi-anahtari" }), "ACCESS_TOKEN çerezi");
  const session = issueSessionCookie(7, "s".repeat(24))!;
  assert.ok(await passes("/api/studies", { cookie: `${SESSION_COOKIE}=${session}` }), "imzalı oturum (SSO ile giren kişi anahtarı yazmaz)");
  assert.equal(await call("/api/studies", { cookie: `${SESSION_COOKIE}=${session}x` }), 401, "bozuk imza");

  // ── 2) Makine anahtarı yalnız kendi ucunda geçer ──
  for (const [path, rule] of Object.entries(MACHINE_ENDPOINTS)) {
    const key = process.env[rule.env]!;
    const header: Record<string, string> = rule.header === "authorization" ? { authorization: `Bearer ${key}` } : { "x-api-key": key };
    assert.ok(await passes(path, header, "POST"), `${path}: ${rule.env} kapıyı geçer`);
    assert.equal(await call(path, {}, "POST"), 401, `${path}: anahtarsız kapalı`);
    assert.equal(await call("/api/studies", header), 401, `${rule.env} başka ucu açmaz`);
    delete process.env[rule.env];
    assert.equal(await call(path, rule.header === "authorization" ? { authorization: "Bearer " } : { "x-api-key": "" }, "POST"), 401, `${rule.env} tanımsızken boş anahtar geçmez`);
    process.env[rule.env] = key;
  }
  // Liste bayatlamasın: anahtarla çağrılan her uç listede, listedeki her uç gerçekten anahtar istiyor.
  const api = "src/app/api";
  const routes = (readdirSync(api, { recursive: true }) as string[]).filter((f) => f.endsWith("route.ts") && statSync(join(api, f)).isFile());
  const keyed = routes.filter((f) => /cronAuth\(req|headers\.get\("x-api-key"\)|=== `Bearer \$\{token\}`|!== `Bearer \$\{token\}`|process\.env\.CRON_SECRET[\s\S]*timingSafeEqual/.test(readFileSync(join(api, f), "utf8")));
  assert.deepEqual(keyed.map((f) => `/api/${f.replace(/\/route\.ts$/, "")}`).sort(), Object.keys(MACHINE_ENDPOINTS).sort(),
    "kendi anahtarıyla çağrılan uçlar MACHINE_ENDPOINTS ile aynı olmalı");

  // ── 3) Kapının dışında kalanlar ──
  for (const path of ["/api/health", "/api/health/live", "/api/health/ready", "/giris", "/paylas/jeton", "/api/share/jeton", "/api/share/jeton/image/3",
    "/api/auth/saml/start", "/api/auth/saml/metadata", "/api/auth/oidc/start", "/manifest.webmanifest", "/sw.js"]) {
    assert.ok(await passes(path), `${path} anahtarsız açılır`);
  }
  assert.ok(await passes("/api/shares/jeton/unlock", {}, "POST"), "paylaşım kodu anahtarsız sorulur");
  for (const [path, method] of [["/api/shares", "GET"], ["/api/shares/jeton", "DELETE"], ["/paylas/jeton/alt", "GET"], ["/api/auth/sessions", "GET"]] as const) {
    assert.notEqual(await call(path, {}, method), 200, `${method} ${path} kapının arkasında`);
  }

  // ── 4) CSRF: SAML dönüşü başka kökenden gelir, diğer yazmalar gelemez ──
  const idp = { origin: "https://idp.kurum.local", "sec-fetch-site": "cross-site", cookie: "av_csrf=abc", "x-forwarded-proto": "https" };
  assert.ok(await passes("/api/auth/saml/callback", idp, "POST"), "IdP'nin POST'u uca ulaşır");
  assert.equal(await call("/api/auth/login", idp, "POST"), 403, "başka uçta köken denetimi sürer");

  // ── 5) Adres üretimi ──
  const req = (headers: Record<string, string> = {}) => new NextRequest("http://0.0.0.0:3000/x", { headers });
  assert.equal(requestOrigin(req({ host: "pacs.kurum.local", "x-forwarded-proto": "https, http" })), "https://pacs.kurum.local");
  assert.equal(requestOrigin(req({ host: "ic:3000", "x-forwarded-host": "pacs.kurum.local" })), "http://pacs.kurum.local");
  assert.equal(externalOrigin(req({ host: "ic:3000" }), { APP_URL: "https://pacs.kurum.local/" }), "https://pacs.kurum.local", "APP_URL önceliklidir");
  assert.equal(appOrigin({ APP_URL: "javascript:alert(1)" }), "");
  assert.equal(appOrigin({ APP_URL: "" }), "");
  assert.equal(mailOrigin(req({ host: "kotu.example" }), { NODE_ENV: "production" }), "", "e-posta bağlantısı istek başlığından üretilmez");
  assert.equal(mailOrigin(req({ host: "kotu.example" }), { NODE_ENV: "production", APP_URL: "https://pacs.kurum.local" }), "https://pacs.kurum.local");
  assert.equal(redirectLocal("/giris").headers.get("location"), "/giris", "yönlendirme görelidir");
  assert.equal(clientIp(req({ "x-forwarded-for": "1.2.3.4" }), {}), "", "TRUST_PROXY olmadan başlıktaki IP yazılmaz");
  assert.equal(clientIp(req({ "x-forwarded-for": "1.2.3.4, 5.6.7.8" }), { TRUST_PROXY: "1" }), "1.2.3.4");
  const leaking = routes.filter((f) => /nextUrl\.origin/.test(readFileSync(join(api, f), "utf8")));
  assert.deepEqual(leaking, [], "uçlar dinlenen adresi (`nextUrl.origin`) dış adres sanmaz");

  console.log(`PASS erişim kapısı: ${Object.keys(MACHINE_ENDPOINTS).length} makine ucu, paylaşım, SSO oturumu, SAML dönüşü, adres üretimi`);
}

main().catch((e) => { console.error(e); process.exit(1); });
