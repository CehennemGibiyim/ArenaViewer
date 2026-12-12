/**
 * t-validation — sürüm bazlı eşik izleme (saf çekirdek) testi.
 *
 * Kilitlenen davranış:
 *  1. **Eşik yoksa hüküm yok** (`esik-yok`) — uydurma eşikle "geçti" denmez.
 *  2. **Eksik metrik 0 sayılmaz** (`hesaplanamadi`).
 *  3. **Küçük örneklem** (`n<30`) eşik altında olsa bile `belirsiz`; gürültüyle alarm yok.
 *  4. **Yön doğru:** AUC yükselince iyi, ECE düşünce iyi; regresyon işareti ters dönmez.
 *  5. Önceki sürüme göre kötüleşme yalnız anlamlı farkta (REGRESSION_EPS) uyarı üretir.
 *  6. Sürüm tablosu en yeni değerlendirmeye göre sıralanır; her sürüm kendi eşiğiyle.
 */
import {
  METRIC_META, MIN_N_FOR_THRESHOLD, REGRESSION_EPS, assessMetric, assessModel,
  assessVersion, marginOf, parseThresholds, type EvalRecord,
} from "../src/lib/modelThresholds";

let failed = 0;
const ok = (cond: boolean, msg: string) => {
  if (cond) console.log(`PASS ${msg}`);
  else { failed++; console.error(`FAIL ${msg}`); }
};

const rec = (version: string, at: string, metrics: EvalRecord["metrics"], n = 100): EvalRecord =>
  ({ modelName: "cxr", modelVersion: version, at, n, metrics, by: "test" });

// ── 1. Metrik yönleri ──
ok(METRIC_META.auc.direction === "yuksek-iyi", "AUC yüksek iyi");
ok(METRIC_META.ece.direction === "dusuk-iyi", "ECE düşük iyi");
ok(marginOf("auc", 0.9, 0.85) > 0, "AUC eşik üstü → pozitif marj");
ok(marginOf("ece", 0.02, 0.05) > 0, "ECE eşik altı → pozitif marj (yön ters)");
ok(marginOf("brier", 0.09, 0.05) < 0, "Brier eşik üstü → negatif marj");

// ── 2. Tek metrik durumları ──
ok(assessMetric("auc", 0.91, 0.85, 100).status === "gecerli", "eşik üstü → gecerli");
ok(assessMetric("auc", 0.80, 0.85, 100).status === "altinda", "eşik altı → altinda");
ok(assessMetric("auc", 0.91, null, 100).status === "esik-yok", "eşik tanımsız → esik-yok (hüküm yok)");
ok(assessMetric("auc", null, 0.85, 100).status === "hesaplanamadi", "metrik yok → hesaplanamadi (0 sayılmaz)");
ok(assessMetric("auc", undefined, 0.85, 100).status === "hesaplanamadi", "undefined metrik → hesaplanamadi");
ok(assessMetric("auc", 0.80, 0.85, MIN_N_FOR_THRESHOLD - 1).status === "belirsiz", "küçük örneklem → belirsiz");
ok(assessMetric("auc", 0.80, 0.85, MIN_N_FOR_THRESHOLD).status === "altinda", "n=30'da hüküm verilir");
ok(assessMetric("auc", Number.NaN, 0.85, 100).status === "hesaplanamadi", "NaN metrik hesaplanamadı sayılır");

// ── 3. Sürüm değerlendirmesi ──
const hist = [
  rec("1.0", "2026-01-01T00:00:00Z", { auc: 0.88, sensitivity: 80, specificity: 82, ece: 0.04, brier: 0.10 }),
  rec("1.0", "2026-03-01T00:00:00Z", { auc: 0.86, sensitivity: 78, specificity: 80, ece: 0.05, brier: 0.11 }),
];
const v10 = assessVersion(hist, { auc: 0.85, ece: 0.06 });
ok(v10.modelVersion === "1.0", "sürüm adı taşınır");
ok(v10.latestAt === "2026-03-01T00:00:00Z" && v10.n === 100, "en YENİ kayıt seçilir (eski kayıt değil)");
ok(v10.overall === "gecerli", "tüm eşikler sağlanınca gecerli");
ok(v10.metrics.filter((m) => m.threshold !== null).every((m) => m.status === "gecerli"), "eşiği tanımlı metrikler eşiğinde");
ok(v10.metrics.filter((m) => m.threshold === null).every((m) => m.status === "esik-yok"), "eşiksiz metrikler hüküm almaz");
ok(v10.warnings.length === 0, "sağlıklı sürümde uyarı yok");

// Eşik delinmesi
const broken = assessVersion([rec("1.1", "2026-04-01T00:00:00Z", { auc: 0.79, ece: 0.09 })], { auc: 0.85, ece: 0.06 });
ok(broken.overall === "altinda", "eşik altı → overall altinda");
ok(broken.warnings.some((w) => w.includes("eşiğin altında")), "uyarı eşik altını adıyla söyler");
ok(broken.warnings.some((w) => w.includes("ROC-AUC")), "uyarı metrik adını taşır");

// Eşik tanımsız
const noT = assessVersion([rec("2.0", "2026-05-01T00:00:00Z", { auc: 0.9 })], null);
ok(noT.overall === "esik-yok", "eşik yoksa overall esik-yok (geçti denmez)");
ok(noT.note.includes("Kurum eşiği"), "not eşik tanımsızlığını açıkça yazar");

