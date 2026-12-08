/**
 * a-calcium: piksel tabanlı kalsiyum tespiti testleri.
 *
 * Sentetik hacimlerle eşik, 8-komşuluk bağlantısı, alan mm² → skor, kenar
 * şeridi, ROI ataması, uyarılar ve rapor satırı doğrulanır.
 */
import assert from "node:assert/strict";
import {
  detectCalciumLesions, calciumScanReportLine, centerBoxRoi,
  CALCIUM_THRESHOLD_HU, MIN_LESION_MM2, HIGH_HU_WARN,
} from "../src/lib/calciumDetect";

let n = 0;
const ok = (cond: boolean, msg: string) => { assert.ok(cond, msg); n++; };

const W = 12, H = 12;
const mk = (fill = -100) => new Float32Array(W * H).fill(fill);

/** Piksel bloklarını HU değeriyle boyar. */
function paint(sl: Float32Array, x0: number, y0: number, w: number, h: number, hu: number) {
  for (let y = y0; y < y0 + h; y++) for (let x = x0; x < x0 + w; x++) sl[y * W + x] = hu;
}

// 1) Tek 3×3 odak: 0.5 mm aralıkta 2.25 mm², 180 HU → ağırlık 1 → skor 2.
{
  const sl = mk(); paint(sl, 4, 4, 3, 3, 180);
  const r = detectCalciumLesions({ slices: [sl], width: W, height: H, pixelSpacingMm: [0.5, 0.5], sliceThicknessMm: 3 });
  ok(r.lesions.length === 1, "3×3 odak tek lezyon olarak bulunur");
  ok(r.lesions[0].pxCount === 9, "lezyon piksel sayısı 9");
  ok(r.lesions[0].areaMm2 === 2.25, "alan 2.25 mm² (9 × 0.25)");
  ok(r.lesions[0].peakHu === 180, "tepe HU 180");
  ok(r.lesions[0].weight === 1, "130–199 HU ağırlığı 1");
  ok(r.lesions[0].score === 2, "skor round(2.25 × 1) = 2");
  ok(r.lesions[0].volumeMm3 === Math.round(2.25 * 3 * 100) / 100, "hacim alan × kesit kalınlığı");
  ok(r.total === 2, "toplam Agatston 2");
  ok(r.category === "1–9 (minimal)", "kategori 1–9 (minimal)");
  ok(r.lesions[0].vessel === "diger", "ROI yokken odak 'diger' damarına atanır");
  ok(r.warnings.some((w) => w.includes("Damar ROI'si verilmedi")), "ROI yokluğu uyarısı verilir");
  ok(r.slicesScanned === 1, "taranan kesit sayısı 1");
}

// 2) Eşik altı (129 HU) hiç sayılmaz; 130 tam eşik sayılır.
{
  const low = mk(); paint(low, 3, 3, 2, 2, CALCIUM_THRESHOLD_HU - 1);
  const rLow = detectCalciumLesions({ slices: [low], width: W, height: H, pixelSpacingMm: [0.5, 0.5], sliceThicknessMm: 3, edgeMarginPx: 0 });
  ok(rLow.lesions.length === 0 && rLow.total === 0, "129 HU eşik altı: lezyon yok");

  const edge = mk(); paint(edge, 3, 3, 4, 4, CALCIUM_THRESHOLD_HU);
  const rEdge = detectCalciumLesions({ slices: [edge], width: W, height: H, pixelSpacingMm: [0.5, 0.5], sliceThicknessMm: 3, edgeMarginPx: 0 });
  ok(rEdge.lesions.length === 1 && rEdge.lesions[0].weight === 1, "130 HU tam eşik: ağırlık 1");
  ok(rEdge.lesions[0].areaMm2 === 4, "4×4 blok 0.5 mm'de 4 mm²");
}

// 3) Yoğunluk ağırlıkları: 250 → 2, 350 → 3, 500 → 4.
{
  for (const [hu, w] of [[250, 2], [350, 3], [500, 4]] as const) {
    const sl = mk(); paint(sl, 4, 4, 2, 3, hu);
    const r = detectCalciumLesions({ slices: [sl], width: W, height: H, pixelSpacingMm: [1, 1], sliceThicknessMm: 3, edgeMarginPx: 0 });
    ok(r.lesions.length === 1, `${hu} HU tek odak`);
    ok(r.lesions[0].weight === w, `${hu} HU ağırlığı ${w}`);
    ok(r.lesions[0].score === 6 * w, `${hu} HU skoru 6 × ${w}`);
  }
}

