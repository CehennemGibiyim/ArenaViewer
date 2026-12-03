import { NextRequest, NextResponse } from "next/server";
import { count } from "drizzle-orm";
import { db } from "@/db";
import { auditLogs, reports, storedFiles, studies, users } from "@/db/schema";
import { audit } from "@/lib/server/audit";
import { authorize } from "@/lib/server/auth";
import { encryptText, isEncrypted, isCurrentKey, keySource } from "@/lib/server/crypto";
import { getSetting } from "@/lib/server/settings";
import { maintenanceDecision, maintenanceScopeLabel } from "@/lib/maintenanceScope";
import { encryptLegacyInScope, purgeExpiredDrafts } from "@/lib/server/adminMaintenance";
import { scopeForUser } from "@/lib/server/tenantRepo";

export const dynamic = "force-dynamic";
type Ctx = { params: Promise<{ action: string }> };

async function plaintextCounts() {
  const st = await db.select({ n: studies.patientName, p: studies.patientId }).from(studies);
  const rp = await db.select({ k: reports.keyImageDataUrl, c: reports.clinicalInfo }).from(reports);
  return {
    studies: st.filter((s) => !isEncrypted(s.n) || !isEncrypted(s.p)).length,
    reports: rp.filter((r) => (r.k && !isEncrypted(r.k)) || (r.c && !isEncrypted(r.c))).length,
  };
}

/** Eski (aktif olmayan) anahtarla şifrelenmiş kayıt sayısı. */
async function staleKeyCount() {
  const st = await db.select({ n: studies.patientName, p: studies.patientId }).from(studies);
  const rp = await db.select({ k: reports.keyImageDataUrl, c: reports.clinicalInfo }).from(reports);
  const stale = (v: string) => isEncrypted(v) && !isCurrentKey(v);
  return st.filter((s) => stale(s.n) || stale(s.p)).length + rp.filter((r) => stale(r.k) || stale(r.c)).length;
}

export async function GET(req: NextRequest, { params }: Ctx) {
  const a = await authorize(req, ["yonetici"]);
  if ("error" in a) return a.error;
  if ((await params).action !== "status") return NextResponse.json({ error: "Bulunamadı" }, { status: 404 });
  const c = async (t: typeof users | typeof studies | typeof reports | typeof storedFiles | typeof auditLogs) => (await db.select({ n: count() }).from(t))[0].n;
  // Kapsam: izolasyon açıkken yönetici de **etkin kurumunun** sınırındadır.
  const scope = scopeForUser(a.user);
  const decision = maintenanceDecision({ userOrg: a.user.org });
  return NextResponse.json({
    keySource: keySource(),
    plaintext: await plaintextCounts(),
    totals: { users: await c(users), studies: await c(studies), reports: await c(reports), files: await c(storedFiles), audit: await c(auditLogs) },
    // Anahtar rotasyonu ilerlemesi: eski anahtarla kalan kayıt sayısı (g-kms).
    staleKey: await staleKeyCount(),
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
