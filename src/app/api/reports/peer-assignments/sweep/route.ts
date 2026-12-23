import { NextRequest, NextResponse } from "next/server";
import { audit } from "@/lib/server/audit";
import { cronAuth } from "@/lib/server/cronAuth";
import { sweepPeerAssignments } from "@/lib/server/peerAssignRepo";
import { scopeForUser } from "@/lib/server/tenantRepo";
import { systemTenantScope } from "@/lib/tenant";

export const dynamic = "force-dynamic";

/**
 * İkinci okuma atamaları için **zamanlanmış** tarama (d-peer).
 *
 * Bekleyen atamalar 3 günde bir hatırlatılır, 14 günü aşan **bir kez** yükseltilir
 * (`peer.assign_remind` / `peer.assign_escalate`). Kimlik: `cronAuth` (Bearer
 * CRON_SECRET veya hesap modunda radyolog/yönetici oturumu).
 *
 * Yanıt hasta verisi içermez: sayaçlar ve rapor/atama kimlikleri.
 * `?dryRun=1` yalnız karar verir, bildirim göndermez ve satırları güncellemez —
 * kurulum sırasında "kimlere gidecek" önizlemesi için.
 */
export async function POST(req: NextRequest) {
  const gate = await cronAuth(req);
  if (!gate.ok) return NextResponse.json({ error: gate.error }, { status: gate.status });

  const dryRun = req.nextUrl.searchParams.get("dryRun") === "1";
  // Zamanlayıcı bütün kurumları tarar; elle çalıştıran kişi yalnız kendi kurumunu.
  const result = await sweepPeerAssignments({ actor: gate.actor, dispatch: !dryRun, scope: gate.actor ? scopeForUser(gate.actor) : systemTenantScope() });
  await audit(gate.actor ?? { id: null, username: "cron" }, "peer.assign_sweep", "peer_assignment", 0, {
    scanned: result.scanned,
    reminded: result.reminded,
    escalated: result.escalated,
    skippedNoStudy: result.skippedNoStudy,
    via: gate.via,
    dryRun,
  });
  return NextResponse.json({ ok: true, dryRun, ...result }, { headers: { "cache-control": "no-store" } });
}

/** Sağlık/zamanlayıcı kontrolü: uç ayakta mı, zamanlanmış yol açık mı? */
export async function GET() {
  return NextResponse.json({
    ok: true,
    cronConfigured: (process.env.CRON_SECRET ?? "").trim().length > 0,
    hint: "POST /api/reports/peer-assignments/sweep (Bearer CRON_SECRET veya radyolog/yonetici oturumu; ?dryRun=1 önizleme).",
  });
}
