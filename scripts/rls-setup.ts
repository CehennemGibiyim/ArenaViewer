/**
 * RLS kurulumu ve denetimi (üretim tarifinin betiği).
 *
 * Neden ayrı betik: politika DDL'i **tablo sahibi** (ya da süper kullanıcı)
 * ister; uygulama ise RLS'i gerçekten uygulayan **sahip olmayan** rolle
 * bağlanmalıdır. Bu iki rol ayrımı belgelenmeli ve ölçülmelidir — "kurdum"
 * demek yetmez, "uygulama rolü politikayı atlıyor mu" sorusu yanıtlanmalıdır.
 *
 * Politika SQL'i `src/lib/tenantRlsSql.ts` içinden gelir: testler, sunucu
 * modülü ve bu betik **aynı** metni kullanır.
 *
 * Aynı nedenle kurum bütünlüğü (`reports.org` tetikleyicisi + bileşik anahtar) ve
 * denetim defteri koruması da burada kurulur (`src/lib/ownerSchemaSql.ts`):
 * uygulama rolü DDL yapamaz, `drizzle-kit push` ise bunları taşımaz ve anahtarı
 * her koşuda düşürür. Bu yüzden betik **her push'tan sonra** çalışmalıdır.
 *
 * Kullanım:
 *   npm run db:rls            # bütünlüğü ve politikayı kur (TENANT_RLS=force|on)
 *   npm run db:rls:check      # yalnız denetle (kurulum yapmaz)
 *   npm run db:rls:drop       # politikayı kaldır (geri dönüş)
 *
 * Ortam:
 *   DATABASE_URL_OWNER  DDL için sahip/süper kullanıcı bağlantısı (yoksa DATABASE_URL)
 *   TENANT_RLS          force (önerilen) | on | kapalı
 *   TENANT_APP_ROLE     uygulama rolü (varsayılan: DATABASE_URL içindeki kullanıcı)
 *
 * Çıkış kodları: 0 = etkin, 1 = etkin DEĞİL (uygulama rolü atlıyor / politika eksik),
 * 2 = yapılandırma ya da yetki hatası. Sessizce "tamam" denmez.
 */
import pg from "pg";
import { auditGuardDdl, OWNER_OBJECTS_SQL, tenantIntegrityDdl } from "../src/lib/ownerSchemaSql";
import { RLS_ORG_TABLES, RLS_POLICY_NAME, RLS_TABLES, rlsDdl, tenantRlsMode, type TenantRlsMode } from "../src/lib/tenantRlsSql";

const args = new Set(process.argv.slice(2));
const CHECK = args.has("--check");
const DROP = args.has("--drop");

const ownUrl = process.env.DATABASE_URL_OWNER || process.env.DATABASE_URL;
const appUrl = process.env.DATABASE_URL || "";
if (!ownUrl) {
  console.error("DATABASE_URL_OWNER (ya da DATABASE_URL) gerekli.");
  process.exit(2);
}

function roleOf(conn: string): string {
  try {
    return decodeURIComponent(new URL(conn).username || "");
  } catch {
    return "";
  }
}
const appRole = process.env.TENANT_APP_ROLE || roleOf(appUrl) || roleOf(ownUrl);

interface Row { [k: string]: unknown }
const client = new pg.Client({ connectionString: ownUrl });

/**
 * Politika `org` sütununa dayanır. Sütun yoksa `CREATE POLICY` anlaşılmaz bir
 * hatayla düşer; önce **açık** bir yönerge verelim (göç: `db:migrate:org-uid`).
 */
async function missingOrgColumns(): Promise<string[]> {
  const rows = ((await client.query(`
    select c.relname as t from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relname = any($1::text[])
      and not exists (select 1 from information_schema.columns col
                      where col.table_schema = 'public' and col.table_name = c.relname and col.column_name = 'org')`,
    [RLS_ORG_TABLES as unknown as string[]])).rows) as { t: string }[];
  return rows.map((r) => r.t);
}

/** Veritabanında gerçekten var olan kapsam tabloları (çalışma anında açılanlar için). */
async function presentTables(): Promise<Set<string>> {
  const rows = ((await client.query(
    `select c.relname as t from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'public' and c.relkind in ('r','p') and c.relname = any($1::text[])`,
    [[...RLS_TABLES]],
  )).rows) as { t: string }[];
  return new Set(rows.map((r) => r.t));
}

