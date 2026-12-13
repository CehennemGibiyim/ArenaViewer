import { NextRequest, NextResponse } from "next/server";
import { authorize } from "@/lib/server/auth";
import { audit } from "@/lib/server/audit";
import { SWF_LEVEL_LABEL, SWF_TRANSACTIONS, swfAudit, swfReportLines, type SwfLevel } from "@/lib/iheSwf";

export const dynamic = "force-dynamic";

/**
 * w-pacs — IHE SWF uyum matrisi ucu.
 *
 * GET — oturumlu herkes: matris + **canlı** iç tutarlılık denetimi.
 *       `?format=md` insan-okur rapor (kaynak/test bağlarıyla) döndürür;
 *       indirme `pacs.swf_report` denetimine yazılır.
 *
 * Neden canlı: denetim `package.json` betik adlarını ve gerçek dosya sistemini
 * çalışma anında okur. Böylece «test var» iddiası, test silindiğinde sessizce
 * yanlışa dönmez — matris kendi kendini denetler.
 *
 * Dürüst sınır: bu uç **uyum kanıtı değildir**; IHE bağlantı testi yapılmadı.
 * `full` yalnız bizde çalışan bir yol olduğunu söyler.
 */
const noStore = { "Cache-Control": "no-store" } as const;

export async function GET(req: NextRequest) {
  const a = await authorize(req);
  if ("error" in a) return a.error;

  const root = process.cwd();
  const auditResult = swfAudit(root);
  const format = (req.nextUrl.searchParams.get("format") ?? "json").toLowerCase();

  if (format === "md") {
    const md = swfReportLines(auditResult).join("\n");
    await audit(a.user, "pacs.swf_report", "pacs", "", {
      total: auditResult.total,
      full: auditResult.full,
      claimable: auditResult.claimable,
      problems: auditResult.problems.length,
    });
    return new NextResponse(md, {
      headers: { "Content-Type": "text/markdown; charset=utf-8", "Cache-Control": "no-store" },
    });
  }

  return NextResponse.json({
    transactions: SWF_TRANSACTIONS.map((t) => ({
      ...t,
      levelLabel: SWF_LEVEL_LABEL[t.level as SwfLevel],
    })),
    audit: auditResult,
    note:
      "IHE SWF uyum matrisi — uyum kanıtı DEĞİLDİR. " +
      "`full` bizde çalışan bir yol olduğunu söyler; IHE bağlantı testi (Connectathon) yapılmadı. " +
      "Denetim yalnız iç tutarlılığı (kaynak dosya/test betiği) sınar.",
  }, { headers: noStore });
}
