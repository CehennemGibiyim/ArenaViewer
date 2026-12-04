/**
 * `studies.study_uid` benzersizliğini **global**den **(org, study_uid)**
 * bileşiğine taşır.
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
    const cons = (await c.query(
      `select conname from pg_constraint where conrelid = 'public.studies'::regclass and contype = 'u'
         and pg_get_constraintdef(oid) = 'UNIQUE (study_uid)'`)).rows;
    for (const { conname } of cons) {
      await c.query(`ALTER TABLE public.studies DROP CONSTRAINT "${conname}"`);
      console.log(`kaldırıldı: constraint ${conname}`);
      dropped++;
    }
    const idx = (await c.query(
      `select indexname, indexdef from pg_indexes where schemaname = 'public' and tablename = 'studies'
         and indexdef ilike 'CREATE UNIQUE INDEX%' and indexdef ilike '%(study_uid)%'`)).rows;
    for (const { indexname, indexdef } of idx) {
      // (org, study_uid) bileşik indeksi bu kalıba uymaz; yalnız tek sütunlu olanı düşür.
      if (/\((study_uid)\)/.test(indexdef)) {
        await c.query(`DROP INDEX public.${indexname}`);
        console.log(`kaldırıldı: index ${indexname}`);
        dropped++;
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
    }

    console.log(
      dropped === 0 && exists
        ? "Değişiklik gerekmedi; şema zaten kurum bazlı benzersizlikte."
        : "Tamam: benzersizlik artık (org, study_uid) — aynı UID farklı kurumlarda meşru.",
    );
  } finally {
    await c.end().catch(() => undefined);
  }
}

void main().catch((e) => {
  console.error("Org-UID geçişi başarısız:", e instanceof Error ? e.message : e);
  process.exit(1);
});
