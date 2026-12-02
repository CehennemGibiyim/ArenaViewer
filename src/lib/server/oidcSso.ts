/**
 * OIDC SSO sunucu akışı (w-auth / f-kimlik-rbac).
 *
 * Sahte sağlayıcı (ortam değişkeni yok) **oturum açmaz**: `ssoBegin`/`ssoComplete`
 * 503 döner. Bu bilinçli bir güvenlik kararıdır — demo SSO'su gerçek kimlik
 * doğrulaması gibi görünmemelidir. Gerçek sağlayıcıda yetkilendirme kodu + PKCE
 * (S256) kullanılır, dönen ID token `@/lib/oidc` ile imza/`iss`/`aud`/`exp`/`nonce`
 * açısından doğrulanır.
 *
 * Keşif belgesi ve JWKS 5 dakika önbelleklenir; tüm ağ çağrıları 5 sn zaman
 * aşımlıdır ve istisna fırlatmaz. Sırlar (client_secret) yalnız istek gövdesinde
 * kullanılır; yanıt/günlük/denetim metinlerine yazılmaz.
 */
import {
  buildAuthorizeUrl, parseDiscovery, pkcePair, randomToken, usernameFromClaims, verifyIdToken,
  type IdTokenClaims, type JwksDocument, type OidcDiscovery,
} from "@/lib/oidc";
import { providerStatus, type EnvLike } from "@/lib/integrationAdapters";
import { assessLogin, roleFromClaims, ssoConfig, verifyLogoutToken, type SsoAssessment } from "@/lib/ssoPolicy";

export const SSO_STATE_COOKIE = "av_sso_state";
export const SSO_NONCE_COOKIE = "av_sso_nonce";
export const SSO_VERIFIER_COOKIE = "av_sso_verifier";
export const SSO_COOKIE_PATH = "/api/auth/oidc";
export const SSO_TTL_SECONDS = 600;

const CACHE_MS = 5 * 60 * 1000;
const TIMEOUT_MS = 5000;

interface Cached<T> { value: T; at: number }
const cache: { discovery?: Cached<OidcDiscovery>; jwks?: Cached<JwksDocument> } = {};

/** Testler ve yapılandırma değişikliği için önbelleği boşaltır. */
export function resetOidcCache(): void {
  delete cache.discovery;
  delete cache.jwks;
}

export function ssoConfigured(env: EnvLike = process.env): boolean {
  return providerStatus("identity", env).mode === "live";
}

/** Giriş ekranında gösterilecek durum (sır içermez). */
export function ssoStatus(env: EnvLike = process.env): { available: boolean; reason: string } {
  const st = providerStatus("identity", env);
  if (st.mode === "live") return { available: true, reason: "Kurumsal SSO etkin." };
  if (st.mode === "mock") {
    return { available: false, reason: "SSO yapılandırılmadı. Sahte sağlayıcı oturum açmaz; yerel hesap kullanın." };
  }
  return { available: false, reason: st.reason };
}

const normBase = (v: string): string => v.trim().replace(/\/+$/, "");

async function getJson(url: string, init: RequestInit, fetchImpl: typeof fetch): Promise<{ ok: boolean; status: number; body: unknown; error?: string }> {
  try {
    const r = await fetchImpl(url, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS) });
    const text = await r.text().catch(() => "");
    let body: unknown = null;
    if (text) {
      try { body = JSON.parse(text); } catch { body = text.slice(0, 200); }
    }
    return { ok: r.ok, status: r.status, body };
  } catch (e) {
    return { ok: false, status: 0, body: null, error: e instanceof Error ? e.message.slice(0, 160) : "ağ hatası" };
  }
}

async function discovery(env: EnvLike, fetchImpl: typeof fetch): Promise<{ ok: true; value: OidcDiscovery } | { ok: false; reason: string }> {
  const now = Date.now();
  if (cache.discovery && now - cache.discovery.at < CACHE_MS) return { ok: true, value: cache.discovery.value };
  const issuer = normBase(String(env.OIDC_ISSUER ?? ""));
  const res = await getJson(`${issuer}/.well-known/openid-configuration`, { method: "GET", headers: { Accept: "application/json" } }, fetchImpl);
  if (!res.ok) return { ok: false, reason: res.error ? `Keşif belgesi alınamadı: ${res.error}` : `Keşif belgesi ${res.status} döndü` };
  const parsed = parseDiscovery(res.body);
  if (!parsed.ok) return { ok: false, reason: parsed.reason };
  cache.discovery = { value: parsed.discovery, at: now };
  return { ok: true, value: parsed.discovery };
}

async function jwks(d: OidcDiscovery, env: EnvLike, fetchImpl: typeof fetch): Promise<{ ok: true; value: JwksDocument } | { ok: false; reason: string }> {
  const now = Date.now();
  if (cache.jwks && now - cache.jwks.at < CACHE_MS) return { ok: true, value: cache.jwks.value };
  const res = await getJson(d.jwks_uri, { method: "GET", headers: { Accept: "application/json" } }, fetchImpl);
  if (!res.ok) return { ok: false, reason: res.error ? `JWKS alınamadı: ${res.error}` : `JWKS ${res.status} döndü` };
  const keys = (res.body as JwksDocument | null)?.keys;
  if (!Array.isArray(keys) || keys.length === 0) return { ok: false, reason: "JWKS boş" };
  void env;
  cache.jwks = { value: { keys }, at: now };
  return { ok: true, value: { keys } };
}

