import { NextRequest, NextResponse } from "next/server";
import { verify as verifyTotp } from "otplib";
import { ACCESS_COOKIE, accessEnabled, checkToken } from "@/lib/server/access";
import { audit } from "@/lib/server/audit";
import { authRequired } from "@/lib/server/auth";
import { authenticate, recordSuccessfulLogin, totpRequiredFor, toUserInfo } from "@/lib/server/accounts";
import { syncMembershipsFromGroups } from "@/lib/server/membershipRepo";
import { issueSessionCookie, SESSION_COOKIE } from "@/lib/server/session";
import { lockMessage, sessionTtlMs } from "@/lib/sessionPolicy";
import { createSession, loginLocked, recordAttempt } from "@/lib/server/sessionStore";
import { ldapAuthenticate, type LdapOutcome } from "@/lib/server/ldapAuth";
import { ldapConfig } from "@/lib/server/ldap";
import { MemoryRateStore, resetRateSubject, type RateStore } from "@/lib/webSecurity";

/** İstemci IP'si: ters vekil başlıkları (TRUST_PROXY=1) veya soket adresi. */
function clientIp(req: NextRequest): string {
  if (process.env.TRUST_PROXY === "1") {
    const xff = req.headers.get("x-forwarded-for");
    if (xff) return xff.split(",")[0].trim().slice(0, 64);
    const real = req.headers.get("x-real-ip");
    if (real) return real.trim().slice(0, 64);
  }
  return "";
}

export const dynamic = "force-dynamic";

/**
 * Giriş: iki katman.
 *  1) Kapı: ACCESS_TOKEN tanımlıysa doğru olmalı (tanımsızsa geçilir).
 *  2) Kimlik: username/password (+ hesapta TOTP açıksa kod). AUTH_MODE=hesap ise bu
 *     katman zorunludur; demo modunda isteğe bağlıdır (kapı geçilirse misafir oturumu).
 */
