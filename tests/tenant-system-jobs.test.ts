/**
 * **Sistem işleri** RLS altında körleşmiyor mu?
 *
 * Risk: `TENANT_RLS=force` + sahip olmayan rol ile çalışan zamanlanmış işler
 * (kapanış döngüsü taraması, kapanış defteri, anahtar rotasyonu, arşiv) kapsam
 * bildirmezse Postgres **hiç satır** döndürür. Sonuç sessiz: tarama "0 bildirim"
 * der, anahtar rotasyonu "0 kayıt" der — hata yok, iş yok.
 *
 * Kural: bu işler açıkça **sistem kapsamı** (`systemTenantScope()`) kullanır;
 * kullanıcı/istek yolu ise oturum kapsamını kullanır. Bu test ikisini
 * karşılaştırır.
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

const ROLE = "arena_jobs_e2e";
const PASSWORD = `pw-${randomBytes(8).toString("hex")}`;

async function main(): Promise<void> {
  let pgmod: typeof import("pg");
  try {
    pgmod = await import("pg");
  } catch {
    atlandi("sistem işleri: 'pg' yok");
    return;
  }
  const pg = pgmod.default ?? pgmod;
  const ownerUrl = process.env.DATABASE_URL!;
  const owner = new pg.Client({ connectionString: ownerUrl });
  try {
    await owner.connect();
  } catch {
    atlandi("sistem işleri: veritabanına erişilemedi");
    return;
  }

  const tag = randomBytes(3).toString("hex");
  const orgA = `jobs-a-${tag}`;
  const orgB = `jobs-b-${tag}`;
  const uidA = `JOBS-${tag}-a`;
  const uidB = `JOBS-${tag}-b`;
  const notifIds: number[] = [];
  let prepared = false;
  let appPool: { end: () => Promise<void> } | null = null;

  try {
    const me = (await owner.query(
      "select current_user as u, (select rolsuper from pg_roles where rolname = current_user) as s")).rows[0] as { u: string; s: boolean };
    if (!me.s) {
      atlandi(`sistem işleri: '${me.u}' süper kullanıcı değil`);
      return;
    }
    await owner.query(`DO $$ BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '${ROLE}') THEN
        CREATE ROLE ${ROLE} LOGIN PASSWORD '${PASSWORD}';
      END IF;
    END $$`);
    await owner.query(`ALTER ROLE ${ROLE} PASSWORD '${PASSWORD}'`);
    prepared = true;
    await owner.query(`GRANT USAGE ON SCHEMA public TO ${ROLE}`);
    await owner.query(`GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO ${ROLE}`);
    await owner.query(`GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO ${ROLE}`);

    // Politikayı FORCE kur (test sonunda kaldırılır)
    const { rlsDdl, RLS_TABLES } = await import("../src/lib/tenantRlsSql");
    for (const t of RLS_TABLES) {
      for (const stmt of rlsDdl(t, "zorla")) await owner.query(stmt);
    }

    // İki kurumda çalışma + o çalışmalara bağlı bildirim
    for (const [uid, org] of [[uidA, orgA], [uidB, orgB]] as const) {
      await owner.query(
        "insert into studies (study_uid, modality, body_part, series_description, org) values ($1,'CT','CHEST','jobs',$2)",
        [uid, org]);
      const n = await owner.query(
        "insert into notifications (kind, severity, study_uid, message, status) values ('finding','orta',$1,$2,'acik') returning id",
        [uid, `jobs-${uid}`]);
      notifIds.push(n.rows[0].id as number);
    }

    // Uygulama: sahip olmayan rol + FORCE
    const appUrl = new URL(ownerUrl);
    appUrl.username = ROLE;
    appUrl.password = encodeURIComponent(PASSWORD);
    process.env.DATABASE_URL = appUrl.toString();
    process.env.TENANT_ISOLATION = "org";
    process.env.TENANT_FALLBACK = "hicbiri";
    process.env.TENANT_RLS = "force";

    const { pool } = await import("../src/db");
    appPool = pool;
    const { closureLedger } = await import("../src/lib/server/closeLoopSweep");
    const { collectRotationRows } = await import("../src/lib/server/keyRotationRun");
    const { scopeForUser } = await import("../src/lib/server/tenantRepo");

    // 1) Kapsamsız "ham" sorgu: RLS körleştirir (kanıt)
    const raw = await pool.query("select count(*)::int as n from studies");
    eq((raw as unknown as { rows: { n: number }[] }).rows[0].n, 0, "kapsamsız ham sorgu 0 satır görür (RLS etkin)");

    // 2) Kapanış defteri (sistem işi): TÜM kurumların bildirimleri
    const ledgerAll = await closureLedger(Date.now());
    const hasId = (r: string, id: number) => new RegExp(`(^|\\D)${id}(\\D|$)`).test(r);
    const mine = (r: string) => notifIds.some((id) => hasId(r, id));
    ok(notifIds.every((id) => ledgerAll.rows.some((r) => hasId(r, id))),
      `sistem defteri: iki kurumun bildirimleri de görünür (${ledgerAll.rows.length} satır)`);
    ok(ledgerAll.rows.filter(mine).length >= 2, "sistem defteri: iki kurumun satırı da listede");

    // 3) Aynı defter kullanıcı kapsamıyla: yalnız kendi kurumu
    const scopeA = scopeForUser({ org: orgA });
    const ledgerA = await closureLedger(Date.now(), scopeA);
    const aCount = ledgerA.rows.filter(mine).length;
    eq(aCount, 1, "kullanıcı kapsamı (A): yalnız A'nın bildirimi");

    // 4) Anahtar rotasyonu taraması (sistem işi): iki kurumun çalışması da
    const rowsRot = await collectRotationRows();
    const studyIds = new Set(rowsRot.filter((r) => r.target === "studies").map((r) => r.id));
    const dbIds = (await owner.query(
      "select id from studies where study_uid = any($1::text[])", [[uidA, uidB]])).rows.map((r) => r.id as number);
    ok(dbIds.every((id) => studyIds.has(id)), "anahtar rotasyonu: iki kurumun çalışmaları da tarandı (RLS altında kör değil)");
  } finally {
    const cleanup = new pg.Client({ connectionString: ownerUrl });
    try {
      await cleanup.connect();
      await appPool?.end().catch(() => undefined);
      for (const t of RLS_TABLES_ALL) {
        await cleanup.query(`ALTER TABLE ${t} NO FORCE ROW LEVEL SECURITY`);
      }
      if (notifIds.length) await cleanup.query("delete from notifications where id = any($1::int[])", [notifIds]);
      await cleanup.query("delete from studies where study_uid = any($1::text[])", [[uidA, uidB]]);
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

const RLS_TABLES_ALL = ["studies", "reports", "study_state"] as const;

void main().then(() => {
  if (failed > 0) { console.error(`\n${failed} test başarısız`); process.exit(1); }
  console.log("\nSistem işleri (RLS altında) testleri geçti");
  process.exit(0);
}).catch((e) => {
  console.error("Sistem işleri testi beklenmeyen hata:", e);
  process.exit(1);
});
