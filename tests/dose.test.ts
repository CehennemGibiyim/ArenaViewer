/**
 * RDSR (radyasyon dozu) testleri.
 *
 * Üç katman:
 *  1. Saf SR ağacı üzerinde çıkarma kuralları (olaylar, eksik değer, düz belge).
 *  2. Gerçek DICOM baytları: sentetik RDSR yazılır, dicom-parser + SR ayrıştırıcı
 *     ile geri okunur (üretim yolunun aynısı).
 *  3. Özet, etkin doz, DRL karşılaştırması ve metin çıktısı.
 */
import { parseDicom } from "dicom-parser";
import { buildRdsrBytes, RDSR_SAMPLE } from "./rdsrFactory";
import { DOSE_CODES, EFFECTIVE_DOSE_REGIONS, ORNEK_DRL, SOP_RADIATION_DOSE_SR, compareToDrl, doseSummaryText, effectiveDoseMsv, extractDoseReport, pickDoseSrInstances, summarizeDose } from "../src/lib/dose";
import { parseStructuredReport } from "../src/lib/dicomSpecial";
import { applyCharset } from "../src/lib/dicomCharset";
import type { DicomSRDocument, SRNode } from "../src/lib/types";

let failed = 0;
const ok = (cond: boolean, msg: string) => {
  if (cond) console.log(`PASS ${msg}`);
  else { failed++; console.error(`FAIL ${msg}`); }
};

const code = (value: string, meaning: string, scheme = "DCM") => ({ code: value, scheme, meaning });
let n = 0;
const node = (partial: Partial<SRNode>): SRNode => ({ id: `n${++n}`, valueType: "TEXT", ...partial });
const num = (meaning: string, value: number, unit: string, codeValue?: string): SRNode =>
  node({ valueType: "NUM", conceptName: code(codeValue ?? "99TEST", meaning), numValue: { value, unit } });

const doc = (children: SRNode[], extra: Partial<DicomSRDocument> = {}): DicomSRDocument => ({
  id: "doc-1", title: "CT Doz Raporu", sopInstanceUid: "1.2.3.4.5", templateId: "10001",
  root: node({ valueType: "CONTAINER", children }),
  ...extra,
});

// ── 1. Ağaçtan çıkarma ──
const event = (protocol: string, ctdi: number, dlp: number) => node({
  valueType: "CONTAINER",
  conceptName: code(DOSE_CODES.irradiationEvent.value, DOSE_CODES.irradiationEvent.meaning),
  children: [
    node({ valueType: "TEXT", conceptName: code("113764", "Acquisition Protocol"), textValue: protocol }),
    num("CTDIvol", ctdi, "mGy", DOSE_CODES.ctdiVol.value),
    num("DLP", dlp, "mGy.cm", DOSE_CODES.dlp.value),
    num("Exposure Time", 1.2, "s", "113736"),
  ],
});

const full = doc([
  node({ valueType: "TEXT", conceptName: code(DOSE_CODES.procedureReported.value, "Procedure reported"), textValue: "Toraks BT, kontrastsız" }),
  event("Toraks rutin", 12.5, 480),
  event("Toraks takip", 9, 220),
]);
const report = extractDoseReport(full, { label: "doz.dcm" });
ok(!!report, "RDSR ağacından rapor çıkarıldı");
ok(report?.events.length === 2, "iki ışınlama olayı bulundu");
ok(report?.procedure === "Toraks BT, kontrastsız", "procedure reported (121058) okunur");
ok(report?.events[0].ctdiVol === 12.5 && report?.events[0].dlp === 480, "CTDIvol ve DLP sayısal okunur");
ok(report?.events[0].protocol === "Toraks rutin", "acquisition protocol metni alınır");
ok(report?.events[0].extras.some((e) => e.name === "Exposure Time") === true, "bilinmeyen sayısal değerler extras'a düşer");

const sumFull = report ? summarizeDose(report) : null;
ok(sumFull?.eventCount === 2, "özet olay sayısı");
ok(sumFull?.totalDlp === 700, "toplam DLP 700 mGy·cm");
ok(Math.abs((sumFull?.meanCtdiVol ?? 0) - 10.75) < 1e-9, "ortalama CTDIvol 10,75 mGy");
ok(sumFull?.maxCtdiVol === 12.5, "en yüksek CTDIvol 12,5 mGy");
ok(sumFull?.missingDlp === 0 && sumFull?.missingCtdiVol === 0, "eksik metrik yok");

