/**
 * SUVpeak (1 cm³ küre) saf hesap testleri (a-nm).
 * Çalıştırma: npm run test:suv-peak
 */
import { sphereOffsets, sphereRadiusMm, suvPeakSphere } from "../src/lib/suvPeakSphere";

let ok = 0;
function assert(name: string, cond: boolean) {
  if (!cond) throw new Error(`FAIL: ${name}`);
  ok += 1;
}
const near = (a: number, b: number, tol = 1e-6) => Math.abs(a - b) <= tol;

// --- yarıçap ---
const r1 = sphereRadiusMm(1);
assert("1 mL yarıçapı ~6.2 mm", near(r1, 6.2035, 1e-3));
assert("0.5 mL daha küçük", sphereRadiusMm(0.5) < r1);
assert("geçersiz hacim 1 mL'ye düşer", near(sphereRadiusMm(0), r1));

// --- ofsetler ---
const off3 = sphereOffsets(6.2, { x: 3, y: 3, z: 3 });
assert("3 mm aralıkta 33 ofset (r=6.2)", off3.length === 33);
assert("merkez her zaman içinde", off3.some((o) => o.dx === 0 && o.dy === 0 && o.dz === 0));
const off1 = sphereOffsets(6.2, { x: 1, y: 1, z: 1 });
assert("1 mm aralıkta daha çok ofset", off1.length > off3.length);
assert("yarıçap dışında ofset yok", off1.every((o) => Math.sqrt(o.dx ** 2 + o.dy ** 2 + o.dz ** 2) <= 6.2 + 1e-9));

// --- homojen fantom ---
function grid(nx: number, ny: number, nz: number, fn: (x: number, y: number, z: number) => number) {
  const slices: number[][] = [];
  for (let z = 0; z < nz; z++) {
    const a: number[] = [];
    for (let y = 0; y < ny; y++) for (let x = 0; x < nx; x++) a.push(fn(x, y, z));
    slices.push(a);
  }
  return { getSlice: (z: number) => slices[z], width: nx, height: ny, sliceCount: nz };
}
const sp = { x: 3, y: 3, z: 3 };

const homo = suvPeakSphere(grid(20, 20, 20, () => 5), sp, { factor: 1 });
assert("homojen fantomda peak = max", homo.peak !== null && homo.peak.suvPeak === 5 && homo.peak.suvMax === 5);
assert("küre hacmi hedefe yakın", homo.peak !== null && homo.peak.effectiveMl > 0.6 && homo.peak.effectiveMl < 1.6);
assert("kırpılma yok (iç merkez)", homo.peak !== null && homo.peak.clipped === false);
assert("voksel sayısı 33", homo.peak !== null && homo.peak.voxelCount === 33);

// --- tek sıcak voksel: peak < max ---
const hot = grid(20, 20, 20, (x, y, z) => (x === 10 && y === 10 && z === 10 ? 100 : 2));
const hp = suvPeakSphere(hot, sp, { factor: 1 });
assert("sıcak voksel maks", hp.peak !== null && hp.peak.suvMax === 100);
assert("küre ortalaması maks'tan düşük", hp.peak !== null && hp.peak.suvPeak < 100 && hp.peak.suvPeak > 2);
assert("merkez sıcak vokselde", hp.peak !== null && hp.peak.center.x === 10 && hp.peak.center.y === 10 && hp.peak.center.z === 10);
const expected = (100 + 32 * 2) / 33;
assert("ortalama 33 voksel üzerinden", hp.peak !== null && near(hp.peak.suvPeak, Number(expected.toFixed(2)), 0.01));

// --- çarpan ---
const f2 = suvPeakSphere(hot, sp, { factor: 2 });
assert("çarpan SUV'u ölçekler", f2.peak !== null && near(f2.peak.suvMax, 200));

// --- sınırda kırpılma ---
const edge = suvPeakSphere(grid(20, 20, 20, () => 7), sp, { factor: 1, maxCandidates: 1 });
assert("kenar adayı kırpılır", edge.peak !== null && (edge.peak.clipped || edge.peak.voxelCount === 33));
const corner = suvPeakSphere(grid(20, 20, 20, (x, y, z) => (x === 0 && y === 0 && z === 0 ? 50 : 1)), sp, { factor: 1 });
assert("köşe adayı kırpıldı", corner.peak !== null && corner.peak.clipped === true);
assert("kırpılan küre daha az voksel", corner.peak !== null && corner.peak.voxelCount < 33);
assert("not kırpılmayı yazar", corner.peak !== null && corner.peak.note.includes("kırpıldı"));

// --- hata yolları ---
assert("çarpan yok", suvPeakSphere(hot, sp, { factor: 0 }).peak === null);
assert("çarpan nedeni", suvPeakSphere(hot, sp, { factor: 0 }).reason.includes("çarpan"));
assert("aralık yok", suvPeakSphere(hot, { x: 0, y: 3, z: 3 }, { factor: 1 }).peak === null);
assert("pozitif piksel yok", suvPeakSphere(grid(10, 10, 10, () => 0), sp, { factor: 1 }).peak === null);
assert("NaN piksel yok sayılır", suvPeakSphere(grid(10, 10, 10, (x) => (x === 0 ? Number.NaN : 3)), sp, { factor: 1 }).peak !== null);
const missing = suvPeakSphere({ getSlice: (z) => (z === 0 ? undefined : [1, 1, 1, 1]), width: 2, height: 2, sliceCount: 2 }, sp, { factor: 1 });
assert("eksik kesit ölçümü düşürmez", missing.peak !== null && missing.peak.suvPeak === 1);
assert("eksik kesit kırpılma sayılır", missing.peak !== null && missing.peak.clipped === true);

// --- kaba çözünürlük uyarısı ---
const coarse = suvPeakSphere(grid(10, 10, 10, () => 4), { x: 8, y: 8, z: 8 }, { factor: 1 });
assert("kaba çözünürlükte sapma not edilir", coarse.peak !== null && coarse.peak.note.includes("sapıyor"));

// --- büyük seri performansı (ölçek testi) ---
const big = grid(128, 128, 64, (x, y, z) => ((x + y + z) % 7) + 1);
const t0 = Date.now();
const bigPeak = suvPeakSphere(big, { x: 2, y: 2, z: 2 }, { factor: 1 });
const ms = Date.now() - t0;
assert("büyük seride sonuç var", bigPeak.peak !== null);
assert(`büyük seri < 5 sn (${ms} ms)`, ms < 5000);

console.log(`suv-peak-sphere: ${ok} assert OK (büyük seri ${ms} ms)`);
