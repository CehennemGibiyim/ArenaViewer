/**
 * c-seg-rtstruct — **çok düzeyli iç içelik**: delik içinde ada (ada içinde delik…).
 *
 * Neden gerekli: tek düzeyli delik desteği donut segmentleri doğru yazıyordu ama
 * deliğin içinde kalan bir ada (ör. bağırsak lümeni içindeki katı bileşen) ayrı
 * bir ROI konturu olarak yazılmadığında PACS/TP adayı **dolu** sayar; tersi
 * durumda adanın kendi deliği yok sayılır. Bu test:
 *   1. kontur hiyerarşisini (derinlik/ebeveyn/delik) sentetik maskelerle ölçer,
 *   2. RTSTRUCT baytlarını `dicom-parser` ile geri okuyup kontur sayısını ve
 *      **ebeveyn-önce** yazım sırasını doğrular,
 *   3. editör işlemlerini (`fillEnclosed` = deliği doldur, `cutEnclosed` = adayı
 *      sil) sınar.
 */
import assert from "node:assert/strict";
import { parseDicom } from "dicom-parser";
import { buildRtStruct, buildSegDocument, sliceContourPoints, sliceNestingSummary, traceContours, unpackBinaryFrame } from "../src/lib/dicomSeg";
import { contourHierarchy, contourSummary, nestingLevels, orderContoursByDepth, pointInPolygon, polygonArea } from "../src/lib/segNesting";
import { cutEnclosed, emptyMask, fillEnclosed, makeSegmentDef, type SegMask } from "../src/lib/segmentation";

let pass = 0, fail = 0;
const ok = (c: boolean, m: string) => { if (c) { pass++; console.log(`PASS ${m}`); } else { fail++; console.log(`FAIL ${m}`); } };

const W = 64, H = 64;
const geometry = { pxMm: 0.7, pyMm: 0.7, dz: 2.5, origin: [10, 20, 30] as [number, number, number] };
const SOURCE = { seriesUid: "1.2.3.4", sopUids: ["1.2.3.4.5"], sopClassUid: "1.2.840.10008.5.1.4.1.1.2" };
const IDS = { patientName: "TEST^HASTA", patientId: "T1", patientSex: "O", studyUid: "1.2.3", studyDate: "20260101", institution: "Test" };

/**
 * Dört düzeyli maske: dış halka → delik → ada → adanın deliği.
 *   katman 0 (dış)      : x,y ∈ [6,58)
 *   delik 1             : x,y ∈ [16,48)
 *   ada 2 (delik içinde): x,y ∈ [24,40)
 *   delik 3 (adada)     : x,y ∈ [29,35)
 */
function nestedMask(): Uint8Array {
  const m = new Uint8Array(W * H);
  const set = (x0: number, x1: number, v: number) => {
    for (let y = x0; y < x1; y++) for (let x = x0; x < x1; x++) m[y * W + x] = v;
  };
  set(6, 58, 1);
  set(16, 48, 0);
  set(24, 40, 1);
  set(29, 35, 0);
  return m;
}

const mask = nestedMask();
const polys = traceContours(mask, W, H);
ok(polys.length === 4, `4 düzeyli maskede 4 kontur izlendi (${polys.length})`);

// ── 1. Hiyerarşi ──
const nodes = contourHierarchy(polys);
const depths = nodes.map((n) => n.depth).sort((a, b) => a - b);
ok(depths.join(",") === "0,1,2,3", `derinlikler 0,1,2,3 (${depths.join(",")})`);
ok(nodes.filter((n) => n.hole).length === 2, "delik sayısı 2 (düzey 1 ve 3)");
const island = nodes.find((n) => n.depth === 2);
ok(Boolean(island) && island!.hole === false, "delik içindeki ada katı (delik değil)");
const deepest = nodes.find((n) => n.depth === 3);
ok(Boolean(deepest) && deepest!.hole === true, "adanın içindeki boşluk delik sayılır");
ok(nodes.find((n) => n.depth === 0)?.parent === null, "en dış konturun ebeveyni yok");
const parentsOk = nodes.filter((n) => n.parent !== null).every((n) => {
  const p = nodes.find((x) => x.index === n.parent)!;
  return p.depth === n.depth - 1 && p.area > n.area;
});
ok(parentsOk, "her konturun ebeveyni bir düzey dışta ve daha büyük");
ok(nestingLevels(polys) === 4, `nestingLevels = 4 (${nestingLevels(polys)})`);
ok(contourSummary(nodes).levels === 4 && contourSummary(nodes).total === 4, "özet: 4 kontur / 4 düzey");

