import { NextRequest, NextResponse } from "next/server";
import { checkResetToken } from "@/lib/server/passwordResetRepo";

export const dynamic = "force-dynamic";

/** Jetonun durumu (kullanıcı bilgisi döndürmez). */
export async function GET(req: NextRequest) {
  const token = req.nextUrl.searchParams.get("token") ?? "";
  if (!token) return NextResponse.json({ ok: true, state: "suresi-dolmus", valid: false, reason: "Bağlantıda jeton yok." });
  const r = await checkResetToken(token);
  return NextResponse.json({ ok: true, ...r, valid: r.state === "gecerli" });
}
