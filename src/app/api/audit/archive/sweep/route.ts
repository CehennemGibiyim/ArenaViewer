import { NextRequest, NextResponse } from "next/server";
import { timingSafeEqual } from "node:crypto";
import { audit } from "@/lib/server/audit";
import { runArchive } from "@/lib/server/auditArchive";

export const dynamic = "force-dynamic";

/** Machine-only scheduled entry point for encrypted audit archival. */
export async function POST(req: NextRequest) {
  const secret = (process.env.CRON_SECRET ?? "").trim();
  const authorization = req.headers.get("authorization") ?? "";
  const match = /^Bearer\s+(.+)$/i.exec(authorization);
  const supplied = match?.[1]?.trim() ?? "";

  let valid = false;
  if (secret && supplied) {
    const a = Buffer.from(supplied);
    const b = Buffer.from(secret);
    valid = a.length === b.length && timingSafeEqual(a, b);
  }
  if (!secret) {
    return NextResponse.json({ error: "Zamanlanmış arşivleme kapalı: CRON_SECRET tanımlı değil." }, { status: 503 });
  }
  if (!valid) {
    return NextResponse.json({ error: "Yetkisiz." }, { status: 401 });
  }

  const run = await runArchive();
  await audit({ id: null, username: "cron" }, "audit.archive_auto", "audit", 0, {
    archived: run.archived,
    days: run.days,
    chain: run.manifest ? "ok" : run.summary.startsWith("Zincir bozuk") ? "bozuk" : "yok",
    purge: run.purge,
    via: "cron",
  });
  return NextResponse.json(run);
}
