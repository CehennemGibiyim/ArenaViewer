/**
 * v-compare — seri karşılaştırma: anatomik konuma göre eşleme.
 *
 * ## Ölçülen iki kusur
 *
 * 1. **Ters normal yönü.** `slicePositions` her serinin KENDİ kesit normali
 *    üzerindeki işaretli izdüşümüdür. İki seri zıt yönlü normal taşıyorsa
 *    (kraniyokaudal ↔ kaudiokraniyal ya da düzlem 90° çevrilmiş) aynı fiziksel
 *    konum ZIT işaretli sayı üretir. `mapSliceByPosition` bu sayıları doğrudan
 *    karşılaştırıyordu → eşleme yığının ucuna kilitleniyordu (**19/20 yanlış**).
 *    `parallelSeries` zıt normali «paralel» saydığı için senkron kapanmıyor,
 *    sessizce yanlış kesit gösteriliyordu.
 *
 * 2. **Ref panelinde ±1 kesit.** Panelden bir tekerlek adımı ana paneli `±1`
 *    kesit oynatıyordu. Oran 1:1 değilse bu anatomik olarak yanlış: 5 mm ↔ 1 mm
 *    oranında bir ref adımı ana panelde 4 kesitlik atlama demek. Ölçüm: 194
 *    durumun 105'inde ana panel yanlış anatomik kesite gidiyordu.
 *
 * Dürüst sınır: bu testler **saf geometridir**; gerçek tarayıcı tekerleği,
 * gerçek PACS geometrisi ve gerçek hasta verisi kapsam dışıdır. Eşleme «en yakın
 * kesit» yapar; iki kesit arasına düşen ince ref konumlarında ana panel
 * kıpırdamaz (kapsam dışıysa) ya da en yakın komşuya gider — interpolasyon yok.
 */
import { mapSliceByPosition, stepOtherSeries } from "../src/lib/geometry";
import { parallelSeries } from "../src/lib/planes";

let passed = 0;
const fails: string[] = [];
const ok = (c: boolean, m: string) => { if (c) passed++; else fails.push(m); };

type S = Parameters<typeof mapSliceByPosition>[0];

/** Aksiyel seri: ipp = [0,0,z], normal +z ya da −z. */
function axial(zs: number[], normal: 1 | -1 = 1, step = 1): S {
  const iop = normal === 1 ? [1, 0, 0, 0, 1, 0] : [1, 0, 0, 0, -1, 0];
  const nz = normal === 1 ? 1 : -1;
  return {
    slices: zs.map(() => new Int16Array(4)), width: 2, height: 2,
    ipp: zs.map((z) => [0, 0, z]),
    orientation: iop,
    slicePositions: zs.map((z) => z * nz),
  } as unknown as S;
}
/** Bağımsız referans: hedef fiziksel z'ye en yakın kesitin indeksi (ipp'den). */
const nearestByZ = (s: S, z: number) => {
  const ipp = (s as unknown as { ipp: number[][] }).ipp;
  let best = 0, bd = Infinity;
  ipp.forEach((p, i) => { const d = Math.abs(p[2] - z); if (d < bd) { bd = d; best = i; } });
  return best;
};
const range = (n: number, step: number, start = 0) => Array.from({ length: n }, (_, i) => start + i * step);

// ── 1. Farklı kalınlık, aynı yön ───────────────────────────────────────────
{
  const A = axial(range(20, 5));      // 5 mm
  const B = axial(range(40, 2.5));    // 2,5 mm
  let bad = 0;
  for (let i = 0; i < 20; i++) if (mapSliceByPosition(A, i, B) !== nearestByZ(B, i * 5)) bad++;
  ok(bad === 0, `farklı kalınlık aynı yön eşlemesi (${bad} yanlış)`);
}

// ── 2. TERS normal — düzeltilen kusur ──────────────────────────────────────
{
  const A = axial(range(20, 5), 1);
  const B = axial(range(40, 2.5), -1);   // fiziksel olarak AYNI konumlar, zıt yön
  ok(parallelSeries(A, B), "zıt normal yine de paralel sayılır (senkron kapanmaz)");
  let bad = 0;
  const ex: string[] = [];
  for (let i = 0; i < 20; i++) {
    const got = mapSliceByPosition(A, i, B);
    const want = nearestByZ(B, i * 5);
    if (got !== want) { bad++; if (ex.length < 3) ex.push(`i=${i}→${got} (bek ${want})`); }
  }
  ok(bad === 0, `ters normalde eşleme (${bad}/20 yanlış) ${ex.join(", ")}`);
}

// ── 3. 90° döndürülmüş düzlem, normal aynı ────────────────────────────────
{
  const A = axial(range(20, 5), 1);
  const B = {
    slices: range(40, 0).map(() => new Int16Array(4)), width: 2, height: 2,
    ipp: range(40, 2.5).map((z) => [0, 0, z]),
    // 90° döndürülmüş düzlem, normal +z: cross([0,-1,0],[1,0,0]) = (0,0,+1).
    // ([0,1,0,1,0,0] DEĞİL — o cross çarpımı −z verir, yani ters normal demektir.)
    orientation: [0, -1, 0, 1, 0, 0],
    slicePositions: range(40, 2.5),    // aynı işaretli izdüşüm
  } as unknown as S;
  let bad = 0;
  for (let i = 0; i < 20; i++) if (mapSliceByPosition(A, i, B) !== nearestByZ(B, i * 5)) bad++;
  ok(bad === 0, `90° döndürülmüş düzlemde eşleme (${bad}/20 yanlış)`);
}

