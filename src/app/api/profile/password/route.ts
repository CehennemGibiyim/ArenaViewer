import { NextRequest, NextResponse } from "next/server";
import { authorize, requestSessionId } from "@/lib/server/auth";
import { authenticate, getAccountById, setAccountPassword } from "@/lib/server/accounts";
import { revokeAllForUser } from "@/lib/server/sessionStore";
import { passwordPolicyError } from "@/lib/passwordReset";
import { audit } from "@/lib/server/audit";
import { db } from "@/db";
import { users } from "@/db/schema";
import { eq } from "drizzle-orm";

export const dynamic = "force-dynamic";

/**
 * Kullanıcının **kendi** parolasını değiştirmesi.
 *
 * Mevcut parola doğrulanır, yeni parola politikaya uymalıdır. Başarıda kullanıcının
 * diğer tüm oturumları iptal edilir; isteği yapan oturum açık kalır (kullanıcı
 * hemen dışarı atılmaz). Dizin (LDAP) hesaplarında parola yerelde tutulmaz.
 */
export async function POST(req: NextRequest) {
  const a = await authorize(req);
  if ("error" in a) return a.error;
  const body = (await req.json().catch(() => null)) as { currentPassword?: unknown; newPassword?: unknown } | null;
  const current = typeof body?.currentPassword === "string" ? body.currentPassword : "";
  const next = typeof body?.newPassword === "string" ? body.newPassword : "";
  if (!current || !next) return NextResponse.json({ error: "Mevcut ve yeni parola gerekli" }, { status: 400 });

  const acc = await getAccountById(a.user.id);
  if (!acc) return NextResponse.json({ error: "Hesap bulunamadı" }, { status: 404 });
  const ldapDn = (await db.select({ d: users.ldapDn }).from(users).where(eq(users.id, acc.id)).limit(1))[0]?.d;
  if (ldapDn) {
    return NextResponse.json({ error: "Bu hesap dizin (LDAP) ile doğrulanıyor; parola dizinden yönetilir." }, { status: 409 });
  }
  if (!(await authenticate(acc.username, current))) {
    return NextResponse.json({ error: "Mevcut parola doğru değil" }, { status: 400 });
  }
  if (current === next) return NextResponse.json({ error: "Yeni parola mevcut parolayla aynı olamaz" }, { status: 400 });
  const policy = passwordPolicyError(next, acc.username);
  if (policy) return NextResponse.json({ error: policy }, { status: 400 });

  await setAccountPassword(acc.id, next);
  const sid = requestSessionId(req) ?? undefined;
  const revoked = await revokeAllForUser(acc.id, sid);
  await audit(a.user, "auth.password_change", "user", acc.id, { revokedSessions: revoked });
  return NextResponse.json({ ok: true, revokedSessions: revoked });
}
