import { NextRequest, NextResponse } from "next/server";
import { asc, desc } from "drizzle-orm";
import { db } from "@/db";
import { reports } from "@/db/schema";
import { authorize } from "@/lib/server/auth";
import { audit } from "@/lib/server/audit";
import { calibrationBins, expectedCalibrationError } from "@/lib/modelOps";
import { disagreementByCategory, reasonDigest } from "@/lib/aiDisagreement";
import { buildFeedbackPackage, feedbackPackageText } from "@/lib/feedbackPackage";
import { ensureReportReasonClassColumn } from "@/lib/server/reportReasonClassRepo";
import { reportsScopeCondition } from "@/lib/server/adminMaintenance";
import { scopeForUser } from "@/lib/server/tenantRepo";
import { enterTenantScope } from "@/lib/server/tenantContext";
import type { Finding, FindingApprovalStatus } from "@/lib/types";

export const dynamic = "force-dynamic";

/**
 * Model sahibi geri bildirim paketi (t-automation) — GET, radyolog/yönetici.
 *
 * `/api/ai/performance` ile aynı sorgu ve kapsam; farkı: uyarı yan etkisi
 * yoktur ve çıktısı teslim edilebilir tek pakettir (JSON + metin özet).
 * Üretim denetime **sayaçlarla** yazılır (`ai.feedback_package`) — gerekçe
 * metni ve hasta bilgisi denetim kaydına girmez. Kurum kapsamı yoksa paket
 * üretilmez (400): kurumsuz özet teslim belgesi değildir.
 */
export async function GET(req: NextRequest) {
  const a = await authorize(req, ["radyolog", "yonetici"]);
  if ("error" in a) return a.error;
  await ensureReportReasonClassColumn();
  const scope = scopeForUser(a.user);
  enterTenantScope(scope);
  if (scope.mode === "yok") {
    return NextResponse.json({ error: "Etkin kurum seçili değil; geri bildirim paketi üretilemiyor." }, { status: 400 });
  }
  const orgCond = reportsScopeCondition(scope);
  const base = db.selectDistinctOn([reports.studyId], {
    f: reports.findingsJson,
    ap: reports.findingsApproval,
    rs: reports.findingsReason,
    rc: reports.findingsReasonClass,
    e: reports.engine,
    model: reports.aiModel,
    st: reports.status,
  }).from(reports).orderBy(asc(reports.studyId), desc(reports.id));
  const rs = await (orgCond ? base.where(orgCond) : base);

  const sources = rs.map((r) => ({
    findings: (r.f as Finding[]) ?? [],
    approvals: (r.ap as Record<string, FindingApprovalStatus>) ?? {},
    reasons: (r.rs as Record<string, string>) ?? {},
    reasonClasses: (r.rc as Record<string, never>) ?? {},
    engine: r.model || r.e,
  }));
  const categories = disagreementByCategory(sources);
  // Sınıf sayımları tüm nüfus üzerinden: özet sınırı (20) pakete uygulanmaz.
  const reasons = reasonDigest(sources, 100_000);

  const calibMap = new Map<string, Array<{ score: number; approved: boolean }>>();
  for (const r of rs) {
    const findings = (r.f as Finding[]) ?? [];
    const ap = (r.ap as Record<string, FindingApprovalStatus>) ?? {};
    for (const f of findings) {
      if (f.category === "Sistem" || f.category === "ROI" || f.source === "manual") continue;
      if (f.confidenceKind === "none" || !Number.isFinite(f.confidence)) continue;
      const st = ap[f.id];
      if (st !== "onaylandi" && st !== "reddedildi") continue;
      const key = `${r.model || r.e || "?"}|${f.category}`;
      const arr = calibMap.get(key) ?? [];
      arr.push({ score: f.confidence, approved: st === "onaylandi" });
      calibMap.set(key, arr);
    }
  }
  const calibration = [...calibMap.entries()].map(([key, data]) => {
    const [model, category] = key.split("|");
    const bins = calibrationBins(data, 5);
    return { model: model ?? "?", category: category ?? "?", n: data.length, bins, ece: expectedCalibrationError(bins) };
  });

  const pkg = buildFeedbackPackage({
    generatedAt: new Date().toISOString(),
    org: scope.mode === "org" ? scope.org : null,
    studies: rs.length,
    draftReports: rs.filter((r) => (r.st ?? "") === "taslak").length,
    categories,
    reasons,
    calibration,
  });
  await audit(a.user, "ai.feedback_package", "ai_feedback", "", {
    studies: pkg.scope.studies,
    categories: pkg.categories.length,
    reasons: pkg.totals.reasons,
    hekim: pkg.totals.reasonsBySource.hekim,
    oneri: pkg.totals.reasonsBySource.oneri,
  });
  return NextResponse.json(
    { ok: true, package: pkg, text: feedbackPackageText(pkg) },
    { headers: { "cache-control": "no-store" } },
  );
}
