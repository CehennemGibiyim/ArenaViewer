/**
 * Triyaj eşikleri (kurum politikası) — GERÇEK PostgreSQL + gerçek rotalar.
 *
 *   DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:55432/app_db \
 *   TRIAGE_POLICY_INTEGRATION=1 npm run test:triage-policy-integration
 *
 * Kanıtlanan: kimlik/rol (401, teknisyen yazamaz 403 ama okuyabilir), 400
 * doğrulama (kritik ≤ yüksek, aralık dışı, ayrım), kaydet/oku, kuyruk yanıtının
 * **aynı** politikayı taşıması, kurum ayrımı ve bozuk kaydın «kurum politikası»
 * sayılmaması (varsayılana düşer + neden bildirilir).
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { NextRequest } from "next/server";

async function main() {
  if (process.env.TRIAGE_POLICY_INTEGRATION !== "1" || !process.env.DATABASE_URL) {
    console.log(
      "ATLANDI: triyaj politikası entegrasyon testi ayrılmış bir veritabanı ister.\n" +
        "  DATABASE_URL=postgresql://… TRIAGE_POLICY_INTEGRATION=1 npm run test:triage-policy-integration"
    );
    return;
  }
  process.env.SESSION_SECRET = process.env.SESSION_SECRET || "ci-only-triage-policy-secret-0123456789";
  process.env.AUTH_MODE = "hesap";
  delete process.env.ACCESS_TOKEN;

  const { db, pool } = await import("../src/db/index");
  const { eq, inArray } = await import("drizzle-orm");
  const { users, appSettings, userMemberships } = await import("../src/db/schema");
  const { createSession } = await import("../src/lib/server/sessionStore");
  const { issueSessionCookie, SESSION_COOKIE } = await import("../src/lib/server/session");
  const { setActiveOrg } = await import("../src/lib/server/membershipRepo");
  const { setSetting } = await import("../src/lib/server/settings");
  const { triagePolicyKey } = await import("../src/lib/triagePolicy");
  const policyRoute = await import("../src/app/api/ai/triage-policy/route");
  const queueRoute = await import("../src/app/api/triage-queue/route");

  const tag = randomUUID().slice(0, 8);
  const orgA = `tpa-${tag}`;
  const orgB = `tpb-${tag}`;
  const created: number[] = [];
  const keys: string[] = [];

  const mkUser = async (username: string, role: string) => {
    const ins = await db.insert(users).values({ username, passwordHash: "-", fullName: username, role, active: true }).returning({ id: users.id });
    created.push(ins[0].id);
    return ins[0].id;
  };
  const cookieFor = async (uid: number, org: string, role: string) => {
    await db.insert(userMemberships).values({ userId: uid, org, role, source: "yerel" });
    const rec = await createSession({ userId: uid, ttlMs: 60 * 60_000, ip: "127.0.0.1", userAgent: "test" });
    assert.ok(rec, "oturum açıldı");
    assert.ok(await setActiveOrg(rec.id, org), "etkin kurum yazıldı");
    const cookie = issueSessionCookie(uid, rec.id, 60 * 60_000);
    assert.ok(cookie);
    return `${SESSION_COOKIE}=${cookie}`;
  };

  const url = "http://localhost/api/ai/triage-policy";
  const get = (h: Record<string, string>) => policyRoute.GET(new NextRequest(url, { headers: h }));
  const put = (body: unknown, h: Record<string, string>) =>
    policyRoute.PUT(new NextRequest(url, { method: "PUT", headers: { ...h, "content-type": "application/json" }, body: JSON.stringify(body) }));

  try {
    const rad = await mkUser(`tp-rad-${tag}`, "radyolog");
    const tek = await mkUser(`tp-tek-${tag}`, "teknisyen");
    const cRad = { cookie: await cookieFor(rad, orgA, "radyolog") };
    const cTek = { cookie: await cookieFor(tek, orgA, "teknisyen") };
    keys.push(triagePolicyKey(orgA), triagePolicyKey(orgB));

    // 1) Kimlik ve rol
    assert.equal((await get({})).status, 401, "oturumsuz 401");
    const dflt = await get(cRad);
    assert.equal(dflt.status, 200);
    const dfltBody = (await dflt.json()) as { policy: { kritik: number; yuksek: number }; source: string; canEdit: boolean; note: string };
    assert.equal(dfltBody.source, "varsayilan", "kayıt yokken varsayılan");
    assert.equal(dfltBody.policy.kritik, 0.8, "varsayılan kritik 0,8");
    assert.equal(dfltBody.canEdit, true, "radyolog düzenleyebilir");
    assert.ok(dfltBody.note.includes("varsayılan"), "not kaynağı yazar");
    const tekGet = (await (await get(cTek)).json()) as { canEdit: boolean };
    assert.equal(tekGet.canEdit, false, "teknisyen okuyabilir ama düzenleyemez");
    assert.equal((await put({ kritik: 0.9, yuksek: 0.7 }, cTek)).status, 403, "teknisyen yazamaz");

    // 2) Doğrulama
    assert.equal((await put({ kritik: 0.6, yuksek: 0.8 }, cRad)).status, 400, "kritik ≤ yüksek 400");
    assert.equal((await put({ kritik: 0, yuksek: 0.6 }, cRad)).status, 400, "aralık dışı 400");
    assert.equal((await put({ kritik: 1.5, yuksek: 0.6 }, cRad)).status, 400, "1 üstü 400");
    assert.equal((await put({ kritik: 0.62, yuksek: 0.6 }, cRad)).status, 400, "ayrım yetersiz 400");
    assert.equal((await put({ kritik: 0.9 }, cRad)).status, 400, "eksik alan 400");

    // 3) Kaydet/oku
    const saved = await put({ kritik: 0.9, yuksek: 0.65 }, cRad);
    assert.equal(saved.status, 200, "politika kaydedildi");
    const savedBody = (await saved.json()) as { policy: { kritik: number; yuksek: number }; source: string };
    assert.equal(savedBody.policy.kritik, 0.9);
    assert.equal(savedBody.source, "kurum");
    const reread = (await (await get(cRad)).json()) as { policy: { kritik: number; yuksek: number }; source: string; updatedBy?: string };
    assert.equal(reread.policy.yuksek, 0.65, "kaydedilen eşik okunur");
    assert.equal(reread.source, "kurum", "kurum politikası işaretlenir");
    assert.equal(reread.updatedBy, `tp-rad-${tag}`, "kim yazdı bilgisi taşınır");

    // 4) Kuyruk yanıtı aynı politikayı taşır (istemci sabit eşik kullanmaz)
    const q = await queueRoute.GET(new NextRequest("http://localhost/api/triage-queue", { headers: cRad }));
    assert.equal(q.status, 200);
    const qBody = (await q.json()) as { policy?: { policy: { kritik: number; yuksek: number }; source: string; canEdit: boolean } };
    assert.equal(qBody.policy?.policy.kritik, 0.9, "kuyruk kritik eşiğini taşır");
    assert.equal(qBody.policy?.policy.yuksek, 0.65, "kuyruk yüksek eşiğini taşır");
    assert.equal(qBody.policy?.source, "kurum");
    const qTek = (await (await queueRoute.GET(new NextRequest("http://localhost/api/triage-queue", { headers: cTek }))).json()) as typeof qBody;
    assert.equal(qTek.policy?.canEdit, false, "kuyrukta teknisyene düzenleme kapalı");

    // 5) Kurum ayrımı: B kurumu A'nın eşiğini görmez
    const radB = await mkUser(`tp-radb-${tag}`, "radyolog");
    const cRadB = { cookie: await cookieFor(radB, orgB, "radyolog") };
    const bBody = (await (await get(cRadB)).json()) as { source: string; policy: { kritik: number } };
    assert.equal(bBody.source, "varsayilan", "başka kurumun politikası görünmez");
    assert.equal(bBody.policy.kritik, 0.8, "B kurumu varsayılanda");

    // 6) Bozuk kayıt «kurum politikası» sayılmaz
    await setSetting(triagePolicyKey(orgA), "{bozuk-json");
    const bozuk = (await (await get(cRad)).json()) as { source: string; policy: { kritik: number }; invalid?: string };
    assert.equal(bozuk.source, "varsayilan", "bozuk kayıt varsayılana düşer");
    assert.equal(bozuk.policy.kritik, 0.8);
    assert.ok(!!bozuk.invalid, "bozuk kaydın nedeni bildirilir");
    const bozukQ = (await (await queueRoute.GET(new NextRequest("http://localhost/api/triage-queue", { headers: cRad }))).json()) as { policy?: { invalid?: string } };
    assert.ok(!!bozukQ.policy?.invalid, "kuyruk da nedeni taşır");

    console.log("PASS Triyaj politikası: 401 → 403 → 400 (5 kural) → kaydet/oku → kuyrukla aynı politika → kurum ayrımı → bozuk kayıt dürüstlüğü.");
  } finally {
    await db.delete(userMemberships).where(inArray(userMemberships.org, [orgA, orgB])).catch(() => {});
    if (keys.length) await db.delete(appSettings).where(inArray(appSettings.key, keys)).catch(() => {});
    if (created.length) await db.delete(users).where(inArray(users.id, created)).catch(() => {});
    await pool.end().catch(() => {});
  }
}

void main();
