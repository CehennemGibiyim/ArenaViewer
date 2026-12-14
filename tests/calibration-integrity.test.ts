import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  applyCalibration, CALIB_MAX_BLOCKS, chooseThreshold, fitIsotonic, reviewDecision,
  type CalibCase,
} from "../src/lib/calibration";

const mix = (score: number, yes: number, n: number): CalibCase[] =>
  Array.from({ length: n }, (_, i) => ({ score, label: i < yes ? 1 : 0 }));
const near = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-10, `${a} ≠ ${b}`);

// İlk iki skorun onay oranı 0.8 ve 0.2: PAV bunları 0.5 bloğunda birleştirir.
const cases = [...mix(0.1, 8, 10), ...mix(0.3, 2, 10), ...mix(0.9, 8, 10)];
const cal = fitIsotonic(cases);
assert.deepEqual(cal.blocks, [
  { lo: 0.1, hi: 0.3, n: 20, p: 0.5 },
  { lo: 0.9, hi: 0.9, n: 10, p: 0.8 },
]);
assert.equal(cal.ok, true);
for (const s of [0, 0.1, 0.15, 0.2, 0.3]) near(applyCalibration(cal, s), 0.5);
near(applyCalibration(cal, 0.6), 0.65);
near(applyCalibration(cal, 0.9), 0.8);
near(applyCalibration(cal, 1), 0.8);
// Gerçek etki: eskiden 0.2 → 0.45 idi, inceleme kuyruğundan düşüyordu.
assert.equal(reviewDecision(0.2, cal, { showAt: 0.7, inspectAt: 0.47 }).action, "incele");
near(cal.meanShift!, (10 * 0.4 + 10 * 0.2 + 10 * 0.1) / 30);

// Birleştirilmiş orta blok da düz olmalı; komşu aralıkta köprüleme korunmalı.
const middle = fitIsotonic([
  ...mix(0.1, 1, 10), ...mix(0.3, 8, 10),
  ...mix(0.5, 2, 10), ...mix(0.9, 9, 10),
]);
assert.equal(middle.blocks.length, 3);
for (const s of [0.3, 0.4, 0.5]) near(applyCalibration(middle, s), 0.5);
near(applyCalibration(middle, 0.2), 0.3);
near(applyCalibration(middle, 0.7), 0.7);
for (let i = 1; i <= 1000; i++) {
  assert.ok(applyCalibration(middle, i / 1000) >= applyCalibration(middle, (i - 1) / 1000) - 1e-12,
    "düz blok ve köprüleme birlikte monoton olmalı");
}

// Farklı skorlarda aynı onay oranı ayrım sağlamaz: tek plato, geçersiz eşleme.
for (const label of [0, 1] as const) {
  const flat = fitIsotonic([...mix(0.1, label * 15, 15), ...mix(0.9, label * 15, 15)]);
  assert.equal(flat.ok, false);
  assert.equal(flat.blocks.length, 1);
  assert.equal(flat.blocks[0].n, 30);
  assert.equal(applyCalibration(flat, 0.5), 0.5);
}
const samePlateau = fitIsotonic([...mix(0.1, 2, 10), ...mix(0.3, 2, 10), ...mix(0.9, 8, 10)]);
assert.equal(samePlateau.blocks.length, 2);
near(applyCalibration(samePlateau, 0.2), 0.2);

// Birbirinden farklı 64/65 monoton oran: tüm örnekler ve yüksek skor korunmalı.
const many = (count: number) => Array.from({ length: count }, (_, i) => mix(i / 64, i, 65)).flat();
const atLimit = fitIsotonic(many(CALIB_MAX_BLOCKS));
assert.equal(atLimit.ok, true);
assert.equal(atLimit.blocks.length, CALIB_MAX_BLOCKS);
assert.equal(atLimit.blocks.reduce((sum, b) => sum + b.n, 0), atLimit.n);
near(applyCalibration(atLimit, 1), 63 / 65);
const aboveLimit = fitIsotonic(many(CALIB_MAX_BLOCKS + 1));
assert.equal(aboveLimit.ok, false, "bloklar sessizce kesilmek yerine eşleme reddedilir");
assert.equal(aboveLimit.n, 65 * 65);
assert.equal(aboveLimit.blocks.length, 0);
assert.match(aboveLimit.reason, /65 blok.*64 blok sınırı/);
assert.equal(applyCalibration(aboveLimit, 0.99), 0.99, "reddedilen kalibrasyon ham skoru değiştirmez");
assert.equal(reviewDecision(0.75, aboveLimit).calibrated, 0.75);
// Eşik seçimi ham skor yolunu açıkça kullanmaya devam eder; bu, kalibrasyon değildir.
assert.ok(chooseThreshold(many(65), null));
// Route/UI sözleşmesi (çalışma zamanı DB entegrasyon testi değildir).
for (const file of ["src/app/api/ai/feedback/route.ts", "src/components/StaticAdminShim.tsx"]) {
  const source = readFileSync(file, "utf8");
  assert.match(source, /calibration\.ok\s*\?\s*chooseThreshold\(/);
  assert.match(source, /Eşik önerisi yok:.*calibration\.reason/);
}
assert.match(readFileSync("src/components/AdminPanel.tsx", "utf8"), /farklı AI kaynaklarının kararlarını havuzlar/);
console.log("PASS ısotonik blok içi değerler, düz plato, inceleme kararı, monotonluk ve blok sınırı");
