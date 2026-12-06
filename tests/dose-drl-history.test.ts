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
  canApproveDrl, canRejectDrl, canRevokeDrl, drlChangeCounts, drlChangeKind, drlChanges, drlReviewSummary, drlVersionAt,
  parseApprovalMode, parseDrlHistoryRow, parseRejectReason, type DrlHistoryRow,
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
  id, scope: "kurum", status: "onaylandi", savedById: 1, entries: [{ region: "chest", dlp }], changes: [], changeCount: 0,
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

// ── 5) Onay kuralları ──
const pending: DrlHistoryRow = { ...history[0], status: "bekliyor", savedById: 5 };
ok(canApproveDrl(9, pending).ok, "başka radyolog onaylayabilir");
const self = canApproveDrl(5, pending);
ok(!self.ok && /Kendi kaydettiğiniz/.test(self.error), "kaydeden kendi sürümünü onaylayamaz");
ok(!canApproveDrl(9, { ...pending, status: "onaylandi" }).ok, "onaylanmış sürüm yeniden onaylanmaz");
ok(!canApproveDrl(9, { ...pending, status: "reddedildi" }).ok, "reddedilmiş sürüm onaylanmaz");
ok(!canApproveDrl(0, pending).ok, "kimliksiz onay reddedilir");
ok(canApproveDrl(9, { ...pending, savedById: 0 }).ok, "kaydedeni bilinmeyen sürüm onaylanabilir");

const summary = drlReviewSummary([
  { ...history[0], id: 4, savedAt: "2026-03-05T10:00:00.000Z", status: "bekliyor" },
  { ...history[0], id: 3, savedAt: "2026-03-04T10:00:00.000Z", status: "onaylandi" },
  { ...history[0], id: 2, savedAt: "2026-03-03T10:00:00.000Z", status: "reddedildi" },
  { ...history[0], id: 1, savedAt: "2026-03-02T10:00:00.000Z", status: "bekliyor" },
]);
ok(summary.pending === 2 && summary.approved === 1 && summary.rejected === 1, "durum sayıları");
ok(summary.latest?.id === 4 && summary.latestPending, "en yeni sürüm onay bekliyor");
ok(!drlReviewSummary([{ ...history[0], status: "onaylandi" }]).latestPending, "onaylı sürümde uyarı yok");
ok(drlReviewSummary([]).latest === undefined, "boş geçmişte latest yok");

// Satır çözümlemede durum alanları
const parsedPending = parseDrlHistoryRow({
  id: 11, scope: "kurum", entries: [{ region: "chest", dlp: 1000 }], changes: [], changeCount: 0,
  savedByName: "dr", savedAt: "2026-03-01T10:00:00.000Z", status: "onaylandi", savedById: 7,
  approvedByName: "dr.b", approvedAt: "2026-03-02T10:00:00.000Z",
});
ok(parsedPending?.status === "onaylandi" && parsedPending.savedById === 7, "durum/kaydeden kimliği çözülür");
ok(parsedPending?.approvedByName === "dr.b" && !!parsedPending.approvedAt, "onaylayan bilgisi taşınır");
const parsedUnknown = parseDrlHistoryRow({
  id: 12, scope: "kurum", entries: [{ region: "chest", dlp: 1000 }], changes: [], changeCount: 0,
  savedByName: "dr", savedAt: "2026-03-01T10:00:00.000Z", status: "saçma",
});
ok(parsedUnknown?.status === "bekliyor", "bilinmeyen durum «bekliyor» sayılır (sessiz onay yok)");

// ── 6) Onay politikası ve reddetme ──
ok(parseApprovalMode("izin") === "izin" && parseApprovalMode("ZORUNLU") === "zorunlu", "politika modu ayrıştırılır");
ok(parseApprovalMode("") === null && parseApprovalMode("belki") === null && parseApprovalMode(undefined) === null, "bilinmeyen mod null (sessiz varsayılan yok)");

ok(parseRejectReason("  Yetersiz  kanıt ").ok, "gerekçe kabul");
ok((parseRejectReason("  Yetersiz  kanıt ") as { reason: string }).reason === "Yetersiz kanıt", "gerekçe sadeleşir");
ok(!parseRejectReason("").ok && !parseRejectReason("  a ").ok, "boş/kısa gerekçe reddedilir");
ok(!parseRejectReason(undefined).ok, "gerekçesiz reddedilir");
ok(!parseRejectReason("x".repeat(301)).ok, "uzun gerekçe reddedilir");
ok(parseRejectReason("x".repeat(300)).ok, "sınır uzunluk kabul");

