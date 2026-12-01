/**
 * Kurumsal SSO (OIDC) çekirdeği ve akışı — w-auth / f-kimlik-rbac.
 *
 * Kapsam: PKCE (RFC 7636 vektörü), rastgele değer, yetkilendirme adresi,
 * keşif belgesi doğrulaması, **gerçek RSA imza doğrulaması** (üretilen anahtar
 * çiftiyle imzalanmış ID token'lar), `iss`/`aud`/`exp`/`nonce`/`kid` hataları,
 * `alg: none`/HS256 reddi, kullanıcı adı eşlemesi, sahte sağlayıcının oturum
 * AÇMAMASI, state/PKCE zorunluluğu ve uç/arayüz değişmezleri.
 */
import { createPublicKey, generateKeyPairSync, sign as cryptoSign } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  buildAuthorizeUrl, decodeJwt, parseDiscovery, pkcePair, randomToken, usernameFromClaims, verifyIdToken,
  type IdTokenClaims, type JwksDocument,
} from "../src/lib/oidc";
import {
  resetOidcCache, ssoBegin, ssoComplete, ssoConfigured, ssoStatus,
} from "../src/lib/server/oidcSso";
import type { EnvLike } from "../src/lib/integrationAdapters";

let failed = 0;
const ok = (cond: boolean, msg: string) => {
  if (cond) console.log(`PASS ${msg}`);
  else { failed++; console.error(`FAIL ${msg}`); }
};
const eq = (a: unknown, b: unknown, msg: string) =>
  ok(JSON.stringify(a) === JSON.stringify(b), `${msg} (beklenen ${JSON.stringify(b)}, gelen ${JSON.stringify(a)})`);
const throws = (fn: () => unknown, msg: string) => {
  let t = false;
  try { fn(); } catch { t = true; }
  ok(t, msg);
};

// ── PKCE ──
const rfc = pkcePair("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk");
eq(rfc.challenge, "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM", "PKCE S256 RFC 7636 vektörü");
eq(rfc.method, "S256", "PKCE yöntemi S256");
eq(pkcePair("a".repeat(43)).verifier, "a".repeat(43), "43 karakterlik verifier kabul edilir");
throws(() => pkcePair("kisa"), "kısa verifier reddedilir");
throws(() => pkcePair("x".repeat(129)), "uzun verifier reddedilir");
throws(() => pkcePair("a".repeat(42) + "!"), "geçersiz karakter reddedilir");

// ── rastgele değer ──
const r1 = randomToken();
ok(r1.length >= 40 && /^[A-Za-z0-9\-_]+$/.test(r1), "rastgele değer base64url üretilir");
ok(randomToken() !== r1, "rastgele değerler tekrar etmez");
throws(() => randomToken(8), "kısa rastgele değer reddedilir");

// ── keşif belgesi ──
const disc = {
  issuer: "https://sso.kurum.invalid",
  authorization_endpoint: "https://sso.kurum.invalid/authorize",
  token_endpoint: "https://sso.kurum.invalid/token",
  jwks_uri: "https://sso.kurum.invalid/jwks",
};
eq(parseDiscovery(disc), { ok: true, discovery: disc }, "geçerli keşif belgesi ayrıştırılır");
ok(!parseDiscovery({}).ok, "eksik keşif belgesi reddedilir");
ok(!parseDiscovery({ ...disc, token_endpoint: "ftp://x/y" }).ok, "http(s) olmayan uç reddedilir");

// ── yetkilendirme adresi ──
const url = new URL(buildAuthorizeUrl(disc, {
  clientId: "atikviewer", redirectUri: "https://app.kurum.invalid/api/auth/oidc/callback",
  state: "st", nonce: "no", challenge: "ch",
}));
eq(url.searchParams.get("response_type"), "code", "authorization code akışı");
eq(url.searchParams.get("code_challenge_method"), "S256", "PKCE yöntemi adreste");
eq(url.searchParams.get("scope"), "openid profile email", "varsayılan kapsam");
eq([url.searchParams.get("state"), url.searchParams.get("nonce"), url.searchParams.get("code_challenge")], ["st", "no", "ch"], "state/nonce/challenge taşınır");
throws(() => buildAuthorizeUrl(disc, { clientId: "", redirectUri: "x", state: "s", nonce: "n", challenge: "c" }), "eksik istemci kimliği reddedilir");

