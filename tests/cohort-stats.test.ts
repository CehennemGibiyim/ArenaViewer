/**
 * Kohort istatistikleri testleri — h-cohort kademesi.
 *
 * Neden ayrı test: istatistikler saf manifest satırları üzerinden hesaplanır
 * (DB gerekmez). Modalite/bölge/durum/kesit/triyaj dağılımları ve tarih
 * aralığı doğruluğu burada sınanır.
 */
import assert from "node:assert/strict";
import {
  computeCohortStats,
  cohortStatsSummary,
  type CohortStats,
} from "../src/lib/cohortStats";
import type { CohortManifestRow } from "../src/lib/cohort";

const row = (over: Partial<CohortManifestRow> = {}): CohortManifestRow => ({
  studyUid: "1.2.3." + Math.random(),
  modality: "CT",
  bodyPart: "Toraks",
  studyDate: "2026-01-10",
  sliceCount: 100,
  workStatus: "onayli",
  triageScore: 0.3,
  reportStatus: "onaylandi",
  ...over,
});

// 1) Boş kohortun istatistikleri.
const empty = computeCohortStats([], false);
assert.equal(empty.total, 0);
assert.equal(empty.byModality["CT"], undefined);
assert.equal(empty.slices.total, 0);
assert.equal(empty.triage.high, 0);
assert.equal(cohortStatsSummary(empty), "Eşleşen çalışma yok.");

// 2) Modalite, bölge, durum, rapor dağılımları.
const rows = [
  row({ modality: "CT", bodyPart: "Toraks", workStatus: "onayli", reportStatus: "onaylandi", sliceCount: 100, triageScore: 0.6, studyDate: "2026-03-01" }),
  row({ modality: "CT", bodyPart: "Toraks", workStatus: "taslak", reportStatus: "taslak", sliceCount: 50, triageScore: 0.2, studyDate: "2026-01-15" }),
  row({ modality: "MR", bodyPart: "Beyin", workStatus: "bekliyor", reportStatus: "yok", sliceCount: 200, triageScore: 0.8, studyDate: "2026-06-20" }),
  row({ modality: "MR", bodyPart: "Beyin", workStatus: "onayli", reportStatus: "onaylandi", sliceCount: 80, triageScore: 0.1, studyDate: "2026-02-10" }),
  row({ modality: "DX", bodyPart: "Döş", workStatus: "onayli", reportStatus: "onaylandi", sliceCount: 4, triageScore: 0.0, studyDate: "2026-05-05" }),
];
const s = computeCohortStats(rows, false);
assert.equal(s.total, 5);
assert.equal(s.byModality["CT"], 2);
assert.equal(s.byModality["MR"], 2);
assert.equal(s.byModality["DX"], 1);
assert.equal(s.byWorkStatus["onayli"], 3);
assert.equal(s.byWorkStatus["taslak"], 1);
assert.equal(s.byWorkStatus["bekliyor"], 1);
assert.equal(s.byReportStatus["onaylandi"], 3);
assert.equal(s.byReportStatus["taslak"], 1);
assert.equal(s.byReportStatus["yok"], 1);

// 3) Bölge dağılımı sıralı ve sınırlı (tie-break: sayı eşitse alfabetik).
assert.equal(s.byBodyPart[0].label, "Beyin");
assert.equal(s.byBodyPart[0].count, 2);
assert.equal(s.byBodyPart[1].label, "Toraks");
assert.equal(s.byBodyPart[1].count, 2);

// 4) Tarih aralığı.
assert.equal(s.dateFrom, "2026-01-15");
assert.equal(s.dateTo, "2026-06-20");

// 5) Kesit özeti.
assert.equal(s.slices.total, 100 + 50 + 200 + 80 + 4);
assert.equal(s.slices.min, 4);
assert.equal(s.slices.max, 200);
// Median: [4, 50, 80, 100, 200] → 80.
assert.equal(s.slices.median, 80);

// 6) Triyaj özeti.
assert.equal(s.triage.min, 0.0);
assert.equal(s.triage.max, 0.8);
// Ortalama: (0.6+0.2+0.8+0.1+0.0)/5 = 0.34.
assert.equal(s.triage.mean, 0.34);
// Yüksek (≥0.5): 0.6 ve 0.8 → 2.
assert.equal(s.triage.high, 2);

// 7) kırpma bayrağı.
const truncated = computeCohortStats(rows, true);
assert.equal(truncated.truncated, true);
assert.equal(truncated.total, 5);

// 8) Tek satır özeti.
const one = computeCohortStats([row({ sliceCount: 10, triageScore: 0.5 })], false);
assert.equal(one.slices.median, 10);
assert.equal(one.triage.high, 1);

// 9) Özet metin içerdiği sayıyı bildirir.
const summaryText = cohortStatsSummary(s);
assert.match(summaryText, /5 çalışma/);
assert.match(summaryText, /toplam 434 kesit/);
assert.match(summaryText, /triyaj ort 0.34/);

// 10) Bölge sıralaması tie-break: aynı sayıda alfabetik.
const tieRows = [
  row({ bodyPart: "Zeytin", modality: "CT" }),
  row({ bodyPart: "Anber", modality: "CT" }),
];
const tieStats = computeCohortStats(tieRows, false);
assert.equal(tieStats.byBodyPart[0].label, "Anber");
assert.equal(tieStats.byBodyPart[1].label, "Zeytin");

// 11) Boş rapor durumu "—" ile gruplanır.
const noReport = computeCohortStats([row({ reportStatus: "" })], false);
assert.equal(noReport.byReportStatus["—"], 1);

console.log("cohort-stats tests: OK");
