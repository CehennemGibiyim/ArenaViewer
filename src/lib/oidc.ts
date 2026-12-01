/**
 * Kurumsal SSO çekirdeği — OIDC + PKCE + ID token doğrulama (w-auth / f-kimlik-rbac).
 *
 * Neden burada: kurumsal hastaneler tek oturum açma (OIDC/SAML) ister. Uygulama
 * tarafında **sahte oturum açan** bir "demo SSO" tehlikelidir; bu yüzden mod
 * ayrımı kesindir:
 *
 *  - Sahte sağlayıcı (değişken yok) **oturum açmaz** — `ssoBegin` doğrudan
 *    reddeder. Demo butonu kullanıcıyı içeri almaz.
 *  - Gerçek sağlayıcı (tüm değişkenler tanımlı) yetkilendirme kod akışı (PKCE
 *    S256) başlatır ve dönen **ID token RS256 imzası, `iss`/`aud`/`exp`/`nonce`
 *    ile doğrulanır**.
 *
 * Kriptografi Node `crypto` ile yapılır (ek bağımlılık yok): JWK → genel anahtar,
 * `RSA-SHA256` imza doğrulaması. `alg: none` ve simetrik algoritmalar reddedilir.
 *
 * Kimlik eşlemesi: `preferred_username` (yoksa e-posta yerel parçası) küçük
 * harfe çevrilip **yerel kullanıcı adı** olarak kullanılır. Otomatik hesap
 * açılmaz; eşleşme yoksa giriş reddedilir (hesap yaşam döngüsü kurumdadır).
 */
import { createHash, createPublicKey, randomBytes, verify as cryptoVerify } from "node:crypto";

export interface OidcDiscovery {
  issuer: string;
  authorization_endpoint: string;
  token_endpoint: string;
  jwks_uri: string;
  /** Tek oturum kapatma (RP-initiated logout) ucu; sağlayıcı sunmuyorsa yok. */
  end_session_endpoint?: string;
}

export interface Jwk {
  kty?: string;
  kid?: string;
  use?: string;
  alg?: string;
  n?: string;
  e?: string;
}

export interface JwksDocument {
  keys: Jwk[];
}

export const PKCE_METHOD = "S256";
export const MIN_VERIFIER = 43;
export const MAX_VERIFIER = 128;

const b64url = (b: Buffer): string =>
  b.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

/** Kriptografik rastgele değer (base64url). Varsayılan 32 bayt = 43 karakter. */
export function randomToken(bytes = 32): string {
  if (!Number.isInteger(bytes) || bytes < 16 || bytes > 64) throw new Error("Rastgele değer 16–64 bayt olmalı");
  return b64url(randomBytes(bytes));
}

/**
 * PKCE çifti (RFC 7636). `verifier` verilmezse üretilir; verilen değer
 * 43–128 karakter ve `[A-Za-z0-9-._~]` olmalıdır.
 */
export function pkcePair(verifier?: string): { verifier: string; challenge: string; method: "S256" } {
  const v = verifier ?? randomToken(32);
  if (v.length < MIN_VERIFIER || v.length > MAX_VERIFIER) throw new Error("PKCE verifier 43–128 karakter olmalı");
  if (!/^[A-Za-z0-9\-._~]+$/.test(v)) throw new Error("PKCE verifier geçersiz karakter içeriyor");
  return { verifier: v, challenge: b64url(createHash("sha256").update(v).digest()), method: PKCE_METHOD };
}

export interface AuthorizeParams {
  clientId: string;
  redirectUri: string;
  state: string;
  nonce: string;
  challenge: string;
  scope?: string;
  /** `max_age` (sn): sağlayıcı oturumu bundan eskiyse yeniden doğrular. */
  maxAgeSec?: number;
  /** `acr_values`: istenen güvence düzeyleri (boşlukla ayrılır). */
  acrValues?: string[];
  /** `prompt` (ör. `login`), isteğe bağlı. */
  prompt?: string;
}

