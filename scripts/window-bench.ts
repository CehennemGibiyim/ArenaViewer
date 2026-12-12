/**
 * v-perf — pencereleme yolu kıyaslaması (ana iş parçacığı) + doğruluk kontrolü.
 *
 * Kullanım:
 *   npx tsx scripts/window-bench.ts [genişlik] [yükseklik] [tur]
 *   npm run bench:window                       # 512² · 2048² · 4096² tablosu
 *
 * Ne ölçülür:
 *  - `eski döngü`   : piksel başına WL/WW hesabı (v-perf öncesi yol)
 *  - `LUT (yeniden)`: tablo her çağrıda kurulur
 *  - `LUT (önbellek)`: uygulamadaki yol (tablo seri başına bir kez)
 *  - `worker (tahmin)`: piksel→RGBA dönüşümünün ayrı iş parçacığına taşınmış hâli
 *    + kopyalama maliyeti. **Gerçek worker süresi değildir**: Node'da tarayıcı
 *    worker'ı yok; burada yalnız dönüşümün maliyeti ve `Int16Array` kopyası
 *    ölçülür. Kazanç "ana iş parçacığında harcanmayan süre" olarak okunmalıdır —
 *    toplam süre artabilir (kopyalama), ama kare düşmesini önleyen şey ana
 *    iş parçacığının boşalmasıdır.
 *
 * Her boyutta doğruluk da raporlanır (`windowToRGBA` ile eski döngü arasındaki
 * en büyük gri farkı) — hız iddiası doğruluk olmadan anlamsızdır.
 */
import { buildWindowLUT, windowToRGBA, windowToRGBALegacy } from "../src/lib/window";

const sizes = process.argv[2] ? [[Number(process.argv[2]), Number(process.argv[3] ?? process.argv[2])]] : [[512, 512], [2048, 2048], [4096, 4096]] as const;
const turnsArg = Number(process.argv[4] ?? process.env.TURNS ?? 0);
const wl = Number(process.env.WL ?? 40), ww = Number(process.env.WW ?? 400);

/** Gerçekçi HU verisi: ±1000, LCG ile deterministik. */
function makeSrc(n: number): Int16Array {
  const src = new Int16Array(n);
  let seed = 42;
  for (let i = 0; i < n; i++) {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    src[i] = ((seed % 2001) - 1000) | 0;
  }
  return src;
}

interface Row { label: string; ms: number }

function bench(label: string, turns: number, fn: () => Uint32Array): Row {
  fn();
  const t0 = performance.now();
  for (let t = 0; t < turns; t++) fn();
  return { label, ms: (performance.now() - t0) / turns };
}

function run(w: number, h: number): { w: number; h: number; rows: Row[]; maxDiff: number } {
  const n = w * h;
  const src = makeSrc(n);
  // Büyük boyutlarda tur sayısı düşer: 4096² tek koşuda ~100 ms, 30 tur gereksiz.
  const turns = turnsArg > 0 ? turnsArg : n <= 512 * 512 ? 30 : n <= 2048 * 2048 ? 8 : 3;
  const sink = new Uint32Array(n);
  const table = buildWindowLUT(wl, ww, false);

  const legacy = bench("eski döngü", turns, () => windowToRGBALegacy(src, wl, ww, false));
  const relut = bench("LUT (yeniden)", turns, () => windowToRGBA(src, buildWindowLUT(wl, ww, false).lut, table.lo, sink));
  const cached = bench("LUT (önbellek)", turns, () => windowToRGBA(src, table.lut, table.lo, sink));
  // Worker tahmini: dönüşüm + piksel kopyası (bkz. dosya başı ndaki sınır notu).
  const workerish = bench("worker (tahmin)", turns, () => {
    const copy = new Int16Array(src); // worker'a gönderilecek kopya
    return windowToRGBA(copy, table.lut, table.lo, sink);
  });

  // Doğruluk: LUT ve eski döngü gri değerleri ≤1 fark (önceki testlerin iddiası).
  const a = windowToRGBALegacy(src, wl, ww, false);
  const b = windowToRGBA(src, table.lut, table.lo);
  let maxDiff = 0;
  for (let i = 0; i < a.length; i++) maxDiff = Math.max(maxDiff, Math.abs((a[i] & 0xff) - (b[i] & 0xff)));

  return { w, h, rows: [legacy, relut, cached, workerish], maxDiff };
}

const results = sizes.map(([w, h]) => run(w, h));

for (const r of results) {
  const mp = ((r.w * r.h) / 1e6).toFixed(2);
  console.log(`\n${r.w}×${r.h} (${mp} MP) — ${r.w * r.h <= 512 * 512 ? 30 : r.w * r.h <= 2048 * 2048 ? 8 : 3} tur ort.`);
  const base = r.rows[0].ms;
  for (const row of r.rows) {
    const factor = base / row.ms;
    console.log(`  ${row.label.padEnd(16)} ${row.ms.toFixed(2).padStart(8)} ms/kesit  ${factor.toFixed(2)}×  (eski döngüye göre)`);
  }
  console.log(`  doğruluk: en büyük gri farkı ${r.maxDiff}`);
}

// Makine-okunur tek satır (README/kıyaslama tablosuna elle taşınır).
const compact = results.map((r) => {
  const legacy = r.rows[0].ms, lut = r.rows[2].ms;
  return `${r.w}x${r.h}=${(legacy / lut).toFixed(1)}x`;
}).join(" ");
console.log(`\nLUT kazancı: ${compact}`);