const partial = extractDoseReport(doc([event("Eksik", 8, 100), node({
  valueType: "CONTAINER",
  conceptName: code(DOSE_CODES.irradiationEvent.value, "Irradiation Event X-Ray Data"),
  children: [num("CTDIvol", 5, "mGy")],
})]));
const sumPartial = partial ? summarizeDose(partial) : null;
ok(sumPartial?.totalDlp === 100, "DLP'si olmayan olay toplama katılmaz");
ok(sumPartial?.missingDlp === 1, "eksik DLP sayısı raporlanır");
ok((sumPartial?.notes ?? []).some((x) => x.includes("DLP yok")), "eksik DLP not olarak yazılır");

// Olay yok, yalnızca accumulated
const acc = extractDoseReport(doc([node({
  valueType: "CONTAINER",
  conceptName: code("113702", "Accumulated X-Ray Dose Data"),
  children: [num("Mean CTDIvol", 14, "mGy", DOSE_CODES.meanCtdiVol.value), num("DLP", 660, "mGy.cm")],
})]));
const sumAcc = acc ? summarizeDose(acc) : null;
ok(acc?.events.length === 0, "accumulated belgede olay yok");
ok(sumAcc?.totalDlp === 660 && sumAcc?.meanCtdiVol === 14, "accumulated DLP/CTDIvol özete geçer");
ok((acc?.warnings ?? []).some((w) => w.includes("Işınlama olayı")), "olay yokluğu uyarı olarak yazılır");

// Düz belge (konteyner yok)
const flat = extractDoseReport(doc([num("CTDIvol", 11, "mGy"), num("DLP", 300, "mGy.cm")]));
ok(flat ? summarizeDose(flat).totalDlp === 300 : false, "düz belgede kökteki DLP okunur");

// Doz değeri olmayan belge
ok(extractDoseReport(doc([node({ valueType: "TEXT", conceptName: code("121058", "Procedure reported"), textValue: "MR" })])) === null, "doz değeri yoksa null döner");

// ── 2. Gerçek DICOM baytları (ortak üreteç: tests/rdsrFactory.ts) ──
const bytes = buildRdsrBytes();

const ds = parseDicom(new Uint8Array(bytes));
ok(!!ds, "sentetik RDSR dicom-parser ile okunuyor");
ok(ds.string("x00080016") === SOP_RADIATION_DOSE_SR, "SOP Class UID RDSR (…88.67)");
const parsedDoc = ds ? parseStructuredReport(applyCharset(ds)) : null;
ok(parsedDoc?.templateId === "10001", "şablon kimliği (TID 10001) korunuyor");
const fromBytes = parsedDoc ? extractDoseReport(parsedDoc, { label: "rdsr.dcm" }) : null;
ok(!!fromBytes, "gerçek baytlardan doz raporu çıkarıldı");
ok(fromBytes?.procedure === RDSR_SAMPLE.procedure, "procedure baytlardan okundu (UTF-8 karakter kümesi çözüldü)");
ok(fromBytes?.events.length === 1, "baytlardan bir olay okundu");
ok(fromBytes?.events[0].ctdiVol === 18.4 && fromBytes?.events[0].dlp === 910, "baytlardaki CTDIvol/DLP doğru");
ok(fromBytes?.events[0].protocol === "Batın portal venöz", "protokol adı baytlardan okundu");

// ── 3. Etkin doz + DRL + metin ──
ok(effectiveDoseMsv(700, "chest") === 700 * 0.014, "etkin doz = DLP × bölge katsayısı");
ok(effectiveDoseMsv(undefined, "chest") === undefined, "DLP yoksa etkin doz hesaplanmaz");
ok(effectiveDoseMsv(-1, "chest") === undefined, "negatif DLP reddedilir");
ok(EFFECTIVE_DOSE_REGIONS.every((r) => r.k > 0 && r.k < 0.05), "bölge katsayıları makul aralıkta (yaklaşık)");

