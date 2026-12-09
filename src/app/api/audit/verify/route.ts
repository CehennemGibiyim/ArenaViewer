import { NextRequest, NextResponse } from "next/server";
import { authorize } from "@/lib/server/auth";
import { audit } from "@/lib/server/audit";
import { lastVerifyState, verifyChainChunked } from "@/lib/server/auditVerifyRun";

export const dynamic = "force-dynamic";

/**
 * Denetim zinciri **parçalı** doğrulaması (w-audit).
 *
 * `GET /api/audit/verify` tabloyu `id` imleciyle pencere pencere tarar
 * (`fromId`, `batch` ≤ 20000, `maxChunks` ≤ 200); her pencere önceki pencerenin
 * son özetine çapalanır. `done:false` ise `nextFromId` ile devam edilir.
 * Salt-okunur; tarama sonucu her koşuda denetim kaydına yazılır (koşul
 * parametreye bağlı değil).
 *
 * İmzalı kanıt raporu **ayrı sabit yoldadır**: `/api/audit/verify/report`
 * (duyarlı işlem kullanıcı parametresiyle seçilmez).
 */
export async function GET(req: NextRequest) {
  const a = await authorize(req, ["yonetici"]);
  if ("error" in a) return a.error;

  const sp = req.nextUrl.searchParams;
  const fromId = Number(sp.get("fromId") ?? "") || null;
  const batch = Number(sp.get("batch") ?? "") || undefined;
  const maxChunks = Number(sp.get("maxChunks") ?? "") || undefined;

  const result = await verifyChainChunked({ fromId, batch, maxChunks });

  await audit(a.user, "audit.verify", "audit", 0, {
    checked: result.checked, chunks: result.chunks, lastId: result.lastId, ok: result.ok,
  });

  return NextResponse.json({ ...result, last: await lastVerifyState() });
}
