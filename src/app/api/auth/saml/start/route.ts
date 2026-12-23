import { NextRequest, NextResponse } from "next/server";
import { externalOrigin, redirectLocal } from "@/lib/server/requestOrigin";
import { authnRequestRedirect, newSamlId, SAML_COOKIE, samlConfig, signSamlState } from "@/lib/server/saml";
import { returnPathOr } from "@/lib/returnPath";

export const dynamic = "force-dynamic";

/**
 * SAML SP-initiated giriş: AuthnRequest üretilir, imzalı durum çerezi yazılır ve
 * tarayıcı IdP'ye yönlendirilir (HTTP-Redirect binding, DEFLATE + base64).
 *
 * Durum çerezi 10 dakika yaşar; `InResponseTo` ve `RelayState` buradaki değerlerle
 * eşleşmezse dönüş reddedilir (CSRF ve yanıt karıştırma koruması).
 */
export async function GET(req: NextRequest) {
  const cfg = samlConfig();
  if (!cfg) return redirectLocal("/giris?saml_error=yapilandirma");

  const acsUrl = cfg.acsUrl || `${externalOrigin(req)}/api/auth/saml/callback`;
  // Yalnız aynı kökende kalan yol: açık yönlendirme (open redirect) yok.
  // Kural tek kaynakta (`src/lib/returnPath.ts`); `/\evil` gibi kaçışlar da elenir.
  const next = returnPathOr(req.nextUrl.searchParams.get("next"));
  const relay = newSamlId();
  const id = newSamlId();
  const { url } = authnRequestRedirect(cfg, { id, acsUrl, relayState: relay });
  const state = signSamlState({ i: id, r: relay, a: acsUrl, x: next });

  const res = NextResponse.redirect(url, 303);
  if (state) {
    // Yanıt IdP'nin sitesinden POST ile gelir; `Lax` çerez o isteğe eklenmez.
    // `None` yalnız `Secure` ile geçerlidir. HTTP'de öznitelik hiç yazılmaz:
    // tarayıcı özniteliksiz çerezi kısa süre (Chrome'da 2 dk) bu POST'a ekler.
    const https = acsUrl.startsWith("https://");
    res.cookies.set(SAML_COOKIE, state, {
      httpOnly: true,
      ...(https ? { sameSite: "none" as const, secure: true } : {}),
      path: "/",
      maxAge: 10 * 60,
    });
  }
  return res;
}
