/**
 * Kurumsal SSO (OIDC) giriş politikası — w-auth.
 *
 * Bu modül **saf** karar verir: token doğrulandıktan sonra hangi iddia kabul
 * edilir, hangi rol verilebilir, oturum ne kadar taze olmalı? Ağ çağrısı yoktur;
 * bu yüzden tek tek test edilebilir.
 *
 * Güvenli varsayılanlar (hepsi ortam değişkeniyle gevşetilebilir):
 *  - **MFA zorunlu**: `amr` çok faktörlü bir yöntem içermeli ya da `acr`
 *    tanımlı değerlerden biri olmalı. Kurum MFA sunmuyorsa `OIDC_MFA=optional`.
 *  - **Tazelik**: `auth_time` en çok `OIDC_MAX_AUTH_AGE_MIN` (varsayılan 480 dk)
 *    önce olmalı; `0` ile kapatılabilir.
 *  - **Rol yalnız açık listeden**: `OIDC_ADMIN_GROUPS` boşsa IdP yönetici rolü
 *    veremez; liste doluysa yalnız **tam eşleşen** grup `yonetici` yapar.
 *    `OIDC_VIEWER_GROUPS` ile `arator` (salt okunur) verilebilir. Alt dize/joker/
 *    önek eşleşmesi yoktur. Varsayılan olarak IdP rolü **yalnız yükseltir**
 *    (yönetici); `arator` ataması (daraltma) `OIDC_ROLE_SYNC=1` ile açıkça
 *    istenmelidir — yanlış grup yapılandırması hekimi kilitlemesin.
 *  - **Alan adı listesi** (`OIDC_ALLOWED_EMAIL_DOMAINS`) tanımlıysa e-posta bu
 *    alan adlarından biri olmalı.
 *
 * Sınır: IdP'de **devre dışı bırakılan** kullanıcının açık oturumu yalnız
 * back-channel logout ile veya yerel pasifleştirme ile düşer; IdP'ye her istekte
 * sorulmaz (performans). Bu, oturum ömrü (varsayılan 8 saat) kadar bir penceredir.
 */
import { decodeJwt, verifyIdToken, type IdTokenClaims, type JwksDocument } from "./oidc";
import type { EnvLike } from "./integrationAdapters";

export const BACKCHANNEL_LOGOUT_EVENT = "http://schemas.openid.net/event/backchannel-logout";

/** `amr` içinde çok faktörlü sayılan yöntemler. */
export const MFA_AMR = ["mfa", "otp", "hwk", "swk", "totp", "webauthn", "fido", "passkey"] as const;

export const DEFAULT_MAX_AUTH_AGE_MIN = 480;
export const DEFAULT_SCOPE = "openid profile email";

export interface SsoConfig {
  adminGroups: string[];
  viewerGroups: string[];
  /** IdP rolü kaynak kabul edilsin mi? (varsayılan: yalnız yükseltme) */
  roleSync: boolean;
  allowedEmailDomains: string[];
  requireMfa: boolean;
  acrValues: string[];
  maxAuthAgeSec: number;
  scope: string;
  sloEnabled: boolean;
}

const list = (v: unknown): string[] =>
  String(v ?? "")
    .split(",")
    .map((x) => x.trim())
    .filter(Boolean);

const normGroup = (s: string): string => s.trim().toLocaleLowerCase("tr-TR");

