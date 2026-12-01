/**
 * Silme/anonimleştirme sonrası **kalan kimlik** doğrulaması (t-privacy).
 *
 * Onay, çalışmanın kimlik kolonlarını (`ANONIM` / `TR-000000` / `-`) yazar; rapor
 * serbest metni, ek metinler, sürüm geçmişi ve imza meta verisi **otomatik
 * temizlenmez**. Bu modül, onaydan hemen sonra koşan ikinci taramanın sonucunu
 * yorumlar: metinde hâlâ kimlik geçiyor mu, geçiyorsa kaç yerde?
 *
 * Kesin sınırlar:
 *  - Doğrulama **hiçbir metni değiştirmez**; redaksiyon kararı hekim/veri
 *    sorumlusuna aittir (otomatik redaksiyon tıbbi kaydı bozabilir).
 *  - "kalan-yok" bir **garanti değildir**: kısaltma, takma ad, yanlış yazım ve
 *    DICOM pikseline gömülü (burned-in) yazı bu taramayla yakalanmaz.
 *  - Tarama yapılamadıysa sonuç "temiz" sayılmaz; `tarama-yapilamadi` döner.
 */
import type { LeakKind, LeakRisk, LeakScanResult } from "./identityLeakScan";

export type ResidualState = "kalan-yok" | "kalan-var" | "tarama-yapilamadi";

/** Sütun varsayılanı: doğrulama hiç koşmadı (onay öncesi/reddedilen başvuru). */
export const RESIDUAL_UNVERIFIED = -1;

export interface ResidualVerification {
  state: ResidualState;
  /** Bulunan eşleşme sayısı; tarama yapılamadıysa -1 (bilinmiyor). */
  hits: number;
  counts: Record<LeakKind, number>;
  risk: LeakRisk;
  /** Kullanıcıya/denetime gösterilecek, açık kimlik içermeyen metin. */
  text: string;
}

const zeroCounts = (): Record<LeakKind, number> => ({ ad: 0, "hasta-no": 0, "erisim-no": 0 });

/**
 * Onay sonrası tarama sonucunu yorumlar. `after` taraması **orijinal** kimlik
 * iğneleriyle (anonimleştirme öncesi ad/no/erişim no) koşmalıdır; aksi hâlde
 * anonimleştirilmiş alanlar hiçbir şeyle eşleşmez ve sonuç yanıltıcı olur.
 */
export function verifyResidual(after: LeakScanResult): ResidualVerification {
  if (after.note === "tarama-yapilamadi") return unverifiedResidual();

  if (after.totalHits === 0) {
    const scope =
      after.scannedReports > 0
        ? `${after.scannedReports} raporun serbest metninde`
        : "Eşleşen rapor metni bulunmadığı için";
    const partial =
      after.note === "tarama-sinirli"
        ? " Tarama sınıra takıldı: taranamayan kayıtlar için elle inceleme gerekir."
        : "";
    return {
      state: "kalan-yok",
      hits: 0,
      counts: zeroCounts(),
      risk: "yok",
      text:
        `${scope} hasta adı/hasta no/erişim no eşleşmesi kalmadı. ` +
        "Bu bir garanti değildir: kısaltma, takma ad, yanlış yazım ve DICOM pikseline gömülü yazı taranmaz; " +
        "görüntüler ve yedekler ayrıca elle kontrol edilmelidir." + partial,
    };
  }

  const parts: string[] = [];
  if (after.counts.ad) parts.push(`${after.counts.ad} hasta adı`);
  if (after.counts["hasta-no"]) parts.push(`${after.counts["hasta-no"]} hasta numarası`);
  if (after.counts["erisim-no"]) parts.push(`${after.counts["erisim-no"]} erişim numarası`);
  return {
    state: "kalan-var",
    hits: after.totalHits,
    counts: after.counts,
    risk: after.risk,
    text:
      `Kimlik kolonları anonimleştirildi ama serbest metinde ${after.totalHits} eşleşme kaldı ` +
      `(${parts.join(", ")}) — ${after.flagged.length} rapor. ` +
      "Metinler otomatik değiştirilmedi: bu raporlarda redaksiyon/ek not elle yapılmalı ve karar belgelenmelidir.",
  };
}

/** Tarama hiç koşamadıysa (hata/kimlik iğnesi yok) — "temiz" sayılmaz. */
export function unverifiedResidual(reason = ""): ResidualVerification {
  return {
    state: "tarama-yapilamadi",
    hits: RESIDUAL_UNVERIFIED,
    counts: zeroCounts(),
    risk: "yuksek",
    text:
      "Onay sonrası kimlik taraması yapılamadı" + (reason ? ` (${reason})` : "") + ". " +
      "Serbest metin ve görüntüler elle incelenmelidir; bu sonuç 'temiz' anlamına gelmez.",
  };
}

/** Eşleşen çalışma/rapor yoksa: taranacak serbest metin de yok (yine "garanti" değil). */
export function noRecordResidual(): ResidualVerification {
  return {
    state: "kalan-yok",
    hits: 0,
    counts: zeroCounts(),
    risk: "yok",
    text:
      "Eşleşen çalışma bulunmadı; taranacak rapor serbest metni yok. " +
      "Görüntü arşivi ve yedekler bu taramanın kapsamı dışındadır, elle doğrulanmalıdır.",
  };
}

/** Panel/denetim için kısa etiket. `hits < 0` → doğrulanmadı. */
export function residualBadge(hits: number, risk: string, state = ""): string {
  if (state === "tarama-yapilamadi") return "doğrulanamadı";
  if (hits === RESIDUAL_UNVERIFIED) return "doğrulanmadı";
  if (hits === 0) return "kalan kimlik yok";
  return `${hits} kalan eşleşme${risk ? ` (${risk})` : ""}`;
}

/**
 * Doğrulama sayılarını denetime yazılacak biçime çevirir (açık kimlik yok).
 * `hits` -1 ise tarama yapılamamıştır; "0" diye yazılmaz.
 */
export function residualAudit(v: ResidualVerification) {
  return {
    state: v.state,
    hits: v.hits,
    counts: v.counts,
    risk: v.risk,
    verified: v.hits >= 0 || v.state === "tarama-yapilamadi",
  };
}
