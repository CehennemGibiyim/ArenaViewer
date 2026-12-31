/**
 * a-modelops — vaka karışımı standardizasyonu (doğrudan standardizasyon)
 * saf çekirdek testleri. Çalıştırma: npm run test:model-standardization
 *
 * Ana senaryo Simpson paradoksu: v2 her tabakada daha iyi olmasına rağmen
 * zor vakalar ağırlıkta olduğu için **ham** değeri düşük görünür;
 * standardizasyon sonrası sıralama düzelir. Hesaplayıcı hüküm vermez —
 * bu testler yalnız aritmetiği ve dürüstlük korumalarını (eksik tabaka,
 * geçersiz girdi, ağırlık toplamı) kilitler.
 */
import {
  parseStandardizationInput,
  standardizeVersions,
  type StandardVersionInput,
} from "../src/lib/modelStandardization";

let ok = 0;
function assert(name: string, cond: boolean) {
  if (!cond) throw new Error(`FAIL: ${name}`);
  ok += 1;
}
const approx = (a: number | null, b: number, eps = 1e-9) => a !== null && Math.abs(a - b) < eps;

const simpson: StandardVersionInput[] = [
  {
    version: "v1",
    strata: [
      { key: "zorluk:kolay", n: 900, value: 0.9 },
      { key: "zorluk:zor", n: 100, value: 0.5 },
    ],
  },
  {
    version: "v2",
    strata: [
      { key: "zorluk:kolay", n: 100, value: 0.92 },
      { key: "zorluk:zor", n: 900, value: 0.55 },
    ],
  },
];

// --- Havuzlanmış ağırlıklarla Simpson tersine çevirmesi ---
const r = standardizeVersions(simpson);
assert("ağırlık havuzlanmış", r.weightsHow === "havuzlanmis" && !!r.weights);
assert("havuz ağırlıkları 50/50", approx(r.weights!["zorluk:kolay"], 0.5) && approx(r.weights!["zorluk:zor"], 0.5));
assert("ham v1", approx(r.results[0].crude, 0.86));
assert("ham v2", approx(r.results[1].crude, 0.587));
assert("ham sıralama v1 üstte", (r.results[0].crude ?? 0) > (r.results[1].crude ?? 0));
assert("standardize v1", approx(r.results[0].standardized, 0.7));
assert("standardize v2", approx(r.results[1].standardized, 0.735));
assert("standardize sıralama v2 üstte", (r.results[1].standardized ?? 0) > (r.results[0].standardized ?? 0));
assert("Δ standardize pozitif", approx(r.deltaStandardized, 0.035));
assert("Δ ham negatif", approx(r.deltaCrude, -0.273));
assert("özet dürüst sınırı yazar", /Hesaplayıcıdır/.test(r.summary) && /kanıtı değildir/.test(r.summary));

// --- Açık ağırlıklar ---
const rOpen = standardizeVersions(simpson, { weights: { "zorluk:kolay": 0.25, "zorluk:zor": 0.75 } });
assert("açık ağırlık kullanılır", rOpen.weightsHow === "acik" && approx(rOpen.results[0].standardized, 0.6));

// --- Ağırlık toplamı 1 değilse standardizasyon yok (sessiz kırpma yok) ---
const rBadSum = standardizeVersions(simpson, { weights: { "zorluk:kolay": 0.45, "zorluk:zor": 0.45 } });
assert("toplam ≠1: ağırlık yok", rBadSum.weightsHow === "yok" && rBadSum.weights === null);
assert("toplam ≠1: standardize yok ama ham var", rBadSum.results.every((x) => x.standardized === null && x.crude !== null));
assert("toplam ≠1: özet nedeni söyler", /toplamı 1 olmalı/.test(rBadSum.summary));

// --- Ağırlık anahtarı hiçbir sürümde yoksa reddedilir ---
const rGhost = standardizeVersions(simpson, {
  weights: { "zorluk:kolay": 0.4, "zorluk:zor": 0.4, "zorluk:hayalet": 0.2 },
});
assert("hayalet ağırlık anahtarı reddedilir", rGhost.weightsHow === "yok" && /hiçbir sürümde yok/.test(rGhost.summary));

