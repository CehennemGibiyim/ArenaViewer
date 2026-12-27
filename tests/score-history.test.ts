/**
 * Yapılandırılmış skorlama kayıt öğesi politikası testleri — r-structured-score.
 *
 * Neden ayrı test: her skor satırının rapora eklenmesi bir kayıt öğesi olarak
 * saklanır (sistem, kategori, metin, ekleyen, zaman, rapor durumu). Rapor
 * onaylıysa kayıt `eklendi-ek`, taslaksa `taslak` olarak işaretlenir. Politika
 * saf modülde test edilir (DB gerekmez).
 */
import assert from "node:assert/strict";
import {
  evaluateScoreEntry,
  hasMeaningfulScoreText,
  summarizeScoreHistory,
  SCORE_TEXT_MAX_CHARS,
  SCORE_TEXT_MIN_CHARS,
  type ScoreEntry,
} from "../src/lib/scoreHistory";

// 1) Mutlu yol: geçerli metin + sistem + kategori + ekleyen ile kabul edilir.
const iyi = evaluateScoreEntry({
  text: "  [BI-RADS 3] Muhtemelen benign — 6 ay izlem.  ",
  system: "biRads",
  category: "BI-RADS 3",
  author: "Dr. A. Yılmaz",
  reportStatus: "taslak",
});
assert.equal(iyi.ok, true);
assert.equal(iyi.text, "[BI-RADS 3] Muhtemelen benign — 6 ay izlem.");
assert.equal(iyi.reason, null);
assert.equal(iyi.status, "taslak");

// 2) Onaylı rapora eklenen satır `eklendi-ek` olarak işaretlenir.
const onayli = evaluateScoreEntry({
  text: "[ASPECTS 7] Akut iskemik değişiklik — core-penumbra đánh giásı.",
  system: "aspects",
  category: "ASPECTS 7",
  author: "Dr. B. Demir",
  reportStatus: "onaylandi",
});
assert.equal(onayli.ok, true);
assert.equal(onayli.status, "eklendi-ek");

// 3) Sistem/kategori/ekleyen eksikliği reddedilir.
const eksik = evaluateScoreEntry({
  text: "[BI-RADS 3] Benign.",
  system: "",
  category: "BI-RADS 3",
  author: "",
  reportStatus: "taslak",
});
assert.equal(eksik.ok, false);
assert.equal(eksik.reason, "bilgi-eksik");

// 4) Çok kısa metin reddedilir.
const kisa = evaluateScoreEntry({
  text: "ab",
  system: "biRads",
  category: "BI-RADS 3",
  author: "Dr. X",
  reportStatus: "taslak",
});
assert.equal(kisa.ok, false);
assert.equal(kisa.reason, "cok-kisa");

// 5) Çok uzun metin reddedilir.
const uzun = evaluateScoreEntry({
  text: "a".repeat(SCORE_TEXT_MAX_CHARS + 1),
  system: "biRads",
  category: "BI-RADS 3",
  author: "Dr. X",
  reportStatus: "taslak",
});
assert.equal(uzun.ok, false);
assert.equal(uzun.reason, "cok-uzun");

// 6) Anlamsız metin (sadece noktalama/boşluk) reddedilir.
const anlamsiz = evaluateScoreEntry({
  text: "  . . .  ",
  system: "biRads",
  category: "BI-RADS 3",
  author: "Dr. X",
  reportStatus: "taslak",
});
assert.equal(anlamsiz.ok, false);
assert.equal(anlamsiz.reason, "anlamsiz");
assert.equal(hasMeaningfulScoreText("... ,,  "), false);
assert.equal(hasMeaningfulScoreText("BI-RADS 3"), true);

// 7) Geçiş sınırı: tam min karakter kabul edilir.
const tamMin = "a".repeat(SCORE_TEXT_MIN_CHARS);
const minDecision = evaluateScoreEntry({
  text: tamMin, system: "cxr", category: "Teknik kalite 1", author: "Dr. Z", reportStatus: "taslak",
});
assert.equal(minDecision.ok, true);

// 8) Geçiş sınırı: tam max karakter kabul edilir.
const tamMax = "b".repeat(SCORE_TEXT_MAX_CHARS);
const maxDecision = evaluateScoreEntry({
  text: tamMax, system: "agatston", category: "Agatston 15", author: "Dr. Z", reportStatus: "onaylandi",
});
assert.equal(maxDecision.ok, true);
assert.equal(maxDecision.status, "eklendi-ek");

// 9) Özet: toplam, taslak, eklendi, eklendi-ek sayısı ve not.
const entries: ScoreEntry[] = [
  { id: 1, reportId: 10, system: "biRads", category: "BI-RADS 3", text: "satır 1", author: "Dr. A", createdByName: "Dr. A", createdAt: "2026-01-01T00:00:00Z", reportStatus: "taslak", status: "taslak" },
  { id: 2, reportId: 10, system: "aspects", category: "ASPECTS 7", text: "satır 2", author: "Dr. B", createdByName: "Dr. B", createdAt: "2026-01-02T00:00:00Z", reportStatus: "onaylandi", status: "eklendi-ek" },
  { id: 3, reportId: 10, system: "cxr", category: "Teknik kalite 2", text: "satır 3", author: "Dr. C", createdByName: "Dr. C", createdAt: "2026-01-03T00:00:00Z", reportStatus: "onaylandi", status: "eklendi-ek" },
];
const summary = summarizeScoreHistory(entries);
assert.equal(summary.total, 3);
assert.equal(summary.draft, 1);
assert.equal(summary.appliedViaAddendum, 2);
assert.equal(summary.applied, 2);
assert.equal(summary.latestAt, "2026-01-03T00:00:00Z");
assert.match(summary.note, /ek olarak eklendi/);

// 10) Boş özet.
const empty = summarizeScoreHistory([]);
assert.equal(empty.total, 0);
assert.equal(empty.note, "Skor kayıt öğesi yok.");
assert.equal(empty.latestAt, null);

console.log("score-history tests: OK");
