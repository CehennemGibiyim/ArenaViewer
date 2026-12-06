/**
 * Kurum doz kalitesi — saf kurallar.
 *
 * Kanıtlanan: `?days` doğrulaması, gövde bölümü → DRL bölgesi tahmini
 * (Türkçe/İngilizce, yalnız CT), aşımın **kesin** üstünlük olması, oran/medyan,
 * eşlenemeyen ve DRL'siz kayıtların **orana girmemesi** ama sayılması,
 * pencere dışı/geçersiz kayıtlar, aynı çalışmanın tek sayılması ve boş girişte
 * NaN üretilmemesi.
 */
import assert from "node:assert/strict";
import { doseQuality, parseQualityDays, regionForStudy, type QualityStudyInput } from "../src/lib/doseQuality";
import type { DrlEntry } from "../src/lib/dose";

let n = 0;
const ok = (cond: boolean, msg: string) => { assert.ok(cond, msg); n++; };

// ── 1) Gün parametresi ──
ok(parseQualityDays("") === 90 && parseQualityDays(null) === 90, "boş → varsayılan 90");
ok(parseQualityDays("30") === 30 && parseQualityDays("7") === 7 && parseQualityDays("730") === 730, "sınırlar kabul");
for (const bad of ["5", "731", "0", "-5", "30.5", "abc", " 3 0 "]) {
  ok(parseQualityDays(bad) === null, `geçersiz gün reddedilir: ${bad}`);
}

// ── 2) Bölge eşleme (tahmin) ──
const m = (mod: string, part: string) => regionForStudy(mod, part);
ok(m("CT", "CHEST") === "chest", "CT CHEST → chest");
ok(m("BT", "TORAKS") === "chest", "Türkçe TORAKS → chest");
ok(m("CT", "KRANİYAL") === "head", "KRANİYAL → head");
ok(m("CT", "Boyun") === "neck", "Boyun → neck");
ok(m("CT", "LOMBER") === "spine", "LOMBER → spine");
ok(m("CT", "KARIN") === "abdomen", "KARIN → abdomen");
ok(m("CT", "TORAKS+ABDOMEN") === "abdomen", "birleşik metinde abdomen kazanır");
ok(m("CT", "KALÇA") === "pelvis", "KALÇA → pelvis");
ok(m("MR", "CHEST") === null, "MR eşlenmez (iyonlaştırıcı değil)");
ok(m("US", "ABDOMEN") === null, "US eşlenmez");
ok(m("CT", "EL") === null, "tanınmayan bölge null (uydurma atama yok)");
ok(m("CT", "") === null && regionForStudy(undefined, undefined) === null, "boş gövde bölümü null");

// ── 3) Kalite özeti ──
const now = Date.parse("2026-06-01T00:00:00.000Z");
const iso = (daysAgo: number) => new Date(now - daysAgo * 86_400_000).toISOString();
const rec = (over: Partial<QualityStudyInput> & { studyUid: string; totalDlp: number }): QualityStudyInput => ({
  modality: "CT", bodyPart: "CHEST", capturedAt: iso(1), ...over,
});
const drl: DrlEntry[] = [
  { region: "chest", dlp: 1000 },
  { region: "head", dlp: 1200 },
  { region: "abdomen", dlp: 0 }, // geçersiz DRL → tanımsız sayılır
];

const records: QualityStudyInput[] = [
  rec({ studyUid: "s1", totalDlp: 900, stationName: "BT-1", protocolName: "TORAKS RUTIN" }),
  rec({ studyUid: "s2", totalDlp: 1100, stationName: "BT-1", protocolName: "TORAKS RUTIN" }),
  rec({ studyUid: "s3", totalDlp: 1200, stationName: "BT-2", protocolName: "TORAKS YUKSEK" }),
  rec({ studyUid: "s4", totalDlp: 3000, stationName: "BT-2", protocolName: "TORAKS YUKSEK" }),
  rec({ studyUid: "h1", totalDlp: 500, bodyPart: "BEYİN" }),
  rec({ studyUid: "h2", totalDlp: 600, bodyPart: "KRANİYAL" }),
  rec({ studyUid: "m1", totalDlp: 5000, modality: "MR" }),
  rec({ studyUid: "u1", totalDlp: 800, bodyPart: "EL" }),
  rec({ studyUid: "a1", totalDlp: 1800, bodyPart: "ABDOMEN" }), // DRL yok → noDrl
  rec({ studyUid: "z1", totalDlp: 0 }), // geçersiz
  rec({ studyUid: "old", totalDlp: 9000, capturedAt: iso(200) }), // pencere dışı
  // aynı çalışma: eski kayıt önce, yeni kayıt sonra → yeni değer geçerli
  rec({ studyUid: "s1", totalDlp: 700, capturedAt: iso(2), stationName: "BT-1", protocolName: "TORAKS RUTIN" }),
];

const q = doseQuality({ records, drl, windowDays: 90, now });
const chest = q.byRegion.find((r) => r.region === "chest")!;
const head = q.byRegion.find((r) => r.region === "head")!;

