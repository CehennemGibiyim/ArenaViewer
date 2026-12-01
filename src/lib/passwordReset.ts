/**
 * Parola sıfırlama çekirdeği (w-auth / f-kimlik-rbac).
 *
 * Akış: kullanıcı adı → tek kullanımlık jeton (SHA-256 özeti DB'de) → e-posta/SMS
 * ağ geçidi → jeton + yeni parola ile onay. Güvenlik kararları:
 *
 *  - Jeton **yalnız bir kez** ve 30 dakika içinde kullanılır; kullanımda tüm
 *    oturumlar iptal edilir (çalınmış oturum hayatta kalmaz).
 *  - İstek yanıtı kullanıcının var olup olmadığını **sızdırmaz** (numaralandırma
 *    koruması): her durumda aynı yanıt döner.
 *  - Parola politikası: en az 12 karakter, en az 3 sınıf, kullanıcı adını
 *    içeremez, yaygın parola listesinde olamaz.
 *
 * Kriptografi `node:crypto` ile; modül yalnız sunucu tarafında kullanılır.
 */
import { randomBytes, createHash, timingSafeEqual } from "node:crypto";

export const RESET_TTL_MINUTES = 30;
export const TOKEN_BYTES = 32;
export const MIN_PASSWORD = 12;
export const MAX_PASSWORD = 200;

/** Yaygın/zayıf parolalar (küçük liste; kurum politikası genişletebilir). */
export const WEAK_PASSWORDS: readonly string[] = [
  "password", "password1", "123456789012", "qwertyuiop12", "parola", "parola123456",
  "sifre", "sifre123456", "atikviewer", "atikviewer123", "radiology123", "hastane1234",
  "admin123456", "welcome12345", "letmein12345", "changeme1234",
];

/** Jeton üretimi: dönen `token` yalnız bağlantıda taşınır; DB'de `hash` saklanır. */
export function newResetToken(): { token: string; hash: string } {
  const token = randomBytes(TOKEN_BYTES).toString("base64url");
  return { token, hash: hashToken(token) };
}

export function hashToken(token: string): string {
  return createHash("sha256").update(String(token ?? ""), "utf8").digest("hex");
}

/** Sabit zamanlı özet karşılaştırması (DB'den gelen özetle). */
export function tokenHashMatches(token: string, expectedHash: string): boolean {
  const a = Buffer.from(hashToken(token), "hex");
  const b = Buffer.from(String(expectedHash ?? ""), "hex");
  return a.length === b.length && a.length > 0 && timingSafeEqual(a, b);
}

export type ResetState = "gecerli" | "kullanilmis" | "suresi-dolmus";

export interface ResetRow {
  expiresAt: Date | string;
  usedAt?: Date | string | null;
}

/** Jetonun kullanılabilirliği. Bozuk tarih = geçersiz (süresi dolmuş sayılır). */
export function resetState(row: ResetRow, now: number = Date.now()): ResetState {
  if (row.usedAt) return "kullanilmis";
  const exp = row.expiresAt instanceof Date ? row.expiresAt.getTime() : Date.parse(String(row.expiresAt));
  if (!Number.isFinite(exp) || exp <= now) return "suresi-dolmus";
  return "gecerli";
}

export function resetStateMessage(state: ResetState): string {
  switch (state) {
    case "kullanilmis": return "Bu bağlantı daha önce kullanılmış. Yeni bir sıfırlama isteyin.";
    case "suresi-dolmus": return "Bağlantının süresi dolmuş (30 dakika). Yeni bir sıfırlama isteyin.";
    default: return "";
  }
}

const CLASSES: RegExp[] = [/[a-z]/, /[A-Z]/, /[0-9]/, /[^A-Za-z0-9]/];

/** Parola politikası: hata metni ya da `null`. */
export function passwordPolicyError(password: string, username = ""): string | null {
  const pw = String(password ?? "");
  if (pw.length < MIN_PASSWORD) return `Parola en az ${MIN_PASSWORD} karakter olmalı.`;
  if (pw.length > MAX_PASSWORD) return `Parola en fazla ${MAX_PASSWORD} karakter olabilir.`;
  if (/^(.)\1+$/.test(pw)) return "Parola tek karakterin tekrarı olamaz.";
  const classes = CLASSES.filter((re) => re.test(pw)).length;
  if (classes < 3) return "Parola en az üç karakter sınıfı içermeli (küçük/büyük harf, sayı, simge).";
  // Kullanıcı adı nokta/alt çizgi içerebilir; ayırıcılar atılarak da karşılaştırılır.
  const lowerPw = pw.toLocaleLowerCase("tr-TR");
  const u = String(username ?? "").trim().toLocaleLowerCase("tr-TR");
  const uTight = u.replace(/[^a-z0-9çğıöşü]/g, "");
  const pwTight = lowerPw.replace(/[^a-z0-9çğıöşü]/g, "");
  if (u.length >= 3 && (lowerPw.includes(u) || (uTight.length >= 3 && pwTight.includes(uTight)))) {
    return "Parola kullanıcı adını içeremez.";
  }
  if (WEAK_PASSWORDS.includes(lowerPw)) return "Bu parola yaygın/zayıf parola listesinde.";
  return null;
}

/** Sıfırlama bağlantısı: taban adresin sonundaki `/` tekilleştirilir. */
export function resetLink(baseUrl: string, token: string): string {
  const base = String(baseUrl ?? "").trim().replace(/\/+$/, "");
  return `${base}/sifre-sifirla?token=${encodeURIComponent(token)}`;
}

/** Denetim/günlük için kullanıcı adı maskesi: "ayse.yilmaz" → "a***z". */
export function maskUsername(username: string): string {
  const u = String(username ?? "").trim();
  if (u.length <= 2) return "***";
  return `${u[0]}***${u[u.length - 1]}`;
}
