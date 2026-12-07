/**
 * v-vr "segmentasyondan yüzey": hekimin çizdiği 0/1 maskeden STL yüzeyi.
 *
 * Neden: eşik yüzeyi piksel değerine bakar; segmentasyon ise ayrı bir hacimdir.
 * Bu test (a) maskenin geometriyle doğru hizalandığını (RAS mm), (b) yüzeyin
 * kapalı ve hacmin maskeyle tutarlı olduğunu, (c) eşik yoluyla aynı çekirdeğin
 * kullanıldığını doğrular. Radyoterapi doz hesabı için değildir.
 */
import assert from "node:assert/strict";
import { emptyMask, maskToJson, maskFromJson, type SegMask } from "../src/lib/segmentation";
import { loadStoredMask, surfaceFromMask } from "../src/lib/segSurface";
import { meshVolumeMm3 } from "../src/lib/meshSmooth";
import { isoSurface } from "../src/lib/volume";
import type { SeriesData } from "../src/lib/types";

let pass = 0;
const ok = (c: boolean, m: string) => { if (c) { pass++; console.log(`PASS ${m}`); } else { console.error(`FAIL ${m}`); process.exitCode = 1; } };

const W = 20, H = 20, N = 20;
function series(over: Partial<SeriesData> = {}): SeriesData {
  const slices = Array.from({ length: N }, () => new Int16Array(W * H));
  return {
    id: "s1", modality: "CT", description: "segmentasyon testi", bodyPart: "",
    patientName: "T", patientId: "T", patientAge: "50", patientSex: "M",
    studyDate: "20260101", institution: "T", studyUid: "1.2.3",
    width: W, height: H, pixelSpacing: 1, pixelSpacingX: 1, sliceThickness: 1,
    defaultWL: 40, defaultWW: 400, unit: "HU",
    slices, lesions: [], tags: [], isSample: true,
    ...over,
  } as unknown as SeriesData;
}
const s = series();

/** 6..13 aralığında 8×8×8 küp. */
function cubeMask(): SegMask {
  const m = emptyMask(W, H);
  for (let z = 6; z <= 13; z++) {
    const b = new Uint8Array(W * H);
    for (let y = 6; y <= 13; y++) for (let x = 6; x <= 13; x++) b[y * W + x] = 1;
    m.slices.set(z, b);
  }
  return m;
}

{
  const mask = cubeMask();
  const mesh = surfaceFromMask(mask, s, 64);
  ok(mesh.count > 100, `maske yüzeyi üçgen üretir (${mesh.count})`);
  let finite = true, minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (let i = 0; i < mesh.tris.length; i += 3) {
    const x = mesh.tris[i], z = mesh.tris[i + 2];
    if (!Number.isFinite(x) || !Number.isFinite(z)) finite = false;
    minX = Math.min(minX, x); maxX = Math.max(maxX, x);
    minZ = Math.min(minZ, z); maxZ = Math.max(maxZ, z);
  }
  ok(finite, "tüm köşe koordinatları sonlu (NaN yok)");
  // Konum etiketi yoksa RAS: x = -vokselX, y = -vokselY, z = vokselZ.
  ok(minX > -13.5 - 1e-6 && maxX < -5.5 + 1e-6, `yüzey x aralığı maskeyle hizalı (${minX.toFixed(1)}…${maxX.toFixed(1)} mm)`);
  ok(minZ > 5.5 - 1e-6 && maxZ < 13.5 + 1e-6, `yüzey z aralığı maskeyle hizalı (${minZ.toFixed(1)}…${maxZ.toFixed(1)} mm)`);
  const vol = meshVolumeMm3(mesh);
  const beklenen = 8 * 8 * 8; // mm³ (1 mm izotropik)
  ok(Math.abs(vol - beklenen) / beklenen < 0.15, `hacim maske hacmine yakın (${vol.toFixed(1)} / ${beklenen} mm³)`);
}

{
  // Kaba örnekleme (maxDim küçük) yüzeyi kaybetmemeli; üçgen sayısı azalır.
  const mask = cubeMask();
  const ince = surfaceFromMask(mask, s, 64);
  const kaba = surfaceFromMask(mask, s, 8);
  ok(kaba.count > 0 && kaba.count < ince.count, `kaba örnekleme yüzeyi korur, üçgeni azaltır (${kaba.count} < ${ince.count})`);
}

{
  // Anizotropik kesit aralığı: z 3 mm ise hacim 8×8×24 mm³ olmalı.
  const aniso = series({ sliceThickness: 3 });
  const mesh = surfaceFromMask(cubeMask(), aniso, 64);
  const vol = meshVolumeMm3(mesh);
  ok(Math.abs(vol - 8 * 8 * 24) / (8 * 8 * 24) < 0.2, `kesit aralığı hacme yansır (${vol.toFixed(0)} ≈ 1536 mm³)`);
}

{
  ok(surfaceFromMask(emptyMask(W, H), s).count === 0, "boş maske → boş mesh (sessiz yanlış yüzey yok)");
  let thrown = "";
  try { surfaceFromMask(emptyMask(10, 10), s); } catch (e) { thrown = e instanceof Error ? e.message : "hata"; }
  ok(/uyuşmuyor/.test(thrown), `boyut uyuşmazlığı açık hata verir (${thrown.slice(0, 40)}…)`);
}

{
  // Maske JSON'u düzenleyiciyle aynı biçimde; yüzey baytları bozmadan okunmalı.
  const m = cubeMask();
  const geri = maskFromJson(JSON.parse(JSON.stringify(maskToJson(m))));
  const a = surfaceFromMask(m, s, 32), b = surfaceFromMask(geri, s, 32);
  ok(a.count === b.count && a.tris.every((v, i) => v === b.tris[i]), "JSON'dan geri okunan maske aynı yüzeyi üretir");
}

{
  // Depolama yokken sessizce boş maske uydurulmaz.
  ok(loadStoredMask("yok") === null, "tarayıcı deposu yoksa maske null (çağıran görünür hata verir)");
}

{
  // Eşik yolu aynı çekirdeği kullanır: maske hacmi 1'e eşitlenince yüzey benzer olmalı.
  const labelSeries = series();
  const mask = cubeMask();
  for (let z = 0; z < N; z++) {
    const sl = labelSeries.slices[z];
    const ms = mask.slices.get(z);
    for (let i = 0; i < sl.length; i++) sl[i] = ms ? ms[i] : 0;
  }
  const fromMask = surfaceFromMask(mask, labelSeries, 64);
  const fromThreshold = isoSurface(labelSeries, 0.5, 64);
  ok(fromMask.count === fromThreshold.count, `maske ve eşik aynı yüzeyi üretir (${fromMask.count} üçgen)`);
}

console.log(`\nseg-surface: ${process.exitCode ? "FAIL" : "PASS"} (${pass} geçti)`);