// ── ID token doğrulama (gerçek RSA) ──
const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const jwk = publicKey.export({ format: "jwk" }) as { kty: string; n: string; e: string };
const jwks: JwksDocument = { keys: [{ ...jwk, kid: "k1", alg: "RS256", use: "sig" }] };
const b64u = (b: Buffer | string) => Buffer.from(b).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const now = Math.floor(Date.now() / 1000);
const baseClaims: IdTokenClaims = {
  iss: disc.issuer, aud: "atikviewer", sub: "abc", exp: now + 300, iat: now, nonce: "no",
  preferred_username: "Ayse.Yilmaz", name: "Ayşe Yılmaz",
};
const signJwt = (claims: Partial<IdTokenClaims>, opts: { alg?: string; kid?: string; key?: typeof privateKey } = {}) => {
  const header = { alg: opts.alg ?? "RS256", kid: opts.kid ?? "k1", typ: "JWT" };
  const input = `${b64u(JSON.stringify(header))}.${b64u(JSON.stringify(claims))}`;
  const sig = cryptoSign("RSA-SHA256", Buffer.from(input, "utf8"), opts.key ?? privateKey);
  return `${input}.${b64u(sig)}`;
};
const opts = { jwks, issuer: disc.issuer, audience: "atikviewer", nonce: "no", now: Date.now() };
const good = verifyIdToken(signJwt(baseClaims), opts);
ok(good.ok && good.claims.sub === "abc" && good.kid === "k1", "geçerli RS256 ID token doğrulanır");
const tampered = (() => {
  const parts = signJwt(baseClaims).split(".");
  parts[1] = b64u(JSON.stringify({ ...baseClaims, sub: "saldirgan" }));
  return parts.join(".");
})();
ok(!verifyIdToken(tampered, opts).ok, "yük değiştirilirse imza geçersiz olur");
ok(!verifyIdToken(signJwt(baseClaims, { alg: "none" }), opts).ok, "alg=none reddedilir");
ok(!verifyIdToken(signJwt(baseClaims, { alg: "HS256" }), opts).ok, "simetrik algoritma reddedilir");
ok(!verifyIdToken(signJwt(baseClaims, { kid: "yok" }), opts).ok, "bilinmeyen kid reddedilir");
ok(!verifyIdToken(signJwt(baseClaims, { key: generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey }), opts).ok, "başka anahtarla imzalanmış token reddedilir");
ok(!verifyIdToken(signJwt({ ...baseClaims, iss: "https://baska.invalid" }), opts).ok, "iss uyuşmazlığı reddedilir");
ok(!verifyIdToken(signJwt({ ...baseClaims, aud: "baska" }), opts).ok, "aud uyuşmazlığı reddedilir");
ok(verifyIdToken(signJwt({ ...baseClaims, aud: ["baska", "atikviewer"] }), opts).ok, "aud dizisinde istemci varsa kabul");
ok(!verifyIdToken(signJwt({ ...baseClaims, exp: now - 180 }), opts).ok, "süresi dolmuş token reddedilir");
ok(!verifyIdToken(signJwt({ ...baseClaims, iat: now + 3600 }), opts).ok, "gelecekteki iat reddedilir");
ok(!verifyIdToken(signJwt({ ...baseClaims, nonce: "baska" }), opts).ok, "nonce uyuşmazlığı (tekrar saldırısı) reddedilir");
ok(!verifyIdToken(signJwt({ ...baseClaims, sub: "" } as Partial<IdTokenClaims>), opts).ok, "sub yoksa reddedilir");
ok(!verifyIdToken("bozuk.token", opts).ok, "bozuk token reddedilir");
ok(!verifyIdToken(signJwt(baseClaims), { ...opts, jwks: { keys: [] } }).ok, "boş JWKS ile doğrulama yapılamaz");
ok(!decodeJwt("a.b.c.d").ok, "dört parçalı token reddedilir");