export async function POST(req: NextRequest) {
  const b = (await req.json().catch(() => null)) as {
    token?: string;
    username?: string;
    password?: string;
    code?: string;
  } | null;

  // ── Kapı ─────────────────────────────────────────────────────────────────
  if (accessEnabled()) {
    const token = typeof b?.token === "string" ? b.token.trim() : "";
    if (!checkToken(token)) {
      return NextResponse.json({ error: "Geçersiz erişim anahtarı" }, { status: 401 });
    }
  }

  const username = typeof b?.username === "string" ? b.username.trim() : "";
  const password = typeof b?.password === "string" ? b.password : "";
  const code = typeof b?.code === "string" ? b.code.replace(/\s/g, "") : "";

  // ── Hesap modu: kimlik zorunlu ───────────────────────────────────────────
  if (authRequired() && (!username || !password)) {
    return NextResponse.json({ error: "Kullanıcı adı ve parola gerekli" }, { status: 401 });
  }

  // ── Demo modu, hesap bilgisi verilmedi: kapı geçildi → misafir oturumu ────
  if (!username) {
    const res = NextResponse.json({ ok: true, guest: true, user: null });
    res.cookies.set(ACCESS_COOKIE, accessEnabled() ? (b?.token ?? "").trim() : "", {
      httpOnly: true,
      sameSite: "lax",
      secure: process.env.NODE_ENV === "production",
      path: "/",
      maxAge: 60 * 60 * 24 * 30,
    });
    return res;
  }

  const ip = clientIp(req);
  const ua = req.headers.get("user-agent") ?? "";

  // ── Hesap kilidi (kaba kuvvet savunması) ─────────────────────────────────
  const lock = await loginLocked(username);
  if (lock.locked) {
    await recordAttempt(username, ip, false, "kilitli");
    return NextResponse.json(
      { error: lockMessage(lock.retryAfterSec), locked: true, retryAfterSec: lock.retryAfterSec },
      { status: 429, headers: { "Retry-After": String(lock.retryAfterSec) } }
    );
  }

  // ── Kimlik: önce yerel hesap, sonra kurumsal dizin (LDAP/AD) ─────────────
  // Sıra bilinçli: yerel parola doğruysa dizin hiç denenmez (ağ yükü yok).
  // Dizin yalnız LDAP_URL tanımlıysa ve yerel doğrulama başarısızsa devreye
  // girer; dizin kimliğiyle gelen kullanıcı için parola yalnız dizinde
  // doğrulanır ve uygulamada saklanmaz.
  let acc = await authenticate(username, password);
  let viaLdap: Extract<LdapOutcome, { ok: true }> | null = null;
  let ldapFailure: Extract<LdapOutcome, { ok: false }> | null = null;
  if (!acc && ldapConfig()) {
    const out = await ldapAuthenticate(username, password);
    if (out.ok) {
      acc = out.account;
      viaLdap = out;
    } else if (out.reason !== "kimlik" && out.reason !== "kapali") {
      // "kimlik" = kullanıcı/parola dizinde de hatalı → aşağıdaki 401 (sızıntı yok).
      // Diğer nedenler (dizin kapalı/erişilemiyor/hesap yok) ayrı raporlanır ki
      // kullanıcı parolasını boşuna değiştirmesin.
      ldapFailure = out;
    }
  }
  if (!acc) {
    await recordAttempt(username, ip, false, ldapFailure ? `ldap:${ldapFailure.reason}` : "parola");
    if (ldapFailure) {
      const status = ldapFailure.reason === "sunucu" ? 503 : 403;
      return NextResponse.json(
        {
          error:
            ldapFailure.reason === "sunucu"
              ? `Kurumsal dizin erişilemiyor: ${ldapFailure.detail ?? "bağlantı kurulamadı"}. Yerel yönetici hesabıyla giriş yapabilirsiniz.`
              : ldapFailure.reason === "hesap"
                ? (ldapFailure.detail ?? "Dizin kimliği bir hesaba bağlanamadı.")
                : "Kullanıcı adı veya parola hatalı",
          ldap: ldapFailure.reason,
        },
        { status }
      );
    }
    return NextResponse.json({ error: "Kullanıcı adı veya parola hatalı" }, { status: 401 });
  }

  // ── İki faktörlü doğrulama ──────────────────────────────────────────────
  if (acc.twoFactorEnabled || totpRequiredFor(acc.role)) {
    if (!acc.twoFactorEnabled) {
      // MFA ilkesi bu rol için geçerli ama hesap henüz kurmadı: girişe izin verme.
      return NextResponse.json(
        { error: "Bu hesap için iki faktörlü doğrulama (MFA) zorunlu. Önce profilden MFA kurulumunu yapın.", requiresTotp: true, totpMissing: true },
        { status: 403 }
      );
    }
    let totpOk = false;
    try {
      if (code) totpOk = (await verifyTotp({ token: code, secret: acc.twoFactorSecret, epochTolerance: 30 })).valid === true;
    } catch {
      totpOk = false;
    }
    if (!totpOk) {
      await recordAttempt(username, ip, false, "mfa");
      return NextResponse.json({ error: "İki faktörlü kod hatalı ya da süresi dolmuş", requiresTotp: true }, { status: 401 });
    }
  }

  // ── Çoklu üyelik: dizin gruplarından üyelik ─────────────────────────────
  // Biçim `<önek>:<kurum>:<rol>` (ör. `atik:trabzon-eah:radyolog`). Eşleşmeyen
  // gruplar girişi engellemez; yalnız sayı denetime yazılır (grup metni değil).
  let membershipsApplied = 0;
  if (viaLdap) {
    const m = await syncMembershipsFromGroups(acc.id, viaLdap.groups, process.env.SSO_MEMBERSHIP_PREFIX ?? "atik").catch(() => ({ applied: 0, ignored: 0 }));
    membershipsApplied = m.applied;
  }

  // ── Oturum çerezi ────────────────────────────────────────────────────────
  // Oturum kaydı (user_sessions) varsa çerez sid taşır; böylece liste/iptal çalışır.
  const ttlMs = sessionTtlMs();
  const record = await createSession({ userId: acc.id, ttlMs, ip, userAgent: ua });
  const cookie = issueSessionCookie(acc.id, record?.id, ttlMs);
  const res = NextResponse.json({ ok: true, guest: false, user: toUserInfo(acc) });
  if (cookie) {
    // MFA ve oturum imzası başarıyla tamamlanmadan son giriş güncellenmemeli.
    await recordSuccessfulLogin(acc.id);
    await recordAttempt(username, ip, true, "");
    res.cookies.set(SESSION_COOKIE, cookie, {
      httpOnly: true,
      sameSite: "lax",
      secure: process.env.NODE_ENV === "production",
      path: "/",
      maxAge: Math.floor(ttlMs / 1000),
    });
  } else {
    // Gizli anahtar tanımsızsa imzalı oturum kurulamaz; hesap modu buna izin vermez.
    if (authRequired()) {
      return NextResponse.json({ error: "Oturum imzalama anahtarı (SESSION_SECRET/DATA_ENCRYPTION_KEY) tanımsız" }, { status: 503 });
    }
  }
  // Başarılı giriş → bu istemcinin `auth` sayacı sıfırlanır (ikinci şans).
  // Başarısız denemeler kotayı yakmaya devam eder; kaba kuvvet koruması sürer.
  // Proxy sayacı süreç belleğinde ya da paylaşılan Redis deposunda tutar; ikisi
  // de `globalThis` üzerinden görünür (proxy ile AYNI kaynak).
  try {
    const g = globalThis as unknown as { __avRate?: RateStore; __avRateStore?: RateStore };
    if (g.__avRate || g.__avRateStore) {
      await resetRateSubject("auth", req.headers, {
        memory: g.__avRate ?? new MemoryRateStore(),
        shared: g.__avRateStore,
      });
    }
  } catch {
    /* sayaç sıfırlanamadıysa giriş engellenmez */
  }
  if (accessEnabled()) {
    res.cookies.set(ACCESS_COOKIE, (b?.token ?? "").trim(), {
      httpOnly: true,
      sameSite: "lax",
      secure: process.env.NODE_ENV === "production",
      path: "/",
      maxAge: 60 * 60 * 24 * 30,
    });
  }
  try {
    await audit({ id: acc.id, username: acc.username }, "auth.login", "user", acc.id, {
      mfa: acc.twoFactorEnabled,
      ...(viaLdap ? { source: "ldap", created: viaLdap.created, linked: viaLdap.linked, roleUpgraded: viaLdap.roleUpgraded, memberships: membershipsApplied } : { source: "local" }),
    });
  } catch {
    /* denetim yazılamadı diye girişi engelleme */
  }
  return res;
}

/** Bu sunucuda hangi giriş biçiminin gerektiğini bildirir (giriş sayfası + istemciler). */
export async function GET() {
  return NextResponse.json({
    accessEnabled: accessEnabled(),
    authRequired: authRequired(),
    hasSigningKey: !!(process.env.SESSION_SECRET || process.env.DATA_ENCRYPTION_KEY),
    // Giriş sayfası «Kurumsal dizin ile giriş» ipucunu buna göre gösterir.
    ldapEnabled: !!ldapConfig(),
  });
}