// ── 2. Sıralama: ebeveyn önce, aynı düzeyde büyük önce ──
const ordered = orderContoursByDepth(nodes);
ok(ordered.map((n) => n.depth).join(",") === "0,1,2,3", `yazım sırası derinliğe göre artan (${ordered.map((n) => n.depth).join(",")})`);
const areasOk = ordered.every((n, i) => i === 0 || ordered[i - 1].area > n.area);
ok(areasOk, "iç içe zincirde alan kesin azalıyor (iç içe geometri tutarlı)");

// ── 3. sliceContourPoints: aynı sıra mm konturlarına yansır ──
const mm = sliceContourPoints(mask, W, H, geometry, 0, 400, 0.1);
ok(mm.length === 4, `RTSTRUCT kontur listesi 4 öğe (${mm.length})`);
const bboxArea = (pts: number[]) => {
  const xs = pts.filter((_, i) => i % 3 === 0), ys = pts.filter((_, i) => i % 3 === 1);
  return (Math.max(...xs) - Math.min(...xs)) * (Math.max(...ys) - Math.min(...ys));
};
const mmAreas = mm.map(bboxArea);
ok(mmAreas.every((a, i) => i === 0 || mmAreas[i - 1] > a), `mm konturları dıştan içe yazıldı (${mmAreas.map((a) => a.toFixed(0)).join(" > ")})`);
// Delik içinde ada gerçekten halkanın içinde mi (mm uzayında)?
const outerBox = mm[0];
const islandBox = mm[2];
const mmX = (pts: number[]) => [Math.min(...pts.filter((_, i) => i % 3 === 0)), Math.max(...pts.filter((_, i) => i % 3 === 0))];
const [ox0, ox1] = mmX(outerBox), [ix0, ix1] = mmX(islandBox);
ok(ix0 > ox0 && ix1 < ox1, `ada dış halkanın x aralığında (${ix0.toFixed(1)}…${ix1.toFixed(1)} ⊂ ${ox0.toFixed(1)}…${ox1.toFixed(1)})`);

// ── 4. RTSTRUCT baytları: 4 kontur, ebeveyn-önce sıra, aynı z ──
const seg: SegMask = emptyMask(W, H);
seg.slices.set(1, mask);
const bytes = buildRtStruct({
  ...IDS, width: W, height: H, geometry, source: SOURCE, sliceSopUids: { 1: "1.2.3.4.5" },
  rois: [{ def: makeSegmentDef(1, "Karaciger"), mask: seg }],
});
const ds = parseDicom(new Uint8Array(bytes));
const contourItems = (ds.elements["x30060039"]?.items ?? [])
  .flatMap((r) => r.dataSet?.elements["x30060040"]?.items ?? []);
ok(contourItems.length === 4, `RTSTRUCT'ta 4 kontur öğesi (${contourItems.length})`);
const ptsOf = contourItems.map((c) => (c.dataSet!.string("x30060050") ?? "").split("\\").map(Number).filter((n) => Number.isFinite(n)));
const areasFromBytes = ptsOf.map(bboxArea);
ok(areasFromBytes.every((a, i) => i === 0 || areasFromBytes[i - 1] > a), "okunan baytlarda sıra dıştan içe (ebeveyn önce)");
ok(ptsOf.every((p) => p.length % 3 === 0 && p.length >= 12), "her kontur x,y,z üçlüleri ve ≥4 nokta");
ok(ptsOf.every((p) => new Set(p.filter((_, i) => i % 3 === 2)).size === 1), "tüm konturlar aynı kesitte (tek z)");

// ── 5. DICOM SEG paritesi: maske baytları aynen taşınır ──
const segSlice: SegMask = emptyMask(W, H);
segSlice.slices.set(0, mask);
const segDoc = buildSegDocument({
  ...IDS, width: W, height: H, geometry, source: SOURCE,
  segments: [{ def: makeSegmentDef(1, "Karaciger"), mask: segSlice }],
});
const segDs = parseDicom(new Uint8Array(segDoc));
const frames = segDs.uint16("x00280008") ?? 0;
ok(frames === 1, `SEG çerçeve sayısı 1 (${frames})`);
const pdEl = segDs.elements["x7fe00010"]!;
const pix = segDs.byteArray!.slice(pdEl.dataOffset, pdEl.dataOffset + pdEl.length);
const frame = unpackBinaryFrame(pix, 0, W, H);
ok(frame.length === W * H, "SEG çerçevesi tam boyutta çözüldü");
ok(frame.every((v, i) => (v ? 1 : 0) === (mask[i] ? 1 : 0)), "SEG çerçevesi maskeyle birebir (ada + delikler korunur)");

