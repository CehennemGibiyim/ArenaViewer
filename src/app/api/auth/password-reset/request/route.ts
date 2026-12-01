import { NextRequest, NextResponse } from "next/server";
import { requestPasswordReset } from "@/lib/server/resetByEmail";

export const dynamic = "force-dynamic";

/**
 * Kendi kendine parola sıfırlama talebi (w-auth) — **herkese açık** uç.
 *
 * Numaralandırma koruması: hesap yok/adres yok/pasif hesap durumlarında yanıt
 * aynıdır (200 + genel mesaj). SMTP tanımlı değilse 503 ile "yapılandırılmadı"
 * denir — "gönderildi" denmez. IP başına saatlik sınır 429 döner.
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
  const ip = (req.headers.get("x-forwarded-for") ?? "").split(",")[0]?.trim() || "bilinmeyen";
  try {
    const out = await requestPasswordReset(email, req.nextUrl.origin, ip);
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
