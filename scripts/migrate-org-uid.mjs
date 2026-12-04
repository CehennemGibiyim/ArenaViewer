/**
 * Kurum bazlı anahtarlara geçiş:
 *   - `studies`: `UNIQUE (study_uid)` → `UNIQUE (org, study_uid)`
 *   - `study_state`: `org` sütunu + `UNIQUE (org, study_uid, series_key)`
 *     (ek açıklama / anahtar kesit satırları da kuruma bağlanır)
 *
 * Neden: aynı StudyInstanceUID iki kurumda meşru olarak bulunabilir (ortak
 * PACS, aynı incelemenin iki kurumda ayrı okunması). Global benzersizlik
 * ikinci kurumun kaydını `23505` ile engelliyordu.
 *
 * Betik **sahip rolle** çalıştırılır (DDL). Idempotenttir: tekrar çalışması
 * zarar vermez. Mevcut veride `(org, study_uid)` çakışması varsa **hiçbir şey
 * değiştirmez** ve çakışanları listeler (sessizce satır silmez).
 *
 *   npm run db:migrate:org-uid
 */
import { Client } from "pg";

const url = process.env.DATABASE_URL ?? "postgresql://postgres:postgres@127.0.0.1:55432/app_db";

async function main() {
  const c = new Client({ connectionString: url });
  await c.connect();
  try {
    const me = (await c.query(
      "select current_user as u, (select rolsuper from pg_roles where rolname = current_user) as s")).rows[0];
    if (!me.s) {
      const can = (await c.query("select has_schema_privilege(current_user,'public','CREATE') as c")).rows[0].c;
      if (!can) {
        console.error(`HATA '${me.u}' şema kuramıyor; bu betik sahip rolle çalıştırılmalı.`);
        process.exitCode = 2;
        return;
      }
    }

    const table = (await c.query("select to_regclass('public.studies') as t")).rows[0].t;
    if (!table) {
      console.log("ATLANDI studies tablosu yok (yeni kurulum: şema `drizzle-kit push` ile gelir).");
      return;
    }

    // 1) Mevcut veride kurum içi çakışma var mı?
    const dups = (await c.query(
      `select org, study_uid, count(*)::int as n from studies group by org, study_uid having count(*) > 1 order by n desc limit 20`)).rows;
    if (dups.length > 0) {
      console.error("HATA aynı kurumda yinelenen study_uid var; hiçbir değişiklik yapılmadı:");
      for (const d of dups) console.error(`  org='${d.org}' uid=${d.study_uid} x${d.n}`);
      console.error("Önce bu satırları birleştirin (ör. ADT birleştirme / elle), sonra betiği tekrar çalıştırın.");
      process.exitCode = 1;
      return;
    }

    // 2) Global benzersizliği kaldır (constraint ya da index biçiminde olabilir).
    let dropped = 0;
    let changed = false;
    const cons = (await c.query(
      `select conname from pg_constraint where conrelid = 'public.studies'::regclass and contype = 'u'
         and pg_get_constraintdef(oid) = 'UNIQUE (study_uid)'`)).rows;
    for (const { conname } of cons) {
      await c.query(`ALTER TABLE public.studies DROP CONSTRAINT "${conname}"`);
      console.log(`kaldırıldı: constraint ${conname}`);
      dropped++; changed = true;
    }
    const idx = (await c.query(
      `select indexname, indexdef from pg_indexes where schemaname = 'public' and tablename = 'studies'
         and indexdef ilike 'CREATE UNIQUE INDEX%' and indexdef ilike '%(study_uid)%'`)).rows;
    for (const { indexname, indexdef } of idx) {
      // (org, study_uid) bileşik indeksi bu kalıba uymaz; yalnız tek sütunlu olanı düşür.
      if (/\((study_uid)\)/.test(indexdef)) {
        await c.query(`DROP INDEX public.${indexname}`);
        console.log(`kaldırıldı: index ${indexname}`);
        dropped++; changed = true;
      }
    }

    // 3) Bileşik benzersizliği kur.
    const exists = (await c.query(
      `select 1 from pg_indexes where schemaname = 'public' and tablename = 'studies' and indexname = 'studies_org_uid_uq'`)).rows.length > 0;
    if (exists) {
      console.log("zaten var: studies_org_uid_uq (org, study_uid)");
    } else {
      await c.query("CREATE UNIQUE INDEX studies_org_uid_uq ON public.studies (org, study_uid)");
      console.log("kuruldu: studies_org_uid_uq (org, study_uid)");
      changed = true;
    }

    // ── study_state: org sütunu + kurum kapsamlı anahtar ────────────────────
    const stateTable = (await c.query("select to_regclass('public.study_state') as t")).rows[0].t;
    if (!stateTable) {
      console.log("ATLANDI study_state tablosu yok.");
    } else {
      const hasOrg = (await c.query(
        `select 1 from information_schema.columns where table_schema='public' and table_name='study_state' and column_name='org'`)).rows.length > 0;
      if (!hasOrg) {
        await c.query("ALTER TABLE public.study_state ADD COLUMN org text NOT NULL DEFAULT ''");
        console.log("kuruldu: study_state.org");
        changed = true;
      }

      // Eski satırları çalışmadan/çalışmalardan türet — yalnız **tek anlamlı**
      // eşleşmede. Aynı UID birden çok kurumdaysa satır atanmamış ('') kalır;
      // sessizce yanlış kuruma bağlanmaz.
      const backfilled = (await c.query(`
        update public.study_state ss set org = m.org
          from (select study_uid, min(org) as org, count(distinct org) as orgs
                  from public.studies where org <> '' group by study_uid) m
         where ss.org = '' and ss.study_uid = m.study_uid and m.orgs = 1
        returning 1`)).rowCount ?? 0;
      if (backfilled > 0) console.log(`dolduruldu: ${backfilled} study_state satırı kuruma bağlandı`);

      const leftover = (await c.query(`select count(*)::int as n from public.study_state where org = ''`)).rows[0].n;
      if (leftover > 0) {
        console.log(`bilgi: ${leftover} study_state satırı atanmamış ('') kaldı (eşleşme tekil değil ya da çalışma yok)`);
      }

      // Kurum içi yinelenen anahtar var mı? Varsa indeks kurulamaz → dur.
      const stateDups = (await c.query(
        `select org, study_uid, series_key, count(*)::int as n from public.study_state
          group by org, study_uid, series_key having count(*) > 1 order by n desc limit 20`)).rows;
      if (stateDups.length > 0) {
        console.error("HATA study_state içinde yinelenen (org, study_uid, series_key) var; indeks kurulmadı:");
        for (const d of stateDups) console.error(`  org='${d.org}' uid=${d.study_uid} seri=${d.series_key} x${d.n}`);
        process.exitCode = 1;
        return;
      }

      const oldStateIdx = (await c.query(
        `select indexname, indexdef from pg_indexes where schemaname='public' and tablename='study_state'`)).rows;
      for (const { indexname, indexdef } of oldStateIdx) {
        if (indexname === "study_state_org_uq") continue;
        if (/\((study_uid), (series_key)\)/.test(indexdef)) {
          await c.query(`DROP INDEX public.${indexname}`);
          console.log(`kaldırıldı: index ${indexname}`);
          changed = true;
        }
      }
      const stateUq = oldStateIdx.some((r) => r.indexname === "study_state_org_uq");
      if (stateUq) {
        console.log("zaten var: study_state_org_uq (org, study_uid, series_key)");
      } else {
        await c.query("CREATE UNIQUE INDEX study_state_org_uq ON public.study_state (org, study_uid, series_key)");
        console.log("kuruldu: study_state_org_uq (org, study_uid, series_key)");
        changed = true;
      }
    }

    console.log(
      changed
        ? "Tamam: anahtarlar artık kurum kapsamlı — aynı UID farklı kurumlarda meşru."
        : "Değişiklik gerekmedi; şema zaten kurum kapsamlı.",
    );
  } finally {
    await c.end().catch(() => undefined);
  }
}

void main().catch((e) => {
  console.error("Org-UID geçişi başarısız:", e instanceof Error ? e.message : e);
  process.exit(1);
});
