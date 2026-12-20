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