/** Sahip rolle kurulması gereken nesnelerden eksik olanlar (Türkçe adlarıyla). */
async function missingOwnerObjects(): Promise<string[]> {
  const r = (await client.query(OWNER_OBJECTS_SQL)).rows[0] as Record<string, boolean>;
  return [
    r.reports_trigger ? "" : "reports.org tetikleyicisi (reports_org_sync_trg)",
    r.reports_fk ? "" : "rapor → çalışma kurum anahtarı (reports_org_study_fk)",
    r.studies_unique ? "" : "studies(org, id) tekil dizini (studies_org_id_uq)",
    r.audit_guard ? "" : "denetim defteri koruması (audit_logs_guard)",
  ].filter(Boolean);
}

async function state() {
  const who = (await client.query(
    "select current_user as u, (select rolsuper from pg_roles where rolname = current_user) as s",
  )).rows[0] as { u: string; s: boolean };
  const tables = ((await client.query(`
    select c.relname as table_name, c.relrowsecurity as enabled, c.relforcerowsecurity as forced,
           pg_get_userbyid(c.relowner) as owner,
           exists (select 1 from pg_policies p where p.schemaname='public' and p.tablename=c.relname
                    and p.policyname=$1) as policy
      from pg_class c join pg_namespace n on n.oid = c.relnamespace
     where n.nspname='public' and c.relname = any($2)
     order by c.relname`, [RLS_POLICY_NAME, [...RLS_TABLES]])).rows as Row[]).map((r) => ({
    table: String(r.table_name),
    enabled: r.enabled === true,
    forced: r.forced === true,
    owner: String(r.owner),
    policy: r.policy === true,
  }));
  const role = (await client.query(
    "select rolname, rolsuper from pg_roles where rolname = $1", [appRole],
  )).rows[0] as { rolname: string; rolsuper: boolean } | undefined;
  return { who, tables, role };
}

function verdict(s: Awaited<ReturnType<typeof state>>): string[] {
  const problems: string[] = [];
  for (const t of s.tables) {
    if (!t.policy) problems.push(`${t.table}: politika yok`);
    else if (!t.enabled) problems.push(`${t.table}: RLS kapalı`);
  }
  if (!s.role) problems.push(`uygulama rolü '${appRole}' yok`);
  else if (s.role.rolsuper) problems.push(`uygulama rolü '${appRole}' SÜPER kullanıcı — RLS'i atlar`);
  else {
    for (const t of s.tables) {
      if (t.owner === appRole && !t.forced) problems.push(`${t.table}: uygulama rolü tablo sahibi ve FORCE yok — RLS'i atlar`);
    }
  }
  return problems;
}

function summarize(s: Awaited<ReturnType<typeof state>>): void {
  console.log(`DDL bağlantısı: ${s.who.u}${s.who.s ? " (süper kullanıcı)" : ""}`);
  for (const t of s.tables) {
    console.log(`  ${t.table}: politika=${t.policy ? "var" : "YOK"} etkin=${t.enabled ? "evet" : "hayır"} ` +
      `force=${t.forced ? "evet" : "hayır"} sahip=${t.owner}`);
  }
  console.log(`Uygulama rolü: ${s.role ? `${s.role.rolname}${s.role.rolsuper ? " (süper: atlar)" : ""}` : "yok"}`);
}

