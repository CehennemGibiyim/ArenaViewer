import { createHmac, randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import { shareAccessPayload } from "@/lib/shareAccess";

/**
 * Paylaşım kodu kriptografisi ve erişim çerezi (f-share).
 *
 * - **Kod saklama:** scrypt(N=16384, r=8, p=1), 16 baytlık rastgele tuz.
 *   Biçim: `scrypt$1$<tuz base64>$<özet base64>`. Düz kod hiçbir yere yazılmaz;
 *   aynı kod iki kez farklı özet üretir (tuz).
 * - **Çerez:** `base64url(token.sonTerk) + "." + HMAC-SHA256`. Anahtar
 *   `SESSION_SECRET` → yoksa `DATA_ENCRYPTION_KEY` (oturum çereziyle aynı ilke).
 *   Anahtar yoksa çerez **üretilmez** ve kodlu bağlantı açılamaz (fail-closed).
 *
 * Sınır: kod 6 hanelidir. DB'deki kilit yalnız çevrimiçi denemeleri sınırlar;
 * özet ele geçirilirse scrypt maliyeti dışında çevrimdışı deneme sınırı yoktur.
 */

const SCRYPT_PREFIX = "scrypt$1$";
const KEY_LEN = 32;
const COST = { N: 16384, r: 8, p: 1 } as const;

function secret(): string {
  // `||`: `.env` şablonundaki boş `SESSION_SECRET=` tanımsız sayılır.
  return process.env.SESSION_SECRET || process.env.DATA_ENCRYPTION_KEY || "";
}

/** Kodu scrypt ile özetler. Boş/geçersiz kod için hata (çağıran doğrular). */
export function hashAccessCode(code: string): string {
  if (!/^\d{6}$/.test(code)) throw new Error("Erişim kodu 6 haneli olmalı");
  const salt = randomBytes(16);
  const hash = scryptSync(code, salt, KEY_LEN, COST);
  return `${SCRYPT_PREFIX}${salt.toString("base64")}$${hash.toString("base64")}`;
}

/** Özeti doğrular; biçim bozuksa `false` (istisna fırlatmaz). Sabit zamanlı. */
export function verifyAccessCode(code: string, stored: string | null | undefined): boolean {
  if (!stored || !stored.startsWith(SCRYPT_PREFIX)) return false;
  const rest = stored.slice(SCRYPT_PREFIX.length);
  const sep = rest.indexOf("$");
  if (sep <= 0) return false;
  let salt: Buffer;
  let want: Buffer;
  try {
    salt = Buffer.from(rest.slice(0, sep), "base64");
    want = Buffer.from(rest.slice(sep + 1), "base64");
  } catch {
    return false;
  }
  if (want.length !== KEY_LEN) return false;
  const got = scryptSync(String(code), salt, KEY_LEN, COST);
  return got.length === want.length && timingSafeEqual(got, want);
}

function sign(payload: string): string {
  return createHmac("sha256", secret()).update(payload).digest("base64url");
}

/**
 * Erişim çerezi üretir. Gizli anahtar tanımsızsa `null` — kodlu bağlantı
 * açılamaz (sessizce kodsuz davranmaya düşülmez).
 */
export function issueShareAccessCookie(token: string, expiresAt: Date | string): string | null {
  if (!secret()) return null;
  const payload = Buffer.from(
    shareAccessPayload(token, new Date(expiresAt).getTime()),
    "utf8",
  ).toString("base64url");
  return `${payload}.${sign(payload)}`;
}

/**
 * Çerez değerini doğrular: imza geçerli, token aynı ve bağlantı süresi dolmamış
 * olmalı. Aksi hâlde `false` (istisna fırlatmaz).
 */
export function verifyShareAccessCookie(
  value: string | null | undefined,
  token: string,
  expiresAt: Date | string,
  now = new Date(),
): boolean {
  if (!value || !secret()) return false;
  const dot = value.lastIndexOf(".");
  if (dot <= 0) return false;
  const payload = value.slice(0, dot);
  const mac = value.slice(dot + 1);
  const want = sign(payload);
  const a = Buffer.from(mac);
  const b = Buffer.from(want);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return false;
  let text: string;
  try {
    text = Buffer.from(payload, "base64url").toString("utf8");
  } catch {
    return false;
  }
  const expected = shareAccessPayload(token, new Date(expiresAt).getTime());
  if (text !== expected) return false;
  return new Date(expiresAt).getTime() > now.getTime();
}
