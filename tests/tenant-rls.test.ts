/**
 * Satır düzeyi güvenlik (RLS) testleri — 3. adımın **kanıtı**.
 *
 * Kanıtlanan (gerçek PostgreSQL, ayrı ve sahip olmayan bir rolle):
 *  - kapsam yazılmadıysa kurum tabloları **boş** döner (fail-closed),
 *  - `app.mode='org' + app.org=A` yalnız A'nın satırlarını gösterir,
 *  - `include_unassigned='on'` atanmamış (`org=''`) satırları da gösterir,
 *  - `app.mode='tum'` sistem geneli okuma yapar (metrikler, bakım),
 *  - başka kurum adına **yazma** `WITH CHECK` ile reddedilir,
 *
 * Ayrıca saf kararlar: `TENANT_RLS` bayrağı ayrıştırma ve panel satırının
 * "politika yok"u "ok" saymaması.
 *
 * Testler tek bir işlemde çalışır ve **ROLLBACK** ile biter: politikayı kalıcı
 * açmaz (açmak uygulamayı tümüyle kapsam bildirmeye bağımlı kılar).
 * Süper kullanıcı yoksa (SET ROLE yetkisi yoksa) DB bölümü **ATLANDI** der;
 * sahte "geçti" yazılmaz.
 */
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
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

const ROLE = "arena_rls_probe";

