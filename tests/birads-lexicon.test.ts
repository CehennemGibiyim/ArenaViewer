/**
 * BI-RADS sözlük/makro yardımcısı (a-mg).
 * Çalıştırma: npm run test:birads-lexicon
 */
import {
  BIRADS_MANAGEMENT, MASS_MARGINS, biradsReportLine, composeBiradsLexicon, normalizeBiradsCategory,
} from "../src/lib/biradsLexicon";

let ok = 0;
function assert(name: string, cond: boolean) {
  if (!cond) throw new Error(`FAIL: ${name}`);
  ok += 1;
}

// --- kategori normalizasyonu ---
assert("kategori 4C kabul", normalizeBiradsCategory("4C") === "4C");
assert("küçük harf", normalizeBiradsCategory("4c") === "4C");
assert("BI-RADS öneki temizlenir", normalizeBiradsCategory("BI-RADS 5") === "5");
assert("geçersiz null", normalizeBiradsCategory("9") === null);
assert("boş null", normalizeBiradsCategory("") === null);
assert("4 tek başına kabul", normalizeBiradsCategory("4") === "4");

// --- cümle üretimi ---
const mass = composeBiradsLexicon({
  location: "sağ meme üst dış kadran", sizeMm: 14,
  mass: { shape: "irregular", margin: "spiculated", density: "high" },
  category: "4C",
});
assert("kitle cümlesi konum içerir", mass.sentence.includes("sağ meme üst dış kadran"));
assert("boyut yazılır", mass.sentence.includes("14 mm"));
assert("şekil terimi", mass.sentence.includes("düzensiz"));
assert("kenar terimi", mass.sentence.includes("spiküle"));
assert("dansite terimi", mass.sentence.includes("yüksek dansiteli"));
assert("cümle noktayla biter", mass.sentence.trim().endsWith("."));
assert("tanımlayıcı listesi dolu", mass.descriptors.length === 1);
assert("kategori 4C yönetimi biyopsi", mass.management.includes("biyopsi"));
assert("4C şüpheli tanımlayıcı uyarı vermez", !mass.warnings.some((w) => w.includes("şüpheli tanımlayıcı girilmedi")));

// --- kalsifikasyon ---
const calc = composeBiradsLexicon({ location: "sol meme alt iç kadran", calc: "fineLinearBranching", category: "4B" });
assert("kalsifikasyon terimi", calc.sentence.includes("ince lineer/dallanan"));
assert("kalsifikasyon cümlesi", calc.sentence.endsWith("."));
const benignCalc = composeBiradsLexicon({ calc: "vascular", category: "2" });
assert("benign kalsifikasyon kategori 2 uyarı vermez", benignCalc.warnings.length === 0);
assert("vasküler benign", benignCalc.management.includes("rutin tarama"));

// --- eşlik eden bulgular ---
const assoc = composeBiradsLexicon({ associated: ["skinThickening", "axillaryAdenopathy"], category: "4A" });
assert("eşlik eden bulgular yazılır", assoc.sentence.includes("cilt kalınlaşması") && assoc.sentence.includes("aksiller lenfadenopati"));
assert("eşlik eden uyarısı 3 kategorisinde", (() => {
  const r = composeBiradsLexicon({ associated: ["nippleRetraction"], category: "3" });
  return r.warnings.some((w) => w.includes("Kategori 3"));
})());

// --- tutarlılık uyarıları ---
const c1 = composeBiradsLexicon({ mass: { shape: "oval", margin: "circumscribed" }, category: "1" });
assert("kategori 1 + bulgu çelişkisi", c1.warnings.some((w) => w.includes("Kategori 1")));
const c2 = composeBiradsLexicon({ mass: { shape: "irregular", margin: "spiculated" }, category: "2" });
assert("kategori 2 + spiküle çelişkisi", c2.warnings.some((w) => w.includes("Kategori 2")));
const c3 = composeBiradsLexicon({ mass: { shape: "irregular" }, category: "3" });
assert("kategori 3 + düzensiz uyarısı", c3.warnings.some((w) => w.includes("Kategori 3")));
const c4 = composeBiradsLexicon({ mass: { shape: "oval", margin: "circumscribed" }, category: "4A" });
assert("kategori 4 + benign tanımlayıcı uyarısı", c4.warnings.some((w) => w.includes("şüpheli tanımlayıcı girilmedi")));
const c0 = composeBiradsLexicon({ category: "0" });
assert("kategori 0 uyarısı", c0.warnings.some((w) => w.includes("değerlendirme tamamlanmadı")));
assert("kategori 0 yönetimi ek görüntüleme", c0.management.includes("Ek görüntüleme"));
const c6 = composeBiradsLexicon({ category: "6" });
assert("kategori 6 uyarısı", c6.warnings.some((w) => w.includes("biyopsi ile kanıtlanmış")));
const noCat = composeBiradsLexicon({ mass: { shape: "round" }, category: "" });
assert("kategori yoksa uyarı", noCat.warnings.some((w) => w.includes("Kategori geçersiz")));
const noFind = composeBiradsLexicon({ category: "2" });
assert("bulgu yoksa uyarı", noFind.warnings.some((w) => w.includes("Tanımlayıcı seçilmedi")));
assert("bulgu yoksa cümle boş", noFind.sentence === "");
assert("benign yönetim", BIRADS_MANAGEMENT["2"].includes("rutin tarama"));

// --- uç girdiler ---
const negSize = composeBiradsLexicon({ sizeMm: -5, category: "2" });
assert("negatif boyut uyarısı", negSize.warnings.some((w) => w.includes("pozitif bir sayı")));
const huge = composeBiradsLexicon({ sizeMm: 500, category: "2" });
assert("aşırı boyut uyarısı", huge.warnings.some((w) => w.includes("200 mm")));
assert("boyutsuz kitle cümlesi", (() => {
  const r = composeBiradsLexicon({ mass: { shape: "oval" }, category: "2" });
  return r.sentence.includes("oval") && !r.sentence.includes("mm");
})());

// --- rapor satırı ---
const line = biradsReportLine({ location: "sağ meme", sizeMm: 9, mass: { shape: "irregular", margin: "spiculated" }, category: "4C" });
assert("rapor satırı BI-RADS içerir", line.includes("BI-RADS 4C"));
assert("rapor satırı öneri içerir", line.includes("Öneri:"));
assert("rapor satırı hekim notu", line.includes("hekim doğrulaması"));
assert("rapor satırı tek satır", !line.includes("\n"));
assert("kenar etiketi kaynağı", MASS_MARGINS.spiculated === "spiküle");

console.log(`birads-lexicon: ${ok} assert OK`);
