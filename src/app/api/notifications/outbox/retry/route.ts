import { NextRequest, NextResponse } from "next/server";
import { cronAuth } from "@/lib/server/cronAuth";
import { retryDue } from "@/lib/server/notifyOutboxRepo";

export const dynamic = "force-dynamic";

/**
 * Teslim kuyruğunu dener — ZAMANLANMIŞ giriş noktası (a-notify).
 *
 * Kimlik: `Authorization: Bearer <CRON_SECRET>` ya da hesap modunda
 * radyolog/yönetici oturumu (tek kapı: `server/cronAuth`). Demo modunda yalnız
 * Bearer çalışır.
 *
 * Gövde: `{ dryRun?: boolean, limit?: number }` (limit 1–20, varsayılan 5).
 * `dryRun` istek atmaz ve kuyruğu yazmaz. Yanıt yalnız sayaç + kanal kimliği +
 * maskeli sunucu adı taşır; olay gövdesi/kişi verisi dönmez.
 */
const noStore = { "Cache-Control": "no-store" } as const;

export async function POST(req: NextRequest) {
  const gate = await cronAuth(req);
  if (!gate.ok) return NextResponse.json({ error: gate.error }, { status: gate.status });
  const body = (await req.json().catch(() => ({}))) as { dryRun?: boolean; limit?: number };
  const limit = Number(body.limit);
  const r = await retryDue({
    dryRun: body.dryRun === true,
    limit: Number.isFinite(limit) ? limit : undefined,
    actor: gate.actor ? { id: gate.actor.id, username: gate.actor.username } : null,
  });
  return NextResponse.json(r, { headers: noStore });
}
