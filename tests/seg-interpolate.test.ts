/**
 * m-seg kesitler arası enterpolasyon: iki boyalı kesit arasındaki boş kesitler
 * şekil tabanlı doldurulur. Testler (a) doldurulan kesitlerin iki uç arasında
 * yumuşak geçiş yaptığını, (b) var olan boyamanın ezilmediğini, (c) büyük
 * boşlukların ve çağrı bütçesinin **raporlanarak** atlandığını doğrular.
 */
import assert from "node:assert/strict";
import { emptyMask, maskPixelCount, volume, type SegMask } from "../src/lib/segmentation";
import { interpolateSlices, signedDistance } from "../src/lib/segInterpolate";

let pass = 0;
const ok = (c: boolean, m: string) => { assert.ok(c, m); pass++; console.log(`PASS ${m}`); };
const W = 32, H = 32;

function fillRect(m: SegMask, slice: number, x0: number, y0: number, x1: number, y1: number) {
  const b = new Uint8Array(W * H);
  for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) b[y * W + x] = 1;
  m.slices.set(slice, b);
}
const area = (m: SegMask, i: number) => { const s = m.slices.get(i); if (!s) return 0; let n = 0; for (const v of s) if (v) n++; return n; };

{
  const m = emptyMask(W, H);
  fillRect(m, 0, 10, 10, 19, 19); // 10×10
  fillRect(m, 5, 6, 6, 25, 25);   // 20×20
  const r = interpolateSlices(m);
  ok(r.filled.join() === "1,2,3,4", "aradaki dört kesit dolduruldu");
  const alan = [0, 1, 2, 3, 4, 5].map((i) => area(m, i));
  ok(alan.every((a) => a > 0), `her kesit dolu (${alan.join(", ")})`);
  ok(alan[0] < alan[1] && alan[1] < alan[2] && alan[2] < alan[3] && alan[3] < alan[4] && alan[4] < alan[5], "alan uçlar arasında monoton artar");
  ok(alan[2] > alan[0] && alan[2] < alan[5], "orta kesit iki ucun arasında");
}

{
  const m = emptyMask(W, H);
  fillRect(m, 0, 8, 8, 23, 23);
  fillRect(m, 4, 8, 8, 23, 23); // aynı şekil
  interpolateSlices(m);
  ok(area(m, 1) === 16 * 16 && area(m, 2) === 16 * 16 && area(m, 3) === 16 * 16, "aynı iki şekil arasında alan korunur");
}

{
  const m = emptyMask(W, H);
  fillRect(m, 0, 10, 10, 19, 19);
  fillRect(m, 4, 10, 10, 19, 19);
  fillRect(m, 2, 12, 12, 17, 17); // kullanıcı emeği (şekillerle kesişir)
  const onceki = area(m, 2);
  const r = interpolateSlices(m);
  ok(area(m, 2) === onceki && !r.filled.includes(2), "var olan boyalı kesit ezilmez");
  ok(r.filled.join() === "1,3", "yalnız boş kesitler doldurulur");
}

{
  const m = emptyMask(W, H);
  fillRect(m, 0, 10, 10, 19, 19);
  fillRect(m, 9, 10, 10, 19, 19);
  const r = interpolateSlices(m, { maxGap: 3 });
  ok(r.filled.length === 0 && r.skipped.length === 1 && r.skipped[0].gap === 8, "büyük boşluk atlanır ve raporlanır");
  const r2 = interpolateSlices(m, { maxGap: 200, maxSlices: 5 });
  ok(r2.filled.length === 5 && r2.skipped.length === 1 && /sınır/.test(r2.skipped[0].reason), "çağrı bütçesi aşılırsa kalan atlanır (sessiz yok)");
}

{
  const m = emptyMask(W, H);
  fillRect(m, 3, 5, 5, 10, 10);
  const r = interpolateSlices(m);
  ok(r.filled.length === 0 && r.annotatedBefore === 1 && r.skipped.length === 0, "tek boyalı kesitte yapılacak iş yok");
  ok(interpolateSlices(emptyMask(W, H)).annotatedBefore === 0, "boş maske güvenli");
}

{
  const bin = new Uint8Array(W * H);
  for (let y = 8; y < 24; y++) for (let x = 8; x < 24; x++) bin[y * W + x] = 1;
  const d = signedDistance(bin, W, H);
  ok(d[16 * W + 16] > 5, "iç merkezde pozitif uzaklık");
  ok(d[0] < 0 && d[16 * W + 0] < 0, "dışarıda negatif uzaklık");
  ok(d[16 * W + 8] >= 0 && d[16 * W + 8] < 1.5, "sınır pikseli sıfıra yakın");
}

{
  // Örtüşmeyen iki şekil: kesit üretilmez ama nedeni sessiz kalmaz.
  const m = emptyMask(W, H);
  fillRect(m, 0, 10, 10, 19, 19);
  fillRect(m, 4, 0, 0, 2, 2);
  const r = interpolateSlices(m);
  ok(r.filled.length === 0 && r.skipped.length === 1 && /örtüşmüyor/.test(r.skipped[0].reason), "örtüşmeyen şekiller gerekçesiyle raporlanır");
}

{
  // Hacim entegrasyonu: enterpolasyon toplam maskeyi büyütür, mL hesabıyla uyumlu.
  const m = emptyMask(W, H);
  fillRect(m, 0, 10, 10, 19, 19);
  fillRect(m, 5, 10, 10, 19, 19);
  const once = volume(m, { px: 1, sliceThickness: 1 }).ml;
  interpolateSlices(m);
  const sonra = volume(m, { px: 1, sliceThickness: 1 }).ml;
  ok(sonra > once && maskPixelCount(m) === sonra * 1000, "hacim doldurulan kesitlerle artar (piksel/mm tutarlı)");
}

console.log(`\nseg-interpolate: PASS (${pass} geçti)`);
