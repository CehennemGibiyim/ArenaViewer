/**
 * a-stroke — **gecikme düzeltmeli** cSVD dekonvolüsyonu ve mutlak akım
 * kalibrasyonu testleri.
 *
 * Neden: kesilmiş SVD, doku eğrisi AIF'e göre geciktiğinde bilinen şekilde
 * yanlıdır — CBF olduğundan **düşük**, CBV/MTT **yüksek** çıkar. Bu, inme
 * triyajında penumbra'yı core gibi gösterebilir. Düzeltme olmadan ölçülen
 * sapma (sentetik, gürültüsüz): gecikme 2 sn'de CBF 0,30 → 0,13 (%57 düşük);
 * gecikme 4–6 sn'de MTT 1,0 → 9–11 sn.
 *
 * Bu dosya üç şeyi sabitler:
 *  1. Düzeltme **saf kayma** rejiminde gecikmeyi tam kaldırır (CBF/CBV/MTT
 *     gecikmeden bağımsız hâle gelir).
 *  2. Düzeltme, dağılmanın (doku eğrisi belirgin genişse) baskın olduğu
 *     rejimde **devreye girmez** — sessizce yanlış kaydırma yapmaz.
 *  3. Mutlak akım **yalnız** ρ + Hct verildiğinde hesaplanır; yoksa null.
 *
 * Dürüst sınır: tüm doğrulama **sentetik** (bilinen gecikme/MTT ile üretilmiş)
 * eğrilerledir. Gerçek CTP verisiyle, farklı tarayıcı protokollerinde ve
 * gürültülü ölçümlerde bağımsız doğrulama **yapılmadı**; bu modül klinik karar
 * aracı değildir.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import {
  DELAY_MIN_GAIN,
  MAX_WIDTH_RATIO_FOR_DELAY,
  RHO_RANGE,
  correlationGain,
  curveWidth,
  deconvolve,
  estimateDelaySamples,
  relToAbsoluteCbf,
  shiftCurve,
} from "../src/lib/ctp";
import { ctpSummary } from "../src/lib/stroke";

let failed = 0;
const ok = (cond: boolean, msg: string) => {
  if (cond) console.log(`PASS ${msg}`);
  else { failed++; console.error(`FAIL ${msg}`); }
};

// ── Sentetik veri: aynı şekilli doku, bilinen gecikmeyle (saf kayma) ──
const dt = 1, N = 40;
const t = Array.from({ length: N }, (_, i) => i * dt);
const gauss = (mu: number, sig: number, k: number) => t.map((x) => k * Math.exp(-(((x - mu) ** 2) / (2 * sig * sig))));
const aif = { t, v: gauss(6, 2.2, 400) };
const tissueAt = (delay: number) => ({ t, v: gauss(6 + delay, 2.2, 120) });

const ref = deconvolve(tissueAt(0), aif, { truncation: 0 });

// ── 1. Gecikme kestirimi tam ──
for (const delay of [0, 2, 4, 6]) {
  const lag = estimateDelaySamples(tissueAt(delay), aif);
  ok(lag === delay, `gecikme kestirimi: ${delay} sn → ${lag} örnek`);
}

// ── 2. Düzeltme gecikme yanlılığını kaldırır ──
for (const delay of [0, 2, 4, 6]) {
  const r = deconvolve(tissueAt(delay), aif, { truncation: 0 });
  const cbfErr = Math.abs(r.cbf - ref.cbf) / ref.cbf;
  const mttErr = Math.abs(r.mttSec - ref.mttSec);
  ok(cbfErr < 0.02, `gecikme ${delay} sn: CBF gecikmesizle aynı (sapma %${(cbfErr * 100).toFixed(2)})`);
  ok(mttErr < 0.1, `gecikme ${delay} sn: MTT korunur (${r.mttSec.toFixed(2)} vs ${ref.mttSec.toFixed(2)})`);
  ok(r.delaySec === delay, `gecikme ${delay} sn: sonuçta raporlanır (${r.delaySec})`);
}

// ── 3. Düzeltme kapatılabilir ve yanlılık geri gelir (kontrast kanıtı) ──
const delayed4 = tissueAt(4);
const off = deconvolve(delayed4, aif, { truncation: 0, delayCorrection: false });
const on = deconvolve(delayed4, aif, { truncation: 0 });
ok(off.cbf < on.cbf * 0.6, `düzeltme kapalıyken CBF belirgin düşük (${off.cbf.toFixed(3)} vs ${on.cbf.toFixed(3)})`);
ok(off.delaySec === 0, "düzeltme kapalıyken raporlanan gecikme 0");

// ── 4. Dağılma rejiminde düzeltme devreye GİRMEZ ──
// Gama benzeri konvolüsyon: doku eğrisi AIF'ten belirgin geniş (MTT büyük).
const aifG = t.map((x) => (x < 5 ? 0 : (x - 4) * 50 * Math.exp(-(x - 4) / 3)));
const gTissue = (mtt: number, delay = 0) =>
  t.map((x) => {
    let s = 0; const xd = x - delay;
    for (let k = 0; k <= Math.max(-1, xd); k++) s += aifG[xd - k] * Math.exp(-k / mtt);
    return s * 0.02;
  });
const aifGA = { t, v: aifG };
const wide = { t, v: gTissue(12) };
const widthRatio = curveWidth(wide) / curveWidth(aifGA);
ok(widthRatio > MAX_WIDTH_RATIO_FOR_DELAY, `geniş eğri oranı eşiği aşar (${widthRatio.toFixed(2)} > ${MAX_WIDTH_RATIO_FOR_DELAY})`);
const wideRes = deconvolve(wide, aifGA);
ok(wideRes.delaySec === 0, "dağılma rejiminde kaydırma yapılmaz (delaySec 0)");
ok(wideRes.mttSec > 10 && wideRes.mttSec < 13, `dağılma rejiminde MTT bozulmaz (${wideRes.mttSec.toFixed(2)}, beklenen ~11,8)`);
// Aynı rejimde gecikme olsa bile MTT korunur (kaydırma yapılmadığı için).
const wideDelayed = { t, v: gTissue(12, 8) };
ok(Math.abs(deconvolve(wideDelayed, aifGA).mttSec - wideRes.mttSec) < 1, "geniş eğride gecikme MTT'yi bozmaz");

// ── 5. Korelasyon kazancı ve eşik davranışı ──
const gainReal = correlationGain(tissueAt(6), aif, 6);
const gainFake = correlationGain(tissueAt(0), aif, 0);
ok(gainReal > DELAY_MIN_GAIN, `gerçek gecikmenin kazancı eşiği aşar (${gainReal.toFixed(3)} > ${DELAY_MIN_GAIN})`);
ok(Math.abs(gainFake) < 1e-9, "kaydırma yokken kazanç 0 (kendine kıyasla)");

// ── 6. shiftCurve davranışı ──
const shifted = shiftCurve(tissueAt(4), 4);
ok(shifted.v.length === N - 4 && shifted.t.length === N - 4, "kaydırma örnek sayısını |lag| kadar azaltır");
ok(Math.abs(shifted.v[0] - tissueAt(4).v[4]) < 1e-9, "kaydırma doğru örnekten başlar");
ok(shiftCurve(tissueAt(0), 0).v.length === N, "lag 0 → değişmez kopya");

// ── 7. Mutlak akım kalibrasyonu ──
const noCal = relToAbsoluteCbf({ rcbf: 0.3, rho: 0.6 });
ok(noCal.cbfMl === null && (noCal.reason ?? "").includes("hematokrit"), "Hct yoksa mutlak CBF null (uydurulmaz)");
const badRho = relToAbsoluteCbf({ rcbf: 0.3, rho: 2, hematocrit: 0.45 });
ok(badRho.cbfMl === null && (badRho.reason ?? "").includes("rho"), `ρ ${RHO_RANGE.join("–")} dışı reddedilir`);
const badHct = relToAbsoluteCbf({ rcbf: 0.3, rho: 0.6, hematocrit: 0.05 });
ok(badHct.cbfMl === null, "fizyolojik olmayan Hct reddedilir");
const cal = relToAbsoluteCbf({ rcbf: 0.3, rho: 0.6, hematocrit: 0.45 });
const expectedFactor = 0.6 * ((1 - 0.45) / (1 - 0.4));
ok(Math.abs((cal.factor ?? 0) - expectedFactor) < 1e-12, "çarpan = ρ · k_Hct");
ok(Math.abs((cal.cbfMl ?? 0) - 0.3 * expectedFactor) < 1e-12, "mutlak CBF = rCBF × çarpan");
ok(cal.hematocrit === 0.45, "kullanılan Hct raporlanır");
const nanCase = relToAbsoluteCbf({ rcbf: NaN, rho: 0.6, hematocrit: 0.45 });
ok(nanCase.cbfMl === null, "NaN girdi null döner");

// ── 8. ctpSummary entegrasyonu ──
const summary = ctpSummary({ tissue: tissueAt(4), aif });
ok(summary.rcbf !== null && summary.rcbv !== null, "özet dekonvolüsyon değerleri taşır");
ok(Math.abs((summary.rcbf ?? 0) - ref.cbf) / ref.cbf < 0.02, "özet rCBF gecikmeden bağımsız");
ok(summary.estimatedDelaySec === 4, "özet kestirilen gecikmeyi raporlar");
ok(summary.tmaxSec !== null && summary.tmaxSec >= 4, `Tmax gecikmeyi içerir (${summary.tmaxSec})`);
ok(summary.decisionSource === "deconvolution", "karar dekonvolüsyonla verildi");
ok(summary.cbfAbsoluteMl === null, "kalibrasyonsuz özet mutlak CBF vermez");

const calibrated = ctpSummary({ tissue: tissueAt(4), aif, calibration: { rho: 0.6, hematocrit: 0.45 } });
ok(calibrated.cbfAbsoluteMl !== null && calibrated.absoluteReason === null, "kalibrasyonla mutlak CBF hesaplanır");

// Kısa eğri: dekonvolüsyon kurulamaz → kaba yola düşer ve **bunu söyler**.
const shortSummary = ctpSummary({ tissue: { t: [0, 10, 20, 25], v: [0, 60, 70, 65] }, aif: { t: [0, 5, 10], v: [0, 100, 20] } });
ok(shortSummary.rcbf === null, "kısa eğride dekonvolüsyon yok (rcbf null)");
ok(shortSummary.decisionSource === "ratio" || shortSummary.decisionSource === "insufficient", `kısa eğride karar kaynağı dürüstçe işaretli (${shortSummary.decisionSource})`);
ok(!shortSummary.decisionSource || shortSummary.caveat.includes("kaba") || shortSummary.caveat.includes("ÜRETİLMEDİ") || shortSummary.decisionSource === "deconvolution", "kaba karar metne yansır");

// ── 9. Kaynak/belge sözleşmeleri ──
const root = path.resolve(__dirname, "..");
const ctpSrc = readFileSync(path.join(root, "src/lib/ctp.ts"), "utf8");
ok(ctpSrc.includes("DELAY_MIN_GAIN") && ctpSrc.includes("MAX_WIDTH_RATIO_FOR_DELAY"), "eşikler adlandırılmış sabit (sihirli sayı değil)");
ok(ctpSrc.includes("delayCorrection"), "düzeltme opsiyonel ve belgeli");
const strokeSrc = readFileSync(path.join(root, "src/lib/stroke.ts"), "utf8");
ok(strokeSrc.includes("deconvolve"), "stroke.ts gerçek dekonvolüsyonu çağırıyor");
ok(!strokeSrc.includes("gerçek CTP yazılımı\n * (devolüsyon/deconvolution) değildir"), "eski «dekonvolüsyon değildir» künyesi kaldırıldı");

console.log(failed === 0 ? "\na-stroke gecikme düzeltmesi: tüm assert geçti" : `\na-stroke gecikme düzeltmesi: ${failed} FAIL`);
if (failed) process.exit(1);