ok(chest.studies === 4, "aynı çalışma iki kayıtta olsa da bir kez sayılır");
ok(chest.exceeded === 3 && chest.ratePct === 75, "aşım kesin üstünlük: 900/1000 aşım değil → %75");
ok(chest.medianDlp === 1150 && chest.maxDlp === 3000, "medyan 1150, en yüksek 3000");
ok(chest.drlDlp === 1000, "bölgenin DRL değeri taşınır");
ok(head.studies === 2 && head.exceeded === 0 && head.ratePct === 0, "eşik altı bölge %0");
ok(q.withDrl === 6 && q.exceeded === 3, "payda yalnız DRL'li bölgeler (4+2)");
ok(q.ratePct === 50, "genel oran 3/6 = %50");
ok(q.noRegion === 2, "MR + tanınmayan gövde bölümü sayılır (orana girmez)");
ok(q.noDrl === 1, "DRL'si tanımsız bölge (abdomen) noDrl, orana girmez");
ok(q.invalid === 1, "DLP=0 geçersiz sayılır");
ok(q.studies === 10, "pencere içi geçerli kayıt sayısı (pencere dışı hariç)");
ok(q.byRegion[0].region === "chest", "sıralama aşım oranına göre");
ok(q.top.length === 2 && q.top[0].region === "chest", "top yalnız DRL'li bölgeler");
ok(q.note.includes("6 kayıtlı çalışma") && q.note.includes("kurum politikasıdır"), "not sayıyı ve dürüstlük sınırını yazar");
ok(!/P-|hasta|TEST\^/i.test(q.note), "notta hasta kimliği yok");

// Tarih okunamazsa geçersiz sayılır (pencereye sokulmaz).
const badDate = doseQuality({ records: [rec({ studyUid: "x", totalDlp: 500, capturedAt: "bozuk" })], drl, windowDays: 90, now });
ok(badDate.invalid === 1 && badDate.studies === 1 && badDate.withDrl === 0, "bozuk tarih geçersiz");

// Boş giriş: NaN yok.
const empty = doseQuality({ records: [], drl: [], windowDays: 90, now });
ok(empty.ratePct === 0 && empty.studies === 0 && empty.byRegion.length === 0, "boş girişte oran 0 (NaN değil)");
ok(empty.byRegion.every((r) => Number.isFinite(r.medianDlp)), "boş girişte medyanlar sonlu");

// DRL'si eşit değer aşım sayılmaz.
const equal = doseQuality({ records: [rec({ studyUid: "e", totalDlp: 1000 })], drl, windowDays: 90, now });
ok(equal.exceeded === 0 && equal.ratePct === 0, "DRL'ye eşit DLP aşım sayılmaz");

// Pencere daraltılınca eski kayıt düşer (oranın paydası da küçülür).
const windowed = [rec({ studyUid: "new", totalDlp: 500, capturedAt: iso(1) }), rec({ studyUid: "mid", totalDlp: 1500, capturedAt: iso(10) })];
const w7 = doseQuality({ records: windowed, drl, windowDays: 7, now });
const w30 = doseQuality({ records: windowed, drl, windowDays: 30, now });
ok(w7.studies === 1 && w7.exceeded === 0, "7 gün: 10 gün önceki kayıt pencereye girmez");
ok(w30.studies === 2 && w30.exceeded === 1, "30 gün: iki kayıt, biri DRL üstü");

// ── 5) Cihaz / protokol kırılımı ──
// BT-1/TORAKS RUTIN: s1 en yeni 700 + s2 1100 → biri aşım → %50
const bt1 = q.byStation.find((x) => x.station === "BT-1" && x.protocol === "TORAKS RUTIN");
const bt2 = q.byStation.find((x) => x.station === "BT-2" && x.protocol === "TORAKS YUKSEK");
ok(!!bt1 && bt1.studies === 2 && bt1.exceeded === 1 && bt1.ratePct === 50, "aynı cihaz+protokol tek satırda toplanır (s1 en yeni kaydıyla)");
ok(!!bt2 && bt2.studies === 2 && bt2.exceeded === 2 && bt2.ratePct === 100, "ikinci cihaz/protokol %100 aşım");
ok(q.byStation[0].station === "BT-2", "sıralama aşım oranına göre (BT-2 önce)");
ok(bt1?.named === 2, "cihaz adı olan kayıt sayısı taşınır");

// Cihaz adı olmayan kayıtlar «—» altında; bölge eşlenemeyen kırılıma girmez.
const noName = doseQuality({
  records: [
    rec({ studyUid: "n1", totalDlp: 2000 }), // ad yok
    rec({ studyUid: "m2", totalDlp: 2000, modality: "MR", stationName: "MR-1" }), // bölge yok
  ],
  drl, windowDays: 90, now,
});
ok(noName.byStation.length === 1 && noName.byStation[0].station === "—", "adsız kayıtlar «—» satırında");
ok(noName.byStation[0].named === 0 && noName.byStation[0].studies === 1, "MR kaydı cihaz kırılımına girmez");
ok(noName.stationUnknown === 1, "cihaz adı olmayan çalışma sayılır");
ok(noName.note.includes("cihaz adı yok"), "not cihaz kapsamını yazar");

// Aynı cihaz, farklı protokol → ayrı satır; liste kırpılır ama toplam sayı bildirilir.
const many = Array.from({ length: 14 }, (_, i) =>
  rec({ studyUid: `k${i}`, totalDlp: 1500, stationName: "BT-X", protocolName: `PROT-${i}` }));
const manyQ = doseQuality({ records: many, drl, windowDays: 90, now });
ok(manyQ.byStationTotal === 14 && manyQ.byStation.length === 10, "cihaz listesi 10 satırla kırpılır, toplam ayrı sayılır");
ok(manyQ.byStation.every((x) => x.ratePct === 100), "her protokol kendi oranını taşır");

console.log(`Doz kalitesi kuralları geçti (${n} madde).`);
