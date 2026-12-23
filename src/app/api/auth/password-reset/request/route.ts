import { after, NextRequest, NextResponse } from "next/server";
import { clientIp, mailOrigin } from "@/lib/server/requestOrigin";
import { requestPasswordReset } from "@/lib/server/resetByEmail";

export const dynamic = "force-dynamic";

/**
 * Kendi kendine parola sıfırlama talebi (w-auth) — **herkese açık** uç.
 *
 * Numaralandırma koruması: hesap yok/adres yok/pasif hesap/hesap sınırı dolu
 * durumlarında yanıt aynıdır (200 + genel mesaj); e-posta yanıttan sonra gönderilir,
 * hatası denetim kaydına düşer. SMTP ya da `APP_URL` tanımlı değilse 503 ile
 * "yapılandırılmadı" denir. IP başına saatlik sınır (`TRUST_PROXY=1` iken) 429 döner.
 *
 * Hasta/çalışma bilgisi alınmaz; yalnız e-posta adresi işlenir ve adres
 * denetim kaydına **maskeli** yazılır.
 */
export async function POST(req: NextRequest) {
  const body = (await req.json().catch(() => null)) as { email?: unknown } | null;
  const email = typeof body?.email === "string" ? body.email : "";
  if (!email || email.length > 254) {
    return NextResponse.json({ message: "Geçerli bir e-posta adresi girin." }, { status: 400 });
  }
  try {
    const out = await requestPasswordReset(email, mailOrigin(req), clientIp(req));
    if (out.deliver) after(out.deliver);
    const headers: Record<string, string> = { "Cache-Control": "no-store" };
    if (out.decision.retryAfterSec) headers["Retry-After"] = String(out.decision.retryAfterSec);
    return NextResponse.json({ ok: true, message: out.decision.message }, { status: out.decision.httpStatus, headers });
  } catch {
    // Ayrıntı sızdırılmaz; kullanıcıya yöneticiye başvurması söylenir.
    return NextResponse.json(
      { message: "Talep işlenemedi. Yöneticinizden tek kullanımlık sıfırlama bağlantısı isteyin." },
      { status: 500, headers: { "Cache-Control": "no-store" } }
    );
  }
}
