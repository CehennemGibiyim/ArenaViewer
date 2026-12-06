/**
 * DRL onay kuyruğu — saf kurallar.
 *
 * Kanıtlanan: yalnız `bekliyor` sürümler kuyruğa girer, sıra **en eskiden
 * yeniye**, yaş gün cinsinden ve gelecek tarih negatife düşmez, `mine/others`
 * ayrımı `canApproveDrl` ile aynı kuralı kullanır (kendi kaydı onaylanamaz),
 * 3 gün eşiği «gecikmiş» sayar, liste kırpılırken sayaç tam kalır ve özet
 * metni «0 bekliyor» gürültüsü üretmez.
 */
import assert from "node:assert/strict";
import { buildDrlQueue, drlQueueNote, DRL_QUEUE_ITEM_LIMIT, DRL_QUEUE_STALE_DAYS } from "../src/lib/doseDrlQueue";
import type { DrlHistoryRow } from "../src/lib/doseDrl";

let n = 0;
const ok = (c: boolean, m: string) => { assert.ok(c, m); n++; };

const NOW = Date.parse("2026-05-20T12:00:00.000Z");
const daysAgo = (d: number) => new Date(NOW - d * 86_400_000).toISOString();

const row = (
  id: number,
  savedAt: string,
  savedById: number,
  status: DrlHistoryRow["status"] = "bekliyor",
  changeCount = 1
): DrlHistoryRow => ({
  id,
  scope: "kurum",
  status,
  savedById,
  savedByName: `kullanıcı-${savedById}`,
  entries: [{ region: "chest", dlp: 900 }],
  changes: [{ region: "chest", field: "dlp", from: 1000, to: 900 }],
  changeCount,
  savedAt,
});

// ── 1) Boş kuyruk ──
const bos = buildDrlQueue([], { actorId: 7, now: NOW });
ok(bos.pending === 0 && bos.mine === 0 && bos.others === 0, "boş kuyrukta sayaçlar 0");
ok(bos.items.length === 0 && bos.oldestAt === null && bos.oldestDays === 0, "boş kuyrukta en eski yok");
ok(drlQueueNote(bos) === null, "boş kuyruk için not üretilmez");

// ── 2) Yalnız bekleyenler; onaylı/reddedilmiş kuyrukta kalmaz ──
const karisik = buildDrlQueue(
  [row(1, daysAgo(1), 3, "onaylandi"), row(2, daysAgo(2), 3, "reddedildi"), row(3, daysAgo(1), 3)],
  { actorId: 7, now: NOW }
);
ok(karisik.pending === 1, "onaylı/reddedilmiş sürüm kuyruğa girmez");
ok(karisik.items.every((i) => i.id !== 1 && i.id !== 2), "kuyrukta yalnız bekleyen satır");

// ── 3) Sıra en eskiden yeniye + yaş ──
const sira = buildDrlQueue([row(10, daysAgo(1), 5), row(11, daysAgo(9), 5), row(12, daysAgo(4), 5)], { actorId: 7, now: NOW });
ok(sira.items.map((i) => i.id).join(",") === "11,12,10", "en eski önce gelir");
ok(sira.oldestDays === 9 && sira.oldestAt === daysAgo(9), "en eski yaş/tarih doğru");
ok(sira.items[0].ageDays === 9 && sira.items[2].ageDays === 1, "satır yaşları gün cinsinden");

// ── 4) mine / others: kendi kaydı onaylanamaz ──
const sahiplik = buildDrlQueue([row(20, daysAgo(2), 5), row(21, daysAgo(2), 7)], { actorId: 7, now: NOW });
ok(sahiplik.mine === 1 && sahiplik.others === 1, "yalnız başkasının sürümü «mine»");
const kendi = sahiplik.items.find((i) => i.id === 21)!;
ok(kendi.bySelf && !kendi.canApprove, "kendi sürümü onaylanamaz");
ok(/Kendi kaydettiğiniz/.test(kendi.blockedReason ?? ""), "kendi sürümü için gerekçe metni");
const baskasi = sahiplik.items.find((i) => i.id === 20)!;
ok(baskasi.canApprove && !baskasi.bySelf && baskasi.blockedReason === undefined, "başkasının sürümü onaylanabilir");
// Kaydedeni bilinmeyen (0) sürüm onaylanabilir — kimlik uydurulmaz ama kilit de kurulmaz.
ok(buildDrlQueue([row(22, daysAgo(1), 0)], { actorId: 7, now: NOW }).mine === 1, "kaydedeni bilinmeyen sürüm onaylanabilir");

