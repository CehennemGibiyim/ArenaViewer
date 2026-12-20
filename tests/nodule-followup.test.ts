/** Güvenlik durdurmasının sentetik davranışı; kılavuz veya klinik validasyon değildir. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { followUpRecommendation, type FollowUpInput } from "../src/lib/noduleFollowUp";

const inputs: FollowUpInput[] = [
  { kind: "solid", diameterMm: 4 },
  { kind: "solid", diameterMm: 12, risk: "yuksek" },
  { kind: "solid", diameterMm: NaN, risk: "dusuk" },
  { kind: "solid", diameterMm: -5, risk: "orta" as never },
  { kind: "partsolid", diameterMm: 7 },
  { kind: "partsolid", diameterMm: 12, solidMm: 9, multiple: true },
  { kind: "ggn", diameterMm: 20 },
];
for (const input of inputs) for (const context of ["tarama", "insidental"] as const) {
  const result = followUpRecommendation(input, context);
  assert.equal(result.context, context);
  assert.equal(result.followUpMonths, null, "null = değerlendirilmedi");
  assert.match(result.followUpLabel, /Değerlendirilmedi/);
  assert.deepEqual(result.actions, []);
  assert.match(result.caution ?? "", /izlem gerekmediği anlamına gelmez/);
  assert.doesNotMatch(JSON.stringify(result), /rutin izlem gerekmez|izlem önerilmez|PET\/BT|biyopsi/i);
}
const ui = readFileSync("src/components/NoduleTracker.tsx", "utf8");
assert.doesNotMatch(ui, /solidMm: sum\.latest\.solidMm \?\? 0/);
assert.doesNotMatch(ui, /useState<NoduleRisk>\("dusuk"\)/);
assert.match(ui, /takip gerekmediği anlamına gelmez/);
console.log("Nodül takip önerisi güvenlik durdurması: PASS (sentetik)");
