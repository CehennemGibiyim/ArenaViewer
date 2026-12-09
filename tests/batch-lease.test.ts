/**
 * Toplu içe aktarma — çoklu worker kilidi (lease) saf kuralları (f-batch).
 *   npm run test:batch-lease
 *
 * Kapsam: kilit etkinliği, uygunluk (pending / backoff'u dolmuş failed /
 * süresi dolmuş processing), sahiplenme alanları, tur planının kilitli ögeleri
 * dışlaması, çöken worker'ın devralınması, ilerleme sayaçları, görünüm alanları.
 */
import assert from "node:assert/strict";
import {
  DEFAULT_BATCH_LEASE_MS,
  applyBatchClaim,
  batchProgressSummary,
  isBatchItemEligible,
  leaseIsActive,
  planBatchRoundDetailed,
  publicBatchItem,
  type BatchItemView,
} from "../src/lib/batchImport";

let n = 0;
const ok = (cond: unknown, msg: string) => { assert.ok(cond, msg); n++; };
const eq = (a: unknown, b: unknown, msg: string) => { assert.deepEqual(a, b, msg); n++; };

const T0 = Date.parse("2026-03-01T10:00:00Z");
const mk = (p: Partial<BatchItemView> & { id: number }): BatchItemView => ({
  name: `f${p.id}.dcm`,
  size: 100,
  sha256: "",
  studyUid: "",
  modality: "CT",
  status: "pending",
  attempts: 0,
  lastError: "",
  lastAttemptAt: null,
  createdAt: new Date(T0),
  claimedBy: "",
  leaseUntil: null,
  ...p,
});

// ── leaseIsActive ────────────────────────────────────────────────────────
ok(!leaseIsActive(mk({ id: 1 }), T0), "pending öge kilitli değil");
ok(leaseIsActive(mk({ id: 2, status: "processing", claimedBy: "w1", leaseUntil: new Date(T0 + 60_000) }), T0), "gelecekteki kilit etkin");
ok(!leaseIsActive(mk({ id: 3, status: "processing", claimedBy: "w1", leaseUntil: new Date(T0 - 1) }), T0), "süresi dolmuş kilit etkin değil");
ok(leaseIsActive(mk({ id: 4, status: "processing", lastAttemptAt: new Date(T0 - 1_000) }), T0), "kilitsiz processing son denemeden beri kısa süre etkin");
ok(!leaseIsActive(mk({ id: 5, status: "processing", lastAttemptAt: new Date(T0 - DEFAULT_BATCH_LEASE_MS - 1) }), T0), "kilitsiz processing süre dolunca devralınabilir");
ok(!leaseIsActive(mk({ id: 6, status: "done", claimedBy: "w1", leaseUntil: new Date(T0 + 60_000) }), T0), "done öge kilit taşımaz");

// ── isBatchItemEligible ──────────────────────────────────────────────────
ok(isBatchItemEligible(mk({ id: 1 }), T0), "pending uygun");
const due = mk({ id: 2, status: "failed", lastError: "HTTP 500 (500)", attempts: 1, lastAttemptAt: new Date(T0 - 60_000) });
ok(isBatchItemEligible(due, T0), "backoff'u dolmuş ağ hatası uygun");
ok(!isBatchItemEligible({ ...due, lastAttemptAt: new Date(T0) }, T0), "backoff dolmamışsa uygun değil");
const invalid = mk({ id: 3, status: "failed", lastError: "DICOM parse hatası", attempts: 1 });
ok(!isBatchItemEligible(invalid, T0), "geçersiz DICOM yeniden denenmez");
ok(!isBatchItemEligible(mk({ id: 4, status: "processing", claimedBy: "w1", leaseUntil: new Date(T0 + 60_000) }), T0), "etkin kilitli öge uygun değil");
ok(isBatchItemEligible(mk({ id: 5, status: "processing", claimedBy: "w1", leaseUntil: new Date(T0 - 60_000) }), T0), "süresi dolmuş kilit uygun");
ok(!isBatchItemEligible(mk({ id: 6, status: "done" }), T0), "done uygun değil");

