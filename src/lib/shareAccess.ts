/**
 * Paylaşım bağlantısı alıcı doğrulaması (f-share) — saf politika.
 *
 * Amaç: süreli paylaşım bağlantısı yalnız token'ı bilen herkese değil, **kodu
 * bilen** alıcıya açılabilsin. Kod isteğe bağlıdır (varsayılan kapalı). Kod
 * sunucuda scrypt ile saklanır, düz metin hiç yazılmaz.
 *
 * Bu dosya yalnızca hesaplama/karar içerir (DOM, DB, crypto yok) — kriptografi
 * `src/lib/server/shareAccess.ts`, veritabanı `shareRepo.ts` içindedir.
 *
 * Sınır: kod tek faktördür; bağlantıyı ele geçiren kişi kodu da ele geçirirse
 * erişir. Deneme kilidi kaba kuvveti yavaşlatır, imkânsız kılmaz (6 hane =
 * 10^6 olasılık, 5 deneme/15 dk). Alıcı kimliği (isim/e-posta) doğrulanmaz.
 */

/** Kod uzunluğu (rakam). */
export const SHARE_ACCESS_CODE_LENGTH = 6;
/** Kilit açılana kadar izin verilen yanlış deneme sayısı. */
export const SHARE_ACCESS_MAX_ATTEMPTS = 5;
/** Kilit süresi (ms). */
export const SHARE_ACCESS_LOCK_MS = 15 * 60_000;
/** Erişim çerezinin adı öneki (token'a özgü). */
export const SHARE_ACCESS_COOKIE_PREFIX = "av_share_";

const CODE_RE = /^\d{6}$/;

/**
 * Kullanıcı girdisini normalize eder: boşluk/tire/tab kaldırılır.
 * Geçerli değilse `null` (sessizce kısaltılmaz — eksik kod reddedilir).
 */
export function normalizeAccessCode(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const cleaned = value.replace(/[\s\-_.]/g, "");
  return CODE_RE.test(cleaned) ? cleaned : null;
}

/** Oluşturma/istek gövdesi için doğrulama mesajı (Türkçe); geçerliyse null. */
export function accessCodeError(value: unknown): string | null {
  if (value === undefined || value === null || value === "") return null; // isteğe bağlı
  if (normalizeAccessCode(value) === null) {
    return `Erişim kodu ${SHARE_ACCESS_CODE_LENGTH} haneli rakam olmalı`;
  }
  return null;
}

/** Bağlantıda kod var mı? (Hash yoksa bağlantı eski davranışla açıktır.) */
export function shareRequiresCode(link: { accessHash?: string | null }): boolean {
  return typeof link.accessHash === "string" && link.accessHash.length > 0;
}

export interface UnlockGate {
  accessHash?: string | null;
  failedAttempts?: number | null;
  lockedUntil?: Date | string | null;
}

/** Kilit durumu: kalan süre ve şu an engelli mi? */
export function unlockBlocked(
  link: UnlockGate,
  now = new Date(),
): { blocked: boolean; retryAfterMs: number } {
  const until = link.lockedUntil ? new Date(link.lockedUntil).getTime() : 0;
  const retryAfterMs = Math.max(0, until - now.getTime());
  return { blocked: retryAfterMs > 0, retryAfterMs };
}

/**
 * Başarısız denemeyi işler: sayaç artar, eşiğe ulaşınca kilit başlar.
 * Kilit dolmuşsa sayaç sıfırdan başlar (süre dolduktan sonra tekrar 5 hak).
 */
export function registerFailure(
  link: UnlockGate,
  now = new Date(),
): { failedAttempts: number; lockedUntil: Date | null } {
  const { blocked } = unlockBlocked(link, now);
  const prev = blocked ? 0 : Math.max(0, Math.trunc(link.failedAttempts ?? 0));
  const failedAttempts = prev + 1;
  if (failedAttempts >= SHARE_ACCESS_MAX_ATTEMPTS) {
    return { failedAttempts: 0, lockedUntil: new Date(now.getTime() + SHARE_ACCESS_LOCK_MS) };
  }
  return { failedAttempts, lockedUntil: null };
}

/** Kalan deneme hakkı (kilitliyse 0). */
export function remainingAttempts(link: UnlockGate, now = new Date()): number {
  if (unlockBlocked(link, now).blocked) return 0;
  const used = Math.max(0, Math.trunc(link.failedAttempts ?? 0));
  return Math.max(0, SHARE_ACCESS_MAX_ATTEMPTS - used);
}

/** Token'a özgü çerez adı: `av_share_<ilk 8 hex>`. */
export function shareAccessCookieName(token: string): string {
  return `${SHARE_ACCESS_COOKIE_PREFIX}${token.slice(0, 8)}`;
}

/** İmzalanacak yük: token + sona erme (ms). Token değişirse imza geçersiz. */
export function shareAccessPayload(token: string, expiresAtMs: number): string {
  return `${token}.${Math.trunc(expiresAtMs)}`;
}

/**
 * Çerez ömrü: bağlantının kalan süresi (en az 0). Çerez, bağlantıdan uzun
 * yaşamaz — süresi dolmuş bağlantı için yeni çerez üretilmez.
 */
export function shareCookieTtlMs(expiresAt: Date | string, now = new Date()): number {
  return Math.max(0, new Date(expiresAt).getTime() - now.getTime());
}