// Küçük örneklem eşik altında olsa bile hüküm yok
const small = assessVersion([rec("3.0", "2026-06-01T00:00:00Z", { auc: 0.60 }, 12)], { auc: 0.85 });
ok(small.overall === "belirsiz", "küçük örneklem → belirsiz (altinda değil)");
ok(small.warnings.some((w) => w.includes("Örneklem küçük")), "küçük örneklem uyarısı yazılır");
ok(!small.warnings.some((w) => w.includes("eşiğin altında")), "küçük örneklemde 'eşik altı' alarmı ÇALINMAZ");

// ── 4. Sürümler arası regresyon ──
const prev = [rec("1.0", "2026-01-01T00:00:00Z", { auc: 0.90, ece: 0.03 })];
const cur = assessVersion([rec("2.0", "2026-07-01T00:00:00Z", { auc: 0.84, ece: 0.08 })], { auc: 0.85 }, prev);
ok(cur.previous?.version === "1.0", "önceki sürüm bağı taşınır");
ok(cur.previous?.deltas.auc !== undefined && cur.previous.deltas.auc < 0, "AUC düşüşü negatif delta");
ok(cur.previous?.deltas.ece !== undefined && cur.previous.deltas.ece > 0, "ECE artışı pozitif delta (kötüleşme)");
ok(cur.warnings.some((w) => w.includes("kötüleşme")), "regresyon uyarısı yazılır");

// Anlamsız küçük fark uyarı üretmez (gürültü)
const tiny = assessVersion(
  [rec("2.1", "2026-08-01T00:00:00Z", { auc: 0.90 - REGRESSION_EPS.auc / 2 })],
  null,
  [rec("1.9", "2026-02-01T00:00:00Z", { auc: 0.90 })],
);
ok(!tiny.warnings.some((w) => w.includes("kötüleşme")), "eşik altındaki küçük fark uyarı üretmez");

// İyileşme uyarı üretmez
const better = assessVersion(
  [rec("2.2", "2026-09-01T00:00:00Z", { auc: 0.95 })],
  null,
  [rec("2.1", "2026-03-01T00:00:00Z", { auc: 0.86 })],
);
ok(!better.warnings.some((w) => w.includes("kötüleşme")), "iyileşme kötüleşme sayılmaz");
ok(better.previous?.deltas.auc !== undefined && better.previous.deltas.auc > 0, "iyileşme pozitif delta");

// Aynı sürüm kendisiyle karşılaştırılmaz
const selfCmp = assessVersion(
  [rec("5.0", "2026-10-01T00:00:00Z", { auc: 0.8 }), rec("5.0", "2026-10-02T00:00:00Z", { auc: 0.88 })],
  null,
  [rec("5.0", "2026-09-01T00:00:00Z", { auc: 0.95 })],
);
ok(selfCmp.previous === null, "aynı sürüm 'önceki sürüm' sayılmaz");

// ── 5. Model tablosu ──
const table = assessModel(
  [
    rec("1.0", "2026-01-01T00:00:00Z", { auc: 0.88 }, 200),
    rec("2.0", "2026-06-01T00:00:00Z", { auc: 0.82 }, 200),
    rec("3.0", "2026-03-01T00:00:00Z", { auc: 0.90 }, 200),
  ],
  { "1.0": { auc: 0.85 }, "2.0": { auc: 0.85 } },
);
ok(table.length === 3, "her sürüm bir satır");
ok(table[0].modelVersion === "2.0", "en yeni değerlendirme başta");
ok(table.find((r) => r.modelVersion === "1.0")?.overall === "gecerli", "sürüm 1.0 kendi eşiğiyle değerlendirilir");
ok(table.find((r) => r.modelVersion === "2.0")?.overall === "altinda", "sürüm 2.0 eşik altı");
ok(table.find((r) => r.modelVersion === "3.0")?.overall === "esik-yok", "eşiksiz sürüm esik-yok");
ok(assessModel([], {}).length === 0, "kayıt yoksa boş tablo");

// ── 6. Eşik doğrulama (uç gövdesi) ──
ok(parseThresholds(null).ok === true, "null eşik kabul (boş)");
ok(parseThresholds({ auc: 0.85 }).ok === true, "geçerli eşik kabul");
const bad1 = parseThresholds({ auc: "0.85" });
ok(bad1.ok === false && bad1.error.includes("sayı"), "string eşik reddedilir");
const bad2 = parseThresholds({ yanlis: 1 });
ok(bad2.ok === false && bad2.error.includes("Bilinmeyen metrik"), "bilinmeyen metrik reddedilir");
const bad3 = parseThresholds({ auc: 1.5 });
ok(bad3.ok === false && bad3.error.includes("aralığında"), "1 üstü AUC reddedilir");
ok(parseThresholds({ sensitivity: 90 }).ok === true, "yüzde duyarlılık kabul (0–100)");
const bad4 = parseThresholds({ ece: -0.1 });
ok(bad4.ok === false, "negatif eşik reddedilir");
const bad5 = parseThresholds([1, 2]);
ok(bad5.ok === false && bad5.error.includes("nesne"), "dizi eşik reddedilir");

console.log(failed === 0 ? "\nmodelThresholds: tüm assert geçti" : `\nmodelThresholds: ${failed} FAIL`);
if (failed) process.exit(1);
