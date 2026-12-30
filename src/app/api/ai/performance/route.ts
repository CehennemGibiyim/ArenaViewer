import { NextRequest, NextResponse } from "next/server";
import { asc, desc } from "drizzle-orm";
import { db } from "@/db";
import { reports } from "@/db/schema";
import { authorize } from "@/lib/server/auth";
import { calibrationBins, expectedCalibrationError, type CalibrationBin } from "@/lib/modelOps";
import { disagreementByCategory, disagreementTally, reasonDigest } from "@/lib/aiDisagreement";
import { checkAndAlertDisagreement } from "@/lib/server/disagreementAlert";
import type { Finding, FindingApprovalStatus } from "@/lib/types";
import { reportsScopeCondition } from "@/lib/server/adminMaintenance";
import { scopeForUser } from "@/lib/server/tenantRepo";
import { enterTenantScope } from "@/lib/server/tenantContext";
import { ensureReportReasonClassColumn } from "@/lib/server/reportReasonClassRepo";

export const dynamic = "force-dynamic";

interface Row {
  /** Motor (çıkarım yolu). */
  engine: string;
  /** Beyan edilen model (rapor `aiModel`); yoksa motor adı. */
  model: string;
  /** Beyan edilen model kartı sürümü (`modelCard.version`); yoksa "Bilinmiyor". */
  cardVersion: string;
  category: string;
  shown: number;
  approved: number;
  rejected: number;
  edited: number;
  pending: number;
  manualAdded: number;
  ppv: number | null;
}

/** Hekim geri bildiriminden AI performansı: kesinlik (PPV) = onaylanan / (onaylanan + reddedilen). */
export async function GET(req: NextRequest) {
  const a = await authorize(req, ["radyolog", "yonetici"]);
  if ("error" in a) return a.error;
  await ensureReportReasonClassColumn();
  // Kurum kapsamı: performans istatistiği yalnız erişilebilir kurumun raporlarından.
  const scope = scopeForUser(a.user);
  enterTenantScope(scope);
  if (scope.mode === "yok") {
    return NextResponse.json({ rows: [], note: "Etkin kurum seçili değil." }, { headers: { "cache-control": "no-store" } });
  }
  const orgCond = reportsScopeCondition(scope);
  // **Çalışma başına yalnız son rapor.** Aksi hâlde aynı çalışmanın revizyonları
  // ve taslakları sayıyı şişirir: "gösterilen bulgu" bir kez gösterilmiş olsa da
  // her revizyonda yeniden sayılır, PPV yapay olarak değişir (ölçüldü: PR #25).
  // Dedupe SQL tarafında yapılır ki kurum kapsamı ve sıralama aynı sorguda kalsın.
  const base = db.selectDistinctOn([reports.studyId], {
    f: reports.findingsJson,
    ap: reports.findingsApproval,
    rs: reports.findingsReason,
    rc: reports.findingsReasonClass,
    e: reports.engine,
    model: reports.aiModel,
    card: reports.modelCard,
    st: reports.status,
  }).from(reports).orderBy(asc(reports.studyId), desc(reports.id));
  const rs = await (orgCond ? base.where(orgCond) : base);
  const map = new Map<string, Row>();
  for (const r of rs) {
    const findings = (r.f as Finding[]) ?? [];
    const ap = (r.ap as Record<string, FindingApprovalStatus>) ?? {};
    for (const f of findings) {
      if (f.category === "Sistem" || f.category === "ROI") continue;
      const model = r.model || r.e || "?";
      const key = `${model}|${f.category}`;
      const row = map.get(key) ?? {
        engine: r.e || "?", model, cardVersion: cardVersionOf(r.card), category: f.category,
        shown: 0, approved: 0, rejected: 0, edited: 0, pending: 0, manualAdded: 0, ppv: null,
      };
      if (f.source === "manual") { row.manualAdded++; map.set(key, row); continue; }
      row.shown++;
      const s = ap[f.id] ?? "bekliyor";
      if (s === "onaylandi") row.approved++;
      else if (s === "reddedildi") row.rejected++;
      else if (s === "duzenlendi") row.edited++;
      else row.pending++;
      map.set(key, row);
    }
  }
  // Güven kalibrasyonu: bulgunun güven puanı ile hekim onayı arasındaki ilişki.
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
    const bins: CalibrationBin[] = calibrationBins(data, 5);
    return { model: model ?? "?", category: category ?? "?", n: data.length, bins, ece: expectedCalibrationError(bins) };
  });

  const rows = [...map.values()].map((r) => ({ ...r, ppv: r.approved + r.rejected > 0 ? r.approved / (r.approved + r.rejected) : null }));

  // AI önerisi ↔ hekim kararı uyuşmazlığı: kategori bazlı oran + gerekçe metinleri.
  const sources = rs.map((r) => ({
    findings: (r.f as Finding[]) ?? [],
    approvals: (r.ap as Record<string, FindingApprovalStatus>) ?? {},
    reasons: (r.rs as Record<string, string>) ?? {},
    reasonClasses: (r.rc as Record<string, never>) ?? {},
    engine: r.model || r.e,
  }));
  const disagreements = disagreementByCategory(sources);
  const reasons = reasonDigest(sources, 20);

  // Eşiği (≥10 karar, %30 uyuşmazlık) aşan kategorilerde yönetici uyarısı:
  // kanallara (tanımlıysa, artan oran yükseldiğinde bir kez) ve denetim kaydına yazar.
  let alert: Awaited<ReturnType<typeof checkAndAlertDisagreement>> | null = null;
  let alertError: string | null = null;
  try {
    alert = await checkAndAlertDisagreement(disagreements, reasons, a.user);
  } catch (e) {
    alertError = e instanceof Error ? e.message : "uyarı üretilemedi";
    console.error("AI uyuşmazlık uyarısı üretilemedi:", e);
  }

  const draftReports = rs.filter((r) => (r.st ?? "") === "taslak").length;
  return NextResponse.json({
    rows,
    calibration,
    disagreement: { categories: disagreements, reasons, tally: disagreementTally(disagreements, reasons), alert, alertError },
    // Saydamlık: kaç çalışma değerlendirildi ve bunların kaçı taslak. Taslak
    // raporlar da sayılır (hekim kararı verilmemiş bulgular "bekliyor" olur) —
    // panel bunu gizlemez.
    studies: rs.length,
    draftReports,
    note: "Kesinlik (PPV) yalnızca hekim kararlarına dayanır. Her çalışma için yalnız en son rapor sayılır (revizyonlar sayıyı şişirmez). Duyarlılık için 'AI'nın kaçırdığı bulgu' girişleri (manualAdded) gerekir; bu, kontrollü bir klinik doğrulama çalışmasının yerini tutmaz.",
  }, { headers: { "cache-control": "no-store" } });
}

/** Beyan edilen model kartı sürümü (`modelCard` JSON); yoksa okunamaz → "Bilinmiyor". */
function cardVersionOf(card: unknown): string {
  if (!card) return "Bilinmiyor";
  try {
    const parsed = typeof card === "string" ? JSON.parse(card) : card;
    const v = (parsed as { version?: unknown })?.version;
    return typeof v === "string" && v.trim() ? v.trim() : "Bilinmiyor";
  } catch {
    return "Bilinmiyor";
  }
}
