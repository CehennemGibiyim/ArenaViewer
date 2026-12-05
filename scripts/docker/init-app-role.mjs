/**
 * `docker compose` ilk kurulumu: uygulama rolu (**sahip değil**) + yetkileri.
 *
 * Neden ayrı betik: `postgres` süper kullanıcısı ve tablo sahibi RLS politikasını
 * **her zaman** atlar. Uygulama bu yüzden sahip olmayan, `BYPASSRLS`'siz ayrı bir
 * rolle bağlanmalıdır (docs/KURUM_IZOLASYONU.md §6). Bu betik o rolu idempotent
 * biçimde kurar; var olan rolde yalnız şifreyi tazeler.
 *
 * Kullanım:
 *   DATABASE_URL_OWNER=postgresql://postgres:...@db:5432/app_db \
 *   APP_DB_PASSWORD='...' node scripts/docker/init-app-role.mjs
 *
 * Ortam:
 *   DATABASE_URL_OWNER  sahip/süper kullanıcı bağlantısı (yoksa DATABASE_URL)
 *   APP_DB_PASSWORD     uygulama rolünün şifresi (zorunlu)
 *   APP_DB_ROLE         rol adı (varsayılan: arena_app)
 *
 * Çıkış kodları: 0 = hazır, 2 = yapılandırma hatası, 1 = veritabanı hatası.
 */
import pg from "pg";

const url = process.env.DATABASE_URL_OWNER || process.env.DATABASE_URL || "";
const password = process.env.APP_DB_PASSWORD ?? "";
const role = (process.env.APP_DB_ROLE ?? "arena_app").trim();

if (!url) {
  console.error("DATABASE_URL_OWNER (ya da DATABASE_URL) gerekli.");
  process.exit(2);
}
if (!password) {
  console.error("APP_DB_PASSWORD gerekli (uygulama rolünün şifresi).");
  process.exit(2);
}
// Tanımlayıcı enjeksiyonunu engelle: rol adı yalnız harf/rakam/alt çizgi.
if (!/^[a-z_][a-z0-9_]{0,62}$/.test(role)) {
  console.error(`Geçersiz rol adı: ${JSON.stringify(role)}`);
  process.exit(2);
}

const client = new pg.Client({ connectionString: url });

try {
  await client.connect();
  const who = (await client.query("select current_user as u")).rows[0].u;
  const ownerIsSuper = (await client.query(
    "select rolsuper as s from pg_roles where rolname = current_user")).rows[0].s;
  if (!ownerIsSuper && who !== role) {
    // Sahip olmayan bir rolle rol kurulamaz; sessizce "kuruldu" demeyelim.
    const canCreate = (await client.query(
      "select rolcreaterole as c from pg_roles where rolname = current_user")).rows[0].c;
    if (!canCreate) {
      console.error(`'${who}' rolu ne süper kullanıcı ne CREATEROLE — rol kurulamaz.`);
      process.exit(2);
    }
  }

  const lit = (v) => `'${String(v).replace(/'/g, "''")}'`;
  const ident = `"${role}"`;

  const exists = (await client.query("select 1 from pg_roles where rolname = $1", [role])).rowCount > 0;
  if (!exists) {
    await client.query(`create role ${ident} login password ${lit(password)}`);
    console.log(`rol oluşturuldu: ${role}`);
  } else {
    await client.query(`alter role ${ident} password ${lit(password)}`);
    console.log(`rol vardı, şifre tazelendi: ${role}`);
  }
  // RLS'i atlatan yetkiler kapalı olmalı.
  await client.query(`alter role ${ident} nosuperuser nobypassrls nocreatedb nocreaterole`);

  await client.query(`grant usage on schema public to ${ident}`);
  await client.query(`grant select, insert, update, delete on all tables in schema public to ${ident}`);
  await client.query(`grant usage, select on all sequences in schema public to ${ident}`);
  // Sonradan oluşturulacak nesneler için de aynı haklar (sahip adına).
  await client.query(
    `alter default privileges for role ${ident_safe(ownerName(who))} in schema public ` +
      `grant select, insert, update, delete on tables to ${ident}`);
  await client.query(
    `alter default privileges for role ${ident_safe(ownerName(who))} in schema public ` +
      `grant usage, select on sequences to ${ident}`);

  const check = (await client.query(
    "select rolsuper as s, rolbypassrls as b from pg_roles where rolname = $1", [role])).rows[0];
  if (check.s || check.b) {
    console.error(`HATA: ${role} hâlâ süper/BYPASSRLS — RLS atlanır.`);
    process.exit(1);
  }
  console.log(`${role} hazır (NOSUPERUSER, NOBYPASSRLS, DML + sequence hakları).`);
  process.exit(0);
} catch (e) {
  console.error("Uygulama rolu kurulamadı:", e instanceof Error ? e.message : e);
  process.exit(1);
} finally {
  await client.end().catch(() => undefined);
}

/** Sahip rol adını SQL tanımlayıcısı olarak güvenli hale getirir. */
function ownerName(current) {
  return /^[A-Za-z_][A-Za-z0-9_]{0,62}$/.test(current) ? current : "postgres";
}

function ident_safe(name) {
  return `"${name}"`;
}
