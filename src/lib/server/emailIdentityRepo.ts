/**
 * Kullanıcı e-postası + sıfırlama talebi sayaçları (w-auth).
 *
 * Adres **şifreli** (`encryptText`, AES-256-GCM) saklanır; arama için yalnız
 * deterministik `email_hash` (pepper'lı SHA-256) kullanılır. Böylece e-posta
 * ile hesap bulunabilir ama veritabanı okununca adresler açık görünmez.
 *
 * Mevcut kurulumlarda `users` tablosu vardır; iki kolon `ALTER TABLE ... ADD
 * COLUMN IF NOT EXISTS` ile çalışma anında eklenir (kurulumda ek geçiş adımı
 * gerekmez), drizzle şemasında da tanımlıdır.
 */
import { and, desc, eq, gte } from "drizzle-orm";
import { db } from "@/db";
import { passwordResetTokens, users } from "@/db/schema";
import { encryptText, decryptText } from "@/lib/server/crypto";
import { emailHash, emailHashStrength, isValidEmail, normalizeEmail } from "@/lib/emailIdentity";
import { canRunDdl } from "./schemaDdl";

let columnsReady = false;

async function ensureEmailColumns(): Promise<void> {
  if (columnsReady) return;
  // DDL **sahip rolün** işidir (migration). Uygulama rolü şema kuramıyorsa
  // denemeyiz: `42501` istek yolunu kilitliyordu (RLS yazma ölçümünde görüldü).
  if (!(await canRunDdl())) {
    columnsReady = true;
    return;
  }
  const { sql } = await import("drizzle-orm");
  await db.execute(sql.raw(`ALTER TABLE users ADD COLUMN IF NOT EXISTS email_cipher text`));
  await db.execute(sql.raw(`ALTER TABLE users ADD COLUMN IF NOT EXISTS email_hash text`));
  await db.execute(sql.raw(`CREATE INDEX IF NOT EXISTS users_email_hash_idx ON users (email_hash)`));
  columnsReady = true;
}

/** Pepper: adres hash'ini tahmin edilemez kılar. Yoksa zayıf olduğu raporlanır. */
export function emailPepper(): string {
  return process.env.EMAIL_HASH_PEPPER ?? "";
}

export function emailHashWithPepper(email: string): string {
  return emailHash(email, emailPepper());
}

export function emailHashStatus(): { strength: "guclu" | "zayif"; configured: boolean } {
  const p = emailPepper();
  return { strength: emailHashStrength(p), configured: p.length > 0 };
}

/**
 * Kullanıcı e-postasını yazar (null/boş = kaldır). Geçersiz adres reddedilir.
 * Aynı adres başka kullanıcıda kayıtlıysa yazılmaz (sessiz çakışma olmaz).
 */
export async function setUserEmail(userId: number, email: string | null): Promise<{ ok: true; masked: string } | { ok: false; error: string }> {
  await ensureEmailColumns();
  const raw = email === null ? "" : String(email).trim();
  if (!raw) {
    await db.update(users).set({ emailCipher: null, emailHash: null }).where(eq(users.id, userId));
    return { ok: true, masked: "" };
  }
  if (!isValidEmail(raw)) return { ok: false, error: "E-posta biçimi geçersiz." };
  const hash = emailHashWithPepper(normalizeEmail(raw));
  const clash = await db.select({ id: users.id }).from(users).where(eq(users.emailHash, hash)).limit(2);
  if (clash.some((r) => r.id !== userId)) return { ok: false, error: "Bu e-posta başka bir kullanıcıya kayıtlı." };
  await db.update(users).set({ emailCipher: encryptText(normalizeEmail(raw)), emailHash: hash }).where(eq(users.id, userId));
  return { ok: true, masked: maskOf(normalizeEmail(raw)) };
}

const maskOf = (email: string): string => {
  const at = email.indexOf("@");
  if (at <= 0) return "***";
  const local = email.slice(0, at);
  return local.length <= 2 ? `***@${email.slice(at + 1)}` : `${local[0]}***${local[local.length - 1]}@${email.slice(at + 1)}`;
};

/** Kullanıcının e-postası (çözülmüş) ya da ""; yönetici ekranı için maskelenir. */
export async function getUserEmail(userId: number): Promise<string> {
  await ensureEmailColumns();
  const rows = await db.select({ cipher: users.emailCipher }).from(users).where(eq(users.id, userId)).limit(1);
  const cipher = rows[0]?.cipher;
  if (!cipher) return "";
  try {
    return decryptText(cipher);
  } catch {
    return "";
  }
}

/** E-posta ile aktif hesap arar (hash üzerinden; düz adres sorgulanmaz). */
export async function findActiveUserByEmail(email: string): Promise<{ id: number; username: string; active: boolean } | null> {
  await ensureEmailColumns();
  const hash = emailHashWithPepper(normalizeEmail(email));
  const rows = await db.select({ id: users.id, username: users.username, active: users.active })
    .from(users).where(eq(users.emailHash, hash)).limit(1);
  return rows[0] ?? null;
}

/** Son 1 saatte üretilen açık jeton sayısı (kullanıcı başına hız sınırı). */
export async function recentResetTokenTimes(userId: number, now = Date.now()): Promise<Date[]> {
  const rows = await db.select({ createdAt: passwordResetTokens.createdAt })
    .from(passwordResetTokens)
    .where(and(eq(passwordResetTokens.userId, userId), gte(passwordResetTokens.createdAt, new Date(now - 3_600_000))))
    .orderBy(desc(passwordResetTokens.createdAt))
    .limit(50);
  return rows.map((r) => r.createdAt);
}
