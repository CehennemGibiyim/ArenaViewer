import { NextRequest, NextResponse } from "next/server";
import { authorize } from "@/lib/server/auth";
import { audit } from "@/lib/server/audit";
import { GAP_ITEMS } from "@/lib/gapAnalysis";
import { DOSSIER_SCHEMA, buildDossier, dossierFileName, dossierMarkdown } from "@/lib/complianceDossier";

export const dynamic = "force-dynamic";

/**
 * Uyum dosyası indirme ucu (t-mdr). Yalnız yönetici.
 *
 * `?format=md` (varsayılan) insan tarafından okunabilir Markdown, `json` ise
 * kalite dosyasına eklenebilir yapılandırılmış çıktı üretir. İçerik hasta
 * verisi içermez; açık P0 maddeleri kıyaslama tablosundan türetilir (uydurma
 * açık kalem yok). İndirme `compliance.dossier` denetim kaydına yazılır.
 */
export async function GET(req: NextRequest) {
  const a = await authorize(req, ["yonetici"]);
  if ("error" in a) return a.error;

  const format = (req.nextUrl.searchParams.get("format") ?? "md").toLowerCase() === "json" ? "json" : "md";
  const d = buildDossier({ items: GAP_ITEMS });
  await audit(a.user, "compliance.dossier", "compliance", DOSSIER_SCHEMA, {
    format, evidence: d.summary.evidence, open: d.summary.open,
  });

  const body = format === "json" ? JSON.stringify(d, null, 2) : dossierMarkdown(d);
  return new NextResponse(body, {
    headers: {
      "Content-Type": format === "json" ? "application/json; charset=utf-8" : "text/markdown; charset=utf-8",
      "Content-Disposition": `attachment; filename="${dossierFileName(d, format)}"`,
      "Cache-Control": "no-store",
    },
  });
}
