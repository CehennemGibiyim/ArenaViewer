/**
 * g-audit-export — saklama politikasının silme **planı** (DICOM değil, DDL değil).
 *
 * Test üç şeyi kilitler:
 *  1. **Fail-closed:** politika kapalıysa ya da arşiv kanıtı eksikse hiçbir ay
 *     `silinebilir` değildir; betik üretilmez, `DROP` yazılmaz.
 *  2. **Eşik matematiği:** ay ortasında düşen eşik o ayı kilitler (`kismi-ay`),
 *     ay sınırındaki eşik bir önceki ayı serbest bırakır — UTC üzerinden.
 *  3. **Güvenli kimlik + imza:** tablo/şema adları beyaz listeye uymazsa
 *     varsayılana düşer; plan özeti/imzası betiği ve kapsamı bağlar (oynama yakalanır).
 */
import {
  monthOf, nextMonth, monthStart, partitionName, planPurge, purgeConfig, planDigest,
  signPlan, verifyPlanSignature,
  type ArchivedMonthPart, type PurgeConfig,
} from "../src/lib/auditPurgePlan";

let failed = 0;
const ok = (cond: boolean, msg: string) => {
  if (cond) console.log(`PASS ${msg}`);
  else { failed++; console.error(`FAIL ${msg}`); }
};

const cfg: PurgeConfig = { days: 365, schema: "public", table: "audit_logs", detachSchema: "audit_cold" };
const NOW = new Date("2026-12-10T09:00:00.000Z");
const v = (name: string, rows: number): ArchivedMonthPart => ({ name, firstId: 1, lastId: 2, rows, verified: true });

// ── 1. Ay yardımcıları (UTC, sınırlar) ──
ok(monthOf("2026-03-31T23:59:59.999Z") === "2026-03", "monthOf: ay sonu gecesi aynı aya düşer (UTC)");
ok(monthOf(new Date("2026-01-01T00:00:00Z")) === "2026-01", "monthOf: Date nesnesi kabul edilir");
ok(monthOf("bozuk") === "", "monthOf: geçersiz tarih boş döner (patlamaz)");
ok(nextMonth("2026-12") === "2027-01", "nextMonth: yıl dönümü");
ok(nextMonth("2026-13") === "", "nextMonth: 13. ay reddedilir");
ok(nextMonth("çöp") === "", "nextMonth: biçimsiz girdi reddedilir");
ok(monthStart("2026-02")?.toISOString() === "2026-02-01T00:00:00.000Z", "monthStart: ayın ilk anı UTC");
ok(monthStart("2026-00") === null, "monthStart: 0. ay reddedilir");
ok(partitionName("audit_logs", "2026-03") === "audit_logs_2026_03", "partitionName: tablo_YYYY_MM");
ok(partitionName("Audit; DROP TABLE x", "2026-03") === "", "partitionName: güvensiz tablo adı reddedilir");

// ── 2. Yapılandırma beyaz listesi ──
const bad = purgeConfig({ AUDIT_RETENTION_DAYS: "365", AUDIT_PARTITION_TABLE: "audit_logs; DROP TABLE users", AUDIT_PARTITION_SCHEMA: "Public" });
ok(bad.table === "audit_logs", "purgeConfig: enjeksiyon denemesi varsayılana düşer");
ok(bad.schema === "public", "purgeConfig: büyük harfli kimlik küçültülür");
ok(purgeConfig({}).days === 0, "purgeConfig: değişken yoksa politika KAPALI (varsayılan yok)");
ok(purgeConfig({ AUDIT_RETENTION_DAYS: "abc" }).days === 0, "purgeConfig: sayı olmayan değer kapalı");
ok(purgeConfig({ AUDIT_RETENTION_DAYS: "-5" }).days === 0, "purgeConfig: negatif gün kapalı");

