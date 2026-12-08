/**
 * Kesit alıntısı (r-style-cite) saf mantık testleri.
 * Çalıştırma: npm run test:style-cite
 */
import {
  appendCitations,
  citationLine,
  citedSlices,
  matchCitations,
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

console.log(`style-cite: ${ok} assert OK`);
