import { NextRequest, NextResponse } from "next/server";
import { authorize } from "@/lib/server/auth";
import { audit } from "@/lib/server/audit";
import { canAccessStudyUid, scopeForUser } from "@/lib/server/tenantRepo";
import { enterTenantScope } from "@/lib/server/tenantContext";
import { tenantDeniedMessage } from "@/lib/tenant";
import { buildCdExport } from "@/lib/server/cdExport";

export const dynamic = "force-dynamic";

/**
 * Hasta CD'si (DICOMDIR paketi) — w-export.
 *
 * `GET /api/studies/cd?studyUid=…[&rapor=0]`
 *
 *  - Yetki: radyolog/yönetici (kimlik verisi dışa aktarımı; teknisyen ve salt
 *    okunur roller kapalı). Kurum kapsamı dışındaki çalışma **404** (varlık
 *    sızıntısı yok).
 *  - Yanıt: `application/zip`; içinde `DICOMDIR`, `INDEX.HTML`, `README.TXT`,
 *    varsa `RAPOR.TXT` ve `DICOM/…` dosyaları (no-store).
 *  - `rapor=0` onaylı rapor metnini pakete koymaz.
 *  - Denetim: `study.cd_export` — yalnız sayaçlar (dosya/seri/çalışma, bayt,
 *    hariç tutulan dosya sayısı, rapor dahil mi). Dosya adları ve hasta bilgisi
 *    denetime **yazılmaz**.
 *  - Sınırlar aşılırsa 413, geçerli DICOM yoksa 422, dosya hiç yoksa 409 döner;
 *    kırpma yapılmaz.
 */
export async function GET(req: NextRequest) {
  const a = await authorize(req, ["radyolog", "yonetici"]);
  if ("error" in a) return a.error;

  const studyUid = (req.nextUrl.searchParams.get("studyUid") ?? "").trim();
  if (!studyUid) return NextResponse.json({ error: "studyUid gerekli" }, { status: 400 });

  const scope = scopeForUser(a.user);
  enterTenantScope(scope); // istek boyunca kapsam bağlantıya bildirilir (RLS hazırlığı)
  if (!(await canAccessStudyUid(studyUid, scope))) {
    return NextResponse.json({ error: tenantDeniedMessage(scope) }, { status: 404 });
  }

  const includeReport = req.nextUrl.searchParams.get("rapor") !== "0";
  const result = await buildCdExport(studyUid, { includeReport, orgLabel: a.user.org ?? "", scope });
  if (!result.ok) {
    return NextResponse.json(
      { error: result.error, code: result.code, excluded: result.excluded?.slice(0, 20) ?? [] },
      { status: result.status, headers: { "Cache-Control": "no-store" } },
    );
  }

  await audit(a.user, "study.cd_export", "study", studyUid, {
    files: result.stats.files,
    series: result.stats.series,
    studies: result.stats.studies,
    bytes: result.stats.bytes,
    excluded: result.stats.excluded,
    report: result.stats.reportIncluded,
    dicomdirBytes: result.stats.dicomDirBytes,
  }).catch((e) => console.error("CD dışa aktarma denetimi yazılamadı:", e));

  // Uint8Array gövdesi ArrayBuffer olarak verilir (NextResponse BodyInit tipi).
  const body = result.zip.buffer.slice(result.zip.byteOffset, result.zip.byteOffset + result.zip.byteLength) as ArrayBuffer;
  return new NextResponse(body, {
    headers: {
      "Content-Type": "application/zip",
      "Content-Disposition": `attachment; filename="${result.fileName}"`,
      "Content-Length": String(result.zip.length),
      "Cache-Control": "no-store",
      "X-CD-Files": String(result.stats.files),
      "X-CD-Series": String(result.stats.series),
      "X-CD-Bytes": String(result.stats.bytes),
      "X-CD-Excluded": String(result.stats.excluded),
      "X-CD-Report": result.stats.reportIncluded ? "1" : "0",
    },
  });
}