// ── 6. Editör işlemleri ──
// (a) Deliği doldur → delik içinde ada oluşur (düzey 3).
const ringOnly = new Uint8Array(W * H);
for (let y = 8; y < 56; y++) for (let x = 8; x < 56; x++) {
  const inHole = x >= 24 && x < 40 && y >= 24 && y < 40;
  if (!inHole) ringOnly[y * W + x] = 1;
}
const fillMask = emptyMask(W, H);
fillMask.slices.set(0, ringOnly.slice());
const filled = fillEnclosed(fillMask, 0, 30, 30);
ok(filled === 16 * 16, `deliği doldur 16×16 pikselleri ekler (${filled})`);
const afterFill = fillMask.slices.get(0)!;
ok(afterFill[30 * W + 30] === 1, "delik merkezi artık dolu (ada)");
ok(sliceNestingSummary(afterFill, W, H).levels === 1, "dolgu sonrası tek düzey kaldı (delik kapandı)");
// Doldurma kapalı boşluğu tamamen kapatır: delik kalmaz.
ok(traceContours(afterFill, W, H).length === 1, "dolgu sonrası delik konturu kalmadı (tek bileşen)");

// (b) Dışa açık boşluk doldurulmaz (delik değil).
const openMask = emptyMask(W, H);
const openSlice = new Uint8Array(W * H);
for (let y = 8; y < 56; y++) for (let x = 8; x < 56; x++) if (!(x >= 24 && x < 40 && y >= 24 && y < 40)) openSlice[y * W + x] = 1;
// Üst kenara bir yarık aç → delik dışarıya bağlanır.
for (let y = 0; y < 24; y++) openSlice[y * W + 30] = 0;
openMask.slices.set(0, openSlice);
ok(fillEnclosed(openMask, 0, 30, 30) === 0, "dışa açık boşluk doldurulmaz (delik değil)");

// (c) Ada silme: delik içindeki ada silinir, halka korunur.
const withIsland = new Uint8Array(W * H);
for (let y = 8; y < 56; y++) for (let x = 8; x < 56; x++) {
  const inHole = x >= 24 && x < 40 && y >= 24 && y < 40;
  const inIsland = x >= 28 && x < 36 && y >= 28 && y < 36;
  if (inIsland || !inHole) withIsland[y * W + x] = 1;
}
ok(nestingLevels(traceContours(withIsland, W, H)) === 3, "halka + delik + ada = 3 düzey");
const cutMask = emptyMask(W, H);
cutMask.slices.set(0, withIsland.slice());
const cut = cutEnclosed(cutMask, 0, 32, 32);
ok(cut === 8 * 8, `ada silindi (${cut} piksel)`);
const afterCut = cutMask.slices.get(0)!;
ok(afterCut[8 * W + 8] === 1 && afterCut[32 * W + 32] === 0, "halka korunur, ada gider");
ok(traceContours(afterCut, W, H).length === 2, "ada silindikten sonra 2 kontur (dış + delik)");
// (d) Dış sınıra bağlı bileşen "ada" olarak silinmez (dış gövde korunur).
ok(cutEnclosed(cutMask, 0, 10, 10) === 0, "dış sınıra bağlı gövde ada sayılmaz (silinmez)");

// ── 7. Yardımcı geometri ──
ok(pointInPolygon({ x: 5, y: 5 }, [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 }]), "pointInPolygon kare içinde doğru");
ok(!pointInPolygon({ x: 15, y: 5 }, [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 }]), "pointInPolygon kare dışında doğru");
ok(polygonArea([{ x: 0, y: 0 }, { x: 4, y: 0 }, { x: 4, y: 3 }, { x: 0, y: 3 }]) === 12, "polygonArea 4×3 = 12");

console.log(`\n${pass} PASS · ${fail} FAIL`);
assert.equal(fail, 0, `${fail} test başarısız`);