// ── kullanıcı adı eşlemesi ──
eq(usernameFromClaims({ preferred_username: "Ayse.Yilmaz" }), "ayse.yilmaz", "preferred_username küçük harfe çevrilir");
eq(usernameFromClaims({ email: "Mehmet@Kurum.Example" }), "mehmet", "e-posta yerel parçası kullanılır");
eq(usernameFromClaims({}), null, "kullanıcı adı yoksa null");
eq(usernameFromClaims({ preferred_username: "!!" }), null, "geçersiz karakterler null");
eq(usernameFromClaims({ preferred_username: ".gizli" }), null, "nokta ile başlayan ad reddedilir");

// ── akış: mod ayrımı ──
const empty: EnvLike = {};
const full: EnvLike = { OIDC_ISSUER: disc.issuer, OIDC_CLIENT_ID: "atikviewer", OIDC_CLIENT_SECRET: "gizli-sso-sirri" };
ok(!ssoConfigured(empty), "değişken yoksa SSO kapalı");
ok(ssoConfigured(full), "tüm değişkenler varsa SSO açık");
ok(ssoStatus(empty).reason.includes("oturum açmaz"), "sahte sağlayıcı oturum açmadığını söyler");
eq(ssoStatus({ OIDC_ISSUER: disc.issuer }).available, false, "yarım yapılandırmada SSO kapalı");

