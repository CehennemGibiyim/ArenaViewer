import { NextRequest, NextResponse } from "next/server";
import { audit } from "@/lib/server/audit";
import { authorize } from "@/lib/server/auth";
import { keyringProblem, keySource } from "@/lib/server/crypto";
import { rotationStatus } from "@/lib/server/keyRotationRun";
import { getSetting } from "@/lib/server/settings";
import { maintenanceDecision, maintenanceScopeLabel } from "@/lib/maintenanceScope";
import { encryptLegacyInScope, maintenanceCounts, purgeExpiredDrafts } from "@/lib/server/adminMaintenance";
import { scopeForUser } from "@/lib/server/tenantRepo";

export const dynamic = "force-dynamic";
type Ctx = { params: Promise<{ action: string }> };

export async function GET(req: NextRequest, { params }: Ctx) {
  const a = await authorize(req, ["yonetici"]);
  if ("error" in a) return a.error;
  if ((await params).action !== "status") return NextResponse.json({ error: "Bulunamadı" }, { status: 404 });
  // Kapsam: izolasyon açıkken yönetici de **etkin kurumunun** sınırındadır.
  const scope = scopeForUser(a.user);
  const decision = maintenanceDecision({ userOrg: a.user.org });
  return NextResponse.json({
    // Halka kurulamadıysa (KMS yanıt vermedi) kaynak ve ilerleme bilinmez.
    keySource: keyringProblem() ? "yok" : keySource(),
    ...(await maintenanceCounts(scope)),
    // Anahtar rotasyonu ilerlemesi: eski anahtarda kalan kayıt + denetlenecek dosya (g-kms).
    staleKey: keyringProblem() ? null : (await rotationStatus()).pending,
    retentionDraftDays: Number(await getSetting("retentionDraftDays", "0")),
    /** Bakım işlemlerinin kapsamı (izolasyon kapalıyken "global"). */
    scope: {
      label: maintenanceScopeLabel(scope),
      global: scope.mode === "tum",
      writable: decision.ok,
      ...(decision.ok ? {} : { reason: decision.reason }),
    },
  });
}

export async function POST(req: NextRequest, { params }: Ctx) {
  const a = await authorize(req, ["yonetici"]);
  if ("error" in a) return a.error;
  const { action } = await params;

  // Bakım kapsamı: `?scope=global` yalnız açık yetkilendirmeyle (tenant açıkken).
  const requestedGlobal = req.nextUrl.searchParams.get("scope") === "global";
  const decision = maintenanceDecision({ userOrg: a.user.org, requestedGlobal });
  if (!decision.ok) return NextResponse.json({ error: decision.reason, scope: maintenanceScopeLabel(scopeForUser(a.user)) }, { status: 403 });
  const scope = decision.scope;

  if (action === "encrypt-legacy") {
    const res = await encryptLegacyInScope(scope);
    await audit(a.user, "security.encrypt_legacy", "system", "", {
      studies: res.studies, reports: res.reports, scope: maintenanceScopeLabel(scope),
    });
    return NextResponse.json({ ok: true, ...res, scope: maintenanceScopeLabel(scope) });
  }

  if (action === "purge-drafts") {
    const days = Number(await getSetting("retentionDraftDays", "0"));
    if (days <= 0) return NextResponse.json({ error: "Saklama süresi tanımlı değil (0 = kapalı)" }, { status: 400 });
    const deleted = await purgeExpiredDrafts(scope, days);
    await audit(a.user, "retention.purge_drafts", "report", "", { days, deleted, scope: maintenanceScopeLabel(scope) });
    return NextResponse.json({ ok: true, deleted, scope: maintenanceScopeLabel(scope) });
  }
  return NextResponse.json({ error: "Bulunamadı" }, { status: 404 });
}
