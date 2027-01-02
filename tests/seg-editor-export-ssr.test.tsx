/**
 * SEG/RTSTRUCT dışa aktarım kapısı — geometri doğrulamasına bağlı.
 * Statik render + kaynak sınırı; tarayıcı/PACS/klinik geometri testi değildir.
 * Geometrisi doğrulanamayan seride indirme kilitli; doğrulanan eksenel seride
 * indirme açık, PACS gönderimi her iki durumda da kapalıdır.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import SegEditor from "../src/components/SegEditor";
import { buildSampleCase } from "../src/lib/sampleCases";
import type { SeriesData, SliceGeometryMetadata } from "../src/lib/types";

const render = (series: SeriesData) =>
  renderToStaticMarkup(<SegEditor series={series} slice={0} wl={40} ww={400} invert={false} pxMm={1} onClose={() => {}} toast={() => {}} />);

// ── doğrulanamayan geometri (örnek olgu): kilit + gerekçe ──
const blockedHtml = render(buildSampleCase("ct-brain")!);
const blocked = blockedHtml.match(/<div class="grid grid-cols-1 gap-1" data-testid="seg-export-blocked">([\s\S]*?)<\/div>/)?.[1];
assert.ok(blocked, "geometri yokken dışa aktarım engeli görünür");
assert.equal((blocked.match(/<button /g) ?? []).length, 4);
assert.equal((blocked.match(/disabled=""/g) ?? []).length, 4);
assert.match(blockedHtml, /Hasta geometrisi doğrulanmadığı/);
assert.match(blockedHtml, /sliceGeometry/, "kilit gerekçesi ekranda (sessiz kilit yok)");
assert.ok(!blockedHtml.includes('data-testid="seg-export-ready"'), "hazır bölümü görünmez");

// ── doğrulanan eksenel geometri: indirme açık, PACS kapalı ──
const geoSlice = (i: number): SliceGeometryMetadata => ({
  ipp: [10.5, -20, -120.5 + i * 2.5],
  iop: [1, 0, 0, 0, 1, 0],
  pixelSpacing: [0.8, 0.7],
  frameOfReferenceUid: "1.2.3.for",
  studyInstanceUid: "1.2.3.study",
  seriesInstanceUid: "1.2.3.series",
  sopClassUid: "1.2.840.10008.5.1.4.1.1.2",
  sopInstanceUid: `1.2.3.sop.${i + 1}`,
});
const verified = {
  id: "s1", modality: "CT", description: "Toraks", bodyPart: "TORAKS",
  patientName: "TEST^HASTA", patientId: "TEST-P001", patientAge: "050Y", patientSex: "M",
  studyDate: "2026-01-27", institution: "TEST", studyUid: "1.2.3.study", seriesUid: "1.2.3.series",
  width: 8, height: 8, pixelSpacing: 0.7, sliceThickness: 2.5,
  slices: [new Int16Array(64), new Int16Array(64), new Int16Array(64)],
  sliceGeometry: [geoSlice(0), geoSlice(1), geoSlice(2)],
} as unknown as SeriesData;
const readyHtml = render(verified);
const ready = readyHtml.match(/<div class="grid grid-cols-1 gap-1" data-testid="seg-export-ready">([\s\S]*?)<\/div>/)?.[1];
assert.ok(ready, "doğrulanmış geometride hazır bölümü görünür");
assert.equal((ready.match(/<button /g) ?? []).length, 4);
assert.equal((ready.match(/disabled=""/g) ?? []).length, 2, "yalnız PACS gönderimi kapalı");
assert.match(readyHtml, /Hasta geometrisi doğrulandı/);
assert.ok(!readyHtml.includes('data-testid="seg-export-blocked"'), "kilit bölümü görünmez");

// ── kaynak sözleşmesi ──
const segSrc = readFileSync("src/components/SegEditor.tsx", "utf8");
assert.match(segSrc, /verifySegGeometry\(/, "editör geometriyi doğrular");
assert.match(segSrc, /\bbuildSegDocument\(/, "SEG indirme yazıcıya bağlı");
assert.match(segSrc, /\bbuildRtStruct\(/, "RTSTRUCT indirme yazıcıya bağlı");
assert.match(segSrc, /if \(!series \|\| !geo\?\./, "yazıcı yalnız doğrulamada çağrılır");
assert.match(segSrc, /maskPixelCount\(mask\) === 0/, "boş maskede indirme yok");
const menu = readFileSync("src/components/ExportMenu.tsx", "utf8");
assert.doesNotMatch(menu, /\b(?:buildSegDocument|buildRtStruct|sendDerivedToPacs)\s*\(/, "ExportMenu: eski oluşturma/gönderme yolu bağlı değil");
for (const label of ["SEG → PACS", "RTSTRUCT → PACS", "Segmentasyon → DICOM SEG", "Segmentasyon → RTSTRUCT"]) {
  const line = menu.split("\n").find((line) => line.includes(label) && line.includes("<button"));
  assert.ok(line && /\bdisabled\b/.test(line) && !line.includes("onClick"), `${label}: devre dışı ve işleyicisiz`);
}
console.log("SEG/RTSTRUCT geometri kapısı: PASS (statik render ve kaynak)");
