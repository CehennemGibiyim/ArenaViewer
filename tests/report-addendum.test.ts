/**
 * Ek rapor (addendum) politikası testleri — r-version kademesi.
 *
 * Neden ayrı test: "onaylı rapor değiştirilmez, düzeltme ek olarak yazılır"
 * kuralı klinik güvenlik kuralıdır. Sunucu, arayüz ve statik demo aynı saf
 * kararı kullanır; burada kararın kendisi sınanır (DB gerekmez).
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  evaluateAddendum, normalizeForCompare, hasMeaningfulContent, currentTextKeys,
  summarizeAddendumSignatures, ADDENDUM_MAX_CHARS,
} from "../src/lib/reportAddendum";
import { buildAddendumSr, buildReportSr } from "../src/lib/dicomSr";
import { buildFhirReport } from "../src/lib/fhir";
import type { SavedReport } from "../src/lib/types";

const onayli = "onaylandi";
const rapor = {
  status: onayli,
  reportTexts: ["Non-kontrast BT", "Akut patoloji saptanmadı.", "Normal.", "Kontrol önerilmez."],
};

// 1) Mutlu yol: gerçek bir düzeltme kabul edilir, metin kırpılır.
const iyi = evaluateAddendum({ text: "  Sol frontal bölgede 4 mm hipodens odak; takip önerilir.  ", ...rapor });
assert.equal(iyi.ok, true);
assert.equal(iyi.text, "Sol frontal bölgede 4 mm hipodens odak; takip önerilir.");
assert.equal(iyi.reason, null);

// 2) Onaylı olmayan rapora ek yazılamaz (taslak doğrudan düzenlenir).
for (const status of ["taslak", "beklemede", ""]) {
  const d = evaluateAddendum({ text: "Geçerli bir düzeltme metni.", status, reportTexts: rapor.reportTexts });
  assert.equal(d.ok, false, `statü ${status} reddedilmeli`);
  assert.equal(d.reason, "rapor-onayli-degil");
}

// 3) Uzunluk sınırları ve anlamsız ek.
assert.equal(evaluateAddendum({ text: "ab", ...rapor }).reason, "cok-kisa");
assert.equal(evaluateAddendum({ text: 42, ...rapor }).reason, "cok-kisa");
assert.equal(evaluateAddendum({ text: "x".repeat(ADDENDUM_MAX_CHARS + 1), ...rapor }).reason, "cok-uzun");
assert.equal(evaluateAddendum({ text: "x".repeat(ADDENDUM_MAX_CHARS), ...rapor }).ok, true);
for (const anlamsiz of ["...", " - - ", "!!!", "  ···  "]) {
  assert.equal(evaluateAddendum({ text: anlamsiz, ...rapor }).reason, "anlamsiz", `"${anlamsiz}" anlamsız sayılmalı`);
}

// 4) Raporla aynı metin ek olarak kaydedilemez (boşluk/noktalama/büyük-küçük harf toleranslı).
assert.equal(evaluateAddendum({ text: "Normal.", ...rapor }).reason, "raporla-ayni");
assert.equal(evaluateAddendum({ text: "  NORMAL  ", ...rapor }).reason, "raporla-ayni");
assert.equal(evaluateAddendum({ text: "akut patoloji saptanmadı", ...rapor }).reason, "raporla-ayni");
// Snapshot'taki metin de yinelenen ek denetimine girer (rapor metni sonradan değişmiş olsa bile).
const snap = JSON.stringify({ technique: "Kontrastlı BT", findingsText: "Eski bulgular.", impression: "Eski izlenim", recommendation: "Eski öneri" });
assert.equal(evaluateAddendum({ text: "Eski bulgular.", status: onayli, reportTexts: [], snapshotRaw: snap }).reason, "raporla-ayni");
// Farklı bir metin geçer.
assert.equal(evaluateAddendum({ text: "Eski bulgulara ek: sağ böbrek 12 mm.", status: onayli, reportTexts: [], snapshotRaw: snap }).ok, true);

// 5) Yardımcılar.
assert.equal(normalizeForCompare("  Ağrı,  YOK.  "), "ağrı yok");
assert.equal(hasMeaningfulContent("…"), false);
assert.equal(hasMeaningfulContent("12 mm"), true);
assert.deepEqual(currentTextKeys(null, ["", "  ", "Bulgu"]), ["bulgu"]);

// 6) İmza eşleşmesi: imzasız ek sessizce "tamam" sayılmaz.
const s1 = summarizeAddendumSignatures([{ id: 1 }, { id: 2 }], [1]);
assert.equal(s1.total, 2);
assert.equal(s1.signed, 1);
assert.equal(s1.unsigned, 1);
assert.deepEqual(s1.unsignedIds, [2]);
assert.equal(s1.state, "imzasiz");
assert.match(s1.note, /#2/);
const s2 = summarizeAddendumSignatures([{ id: 3 }], [3, undefined]);
assert.equal(s2.state, "imzali");
assert.deepEqual(s2.unsignedIds, []);
const s3 = summarizeAddendumSignatures([], []);
assert.equal(s3.state, "imzali");
assert.match(s3.note, /Ek yok/);

// 7) DICOM SR ve FHIR: ekler dışa aktarımda görünür (sessizce kaybolmaz).
const srBase = {
  patientName: "Test^Hasta", patientId: "PID-1", patientSex: "F", studyUid: "1.2.3.4.5", studyDate: "20260110",
  institution: "TEST", clinicalInfo: "Baş ağrısı", technique: "Non-kontrast BT", findings: "Bulgu yok.",
  impression: "Normal.", recommendation: "—", approvedBy: "Dr Test", doctorTitle: "Uz.", approvedAt: "2026-01-10T12:00:00Z",
};
const srText = new TextDecoder("latin1").decode(buildReportSr({ ...srBase, addenda: [
  { text: "Sonradan eklendi: sol frontal 4 mm odak.", createdAt: "2026-02-01T09:00:00Z", createdByName: "Uz. Dr. Ek" },
] }));
assert.match(srText, /Ek rapor 1/);
assert.match(srText, /Sonradan eklendi: sol frontal 4 mm odak\./);
assert.match(srText, /2026-02-01T09:00:00Z/);
const srNoEk = new TextDecoder("latin1").decode(buildReportSr(srBase));
assert.doesNotMatch(srNoEk, /Ek rapor/);

const saved: SavedReport = {
  id: 7, studyUid: "1.2.3", patientName: "Hasta", patientId: "PID-1", patientSex: "F", patientAge: "45",
  studyDate: "20260110", modality: "CT", seriesDescription: "BT", institution: "TEST",
  status: onayli, technique: "Non-kontrast BT", findingsText: "Bulgu yok.", impression: "Normal.",
  recommendation: "—", engine: "manual", contentHash: "abc", version: 2, createdAt: "2026-01-10T12:00:00Z",
  updatedAt: "2026-01-10T12:30:00Z", approvedBy: "Dr Test", doctorTitle: "Uz.", approvedAt: "2026-01-10T12:30:00Z",
} as SavedReport;
const fhir = buildFhirReport(saved, [{ text: "Ek: kontrol önerilir.", createdAt: "2026-02-01T09:00:00Z", createdByName: "Uz. Dr. Ek" }]);
const fhirText = Buffer.from((fhir.presentedForm as { data: string }[])[0].data, "base64").toString("utf8");
assert.match(fhirText, /EK 1 — 2026-02-01T09:00:00Z, Uz\. Dr\. Ek/);
assert.match(fhirText, /Ek: kontrol önerilir\./);
const fhirExt = (fhir.extension as { url: string; valueInteger?: number }[]).find((e) => e.url === "urn:atikviewer:addenda");
assert.equal(fhirExt?.valueInteger, 1);
assert.equal(buildFhirReport(saved)[ "presentedForm" ] !== undefined, true);

// 8) Sunucu, arayüz ve statik demo aynı politikayı kullanıyor (tel bağlantısı).
const api = readFileSync("src/app/api/reports/[id]/addenda/route.ts", "utf8");
assert.match(api, /evaluateAddendum/);
assert.match(api, /orderBy\(desc\(reportVersions\.versionNo\)\)/);
const modal = readFileSync("src/components/ReportPrintModal.tsx", "utf8");
assert.match(modal, /evaluateAddendum/);
assert.match(modal, /summarizeAddendumSignatures/);
assert.match(modal, /addenda: addenda\.map/);
const shim = readFileSync("src/components/StaticApiShim.tsx", "utf8");
assert.match(shim, /evaluateAddendum/);
const fhirRoute = readFileSync("src/app/api/reports/[id]/fhir/route.ts", "utf8");
assert.match(fhirRoute, /buildFhirReport\(r, /);
assert.match(fhirRoute, /addenda: addenda\.length/);

// 9) Ek rapor ayrı SR nesnesi: "Has Addendum To" referansı + ADDENDUM durumu.
const srBase9 = {
  patientName: "Test^Hasta", patientId: "PID-1", patientSex: "F", studyUid: "1.2.3.4.5", studyDate: "20260110",
  institution: "TEST", clinicalInfo: "Baş ağrısı", technique: "Non-kontrast BT", findings: "Bulgu yok.",
  impression: "Normal.", recommendation: "—", approvedBy: "Dr Test", doctorTitle: "Uz.", approvedAt: "2026-01-10T12:00:00Z",
};
const addSr = buildAddendumSr({
  patientName: "Test^Hasta", patientId: "PID-1", patientSex: "F", studyUid: "1.2.3.4.5", studyDate: "20260110",
  institution: "TEST", reportSrUid: "2.25.report-sr-uid", text: "Sonradan eklendi: sol frontal 4 mm odak.",
  createdAt: "2026-02-01T09:00:00Z", createdByName: "Uz. Dr. Ek",
});
const addSrText = new TextDecoder("latin1").decode(addSr);
assert.match(addSrText, /Ek rapor/);
assert.match(addSrText, /Sonradan eklendi: sol frontal 4 mm odak\./);
assert.match(addSrText, /2\.25\.report-sr-uid/, "ek SR'da ekli rapor SR'ye Has Addendum To referansı");
assert.match(addSrText, /ADDENDUM/);
assert.match(addSrText, /Has Addendum To|109089/);
// SOP sınıfı Basic Text SR, ana rapor SR ile aynı sınıf.
assert.match(addSrText, /1\.2\.840\.10008\.5\.1\.4\.1\.1\.88\.11/);
// Ek SR'da hasta kimliği de taşınır (PACS'te çalışmaya bağlanabilsin).
assert.match(addSrText, /Test\^Hasta/);

console.log("PASS ek rapor politikası: anlamsız/yinelenen ek reddi, imza eşleşmesi, SR ve FHIR dışa aktarımı, ayrı SR nesnesi");
