/**
 * v-vr "alan/hacim raporlaması": hekimin çizdiği maskeden üretilen yüzeyin
 * **kaç cm²** ve **kaç mL** olduğunu dürüstçe raporlar.
 *
 * Neden: STL indirmek yetmiyor; 3B baskı, cerrahi planlama ve tümör hacmi
 * takibinde iki sayı istenir. Ama bu sayılar "gerçek ölçüm" gibi sunulmamalı:
 *
 *  - Yüzey voksel sınırlarından üretilir; marching tetrahedra izo-yüzeyi
 *    köşelerde kırptığı için hacim, maske voksellerinin toplamından **küçük**
 *    çıkar (küp testinde adım 1'de ~%1,1; kaba kalitede daha çok).
 *  - Bu yüzden rapor mesh hacmini tek başına vermez; **voksel tabanıyla**
 *    karşılaştırır ve sapmayı uyarı eşiğiyle birlikte yazar.
 *  - Taubin düzleştirme hacmi hafifçe kaydırır: ham ve düzleştirilmiş değer
 *    ikisi de hesaplanır, sadece biri gösterilmez.
 *  - Kapalı olmayan (delik/eksik üçgen) yüzeyde hacim **hesaplanmaz**;
 *    `null` döner. Uydurma sayı yok.
 *  - Radyoterapi doz hesabı için DEĞİLDİR; birim mm'dir (cm² / mL gösterim).
 *
 * Bu dosya saf fonksiyonlardan oluşur (DOM/WebGL yok), bu yüzden
 * `tests/mesh-measure.test.ts` tarayıcı olmadan gerçek yüzeylerle çalıştırır.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { emptyMask, type SegMask } from "../src/lib/segmentation";
import { maskVoxelCount, surfaceFromMask } from "../src/lib/segSurface";
import { isoSurface, type Mesh } from "../src/lib/volume";
import { smoothMesh } from "../src/lib/meshSmooth";
import { DEFAULT_BED_MM, compareWithVoxels, formatMeasurement, measureMesh, printCheck } from "../src/lib/meshMeasure";
import type { SeriesData } from "../src/lib/types";

let pass = 0;
const ok = (c: boolean, m: string) => { if (c) { pass++; console.log(`PASS ${m}`); } else { console.error(`FAIL ${m}`); process.exitCode = 1; } };

const W = 20, H = 20, N = 20;
function series(slices = Array.from({ length: N }, () => new Int16Array(W * H))): SeriesData {
  return {
    id: "s1", modality: "CT", description: "hacim testi", bodyPart: "",
    patientName: "T", patientId: "T", patientAge: "50", patientSex: "M",
    studyDate: "20260101", institution: "T", studyUid: "1.2.3",
    width: W, height: H, pixelSpacing: 1, pixelSpacingX: 1, sliceThickness: 1,
    defaultWL: 40, defaultWW: 400, unit: "HU",
    slices, lesions: [], tags: [], isSample: true,
  } as unknown as SeriesData;
}

/** 6..13 aralığında 8×8×8 küp → 512 voksel → 512 mm³ = 0,512 mL; yüzey 6·8² = 384 mm². */
function cubeMask(): SegMask {
  const m = emptyMask(W, H);
  for (let z = 6; z <= 13; z++) {
    const b = new Uint8Array(W * H);
    for (let y = 6; y <= 13; y++) for (let x = 6; x <= 13; x++) b[y * W + x] = 1;
    m.slices.set(z, b);
  }
  return m;
}

const s = series();
const mask = cubeMask();
ok(maskVoxelCount(mask) === 512, "maske voksel sayısı 512");

// 1) Alan: düzgün eksen hizalı yüzeyde beklenen 6 yüz × 64 mm² = 384 mm².
const mesh = surfaceFromMask(mask, s, 128);
const m1 = measureMesh(mesh);
assert.ok(m1.triangles === mesh.count, "ölçülen üçgen sayısı mesh ile aynı");
ok(Math.abs(m1.areaCm2 - 3.84) / 3.84 < 0.05, `alan beklenen 3,84 cm²'ye %5 içinde (${m1.areaCm2.toFixed(3)})`);
assert.ok(m1.areaMm2 === m1.areaCm2 * 100, "mm² ↔ cm² tutarlı");

// 2) Hacim: tetra toplamı maskenin voksel hacmine çok yakın ama küçük (izo-yüzey kırpması).
ok(m1.closed && m1.openEdges === 0, "kapalı küp yüzeyi: açık kenar yok");
assert.ok(m1.volumeMm3 !== null);
ok(m1.volumeMm3 > 0 && m1.volumeMm3 < 512, `hacim 0 ile 512 mm³ arasında (${m1.volumeMm3?.toFixed(2)})`);
assert.ok(m1.volumeMl !== null && Math.abs(m1.volumeMl - m1.volumeMm3 / 1000) < 1e-9, "mL = mm³/1000");

const cmp = compareWithVoxels(m1, { voxels: maskVoxelCount(mask), voxelMm3: 1 }, 1);
assert.ok(cmp !== null);
ok(cmp.deltaPct < 0, `mesh hacmi voksel tabanından küçük (${cmp.deltaPct.toFixed(2)}%)`);
ok(!cmp.outsideTolerance, `adım 1'de sapma uyarı eşiği içinde (±%${cmp.tolerancePct})`);

