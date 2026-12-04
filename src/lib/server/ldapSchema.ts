import { sql } from "drizzle-orm";
import { db } from "@/db";
import { markDbDown } from "./dbGuard";
import { normalizeDn } from "./ldapAuth";
import { canRunDdl } from "./schemaDdl";

/**
 * `users.ldap_dn` sütununu talep üzerine hazırlar (şema göçü).
 *
 * Neden ayrı bir göç dosyası değil: bu projede şema drizzle ile tanımlı ve
 * tablolar elden/`drizzle-kit` ile kuruluyor; çalışma anında hazırlanan tablo
 * kalıbı (`CREATE TABLE IF NOT EXISTS`) mevcut (`cstoreRepo`, `auditDeliveryRepo`…).
 * Yeni sütun için de aynı yaklaşım kullanılıyor: `ADD COLUMN IF NOT EXISTS`
 * idempotenttir, veri kaybı yoktur, eski sürümlerle birlikte çalışır.
 *
 * Sütun yoksa yalnız yerel parola girişi çalışmalıdır; bu yüzden çağıranlar
 * `ensureLdapColumn()` başarısız olduğunda dizin girişini KAPATIR (fail-closed).
 */
let ready = false;
let failing = false;

export async function ensureLdapColumn(): Promise<boolean> {
  if (ready) return true;
  if (failing) return false;
  // DDL **sahip rolün** işidir (migration). Uygulama rolü şema kuramıyorsa
  // denemeyiz: `42501` istek yolunu kilitliyordu (RLS yazma ölçümünde görüldü).
  if (!(await canRunDdl())) {
    // Şema migration ile gelir; "kolon var" varsayılır, akış kilitlenmez.
    ready = true;
    return true;
  }
  try {
    await db.execute(sql.raw(`ALTER TABLE users ADD COLUMN IF NOT EXISTS ldap_dn text NOT NULL DEFAULT ''`));
    await db.execute(sql.raw(`CREATE INDEX IF NOT EXISTS users_ldap_dn_idx ON users (ldap_dn)`));
    // Eski kayıtlarda DN boş; varsa hatalı büyük harf/kirli değerleri normalize et.
    await db.execute(sql.raw(`UPDATE users SET ldap_dn = lower(btrim(ldap_dn)) WHERE ldap_dn <> lower(btrim(ldap_dn))`));
    ready = true;
    return true;
  } catch (e) {
    markDbDown(e);
    failing = true;
    return false;
  }
}

/** Test/geri yükleme için hazırlık durumunu sıfırlar. */
export function resetLdapColumnState(): void {
  ready = false;
  failing = false;
}

export { normalizeDn };
