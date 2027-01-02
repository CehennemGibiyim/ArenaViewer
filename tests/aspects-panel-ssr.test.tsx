/** Başlangıç durumunun izole React renderı; etkileşim veya klinik doğrulama değildir. */
import assert from "node:assert/strict";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import StructuredScorePanel from "../src/components/StructuredScorePanel";

const html = renderToStaticMarkup(<StructuredScorePanel modality="CT" bodyPart="BEYIN" onApply={() => { throw new Error("render sırasında rapor yazılamaz"); }} />);
assert.match(html, /Skor <b>kesinleşmedi/);
assert.doesNotMatch(html, /ASPECTS 0/);
assert.doesNotMatch(html, /Rapor metnine ekle/);
assert.match(html, /<button[^>]*disabled=""[^>]*>🧠 ASPECTS metnini ekle<\/button>/);
assert.match(html, /type="checkbox"(?![^>]*checked)/);
console.log("ASPECTS panel başlangıç durumu: PASS (sentetik statik render)");

// a-stroke: yüklü seri prop'u düğmeyi etkinleştirir; yokken sahte üretim yok
const withSeries = renderToStaticMarkup(
  <StructuredScorePanel modality="CT" bodyPart="BEYIN" onApply={() => {}} ctpSeries={{
    slices: [new Int16Array(16), new Int16Array(16), new Int16Array(16)],
    width: 4, height: 4, pixelSpacing: 0.5, sliceThickness: 5,
  }} />,
);
assert.match(html, /<button[^>]*disabled=""[^>]*>📐 Yüklü seriden eğri üret<\/button>/);
assert.match(withSeries, /<button(?![^>]*disabled="")[^>]*>📐 Yüklü seriden eğri üret<\/button>/);
console.log("CTP seri ROI düğmesi durumu: PASS (sentetik statik render)");

// a-stroke PACS: eksik (lazy) seride düğme etkin kalır ama tamamlama uyarısı görünür
const incomplete = renderToStaticMarkup(
  <StructuredScorePanel modality="CT" bodyPart="BEYIN" onApply={() => {}} ctpSeries={{
    slices: [new Int16Array(16), new Int16Array(16), new Int16Array(16)],
    width: 4, height: 4, pixelSpacing: 0.5, sliceThickness: 5, complete: false,
  }} onPrepareCtpSeries={async () => true} />,
);
assert.match(incomplete, /eksik kare içeriyor/);
assert.doesNotMatch(withSeries, /eksik kare içeriyor/);
console.log("CTP eksik seri uyarısı durumu: PASS (sentetik statik render)");
