import { NextRequest, NextResponse } from "next/server";
import { authorize } from "@/lib/server/auth";
import { issueResetTokenForUser } from "@/lib/server/passwordResetRepo";
import { resetLink } from "@/lib/passwordReset";
import { externalOrigin } from "@/lib/server/requestOrigin";

export const dynamic = "force-dynamic";

/**
 * Parola sıfırlama bağlantısı üretir (yalnız yönetici).
 *
 * Neden e-posta değil: `users` tablosunda e-posta alanı yok ve kurumun SMTP
 * relay'i yapılandırılmadan kendiliğinden gönderim yapılamaz. Yönetici tek
 * kullanımlık bağlantıyı güvenli kanaldan (yüz yüze/kurumsal mesaj) iletebilir.
 * Jeton DB'de yalnız özet olarak durur; bağlantı yanıtta bir kez görünür ve
 * `auth.password_reset_issued` denetim kaydına yalnız **kullanıcı kimliği** yazılır.
 */
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const a = await authorize(req, ["yonetici"]);
  if ("error" in a) return a.error;
  const id = Number((await params).id);
  if (!Number.isInteger(id) || id < 1) return NextResponse.json({ error: "Geçersiz kullanıcı" }, { status: 400 });
  const issued = await issueResetTokenForUser(id);
  if (!issued) return NextResponse.json({ error: "Kullanıcı bulunamadı veya pasif" }, { status: 404 });
  return NextResponse.json({
    ok: true,
    username: issued.username,
    expiresAt: issued.expiresAt.toISOString(),
    url: resetLink(externalOrigin(req), issued.token),
    note: "Bağlantı tek kullanımlıktır ve 30 dakika geçerlidir; güvenli kanaldan iletin.",
  });
}
