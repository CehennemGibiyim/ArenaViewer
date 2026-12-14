/**
 * Kurum görünüm politikası (f-prefs) — **GERÇEK** PostgreSQL + gerçek rotalar.
 *
 *   DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:55432/app_db \
 *   DISPLAY_POLICY_INTEGRATION=1 npx tsx tests/display-policy.integration.ts
 *
 * Doğrulananlar: yetki (yalnız yönetici), org kapsamı (A ≠ B), bilinmeyen alan
 * ve değersiz kilidin reddi, kurum varsayılanının uygulanması, kişisel kaydın
 * önceliği, **kilidin kişisel kaydı ezmesi ve yok sayılan alanın raporlanması**,
 * açılış ucunun (`/api/profile/display`) aynı değerleri vermesi, politika
 * silinince geri dönüş ve denetim kaydı.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { and, eq, inArray } from "drizzle-orm";
import { NextRequest } from "next/server";

async function main() {
  if (process.env.DISPLAY_POLICY_INTEGRATION !== "1" || !process.env.DATABASE_URL) {
    console.log("ATLANDI görünüm politikası entegrasyonu: DISPLAY_POLICY_INTEGRATION=1 ve DATABASE_URL gerekli");
    return;
  }
  process.env.AUTH_MODE = "hesap";
  process.env.SESSION_SECRET ??= "ci-only-signing-secret-not-for-production";

  const { db } = await import("../src/db");
  const { users, userMemberships, userSessions, userPreferences, orgPreferencePolicies, auditLogs } = await import("../src/db/schema");
  const { issueSessionCookie, SESSION_COOKIE } = await import("../src/lib/server/session");
  const { createSession } = await import("../src/lib/server/sessionStore");
  const { setActiveOrg } = await import("../src/lib/server/membershipRepo");
  const { ensureOrgPolicyTable } = await import("../src/lib/server/orgPolicyRepo");
  const { GET: POLICY_GET, PATCH: POLICY_PATCH, DELETE: POLICY_DELETE } = await import("../src/app/api/admin/preferences/display/route");
  const { GET: PREFS_GET, PATCH: PREFS_PATCH } = await import("../src/app/api/profile/preferences/route");
  const { GET: DISPLAY_GET } = await import("../src/app/api/profile/display/route");
  const { DEFAULT_PREFS } = await import("../src/lib/prefs");

  const tag = randomUUID().slice(0, 8);
  const orgA = `DSP-A-${tag}`;
  const orgB = `DSP-B-${tag}`;
  const userIds: number[] = [];
  const madeSessions: string[] = [];

  const mkUser = async (role: "yonetici" | "radyolog", label: string) => {
    const [u] = await db.insert(users).values({
      username: `dsp-${label}-${tag}`, passwordHash: "-", fullName: `Test ${label}`, role,
    }).returning({ id: users.id });
    userIds.push(u!.id);
    return u!.id;
  };
  const mkSession = async (uid: number, org: string, role: "yonetici" | "radyolog" = "radyolog") => {
    const s = await createSession({ userId: uid, ttlMs: 3_600_000 });
    assert.ok(s, "oturum kaydı oluşmalı");
    madeSessions.push(s!.id);
    if (org) {
      await db.insert(userMemberships).values({ userId: uid, org, role }).onConflictDoNothing();
      assert.equal(await setActiveOrg(s!.id, org), true, "etkin kurum yazılır");
    }
    return { sid: s!.id, cookie: `${SESSION_COOKIE}=${issueSessionCookie(uid, s!.id)}` };
  };
  const req = (url: string, cookie: string, method = "GET", body?: unknown) =>
    new NextRequest(url, {
      method,
      headers: { "Content-Type": "application/json", cookie },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  type DisplayBody = {
    display?: { values: { theme: string; fontScale: number; contrast: string }; sources: Record<string, string>; locked: string[] };
    displayPolicy?: { org: string; locked: string[] } | null;
    displayLocked?: string[];
    displayLockedIgnored?: string[];
    policy?: { org: string; defaults: Record<string, unknown>; locked: string[]; updatedByName: string } | null;
    problems?: Array<{ field: string }>;
    unknown?: string[];
    error?: string;
    values?: { theme: string; fontScale: number; contrast: string };
    policyAvailable?: boolean;
    theme?: string;
    prefs?: { theme?: string };
  };

  try {
    await ensureOrgPolicyTable();
    const adminId = await mkUser("yonetici", "admin");
    const docId = await mkUser("radyolog", "doc");
    const admin = await mkSession(adminId, orgA, "yonetici");
    const doc = await mkSession(docId, orgA);
    const other = await mkSession(docId, orgB);

    // ── 1) Yetki ──────────────────────────────────────────────────────────
    assert.equal((await POLICY_GET(req("http://localhost/api/admin/preferences/display", ""))).status, 401, "oturumsuz 401");
    assert.equal((await POLICY_GET(req("http://localhost/api/admin/preferences/display", doc.cookie))).status, 403, "hekime politika kapalı");

    // ── 2) Başlangıç: politika yok ────────────────────────────────────────
    const initial = (await (await POLICY_GET(req("http://localhost/api/admin/preferences/display", admin.cookie))).json()) as DisplayBody & { org: string; orgLabel: string };
    assert.equal(initial.org, orgA, "politika etkin kuruma bağlanır");
    assert.equal(initial.policy, null, "başlangıçta politika yok");
    const beforePrefs = (await (await PREFS_GET(req("http://localhost/api/profile/preferences", doc.cookie))).json()) as DisplayBody;
    assert.equal(beforePrefs.displayPolicy ?? null, null, "tercih yanıtı politika alanını boş taşır");
    assert.equal(beforePrefs.display?.values.theme, DEFAULT_PREFS.theme, "politika yokken kişisel/varsayılan tema");
    assert.equal(beforePrefs.display?.sources.theme, "hesap", "kaynak hesap");

    // ── 3) Geçersiz yamalar yazılmaz ──────────────────────────────────────
    const unknown = await POLICY_PATCH(req("http://localhost/api/admin/preferences/display", admin.cookie, "PATCH", { defaults: { zoom: 2 } }));
    assert.equal(unknown.status, 400, "bilinmeyen alan 400");
    assert.deepEqual(((await unknown.json()) as DisplayBody).unknown, ["zoom"], "hangi alanın bilinmediği döner");
    const keyless = await POLICY_PATCH(req("http://localhost/api/admin/preferences/display", admin.cookie, "PATCH", { locked: ["contrast"] }));
    assert.equal(keyless.status, 400, "değersiz kilit 400");
    assert.equal(((await keyless.json()) as DisplayBody).problems?.[0]?.field, "contrast", "hangi alanın değersiz olduğu döner");
    const none = await db.select().from(orgPreferencePolicies).where(eq(orgPreferencePolicies.org, orgA));
    assert.equal(none.length, 0, "reddedilen politika satırı yazılmaz");

    // ── 4) Kurum varsayılanı uygulanır ────────────────────────────────────
    const saved = await POLICY_PATCH(req("http://localhost/api/admin/preferences/display", admin.cookie, "PATCH", {
      defaults: { theme: "slate-light", fontScale: 1.25 },
    }));
    assert.equal(saved.status, 200, "geçerli politika kaydedilir");
    const savedBody = (await saved.json()) as DisplayBody;
    assert.equal(savedBody.policy?.defaults.fontScale, 1.25, "politika değeri yazılır");
    assert.equal(savedBody.policy?.updatedByName, "Test admin", "son düzenleyen saklanır");

    const docDisplay = (await (await PREFS_GET(req("http://localhost/api/profile/preferences", doc.cookie))).json()) as DisplayBody;
    assert.equal(docDisplay.display?.values.theme, "slate-light", "kişisel kaydı olmayan kullanıcıya kurum teması");
    assert.equal(docDisplay.display?.values.fontScale, 1.25, "kurum ölçeği uygulanır");
    assert.equal(docDisplay.display?.sources.theme, "kurum", "kaynak kurum");
    assert.equal(docDisplay.displayPolicy?.org, orgA, "yanıt politikayı ve kurumu bildirir");

    const openDisplay = (await (await DISPLAY_GET(req("http://localhost/api/profile/display", doc.cookie))).json()) as DisplayBody;
    assert.equal(openDisplay.values?.theme, "slate-light", "açılış ucu aynı etkin değeri verir");
    assert.equal(openDisplay.policyAvailable, true, "politika deposu okunabiliyor");

    const otherPrefs = (await (await PREFS_GET(req("http://localhost/api/profile/preferences", other.cookie))).json()) as DisplayBody;
    assert.equal(otherPrefs.display?.values.theme, DEFAULT_PREFS.theme, "B kurumu A politikasını görmez");
    assert.equal(otherPrefs.displayPolicy ?? null, null, "B kurumunda politika yok");

    // ── 5) Kişisel kayıt (açıkça yazılan alan) politikayı ezer ────────────
    const personal = await PREFS_PATCH(req("http://localhost/api/profile/preferences", doc.cookie, "PATCH", { theme: "clinic-blue" }));
    assert.equal(personal.status, 200, "kullanıcı kendi temasını kaydeder");
    const afterPersonal = (await (await PREFS_GET(req("http://localhost/api/profile/preferences", doc.cookie))).json()) as DisplayBody;
    assert.equal(afterPersonal.display?.values.theme, "clinic-blue", "kişisel tema geçerli");
    assert.equal(afterPersonal.display?.sources.theme, "hesap", "kaynak hesap");
    assert.equal(afterPersonal.display?.values.fontScale, 1.25, "dokunulmayan alan kurumdan kalır");
    const layoutOnly = await PREFS_PATCH(req("http://localhost/api/profile/preferences", doc.cookie, "PATCH", { layout: "2x2" }));
    assert.equal(layoutOnly.status, 200);
    assert.equal(((await layoutOnly.json()) as DisplayBody).display?.values.fontScale, 1.25, "görünüm dışı kaydın yanıtı etkin görünümü taşır");
    assert.equal((await POLICY_PATCH(req("http://localhost/api/admin/preferences/display", admin.cookie, "PATCH", { defaults: { fontScale: 1.4 } }))).status, 200);
    const changedDefault = (await (await PREFS_GET(req("http://localhost/api/profile/preferences", doc.cookie))).json()) as DisplayBody;
    assert.equal(changedDefault.display?.values.fontScale, 1.4, "görünüm dışı kayıt kurum varsayılanını kişiselleştirmez");
    assert.equal((await POLICY_PATCH(req("http://localhost/api/admin/preferences/display", admin.cookie, "PATCH", { defaults: { fontScale: 1.25 } }))).status, 200);

    // ── 6) Kilit: kişisel kayıt ezemez ve yok sayılan alan raporlanır ─────
    const lock = await POLICY_PATCH(req("http://localhost/api/admin/preferences/display", admin.cookie, "PATCH", { locked: ["theme"] }));
    assert.equal(lock.status, 200, "kilit kaydedilir");
    assert.deepEqual(((await lock.json()) as DisplayBody).policy?.locked, ["theme"], "kilit yanıtta döner");

    const lockedDisplay = (await (await PREFS_GET(req("http://localhost/api/profile/preferences", doc.cookie))).json()) as DisplayBody;
    assert.equal(lockedDisplay.display?.values.theme, "slate-light", "kilitli alan kurum değerinde");
    assert.deepEqual(lockedDisplay.displayLocked, ["theme"], "kilit listesi kullanıcıya bildirilir");
    assert.equal(lockedDisplay.display?.values.fontScale, 1.25, "kilit yalnız tema alanını bağlar");

    const blocked = await PREFS_PATCH(req("http://localhost/api/profile/preferences", doc.cookie, "PATCH", { theme: "high-contrast" }));
    assert.equal(blocked.status, 200, "kilitli alana yazma 200 (sessiz 409 değil)");
    const blockedBody = (await blocked.json()) as DisplayBody;
    assert.deepEqual(blockedBody.displayLockedIgnored, ["theme"], "yok sayılan alan açıkça döner");
    assert.equal(blockedBody.prefs?.theme, "clinic-blue", "kişisel kayıt korunur");
    assert.equal(blockedBody.display?.values.theme, "slate-light", "etkin görünüm kurum değerindedir");
    const reopen = (await (await PREFS_GET(req("http://localhost/api/profile/preferences", doc.cookie))).json()) as DisplayBody;
    assert.equal(reopen.display?.values.theme, "slate-light", "kilitli değer kalıcı olarak korunur");

    const displayAudits = await db.select({ details: auditLogs.details }).from(auditLogs)
      .where(and(eq(auditLogs.userId, docId), eq(auditLogs.action, "profile.display")));
    const lastAudit = JSON.parse(String(displayAudits.at(-1)?.details ?? "{}")) as { lockedIgnored?: string[] };
    assert.deepEqual(lastAudit.lockedIgnored, ["theme"], "denetim yok sayılan alanı taşır");

    // ── 7) Kilit kaldırılınca kişisel kayıt yeniden geçerli ───────────────
    assert.equal((await POLICY_PATCH(req("http://localhost/api/admin/preferences/display", admin.cookie, "PATCH", { locked: [] }))).status, 200, "kilit kaldırılır");
    const restored = (await (await PREFS_GET(req("http://localhost/api/profile/preferences", doc.cookie))).json()) as DisplayBody;
    assert.equal(restored.display?.values.theme, "clinic-blue", "yeni yazma olmadan önceki kişisel tema geri gelir");
    assert.equal(restored.display?.values.fontScale, 1.25, "dokunulmayan kurum varsayılanı korunur");
    const unlocked = await PREFS_PATCH(req("http://localhost/api/profile/preferences", doc.cookie, "PATCH", { theme: "clinic-blue" }));
    assert.equal(unlocked.status, 200, "kilit yokken kişisel tema yazılır");
    assert.equal(((await unlocked.json()) as DisplayBody).displayLockedIgnored, undefined, "yok sayılan alan yok");
    const unlockedGet = (await (await PREFS_GET(req("http://localhost/api/profile/preferences", doc.cookie))).json()) as DisplayBody;
    assert.equal(unlockedGet.display?.values.theme, "clinic-blue", "kişisel tema yeniden geçerli");

    // ── 8) Silme: politika gider, kişisel kalır ──────────────────────────
    assert.equal((await POLICY_DELETE(req("http://localhost/api/admin/preferences/display", admin.cookie, "DELETE"))).status, 200, "politika silinir");
    const afterDelete = (await (await PREFS_GET(req("http://localhost/api/profile/preferences", doc.cookie))).json()) as DisplayBody;
    assert.equal(afterDelete.displayPolicy ?? null, null, "politika yok");
    assert.equal(afterDelete.display?.values.theme, "clinic-blue", "kişisel kayıt korunur");
    assert.equal(afterDelete.display?.values.fontScale, DEFAULT_PREFS.fontScale, "kurum varsayılanı kalkınca yerleşik değer");
    const rows = await db.select().from(orgPreferencePolicies).where(eq(orgPreferencePolicies.org, orgA));
    assert.equal(rows.length, 0, "politika satırı silinir");

    // ── 9) Denetim ───────────────────────────────────────────────────────
    const actions = (await db.select({ action: auditLogs.action }).from(auditLogs).where(eq(auditLogs.userId, adminId))).map((x) => x.action);
    assert.ok(actions.includes("admin.display_policy"), "politika kaydı denetimde");
    assert.ok(actions.includes("admin.display_policy.reset"), "politika silme denetimde");

    console.log("display-policy entegrasyonu: PASS (yetki, org kapsamı, 400'ler, varsayılan uygulama, kişisel öncelik, kilit + raporlama, açılış ucu, silme, denetim)");
  } finally {
    await db.delete(orgPreferencePolicies).where(inArray(orgPreferencePolicies.org, [orgA, orgB])).catch(() => {});
    if (userIds.length) {
      await db.delete(userPreferences).where(inArray(userPreferences.userId, userIds)).catch(() => {});
      await db.delete(userMemberships).where(inArray(userMemberships.userId, userIds)).catch(() => {});
      await db.delete(userSessions).where(inArray(userSessions.userId, userIds)).catch(() => {});
      await db.delete(users).where(inArray(users.id, userIds)).catch(() => {});
    }
  }
}

main()
  .then(() => process.exit(0))
  .catch((e) => { console.error(e); process.exit(1); });