async function main(): Promise<number> {
  await client.connect();
  const mode: TenantRlsMode = tenantRlsMode(process.env);
  // Sahip süper kullanıcı değilse FORCE'lu politika ona da uygulanır; kapsam
  // yazılmazsa aşağıdaki doldurma sorgusu hiçbir satırı görmezdi.
  await client.query("select set_config('app.mode', 'tum', false)");

  if (DROP) {
    for (const t of RLS_TABLES) {
      await client.query(`ALTER TABLE ${t} NO FORCE ROW LEVEL SECURITY`);
      await client.query(`DROP POLICY IF EXISTS ${RLS_POLICY_NAME} ON ${t}`);
      await client.query(`ALTER TABLE ${t} DISABLE ROW LEVEL SECURITY`);
    }
    console.log("RLS politikası kaldırıldı (garanti yeniden uygulama katmanında).");
    return 0;
  }

  if (!CHECK) {
    if (mode === "kapali") {
      console.error("TENANT_RLS boş/geçersiz — kurmak için TENANT_RLS=force (ya da on) verin.");
      return 2;
    }
    const missing = await missingOrgColumns();
    if (missing.length) {
      console.error(
        `HATA şema hazır değil: 'org' sütunu olmayan tablo(lar): ${missing.join(", ")}.\n` +
          "Önce göçü çalıştırın (sahip rol): npm run db:migrate:org-uid",
      );
      return 2;
    }
    const present = await presentTables();
    if (!present.has("studies") || !present.has("reports")) {
      console.error("HATA şema kurulu değil: studies/reports tablosu yok. Önce (sahip rolle): npx drizzle-kit push --config=drizzle.config.ts && npm run db:check");
      return 2;
    }
    for (const stmt of [...tenantIntegrityDdl(), ...auditGuardDdl()]) await client.query(stmt);
    console.log("Kurum bütünlüğü ve denetim defteri koruması kuruldu.");
    // Çalışma anında oluşan tablolar henüz yok olabilir: sessizce atlanmaz.
    const skip = RLS_TABLES.filter((t) => !present.has(t));
    for (const t of RLS_TABLES) {
      if (!present.has(t)) continue;
      for (const stmt of rlsDdl(t, mode)) await client.query(stmt);
      // `rlsDdl` zorla modunda FORCE ekler; politika modunda açıkça kaldırılır.
      if (mode !== "zorla") await client.query(`ALTER TABLE ${t} NO FORCE ROW LEVEL SECURITY`);
    }
    console.log(`Politika kuruldu (${mode === "zorla" ? "FORCE" : "politika"}, ${present.size}/${RLS_TABLES.length} tablo).`);
    if (skip.length) {
      console.log(`ATLANDI henüz oluşmamış tablolar: ${skip.join(", ")} — ilk kullanımdan sonra tekrar çalıştırın.`);
    }
    console.log("");
  }

  const s = await state();
  summarize(s);
  const problems = verdict(s);
  // FORCE yalnız **tablo sahibi** rol için zorunludur; sahip olmayan rol FORCE
  // olmadan da politikaya tabidir. `TENANT_RLS=force` istendiği hâlde FORCE yoksa
  // bunu sessizce geçmeyiz: bilgi satırı yazarız (hata değil).
  if (!problems.length && mode === "zorla" && s.tables.some((t) => !t.forced)) {
    console.log(
      "\nNOT: FORCE kapalı. Uygulama rolü tablo sahibi değilse RLS yine uygulanır; " +
        "sahip olacaksa FORCE şart. Kurmak için (sahip rolle): TENANT_RLS=force npm run db:rls",
    );
  }
  const missingObjects = await missingOwnerObjects();
  if (missingObjects.length) {
    console.error(`\nKURUM BÜTÜNLÜĞÜ EKSİK (sahip rolle \`npm run db:rls\` kurar):\n- ${missingObjects.join("\n- ")}`);
    if (!problems.length) return 1;
  }
  if (problems.length) {
    console.error(`\nRLS ETKİN DEĞİL:\n- ${problems.join("\n- ")}`);
    console.error("\nNot: süper kullanıcı RLS'i her zaman atlar. Uygulama, tablo sahibi olmayan " +
      "ayrı bir rolle bağlanmalı (TENANT_RLS=force ya da FORCE'suz sadece politika).");
    return 1;
  }
  console.log("\nRLS etkin: kapsam yazılmadığında kurum tabloları boş döner.");
  return 0;
}

main()
  .then((code) => process.exit(code))
  .catch((e: { code?: string; message?: string }) => {
    console.error(`RLS betiği başarısız${e?.code ? ` (${e.code})` : ""}: ${e?.message ?? String(e)}`);
    if (e?.code === "42501") console.error("Yetki yok: DDL'i tablo sahibi rolle çalıştırın (DATABASE_URL_OWNER).");
    process.exit(2);
  })
  .finally(() => { void client.end().catch(() => undefined); });
