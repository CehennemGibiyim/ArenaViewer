/**
 * Kümülatif hasta dozu kuralları — saf testler (ağ/DB yok).
 *
 * Kanıtlanan: kayıt doğrulama (UID/DLP/CTDIvol/olay sayısı), eşik ayrıştırma,
 * hasta toplamı (**aynı çalışma iki kez sayılmaz**, en yeni kayıt kazanır),
 * eşik seviyeleri ve metin çıktısı.
 */
import {
  CUM_LEVEL_LABEL,
  CUM_THRESHOLD_DEFAULT,
  DOSE_RECORD_MAX,
  cumulativeSummary,
  cumulativeText,
  parseCumThresholds,
  parseDoseRecordInput,
} from "../src/lib/doseCumulative";

let failed = 0;
const ok = (cond: boolean, msg: string) => {
  if (cond) console.log(`PASS ${msg}`);
  else { failed++; console.error(`FAIL ${msg}`); }
};

const UID = "1.2.840.113619.2.55.3.604688119.868.1699000000.1";

// ── 1) Kayıt doğrulama ──
const good = parseDoseRecordInput({ studyUid: UID, totalDlp: 420.5, meanCtdiVol: 12, maxCtdiVol: 15, eventCount: 2, source: "pacs" });
ok(good.ok && good.record.totalDlp === 420.5 && good.record.source === "pacs", "geçerli kayıt kabul edilir");
ok(parseDoseRecordInput({ studyUid: UID, totalDlp: "420,5" }).ok, "ondalık virgüllü DLP kabul edilir");
ok((parseDoseRecordInput({ studyUid: UID, totalDlp: 100 }) as { record: { source: string } }).record.source === "dosya",
  "kaynak verilmezse 'dosya' (uydurma 'pacs' etiketi yok)");

const badUid = parseDoseRecordInput({ studyUid: "hasta-1", totalDlp: 100 });
ok(!badUid.ok && badUid.error.includes("StudyInstanceUID"), "serbest metin çalışma kimliği reddedilir");
ok(!(parseDoseRecordInput({ studyUid: UID, totalDlp: 0 }) as { ok: boolean }).ok, "DLP=0 reddedilir (kaydın var olduğu yanılgısı olmasın)");
ok(!(parseDoseRecordInput({ studyUid: UID, totalDlp: -5 }) as { ok: boolean }).ok, "negatif DLP reddedilir");
ok(!(parseDoseRecordInput({ studyUid: UID, totalDlp: DOSE_RECORD_MAX.totalDlp + 1 }) as { ok: boolean }).ok, "üst sınır aşımı reddedilir");
ok(!(parseDoseRecordInput({ studyUid: UID, totalDlp: "abc" }) as { ok: boolean }).ok, "sayı olmayan DLP reddedilir");
ok(!(parseDoseRecordInput({ totalDlp: 100 }) as { ok: boolean }).ok, "eksik çalışma kimliği reddedilir");
ok(!(parseDoseRecordInput(null) as { ok: boolean }).ok, "nesne olmayan gövde reddedilir");

const inverted = parseDoseRecordInput({ studyUid: UID, totalDlp: 100, meanCtdiVol: 20, maxCtdiVol: 10 });
ok(!inverted.ok && inverted.error.includes("büyük olamaz"), "ortalama > en yüksek CTDIvol tutarsızlığı reddedilir");
ok(!(parseDoseRecordInput({ studyUid: UID, totalDlp: 100, meanCtdiVol: DOSE_RECORD_MAX.ctdiVol + 1 }) as { ok: boolean }).ok,
  "CTDIvol üst sınırı denetlenir");
ok(!(parseDoseRecordInput({ studyUid: UID, totalDlp: 100, eventCount: 2.5 }) as { ok: boolean }).ok, "olay sayısı tam sayı olmalı");
ok((parseDoseRecordInput({ studyUid: UID, totalDlp: 100 }) as { record: { eventCount: number } }).record.eventCount === 0,
  "olay sayısı verilmezse 0");

