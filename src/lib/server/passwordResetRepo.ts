/**
 * Parola sıfırlama DB katmanı (w-auth).
 *
 * Jeton özeti sabit zamanlı karşılaştırılır; tüketim `used_at IS NULL` koşuluyla
 * atomiktir (aynı jeton iki kez kullanılamaz). Parola değiştiğinde **tüm
 * oturumlar** iptal edilir.
 */
import { and, eq, isNull } from "drizzle-orm";
import { db } from "@/db";
import { passwordResetTokens } from "@/db/schema";
import {
  hashToken, newResetToken, resetState, resetStateMessage, tokenHashMatches, RESET_TTL_MINUTES,
  type ResetState,
} from "@/lib/passwordReset";
import { findAccountByUsername, getAccountById, setAccountPassword } from "./accounts";
import { revokeAllForUser } from "./sessionStore";
import { audit } from "./audit";

export interface IssuedReset {
  token: string;
  expiresAt: Date;
  username: string;
  userId: number;
}

/** Yeni tek kullanımlık jeton üretir; aynı kullanıcının eski açık jetonları kapatılır. */
export async function issueResetTokenForUsername(username: string): Promise<IssuedReset | null> {
  const acc = await findAccountByUsername(String(username ?? "").trim());
  if (!acc || !acc.active) return null;
  return issueResetTokenForUser(acc.id, acc.username);
}

export async function issueResetTokenForUser(userId: number, username?: string): Promise<IssuedReset | null> {
  const acc = await getAccountById(userId);
  if (!acc || !acc.active) return null;
  const { token, hash } = newResetToken();
  const expiresAt = new Date(Date.now() + RESET_TTL_MINUTES * 60 * 1000);
  await db.update(passwordResetTokens)
    .set({ usedAt: new Date() })
    .where(and(eq(passwordResetTokens.userId, userId), isNull(passwordResetTokens.usedAt)));
  await db.insert(passwordResetTokens).values({ userId, tokenHash: hash, expiresAt });
  await audit(null, "auth.password_reset_issued", "user", userId, { username: username ?? acc.username });
  return { token, expiresAt, username: acc.username, userId };
}

/** Jetonun durumunu döndürür (kullanıcı bilgisi sızdırmaz). */
export async function checkResetToken(token: string): Promise<{ state: ResetState; reason: string }> {
  if (!String(token ?? "").trim()) return { state: "suresi-dolmus", reason: "Bağlantıda jeton yok." };
  const wanted = hashToken(token);
  const rows = await db.select().from(passwordResetTokens).where(eq(passwordResetTokens.tokenHash, wanted)).limit(1);
  const row = rows[0];
  if (!row || !tokenHashMatches(token, row.tokenHash)) return { state: "suresi-dolmus", reason: "Bağlantı geçersiz." };
  const state = resetState(row);
  return { state, reason: resetStateMessage(state) };
}

/**
 * Jetonu tüketir ve parolayı değiştirir. Parola politikası kullanıcı adına göre
 * doğrulanır; başarıda çalışan tüm oturumlar iptal edilir.
 */
export async function completeReset(token: string, password: string): Promise<{ ok: true; username: string } | { ok: false; reason: string }> {
  const wanted = hashToken(String(token ?? ""));
  const rows = await db.select().from(passwordResetTokens).where(eq(passwordResetTokens.tokenHash, wanted)).limit(1);
  const row = rows[0];
  if (!row || !tokenHashMatches(token, row.tokenHash)) return { ok: false, reason: "Bağlantı geçersiz." };
  const state = resetState(row);
  if (state !== "gecerli") return { ok: false, reason: resetStateMessage(state) || "Bağlantı kullanılamaz." };
  const acc = await getAccountById(row.userId);
  if (!acc || !acc.active) return { ok: false, reason: "Hesap etkin değil." };

  const { passwordPolicyError } = await import("@/lib/passwordReset");
  const err = passwordPolicyError(password, acc.username);
  if (err) return { ok: false, reason: err };

  // Atomik tüketim: aynı jetonla ikinci istek parolayı değiştiremez.
  const used = await db.update(passwordResetTokens)
    .set({ usedAt: new Date() })
    .where(and(eq(passwordResetTokens.id, row.id), isNull(passwordResetTokens.usedAt)))
    .returning({ id: passwordResetTokens.id });
  if (used.length === 0) return { ok: false, reason: "Bağlantı zaten kullanıldı." };

  await setAccountPassword(acc.id, password);
  const revoked = await revokeAllForUser(acc.id);
  await audit({ id: acc.id, username: acc.username }, "auth.password_reset", "user", acc.id, { revokedSessions: revoked });
  return { ok: true, username: acc.username };
}
