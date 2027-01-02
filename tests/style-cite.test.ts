/**
 * Kesit alıntısı (r-style-cite) saf mantık testleri.
 * Çalıştırma: npm run test:style-cite
 */
import {
  appendCitations,
  citationLine,
  citedSlices,
  findingHasRoi,
  matchCitations,
  sentenceGrounding,
  type CiteFinding,
} from "../src/lib/draftCitations";

let ok = 0;
function assert(name: string, cond: boolean) {
  if (!cond) throw new Error(`FAIL: ${name}`);
  ok += 1;
}

const findings: CiteFinding[] = [
  { label: "Posterobazal nodül", slice: 42 },
  { label: "Plevral efüzyon", slice: 18 },
  { label: "Mediastinal lenfadenopati", slice: 27 },
  { label: "Kemik lezyonu", slice: 61 },
];

// --- citedSlices ---
assert("kesit numarası okunur", citedSlices("Kesit 42'de nodül.").has(42));
assert("büyük harf kesit", citedSlices("KESİT 7: efüzyon").has(7));
assert("iki nokta kabul", citedSlices("kesit: 99").has(99));
assert("sayı yoksa boş", citedSlices("Kesit alıntısı yok.").size === 0);
assert("sıfır kesit sayılmaz", citedSlices("Kesit 0").size === 0);

// --- matchCitations ---
const a = matchCitations("Sağ akciğer posterobazal segmentte nodül izlenmektedir.", findings);
assert("etiket sözcüğüyle eşleşir", a.length === 1 && a[0].slice === 42 && a[0].via === "metin");

const b = matchCitations("Kesit 18'de plevral efüzyon görüldü.", findings);
assert("kesit numarası yolu", b.length === 1 && b[0].via === "kesit");

const c = matchCitations("Kesit 18 ve Kesit 42 bulguları.", findings);
assert("açık kesitler alıntılanır", c.length === 2 && c.every((x) => x.via === "kesit"));

const d = matchCitations("Tamamen ilgisiz bir metin.", findings);
assert("eşleşme yoksa alıntı yok", d.length === 0);

// Türkçe harf duyarlılığı: İ/I katlanır, ç/ğ/ö/ş/ü korunur.
const e = matchCitations("PLEVRAL EFÜZYON izlendi.", findings);
assert("büyük harf Türkçe eşleşir", e.length === 1 && e[0].slice === 18);

// Eşik: 3 sözcüklü etiketin 1 sözcüğü yetmez.
const f = matchCitations("Lenfadenopati saptanmadı.", findings);
assert("etiketin tek sözcüğü yetmez", f.length === 0);

// Aynı kesit iki bulguda → tek alıntı.
const dup = matchCitations("Kesit 42: nodül ve plevral efüzyon.", [
  { label: "Posterobazal nodül", slice: 42 },
  { label: "Plevral efüzyon", slice: 42 },
]);
assert("aynı kesit tek kez", dup.length === 1);

// Geçersiz kesit atlanır.
const bad = matchCitations("Kesit 42 nodül.", [
  { label: "Posterobazal nodül", slice: 0 },
  { label: "Posterobazal nodül", slice: Number.NaN },
]);
assert("geçersiz kesit atlanır", bad.length === 0);

// Aynı etiket iki kez → tek alıntı.
const same = matchCitations("Kesit 42 ve 43 nodül.", [
  { label: "Posterobazal nodül", slice: 42 },
  { label: "Posterobazal nodül", slice: 43 },
]);
assert("aynı etiket tek kez", same.length === 1 && same[0].slice === 42);

// --- citationLine ---
assert("satır biçimi", citationLine(a) === "Kesit alıntıları: Kesit 42 — Posterobazal nodül");
assert("boş alıntı boş satır", citationLine([]) === "");
const many = Array.from({ length: 9 }, (_, i) => ({ label: `Bulgu ${i}`, slice: i + 1, via: "metin" as const }));
const longLine = citationLine(many, 6);
assert("satır kısaltılır", longLine.includes("+3 bulgu") && !longLine.includes("Bulgu 7"));
assert("uzun etiket kırpılır", citationLine([{ label: "x".repeat(120), slice: 5, via: "metin" }]).includes("…"));

// --- appendCitations ---
const r1 = appendCitations("Posterobazal nodül izlendi.", findings);
assert("metne satır eklenir", r1.text.startsWith("Posterobazal nodül izlendi.") && r1.text.includes("Kesit alıntıları:"));
assert("sayılar doğru", r1.cited === 1 && r1.total === 4);
const r2 = appendCitations(r1.text, findings);
assert("ikinci kez eklenmez", r2.text === r1.text);
assert("yeni satırla ayrılır", r1.text.includes("\n\nKesit alıntıları:"));
const r3 = appendCitations("Kesit 42 nodül.", findings);
assert("kesit alıntısı varsa tekrar yazılmaz", r3.text === "Kesit 42 nodül.");
assert("kural dışı bulgu sayılmaz", appendCitations("x", [{ label: "A", slice: 0 }]).total === 0);
assert("alıntı yoksa metin değişmez", appendCitations("İlgisiz.", findings).text === "İlgisiz.");

