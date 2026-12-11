/**
 * f-batch kalanı — ortak kuyruk yürütücüsü.
 *
 * Neden test: bu modül iki üretim kuyruğunun (toplu içe aktarma + PACS gönderim)
 * tur döngüsünü tek yerden yönetir. Yanlış çalışırsa (a) içerik reddi olan bir
 * nesne sonsuza dek yeniden denenir, (b) tek bozuk öge tüm kuyruğu durdurur,
 * (c) vazgeçilen öge sessizce silinir. Test bu üçünü ve **mevcut politikaların
 * birebir korunduğunu** kilitler.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { MAX_BATCH_ATTEMPTS, batchRetryDelayMs, isRetryableBatchError } from "../src/lib/batchImport";
import { MAX_STOW_ATTEMPTS, stowRetryDelayMs, isRetryableStowError } from "../src/lib/server/stowQueue";
import {
  batchImportPolicy, dueItems, runQueueRound, stowPolicy, verdict, type RetryPolicy,
} from "../src/lib/queueRunner";

let pass = 0;
const ok = (c: boolean, m: string) => { if (c) { pass++; console.log(`PASS ${m}`); } else { console.error(`FAIL ${m}`); process.exitCode = 1; } };

const BATCH: RetryPolicy = batchImportPolicy({ isRetryable: isRetryableBatchError, maxAttempts: MAX_BATCH_ATTEMPTS, delayMs: batchRetryDelayMs });
const STOW: RetryPolicy = stowPolicy({ isRetryable: isRetryableStowError, maxAttempts: MAX_STOW_ATTEMPTS, delayMs: stowRetryDelayMs });

const item = (id: number, attempts = 0) => ({ id, attempts });

// ── 1. verdict: üç durum, politika farkı korunur ──
ok(verdict(BATCH, item(1), null) === "ok", "hata yok → ok");
ok(verdict(BATCH, item(1, 0), "DICOM dosyası parse edilemedi") === "give-up", "geçersiz DICOM yeniden denenmez");
ok(verdict(BATCH, item(1, 0), "ağ hatası: ECONNRESET") === "retry", "ağ hatası yeniden denenir");
ok(verdict(STOW, item(1, 0), "PACS reddetti (0008,1198) SOP") === "give-up", "içerik reddi (stow) yeniden denenmez");
ok(verdict(STOW, item(1, 0), "HTTP 401 (401) Unauthorized") === "give-up", "401 kalıcı (stow)");
ok(verdict(STOW, item(1, 0), "HTTP 503 (503) Service Unavailable") === "retry", "5xx yeniden denenir (stow)");
ok(verdict(BATCH, item(1, MAX_BATCH_ATTEMPTS - 1), "ağ hatası") === "give-up", "son denemede vazgeçer (batch)");
ok(verdict(BATCH, item(1, MAX_BATCH_ATTEMPTS - 2), "ağ hatası") === "retry", "son denemeden önce tekrar dener");
ok(verdict(STOW, item(1, MAX_STOW_ATTEMPTS - 1), "HTTP 500 (500)") === "give-up", "stow sınırında vazgeçer");
ok(MAX_BATCH_ATTEMPTS === 6 && MAX_STOW_ATTEMPTS === 8, "vazgeçme eşikleri kuyruğa özgü korunur (6 / 8)");

// ── 2. Politika nesneleri kuyruğun gerçek fonksiyonlarını taşır ──
ok(BATCH.name === "Toplu içe aktarma" && STOW.name === "PACS gönderim kuyruğu", "politika adları ayrı");
ok(batchRetryDelayMs(0) === 20_000 && stowRetryDelayMs(0) === 30_000, "backoff tabanları farklı ve korunur (20 sn / 30 sn)");
ok(batchRetryDelayMs(20) === 600_000 && stowRetryDelayMs(20) === 3_600_000, "backoff tavanları korunur (10 dk / 1 saat)");
ok(BATCH.delayMs(2) === batchRetryDelayMs(2) && STOW.delayMs(2) === stowRetryDelayMs(2), "politika gecikmeyi doğrudan delege eder");

// ── 3. Tur: başarı + yeniden deneme + vazgeçme karışık ──
async function round1() {
  const items = [item(1), item(2), item(3)];
  const errors: Record<number, string> = { 2: "ağ hatası: timeout", 3: "DICOM dosyası okunamadı" };
  const seen = { ok: [] as number[], retry: [] as number[], giveUp: [] as number[] };
  const rep = await runQueueRound(items, BATCH, {
    run: async (it) => errors[it.id] ?? null,
    onOk: async (it) => { seen.ok.push(it.id); },
    onRetry: async (it) => { seen.retry.push(it.id); },
    onGiveUp: async (it) => { seen.giveUp.push(it.id); },
    now: () => 1_000_000,
  });
  ok(rep.tried === 3 && rep.ok.length === 1 && rep.retried.length === 1 && rep.gaveUp.length === 1, `üç öge üç ayrı sonuç (${rep.summary})`);
  ok(seen.ok[0] === 1 && seen.retry[0] === 2 && seen.giveUp[0] === 3, "geri bildirimler doğru ögeye gitti");
  ok(rep.nextDueAt === 1_000_000 + batchRetryDelayMs(1), `sonraki deneme zamanı backoff ile (${rep.nextDueAt})`);
  ok(rep.crashed.length === 0 && !rep.stopped, "beklenmeyen hata/duraklatma yok");
  ok(rep.summary.includes("1/3 başarılı") && rep.summary.includes("vazgeçildi"), `özet sayıları yazar (${rep.summary})`);
}

// ── 4. Tek bozuk öge turu durdurmaz ──
async function round2() {
  const items = [item(1), item(2), item(3)];
  const rep = await runQueueRound(items, BATCH, {
    run: async (it) => { if (it.id === 1) throw new Error("beklenmeyen çökme"); return null; },
  });
  ok(rep.ok.length === 2 && rep.crashed.length === 1, `çöken öge turu durdurmaz (${rep.ok.length} başarılı, ${rep.crashed.length} çökme)`);
  ok(rep.crashed[0].item.id === 1 && rep.crashed[0].error.includes("çökme"), "çökme raporlanır, yutulmaz");
  ok(rep.summary.includes("beklenmeyen hata"), `özet çökmeyi yazar (${rep.summary})`);
  ok(rep.retried.length === 1 && rep.retried[0].id === 1, "çökme sınıflandırmaya girer; sınırda durur, kaybolmaz");
}

// ── 5. Duraklatma: öge sınırında, kalanlar skipped ──
async function round3() {
  const items = [item(1), item(2), item(3), item(4)];
  let calls = 0;
  const rep = await runQueueRound(items, BATCH, {
    run: async () => null,
    shouldStop: () => calls++ >= 2,
  });
  ok(rep.tried === 2 && rep.skipped.length === 2, `yarıda durunca kalanlar sonraki tura (${rep.tried} denendi, ${rep.skipped.length} bırakıldı)`);
  ok(rep.stopped === true && rep.skipped.map((s) => s.id).join(",") === "3,4", "bırakılan ögeler sırayı korur");
  ok(rep.summary.includes("sonraki tura bırakıldı"), `özet duraklatmayı yazar (${rep.summary})`);
  const none = await runQueueRound([], BATCH, { run: async () => null });
  ok(none.tried === 0 && none.summary.includes("denenecek öge yok"), `boş tur dürüst (${none.summary})`);
}

// ── 6. dueItems: iki kuyruğun kuralları ──
{
  const now = 10_000_000;
  const rows = [
    { id: 1, attempts: 0, lastAttemptAt: null },
    { id: 2, attempts: 1, lastAttemptAt: new Date(now - 1000) },
    { id: 3, attempts: 1, lastAttemptAt: new Date(now - 25_000) },
    { id: 4, attempts: MAX_BATCH_ATTEMPTS, lastAttemptAt: null },
  ];
  const due = dueItems(rows, BATCH, now).map((r) => r.id);
  ok(due.join(",") === "1", `batch: 25 sn bekleyen henüz due değil (backoff 40 sn) — yalnız denenmemiş (${due.join(",")})`);
  ok(dueItems(rows, BATCH, now + 20_000).map((r) => r.id).includes(3), "batch: 40 sn dolunca due");
  const dueStow = dueItems(rows, STOW, now).map((r) => r.id);
  ok(dueStow.join(",") === "1,4", `stow: batch eşiği (6) stow için tükenmiş değil — 4 yine due (${dueStow.join(",")})`);
  ok(!dueItems([{ id: 5, attempts: MAX_STOW_ATTEMPTS, lastAttemptAt: null }], STOW, now).length, "stow: kendi eşiğini aşan öge due değil");
  ok(dueItems(rows, STOW, now + 40_000).map((r) => r.id).includes(3), "stow: 60 sn dolunca due");
}

// ── 7. Vazgeçme sayacı artmaz (sessiz silme yok) ──
async function round4() {
  const calls: string[] = [];
  const rep = await runQueueRound([item(9, MAX_BATCH_ATTEMPTS - 1)], BATCH, {
    run: async () => "ağ hatası: ETIMEDOUT",
    onGiveUp: async (it) => { calls.push(`give-up:${it.id}:${it.attempts}`); },
    onRetry: async () => { calls.push("retry"); },
  });
  ok(rep.gaveUp.length === 1 && calls[0] === `give-up:9:${MAX_BATCH_ATTEMPTS - 1}`, "vazgeçme geri bildirimi orijinal deneme sayısıyla");
  ok(!calls.includes("retry"), "vazgeçilen öge için yeniden deneme bildirimi yok");
}

// ── 8. Mevcut kuyruk davranışı DEĞİŞMEDİ (regresyon kapısı) ──
{
  // batchImport.ts ve stowQueue.ts kendi fonksiyonlarını korumalı; ortak yürütücü
  // onların yerine geçmez, yalnız döngüyü paylaşır.
  const batch = readFileSync(new URL("../src/lib/batchImport.ts", import.meta.url), "utf8");
  const stow = readFileSync(new URL("../src/lib/server/stowQueue.ts", import.meta.url), "utf8");
  for (const fn of ["isRetryableBatchError", "batchRetryDelayMs", "MAX_BATCH_ATTEMPTS", "planBatchRoundDetailed"]) {
    ok(batch.includes(`export function ${fn}`) || batch.includes(`export const ${fn}`), `batchImport.ts ${fn} korunur`);
  }
  for (const fn of ["isRetryableStowError", "stowRetryDelayMs", "MAX_STOW_ATTEMPTS"]) {
    ok(stow.includes(`export function ${fn}`) || stow.includes(`export const ${fn}`), `stowQueue.ts ${fn} korunur`);
  }
  // Varsayılan politikayla kimse yanlışlıkla "her hata yeniden denenir" diyemez.
  const src = readFileSync(new URL("../src/lib/queueRunner.ts", import.meta.url), "utf8");
  ok(/isRetryable: \(/.test(src), "politika dışarıdan verilir (varsayılan yok)");
  ok(!/export const DEFAULT_POLICY|isRetryable: \(\) => true/.test(src), "«her hata yeniden denenir» varsayılanı yok");
  ok(/shouldStop/.test(src) && /skipped/.test(src), "duraklatma sözleşmesi bildirilir");
}

// ── 9. Defter tutma hatası (kilit yarışı) turu durdurmaz, başarı sayılmaz ──
async function round5() {
  const rep = await runQueueRound([item(1), item(2), item(3)], BATCH, {
    run: async () => null,
    onOk: async (it) => { if (it.id === 2) throw new Error("Kilit yarışı kaybedildi"); },
  });
  ok(rep.ok.map((o) => o.id).join(",") === "1,3", `kilit yarışını kaybeden öge done sayılmaz (${rep.ok.map((o) => o.id).join(",")})`);
  ok(rep.crashed.length === 1 && rep.crashed[0].item.id === 2, "defter hatası crashed altında raporlanır");
  ok(rep.tried === 3, "tur tüm ögeleri denedi (durmadı)");
}

void round1().then(round2).then(round3).then(round4).then(round5).then(() => {
  assert.equal(MAX_BATCH_ATTEMPTS > 0 && MAX_STOW_ATTEMPTS > 0, true);
  console.log(`\nOrtak kuyruk yürütücüsü testleri geçti (${pass} doğrulama).`);
});
