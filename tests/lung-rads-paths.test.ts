/** Sentetik birim sözleşmeleri; klinik veya gerçek model doğrulaması değildir. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { buildAnalysis } from "../src/lib/analyze";
import { boxesToFindings } from "../src/lib/deepScan";
import { lungRadsCategory, summarize } from "../src/lib/lungrads";
import { buildSampleCase } from "../src/lib/sampleCases";

for (const kind of ["solid", "partsolid", "ggn"] as const) {
  for (const status of ["baseline", "new", "stable", "growing", "unknown"] as const) {
    assert.equal(lungRadsCategory(kind, status, 12, 7), null);
  }
}
const sum = summarize({ id: "test", label: "test", location: "test", kind: "partsolid", points: [{ date: "2026-01-01", diameterMm: 12 }] });
assert.equal(sum?.category, null, "eksik solid bileşen normal kategoriye dönüşmez");
const track = (points: { date: string; diameterMm: number }[]) => summarize({ id: "t", label: "t", location: "t", kind: "solid", points });
assert.equal(track([{ date: "2024-01-01", diameterMm: 5 }, { date: "2026-01-01", diameterMm: 6 }])?.status, "unknown", "12 ayda referans yoksa stabil değil belirsiz");
assert.equal(track([{ date: "2026-01-01", diameterMm: 5 }, { date: "2026-01-01", diameterMm: 6 }])?.status, "unknown", "aynı tarih izlem kanıtı değil");
assert.equal(track([{ date: "2026-01-01", diameterMm: 5 }, { date: "2026-03-01", diameterMm: 6 }])?.status, "stable", "eşik hesaplaması VDT ile yeniden sınıflanmaz");
assert.equal(track([{ date: "2026-01-01", diameterMm: 0 }, { date: "2026-03-01", diameterMm: 6 }])?.vdtDays, null, "sıfır çapla sahte ikilenme süresi yok");
assert.equal(track([{ date: "2026-01-01", diameterMm: 5 }, { date: "2026-03-01", diameterMm: 7 }])?.status, "growing");
const series = buildSampleCase("ct-brain")!;
const findings = boxesToFindings([{ x: 0.2, y: 0.2, w: 0.1, h: 0.1, z0: 1, z1: 2, score: 0.9 }], series, { bytes: new Uint8Array(), dims: [series.slices.length, series.height, series.width], spacing: [1, 1, 1], zStep: 1 });
assert.equal(findings.length, 1);
assert.equal(findings[0].metrics?.lungRads, undefined);
assert.doesNotMatch(findings[0].detail, /Lung-RADS\s+(?:2|3|4A|4B)/);
const legacy = { ...findings[0], metrics: { ...findings[0].metrics, lungRads: "2" } };
const outcome = buildAnalysis({ meta: { modality: "CT", bodyPart: "TORAKS", seriesDescription: "sentetik", sliceCount: series.slices.length }, engine: "cv-heuristic", findings: [legacy] });
assert.equal(outcome.ok, true);
if (outcome.ok) {
  assert.doesNotMatch(outcome.result.impression, /Lung-RADS\s+2/);
  assert.doesNotMatch(outcome.result.recommendation, /Lung-RADS|12 ay|düşük doz/);
}
const workstation = readFileSync("src/components/Workstation.tsx", "utf8");
assert.match(workstation, /Nodül takibi: ölçüm özeti[^"\n]*otomatik öneriler kapalı/);
assert.doesNotMatch(workstation, /Nodül takibi: zaman serisi, Lung-RADS özeti/);
assert.match(workstation, /Segmentasyon editörü: fırça\/silgi[^"\n]*geometri doğrulanırsa SEG\/RTSTRUCT indirme/);
const engine = readFileSync("src/lib/ai/engine.ts", "utf8");
assert.doesNotMatch(engine, /metrics\.lungRads\s*=/);
for (const path of ["src/components/RightPanel.tsx", "src/components/ReportPrintModal.tsx"]) {
  assert.doesNotMatch(readFileSync(path, "utf8"), /f\.metrics\?\.lungRads/, `${path}: eski kategori metriği ayrı görüntülenmez`);
}
console.log("Nodül izleyici ve yeni model raporu Lung-RADS sınırları: PASS (sentetik)");