// ── applyBatchClaim ──────────────────────────────────────────────────────
const claimed = applyBatchClaim(mk({ id: 7 }), "worker-a", new Date(T0), 30_000);
eq(claimed.status, "processing", "sahiplenme durumu processing");
eq(claimed.claimedBy, "worker-a", "kilit sahibi yazılır");
eq(claimed.leaseUntil?.toISOString(), new Date(T0 + 30_000).toISOString(), "kilit bitişi = now + lease");
eq(claimed.attempts, 0, "sahiplenme deneme sayısını artırmaz (yalnız sonuç artırır)");

// ── planBatchRoundDetailed: kilitli ögeler ───────────────────────────────
{
  const items = [
    mk({ id: 1 }),
    mk({ id: 2, status: "processing", claimedBy: "w1", leaseUntil: new Date(T0 + 60_000) }),
    mk({ id: 3, status: "processing", claimedBy: "w2", leaseUntil: new Date(T0 - 60_000) }),
    mk({ id: 4 }),
  ];
  const plan = planBatchRoundDetailed(items, { now: T0, workerId: "w3", leaseMs: 10_000 });
  eq(plan.round.map((i) => i.id), [1, 4, 3], "etkin kilit atlanır, süresi dolmuş sona eklenir");
  eq(plan.activeLeases, 1, "etkin kilit sayısı raporlanır");
  eq(plan.staleReclaimed, 1, "devralınan öge sayısı raporlanır");
  ok(plan.round.every((i) => i.claimedBy === "w3"), "tur ögeleri bu worker adına sahiplenilir");
  ok(plan.round.every((i) => i.leaseUntil && i.leaseUntil.getTime() === T0 + 10_000), "kilit bitişleri aynı");
  const noWorker = planBatchRoundDetailed(items, { now: T0 });
  eq(noWorker.round.map((i) => i.id), [1, 4, 3], "worker verilmese de kilitli ögeler alınmaz (önizleme)");
  ok(noWorker.round.every((i) => !i.claimedBy || i.claimedBy !== "plan"), "önizleme yeni kilit sahibi atamaz");
  eq(noWorker.round.find((i) => i.id === 3)?.claimedBy, "w2", "önizlemede eski kilit sahibi görünür (devralınmadı)");
  const limited = planBatchRoundDetailed(items, { now: T0, limit: 1, workerId: "w3" });
  eq(limited.round.length, 1, "adet sınırı uygulanır");
  eq(limited.truncatedBy, "adet", "kesen sınır adet");
}

// ── İlerleme: kilitli / devralınabilir ───────────────────────────────────
{
  const items = [
    mk({ id: 1, status: "processing", claimedBy: "w1", leaseUntil: new Date(T0 + 60_000) }),
    mk({ id: 2, status: "processing", claimedBy: "w2", leaseUntil: new Date(T0 - 60_000) }),
    mk({ id: 3, status: "processing", claimedBy: "", lastAttemptAt: new Date(T0 - 1_000) }),
    mk({ id: 4, status: "done" }),
  ];
  const s = batchProgressSummary(items, T0);
  eq(s.processing, 3, "üç processing");
  eq(s.leased, 2, "iki etkin kilit (biri kilitsiz ama taze)");
  eq(s.reclaimable, 1, "bir devralınabilir");
  eq(s.percent, 25, "yalnız done+failed tamamlanmış sayılır");
}

// ── Görünüm alanları ─────────────────────────────────────────────────────
{
  const item = mk({ id: 9, status: "processing", claimedBy: "pod-7", leaseUntil: new Date(T0 + 5_000) });
  const pub = publicBatchItem(item, T0);
  eq(pub.claimedBy, "pod-7", "görünüm kilit sahibini taşır");
  ok(pub.leaseActive === true, "görünüm kilidin etkinliğini söyler");
  ok(typeof pub.leaseExpiresAt === "string", "görünüm kilit bitişini ISO verir");
  ok(!("payloadCipher" in pub), "görünüm payload sızdırmaz");
  const expired = publicBatchItem({ ...item, leaseUntil: new Date(T0 - 1) }, T0);
  ok(expired.leaseActive === false, "süresi dolmuş kilit görünür");
}

console.log(`batch-lease: ${n} assert OK`);