// ── 5) Gecikme eşiği ──
const esik = buildDrlQueue([row(30, daysAgo(DRL_QUEUE_STALE_DAYS), 5), row(31, daysAgo(DRL_QUEUE_STALE_DAYS - 1), 5)], {
  actorId: 7, now: NOW,
});
ok(esik.stale === 1, "tam eşik günü gecikmiş sayılır, bir gün altı sayılmaz");
ok(esik.items.find((i) => i.id === 30)!.stale && !esik.items.find((i) => i.id === 31)!.stale, "satır bazında gecikme bayrağı");

// ── 6) Gelecek tarih negatife düşmez ──
const gelecek = buildDrlQueue([row(40, new Date(NOW + 3 * 86_400_000).toISOString(), 5)], { actorId: 7, now: NOW });
ok(gelecek.items[0].ageDays === 0 && gelecek.items[0].ageHours === 0, "gelecek tarihli satır 0 yaşında");

// ── 7) Liste kırpılır, sayaç tam kalır ──
const cok = Array.from({ length: DRL_QUEUE_ITEM_LIMIT + 5 }, (_, k) => row(100 + k, daysAgo(k + 1), 5));
const kirpik = buildDrlQueue(cok, { actorId: 7, now: NOW });
ok(kirpik.pending === DRL_QUEUE_ITEM_LIMIT + 5, "sayaç tüm bekleyenleri sayar");
ok(kirpik.items.length === DRL_QUEUE_ITEM_LIMIT, "liste sabit sınırla kırpılır");
ok(kirpik.items[0].id === 100 + DRL_QUEUE_ITEM_LIMIT + 4, "kırpma en eskiden başlar");
ok(kirpik.items[kirpik.items.length - 1].id === 105, "kırpma en yeniyi dışarıda bırakır");

// ── 8) Mod taşınır, verilmezse alan yok ──
ok(buildDrlQueue([], { actorId: 7, now: NOW, mode: "zorunlu" }).mode === "zorunlu", "politika modu taşınır");
ok(buildDrlQueue([], { actorId: 7, now: NOW }).mode === undefined, "mod verilmezse uydurulmaz");

// ── 9) Özet metni ──
const not1 = drlQueueNote(sira);
ok(!!not1 && not1.includes("3 DRL sürümü onay bekliyor"), "not bekleyen sayısını yazar");
ok(!!not1 && not1.includes("en eskisi 9 gündür bekliyor"), "not en eski yaşı yazar");
const not2 = drlQueueNote(buildDrlQueue([row(50, daysAgo(1), 5)], { actorId: 7, now: NOW }));
ok(!!not2 && !not2.includes("gündür"), "gecikme yoksa yaş cümlesi eklenmez");
const not3 = drlQueueNote(sahiplik);
ok(!!not3 && not3.includes("1 tanesini siz onaylayabilirsiniz"), "not onaylayabileceğimizi söyler");
const not4 = drlQueueNote(buildDrlQueue([row(51, daysAgo(1), 7)], { actorId: 7, now: NOW }));
ok(!!not4 && not4.includes("ikinci kişi gerekli"), "onaylayamıyorsak ikinci kişi gerektiğini söyler");

// ── 10) Bozuk tarih: satır kaybolmaz, yaşı 0 ──
const bozuk = buildDrlQueue([row(60, "bozuk-tarih", 5)], { actorId: 7, now: NOW });
ok(bozuk.pending === 1 && bozuk.items[0].ageDays === 0, "tarihi okunamayan satır kuyrukta 0 yaşla görünür");

console.log(`PASS DRL onay kuyruğu: ${n} madde (bekleyen süzme, yaş/sıra, mine-others, gecikme eşiği, kırpma, not metni).`);
