/**
 * DRL sürüm geçmişi — saf kurallar.
 *
 * Kanıtlanan: değişiklik türü/sayımı, **o tarihte geçerli sürüm** seçimi
 * (en yeni ≤ tarih, boş/bozuk tarih → null), satır doğrulama (bozuk entries
 * veya tarih satırı düşürür, sessizce «geçerli» saymaz) ve değişiklik
 * dizisinin filtrelenmesi.
 */
import assert from "node:assert/strict";
import {
  drlChangeCounts, drlChangeKind, drlChanges, drlVersionAt, parseDrlHistoryRow, type DrlHistoryRow,
} from "../src/lib/doseDrl";

let n = 0;
const ok = (c: boolean, m: string) => { assert.ok(c, m); n++; };

// ── 1) Değişiklik türleri ──
ok(drlChangeKind({ region: "chest", field: "dlp", to: 1000 }) === "eklendi", "önce yok → eklendi");
ok(drlChangeKind({ region: "chest", field: "dlp", from: 1000 }) === "kaldirildi", "sonra yok → kaldırıldı");
ok(drlChangeKind({ region: "chest", field: "dlp", from: 900, to: 1000 }) === "degisti", "iki değer → değişti");
const counts = drlChangeCounts([
  { region: "chest", field: "dlp", to: 1000 },
  { region: "head", field: "dlp", from: 1200, to: 1100 },
  { region: "neck", field: "ctdiVol", from: 20 },
]);
ok(counts.eklendi === 1 && counts.degisti === 1 && counts.kaldirildi === 1, "sayım türlere göre");

// ── 2) Sürüm seçimi ──
const row = (id: number, savedAt: string, dlp: number): DrlHistoryRow => ({
  id, scope: "kurum", entries: [{ region: "chest", dlp }], changes: [], changeCount: 0,
  savedByName: "dr", savedAt,
});
const history: DrlHistoryRow[] = [
  row(3, "2026-03-01T10:00:00.000Z", 1000),
  row(2, "2026-02-01T10:00:00.000Z", 1200),
  row(1, "2026-01-01T10:00:00.000Z", 1500),
];
const at = (iso: string) => drlVersionAt(history, iso)?.entries[0].dlp;
ok(at("2026-03-15T00:00:00.000Z") === 1000, "en yeni sürüm geçerli");
ok(at("2026-02-10T00:00:00.000Z") === 1200, "ara tarihte o sürüm");
ok(at("2026-01-20T00:00:00.000Z") === 1500, "ilk sürüm");
ok(at("2026-03-01T10:00:00.000Z") === 1000, "tam kayıt anı dahil");
ok(drlVersionAt(history, "2025-12-31T00:00:00.000Z") === null, "ilk kayıttan önce sürüm yok");
ok(drlVersionAt([], "2026-03-01T00:00:00.000Z") === null, "geçmiş yoksa null");
ok(drlVersionAt(history, "bozuk") === null, "geçersiz tarih null");
ok(drlVersionAt(history.slice(0, 0).concat(row(1, "bozuk-tarih", 900)), "2026-05-01T00:00:00.000Z") === null, "bozuk tarihli satır seçilmez");

// ── 3) Satır doğrulama ──
const good = parseDrlHistoryRow({
  id: 7, scope: "kurum", entries: [{ region: "chest", dlp: 1000 }],
  changes: [{ region: "chest", field: "dlp", from: 900, to: 1000 }, { bozuk: true }],
  changeCount: 1, savedByName: "dr.ayse", savedAt: "2026-03-01T10:00:00.000Z",
});
ok(!!good && good.entries[0].dlp === 1000, "geçerli satır çözülür");
ok(!!good && good.changes.length === 1, "bozuk değişiklik öğesi ayıklanır");
ok(parseDrlHistoryRow({
  id: 8, scope: "kurum", entries: [{ region: "kalp", dlp: 1 }], changes: [], changeCount: 0,
  savedByName: "x", savedAt: "2026-03-01T10:00:00.000Z",
}) === null, "bilinmeyen bölge satırı düşürülür");
ok(parseDrlHistoryRow({
  id: 9, scope: "kurum", entries: [{ region: "chest", dlp: 1000 }], changes: [], changeCount: 0,
  savedByName: "x", savedAt: "yok",
}) === null, "tarihi okunamayan satır düşürülür");
ok(parseDrlHistoryRow({
  id: 10, scope: "genel", entries: [{ region: "chest", dlp: 1000 }], changes: [], changeCount: "-2",
  savedByName: "x".repeat(200), savedAt: "2026-03-01T10:00:00.000Z",
})?.scope === "genel", "genel kapsam korunur");

// ── 4) drlChanges sürüm farkı ──
const diff = drlChanges({ entries: [{ region: "chest", dlp: 1000 }] }, [{ region: "chest", dlp: 900 }, { region: "head", dlp: 1200 }]);
ok(diff.some((c) => c.region === "head" && c.to === 1200 && c.from === undefined), "yeni bölge eklendi olarak");
ok(diff.some((c) => c.region === "chest" && c.from === 1000 && c.to === 900), "değer değişikliği");
const removed = drlChanges({ entries: [{ region: "neck", ctdiVol: 20 }] }, []);
ok(removed.length === 1 && drlChangeKind(removed[0]) === "kaldirildi", "çıkarılan bölge kaldırıldı olarak");

console.log(`DRL geçmişi kuralları geçti (${n} madde).`);
