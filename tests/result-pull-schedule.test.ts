/**
 * Sonuç çekiminin zamanlanması — saf kurallar (d-followup kalanı).
 *
 * Kanıtlanan: varsayılan **kapalı**; aralık 5–1440 tam sayı, bozuk kayıt
 * açık sayılmaz ve nedeni döner; vade tam aralıkta gelir, kayıt yok/bozuksa
 * ilk tur hemen çalışır; `nextDueAt` ve `blocked` nedenleri doğru; tur kaydı
 * yalnız sayaç taşır (bozuk kayıt «son tur yok»); özet metni hasta kimliği
 * içermez; eksik ortam değişken **adları** değer sızdırmadan listelenir.
 */
import assert from "node:assert/strict";
import {
  DEFAULT_PULL_SCHEDULE, PULL_ERROR_MAX, PULL_INTERVAL_MAX, PULL_INTERVAL_MIN,
  isPullDue, missingPullEnv, nextDueAt, parseAt, parsePullSchedule, pullStatus,
  sanitizeRunRecord, serializePullSchedule, summarizeRun, type PullRunRecord,
} from "../src/lib/resultPullSchedule";

let n = 0;
const ok = (c: boolean, m: string) => { assert.ok(c, m); n++; };

// ── 1) Varsayılan ve doğrulama ──
ok(DEFAULT_PULL_SCHEDULE.enabled === false && DEFAULT_PULL_SCHEDULE.intervalMin === 15, "varsayılan kapalı / 15 dk");
const p1 = parsePullSchedule({ enabled: true, intervalMin: 30 });
ok(p1.ok && p1.schedule.enabled && p1.schedule.intervalMin === 30, "geçerli nesne okunur");
ok(parsePullSchedule('{"enabled":true,"intervalMin":60}').ok, "JSON metni okunur");
const p2 = parsePullSchedule({});
ok(p2.ok && p2.schedule.enabled === false && p2.schedule.intervalMin === 15, "eksik alanlar varsayılana düşer");

ok(!parsePullSchedule("").ok, "boş metin reddedilir");
ok(!parsePullSchedule("{bozuk").ok, "bozuk JSON reddedilir");
ok(!parsePullSchedule(null).ok, "null reddedilir");
ok(!parsePullSchedule([]).ok, "dizi reddedilir");
ok(!parsePullSchedule({ enabled: "evet" }).ok, "boolean olmayan enabled reddedilir");
ok(!parsePullSchedule({ intervalMin: 0 }).ok, "alt sınır altı reddedilir");
ok(!parsePullSchedule({ intervalMin: PULL_INTERVAL_MAX + 1 }).ok, "üst sınır üstü reddedilir");
ok(!parsePullSchedule({ intervalMin: 12.5 }).ok, "kesirli aralık reddedilir");
ok(!parsePullSchedule({ intervalMin: "abc" }).ok, "sayısal olmayan aralık reddedilir");
const p3 = parsePullSchedule({ enabled: true, intervalMin: String(PULL_INTERVAL_MIN) });
ok(p3.ok && p3.schedule.intervalMin === PULL_INTERVAL_MIN, "sayısal metin aralık kabul edilir");

const ser = serializePullSchedule({ enabled: true, intervalMin: 45 });
ok(ser.enabled === true && ser.intervalMin === 45, "serileştirme iki alanı taşır");
const roundTrip = parsePullSchedule(JSON.stringify(ser));
ok(roundTrip.ok && roundTrip.schedule.intervalMin === 45, "serileştir → ayrıştır aynı değer");

// ── 2) Vade ──
const now = new Date("2026-11-30T12:00:00.000Z");
ok(isPullDue({ enabled: true, intervalMin: 15 }, null, now), "son tur yoksa hemen çalışır");
ok(isPullDue({ enabled: true, intervalMin: 15 }, "bozuk-tarih", now), "bozuk tarih «son tur yok» sayılır");
ok(isPullDue({ enabled: true, intervalMin: 15 }, "2026-11-30T11:45:00.000Z", now), "tam aralıkta vade gelir (>=)");
ok(!isPullDue({ enabled: true, intervalMin: 15 }, "2026-11-30T11:45:00.001Z", now), "aralık dolmadan vade gelmez");
ok(parseAt("2026-11-30T11:00:00.000Z") === Date.parse("2026-11-30T11:00:00Z"), "ISO zamanı ms'e çevrilir");
ok(parseAt("") === null && parseAt(null) === null, "boş tarih null");