async function pureSection(): Promise<void> {
  const { tenantRlsMode, rlsPredicate, rlsDdl, RLS_TABLES, RLS_ORG_TABLES, RLS_CHILD_TABLES, RLS_EXCLUSIONS, rlsPredicateFor } =
    await import("../src/lib/tenantRlsSql");
  const { tenantRlsCheck } = await import("../src/lib/adminHealth");

  const env = (v?: string) => ({ TENANT_RLS: v }) as unknown as NodeJS.ProcessEnv;
  eq(tenantRlsMode(env()), "kapali", "bayrak boş → kapalı");
  eq(tenantRlsMode(env("on")), "politika", "TENANT_RLS=on → politika");
  eq(tenantRlsMode(env("force")), "zorla", "TENANT_RLS=force → zorla");
  eq(tenantRlsMode(env("belki")), "kapali", "bilinmeyen değer → kapalı (kapalı varsayılan)");

  const pred = rlsPredicate();
  ok(pred.includes("current_setting('app.mode', true) = 'tum'"), "politika: global mod açık kapı");
  ok(pred.includes("current_setting('app.org', true)"), "politika: kurum eşleşmesi");
  ok(pred.includes("include_unassigned"), "politika: atanmamış satır bayrağı");
  ok(!pred.includes("TRUE"), "politika: koşulsuz izin yok (fail-closed)");

  const ddl = rlsDdl("studies", "zorla");
  ok(ddl.some((s) => s.includes("ENABLE ROW LEVEL SECURITY")), "DDL: RLS etkinleştirilir");
  ok(ddl.some((s) => s.includes("FORCE ROW LEVEL SECURITY")), "DDL: zorla modunda FORCE");
  ok(ddl.some((s) => s.includes("WITH CHECK")), "DDL: yazma da denetlenir");
  eq(RLS_ORG_TABLES.length, 13, "org sütunlu 13 tablo kapsanır");
  eq(RLS_CHILD_TABLES.length, 6, "ebeveyn kimliğiyle bağlı 6 tablo kapsanır");
  eq(RLS_TABLES.length, 19, `toplam 19 tablo kapsanır (${RLS_TABLES.join(", ")})`);
  ok(RLS_TABLES.includes("study_state"), "study_state politikası da kurulur (ek açıklama/anahtar kesit)");
  ok(RLS_TABLES.includes("cohorts") && RLS_TABLES.includes("dose_records"), "kohort ve doz tabloları kapsamda");
  ok(RLS_TABLES.includes("model_change_requests"), "model onay talepleri kapsamda (a-modelops)");
  ok(RLS_TABLES.includes("report_versions") && RLS_TABLES.includes("stored_files"), "rapor sürümü ve dosya tabloları kapsamda");

  // Çocuk tablo koşulu: ebeveyn kimliğiyle (EXISTS) kuruma bağlanır.
  const child = RLS_CHILD_TABLES.find((c) => c.table === "report_versions")!;
  const childPred = rlsPredicateFor("report_versions");
  ok(childPred.includes("EXISTS") && childPred.includes("p.id = report_versions.report_id"),
    "çocuk politika: ebeveyn kimliği üzerinden EXISTS");
  ok(childPred.includes("current_setting('app.mode', true) = 'tum'"), "çocuk politika: global mod açık kapı");
  ok(rlsDdl(child.table, "zorla").some((x) => x.includes("FORCE ROW LEVEL SECURITY")), "çocuk DDL: FORCE");
  let threw = false;
  try { rlsPredicateFor("olmayan_tablo"); } catch { threw = true; }
  ok(threw, "kapsam dışı tablo için politika üretilmez (gürültüsüz varsayım yok)");

  // Gerekçeli muafiyetler: sessiz muafiyet yok.
  ok(!!RLS_EXCLUSIONS.user_memberships, "user_memberships muafiyeti gerekçeli (auth çıkmaz sokağı)");
  ok(!!RLS_EXCLUSIONS.share_links, "share_links muafiyeti gerekçeli (jetonla kapsamsız erişim)");
  ok(!RLS_TABLES.some((t) => t in RLS_EXCLUSIONS), "kapsam ve muafiyet listeleri çakışmaz");
  ok(Object.values(RLS_EXCLUSIONS).every((v) => v.length > 20), "her muafiyetin okunur gerekçesi var");

  // Şema bekçisi: `org` sütunu taşıyan her tablo ya kapsamda ya gerekçeli listede.
  const schemaSrc = readFileSync(join(__dirname, "..", "src/db/schema.ts"), "utf8");
  const tables: { name: string; i: number }[] = [];
  for (const m of schemaSrc.matchAll(/pgTable\(\s*"([^"]+)"/g)) tables.push({ name: m[1], i: m.index ?? 0 });
  const orgTables = [...schemaSrc.matchAll(/org: text\("org"\)/g)].map((m) => {
    const before = tables.filter((t) => t.i < (m.index ?? 0));
    return before[before.length - 1]?.name ?? "?";
  });
  // `measurement_history` de org sütunu taşır (t-privacy) ama RLS yerine
  // **uygulama katmanında** kapsanır (gerekçe `RLS_EXCLUSIONS`ta): satır sahibi
  // hasta numarasıyla belirsizdi, politika iki kurumun aynı hastasını ayıramaz.
  // `ai_model_registry`/`ai_model_runs` da org taşır ama platform satırları
  // (org="") herkesçe okunur; tek-kurum politikası uygulanmaz (a-modelops).
  eq(orgTables.length, 20, `şemada 20 org sütunlu tablo var (${orgTables.join(", ")})`);
  ok(orgTables.includes("measurement_history"), "ölçüm geçmişi org sütunu taşır (t-privacy)");
  ok(orgTables.includes("ai_model_registry") && orgTables.includes("ai_model_runs"), "model kayıt/koşu tabloları org taşır (a-modelops)");
  ok(!!RLS_EXCLUSIONS.ai_model_registry && !!RLS_EXCLUSIONS.ai_model_runs, "model tabloları gerekçeli muafiyette (platform satırları görünür)");
  const uncovered = orgTables.filter((t) => !RLS_TABLES.includes(t) && !(t in RLS_EXCLUSIONS));
  eq(uncovered, [], "org sütunlu her tablo kapsamda ya da gerekçeli muafiyette");
  const bogus = [...RLS_TABLES].filter((t) => !tables.some((x) => x.name === t));
  eq(bogus, [], "kapsam listesindeki her tablo şemada var");
  eq(RLS_ORG_TABLES.filter((t) => !tables.some((x) => x.name === t)), [], "org kapsamı şemayla uyumlu");

  // Panel satırı: politika yokken "ok" DENMEZ.
  const yok = tenantRlsCheck(null);
  eq(yok.level, "uyari", "sağlık: okunamazsa uyarı");
  const kapali = tenantRlsCheck({
    mode: "kapali", currentUser: "app", superuser: false, bypassed: false,
    tables: RLS_TABLES.map((table) => ({ table, enabled: false, forced: false, policy: false, owner: "postgres" })),
  });
  eq(kapali.level, "bilgi", "sağlık: politika yoksa 'bilgi' (ok değil)");
  ok(kapali.hint.includes("uygulama katmanında"), "sağlık: politika yokken garanti katmanı yazılır");

  const acikAmaSuper = tenantRlsCheck({
    mode: "politika", currentUser: "postgres", superuser: true, bypassed: true,
    tables: RLS_TABLES.map((table) => ({ table, enabled: true, forced: false, policy: true, owner: "postgres" })),
  });
  eq(acikAmaSuper.level, "uyari", "sağlık: süper kullanıcı politikayı atlıyorsa uyarı");
  ok(acikAmaSuper.value.includes("atlıyor"), "sağlık: atlama açıkça yazılır");

  const etkin = tenantRlsCheck({
    mode: "zorla", currentUser: "arena_app", superuser: false, bypassed: false,
    tables: RLS_TABLES.map((table) => ({ table, enabled: true, forced: true, policy: true, owner: "postgres" })),
  });
  eq(etkin.level, "ok", "sağlık: politika etkin ve rol atlamıyorsa ok");

  const eksik = tenantRlsCheck({
    mode: "on" as "politika", currentUser: "arena_app", superuser: false, bypassed: false,
    tables: [{ table: "studies", enabled: true, forced: false, policy: true, owner: "postgres" },
      { table: "reports", enabled: false, forced: false, policy: false, owner: "postgres" }],
  });
  eq(eksik.level, "kritik", "sağlık: bayrak açık ama politika eksikse kritik");
}

async function dbSection(): Promise<void> {
  let client: import("pg").Client;
  try {
    const { Client } = await import("pg");
    client = new Client({ connectionString: process.env.DATABASE_URL });
    await client.connect();
    await client.query("select 1 from studies limit 1");
  } catch {
    atlandi("RLS politikası (gerçek PostgreSQL gerekli)");
    return;
  }
  const c = client;
  const tag = randomBytes(4).toString("hex");
  let roleCreated = false;
  try {
    const me = (await c.query(
      "select current_user as u, (select rolsuper from pg_roles where rolname = current_user) as s")).rows[0] as { u: string; s: boolean };
    if (!me.s) {
      atlandi(`RLS politikası: '${me.u}' süper kullanıcı değil (SET ROLE ile ayrı rol denenemez)`);
      return;
    }

    await c.query(`DO $$ BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '${ROLE}') THEN CREATE ROLE ${ROLE} NOLOGIN; END IF;
    END $$`);
    roleCreated = true;
    await c.query(`GRANT USAGE ON SCHEMA public TO ${ROLE}`);
    await c.query(`GRANT SELECT, INSERT, UPDATE, DELETE ON studies, reports, cohorts, stored_files TO ${ROLE}`);
    await c.query(`GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO ${ROLE}`);

    await c.query("BEGIN");
    // Örnek satırlar: A, B ve atanmamış (''). Sahip (postgres) yazar → RLS'siz.
    const uid = (k: string) => `RLS-TEST-${tag}-${k}`;
    for (const [k, org] of [["a", "RLS-A"], ["b", "RLS-B"], ["n", ""]] as const) {
      await c.query(
        `insert into studies (study_uid, modality, body_part, series_description, org) values ($1,'CT','CHEST','rls', $2)`,
        [uid(k), org]);
    }
    await c.query(`insert into reports (study_id, org) select id, org from studies where study_uid like $1`, [`RLS-TEST-${tag}-%`]);
    // org sütunlu ikinci tablo (cohorts) + çocuk tablo (stored_files, ebeveyn: studies)
    await c.query(
      `insert into cohorts (name, definition, org) values ($1, '{}', 'RLS-A'), ($2, '{}', 'RLS-B')`,
      [`rls-${tag}-a`, `rls-${tag}-b`]);
    const studyIds = Object.fromEntries(
      ((await c.query(`select id, study_uid from studies where study_uid like $1`, [`RLS-TEST-${tag}-%`])).rows as { id: number; study_uid: string }[])
        .map((r) => [r.study_uid.slice(-1), r.id]));
    await c.query(
      `insert into stored_files (study_id, name, size, path, sha256) values ($1,'a.dcm',1,'/tmp/a.dcm','x'), ($2,'b.dcm',1,'/tmp/b.dcm','x')`,
      [studyIds.a, studyIds.b]);

    const { rlsDdl } = await import("../src/lib/tenantRlsSql");
    for (const t of ["studies", "reports", "cohorts", "stored_files"] as const) {
      for (const stmt of rlsDdl(t, "politika")) await c.query(stmt);
    }

    await c.query(`SET LOCAL ROLE ${ROLE}`);
    const count = async (table: string) => (await c.query(`select count(*)::int as n from ${table}`)).rows[0].n as number;
    const setScope = async (mode: string, org: string, unassigned: "on" | "off") => {
      await c.query("select set_config('app.mode',$1,true), set_config('app.org',$2,true), set_config('app.include_unassigned',$3,true)",
        [mode, org, unassigned]);
    };

    // 1) Kapsam hiç yazılmadı → hiçbir satır (fail-closed).
    eq({ studies: await count("studies"), reports: await count("reports") }, { studies: 0, reports: 0 },
      "fail-closed: kapsam yokken studies ve reports BOŞ");

    // 2) Kurum kapsamı: yalnız A.
    await setScope("org", "RLS-A", "off");
    eq(await count("studies"), 1, "org=A → yalnız A'nın çalışması görünür");
    eq(await count("reports"), 1, "org=A → yalnız A'nın raporu görünür");
    const visible = (await c.query("select org from studies")).rows.map((r) => r.org);
    eq(visible, ["RLS-A"], "görünen satırın kurumu A");

    // 3) Atanmamışlar dahil.
    await setScope("org", "RLS-A", "on");
    eq(await count("studies"), 2, "atanmamış dahil → A + org='' ");

    // 4) Sistem geneli.
    await setScope("tum", "", "off");
    eq(await count("studies"), 3, "mode=tum → tüm kurumlar (metrik/bakım yolu)");

    // 6) Kapsam 'org' ama kurum boş → yalnız atanmamış satır (uydurma genişleme yok).
    await setScope("org", "", "off");
    eq(await count("studies"), 1, "org='' kapsamı → yalnız atanmamış satırlar (1)");

    // 5) Başka kurum adına yazma reddedilir. Hata işlemi iptal ettiği için
    //    SAVEPOINT ile sarılır (yoksa sonraki komutlar 25P02 verir).
    await setScope("org", "RLS-A", "off");
    await c.query("SAVEPOINT yazma");
    let rejected = false;
    let code = "";
    try {
      await c.query(
        `insert into studies (study_uid, modality, body_part, series_description, org) values ($1,'CT','CHEST','x','RLS-B')`,
        [`RLS-TEST-${tag}-hack`]);
    } catch (e) {
      rejected = true;
      code = (e as { code?: string }).code ?? "";
      await c.query("ROLLBACK TO SAVEPOINT yazma");
    }
    ok(rejected && code === "42501", `WITH CHECK: A kapsamında B'ye yazma reddedildi (kod ${code || "yok"})`);

    // İzolasyon bozulmadı: aynı kapsamda yazma sayısı hâlâ A'ya ait.
    eq(await count("studies"), 1, "reddedilen yazmadan sonra kapsam bozulmadı");

    // 6) Kapsam genişledi: org sütunlu tablo (cohorts) ve çocuk tablo
    //    (stored_files → studies) aynı garantiyi taşır.
    await setScope("org", "RLS-A", "off");
    eq({ cohorts: await count("cohorts"), stored_files: await count("stored_files") },
      { cohorts: 1, stored_files: 1 }, "org=A → kohort ve dosya yalnız A'nın");
    await setScope("tum", "", "off");
    eq({ cohorts: await count("cohorts"), stored_files: await count("stored_files") },
      { cohorts: 2, stored_files: 2 }, "mode=tum → kohort ve dosya tümü");
    await setScope("org", "RLS-B", "off");
    eq(await count("stored_files"), 1, "org=B → yalnız B'nin dosyası (çocuk tablo ebeveynden miras)");

    // Çocuk tabloya başka kurumun çalışması için **yazma** reddedilir.
    await setScope("org", "RLS-A", "off");
    await c.query("SAVEPOINT yazma2");
    let childRejected = false;
    let childCode = "";
    try {
      await c.query(
        `insert into stored_files (study_id, name, size, path, sha256) values ($1,'hack.dcm',1,'/tmp/hack.dcm','x')`,
        [studyIds.b]);
    } catch (e) {
      childRejected = true;
      childCode = (e as { code?: string }).code ?? "";
      await c.query("ROLLBACK TO SAVEPOINT yazma2");
    }
    ok(childRejected && childCode === "42501", `çocuk tablo WITH CHECK: B'nin çalışmasına dosya yazılamaz (kod ${childCode || "yok"})`);

    // Kapsamsız kohort/dosya sorgusu da boş döner.
    await c.query("select set_config('app.mode','',true), set_config('app.org','',true)");
    eq({ cohorts: await count("cohorts"), stored_files: await count("stored_files") },
      { cohorts: 0, stored_files: 0 }, "kapsam temizlendiğinde yeni tablolar da BOŞ (fail-closed)");
  } finally {
    try { await c.query("ROLLBACK"); } catch { /* işlem yoksa zararsız */ }
    if (roleCreated) {
      // Rol gerçek veritabanında kalmasın: yetkileri geri al, rolü düşür.
      try {
        await c.query(`REVOKE ALL ON studies, reports, cohorts, stored_files FROM ${ROLE}`);
        await c.query(`REVOKE USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public FROM ${ROLE}`);
        await c.query(`REVOKE USAGE ON SCHEMA public FROM ${ROLE}`);
        await c.query(`DROP ROLE ${ROLE}`);
      } catch { /* başka test aynı rolü kullanıyorsa sorun değil */ }
    }
    await c.end().catch(() => undefined);
  }
}

void pureSection().then(() => dbSection()).then(async () => {
  // TENANT_RLS kapalıyken kurulumun hiçbir şey değiştirmediğini doğrula
  // (kalıcı politika açmadan).
  const { ensureTenantRls } = await import("../src/lib/server/tenantRls");
  const r = await ensureTenantRls({} as unknown as NodeJS.ProcessEnv);
  eq({ applied: r.applied, mode: r.mode }, { applied: false, mode: "kapali" }, "bayrak kapalıyken RLS kurulumu iş yapmaz");
  if (failed > 0) { console.error(`\n${failed} test başarısız`); process.exit(1); }
  console.log("\nKurum RLS testleri geçti");
  process.exit(0);
});
