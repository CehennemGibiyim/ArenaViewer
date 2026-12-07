/**
 * Ekip çalışma etiketleri — GERÇEK PostgreSQL entegrasyon testi (h-label).
 *
 *   DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:55432/app_db \
 *   STUDY_LABELS_INTEGRATION=1 npm run test:study-labels-integration
 *
 * Neden entegrasyon: sözlük/katlama saf testte (`tests/study-labels.test.ts`);
 * burada yalnız veritabanında görülenler sınanır:
 *   1. tablo/indeksler kurulur, ilk durum sürüm 0,
 *   2. ekleme sürümü ilerletir, yinelenen ekleme OLAY YAZMAZ (idempotent),
 *   3. olmayanı kaldırma olay yazmaz; kaldırma sürümü ilerletir,
 *   4. iki yazarın geçmişi ayrı ayrı korunur (append-only),
 *   5. çalışma silinince etiket olayları CASCADE ile gider,
 *   6. bilinmeyen etiket kimliği reddedilir.
 *
 * Sınır: HTTP oturumu kurulmaz; uç yetkisi `tests/rbac.test.ts` kaynak
 * denetimiyle doğrulanır.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

async function main() {
  if (process.env.STUDY_LABELS_INTEGRATION !== "1" || !process.env.DATABASE_URL) {
    console.log(
      "ATLANDI: etiket entegrasyon testi ayrılmış bir veritabanı ister.\n" +
        "  DATABASE_URL=postgresql://… STUDY_LABELS_INTEGRATION=1 npm run test:study-labels-integration",
    );
    return;
  }
  const { db, pool } = await import("../src/db/index");
  const { eq } = await import("drizzle-orm");
  const { studies, studyLabelEvents } = await import("../src/db/schema");
  const { ensureStudyLabelSchema, readStudyLabels, mutateStudyLabel } = await import("../src/lib/server/studyLabelRepo");

  assert.equal(await ensureStudyLabelSchema(), true, "şema kuruldu");
  // İkinci çağrı da başarılı (ölçüm yolu).
  assert.equal(await ensureStudyLabelSchema(), true, "şema yeniden doğrulandı");

  const tag = randomUUID().slice(0, 8);
  const [study] = await db.insert(studies).values({
    studyUid: `1.2.3.4.5.${tag}`,
    patientName: "TEST HASTA",
    patientId: `TR-TEST-${tag}`,
    modality: "CT",
    bodyPart: "Toraks",
    seriesDescription: "Etiket testi",
  }).returning({ id: studies.id });
  const studyId = study.id;

  try {
    const empty = await readStudyLabels(studyId);
    assert.ok(empty, "ilk durum okunur");
    assert.equal(empty.state.version, 0, "ilk sürüm 0");
    assert.deepEqual(empty.state.labels, [], "etiket yok");

    const added = await mutateStudyLabel({ studyId, labelId: "acil", action: "ekle", authorId: null, authorName: "Dr. A" });
    assert.ok(added && added.changed, "ekleme değişiklik üretti");
    assert.equal(added.snapshot.state.version, 1, "sürüm 1");
    assert.equal(added.snapshot.state.labels[0].id, "acil", "acil etiketi aktif");
    assert.equal(added.snapshot.state.labels[0].addedBy, "Dr. A", "ekleyen kaydedildi");

    const dup = await mutateStudyLabel({ studyId, labelId: "acil", action: "ekle", authorId: null, authorName: "Dr. B" });
    assert.ok(dup && !dup.changed && dup.reason === "zaten", "yinelenen ekleme değişiklik değil");
    assert.equal(dup.snapshot.state.version, 1, "yinelenen ekleme sürümü ilerletmedi");
    assert.equal(dup.snapshot.state.labels[0].addedBy, "Dr. A", "ilk ekleyen korundu");

    const add2 = await mutateStudyLabel({ studyId, labelId: "tumor-konseyi", action: "ekle", authorId: null, authorName: "Dr. B" });
    assert.ok(add2?.changed, "ikinci etiket eklendi");
    assert.deepEqual(add2.snapshot.state.labels.map((l) => l.id), ["tumor-konseyi", "acil"], "sözlük sırası");
    assert.equal(add2.snapshot.state.version, 2, "sürüm 2");
    assert.equal(add2.snapshot.history[0].authorName, "Dr. B", "geçmiş en yeniden eskiye");

    const missing = await mutateStudyLabel({ studyId, labelId: "egitim", action: "kaldir", authorId: null, authorName: "Dr. A" });
    assert.ok(missing && !missing.changed && missing.reason === "yok", "olmayanı kaldırma değişiklik değil");
    assert.equal(missing.snapshot.state.version, 2, "olmayanı kaldırma sürümü ilerletmez");

    const removed = await mutateStudyLabel({ studyId, labelId: "acil", action: "kaldir", authorId: null, authorName: "Dr. A" });
    assert.ok(removed?.changed, "kaldırma değişiklik");
    assert.deepEqual(removed.snapshot.state.labels.map((l) => l.id), ["tumor-konseyi"], "acil kalktı");
    assert.equal(removed.snapshot.state.version, 3, "kaldırma sürümü 3");

    // Append-only: dört olay da duruyor (ekle, ekle, kaldir) → 3 olay.
    const rows = await db.select().from(studyLabelEvents).where(eq(studyLabelEvents.studyId, studyId));
    assert.equal(rows.length, 3, "üç olay kalıcı (silinmez)");
    assert.deepEqual(rows.map((r) => r.seq).sort((a, b) => a - b), [1, 2, 3], "seq boşluksuz");

    const invalid = await mutateStudyLabel({ studyId, labelId: "hasta-adi", action: "ekle", authorId: null, authorName: "Dr. A" });
    assert.equal(invalid, null, "bilinmeyen etiket reddedilir");

    // Kaldırıp yeniden ekleme: sürüm ilerler, ekleyen son kişidir.
    const reAdd = await mutateStudyLabel({ studyId, labelId: "acil", action: "ekle", authorId: null, authorName: "Dr. C" });
    assert.ok(reAdd?.changed, "yeniden ekleme");
    assert.equal(reAdd.snapshot.state.version, 4, "sürüm 4");
    assert.equal(reAdd.snapshot.state.labels.find((l) => l.id === "acil")?.addedBy, "Dr. C", "son ekleyen");

    // Kalıcı okuma aynı durumu verir.
    const reread = await readStudyLabels(studyId);
    assert.equal(reread?.state.version, 4, "yeniden okuma sürümü");
    assert.equal(reread?.state.labels.length, 2, "yeniden okuma etiketleri");
  } finally {
    await db.delete(studies).where(eq(studies.id, studyId));
  }

  const leftovers = await db.select().from(studyLabelEvents).where(eq(studyLabelEvents.studyId, studyId));
  assert.equal(leftovers.length, 0, "çalışma silinince etiketler CASCADE ile silindi");

  console.log("study-labels entegrasyon: PASS (append-only, idempotent, sürüm, CASCADE)");
  await pool.end();
}

main().catch((e) => { console.error(e); process.exit(1); });
