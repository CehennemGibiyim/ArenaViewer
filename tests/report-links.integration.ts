/**
 * Cümle → bulgu bağının rapora yazılması (r-link) — **GERÇEK** PostgreSQL + rota.
 *
 *   DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:55432/app_db \
 *   REPORT_LINKS_INTEGRATION=1 npx tsx tests/report-links.integration.ts
 *
 * Neden entegrasyon: «bağ kaydedildi» iddiası yalnız saf fonksiyonda değil,
 * satırda ve sürüm anlık görüntüsünde doğru olmalı. Doğrulananlar:
 *  1. POST `/api/reports` bağları doğrular; raporda olmayan bulgu hedefi düşer.
 *  2. Bozuk/yinelenen/uzun kayıtlar satıra yazılmaz; metin kırpılır.
 *  3. GET rapor bağları geri verir (ekran açılışta bunları kullanır).
 *  4. Sürüm anlık görüntüsü bağları taşır; eski sürüme dönüşte geri gelir.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { NextRequest } from "next/server";

async function main() {
  if (process.env.REPORT_LINKS_INTEGRATION !== "1" || !process.env.DATABASE_URL) {
    console.log("ATLANDI report-links entegrasyonu: REPORT_LINKS_INTEGRATION=1 ve DATABASE_URL gerekli");
    return;
  }
  process.env.AUTH_MODE = "hesap";
  process.env.SESSION_SECRET ??= "ci-only-signing-secret-not-for-production";

  const { db, pool } = await import("../src/db");
  const { users, reports, reportVersions, studies } = await import("../src/db/schema");
  const { issueSessionCookie, SESSION_COOKIE } = await import("../src/lib/server/session");
  const { POST } = await import("../src/app/api/reports/route");
  const { GET } = await import("../src/app/api/reports/[id]/route");
  const { POST: RESTORE } = await import("../src/app/api/reports/[id]/restore/route");
  const { ensureReportLinksColumn } = await import("../src/lib/server/reportLinksRepo");
  const { REPORT_LINK_TEXT_MAX } = await import("../src/lib/reportLinks");

  const tag = randomUUID().slice(0, 8);
  const userIds: number[] = [];
  let reportId = 0;
  const studyUid = `1.2.826.0.1.${randomUUID()}`;
  const cookie = () => `${SESSION_COOKIE}=${issueSessionCookie(userIds[0]!)}`;

  try {
    await ensureReportLinksColumn();
    const [u] = await db.insert(users)
      .values({ username: `rlink-${tag}`, passwordHash: "-", fullName: "Uz. Dr. Bağ Test", role: "radyolog", title: "Uz." })
      .returning({ id: users.id });
    userIds.push(u!.id);

    const findings = [
      { id: "f1", label: "Nodül sol alt lob", category: "Nodul", severity: "orta", keySliceNumber: 12, sliceIndex: 11 },
      { id: "f2", label: "Plevral efüzyon", category: "Efüzyon", severity: "hafif", keySliceNumber: 30, sliceIndex: 29 },
    ];
    const study = {
      studyUid, patientName: "ANONIM", patientId: `PID-${tag}`, patientAge: "54", patientSex: "F",
      studyDate: "2026-01-10", institution: "TEST", modality: "CT", bodyPart: "CHEST",
      seriesDescription: "BT Toraks", sliceCount: 40,
    };
    const report = {
      mode: "hekim", clinicalInfo: "", technique: "Kontrastsız BT", findingsText: "Sol alt lobda 8 mm nodül. Plevral efüzyon izlendi. Diğer bulgular olağan.",
      impression: "Nodül, efüzyon.", recommendation: "Kontrol.", findingsJson: findings, findingsApproval: {},
      findingsReason: {}, triageLevel: "orta", triageScore: 40, aiModel: "test", engine: "test", modelCard: "",
      keyImageDataUrl: "", institution: "TEST", measurementsText: "",
      findingLinks: [
        { index: 0, text: "Sol alt lobda 8 mm nodül.", findingId: "f1", sliceNumber: 12, matchedBy: "etiket" },
        // Raporda olmayan bulgu + elle «bağ yok» kararı → hedef düşer, elle işareti kalır.
        { index: 1, text: "Plevral efüzyon izlendi.", findingId: "hayalet", sliceNumber: 30, matchedBy: "elle", manual: true },
        { index: 2, text: "Diğer bulgular olağan.", findingId: null, sliceNumber: null, matchedBy: null },
        // Yinelenen indeks ve aşırı uzun metin: yazılmaz / kırpılır.
        { index: 2, text: "yinelenen", findingId: "f1" },
        { index: 3, text: "x".repeat(REPORT_LINK_TEXT_MAX + 120), findingId: "f1", sliceNumber: 12 },
        { index: -4, text: "geçersiz indeks", findingId: "f1" },
      ],
    };

    const req = (url: string, init?: ConstructorParameters<typeof NextRequest>[1]) =>
      new NextRequest(url, { ...init, headers: { "Content-Type": "application/json", cookie: cookie(), ...(init?.headers ?? {}) } });

    // ── 1) Kaydet ──────────────────────────────────────────────────────────
    const save = await POST(req("http://localhost/api/reports", {
      method: "POST", body: JSON.stringify({ study, report }),
    }));
    assert.equal(save.status, 200, `kayıt 200 döner (${save.status})`);
    const saved = (await save.json()) as { reportId: number };
    reportId = saved.reportId;
    assert.ok(reportId > 0, "rapor kimliği döner");

    // ── 2) Satır: yalnız geçerli bağlar, hedef doğrulaması ────────────────
    const row = (await db.select().from(reports).where(eq(reports.id, reportId)).limit(1))[0]!;
    const stored = row.findingLinks as Array<Record<string, unknown>>;
    assert.equal(stored.length, 4, "geçersiz indeks ve yinelenen cümle yazılmaz");
    const byIndex = new Map(stored.map((l) => [l.index, l]));
    assert.equal(byIndex.get(0)!.findingId, "f1", "geçerli bulgu bağı saklanır");
    assert.equal(byIndex.get(1)!.findingId, null, "raporda olmayan bulguya bağ düşer");
    assert.equal(byIndex.get(1)!.manual, true, "elle karar korunur");
    assert.equal(byIndex.get(2)!.text, "Diğer bulgular olağan.", "yinelenen indekste ilk metin kalır");
    assert.equal(String(byIndex.get(3)!.text).length, REPORT_LINK_TEXT_MAX, "uzun cümle sınırda kırpılır");

    // ── 3) Sürüm anlık görüntüsü bağları taşır ────────────────────────────
    const ver = (await db.select().from(reportVersions).where(eq(reportVersions.reportId, reportId)))[0]!;
    const snapshot = JSON.parse(ver.snapshot) as { findingLinks?: unknown[] };
    assert.equal(snapshot.findingLinks?.length, 4, "sürüm anlık görüntüsü bağları taşır");

    // ── 4) GET rapor bağları geri verir ───────────────────────────────────
    const get = (path: string) => new NextRequest(`http://localhost${path}`, { headers: { cookie: cookie() } });
    const got = await GET(get(`/api/reports/${reportId}`), { params: Promise.resolve({ id: String(reportId) }) });
    assert.equal(got.status, 200, "rapor okunur");
    const gotBody = (await got.json()) as { report: { findingLinks: Array<Record<string, unknown>> } };
    assert.equal(gotBody.report.findingLinks.length, 4, "okunan raporda bağlar var");
    assert.equal(gotBody.report.findingLinks.find((l) => l.index === 1)!.manual, true, "elle işareti okunur");

    // ── 5) Yeni sürüm → eski sürüme dönüş bağları geri getirir ────────────
    const second = await POST(req("http://localhost/api/reports", {
      method: "POST",
      body: JSON.stringify({ reportId, action: "save", study, report: { ...report, findingsText: "Sol alt lobda 8 mm nodül.", findingLinks: [] } }),
    }));
    assert.equal(second.status, 200, "ikinci kayıt 200");
    const afterSecond = (await db.select().from(reports).where(eq(reports.id, reportId)).limit(1))[0]!;
    assert.equal((afterSecond.findingLinks as unknown[]).length, 0, "yeni kayıt bağları temizler (bayat bağ taşınmaz)");

    const restored = await RESTORE(req(`http://localhost/api/reports/${reportId}/restore`, {
      method: "POST", body: JSON.stringify({ versionNo: 1 }),
    }), { params: Promise.resolve({ id: String(reportId) }) });
    assert.equal(restored.status, 200, `eski sürüme dönüş 200 (${restored.status})`);
    const afterRestore = (await db.select().from(reports).where(eq(reports.id, reportId)).limit(1))[0]!;
    const restoredLinks = afterRestore.findingLinks as Array<Record<string, unknown>>;
    assert.equal(restoredLinks.length, 4, "geri yükleme bağları getirir");
    assert.equal(restoredLinks.find((l) => l.index === 1)!.findingId, null, "geri yüklemede geçersiz hedef yine düşer");
    assert.equal(restoredLinks.find((l) => l.index === 0)!.findingId, "f1", "geçerli bağ geri gelir");

    console.log("report-links entegrasyonu: PASS (kayıt, hedef doğrulama, kırpma, sürüm, geri yükleme)");
  } finally {
    if (reportId) {
      await db.delete(reportVersions).where(eq(reportVersions.reportId, reportId)).catch(() => {});
      await db.delete(reports).where(eq(reports.id, reportId)).catch(() => {});
    }
    await db.delete(studies).where(eq(studies.studyUid, studyUid)).catch(() => {});
    if (userIds.length) await db.delete(users).where(eq(users.id, userIds[0]!)).catch(() => {});
    await pool.end().catch(() => {});
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