/** Yetkilendirme adresini kurar; boş/eksik alan varsa istisna fırlatır. */
export function buildAuthorizeUrl(d: OidcDiscovery, p: AuthorizeParams): string {
  if (!d.authorization_endpoint) throw new Error("authorization_endpoint yok");
  for (const [k, v] of Object.entries({ clientId: p.clientId, redirectUri: p.redirectUri, state: p.state, nonce: p.nonce, challenge: p.challenge })) {
    if (!String(v ?? "").trim()) throw new Error(`SSO parametresi eksik: ${k}`);
  }
  const u = new URL(d.authorization_endpoint);
  u.searchParams.set("response_type", "code");
  u.searchParams.set("client_id", p.clientId);
  u.searchParams.set("redirect_uri", p.redirectUri);
  u.searchParams.set("scope", p.scope ?? "openid profile email");
  u.searchParams.set("state", p.state);
  u.searchParams.set("nonce", p.nonce);
  u.searchParams.set("code_challenge", p.challenge);
  u.searchParams.set("code_challenge_method", PKCE_METHOD);
  if (typeof p.maxAgeSec === "number" && Number.isFinite(p.maxAgeSec) && p.maxAgeSec >= 0) {
    u.searchParams.set("max_age", String(Math.floor(p.maxAgeSec)));
  }
  if (p.acrValues && p.acrValues.length) u.searchParams.set("acr_values", p.acrValues.join(" "));
  if (p.prompt) u.searchParams.set("prompt", p.prompt);
  return u.toString();
}

export interface IdTokenClaims {
  iss: string;
  aud: string | string[];
  sub: string;
  exp: number;
  iat?: number;
  nonce?: string;
  preferred_username?: string;
  email?: string;
  name?: string;
  [k: string]: unknown;
}

export interface DecodedJwt {
  header: { alg?: string; kid?: string; typ?: string };
  claims: IdTokenClaims;
  signingInput: string;
  signature: Buffer;
}

const b64urlDecode = (s: string): Buffer | null => {
  if (!/^[A-Za-z0-9\-_]+$/.test(s)) return null;
  try {
    return Buffer.from(s.replace(/-/g, "+").replace(/_/g, "/"), "base64");
  } catch {
    return null;
  }
};

/** JWT'yi imza doğrulamadan ayrıştırır (doğrulama `verifyIdToken` içinde). */
export function decodeJwt(token: string): { ok: true; jwt: DecodedJwt } | { ok: false; reason: string } {
  const parts = String(token ?? "").trim().split(".");
  if (parts.length !== 3) return { ok: false, reason: "ID token üç parçalı değil" };
  const [h, c, s] = parts;
  const hb = b64urlDecode(h);
  const cb = b64urlDecode(c);
  const sb = b64urlDecode(s);
  if (!hb || !cb || !sb) return { ok: false, reason: "ID token base64url çözülemedi" };
  let header: DecodedJwt["header"];
  let claims: IdTokenClaims;
  try {
    header = JSON.parse(hb.toString("utf8")) as DecodedJwt["header"];
    claims = JSON.parse(cb.toString("utf8")) as IdTokenClaims;
  } catch {
    return { ok: false, reason: "ID token JSON çözülemedi" };
  }
  if (!header || typeof header.alg !== "string") return { ok: false, reason: "ID token başlığında alg yok" };
  if (!claims || typeof claims !== "object") return { ok: false, reason: "ID token yükü nesne değil" };
  return { ok: true, jwt: { header, claims, signingInput: `${h}.${c}`, signature: sb } };
}

export interface VerifyOptions {
  jwks: JwksDocument;
  issuer: string;
  audience: string;
  /** Beklenen nonce (yetkilendirme isteğinde üretilen). */
  nonce?: string;
  /** Testler için sabit zaman (ms). */
  now?: number;
  /** Saat kayması toleransı (sn). */
  skewSec?: number;
}

export type VerifyResult =
  | { ok: true; claims: IdTokenClaims; kid: string }
  | { ok: false; reason: string };

/** Anahtar seçimi: `kid` eşleşmesi; kid yoksa tek RSA anahtarı kabul edilir. */
function pickKey(jwks: JwksDocument, kid?: string): Jwk | null {
  const keys = (jwks?.keys ?? []).filter((k) => k && k.kty === "RSA" && k.n && k.e);
  if (kid) return keys.find((k) => k.kid === kid) ?? null;
  return keys.length === 1 ? keys[0] : null;
}

/**
 * ID token doğrulaması: yalnız RS256, imza + `iss` + `aud` + `exp`/`iat` + `nonce`.
 * Simetrik algoritmalar (HS*) ve `none` reddedilir — istemci sırrı ile imzalanmış
 * token'lar tarayıcıdan gelen akışta güvenilir değildir.
 */
