/**
 * Kuruma özel etiket sözlüğü + iş listesi eşlemesi + bildirim — GERÇEK PostgreSQL.
 *
 *   DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:55432/app_db \
 *   STUDY_LABEL_VOCAB_INTEGRATION=1 npm run test:study-label-vocab-integration
 *
 * Neden entegrasyon: kurallar saf testte (`tests/study-label-vocab.test.ts`);
 * burada yalnız veritabanında görülenler sınanır:
 *   1. şema ölçülür/kurulur; `(org, label_id)` tekilliği,
 *   2. kurum etiketi olaylara yazılır ve **sözlükle** katlanır,
 *   3. emekliye ayrılan etiket yeni işaretlemede reddedilir, geçmiş görünür kalır,
 *   4. sözlük **kurum kapsamlıdır** (A kurumunun etiketi B'de yok),
 *   5. iş listesi eşlemesi (`studyLabelMap`) ve sayaçlar yalnız etkin etiketleri sayar,
 *   6. bildirim yalnız yüksek/orta önemli etikette yazılır ve **kimliksizdir**.
 *
 * Sınır: HTTP oturumu kurulmaz; uç yetkisi kaynak denetimiyle (`tests/rbac.test.ts`) doğrulanır.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

async function main() {
  if (process.env.STUDY_LABEL_VOCAB_INTEGRATION !== "1" || !process.env.DATABASE_URL) {
    console.log(
      "ATLANDI: etiket sözlüğü entegrasyon testi ayrılmış bir veritabanı ister.\n" +
        "  DATABASE_URL=postgresql://… STUDY_LABEL_VOCAB_INTEGRATION=1 npm run test:study-label-vocab-integration",
    );
    return;
  }
  const { db, pool } = await import("../src/db/index");
  const { and, eq, inArray } = await import("drizzle-orm");
  const { notifications, studies, studyLabelEvents, studyLabelVocabulary } = await import("../src/db/schema");
  const { ensureStudyLabelSchema, mutateStudyLabel, readStudyLabels, studyLabelMap, labelCounts } = await import("../src/lib/server/studyLabelRepo");
  const { ensureStudyLabelVocabularySchema, createCustomLabel, listCustomLabels, setCustomLabelRetired, renameCustomLabel, vocabularyForOrg } = await import("../src/lib/server/studyLabelVocabularyRepo");
  const { offeredLabels, labelEventMessage } = await import("../src/lib/studyLabels");

  assert.equal(await ensureStudyLabelVocabularySchema(), true, "sözlük şeması kuruldu/ölçüldü");
  assert.equal(await ensureStudyLabelSchema(), true, "olay şeması kuruldu/ölçüldü");

  const tag = randomUUID().slice(0, 8);
  const orgA = `orgA-${tag}`;
  const orgB = `orgB-${tag}`;
  const studyIds: number[] = [];
  const notifUids: string[] = [];

  const mkStudy = async (org: string) => {
    const uid = `1.2.3.9.${tag}.${Math.random().toString(36).slice(2, 8)}`;
    const [row] = await db.insert(studies).values({
      studyUid: uid,
      org,
      patientName: "TEST HASTA",
      patientId: `TR-TEST-${tag}`,
      modality: "MR",
      bodyPart: "Meme",
      seriesDescription: "Etiket sözlüğü testi",
    }).returning({ id: studies.id });
    studyIds.push(row.id);
    notifUids.push(uid);
    return row.id;
  };

  try {
    /* ── 1) Kurum etiketi oluşturma + tekillik ───────────────────────────── */
    const created = await createCustomLabel(orgA, { label: "Meme Konseyi", tone: "violet" }, { id: null, name: "Yönetici" });
    assert.ok(created.ok, "kurum etiketi oluşturuldu");
    const labelId = created.ok ? created.value.id : "";
    assert.equal(labelId, "meme-konseyi");

    const dupId = await createCustomLabel(orgA, { label: "Başka ad", id: "meme-konseyi" }, { id: null, name: "Yönetici" });
    assert.ok(!dupId.ok, "aynı kimlik reddedilir");
    const dupName = await createCustomLabel(orgA, { label: "MEME KONSEYİ" }, { id: null, name: "Yönetici" });
    assert.ok(!dupName.ok, "aynı ad (büyük/küçük harf) reddedilir");
    const builtin = await createCustomLabel(orgA, { label: "Acil" }, { id: null, name: "Yönetici" });
    assert.ok(!builtin.ok, "yerleşik etiket adı reddedilir");
    console.log("PASS sözlük: kurum etiketi oluşturuldu; kimlik/ad/yerleşik çakışması reddedildi.");

    /* ── 2) Kurum kapsamı ───────────────────────────────────────────────── */
    assert.ok(!(await listCustomLabels(orgB)).some((c) => c.id === labelId), "A kurumunun etiketi B'de görünmez");
    const vocabA = await vocabularyForOrg(orgA);
    const vocabB = await vocabularyForOrg(orgB);
    assert.ok(vocabA.some((d) => d.id === labelId && d.custom), "A sözlüğünde kurum etiketi var");
    assert.ok(!vocabB.some((d) => d.id === labelId), "B sözlüğünde yok");
    console.log("PASS kapsam: sözlük kurum kapsamlı (A≠B).");

    /* ── 3) Etiket olayı kurum sözlüğüyle katlanır ──────────────────────── */
    const studyId = await mkStudy(orgA);
    const bad = await mutateStudyLabel({ studyId, labelId: "meme-konseyi", action: "ekle", authorId: null, authorName: "Dr. A" });
    assert.equal(bad, null, "sözlük verilmezse kurum etiketi kabul edilmez (yalnız yerleşik)");
    const okAdd = await mutateStudyLabel({ studyId, labelId: "meme-konseyi", action: "ekle", authorId: null, authorName: "Dr. A", defs: vocabA });
    assert.ok(okAdd?.changed, "kurum etiketi sözlükle eklenir");
    const readBack = await readStudyLabels(studyId, vocabA);
    assert.ok(readBack?.state.labels.some((l) => l.id === "meme-konseyi"), "okuma kurum etiketini gösterir");

    const map = await studyLabelMap([studyId]);
    assert.deepEqual(map.get(studyId), ["meme-konseyi"], "iş listesi eşlemesi etkin etiketi verir");
    const counts = await labelCounts(orgA);
    assert.equal(counts.get("meme-konseyi"), 1, "sayaç kurum kapsamlı");
    assert.equal((await labelCounts(orgB)).get("meme-konseyi"), undefined, "B kurumunun sayacı boş");
    console.log("PASS olay: kurum etiketi katlandı, iş listesi eşlemesi ve sayaç doğru.");

    /* ── 4) Emekliye ayırma: yeni işaretleme kapalı, geçmiş görünür ──────── */
    const retired = await setCustomLabelRetired(orgA, "meme-konseyi", true);
    assert.ok(retired.ok, "etiket emekliye ayrıldı");
    const vocabAfter = await vocabularyForOrg(orgA);
    assert.ok(!offeredLabels(vocabAfter).some((d) => d.id === "meme-konseyi"), "emekli etiket önerilmez");
    const readRetired = await readStudyLabels(studyId, vocabAfter);
    assert.ok(readRetired?.state.labels.some((l) => l.id === "meme-konseyi"), "geçmiş kayıt emekli etiketle görünür");
    const rowStill = await db
      .select({ id: studyLabelEvents.id })
      .from(studyLabelEvents)
      .where(and(eq(studyLabelEvents.studyId, studyId), eq(studyLabelEvents.labelId, "meme-konseyi")));
    assert.ok(rowStill.length > 0, "olay satırı korunur (silme yok)");
    const restored = await setCustomLabelRetired(orgA, "meme-konseyi", false);
    assert.ok(restored.ok && offeredLabels(await vocabularyForOrg(orgA)).some((d) => d.id === "meme-konseyi"), "geri açılır");
    console.log("PASS emekli: yeni öneri kapalı, geçmiş görünür, satır silinmez, geri açılabilir.");

    /* ── 5) Ad düzeltme + tanımsız kimlik ───────────────────────────────── */
    const renamed = await renameCustomLabel(orgA, "meme-konseyi", "Meme Konseyi (v2)");
    assert.ok(renamed.ok, "ad güncellendi");
    assert.ok((await listCustomLabels(orgA)).some((c) => c.label === "Meme Konseyi (v2)"), "yeni ad okunur");
    assert.ok(!(await renameCustomLabel(orgA, "meme-konseyi", "a")).ok, "tek harfli ad reddedilir");
    const missing = await renameCustomLabel(orgA, "yok-boyle", "Yeni Ad");
    assert.equal(missing.ok, false, "olmayan etiket adı güncellenmez");
    console.log("PASS düzeltme: ad güncellenir, tek harf ve olmayan kimlik reddedilir.");

    /* ── 6) Bildirim: yalnız yüksek/orta önem, kimliksiz ────────────────── */
    const { notifyLabelAdded } = await import("../src/lib/server/studyLabelRepo");
    const uid = notifUids[0];
    await db.delete(notifications).where(eq(notifications.studyUid, uid));

    const quiet = await notifyLabelAdded({ studyUid: uid, modality: "MR", labelId: "meme-konseyi", label: "Meme Konseyi", byName: "Dr. A" });
    assert.equal(quiet, false, "kurum etiketi (bilgi düzeyi) bildirim yazmaz");
    const loud = await notifyLabelAdded({ studyUid: uid, modality: "MR", labelId: "acil", label: "Acil", byName: "Dr. A" });
    assert.equal(loud, true, "acil etiketi bildirim yazar");
    const rows = await db
      .select({ kind: notifications.kind, severity: notifications.severity, message: notifications.message })
      .from(notifications)
      .where(eq(notifications.studyUid, uid));
    assert.equal(rows.length, 1, "tek bildirim");
    assert.equal(rows[0].kind, "label", "tür label");
    assert.equal(rows[0].severity, "yuksek", "önem acil → yüksek");
    assert.equal(rows[0].message, labelEventMessage({ label: "Acil", modality: "MR", studyUid: uid, byName: "Dr. A" }), "mesaj kimliksiz cümle");
    assert.ok(!rows[0].message.includes("TEST HASTA") && !rows[0].message.includes("TR-TEST"), "hasta adı/numarası bildirime girmez");
    const noUid = await notifyLabelAdded({ studyUid: "", modality: "MR", labelId: "acil", label: "Acil", byName: "Dr. A" });
    assert.equal(noUid, false, "UID yoksa bildirim yazılmaz");
    console.log("PASS bildirim: sessiz etiket yazmaz, acil yazar, hasta kimliği taşınmaz.");
  } finally {
    // Temizlik: yalnız bu testin satırları (çalışma silinince olaylar CASCADE gider).
    if (studyIds.length) {
      await db.delete(notifications).where(inArray(notifications.studyUid, notifUids)).catch(() => undefined);
      await db.delete(studies).where(inArray(studies.id, studyIds)).catch(() => undefined);
    }
    await db.delete(studyLabelVocabulary).where(inArray(studyLabelVocabulary.org, [orgA, orgB])).catch(() => undefined);
    await pool.end().catch(() => undefined);
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
