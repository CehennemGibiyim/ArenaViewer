import { NextRequest, NextResponse } from "next/server";
import { audit } from "@/lib/server/audit";
import { issueShareAccessCookie } from "@/lib/server/shareAccess";
import { verifyShareCode } from "@/lib/server/shareRepo";
import { normalizeAccessCode, shareAccessCookieName } from "@/lib/shareAccess";

export const dynamic = "force-dynamic";

const TOKEN_RE = /^[0-9a-f]{48}$/;

/**
 * Paylaşım bağlantısını erişim koduyla açar (f-share).
 *
 * - Kod **yalnız** karşılaştırılır; yanıt gövdesinde ya da günlükte görünmez.
 * - Yanlış kodda kalan hak, eşikte kalan kilit süresi döner (`Retry-After`).
 * - Başarılı açılışta token'a özgü, HttpOnly + SameSite=Lax imzalı çerez yazılır;
 *   çerez bağlantıdan uzun yaşamaz.
 * - `SESSION_SECRET`/`DATA_ENCRYPTION_KEY` yoksa çerez üretilemez ve uç
 *   **fail-closed** davranır (kodsuz erişime sessizce düşmez).
 */
export async function POST(req: NextRequest, { params }: { params: Promise<{ token: string }> }) {
  const token = (await params).token;
  if (!TOKEN_RE.test(token)) {
    return NextResponse.json({ error: "Geçersiz bağlantı" }, { status: 400 });
  }

  const body = (await req.json().catch(() => ({}))) as { code?: unknown };
  const code = normalizeAccessCode(body.code);
  if (!code) {
    return NextResponse.json({ error: "Erişim kodu 6 haneli rakam olmalı" }, { status: 400 });
  }

  const result = await verifyShareCode(token, code);
  if (!result.ok) {
    await audit(null, "share.unlock_fail", "share", token.slice(0, 8), {
      status: result.status,
      remaining: result.remaining ?? null,
      locked: result.locked ?? false,
    });
    const headers: Record<string, string> = {};
    if (result.retryAfterMs && result.retryAfterMs > 0) {
      headers["Retry-After"] = String(Math.ceil(result.retryAfterMs / 1000));
    }
    return NextResponse.json(
      { error: result.error, remaining: result.remaining, locked: result.locked, retryAfterMs: result.retryAfterMs },
      { status: result.status, headers },
    );
  }

  const cookie = issueShareAccessCookie(token, result.link.expiresAt);
  if (!cookie) {
    return NextResponse.json(
      { error: "Erişim doğrulaması yapılandırılmamış (SESSION_SECRET/DATA_ENCRYPTION_KEY yok)." },
      { status: 503 },
    );
  }

  await audit(null, "share.unlock", "share", token.slice(0, 8), { expiresAt: result.link.expiresAt });

  const res = NextResponse.json({ ok: true, expiresAt: result.link.expiresAt });
  res.cookies.set({
    name: shareAccessCookieName(token),
    value: cookie,
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    expires: new Date(result.link.expiresAt),
  });
  res.headers.set("Cache-Control", "no-store");
  return res;
}