const cmp = sumFull ? compareToDrl(sumFull, { ctdiVol: 10, dlp: 700 }) : [];
ok(cmp.length === 2, "iki metrik karşılaştırılır");
ok(cmp.some((c) => c.metric === "dlp" && c.level === "yakinda" && c.ratio === 1), "DLP tam DRL'de 'yakında'");
const over = sumFull ? compareToDrl(sumFull, { dlp: 500 }) : [];
ok(over[0]?.level === "ustunde" && over[0].ratio > 1.1, "DRL üstü 'üstünde' işaretlenir");
const under = sumFull ? compareToDrl(sumFull, { dlp: 5000 }) : [];
ok(under[0]?.level === "altinda", "DRL altı 'altında' işaretlenir");
ok(sumFull ? compareToDrl(sumFull, {}).length === 0 : false, "DRL girilmemişse karşılaştırma yok");
ok(sumFull ? compareToDrl(sumFull, { dlp: 0 }).length === 0 : false, "sıfır DRL yok sayılır");
ok(ORNEK_DRL.every((d) => d.source?.includes("örnek")), "örnek DRL değerleri 'örnek' olarak işaretli");
ok(ORNEK_DRL.every((d) => (d.ctdiVol ?? 0) > 0 && (d.dlp ?? 0) > 0), "örnek DRL değerleri pozitif");

const text = report && sumFull ? doseSummaryText(report, sumFull, { region: "chest", drl: { dlp: 500 } }) : "";
ok(text.includes("Toplam DLP: 700.0"), "metin özeti toplam DLP içerir");
ok(text.includes("Yaklaşık etkin doz: 9.80 mSv"), "metin etkin dozu içerir");
ok(text.includes("DRL"), "metin DRL karşılaştırmasını içerir");
ok(text.includes("klinik karar aracı değildir"), "metin uyarı satırı taşır");
const textNoRegion = report && sumFull ? doseSummaryText(report, sumFull) : "";
ok(!textNoRegion.includes("etkin doz"), "bölge seçilmezse etkin doz satırı yazılmaz");

// ── 4. PACS'tan RDSR seçimi (saf) ──
const img = "1.2.840.10008.5.1.4.1.1.2"; // CT Image Storage
const sop = (n: number) => `1.2.3.${n}`;
const pick = pickDoseSrInstances([
  { seriesUid: "1.2.3.4", sopUid: sop(1), sopClassUid: img },
  { seriesUid: "1.2.3.4", sopUid: sop(2), sopClassUid: SOP_RADIATION_DOSE_SR, instanceNumber: 7 },
  { seriesUid: "1.2.3.5", sopUid: sop(3) }, // SOP Class dönmedi → belirsiz
  { seriesUid: "1.2.3.5", sopUid: sop(4), sopClassUid: "1.2.840.10008.5.1.4.1.1.66.4" }, // SEG
]);
ok(pick.dose.length === 1 && pick.dose[0].sopUid === sop(2), "yalnız SOP Class RDSR olan seçilir");
ok(pick.dose[0].instanceNumber === 7, "instance numarası korunur");
ok(pick.unknown.length === 1 && pick.unknown[0].sopUid === sop(3), "SOP Class bilinmeyen aday 'belirsiz' sayılır (denenir)");
ok(pick.other === 2, "görüntü ve SEG nesneleri indirilmez, sayılır");
ok(pick.truncated === 0, "sınır aşılmadıysa kırpma yok");

const capped = pickDoseSrInstances(
  Array.from({ length: 5 }, (_, i) => ({ seriesUid: "1.2.9", sopUid: sop(10 + i), sopClassUid: SOP_RADIATION_DOSE_SR })),
  3
);
ok(capped.dose.length === 3 && capped.truncated === 2, "sınır aşılırsa kırpma sessiz kalmaz (truncated)");
const unknownFirst = pickDoseSrInstances([
  { seriesUid: "1.2.9", sopUid: sop(20), sopClassUid: SOP_RADIATION_DOSE_SR },
  { seriesUid: "1.2.9", sopUid: sop(21) },
], 1);
ok(unknownFirst.dose.length === 1 && unknownFirst.unknown.length === 0 && unknownFirst.truncated === 1,
  "kesin eşleşme belirsizden önce gelir; sınır belirsizi düşürür");
ok(pickDoseSrInstances([{ seriesUid: "", sopUid: sop(30) }]).unknown.length === 0, "eksik UID'li kayıt yok sayılır");
ok(pickDoseSrInstances([]).dose.length === 0, "boş liste → aday yok");

if (failed) { console.error(`${failed} doz testi başarısız`); process.exit(1); }
console.log("Tüm radyasyon dozu (RDSR) testleri geçti.");
