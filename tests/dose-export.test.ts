/**
 * r-dose: DRL sürüm geçmişi dışa aktarımı testleri (saf).
 *
 * Doğrulananlar: değişiklik metni (ekle/değiştir/kaldır), CSV başlığı ve
 * kaçış/formül enjeksiyonu savunması, gerekçelerin varsayılan olarak
 * dışa aktarılmaması, kırpma, JSON içeriği (o günkü eşikler), dosya adı,
 * özet sayaçları ve satır sınırı.
 */
import assert from "node:assert/strict";
import {
  DRL_EXPORT_HEADER, EXPORT_NOTE_MAX, MAX_EXPORT_ROWS,
  changeText, changesText, drlExportFilename, drlExportHeader, drlExportRow,
  drlExportSummary, drlHistoryCsv, drlHistoryJson,
} from "../src/lib/doseExport";
import type { DrlHistoryRow } from "../src/lib/doseDrl";

let n = 0;
const ok = (cond: boolean, msg: string) => { assert.ok(cond, msg); n++; };

const row = (over: Partial<DrlHistoryRow> = {}): DrlHistoryRow => ({
  id: 7,
  scope: "kurum",
  status: "onaylandi",
  savedById: 3,
  savedByName: "Dr. A",
  savedAt: "2026-11-01T09:15:00.000Z",
  changeCount: 2,
  changes: [
    { region: "chest", field: "dlp", from: 1000, to: 900 },
    { region: "head", field: "ctdiVol", to: 45 },
  ],
  entries: [
    { region: "chest", ctdiVol: 12, dlp: 900 },
    { region: "head", ctdiVol: 45 },
  ],
  ...over,
});

// 1) Değişiklik metni: değişen / eklenen / kaldırılan.
{
  ok(changeText({ region: "chest", field: "dlp", from: 1000, to: 900 }) === "chest.dlp 1000→900", "değişen alan ok işaretiyle");
  ok(changeText({ region: "head", field: "ctdiVol", to: 45 }) === "head.ctdiVol +45", "eklenen alan + ile");
  ok(changeText({ region: "abdomen", field: "dlp", from: 120 }) === "abdomen.dlp −120", "kaldırılan alan − ile");
  ok(changesText([]) === "", "boş değişiklik listesi boş metin");
  ok(changesText([{ region: "chest", field: "dlp", from: 1, to: 2 }, { region: "head", field: "dlp", to: 3 }]) === "chest.dlp 1→2; head.dlp +3", "çoklu değişiklik noktalı virgülle");
}

// 2) Başlık: gerekçe sütunları yalnız istendiğinde eklenir.
{
  ok(DRL_EXPORT_HEADER.length === 13, "temel başlık 13 sütun");
  ok(drlExportHeader().length === 13, "varsayılan başlık gerekçe içermez");
  const withNotes = drlExportHeader({ includeNotes: true });
  ok(withNotes.length === 15 && withNotes[13] === "red_gerekce" && withNotes[14] === "geri_alma_gerekce", "gerekçe sütunları sona eklenir");
  ok(!drlExportHeader().includes("red_gerekce"), "varsayılanda gerekçe sütunu yok");
}

// 3) Satır: değerler doğru sırada, durum Türkçe etiketle yazılır.
{
  const cells = drlExportRow(row()).split(",");
  ok(cells[0] === "7", "sürüm no ilk sütun");
  ok(cells[1] === "2026-11-01T09:15:00.000Z", "zaman ISO");
  ok(cells[2] === "kurum", "kapsam");
  ok(cells[3] === "Onaylandı", "durum okunur etiket");
  ok(cells[4] === "Dr. A", "kaydeden");
  ok(cells[11] === "2", "değişiklik sayısı");
  ok(cells[12] === "chest.dlp 1000→900; head.ctdiVol +45", "değişiklik metni son sütun");
  ok(drlExportRow(row({ scope: "genel" })).split(",")[2] === "genel", "genel kapsam yazılır");
  ok(drlExportRow(row({ status: "bekliyor" })).includes("Onay bekliyor"), "bekleyen sürüm etiketi");
}

// 4) Kaçış ve formül enjeksiyonu: tırnak/virgül/CRLF ve `=` ile başlayan değer.
{
  const hostile = drlExportRow(row({ savedByName: 'Dr. "X", Y' }));
  ok(hostile.includes('"Dr. ""X"", Y"'), "tırnak ve virgül kaçırılır");
  const formula = drlExportRow(row({ savedByName: "=cmd|' /C calc'!A0" }));
  ok(formula.includes("'=cmd"), "formül enjeksiyonu tırnakla etkisizleşir");
  const crlf = drlExportRow(row({ savedByName: "satır1\r\nsatır2" }));
  ok(crlf.includes('"satır1\r\nsatır2"'), "CRLF tırnak içine alınır");
}

