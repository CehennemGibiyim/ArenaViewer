/**
 * Mekânsal kalibrasyon (m-calib): çizgi→ölçek çarpanı, etkin ölçek seçimi,
 * cihazda kalıcı depo (seri UID anahtarlı) ve SUV varyantlarının ROI/rapor
 * metinlerine girişi. Saf birim testleri + kaynak sözleşmeleri.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  SPATIAL_CALIBRATION_KEY,
  calibrationKeyFor,
  calibrationMmPerPx,
  effectivePxMm,
  hasCalibration,
  parseCalibrationStore,
  serializeCalibrationStore,
} from "../src/lib/spatialCalibration";
import { annotationSummary, suvVariantFactorsOf } from "../src/lib/geometry";
import type { Annotation } from "../src/lib/types";

let failed = 0;
const ok = (cond: boolean, msg: string) => {
  if (cond) console.log(`PASS ${msg}`);
  else { failed++; console.error(`FAIL ${msg}`); }
};

// ── çarpan hesabı ──
ok(calibrationMmPerPx(100, 25) === 0.25, "100 px → 25 mm = 0,25 mm/px");
ok(calibrationMmPerPx(1, 0.7) === 0.7, "tek piksel çizgi kabul edilir");
ok(calibrationMmPerPx(0, 10) === null, "sıfır uzunluk reddedilir (Infinity yok)");
ok(calibrationMmPerPx(100, 0) === null, "sıfır gerçek uzunluk reddedilir");
ok(calibrationMmPerPx(-5, 10) === null && calibrationMmPerPx(10, -1) === null, "negatif girdiler reddedilir");
ok(calibrationMmPerPx(NaN, 10) === null && calibrationMmPerPx(10, Infinity) === null, "sonlu olmayan girdiler reddedilir");

// ── etkin ölçek ──
ok(effectivePxMm(0.8, 0.25) === 0.25, "kalibrasyon ezmesi PixelSpacing'i ezer");
ok(effectivePxMm(0.8, null) === 0.8 && effectivePxMm(0.8, undefined) === 0.8, "ezme yoksa PixelSpacing");
ok(effectivePxMm(0.8, NaN) === 0.8 && effectivePxMm(0.8, -1) === 0.8, "geçersiz ezme yok sayılır");
ok(effectivePxMm(0, null) === 1 && effectivePxMm(NaN, undefined) === 1, "ikisi de yoksa 1 (piksel birimi)");

// ── anahtar: seri UID kararlıdır ──
ok(calibrationKeyFor({ seriesUid: "1.2.3.SER", id: "lazy-abc" }) === "1.2.3.SER", "seriesUid anahtar olur (yeniden açılışta aynı)");
ok(calibrationKeyFor({ seriesUid: "  ", id: "s1" }) === "s1" && calibrationKeyFor({ seriesUid: undefined, id: "s2" }) === "s2", "UID yoksa çalışma anı kimliğine düşer");

// ── kalıcı depo temizliği ──
const cleaned = parseCalibrationStore({ "1.2.S": 0.25, "1.2.T": 0, "1.2.U": -0.5, "1.2.V": NaN, "1.2.W": Infinity, "1.2.X": "0.5", "": 1, ["k".repeat(300)]: 1 });
ok(Object.keys(cleaned).length === 1 && cleaned["1.2.S"] === 0.25, "bozuk değerler/anahtarlar atılır, geçerli korunur");
ok(Object.keys(parseCalibrationStore(null)).length === 0 && Object.keys(parseCalibrationStore([1])).length === 0 && Object.keys(parseCalibrationStore("x")).length === 0, "nesne olmayan depo boş döner");
const big: Record<string, unknown> = {};
for (let i = 0; i < 1500; i++) big[`s${i}`] = 0.5;
ok(Object.keys(parseCalibrationStore(big)).length === 1000, "depo girdisi 1000 kayıtla sınırlı");
ok(parseCalibrationStore(JSON.parse(serializeCalibrationStore({ a: 0.5, b: -1 })))["a"] === 0.5 && !("b" in parseCalibrationStore(JSON.parse(serializeCalibrationStore({ a: 0.5, b: -1 })))), "serileştirme de temizler (gidiş-dönüş)");
ok(hasCalibration({ "1.2.S": 0.25 }, "1.2.S") && !hasCalibration({}, "1.2.S") && !hasCalibration({ "1.2.S": NaN }, "1.2.S"), "hasCalibration yalnız geçerli ezmeyi söyler");

// ── SUV varyantları ROI özetinde ──
const rect: Annotation = {
  id: "a1", kind: "rect", slice: 0,
  points: [{ x: 0, y: 0 }, { x: 10, y: 10 }],
  stats: { mean: 100, std: 10, min: 50, max: 400, pixelCount: 121 },
};
const bwOnly = annotationSummary(rect, 1, "HU", 0.01);
ok(bwOnly.includes("SUVort 1.00") && bwOnly.includes("SUVmaks 4.00") && !bwOnly.includes("SUVlbm"), "varyantsız özet yalnız SUVbw yazar (değişiklik yok)");
const withVars = annotationSummary(rect, 1, "HU", 0.01, { lbm: 0.02, bsa: 0.03 });
ok(withVars.includes("SUVlbm maks 8.00") && withVars.includes("SUVbsa maks 12.00"), "ROI özetine SUVlbm/SUVbsa maks eklenir");
const ell: Annotation = { ...rect, id: "a2", kind: "ellipsoid" };
ok(annotationSummary(ell, 1, "HU", 0.01, { lbm: 0.02 }).includes("SUVlbm maks 8.00"), "elipsoid özetinde de varyant yazılır");
ok(!annotationSummary(rect, 1, "HU", null, { lbm: 0.02 }).includes("SUVlbm"), "SUVbw çarpanı yoksa varyant da yazılmaz (öngörü yok)");

const vf = suvVariantFactorsOf({ variants: { lbm: { factor: 0.02, note: "" }, bsa: { factor: null, note: "" } } });
ok(vf?.lbm === 0.02 && vf.bsa === undefined, "yalnız hesaplanabilen varyant çarpanı taşınır");
ok(suvVariantFactorsOf(undefined) === undefined && suvVariantFactorsOf(null) === undefined && suvVariantFactorsOf({}) === undefined, "varyant yoksa undefined (çağıranlar aynı kalır)");

// ── kaynak sözleşmeleri ──
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (p: string) => readFileSync(path.join(root, p), "utf8");
const ws = read("src/components/Workstation.tsx");
ok(ws.includes("SPATIAL_CALIBRATION_KEY") && ws.includes("calibrationMmPerPx(") && ws.includes("effectivePxMm("), "Workstation çekirdeği kullanır");
ok(ws.includes("readPreference(SPATIAL_CALIBRATION_KEY)") && ws.includes("writePreference(SPATIAL_CALIBRATION_KEY"), "kalibrasyon cihazda kalıcı okunur/yazılır");
ok(ws.includes("resetCalibration") && ws.includes("Kalibrasyonu kaldır (PixelSpacing'e dön)"), "rozet tıklanabilir sıfırlama sunar");
ok(read("docs/MENU_KILAVUZU.md").includes("Kalibrasyonu kaldır (PixelSpacing'e dön)"), "sıfırlama ipucu kılavuzda belgeli");
ok(read("src/components/NuclearPanel.tsx").includes("SUVlbm maks") && read("src/components/NuclearPanel.tsx").includes("SUVbsa maks"), "Nükleer panel rapor satırı varyant makslarını yazar");
ok(read("src/components/Viewport.tsx").includes("suvVariantFactorsOf(series?.suv)"), "Viewport rozetleri varyantları geçirir");
ok(SPATIAL_CALIBRATION_KEY === "atik_spatial_calibrations", "depo anahtarı sabit");

if (failed) { console.error(`${failed} spatial-calibration testi başarısız`); process.exit(1); }
console.log("Tüm spatial-calibration (m-calib) testleri geçti.");
