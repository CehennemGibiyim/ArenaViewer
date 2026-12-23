/**
 * E-posta kimliği + kendi kendine parola sıfırlama talebi kararları (w-auth).
 *
 * Bu modül **ağa çıkmaz** ve PHI taşımaz: e-posta biçimi, normalizasyon,
 * maskelenmiş gösterim, özet (hash) üretimi, sıfırlama e-postası metni ve talep
 * kararı burada saf fonksiyonlarla verilir. SMTP konuşması `server/smtp.ts`'te,
 * DB erişimi `server/emailIdentityRepo.ts` + `server/resetByEmail.ts`'te.
 *
 * Dürüstlük kuralları:
 *  - Kullanıcının var olup olmadığı **sızdırılmaz**: var/yok/aktif değil, hesap
 *    başına sınır dolu ya da ileti gönderilemedi — hepsinde aynı kullanıcı mesajı
 *    döner; ayrım yalnız denetim kaydında.
 *  - SMTP yapılandırılmadıysa "gönderildi" denmez: talep reddedilir ve yönetici
 *    bağlantısı önerilir (fail-closed).
 *  - Adres hash'i **pepper** ile üretilir; pepper yoksa çalışır ama zayıf olduğu
 *    açıkça raporlanır (`emailHashStrength`).
 */
import { createHash } from "node:crypto";

export const EMAIL_MAX_LENGTH = 254;
export const EMAIL_LOCAL_MAX = 64;
export const RESET_MAIL_SUBJECT = "ATIKVIEWER — parola sıfırlama";
export const RESET_MAX_PER_HOUR_USER = 3;
export const RESET_MAX_PER_HOUR_IP = 10;

