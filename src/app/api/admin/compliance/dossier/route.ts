import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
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
 *
 * İzlenebilirlik denetiminin ortamı **çalışma anında** okunur: `package.json`
 * betik adları ve gerçek dosya sistemi. Böylece indirilen dosyadaki matris,
 * atıfların varlığını denetler. Gereksinim ve kanıt kayıtları sabittir; testler
 * çalıştırılmaz, CI sonucu okunmaz ve denetim klinik doğrulama değildir.
 * `process.cwd()` Next.js sunucusunda proje köküdür.
 */
function traceEnv() {
  const root = process.cwd();
  let scripts: string[] = [];
  try {
    const pkg = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8")) as { scripts?: Record<string, string> };
    scripts = Object.keys(pkg.scripts ?? {});
  } catch {
    scripts = [];
  }
  return { scripts, exists: (p: string) => existsSync(path.join(root, p)) };
}

export async function GET(req: NextRequest) {
  const a = await authorize(req, ["yonetici"]);
  if ("error" in a) return a.error;

  const format = (req.nextUrl.searchParams.get("format") ?? "md").toLowerCase() === "json" ? "json" : "md";
  const d = buildDossier({ items: GAP_ITEMS, traceEnv: traceEnv() });
  await audit(a.user, "compliance.dossier", "compliance", DOSSIER_SCHEMA, {
    format, evidence: d.summary.evidence, open: d.summary.open,
    requirements: d.traceability.coverage.total,
    traceOk: d.traceability.ok,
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
