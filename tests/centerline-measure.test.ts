/**
 * Kavisli merkez hattı ölçüm kaydı + rapora aktarım bloğu (v-mpr kalanı).
 *
 * Sözleşme: kayıtlar çalışma bazında tarih sırasıyla okunur; bozuk kayıt
 * düşürülür (uydurma yok); rapor bloğu idempotenttir (aynı blok ikinci kez
 * eklenmez); hasta kimliği bloğa girmez.
 */
import assert from "node:assert/strict";
import {
  appendCenterlineMeasurements, centerlineMeasurementsBlock, parseCenterlineEntries,
  parseCenterlineEntry, CENTERLINE_HEADER, type CenterlineEntry,
} from "../src/lib/centerlineMeasure";

let failed = 0;
function check(name: string, fn: () => void) {
  try { fn(); console.log(`PASS ${name}`); }
  catch (e) { failed++; console.error(`FAIL ${name}: ${(e as Error).message}`); }
}

const entry = (o: Partial<CenterlineEntry> = {}): CenterlineEntry => ({
  id: "cl-1", seriesId: "ser-1", seriesLabel: "BT Toraks 5 mm",
  at: "2026-12-30T10:00:00.000Z", pointCount: 7, arcMm: 123.456, chordMm: 110.04,
  ...o,
});

// ── kayıt doğrulama ──
check("geçerli kayıt aynen geçer", () => {
  assert.deepEqual(parseCenterlineEntry(entry()), entry());
});
check("bozuk kayıtlar düşürülür", () => {
  assert.equal(parseCenterlineEntry({ ...entry(), arcMm: Number.NaN }), null);
  assert.equal(parseCenterlineEntry({ ...entry(), arcMm: -5 }), null);
  assert.equal(parseCenterlineEntry({ ...entry(), chordMm: "110" }), null);
  assert.equal(parseCenterlineEntry({ ...entry(), pointCount: 1 }), null);
  assert.equal(parseCenterlineEntry({ ...entry(), at: "tarih-değil" }), null);
  assert.equal(parseCenterlineEntry({ ...entry(), id: "" }), null);
  assert.equal(parseCenterlineEntry("çöp"), null);
  assert.equal(parseCenterlineEntry(null), null);
});

// ── çalışma bazlı okuma ──
check("kayıtlar çalışma bazında, tarih sırasıyla", () => {
  const raw = {
    "1.2.3": [entry({ id: "b", at: "2026-12-30T11:00:00.000Z" }), entry({ id: "a" }), { bozuk: true }],
    "9.9.9": [entry({ id: "x" })],
  };
  const got = parseCenterlineEntries(raw, "1.2.3");
  assert.deepEqual(got.map((e) => e.id), ["a", "b"]);
  assert.deepEqual(parseCenterlineEntries(raw, "yok"), []);
  assert.deepEqual(parseCenterlineEntries("çöp", "1.2.3"), []);
  assert.deepEqual(parseCenterlineEntries(null, "1.2.3"), []);
});

// ── rapor bloğu ──
check("blok başlık + satırlar; hasta kimliği yok", () => {
  const block = centerlineMeasurementsBlock([entry(), entry({ id: "cl-2", at: "2026-12-31T10:00:00.000Z", arcMm: 50, chordMm: 50 })]);
  assert.ok(block.startsWith(`${CENTERLINE_HEADER}:\n`));
  assert.ok(block.includes("- BT Toraks 5 mm: yay 123.5 mm · kiriş 110.0 mm · 7 nokta · 2026-12-30"));
  assert.ok(block.includes("2026-12-31"));
  for (const forbidden of ["patientName", "patientId", "accession"]) {
    assert.ok(!block.includes(forbidden), forbidden);
  }
});
check("boş liste boş blok", () => {
  assert.equal(centerlineMeasurementsBlock([]), "");
});

// ── idempotent ekleme ──
check("aynı blok ikinci kez eklenmez", () => {
  const block = centerlineMeasurementsBlock([entry()]);
  const once = appendCenterlineMeasurements("Kesit 1 · Uzunluk: 10.0 mm", block);
  assert.equal(once.added, true);
  assert.ok(once.text.includes(CENTERLINE_HEADER));
  const twice = appendCenterlineMeasurements(once.text, block);
  assert.equal(twice.added, false);
  assert.equal(twice.text, once.text);
});
check("boş blok metni değiştirmez; boş metne blok tek başına girer", () => {
  assert.deepEqual(appendCenterlineMeasurements("abc", ""), { text: "abc", added: false });
  const block = centerlineMeasurementsBlock([entry()]);
  assert.equal(appendCenterlineMeasurements("", block).text, block);
});

if (failed > 0) {
  console.error(`\nFAIL centerline-measure: ${failed} kontrol başarısız`);
  process.exit(1);
}
console.log("\nPASS centerline-measure: tüm kontroller geçti");
