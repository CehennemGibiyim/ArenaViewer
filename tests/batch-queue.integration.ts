/**
 * Toplu içe aktarma kuyruğu — GERÇEK PostgreSQL + depolama (f-batch).
 *
 *   DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:55432/app_db \
 *   BATCH_QUEUE_INTEGRATION=1 npm run test:batch-queue-integration
 *
 * Kanıtlanan (saf kurallar `tests/batch-lease.test.ts`):
 *   1. iki worker **aynı anda** tur aldığında ögeler kesişmez (çift işleme yok),
 *   2. sonucu yalnız kilit sahibi yazabilir (geç kalan worker başkasının
 *      sonucunu ezmez),
 *   3. bırakılan iş yeniden `pending` olur, başka worker alabilir,
 *   4. `runBatchRound` gerçekten **depoya yazar** (upload ile aynı yol):
 *      `stored_files` satırları oluşur, ikinci tur mükerrer yazmaz,
 *   5. çöken worker'ın süresi dolmuş kilidi devralınır (`staleReclaimed`),
 *   6. çalışma kaydı yoksa dosya uydurma çalışmaya yazılmaz — öge açık hatayla
 *      `failed` (yeniden denenebilir),
 *   7. plan önizlemesi etkin kilitli ögeyi saymaz; `claimedBy`/`leaseActive`
 *      görünür ama payload hiçbir listede dönmez.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { NextRequest } from "next/server";
import { and, eq, inArray, sql } from "drizzle-orm";

async function main() {
  if (process.env.BATCH_QUEUE_INTEGRATION !== "1" || !process.env.DATABASE_URL) {
    console.log("ATLANDI toplu içe aktarma kuyruğu entegrasyonu: BATCH_QUEUE_INTEGRATION=1 ve DATABASE_URL gerekli");
    return;
  }
  process.env.AUTH_MODE = "hesap";
  process.env.SESSION_SECRET ??= "ci-only-signing-secret-not-for-production";
  delete process.env.ACCESS_TOKEN;

  const { db, pool } = await import("../src/db");
  const { users, userSessions, studies, storedFiles } = await import("../src/db/schema");
  const { createSession } = await import("../src/lib/server/sessionStore");
  const { issueSessionCookie, SESSION_COOKIE } = await import("../src/lib/server/session");
  const { fileStorage } = await import("../src/lib/server/storage");
  const repo = await import("../src/lib/server/batchImportRepo");
  const { ingestBatchBytes } = await import("../src/lib/server/batchIngest");
  const { runBatchRound, runManifestOnce } = await import("../scripts/batch-worker");
  const { isRetryableBatchError } = await import("../src/lib/batchImport");
  const batchRoute = await import("../src/app/api/ingest/batch/route");
  const { el, str, uidEl, concat } = await import("../src/lib/dicomWrite");
  const { mkdtempSync, writeFileSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const path = await import("node:path");

  const tag = randomUUID().slice(0, 8);
  const batchId = `batch.it.${tag}`;
  const studyUid = `1.2.826.0.1.3680043.8.499.${Date.now()}.71`;
  const missingUid = `1.2.826.0.1.3680043.8.499.${Date.now()}.72`;
  let studyId = 0;
  const userIds: number[] = [];

  /** dicom-parser'ın kabul ettiği part-10 Explicit VR LE (küçük ama gerçek). */
  const dicom = (i: number, uid = studyUid) => {
    const body = concat([
      str(0x0008, 0x0060, "CS", "CT"),
      uidEl(0x0008, 0x0018, `2.25.${50_000 + i}`),
      str(0x0010, 0x0010, "PN", "TEST^HASTA"),
      str(0x0010, 0x0020, "LO", `BQ-${tag}`),
      uidEl(0x0020, 0x000d, uid),
    ]);
    const meta = concat([uidEl(0x0002, 0x0010, "1.2.840.10008.1.2.1")]);
    const glen = new Uint8Array(4);
    new DataView(glen.buffer).setUint32(0, meta.length, true);
    return concat([new Uint8Array(128), new TextEncoder().encode("DICM"), el(0x0002, 0x0000, "UL", glen), meta, body]);
  };

  try {
    const [study] = await db
      .insert(studies)
      .values({ studyUid, patientName: "TEST^HASTA", patientId: `BQ-${tag}`, modality: "CT", bodyPart: "CHEST", seriesDescription: "toplu", org: "" })
      .returning({ id: studies.id });
    studyId = study!.id;

    // ── Kuyruğa gerçek baytlarla 4 öge ──────────────────────────────────
    const files = [0, 1, 2, 3].map((i) => ({ name: `bq-${tag}-${i}.dcm`, bytes: dicom(i) }));
    const payloads = new Map(files.map((f) => [f.name, f.bytes]));
    const items = files.map((f) => ({ name: f.name, size: f.bytes.byteLength, sha256: "", studyUid }));
    await repo.createBatch(batchId);
    const enq = await repo.enqueueBatchItems(batchId, `bq-rad-${tag}`, items, payloads);
    assert.equal(enq.accepted, 4, "4 öge kuyruğa girdi");
    assert.equal(enq.skippedOversize.length, 0, "payload sınırı aşılmadı");

    const listed = await repo.listBatchItems(batchId);
    assert.equal(listed.length, 4, "liste 4 öge");
    assert.ok(!("payloadCipher" in listed[0]!), "liste payload sızdırmaz");
    const raw = await repo.readBatchPayloadById(listed[0]!.id);
    assert.ok(raw && Buffer.compare(Buffer.from(raw), Buffer.from(payloads.get(listed[0]!.name)!)) === 0, "payload şifreli saklanır, çözülünce baytlar aynı");

    // ── 1) Eşzamanlı iki worker: ögeler kesişmez ────────────────────────
    const [r1, r2] = await Promise.all([
      repo.claimBatchRound(batchId, { workerId: "w1", limit: 10 }),
      repo.claimBatchRound(batchId, { workerId: "w2", limit: 10 }),
    ]);
    const ids1 = new Set(r1.round.map((i) => i.id));
    const ids2 = new Set(r2.round.map((i) => i.id));
    const overlap = [...ids1].filter((id) => ids2.has(id));
    assert.deepEqual(overlap, [], "aynı öge iki worker'a verilmez");
    assert.equal(ids1.size + ids2.size, 4, "iki worker toplam 4 öge sahiplendi");
    assert.ok(r1.round.every((i) => i.claimedBy === "w1"), "w1 kilit sahibi yazılı");
    const claimedAll = [...r1.round, ...r2.round];

    // ── 2) Yalnız kilit sahibi sonuç yazabilir ──────────────────────────
    const first = claimedAll[0]!;
    const hijack = await repo.finishBatchClaim({ id: first.id, workerId: "baska-worker", outcome: "done" });
    assert.equal(hijack.ok, false, "başka worker sonucu yazamaz");
    const stillMine = (await repo.listBatchItems(batchId)).find((i) => i.id === first.id)!;
    assert.equal(stillMine.status, "processing", "öge hâlâ işleniyor");
    assert.equal(stillMine.claimedBy, first.claimedBy, "kilit sahibi değişmedi");

    // ── 3) İş bırakma: yeniden pending ──────────────────────────────────
    for (const it of claimedAll) {
      assert.equal(await repo.releaseBatchClaim(it.id, it.claimedBy!), true, `kilit bırakıldı (${it.id})`);
    }
    const afterRelease = await repo.listBatchItems(batchId);
    assert.ok(afterRelease.every((i) => i.status === "pending" && !i.claimedBy && !i.leaseUntil), "tüm ögeler pending + kilitsiz");

    // ── 4) Gerçek tur: doğrula → depoya yaz → done ──────────────────────
    const round = await runBatchRound(batchId, {
      workerId: "w3",
      ingest: (item, bytes) => ingestBatchBytes({ studyUid: item.studyUid, name: item.name, bytes }),
    });
    assert.equal(round.processed, 4, "4 öge işlendi");
    assert.equal(round.done, 4, "hepsi done");
    assert.equal(round.failed, 0, "hata yok");
    const stored = await db.select({ name: storedFiles.name, size: storedFiles.size, path: storedFiles.path }).from(storedFiles)
      .where(eq(storedFiles.studyId, studyId));
    assert.equal(stored.length, 4, "dört dosya gerçekten depolandı (stored_files)");
    const studyRow = (await db.select({ hasFiles: studies.hasFiles }).from(studies).where(eq(studies.id, studyId)).limit(1))[0];
    assert.equal(studyRow?.hasFiles, true, "çalışmada has_files işaretlendi");
    for (const f of round.done === 4 ? stored : []) {
      const obj = await fileStorage().get(f.path);
      assert.ok(obj && obj.length > 0, "depoda nesne gerçekten var (şifreli)");
    }

    // İkinci tur: iş yok, mükerrer yazım yok
    const again = await runBatchRound(batchId, {
      workerId: "w3",
      ingest: (item, bytes) => ingestBatchBytes({ studyUid: item.studyUid, name: item.name, bytes }),
    });
    assert.equal(again.processed, 0, "ikinci turda işlenen yok");
    assert.equal((await db.select().from(storedFiles).where(eq(storedFiles.studyId, studyId))).length, 4, "mükerrer dosya yok");

    // ── 5) Süresi dolmuş kilit devralınır ───────────────────────────────
    const extra = { name: `bq-${tag}-extra.dcm`, bytes: dicom(9) };
    await repo.enqueueBatchItems(batchId, "test", [{ name: extra.name, size: extra.bytes.byteLength, studyUid }], new Map([[extra.name, extra.bytes]]));
    const claimX = await repo.claimBatchRound(batchId, { workerId: "w4", leaseMs: 60_000 });
    assert.equal(claimX.round.length, 1, "yeni öge sahiplenildi");
    const extraId = claimX.round[0]!.id;
    await db.execute(sql`update batch_import_queue set lease_until = now() - interval '1 minute' where id = ${extraId}`);
    const reclaim = await repo.claimBatchRound(batchId, { workerId: "w5", leaseMs: 60_000 });
    assert.equal(reclaim.staleReclaimed, 1, "süresi dolmuş kilit devralındı");
    assert.equal(reclaim.round[0]?.id, extraId, "devralınan öge aynı");
    assert.equal(reclaim.round[0]?.claimedBy, "w5", "yeni sahip yazıldı");

    // ── 6) Çalışma kaydı yok → dosya uydurma çalışmaya yazılmaz ─────────
    const orphanName = `bq-${tag}-orphan.dcm`;
    const orphanBytes = dicom(11, missingUid);
    await repo.enqueueBatchItems(batchId, "test", [{ name: orphanName, size: orphanBytes.byteLength, studyUid: missingUid }], new Map([[orphanName, orphanBytes]]));
    const orphanRound = await runBatchRound(batchId, {
      workerId: "w6",
      limit: 50,
      ingest: (item, bytes) => ingestBatchBytes({ studyUid: item.studyUid, name: item.name, bytes }),
    });
    const orphanItem = (await repo.listBatchItems(batchId)).find((i) => i.name === orphanName)!;
    assert.equal(orphanItem.status, "failed", "çalışma yoksa öge failed");
    assert.match(orphanItem.lastError, /çalışma kaydı yok/, "neden açık");
    assert.equal(isRetryableBatchError(orphanItem.lastError), true, "çalışma sonradan açılabilir: yeniden denenebilir");
    assert.ok(orphanRound.failed >= 1, "tur hatayı saydı");

    // ── 7) API önizlemesi: etkin kilit sayılmaz, payload dönmez ─────────
    const [u] = await db.insert(users).values({ username: `bq-rad-${tag}`, passwordHash: "-", fullName: "Test", role: "radyolog", active: true }).returning({ id: users.id });
    userIds.push(u!.id);
    const s = await createSession({ userId: u!.id, ttlMs: 3_600_000 });
    const cookie = `${SESSION_COOKIE}=${issueSessionCookie(u!.id, s!.id)}`;
    const planRes = await batchRoute.GET(new NextRequest(`http://localhost/api/ingest/batch?batchId=${batchId}&plan=1&limit=50`, { headers: { cookie } }));
    assert.equal(planRes.status, 200, "plan önizlemesi 200");
    const planBody = (await planRes.json()) as { plan: { count: number; activeLeases: number; staleReclaimed: number } };
    assert.ok(planBody.plan.activeLeases >= 1, "etkin kilit önizlemede sayılır (alınmaz)");
    assert.ok(!JSON.stringify(planBody).includes("payload"), "plan yanıtı payload sızdırmaz");
    const statusRes = await batchRoute.GET(new NextRequest(`http://localhost/api/ingest/batch?batchId=${batchId}`, { headers: { cookie } }));
    const statusBody = (await statusRes.json()) as { items: { name: string; claimedBy: string; leaseActive: boolean }[] };
    assert.ok(statusBody.items.every((i) => !("payloadCipher" in i)), "öge listesi payload sızdırmaz");
    assert.ok(statusBody.items.some((i) => i.claimedBy !== ""), "kilit sahibi görünür");
    assert.equal((await batchRoute.GET(new NextRequest(`http://localhost/api/ingest/batch?batchId=${batchId}&plan=1`, {}))).status, 401, "oturumsuz plan 401");

    // ── 8) CLI yolu: manifest → şifreli payload → gerçek depolama ────────
    const dir = mkdtempSync(path.join(tmpdir(), "atik-bq-"));
    const cliBatch = `batch.cli.${tag}`;
    try {
      const cliBytes = dicom(21);
      writeFileSync(path.join(dir, "cli.dcm"), Buffer.from(cliBytes));
      const manifestPath = path.join(dir, "manifest.json");
      writeFileSync(manifestPath, JSON.stringify({ batchId: cliBatch, items: [{ name: "cli.dcm", path: path.join(dir, "cli.dcm"), studyUid }] }));
      const cli = await runManifestOnce(manifestPath, { workerId: "cli-worker", persist: true });
      assert.equal(cli.accepted, 1, "manifest ögesi kuyruğa girdi");
      assert.equal(cli.round.done, 1, "manifest ögesi depolandı");
      assert.equal((await db.select().from(storedFiles).where(eq(storedFiles.studyId, studyId))).length, 5, "CLI yolu da aynı depoya yazdı");
    } finally {
      rmSync(dir, { recursive: true, force: true });
      await db.execute(sql`delete from batch_import_queue where batch_id = ${cliBatch}`).catch(() => {});
    }

    console.log("PASS toplu kuyruk: eşzamanlı claim → kilit sahibi kontrolü → bırakma → gerçek depolama → devralma → çalışma yok hatası → API.");
  } finally {
    await db.execute(sql`delete from batch_import_queue where batch_id = ${batchId}`).catch(() => {});
    if (studyId) {
      const rows = await db.select({ path: storedFiles.path }).from(storedFiles).where(eq(storedFiles.studyId, studyId)).catch(() => []);
      for (const r of rows) await fileStorage().delete(r.path).catch(() => {});
      await db.delete(storedFiles).where(eq(storedFiles.studyId, studyId)).catch(() => {});
      await db.delete(studies).where(eq(studies.id, studyId)).catch(() => {});
    }
    if (userIds.length) {
      await db.delete(userSessions).where(inArray(userSessions.userId, userIds)).catch(() => {});
      await db.delete(users).where(inArray(users.id, userIds)).catch(() => {});
    }
    await pool.end().catch(() => {});
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
