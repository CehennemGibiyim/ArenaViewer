import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

const MAGIC = Buffer.from("AVBKP1\0", "ascii");
const NONCE_BYTES = 12;
const TAG_BYTES = 16;

/** BACKUP_ENCRYPTION_KEY is a separately managed, base64-encoded 256-bit key. */
export function backupEncryptionKey(env: Record<string, string | undefined> = process.env): Buffer {
  const raw = (env.BACKUP_ENCRYPTION_KEY ?? "").trim();
  if (!raw || !/^[A-Za-z0-9+/]+={0,2}$/.test(raw)) {
    throw new Error("BACKUP_ENCRYPTION_KEY tanımlı ve 32 bayt base64 olmalı.");
  }
  const key = Buffer.from(raw, "base64");
  if (key.length !== 32 || key.toString("base64").replace(/=+$/, "") !== raw.replace(/=+$/, "")) {
    throw new Error("BACKUP_ENCRYPTION_KEY 32 bayt base64 olmalı.");
  }
  return key;
}

/** AES-256-GCM envelope, authenticated by its fixed format header. */
export function encryptBackup(plain: Buffer, key: Buffer): Buffer {
  if (key.length !== 32) throw new Error("Yedek şifreleme anahtarı 32 bayt olmalı.");
  const nonce = randomBytes(NONCE_BYTES);
  const cipher = createCipheriv("aes-256-gcm", key, nonce);
  cipher.setAAD(MAGIC);
  const encrypted = Buffer.concat([cipher.update(plain), cipher.final()]);
  return Buffer.concat([MAGIC, nonce, cipher.getAuthTag(), encrypted]);
}

export function decryptBackup(envelope: Buffer, key: Buffer): Buffer {
  if (key.length !== 32) throw new Error("Yedek şifreleme anahtarı 32 bayt olmalı.");
  if (envelope.length < MAGIC.length + NONCE_BYTES + TAG_BYTES || !envelope.subarray(0, MAGIC.length).equals(MAGIC)) {
    throw new Error("Geçersiz yedek zarfı.");
  }
  const nonceStart = MAGIC.length;
  const tagStart = nonceStart + NONCE_BYTES;
  const cipherStart = tagStart + TAG_BYTES;
  const decipher = createDecipheriv("aes-256-gcm", key, envelope.subarray(nonceStart, tagStart));
  decipher.setAAD(MAGIC);
  decipher.setAuthTag(envelope.subarray(tagStart, cipherStart));
  return Buffer.concat([decipher.update(envelope.subarray(cipherStart)), decipher.final()]);
}
