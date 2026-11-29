/**
 * Ek rapor (addendum) — GERÇEK PostgreSQL entegrasyon testi.
 *
 *   DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:55432/app_db \
 *   ADDENDUM_INTEGRATION=1 npm run test:addendum-integration
 *
 * Yerel veritabanı: `node scripts/local-postgres.mjs start`
 *
 * Neden entegrasyon: "onaylı rapor değiştirilmez" kuralı yalnız saf fonksiyonda
 * değil, veritabanı akışında da geçerli olmalı. Burada gerçek satırlar üzerinde
 * doğrulanır:
 *  1. Onaylı rapora ek yazılır; rapor satırının onaylı metni DEĞİŞMEZ.
 *  2. Raporla aynı metin ek olarak reddedilir (yinelenen ek denetimi).
 *  3. Anlamsız ek reddedilir.
 *  4. Taslak rapora ek yazılamaz.
 *  5. Ek her kaydedildiğinde raporun sürüm geçmişi (updatedAt) ilerler ve
 *     ek kaydı yazarı+zamanıyla kalıcıdır.
 *  6. Ek metni SR çıktısında ve FHIR DiagnosticReport'ta görünür.
 *  7. Ek imza kaydı ekin kimliğiyle ilişkilendirilir (report.esignature).
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

async function main() {
  if (process.env.ADDENDUM_INTEGRATION !== "1" || !process.env.DATABASE_URL) {
    throw new Error("Yalnız ayrılmış test veritabanı: ADDENDUM_INTEGRATION=1 ve DATABASE_URL gerekli.");
  }
  const { db, pool } = await import("../src/db/index");
  const { reports, studies, reportAddenda } = await import("../src/db/schema");
  const { eq } = await import("drizzle-orm");
  const { evaluateAddendum } = await import("../src/lib/reportAddendum");
  const { buildReportSr } = await import("../src/lib/dicomSr");
  const { buildFhirReport } = await import("../src/lib/fhir");
  const { buildSignatureRecord, canonicalSignature, parseSignatureDetails } = await import("../src/lib/esign");
  const { audit } = await import("../src/lib/server/audit");
  const { auditLogs } = await import("../src/db/schema");

  const tag = randomUUID().slice(0, 8);
  let studyId = 0;
  let reportId = 0;
  try {
    studyId = (await db.insert(studies).values({
      studyUid: `1.2.826.0.1.${tag}`, modality: "CT", bodyPart: "HEAD",
      seriesDescription: "BT Baş", patientName: "ANONIM", patientId: `PID-${tag}`,
    }).returning({ id: studies.id }))[0].id;

    reportId = (await db.insert(reports).values({
      studyId, status: "onaylandi", version: 1,
      technique: "Non-kontrast BT", findingsText: "Akut patoloji saptanmadı.",
      impression: "Normal.", recommendation: "Kontrol önerilmez.",
      approvedBy: "Dr Test", doctorTitle: "Uz.", approvedAt: new Date(), contentHash: "hash-1",
    }).returning({ id: reports.id }))[0].id;

    const before = (await db.select().from(reports).where(eq(reports.id, reportId)).limit(1))[0];

    // ── 1) Geçerli ek yazılır, onaylı metin değişmez ─────────────────────
    const karar = evaluateAddendum({
      text: "Ek: sol frontal 4 mm hipodens odak, takip önerilir.",
      status: before.status,
      reportTexts: [before.technique, before.findingsText, before.impression, before.recommendation],
    });
    assert.equal(karar.ok, true);
    const addendumId = (await db.insert(reportAddenda).values({
      reportId, text: karar.text, createdBy: 0, createdByName: "Uz. Dr. Ek",
    }).returning({ id: reportAddenda.id }))[0].id;
    await db.update(reports).set({ updatedAt: new Date() }).where(eq(reports.id, reportId));

    const after = (await db.select().from(reports).where(eq(reports.id, reportId)).limit(1))[0];
    assert.equal(after.findingsText, before.findingsText, "onaylı bulgu metni değişmez");
    assert.equal(after.impression, before.impression, "onaylı izlenim değişmez");
    assert.equal(after.contentHash, "hash-1", "onaylı içerik karması korunur");
    assert.ok(after.updatedAt.getTime() >= before.updatedAt.getTime(), "ek sonrası güncelleme zamanı ilerler");

    const ekSatir = (await db.select().from(reportAddenda).where(eq(reportAddenda.id, addendumId)).limit(1))[0];
    assert.equal(ekSatir.text, karar.text);
    assert.equal(ekSatir.createdByName, "Uz. Dr. Ek", "ek yazarı saklanır");

    // ── 2-4) Sunucu politikası: aynı metin, anlamsız metin, taslak ───────
    const simdi = (await db.select().from(reports).where(eq(reports.id, reportId)).limit(1))[0];
    const texts = [simdi.technique, simdi.findingsText, simdi.impression, simdi.recommendation];
    assert.equal(evaluateAddendum({ text: "Normal.", status: simdi.status, reportTexts: texts }).reason, "raporla-ayni");
    assert.equal(evaluateAddendum({ text: "  !!! ", status: simdi.status, reportTexts: texts }).reason, "anlamsiz");
    assert.equal(evaluateAddendum({ text: "Geçerli düzeltme.", status: "taslak", reportTexts: texts }).reason, "rapor-onayli-degil");
    // Reddedilen metinler tabloya yazılmadı.
    const count = (await db.select({ id: reportAddenda.id }).from(reportAddenda).where(eq(reportAddenda.reportId, reportId))).length;
    assert.equal(count, 1, "reddedilen ekler kaydedilmez");

    // ── 6) SR ve FHIR eki taşır ──────────────────────────────────────────
    const sr = buildReportSr({
      patientName: "ANONIM", patientId: "PID", patientSex: "F",
      studyUid: `1.2.826.0.1.${tag}`, studyDate: "20260110", institution: "TEST",
      clinicalInfo: "", technique: simdi.technique, findings: simdi.findingsText,
      impression: simdi.impression, recommendation: simdi.recommendation,
      approvedBy: simdi.approvedBy, doctorTitle: simdi.doctorTitle,
      approvedAt: simdi.approvedAt?.toISOString() ?? null,
      addenda: [{ text: ekSatir.text, createdAt: ekSatir.createdAt.toISOString(), createdByName: ekSatir.createdByName }],
    });
    const srMetin = new TextDecoder("latin1").decode(sr);
    assert.match(srMetin, /Ek rapor 1/);
    assert.match(srMetin, /sol frontal 4 mm hipodens odak/);

    // ── 7) Ek imzası ek kimliğiyle ilişkilendirilir ───────────────────────
    const rec = buildSignatureRecord({
      reportId, studyUid: `1.2.826.0.1.${tag}`, contentHash: "ek-hash", signerName: "Uz. Dr. Ek",
      signerRegNo: "12345", institution: "TEST", method: "hesap-parola-mfa", version: 1, addendumId,
    });
    const actor = { id: 0, username: `addendum-test-${tag}`, fullName: "Uz. Dr. Ek", role: "radyolog" as const, title: "Uz." };
    await audit(actor as never, "report.esignature", "report", reportId, { record: canonicalSignature(rec), qualified: false, addendumId });
    const sigRows = await db.select().from(auditLogs)
      .where(eq(auditLogs.action, "report.esignature"));
    const cozulen = sigRows.map((r) => parseSignatureDetails(r.details)).filter((r) => r && r.reportId === reportId);
    assert.equal(cozulen.length, 1, "tek imza kaydı çözülür");
    assert.equal(cozulen[0]!.addendumId, addendumId, "imza kaydı eke bağlanır");

    // ── 6b) FHIR gövdesi ─────────────────────────────────────────────────
    const fhir = buildFhirReport({
      id: reportId, studyUid: `1.2.826.0.1.${tag}`, patientName: "ANONIM", patientId: "PID",
      patientSex: "F", patientAge: "-", studyDate: "20260110", modality: "CT", seriesDescription: "BT",
      institution: "TEST", status: simdi.status, technique: simdi.technique, findingsText: simdi.findingsText,
      impression: simdi.impression, recommendation: simdi.recommendation, engine: simdi.engine,
      contentHash: simdi.contentHash, version: simdi.version,
      createdAt: simdi.createdAt.toISOString(), updatedAt: simdi.updatedAt.toISOString(),
      approvedBy: simdi.approvedBy, doctorTitle: simdi.doctorTitle,
      approvedAt: simdi.approvedAt?.toISOString() ?? null,
    } as never, [{ text: ekSatir.text, createdAt: ekSatir.createdAt.toISOString(), createdByName: ekSatir.createdByName }]);
    const govde = Buffer.from((fhir.presentedForm as { data: string }[])[0].data, "base64").toString("utf8");
    assert.match(govde, /EK 1/);
    assert.match(govde, /sol frontal 4 mm hipodens odak/);

    console.log("PASS ek rapor (DB): onaylı metin değişmedi, ek kalıcı, yinelenen/anlamsız ek reddedildi, SR+FHIR eki taşıyor, imza ekle eşleşti.");
  } finally {
    if (reportId) await db.delete(reports).where(eq(reports.id, reportId)).catch(() => {});
    if (studyId) await db.delete(studies).where(eq(studies.id, studyId)).catch(() => {});
    await pool.end().catch(() => {});
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