const rejectPending: DrlHistoryRow = { ...history[0], status: "bekliyor", savedById: 5 };
ok(canRejectDrl(9, rejectPending).ok, "başka radyolog reddedebilir");
ok(!canRejectDrl(5, rejectPending).ok, "kaydeden kendi sürümünü reddedemez");
ok(!canRejectDrl(9, { ...rejectPending, status: "onaylandi" }).ok, "onaylı sürüm reddedilmez");

const withReason = parseDrlHistoryRow({
  id: 13, scope: "kurum", entries: [{ region: "chest", dlp: 1000 }], changes: [], changeCount: 0,
  savedByName: "dr", savedAt: "2026-03-01T10:00:00.000Z", status: "reddedildi", savedById: 7,
  rejectReason: "Örnek değerlerden kopyalanmış", rejectedByName: "dr.b", rejectedAt: "2026-03-02T10:00:00.000Z",
});
ok(withReason?.rejectReason === "Örnek değerlerden kopyalanmış" && withReason.rejectedByName === "dr.b", "red gerekçesi ve reddeden taşınır");

console.log(`DRL geçmişi kuralları geçti (${n} madde).`);

// ── Onay geri alma ──
ok(canRevokeDrl(7, { status: "onaylandi" }).ok, "onaylanmış sürüm geri alınabilir");
ok(!canRevokeDrl(7, { status: "bekliyor" }).ok, "bekleyen sürüm geri alınamaz");
ok(!canRevokeDrl(7, { status: "reddedildi" }).ok, "reddedilmiş sürüm geri alınamaz");
ok(!canRevokeDrl(7, { status: "geri_alindi" }).ok, "zaten geri alınmış sürüm tekrar geri alınamaz");
ok(!canRevokeDrl(0, { status: "onaylandi" }).ok, "kimlik yoksa geri alma yok");
// Geri alınmış sürüm yeniden onaylanabilir (düzeltme yolu), ama reddedilemez.
ok(canApproveDrl(7, { status: "geri_alindi", savedById: 5 }).ok, "geri alınmış sürüm yeniden onaylanabilir");
ok(!canApproveDrl(5, { status: "geri_alindi", savedById: 5 }).ok, "kaydeden yine kendi sürümünü onaylayamaz");
ok(!canRejectDrl(7, { status: "geri_alindi", savedById: 5 }).ok, "geri alınmış sürüm reddedilemez");
ok(canRejectDrl(7, { status: "bekliyor", savedById: 5 }).ok, "bekleyen sürüm reddedilebilir");
// Geri alma izi satırda taşınır
const revokedRow = parseDrlHistoryRow({
  id: 900, scope: "kurum", entries: [{ region: "chest", dlp: 900 }], changes: [], changeCount: 0,
  savedByName: "a", savedAt: "2026-05-01T10:00:00.000Z", status: "geri_alindi", savedById: 5,
  revokeReason: "yanlış sürüm onaylandı", revokedByName: "b", revokedAt: "2026-05-02T10:00:00.000Z",
});
ok(!!revokedRow && revokedRow.status === "geri_alindi", "geri alınmış durum korunur");
ok(revokedRow?.revokeReason === "yanlış sürüm onaylandı" && revokedRow?.revokedByName === "b", "geri alma gerekçesi/kim taşınır");
ok(!!revokedRow?.revokedAt, "geri alma zamanı taşınır");
ok(parseDrlHistoryRow({
  id: 901, scope: "kurum", entries: [{ region: "chest", dlp: 900 }], changes: [], changeCount: 0,
  savedByName: "a", savedAt: "2026-05-01T10:00:00.000Z", status: "bilinmeyen",
})?.status === "bekliyor", "bilinmeyen durum «bekliyor»a düşer (sessiz onay yok)");
// Özet: geri alınanlar bekleyen sayılmaz
const ozetRows = (["onaylandi", "geri_alindi", "reddedildi", "bekliyor"] as const).map((status, i) => ({
  ...row(910 + i, `2026-05-0${i + 1}T10:00:00.000Z`, 900),
  status,
}));
const ozet = drlReviewSummary(ozetRows);
ok(ozet.approved === 1 && ozet.revoked === 1 && ozet.rejected === 1 && ozet.pending === 1, "özet geri alınanları ayrı sayar");
ok(ozet.latestPending === true, "son sürüm bekliyorsa uyarı sürer");

console.log("PASS DRL geri alma: yetki, yeniden onay, iz alanları, özet sayımı.");
