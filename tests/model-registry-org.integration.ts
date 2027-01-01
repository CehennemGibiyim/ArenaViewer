/**
 * a-modelops — **kurum başına kayıt defteri kopyalarının** gerçek PostgreSQL +
 * gerçek rotalarla testi.
 *
 *   DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:55432/app_db \
 *   MODEL_REGISTRY_ORG_INTEGRATION=1 npx tsx tests/model-registry-org.integration.ts
 *
 * Doğrulananlar: platform kaydı her kurumda görünür; kurum değişikliği platform
 * satırını **değiştirmez** (onayla kopya yazılır), kopya platformu gölgeler
 * (atama yalnız kopyayı görür), yalnız-not düzenlemesi de kopya yazar,
 * geri alma platform çiftinde kurum oturumuyla uygulanmaz, koşu izleri
 * kurum bağlamıyla süzülür.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { and, eq, inArray, like } from "drizzle-orm";
import { NextRequest } from "next/server";

async function main() {
  if (process.env.MODEL_REGISTRY_ORG_INTEGRATION !== "1" || !process.env.DATABASE_URL) {
    console.log("ATLANDI model kayıt defteri kurum kopyaları entegrasyonu: MODEL_REGISTRY_ORG_INTEGRATION=1 ve DATABASE_URL gerekli");
    return;
  }
  process.env.AUTH_MODE = "hesap";
  process.env.TENANT_ISOLATION = "org";
  process.env.SESSION_SECRET ??= "ci-only-signing-secret-not-for-production";
  delete process.env.MODEL_CHANGE_APPROVAL;
  delete process.env.MODEL_CHANGE_TTL_HOURS;

  const { db, pool } = await import("../src/db");
  const { users, userMemberships, userSessions, aiModelRegistry, aiModelRuns, modelChangeRequests, studies, reports } = await import("../src/db/schema");
  const { issueSessionCookie, SESSION_COOKIE } = await import("../src/lib/server/session");
  const { createSession } = await import("../src/lib/server/sessionStore");
  const { setActiveOrg } = await import("../src/lib/server/membershipRepo");
  const { ensureModelRegistryOrg } = await import("../src/lib/server/modelRegistryRepo");
  const { recordModelRun } = await import("../src/lib/server/modelServingRepo");
  const { GET: REGISTRY_GET, POST: REGISTRY_POST } = await import("../src/app/api/ai/registry/route");
  const { POST: DECIDE } = await import("../src/app/api/ai/registry/requests/[id]/route");
  const { POST: ROLLBACK } = await import("../src/app/api/ai/registry/rollback/route");

  const tag = randomUUID().slice(0, 8);
  const orgA = `ORG-A-${tag}`;
  const orgB = `ORG-B-${tag}`;
  const QR = "QF-2026-014 Rev C";
  const mOrg = `org-model-${tag}`;
  const mFork = `fork-model-${tag}`;
  const mRb1 = `rb1-${tag}`;
  const mRb2 = `rb2-${tag}`;
  const userIds: number[] = [];
  const sessionIds: string[] = [];
  const studyIds: number[] = [];

  const mkUser = async (label: string) => {
    const [u] = await db.insert(users).values({
      username: `mro-${label}-${tag}`, passwordHash: "-", fullName: `Test ${label}`, role: "yonetici",
    }).returning({ id: users.id });
    userIds.push(u!.id);
    return u!.id;
  };
  const mkSession = async (uid: number, org: string) => {
    const s = await createSession({ userId: uid, ttlMs: 3_600_000 });
    assert.ok(s, "oturum oluşmalı");
    sessionIds.push(s!.id);
    await db.insert(userMemberships).values({ userId: uid, org, role: "yonetici" }).onConflictDoNothing();
    assert.equal(await setActiveOrg(s!.id, org), true, "etkin kurum yazılır");
    return `${SESSION_COOKIE}=${issueSessionCookie(uid, s!.id)}`;
  };
  const req = (url: string, cookie: string, method = "GET", body?: unknown) =>
    new NextRequest(url, { method, headers: { "Content-Type": "application/json", ...(cookie ? { cookie } : {}) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });

  const rowsOf = async (name: string, version = "1") =>
    db.select().from(aiModelRegistry).where(and(eq(aiModelRegistry.name, name), eq(aiModelRegistry.version, version)));

  type ListBody = { entries?: Array<{ name: string; org?: string; stage: string; trafficPercent: number; notes: string }>; assignment?: { name: string | null; reason: string } | null; runs?: Array<{ model: string; org?: string }> | null };

  try {
    await ensureModelRegistryOrg();
    const a1 = await mkUser("a1");
    const a2 = await mkUser("a2");
    const b1 = await mkUser("b1");
    const cA1 = await mkSession(a1, orgA);
    const cA2 = await mkSession(a2, orgA);
    const cB1 = await mkSession(b1, orgB);

    // Platform kayıtları (org="") doğrudan yazılır.
    const [platOrg] = await db.insert(aiModelRegistry).values([
      { name: mOrg, version: "1", org: "", modality: "CT", task: "t-org", stage: "aktif", trafficPercent: 100, fingerprint: "sha256:p", notes: "platform notu", updatedBy: a1 },
      { name: mFork, version: "1", org: "", modality: "CT", task: "t-fork", stage: "aday", trafficPercent: 0, fingerprint: "sha256:f", notes: "platform notu", updatedBy: a1 },
    ]).returning();

    // 1) Trafik değişikliği: talep açılır, platform değişmez; onayla **kopya** yazılır.
    const direct = await REGISTRY_POST(req("http://localhost/api/ai/registry", cA1, "POST", {
      name: mOrg, version: "1", stage: "aktif", trafficPercent: 30,
      reason: "Kurum A kanarya planı: platform sürümünün %30 kopyası.",
      qualityRef: QR,
    }));
    const directBody = await direct.json() as { code?: string; request?: { id: number } };
    assert.equal(direct.status, 409, "trafik değişikliği dört göze gider");
    assert.equal(directBody.code, "onay-gerekli");
    const approve = await DECIDE(req(`http://localhost/api/ai/registry/requests/${directBody.request!.id}`, cA2, "POST", { decision: "onay", qualityRef: QR }), { params: Promise.resolve({ id: String(directBody.request!.id) }) });
    assert.equal(approve.status, 200, "ikinci yönetici onaylar");
    assert.equal(((await approve.json()) as { applied?: boolean }).applied, true);

    const mOrgRows = await rowsOf(mOrg);
    assert.equal(mOrgRows.length, 2, "platform + kurum kopyası yan yana");
    const platAfter = mOrgRows.find((r) => r.id === platOrg!.id)!;
    assert.equal(platAfter.trafficPercent, 100, "platform satırı değişmedi");
    assert.equal(platAfter.stage, "aktif");
    const copyA = mOrgRows.find((r) => r.org === orgA)!;
    assert.ok(copyA, "kurum kopyası oluştu");
    assert.equal(copyA.trafficPercent, 30, "kopya onaylanan değeri taşır");

    // 2) Görünürlük: A kopyayı (gölge), B platformu görür.
    const listA = await (await REGISTRY_GET(req("http://localhost/api/ai/registry", cA1))).json() as ListBody;
    const inA = listA.entries!.filter((e) => e.name === mOrg);
    assert.equal(inA.length, 1, "gölgeleme tek satır gösterir");
    assert.equal(inA[0]!.trafficPercent, 30, "A kendi kopyasını görür");
    assert.equal(inA[0]!.org, orgA);
    const listB = await (await REGISTRY_GET(req("http://localhost/api/ai/registry", cB1))).json() as ListBody;
    const inB = listB.entries!.filter((e) => e.name === mOrg);
    assert.equal(inB.length, 1);
    assert.equal(inB[0]!.trafficPercent, 100, "B platform kaydını görür");
    assert.equal(inB[0]!.org ?? "", "", "B'nin satırı platformdur");

    // 3) Kopya emekliye alınınca A ataması modelsiz kalır, B platformdan alır.
    const retire = await REGISTRY_POST(req("http://localhost/api/ai/registry", cA1, "POST", {
      name: mOrg, version: "1", stage: "emekli", trafficPercent: 0,
      reason: "Kurum A kopyayı emekliye ayırıyor; platform etkilenmemeli.",
      qualityRef: QR,
    }));
    const retireBody = await retire.json() as { request?: { id: number } };
    const retireApprove = await DECIDE(req(`http://localhost/api/ai/registry/requests/${retireBody.request!.id}`, cA2, "POST", { decision: "onay" }), { params: Promise.resolve({ id: String(retireBody.request!.id) }) });
    assert.equal(retireApprove.status, 200);
    const assignA = await (await REGISTRY_GET(req("http://localhost/api/ai/registry?seed=calisma-1&task=t-org", cA1))).json() as ListBody;
    assert.equal(assignA.assignment?.name, null, "A kopyası emekli: atama yok (platform gölgelendi)");
    const assignB = await (await REGISTRY_GET(req("http://localhost/api/ai/registry?seed=calisma-1&task=t-org", cB1))).json() as ListBody;
    assert.equal(assignB.assignment?.name, mOrg, "B platformdan atama alır");
    const platFinal = (await rowsOf(mOrg)).find((r) => r.id === platOrg!.id)!;
    assert.equal(platFinal.stage, "aktif", "platform hâlâ aktif");
    assert.equal(platFinal.trafficPercent, 100);

    // 4) Yalnız-not düzenlemesi de kopya yazar; platform notu korunur.
    const notePost = await REGISTRY_POST(req("http://localhost/api/ai/registry", cA1, "POST", {
      name: mFork, version: "1", stage: "aday", trafficPercent: 0, notes: "kurum A notu",
    }));
    assert.equal(notePost.status, 200, "etkisiz değişiklik doğrudan yazılır");
    const forkRows = await rowsOf(mFork);
    assert.equal(forkRows.length, 2, "not düzenlemesi kopya oluşturdu");
    assert.equal(forkRows.find((r) => r.org === "")!.notes, "platform notu", "platform notu değişmedi");
    assert.equal(forkRows.find((r) => r.org === orgA)!.notes, "kurum A notu");

    // 5) Geri alma: platform çifti kurum oturumuyla UYGULANMAZ.
    await db.insert(aiModelRegistry).values([
      { name: mRb1, version: "1", org: "", modality: "CT", task: "t-rb", stage: "aktif", trafficPercent: 60, updatedBy: a1 },
      { name: mRb2, version: "1", org: "", modality: "CT", task: "t-rb", stage: "aktif", trafficPercent: 40, updatedBy: a1 },
    ]);
    const mkStudy = async (i: number, approved: boolean) => {
      const [s] = await db.insert(studies).values({
        studyUid: `${tag}.rb${i}`, modality: "CT", bodyPart: "CHEST", seriesDescription: "rb", org: orgA,
      }).returning({ id: studies.id });
      studyIds.push(s!.id);
      await db.insert(reports).values({ studyId: s!.id, status: approved ? "onaylandi" : "taslak", aiModel: "x" });
      return `${tag}.rb${i}`;
    };
    const runVals: Array<{ studyUid: string; task: string; modelName: string; modelVersion: string; bucket: number; engine: string }> = [];
    for (let i = 0; i < 60; i++) {
      runVals.push({ studyUid: await mkStudy(i, i < 54), task: "t-rb", modelName: mRb1, modelVersion: "1", bucket: i, engine: "cv" });
      runVals.push({ studyUid: await mkStudy(100 + i, i < 36), task: "t-rb", modelName: mRb2, modelVersion: "1", bucket: i, engine: "cv" });
    }
    await db.insert(aiModelRuns).values(runVals);
    const rb = await ROLLBACK(req("http://localhost/api/ai/registry/rollback", cA1, "POST", { task: "t-rb", dryRun: false }));
    assert.equal(rb.status, 200);
    const rbBody = await rb.json() as { appliedCount?: number; results?: Array<{ decision?: string; applied?: boolean; applyNote?: string | null }> };
    assert.equal(rbBody.results![0]!.decision, "geri-al", "karar üretilir (okuma kapsamda)");
    assert.equal(rbBody.appliedCount, 0, "platform çifti kurum oturumuyla geri alınamaz");
    assert.ok((rbBody.results![0]!.applyNote ?? "").includes("kopyalayın"), "neden açıkça yazılır");
    assert.equal((await rowsOf(mRb2)).find((r) => r.org === "")!.stage, "aktif", "platform kanaryası değişmedi");

    // 6) Koşu izleri kurum bağlamıyla süzülür.
    await recordModelRun({ studyUid: `${tag}.runA`, task: "t-org", modelName: mOrg, modelVersion: "1", bucket: 1, engine: "cv", org: orgA });
    await recordModelRun({ studyUid: `${tag}.runB`, task: "t-org", modelName: mOrg, modelVersion: "1", bucket: 2, engine: "cv", org: orgB });
    const runsA = await (await REGISTRY_GET(req("http://localhost/api/ai/registry?runs=1&limit=50", cA1))).json() as ListBody;
    assert.ok(runsA.runs!.some((r) => r.org === orgA), "A kendi koşusunu görür");
    assert.ok(!runsA.runs!.some((r) => r.org === orgB), "A, B'nin koşusunu görmez");
    const runsB = await (await REGISTRY_GET(req("http://localhost/api/ai/registry?runs=1&limit=50", cB1))).json() as ListBody;
    assert.ok(runsB.runs!.some((r) => r.org === orgB), "B kendi koşusunu görür");
    assert.ok(!runsB.runs!.some((r) => r.org === orgA), "B, A'nın koşusunu görmez");

    console.log("model-registry-org entegrasyonu: PASS (gölgeleme, fork, geri-alma kapsamı, koşu süzgeci)");
  } finally {
    await db.delete(modelChangeRequests).where(inArray(modelChangeRequests.org, [orgA, orgB]));
    await db.delete(aiModelRegistry).where(inArray(aiModelRegistry.name, [mOrg, mFork, mRb1, mRb2]));
    await db.delete(aiModelRuns).where(like(aiModelRuns.studyUid, `${tag}%`));
    for (const id of studyIds) await db.delete(studies).where(eq(studies.id, id));
    if (userIds.length) {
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