// 5) Gerekçeler varsayılan olarak dışa aktarılmaz; `includeNotes` ile kırpılarak girer.
{
  const withReason = row({ rejectReason: "Eşik kurum DRL çalışmasıyla uyumsuz", revokeReason: "Yanlış bölge" });
  ok(!drlExportRow(withReason).includes("uyumsuz"), "varsayılan CSV gerekçe metni taşımaz");
  const incl = drlExportRow({ ...withReason }, { includeNotes: true });
  ok(incl.includes("Eşik kurum DRL"), "includeNotes gerekçeyi ekler");
  ok(incl.includes("Yanlış bölge"), "geri alma gerekçesi de eklenir");
  const long = drlExportRow(row({ rejectReason: "x".repeat(500) }), { includeNotes: true });
  ok(long.includes("…"), "uzun gerekçe kırpılır (sessiz değil, üç nokta görünür)");
  const cellLong = long.split(",").pop() ?? "";
  ok(cellLong.replace(/"/g, "").length <= EXPORT_NOTE_MAX, `gerekçe en çok ${EXPORT_NOTE_MAX} karakter`);
}

// 6) CSV gövdesi: başlık + satırlar, CRLF sonlu.
{
  const { csv, rows, truncated } = drlHistoryCsv([row(), row({ id: 6 })]);
  ok(rows === 2 && !truncated, "iki satır, kesilme yok");
  const lines = csv.split("\r\n");
  ok(lines.length === 4, "başlık + 2 satır + son boş satır");
  ok(lines[0].startsWith("surum,zaman,kapsam,durum"), "başlık ilk satır");
  ok(csv.endsWith("\r\n"), "CRLF ile biter");
  ok(drlHistoryCsv([]).csv.split("\r\n").length === 2, "boş geçmişte yalnız başlık");
}

// 7) Satır sınırı: fazlası kesilir ve `truncated` bildirilir (sessiz kırpma yok).
{
  const many = Array.from({ length: MAX_EXPORT_ROWS + 5 }, (_, i) => row({ id: i + 1 }));
  const { rows, truncated } = drlHistoryCsv(many);
  ok(rows === MAX_EXPORT_ROWS, "satır sınırı uygulanır");
  ok(truncated, "kesilme bayrağı döner");
  ok(MAX_EXPORT_ROWS === 50, "sınır 50 satır");
}

// 8) JSON: sürümün eşikleri ve inceleme izi; gerekçe yine varsayılan kapalı.
{
  const { json, rows } = drlHistoryJson(
    [row({ approvedByName: "Dr. B", approvedAt: "2026-11-02T08:00:00.000Z", rejectReason: "gizli gerekçe" })],
    {},
    { kind: "drl-history", scope: "kurum" },
  );
  const parsed = JSON.parse(json) as { kind: string; exportRows: number; versions: { entries: { region: string; dlp?: number }[]; approvedBy?: string; rejectReason?: string }[] };
  ok(rows === 1 && parsed.exportRows === 1, "exportRows sayısı yazılır");
  ok(parsed.kind === "drl-history", "meta alanları korunur");
  ok(parsed.versions[0].entries[0].region === "chest" && parsed.versions[0].entries[0].dlp === 900, "o günkü eşikler taşınır");
  ok(parsed.versions[0].approvedBy === "Dr. B", "onaylayan JSON'da");
  ok(parsed.versions[0].rejectReason === undefined, "gerekçe varsayılan JSON'da yok");
  const withNotes = JSON.parse(drlHistoryJson([row({ rejectReason: "gerekçe" })], { includeNotes: true }).json) as { versions: { rejectReason?: string }[] };
  ok(withNotes.versions[0].rejectReason === "gerekçe", "includeNotes JSON'da gerekçeyi ekler");
}

// 8b) Çağıran kesilmeyi biliyorsa JSON bayrağı onun dediğini yazar.
{
  const { json, truncated } = drlHistoryJson([row()], { truncated: true }, { kind: "drl-history" });
  const parsed = JSON.parse(json) as { truncated: boolean };
  ok(parsed.truncated === true && truncated === true, "dış kesilme bayrağı JSON'a yazılır");
  ok((JSON.parse(drlHistoryJson([row()]).json) as { truncated: boolean }).truncated === false, "varsayılan kesilme yok");
}

// 9) Dosya adı ASCII ve tarih damgalı.
{
  ok(drlExportFilename("csv", new Date("2026-11-30T12:00:00.000Z")) === "drl-gecmisi-2026-11-30.csv", "CSV dosya adı");
  ok(drlExportFilename("json", new Date("2026-11-30T12:00:00.000Z")) === "drl-gecmisi-2026-11-30.json", "JSON dosya adı");
}

// 10) Özet: satır, durum dağılımı, değişiklik türleri, tarih aralığı.
{
  const s = drlExportSummary([
    row(),
    row({ id: 6, status: "bekliyor", savedAt: "2026-10-01T00:00:00.000Z", changes: [{ region: "pelvis", field: "dlp", from: 300 }], changeCount: 1 }),
    row({ id: 5, status: "reddedildi", savedAt: "2026-11-20T00:00:00.000Z", changes: [], changeCount: 0 }),
  ]);
  ok(s.rows === 3, "satır sayısı");
  ok(s.byStatus.onaylandi === 1 && s.byStatus.bekliyor === 1 && s.byStatus.reddedildi === 1, "durum dağılımı");
  ok(s.changes.degisti === 1 && s.changes.eklendi === 1 && s.changes.kaldirildi === 1, "değişiklik türleri sayılır");
  ok(s.from === "2026-10-01T00:00:00.000Z" && s.to === "2026-11-20T00:00:00.000Z", "tarih aralığı");
  const empty = drlExportSummary([]);
  ok(empty.rows === 0 && empty.from === null && empty.to === null, "boş geçmiş özeti");
}

console.log(`dose-export: ${n} assert OK`);