// 3) Kalite düştükçe hacim sapması büyür — rapor bunu yakalamalı.
const coarse = surfaceFromMask(mask, s, 6);
const mc = measureMesh(coarse);
const cmc = compareWithVoxels(mc, { voxels: 512, voxelMm3: 1 }, 4);
assert.ok(cmc !== null);
ok(Math.abs(cmc.deltaPct) > Math.abs(cmp.deltaPct), `kaba örneklemede sapma büyür (${cmc.deltaPct.toFixed(1)}% > ${cmp.deltaPct.toFixed(1)}%)`);
ok(cmc.outsideTolerance, "kaba örnekleme uyarı eşiğini aşar (rapor görünür yazar)");

// 4) Düzleştirme hacmi korur ama alanı küçültür (pürüz gider → daha az yüzey).
const sm = smoothMesh(mesh, { iterations: 12 });
const ms = measureMesh(sm.mesh);
assert.ok(ms.closed);
ok(Math.abs((ms.volumeMm3 ?? 0) - (m1.volumeMm3 ?? 0)) / (m1.volumeMm3 ?? 1) < 0.05, "Taubin hacmi %5 içinde korur");
ok(ms.areaCm2 < m1.areaCm2, "Taubin yüzey alanını azaltır (pürüz kalkar)");

// 5) Kapalı olmayan yüzeyde hacim YOK: bir üçgen düşür.
const open: Mesh = { tris: mesh.tris.slice(9), count: mesh.count - 1 };
const mo = measureMesh(open);
ok(!mo.closed && mo.openEdges > 0, "eksik üçgen açık kenar üretir");
assert.equal(mo.volumeMm3, null);
assert.equal(mo.volumeMl, null);
ok(mo.areaCm2 > 0, "açık yüzeyde bile alan raporlanır");
assert.equal(compareWithVoxels(mo, { voxels: 512, voxelMm3: 1 }, 1), null, "hacim yokken karşılaştırma da yok");

// 6) Boş mesh: NaN yok, sıfır alan, hacim 0 (boş küme kapalı) — panel bunu yazar.
const me = measureMesh({ tris: new Float32Array(0), count: 0 });
ok(me.triangles === 0 && me.areaMm2 === 0 && me.volumeMl === 0 && me.closed, "boş mesh: 0 alan, 0 hacim, kapalı");

// 7) Bozuk mesh: `count` diziden büyükse okunabilen üçgenle sınırlı kalır (çökme yok).
const bad = measureMesh({ tris: mesh.tris.slice(0, 18), count: 999 });
ok(bad.triangles === 2 && Number.isFinite(bad.areaMm2), "tutarsız count çökmeden kırpılır");

// 8) Eşik yolu (isoSurface) aynı çekirdeği kullanır → aynı ölçümü vermeli.
const label = series(Array.from({ length: N }, (_, z) => {
  const a = new Int16Array(W * H);
  if (z >= 6 && z <= 13) for (let y = 6; y <= 13; y++) for (let x = 6; x <= 13; x++) a[y * W + x] = 100;
  return a;
}));
const iso = measureMesh(isoSurface(label, 50, 128));
ok(iso.closed && Math.abs(iso.areaCm2 - m1.areaCm2) < 1e-6, "eşik yolu aynı alanı verir (ortak marching tetrahedra)");

// 9) Rapor metni: sayılar Türkçe ondalıkla ve sınırlar açıkça yazılır.
const text = formatMeasurement(m1, cmp);
ok(text.includes("cm²") && text.includes("mL"), `rapor metni birimleri taşır (${text})`);
ok(!text.includes("NaN") && !text.includes("undefined"), "rapor metninde NaN/undefined yok");
const warn = formatMeasurement(mc, cmc);
ok(warn.includes("SAPMA EŞİĞİNİN") || warn.includes("SAPMA"), "sapma aşıldığında metin uyarır");

// 10) 3B baskı ön denetimi: sınır kutusu, yatağa sığma, su geçirmezlik, aşırı incelik.
assert.deepEqual(
  [Math.round(m1.bboxMm.x), Math.round(m1.bboxMm.y), Math.round(m1.bboxMm.z)],
  [8, 8, 8],
  "sınır kutusu 8×8×8 mm (voksel ölçeği mm)",
);
const p1 = printCheck(m1);
ok(p1.watertight && p1.fitsBed && !p1.thin, `küp baskıya uygun (${p1.note})`);
ok(p1.note.includes("8"), "not sınır kutusunu yazar");
const po = printCheck(mo);
ok(!po.watertight && po.note.includes("açık kenar"), "açık yüzeyde su geçirmezlik uyarısı");
// küçük yatak: sığmama uyarısı (2 mm yatak)
const tiny = printCheck(m1, { x: 2, y: 2, z: 2 });
ok(!tiny.fitsBed && tiny.note.includes("SIĞMIYOR"), "küçük yatakta sığmama uyarısı");
ok(DEFAULT_BED_MM.x === 220 && DEFAULT_BED_MM.z === 250, "varsayılan yatak 220×220×250 mm");
const emptyPrint = printCheck(measureMesh({ tris: new Float32Array(0), count: 0 }));
ok(emptyPrint.dimsMm.x === 0 && !emptyPrint.thin, "boş mesh baskı denetiminde NaN üretmez");

// 11) Dürüstlük: modül hiçbir yerde "gerçek/kesin hacim" iddiası kurmaz.
const src = readFileSync(new URL("../src/lib/meshMeasure.ts", import.meta.url), "utf8");
ok(/Radyoterapi doz hesabı için DEĞİLDİR/.test(src), "kaynak dosya klinik sınırı yazılı tutuyor");
ok(/uyarı eşiği/i.test(src), "kaynak dosya uyarı eşiği kavramını açıklıyor");
ok(/garantisi değildir/i.test(src), "baskı denetimi garanti gibi sunulmuyor");

console.log(`\nHacim/alan ölçüm testleri geçti (${pass} doğrulama).`);