// ── 4. Ters DOSYA sırası — zaten doğruydu, bozulmadı ──────────────────────
{
  const A = axial(range(20, 5), 1);
  const zs = range(40, 2.5);
  const B = {
    slices: zs.map(() => new Int16Array(4)), width: 2, height: 2,
    ipp: [...zs].reverse().map((z) => [0, 0, z]),
    orientation: [1, 0, 0, 0, 1, 0],
    slicePositions: [...zs].reverse(),
  } as unknown as S;
  let bad = 0;
  for (let i = 0; i < 20; i++) if (mapSliceByPosition(A, i, B) !== nearestByZ(B, i * 5)) bad++;
  ok(bad === 0, `ters dosya sırasında eşleme (${bad}/20 yanlış)`);
}

// ── 5. Konum yoksa orantısal yedek (regresyon) ────────────────────────────
{
  const A = { slices: range(20, 0).map(() => new Int16Array(4)), width: 2, height: 2 } as unknown as S;
  const B = { slices: range(40, 0).map(() => new Int16Array(4)), width: 2, height: 2 } as unknown as S;
  ok(mapSliceByPosition(A, 0, B) === 0, "konumsuz seride ilk kesit ilk kesite");
  ok(mapSliceByPosition(A, 19, B) === 39, "konumsuz seride son kesit son kesite");
  ok(mapSliceByPosition(A, 10, B) === 21, "konumsuz seride orantısal orta (10→21)");
}

// ── 6. stepOtherSeries — ±1 kusuru ────────────────────────────────────────
{
  const A = axial(range(20, 5), 1);      // ana 5 mm
  const B = axial(range(100, 1), 1);     // ref 1 mm

  let better = 0, worse = 0, total = 0;
  for (let p = 2; p < 18; p += 3) for (const dir of [1, -1]) {
    const rFrom = mapSliceByPosition(A, p, B);
    const rTo = Math.max(0, Math.min(99, rFrom + dir));
    if (rTo === rFrom) continue;
    total++;
    const targetZ = rTo * 1;
    const oldErr = Math.abs(p + dir - targetZ / 5);
    const newErr = Math.abs(stepOtherSeries(A, p, B, rFrom, dir) - targetZ / 5);
    if (newErr < oldErr) better++;
    if (newErr > oldErr) worse++;
  }
  ok(worse === 0, `stepOtherSeries hiçbir durumda eski ±1'den kötü değil (kötü: ${worse}/${total})`);
  ok(better >= total - 2, `stepOtherSeries çoğu durumda daha iyi (${better}/${total})`);
}

// ── 7. stepOtherSeries: ulaşılamayan hedefte kıpırdamaz ──────────────────
{
  const A = axial(range(20, 5), 1);     // ana 5 mm
  const B = axial(range(100, 1), 1);    // ref 1 mm
  const p = 10;                          // ana z = 50
  const rFrom = mapSliceByPosition(A, p, B);   // 50
  // ref'te bir adım: 51 mm — ana seri 50 ile 55 arasında; 51 ulaşılabilir değil
  const got = stepOtherSeries(A, p, B, rFrom, 1);
  ok(got === p, `ulaşılamayan ince adımda ana kesit kıpırdamaz (${p}→${got})`);
  // ref'te 5 adım: 55 mm — tam ulaşılabilir
  const r5 = rFrom + 5;
  ok(stepOtherSeries(A, p, B, r5 > 0 ? rFrom : rFrom, 5) === p + 1, "5 ince adım = 1 ana adım (50→55)");
}

// ── 8. stepOtherSeries: ters normalde de doğru ────────────────────────────
{
  const A = axial(range(20, 5), 1);
  const B = axial(range(40, 2.5), -1);
  const p = 10;
  const rFrom = mapSliceByPosition(A, p, B);
  const got = stepOtherSeries(A, p, B, rFrom, 2);   // 2×2,5 = 5 mm ileri
  ok(got === p + 1, `ters normalde 2 ref adımı = 1 ana adım (${p}→${got})`);
}

// ── 9. Sınırlar açıkça yazılı mı (sözleşme) ──────────────────────────────
{
  const A = axial(range(20, 5), 1);
  const B = axial(range(40, 2.5), -1);
  ok(mapSliceByPosition(A, 10, B) === 20, "10 (z=50) → ters ref'te 20 (z=50)");
  ok(mapSliceByPosition(A, 0, B) === 0, "ilk kesit ilk kesite");
  // Kapsam dışı: ref daha geç başlıyor
  const C = axial(range(40, 2.5, 50), 1);   // z = 50..147,5
  ok(mapSliceByPosition(A, 0, C) === 0, "ref kapsamı dışındaki ana kesit en yakın kenara düşer (kırpılır)");
}

console.log(`\nv-compare: ${passed} PASS, ${fails.length} FAIL`);
if (fails.length) { for (const f of fails) console.log(`  ✗ ${f}`); process.exit(1); }
console.log("Anatomik eşleme + ters normal + adım aktarımı doğrulandı (saf geometri; tarayıcı/PACS değil).");
