/**
 * İstek yolundaki `ensure*()` fonksiyonları **sahip olmayan** rolde patlamamalı.
 *
 * Neden: bu fonksiyonlar "şema kurulu değilse kur" diye DDL çalıştırıyordu.
 * Postgres DDL için tablo sahibi ister; nesne var olsa bile `IF NOT EXISTS`
 * yetki denetiminden geçmez ve `42501` döner. Üretimde uygulama RLS için
 * sahip olmayan rolle bağlanacağından bu, istek yolunu kilitlerdi (ölçüldü:
 * çalışma yazımı 409 → sonraki istek 401, etkin kurum boşalması).
 *
 * Kural: DDL migration/sahip rolün işidir. Uygulama rolü yetkisizse `ensure*`
 * DDL'i **denemez**, şemayı kurulu varsayar ve çağrı sessizce/güvenle döner.
 *
 * Test, tüm `ensure*` fonksiyonlarını gerçek bir non-owner rolle çağırır ve
 * istisna atmadığını doğrular. Rolu ve bağlantıları sonunda temizler.
 */
import { randomBytes } from "node:crypto";
process.env.DATA_ENCRYPTION_KEYS ??= randomBytes(32).toString("base64");
process.env.DATABASE_URL ??= "postgresql://postgres:postgres@127.0.0.1:5432/app_db";

let failed = 0;
const ok = (cond: boolean, msg: string) => {
  if (cond) console.log(`PASS ${msg}`);
  else { failed++; console.error(`FAIL ${msg}`); }
};
const eq = (a: unknown, b: unknown, msg: string) =>
  ok(JSON.stringify(a) === JSON.stringify(b), `${msg} (beklenen ${JSON.stringify(b)}, gelen ${JSON.stringify(a)})`);
const atlandi = (what: string) => console.log(`ATLANDI ${what}`);

const ROLE = "arena_ddl_probe";
const PASSWORD = `pw-${randomBytes(8).toString("hex")}`;

