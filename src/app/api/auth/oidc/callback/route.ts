import { NextRequest, NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { users } from "@/db/schema";
import { audit } from "@/lib/server/audit";
import { createSession } from "@/lib/server/sessionStore";
import { issueSessionCookie, SESSION_COOKIE } from "@/lib/server/session";
import { findAccountByUsername, recordSuccessfulLogin } from "@/lib/server/accounts";
import { sessionTtlMs } from "@/lib/sessionPolicy";
import {
  SSO_COOKIE_PATH, SSO_NONCE_COOKIE, SSO_STATE_COOKIE, SSO_VERIFIER_COOKIE,
  ssoComplete, ssoConfigured,
} from "@/lib/server/oidcSso";
import { claimGroups, ssoConfig } from "@/lib/ssoPolicy";
import { syncMembershipsFromGroups } from "@/lib/server/membershipRepo";
import { safeReturnPath } from "@/lib/integrationAdapters";

export const dynamic = "force-dynamic";

/** Denetim yazımı giriş akışını bozmamalı (DB hatasında sessizce geç). */
async function safeAudit(action: string, userId: number | null, details: Record<string, unknown>) {
  try {
    await audit(userId === null ? null : { id: userId, username: "sso" }, action, "user", userId ?? "", details);
  } catch {
    // Giriş akışı denetim yazımına bağımlı değildir.
  }
}

/**
 * OIDC callback: `state` çerezini doğrular, kodu değiştirir, ID token'ı
 * doğrular ve **yalnız yerel hesabı bulunan** kullanıcı için oturum açar.
 * Otomatik hesap açılmaz; eşleşmeyen kimlik reddedilir ve denetime yazılır.
 */
export async function GET(req: NextRequest) {
  const origin = req.nextUrl.origin;
  const fail = (code: string) => {
    const r = NextResponse.redirect(new URL(`/giris?sso=${code}`, origin));
    for (const name of [SSO_STATE_COOKIE, SSO_NONCE_COOKIE, SSO_VERIFIER_COOKIE, "av_sso_next"]) {
      r.cookies.set(name, "", { path: SSO_COOKIE_PATH, maxAge: 0 });
    }
    return r;
  };

  if (!ssoConfigured()) return fail("yapilandirilmadi");
  const q = req.nextUrl.searchParams;
  if (q.get("error")) {
    await safeAudit("auth.sso_denied", null, { reason: `sağlayıcı hatası: ${String(q.get("error")).slice(0, 40)}` });
    return fail("hata");
  }

  const redirectUri = (process.env.OIDC_REDIRECT_URL ?? "").trim() || `${origin}/api/auth/oidc/callback`;
  const r = await ssoComplete({
    code: q.get("code") ?? "",
    state: q.get("state") ?? "",
    expectedState: req.cookies.get(SSO_STATE_COOKIE)?.value ?? "",
    nonce: req.cookies.get(SSO_NONCE_COOKIE)?.value ?? "",
    verifier: req.cookies.get(SSO_VERIFIER_COOKIE)?.value ?? "",
    redirectUri,
  });
  if (!r.ok) {
    await safeAudit("auth.sso_denied", null, {
      reason: r.reason.slice(0, 200),
      status: r.status,
      ...(r.assurance ? { assurance: r.assurance } : {}),
    });
    return fail("hata");
  }

  const acc = await findAccountByUsername(r.username);
  if (!acc || !acc.active) {
    await safeAudit("auth.sso_denied", acc?.id ?? null, {
      reason: acc ? "hesap pasif" : "SSO kimliği yerel hesapla eşleşmedi",
      username: r.username,
    });
    return fail("hesap");
  }

  // IdP rolü **yalnız** açık grup listelerinden gelir (tam ad eşleşmesi).
  // Varsayılan: yalnız **yükseltme** (yönetici); otomatik düşürme yoktur çünkü
  // yanlış grup yapılandırması hekimi kilitleyebilir. `arator` ataması (daraltma)
  // yalnız `OIDC_ROLE_SYNC=1` ile yapılır — IdP'nin rol kaynağı olduğu açıkça
  // kabul edildiğinde.
  let roleUpgraded = false;
  let roleSynced = false;
  if (r.role && r.role !== acc.role) {
    const mayApply = r.role === "yonetici" || ssoConfig().roleSync;
    if (mayApply) {
      await db.update(users).set({ role: r.role }).where(eq(users.id, acc.id)).catch(() => undefined);
      roleUpgraded = r.role === "yonetici";
      roleSynced = r.role === "arator";
    }
  }

  // ── Çoklu üyelik: IdP gruplarından üyelik ────────────────────────────────
  // Biçim `<önek>:<kurum>:<rol>` (ör. `atik:trabzon-eah:radyolog`). Yalnız
  // ekler/günceller; iddiada görünmeyen yerel üyelik silinmez (kilitlenme yok).
  const memberships = await syncMembershipsFromGroups(
    acc.id,
    claimGroups(r.claims),
    process.env.SSO_MEMBERSHIP_PREFIX ?? "atik"
  ).catch(() => ({ applied: 0, ignored: 0 }));

  const ttlMs = sessionTtlMs();
  const record = await createSession({
    userId: acc.id, ttlMs,
    ip: req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ?? "",
    userAgent: req.headers.get("user-agent") ?? "",
    // Oturum IdP kimliğine bağlanır: back-channel logout bu kayıtları düşürür.
    idpSub: r.subject,
    idpSid: r.idpSid,
  });
  const cookie = issueSessionCookie(acc.id, record?.id, ttlMs);
  if (!cookie) return fail("hata");

  await recordSuccessfulLogin(acc.id);
  await safeAudit("auth.sso_login", acc.id, {
    provider: "oidc",
    session: record ? "kayitli" : "cerezsiz",
    roleUpgraded,
    roleSynced,
    membershipsApplied: memberships.applied,
    // Yalnız sayı/bayrak: iddia içeriği ve kimlik metni denetime yazılmaz.
    assurance: r.assurance ?? null,
  });
  if (roleUpgraded) {
    await safeAudit("auth.sso_role_upgrade", acc.id, { provider: "oidc", to: "yonetici" });
  }
  if (roleSynced) {
    await safeAudit("auth.sso_role_sync", acc.id, { provider: "oidc", to: "arator" });
  }

  const next = safeReturnPath(req.cookies.get("av_sso_next")?.value) ?? "/";
  const res = NextResponse.redirect(new URL(next, origin));
  res.cookies.set(SESSION_COOKIE, cookie, {
    httpOnly: true, sameSite: "lax", secure: process.env.NODE_ENV === "production",
    path: "/", maxAge: Math.floor(ttlMs / 1000),
  });
  for (const name of [SSO_STATE_COOKIE, SSO_NONCE_COOKIE, SSO_VERIFIER_COOKIE, "av_sso_next"]) {
    res.cookies.set(name, "", { path: name === "av_sso_next" ? "/" : SSO_COOKIE_PATH, maxAge: 0 });
  }
  return res;
}
