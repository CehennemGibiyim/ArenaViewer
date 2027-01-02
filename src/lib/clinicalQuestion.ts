/**
 * Klinik soru — LLM taslağına **isteğe bağlı** bağlam (a-vlm).
 *
 * Neden ayrı ve katı: klinik not/soru serbest metindir; hasta adı, telefon,
 * TCKN, tarih veya erişim numarası yazılmış olabilir. Bu modül gönderimden ÖNCE
 * yaygın kimlik kalıplarını reddeder ve metni sınırlar. **Tam bir de-identification
 * değildir**: ad-soyad gibi serbest metin tanınamaz; bu yüzden gönderim opt-in'dir,
 * arayüzde "ad yazmayın" uyarısı vardır ve denetime yalnız "dâhil edildi mi"
 * bilgisi yazılır (metin yazılmaz).
 *
 * Görüntü modele GÖNDERİLMEZ; bu adım yalnız metin (bulgular + soru) bağlamıdır.
 * Yani VLM'nin görüntü kısmı bu depoda yoktur — a-vlm kısmi kalır.
 */

export const CLINICAL_QUESTION_MAX = 300;

/** LLM'e verilen sistem talimatı: soru bağlamdır, kimlik/tanı uydurma yok. */
export const CLINICAL_QUESTION_INSTRUCTION =
  "Klinik soru yalnızca bağlam bilgisidir. Soruyu yanıtlamak için bulgularda olmayan " +
  "bilgi, ölçü veya tanı EKLEME. Kimlik bilgisi (ad, hasta no, telefon, TCKN, adres) " +
  "üretme veya tekrarlama. Yanıt yine yalnızca verilen doğrulanmış bulgulara dayanmalıdır.";

const CONTROL_RE = /[\u0000-\u001f\u007f]/g;

/** Gerekçe kodları — arayüzde Türkçe mesaja çevrilir; ham metin loglanmaz. */
export type ClinicalQuestionRejection =
  | "bos"
  | "cok-uzun"
  | "eposta"
  | "telefon"
  | "kimlik-numarasi"
  | "iban"
  | "baglanti"
  | "tarih"
  | "uzun-sayi";

const REASONS: Record<ClinicalQuestionRejection, string> = {
  bos: "Klinik soru boş olamaz.",
  "cok-uzun": `Klinik soru en fazla ${CLINICAL_QUESTION_MAX} karakter olabilir.`,
  eposta: "Klinik soruda e-posta adresi olmamalı.",
  telefon: "Klinik soruda telefon numarası olmamalı.",
  "kimlik-numarasi": "Klinik soruda TCKN/hasta numarası gibi uzun kimlik numarası olmamalı.",
  iban: "Klinik soruda IBAN olmamalı.",
  baglanti: "Klinik soruda bağlantı (URL) olmamalı.",
  tarih: "Klinik soruda tarih (gün/ay/yıl) olmamalı.",
  "uzun-sayi": "Klinik soruda 7+ haneli sayı (erişim/kimlik numarası olabilir) olmamalı.",
};

/**
 * Tarih kalıpları (a-vlm): sayısal (12.03.2024, 2024-03-12) ve yazılı
 * (12 mart 2024) tam tarihler. Yılsız kısmi tarih («12 mart») geçebilir —
 * tanımlayıcılığı düşüktür ve klinik bağlamda sık meşrudur. Ay adları
 * Türkçe + ASCII katlanmış yazımlarla; ölçü («2.5 cm») eşleşmez.
 */
const TR_MONTHS = "ocak|şubat|subat|mart|n[iİ]san|mayıs|mayis|haziran|temmuz|ağustos|agustos|eylül|eylul|ekim|kasım|kasim|aralık|aralik";
const DATE_RES: RegExp[] = [
  /\b\d{1,2}[./-]\d{1,2}[./-]\d{4}\b/,
  /\b\d{4}-\d{1,2}-\d{1,2}\b/,
  new RegExp(`\\b\\d{1,2}\\s+(?:${TR_MONTHS})\\s+\\d{4}\\b`, "i"),
];

export type ScreenClinicalQuestionResult =
  | { ok: true; text: string }
  | { ok: false; code: ClinicalQuestionRejection; error: string };

/**
 * Metni normalize eder ve yaygın kimlik kalıplarını reddeder.
 * Kırpma/kesme YOKTUR: sınırı aşan metin sessizce kısaltılmaz, açık hata döner.
 */
export function screenClinicalQuestion(raw: unknown): ScreenClinicalQuestionResult {
  if (typeof raw !== "string") return { ok: false, code: "bos", error: REASONS.bos };
  const text = raw.replace(CONTROL_RE, " ").replace(/\s+/g, " ").trim();
  if (!text) return { ok: false, code: "bos", error: REASONS.bos };
  if ([...text].length > CLINICAL_QUESTION_MAX) return { ok: false, code: "cok-uzun", error: REASONS["cok-uzun"] };
  if (/\S+@\S+\.\S+/.test(text)) return { ok: false, code: "eposta", error: REASONS.eposta };
  if (/\bTR\d{2}[\s-]?\d{4}[\s-]?\d{4}/i.test(text)) return { ok: false, code: "iban", error: REASONS.iban };
  if (/\b(?:https?:\/\/|www\.)\S+/i.test(text)) return { ok: false, code: "baglanti", error: REASONS.baglanti };
  // Tarih: tam tarih (yıllı) tanımlayıcıdır; ölçülerden ayrılır (biçim gerekir).
  if (DATE_RES.some((re) => re.test(text))) return { ok: false, code: "tarih", error: REASONS.tarih };
  // Telefon: +90/0 ile başlayan 10–11 haneli diziler ve 5xx ile başlayan 10 hane.
  if (/(?:\+?90|0)?[\s-]?5\d{2}[\s.-]?\d{3}[\s.-]?\d{2}[\s.-]?\d{2}\b/.test(text)) {
    return { ok: false, code: "telefon", error: REASONS.telefon };
  }
  // TCKN 11 hane (başta 0 olamaz) ve genel 10–11 haneli bitişik sayı.
  if (/\b[1-9]\d{10}\b/.test(text) || /\b\d{10,11}\b/.test(text)) {
    return { ok: false, code: "kimlik-numarasi", error: REASONS["kimlik-numarasi"] };
  }
  // 7–9 haneli sayılar da erişim/kimlik numarası olabilir (bitişik tarih
  // 20240312 de buraya girer; ayrık/yazılı tam tarihler yukarıda «tarih» yakalanır).
  if (/\b\d{7,}\b/.test(text)) return { ok: false, code: "uzun-sayi", error: REASONS["uzun-sayi"] };
  return { ok: true, text };
}

/** LLM kullanıcı iletisine eklenecek tek satır (yalnız ekranlanmış metin). */
export function clinicalQuestionLine(text: string): string {
  return `Klinik soru (bağlam): ${text}`;
}
