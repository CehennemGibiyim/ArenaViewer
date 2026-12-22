/**
 * Çoklu üyelik deposu (f-kimlik-rbac) — kurum/rol satırları ve oturumun etkin kurumu.
 *
 * Neden çalışma anında şema: kurulu sistemlerde `drizzle-kit push` adımını
 * zorunlu kılmadan yükseltme yapılabilmesi (`ldapSchema.ts` / `ssoSchema.ts`
 * deseniyle aynı). DDL başarısız olursa (kısıtlı DB kullanıcısı) üyelik **kapalı**
 * sayılır: kimse kilitlenmez, yetki artmaz — tek kurumlu kurulum aynen çalışır.
 *
 * Sınır: bu modül **yetki kararı vermez**; politika `src/lib/membership.ts`.
 */
import { createHash } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { sql } from "drizzle-orm";
import { db } from "@/db";
import { userMemberships, users } from "@/db/schema";
import { tenantConfig } from "@/lib/tenant";
import {
  defaultActiveOrg,
  normalizeMemberships,
  parseMembershipGroups,
  type Membership,
  type MembershipSource,
} from "@/lib/membership";
import { dbDownRecently, markDbDown } from "./dbGuard";

const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

let schemaState: boolean | null = null;

/**
 * Tabloyu/sütunu garanti eder. `true` = üyelik kullanılabilir.
 * Sonuç süreç boyunca önbelleklenir (her istekte DDL denemesi yapılmaz).
 */
export async function ensureMembershipSchema(): Promise<boolean> {
  // Yalnız **başarı** önbelleklenir: geçici DB kesintisinden sonra üyelik
  // kendiliğinden geri gelir (süreç yeniden başlatmak gerekmez).
  if (schemaState === true) return true;
  if (dbDownRecently()) return false;
  try {
    // ÖNCE ÖLÇ, SONRA DDL. Bulunan hata (RLS 3. adım ölçümü): uygulama tablo
    // sahibi olmayan rolle bağlanınca `CREATE TABLE IF NOT EXISTS` ve
    // `ALTER TABLE ... IF NOT EXISTS` **yine de** yetki hatası veriyor; bu da
    // üyelik şemasını "yok" saydırıp etkin kurumu boşaltıyordu (herkes kendi
    // kurumunu kaybediyordu). Zaten kurulu şemada DDL hiç denenmemeli.
    const probe = await db.execute(sql`
      select to_regclass('public.user_memberships') is not null as table_ok,
             exists (select 1 from information_schema.columns
                      where table_name = 'user_sessions' and column_name = 'active_org') as column_ok`);
    const row = ((probe as unknown as { rows?: { table_ok?: boolean; column_ok?: boolean }[] }).rows ?? [])[0] ?? {};
    if (row.table_ok && row.column_ok) {
      schemaState = true;
      return true;
    }

    await db.execute(sql.raw(`
      CREATE TABLE IF NOT EXISTS user_memberships (
        id serial PRIMARY KEY,
        user_id integer NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        org text NOT NULL,
        role text NOT NULL DEFAULT 'radyolog',
        source text NOT NULL DEFAULT 'yerel',
        created_at timestamptz NOT NULL DEFAULT now()
      )`));
    await db.execute(sql.raw(`CREATE UNIQUE INDEX IF NOT EXISTS user_memberships_user_org_uq ON user_memberships (user_id, org)`));
    await db.execute(sql.raw(`CREATE INDEX IF NOT EXISTS user_memberships_org_idx ON user_memberships (org)`));
    await db.execute(sql.raw(`ALTER TABLE user_sessions ADD COLUMN IF NOT EXISTS active_org text NOT NULL DEFAULT ''`));
    schemaState = true;
  } catch (e) {
    markDbDown(e);
    return false;
  }
  return true;
}

/** Test/kurulum için önbelleği sıfırlar. */
export function resetMembershipSchemaCache(): void {
  schemaState = null;
}

export async function membershipsSupported(): Promise<boolean> {
  return ensureMembershipSchema();
}

/** Kullanıcının üyelikleri (geçersiz satırlar raporlanır, atılmaz). */
export async function listMemberships(userId: number): Promise<{ memberships: Membership[]; invalid: string[] }> {
  if (!(await ensureMembershipSchema())) return { memberships: [], invalid: [] };
  try {
    const rows = await db
      .select({ org: userMemberships.org, role: userMemberships.role, source: userMemberships.source })
      .from(userMemberships)
      .where(eq(userMemberships.userId, userId));
    return normalizeMemberships(rows);
  } catch (e) {
    markDbDown(e);
    return { memberships: [], invalid: [] };
  }
}

