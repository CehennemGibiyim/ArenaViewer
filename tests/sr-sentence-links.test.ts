/**
 * r-link — cümle–bulgu bağının TID 1500 SR çıktısına taşınması testleri.
 *
 * Kapsam:
 *  1) birleştirme: SOP UID birebir eşleşmesi + kesit indeksi yedeği
 *  2) türev ölçümler (#cap/#vol): cümle yalnız ana ölçüm grubuna yazılır
 *  3) dürüst sayaçlar: bulgusu bulunamayan cümle "dropped" sayılır, bulgusuz cümle sayılmaz
 *  4) SR belgesi: dicom-parser ile okunur; TEXT öğeleri özel şema kavramıyla yazılır,
 *     cümlesiz ölçümde öğe yoktur (geriye uyumluluk), tavanlar uygulanır
 *  5) ölçümsüz bulgu grupları: ölçümü olmayan bulgunun cümlesi bulgu grubuna yazılır
 *     (uydurma ölçüm/komşu kesit iliştirmesi yok); groupsuz belge eskisiyle aynı
 *  6) kaynak sözleşmesi: ExportMenu bağlar, Workstation son kayıtlı raporu geçirir
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { parseDicom } from "dicom-parser";
import { annotationsToMeasurements } from "../src/lib/measurementExport";
import {
  buildMeasurementReportSr, FINDING_GROUP_CODE, findingCodeOf, REPORT_SENTENCE_CODE, sanitizeSrSentences,
  SR_SENTENCES_MAX, SR_SENTENCE_MAX_CHARS, QUANTITY, type Measurement,
} from "../src/lib/sr1500";
import { attachReportSentences } from "../src/lib/srSentenceLinks";
import type { LinkedSentence, LinkTarget } from "../src/lib/sentenceLinks";
import type { Annotation } from "../src/lib/types";

let failed = 0;
const ok = (cond: boolean, msg: string) => {
  if (cond) console.log(`PASS ${msg}`);
  else { failed++; console.error(`FAIL ${msg}`); }
};
const root = path.resolve(__dirname, "..");
const read = (p: string) => readFileSync(path.join(root, p), "utf8");
const u8 = (b: Uint8Array) => new Uint8Array(b);
const latin = (b: Uint8Array) => {
  let s = "";
  for (let i = 0; i < b.length; i++) s += String.fromCharCode(b[i]);
  return s;
};

const SOP = ["1.2.3.10", "1.2.3.11", "1.2.3.12"];
const findings: LinkTarget[] = [
  { id: "f1", label: "Nodül", sliceIndex: 1, keySliceNumber: 2 },
  { id: "f2", label: "Konsolidasyon", sliceIndex: 9, keySliceNumber: 10 },
];
const m = (extra: Partial<Measurement>): Measurement => ({
  trackingId: "OLCUM-1", value: 10, unit: "mm", quantity: QUANTITY.length,
  finding: { value: "MEASUREMENT", scheme: "99ATIKVIEWER", meaning: "Ölçüm" }, ...extra,
});
const link = (extra: Partial<LinkedSentence>): LinkedSentence => ({
  index: 0, text: "Kesit 2'de 8 mm nodül izlendi.", findingId: "f1", sliceNumber: 2, matchedBy: "kesit", ...extra,
});

// ── 1. SOP eşleşmesi ──
{
  const ms = [m({ trackingId: "OLCUM-1", slice: 1, image: { seriesUid: "1.2.3", sopClassUid: "1.2.3.4", sopUid: SOP[1] } }), m({ trackingId: "OLCUM-2", slice: 0 })];
  const r = attachReportSentences(ms, [link({})], findings, { sopUids: SOP });
  ok(r.attachedSentences === 1 && r.droppedSentences === 0, "SOP UID ile birebir eşleşme bağlanır");
  ok((r.measurements[0].sentences?.[0] ?? "").includes("nodül"), "cümle eşleşen ölçüm grubuna yazılır");
  ok(!r.measurements[1].sentences, "eşleşmeyen ölçüm değişmeden kalır");
  ok(ms[0].sentences === undefined, "girdi nesneleri değiştirilmez");
}
// ── 2. kesit yedeği + türev ölçümler ──
{
  const ms = [
    m({ trackingId: "OLCUM-1", slice: 1 }),
    m({ trackingId: "OLCUM-1#cap", slice: 1, quantity: QUANTITY.length }),
    m({ trackingId: "OLCUM-1#vol", slice: 1, quantity: QUANTITY.volume, unit: "mm3" }),
  ];
  const r = attachReportSentences(ms, [link({})], findings);
  ok(r.attachedSentences === 1, "kesit indeksi yedeğiyle bağlanır");
  ok(r.measurements[0].sentences?.length === 1 && !r.measurements[1].sentences && !r.measurements[2].sentences,
    "türev ölçümlerde (#cap/#vol) cümle tekrarlanmaz");
}
// ── 3. sayaçlar ──
{
  const ms = [m({ trackingId: "OLCUM-1", slice: 0 })];
  const r = attachReportSentences(ms, [
    link({ text: "Konsolidasyon alanında hava bronkogramı var.", findingId: "f2", sliceNumber: 10, matchedBy: "etiket" }),
    link({ index: 1, text: "Bağlanamayan serbest cümle.", findingId: null, sliceNumber: null, matchedBy: null }),
    link({ index: 2, text: "Olmayan bulguya bağ.", findingId: "yok-boyle", sliceNumber: null, matchedBy: "elle" }),
  ], findings);
  ok(r.attachedSentences === 0 && r.findingSentences === 1 && r.droppedSentences === 1, "ölçümsüz bulgunun cümlesi bulgu grubuna gider; olmayan bulgu dropped, bulgusuz sayılmaz");
  ok(r.findingGroups.length === 1 && r.findingGroups[0].findingId === "f2" && r.findingGroups[0].label === "Konsolidasyon", "bulgu grubu bulgu kimliği ve etiketiyle kurulur");
  const dup = attachReportSentences([m({ trackingId: "OLCUM-1", slice: 1, sentences: ["Kesit 2'de 8 mm nodül izlendi."] })], [link({}), link({ index: 1 })], findings);
  ok(dup.measurements[0].sentences?.length === 1, "aynı cümle iki kez yazılmaz (tekilleştirme)");
}

// ── 4. SR belgesi ──
const baseInput = {
  patientName: "Test^Hasta", patientId: "T-1", patientSex: "K",
  studyUid: "1.2.840.113619.2.9.9", studyDate: "2026-11-20", institution: "TEST",
  measurements: [] as Measurement[],
};
{
  const withSentence = buildMeasurementReportSr({
    ...baseInput,
    measurements: [m({ trackingId: "OLCUM-1", sentences: ["Kesit 2'de 8 mm nodül izlendi."] })],
  });
  const ds = parseDicom(u8(withSentence));
  ok(!!ds, "cümleli SR dicom-parser ile okunur");
  const all = latin(u8(withSentence));
  ok(all.includes(REPORT_SENTENCE_CODE.value) && all.includes(REPORT_SENTENCE_CODE.scheme), "cümle öğesi özel şema kavramıyla yazılır");
  ok(all.includes("8 mm nod") && all.includes("izlendi"), "bağlı cümle metni belgede geçer (UTF-8 latin dökümde parçalı)");
  ok(all.includes("TEXT"), "cümle öğesi TEXT değer tipiyle yazılır");

  const plain = buildMeasurementReportSr({ ...baseInput, measurements: [m({ trackingId: "OLCUM-1" })] });
  ok(!latin(u8(plain)).includes(REPORT_SENTENCE_CODE.value), "cümlesiz ölçümde cümle öğesi yoktur (geriye uyumlu)");
}
{
  const many = sanitizeSrSentences(Array.from({ length: 20 }, (_, i) => ` Cümle ${i}  `));
  ok(many.length === SR_SENTENCES_MAX, `cümle sayısı tavanı ${SR_SENTENCES_MAX}`);
  const long = sanitizeSrSentences(["x".repeat(2000), "  ", ""]);
  ok(long[0].length === SR_SENTENCE_MAX_CHARS && long.length === 1, "uzun cümle kırpılır, boşlar atılır");
  const bytes = buildMeasurementReportSr({
    ...baseInput,
    measurements: [m({ trackingId: "OLCUM-1", sentences: Array.from({ length: 15 }, (_, i) => `Cümle-${i}-metni`) })],
  });
  const all = latin(u8(bytes));
  ok(all.includes("-0-metni") && !all.includes("-14-metni"), "belgede de tavan uygulanır (15 cümlenin 8'i)");
}
{
  // annotationsToMeasurements kesit anahtarını taşır (birleştirme girdisi).
  const ann: Annotation[] = [
    { id: "a1", kind: "length", slice: 3, points: [{ x: 0, y: 0 }, { x: 10, y: 0 }] },
    { id: "a2", kind: "ellipsoid", slice: 4, points: [{ x: 0, y: 0 }, { x: 10, y: 10 }], text: "5" },
  ];
  const ms = annotationsToMeasurements(ann, { pxMm: 1 });
  ok(ms.length >= 2 && ms[0].slice === 3 && ms.some((x) => x.slice === 4), "köprü kesit indeksini ölçüme taşır");
}

// ── 5. ölçümsüz bulgu grupları ──
{
  const allFindings: LinkTarget[] = [
    ...findings,
    { id: "f3", label: "Plevral sıvı", sliceIndex: 2, keySliceNumber: 3 },
    { id: "f4", label: "Kardiyomegali" },
  ];
  const ms = [m({ trackingId: "OLCUM-1", slice: 1 })];
  const r = attachReportSentences(ms, [
    link({}),
    link({ index: 1, text: "Kesit 3'te sıvı izlendi.", findingId: "f3", sliceNumber: 3, matchedBy: "kesit" }),
    link({ index: 2, text: "Kalp büyümüş görünüyor.", findingId: "f4", sliceNumber: null, matchedBy: "etiket" }),
    link({ index: 3, text: "Kesit 3'te sıvı izlendi.", findingId: "f3", sliceNumber: 3, matchedBy: "kesit" }),
  ], allFindings, { sopUids: SOP, seriesUid: "1.2.3.S", sopClassUid: "1.2.840.10008.5.1.4.1.1.2" });
  ok(r.attachedSentences === 1 && r.findingSentences === 3 && r.droppedSentences === 0, "ölçümlü cümle ölçüme, ölçümsüzler bulgu grubuna (yineleme link bazında sayılır)");
  ok(r.findingGroups.length === 2 && r.findingGroups[0].findingId === "f3" && r.findingGroups[1].findingId === "f4", "gruplar kesit sıralı; kesitsiz bulgu sonda");
  ok(r.findingGroups[0].sentences.length === 1, "aynı cümle grupta tek kez yazılır");
  ok(r.findingGroups[0].image?.sopUid === SOP[2], "kesit bilinen grupta görüntü başvurusu (SOP) taşınır");
  ok(!r.findingGroups[1].image, "kesitsiz bulguda görüntü başvurusu uydurulmaz");
  ok(r.measurements[0].sentences?.length === 1, "ölçümlü cümle bulgu grubuna tekrar yazılmaz");
  ok(findingCodeOf("Plevral sıvı").value === "PLEVRAL_SIVI" && findingCodeOf("Plevral sıvı").scheme === "99ATIKVIEWER", "bulgu kodu etiketten kararlı türetilir (özel şema)");

  const withGroups = buildMeasurementReportSr({
    ...baseInput,
    measurements: [m({ trackingId: "OLCUM-1" })],
    findingGroups: [
      { findingId: "f9", label: "Plevral sıvı", sentences: ["Kesit 3'te sıvı izlendi."], image: { seriesUid: "1.2.3.S", sopClassUid: "1.2.840.10008.5.1.4.1.1.2", sopUid: SOP[2] } },
    ],
  });
  const ds = parseDicom(u8(withGroups));
  const all = latin(u8(withGroups));
  ok(!!ds && all.includes(FINDING_GROUP_CODE.value), "ölçümsüz bulgu bölümü belgede özel kodla yazılır ve okunur");
  ok(all.includes("PLEVRAL_SIVI"), "bulgu kavramı etiketten türetilen kodla yazılır");
  const withoutGroups = buildMeasurementReportSr({ ...baseInput, measurements: [m({ trackingId: "OLCUM-1" })] });
  ok(!latin(u8(withoutGroups)).includes(FINDING_GROUP_CODE.value), "bulgu grubu yoksa bölüm yazılmaz (geriye uyumlu)");
}

// ── 6. kaynak sözleşmesi ──
const menu = read("src/components/ExportMenu.tsx");
ok(menu.includes("attachReportSentences(") && menu.includes("resolveReportLinks("), "ExportMenu SR'den önce cümleleri bağlar");
ok(menu.includes("rapor cümlesi ölçüm gruplarına bağlandı"), "bağlantı sonucu toast'ta açıkça söylenir (sessiz yok)");
ok(menu.includes("findingGroups: srFindingGroups") && menu.includes("ölçümsüz bulgu grubuna yazıldı"), "ExportMenu bulgu gruplarını SR'a geçirir ve toast'ta söyler");
const ws = read("src/components/Workstation.tsx");
ok(ws.includes("linkText={activeReport") && ws.includes("storedLinks={activeReport"), "Workstation son kayıtlı rapor bağlarını geçirir");

if (failed) { console.error(`${failed} SR cümle-bağı testi başarısız`); process.exit(1); }
console.log("SR cümle-bağı testleri geçti.");
