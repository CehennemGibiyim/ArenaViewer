/**
 * Şema gerçekten uygulandı mı? `src/db/schema.ts` ile veritabanını karşılaştırır.
 *
 * Neden: `drizzle-kit push` bir ifade hata verdiğinde durur, hatayı yazar ama yine
 * **0** ile çıkar. `docker compose` kurulumu bu yüzden boş ya da yarım şemayla
 * açılıyordu. Kurulum betikleri push'tan hemen sonra bunu koşar.
 *
 * Kullanım: npm run db:check   (DATABASE_URL_OWNER, yoksa DATABASE_URL)
 * Çıkış kodları: 0 = tam, 1 = eksik, 2 = bağlantı/yapılandırma hatası.
 */
import { getTableConfig, PgTable } from "drizzle-orm/pg-core";
import { is } from "drizzle-orm";
import pg from "pg";
import * as schema from "../src/db/schema";

async function main(): Promise<number> {
  const url = process.env.DATABASE_URL_OWNER || process.env.DATABASE_URL;
  if (!url) {
    console.error("DATABASE_URL_OWNER (ya da DATABASE_URL) gerekli.");
    return 2;
  }
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    // Katalog okunur: information_schema yetkisiz roldeki sütunları gizler.
    const cols = await client.query<{ t: string; c: string }>(`
      select c.relname as t, a.attname as c from pg_attribute a
        join pg_class c on c.oid = a.attrelid join pg_namespace n on n.oid = c.relnamespace
       where n.nspname = 'public' and c.relkind in ('r','p') and a.attnum > 0 and not a.attisdropped`);
    const idx = await client.query<{ i: string }>("select indexname as i from pg_indexes where schemaname = 'public'");
    const haveCols = new Set(cols.rows.map((r) => `${r.t}.${r.c}`));
    const haveTables = new Set(cols.rows.map((r) => r.t));
    const haveIdx = new Set(idx.rows.map((r) => r.i));

    const missing: string[] = [];
    let tables = 0;
    for (const value of Object.values(schema)) {
      if (!is(value, PgTable)) continue;
      const t = getTableConfig(value);
      tables++;
      if (!haveTables.has(t.name)) { missing.push(`tablo ${t.name}`); continue; }
      for (const c of t.columns) if (!haveCols.has(`${t.name}.${c.name}`)) missing.push(`sütun ${t.name}.${c.name}`);
      for (const i of t.indexes) if (i.config.name && !haveIdx.has(i.config.name)) missing.push(`dizin ${i.config.name}`);
      for (const c of t.columns) if (c.isUnique && c.uniqueName && !haveIdx.has(c.uniqueName)) missing.push(`tekillik ${c.uniqueName}`);
    }
    if (missing.length) {
      console.error(`ŞEMA EKSİK (${missing.length}):\n- ${missing.slice(0, 40).join("\n- ")}`);
      console.error("\nYukarıdaki `drizzle-kit push` hatasını giderip yeniden çalıştırın. DDL tablo sahibi rolle yapılır (DATABASE_URL_OWNER).");
      return 1;
    }
    console.log(`Şema tam: ${tables} tablo, sütunları ve dizinleriyle yerinde.`);
    return 0;
  } finally {
    await client.end().catch(() => undefined);
  }
}

main()
  .then((code) => process.exit(code))
  .catch((e: { code?: string; message?: string }) => {
    console.error(`Şema denetimi yapılamadı${e?.code ? ` (${e.code})` : ""}: ${e?.message ?? String(e)}`);
    process.exit(2);
  });