// --- Eksik tabaka: standardize edilmez, ham yine gösterilir ---
const withGap: StandardVersionInput[] = [
  simpson[0],
  { version: "v2-eksik", strata: [{ key: "zorluk:kolay", n: 100, value: 0.92 }] },
];
const rGap = standardizeVersions(withGap);
assert("eksik tabaka standardize edilmez", rGap.results[1].standardized === null && rGap.results[1].crude !== null);
assert("eksik tabaka listelenir", rGap.results[1].missingStrata.join(",") === "zorluk:zor");
assert("eksik tabaka nedeni yazılır", /eksik tabaka/.test(rGap.results[1].reason ?? ""));
assert("Δ standardize hesaplanamaz", rGap.deltaStandardized === null);

// --- Geçersiz girdiler sürümü geçersiz sayar, havuzu etkilemez ---
const withBad: StandardVersionInput[] = [
  { version: "vBozuk", strata: [{ key: "zorluk:kolay", n: 10, value: 1.2 }] },
  ...simpson,
];
const rBad = standardizeVersions(withBad);
assert("değer >1 geçersiz", rBad.results[0].valid === false && rBad.results[0].crude === null);
assert("geçersiz sürüm havuzu bozmaz", rBad.weightsHow === "havuzlanmis" && approx(rBad.weights!["zorluk:kolay"], 0.5));

const invalidCases: [string, StandardVersionInput][] = [
  ["yinelenen tabaka anahtarı", { version: "x", strata: [{ key: "a", n: 1, value: 0.5 }, { key: "a", n: 1, value: 0.6 }] }],
  ["n = 0", { version: "x", strata: [{ key: "a", n: 0, value: 0.5 }] }],
  ["n negatif", { version: "x", strata: [{ key: "a", n: -3, value: 0.5 }] }],
  ["NaN değer", { version: "x", strata: [{ key: "a", n: 5, value: Number.NaN }] }],
  ["boş tabaka listesi", { version: "x", strata: [] }],
  ["etiketsiz sürüm", { version: " ", strata: [{ key: "a", n: 5, value: 0.5 }] }],
];
for (const [name, v] of invalidCases) {
  const rr = standardizeVersions([v, ...simpson]);
  assert(`geçersiz: ${name}`, rr.results[0].valid === false && rr.results[0].problems.length > 0);
}

// Yinelenen sürüm etiketi ikinci kaydı geçersiz sayar.
const dup = standardizeVersions([simpson[0], simpson[0]]);
assert("yinelenen sürüm etiketi geçersiz", dup.results[1].valid === false);

// --- Tek sürüm: delta yok, standardize = ham (kendi dağılımı) ---
const single = standardizeVersions([simpson[0]]);
assert("tek sürümde delta yok", single.deltaStandardized === null && single.deltaCrude === null);
const s0 = single.results[0];
assert("tek sürümde standardize hamla aynı", s0.standardized !== null && s0.crude !== null && approx(s0.standardized, s0.crude));

// --- Boş girdi ---
const empty = standardizeVersions([]);
assert("boş girdi: sonuç yok", empty.results.length === 0 && empty.weightsHow === "yok" && /yok/.test(empty.summary));

// --- parseStandardizationInput ---
const good = parseStandardizationInput(JSON.stringify({ versions: simpson }));
assert("iyi JSON ayrışır", !("error" in good) && good.versions.length === 2);
const goodW = parseStandardizationInput(JSON.stringify({ versions: simpson, weights: { "zorluk:zor": 0.75, "zorluk:kolay": 0.25 } }));
assert("ağırlıklı JSON ayrışır", !("error" in goodW) && !!goodW.weights && approx(goodW.weights["zorluk:zor"], 0.75));
assert("bozuk JSON reddedilir", "error" in parseStandardizationInput("{bozuk"));
assert("versions yoksa reddedilir", "error" in parseStandardizationInput(JSON.stringify({ weights: {} })));
assert("boş versions reddedilir", "error" in parseStandardizationInput(JSON.stringify({ versions: [] })));
assert("sayı olmayan n reddedilir", "error" in parseStandardizationInput(
  JSON.stringify({ versions: [{ version: "v1", strata: [{ key: "a", n: "100", value: 0.5 }] }] }),
));
assert("weights nesne değilse reddedilir", "error" in parseStandardizationInput(
  JSON.stringify({ versions: simpson, weights: [0.5] }),
));

console.log(`model-standardization: ${ok} assert OK`);