async function main(): Promise<void> {
  const boom = (() => { throw new Error("ağa çıkılmamalı"); }) as unknown as typeof fetch;
  const b0 = await ssoBegin({ redirectUri: "https://app.kurum.invalid/api/auth/oidc/callback" }, empty, boom);
  ok(!b0.ok && b0.status === 503, "sahte sağlayıcıda akış başlatılmaz (ağa çıkmaz)");
  const c0 = await ssoComplete({
    code: "c", state: "s", expectedState: "s", nonce: "n", verifier: "v".repeat(43),
    redirectUri: "https://app.kurum.invalid/api/auth/oidc/callback",
  }, empty, boom);
  ok(!c0.ok && c0.status === 503, "sahte sağlayıcıda callback oturum açmaz");

  // Gerçek sağlayıcı: keşif + JWKS + token uçları sahte fetch ile taklit edilir.
  resetOidcCache();
  let tokenCalls = 0;
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const u = String(input);
    const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status }) as unknown as Response;
    if (u.endsWith("/.well-known/openid-configuration")) return json(disc);
    if (u.endsWith("/jwks")) return json(jwks);
    if (u.endsWith("/token")) {
      tokenCalls++;
      const body = new URLSearchParams(String(init?.body ?? ""));
      if (body.get("client_secret") !== "gizli-sso-sirri") return json({ error: "invalid_client" }, 401);
      return json({ id_token: signJwt({ ...baseClaims, nonce: b1.nonce }), access_token: "at" });
    }
    return json({}, 404);
  }) as unknown as typeof fetch;

  resetOidcCache();
  const b1 = await ssoBegin({ redirectUri: "https://app.kurum.invalid/api/auth/oidc/callback" }, full, fetchImpl);
  ok(b1.ok && b1.url.includes("code_challenge=") && b1.url.includes(`state=${b1.state}`), "gerçek sağlayıcıda yetkilendirme adresi kurulur");
  ok(b1.verifier.length >= 43, "PKCE verifier üretilir");

  resetOidcCache();
  const c1 = await ssoComplete({
    code: "kod", state: b1.state, expectedState: b1.state, nonce: b1.nonce, verifier: b1.verifier,
    redirectUri: "https://app.kurum.invalid/api/auth/oidc/callback",
  }, full, fetchImpl);
  ok(c1.ok && c1.username === "ayse.yilmaz" && c1.mode === "live", "callback ID token'ı doğrular ve kullanıcı adını verir");

  tokenCalls = 0;
  const c2 = await ssoComplete({
    code: "kod", state: "baska", expectedState: b1.state, nonce: b1.nonce, verifier: b1.verifier,
    redirectUri: "https://app.kurum.invalid/api/auth/oidc/callback",
  }, full, fetchImpl);
  ok(!c2.ok && c2.status === 400 && tokenCalls === 0, "state uyuşmazlığı token ucuna gitmeden reddedilir");

  const c3 = await ssoComplete({
    code: "kod", state: b1.state, expectedState: b1.state, nonce: b1.nonce, verifier: "",
    redirectUri: "https://app.kurum.invalid/api/auth/oidc/callback",
  }, full, fetchImpl);
  ok(!c3.ok && c3.status === 400, "PKCE verifier yoksa reddedilir");

  const failToken = (async (input: RequestInfo | URL) => {
    const u = String(input);
    if (u.endsWith("/.well-known/openid-configuration")) return new Response(JSON.stringify(disc), { status: 200 }) as unknown as Response;
    if (u.endsWith("/jwks")) return new Response(JSON.stringify(jwks), { status: 200 }) as unknown as Response;
    return new Response(JSON.stringify({ error: "invalid_grant" }), { status: 400 }) as unknown as Response;
  }) as unknown as typeof fetch;
  resetOidcCache();
  const c4 = await ssoComplete({
    code: "kod", state: "s", expectedState: "s", nonce: "n", verifier: b1.verifier,
    redirectUri: "https://app.kurum.invalid/api/auth/oidc/callback",
  }, full, failToken);
  ok(!c4.ok && c4.status === 502, "token ucu hatası sessizce yutulmaz");

  // ── kaynak değişmezleri ──
  const src = (p: string) => readFileSync(join(process.cwd(), p), "utf8");
  const start = src("src/app/api/auth/oidc/start/route.ts");
  ok(start.includes("ssoConfigured") && start.includes("httpOnly: true"), "başlatma ucu yalnız yapılandırılmışsa çalışır, çerezler HttpOnly");
  ok(start.includes("safeReturnPath"), "dönüş yolu göreli tutulur (açık yönlendirme koruması)");
  const cb = src("src/app/api/auth/oidc/callback/route.ts");
  ok(cb.includes("ssoComplete") && cb.includes("auth.sso_login") && cb.includes("auth.sso_denied"), "callback doğrular ve girişi denetime yazar");
  ok(cb.includes("findAccountByUsername") && cb.includes("acc.active"), "otomatik hesap açılmaz; yerel hesap aranır ve etkin olmalı");
  ok(!cb.includes("insert(users)"), "callback kullanıcı oluşturmaz");
  const login = src("src/components/LoginForm.tsx");
  ok(login.includes("Kurumsal SSO") && login.includes("/api/auth/oidc/start"), "giriş ekranı SSO düğmesini gösterir");
  const page = src("src/app/giris/page.tsx");
  ok(page.includes("ssoStatus") && page.includes("providerStatus(\"identity\")"), "giriş sayfası SSO durumunu sunucudan alır");
  const proxy = src("src/proxy.ts");
  ok(proxy.includes('pathname === "/api/auth/oidc/start"') && proxy.includes('pathname === "/api/auth/oidc/callback"'), "SSO yolları erişim kapısından önce geçer (login gibi)");
  ok(!proxy.includes('startsWith("/api/auth/oidc")'), "SSO muafiyeti tüm /api/auth/oidc alt ağacına genişletilmez");
  const pkg = JSON.parse(src("package.json")) as { scripts: Record<string, string> };
  ok(!!pkg.scripts["test:oidc-sso"] && pkg.scripts.test.includes("test:oidc-sso"), "SSO testi kayıtlı ve tam pakete bağlı");
}

void main().then(() => {
  if (failed) {
    console.error(`\n${failed} SSO testi başarısız.`);
    process.exit(1);
  }
  console.log("\nTüm SSO testleri geçti.");
}).catch((e) => { console.error(e); process.exit(1); });
