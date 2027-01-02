/**
 * Kohort — GERÇEK PostgreSQL entegrasyon testi (h-cohort).
 *
 *   DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:55432/app_db \
 *   COHORT_INTEGRATION=1 npm run test:cohort-integration
 *
 * Sınananlar (saf doğrulama `tests/cohort.test.ts` içinde):
 *   1. tablo/indeks kurulumu, aynı ad ikinci kez → kayıt yok (409 yolu),
 *   2. süzgeçler: modalite, bölge, tarih, durum, triyaj, kesit,
 *   3. rapor durumu **en son rapor** üzerinden; "yok" hiç raporu olmayan,
 *   4. kurum kapsamı: `org` kapsamı dışındaki kohort görünmez/silinemez,
 *      kurum koşulu çalışma sorgusuna uygulanır,
 *   5. manifest hasta adı/numarası taşımaz (yalnız UID + meta),
 *   6. silme gerçekten siler.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

async function main() {
  if (process.env.COHORT_INTEGRATION !== "1" || !process.env.DATABASE_URL) {
    console.log(
      "ATLANDI: kohort entegrasyon testi ayrılmış bir veritabanı ister.\n" +
        "  DATABASE_URL=postgresql://… COHORT_INTEGRATION=1 npm run test:cohort-integration",
    );
    return;
  }
  const { db, pool } = await import("../src/db/index");
  const { eq, inArray } = await import("drizzle-orm");
  const { studies, reports, cohorts } = await import("../src/db/schema");
  const { ensureCohortSchema, listCohorts, getCohort, createCohort, deleteCohort, queryCohort, countCohort, streamCohortRows,
    loadCohortSchedule, saveCohortSchedule, clearCohortSchedule, runCohortExportDue, listCohortExports, readCohortExportBytes } = await import("../src/lib/server/cohortRepo");
  const { EMPTY_COHORT } = await import("../src/lib/cohort");
  const { scopeForUser } = await import("../src/lib/server/tenantRepo");

  assert.equal(await ensureCohortSchema(), true, "şema kuruldu");
  const scopeAll = scopeForUser({ org: "" });

  const tag = randomUUID().slice(0, 8);
  const region = `Toraks-${tag}`;
  const orgKey = `org-${tag}`;
  const cohortName = `Kohort ${tag}`;

  const [a, b, c, d] = await db.insert(studies).values([
    { studyUid: `1.2.3.${tag}.1`, modality: "CT", bodyPart: region, studyDate: "2026-01-05", sliceCount: 120, workStatus: "onayli", triageScore: 0.9, seriesDescription: "A" },
    { studyUid: `1.2.3.${tag}.2`, modality: "MR", bodyPart: region, studyDate: "2026-02-10", sliceCount: 60, workStatus: "okunuyor", triageScore: 0.5, seriesDescription: "B" },
    { studyUid: `1.2.3.${tag}.3`, modality: "CT", bodyPart: region, studyDate: "2025-12-01", sliceCount: 300, workStatus: "bekliyor", triageScore: 0.2, seriesDescription: "C" },
    { studyUid: `1.2.3.${tag}.4`, modality: "US", bodyPart: region, studyDate: "2026-03-01", sliceCount: 1, workStatus: "onayli", triageScore: 0.7, seriesDescription: "D" },
  ]).returning({ id: studies.id });
  const ids = [a.id, b.id, c.id, d.id];

  let cohortId: number | null = null;
  const extraCohortIds: number[] = [];
  try {
    // Raporlar: A önce onaylandı sonra taslağa döndü (en son taslak), D onaylı.
    await db.insert(reports).values([{ studyId: a.id, status: "onaylandi" }, { studyId: a.id, status: "taslak" }, { studyId: d.id, status: "onaylandi" }]);

    const base = { ...EMPTY_COHORT, bodyPart: tag };
    const all = await queryCohort(base, scopeAll);
    assert.equal(all.count, 4, "bölge süzgeci dört çalışma");
    assert.equal(all.truncated, false, "kırpma yok");
    assert.deepEqual(all.rows.map((r) => r.studyUid).sort(), ids.map((id, i) => `1.2.3.${tag}.${i + 1}`).sort(), "UID'ler");

    assert.equal((await queryCohort({ ...base, modalities: ["CT"] }, scopeAll)).count, 2, "CT süzgeci");
    assert.equal((await queryCohort({ ...base, modalities: ["CT"], from: "2026-01-01" }, scopeAll)).count, 1, "tarih alt sınırı");
    assert.equal((await queryCohort({ ...base, to: "2025-12-31" }, scopeAll)).count, 1, "tarih üst sınırı");
    assert.equal((await queryCohort({ ...base, workStatus: "onayli" }, scopeAll)).count, 2, "durum süzgeci");
    assert.equal((await queryCohort({ ...base, triageMin: 0.6 }, scopeAll)).count, 2, "triyaj alt sınırı");
    assert.equal((await queryCohort({ ...base, minSlices: 100 }, scopeAll)).count, 2, "kesit alt sınırı");
    assert.equal((await queryCohort({ ...base, minSlices: 100, modalities: ["CT"] }, scopeAll)).count, 2, "birleşik süzgeç");

    // En son rapor: A taslak, D onaylandı.
    const approved = await queryCohort({ ...base, reportStatus: "onaylandi" }, scopeAll);
    assert.equal(approved.count, 1, "onaylı rapor: yalnız D");
    assert.equal(approved.rows[0].studyUid, `1.2.3.${tag}.4`, "D döndü");
    const draft = await queryCohort({ ...base, reportStatus: "taslak" }, scopeAll);
    assert.equal(draft.count, 1, "taslak rapor: yalnız A");
    assert.equal(draft.rows[0].studyUid, `1.2.3.${tag}.1`, "A döndü");
    const none = await queryCohort({ ...base, reportStatus: "yok" }, scopeAll);
    assert.equal(none.count, 2, "raporu olmayan: B ve C");
    assert.deepEqual(none.rows.map((r) => r.reportStatus), ["", ""], "rapor durumu boş");

    // Manifest gizliliği: hasta alanı yok.
    const manifest = JSON.stringify(all.rows);
    assert.ok(!/patient|hasta|name/i.test(manifest), "manifest hasta alanı taşımaz");
    assert.ok(!manifest.includes("TEST HASTA"), "hasta adı yok");

    // Akış (h-cohort): keyset sayfalama materialize sıra ile birebir aynıdır;
    // aynı tarihli çalışmalarda id kırıcı atlama/yinelenme üretmez.
    {
      const tag2 = randomUUID().slice(0, 8);
      const region2 = `Akis-${tag2}`;
      const dates = ["2026-01-01", "2026-01-01", "2026-02-01", "2025-12-31", "2026-03-01"];
      const inserted = await db.insert(studies).values(dates.map((studyDate, i) => ({
        studyUid: `1.2.4.${tag2}.${i + 1}`, modality: "CT", bodyPart: region2, studyDate,
        sliceCount: 10 + i, workStatus: "bekliyor", triageScore: 0.1, seriesDescription: `AK-${i}`,
      }))).returning({ id: studies.id });
      for (const r of inserted) ids.push(r.id);
      const def2 = { ...EMPTY_COHORT, bodyPart: tag2 };
      const materialized = await queryCohort(def2, scopeAll);
      assert.equal(materialized.count, 5, "akış kümesi beş çalışma");
      const streamed: string[] = [];
      for await (const batch of streamCohortRows(def2, scopeAll, { batchSize: 2 })) {
        assert.ok(batch.length <= 2, "parti boyutu aşılmaz");
        streamed.push(...batch.map((r) => r.studyUid));
      }
      assert.deepEqual(streamed, materialized.rows.map((r) => r.studyUid), "akış sırası materialize ile aynı");
      assert.equal(new Set(streamed).size, 5, "yinelenen satır yok");
      assert.equal(await countCohort(def2, scopeAll), 5, "sayaç toplamı");
      assert.equal(await countCohort({ ...def2, modalities: ["MR"] }, scopeAll), 0, "sayaç süzgeçli");
      assert.equal(await countCohort(def2, { mode: "yok", reason: "test" }), 0, "kurumsuz sayaç boş");
      const capped: string[] = [];
      for await (const batch of streamCohortRows(def2, scopeAll, { batchSize: 2, maxRows: 3 })) capped.push(...batch.map((r) => r.studyUid));
      assert.deepEqual(capped, streamed.slice(0, 3), "üst sınır akışın ön eki");
      let yokCount = 0;
      for await (const bb of streamCohortRows(def2, { mode: "yok", reason: "test" }, { batchSize: 2 })) yokCount += bb.length;
      assert.equal(yokCount, 0, "kurumsuz akış boş");
    }

    // Kurum kapsamı: kurumu boş çalışmalar yalnız includeUnassigned ile görünür.
    const orgStrict = { mode: "org" as const, org: orgKey, includeUnassigned: false };
    const orgLoose = { mode: "org" as const, org: orgKey, includeUnassigned: true };
    assert.equal((await queryCohort(base, orgStrict)).count, 0, "katı kurum kapsamı boş");
    assert.equal((await queryCohort(base, orgLoose)).count, 4, "geçiş kapsamı atanmamışları görür");
    assert.equal((await queryCohort(base, { mode: "yok", reason: "test" })).count, 0, "kurumsuz kapsam boş");

    // Kaydetme + ad çakışması + listeleme.
    const created = await createCohort({ name: cohortName, definition: base, userId: null, userName: "Test", org: orgKey });
    assert.ok(created, "kohort kaydedildi");
    cohortId = created.id;
    assert.equal((await createCohort({ name: cohortName, definition: base, userId: null, userName: "Test", org: orgKey })), null, "aynı ad ikinci kez reddedilir");

    const orgOther = { mode: "org" as const, org: `${orgKey}-x`, includeUnassigned: false };
    // Zamanlanmış dışa aktarım (h-cohort): kaydet → kuru tur → gerçek tur → meta + içerik.
    {
      const actor = { id: null, username: "test" };
      const savedSched = await saveCohortSchedule(created.id, { enabled: true, format: "csv", intervalHours: 24 }, actor);
      assert.ok(savedSched.ok, "zamanlama kaydedildi");
      assert.ok(!savedSched.ok || savedSched.schedule.lastRunAt === null, "ilk kayıt koşmamış");
      const loaded = await loadCohortSchedule(created.id);
      assert.equal(loaded?.enabled, true);
      assert.equal(loaded?.format, "csv");

      const dry = await runCohortExportDue(actor, { dryRun: true });
      assert.ok(dry.results.some((r) => r.cohortId === created.id && r.status === "atlandi"), "kuru tur listeler");
      assert.equal(dry.exported, 0, "kuru tur üretmez");

      const run = await runCohortExportDue(actor, { force: true });
      const mine = run.results.find((r) => r.cohortId === created.id);
      assert.equal(mine?.status, "exported", "zorla tur üretir");
      assert.ok((mine?.count ?? -1) >= 0, "satır sayacı döner");
      const after = await loadCohortSchedule(created.id);
      assert.equal(after?.lastStatus, "basarili", "durum yazıldı");
      assert.ok(after?.lastRunAt, "koşu zamanı yazıldı");

      const exps = await listCohortExports(created.id);
      assert.equal(exps.length, 1, "kayıt araca yazıldı");
      assert.match(exps[0].sha256, /^[0-9a-f]{64}$/);
      const bytes = await readCohortExportBytes(exps[0]);
      assert.ok(bytes && bytes.length > 0, "içerik okunur (şifreli nesne)");
      const text = bytes!.toString("utf8");
      assert.ok(text.charCodeAt(0) === 0xfeff, "CSV BOM");
      assert.ok(!text.includes("patientName"), "hasta alanı yok");

      assert.ok(await clearCohortSchedule(created.id, actor), "zamanlama kaldırılır");
      assert.equal(await loadCohortSchedule(created.id), null, "kaldırınca yok");
      assert.equal((await listCohortExports(created.id)).length, 1, "geçmiş korunur");
    }
    const listed = await listCohorts(orgLoose);
    assert.ok(listed?.some((x) => x.id === cohortId), "kurum kapsamında listelenir");
    assert.ok(!(await listCohorts(orgOther))?.some((x) => x.id === cohortId), "başka kurum listesinde yok");
    assert.equal(await getCohort(cohortId, orgOther), null, "başka kurumda okunamaz");
    assert.equal(await deleteCohort(cohortId, orgOther), false, "başka kurumda silinemez");
    assert.ok(await getCohort(cohortId, orgLoose), "kendi kurumunda okunur");
    assert.equal(await deleteCohort(cohortId, orgLoose), true, "kendi kurumunda silinir");
    cohortId = null;
    assert.equal(await getCohort(created.id, orgLoose), null, "silindi");
  } finally {
    if (cohortId) await db.delete(cohorts).where(eq(cohorts.id, cohortId));
    for (const id of extraCohortIds) await db.delete(cohorts).where(eq(cohorts.id, id));
    await db.delete(cohorts).where(inArray(cohorts.name, [cohortName]));
    await db.delete(studies).where(inArray(studies.id, ids));
  }

  const leftReports = await db.select().from(reports).where(inArray(reports.studyId, ids));
  assert.equal(leftReports.length, 0, "raporlar CASCADE ile silindi");

  console.log("cohort entegrasyon: PASS (süzgeçler, son rapor, kurum kapsamı, de-id manifest, silme)");
  await pool.end();
}

main().catch((e) => { console.error(e); process.exit(1); });
