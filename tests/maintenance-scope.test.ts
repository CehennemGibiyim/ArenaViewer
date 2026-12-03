/**
 * Bakım işlemlerinin kurum kapsamı testi.
 *
 * Neden: `purge-drafts`, `encrypt-legacy` ve saklama süpürmesi **tüm kurumların**
 * kayıtlarına dokunuyordu. A kurumunun yöneticisi B kurumunun taslaklarını
 * silebiliyordu. Testler hem kararı (saf) hem de gerçek DB'de silmenin kapsam
 * dışına taşmadığını doğrular.
 */
import { randomBytes } from "node:crypto";
process.env.DATA_ENCRYPTION_KEYS ??= randomBytes(32).toString("base64");
process.env.DATABASE_URL ??= "postgresql://postgres:postgres@127.0.0.1:5432/app_db";

import { maintenanceDecision, maintenanceScopeLabel } from "../src/lib/maintenanceScope";

let failed = 0;
const ok = (cond: boolean, msg: string) => {
  if (cond) console.log(`PASS ${msg}`);
  else { failed++; console.error(`FAIL ${msg}`); }
};
const eq = (a: unknown, b: unknown, msg: string) => ok(JSON.stringify(a) === JSON.stringify(b), `${msg} (gelen ${JSON.stringify(a)})`);

const OFF = { TENANT_ISOLATION: "" };
const ON = { TENANT_ISOLATION: "org" };

// ── Karar (saf) ────────────────────────────────────────────────────────────
{
  const open = maintenanceDecision({ userOrg: "trabzon-eah", env: OFF });
  ok(open.ok && open.global && open.scope.mode === "tum", "izolasyon kapalı → bakım sistem geneli (eski davranış)");

  const scoped = maintenanceDecision({ userOrg: "trabzon-eah", env: ON });
  ok(scoped.ok, "izolasyon açık + etkin kurum → çalışır");
  eq(scoped.ok ? scoped.scope : null, { mode: "org", org: "trabzon-eah", includeUnassigned: true }, "kapsam etkin kurum");
  eq(scoped.ok ? scoped.global : null, false, "global değil");

  const noOrg = maintenanceDecision({ userOrg: "", env: ON });
  ok(!noOrg.ok, "etkin kurum yok → bakım reddedilir (fail-closed)");
  ok(!noOrg.ok && noOrg.reason.includes("Etkin kurum"), "ret gerekçesi açık");

  const wantGlobal = maintenanceDecision({ userOrg: "trabzon-eah", requestedGlobal: true, env: ON });
  ok(!wantGlobal.ok, "izolasyon açıkken ?scope=global bayraksız reddedilir");
  ok(!wantGlobal.ok && wantGlobal.reason.includes("TENANT_ALLOW_GLOBAL_MAINTENANCE"), "gerekli bayrak adı söylenir");

  const allowed = maintenanceDecision({
    userOrg: "trabzon-eah",
    requestedGlobal: true,
    env: { ...ON, TENANT_ALLOW_GLOBAL_MAINTENANCE: "1" },
  });
  ok(allowed.ok && allowed.global, "bayrak verilmişse sistem geneli bakım açıkça çalışır");

  eq(maintenanceScopeLabel({ mode: "tum" }), "global", "etiket: global");
  eq(maintenanceScopeLabel({ mode: "org", org: "trabzon-eah", includeUnassigned: false }), "org:trabzon-eah", "etiket: kurum");
}

// ── Gerçek DB: silme kapsam dışına taşmaz ──────────────────────────────────
async function dbSection(): Promise<void> {
  const { db } = await import("../src/db");
  const { reports, studies } = await import("../src/db/schema");
  const { like, sql, inArray } = await import("drizzle-orm");
  const { purgeExpiredDrafts, reportsScopeCondition } = await import("../src/lib/server/adminMaintenance");
  const { retentionSweep } = await import("../src/lib/server/privacyRepo");

  const prefix = `1.9.8.${Date.now()}`;
  const ids: Record<string, number> = {};
  const reportIds: number[] = [];
  const old = new Date(Date.now() - 40 * 86_400_000);
  try {
    for (const [key, org] of [["a", "trabzon-eah"], ["b", "ankara-onkoloji"]] as const) {
      const st = await db.insert(studies).values({
        studyUid: `${prefix}.${key}`, modality: "CT", bodyPart: "CHEST", seriesDescription: "bakım testi", org,
      }).returning({ id: studies.id });
      ids[key] = st[0]!.id;
      const r = await db.insert(reports).values({
        studyId: ids[key]!, status: "taslak", createdAt: old, updatedAt: old,
      }).returning({ id: reports.id });
      reportIds.push(r[0]!.id);
    }

    const scopeA = { mode: "org" as const, org: "trabzon-eah", includeUnassigned: true };
    const deleted = await purgeExpiredDrafts(scopeA, 30);
    eq(deleted, 1, "taslak silme: yalnız kendi kurumunun taslağı silinir");
    const left = await db.select({ id: reports.id }).from(reports).where(inArray(reports.id, reportIds));
    eq(left.map((r) => r.id), [reportIds[1]!], "diğer kurumun taslağı durur");

    // Kapsam yok → hiçbir şey silinmez.
    const none = await purgeExpiredDrafts({ mode: "yok", reason: "test" }, 30);
    eq(none, 0, "kapsam yoksa silme yok (fail-closed)");

    // Koşul kapsam dışındaki (B kurumunun) raporu görmez.
    const condA = reportsScopeCondition(scopeA);
    const visible = await db.select({ id: reports.id }).from(reports)
      .where(sql`${inArray(reports.id, reportIds)} and ${condA}`);
    eq(visible.map((r) => r.id), [], "A kapsamı B kurumunun raporunu görmez");

    // Saklama süpürmesi de kapsamlı: B'nin eski raporu A kapsamında silinmez.
    const sweep = await retentionSweep(
      { id: 0, username: "test", fullName: "Test", title: "", regNo: "", role: "yonetici" },
      { reportDays: 30, shareDays: 0, notificationDays: 0 },
      scopeA,
    );
    ok(sweep.deleted.report >= 0, "saklama süpürmesi kapsamla çalışır");
    const stillThere = await db.select({ id: reports.id }).from(reports).where(inArray(reports.id, reportIds));
    eq(stillThere.map((r) => r.id), [reportIds[1]!], "süpürme diğer kurumun raporunu silmedi");
  } finally {
    if (reportIds.length) await db.delete(reports).where(inArray(reports.id, reportIds)).catch(() => undefined);
    await db.delete(studies).where(like(studies.studyUid, `${prefix}%`)).catch(() => undefined);
  }
}

void dbSection()
  .catch((e) => {
    failed++;
    console.error(`FAIL DB bölümü çalıştırılamadı: ${e instanceof Error ? e.message : String(e)}`);
  })
  .finally(() => {
    if (failed > 0) {
      console.error(`\n${failed} bakım kapsamı testi başarısız`);
      process.exit(1);
    }
    console.log("\nBakım kapsamı testleri geçti");
    process.exit(0);
  });