// 4) Ayrı odaklar ayrı lezyon; 8-komşuluk yalnız bitişikleri birleştirir.
{
  const sl = mk(); paint(sl, 2, 2, 2, 2, 200); paint(sl, 7, 7, 2, 2, 200);
  const r = detectCalciumLesions({ slices: [sl], width: W, height: H, pixelSpacingMm: [1, 1], sliceThicknessMm: 3, edgeMarginPx: 0 });
  ok(r.lesions.length === 2, "iki ayrı odak ayrı lezyon");
  ok(r.total === 16, "4 mm² × 2 ağırlık × 2 odak = 16");

  const diag = mk(); paint(diag, 4, 4, 1, 1, 200); paint(diag, 5, 5, 1, 1, 200);
  const rDiag = detectCalciumLesions({ slices: [diag], width: W, height: H, pixelSpacingMm: [1, 1], sliceThicknessMm: 3, edgeMarginPx: 0 });
  ok(rDiag.lesions.length === 1 && rDiag.lesions[0].pxCount === 2, "çapraz komşu 8-komşulukla birleşir");
}

// 5) 1 mm² altı odak gürültü sayılır ve sayısı raporlanır.
{
  const sl = mk(); paint(sl, 4, 4, 1, 1, 400);
  const r = detectCalciumLesions({ slices: [sl], width: W, height: H, pixelSpacingMm: [0.5, 0.5], sliceThicknessMm: 3, edgeMarginPx: 0 });
  ok(r.lesions.length === 0, "0.25 mm² odak skora girmez");
  ok(r.excluded.small === 1, "gürültü odak sayısı 1");
  ok(MIN_LESION_MM2 === 1, "en küçük odak eşiği 1 mm²");
  ok(r.warnings.some((w) => w.includes("1 mm² altındaki 1 odak")), "küçük odak uyarısı");
}

// 6) Kenar şeridine değen odak dışlanır (gövde/kaburga varsayımı).
{
  const sl = mk(); paint(sl, 0, 4, 4, 4, 300);
  const r = detectCalciumLesions({ slices: [sl], width: W, height: H, pixelSpacingMm: [1, 1], sliceThicknessMm: 3 });
  ok(r.lesions.length === 0, "kenara değen odak skora girmez");
  ok(r.excluded.edge === 1, "kenar odak sayısı 1");
  ok(r.warnings.some((w) => w.includes("kenar şeridine değen")), "kenar uyarısı");

  const r2 = detectCalciumLesions({ slices: [sl], width: W, height: H, pixelSpacingMm: [1, 1], sliceThicknessMm: 3, edgeMarginPx: 0 });
  ok(r2.lesions.length === 1, "kenar marjı 0 ise odak sayılır");
}

// 7) ROI kutusu: dışındaki odak atlanır, içindeki odak damara atanır.
{
  const sl = mk();
  paint(sl, 1, 1, 2, 2, 200);   // ROI dışı
  paint(sl, 7, 7, 2, 2, 250);   // LAD ROI içi
  const rois = { LAD: { x: 6, y: 6, w: 4, h: 4 }, RCA: { x: 6, y: 0, w: 4, h: 4 } };
  const r = detectCalciumLesions({ slices: [sl], width: W, height: H, pixelSpacingMm: [1, 1], sliceThicknessMm: 3, rois, edgeMarginPx: 0 });
  ok(r.lesions.length === 1, "ROI dışındaki odak sayılmaz");
  ok(r.lesions[0].vessel === "LAD", "ROI içindeki odak LAD'a atanır");
  ok(r.total === 8, "LAD skoru 4 mm² × 2 = 8");
  ok(r.perVessel.LAD === 8 && r.perVessel.RCA === undefined, "damar bazlı dağılım doğru");
  ok(!r.warnings.some((w) => w.includes("Damar ROI'si verilmedi")), "ROI verilince atama uyarısı yok");
}

// 8) Merkez ROI yardımcısı: mm → piksel, sınır dışına taşmaz.
{
  const b = centerBoxRoi(100, 80, { w: 40, h: 20 }, [1, 1]);
  ok(b.w === 40 && b.h === 20, "ROI boyutu mm'den piksele çevrilir");
  ok(b.x === 30 && b.y === 30, "ROI görüntü merkezine ortalanır");
  const wide = centerBoxRoi(20, 20, { w: 999, h: 999 }, [1, 1]);
  ok(wide.w === 20 && wide.h === 20 && wide.x === 0 && wide.y === 0, "aşırı ROI görüntü sınırına kırpılır");
  const half = centerBoxRoi(100, 100, { w: 10, h: 10 }, [0.5, 0.5]);
  ok(half.w === 20 && half.h === 20, "0.5 mm aralıkta 10 mm = 20 piksel");
}

// 9) Kesit aralığı: yalnız verilen kesitler taranır.
{
  const s0 = mk(); paint(s0, 4, 4, 2, 2, 200);
  const s1 = mk(); paint(s1, 4, 4, 3, 3, 300);
  const all = detectCalciumLesions({ slices: [s0, s1], width: W, height: H, pixelSpacingMm: [1, 1], sliceThicknessMm: 3, edgeMarginPx: 0 });
  ok(all.slicesScanned === 2 && all.lesions.length === 2, "tüm seri taranır: iki kesitte iki odak");
  ok(all.total === 8 + 27, "toplam (4 mm² × 2) + (9 mm² × 3) = 35");

  const only1 = detectCalciumLesions({ slices: [s0, s1], width: W, height: H, pixelSpacingMm: [1, 1], sliceThicknessMm: 3, edgeMarginPx: 0, sliceRange: { from: 1, to: 1 } });
  ok(only1.slicesScanned === 1 && only1.total === 27, "sliceRange yalnız ikinci kesiti tarar");
  ok(only1.lesions[0].z === 1, "lezyon kesit indeksi 1");
}

