/**
 * SSO oturum bağı sütunları (w-auth).
 *
 * `user_sessions.idp_sub` / `idp_sid`: IdP `sub` ve `sid` iddiaları. Back-channel
 * logout bu değerlerle açık oturumları düşürür. Yeni sütunlar çalışma anında
 * `ADD COLUMN IF NOT EXISTS` ile eklenir (repodaki `ldapSchema.ts` deseniyle
 * aynı) — yükseltmede ayrı geçiş adımı gerekmez. Sütunlar kimlik metni değil,
 * sağlayıcının opak kimliklerini taşır; PHI içermez.
 */
import { sql } from "drizzle-orm";
import { db } from "@/db";
import { canRunDdl } from "./schemaDdl";

let ready = false;

export async function ensureSsoSessionColumns(): Promise<void> {
  if (ready) return;
  // DDL **sahip rolün** işidir (migration). Uygulama rolü şema kuramıyorsa
  // denemeyiz: `42501` istek yolunu kilitliyordu (RLS yazma ölçümünde görüldü).
  if (!(await canRunDdl())) {
    ready = true;
    return;
  }
  await db.execute(sql.raw(`ALTER TABLE user_sessions ADD COLUMN IF NOT EXISTS idp_sub text NOT NULL DEFAULT ''`));
  await db.execute(sql.raw(`ALTER TABLE user_sessions ADD COLUMN IF NOT EXISTS idp_sid text NOT NULL DEFAULT ''`));
  await db.execute(sql.raw(`CREATE INDEX IF NOT EXISTS user_sessions_idp_sub_idx ON user_sessions (idp_sub)`));
  await db.execute(sql.raw(`CREATE INDEX IF NOT EXISTS user_sessions_idp_sid_idx ON user_sessions (idp_sid)`));
  ready = true;
}