/**
 * Kullanıcının kendiliğinden etkinleşecek kurumu (`defaultActiveOrg`). İzolasyon
 * kapalıyken boştur: orada kurum seçimi görünürlüğü değil yalnız rolü değiştirir.
 */
export async function defaultOrgForUser(userId: number): Promise<string> {
  if (!tenantConfig().enabled) return "";
  const { memberships } = await listMemberships(userId);
  if (memberships.length !== 1) return "";
  const row = (await db.select({ role: users.role }).from(users).where(eq(users.id, userId)).limit(1))[0];
  return row ? defaultActiveOrg(row.role, memberships) : "";
}

/** Üyelik ekler/günceller (aynı kurumda rol değişir). */
export async function setMembership(
  userId: number,
  org: string,
  role: string,
  source: MembershipSource = "yerel"
): Promise<boolean> {
  if (!(await ensureMembershipSchema())) return false;
  try {
    await db
      .insert(userMemberships)
      .values({ userId, org, role, source })
      .onConflictDoUpdate({
        target: [userMemberships.userId, userMemberships.org],
        set: { role, source },
      });
    // İlk kurumu atanan kullanıcı açık oturumunda boş listeyle kalmasın.
    const org0 = await defaultOrgForUser(userId);
    if (org0) await db.execute(sql`update user_sessions set active_org = ${org0} where user_id = ${userId} and active_org = '' and revoked_at is null`);
    return true;
  } catch (e) {
    markDbDown(e);
    return false;
  }
}

/** Üyeliği kaldırır; kullanıcı o kurumdaysa oturumlarındaki `active_org` temizlenir. */
export async function removeMembership(userId: number, org: string): Promise<boolean> {
  if (!(await ensureMembershipSchema())) return false;
  try {
    await db.delete(userMemberships).where(and(eq(userMemberships.userId, userId), eq(userMemberships.org, org)));
    // Kalan oturumlar o kurumda kalmasın: taban role dönülür.
    await db.execute(sql`update user_sessions set active_org = '' where user_id = ${userId} and active_org = ${org}`);
    return true;
  } catch (e) {
    markDbDown(e);
    return false;
  }
}

/** Oturumun etkin kurumunu yazar. Oturum kaydı yoksa `false`. */
export async function setActiveOrg(sessionId: string, org: string): Promise<boolean> {
  if (!(await ensureMembershipSchema())) return false;
  if (!sessionId) return false;
  try {
    const res = await db.execute(sql`
      update user_sessions set active_org = ${org}
      where id_hash = ${sha256(sessionId)} and revoked_at is null
      returning id`);
    return Array.isArray(res) ? res.length > 0 : Number((res as { rowCount?: number }).rowCount ?? 0) > 0;
  } catch (e) {
    markDbDown(e);
    return false;
  }
}

/** Oturumun etkin kurumu; kayıt yoksa/şema yoksa boş metin. */
export async function activeOrgForSession(sessionId: string | null | undefined): Promise<string> {
  if (!sessionId) return "";
  if (!(await ensureMembershipSchema())) return "";
  try {
    const rows = await db.execute<{ active_org: string }>(sql`
      select active_org from user_sessions where id_hash = ${sha256(sessionId)} limit 1`);
    const list = (Array.isArray(rows) ? rows : (rows as { rows?: unknown[] }).rows ?? []) as { active_org?: string }[];
    return String(list[0]?.active_org ?? "");
  } catch (e) {
    markDbDown(e);
    return "";
  }
}

/**
 * IdP `groups` iddiasını üyeliğe çevirip yazar (`<önek>:<kurum>:<rol>`).
 *
 * Yalnız **ekler/günceller**; iddiada görünmeyen yerel üyeliği silmez
 * (yanlış grup yapılandırması hekimi iş yapamaz hale getirmesin). Kaç grubun
 * eşleşmediği döner — giriş akışı bozulmaz, denetime sayı yazılır.
 */
export async function syncMembershipsFromGroups(
  userId: number,
  groups: readonly string[],
  prefix = "atik"
): Promise<{ applied: number; ignored: number }> {
  const parsed = parseMembershipGroups(groups, prefix);
  if (parsed.memberships.length === 0) return { applied: 0, ignored: parsed.ignored.length };
  let applied = 0;
  for (const m of parsed.memberships) {
    if (await setMembership(userId, m.org, m.role, "oidc")) applied++;
  }
  return { applied, ignored: parsed.ignored.length };
}