ok(nextDueAt(null, 15) === null, "son tur yoksa «hemen» (null)");
ok(nextDueAt("2026-11-30T11:00:00.000Z", 30) === "2026-11-30T11:30:00.000Z", "sonraki vade = son tur + aralık");
ok(nextDueAt("bozuk", 30) === null, "bozuk tarihte sonraki vade null");

// ── 3) Durum ──
const closed = pullStatus({ enabled: false, intervalMin: 15 }, null, now);
ok(closed.blocked === "kapalı" && closed.enabled === false, "kapalı zamanlama engellenir");
const dueNow = pullStatus({ enabled: true, intervalMin: 15 }, null, now);
ok(dueNow.blocked === null && dueNow.due === true, "vadesi gelen tur engellenmez");
const early = pullStatus({ enabled: true, intervalMin: 15 }, null, now);
ok(early.nextDueAt === null, "ilk turda sonraki vade «hemen»");
const early2 = pullStatus({ enabled: true, intervalMin: 60 }, { ...runRecord(), at: "2026-11-30T11:30:00.000Z" }, now);
ok(early2.blocked === "erken" && early2.nextDueAt === "2026-11-30T12:30:00.000Z", "erken tur nedeni ve sonraki vade");

// ── 4) Tur kaydı ──
function runRecord(over: Partial<PullRunRecord> = {}): PullRunRecord {
  return {
    at: "2026-11-30T11:00:00.000Z", ok: true, dryRun: false, accepted: 3, skipped: 1,
    matched: 2, unmatched: 1, durationMs: 145, batchId: "res-auto-1", error: "", ...over,
  };
}
const rec = sanitizeRunRecord(runRecord());
ok(rec?.accepted === 3 && rec.matched === 2 && rec.unmatched === 1, "sayaçlar okunur");
ok(sanitizeRunRecord('{"at":"2026-11-30T11:00:00.000Z","ok":true}')?.accepted === 0, "eksik sayaç 0");
ok(sanitizeRunRecord({ at: "bozuk", ok: true }) === null, "geçersiz tarihli kayıt yok sayılır");
ok(sanitizeRunRecord("") === null && sanitizeRunRecord(null) === null, "boş kayıt null");
const capped = sanitizeRunRecord({ ...runRecord(), error: "x".repeat(PULL_ERROR_MAX + 50), accepted: -5 });
ok(capped?.error.length === PULL_ERROR_MAX, "hata metni sınırlanır");
ok(capped?.accepted === 0, "negatif sayaç 0'a çekilir");

// ── 5) Özet + ortam ──
ok(summarizeRun(null) === "Henüz çalışmadı.", "kayıt yokken dürüst özet");
const sum = summarizeRun(runRecord());
ok(sum.includes("3 sonuç") && sum.includes("2 görev") && sum.includes("1 eşleşmedi"), "özet sayaçları yazar");
ok(summarizeRun(runRecord({ ok: false, error: "FHIR 401" })).includes("HATA: FHIR 401"), "hata özeti nedeni yazar");
ok(summarizeRun(runRecord({ dryRun: true })).includes("önizleme"), "önizleme turu işaretlenir");
ok(!/12345|hasta|HASTA/.test(sum), "özet hasta kimliği taşımaz");

ok(missingPullEnv({}).length === 2, "URL ve kimlik eksikse iki ad");
ok(missingPullEnv({ FHIR_URL: "https://x", FHIR_TOKEN: "t" }).length === 0, "token yeterli");
ok(missingPullEnv({ FHIR_URL: "https://x", FHIR_USER: "u", FHIR_PASSWORD: "p" }).length === 0, "kullanıcı/parola yeterli");
ok(missingPullEnv({ FHIR_URL: "https://x" }).join(",").includes("FHIR_TOKEN"), "kimlik yoksa ad listelenir");

if (n < 40) { console.error(`Beklenen en az 40 doğrulama, ${n} çalıştı`); process.exit(1); }
console.log(`Tüm sonuç-çekimi zamanlama testleri geçti (${n} doğrulama).`);