// --- ROI bağlama (r-style-cite devamı): id/roi taşınır, satır eki dürüst ---
const roiFindings: CiteFinding[] = [
  { label: "Posterobazal nodül", slice: 42, id: "f-42", roi: true },
  { label: "Plevral efüzyon", slice: 18, id: "f-18", roi: false },
  { label: "Mediastinal lenfadenopati", slice: 27 },
];
const g = matchCitations("Kesit 42 ve Kesit 18 ve Kesit 27 bulguları.", roiFindings);
assert("roi/id alıntıya taşınır", g.length === 3 && g[0].id === "f-42" && g[0].roi === true && g[1].id === "f-18" && g[1].roi === false);
assert("id yoksa null, roi yoksa false", g[2].id === null && g[2].roi === false);
assert("ROI satır eki", citationLine([g[0]]) === "Kesit alıntıları: Kesit 42 — Posterobazal nodül (ROI)");
assert("ROI'siz satır biçimi değişmez", citationLine([g[1]]) === "Kesit alıntıları: Kesit 18 — Plevral efüzyon");
const gr = appendCitations("Kesit 42 nodül, Kesit 18 efüzyon.", roiFindings);
assert("withRoi sayılır", gr.withRoi === 1 && gr.cited === 2);
const badIds = matchCitations("Kesit 5 ve Kesit 6 lezyon.", [
  { label: "Küçük lezyon", slice: 5, id: "  " },
  { label: "Başka lezyon", slice: 6, id: "a b" },
]);
assert("boş/boşluklu id null olur", badIds.length === 2 && badIds.every((c) => c.id === null));
const padded = matchCitations("Kesit 9 lezyon.", [{ label: "Dolgu lezyon", slice: 9, id: "  f-9  " }]);
assert("id kırpılır", padded.length === 1 && padded[0].id === "f-9");
const roi1 = appendCitations("Posterobazal nodül izlendi.", roiFindings);
assert("ROI satırı eklenir", roi1.text.includes("(ROI)"));
assert("ROI satırı ikinci kez eklenmez", appendCitations(roi1.text, roiFindings).text === roi1.text);

// --- findingHasRoi matrisi ---
const box = { x: 0.1, y: 0.2, w: 0.3, h: 0.4 };
assert("roi: genel kutu varsa true", findingHasRoi({ bbox: box, sliceIndex: 3 }) === true);
assert("roi: kesit kutusu anahtar kesitte true", findingHasRoi({ bbox: null, sliceIndex: 3, sliceBoxes: { 3: box } }) === true);
assert("roi: kesit kutusu başka kesitte false", findingHasRoi({ bbox: null, sliceIndex: 3, sliceBoxes: { 4: box } }) === false);
assert("roi: kutu yoksa false", findingHasRoi({ bbox: null, sliceIndex: 3 }) === false);
assert("roi: bulgu yoksa false", findingHasRoi(null) === false && findingHasRoi(undefined) === false);

// --- sentenceGrounding (r-genai: alıntısız cümle denetimi) ---
{
  const g1 = sentenceGrounding("Sağ akciğer posterobazal segmentte nodül izlenmektedir. Hastada yaygın kemik metastazı düşünülmektedir.", findings);
  assert("etiket sözcüğü cümleyi dayandırır", g1.grounded === 1 && g1.total === 2);
  assert("uydurma cümle alıntısız sayılır", g1.uncited === 1);
  const g2 = sentenceGrounding("Kesit 18'de sıvı artışı mevcuttur. Kesit 99'da ölçüm tekrarlandı.", findings);
  assert("kesit numarası cümleyi dayandırır (bilinmeyen numara dayandırmaz)", g2.grounded === 1 && g2.uncited === 1);
  const withLine = appendCitations("Posterobazal nodül izlendi. Tamamen uydurma bir cümle yazıldı.", findings);
  const g3 = sentenceGrounding(withLine.text, findings);
  assert("alıntı satırı hesaba katılmaz", g3.total === 2 && g3.uncited === 1);
  assert("CiteResult alıntısız sayacı taşır", withLine.uncitedSentences === g3.uncited && withLine.groundedSentences + withLine.uncitedSentences === withLine.totalSentences);
  const g4 = sentenceGrounding("Kısa not. ++ ##", findings);
  assert("kısa parçalar cümle sayılmaz", g4.total === 0 && g4.uncited === 0);
  const g5 = sentenceGrounding("", findings);
  assert("boş taslakta sayaçlar sıfır", g5.total === 0 && g5.grounded === 0 && g5.uncited === 0);
}

console.log(`style-cite: ${ok} assert OK`);