async function main(): Promise<void> {
  let Client: typeof import("pg").Client;
  try {
    const mod = await import("pg");
    Client = (mod.default ?? mod).Client;
  } catch {
    atlandi("DDL guard (non-owner): 'pg' yok");
    return;
  }
  const ownerUrl = process.env.DATABASE_URL!;
  const owner = new Client({ connectionString: ownerUrl });
  try {
    await owner.connect();
  } catch {
    atlandi("DDL guard (non-owner): veritabanına erişilemedi");
    return;
  }

  let prepared = false;
  try {
    const me = (await owner.query(
      "select current_user as u, (select rolsuper from pg_roles where rolname = current_user) as s")).rows[0] as { u: string; s: boolean };
    if (!me.s) {
      atlandi(`DDL guard (non-owner): '${me.u}' süper kullanıcı değil`);
      return;
    }

    await owner.query(`DO $$ BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '${ROLE}') THEN
        CREATE ROLE ${ROLE} LOGIN PASSWORD '${PASSWORD}';
      END IF;
    END $$`);
    prepared = true;
    await owner.query(`GRANT USAGE ON SCHEMA public TO ${ROLE}`);
    await owner.query(`GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO ${ROLE}`);
    await owner.query(`GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO ${ROLE}`);
    // E-posta sütunlarını okuyacak geçici kullanıcı
    const uid = (await owner.query(
      `insert into users (username, password_hash, full_name, role) values ($1,'-','DDL Probe','radyolog') returning id`,
      [`ddl-probe-${randomBytes(3).toString("hex")}`])).rows[0].id as number;

    const appUrl = new URL(ownerUrl);
    appUrl.username = ROLE;
    appUrl.password = encodeURIComponent(PASSWORD);
    process.env.DATABASE_URL = appUrl.toString();

    const { canRunDdl } = await import("../src/lib/server/schemaDdl");
    const canDdl = await canRunDdl();
    eq(canDdl, false, "uygulama rolu DDL yetkisi YOK (guard doğru karar veriyor)");

    const cases: [string, () => Promise<unknown>][] = [
      ["tenantRepo.ensureTenantSchema", async () => (await import("../src/lib/server/tenantRepo")).ensureTenantSchema()],
      ["membershipRepo.ensureMembershipSchema", async () => (await import("../src/lib/server/membershipRepo")).ensureMembershipSchema()],
      ["privacyRepo.ensurePrivacyIndexes", async () => (await import("../src/lib/server/privacyRepo")).ensurePrivacyIndexes()],
      ["auditDeliveryRepo.ensureDeliveryTable", async () => (await import("../src/lib/server/auditDeliveryRepo")).ensureDeliveryTable()],
      ["batchImportRepo.ensureBatchQueueTable", async () => (await import("../src/lib/server/batchImportRepo")).ensureBatchQueueTable()],
      ["cstoreRepo.ensureCstoreTable", async () => (await import("../src/lib/server/cstoreRepo")).ensureCstoreTable()],
      ["dimseRepo.ensureRetrievalTable", async () => (await import("../src/lib/server/dimseRepo")).ensureRetrievalTable()],
      ["resultRepo.ensureResultTable", async () => (await import("../src/lib/server/resultRepo")).ensureResultTable()],
      ["stowQueueRepo.ensureStowQueueTable", async () => (await import("../src/lib/server/stowQueueRepo")).ensureStowQueueTable()],
      ["ssoSchema.ensureSsoSessionColumns", async () => (await import("../src/lib/server/ssoSchema")).ensureSsoSessionColumns()],
      ["erasureSchema.ensureErasureVerifyColumns", async () => (await import("../src/lib/server/erasureSchema")).ensureErasureVerifyColumns()],
      ["emailIdentityRepo.getUserEmail (sütun hazırlığı)", async () => (await import("../src/lib/server/emailIdentityRepo")).getUserEmail(uid)],
      ["adtRepo.legacyIds (emekli kimlik tablosu)", async () => (await import("../src/lib/server/adtRepo")).legacyIds({ mode: "tum" }, 5)],
    ];
    for (const [name, run] of cases) {
      let err: unknown = null;
      try { await run(); } catch (e) { err = e; }
      ok(err === null, `${name}: yetkisiz rolde istisna atmıyor${err ? ` (${(err as Error).message.slice(0, 120)})` : ""}`);
    }

    const ldap = await (await import("../src/lib/server/ldapSchema")).ensureLdapColumn();
    eq(ldap, true, "ldapSchema.ensureLdapColumn: yetki yoksa şemayı kurulu varsayıp true döner");

    const { audit } = await import("../src/lib/server/audit");
    let auditErr: unknown = null;
    try { await audit({ id: null, username: "ddl-probe" }, "ddl.probe", "test", "1", {}); } catch (e) { auditErr = e; }
    ok(auditErr === null, "audit(): trigger kurulamasa da kayıt yazılabiliyor");

    await owner.query("delete from users where id = $1", [uid]);
  } finally {
    const cleanup = new Client({ connectionString: ownerUrl });
    try {
      await cleanup.connect();
      if (prepared) {
        await cleanup.query("select pg_terminate_backend(pid) from pg_stat_activity where usename = $1", [ROLE]);
        await cleanup.query(`DROP OWNED BY ${ROLE}`);
        await cleanup.query(`DROP ROLE IF EXISTS ${ROLE}`);
      }
    } catch { /* zararsız */ }
    finally {
      await cleanup.end().catch(() => undefined);
      await owner.end().catch(() => undefined);
    }
  }
}

void main().then(() => {
  if (failed > 0) { console.error(`\n${failed} test başarısız`); process.exit(1); }
  console.log("\nDDL guard (sahip olmayan rol) testleri geçti");
  process.exit(0);
}).catch((e) => {
  console.error("DDL guard testi beklenmeyen hata:", e);
  process.exit(1);
});
