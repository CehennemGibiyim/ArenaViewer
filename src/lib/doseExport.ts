/**
 * DRL sürüm geçmişinin dışa aktarımı (r-dose).
 *
 * Neden: DRL değişiklikleri şimdiye kadar yalnız denetim kaydı ve panelde
 * görünüyordu; kalite yönetimi/kurum denetimi için **dosya** alınamıyordu.
 * Bu modül geçmişi CSV/JSON'a çevirir — kim/ne zaman/hangi eşik değişti.
 *
 * Güvenlik ve dürüstlük:
 * - Hasta verisi **yoktur**: satırlar bölge adı, sayı, kullanıcı adı ve zaman taşır.
 * - Serbest metin gerekçeler (ret / onay geri alma) **varsayılan olarak dışa
 *   aktarılmaz** (`includeNotes`); metinler operatör yazımıdır ve içinde kimlik
 *   olabilir. Açıldığında kırpılır ve sütun başlığı bunu söyler.
 * - CSV hücreleri tırnak/CRLF kaçışından geçer ve formül enjeksiyonuna karşı
 *   `csvCell` (baştaki `= + - @`) savunmasını kullanır.
 */
import { DRL_REVIEW_LABEL, type DrlChange, type DrlHistoryRow } from "./doseDrl";
import { csvCell } from "./cohort";

/** Dışa aktarımda en çok satır (geçmiş ucu da en çok 50 verir). */
export const MAX_EXPORT_ROWS = 50;
/** Serbest metin gerekçelerin dışa aktarımda kırpılma sınırı. */
export const EXPORT_NOTE_MAX = 200;

export const DRL_EXPORT_HEADER = [
  "surum", "zaman", "kapsam", "durum", "kaydeden", "onaylayan", "onay_zamani",
  "reddeden", "red_zamani", "geri_alan", "geri_alma_zamani",
  "degisiklik_sayisi", "degisiklikler",
] as const;

/**
 * Değişikliği tek satır metne çevirir: `chest.dlp 1000→900`,
 * eklenen alan `head.ctdiVol +45`, kaldırılan `abdomen.dlp −120`.
 */
export function changeText(c: DrlChange): string {
  const has = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
  if (has(c.from) && has(c.to)) return `${c.region}.${c.field} ${c.from}→${c.to}`;
  if (has(c.to)) return `${c.region}.${c.field} +${c.to}`;
  if (has(c.from)) return `${c.region}.${c.field} −${c.from}`;
  return `${c.region}.${c.field}`;
}

export function changesText(changes: DrlChange[]): string {
  return changes.map(changeText).join("; ");
}

function note(v: string | undefined): string {
  const t = String(v ?? "").replace(/\s+/g, " ").trim();
  if (!t) return "";
  return t.length > EXPORT_NOTE_MAX ? `${t.slice(0, EXPORT_NOTE_MAX - 1)}…` : t;
}

export interface DrlExportOptions {
  /** Serbest metin gerekçeleri de yaz (varsayılan kapalı). */
  includeNotes?: boolean;
  /** Çağıran daha fazla satır olduğunu biliyorsa kesilme bayrağını o belirler. */
  truncated?: boolean;
}

/** CSV başlığı (gerekçe sütunları yalnız istendiğinde). */
export function drlExportHeader(opts: DrlExportOptions = {}): string[] {
  const head: string[] = [...DRL_EXPORT_HEADER];
  if (opts.includeNotes) head.push("red_gerekce", "geri_alma_gerekce");
  return head;
}

export function drlExportRow(r: DrlHistoryRow, opts: DrlExportOptions = {}): string {
  const cells = [
    r.id, r.savedAt, r.scope === "genel" ? "genel" : "kurum", DRL_REVIEW_LABEL[r.status],
    r.savedByName || "", r.approvedByName || "", r.approvedAt || "",
    r.rejectedByName || "", r.rejectedAt || "", r.revokedByName || "", r.revokedAt || "",
    r.changeCount, changesText(r.changes),
  ];
  if (opts.includeNotes) cells.push(note(r.rejectReason), note(r.revokeReason));
  return cells.map(csvCell).join(",");
}

/**
 * Sürüm geçmişini CSV'ye çevirir (CRLF, son satırda da CRLF — Excel uyumu).
 * Satır sınırı uygulanır ve kırpma **sessiz değildir**: çağıran `truncated`
 * bilgisini yanıta/audit'e yazmalıdır.
 */
