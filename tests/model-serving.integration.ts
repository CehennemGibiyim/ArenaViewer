/**
 * a-modelops: atamanın **gerçek** çıkarım isteğine bağlanması + otomatik geri alma
 * — **GERÇEK** PostgreSQL + gerçek rotalar.
 *
 *   DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:55432/app_db \
 *   MODEL_SERVING_INTEGRATION=1 npx tsx tests/model-serving.integration.ts
 *
 * Doğrulananlar: `/api/analyze` kayıt defterinden sürüm seçiyor mu (deterministik,
 * aynı çalışma = aynı sürüm), koşu izi yazılıyor ve yeniden analizde **çoğalmıyor**
 * mu, model çalıştırmayan motorda atama yok mu, kurum dışı çalışma 404 mü, koşu
 * listesi yalnız yöneticiye ve UID kısaltılmış mı, geri alma ucu yetkisizde
 * reddediyor mu, **kuru** çalıştırmada kayıt değişmiyor mu, onaylı uygulamada
 * kanarya trafiği 0'a inip aşama adaya düşüyor ve denetim yazılıyor mu.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { and, eq, inArray } from "drizzle-orm";
import { NextRequest } from "next/server";

async function main() {
  if (process.env.MODEL_SERVING_INTEGRATION !== "1" || !process.env.DATABASE_URL) {
    console.log("ATLANDI model hizmet entegrasyonu: MODEL_SERVING_INTEGRATION=1 ve DATABASE_URL gerekli");
    return;
  }
  process.env.AUTH_MODE = "hesap";
  // Kurum izolasyonu ancak bu modda etkin (varsayılan "tum" herkese açıktır).
  process.env.TENANT_ISOLATION = "org";
  process.env.SESSION_SECRET ??= "ci-only-signing-secret-not-for-production";

  const { db, pool } = await import("../src/db");
  const { users, userMemberships, userSessions, studies, reports, aiModelRegistry, aiModelRuns, auditLogs } =
    await import("../src/db/schema");
  const { issueSessionCookie, SESSION_COOKIE } = await import("../src/lib/server/session");
  const { createSession } = await import("../src/lib/server/sessionStore");
  const { setActiveOrg } = await import("../src/lib/server/membershipRepo");
  const { ensureModelRunsTable } = await import("../src/lib/server/modelServingRepo");
  const { POST: ANALYZE } = await import("../src/app/api/analyze/route");
  const { GET: REGISTRY_GET } = await import("../src/app/api/ai/registry/route");
  const { POST: ROLLBACK } = await import("../src/app/api/ai/registry/rollback/route");

  const tag = randomUUID().slice(0, 8);
  const orgA = `MSP-A-${tag}`;
  const orgB = `MSP-B-${tag}`;
  const task = `cv-${tag}`;
  const rbTask = `rb-${tag}`;
  const userIds: number[] = [];
  const studyIds: number[] = [];
  const registryIds: number[] = [];

  const mkUser = async (role: "yonetici" | "radyolog") => {
    const [u] = await db.insert(users).values({
      username: `msp-${role}-${tag}`, passwordHash: "-", fullName: `Test ${role}`, role,
    }).returning({ id: users.id });
    userIds.push(u!.id);
    return u!.id;
  };
  const mkSession = async (uid: number, org: string, role: "yonetici" | "radyolog") => {
    const s = await createSession({ userId: uid, ttlMs: 3_600_000 });
    assert.ok(s, "oturum kaydı oluşmalı");
    await db.insert(userMemberships).values({ userId: uid, org, role }).onConflictDoNothing();
    assert.equal(await setActiveOrg(s!.id, org), true, "etkin kurum yazılır");
    return `${SESSION_COOKIE}=${issueSessionCookie(uid, s!.id)}`;
  };
  const req = (url: string, cookie: string, method = "GET", body?: unknown, extraHeaders: Record<string, string> = {}) =>
    new NextRequest(url, {
      method,
      headers: { "Content-Type": "application/json", ...(cookie ? { cookie } : {}), ...extraHeaders },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });

  type AnalyzeBody = { serving: null | { name: string; version: string; task: string; bucket: number }; servingNote?: string };
  type RollbackBody = {
    dryRun?: boolean; evaluated?: number; appliedCount?: number; error?: string;
    results?: Array<{ task: string; decision: string | null; applied: boolean; baseline: { n: number; approved: number }; canary: { n: number; approved: number }; note: string; reasons: string[] }>;
  };

  try {
    await ensureModelRunsTable();
    const adminId = await mkUser("yonetici");
    const docId = await mkUser("radyolog");
    const adminCookie = await mkSession(adminId, orgA, "yonetici");
    const docCookie = await mkSession(docId, orgA, "radyolog");

    // ── Kayıt defteri: analyze görevi (bazal %60 / kanarya %40) ─────────────
    const regRows = await db.insert(aiModelRegistry).values([
      { name: `atik-ct-${tag}`, version: "1", modality: "CT", task, stage: "aktif", trafficPercent: 60, fingerprint: "sha256:a", notes: "" },
      { name: `atik-ct-${tag}`, version: "2", modality: "CT", task, stage: "aktif", trafficPercent: 40, fingerprint: "sha256:b", notes: "" },
      // Geri alma görevi: aynı kurgu, ayrı görev (analyze koşuları karışmasın).
      // Kayıtlar orgA kapsamında: kurum oturumu yalnız kendi satırını geri alabilir.
      { name: `rb-model-${tag}`, version: "1", org: orgA, modality: "CT", task: rbTask, stage: "aktif", trafficPercent: 60, fingerprint: "sha256:c", notes: "" },
      { name: `rb-model-${tag}`, version: "2", org: orgA, modality: "CT", task: rbTask, stage: "aktif", trafficPercent: 40, fingerprint: "sha256:d", notes: "elle not" },
    ]).returning({ id: aiModelRegistry.id });
    registryIds.push(...regRows.map((r) => r.id));

    // ── Çalışmalar: org A'da bir, org B'de bir ─────────────────────────────
    const [stA] = await db.insert(studies).values({
      studyUid: `${tag}.analyze`, modality: "CT", bodyPart: "CHEST", seriesDescription: "test", org: orgA,
    }).returning({ id: studies.id });
    const [stB] = await db.insert(studies).values({
      studyUid: `${tag}.other`, modality: "CT", bodyPart: "CHEST", seriesDescription: "test", org: orgB,
    }).returning({ id: studies.id });
    studyIds.push(stA!.id, stB!.id);

    const analyzeBody = (studyUid: string, engine = "cv-heuristic") => ({
      studyUid, engine, aiTask: task,
      findings: [],
      meta: { modality: "CT", bodyPart: "CHEST", seriesDescription: "test seri", sliceCount: 1 },
    });

    // ── 1) Atama gerçek isteğe bağlanır ────────────────────────────────────
    const first = await ANALYZE(req("http://localhost/api/analyze", docCookie, "POST", analyzeBody(`${tag}.analyze`)));
    assert.equal(first.status, 200, "analiz 200");
    const firstBody = (await first.json()) as AnalyzeBody;
    assert.ok(firstBody.serving, "yanıt hizmet veren modeli taşır");
    assert.equal(firstBody.serving!.task, task, "atama isteğin göreviyle sınırlı");
    assert.ok(["1", "2"].includes(firstBody.serving!.version), "atama kayıt defterinden bir sürüm seçer");
    assert.ok(firstBody.serving!.bucket >= 0 && firstBody.serving!.bucket < 100, "kova 0–99");

    // Aynı çalışma ikinci kez: **aynı** sürüm ve **tek** koşu satırı.
    const second = await ANALYZE(req("http://localhost/api/analyze", docCookie, "POST", analyzeBody(`${tag}.analyze`)));
    assert.equal(second.status, 200, "ikinci analiz 200");
    const secondBody = (await second.json()) as AnalyzeBody;
    assert.equal(secondBody.serving?.version, firstBody.serving?.version, "aynı çalışma aynı sürüme düşer (deterministik)");
    const runRows = await db.select().from(aiModelRuns).where(eq(aiModelRuns.studyUid, `${tag}.analyze`));
    assert.equal(runRows.length, 1, "yeniden analiz koşu satırını çoğaltmaz");
    assert.equal(runRows[0]!.modelVersion, firstBody.serving!.version, "koşu izi atanan sürümü yazar");
    assert.equal(runRows[0]!.task, task, "koşu izi görevi yazar");

    // ── 2) Model çalıştırmayan motorda sahte atama yok ─────────────────────
    const noModel = await ANALYZE(req("http://localhost/api/analyze", docCookie, "POST", {
      ...analyzeBody(`${tag}.analyze`, "no-model"), aiTask: undefined,
    }));
    assert.equal(noModel.status, 200, "no-model analiz 200");
    const noModelBody = (await noModel.json()) as AnalyzeBody;
    assert.equal(noModelBody.serving, null, "no-model için atama yok");
    assert.ok((noModelBody.servingNote ?? "").includes("model çalıştırmıyor"), "neden açıkça yazılır");

    // ── 3) Kurum izolasyonu ────────────────────────────────────────────────
    const cross = await ANALYZE(req("http://localhost/api/analyze", docCookie, "POST", analyzeBody(`${tag}.other`)));
    assert.equal(cross.status, 404, "başka kurumun çalışması 404");

    // ── 4) Koşu listesi: yalnız yönetici, UID kısaltılır ───────────────────
    const runsAdmin = await (await REGISTRY_GET(req(`http://localhost/api/ai/registry?runs=1&limit=5`, adminCookie))).json() as {
      runs: Array<{ model: string; studyUidShort: string }> | null;
    };
    assert.ok(Array.isArray(runsAdmin.runs) && runsAdmin.runs!.length > 0, "yönetici koşuları görür");
    assert.ok(!runsAdmin.runs![0]!.studyUidShort.includes("."), "çalışma UID'si kısaltılır (tam UID dönmez)");
    const runsDoc = await (await REGISTRY_GET(req(`http://localhost/api/ai/registry?runs=1`, docCookie))).json() as { runs: unknown };
    assert.equal(runsDoc.runs, null, "hekime koşu izi kapalı");

    // ── 5) Geri alma ucu: yetki ────────────────────────────────────────────
    const anon = await ROLLBACK(req("http://localhost/api/ai/registry/rollback", "", "POST", { task: rbTask }));
    assert.equal(anon.status, 401, "oturumsuz/parolasız istek 401");
    const docTry = await ROLLBACK(req("http://localhost/api/ai/registry/rollback", docCookie, "POST", { task: rbTask }));
    assert.equal(docTry.status, 401, "hekime geri alma kapalı");

    // ── 6) Kurgusal koşular + rapor sonuçları (bazal %90, kanarya %60) ─────
    const mkOutcomeStudy = async (i: number, approved: boolean) => {
      const [s] = await db.insert(studies).values({
        studyUid: `${tag}.rb.${i}`, modality: "CT", bodyPart: "CHEST", seriesDescription: "rb", org: orgA,
      }).returning({ id: studies.id });
      studyIds.push(s!.id);
      await db.insert(reports).values({
        studyId: s!.id, status: approved ? "onaylandi" : "taslak", aiModel: `rb-model-${tag}`,
      });
      return `${tag}.rb.${i}`;
    };
    const runValues: Array<{ studyUid: string; task: string; modelName: string; modelVersion: string; bucket: number; engine: string }> = [];
    for (let i = 0; i < 60; i++) {
      runValues.push({ studyUid: await mkOutcomeStudy(i, i < 54), task: rbTask, modelName: `rb-model-${tag}`, modelVersion: "1", bucket: i, engine: "cv-heuristic" });
      runValues.push({ studyUid: await mkOutcomeStudy(100 + i, i < 36), task: rbTask, modelName: `rb-model-${tag}`, modelVersion: "2", bucket: i, engine: "cv-heuristic" });
    }
    await db.insert(aiModelRuns).values(runValues);

    // ── 7) Kuru çalıştırma kayıt değiştirmez ──────────────────────────────
    const dry = await ROLLBACK(req("http://localhost/api/ai/registry/rollback", adminCookie, "POST", { task: rbTask, dryRun: true }));
    assert.equal(dry.status, 200, "kuru çalıştırma 200");
    assert.equal(dry.headers.get("cache-control"), "no-store", "yanıt önbelleklenmez");
    const dryBody = (await dry.json()) as RollbackBody;
    assert.equal(dryBody.dryRun, true, "kuru olduğu yanıtta");
    assert.equal(dryBody.appliedCount, 0, "kuru çalıştırma uygulamaz");
    const dryRow = dryBody.results![0]!;
    assert.equal(dryRow.decision, "geri-al", "kötüleşen kanarya geri-al kararı üretir");
    assert.equal(dryRow.baseline.n, 60, "bazal koşu sayısı gerçek veriden");
    assert.equal(dryRow.baseline.approved, 54, "bazal onay sayısı rapor durumundan");
    assert.equal(dryRow.canary.approved, 36, "kanarya onay sayısı rapor durumundan");
    const untouched = (await db.select().from(aiModelRegistry).where(eq(aiModelRegistry.id, registryIds[3]!)))[0]!;
    assert.equal(untouched.stage, "aktif", "kuru çalıştırma aşamayı değiştirmez");
    assert.equal(untouched.trafficPercent, 40, "kuru çalıştırma trafiği değiştirmez");

    // ── 8) Açık onayla uygulama ────────────────────────────────────────────
    const apply = await ROLLBACK(req("http://localhost/api/ai/registry/rollback", adminCookie, "POST", { task: rbTask, dryRun: false }));
    assert.equal(apply.status, 200, "uygulama 200");
    const applyBody = (await apply.json()) as RollbackBody;
    assert.equal(applyBody.appliedCount, 1, "bir kanarya geri alındı");
    assert.equal(applyBody.results![0]!.applied, true, "sonuç uygulandı der");
    const rolled = (await db.select().from(aiModelRegistry).where(eq(aiModelRegistry.id, registryIds[3]!)))[0]!;
    assert.equal(rolled.stage, "aday", "kanarya aşaması adaya indi");
    assert.equal(rolled.trafficPercent, 0, "kanarya trafiği 0'a indi");
    assert.ok(rolled.notes.includes("elle not"), "eski not korunur");
    assert.ok(rolled.notes.includes("Otomatik geri alma"), "geri alma gerekçesi nota eklenir");

    // Bazal kol değişmedi.
    const baselineRow = (await db.select().from(aiModelRegistry).where(eq(aiModelRegistry.id, registryIds[2]!)))[0]!;
    assert.equal(baselineRow.stage, "aktif", "bazal model etkilenmez");
    assert.equal(baselineRow.trafficPercent, 60, "bazal trafik değişmez");

    // Denetim kaydı.
    const auditRows = await db.select().from(auditLogs)
      .where(and(eq(auditLogs.action, "model.auto_rollback"), eq(auditLogs.entityId, `rb-model-${tag}@2`)));
    assert.equal(auditRows.length, 1, "geri alma denetime yazılır");
    assert.ok(JSON.stringify(auditRows[0]!.details).includes(rbTask), "denetim görevi taşır");

    // Aynı görev ikinci kez: kanarya artık aktif kol değil → değerlendirme yok.
    const again = await ROLLBACK(req("http://localhost/api/ai/registry/rollback", adminCookie, "POST", { task: rbTask, dryRun: false }));
    const againBody = (await again.json()) as RollbackBody;
    assert.equal(againBody.appliedCount, 0, "ikinci çalıştırma yeni kayıt değiştirmez");
    assert.equal(againBody.results![0]!.decision, null, "tek aktif kolda karar yok");
    assert.ok(againBody.results![0]!.note.includes("iki aktif kol yok"), "neden yazılır");

    // ── 9) Doğrulama: pilota bağlı görev yoksa uç dürüst ───────────────────
    const nothing = await ROLLBACK(req("http://localhost/api/ai/registry/rollback", adminCookie, "POST", { task: `yok-${tag}`, dryRun: true }));
    const nothingBody = (await nothing.json()) as RollbackBody;
    assert.equal(nothingBody.appliedCount, 0, "bilinmeyen görevde uygulama yok");
    assert.ok(/iki aktif kol yok/.test(nothingBody.results![0]!.note), "bilinmeyen görev gerekçeyle reddedilir");

    console.log("PASS model hizmet: gerçek istekte deterministik atama, koşu izi tekilleştirme, kurum izolasyonu, kuru/uygula geri alma, denetim");
  } finally {
    // Koşu izleri çalışma silinince cascade olmaz (FK yok): göreve göre temizle.
    await db.delete(aiModelRuns).where(inArray(aiModelRuns.task, [task, rbTask]));
    for (const id of studyIds) await db.delete(studies).where(eq(studies.id, id));
    if (registryIds.length) await db.delete(aiModelRegistry).where(inArray(aiModelRegistry.id, registryIds));
    for (const id of userIds) await db.delete(userSessions).where(eq(userSessions.userId, id));
    for (const id of userIds) await db.delete(userMemberships).where(eq(userMemberships.userId, id));
    for (const id of userIds) await db.delete(users).where(eq(users.id, id));
    await pool.end();
  }
}

main().then(() => process.exit(0)).catch((e) => {
  console.error(e);
  process.exit(1);
});
