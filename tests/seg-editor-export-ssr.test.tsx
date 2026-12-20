/** Statik React ve kaynak sınırı; tarayıcı/PACS/klinik geometri testi değildir. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import SegEditor from "../src/components/SegEditor";
import { buildSampleCase } from "../src/lib/sampleCases";

const html = renderToStaticMarkup(<SegEditor series={buildSampleCase("ct-brain")!} slice={0} wl={40} ww={400} invert={false} pxMm={1} onClose={() => {}} toast={() => {}} />);
const section = html.match(/<div class="grid grid-cols-1 gap-1" data-testid="seg-export-blocked">([\s\S]*?)<\/div>/)?.[1];
assert.ok(section, "editörde dışa aktarım engeli görünür");
assert.equal((section.match(/<button /g) ?? []).length, 4);
assert.equal((section.match(/disabled=""/g) ?? []).length, 4);
assert.match(html, /Hasta geometrisi doğrulanmadığı için/);
for (const file of ["src/components/SegEditor.tsx", "src/components/ExportMenu.tsx"]) {
  const src = readFileSync(file, "utf8");
  assert.doesNotMatch(src, /\b(?:buildSegDocument|buildRtStruct|sendDerivedToPacs)\s*\(/, `${file}: eski oluşturma/gönderme yolu bağlı değil`);
  assert.match(src, /Hasta geometrisi doğrulanmadı/);
}
const menu = readFileSync("src/components/ExportMenu.tsx", "utf8");
for (const label of ["SEG → PACS", "RTSTRUCT → PACS", "Segmentasyon → DICOM SEG", "Segmentasyon → RTSTRUCT"]) {
  const line = menu.split("\n").find((line) => line.includes(label) && line.includes("<button"));
  assert.ok(line && /\bdisabled\b/.test(line) && !line.includes("onClick"), `${label}: devre dışı ve işleyicisiz`);
}
console.log("Genel SEG/RTSTRUCT arayüz kilidi: PASS (statik render ve kaynak)");
