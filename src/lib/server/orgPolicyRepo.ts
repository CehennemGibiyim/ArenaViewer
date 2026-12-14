/**
 * `org_preference_policies` — kurum düzeyinde tercih politikası deposu (f-prefs).
 *
 * Neden `app_settings` değil: `app_settings` **kurumdan bağımsız** tek anahtar
 * deposudur; aynı anahtar iki kurumda farklı değer taşıyamaz. Politika kuruma
 * göre ayrıştığı için ayrı tablo ve `(org, key)` benzersizliği kullanılır.
 *
 * Eski kurulumlar `drizzle-kit push` çalıştırmadan güncellenebilir; tablo
 * açılışta `CREATE TABLE IF NOT EXISTS` ile hazırlanır. DDL yetkisi yoksa
 * (`canRunDdl`) denemeyiz: okuma tarafı **politika yok** diye düşer ve bunu
 * yanıtta bildirir (sessiz varsayım yok), yazma 503 döner.
 */
import { and, eq } from "drizzle-orm";
import { canRunDdl } from "./schemaDdl";

export interface OrgPolicyRow {
  org: string;
  key: string;
  value: unknown;
  updatedBy: number;
  updatedByName: string;
  updatedAt: Date;
}

let ready = false;

export async function ensureOrgPolicyTable(): Promise<boolean> {
  if (ready) return true;
  if (!(await canRunDdl())) return false;
  try {
    const { db } = await import("@/db");
    const { sql } = await import("drizzle-orm");
    await db.execute(sql.raw(`CREATE TABLE IF NOT EXISTS org_preference_policies (
      id serial PRIMARY KEY,
      org text NOT NULL DEFAULT '',
      key text NOT NULL,
      value jsonb NOT NULL DEFAULT '{}'::jsonb,
      updated_by integer NOT NULL DEFAULT 0,
      updated_by_name text NOT NULL DEFAULT '',
      updated_at timestamptz NOT NULL DEFAULT now()
    )`));
    await db.execute(sql.raw(`CREATE UNIQUE INDEX IF NOT EXISTS org_pref_policy_org_key_uq ON org_preference_policies (org, key)`));
    ready = true;
    return true;
  } catch {
    return false;
  }
}

export async function getOrgPolicy(org: string, key: string): Promise<OrgPolicyRow | null> {
  // DDL yetkisi yoksa tablo yine de migration ile kurulmuş olabilir. Okumayı
  // dene; tablo/erişim yoksa hata safeGetOrgPolicy tarafından bildirilir.
  await ensureOrgPolicyTable();
  const { db } = await import("@/db");
  const { orgPreferencePolicies } = await import("@/db/schema");
  const r = (await db.select().from(orgPreferencePolicies)
    .where(and(eq(orgPreferencePolicies.org, org), eq(orgPreferencePolicies.key, key)))
    .limit(1))[0];
  return r ? { org: r.org, key: r.key, value: r.value, updatedBy: r.updatedBy, updatedByName: r.updatedByName, updatedAt: r.updatedAt } : null;
}

/** Okuma tarafı: şema/DB hatası politikayı **yok** sayar ama çağırana bildirir. */
export async function safeGetOrgPolicy(org: string, key: string): Promise<{ ok: boolean; row: OrgPolicyRow | null }> {
  try {
    return { ok: true, row: await getOrgPolicy(org, key) };
  } catch {
    return { ok: false, row: null };
  }
}

export async function setOrgPolicy(
  org: string, key: string, value: unknown, actor: { id: number; name: string },
): Promise<boolean> {
  if (!(await ensureOrgPolicyTable())) return false;
  const { db } = await import("@/db");
  const { orgPreferencePolicies } = await import("@/db/schema");
  await db.insert(orgPreferencePolicies)
    .values({ org, key, value: value as object, updatedBy: actor.id, updatedByName: actor.name.slice(0, 120) })
    .onConflictDoUpdate({
      target: [orgPreferencePolicies.org, orgPreferencePolicies.key],
      set: { value: value as object, updatedBy: actor.id, updatedByName: actor.name.slice(0, 120), updatedAt: new Date() },
    });
  return true;
}

export async function clearOrgPolicy(org: string, key: string): Promise<boolean> {
  if (!(await ensureOrgPolicyTable())) return false;
  const { db } = await import("@/db");
  const { orgPreferencePolicies } = await import("@/db/schema");
  await db.delete(orgPreferencePolicies)
    .where(and(eq(orgPreferencePolicies.org, org), eq(orgPreferencePolicies.key, key)));
  return true;
}

/** Test/geri alma: DDL önbelleğini sıfırlar. */
export function resetOrgPolicyCache(): void {
  ready = false;
}
