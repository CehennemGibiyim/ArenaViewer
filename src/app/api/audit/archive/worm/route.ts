import { NextRequest, NextResponse } from "next/server";
import { timingSafeEqual } from "node:crypto";
import { authorize } from "@/lib/server/auth";
import { audit } from "@/lib/server/audit";
import { uploadArchivesToWorm, wormPosture } from "@/lib/server/auditWorm";

export const dynamic = "force-dynamic";

/**
 * Denetim arşivi → WORM (S3 Object Lock) aktarımı (g-audit-export).
 *
 * Neden ayrı uç: arşivleme (kopyalama) ile **değiştirilemez depoya aktarma**
 * farklı işlerdir; WORM kovası yoksa arşivleme yine çalışmalıdır. Bu uç,
 * yapılandırma eksikse **yükleme yapmaz** ve nedenini döner (sessiz başarı yok).
 *
 * `GET` sağlık görünümü verir (sır sızdırmaz: yalnız host/kova adı, mod, gün).
 * `POST` planı uygular; yönetici oturumu **veya** `CRON_SECRET` Bearer kabul edilir.
 */
export async function GET(req: NextRequest) {
  const a = await authorize(req, ["yonetici"]);
  if ("error" in a) return a.error;
  return NextResponse.json(wormPosture());
}

function cronAuthorized(req: NextRequest): boolean {
  const secret = (process.env.CRON_SECRET ?? "").trim();
  if (!secret) return false;
  const m = /^Bearer\s+(.+)$/i.exec(req.headers.get("authorization") ?? "");
  const supplied = m?.[1]?.trim() ?? "";
  if (!supplied) return false;
  const a = Buffer.from(supplied);
  const b = Buffer.from(secret);
  return a.length === b.length && timingSafeEqual(a, b);
}

export async function POST(req: NextRequest) {
  const viaCron = cronAuthorized(req);
  let actor: { id: number | null; username: string } | null = null;
  if (!viaCron) {
    const a = await authorize(req, ["yonetici"]);
    if ("error" in a) return a.error;
    actor = a.user;
  }

  const run = await uploadArchivesToWorm();
  await audit(viaCron ? { id: null, username: "cron" } : actor, viaCron ? "audit.worm_upload_auto" : "audit.worm_upload", "audit", 0, {
    ran: run.ran,
    archives: run.plan?.archives ?? 0,
    objects: run.uploaded.length,
    failed: run.failed.length,
    mode: wormPosture().mode,
    ...(run.ran ? {} : { reason: run.reason }),
  });
  // Yapılandırma yoksa 409: istemci "yükledim" sanmasın.
  const status = run.ran ? 200 : 409;
  return NextResponse.json(run, { status });
}