// 10) Gövde maskesi: dışlanan piksel lezyona katılmaz.
{
  const sl = mk(); paint(sl, 4, 4, 2, 2, 200);
  const r = detectCalciumLesions({
    slices: [sl], width: W, height: H, pixelSpacingMm: [1, 1], sliceThicknessMm: 3, edgeMarginPx: 0,
    bodyMask: (_z, _y, x) => x < 5,
  });
  ok(r.lesions.length === 1 && r.lesions[0].pxCount === 2, "maske dışı pikseller lezyona girmez");
  ok(r.total === 4, "kısmi lezyon skoru 2 mm² × 2 ağırlık = 4");
}

// 11) Uyarılar: yüksek HU (kontrast/stent) ve kalın kesit.
{
  const sl = mk(); paint(sl, 4, 4, 3, 3, HIGH_HU_WARN + 50);
  const r = detectCalciumLesions({ slices: [sl], width: W, height: H, pixelSpacingMm: [1, 1], sliceThicknessMm: 5, edgeMarginPx: 0 });
  ok(r.lesions[0].weight === 4, "600+ HU ağırlığı 4");
  ok(r.warnings.some((w) => w.includes("kontrast, stent veya cerrahi materyal")), "yüksek HU uyarısı");
  ok(r.warnings.some((w) => w.includes("Kesit kalınlığı 5.0 mm")), "kalın kesit uyarısı");
  ok(r.basis.includes("kesit 5.0 mm"), "dayanak metni kesit kalınlığını taşır");
}

// 12) Geçersiz girdi: boş seri ve bozuk aralık skor üretmez, uyarır.
{
  const empty = detectCalciumLesions({ slices: [], width: W, height: H, pixelSpacingMm: [1, 1], sliceThicknessMm: 3 });
  ok(empty.total === 0 && empty.lesions.length === 0, "boş seride skor 0");
  ok(empty.warnings.some((w) => w.includes("Seri/piksel boyutu yetersiz")), "boş seri uyarısı");

  const bad = detectCalciumLesions({ slices: [mk()], width: W, height: H, pixelSpacingMm: [0, 0], sliceThicknessMm: 3 });
  ok(bad.total === 0 && bad.warnings.some((w) => w.includes("Piksel aralığı")), "piksel aralığı yoksa uyarı");

  const emptyRange = detectCalciumLesions({ slices: [mk()], width: W, height: H, pixelSpacingMm: [1, 1], sliceThicknessMm: 3, sliceRange: { from: 3, to: 1 } });
  ok(emptyRange.total === 0 && emptyRange.warnings.some((w) => w.includes("Kesit aralığı boş")), "boş aralık uyarısı");
}

// 13) Skor yoksa da uyarı verilir; rapor satırı tüm alanları taşır.
{
  const clean = detectCalciumLesions({ slices: [mk(), mk()], width: W, height: H, pixelSpacingMm: [1, 1], sliceThicknessMm: 3, edgeMarginPx: 0, rois: { LM: { x: 0, y: 0, w: 5, h: 5 } } });
  ok(clean.total === 0 && clean.category === "0", "kalsiyum yoksa kategori 0");
  ok(clean.warnings.some((w) => w.includes("skorlanabilir odak bulunmadı")), "boş tarama bilgilendirir");

  const line = calciumScanReportLine(clean);
  ok(line.includes("Koroner kalsiyum (piksel tabanlı Agatston)"), "rapor satırı başlığı");
  ok(line.includes("hekim doğrulaması gerekir"), "rapor satırı sınırı yazar");
  ok(line.includes("damar bazında atama yok"), "atama yokken bunu yazar");

  const sl = mk(); paint(sl, 4, 4, 3, 3, 250);
  const r = detectCalciumLesions({ slices: [sl], width: W, height: H, pixelSpacingMm: [1, 1], sliceThicknessMm: 3, edgeMarginPx: 0, rois: { LCx: { x: 3, y: 3, w: 5, h: 5 } } });
  const l2 = calciumScanReportLine(r, { vesselLabel: "sol ön inen" });
  ok(l2.includes("[sol ön inen]"), "vesselLabel rapora eklenir");
  ok(l2.includes("LCx 18"), "damar bazlı skor satırda görünür");
  ok(l2.includes("9 odak") === false, "odak sayısı yanlış yazılmaz");
  ok(l2.includes("1 odak"), "odak sayısı doğru yazılır");
}

console.log(`calcium-detect: ${n} assert OK`);
