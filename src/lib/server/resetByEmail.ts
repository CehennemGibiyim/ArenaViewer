/**
 * E-posta ile kendi kendine parola sıfırlama (w-auth).
 *
 * Akış: adres → (pepper'lı hash) hesap araması → hız sınırı → tek kullanımlık
 * jeton → SMTP → kullanıcıya **her durumda aynı** yanıt.
 *
 * Dürüstlük ve güvenlik:
 *  - `SMTP_HOST` yoksa gönderim yapılmaz; "gönderildi" denmez (503).
 *  - Hesap yok / adres yok / pasif hesap → aynı 200 mesajı (numaralandırma yok);
 *    ayrım yalnız denetim kaydında ve maskeli adresle.
 *  - Jeton DB'de yalnız SHA-256 özetiyle durur; kullanımda tüm oturumlar kapanır.
 *  - IP başına sınır **süreç içi** sayaçtır (tek örnek); çok örnekli kurulumda
 *    ters vekil/WAF hız sınırı birlikte kullanılmalıdır — bu sınır yazılıdır.
 */
import { audit } from "@/lib/server/audit";
import {
  buildResetMail,
  decideResetRequest,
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
  /** Gönderim denendi ve başarılı mı? (kullanıcıya gösterilmez) */
  delivered: boolean;
  /** SMTP hata aşaması (varsa) — yalnız denetim/log. */
  stage?: string;
}

/**
 * Talep akışının kararını uygular. `origin` bağlantı tabanıdır (göreli yol
 * üretilmez; e-posta mutlak bağlantı ister).
 */
export async function requestPasswordReset(emailRaw: string, origin: string, ip = ""): Promise<ResetRequestOutcome> {
  const email = normalizeEmail(emailRaw);
  if (!isValidEmail(email)) {
    return {
      decision: {
        action: "silent",
        httpStatus: 200,
        message: "Bu e-posta sistemde kayıtlıysa parola sıfırlama bağlantısı gönderildi. Gelen kutunuzu ve spam klasörünü kontrol edin. Bağlantı 30 dakika geçerlidir ve yalnız bir kez kullanılabilir.",
        reason: "bicim-gecersiz",
      },
      delivered: false,
    };
  }

  const cfg: SmtpConfig | null = smtpConfigFromEnv();
  const ipCount = hitIp(ip); // sayaç artırılır (başarısız denemeler de sayılır)
  const user = await findActiveUserByEmail(email);
  const recent = user ? withinHour(await recentResetTokenTimes(user.id)) : 0;
  const decision = decideResetRequest({
    smtpReady: !!cfg,
    userFound: !!user && user.active,
    emailOnFile: true,
    recentUserRequests: recent,
    recentIpRequests: ipCount,
  });

  const masked = maskEmail(email);
  if (decision.action !== "send") {
    await audit(null, "auth.password_reset_requested", "user", user?.id ?? 0, {
      outcome: decision.reason,
      email: masked,
      delivered: false,
    });
    return { decision, delivered: false };
  }
  const smtp = cfg!;
  const issued = await issueResetTokenForUser(user!.id, user!.username);
  if (!issued) {
    await audit(null, "auth.password_reset_requested", "user", user!.id, { outcome: "jeton-uretilemedi", email: masked });
    return { decision: { ...decision, action: "silent", reason: "jeton-uretilemedi" }, delivered: false };
  }
  const link = resetLink(origin, issued.token);
  const mail = buildResetMail({ username: issued.username, link, expiresMinutes: RESET_TTL_MINUTES, appName: "ATIKVIEWER" });
  const sent = await sendMail(smtp, { to: email, subject: mail.subject, text: mail.text });
  if (!sent.ok) {
    await audit(null, "auth.password_reset_delivery_failed", "user", user!.id, {
      stage: sent.stage,
      code: sent.code,
      email: masked,
    });
    return {
      decision: {
        action: "unavailable",
        httpStatus: 502,
        message: "Parola sıfırlama e-postası gönderilemedi. Yöneticinizden tek kullanımlık bağlantı isteyin.",
        reason: "gonderim-basarisiz",
      },
      delivered: false,
      stage: sent.stage,
    };
  }
  await audit(null, "auth.password_reset_requested", "user", user!.id, {
    outcome: "gonderildi",
    email: masked,
    expiresMinutes: RESET_TTL_MINUTES,
    delivered: true,
  });
  return { decision, delivered: true };
}

/** Yönetici ekranı için sınır bilgisi (hasta/kimlik verisi yok). */
export function resetRequestLimits() {
  return { perHourIp: 10, perHourUser: 3, ttlMinutes: RESET_TTL_MINUTES };
}

/** Test/teşhis: bir IP'nin son saatteki talep sayısı. */
export function ipRequestCount(ip: string, now = Date.now()): number {
  return getRecentByIp(ip, now);
}
