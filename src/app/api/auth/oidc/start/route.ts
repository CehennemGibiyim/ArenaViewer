import { NextRequest, NextResponse } from "next/server";
import {
  SSO_COOKIE_PATH, SSO_NONCE_COOKIE, SSO_STATE_COOKIE, SSO_TTL_SECONDS, SSO_VERIFIER_COOKIE,
  ssoBegin, ssoConfigured,
} from "@/lib/server/oidcSso";
import { safeReturnPath } from "@/lib/integrationAdapters";

export const dynamic = "force-dynamic";

/** Dönüş adresi: açıkça tanımlıysa o, değilse isteğin kökeni + sabit yol. */
function redirectUriFor(req: NextRequest): string {
  const explicit = (process.env.OIDC_REDIRECT_URL ?? "").trim();
  if (explicit) return explicit;
  return `${req.nextUrl.origin}/api/auth/oidc/callback`;
}

/**
 * SSO başlatır (GET): state/nonce/PKCE üretip HttpOnly çerezlerde saklar ve
 * kimlik sağlayıcının yetkilendirme adresine yönlendirir.
 *
 * Sahte/yarım yapılandırmada **oturum açılmaz**; kullanıcı giriş ekranına
 * açık bir mesajla geri döner (demo SSO'su gerçek kimlik doğrulanmış gibi
 * görünmemelidir).
 */
export async function GET(req: NextRequest) {
  const origin = req.nextUrl.origin;
  if (!ssoConfigured()) {
    return NextResponse.redirect(new URL("/giris?sso=yapilandirilmadi", origin));
  }
  const next = safeReturnPath(req.nextUrl.searchParams.get("next") ?? undefined) ?? "/";
  const r = await ssoBegin({ redirectUri: redirectUriFor(req) });
  if (!r.ok) return NextResponse.redirect(new URL("/giris?sso=hata", origin));

  const res = NextResponse.redirect(r.url);
  const secure = process.env.NODE_ENV === "production";
  const base = { httpOnly: true, sameSite: "lax" as const, secure, path: SSO_COOKIE_PATH, maxAge: SSO_TTL_SECONDS };
  res.cookies.set(SSO_STATE_COOKIE, r.state, base);
  res.cookies.set(SSO_NONCE_COOKIE, r.nonce, base);
  res.cookies.set(SSO_VERIFIER_COOKIE, r.verifier, base);
  // Dönüş yolu çerezde tutulur (URL'de taşınmaz; açık yönlendirme riski yok).
  res.cookies.set("av_sso_next", next, { ...base, path: "/" });
  return res;
}
