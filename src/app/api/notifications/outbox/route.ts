import { NextRequest, NextResponse } from "next/server";
import { authorize } from "@/lib/server/auth";
import { outboxSnapshot } from "@/lib/server/notifyOutboxRepo";

export const dynamic = "force-dynamic";

/**
 * Bildirim teslim kuyruğu görünümü (a-notify).
 *
 * Yanıt **kimlik/adres taşımaz**: hedef adres yalnız sunucu adı olarak
 * maskelenir (`mail.kurum.local`), olay gövdesi hiç dönmez. Okuma
 * radyolog/yönetici ile sınırlıdır; hasta verisi yoktur.
 */
const noStore = { "Cache-Control": "no-store" } as const;

export async function GET(req: NextRequest) {
  const a = await authorize(req, ["yonetici", "radyolog"]);
  if ("error" in a) return a.error;
  const snap = await outboxSnapshot(20);
  return NextResponse.json(snap, { headers: noStore });
}
