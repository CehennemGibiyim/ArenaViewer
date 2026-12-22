/**
 * `erasure_requests` sonradan eklenen sütunları (t-privacy).
 *
 * Mevcut kurulumlarda tablo zaten var; yeni sütunlar çalışma anında
 * `ADD COLUMN IF NOT EXISTS` ile eklenir (repodaki `ldapSchema.ts` deseniyle
 * aynı) — böylece yükseltmede ayrı geçiş adımı gerekmez.
 *
 * Sütunlar kimlik taşımaz: eşleşme sayısı, risk etiketi, zaman ve kurum kodu.
 */
import { sql } from "drizzle-orm";
import { db } from "@/db";
import { canRunDdl } from "./schemaDdl";

let ready = false;

export async function ensureErasureVerifyColumns(): Promise<void> {
  if (ready) return;
  // DDL **sahip rolün** işidir (migration). Uygulama rolü şema kuramıyorsa
  // denemeyiz: `42501` istek yolunu kilitliyordu (RLS yazma ölçümünde görüldü).
  if (!(await canRunDdl())) {
    ready = true;
    return;
  }
  await db.execute(sql.raw(`ALTER TABLE erasure_requests ADD COLUMN IF NOT EXISTS residual_hits integer NOT NULL DEFAULT -1`));
  await db.execute(sql.raw(`ALTER TABLE erasure_requests ADD COLUMN IF NOT EXISTS residual_risk text NOT NULL DEFAULT ''`));
  await db.execute(sql.raw(`ALTER TABLE erasure_requests ADD COLUMN IF NOT EXISTS verified_at timestamp`));
  await db.execute(sql.raw(`ALTER TABLE erasure_requests ADD COLUMN IF NOT EXISTS org text NOT NULL DEFAULT ''`));
  ready = true;
}
