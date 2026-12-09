import { NextRequest, NextResponse } from "next/server";
import { authorize } from "@/lib/server/auth";
import { audit } from "@/lib/server/audit";
import { archiveKey } from "@/lib/server/auditArchive";
import { lastVerifyState, verifyChainChunked } from "@/lib/server/auditVerifyRun";
import { buildVerifyReport, signVerifyReport } from "@/lib/auditVerify";

export const dynamic = "force-dynamic";

/**
 * Denetim zinciri **bağımsız doğrulama** ucu (w-audit).
 *
 * - `GET /api/audit/verify` → imleçli, parçalı zincir doğrulaması
 *   (`fromId`, `batch` ≤ 20000, `maxChunks` ≤ 200). Yanıt `done:false` ise
 *   `nextFromId` ile devam edilir; her parça önceki parçanın özetine çapalanır.
 * - `GET /api/audit/verify?report=1` → **imzalı kanıt raporu**
 *   (`AUDIT_ARCHIVE_KEY`/anahtarlık sırrıyla HMAC-SHA256). İmza anahtarı yoksa
 *   rapor imzasız döner ve `signed:false` yazar — "imzalı" denmez.
 *
 * Neden GET: doğrulama salt-okunur bir işlemdir; durum değiştirmez. Parametreler
 * yalnız performans penceresini seçer, doğrulamanın yapılıp yapılmayacağını
 * değil (duyarlı işlem kullanıcı parametresine bağlanmaz).
 */
export async function GET(req: NextRequest) {
  const a = await authorize(req, ["yonetici"]);
  if ("error" in a) return a.error;

  const sp = req.nextUrl.searchParams;
  const fromId = Number(sp.get("fromId") ?? "") || null;
  const batch = Number(sp.get("batch") ?? "") || undefined;
  const maxChunks = Number(sp.get("maxChunks") ?? "") || undefined;

  const result = await verifyChainChunked({ fromId, batch, maxChunks });

  if (sp.get("report") === "1") {
    const report = buildVerifyReport({
      at: new Date().toISOString(),
      source: "db",
      ok: result.ok,
      checked: result.checked,
      firstId: result.firstId,
      lastId: result.lastId,
      lastHash: result.lastHash,
      brokenAt: result.brokenAtId,
      reason: result.reason,
      chunks: result.chunks,
    });
    const sig = signVerifyReport(report, archiveKey());
    await audit(a.user, "audit.verify_report", "audit", 0, {
      ok: report.ok, checked: report.checked, lastId: report.lastId, signed: !!sig,
    });
    if (!sig) return NextResponse.json({ ...report, signature: null, signed: false, warning: "AUDIT_ARCHIVE_KEY tanımlı değil: rapor imzalanamadı." });
    return new NextResponse(JSON.stringify({ report, signature: sig }, null, 2), {
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        "Content-Disposition": `attachment; filename="denetim-dogrulama-${report.at.replace(/[:.]/g, "-")}.json"`,
        "Cache-Control": "no-store",
      },
    });
  }

  if (result.ok && result.done) {
    await audit(a.user, "audit.verify", "audit", 0, { checked: result.checked, chunks: result.chunks, lastId: result.lastId });
  }

  return NextResponse.json({ ...result, last: await lastVerifyState() });
}
