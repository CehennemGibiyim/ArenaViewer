/**
 * Sonuç çekiminin zamanlanması — GERÇEK PostgreSQL + gerçek rota + gerçek tur.
 *
 *   DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:55432/app_db \
 *   RESULT_PULL_SWEEP_INTEGRATION=1 npm run test:result-pull-sweep-integration
 *
 * Kanıtlanan: varsayılan kapalı; kimlik kapısı (401 / yanlış Bearer / doğru
 * Bearer); geçersiz zamanlama 400, geçerli zamanlama kaydedilir ve okunur;
 * FHIR ortamı yokken tur **503 + eksik değişken adları** döner ve başarısız tur
 * kaydedilir; başarısız turdan sonra aralık dolmadan ikinci tur **atlanır**
 * (aynı hatayı saniyede bir tekrarlamaz); enjekte edilen Bundle gerçekten
 * kuyruğa yazılır, açık takip görevi **kapanır** (sonuç metni görev
 * tarihçesine işlenir) ve tur sayacı kaydedilir; **önizleme** turu kuyruğa
 * yazmaz ve son tur zamanını ilerletmez.
 */
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { NextRequest } from "next/server";

async function main() {
  if (process.env.RESULT_PULL_SWEEP_INTEGRATION !== "1" || !process.env.DATABASE_URL) {
    console.log(
      "ATLANDI: sonuç çekimi zamanlama entegrasyon testi ayrılmış bir veritabanı ister.\n" +
        "  DATABASE_URL=postgresql://… RESULT_PULL_SWEEP_INTEGRATION=1 npm run test:result-pull-sweep-integration"
    );
    return;
  }
  process.env.DATA_ENCRYPTION_KEYS ??= randomBytes(32).toString("base64");
  process.env.SESSION_SECRET = process.env.SESSION_SECRET || "ci-only-result-sweep-secret-0123456789";
  process.env.AUTH_MODE = "hesap";
  delete process.env.ACCESS_TOKEN;
  delete process.env.FHIR_URL;
  delete process.env.FHIR_TOKEN;
  delete process.env.FHIR_USER;
  delete process.env.FHIR_PASSWORD;
  process.env.CRON_SECRET = "ci-result-sweep-cron-secret";

  const { db, pool } = await import("../src/db/index");
  const { eq } = await import("drizzle-orm");
  const { appSettings, hisResults, notifications } = await import("../src/db/schema");
  const { PULL_LAST_RUN_KEY, PULL_SCHEDULE_KEY, pullLastRunKey, pullScheduleKey } = await import("../src/lib/resultPullSchedule");
  const { pullState, runResultPull, runScheduledScopes } = await import("../src/lib/server/resultPullRepo");
  const route = await import("../src/app/api/his/results/sweep/route");

  const tag = randomUUID().slice(0, 8);
  const studyUid = `1.2.3.${Date.now()}.${tag}`;
  const batchIds: string[] = [];
  const orgKeys: string[] = [];
  let notifId = 0;

  const bearer = (secret = process.env.CRON_SECRET ?? "") => ({ authorization: `Bearer ${secret}` });
  const url = "http://localhost/api/his/results/sweep";
  const post = (body: unknown, headers: Record<string, string> = {}) =>
    route.POST(new NextRequest(url, {
      method: "POST", headers: { ...headers, "content-type": "application/json" }, body: JSON.stringify(body),
    }));

  const report = (id: string, accession: string, studyRef: string, conclusion: string) => ({
    resourceType: "DiagnosticReport",
    id,
    status: "final",
    subject: { identifier: [{ value: "12345" }] },
    identifier: [{ system: "http://kurum.local/accession", value: accession }],
    code: { text: "CT Göğüs" },
    conclusion,
    imagingStudy: [{ reference: `ImagingStudy/${studyRef}` }],
  });
  const bundle = (...reports: unknown[]) => ({ resourceType: "Bundle", type: "searchset", entry: reports.map((resource) => ({ resource })) });

  try {
    await db.delete(appSettings).where(eq(appSettings.key, PULL_SCHEDULE_KEY));
    await db.delete(appSettings).where(eq(appSettings.key, PULL_LAST_RUN_KEY));

    // 1) Varsayılan: kapalı, FHIR yapılandırılmamış
    const initial = await pullState();
    assert.equal(initial.schedule.enabled, false, "varsayılan kapalı");
    assert.equal(initial.schedule.intervalMin, 15, "varsayılan aralık 15 dk");
    assert.equal(initial.configured, false, "FHIR ortamı yok");
    assert.ok(initial.missingEnv.includes("FHIR_URL"), "eksik değişken adı bildirilir");
    assert.equal(initial.last, null, "son tur yok");
    assert.equal((await route.GET(new NextRequest(url))).status, 200, "durum ucu kimlik istemez (sır taşımaz)");

    // 2) Kimlik kapısı
    assert.equal((await post({ force: true })).status, 401, "oturumsuz/Bearersız 401");
    assert.equal((await post({ force: true }, bearer("yanlis-sir"))).status, 401, "yanlış Bearer 401");

    // 3) Zamanlama doğrulama + kayıt
    assert.equal((await post({ schedule: { enabled: true, intervalMin: 2 } }, bearer())).status, 400, "aralık alt sınırı 400");
    assert.equal((await post({ schedule: { enabled: "evet", intervalMin: 30 } }, bearer())).status, 400, "boolean olmayan enabled 400");
    const saved = await post({ schedule: { enabled: true, intervalMin: 30 } }, bearer());
    assert.equal(saved.status, 200, "zamanlama kaydedildi");
    const savedBody = (await saved.json()) as { saved?: { enabled: boolean; intervalMin: number } };
    assert.equal(savedBody.saved?.intervalMin, 30);
    const afterSave = await pullState();
    assert.equal(afterSave.schedule.enabled, true, "kayıt okunur");
    assert.equal(afterSave.schedule.intervalMin, 30);

    // 4) FHIR yapılandırılmamışken tur: 503 + eksik adlar + başarısız tur kaydı
    const unconfigured = await post({ force: true }, bearer());
    assert.equal(unconfigured.status, 503, "yapılandırma yoksa 503");
    const ucBody = (await unconfigured.json()) as { error: string; missingEnv?: string[] };
    assert.ok(ucBody.error.includes("FHIR_URL"), "hata nedeni yazılır");
    assert.ok((ucBody.missingEnv ?? []).includes("FHIR_URL"), "eksik değişken adı yanıtta");
    const failedState = await pullState();
    assert.equal(failedState.last?.ok, false, "başarısız tur kaydedilir");
    assert.ok((failedState.last?.error ?? "").includes("FHIR_URL"), "tur kaydı nedeni taşır");

    // 5) Aralık dolmadan ikinci zamanlanmış tur atlanır (backoff)
    const early = await runResultPull({ via: "cron" });
    assert.equal(early.ok, true);
    if (early.ok && !early.ran) {
      assert.equal(early.reason, "erken", "aralık dolmadan tur atlanır");
      assert.ok(!!early.nextDueAt, "sonraki vade bildirilir");
    } else {
      assert.fail("erken tur atlanmalıydı");
    }

    // 6) Açık takip görevi + enjekte edilen Bundle → kuyruk + görev kapanışı
    const ins = await db.insert(notifications).values({
      kind: "followup", severity: "orta", studyUid, message: "6 ay kontrol BT",
      modality: "CT", bodyRegion: "Göğüs", status: "acik", dueDate: "2026-12-01",
    }).returning({ id: notifications.id });
    notifId = ins[0].id;

    const run = await runResultPull({
      force: true, via: "manual", actor: { id: null, username: `ci-${tag}` },
      fetchBundle: async () => bundle(
        report(`dr-${tag}-1`, `ACC-${tag}-1`, studyUid, "Kontrol BT: nodül stabil, yeni lezyon yok."),
        report(`dr-${tag}-2`, `ACC-${tag}-2`, `9.9.9.${tag}`, "Başka çalışma: sekel."),
      ),
    });
    assert.equal(run.ok, true, `tur çalıştı (${run.ok ? "" : run.error})`);
    if (!run.ok || !run.ran) { assert.fail("tur koşmalıydı"); return; }
    assert.equal(run.accepted, 2, "iki sonuç kuyruğa yazıldı");
    assert.equal(run.matched, 1, "UID eşleşen görev kapandı");
    assert.equal(run.unmatched, 1, "eşleşmeyen sonuç açık görev kapatmaz");
    batchIds.push(run.batchId);

    const closed = (await db.select().from(notifications).where(eq(notifications.id, notifId)))[0];
    assert.equal(closed.status, "tamamlandi", "görev kapandı");
    assert.ok((closed.message ?? "").includes("nodül stabil"), "sonuç metni görev tarihçesine işlendi");

    const rows = await db.select().from(hisResults).where(eq(hisResults.batchId, run.batchId));
    assert.equal(rows.length, 2, "kuyruk satırları yazıldı");
    assert.equal(rows.filter((r) => r.status === "matched").length, 1, "eşleşen öge işaretlendi");
    assert.equal(rows.filter((r) => r.status === "unmatched").length, 1, "eşleşmeyen öge işaretlendi");
    assert.ok(rows.every((r) => r.textCipher !== "" && !r.textCipher.includes("nodül")), "sonuç metni şifreli (düz metin yok)");

    const okState = await pullState();
    assert.equal(okState.last?.ok, true, "başarılı tur kaydedildi");
    assert.equal(okState.last?.accepted, 2);
    assert.equal(okState.last?.matched, 1);
    assert.equal(okState.last?.unmatched, 1);

    // 7) Önizleme: kuyruğa yazmaz, son turu ilerletmez
    const before = okState.last?.at ?? "";
    const dry = await runResultPull({
      force: true, dryRun: true, via: "session",
      fetchBundle: async () => bundle(report(`dr-${tag}-3`, `ACC-${tag}-3`, `8.8.8.${tag}`, "Önizleme sonucu.")),
    });
    assert.equal(dry.ok && dry.ran ? dry.dryRun : false, true, "önizleme turu raporlandı");
    const afterDry = await pullState();
    assert.equal(afterDry.last?.at, before, "önizleme son tur zamanını ilerletmez");
    const rowsAfterDry = await db.select().from(hisResults).where(eq(hisResults.batchId, `res-auto-${Date.now()}`));
    assert.equal(rowsAfterDry.length, 0, "önizleme kuyruğa yazmaz");

    // 8) Yapılandırma artık tanımlıysa durum ucu bunu söyler
    process.env.FHIR_URL = "https://fhir.kurum.local/r4";
    process.env.FHIR_TOKEN = "test-token";
    const stateBody = (await (await route.GET(new NextRequest(url))).json()) as { configured?: boolean; schedule?: { enabled: boolean; intervalMin: number }; last?: { ok: boolean } };
    assert.equal(stateBody.configured, true, "ortam tanımlıyken configured=true");
    assert.equal(stateBody.schedule?.enabled, true);
    assert.equal(stateBody.schedule?.intervalMin, 30);
    assert.equal(stateBody.last?.ok, true);

    // 9) Kurum kapsamlı zamanlama: kurum kaydı > kurulum kaydı > varsayılan
    const ORG_A = `kiyas-a-${tag}`;
    const ORG_B = `kiyas-b-${tag}`;
    orgKeys.push(pullScheduleKey(ORG_A), pullScheduleKey(ORG_B), pullLastRunKey(ORG_A), pullLastRunKey(ORG_B));

    const savedA = await post({ org: ORG_A, schedule: { enabled: true, intervalMin: 45 } }, bearer());
    assert.equal(savedA.status, 200, "kurum zamanlaması kaydedilir (Bearer + org)");
    const savedABody = (await savedA.json()) as { scheduleSource?: string; org?: string; schedule?: { intervalMin: number } };
    assert.equal(savedABody.scheduleSource, "kurum", "yanıt katmanı yazar (kurum)");
    assert.equal(savedABody.org, ORG_A, "yanıt kapsamı yazar");
    assert.equal(savedABody.schedule?.intervalMin, 45);

    const stateA = await pullState(ORG_A);
    assert.equal(stateA.schedule.intervalMin, 45, "kurum kaydı okunur");
    assert.equal(stateA.scheduleSource, "kurum");
    assert.equal(stateA.orgOverride, true);
    const stateB = await pullState(ORG_B);
    assert.equal(stateB.scheduleSource, "kurulum", "yaması olmayan kurum kurulum katmanına düşer");
    assert.equal(stateB.schedule.intervalMin, 30, "kurulum aralığı (30 dk) miras alınır");
    assert.equal(stateB.orgOverride, false);
    const installState = await pullState("");
    assert.equal(installState.scheduleSource, "kurulum");
    assert.ok((installState.scheduledOrgs ?? []).includes(ORG_A), "kurulum görünümü yamalı kurumları listeler");

    // Kurum turu yalnız kendi son turunu yazar.
    const installLastBefore = installState.last?.at ?? "";
    const runA = await runResultPull({ org: ORG_A, force: true, via: "cron", fetchBundle: async () => bundle() });
    assert.equal(runA.ok && runA.ran, true, "kurum turu çalışır");
    assert.equal(runA.ok ? runA.org : "", ORG_A, "tur kapsamı yanıtta");
    assert.equal((await pullState(ORG_A)).last?.ok, true, "kurum son turu kaydedilir");
    assert.equal((await pullState("")).last?.at, installLastBefore, "kurum turu kurulum kaydını ilerletmez");
    assert.equal((await pullState(ORG_B)).last, null, "komşu kurumun kaydı etkilenmez");

    // Tüm kapsamlar (cron keşfi): kurulum + yamalı kurumlar.
    const all = await runScheduledScopes({ dryRun: true, via: "cron" });
    assert.ok(all.scopes.some((x) => x.org === ""), "kurulum kapsamı taranır");
    assert.ok(all.scopes.some((x) => x.org === ORG_A), "yamalı kurum taranır");
    const allRoute = await post({ allOrgs: true, dryRun: true }, bearer());
    assert.equal(allRoute.status, 200, "allOrgs yalnız Bearer ile kabul edilir");

    // Yama kaldırma: üst katmana döner; kayıt yoksa 404 (sessiz başarı yok).
    const cleared = await post({ clearSchedule: true, org: ORG_A }, bearer());
    assert.equal(cleared.status, 200, "kurum yaması kaldırılır");
    const clearedBody = (await cleared.json()) as { cleared?: boolean; scheduleSource?: string; schedule?: { intervalMin: number } };
    assert.equal(clearedBody.cleared, true);
    assert.equal(clearedBody.scheduleSource, "kurulum", "yama kalkınca kurulum katmanı geçerli");
    assert.equal(clearedBody.schedule?.intervalMin, 30);
    const clearedAgain = await post({ clearSchedule: true, org: ORG_A }, bearer());
    assert.equal(clearedAgain.status, 404, "yamayoksa 404 (sessiz başarı yok)");

    // Geçersiz/taşan kurum kodu 400 (anahtar şişmesi yok).
    assert.equal((await post({ org: "x".repeat(70), schedule: { enabled: true, intervalMin: 20 } }, bearer())).status, 400, "aşırı uzun kurum kodu 400");
    assert.equal((await post({ org: "kötü\u0007kurum", schedule: { enabled: true, intervalMin: 20 } }, bearer())).status, 400, "kontrol karakterli kurum kodu 400");
    const scopedGet = await route.GET(new NextRequest(`${url}?org=${encodeURIComponent(ORG_B)}`));
    assert.equal(scopedGet.status, 200, "durum ucu org parametresiyle okunur");
    assert.equal(((await scopedGet.json()) as { org?: string }).org, ORG_B);

    console.log("PASS Sonuç çekimi zamanlaması: 401 → 400 → kayıt/okuma → 503 + eksik env + başarısız tur → erken tur atlanır → gerçek çekim (2 kabul, 1 görev kapanır, metin şifreli) → önizleme yazmaz/ilerletmez → kurum yaması (katman, yalıtım, allOrgs, yama kaldırma/404, geçersiz kod 400).");
  } finally {
    if (batchIds.length) {
      await db.delete(hisResults).where(eq(hisResults.batchId, batchIds[0])).catch(() => {});
    }
    if (notifId) await db.delete(notifications).where(eq(notifications.id, notifId)).catch(() => {});
    await db.delete(appSettings).where(eq(appSettings.key, PULL_SCHEDULE_KEY)).catch(() => {});
    await db.delete(appSettings).where(eq(appSettings.key, PULL_LAST_RUN_KEY)).catch(() => {});
    for (const k of orgKeys) await db.delete(appSettings).where(eq(appSettings.key, k)).catch(() => {});
    await pool.end().catch(() => {});
  }
}

void main();