// ── 3. Politika kapalıyken plan üretilmez ──
const closed = planPurge({ ...cfg, days: 0 }, [{ month: "2025-01", parts: [v("a", 100)], liveRows: 0 }], NOW);
ok(closed.status === "kapali", "kapalı politika: durum `kapali`");
ok(closed.script === "" && closed.months.length === 0, "kapalı politika: betik ve ay listesi boş");
ok(/kapalı/i.test(closed.summary), "kapalı politika: özet nedeni söyler");

// ── 4. Mutlu yol: ayın canlı satırlarının hepsi arşivde → ay ayrılabilir ──
// Uygulama canlı tablodan silmez: canlı sayının sıfır olmasını beklemek planı hiç üretmezdi.
// 365 gün → eşik 2025-12-10. 2025-11 ayı tamamen dışarıda.
const good = planPurge(cfg, [{ month: "2025-11", parts: [v("n1", 400)], liveRows: 400 }], NOW);
const nov = good.months[0];
ok(good.status === "uygulanabilir", "mutlu yol: plan uygulanabilir");
ok(nov.state === "silinebilir" && nov.archivedRows === 400, "mutlu yol: ay silinebilir + satır sayısı");
ok(/DETACH PARTITION/.test(nov.sql ?? ""), "mutlu yol: DETACH üretilir");
ok(!/DROP TABLE/i.test(good.script), "mutlu yol: DROP TABLE betiğe yazılmaz (ayrı karar)");
ok(/audit_cold/.test(good.script), "mutlu yol: ayrılan partisyon soğuk şemaya taşınır");
ok(/BEGIN;/.test(good.script) && /COMMIT;/.test(good.script), "mutlu yol: betik tek işlemdir");
ok(/Uygulama bu betiği ÇALIŞTIRMAZ/.test(good.script), "mutlu yol: betik başlığı sorumluluğu yazar");

// ── 5. Arşiv ile canlı sayı tutmuyorsa kilit ──
const partial = planPurge(cfg, [{ month: "2025-11", parts: [v("n1", 400)], liveRows: 403 }], NOW);
ok(partial.months[0].state === "kismi-arsiv", "canlıda arşivlenmemiş satır varken: `kismi-arsiv` (silinmez)");
ok(/400.*403/.test(partial.months[0].reason), "gerekçe iki sayıyı da söyler");
ok(partial.months[0].sql === null && partial.script === "", "sayılar tutmazken: betik üretilmez");
ok(partial.status === "kilitli", "sayılar tutmazken: plan kilitli");
ok(planPurge(cfg, [{ month: "2025-11", parts: [v("n1", 400)], liveRows: 399 }], NOW).months[0].state === "kismi-arsiv", "canlıda satır eksikse de kilitli (silinmiş kayıt olabilir)");
const gone = planPurge(cfg, [{ month: "2025-11", parts: [v("n1", 400)], liveRows: 0 }], NOW);
ok(gone.months[0].state === "ayrilmis" && gone.script === "", "canlıda satır kalmamış ay yeniden ayrılmaz");

// ── 6. Doğrulanmamış arşiv → kilit ──
const unverified = planPurge(cfg, [{ month: "2025-11", parts: [{ name: "n1", firstId: 1, lastId: 2, rows: 400, verified: false }], liveRows: 400 }], NOW);
ok(unverified.months[0].state === "arsiv-gecersiz", "imzasız/zinciri bozuk arşiv: `arsiv-gecersiz`");
ok(unverified.script === "", "doğrulanmamış arşiv: betik yok");

