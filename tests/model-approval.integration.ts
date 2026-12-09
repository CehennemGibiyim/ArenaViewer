/**
 * a-modelops — **dört göz** onayının gerçek PostgreSQL + gerçek rotalarla testi.
 *
 *   DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:55432/app_db \
 *   MODEL_APPROVAL_INTEGRATION=1 npx tsx tests/model-approval.integration.ts
 *
 * Doğrulananlar: doğrudan kayıt çağrısı aşama/trafik değişikliğini **uygulamaz**
 * (onay talebi açar), talep sahibi kendi talebini onaylayamaz (403), ikinci
 * yönetici onayı kayıt defterini günceller ve denetim yazar, değişen kayıt
 * defterine onay **uygulanmaz** (409), ret kaydı değiştirmez, süresi dolmuş
 * talep karara kapalı, aynı değişiklik iki kez açılmaz ve `serbest` politika
 * eski davranışı verir.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { and, eq, inArray, like } from "drizzle-orm";
import { NextRequest } from "next/server";

async function main() {
  if (process.env.MODEL_APPROVAL_INTEGRATION !== "1" || !process.env.DATABASE_URL) {
    console.log("ATLANDI model onay entegrasyonu: MODEL_APPROVAL_INTEGRATION=1 ve DATABASE_URL gerekli");
    return;
  }
  process.env.AUTH_MODE = "hesap";
  process.env.TENANT_ISOLATION = "org";
  process.env.SESSION_SECRET ??= "ci-only-signing-secret-not-for-production";
  delete process.env.MODEL_CHANGE_APPROVAL;
  delete process.env.MODEL_CHANGE_TTL_HOURS;

  const { db, pool } = await import("../src/db");
  const { users, userMemberships, userSessions, aiModelRegistry, modelChangeRequests, auditLogs } = await import("../src/db/schema");
  const { issueSessionCookie, SESSION_COOKIE } = await import("../src/lib/server/session");
  const { createSession } = await import("../src/lib/server/sessionStore");
  const { setActiveOrg } = await import("../src/lib/server/membershipRepo");
  const { ensureModelChangeTable } = await import("../src/lib/server/modelApprovalRepo");
  const { GET: REQS, POST: NEW_REQ } = await import("../src/app/api/ai/registry/requests/route");
  const { POST: DECIDE } = await import("../src/app/api/ai/registry/requests/[id]/route");
  const { POST: REGISTRY } = await import("../src/app/api/ai/registry/route");

  const tag = randomUUID().slice(0, 8);
  const org = `MAP-${tag}`;
  const model = `map-model-${tag}`;
  const model2 = `map-model2-${tag}`;
  const userIds: number[] = [];
  const sessionIds: string[] = [];

  const mkUser = async (role: "yonetici" | "radyolog", label: string) => {
    const [u] = await db.insert(users).values({
      username: `map-${label}-${tag}`, passwordHash: "-", fullName: `Test ${label}`, role,
    }).returning({ id: users.id });
    userIds.push(u!.id);
    return u!.id;
  };
  const mkSession = async (uid: number, role: "yonetici" | "radyolog") => {
    const s = await createSession({ userId: uid, ttlMs: 3_600_000 });
    assert.ok(s, "oturum kaydı oluşmalı");
    sessionIds.push(s!.id);
    await db.insert(userMemberships).values({ userId: uid, org, role }).onConflictDoNothing();
    assert.equal(await setActiveOrg(s!.id, org), true, "etkin kurum yazılır");
    return `${SESSION_COOKIE}=${issueSessionCookie(uid, s!.id)}`;
  };
  const req = (url: string, cookie: string, method = "GET", body?: unknown) =>
    new NextRequest(url, {
      method,
      headers: { "Content-Type": "application/json", ...(cookie ? { cookie } : {}) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });

  type ReqBody = { error?: string; code?: string; request?: { id: number; status: string; expiresAt: string }; duplicate?: boolean };
  type DecideBody = { ok?: boolean; applied?: boolean; error?: string; request?: { status: string }; warning?: string };
  type RegistryBody = { ok?: boolean; entries?: { name: string; version: string; stage: string; trafficPercent: number }[]; error?: string };

  try {
    await ensureModelChangeTable();
    const first = await mkUser("yonetici", "birinci");
    const second = await mkUser("yonetici", "ikinci");
    const doc = await mkUser("radyolog", "radyolog");
    const firstCookie = await mkSession(first, "yonetici");
    const secondCookie = await mkSession(second, "yonetici");
    const docCookie = await mkSession(doc, "radyolog");

    await db.insert(aiModelRegistry).values([
      { name: model, version: "1", modality: "DX", task: "cxr-classification", stage: "aday", trafficPercent: 0, updatedBy: first },
      { name: model2, version: "1", modality: "DX", task: "cxr-classification", stage: "aktif", trafficPercent: 100, updatedBy: first },
    ]);

    const stageOf = async (name: string) => {
      const [r] = await db.select().from(aiModelRegistry).where(and(eq(aiModelRegistry.name, name), eq(aiModelRegistry.version, "1"))).limit(1);
      return { stage: r?.stage, traffic: r?.trafficPercent };
    };

    // 1) Yetki: radyolog talep listesini göremez.
    const docList = await REQS(req("http://localhost/api/ai/registry/requests", docCookie));
    assert.equal(docList.status, 403, "radyolog onay kuyruğunu göremez");

    // 2) Doğrudan kayıt: aşama/trafik değişikliği uygulanmaz, talep açılır.
    const direct = await REGISTRY(req("http://localhost/api/ai/registry", firstCookie, "POST", {
      name: model, version: "1", task: "cxr-classification", stage: "aktif", trafficPercent: 30,
      reason: "Gölge modda 300 vakada onay oranı korundu; %30 kanarya isteniyor.",
    }));
    const directBody = await direct.json() as ReqBody;
    assert.equal(direct.status, 409, "doğrudan değişiklik 409 ile talebe döner");
    assert.equal(directBody.code, "onay-gerekli");
    assert.ok(directBody.request?.id, "talep kimliği döner");
    assert.deepEqual(await stageOf(model), { stage: "aday", traffic: 0 }, "kayıt defteri DEĞİŞMEDİ");

    const requestId = directBody.request!.id;

    // 3) Talep sahibi kendi talebini onaylayamaz.
    const self = await DECIDE(req(`http://localhost/api/ai/registry/requests/${requestId}`, firstCookie, "POST", { decision: "onay" }), { params: Promise.resolve({ id: String(requestId) }) });
    assert.equal(self.status, 403, "kendi talebini onaylamak yasak");
    assert.deepEqual(await stageOf(model), { stage: "aday", traffic: 0 }, "yasak onay kaydı değiştirmez");

    // 4) Aynı değişiklik ikinci kez talep edilmez (yinelenen).
    const again = await NEW_REQ(req("http://localhost/api/ai/registry/requests", secondCookie, "POST", {
      name: model, version: "1", toStage: "aktif", toTraffic: 30,
      reason: "Aynı değişiklik için ikinci talep açılmamalı (yinelenen denetimi).",
    }));
    const againBody = await again.json() as ReqBody;
    assert.equal(again.status, 200);
    assert.equal(againBody.duplicate, true);
    assert.equal(againBody.request?.id, requestId, "aynı talep döner");

    // 5) İkinci yönetici onaylar → uygulanır + denetim.
    const approve = await DECIDE(req(`http://localhost/api/ai/registry/requests/${requestId}`, secondCookie, "POST", { decision: "onay", note: "kanarya planı uygun" }), { params: Promise.resolve({ id: String(requestId) }) });
    const approveBody = await approve.json() as DecideBody;
    assert.equal(approve.status, 200);
    assert.equal(approveBody.applied, true, "onay kaydı uygular");
    assert.deepEqual(await stageOf(model), { stage: "aktif", traffic: 30 }, "kayıt defteri onayla güncellenir");

    const [savedReq] = await db.select().from(modelChangeRequests).where(eq(modelChangeRequests.id, requestId)).limit(1);
    assert.equal(savedReq?.status, "uygulandi", "talep uygulandı olarak işaretlenir");
    assert.equal(savedReq?.approvals.length, 1, "onay imzası kaydedilir");
    assert.equal(savedReq?.approvals[0]?.byId, second, "onaylayan ikinci yönetici");

    const audits = await db.select().from(auditLogs).where(and(eq(auditLogs.entityType, "ai_model"), like(auditLogs.entityId, `${model}%`)));
    const actions = audits.map((a) => a.action);
    assert.ok(actions.includes("model.change_request"), "talep denetime yazılır");
    assert.ok(actions.includes("model.change_approve"), "onay denetime yazılır");
    assert.ok(actions.includes("model.activate"), "uygulama denetime yazılır");
    assert.ok(audits.some((a) => (a.details ?? "").includes(`"requestId":${requestId}`)), "denetim talebi kimliğiyle bağlanır");

    // 6) Ret: kayıt değişmez.
    const rejReq = await NEW_REQ(req("http://localhost/api/ai/registry/requests", firstCookie, "POST", {
      name: model2, version: "1", toStage: "emekli", toTraffic: 100,
      reason: "Sürüm emekliye ayrılsın; ret senaryosu için talep.",
    }));
    const rejBody = await rejReq.json() as ReqBody;
    assert.equal(rejReq.status, 201);
    const rejId = rejBody.request!.id;
    const reject = await DECIDE(req(`http://localhost/api/ai/registry/requests/${rejId}`, secondCookie, "POST", { decision: "ret", note: "önce yeni sürüm doğrulanmalı" }), { params: Promise.resolve({ id: String(rejId) }) });
    assert.equal(reject.status, 200, "ret kaydedilir");
    assert.deepEqual(await stageOf(model2), { stage: "aktif", traffic: 100 }, "ret kaydı değiştirmez");

    // 7) Süresi dolmuş talep karara kapalı.
    const [expired] = await db.insert(modelChangeRequests).values({
      org, name: model, version: "1", task: "cxr-classification",
      fromStage: "aktif", toStage: "emekli", fromTraffic: 30, toTraffic: 30,
      reason: "Süresi geçmiş talep: karar verilememeli.", status: "bekliyor",
      requestedBy: first, requestedByName: "Test birinci",
      approvals: [], createdAt: new Date(Date.now() - 96 * 3_600_000), expiresAt: new Date(Date.now() - 24 * 3_600_000),
    }).returning();
    const late = await DECIDE(req(`http://localhost/api/ai/registry/requests/${expired!.id}`, secondCookie, "POST", { decision: "onay" }), { params: Promise.resolve({ id: String(expired!.id) }) });
    assert.equal(late.status, 409, "süresi dolmuş talep 409");
    assert.deepEqual(await stageOf(model), { stage: "aktif", traffic: 30 }, "süre sonu kaydı değiştirmez");

    // 8) Stale: talep açıldıktan sonra kayıt defteri değişirse onay uygulanmaz.
    const staleReq = await NEW_REQ(req("http://localhost/api/ai/registry/requests", firstCookie, "POST", {
      name: model2, version: "1", toStage: "aday", toTraffic: 40,
      reason: "Stale senaryo: talep açıldıktan sonra kayıt defteri değişecek.",
    }));
    const staleId = ((await staleReq.json()) as ReqBody).request!.id;
    await db.update(aiModelRegistry).set({ stage: "emekli", trafficPercent: 0 }).where(eq(aiModelRegistry.name, model2));
    const stale = await DECIDE(req(`http://localhost/api/ai/registry/requests/${staleId}`, secondCookie, "POST", { decision: "onay" }), { params: Promise.resolve({ id: String(staleId) }) });
    const staleBody = await stale.json() as DecideBody;
    assert.equal(stale.status, 409, "değişmiş kayıt defterine onay uygulanmaz");
    assert.equal(staleBody.applied, false);
    assert.deepEqual(await stageOf(model2), { stage: "emekli", traffic: 0 }, "stale onay kaydı ezmez");

    // 9) Politika serbest: doğrudan değişiklik uygulanır (kurum bilinçli kapatırsa).
    process.env.MODEL_CHANGE_APPROVAL = "serbest";
    const free = await REGISTRY(req("http://localhost/api/ai/registry", firstCookie, "POST", {
      name: model, version: "1", task: "cxr-classification", stage: "aktif", trafficPercent: 50,
      reason: "Politika serbest: doğrudan trafik artışı.",
    }));
    const freeBody = await free.json() as RegistryBody;
    assert.equal(free.status, 200, "serbest politikada doğrudan kayıt");
    assert.ok(freeBody.ok);
    assert.deepEqual(await stageOf(model), { stage: "aktif", traffic: 50 }, "serbest politikada uygulanır");
    delete process.env.MODEL_CHANGE_APPROVAL;

    // 10) Kurum kapsamı: farklı kurumdaki yönetici talepleri görmez.
    const otherOrg = `MAP-OTHER-${tag}`;
    const [ou] = await db.insert(users).values({ username: `map-other-${tag}`, passwordHash: "-", fullName: "Diğer Kurum", role: "yonetici" }).returning({ id: users.id });
    userIds.push(ou!.id);
    const os = await createSession({ userId: ou!.id, ttlMs: 3_600_000 });
    sessionIds.push(os!.id);
    await db.insert(userMemberships).values({ userId: ou!.id, org: otherOrg, role: "yonetici" }).onConflictDoNothing();
    await setActiveOrg(os!.id, otherOrg);
    const otherCookie = `${SESSION_COOKIE}=${issueSessionCookie(ou!.id, os!.id)}`;
    const otherList = await (await REQS(req("http://localhost/api/ai/registry/requests", otherCookie))).json() as { requests: { id: number }[] };
    assert.equal(otherList.requests.length, 0, "başka kurumun talepleri görünmez");
    const crossDecide = await DECIDE(req(`http://localhost/api/ai/registry/requests/${rejId}`, otherCookie, "POST", { decision: "onay" }), { params: Promise.resolve({ id: String(rejId) }) });
    assert.equal(crossDecide.status, 404, "başka kurumun talebine karar verilemez");

    console.log("model-approval entegrasyonu: PASS (dört göz, stale, süre, yinelenen, kurum kapsamı)");
  } finally {
    if (userIds.length) {
      await db.delete(modelChangeRequests).where(eq(modelChangeRequests.org, org));
      await db.delete(aiModelRegistry).where(inArray(aiModelRegistry.name, [model, model2]));
      // Denetim tablosu append-only (trigger): test kayıtları SİLİNMEZ — bu,
      // üretimdeki değiştirilemezlik kuralının kendisidir.
      await db.delete(userMemberships).where(inArray(userMemberships.userId, userIds));
      await db.delete(userSessions).where(inArray(userSessions.userId, userIds));
      await db.delete(users).where(inArray(users.id, userIds));
    }
    await pool.end();
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
