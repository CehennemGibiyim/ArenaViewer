import { NextRequest, NextResponse } from "next/server";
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

export const dynamic = "force-dynamic";

interface Row {
  engine: string;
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
  // Kurum kapsamı: performans istatistiği yalnız erişilebilir kurumun raporlarından.
  const scope = scopeForUser(a.user);
  enterTenantScope(scope);
  if (scope.mode === "yok") return NextResponse.json({ rows: [], note: "Etkin kurum seçili değil." });
  const orgCond = reportsScopeCondition(scope);
  const base = db.select({ f: reports.findingsJson, ap: reports.findingsApproval, rs: reports.findingsReason, e: reports.engine, st: reports.status }).from(reports);
  const rs = await (orgCond ? base.where(orgCond) : base);
  const map = new Map<string, Row>();
  for (const r of rs) {
    const findings = (r.f as Finding[]) ?? [];
    const ap = (r.ap as Record<string, FindingApprovalStatus>) ?? {};
    for (const f of findings) {
      if (f.category === "Sistem" || f.category === "ROI") continue;
      const key = `${r.e || "?"}|${f.category}`;
      const row = map.get(key) ?? { engine: r.e || "?", category: f.category, shown: 0, approved: 0, rejected: 0, edited: 0, pending: 0, manualAdded: 0, ppv: null };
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
      const key = `${r.e || "?"}|${f.category}`;
      const arr = calibMap.get(key) ?? [];
      arr.push({ score: f.confidence, approved: st === "onaylandi" });
      calibMap.set(key, arr);
    }
  }
  const calibration = [...calibMap.entries()].map(([key, data]) => {
    const [engine, category] = key.split("|");
    const bins: CalibrationBin[] = calibrationBins(data, 5);
    return { engine: engine ?? "?", category: category ?? "?", n: data.length, bins, ece: expectedCalibrationError(bins) };
  });

  const rows = [...map.values()].map((r) => ({ ...r, ppv: r.approved + r.rejected > 0 ? r.approved / (r.approved + r.rejected) : null }));

  // AI önerisi ↔ hekim kararı uyuşmazlığı: kategori bazlı oran + gerekçe metinleri.
  const sources = rs.map((r) => ({
    findings: (r.f as Finding[]) ?? [],
    approvals: (r.ap as Record<string, FindingApprovalStatus>) ?? {},
    reasons: (r.rs as Record<string, string>) ?? {},
    engine: r.e,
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

  return NextResponse.json({
    rows,
    calibration,
    disagreement: { categories: disagreements, reasons, tally: disagreementTally(disagreements, reasons), alert, alertError },
    note: "Kesinlik (PPV) yalnızca hekim kararlarına dayanır. Duyarlılık için 'AI'nın kaçırdığı bulgu' girişleri (manualAdded) gerekir; bu, kontrollü bir klinik doğrulama çalışmasının yerini tutmaz.",
  });
}