// ── 7. Eşik ayın içinde → o ay kilitli ──
// eşik 2025-12-10 → 2025-12 kilitli (`kismi-ay`), 2025-11 serbest.
const boundary = planPurge(cfg, [
  { month: "2025-11", parts: [v("n1", 6), v("n0", 4)], liveRows: 10 },
  { month: "2025-12", parts: [v("n2", 500)], liveRows: 500 },
  { month: "2026-01", parts: [v("n3", 700)], liveRows: 700 },
], NOW);
ok(boundary.months.find((m) => m.month === "2025-11")?.state === "silinebilir", "eşik: sınırdan önceki ay serbest");
ok(boundary.months.find((m) => m.month === "2025-12")?.state === "kismi-ay", "eşik: ay ortası kilitli");
ok(boundary.months.find((m) => m.month === "2026-01")?.state === "pencere-ici", "eşik: pencere içindeki ay silinmez");
ok(boundary.cutoffMonth === "2025-12", "eşik: `cutoffMonth` eşiğin ayı");
ok(boundary.months.filter((m) => m.state === "silinebilir").length === 1, "eşik: yalnız bir ay ayrılabilir");
ok(/audit_logs_2025_11/.test(boundary.script) && !/audit_logs_2025_12/.test(boundary.script), "eşik: betik yalnız serbest ayın partisyonunu içerir");

// ── 8. Arşivde kayıt yok → kilit (tahmin yok) ──
const none = planPurge(cfg, [{ month: "2025-10", parts: [], liveRows: 7 }], NOW);
ok(none.months[0].state === "arsiv-yok", "arşivsiz ay: `arsiv-yok`");

// ── 9. Ay ortasında eşik, tam ay sınırı (365 gün, eşik tam gece yarısı) ──
// now = 2026-01-01T00:00Z, 365 gün → eşik 2025-01-01T00:00Z → 2025-01 `kismi-ay` DEĞİL
// (eşik ayın ilk anına eşit; `>` karşılaştırması eşitlikte kilitlemez).
const exact = planPurge(cfg, [{ month: "2024-12", parts: [v("x", 5)], liveRows: 5 }], new Date("2026-01-01T00:00:00.000Z"));
ok(exact.months[0].state === "silinebilir", "tam ay sınırı: 2024-12 ayrılabilir");
const exactSame = planPurge(cfg, [{ month: "2025-01", parts: [v("x", 5)], liveRows: 5 }], new Date("2026-01-01T00:00:00.000Z"));
ok(exactSame.months[0].state === "pencere-ici", "tam ay sınırı: eşik ayın ilk anındaysa ay tamamen pencerede (2025-01)");

// ── 10. Negatif/saçma canlı satır sayısı → kilit ──
const nan = planPurge(cfg, [{ month: "2025-11", parts: [v("n", 10)], liveRows: Number.NaN }], NOW);
ok(nan.months[0].state === "kismi-arsiv", "canlı satır sayısı NaN: silinmez (fail-closed)");

// ── 11. Determinizm ve imza ──
const p1 = planPurge(cfg, [{ month: "2025-11", parts: [v("n1", 400)], liveRows: 400 }], NOW);
const p2 = planPurge(cfg, [{ month: "2025-11", parts: [v("n1", 400)], liveRows: 400 }], NOW);
ok(planDigest(p1) === planDigest(p2), "plan özeti deterministik (aynı girdi → aynı özet)");
ok(planDigest(p1).length === 64 && /^[0-9a-f]+$/.test(planDigest(p1)), "plan özeti SHA-256 hex");
const key = "test-purge-key";
const sig = signPlan(p1, key);
ok(verifyPlanSignature(p1, sig, key).ok, "imza doğrulanır");
ok(!verifyPlanSignature(p1, sig, "başka-anahtar").ok, "başka anahtar imzayı doğrulamaz");
const tampered = { ...p1, months: p1.months.map((m) => ({ ...m, archivedRows: m.archivedRows + 1 })) };
ok(!verifyPlanSignature(tampered, sig, key).ok, "plan oynanırsa imza düşer (satır sayısı)");
const tamperedScript = { ...p1, script: p1.script.replace("audit_cold", "public") };
ok(!verifyPlanSignature(tamperedScript, sig, key).ok, "betik oynanırsa imza düşer");
ok(!verifyPlanSignature(p1, "", key).ok, "imzasız plan reddedilir");

console.log(failed === 0 ? "\nauditPurgePlan: tüm assert geçti" : `\nauditPurgePlan: ${failed} FAIL`);
if (failed) process.exit(1);