export function drlHistoryCsv(
  rows: readonly DrlHistoryRow[],
  opts: DrlExportOptions = {},
): { csv: string; rows: number; truncated: boolean } {
  const kept = rows.slice(0, MAX_EXPORT_ROWS);
  const lines = [drlExportHeader(opts).map(csvCell).join(","), ...kept.map((r) => drlExportRow(r, opts))];
  return { csv: lines.join("\r\n") + "\r\n", rows: kept.length, truncated: rows.length > kept.length };
}

export interface DrlExportJsonRow {
  version: number;
  savedAt: string;
  scope: "kurum" | "genel";
  status: DrlHistoryRow["status"];
  savedBy: string;
  approvedBy?: string;
  approvedAt?: string;
  rejectedBy?: string;
  rejectedAt?: string;
  revokedBy?: string;
  revokedAt?: string;
  changeCount: number;
  changes: DrlChange[];
  entries: { region: string; ctdiVol?: number; dlp?: number }[];
  rejectReason?: string;
  revokeReason?: string;
}

/** JSON dışa aktarımı: sürümün **o günkü eşikleri** de taşınır (yeniden üretilebilirlik). */
export function drlHistoryJson(
  rows: readonly DrlHistoryRow[],
  opts: DrlExportOptions = {},
  meta: Record<string, unknown> = {},
): { json: string; rows: number; truncated: boolean } {
  const kept = rows.slice(0, MAX_EXPORT_ROWS);
  const out: DrlExportJsonRow[] = kept.map((r) => ({
    version: r.id,
    savedAt: r.savedAt,
    scope: r.scope,
    status: r.status,
    savedBy: r.savedByName || "",
    ...(r.approvedByName ? { approvedBy: r.approvedByName } : {}),
    ...(r.approvedAt ? { approvedAt: r.approvedAt } : {}),
    ...(r.rejectedByName ? { rejectedBy: r.rejectedByName } : {}),
    ...(r.rejectedAt ? { rejectedAt: r.rejectedAt } : {}),
    ...(r.revokedByName ? { revokedBy: r.revokedByName } : {}),
    ...(r.revokedAt ? { revokedAt: r.revokedAt } : {}),
    changeCount: r.changeCount,
    changes: r.changes,
    entries: r.entries.map((e) => ({ region: e.region, ...(e.ctdiVol !== undefined ? { ctdiVol: e.ctdiVol } : {}), ...(e.dlp !== undefined ? { dlp: e.dlp } : {}) })),
    ...(opts.includeNotes && r.rejectReason ? { rejectReason: note(r.rejectReason) } : {}),
    ...(opts.includeNotes && r.revokeReason ? { revokeReason: note(r.revokeReason) } : {}),
  }));
  const truncated = opts.truncated ?? rows.length > kept.length;
  return {
    json: JSON.stringify({ ...meta, exportRows: out.length, truncated, versions: out }, null, 1),
    rows: kept.length,
    truncated,
  };
}

/** Dosya adı: ASCII, tarih damgalı (tarayıcı/indirme uyumu). */
export function drlExportFilename(kind: "csv" | "json", at: Date = new Date()): string {
  const d = at.toISOString().slice(0, 10);
  return `drl-gecmisi-${d}.${kind}`;
}

/** Panel/yanıt özeti: satır, durum dağılımı, değişiklik türleri, tarih aralığı. */
export function drlExportSummary(rows: readonly DrlHistoryRow[]): {
  rows: number;
  byStatus: Record<string, number>;
  changes: { eklendi: number; degisti: number; kaldirildi: number };
  from: string | null;
  to: string | null;
} {
  const byStatus: Record<string, number> = { bekliyor: 0, onaylandi: 0, reddedildi: 0, geri_alindi: 0 };
  const changes = { eklendi: 0, degisti: 0, kaldirildi: 0 };
  let from: string | null = null;
  let to: string | null = null;
  for (const r of rows) {
    byStatus[r.status] = (byStatus[r.status] ?? 0) + 1;
    for (const c of r.changes) {
      if (c.from === undefined) changes.eklendi++;
      else if (c.to === undefined) changes.kaldirildi++;
      else changes.degisti++;
    }
    if (r.savedAt) {
      if (!from || r.savedAt < from) from = r.savedAt;
      if (!to || r.savedAt > to) to = r.savedAt;
    }
  }
  return { rows: rows.length, byStatus, changes, from, to };
}
