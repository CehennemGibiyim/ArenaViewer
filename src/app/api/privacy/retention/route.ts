import { NextRequest, NextResponse } from "next/server";
import { audit } from "@/lib/server/audit";
import { authorize } from "@/lib/server/auth";
import { retentionSweep } from "@/lib/server/privacyRepo";
import { maintenanceDecision, maintenanceScopeLabel } from "@/lib/maintenanceScope";
import {
  retentionPolicyFromEnv,
  retentionPolicySummary,
} from "@/lib/privacyPolicy";

export const dynamic = "force-dynamic";

/**
 * Saklama (retention) politikası — t-privacy.
 *
 * - `GET`: politika özeti ( hangi tür açık, kaç gün).
 * - `POST`: sweep çalıştırır — politika kapalıysa hiçbir şey silinmez; açıksa
 *   pencere dışı kayıtlar silinir (imzalı raporlar korunaklı), her silme
 *   `privacy.retention_delete` denetimiyle kaydedilir.
 *
 * Sadece yönetici çalıştırabilir (kurallı silme, hatalı silme riski yüksek).
 */
export async function GET(req: NextRequest) {
  const a = await authorize(req, ["yonetici"]);
  if ("error" in a) return a.error;
  const policy = retentionPolicyFromEnv();
  return NextResponse.json({
    policy: retentionPolicySummary(policy),
    note: policy.reportDays || policy.shareDays || policy.notificationDays
      ? "Politika açık — sweep silme yapabilir (imzalı raporlar korunaklı)."
      : "Politika kapalı — hiçbir kayıt silinmez (AUDIT_RETENTION_DAYS deseni).",
  });
}

export async function POST(req: NextRequest) {
  const a = await authorize(req, ["yonetici"]);
  if ("error" in a) return a.error;
  const policy = retentionPolicyFromEnv();
  // Kurum kapsamı: izolasyon açıkken süpürme etkin kurumla sınırlıdır;
  // sistem geneli çalıştırma `?scope=global` + TENANT_ALLOW_GLOBAL_MAINTENANCE=1 ister.
  const decision = maintenanceDecision({
    userOrg: a.user.org,
    requestedGlobal: req.nextUrl.searchParams.get("scope") === "global",
  });
  if (!decision.ok) return NextResponse.json({ error: decision.reason }, { status: 403 });
  try {
    const out = await retentionSweep(a.user, policy, decision.scope);
    await audit(a.user, "privacy.retention_sweep", "privacy", "", {
      report: out.deleted.report,
      share: out.deleted.share,
      notification: out.deleted.notification,
      scope: maintenanceScopeLabel(decision.scope),
    });
    return NextResponse.json({ ok: true, scope: maintenanceScopeLabel(decision.scope), ...out });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500 });
  }
}
