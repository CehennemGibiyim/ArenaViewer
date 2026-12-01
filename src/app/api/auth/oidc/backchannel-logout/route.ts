import { NextRequest, NextResponse } from "next/server";
import { audit } from "@/lib/server/audit";
import { revokeSessionsBySubject } from "@/lib/server/sessionStore";
import { backchannelLogout, ssoConfigured } from "@/lib/server/oidcSso";

export const dynamic = "force-dynamic";

/**
 * OIDC Back-Channel Logout (w-auth).
 *
 * Kimlik sağlayıcı, kullanıcıyı devre dışı bıraktığında/gruptan çıkardığında
 * imzalı bir `logout_token` gönderir; biz yalnız **imza + iss/aud/exp + olay**
 * doğrulandıktan sonra o kullanıcının SSO oturumlarını düşürürüz.
 *
 * - Oturum çerezi gerekmez; bu uç **makine** ucudur (paylaşılan sır yok, kanıt
 *   imzalı jetondur). Erişim kapısından (proxy) muaftır, çünkü IdP'nin çerezi yoktur.
 * - Token doğrulanmazsa **hiçbir** oturum iptal edilmez (fail-closed).
 * - Yanıt gövdesi ayrıntı sızdırmaz; neden yalnız denetime yazılır.
 * - Yerel (SSO dışı) oturumlar etkilenmez: `idp_sub`/`idp_sid` yalnız SSO
 *   girişlerinde dolar.
 */
export async function POST(req: NextRequest) {
  if (!ssoConfigured()) {
    return NextResponse.json({ error: "SSO yapılandırılmadı" }, { status: 503 });
  }

  const ct = (req.headers.get("content-type") ?? "").toLowerCase();
  let token = "";
  if (ct.includes("application/x-www-form-urlencoded")) {
    const text = await req.text().catch(() => "");
    token = new URLSearchParams(text).get("logout_token") ?? "";
  } else {
    const body = (await req.json().catch(() => null)) as { logout_token?: unknown } | null;
    token = typeof body?.logout_token === "string" ? body.logout_token : "";
  }

  const r = await backchannelLogout(token);
  if (!r.ok) {
    await audit(null, "auth.sso_backchannel_denied", "user", "", {
      reason: r.reason.slice(0, 200),
      status: r.status,
    }).catch(() => undefined);
    // Spec: geçersiz token → 400. Ayrıntı istemciye verilmez.
    return NextResponse.json({ error: "geçersiz logout_token" }, { status: r.status === 503 ? 503 : 400 });
  }

  const revoked = await revokeSessionsBySubject({ sub: r.sub, sid: r.sid }).catch(() => 0);
  await audit(null, "auth.sso_backchannel_logout", "user", "", {
    revoked,
    via: r.sid ? "sid" : "sub",
  }).catch(() => undefined);

  // OIDC Back-Channel Logout 1.0: başarıda 200, gövde gerekmez.
  return NextResponse.json({ ok: true });
}