export interface SsoBeginResult {
  ok: boolean;
  url: string;
  state: string;
  nonce: string;
  verifier: string;
  reason: string;
  status: number;
}

/** Yetkilendirme akışını başlatır. Sahte/yarım yapılandırmada **ağa çıkmaz**. */
export async function ssoBegin(
  params: { redirectUri: string; state?: string; nonce?: string; verifier?: string },
  env: EnvLike = process.env,
  fetchImpl: typeof fetch = fetch,
): Promise<SsoBeginResult> {
  const st = providerStatus("identity", env);
  if (st.mode !== "live") {
    return { ok: false, url: "", state: "", nonce: "", verifier: "", status: 503, reason: ssoStatus(env).reason };
  }
  const d = await discovery(env, fetchImpl);
  if (!d.ok) return { ok: false, url: "", state: "", nonce: "", verifier: "", status: 502, reason: d.reason };
  const pair = pkcePair(params.verifier);
  const state = params.state ?? randomToken(24);
  const nonce = params.nonce ?? randomToken(24);
  const cfg = ssoConfig(env);
  let url: string;
  try {
    url = buildAuthorizeUrl(d.value, {
      clientId: String(env.OIDC_CLIENT_ID ?? "").trim(),
      redirectUri: params.redirectUri,
      state, nonce, challenge: pair.challenge,
      scope: cfg.scope,
      // Tazelik ve güvence sağlayıcıdan **istenir**; sağlamazsa callback reddeder.
      maxAgeSec: cfg.maxAuthAgeSec > 0 ? cfg.maxAuthAgeSec : undefined,
      acrValues: cfg.acrValues.length ? cfg.acrValues : undefined,
    });
  } catch (e) {
    return { ok: false, url: "", state: "", nonce: "", verifier: "", status: 500, reason: e instanceof Error ? e.message : "Yetkilendirme adresi kurulamadı" };
  }
  return { ok: true, url, state, nonce, verifier: pair.verifier, status: 200, reason: "" };
}

export interface SsoCompleteResult {
  ok: boolean;
  status: number;
  reason: string;
  username: string;
  claims: IdTokenClaims | null;
  mode: string;
  /** IdP özne kimliği (oturum bağlama / back-channel logout için). */
  subject: string;
  /** IdP oturum kimliği (`sid` iddiası) — varsa. */
  idpSid: string;
  /** IdP'nin verdiği rol: yalnız açık grup listelerinden, aksi hâlde null. */
  role: "yonetici" | "arator" | null;
  /** Denetime yazılacak güvence özeti (kişisel veri yok). */
  assurance: SsoAssessment["assurance"] | null;
}

const EMPTY_EXTRA = { subject: "", idpSid: "", role: null, assurance: null } as const;

