/**
 * ADT (A08/A31/A40/A41) sonrası **açık çalışma uyarısı** (e-hl7-mwl).
 *
 * Neden: hasta adı/cinsiyeti HBYS'de düzeltildiğinde veya iki hasta birleştiğinde
 * uygulama çalışma kaydını güncelliyordu ama **kimseye söylemiyordu**. Açık
 * raporu olan hekim düzeltmeden habersiz raporu eski kimlikle kapatabiliyor,
 * birleştirmede eski kimlikle açılmış çalışma sessizce eski isimle kalıyordu.
 *
 * Bu modül uyarının **içeriğini ve kurallarını** saf tutar:
 *  - mesaj **kimlik taşımaz**: hasta adı/numarası/tarih yazılmaz (zilde görünen
 *    metin bir bildirimdir; personel dışına açık ekranda görülebilir),
 *  - yalnız kaydı **gerçekten** etkileyen mesajlar uyarı üretir (boş PID alanı
 *    "değiştirme" demektir; `updated=0` uyarı üretmez → gürültü yok),
 *  - aynı olay için uyarı bir kez yazılır (`dedupeKey`); HL7 yeniden gönderimi
 *    zili doldurmaz,
 *  - birleştirmede **eski kimlik** de aranır (hasta yeni kimliğe taşındıysa eski
 *    kimliğe bağlı açık çalışma ilgisiz görünmemeli).
 *
 * Dürüst sınırlar:
 *  - Bu bir "canlı yenileme" değildir: açık görüntüleyici kendiliğinden yeni
 *    hastayı yüklemez. Kullanıcı zildeki uyarıyı görüp çalışmayı yeniden açar;
 *    otomatik yeniden yükleme bilinçli olarak yapılmaz (okunmakta olan
 *    görüntünün altından seri değiştirmek ölçüm/rapor güvenliğini bozar).
 *  - Uyarı yalnız **izleyen** kullanıcılara düşer (zil 20 sn'de bir okur);
 *    uygulama kapalıysa e-posta/SMS gönderilmez.
 *  - Mesaj kimliksiz olduğu için hangi hastanın değiştiği zilden **okunamaz**;
 *    ayrıntı denetim kaydındadır (`adt.update` / `adt.merge`).
 */
import type { AdtApplyResult } from "./server/adtRepo";

/** Bildirim `kind` değeri — zil bu türü ayrı gösterir. */
export const ADT_NOTIFY_KIND = "adt";

export type AdtNotifyEvent = "hasta-guncelleme" | "birlestirme";

export interface AdtNotice {
  kind: typeof ADT_NOTIFY_KIND;
  severity: "bilgi" | "orta";
  event: AdtNotifyEvent;
  /** Zilde görünen **kimliksiz** metin. */
  message: string;
  /** Denetim/zil eşleştirmesi için olay no (kimlik değil, sayaç). */
  dedupeKey: string;
  /** İlgi duyulması gereken çalışma kayıtları (hasta kimliği taşımaz). */
  studyIds: number[];
  /** Kaç çalışmada kimlik değişti (sayı; ad değil). */
  affected: number;
}

/** Değişiklik özetinden kimliksiz metin. Sayı dışında bilgi taşımaz. */
export function patientUpdateMessage(r: Pick<AdtApplyResult, "updated">): string {
  const n = Math.max(0, Number(r.updated) || 0);
  if (n === 0) return "";
  return n === 1
    ? "HBYS'de bir hastanın kimlik bilgisi düzeltildi; bu çalışmanın hasta bilgisi güncellendi. Raporu ve ölçümleri kapatmadan önce yeniden açıp doğrulayın."
    : `HBYS'de bir hastanın kimlik bilgisi düzeltildi; ${n} çalışmanın hasta bilgisi güncellendi. Raporları kapatmadan önce yeniden açıp doğrulayın.`;
}

export function mergeMessage(r: Pick<AdtApplyResult, "merged">): string {
  const n = Math.max(0, Number(r.merged) || 0);
  if (n === 0) return "";
  return n === 1
    ? "HBYS'de iki hasta birleştirildi; bir çalışma yeni kimliğe taşındı. Eski kimlikle açık işlem varsa yeniden açıp doğrulayın."
    : `HBYS'de iki hasta birleştirildi; ${n} çalışma yeni kimliğe taşındı. Eski kimlikle açık işlem varsa yeniden açıp doğrulayın.`;
}

/** Olay no: aynı olay yeniden gönderilirse aynı anahtar (çift uyarı yok). */
export function noticeKey(event: AdtNotifyEvent, at: string | Date, studyIds: readonly number[]): string {
  const t = at instanceof Date ? at.getTime() : Date.parse(at);
  const stamp = Number.isFinite(t) ? t : 0;
  return `adt:${event}:${stamp}:${[...studyIds].sort((a, b) => a - b).slice(0, 5).join(",")}`;
}

/**
 * Uygulama sonucundan uyarı üretir. **Etkilenen kayıt yoksa `null`** — "0 satır
 * güncellendi" bir uyarı değildir (gürültü ve yanlış güven üretirdi).
 */
export function noticeFor(
  event: AdtNotifyEvent,
  result: Pick<AdtApplyResult, "updated" | "merged" | "mergedStudyIds">,
  at: string | Date = new Date(),
): AdtNotice | null {
  const isMerge = event === "birlestirme";
  const affected = isMerge ? Math.max(0, Number(result.merged) || 0) : Math.max(0, Number(result.updated) || 0);
  if (affected === 0) return null;
  const message = isMerge ? mergeMessage(result) : patientUpdateMessage(result);
  if (!message) return null;
  const studyIds = isMerge ? [...(result.mergedStudyIds ?? [])] : [];
  return {
    kind: ADT_NOTIFY_KIND,
    // Birleştirme kimliği değiştirir: rapor bu kimlikle imzalanmış olabilir,
    // bu yüzden daha yüksek önem. Güncelleme ad/cinsiyet düzeltmesidir.
    severity: isMerge ? "orta" : "bilgi",
    event,
    message,
    dedupeKey: noticeKey(event, at, studyIds),
    studyIds,
    affected,
  };
}

/** Uyarı metni kimlik taşımıyor mu? (test/denetim için tek kural) */
export function isIdentityFree(text: string): boolean {
  // Hasta adı/numarası biçimleri: TR-000001 benzeri numara, sayı+harf karışık
  // uzun kimlik, tarih. Metin yalnız cümle + sayı taşımalı.
  if (/\d{2}[./-]\d{2}[./-]\d{2,4}/.test(text)) return false;
  if (/\b[A-Z]{2,4}-?\d{4,}\b/.test(text)) return false;
  if (/\b\d{6,}\b/.test(text)) return false;
  return true;
}

/**
 * Çalışma satırlarını hasta kimliğine göre süzer (ADT uyarısının kurum dışına
 * sızmaması için). Kimliği **çözülemeyen** satır elenir: uyarı yanlış çalışmaya
 * düşmez, kanıt (kimlik eşleşmesi) aranır. `allowed` verilmezse süzgeç yoktur.
 */
export function matchedUids(
  rows: readonly { uid: string; pid: string }[],
  allowed?: readonly string[],
): string[] {
  if (!allowed) return rows.map((r) => r.uid).filter(Boolean);
  const set = new Set(allowed.map((p) => (p ?? "").trim()).filter(Boolean));
  if (set.size === 0) return [];
  return rows.filter((r) => set.has((r.pid ?? "").trim())).map((r) => r.uid).filter(Boolean);
}