export function verifyIdToken(token: string, opts: VerifyOptions): VerifyResult {
  const dec = decodeJwt(token);
  if (!dec.ok) return dec;
  const { header, claims, signingInput, signature } = dec.jwt;
  if (header.alg !== "RS256") return { ok: false, reason: `Desteklenmeyen imza algoritması: ${header.alg}` };
  const jwk = pickKey(opts.jwks, header.kid);
  if (!jwk) return { ok: false, reason: "ID token imza anahtarı (kid) JWKS içinde bulunamadı" };
  let key;
  try {
    key = createPublicKey({ key: { kty: "RSA", n: jwk.n, e: jwk.e }, format: "jwk" });
  } catch {
    return { ok: false, reason: "JWK genel anahtara çevrilemedi" };
  }
  let valid = false;
  try {
    valid = cryptoVerify("RSA-SHA256", Buffer.from(signingInput, "utf8"), key, signature);
  } catch {
    valid = false;
  }
  if (!valid) return { ok: false, reason: "ID token imzası geçersiz" };

  if (claims.iss !== opts.issuer) return { ok: false, reason: "ID token `iss` beklenen sağlayıcıya ait değil" };
  const aud = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  if (!aud.includes(opts.audience)) return { ok: false, reason: "ID token `aud` istemci kimliğiyle eşleşmiyor" };
  const now = opts.now ?? Date.now();
  const skew = (opts.skewSec ?? 60) * 1000;
  if (typeof claims.exp !== "number" || !Number.isFinite(claims.exp)) return { ok: false, reason: "ID token `exp` alanı yok" };
  if (claims.exp * 1000 + skew <= now) return { ok: false, reason: "ID token süresi dolmuş" };
  if (typeof claims.iat === "number" && claims.iat * 1000 > now + skew) return { ok: false, reason: "ID token `iat` gelecekte" };
  if (opts.nonce !== undefined && claims.nonce !== opts.nonce) return { ok: false, reason: "ID token `nonce` eşleşmiyor (olası tekrar saldırısı)" };
  if (!claims.sub || typeof claims.sub !== "string") return { ok: false, reason: "ID token `sub` yok" };
  return { ok: true, claims, kid: header.kid ?? "" };
}

/**
 * Talepten yerel kullanıcı adı: `preferred_username` → e-posta yerel parçası.
 * Yerelde hesap otomatik açılmaz; eşleşmezse giriş reddedilir.
 */
export function usernameFromClaims(claims: Pick<IdTokenClaims, "preferred_username" | "email">): string | null {
  const raw = String(claims.preferred_username ?? "").trim() || String(claims.email ?? "").trim().split("@")[0];
  const norm = raw
    .toLocaleLowerCase("tr-TR")
    .replace(/[^a-z0-9._-]/g, "")
    .slice(0, 64);
  if (norm.length < 2) return null;
  if (!/^[a-z0-9]/.test(norm)) return null;
  return norm;
}

/** Keşif belgesini doğrular (alanlar eksikse neden döner). */
export function parseDiscovery(body: unknown): { ok: true; discovery: OidcDiscovery } | { ok: false; reason: string } {
  const b = (body ?? {}) as Record<string, unknown>;
  const need = ["issuer", "authorization_endpoint", "token_endpoint", "jwks_uri"] as const;
  for (const k of need) {
    if (typeof b[k] !== "string" || !(b[k] as string).trim()) return { ok: false, reason: `Keşif belgesinde ${k} yok` };
  }
  for (const k of ["authorization_endpoint", "token_endpoint", "jwks_uri"] as const) {
    try {
      const u = new URL(String(b[k]));
      if (u.protocol !== "https:" && u.protocol !== "http:") return { ok: false, reason: `${k} http(s) değil` };
    } catch {
      return { ok: false, reason: `${k} geçerli URL değil` };
    }
  }
  let endSession: string | undefined;
  if (typeof b.end_session_endpoint === "string" && b.end_session_endpoint.trim()) {
    try {
      const u = new URL(b.end_session_endpoint);
      if (u.protocol === "https:" || u.protocol === "http:") endSession = b.end_session_endpoint.trim();
    } catch {
      // Geçersiz logout ucu yok sayılır; giriş akışı buna bağlı değildir.
    }
  }
  return {
    ok: true,
    discovery: {
      issuer: String(b.issuer).trim(),
      authorization_endpoint: String(b.authorization_endpoint),
      token_endpoint: String(b.token_endpoint),
      jwks_uri: String(b.jwks_uri),
      ...(endSession ? { end_session_endpoint: endSession } : {}),
    },
  };
}
