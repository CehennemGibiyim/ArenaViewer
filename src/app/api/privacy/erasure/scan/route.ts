import { NextRequest, NextResponse } from "next/server";
import { authorize } from "@/lib/server/auth";
import { audit } from "@/lib/server/audit";
import { scanIdentityLeaksForErasure, scanTextForAdmin, studyIdentityForErasure } from "@/lib/server/privacyScanRepo";
import { enterTenantScope } from "@/lib/server/tenantContext";
import { scopeForUser } from "@/lib/server/tenantRepo";
import { leakAuditSummary } from "@/lib/identityLeakScan";

export const dynamic = "force-dynamic";

/**
 * Kimlik sızıntısı taraması (t-privacy) — **yalnız okuma**, yönetici.
 *
 * Silme/anonimleştirme onayı serbest metin raporları temizlemez. Bu uç, hangi
 * raporlarda hasta adı/no/erişim no geçtiğini **maskeli** olarak listeler;
 * hiçbir metni değiştirmez. Otomatik redaksiyon tıbbi kaydı bozabileceği için
 * karar hekim/veri sorumlusuna bırakılır.
 */
export async function POST(req: NextRequest) {
  const a = await authorize(req, ["yonetici"]);
  if ("error" in a) return a.error;
  const b = (await req.json().catch(() => null)) as { patientId?: unknown; accession?: unknown; patientName?: unknown } | null;
  const patientId = typeof b?.patientId === "string" ? b.patientId.trim() : "";
  const accession = typeof b?.accession === "string" ? b.accession.trim() : "";
  const patientName = typeof b?.patientName === "string" ? b.patientName.trim() : "";
  if (patientId.length < 2 || patientId.length > 64) {
    return NextResponse.json({ error: "Hasta numarası 2–64 karakter olmalı." }, { status: 400 });
  }
  if (accession.length > 64 || patientName.length > 120) {
    return NextResponse.json({ error: "Erişim numarası en çok 64, ad en çok 120 karakter." }, { status: 400 });
  }
  const scope = scopeForUser(a.user);
  enterTenantScope(scope);
  try {
    const ident = await studyIdentityForErasure(patientId, accession, scope);
    const outcome = await scanIdentityLeaksForErasure({
      patientId, accession,
      patientNames: patientName ? [patientName, ...ident.patientNames] : ident.patientNames,
      studyIds: ident.studies.map((r) => r.id),
    });
    await audit(a.user, "privacy.erasure_scan", "erasure_request", 0, {
      patientId,
      ...leakAuditSummary(outcome.scan),
      studyCount: outcome.studyCount,
      reportCount: outcome.reportCount,
    });
    return NextResponse.json({
      ok: true,
      studyCount: outcome.studyCount,
      reportCount: outcome.reportCount,
      scan: outcome.scan,
      text: scanTextForAdmin(outcome) +
        (ident.unreadable > 0 ? ` ${ident.unreadable} çalışmanın hasta numarası okunamadı; bu çalışmalar taranmadı.` : ""),
      note: "Tarama yalnız okur; hiçbir rapor metni değiştirilmedi. Maskeli bağlamlar elle inceleme içindir.",
    });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500 });
  }
}
