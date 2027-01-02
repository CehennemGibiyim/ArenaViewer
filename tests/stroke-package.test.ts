import { parseAspectsInput } from "../src/lib/aspectsInput";
/**
 * İnme paketi: ASPECTS güvenli değerlendirme + 4D perfüzyon (hareket düzeltmesi,
 * ROI eğrisi, otomatik AIF, voksel haritaları ve hacim) — a-stroke.
 *
 * Sentetik fantom: 24×24 kare, 30 zaman noktası, 1 sn. Arteriyel blok erken/dar
 * zirve; normal doku normal gecikme; "core" düşük genlik; "penumbra" halkası
 * gecikmiş. Beklenen hacimler geometriden hesaplanır.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  MAX_FRAMES, MAX_VOXELS, autoAifCurve, correctMotion, estimateTranslation, meanFrame,
  perfusionFromRegions, perfusionMaps, perfusionText, roiCurve, shiftFrame, validateSeries,
  type Series4D,
} from "../src/lib/perfusionSeries";
import {
  ASPECTS_LABELS, ASPECTS_REGIONS, ASPECTS_TERRITORY, aspectsAssessment, aspectsScore,
} from "../src/lib/stroke";
import { parseCtpRegions, ctpSvdSummary, selectAif } from "../src/lib/ctp";
import { buildSeries4D, formatCtpRegions, resolveFrameTiming, roiBoxes, seriesRegionCurves } from "../src/lib/ctpSeries";
import { loadMedicalFiles } from "../src/lib/dicom";
import {
  concat as dcConcat, el as dcEl, enc as dcEnc, pad as dcPad, str as dcStr, uidEl as dcUidEl, us as dcUs,
} from "../src/lib/dicomWrite";

let failed = 0;
const ok = (cond: boolean, msg: string) => {
  if (cond) console.log(`PASS ${msg}`);
  else { failed++; console.error(`FAIL ${msg}`); }
};
const eq = (a: unknown, b: unknown, msg: string) =>
  ok(JSON.stringify(a) === JSON.stringify(b), `${msg} (beklenen ${JSON.stringify(b)}, gelen ${JSON.stringify(a)})`);
const near = (a: number, b: number, tol: number, msg: string) =>
  ok(Math.abs(a - b) <= tol, `${msg} (beklenen ${b}±${tol}, gelen ${a})`);

const root = join(__dirname, "..");
const read = (p: string) => readFileSync(join(root, p), "utf8");

// ── sentetik fantom ────────────────────────────────────────────────────────
const W = 24;
const H = 24;
const N = 30;
const DT = 1;
const base = 40;

const gauss = (t: number, amp: number, t0: number, sigma: number): number =>
  amp * Math.exp(-((t - t0) ** 2) / (2 * sigma * sigma));

function phantom(opts: { shift?: (i: number) => [number, number] } = {}): Series4D {
  const frames: Float32Array[] = [];
  for (let i = 0; i < N; i++) {
    const f = new Float32Array(W * H);
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        let v = base;
        const dx = x - 12;
        const dy = y - 12;
        const r2 = dx * dx + dy * dy;
        // Statik anatomi: kemik halkası + doku dokusu. Hareket kestirimi
        // kontrasttan bağımsız yapıya dayanır (gerçek KP'de kafatası/parenkim).
        if (r2 >= 100 && r2 <= 121) v += 700;
        if ((x + y) % 5 === 0 && r2 < 144) v += 15;
        if (x >= 2 && x <= 4 && y >= 2 && y <= 4) {
          // arter: erken, dar, yüksek
          v += gauss(i * DT, 220, 6, 2.2);
        } else if (r2 <= 16) {
          // core: düşük genlik, belirgin gecikme
          v += gauss(i * DT, 22, 16, 3.2);
        } else if (r2 <= 49) {
          // penumbra halkası: gecikmiş akım (gecikme SVD'de genliği düşürür,
          // bu yüzden "normal" dokuya göre daha yüksek giriş genliği verilir)
          v += gauss(i * DT, 400, 16, 3.2);
        } else if (r2 <= 100) {
          // normal doku: normal genlik/gecikme
          v += gauss(i * DT, 95, 6, 2.8);
        }
        f[y * W + x] = v;
      }
    }
    frames.push(f);
  }
  if (opts.shift) {
    return {
      width: W, height: H,
      frames: frames.map((f, i) => {
        const [sx, sy] = opts.shift!(i);
        return sx || sy ? shiftFrame(f, W, H, sx, sy) : f;
      }),
    };
  }
  return { width: W, height: H, frames };
}

const series = phantom();
const aiFCurve = roiCurve(series, Array.from({ length: 9 }, (_, k) => ({ x: 2 + (k % 3), y: 2 + Math.floor(k / 3) })));

// ── seri doğrulama ─────────────────────────────────────────────────────────
eq(validateSeries(series), null, "geçerli seri kabul edilir");
ok(!!validateSeries(null), "seri yoksa hata");
ok(!!validateSeries({ ...series, frames: series.frames.slice(0, 2) }), "üç kareden az seri reddedilir");
ok(!!validateSeries({ ...series, frames: Array.from({ length: MAX_FRAMES + 1 }, () => series.frames[0]) }), "kare sayısı üst sınırı uygulanır");
ok(!!validateSeries({ ...series, frames: [new Float32Array(5), ...series.frames.slice(1)] }), "kare boyutu uyuşmazlığı yakalanır");
ok(!!validateSeries({ ...series, width: 1024, height: 1024, frames: series.frames.map(() => new Float32Array(1024 * 1024)) }), "aşırı kare boyutu reddedilir");
eq(MAX_FRAMES, 256, "kare üst sınırı sabit");
eq(MAX_VOXELS, 65536, "voksel üst sınırı sabit");

const mean = meanFrame(series.frames, W * H);
ok(mean[2 * W + 2] > base + 20, "ortalama karede arter yükselir");
near(mean[0], base, 1e-6, "köşe pikseli taban yoğunlukta");

// ── hareket düzeltmesi ─────────────────────────────────────────────────────
const clean = series.frames[0];
const ePos = estimateTranslation(clean, shiftFrame(clean, W, H, 2, -1), W, H, 3);
eq([ePos.dx, ePos.dy], [2, -1], "öteleme (2,-1) tam kestirilir");
const eNeg = estimateTranslation(clean, shiftFrame(clean, W, H, -1, 1), W, H, 3);
eq([eNeg.dx, eNeg.dy], [-1, 1], "öteleme (-1,1) tam kestirilir");
const zero = estimateTranslation(clean, clean, W, H, 3);
eq([zero.dx, zero.dy], [0, 0], "kaydırma yoksa merkez seçilir");

// Hareket düzeltmesi: 10. kareden sonra sabit (2,0) öteleme.
const shifted = phantom({ shift: (i) => (i < 10 ? [0, 0] : [2, 0]) });
eq(shiftFrame(new Float32Array([1, 2, 3, 4]), 2, 2, 1, 0)[0], 2, "shiftFrame sağdan örnekler");
eq(shiftFrame(new Float32Array([1, 2, 3, 4]), 2, 2, 0, 0)[3], 4, "sıfır kaydırma kopya döner");

const corrected = correctMotion(shifted, { maxShift: 3 });
eq(corrected.frames.length, N, "tüm kareler düzeltilir");
eq(corrected.shifts.filter((s) => s.dx === 2 && s.dy === 0).length, N - 10, "kaydırılmış kareler (2,0) olarak tespit edilir");
eq(corrected.shifts.filter((s) => s.dx !== 0 || s.dy !== 0).length, N - 10, "sabit kareler kaydırılmaz");
ok(corrected.afterMeanSad < corrected.beforeMeanSad, "düzeltme sonrası ortalama fark azalır");
ok(corrected.note.includes("Rotasyon") && corrected.note.includes("düzeltilmez"), "hareket sınırı notta yazılı");

// Kenar doldurma taşma yapmaz.
const clamped = shiftFrame(series.frames[0], W, H, 100, -100);
ok(clamped.every((v) => Number.isFinite(v)), "aşırı kaydırma sonlu değer üretir");

// ── ROI eğrisi ─────────────────────────────────────────────────────────────
eq(aiFCurve.t.length, N, "ROI eğrisi her karede bir örnek verir");
near(aiFCurve.t[1], DT, 1e-9, "zaman ekseni kare aralığıyla ilerler");
const peakAiF = Math.max(...aiFCurve.v);
near(peakAiF, base + 220, 15, "arter zirvesi beklenen aralıkta");
eq(aiFCurve.v[0] < base + 12, true, "ilk kare taban yoğunluğa yakın");
let threw = false;
try { roiCurve(series, []); } catch { threw = true; }
ok(threw, "boş ROI hata verir");
threw = false;
try { roiCurve(series, [{ x: -1, y: 0 }]); } catch { threw = true; }
ok(threw, "sınır dışı ROI hata verir");

// ── otomatik AIF ───────────────────────────────────────────────────────────
const aif = autoAifCurve(series, { pick: 4 });
ok(!!aif, "AIF adayı bulunur");
ok(!!aif && aif.timeToPeakSec <= 8, "AIF erken zirve seçer");
ok(!!aif && aif.peak > 150, "AIF yüksek genlikli");
ok(!!aif && aif.note.includes("hekim doğrulaması"), "AIF seçimi sezgisel olduğunu yazar");
ok(!aif!.voxelIndices.some((i) => {
  const x = i % W;
  const y = Math.floor(i / W);
  return (x - 12) ** 2 + (y - 12) ** 2 <= 16;
}), "AIF seçimi core bölgesine düşmez");
const aifPick = selectAif([...series.frames.slice(0, 1).map(() => aiFCurve), ...[]]);
eq(aifPick, 0, "selectAif tek eğriyle uyumlu");

// ── voksel haritaları + hacim ──────────────────────────────────────────────
const pm = perfusionMaps(series, aiFCurve, {
  truncation: 0, pixelSpacingMm: [2, 2], sliceThicknessMm: 5,
});
eq(pm.maps.relCbf.length, W * H, "rCBF haritası tüm vokselleri kapsar");
eq(pm.maps.tmax.length, W * H, "Tmax haritası tüm vokselleri kapsar");
ok(pm.referenceCbf > 0, "normal doku referansı hesaplanır");
ok(pm.coreVoxels > 20, `core vokselleri bulunur (${pm.coreVoxels})`);
ok(pm.penumbraVoxels > pm.coreVoxels, `penumbra core'dan büyük (${pm.penumbraVoxels} > ${pm.coreVoxels})`);
ok(pm.coreMl > 0 && pm.penumbraMl > 0, "hacimler mL olarak hesaplanır");
near(pm.voxelVolumeMl, (2 * 2 * 5) / 1000, 1e-9, "voksel hacmi geometriden gelir");
ok(pm.mismatchRatio !== null && pm.mismatchRatio > 1, "mismatch oranı > 1");
ok(pm.note.includes("rölatif") && pm.note.includes("hekim doğrulaması"), "hacim notu rölatif olduğunu yazar");
eq(pm.thresholds.coreRelCbf, 0.3, "varsayılan core eşiği %30 rCBF");
eq(pm.thresholds.penumbraTmaxSec, 6, "varsayılan penumbra eşiği 6 sn");
const { maps: mapsA } = pm;
near(mapsA.relCbf[0] < 0.05 ? 1 : 0, 1, 0, "arka plan rCBF ~0");
const coreIdx = 12 * W + 12;
ok(mapsA.tmax[coreIdx] >= 6, "core bölgesinde Tmax eşiği aşılır");

const pm2 = perfusionMaps(series, aiFCurve, { truncation: 0, pixelSpacingMm: [2, 2], sliceThicknessMm: 5 });
eq([pm2.coreVoxels, pm2.penumbraVoxels], [pm.coreVoxels, pm.penumbraVoxels], "hesap deterministik");
const pmStride = perfusionMaps(series, aiFCurve, { truncation: 0, pixelSpacingMm: [2, 2], sliceThicknessMm: 5, sampleStride: 2 });
ok(pmStride.coreVoxels < pm.coreVoxels, "örnekleme seyreltildiğinde voksel sayısı azalır");
ok(Math.abs(pmStride.coreMl - pm.coreMl) / Math.max(pm.coreMl, 1e-9) < 0.6, "seyreltmede hacim yaklaşık korunur");

const noGeom = perfusionMaps(series, aiFCurve, { truncation: 0 });
ok(noGeom.coreMl > 0, "geometri verilmese de varsayılan 1 mm³ ile hacim üretilir");
ok(noGeom.note.includes("varsayımıyla"), "varsayılan geometri notta yazılı");

// ── bölge düzeyi özet ──────────────────────────────────────────────────────
// Bölge düzeyi: analitik eğriler (normalizasyon bölge kümesine göre yapılır,
// bu yüzden fantomdan tek voksel yerine bilinen genlik/gecikme kullanılır).
const tAxis = Array.from({ length: N }, (_, i) => i * DT);
const mkCurve = (amp: number, t0: number, sigma: number) => ({
  t: tAxis,
  v: tAxis.map((t) => base + gauss(t, amp, t0, sigma)),
});
const curves = {
  arterial: aiFCurve,
  normal: mkCurve(95, 6, 2.8),
  core: mkCurve(40, 16, 3.2),
  penumbra: mkCurve(200, 16, 3.2),
};
const regionSummary = perfusionFromRegions([
  { label: "Core", voxels: 1200, curve: curves.core },
  { label: "Penumbra", voxels: 4000, curve: curves.penumbra },
], curves.arterial, { pixelSpacingMm: [0.5, 0.5], sliceThicknessMm: 1, truncation: 0 });
ok(!!regionSummary, "bölge özeti üretilir");
ok(!!regionSummary && regionSummary.coreMl > 0, "bölge core hacmi > 0");
ok(!!regionSummary && regionSummary.penumbraMl > regionSummary.coreMl, "bölge penumbra hacmi baskın");
ok(!!regionSummary && regionSummary.mismatchRatio !== null && regionSummary.mismatchRatio > 1, "bölge mismatch oranı > 1");
ok(!!regionSummary && regionSummary.regions.some((r) => r.core), "core bölgesi işaretlenir");
ok(!!regionSummary && regionSummary.regions.some((r) => r.penumbra), "penumbra bölgesi işaretlenir");
ok(!!regionSummary && regionSummary.note.includes("geometriktir"), "geometri notu yazılır");
near(regionSummary?.coreMl ?? -1, 0.3, 0.02, "bölge core hacmi voksel×geometri");
near(regionSummary?.penumbraMl ?? -1, 1.0, 0.02, "bölge penumbra hacmi voksel×geometri");
near(regionSummary?.mismatchRatio ?? -1, 3.33, 0.05, "mismatch = penumbra/core");

const noGeomRegions = perfusionFromRegions([
  { label: "A", voxels: 100, curve: curves.penumbra },
  { label: "B", voxels: 100, curve: curves.core },
], curves.arterial, { truncation: 0 });
eq(noGeomRegions?.coreMl, 0, "geometri yoksa mL 0");
ok(!!noGeomRegions && noGeomRegions.note.includes("hesaplanmadı"), "geometri yokluğu açıkça yazılır");
eq(perfusionFromRegions([], curves.arterial), null, "boş bölge listesi null");

const text = perfusionText({ coreMl: 12.34, penumbraMl: 45.6, mismatchRatio: 3.7, note: "x" });
ok(text.includes("12.3 mL") && text.includes("45.6 mL") && text.includes("3.7"), "rapor metni sayıları taşır");
ok(text.includes("rölatif"), "rapor metni rölatif olduğunu yazar");

// ── ASPECTS güvenli değerlendirme ──────────────────────────────────────────
eq(parseAspectsInput({ abnormal: [] }), null, "değerlendirme listesi zorunlu");
eq(parseAspectsInput({ abnormal: [], assessed: ["M1", 7] }), null, "string dışı bölge reddedilir");
eq(parseAspectsInput({ abnormal: ["M1", "M1"], assessed: [] }), null, "yinelenen bölge reddedilir");
eq(parseAspectsInput({ abnormal: [], assessed: ["yok"] }), null, "bilinmeyen bölge reddedilir");
eq(parseAspectsInput({ abnormal: [], assessed: ASPECTS_REGIONS }), { abnormal: [], assessed: ASPECTS_REGIONS }, "tam açık liste kabul edilir");
eq(aspectsAssessment([]).score, null, "açık değerlendirme olmadan skor yok");
eq(ASPECTS_LABELS.M4, "M4 (M1 üst düzeyi)", "M4, M1 üst düzeyidir");
eq(ASPECTS_LABELS.M5, "M5 (M2 üst düzeyi)", "M5, M2 üst düzeyidir");
eq(ASPECTS_LABELS.M6, "M6 (M3 üst düzeyi)", "M6, M3 üst düzeyidir");
const all10 = aspectsAssessment([], ASPECTS_REGIONS);
eq(all10.score, 10, "tüm bölgeler normal → 10");
eq(all10.complete, true, "tam değerlendirme");
eq(all10.band, "iyi", "10 → iyi bandı");
eq(all10.unassessed, [], "eksik bölge yok");

const twoBad = aspectsAssessment(["M1", "M4"], ASPECTS_REGIONS);
eq(twoBad.score, 8, "iki anormal → 8");
eq(twoBad.abnormal, ["M1", "M4"], "anormal bölgeler listelenir");
eq(twoBad.territories["kortikal-mca"], { abnormal: 2, total: 6 }, "kortikal MDA kırılımı");
eq(twoBad.territories.insuler, { abnormal: 0, total: 1 }, "insüler kırılım");

const partial = aspectsAssessment(["M1"], ["M1", "M2", "M3"]);
eq(partial.score, null, "eksik değerlendirmede skor null (uydurulmaz)");
eq(partial.assessedScore, 2, "değerlendirilen bölgelerde geçici skor");
eq(partial.complete, false, "tamamlanmadı");
eq(partial.unassessed.length, 7, "eksik bölgeler sayılır");
ok(partial.note.includes("kesinleşmedi"), "not kesinleşmediğini yazar");
ok(partial.text.includes("Değerlendirilmemiş"), "metin eksik bölgeleri listeler");
eq(partial.band, "belirsiz", "eksikte bant belirsiz");

const dup = aspectsAssessment(["M1", "M1", "yok"], ASPECTS_REGIONS);
eq(dup.abnormal, ["M1"], "tekrar eden bölge bir kez sayılır");
eq(dup.score, 9, "tekrar skoru düşürmez");
ok(dup.invalid.some((x) => x.includes("M1")), "tekrar invalid olarak raporlanır");
ok(dup.invalid.includes("yok"), "tanınmayan bölge raporlanır");
ok(dup.text.includes("Geçersiz") === false && dup.note.includes("Geçersiz"), "geçersiz giriş notta yazılır");

const allBad = aspectsAssessment(ASPECTS_REGIONS, ASPECTS_REGIONS);
eq(allBad.score, 0, "tüm bölgeler anormal → 0");
eq(allBad.band, "geniş", "0 → geniş tutulum bandı");
eq(allBad.normal, [], "normal bölge kalmaz");
eq(aspectsScore(["M1", "M2"]).score, 8, "eski skor sözleşmesi korunur");
eq(ASPECTS_REGIONS.length, 10, "ASPECTS on bölge");
eq(new Set(Object.values(ASPECTS_TERRITORY)).size, 3, "bölgeler üç kırılıma ayrılır");
eq(ASPECTS_LABELS.internalCapsule, "İç kapsül", "bölge etiketi Türkçe");
ok(aspectsAssessment([], ASPECTS_REGIONS).text.includes("radyologa aittir"), "metin sorumluluğu hekime bırakır");

// ── ayrıştırıcı + sunucu uyumu ─────────────────────────────────────────────
const parsed = parseCtpRegions("AIF | 0,1,2,3,4 | 40,120,200,90,50 | 50\n# yorum\nCore | 0,1,2,3,4 | 40,60,55,50,45 | 1200\nbozuk\nTers | 4,3,2,1,0 | 1,2,3,4,5");
eq(parsed.length, 2, "yalnız geçerli satırlar ayrıştırılır");
eq(parsed[0].label, "AIF", "etiket korunur");
eq(parsed[1].voxels, 1200, "voksel sayısı okunur");
eq(parsed[0].curve.v[1], 120, "değerler sayıya çevrilir");
const summaryFromParsed = ctpSvdSummary(parsed.map((p) => p.curve));
eq(summaryFromParsed, null, "bu kısa eğrinin sıfır doku referansıyla özet üretilmez");

// ── kaynak değişmezleri ────────────────────────────────────────────────────
const aspectsRoute = read("src/app/api/stroke/aspects/route.ts");
ok(aspectsRoute.includes('authorize(req, ["radyolog", "yonetici"])'), "ASPECTS ucu hekim/yöneticiye açık");
ok(aspectsRoute.includes("stroke.aspects") && aspectsRoute.includes("await audit("), "ASPECTS denetime yazılır");
ok(aspectsRoute.includes("parseAspectsInput"), "uç açık ve geçerli değerlendirme listesi ister");
ok(aspectsRoute.includes("aspectsAssessment"), "skor sunucuda kuraldan hesaplanır");
ok(!aspectsRoute.includes("patient"), "denetim kaydı hasta kimliği taşımaz");

const perfRoute = read("src/app/api/stroke/perfusion/route.ts");
ok(perfRoute.includes("stroke.perfusion") && perfRoute.includes("await audit("), "CTP hesabı denetime yazılır");
ok(perfRoute.includes("MAX_REGIONS") && perfRoute.includes("MAX_SAMPLES"), "uç girdi sınırlarını uygular");
ok(perfRoute.includes("selectAif"), "AIF sunucuda seçilir");
ok(perfRoute.includes("perfusionFromRegions"), "hacim sunucuda hesaplanır");
ok(!perfRoute.includes("patientName"), "uç hasta kimliği almaz");
ok(perfRoute.includes("rölatif") || perfRoute.includes("Rölatif"), "yanıt rölatif olduğunu yazar");

const ui = read("src/components/StructuredScorePanel.tsx");
ok(ui.includes("/api/stroke/aspects"), "arayüz ASPECTS'i sunucuya yazar");
ok(ui.includes("/api/stroke/perfusion"), "arayüz CTP hesabını sunucuya yazar");
ok(ui.includes("setAspectsComplete(false); setAspectsMsg"), "bölge değişimi onayı kaldırır");
ok(ui.includes("if (!aspectsComplete) return;"), "eksik metin rapora uygulanmaz");
ok(ui.includes("değerlendirdim"), "arayüz tam değerlendirme onayı ister");
ok(ui.includes("kesinleşmedi"), "arayüz eksik değerlendirmede skoru kesinleşmiş göstermez");
ok(ui.includes("Boş bırakılırsa hacim mL hesaplanmaz"), "arayüz geometri sınırını yazar");

const lib = read("src/lib/perfusionSeries.ts");
ok(lib.includes("Klinik karar aracı DEĞİLDİR"), "kütüphane klinik sınırı yazar");
ok(lib.includes("mutlak mL/100 g/dk") && lib.includes("YAPMAZ"), "mutlak perfüzyon iddiası reddedilir");
ok(!/fetch\(|axios/.test(lib), "perfüzyon çekirdeği ağ çağrısı yapmaz");

// ── a-stroke dilimi: yüklü seri kesitlerinden ROI eğrileri (ctpSeries) ────
{
  const W = 16, H = 16, T = 14;
  const gauss = (t: number, mu: number, sig: number) => Math.exp(-(((t - mu) ** 2) / (2 * sig * sig)));
  const inBlock = (x: number, y: number, x0: number, x1: number) => x >= x0 && x <= x1 && y >= 7 && y <= 9;
  const slices: Int16Array[] = [];
  for (let t = 0; t < T; t++) {
    const f = new Int16Array(W * H).fill(40);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      let v = 40;
      // Statik anatomi (kemik halkası + doku dokusu): hareket kestirimi
      // kontrasta değil yapıya kilitlenir (gerçek KP'de kafatası/parenkim).
      const dx = x - 8, dy = y - 8, r2 = dx * dx + dy * dy;
      if (r2 >= 49 && r2 <= 64) v += 700;
      if ((x + y) % 5 === 0) v += 15;
      if (inBlock(x, y, 11, 13)) v += 300 * gauss(t, 3, 1.1);
      else if (inBlock(x, y, 7, 9)) v += 120 * gauss(t, 5, 2);
      else if (inBlock(x, y, 2, 4)) v += 16 * gauss(t, 6, 2.5);
      f[y * W + x] = Math.round(v);
    }
    if (t === 5) { // hareket simülasyonu: satırları 1 piksel kaydır
      const shifted = new Int16Array(W * H);
      for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) shifted[y * W + x] = f[y * W + ((x - 1 + W) % W)];
      slices.push(shifted);
    } else slices.push(f);
  }

  const build = buildSeries4D({ slices, width: W, height: H });
  ok(!("error" in build), "ctpSeries: Int16 kesitlerden seri kurulur");
  const badLen = buildSeries4D({ slices: [slices[0], new Int16Array(10), slices[2]], width: W, height: H });
  ok("error" in badLen && badLen.error.includes("boyutu uyuşmuyor"), "ctpSeries: boyut uyuşmazlığı sessizce geçilmez");
  const tooFew = buildSeries4D({ slices: slices.slice(0, 2), width: W, height: H });
  ok("error" in tooFew, "ctpSeries: 3'ten az kesitte hata döner");

  const corner = roiBoxes([{ label: "Köşe", cx: 0, cy: 0 }], W, H);
  ok(!("error" in corner) && corner.boxes[0].voxels.every((p) => p.x >= 0 && p.y >= 0 && p.x < W && p.y < H),
    "ctpSeries: köşe kutusu sınıra sıkıştırılır");
  ok("error" in roiBoxes([], W, H), "ctpSeries: boş ROI listesi hata döner");

  if (!("error" in build)) {
    const bx = roiBoxes([
      { label: "AIF", cx: 12 / 15, cy: 8 / 15, half: 0.06 },
      { label: "Normal", cx: 8 / 15, cy: 8 / 15, half: 0.06 },
      { label: "Core", cx: 3 / 15, cy: 8 / 15, half: 0.06 },
    ], W, H);
    ok(!("error" in bx), "ctpSeries: normalize ROI'lerden kutular kurulur");
    if (!("error" in bx)) {
      const res = seriesRegionCurves(build.series, bx.boxes);
      ok(!("error" in res), "ctpSeries: hareket düzeltmeli eğriler üretilir");
      if (!("error" in res)) {
        eq(res.regions.map((r) => r.label), ["AIF", "Normal", "Core"], "ctpSeries: bölge etiketleri korunur");
        const peak = (l: string) => Math.max(...res.regions.find((r) => r.label === l)!.curve.v);
        ok(peak("AIF") > 250, "ctpSeries: AIF zirvesi erken ve yüksektir");
        ok(peak("Core") < 90, "ctpSeries: core bölgesi düşük genliklidir");
        const aifCurve = res.regions[0].curve;
        ok(aifCurve.t.length === T && Math.abs(aifCurve.t[1] - aifCurve.t[0] - 1) < 1e-9, "ctpSeries: zaman ekseni 1 sn/kare");
        ok(res.note.includes("1 sn/kare varsayımı"), "ctpSeries: zaman varsayımı nota yazılır");
        const resDic = seriesRegionCurves(build.series, bx.boxes, { secondsPerFrame: 2.5, timingSource: "dicom" });
        ok(!("error" in resDic) && resDic.note.includes("DICOM AcquisitionTime") && !resDic.note.includes("varsayımı (DICOM"),
          "ctpSeries: DICOM kaynağı nota aynen yazılır");
        if (!("error" in resDic)) near(resDic.regions[0].curve.t[1] - resDic.regions[0].curve.t[0], 2.5, 1e-9, "ctpSeries: DICOM aralığı eğri zamanına yansır");

        const text = formatCtpRegions(res.regions);
        const parsed = parseCtpRegions(text);
        ok(parsed.length === 3 && parsed[0].label === "AIF", "ctpSeries: panel metni geri ayrıştırılabilir");

        const aifIdx = selectAif(res.regions.map((r) => r.curve));
        ok(aifIdx >= 0, "ctpSeries: otomatik AIF seçimi çalışır");
        if (aifIdx >= 0) {
          const summary = perfusionFromRegions(
            res.regions.filter((_, i) => i !== aifIdx), res.regions[aifIdx].curve,
            { pixelSpacingMm: [0.5, 0.5], sliceThicknessMm: 5 },
          );
          ok(summary !== null && summary.coreMl > 0, "ctpSeries: uçtan uca core hacmi hesaplanır");
          if (summary) ok(perfusionText(summary).includes("core"), "ctpSeries: rapor metni core hacmini yazar");
        }
      }
    }
  }

  const ws = read("src/components/Workstation.tsx");
  ok(ws.includes("ctpSeries={series"), "arayüz aktif seriyi panele geçirir");
  ok(ui.includes("Yüklü seriden eğri üret"), "arayüz seri ROI düğmesini gösterir");
  ok(ui.includes("1 sn/kare varsayımı"), "arayüz zaman varsayımını etiketler");
  ok(ui.includes("disabled={!ctpSeries}"), "arayüz seri yoksa düğmeyi devre dışı bırakır");

  // ── Zaman aralığı çıkarımı: DICOM etiketleri varsa gerçek, yoksa varsayım ──
  eq(resolveFrameTiming([0, 2, 4, 6], 4), { secondsPerFrame: 2, source: "dicom" }, "zaman: düzenli farklar DICOM kaynağı");
  eq(resolveFrameTiming([0, 1, null, 3, 4], 5), { secondsPerFrame: 1, source: "dicom" }, "zaman: boş hücre komşu farkları bozmaz");
  eq(resolveFrameTiming([100, 100, 100, 100], 4), { secondsPerFrame: 1, source: "assumed" }, "zaman: aynı damga (çok kareli dosya) varsayıma düşer");
  eq(resolveFrameTiming([0, 5, null], 3), { secondsPerFrame: 1, source: "assumed" }, "zaman: tek fark yetmezse varsayım");
  eq(resolveFrameTiming([0, 1, 2], 4), { secondsPerFrame: 1, source: "assumed" }, "zaman: uzunluk uyuşmazsa varsayım");
  eq(resolveFrameTiming(undefined, 4), { secondsPerFrame: 1, source: "assumed" }, "zaman: dizi yoksa varsayım");
  eq(resolveFrameTiming([86390, 10, 20, 30], 4), { secondsPerFrame: 10, source: "dicom" }, "zaman: gece yarısı aşımı negatif fark elenir");
  eq(resolveFrameTiming([0, 5, 2, 9], 4), { secondsPerFrame: 6, source: "dicom" }, "zaman: ters tek fark ortancada elenir");

  // ── Yükleyici hizalaması: kesit sirasiyla AcquisitionTime dizisi ──
  // (loadMedicalFiles async; dosya sonundaki çıkış denetimi bu bloğun İÇİNDE kapanır)
  void (async () => {
  const tinyDicom = (n: number, tm: string, fill: number): File => {
    const meta = [
      dcEl(0x0002, 0x0001, "OB", new Uint8Array([0, 1])),
      dcUidEl(0x0002, 0x0002, "1.2.840.10008.5.1.4.1.1.2"),
      dcUidEl(0x0002, 0x0003, `1.2.3.tm${n}`),
      dcUidEl(0x0002, 0x0010, "1.2.840.10008.1.2.1"),
      dcUidEl(0x0002, 0x0012, "1.2.826.0.1.3680043.8.498.1"),
    ];
    const glen = new Uint8Array(4);
    new DataView(glen.buffer).setUint32(0, meta.reduce((a, p) => a + p.length, 0), true);
    const dataset = [
      dcUidEl(0x0008, 0x0016, "1.2.840.10008.5.1.4.1.1.2"),
      dcUidEl(0x0008, 0x0018, `1.2.3.tm${n}`),
      dcStr(0x0008, 0x0032, "TM", tm),
      dcStr(0x0008, 0x0060, "CS", "CT"),
      dcUidEl(0x0020, 0x000d, "1.2.3.tmStudy"),
      dcUidEl(0x0020, 0x000e, "1.2.3.tmSeries"),
      dcStr(0x0020, 0x0013, "IS", String(n)),
      dcStr(0x0020, 0x1041, "DS", String(n)),
      dcUs(0x0028, 0x0002, 1),
      dcStr(0x0028, 0x0004, "CS", "MONOCHROME2"),
      dcUs(0x0028, 0x0010, 2),
      dcUs(0x0028, 0x0011, 2),
      dcUs(0x0028, 0x0100, 8),
      dcUs(0x0028, 0x0101, 8),
      dcUs(0x0028, 0x0102, 7),
      dcUs(0x0028, 0x0103, 0),
      dcEl(0x7fe0, 0x0010, "OB", dcPad(new Uint8Array([fill, fill, fill, fill]), 0)),
    ];
    const bytes = dcConcat([new Uint8Array(128), dcEnc.encode("DICM"), dcEl(0x0002, 0x0000, "UL", glen), ...meta, ...dataset]);
    return new File([bytes as BlobPart], `tm${n}.dcm`, { type: "application/dicom" });
  };
  const shuffled = [
    tinyDicom(3, "101505.00", 60),
    tinyDicom(1, "101500.00", 20),
    tinyDicom(4, "101507.50", 80),
    tinyDicom(2, "101502.50", 40),
  ];
  const loaded = await loadMedicalFiles(shuffled);
  eq(loaded.length, 1, "yükleyici: tek zaman serisi kurulur");
  const tmSeries = loaded[0];
  eq(tmSeries?.acquisitionTimesSec, [36900, 36902.5, 36905, 36907.5], "yükleyici: AcquisitionTime kesit sırasıyla hizalı");
  eq(tmSeries?.slices.map((s) => Math.round(s[0] ?? -1)), [20, 40, 60, 80], "yükleyici: kesitler de aynı sırada (hizalama tutarlı)");
  eq(resolveFrameTiming(tmSeries?.acquisitionTimesSec, tmSeries?.slices.length ?? 0),
    { secondsPerFrame: 2.5, source: "dicom" }, "uçtan uca: gerçek aralık çıkarılır");

  ok(ui.includes("resolveFrameTiming"), "arayüz zaman aralığını çözer");
  ok(ws.includes("acquisitionTimesSec: series.acquisitionTimesSec"), "arayüz zaman dizisini panele geçirir");
  ok(ui.includes("onPrepareCtpSeries"), "panel tamamlayıcı geri çağrısını kullanır");
  ok(ws.includes("ensureCtpSeriesFilled"), "Workstation lazy tamamlama sağlar");
  ok(read("src/components/ReportPrintModal.tsx").includes("onPrepareCtpSeries={onPrepareCtpSeries}"), "modal tamamlayıcıyı iletir");
  if (failed > 0) { console.error(`\n${failed} test başarısız`); process.exit(1); }
  console.log("\nTüm inme paketi testleri geçti");
  })();
}
