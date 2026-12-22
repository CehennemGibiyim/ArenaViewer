/**
 * E-posta ile kendi kendine parola sıfırlama (w-auth).
 *
 * Akış: adres → (pepper'lı hash) hesap araması → hız sınırı → tek kullanımlık
 * jeton → SMTP → kullanıcıya **her durumda aynı** yanıt.
 *
 * Dürüstlük ve güvenlik:
 *  - `SMTP_HOST` ya da (üretimde) `APP_URL` yoksa gönderim yapılmaz; "gönderildi"
 *    denmez (503). Bağlantı adresi istek başlığından alınmaz (bkz. `mailOrigin`).
 *  - Hesap yok / adres yok / pasif hesap / hesap sınırı dolu → aynı 200 mesajı
 *    (numaralandırma yok); ayrım yalnız denetim kaydında ve maskeli adresle.
 *  - Jeton üretimi ve SMTP görüşmesi yanıttan **sonra** koşar (`deliver`): gönderim
 *    hatası ya da yanıt süresi de adresin kayıtlı olduğunu söylemez.
 *  - Jeton DB'de yalnız SHA-256 özetiyle durur; kullanımda tüm oturumlar kapanır.
 *  - IP başına sınır **süreç içi** sayaçtır (tek örnek) ve IP yalnız güvenilir vekil
 *    arkasında bilinir (`TRUST_PROXY=1`); çok örnekli kurulumda ters vekil/WAF hız
 *    sınırı birlikte kullanılmalıdır. Hesap başına sınır her kurulumda geçerlidir.
 */
import { audit } from "@/lib/server/audit";
import {
  buildResetMail,
  decideResetRequest,
  GENERIC_RESET_MESSAGE,
  isValidEmail,
  maskEmail,
  normalizeEmail,
  withinHour,
  type ResetRequestDecision,
} from "@/lib/emailIdentity";
import { resetLink, RESET_TTL_MINUTES } from "@/lib/passwordReset";
import { getRecentByIp, hitIp } from "@/lib/server/resetRateRepo";
import { findActiveUserByEmail, recentResetTokenTimes } from "@/lib/server/emailIdentityRepo";
import { issueResetTokenForUser } from "@/lib/server/passwordResetRepo";
import { smtpConfigFromEnv, sendMail, type SmtpConfig } from "@/lib/server/smtp";

export interface ResetRequestOutcome {
  decision: ResetRequestDecision;
  /** Gönderim işi; yalnız `action === "send"` iken vardır ve yanıttan sonra çalıştırılır. */
  deliver?: () => Promise<boolean>;
}

/**
 * Talebin kararını verir. `origin` bağlantı tabanıdır (göreli yol üretilmez;
 * e-posta mutlak bağlantı ister); boşsa gönderim yapılmaz.
 */
export async function requestPasswordReset(emailRaw: string, origin: string, ip = ""): Promise<ResetRequestOutcome> {
  const email = normalizeEmail(emailRaw);
  if (!isValidEmail(email)) {
    return { decision: { action: "silent", httpStatus: 200, message: GENERIC_RESET_MESSAGE, reason: "bicim-gecersiz" } };
  }

  const cfg: SmtpConfig | null = smtpConfigFromEnv();
  const ipCount = hitIp(ip); // sayaç artırılır (başarısız denemeler de sayılır)
  const user = await findActiveUserByEmail(email);
  const recent = user ? withinHour(await recentResetTokenTimes(user.id)) : 0;
  const decision = decideResetRequest({
    smtpReady: !!cfg,
    linkReady: !!origin,
    userFound: !!user && user.active,
    emailOnFile: true,
    recentUserRequests: recent,
    recentIpRequests: ipCount,
  });

  const masked = maskEmail(email);
  if (decision.action !== "send" || !cfg || !user) {
    await audit(null, "auth.password_reset_requested", "user", user?.id ?? 0, {
      outcome: decision.reason,
      email: masked,
      delivered: false,
    });
    return { decision };
  }
  return { decision, deliver: () => deliverResetMail(cfg, user, email, origin) };
}

/** Jeton üretir ve bağlantıyı gönderir; sonuç denetime yazılır, talep edene bildirilmez. */
async function deliverResetMail(cfg: SmtpConfig, user: { id: number; username: string }, email: string, origin: string): Promise<boolean> {
  const masked = maskEmail(email);
  const issued = await issueResetTokenForUser(user.id, user.username);
  if (!issued) {
    await audit(null, "auth.password_reset_requested", "user", user.id, { outcome: "jeton-uretilemedi", email: masked, delivered: false });
    return false;
  }
  const link = resetLink(origin, issued.token);
  const mail = buildResetMail({ username: issued.username, link, expiresMinutes: RESET_TTL_MINUTES, appName: "ATIKVIEWER" });
  const sent = await sendMail(cfg, { to: email, subject: mail.subject, text: mail.text });
  if (!sent.ok) {
    await audit(null, "auth.password_reset_delivery_failed", "user", user.id, { stage: sent.stage, code: sent.code, email: masked });
    return false;
  }
  await audit(null, "auth.password_reset_requested", "user", user.id, {
    outcome: "gonderildi",
    email: masked,
    expiresMinutes: RESET_TTL_MINUTES,
    delivered: true,
  });
  return true;
}

/** Yönetici ekranı için sınır bilgisi (hasta/kimlik verisi yok). */
export function resetRequestLimits() {
  return { perHourIp: 10, perHourUser: 3, ttlMinutes: RESET_TTL_MINUTES };
}

/** Test/teşhis: bir IP'nin son saatteki talep sayısı. */
export function ipRequestCount(ip: string, now = Date.now()): number {
  return getRecentByIp(ip, now);
}
