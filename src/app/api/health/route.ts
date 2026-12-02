import type { NextRequest } from "next/server";
import { db } from "@/db";
import { sql } from "drizzle-orm";
import { authPosture } from "@/lib/authPosture";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  // Kimlik duruşu (w-audit): demo modu üretimde görünür olmalı. Bu blok
  // readiness'i **bozmaz** (ok=true kalır) — aksi hâlde mevcut kurulumlar
  // habersiz yeniden başlatma döngüsüne girebilirdi; risk `degraded` ile bildirilir.
  const auth = authPosture(process.env);
  const authBlock = {
    mode: auth.mode,
    requiresSession: auth.requiresSession,
    enforced: auth.enforced,
    level: auth.level,
    ...(auth.configError ? { configError: auth.configError } : {}),
  };
  try {
    await db.execute(sql`select 1`);
    // Geriye dönük uyum: eski sağlık ucu da artık readiness anlamındadır.
    return Response.json({ ok: true, check: "ready", auth: authBlock, degraded: auth.level !== "ok" });
  } catch {
    return Response.json({ ok: false, check: "ready", auth: authBlock }, { status: 503 });
  }
}