/** Ortamdan politika okur; geçersiz sayılar varsayılana döner (sessiz gevşeme yok). */
export function ssoConfig(env: EnvLike = process.env): SsoConfig {
  const rawAge = String(env.OIDC_MAX_AUTH_AGE_MIN ?? "").trim();
  const minutes = rawAge ? Number(rawAge) : NaN; // boş değer "0" sayılmamalı
  const maxAuthAgeSec = Number.isFinite(minutes) && minutes >= 0 ? Math.floor(minutes * 60) : DEFAULT_MAX_AUTH_AGE_MIN * 60;
  const mfaRaw = String(env.OIDC_MFA ?? "").trim().toLocaleLowerCase("tr-TR");
  return {
    adminGroups: list(env.OIDC_ADMIN_GROUPS).map(normGroup),
    viewerGroups: list(env.OIDC_VIEWER_GROUPS).map(normGroup),
    roleSync: String(env.OIDC_ROLE_SYNC ?? "").trim() === "1",
    allowedEmailDomains: list(env.OIDC_ALLOWED_EMAIL_DOMAINS).map((d) => d.replace(/^@/, "").toLocaleLowerCase("tr-TR")),
    // Varsayılan zorunlu; yalnız açıkça "optional" yazılırsa gevşer.
    requireMfa: mfaRaw !== "optional" && mfaRaw !== "gerekmiyor",
    acrValues: list(env.OIDC_ACR_VALUES),
    maxAuthAgeSec,
    scope: String(env.OIDC_SCOPE ?? "").trim() || DEFAULT_SCOPE,
    sloEnabled: String(env.OIDC_SLO ?? "").trim() === "1",
  };
}

/** `groups` / `roles` iddiasını diziye çevirir (string veya dizi olabilir). */
export function claimGroups(claims: IdTokenClaims | null | undefined): string[] {
  const c = claims as Record<string, unknown> | null | undefined;
  const raw = c?.groups ?? c?.roles ?? [];
  if (Array.isArray(raw)) return raw.filter((g): g is string => typeof g === "string" && !!g.trim());
  if (typeof raw === "string") return raw.split(/[,;]/).map((g) => g.trim()).filter(Boolean);
  return [];
}

/** `amr` iddiası (dizi ya da boşlukla ayrılmış metin). */
export function claimAmr(claims: IdTokenClaims | null | undefined): string[] {
  const amr = (claims as Record<string, unknown> | null | undefined)?.amr;
  if (Array.isArray(amr)) return amr.filter((a): a is string => typeof a === "string");
  if (typeof amr === "string") return amr.split(/[\s,]+/).filter(Boolean);
  return [];
}

/**
 * IdP iddialarından **yalnız açık listedeki tam grup eşleşmesiyle** yönetici
 * rolü. Liste boşsa `null` — IdP üzerinden yetki yükseltmesi yoktur.
 */
export function roleFromClaims(
  claims: IdTokenClaims | null | undefined,
  cfg: SsoConfig
): { role: "yonetici" | "arator"; group: string } | null {
  const groups = claimGroups(claims);
  for (const g of groups) {
    if (cfg.adminGroups.length && cfg.adminGroups.includes(normGroup(g))) {
      return { role: "yonetici", group: g.slice(0, 80) };
    }
  }
  for (const g of groups) {
    if (cfg.viewerGroups.length && cfg.viewerGroups.includes(normGroup(g))) {
      return { role: "arator", group: g.slice(0, 80) };
    }
  }
  return null;
}

/** MFA kanıtı: `amr` çok faktörlü yöntem içeriyor ya da `acr` izinli değerlerden biri. */
export function mfaSatisfied(claims: IdTokenClaims | null | undefined, cfg: SsoConfig): boolean {
  const acr = String((claims as Record<string, unknown> | null | undefined)?.acr ?? "").trim();
  if (cfg.acrValues.length && acr && cfg.acrValues.includes(acr)) return true;
  const amr = claimAmr(claims).map((a) => a.toLocaleLowerCase("tr-TR"));
  return amr.some((a) => (MFA_AMR as readonly string[]).includes(a));
}

export interface SsoAssessment {
  ok: boolean;
  reason: string;
  /** Denetime yazılacak, kişisel veri içermeyen güvence özeti. */
  assurance: { mfa: boolean; acr: string; amr: string[]; authAgeSec: number };
}

/**
 * Token doğrulandıktan sonraki kabul kontrolü: MFA, tazelik ve alan adı.
 * Hata nedenleri kullanıcıya gösterilebilir; sır/iddia içermez.
 */
