/**
 * v-perf — pencereleme **performans bütçesi** ve gerçek çıktı karşılaştırması
 * (ölçümsüz iddia çürümesin).
 *
 * Neden var: kıyaslama tablosu "512²'de ~3.4→1.8 ms" gibi sayılar taşıyordu ama
 * bu sayıları üreten ölçüm hiçbir testte sabitlenmemişti. Donanım değişince
 * iddia sessizce yanlışa döner. Burada:
 *  1. **Doğruluk:** LUT yolu ile eski (piksel başına hesap) yol 2 MP'de
 *     karşılaştırılır — en büyük gri farkı ≤1 (davranış sözleşmesi).
 *  2. **Bütçe:** LUT yolu, eski döngüden **en az 1,25× hızlı** olmalı. Eşik
 *     gevşek tutuldu: amaç yarış kazanmak değil, kazanımın **kaybolmadığını**
 *     yakalamak (CI makineleri gürültülüdür; ölçüm 3 koşunun en iyisidir).
 *  3. **Tablo tazeliği:** README'deki ölçüm bölümü bu testin varlığını ve
 *     `bench:window` betiğini anmalı — sayıların kaynağı kaybolmasın.
 *
 * Not: mutlak hız (ms) testte sabitlenmez (ortam değişken); yalnız göreli
 * kazanım ve doğruluk kilitlenir. Gerçek sayılar `npm run bench:window` ile
 * ölçülür ve README'ye elle yazılır.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { buildWindowLUT, windowToRGBA, windowToRGBALegacy } from "../src/lib/window";

let failed = 0;
const ok = (cond: boolean, msg: string) => {
  if (cond) console.log(`PASS ${msg}`);
  else { failed++; console.error(`FAIL ${msg}`); }
};

const W = 2048, H = 2048;
const wl = 40, ww = 400;
const src = new Int16Array(W * H);
let seed = 42;
for (let i = 0; i < src.length; i++) {
  seed = (seed * 1103515245 + 12345) & 0x7fffffff;
  src[i] = ((seed % 2001) - 1000) | 0;
}
const table = buildWindowLUT(wl, ww, false);

/** En iyi turu döndürür: ısınma + 3 koşu (CI gürültüsüne karşı). */
function best(fn: () => void, runs = 3): number {
  fn();
  let ms = Infinity;
  for (let r = 0; r < runs; r++) {
    const t0 = performance.now();
    fn();
    ms = Math.min(ms, performance.now() - t0);
  }
  return ms;
}

// ── 1. Doğruluk ──
const a = windowToRGBALegacy(src, wl, ww, false);
const b = windowToRGBA(src, table.lut, table.lo);
let maxDiff = 0;
for (let i = 0; i < a.length; i++) maxDiff = Math.max(maxDiff, Math.abs((a[i] & 0xff) - (b[i] & 0xff)));
ok(a.length === b.length, "iki yol aynı uzunlukta çıktı üretir");
ok(maxDiff <= 1, `2 MP'de en büyük gri farkı ≤1 (ölçülen ${maxDiff})`);

// ── 2. Bütçe: LUT en az 1,25× ──
const tLegacy = best(() => { windowToRGBALegacy(src, wl, ww, false); });
const tLut = best(() => { windowToRGBA(src, table.lut, table.lo); });
const speedup = tLegacy / tLut;
ok(speedup >= 1.25, `LUT yolu ${speedup.toFixed(2)}× hızlı (bütçe ≥1,25×; ${tLegacy.toFixed(1)}→${tLut.toFixed(1)} ms)`);

// Tablo kurulumu maliyeti pahalı olmamalı (her seri için bir kez kurulur).
const tTable = best(() => { buildWindowLUT(wl, ww, false); }, 5);
ok(tTable < 5, `tablo kurulumu ${tTable.toFixed(3)} ms (<5 ms; seri başına bir kez)`);

// ── 3. Tablo tazeliği: README ölçüm bölümünü anmalı ──
const root = path.resolve(__dirname, "..");
const readme = readFileSync(path.join(root, "README.md"), "utf8");
ok(readme.includes("bench:window"), "README ölçüm betiğini anar (sayıların kaynağı)");
ok(/perf-window|LUT \(|bench:window/.test(readme), "README'de performans ölçümüne atıf var");
const script = readFileSync(path.join(root, "scripts/window-bench.ts"), "utf8");
ok(script.includes("worker (tahmin)"), "bench betiği worker yolunu da (tahmin olarak) ölçer");
ok(script.includes("4096"), "bench betiği büyük boyutu (4096²) kapsar");

// ── 4. Koyu nokta: NaN/Infinity güvenliği (bütçe testinin kendi tuzağı) ──
const weird = Float32Array.of(NaN, Infinity, -Infinity, 0);
const wink = windowToRGBA(weird, table.lut, table.lo);
ok(wink.length === 4 && wink.every((v) => Number.isFinite(v)), "NaN/sonsuz girdi sonlu RGBA üretir (kırpılır)");

console.log(failed === 0 ? "\nperfBudget: tüm assert geçti" : `\nperfBudget: ${failed} FAIL`);
if (failed) process.exit(1);
