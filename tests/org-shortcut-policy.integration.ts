/**
 * Kurum kısayol politikası (f-prefs) — **GERÇEK** PostgreSQL + gerçek rotalar.
 *
 *   DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:55432/app_db \
 *   ORG_POLICY_INTEGRATION=1 npx tsx tests/org-shortcut-policy.integration.ts
 *
 * Doğrulananlar: yetki (yalnız yönetici), org kapsamı (A ≠ B), çakışmanın
 * yazılmaması, kişisel kaydın politikayı ezmesi, politika silinince geri dönüş
 * ve denetim kaydı.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { and, eq, inArray } from "drizzle-orm";
import { NextRequest } from "next/server";

async function main() {
  if (process.env.ORG_POLICY_INTEGRATION !== "1" || !process.env.DATABASE_URL) {
    console.log("ATLANDI org-policy entegrasyonu: ORG_POLICY_INTEGRATION=1 ve DATABASE_URL gerekli");
    return;
  }
  process.env.AUTH_MODE = "hesap";
  process.env.SESSION_SECRET ??= "ci-only-signing-secret-not-for-production";

  const { db, pool } = await import("../src/db");
  const { users, userMemberships, userSessions, userPreferences, orgPreferencePolicies, auditLogs } = await import("../src/db/schema");
  const { issueSessionCookie, SESSION_COOKIE } = await import("../src/lib/server/session");
  const { createSession } = await import("../src/lib/server/sessionStore");
  const { setActiveOrg } = await import("../src/lib/server/membershipRepo");
  const { ensureOrgPolicyTable } = await import("../src/lib/server/orgPolicyRepo");
  const { GET: POLICY_GET, PATCH: POLICY_PATCH, DELETE: POLICY_DELETE } = await import("../src/app/api/admin/preferences/shortcuts/route");
  const { GET: PREFS_GET, PATCH: PREFS_PATCH } = await import("../src/app/api/profile/preferences/route");
  const { DEFAULT_SHORTCUTS } = await import("../src/lib/shortcuts");

  const tag = randomUUID().slice(0, 8);
  const orgA = `POL-A-${tag}`;
  const orgB = `POL-B-${tag}`;
  const userIds: number[] = [];
  const madeSessions: string[] = [];

  const mkUser = async (role: "yonetici" | "radyolog", label: string) => {
    const [u] = await db.insert(users).values({
      username: `pol-${label}-${tag}`, passwordHash: "-", fullName: `Test ${label}`, role,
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

  try {
    await ensureOrgPolicyTable();
    const adminId = await mkUser("yonetici", "admin");
    const docId = await mkUser("radyolog", "doc");
    const doc2Id = await mkUser("radyolog", "doc2");
    const admin = await mkSession(adminId, orgA, "yonetici");
    const doc = await mkSession(docId, orgA);
    const doc2 = await mkSession(doc2Id, orgA);
    const other = await mkSession(docId, orgB); // aynı hekim, B kurumu

    // ── 1) Yetki ──────────────────────────────────────────────────────────
    assert.equal((await POLICY_GET(req("http://localhost/api/admin/preferences/shortcuts", ""))).status, 401, "oturumsuz 401");
    assert.equal((await POLICY_GET(req("http://localhost/api/admin/preferences/shortcuts", doc.cookie))).status, 403, "hekime politika yazma/okuma kapalı");

    // ── 2) Başlangıç: politika yok ────────────────────────────────────────
    const initial = await POLICY_GET(req("http://localhost/api/admin/preferences/shortcuts", admin.cookie));
    assert.equal(initial.status, 200, "yönetici politikayı okur");
    const initialBody = (await initial.json()) as { org: string; policy: unknown; orgLabel: string };
    assert.equal(initialBody.org, orgA, "politika etkin kuruma bağlanır");
    assert.equal(initialBody.policy, null, "başlangıçta politika yok");
    assert.match(initialBody.orgLabel, /Kurum:/, "kurum etiketi yazılır");

    const prefsBefore = (await (await PREFS_GET(req("http://localhost/api/profile/preferences", doc.cookie))).json()) as {
      shortcuts: Record<string, string[]>; shortcutsSource: string; shortcutsPolicy: unknown;
    };
    assert.equal(prefsBefore.shortcutsSource, "varsayilan", "politika yokken yerleşik varsayılan");
    assert.deepEqual(prefsBefore.shortcuts, DEFAULT_SHORTCUTS, "varsayılan harita aynen döner");
    assert.equal(prefsBefore.shortcutsPolicy, null, "politika alanı boş");

    // ── 3) Geçersiz ve çakışan yama yazılmaz ──────────────────────────────
    const invalid = await POLICY_PATCH(req("http://localhost/api/admin/preferences/shortcuts", admin.cookie, "PATCH", { shortcuts: { rotate: "r" } }));
    assert.equal(invalid.status, 400, "geçersiz yama 400");
    const conflict = await POLICY_PATCH(req("http://localhost/api/admin/preferences/shortcuts", admin.cookie, "PATCH", { shortcuts: { rotate: ["t"], flipH: ["t"] } }));
    assert.equal(conflict.status, 409, "çakışan politika 409");
    const conflictBody = (await conflict.json()) as { conflicts?: unknown[] };
    assert.ok((conflictBody.conflicts ?? []).length > 0, "çakışma ayrıntısı döner");
    const none = await db.select().from(orgPreferencePolicies).where(eq(orgPreferencePolicies.org, orgA));
    assert.equal(none.length, 0, "reddedilen politika satırı yazılmaz");

    // ── 4) Geçerli politika + kullanıcıya etkisi ──────────────────────────
    const saved = await POLICY_PATCH(req("http://localhost/api/admin/preferences/shortcuts", admin.cookie, "PATCH", { shortcuts: { rotate: ["z"], flipH: [] } }));
    assert.equal(saved.status, 200, "geçerli politika kaydedilir");
    const savedBody = (await saved.json()) as { org: string; policy: { shortcuts: Record<string, string[]>; updatedByName: string } };
    assert.equal(savedBody.policy.shortcuts.rotate.join(","), "z", "politika değeri yazılır");
    assert.deepEqual(savedBody.policy.shortcuts.flipH, [], "boş liste «kısayol yok» olarak saklanır");
    assert.equal(savedBody.policy.updatedByName, "Test admin", "son düzenleyen saklanır");

    const policyPrefs = (await (await PREFS_GET(req("http://localhost/api/profile/preferences", doc.cookie))).json()) as {
      shortcuts: Record<string, string[]>; shortcutsSource: string; shortcutsPolicy: { org: string } | null;
    };
    assert.equal(policyPrefs.shortcutsSource, "kurum", "kişisel kayıt yoksa kurum politikası");
    assert.deepEqual(policyPrefs.shortcuts.rotate, ["z"], "politika değeri kullanıcıya uygulanır");
    assert.deepEqual(policyPrefs.shortcuts.flipH, [], "«kısayol yok» kararı da uygulanır");
    assert.equal(policyPrefs.shortcutsPolicy?.org, orgA, "yanıt politikayı ve kurumu bildirir");

    // Başka kurumda aynı hekim politikayı görmaz.
    const otherPrefs = (await (await PREFS_GET(req("http://localhost/api/profile/preferences", other.cookie))).json()) as {
      shortcutsSource: string; shortcuts: Record<string, string[]>;
    };
    assert.equal(otherPrefs.shortcutsSource, "varsayilan", "B kurumu A politikasını görmez");
    assert.deepEqual(otherPrefs.shortcuts.rotate, DEFAULT_SHORTCUTS.rotate, "B kurumunda yerleşik değer");

    // ── 5) Kişisel kayıt politikayı ezer ──────────────────────────────────
    const personal = await PREFS_PATCH(req("http://localhost/api/profile/preferences", doc.cookie, "PATCH", { shortcuts: { rotate: ["y"] } }));
    assert.equal(personal.status, 200, "kullanıcı kendi kısayolunu kaydeder");
    const personalBody = (await personal.json()) as { shortcutsSource?: string; shortcuts: Record<string, string[]> };
    assert.equal(personalBody.shortcutsSource, "hesap", "kayıt yanıtı kaynağı hesap");
    assert.deepEqual(personalBody.shortcuts.rotate, ["y"], "kişisel değer yazılır");
    const afterPersonal = (await (await PREFS_GET(req("http://localhost/api/profile/preferences", doc.cookie))).json()) as {
      shortcutsSource: string; shortcuts: Record<string, string[]>;
    };
    assert.equal(afterPersonal.shortcutsSource, "hesap", "kişisel kayıt politikayı ezer");
    assert.deepEqual(afterPersonal.shortcuts.rotate, ["y"], "kişisel değer geçerli");

    // ── 6) Politika silme: kişisel kalır, diğerleri varsayılana döner ─────
    const del = await POLICY_DELETE(req("http://localhost/api/admin/preferences/shortcuts", admin.cookie, "DELETE"));
    assert.equal(del.status, 200, "politika silinir");
    const docStill = (await (await PREFS_GET(req("http://localhost/api/profile/preferences", doc.cookie))).json()) as { shortcutsSource: string; shortcuts: Record<string, string[]> };
    assert.equal(docStill.shortcutsSource, "hesap", "kişisel kayıt politika silinince korunur");
    assert.deepEqual(docStill.shortcuts.rotate, ["y"], "kişisel değer korunur");
    const doc2After = (await (await PREFS_GET(req("http://localhost/api/profile/preferences", doc2.cookie))).json()) as { shortcutsSource: string; shortcuts: Record<string, string[]> };
    assert.equal(doc2After.shortcutsSource, "varsayilan", "kişisel kaydı olmayan varsayılana döner");
    assert.deepEqual(doc2After.shortcuts.rotate, DEFAULT_SHORTCUTS.rotate, "yerleşik değer geri gelir");
    const rows = await db.select().from(orgPreferencePolicies).where(eq(orgPreferencePolicies.org, orgA));
    assert.equal(rows.length, 0, "politika satırı silinir");

    // ── 7) Denetim ────────────────────────────────────────────────────────
    const audits = await db.select({ action: auditLogs.action }).from(auditLogs).where(eq(auditLogs.userId, adminId));
    const actions = audits.map((x) => x.action);
    assert.ok(actions.includes("admin.shortcut_policy"), "politika kaydı denetimde");
    assert.ok(actions.includes("admin.shortcut_policy.reset"), "politika silme denetimde");

    console.log("org-shortcut-policy entegrasyonu: PASS (yetki, org kapsamı, 400/409, kişisel öncelik, silme, denetim)");
  } finally {
    await db.delete(orgPreferencePolicies).where(inArray(orgPreferencePolicies.org, [orgA, orgB])).catch(() => {});
    if (userIds.length) {
      await db.delete(userPreferences).where(inArray(userPreferences.userId, userIds)).catch(() => {});
      await db.delete(userMemberships).where(inArray(userMemberships.userId, userIds)).catch(() => {});
      await db.delete(userSessions).where(inArray(userSessions.userId, userIds)).catch(() => {});
      await db.delete(users).where(inArray(users.id, userIds)).catch(() => {});
    }
    await pool.end().catch(() => {});
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