export function assessLogin(
  claims: IdTokenClaims,
  cfg: SsoConfig,
  nowMs: number = Date.now()
): SsoAssessment {
  const c = claims as Record<string, unknown>;
  const acr = String(c.acr ?? "").trim();
  const amr = claimAmr(claims).map((a) => a.toLocaleLowerCase("tr-TR"));
  const authTime = Number(c.auth_time);
  const authAgeSec = Number.isFinite(authTime) && authTime > 0 ? Math.max(0, Math.floor(nowMs / 1000 - authTime)) : -1;
  const assurance = { mfa: mfaSatisfied(claims, cfg), acr: acr.slice(0, 40), amr: amr.slice(0, 6), authAgeSec };

  if (cfg.allowedEmailDomains.length) {
    const email = String(claims.email ?? "").trim().toLocaleLowerCase("tr-TR");
    const domain = email.includes("@") ? email.split("@").pop() ?? "" : "";
    if (!domain || !cfg.allowedEmailDomains.includes(domain)) {
      return { ok: false, reason: "SSO e-posta alan adı kurumun izin verdiği listede değil.", assurance };
    }
  }

  if (cfg.requireMfa && !assurance.mfa) {
    return { ok: false, reason: "SSO oturumu çok faktörlü doğrulama kanıtı taşımıyor (amr/acr).", assurance };
  }
  if (cfg.acrValues.length && cfg.requireMfa && !cfg.acrValues.includes(acr) && !assurance.mfa) {
    return { ok: false, reason: "SSO `acr` değeri kurumun istediği güvence düzeyinde değil.", assurance };
  }

  if (cfg.maxAuthAgeSec > 0) {
    if (authAgeSec < 0) {
      return { ok: false, reason: "SSO oturumunun yaşı (`auth_time`) kanıtlanamadı; yeniden giriş gerekir.", assurance };
    }
    if (authAgeSec > cfg.maxAuthAgeSec) {
      return { ok: false, reason: "SSO oturumu çok eski; yeniden kimlik doğrulaması gerekir.", assurance };
    }
  }
  return { ok: true, reason: "", assurance };
}

export interface LogoutTokenCheck {
  ok: boolean;
  reason: string;
  sub: string;
  sid: string;
}

/**
 * Back-channel logout token doğrulaması (OIDC Back-Channel Logout 1.0).
 *
 * - İmza/`iss`/`aud`/`exp` `verifyIdToken` ile doğrulanır (RS256, JWKS).
 * - Token **nonce taşımamalı** (ID token ile karıştırılmamalı).
 * - `events` içinde logout olayı bulunmalı.
 * - `sid` ya da `sub` en az biri olmalı (hangisi varsa o oturumlar düşer).
 */
export function verifyLogoutToken(
  token: string,
  opts: { jwks: JwksDocument; issuer: string; audience: string; now?: number; skewSec?: number }
): LogoutTokenCheck {
  const dec = decodeJwt(token);
  if (!dec.ok) return { ok: false, reason: dec.reason, sub: "", sid: "" };
  if (dec.jwt.claims.nonce !== undefined) {
    return { ok: false, reason: "Logout token `nonce` taşımamalı", sub: "", sid: "" };
  }
  const v = verifyIdToken(token, { jwks: opts.jwks, issuer: opts.issuer, audience: opts.audience, now: opts.now, skewSec: opts.skewSec });
  if (!v.ok) return { ok: false, reason: v.reason, sub: "", sid: "" };
  const c = v.claims as Record<string, unknown>;
  const events = c.events;
  const hasEvent =
    !!events && typeof events === "object" && Object.prototype.hasOwnProperty.call(events as object, BACKCHANNEL_LOGOUT_EVENT);
  if (!hasEvent) return { ok: false, reason: `Logout token 'events' içinde ${BACKCHANNEL_LOGOUT_EVENT} yok`, sub: "", sid: "" };
  const sid = typeof c.sid === "string" ? c.sid.trim() : "";
  const sub = typeof v.claims.sub === "string" ? v.claims.sub.trim() : "";
  if (!sid && !sub) return { ok: false, reason: "Logout token `sid` veya `sub` taşımıyor", sub: "", sid: "" };
  return { ok: true, reason: "", sub, sid };
}