// ── 2) Eşikler ──
ok(parseCumThresholds("").infoDlp === CUM_THRESHOLD_DEFAULT.infoDlp, "boş ayar varsayılana döner");
ok(parseCumThresholds("bozuk{").warnDlp === CUM_THRESHOLD_DEFAULT.warnDlp, "bozuk ayar varsayılana döner");
const custom = parseCumThresholds(JSON.stringify({ infoDlp: 800, warnDlp: 2500 }));
ok(custom.infoDlp === 800 && custom.warnDlp === 2500, "kurum eşiği okunur");
const flipped = parseCumThresholds(JSON.stringify({ infoDlp: 5000, warnDlp: 1000 }));
ok(flipped.warnDlp >= flipped.infoDlp, "ters eşik düzeltilir (uyarı bilgiden düşük olamaz)");
ok(parseCumThresholds(JSON.stringify({ infoDlp: -1 })).infoDlp === CUM_THRESHOLD_DEFAULT.infoDlp, "negatif eşik yok sayılır");

// ── 3) Hasta toplamı ──
const th = { infoDlp: 1000, warnDlp: 3000 };
const sum = cumulativeSummary([
  { studyUid: "1.2.3.1", totalDlp: 400, capturedAt: "2026-01-01T00:00:00Z" },
  { studyUid: "1.2.3.2", totalDlp: 650, capturedAt: "2026-02-01T00:00:00Z" },
], th);
ok(sum.totalDlp === 1050 && sum.studyCount === 2, "iki çalışmanın DLP'si toplanır");
ok(sum.level === "bilgi", "bilgi eşiği aşılınca seviye 'bilgi'");
ok(sum.remainingToNext === 1950, "uyarı eşiğine kalan hesaplanır");
ok(sum.note.includes("1000") && sum.note.includes("3000"), "not eşikleri yazar");

const dedup = cumulativeSummary([
  { studyUid: "1.2.3.1", totalDlp: 400, capturedAt: "2026-01-01T00:00:00Z" },
  { studyUid: "1.2.3.1", totalDlp: 900, capturedAt: "2026-03-01T00:00:00Z" },
], th);
ok(dedup.studyCount === 1 && dedup.totalDlp === 900, "aynı çalışma iki kez toplanmaz; EN YENİ kayıt geçerli");
const older = cumulativeSummary([
  { studyUid: "1.2.3.1", totalDlp: 400, capturedAt: "2026-03-01T00:00:00Z" },
  { studyUid: "1.2.3.1", totalDlp: 900, capturedAt: "2026-01-01T00:00:00Z" },
], th);
ok(older.totalDlp === 400, "daha eski kayıt yenisini ezmez");

const noisy = cumulativeSummary([
  { studyUid: "1.2.3.1", totalDlp: 400 },
  { studyUid: "bozuk", totalDlp: 500 },
  { studyUid: "1.2.3.2", totalDlp: -1 },
  { studyUid: "1.2.3.3", totalDlp: Number.NaN },
], th);
ok(noisy.studyCount === 1 && noisy.totalDlp === 400 && noisy.ignored === 3, "geçersiz kayıtlar toplama girmez, sayılır");

const warn = cumulativeSummary([
  { studyUid: "1.2.3.1", totalDlp: 2000 },
  { studyUid: "1.2.3.2", totalDlp: 1500 },
], th);
ok(warn.level === "uyari" && warn.remainingToNext === undefined, "uyarı eşiğinde sonraki eşik yok");
ok(cumulativeSummary([], th).level === "normal" && cumulativeSummary([], th).studyCount === 0, "boş toplam 'normal'");
ok(cumulativeSummary([{ studyUid: "1.2.3.1", totalDlp: 100 }], th).level === "normal", "eşik altı 'normal'");
ok(Math.round(cumulativeSummary([{ studyUid: "1.2.3.1", totalDlp: 0.1 }, { studyUid: "1.2.3.2", totalDlp: 0.2 }], th).totalDlp * 10) === 3,
  "toplam 0,1 basamağa yuvarlanır");

// ── 4) Metin çıktısı ──
const text = cumulativeText(sum, th, [{ studyUid: "1.2.3.2", totalDlp: 650, capturedAt: "2026-02-01T00:00:00Z" }]);
ok(text.includes("1050.0 mGy·cm") && text.includes("2 çalışma"), "metin toplamı ve çalışma sayısını yazar");
ok(text.includes(CUM_LEVEL_LABEL.bilgi), "metin seviye etiketini yazar");
ok(text.includes("klinik sınır değildir"), "metin eşiklerin klinik sınır olmadığını yazar");
ok(text.includes("1.2.3.2"), "metin çalışma kimliğini listeler");

if (failed) { console.error(`\n${failed} kümülatif doz kuralı başarısız.`); process.exit(1); }
console.log("\nKümülatif doz kuralları geçti.");
