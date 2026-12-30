/**
 * Model sahibi geri bildirim paketi (t-automation) — saf kurucu sözleşmesi.
 *
 * Sözleşme: sınıf sayımları hekim/öneri ayrımıyla tüm nüfustan gelir; örnekler
 * sınıf başına sınırlıdır; paket hasta kimliği taşımaz; boş veri dürüstçe
 * "kayıt yok" der (uydurma sayı yok).
 */
import assert from "node:assert/strict";
import {
  buildFeedbackPackage, feedbackPackageText, FEEDBACK_PACKAGE_EXAMPLES_PER_CLASS,
  FEEDBACK_PACKAGE_KIND, FEEDBACK_PACKAGE_VERSION,
} from "../src/lib/feedbackPackage";
import type { ReasonDigestEntry } from "../src/lib/aiDisagreement";
import type { ReasonClass } from "../src/lib/types";

let failed = 0;
function check(name: string, fn: () => void) {
  try { fn(); console.log(`PASS ${name}`); }
  catch (e) { failed++; console.error(`FAIL ${name}: ${(e as Error).message}`); }
}

const reason = (cls: ReasonClass, clsSource: "hekim" | "oneri", i: number): ReasonDigestEntry => ({
  engine: "motorA", category: "BT", label: `Bulgu ${i}`,
  status: i % 2 ? "reddedildi" : "duzenlendi",
  reason: `gerekçe ${i}`, cls, clsSource,
});

const base = {
  generatedAt: "2026-12-30T12:00:00.000Z",
  org: "MERKEZ",
  studies: 42,
  draftReports: 3,
  categories: [
    { engine: "motorA", category: "BT", decided: 30, approved: 18, rejected: 9, edited: 3, disagreementRate: 0.4 },
    { engine: "motorA", category: "MR", decided: 10, approved: 10, rejected: 0, edited: 0, disagreementRate: 0 },
  ],
  calibration: [{
    model: "motorA@v1", category: "BT", n: 40, ece: 0.08,
    bins: [{ binLo: 0, binHi: 0.2, n: 40, meanPred: 0.1, empirical: 0.18 }],
  }],
};

check("kimlik + toplamlar nüfustan hesaplanır", () => {
  const pkg = buildFeedbackPackage({ ...base, reasons: [reason("artefakt", "hekim", 1), reason("teknik", "oneri", 2)] });
  assert.equal(pkg.kind, FEEDBACK_PACKAGE_KIND);
  assert.equal(pkg.version, FEEDBACK_PACKAGE_VERSION);
  assert.equal(pkg.totals.decided, 40);
  assert.equal(pkg.totals.rejected, 9);
  assert.equal(pkg.totals.edited, 3);
  assert.equal(pkg.totals.disagreementRate, 0.3);
  assert.equal(pkg.totals.reasons, 2);
  assert.deepEqual(pkg.totals.reasonsBySource, { hekim: 1, oneri: 1 });
  assert.equal(pkg.scope.org, "MERKEZ");
  assert.equal(pkg.scope.studies, 42);
});

check("sınıf sayımları hekim/öneri ayrımıyla", () => {
  const pkg = buildFeedbackPackage({
    ...base,
    reasons: [
      reason("artefakt", "hekim", 1), reason("artefakt", "oneri", 2), reason("artefakt", "hekim", 3),
      reason("teknik", "oneri", 4),
    ],
  });
  const art = pkg.reasonClasses.find((r) => r.cls === "artefakt");
  assert.deepEqual({ hekim: art?.hekim, oneri: art?.oneri, total: art?.total }, { hekim: 2, oneri: 1, total: 3 });
  assert.equal(pkg.reasonClasses[0].cls, "artefakt"); // çoktan aza
});

check("örnekler sınıf başına sınırlı", () => {
  const many = Array.from({ length: 10 }, (_, i) => reason("teknik", "oneri", i));
  const pkg = buildFeedbackPackage({ ...base, reasons: many });
  assert.equal(pkg.reasonExamples.length, FEEDBACK_PACKAGE_EXAMPLES_PER_CLASS);
  assert.equal(pkg.reasonClasses[0].total, 10); // sayım tam, örnek sınırlı
});

check("sınıfsız/bozuk kayıt pakete girmez", () => {
  const pkg = buildFeedbackPackage({
    ...base,
    reasons: [{ engine: "m", category: "BT", label: "x", status: "reddedildi", reason: "y" }],
  });
  assert.equal(pkg.totals.reasons, 0);
  assert.deepEqual(pkg.reasonClasses, []);
});

check("hasta kimliği alanı yok", () => {
  const pkg = buildFeedbackPackage({ ...base, reasons: [reason("diger", "hekim", 1)] });
  const keys = JSON.stringify(pkg);
  for (const forbidden of ["patientName", "patientId", "accession", "birthDate"]) {
    assert.ok(!keys.includes(forbidden), forbidden);
  }
});

check("boş veri dürüst metin üretir", () => {
  const pkg = buildFeedbackPackage({ ...base, org: null, categories: [], reasons: [], calibration: [] });
  assert.equal(pkg.totals.disagreementRate, null);
  assert.equal(pkg.scope.org, null);
  const text = feedbackPackageText(pkg);
  assert.ok(text.includes("kayıtlı gerekçe yok"));
  assert.ok(text.includes("klinik doğruluk"));
  assert.ok(text.includes("uyuşmazlık —"));
});

check("metin özet sınıf ve kalibrasyonu taşır", () => {
  const pkg = buildFeedbackPackage({ ...base, reasons: [reason("kalibrasyon", "hekim", 1)] });
  const text = feedbackPackageText(pkg);
  assert.ok(text.includes("Kalibrasyon/HU/SUV: 1 (hekim 1 · öneri 0)"));
  assert.ok(text.includes("ECE=0.080"));
  assert.ok(text.includes("motorA · BT: 30 karar"));
});

check("kalibrasyon binleri taşınır", () => {
  const pkg = buildFeedbackPackage({ ...base, reasons: [] });
  assert.equal(pkg.calibration[0].bins[0].lo, 0);
  assert.equal(pkg.calibration[0].bins[0].empirical, 0.18);
  assert.equal(pkg.calibration[0].ece, 0.08);
});

if (failed > 0) {
  console.error(`\nFAIL feedback-package: ${failed} kontrol başarısız`);
  process.exit(1);
}
console.log("\nPASS feedback-package: tüm kontroller geçti");
