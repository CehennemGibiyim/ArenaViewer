import { NextRequest, NextResponse } from "next/server";
import { authorize } from "@/lib/server/auth";
import { audit } from "@/lib/server/audit";
import { archiveKey } from "@/lib/server/auditArchive";
import { verifyChainChunked } from "@/lib/server/auditVerifyRun";
import { buildVerifyReport, signVerifyReport } from "@/lib/auditVerify";

export const dynamic = "force-dynamic";

/**
 * Denetim zinciri **imzalı kanıt raporu** (w-audit).
 *
 * Neden ayrı yol: doğrulamayı çalıştırıp imzalı rapor üretmek duyarlı bir
 * işlemdir (denetim kaydı yazar). Aynı uçta `?report=1` gibi **kullanıcı
 * denetimli** bir koşulla seçilseydi, yetki/eylem seçimi parametreye bağlı
 * hâle gelirdi (CodeQL: user-controlled sensitive action). Burada yol sabittir:
 * yetki → doğrula → imzala → indir.
 *
 * İmza anahtarı yoksa rapor yine döner ama `signed:false` ve `signature:null`
 * ile — "imzalı" denmez.
 */
export async function GET(req: NextRequest) {
  const a = await authorize(req, ["yonetici"]);
  if ("error" in a) return a.error;

  const result = await verifyChainChunked({});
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
  const signature = signVerifyReport(report, archiveKey());
  const signed = signature !== null;

  await audit(a.user, "audit.verify_report", "audit", 0, {
    ok: report.ok, checked: report.checked, lastId: report.lastId, signed,
  });

  return new NextResponse(
    JSON.stringify({
      report,
      signature,
      signed,
      warning: signed ? undefined : "AUDIT_ARCHIVE_KEY tanımlı değil: rapor imzalanamadı.",
      note: "Bu dosya, denetim zincirinin belirtilen aralıkta yeniden hesaplanarak doğrulandığını gösterir. Dış zaman damgası/noter değildir.",
    }, null, 2),
    {
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        "Content-Disposition": `attachment; filename="denetim-dogrulama-${report.at.replace(/[:.]/g, "-")}.json"`,
        "Cache-Control": "no-store",
      },
    },
  );
}
