/**
 * Şema DDL yetkisi — **tek** yerden sorulur.
 *
 * Neden: birçok modül "şema kurulu değilse kur" diye istek yolunda DDL
 * çalıştırıyor (`CREATE TABLE IF NOT EXISTS`, `ALTER TABLE ... IF NOT EXISTS`,
 * `CREATE OR REPLACE FUNCTION`). Bu DDL'ler **tablo sahibi** ister; Postgres,
 * nesne zaten var olsa bile `IF NOT EXISTS` için yetki denetimi yapar ve
 * `42501` döner.
 *
 * Sonuç (ölçüldü): RLS ile sahip olmayan rolle bağlanan uygulamada istek yolu
 * `ensure*` çağrısında patlıyor, modüller "şema yok" sanıp yanlış kararlar
 * veriyordu (çalışma yazımı 409, sonraki istek 401).
 *
 * Kural: **DDL migration/sahip rolün işidir.** Uygulama rolü DDL yapamıyorsa
 * `ensure*` fonksiyonu DDL'i denemez; şemayı kurulu varsayar (kurulu değilse
 * zaten migration eksiktir ve bu, açılış günlüğünde görünür).
 */
import { sql } from "drizzle-orm";
import { db } from "@/db";

let cached: boolean | null = null;

/** Test/kurulum sonrası önbelleği sıfırlar. */
export function resetDdlPermissionCache(): void {
  cached = null;
}

/**
 * Bu bağlantı DDL çalıştırabilir mi (süper kullanıcı ya da `public` şemada
 * CREATE yetkisi)? Sonuç süreç ömrü boyunca önbelleklenir.
 */
export async function canRunDdl(): Promise<boolean> {
  if (cached !== null) return cached;
  try {
    const res = await db.execute(sql`
      select (select rolsuper from pg_roles where rolname = current_user) as is_super,
             has_schema_privilege(current_user, 'public', 'CREATE') as can_create`);
    const row = ((res as unknown as { rows?: { is_super?: boolean; can_create?: boolean }[] }).rows ?? [])[0] ?? {};
    cached = row.is_super === true || row.can_create === true;
  } catch {
    // Ölçemiyorsak DDL denemeyiz: yetkisiz deneme isteği kilitlemekten kötüdür.
    cached = false;
  }
  return cached;
}

/**
 * Tablo kurulu mu — **önce ölçer**, yoksa ve yetki varsa kurar.
 *
 * Neden `canRunDdl()` tek başına yetmez: uygulama rolü DDL yapamasa da tablo
 * `drizzle-kit push` ile kurulmuş olabilir. Yalnız yetkiye bakan modül, var olan
 * tabloyu "yok" sayıp özelliği kapatıyordu (web bildirimi ve emekli hasta
 * kimlikleri önerilen kurulumda hiç çalışmıyordu).
 *
 * `column` verilirse sonradan eklenen sütun da aranır; `create` onu ekleyen
 * `ADD COLUMN IF NOT EXISTS` ifadesini de içermelidir.
 */
export async function ensureTable(name: string, create: string[], column = ""): Promise<boolean> {
  try {
    const res = await db.execute(sql`
      select to_regclass(${`public.${name}`}) is not null
        and (${column} = '' or exists (select 1 from information_schema.columns
               where table_schema = 'public' and table_name = ${name} and column_name = ${column})) as ok`);
    const row = ((res as unknown as { rows?: { ok?: boolean }[] }).rows ?? [])[0];
    if (row?.ok === true) return true;
  } catch {
    return false; // ölçemiyorsak DDL denemeyiz
  }
  if (!(await canRunDdl())) return false;
  for (const stmt of create) await db.execute(sql.raw(stmt));
  return true;
}
