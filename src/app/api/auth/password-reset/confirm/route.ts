import { NextRequest, NextResponse } from "next/server";
import { completeReset } from "@/lib/server/passwordResetRepo";
import { passwordPolicyError } from "@/lib/passwordReset";

export const dynamic = "force-dynamic";

/**
 * Jeton + yeni parola ile sıfırlamayı tamamlar.
 *
 * Başarıda kullanıcının tüm oturumları iptal edilir (`auth.password_reset`
 * denetimi). Hata mesajları jeton durumunu/politikayı açıklar; kullanıcı adı
 * veya e-posta sızdırmaz.
 */
export async function POST(req: NextRequest) {
  const body = (await req.json().catch(() => null)) as { token?: unknown; password?: unknown } | null;
  const token = typeof body?.token === "string" ? body.token : "";
  const password = typeof body?.password === "string" ? body.password : "";
  if (!token.trim()) return NextResponse.json({ error: "Bağlantı jetonu yok." }, { status: 400 });
  const policy = passwordPolicyError(password);
  if (policy) return NextResponse.json({ error: policy }, { status: 400 });
  const r = await completeReset(token, password);
  if (!r.ok) return NextResponse.json({ error: r.reason }, { status: 400 });
  return NextResponse.json({ ok: true, username: r.username });
}
