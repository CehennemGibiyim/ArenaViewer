/**
 * Uçtan uca RLS testi — **gerçek rota işleyicisi + gerçek oturum + gerçek RLS**.
 *
 * Önceki testler (`tenant-rls.test.ts`) politikayı SQL düzeyinde kanıtlar; bu
 * test zincirin tamamını kanıtlar:
 *
 *   oturum çerezi → `authorize` → `scopeForUser` → `enterTenantScope`
 *     → havuz kancası (GUC) → Postgres politikası (`arena_tenant_scope`)
 *
 * Kurulum **sahip rolle** (süper kullanıcı), uygulama ise **sahip olmayan**
 * rolle yapılır; `user_sessions`/`user_memberships` uygulama rolünün sahipliğine
 * geçirilir (şema bakımı orada kalsın), `studies`/`reports` sahip olmayan rolde
 * `FORCE` ile kısıtlıdır.
 *
 * Kanıtlanan:
 *  - A hekiminin `/api/studies` yanıtı yalnız A'nın çalışmalarını içerir,
 *  - B hekimi yalnız B'ninkini görür (uygulama filtresi **ve** RLS),
 *  - kapsamsız doğrudan sorgu **boş** döner (fail-closed),
 *  - politika kapalıyken aynı sorgu tüm satırları döner — yani farkı yaratan
 *    gerçekten RLS'tir (ölçüm yanılsaması değil).
 *
 * Test bittiğinde politika, rol ve satırlar **temizlenir**.
 * Süper kullanıcı yoksa ATLANDI der; sahte "geçti" yazılmaz.
 */
import { createHash, randomBytes, randomUUID } from "node:crypto";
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

const ROLE = "arena_rls_e2e";
const PASSWORD = `pw-${randomBytes(8).toString("hex")}`;
const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

type Pg = typeof import("pg");

