/**
 * Yapılandırılmış skorlama geçmişi politikası — saf fonksiyonlar
 * (r-structured-score kademesi).
 *
 * Her skor satırının rapora eklenmesi bir **skor kayıt öğesi** olarak
 * kaydedilir: hangi sistemin, hangi kategorinin, ne yazdığı, kimin ve ne
 * zaman eklediği, raporun o anki durumu (taslak/onaylı). Rapor onaylı
 * olduğunda skor satırı doğrudan rapor metnine yazılamaz (rapor değiştirilmez
 * kuralı) — bu durumda satır bir ek (addendum) olarak eklenir ve kayıt
 * "eklendi-ek" olarak işaretlenir.
 *
 * Bu modül veritabanına/ağa dokunmaz; kararın kendisi test edilebilir kalsın.
 */
import type { ScoreSystemId } from "./structuredReport";

export const SCORE_TEXT_MIN_CHARS = 3;
export const SCORE_TEXT_MAX_CHARS = 4000;

/** Kayıt durumu. */
export type ScoreEntryStatus = "taslak" | "eklendi" | "eklendi-ek" | "gerçeklestirilmedi";

export interface ScoreEntry {
  id: number;
  reportId: number;
  /** Skor sistemi (aspects/birads/piRads/acrDensity/cxrQuality/...) */
  system: ScoreSystemId | string;
  /** Skor kategorisi/etiket — örn. "BI-RADS 3", "ASPECTS 7". */
  category: string;
  /** Rapora eklenen satır metni (scoreToText çıktısı). */
  text: string;
  /** Ekleyen kullanıcı kimliği. */
  author: string;
  /** Ekleyenin gösterilen adı (DB: created_by_name). */
  createdByName: string;
  /** Eklenme zamanı (ISO). */
  createdAt: string;
  /** Raporun eklendiği anki durumu. */
  reportStatus: string;
  /** Durum: taslak, eklendi (onaylı rapora eklendi), eklendi-ek (onaylı rapora ek olarak) */
  status: ScoreEntryStatus;
  /** Revizyon notu (varsa); revizyon = yeni kayıt + eski kayıt bu notla işaretlenir. */
  revisionNote?: string;
}

export type ScoreEntryReject =
  | "cok-kisa"
  | "cok-uzun"
  | "anlamsiz"
  | "rapor-onayli-degil"
  | "bilgi-eksik";

export interface ScoreEntryDecision {
  ok: boolean;
  /** Kırpılmış metin — kaydedilecek olan. */
  text: string;
  /** Red nedeni (ok ise null). */
  reason: ScoreEntryReject | null;
  /** Kullanıcıya gösterilecek Türkçe gerekçe. */
  message: string;
  /** Durum (ok ise taslak/eklendi/eklendi-ek). */
  status: ScoreEntryStatus;
}

/** Metinde en az bir harf/rakam var mı? ("..." ya da "  .  " kayıt değildir.) */
export function hasMeaningfulScoreText(s: string): boolean {
  return /[\p{L}\p{N}]/u.test(s || "");
}

/**
 * Skor satırını değerlendirir. `reportStatus` raporun o anki durumudur.
 * Skor kaydı açısından iki yol vardır:
 * - Rapor **taslak**: satır doğrudan metin içeriğine eklenir; kayıt `taslak`.
 * - Rapor **onaylı**: satır ek (addendum) olarak eklenir; kayıt `eklendi-ek`.
 *   (Onaylı rapor doğrudan düzenlenmez — r-version kuralı.)
 */
export function evaluateScoreEntry(input: {
  text: unknown;
  system: string;
  category: string;
  author: string;
  reportStatus: string;
}): ScoreEntryDecision {
  const raw = typeof input.text === "string" ? input.text : "";
  const text = raw.trim();
  const system = (input.system || "").trim();
  const category = (input.category || "").trim();
  const author = (input.author || "").trim();
  if (!system || !category || !author) {
    return {
      ok: false, text, reason: "bilgi-eksik",
      message: "Skor kaydı için sistem, kategori ve ekleyen bilgisi gerekir.",
      status: "gerçeklestirilmedi",
    };
  }
  if (text.length < SCORE_TEXT_MIN_CHARS) {
    return { ok: false, text, reason: "cok-kisa", message: `Skor satırı en az ${SCORE_TEXT_MIN_CHARS} karakter olmalı.`, status: "gerçeklestirilmedi" };
  }
  if (text.length > SCORE_TEXT_MAX_CHARS) {
    return { ok: false, text, reason: "cok-uzun", message: `Skor satırı en çok ${SCORE_TEXT_MAX_CHARS} karakter olabilir.`, status: "gerçeklestirilmedi" };
  }
  if (!hasMeaningfulScoreText(text)) {
    return { ok: false, text, reason: "anlamsiz", message: "Skor satırı yalnızca boşluk/noktalama içeriyor; anlamlı bir metin girin.", status: "gerçeklestirilmedi" };
  }
  const status: ScoreEntryStatus = input.reportStatus === "onaylandi" ? "eklendi-ek" : "taslak";
  return { ok: true, text, reason: null, message: "", status };
}

/**
 * Kayıt öğelerini zaman sırasına göre özetler: toplam, taslak, eklendi,
 * eklendi-ek sayısı ve yıllar. Arayüz/uyarı listesi için.
 */
export interface ScoreHistorySummary {
  total: number;
  draft: number;
  applied: number;
  appliedViaAddendum: number;
  latestAt: string | null;
  note: string;
}

export function summarizeScoreHistory(entries: ScoreEntry[]): ScoreHistorySummary {
  const total = entries.length;
  const draft = entries.filter((e) => e.status === "taslak").length;
  const appliedViaAddendum = entries.filter((e) => e.status === "eklendi-ek").length;
  const applied = entries.filter((e) => e.status === "eklendi").length + appliedViaAddendum;
  const sorted = [...entries].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  const latestAt = sorted.length ? sorted[sorted.length - 1].createdAt : null;
  const note =
    total === 0 ? "Skor kayıt öğesi yok."
    : appliedViaAddendum > 0 ? `${total} kayıttan ${appliedViaAddendum} tanesi onaylı rapora ek olarak eklendi; ${draft} taslak.`
    : draft > 0 ? `${total} kayıttan ${draft} taslak; eklenenler onaylı rapor metni içinde.`
    : `${total} kayıt hepsi rapora eklendi.`;
  return { total, draft, applied, appliedViaAddendum, latestAt, note };
}
