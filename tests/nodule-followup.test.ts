/**
 * Nodül takip önerisi — Fleischner 2017 / bağlam ayrımı (a-track).
 * Çalıştırma: npm run test:nodule-followup
 */
import { followUpRecommendation } from "../src/lib/noduleFollowUp";

let ok = 0;
function assert(name: string, cond: boolean) {
  if (!cond) throw new Error(`FAIL: ${name}`);
  ok += 1;
}
const f = (i: Parameters<typeof followUpRecommendation>[0], c?: "tarama" | "insidental") =>
  followUpRecommendation(i, c ?? "insidental");

// --- bağlam ayrımı ---
const t = f({ kind: "solid", diameterMm: 12 }, "tarama");
assert("tarama bağlamı Lung-RADS der", t.framework.includes("Lung-RADS"));
assert("tarama bağlamı uyarı taşır", t.caution !== null);
assert("tarama bağlamı izlem ayı uydurmaz", t.followUpMonths === null);
const inc = f({ kind: "solid", diameterMm: 12 });
assert("insidental bağlam Fleischner der", inc.framework.includes("Fleischner 2017"));
assert("insidental bağlam uyarı taşımaz", inc.caution === null);

// --- solid, düşük risk ---
assert("<6 mm rutin izlem yok", f({ kind: "solid", diameterMm: 4 }).followUpMonths === null);
assert("<6 mm metni", f({ kind: "solid", diameterMm: 4 }).followUpLabel.includes("Rutin izlem"));
assert("5.9 mm hâlâ rutin yok", f({ kind: "solid", diameterMm: 5.9 }).followUpMonths === null);
assert("6 mm izlem başlar", f({ kind: "solid", diameterMm: 6 }).followUpMonths === 6);
assert("8 mm 6 ay", f({ kind: "solid", diameterMm: 8 }).followUpMonths === 6);
assert("8.1 mm 3 ay", f({ kind: "solid", diameterMm: 8.1 }).followUpMonths === 3);
assert(">8 mm PET/biyopsi", f({ kind: "solid", diameterMm: 12 }).actions.some((a) => a.includes("PET")));
assert(">8 mm doku örneklemesi", f({ kind: "solid", diameterMm: 12 }).actions.some((a) => a.includes("doku örneklemesi")));

// --- solid, yüksek risk ---
const hi = f({ kind: "solid", diameterMm: 5, risk: "yuksek" });
assert("yüksek risk <6 mm 12 ay düşün", hi.followUpMonths === 12);
assert("yüksek risk notu", hi.followUpLabel.includes("düşünülebilir"));
assert("yüksek risk 6-8 mm", f({ kind: "solid", diameterMm: 7, risk: "yuksek" }).followUpMonths === 6);
assert("risk sınıfı hesaplanmaz, kullanıcıdan alınır", f({ kind: "solid", diameterMm: 5 }).note.includes("hekim değerlendirmesinde"));

// --- buzlu cam ---
const g4 = f({ kind: "ggn", diameterMm: 4 });
assert("GGO <6 rutin yok", g4.followUpMonths === null);
const g8 = f({ kind: "ggn", diameterMm: 8 });
assert("GGO ≥6 → 6 ay", g8.followUpMonths === 6);
assert("GGO 5 yıla kadar izlem", g8.followUpLabel.includes("5 yıl"));
assert("GGO solid bileşen uyarısı", g8.actions.some((a) => a.includes("Solid bileşen")));

// --- kısmen solid ---
const ps5 = f({ kind: "partsolid", diameterMm: 5 });
assert("kısmen solid <6 rutin yok", ps5.followUpMonths === null);
const ps7 = f({ kind: "partsolid", diameterMm: 7, solidMm: 4 });
assert("kısmen solid 3-6 ay", ps7.followUpMonths === 3 && ps7.followUpLabel.includes("3–6 ay"));
assert("kısmen solid yıllık izlem", ps7.actions.some((a) => a.includes("yılda bir")));
const ps9 = f({ kind: "partsolid", diameterMm: 9, solidMm: 8 });
assert("solid bileşen ≥8 ileri değerlendirme", ps9.actions.some((a) => a.includes("doku örneklemesi")));
const ps6 = f({ kind: "partsolid", diameterMm: 8, solidMm: 6 });
assert("solid bileşen 6-8 → 3-6 ay", ps6.followUpMonths === 3);
assert("Lung-RADS'tan farklı: kısmen solid 8 mm 6 ay değil", ps6.followUpMonths !== 6);

// --- çoklu nodül / uç girdiler ---
assert("çoklu nodülde not", f({ kind: "solid", diameterMm: 9, multiple: true }).note.includes("en şüpheli"));
assert("negatif çap 0 sayılır", f({ kind: "solid", diameterMm: -5 }).followUpMonths === null);
assert("NaN çap 0 sayılır", f({ kind: "solid", diameterMm: Number.NaN }).followUpMonths === null);
assert("solidMm verilmezse 0", f({ kind: "partsolid", diameterMm: 7 }).followUpMonths === 3);
assert("bilinmeyen risk düşük sayılır", f({ kind: "solid", diameterMm: 5, risk: "orta" as never }).followUpMonths === null);
assert("her sonuç framework taşır", !!f({ kind: "ggn", diameterMm: 3 }).framework);
assert("her sonuç note taşır", f({ kind: "ggn", diameterMm: 3 }).note.length > 20);

console.log(`nodule-followup: ${ok} assert OK`);
