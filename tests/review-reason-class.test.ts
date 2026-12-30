/**
 * Gerekçe sınıflandırması (r-review kalanı) — sözleşme testleri.
 *
 * Sözleşme: kural tabanlı öneri hekim seçiminden ayırt edilir; kayıtlı seçim
 * varsa özetlerde o kullanılır, yoksa öneri hesaplanır; geçersiz/gerekçesiz
 * seçimler kayda girmez. Taksonominin tek kaynağı `findingReview`dur;
 * `disagreementAlert` yeniden dışa aktarır.
 */
import assert from "node:assert/strict";
import {
  classifyReason, isReasonClass, sanitizeReviewReasonClasses, reviewReasonLines,
  REASON_CLASS_LABEL,
} from "../src/lib/findingReview";
import { classifyReason as classifyViaAlert } from "../src/lib/disagreementAlert";
import { reasonDigest, type DisagreementSource } from "../src/lib/aiDisagreement";
import { summarizeReasonClasses } from "../src/lib/disagreementAlert";
import { rowsToFeedback } from "../src/app/api/ai/feedback/route";
import type { Finding } from "../src/lib/types";

let failed = 0;
function check(name: string, fn: () => void) {
  try { fn(); console.log(`PASS ${name}`); }
  catch (e) { failed++; console.error(`FAIL ${name}: ${(e as Error).message}`); }
}

// ── sınıflandırıcı ──
check("artefakt önerisi", () => assert.equal(classifyReason("İncelemede hareket artefaktı baskın"), "artefakt"));
check("kalibrasyon önerisi", () => assert.equal(classifyReason("HU değeri pencereyle uyumsuz"), "kalibrasyon"));
check("yanlış pozitif önerisi", () => assert.equal(classifyReason("Bu bulgu normal anatomiye ait, yanlış pozitif"), "yanlis-pozitif"));
check("varyant önerisi", () => assert.equal(classifyReason("Aksesuar lob varyasyonu"), "anatomi-varyant"));
check("teknik önerisi", () => assert.equal(classifyReason("Kontrast enjeksiyonu yetersiz, kesit kalınlığı uygun değil"), "teknik"));
check("eşleşme yoksa diger", () => assert.equal(classifyReason("Klinik tabloyla birlikte değerlendirilmeli"), "diger"));
check("boş metin diger", () => assert.equal(classifyReason("  "), "diger"));
check("etiketler her sınıf için var", () => {
  for (const c of ["artefakt", "kalibrasyon", "yanlis-pozitif", "anatomi-varyant", "teknik", "diger"] as const) {
    assert.ok(REASON_CLASS_LABEL[c].length > 0, c);
  }
});
check("yeniden dışa aktarım aynı sınıflandırıcıyı verir", () => {
  assert.equal(classifyViaAlert("hareket artefaktı"), classifyReason("hareket artefaktı"));
});
check("isReasonClass koruması", () => {
  assert.ok(isReasonClass("teknik"));
  assert.ok(!isReasonClass("bilinmeyen"));
  assert.ok(!isReasonClass(undefined));
  assert.ok(!isReasonClass(42));
});

// ── sanitizeReviewReasonClasses ──
const approvals = { a: "reddedildi" as const, b: "duzenlendi" as const, c: "onaylandi" as const, d: "reddedildi" as const };
const reasons = { a: "hareket artefaktı", b: "HU kayması", c: "metin", d: "" };
check("geçerli seçimler kalır, geçersizler düşer", () => {
  const out = sanitizeReviewReasonClasses(
    { a: "teknik", b: "kalibrasyon", c: "artefakt", d: "teknik", e: "teknik", f: "uydurma" },
    approvals, reasons,
  );
  // a: hekim teknik seçti (öneri artefakt olurdu) · b: kalibrasyon · c: onaylı → yok
  // d: gerekçe boş → yok · e: bulgu yok → yok · f: geçersiz değer → yok
  assert.deepEqual(out, { a: "teknik", b: "kalibrasyon" });
});
check("seçim haritası boşsa boş döner", () => {
  assert.deepEqual(sanitizeReviewReasonClasses(undefined, approvals, reasons), {});
  assert.deepEqual(sanitizeReviewReasonClasses(null, approvals, reasons), {});
});