/** Callback: kodu değiştirir, ID token'ı doğrular ve yerel kullanıcı adını verir. */
export async function ssoComplete(
  params: { code: string; state: string; expectedState: string; nonce: string; verifier: string; redirectUri: string },
  env: EnvLike = process.env,
  fetchImpl: typeof fetch = fetch,
): Promise<SsoCompleteResult> {
  const st = providerStatus("identity", env);
  if (st.mode !== "live") {
    return { ok: false, status: 503, reason: ssoStatus(env).reason, username: "", claims: null, mode: st.mode, ...EMPTY_EXTRA };
  }
  if (!params.code.trim()) return { ok: false, status: 400, reason: "Yetkilendirme kodu yok", username: "", claims: null, mode: "live", ...EMPTY_EXTRA };
  if (!params.state || !params.expectedState || params.state !== params.expectedState) {
    return { ok: false, status: 400, reason: "`state` eşleşmiyor; akış başka bir oturumdan gelmiş olabilir", username: "", claims: null, mode: "live", ...EMPTY_EXTRA };
  }
  if (!params.verifier) return { ok: false, status: 400, reason: "PKCE verifier çerezi yok", username: "", claims: null, mode: "live", ...EMPTY_EXTRA };

  const d = await discovery(env, fetchImpl);
  if (!d.ok) return { ok: false, status: 502, reason: d.reason, username: "", claims: null, mode: "live", ...EMPTY_EXTRA };

  const form = new URLSearchParams({
    grant_type: "authorization_code",
    code: params.code,
    redirect_uri: params.redirectUri,
    client_id: String(env.OIDC_CLIENT_ID ?? "").trim(),
    client_secret: String(env.OIDC_CLIENT_SECRET ?? "").trim(),
    code_verifier: params.verifier,
  });
  const tok = await getJson(d.value.token_endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
    body: form.toString(),
  }, fetchImpl);
  if (!tok.ok) {
    return { ok: false, status: 502, reason: tok.error ? `Token ucu hatası: ${tok.error}` : `Token ucu ${tok.status} döndü`, username: "", claims: null, mode: "live", ...EMPTY_EXTRA };
  }
  const idToken = (tok.body as { id_token?: unknown } | null)?.id_token;
  if (typeof idToken !== "string" || !idToken) return { ok: false, status: 502, reason: "Token yanıtında id_token yok", username: "", claims: null, mode: "live", ...EMPTY_EXTRA };

  const key = await jwks(d.value, env, fetchImpl);
  if (!key.ok) return { ok: false, status: 502, reason: key.reason, username: "", claims: null, mode: "live", ...EMPTY_EXTRA };

  const v = verifyIdToken(idToken, {
    jwks: key.value,
    issuer: d.value.issuer,
    audience: String(env.OIDC_CLIENT_ID ?? "").trim(),
    nonce: params.nonce || undefined,
  });
  if (!v.ok) return { ok: false, status: 401, reason: v.reason, username: "", claims: null, mode: "live", ...EMPTY_EXTRA };

  const username = usernameFromClaims(v.claims);
  if (!username) return { ok: false, status: 403, reason: "Kimlik sağlayıcı kullanılabilir kullanıcı adı sağlamadı", username: "", claims: v.claims, mode: "live", ...EMPTY_EXTRA };

  // Politika: MFA/tazelik/alan adı. Sağlayıcı bunları sağlamıyorsa oturum AÇILMAZ.
  const policy = assessLogin(v.claims, ssoConfig(env));
  if (!policy.ok) {
    return {
      ok: false, status: 403, reason: policy.reason, username, claims: v.claims, mode: "live",
      subject: String(v.claims.sub ?? ""), idpSid: "", role: null, assurance: policy.assurance,
    };
  }
  const role = roleFromClaims(v.claims, ssoConfig(env))?.role ?? null;
  const sid = typeof (v.claims as Record<string, unknown>).sid === "string" ? String((v.claims as Record<string, unknown>).sid).slice(0, 128) : "";
  return {
    ok: true, status: 200, reason: "", username, claims: v.claims, mode: "live",
    subject: String(v.claims.sub ?? "").slice(0, 255), idpSid: sid, role, assurance: policy.assurance,
  };
}

/**
 * RP-initiated logout adresi (OIDC Session Management). `OIDC_SLO=1` değilse boş
 * döner; keşif belgesinde `end_session_endpoint` yoksa da boş döner (zorlanmaz).
 * Ağ hatası oturum kapatmayı **engellemez**; çağıran yalnız yerel çıkışı yapar.
 */
export async function ssoLogoutUrl(
  postLogoutRedirectUri: string,
  env: EnvLike = process.env,
  fetchImpl: typeof fetch = fetch,
): Promise<string> {
  const cfg = ssoConfig(env);
  if (!cfg.sloEnabled) return "";
  if (providerStatus("identity", env).mode !== "live") return "";
  const d = await discovery(env, fetchImpl);
  if (!d.ok) return "";
  const end = d.value.end_session_endpoint ?? "";
  if (!end) return "";
  try {
    const u = new URL(end);
    // Açık yönlendirme koruması: yalnız https (yerel geliştirmede localhost http).
    const localHost = /^(localhost|127\.0\.0\.1|\[::1\])$/.test(u.hostname);
    if (!(u.protocol === "https:" || (u.protocol === "http:" && localHost))) return "";
    u.searchParams.set("client_id", String(env.OIDC_CLIENT_ID ?? "").trim());
    if (postLogoutRedirectUri) u.searchParams.set("post_logout_redirect_uri", postLogoutRedirectUri);
    return u.toString();
  } catch {
    return "";
  }
}

export interface BackchannelResult {
  ok: boolean;
  status: number;
  reason: string;
  sub: string;
  sid: string;
}

/**
 * Back-channel logout: IdP'nin imzalı `logout_token`'ı ile oturumları düşürür.
 * Token doğrulanmadan **hiçbir** oturum iptal edilmez; yanıt gövdesi sır içermez.
 */
export async function backchannelLogout(
  token: string,
  env: EnvLike = process.env,
  fetchImpl: typeof fetch = fetch,
): Promise<BackchannelResult> {
  const fail = (status: number, reason: string): BackchannelResult => ({ ok: false, status, reason, sub: "", sid: "" });
  if (providerStatus("identity", env).mode !== "live") return fail(503, ssoStatus(env).reason);
  const raw = String(token ?? "").trim();
  if (!raw || raw.length > 8192) return fail(400, "logout_token yok ya da çok uzun");
  const d = await discovery(env, fetchImpl);
  if (!d.ok) return fail(502, d.reason);
  const key = await jwks(d.value, env, fetchImpl);
  if (!key.ok) return fail(502, key.reason);
  const v = verifyLogoutToken(raw, {
    jwks: key.value,
    issuer: d.value.issuer,
    audience: String(env.OIDC_CLIENT_ID ?? "").trim(),
  });
  if (!v.ok) return fail(401, v.reason);
  return { ok: true, status: 200, reason: "", sub: v.sub, sid: v.sid };
}
