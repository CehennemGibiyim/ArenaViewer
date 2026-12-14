import assert from "node:assert/strict";
import { ctpSvdSummary, relToAbsoluteCbf } from "../src/lib/ctp";
import { perfusionFromRegions } from "../src/lib/perfusionSeries";
import { ctpSummary, strokeCsv } from "../src/lib/stroke";

// rCBF çıktısı normal dokuya oranlanmıyor: örnekleme süresi değiştiğinde
// aynı dizilerin AIF ölçekli dekonvolüsyon katsayısı da değişir.
const curves = (dt: number) => {
  const t = Array.from({ length: 40 }, (_, i) => i * dt);
  const aif = t.map((_, i) => 400 * Math.exp(-((i - 6) ** 2) / (2 * 2.2 ** 2)));
  return { tissue: { t, v: aif.map((v) => v * 0.4) }, aif: { t, v: aif } };
};
const one = ctpSummary(curves(1));
const two = ctpSummary(curves(2));
assert.ok(one.rcbf !== null && two.rcbf !== null);
assert.ok(Math.abs(one.rcbf - 0.4) < 1e-5 && Math.abs(two.rcbf - 0.2) < 1e-5);
// Eski 0.3 sabit kıyası farklı sonuç verirdi; artık referans yokken karar yok.
assert.ok(one.rcbf > 0.3 && two.rcbf < 0.3);
for (const result of [one, two, ctpSummary({ ...curves(1), calibration: { rho: 0.6, hematocrit: 0.45 } })]) {
  assert.equal(result.coreLikely, null);
  assert.equal(result.penumbraLikely, null);
  assert.equal(result.cbfAbsoluteMl, null);
  assert.match(result.absoluteReason!, /doğrulanmadı/);
  assert.match(result.caveat, /Normal doku referansı/);
  const csv = strokeCsv({ ctp: result });
  assert.match(csv, /Core adayı;belirlenemedi/);
  assert.match(csv, /Penumbra adayı;belirlenemedi/);
}
for (const rho of [-1, 0.3, 0.6, 0.9, 2, NaN]) {
  const result = relToAbsoluteCbf({ rcbf: 0.4, rho, hematocrit: 0.45 });
  assert.equal(result.cbfMl, null);
  assert.equal(result.factor, null);
  assert.match(result.reason!, /doğrulanmadı/);
}
// Canlı AIF + düz doku: referans 0 olduğu hâlde bölgelerin core veya normal
// sayılması yerine her iki çok bölgeli hesap da açıkça sonuç üretmez.
const raw = curves(1);
const flat = { t: raw.aif.t, v: raw.aif.v.map(() => 0) };
assert.equal(ctpSvdSummary([raw.aif, flat]), null);
assert.equal(perfusionFromRegions([{ label: "doku", voxels: 1, curve: flat }], raw.aif), null);
console.log("PASS CTP: referanssız karar ve doğrulanmamış mutlak birim üretilmez (sentetik eğriler)");