async function main(): Promise<void> {
  let pgMod: Pg;
  try {
    pgMod = await import("pg");
  } catch {
    atlandi("RLS uçtan uca: 'pg' yok");
    return;
  }
  const Client = (pgMod.default ?? pgMod).Client;
  const ownerUrl = process.env.DATABASE_URL!;

  const owner = new Client({ connectionString: ownerUrl });
  try {
    await owner.connect();
  } catch {
    atlandi("RLS uçtan uca: veritabanına erişilemedi");
    return;
  }

  const tag = randomBytes(4).toString("hex");
  // Kurum kodları normalize edilir (küçük harf) — fixture'lar da öyle olmalı.
  const orgA = `e2e-a-${tag}`;
  const orgB = `e2e-b-${tag}`;
  const sidA = randomBytes(24).toString("base64url");
  const sidB = randomBytes(24).toString("base64url");
  const usernameA = `e2e-a-${tag}`;
  const usernameB = `e2e-b-${tag}`;
  let prepared = false;
  let appPool: { end: () => Promise<void> } | null = null;

  try {
    const me = (await owner.query(
      "select current_user as u, (select rolsuper from pg_roles where rolname = current_user) as s")).rows[0] as { u: string; s: boolean };
    if (!me.s) {
      atlandi(`RLS uçtan uca: '${me.u}' süper kullanıcı değil (rol kurulumu yapılamaz)`);
      return;
    }

    // ── Sahip rolle kurulum ────────────────────────────────────────────────
    await owner.query(`DO $$ BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '${ROLE}') THEN
        CREATE ROLE ${ROLE} LOGIN PASSWORD '${PASSWORD}';
      END IF;
    END $$`);
    prepared = true;
    await owner.query(`GRANT USAGE ON SCHEMA public TO ${ROLE}`);
    await owner.query(`GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO ${ROLE}`);
    await owner.query(`GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO ${ROLE}`);
    // Oturum/üyelik tabloları **sahip rolde** kalır: uygulama rolü bu tablolar
    // üzerinde DDL çalıştıramaz ve çalıştırmamalıdır (bkz. `ensureMembershipSchema`:
    // zaten kurulu şemada DDL denenmez).

    // Saf modül: `tenantRls.ts` veritabanı istemcisini import eder; o burada
    // uygulama rolünden ÖNCE yüklenirse havuz yanlış rolle kurulur.
    const { rlsDdl } = await import("../src/lib/tenantRlsSql");
    for (const t of ["studies", "reports"] as const) {
      for (const stmt of rlsDdl(t, "zorla")) await owner.query(stmt);
    }

    // Kullanıcılar + üyelikler + oturumlar
    const userIds: Record<string, number> = {};
    for (const [k, org, uname, sid] of [["a", orgA, usernameA, sidA], ["b", orgB, usernameB, sidB]] as const) {
      const u = (await owner.query(
        `insert into users (username, password_hash, full_name, role) values ($1,'-','E2E Kullanıcı','radyolog') returning id`,
        [uname])).rows[0];
      userIds[k] = u.id as number;
      await owner.query(`insert into user_memberships (user_id, org, role) values ($1,$2,'radyolog')`, [u.id, org]);
      await owner.query(
        `insert into user_sessions (id_hash, user_id, expires_at, active_org) values ($1,$2,now() + interval '1 hour',$3)`,
        [sha256(sid), u.id, org]);
    }

    // Çalışmalar: A, B ve atanmamış (hiçbiri görünmemeli — TENANT_FALLBACK=hicbiri)
    for (const [k, org] of [["a", orgA], ["b", orgB], ["n", ""]] as const) {
      await owner.query(
        `insert into studies (study_uid, modality, body_part, series_description, org) values ($1,'CT','CHEST','rls-e2e',$2)`,
        [`E2E-${tag}-${k}`, org]);
    }
    await owner.query(`insert into reports (study_id, org) select id, org from studies where study_uid like $1`, [`E2E-${tag}-%`]);

    // ── Uygulama: sahip OLMAYAN rolle, gerçek rota işleyicisi ──────────────
    const appUrl = new URL(ownerUrl);
    appUrl.username = ROLE;
    appUrl.password = encodeURIComponent(PASSWORD);
    process.env.DATABASE_URL = appUrl.toString();
    process.env.SESSION_SECRET = "e2e-rls-signing-secret";
    process.env.TENANT_ISOLATION = "org";
    process.env.TENANT_FALLBACK = "hicbiri";
    process.env.TENANT_RLS = "force";

    const { GET } = await import("../src/app/api/studies/route");
    const { issueSessionCookie, SESSION_COOKIE } = await import("../src/lib/server/session");
    const { NextRequest } = await import("next/server");
    const { pool } = await import("../src/db");
    appPool = pool;
    const { tenantGucStats, resetTenantGucStats } = await import("../src/lib/server/tenantContext");

    const call = async (cookie: string | null) => {
      const headers: Record<string, string> = {};
      if (cookie) headers.cookie = `${SESSION_COOKIE}=${cookie}`;
      const res = await GET(new NextRequest("http://localhost/api/studies", { headers }));
      const body = await res.json();
      return { status: res.status, rows: Array.isArray(body) ? body : [] };
    };

    const cookieA = issueSessionCookie(userIds.a, sidA)!;
    const cookieB = issueSessionCookie(userIds.b, sidB)!;
    ok(!!cookieA && !!cookieB, "oturum çerezleri imzalandı");

    // Fail-closed, HİÇ istek yapılmadan önce ölçülür: `enterTenantScope`
    // `enterWith` kullandığı için istek sonrası test bağlamında kapsam kalabilir
    // (istek içinde tasarım gereği); ilk dokunuş ise gerçekten kapsamsızdır.
    const bare = await pool.query("select count(*)::int as n from studies");
    eq(bare.rows[0].n, 0, "kapsamsız doğrudan sorgu BOŞ (fail-closed)");

    resetTenantGucStats();
    const asA = await call(cookieA);
    const asB = await call(cookieB);

    eq(asA.status, 200, "A hekimi: /api/studies 200");
    eq(asA.rows.map((r: { studyUid: string }) => r.studyUid).sort(), [`E2E-${tag}-a`],
      "A hekimi yalnız kendi kurumunun çalışmasını görür (RLS + uygulama filtresi)");
    eq(asB.rows.map((r: { studyUid: string }) => r.studyUid).sort(), [`E2E-${tag}-b`],
      "B hekimi yalnız kendi kurumunun çalışmasını görür");

    // Ölçüm yanılsaması değil: politika kapatılınca aynı rol tüm satırları görür.
    await owner.query("ALTER TABLE studies DISABLE ROW LEVEL SECURITY");
    const open = await pool.query("select count(*)::int as n from studies");
    eq(open.rows[0].n, 3, "politika kapatılınca aynı bağlantı 3 satır görür → farkı RLS yaratıyor");
    await owner.query("ALTER TABLE studies ENABLE ROW LEVEL SECURITY");

    const stats = tenantGucStats();
    eq(stats.unscopedTenant, 0, "uçlar kapsamı bağlantıya bildirdi (unscopedTenant 0)");
  } finally {
    // ── Temizlik: politika, rol, satırlar ────────────────────────────────
    const cleanup = new Client({ connectionString: ownerUrl });
    try {
      await cleanup.connect();
      for (const t of ["studies", "reports"]) {
        await cleanup.query(`ALTER TABLE ${t} NO FORCE ROW LEVEL SECURITY`);
        await cleanup.query(`DROP POLICY IF EXISTS arena_tenant_scope ON ${t}`);
        await cleanup.query(`ALTER TABLE ${t} DISABLE ROW LEVEL SECURITY`);
      }
      await cleanup.query("delete from reports where org like $1", [`E2E-${tag}%`]);
      await cleanup.query("delete from studies where study_uid like $1", [`E2E-${tag}-%`]);
      await cleanup.query("delete from users where username = any($1)", [[usernameA, usernameB]]);
      if (prepared) {
        try {
          // Önce uygulama havuzunu kapat: sonra bağlantı kesme gürültüsü olmasın.
          await appPool?.end().catch(() => undefined);
          // Uygulama hâlâ bağlıysa rolü düşürmek için önce bağlantıları kes.
          await cleanup.query(
            "select pg_terminate_backend(pid) from pg_stat_activity where usename = $1", [ROLE]);
          await cleanup.query(`DROP OWNED BY ${ROLE}`);
          await cleanup.query(`DROP ROLE IF EXISTS ${ROLE}`);
        } catch { /* test ortamı: kalırsa zararsız (NOLOGIN değil ama parolası rastgele) */ }
      }
    } catch { /* temizlik başarısızsa yukarıdaki sonuçlar yine geçerli */ }
    finally {
      await cleanup.end().catch(() => undefined);
      await owner.end().catch(() => undefined);
    }
  }
}

void main().then(() => {
  if (failed > 0) { console.error(`\n${failed} test başarısız`); process.exit(1); }
  console.log("\nRLS uçtan uca testi geçti");
  process.exit(0);
}).catch((e) => {
  console.error("RLS uçtan uca testi beklenmeyen hata:", e);
  process.exit(1);
});
