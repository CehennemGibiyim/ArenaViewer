/**
 * Toplu içe aktarma tur planlaması — adet + bayt bütçesi (f-batch).
 * Çalıştırma: npm run test:batch-round
 */
import { planBatchRoundDetailed, planNextBatchRound, type BatchItemView } from "../src/lib/batchImport";

let ok = 0;
function assert(name: string, cond: boolean) {
  if (!cond) throw new Error(`FAIL: ${name}`);
  ok += 1;
}

const now = Date.UTC(2026, 0, 1, 12, 0, 0);
const mk = (id: number, over: Partial<BatchItemView> = {}): BatchItemView => ({
  id,
  name: `dosya-${id}.dcm`,
  size: 100,
  sha256: `sha${id}`,
  studyUid: `1.2.${id}`,
  modality: "CT",
  status: "pending",
  attempts: 0,
  lastError: "",
  lastAttemptAt: null,
  createdAt: new Date(now),
  ...over,
});

// --- temel: adet sınırı ---
const items = Array.from({ length: 10 }, (_, i) => mk(i + 1));
const def = planBatchRoundDetailed(items);
assert("tüm ögeler sığar", def.round.length === 10 && def.truncatedBy === null);
assert("bayt toplamı", def.bytes === 1000);
assert("deferred 0", def.deferred === 0);
const lim = planBatchRoundDetailed(items, { limit: 3 });
assert("adet sınırı uygulanır", lim.round.length === 3 && lim.truncatedBy === "adet");
assert("deferred kalan", lim.deferred === 7);
assert("imleç son id", lim.nextCursor === 3);
assert("durum kopyada processing", lim.round.every((r) => r.status === "processing"));
assert("girdi dizisi değişmez", items[0].status === "pending");

// --- bayt bütçesi ---
const big = Array.from({ length: 5 }, (_, i) => mk(i + 1, { size: 400 }));
const byBytes = planBatchRoundDetailed(big, { maxBytes: 1000 });
assert("bayt bütçesi keser", byBytes.round.length === 2 && byBytes.truncatedBy === "bayt");
assert("bayt toplamı bütçeyi aşmaz", byBytes.bytes <= 1000);
assert("kalan ögeler ertelenir", byBytes.deferred === 3);
const exact = planBatchRoundDetailed(big, { maxBytes: 1200 });
assert("tam bütçe sığar", exact.round.length === 3 && exact.bytes === 1200);

// --- tek başına büyük öge kilitlemez ---
const huge = [mk(1, { size: 5000 }), mk(2, { size: 100 })];
const over = planBatchRoundDetailed(huge, { maxBytes: 1000 });
assert("büyük öge tek başına alınır", over.round.length === 1 && over.round[0].id === 1);
assert("büyük öge işaretlenir", over.oversized === "dosya-1.dcm");
assert("büyük öge sonrası tur kesilir", over.truncatedBy === "bayt");
assert("büyük öge bütçeyi aşsa da bayt yazılır", over.bytes === 5000);

// --- imleç / dönme ---
const cur = planBatchRoundDetailed(items, { limit: 3, cursorId: 5 });
assert("imleç sonrası başlar", cur.round[0].id === 6 && cur.nextCursor === 8);
const wrap = planBatchRoundDetailed(items, { limit: 5, cursorId: 8 });
assert("imleç sonda başa döner", wrap.round.length === 5 && wrap.round[0].id === 9 && wrap.round.map((r) => r.id).join(",") === "9,10,1,2,3");
const all = planBatchRoundDetailed(items, { limit: 20, cursorId: 4 });
assert("dönme tüm ögeleri kapsar", all.round.length === 10 && new Set(all.round.map((r) => r.id)).size === 10);

// --- due failed önce gelir ---
const retry = [
  mk(10, { status: "failed", lastError: "ağ hatası (502)", attempts: 1, lastAttemptAt: new Date(now - 5 * 60_000) }),
  mk(1),
  mk(2, { status: "failed", lastError: "DICOM parse hatası: bozuk" }), // kalıcı
  mk(3, { status: "failed", lastError: "zaman aşımı", attempts: 1, lastAttemptAt: new Date(now) }), // backoff dolmadı
];
const mixed = planBatchRoundDetailed(retry, { now });
assert("due failed önce", mixed.round[0].id === 10);
assert("kalıcı hata turda yok", !mixed.round.some((r) => r.id === 2));
assert("backoff dolmamış yok", !mixed.round.some((r) => r.id === 3));
assert("pending de turda", mixed.round.some((r) => r.id === 1));

// --- geriye dönük uyum: planNextBatchRound aynı sonucu verir ---
const compat = planNextBatchRound(items, { limit: 4, now });
assert("eski fonksiyon aynı", compat.length === 4 && compat.map((c) => c.id).join(",") === "1,2,3,4");

// --- boş kuyruk / uç değerler ---
const empty = planBatchRoundDetailed([]);
assert("boş kuyruk", empty.round.length === 0 && empty.deferred === 0 && empty.nextCursor === null);
const zeroSize = planBatchRoundDetailed([mk(1, { size: 0 }), mk(2, { size: 0 })], { maxBytes: 1 });
assert("boyut 0 kabul edilir", zeroSize.round.length === 2);
const negLimit = planBatchRoundDetailed(items, { limit: -5 });
assert("negatif limit 1'e çekilir", negLimit.round.length === 1);

console.log(`batch-round: ${ok} assert OK`);
