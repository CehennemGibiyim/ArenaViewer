/**
 * c-measure-history: ekran ölçümleri → sunucu geçmişi köprüsü.
 *
 * Kapsam: piksel→mm ölçeği, uzun eksen hesabı (uzunluk/elipsoid/dikdörtgen),
 * yazılamayan türlerin atlanması, etiket normalizasyonu/çakışma çözümü ve
 * sunucu kayıtlarının alanları. API'nin kendi sınırları (0 < mm ≤ 500, ISO tarih)
 * burada da uygulanır; ayrıca uçların bağlı olduğu kaynak değişmezleri sınanır.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Annotation } from "../src/lib/types";
import {
  MAX_HISTORY_MM, annotationLongMm, buildHistoryEntries, dedupeLabels, defaultLabelFor,
  historyCandidates, isMeasurableKind, normalizeLabel, scaleOrDefault,
} from "../src/lib/measurementHistoryBridge";

let failed = 0;
const ok = (cond: boolean, msg: string) => {
  if (cond) console.log(`PASS ${msg}`);
  else { failed++; console.error(`FAIL ${msg}`); }
};
const eq = (a: unknown, b: unknown, msg: string) =>
  ok(JSON.stringify(a) === JSON.stringify(b), `${msg} (beklenen ${JSON.stringify(b)}, gelen ${JSON.stringify(a)})`);

const ann = (over: Partial<Annotation>): Annotation => ({
  id: "a1", kind: "length", slice: 0, points: [{ x: 0, y: 0 }, { x: 3, y: 4 }], ...over,
});

// ── ölçek ──
eq(scaleOrDefault(0.5), { pxMm: 0.5, assumed: false }, "geçerli ölçek korunur");
eq(scaleOrDefault(0), { pxMm: 1, assumed: true }, "sıfır ölçek 1'e düşer ve işaretlenir");
eq(scaleOrDefault(Number.NaN), { pxMm: 1, assumed: true }, "NaN ölçek 1'e düşer");
eq(scaleOrDefault(-2), { pxMm: 1, assumed: true }, "negatif ölçek 1'e düşer");

// ── uzun eksen ──
eq(annotationLongMm(ann({}), 1), 5, "uzunluk: 3-4-5 üçgeni 5 mm");
eq(annotationLongMm(ann({}), 0.5), 2.5, "uzunluk: piksel ölçeği uygulanır");
eq(annotationLongMm(ann({ points: [{ x: 0, y: 0 }] }), 1), null, "eksik nokta → null");
eq(annotationLongMm(ann({ kind: "ellipsoid", points: [{ x: 0, y: 0 }, { x: 10, y: 6 }], text: "12" }), 1), 12, "elipsoid: üç eksenin en büyüğü (metin d3)");
eq(annotationLongMm(ann({ kind: "ellipsoid", points: [{ x: 0, y: 0 }, { x: 10, y: 6 }] }), 1), 10, "elipsoid: metin yoksa d1/d2 ortalaması d1'i geçmez");
eq(annotationLongMm(ann({ kind: "rect", points: [{ x: 0, y: 0 }, { x: 4, y: 9 }] }), 2), 18, "dikdörtgen: uzun kenar × ölçek");
eq(annotationLongMm(ann({ kind: "ellipse" }), 1), null, "elips ROI uzunluk üretmez");
eq(annotationLongMm(ann({ kind: "polygon" }), 1), null, "çokgen uzunluk üretmez");
eq(annotationLongMm(ann({ kind: "angle" }), 1), null, "açı uzunluk üretmez");
eq(annotationLongMm(ann({}), 0), null, "geçersiz ölçekte null");

ok(!isMeasurableKind("polygon") && isMeasurableKind("length"), "ölçülebilir türler sınırlı");

// ── adaylar ──
const list: Annotation[] = [
  ann({ id: "l1", kind: "length", slice: 2, points: [{ x: 0, y: 0 }, { x: 10, y: 0 }], stats: { mean: 42.34, std: 1, min: 0, max: 1, pixelCount: 10 } }),
  ann({ id: "r1", kind: "rect", slice: 4, points: [{ x: 0, y: 0 }, { x: 3, y: 8 }] }),
  ann({ id: "e1", kind: "ellipse", slice: 1 }),
  ann({ id: "p1", kind: "polygon", slice: 1 }),
  ann({ id: "zero", kind: "length", slice: 5, points: [{ x: 0, y: 0 }, { x: 0, y: 0 }] }),
  ann({ id: "huge", kind: "length", slice: 6, points: [{ x: 0, y: 0 }, { x: 600, y: 0 }] }),
];
const built = historyCandidates(list, 1);
eq(built.candidates.map((c) => c.id), ["l1", "r1"], "yalnız ölçülebilir ve geçerli adaylar");
eq(built.skipped, 2, "sıfır ve 500 mm üstü ölçümler 'atlandı' sayılır");
const l1 = built.candidates[0];
eq(l1.longMm, 10, "uzunluk mm'ye çevrilir");
eq(l1.hu, 42.3, "ROI ortalaması HU olarak taşınır (1 hane)");
eq(l1.defaultLabel, "Uzunluk · K3", "varsayılan etiket tür + kesit");
eq(defaultLabelFor(ann({ text: " sağ alt lob nodülü " })), "sağ alt lob nodülü", "kullanıcı metni etiket olur");
eq(historyCandidates([ann({ kind: "length", points: [{ x: 0, y: 0 }, { x: MAX_HISTORY_MM + 1, y: 0 }] })], 1).candidates.length, 0, "sınır üstü ölçüm aday olmaz");

// ── etiketler ──
eq(normalizeLabel("  a   b  ", "x"), "a b", "boşluklar sadeleşir");
eq(normalizeLabel("", "yedek"), "yedek", "boş etiket yedeğe düşer");
eq(normalizeLabel("   ", "yedek"), "yedek", "yalnız boşluk yedeğe düşer");
ok(normalizeLabel("x".repeat(200), "y").length === 128, "etiket 128 karaktere kırpılır");
eq(
  dedupeLabels([{ id: "1", label: "Nodül" }, { id: "2", label: "nodül" }, { id: "3", label: "Nodül" }]),
  [{ id: "1", label: "Nodül" }, { id: "2", label: "nodül (2)" }, { id: "3", label: "Nodül (3)" }],
  "çakışan etiketler (2)/(3) ile ayrılır (büyük/küçük harf duyarsız)",
);

// ── kayıtlar ──
const base = {
  candidates: historyCandidates(list, 1).candidates,
  patientId: "P-1",
  patientName: "TEST HASTA",
  studyDate: "2026-03-01",
  anatomy: "AKCİĞER",
};
const all = buildHistoryEntries(base);
eq(all.entries.length, 2, "tüm adaylar yazılır");
eq(all.entries[0], {
  patientId: "P-1", patientName: "TEST HASTA", studyDate: "2026-03-01", label: "Uzunluk · K3",
  anatomy: "AKCİĞER", kind: "length", longMm: 10, hu: 42.3,
}, "kayıt alanları API sözleşmesiyle aynı");
eq(buildHistoryEntries({ ...base, selectedIds: ["r1"] }).entries.map((e) => e.label), ["Dikdörtgen ROI · K5"], "yalnız seçilenler yazılır");
eq(buildHistoryEntries({ ...base, labels: { l1: "hedef lezyon" } }).entries[0].label, "hedef lezyon", "kullanıcı etiketi önceliklidir");
eq(buildHistoryEntries({ ...base, labels: { l1: "aynı", r1: "aynı" } }).entries.map((e) => e.label), ["aynı", "aynı (2)"], "istek içi etiket çakışması çözülür");
eq(buildHistoryEntries({ ...base, patientId: "" }).entries.length, 0, "hasta kimliği yoksa kayıt yok");
eq(buildHistoryEntries({ ...base, studyDate: "01.03.2026" }).entries.length, 0, "ISO olmayan tarih yazılmaz");
eq(buildHistoryEntries({ ...base, selectedIds: [] }).entries.length, 0, "seçim yoksa kayıt yok");
eq(buildHistoryEntries({ ...base, selectedIds: [] }).skipped, 2, "seçilmeyenler atlandı olarak raporlanır");
const trimmed = buildHistoryEntries({ ...base, patientName: "  ", anatomy: "  " });
ok(trimmed.entries[0].patientName === undefined && trimmed.entries[0].anatomy === undefined, "boş hasta adı/bölge kayda yazılmaz");

// ── kaynak değişmezleri ──
const src = (p: string) => readFileSync(join(process.cwd(), p), "utf8");
const rightPanel = src("src/components/RightPanel.tsx");
ok(rightPanel.includes("MeasurementHistoryWriter") && rightPanel.includes("MeasureHistoryPanel"), "Ölçüm sekmesi yazma ve geçmiş panellerine bağlı");
const nuclear = src("src/components/NuclearPanel.tsx");
ok(nuclear.includes("/api/measurements") && nuclear.includes("suv,"), "nükleer panel SUV'lu ölçümü geçmişe yazar");
const writer = src("src/components/MeasurementHistoryWriter.tsx");
ok(writer.includes("buildHistoryEntries") && writer.includes("/api/measurements"), "yazma paneli köprüyü ve ucu kullanır");
const route = src("src/app/api/measurements/route.ts");
// Kurum anahtarı (t-privacy): tekil hedef artık depoda ve **org dahil**
// (`org, patient_id, study_date, label`); uç yalnız kapsamlı depoyu çağırır.
const repo = src("src/lib/server/measurementRepo.ts");
// Not: kaynak metninde "…<nokta>org" aramak CodeQL'de "eksik URL sanitizasyonu"
// olarak işaretleniyor (`.org` gerçek bir üst düzey alan adı). Arama yerine hedef
// dizisi ayrıştırılıp sütun adları tek tek denetlenir.
const target = repo.slice(repo.indexOf("target: ["), repo.indexOf("],", repo.indexOf("target: [")));
ok(repo.includes("onConflictDoUpdate"), "depo çakışmada günceller");
ok(["org", "patientId", "studyDate", "label"].every((c) => new RegExp(`\\b${c}\\b`).test(target)),
  `kurum anahtarı tekil hedefe dahil: ${target.replace(/\s+/g, " ").slice(0, 120)}`);
ok(route.includes("measurement.save"), "sunucu kaydı denetime yazar");
ok(route.includes("upsertMeasurements") && route.includes("scopeForUser"), "uç kapsamı oturumdan türetip kapsamlı depoyu çağırır");

if (failed) {
  console.error(`\n${failed} ölçüm geçmişi testi başarısız.`);
  process.exit(1);
}
console.log("\nTüm ölçüm geçmişi köprüsü testleri geçti.");