// ── reviewReasonLines: kaynak ayrımı ──
const findings = [{ id: "a", label: "Nodül" }, { id: "b", label: "Lekе" }] as unknown as Finding[];
check("kayıtlı sınıf 'hekim' kaynaklıdır, yoksa öneri", () => {
  const lines = reviewReasonLines(findings, approvals, reasons, { a: "teknik" });
  assert.equal(lines.length, 2);
  assert.equal(lines[0].cls, "teknik");
  assert.equal(lines[0].clsSource, "hekim");
  assert.equal(lines[0].clsLabel, REASON_CLASS_LABEL.teknik);
  assert.equal(lines[1].cls, "kalibrasyon"); // "HU kayması" → öneri
  assert.equal(lines[1].clsSource, "oneri");
});

// ── reasonDigest: kayıtlı seçim sınıflandırıcıyı ezer ──
const src: DisagreementSource = {
  findings: findings.map((f) => ({ ...f, category: "BT", source: "ai" })) as unknown as Finding[],
  approvals, reasons, reasonClasses: { a: "yanlis-pozitif" }, engine: "motor",
};
check("özet kayıtlı sınıfı taşır; seçimsizde öneri", () => {
  const digest = reasonDigest([src], 20);
  assert.equal(digest.length, 2);
  assert.equal(digest[0].cls, "yanlis-pozitif");
  assert.equal(digest[0].clsSource, "hekim");
  assert.equal(digest[1].cls, "kalibrasyon");
  assert.equal(digest[1].clsSource, "oneri");
});
check("bozuk kayıtlı değer öneriye düşer (uydurma sınıf kullanılmaz)", () => {
  const bad = { ...src, reasonClasses: { a: "yok-boyle" } as never };
  const digest = reasonDigest([bad], 20);
  assert.equal(digest[0].cls, "artefakt"); // "hareket artefaktı" önerisi
  assert.equal(digest[0].clsSource, "oneri");
});

// ── summarizeReasonClasses: entry.cls önceliklidir ──
check("sayım kayıtlı sınıfı kullanır", () => {
  const digest = reasonDigest([src], 20);
  const sum = summarizeReasonClasses(digest, 6);
  const byCls = Object.fromEntries(sum.map((d) => [d.cls, d.count]));
  assert.equal(byCls["yanlis-pozitif"], 1);
  assert.equal(byCls.kalibrasyon, 1);
  assert.equal(byCls.artefakt, undefined);
});

// ── geri besleme dışa aktarımı (rowsToFeedback) ──
check("rowsToFeedback sınıf + kaynağı yazar", () => {
  const rows = rowsToFeedback([{
    id: 1,
    findings: [
      { id: "a", label: "Nodül", category: "BT", source: "ai", confidenceKind: "none" },
      { id: "b", label: "Leke", category: "BT", source: "ai", confidenceKind: "none" },
      { id: "c", label: "Onaylı", category: "BT", source: "ai", confidenceKind: "none" },
    ],
    approval: { a: "reddedildi", b: "duzenlendi", c: "onaylandi" },
    reasons: { a: "hareket artefaktı", b: "HU kayması", c: "yapılmadı" },
    reasonClasses: { a: "teknik" },
    engine: "motor", studyId: 9, approvedAt: "2026-12-30T10:00:00Z",
  }]);
  const byId = Object.fromEntries(rows.findings.map((f) => [f.id, f]));
  assert.equal(byId.a.reasonClass, "teknik");
  assert.equal(byId.a.reasonClassSource, "hekim");
  assert.equal(byId.b.reasonClass, "kalibrasyon");
  assert.equal(byId.b.reasonClassSource, "oneri");
  assert.equal(byId.c.reasonClass, undefined); // onaylı bulguda sınıf yazılmaz
});

if (failed > 0) {
  console.error(`\nFAIL review-reason-class: ${failed} kontrol başarısız`);
  process.exit(1);
}
console.log("\nPASS review-reason-class: tüm kontroller geçti");