/** CRLF/başlık enjeksiyonu ve kontrol karakteri taşımayan e-posta. */
export function isValidEmail(raw: string): boolean {
  const s = String(raw ?? "").trim();
  if (!s || s.length > EMAIL_MAX_LENGTH) return false;
  if (/[\s\u0000-\u001f\u007f]/.test(s)) return false;
  if (s.includes(",") || s.includes(";") || s.includes("<") || s.includes(">") || s.includes('"')) return false;
  const at = s.indexOf("@");
  if (at <= 0 || at !== s.lastIndexOf("@")) return false;
  const local = s.slice(0, at);
  const domain = s.slice(at + 1);
  if (!local || local.length > EMAIL_LOCAL_MAX) return false;
  if (local.startsWith(".") || local.endsWith(".") || local.includes("..")) return false;
  if (!/^[A-Za-z0-9!#$%&'*+/=?^_`{|}~.-]+$/.test(local)) return false;
  if (!domain || domain.length > 253 || domain.startsWith("-") || domain.endsWith("-")) return false;
  const labels = domain.split(".");
  if (labels.length < 2) return false;
  for (const label of labels) {
    if (!label || label.length > 63) return false;
    if (!/^[A-Za-z0-9-]+$/.test(label)) return false;
    if (label.startsWith("-") || label.endsWith("-")) return false;
  }
  const tld = labels[labels.length - 1];
  if (!/^[A-Za-z]{2,24}$/.test(tld)) return false;
  return true;
}

/** Arama/hash için normalizasyon: kırp + küçük harf (yerel kısım dâhil). */
export function normalizeEmail(raw: string): string {
  return String(raw ?? "").trim().toLowerCase();
}

/** E-posta özeti (adres araması için). Pepper sunucu sırrıdır; yoksa zayıftır. */
export function emailHash(raw: string, pepper = ""): string {
  const norm = normalizeEmail(raw);
  return createHash("sha256").update(`${pepper}|${norm}`, "utf8").digest("hex");
}

export function emailHashStrength(pepper: string): "guclu" | "zayif" {
  const p = String(pepper ?? "");
  return p.length >= 16 ? "guclu" : "zayif";
}

/** Gösterim için maske: `ayse.yilmaz@hastane.gov.tr` → `a***z@hastane.gov.tr`. */
export function maskEmail(raw: string): string {
  const s = normalizeEmail(raw);
  const at = s.indexOf("@");
  if (at <= 0) return "***";
  const local = s.slice(0, at);
  const domain = s.slice(at + 1);
  if (local.length <= 2) return `***@${domain}`;
  return `${local[0]}***${local[local.length - 1]}@${domain}`;
}

export interface ResetMailInput {
  username: string;
  link: string;
  expiresMinutes?: number;
  appName?: string;
}

/**
 * Sıfırlama e-postası: yalnız kullanıcı adı + tek kullanımlık bağlantı + süre.
 * Hasta/çalışma bilgisi, IP, tarayıcı veya tıbbi veri **yazılmaz**.
 */
export function buildResetMail(input: ResetMailInput): { subject: string; text: string } {
  const app = (input.appName ?? "ATIKVIEWER").trim() || "ATIKVIEWER";
  const minutes = Number.isFinite(input.expiresMinutes) && input.expiresMinutes! > 0 ? Math.floor(input.expiresMinutes!) : 30;
  const username = String(input.username ?? "").trim() || "(kullanıcı adınız)";
  const link = String(input.link ?? "").trim();
  const text = [
    `Sayın ${username},`,
    "",
    `${app} hesabınız için parola sıfırlama bağlantısı oluşturuldu:`,
    link,
    "",
    `Bağlantı tek kullanımlıktır ve ${minutes} dakika geçerlidir. Kullanıldığında açık oturumların tümü kapatılır.`,
    "Bu talebi siz yapmadıysanız bu e-postayı yok sayın; bağlantıya tıklamayın ve yöneticinize bildirin.",
    "",
    `${app} — bu ileti otomatik gönderilmiştir, yanıtlamayın.`,
    "Bu e-postada hasta veya çalışma bilgisi bulunmaz.",
  ].join("\n");
  return { subject: RESET_MAIL_SUBJECT, text };
}

export type ResetRequestAction = "send" | "silent" | "unavailable" | "rate-limited";

export interface ResetRequestDecision {
  action: ResetRequestAction;
  /** HTTP durum kodu (429 = hız sınırı, 503 = SMTP yok). */
  httpStatus: number;
  /** Kullanıcıya gösterilecek metin — var/yok ayrımı yapmaz. */
  message: string;
  /** İç neden (yalnız denetim/log; kullanıcıya gösterilmez). */
  reason: string;
  retryAfterSec?: number;
}

export const GENERIC_RESET_MESSAGE =
  "Bu e-posta sistemde kayıtlıysa parola sıfırlama bağlantısı gönderilir. Gelen kutunuzu ve spam klasörünü kontrol edin. " +
  "Bağlantı 30 dakika geçerlidir ve yalnız bir kez kullanılabilir. Birkaç dakika içinde gelmezse yöneticinizden tek kullanımlık bağlantı isteyin.";

/**
 * Talep kararı. `smtpReady=false` → gönderim yok (fail-closed). Kullanıcı
 * bulunamasa da yanıt **aynı** kalır; yalnız `reason` ayrışır.
 */
export function decideResetRequest(input: {
  smtpReady: boolean;
  /** Bağlantıya yazılacak dış adres biliniyor mu (`APP_URL`)? Verilmezse biliniyor sayılır. */
  linkReady?: boolean;
  userFound: boolean;
  emailOnFile: boolean;
  recentUserRequests: number;
  recentIpRequests: number;
  now?: number;
}): ResetRequestDecision {
  if (!input.smtpReady) {
    return {
      action: "unavailable",
      httpStatus: 503,
      message:
        "Kendi kendine parola sıfırlama bu kurulumda kapalı: e-posta gönderimi yapılandırılmadı. " +
        "Yöneticinizden tek kullanımlık sıfırlama bağlantısı isteyin.",
      reason: "smtp-yok",
    };
  }
  if (input.linkReady === false) {
    return {
      action: "unavailable",
      httpStatus: 503,
      message:
        "Kendi kendine parola sıfırlama bu kurulumda kapalı: uygulamanın dış adresi (APP_URL) tanımlanmadı. " +
        "Yöneticinizden tek kullanımlık sıfırlama bağlantısı isteyin.",
      reason: "app-url-yok",
    };
  }
  if (input.recentIpRequests >= RESET_MAX_PER_HOUR_IP) {
    return {
      action: "rate-limited",
      httpStatus: 429,
      message: "Çok sık istek gönderildi. Lütfen bir süre sonra tekrar deneyin.",
      reason: "ip-siniri",
      retryAfterSec: 900,
    };
  }
  if (input.userFound && input.recentUserRequests >= RESET_MAX_PER_HOUR_USER) {
    // 429 yalnız var olan hesapta dönerdi; adresin kayıtlı olduğunu söylemiş olurduk.
    return { action: "silent", httpStatus: 200, message: GENERIC_RESET_MESSAGE, reason: "kullanici-siniri" };
  }
  if (!input.userFound) {
    return { action: "silent", httpStatus: 200, message: GENERIC_RESET_MESSAGE, reason: "kullanici-yok" };
  }
  if (!input.emailOnFile) {
    return { action: "silent", httpStatus: 200, message: GENERIC_RESET_MESSAGE, reason: "eposta-yok" };
  }
  return { action: "send", httpStatus: 200, message: GENERIC_RESET_MESSAGE, reason: "gonder" };
}

/**
 * Jeton sayısından saatlik talep sayısı. Aynı kullanıcı için son 1 saatte
 * üretilen jeton sayısı sınırı besler (DB sorgusu repo'da).
 */
export function withinHour(dates: readonly (Date | string)[], now = Date.now()): number {
  let n = 0;
  for (const d of dates) {
    const t = d instanceof Date ? d.getTime() : Date.parse(String(d));
    if (Number.isFinite(t) && now - t < 3_600_000 && t <= now + 60_000) n++;
  }
  return n;
}
