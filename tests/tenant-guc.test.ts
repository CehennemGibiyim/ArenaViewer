/**
 * Bağlantı düzeyinde kurum kapsamı (RLS hazırlığı, 1. adım) testleri.
 *
 * Kanıtlanan:
 *  - saf karar: kapsam → GUC gövdesi ve etiket,
 *  - gerçek PostgreSQL: kapsam içinde `current_setting('app.org')` doğru,
 *    kapsam dışında boş (bayat değer taşınmaz),
 *  - eşzamanlı istekler birbirine kapsam sızdırmaz,
 *  - drizzle yolu (db.execute) da kapsamı görür,
 *  - sayaçlar kapsamlı/kapsamsız sorguyu doğru ayırır.
 *
 * DB yoksa gövde **ATLANDI** der; sahte "geçti" yazılmaz.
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
const atlandi = (what: string) => console.log(`ATLANDI ${what}: veritabanına erişilemedi (DATABASE_URL) — sahte 'geçti' yazılmaz`);

async function pureSection(): Promise<void> {
  const { tenantGuc, tenantGucLabel, withTenantScope, currentTenantGuc } = await import("../src/lib/server/tenantContext");
  const { tenantGucCheck } = await import("../src/lib/adminHealth");

  eq(tenantGuc({ mode: "tum" }), { mode: "tum", org: "", includeUnassigned: false }, "izolasyon kapalı → mode=tum, org boş");
  eq(tenantGuc({ mode: "yok", reason: "x" }), { mode: "yok", org: "", includeUnassigned: false }, "kapsam yok → mode=yok");
  eq(tenantGuc({ mode: "org", org: "trabzon-eah", includeUnassigned: true }),
    { mode: "org", org: "trabzon-eah", includeUnassigned: true }, "kurum kapsamı + atanmamış bayrağı taşınır");
  eq(tenantGucLabel(tenantGuc({ mode: "tum" })), "global", "etiket: global");
  eq(tenantGucLabel(tenantGuc({ mode: "org", org: "trabzon-eah", includeUnassigned: false })), "org:trabzon-eah", "etiket: kurum");
  eq(tenantGucLabel(tenantGuc({ mode: "org", org: "trabzon-eah", includeUnassigned: true })), "org:trabzon-eah+atanmamis", "etiket: kurum+atanmamış");
  eq(tenantGucLabel(tenantGuc({ mode: "yok", reason: "" })), "kapsam-yok", "etiket: kapsam yok");

  eq(currentTenantGuc(), undefined, "kapsam dışında bağlam yok");
  await withTenantScope({ mode: "org", org: "a", includeUnassigned: false }, async () => {
    eq(currentTenantGuc()?.org, "a", "kapsam içinde bağlam okunur");
    await withTenantScope({ mode: "org", org: "b", includeUnassigned: false }, async () => {
      eq(currentTenantGuc()?.org, "b", "iç içe kapsam en içteki değeri görür");
    });
    eq(currentTenantGuc()?.org, "a", "iç kapsam bitince dış kapsam geri gelir");
  });
  eq(currentTenantGuc(), undefined, "çıkışta bağlam temizlenir");

  // Panel satırı (saf): uydurma "kurulu" yok.
  eq(tenantGucCheck(null).value, "ölçüm yok", "sağlık: kanca yoksa 'ölçüm yok'");
  eq(tenantGucCheck({ scoped: 0, unscoped: 0, unscopedTenant: 0, gucSets: 0 }).level, "bilgi", "sağlık: sorgu yoksa bilgi");
  eq(tenantGucCheck({ scoped: 12, unscoped: 8, unscopedTenant: 0, gucSets: 9 }).level, "ok",
    "sağlık: kurum tablosunda kapsamsız yoksa ok (oturum açılışı sorguları sayılmaz)");
  const warn = tenantGucCheck({ scoped: 7, unscoped: 3, unscopedTenant: 2, gucSets: 4 });
  eq(warn.level, "uyari", "sağlık: kurum tablosuna kapsamsız sorgu uyarı");
  ok(warn.value.includes("2"), "sağlık: kapsamsız kurum sorgusu sayısı yazılır");
  ok(warn.hint.includes("RLS"), "sağlık: uyarı RLS ile ilişkilendirilir");
  ok(warn.hint.includes("users"), "sağlık: oturum açılışının kapsam dışı olduğu yazılı (gizlenmez)");
  const probeBad = tenantGucCheck({ scoped: 5, unscoped: 0, unscopedTenant: 0, gucSets: 5 }, { ok: false, value: "" });
  eq(probeBad.level, "uyari", "sağlık: sonda başarısızsa 'ok' denmez");
  eq(probeBad.value, "sonda başarısız", "sağlık: sonda başarısızlığı açıkça yazılır");
  eq(tenantGucCheck({ scoped: 5, unscoped: 0, unscopedTenant: 0, gucSets: 5 }, { ok: true, value: "x" }).level, "ok", "sağlık: sonda geçerse ok");
}

async function dbSection(): Promise<void> {
  const { db, pool } = await import("../src/db");
  const { sql } = await import("drizzle-orm");
  const { withTenantScope, tenantGucStats, resetTenantGucStats, tenantGucHooksInstalled } = await import("../src/lib/server/tenantContext");

  let alive = true;
  try { await pool.query("select 1"); } catch { alive = false; }
  if (!alive) { atlandi("bağlantı GUC'u testleri"); return; }

  ok(tenantGucHooksInstalled(pool), "havuz kancası takılı");

  // Paylaşılan durum `globalThis` üzerinde olmalı: Next/Turbopack modülü rota
  // başına ayrı örnekleyebiliyor; örnek başına ALS tutulursa kapsam bir demette
  // yazılıp başka demette okunamaz (canlı sunucuda ölçüldü).
  const reg = (globalThis as unknown as { __avTenantCtx?: { als?: unknown; stats?: unknown } }).__avTenantCtx;
  ok(!!reg && typeof (reg.als as { getStore?: unknown })?.getStore === "function",
    "kapsam durumu globalThis'te paylaşılıyor (rota demetleri arasında aynı ALS)");
  eq(tenantGucStats(), tenantGucStats(), "sayaç okuması kararlı (kopya döner)");

  const read = async () => (await pool.query(
    "select current_setting('app.org', true) as org, current_setting('app.mode', true) as mode",
  )).rows[0] as { org: string; mode: string };

  eq(await read(), { org: "", mode: "" }, "kapsam dışı: GUC boş (kapsam bildirilmedi)");

  await withTenantScope({ mode: "org", org: "trabzon-eah", includeUnassigned: true }, async () => {
    eq(await read(), { org: "trabzon-eah", mode: "org" }, "kapsam içi: app.org/mode doğru yazıldı");
  });
  eq(await read(), { org: "", mode: "" }, "kapsam bitince aynı bağlantıda GUC temizlendi (bayat kurum taşınmaz)");

  await withTenantScope({ mode: "tum" }, async () => {
    eq(await read(), { org: "", mode: "tum" }, "izolasyon kapalı → mode=tum");
  });
  await withTenantScope({ mode: "yok", reason: "test" }, async () => {
    eq((await read()).mode, "yok", "kapsam yok → mode=yok");
  });

  // Eşzamanlılık: 4 kapsam iç içe geçer; her biri kendi kurumunu görmeli.
  const seen = await Promise.all([1, 2, 3, 4].map(async (i) => {
    await new Promise((r) => setTimeout(r, (i * 7) % 20));
    return withTenantScope({ mode: "org", org: `kurum-${i}`, includeUnassigned: false }, async () => {
      await new Promise((r) => setTimeout(r, (i * 11) % 25));
      return (await read()).org;
    });
  }));
  eq(seen, ["kurum-1", "kurum-2", "kurum-3", "kurum-4"], "eşzamanlı istekler birbirine kapsam sızdırmaz");

  // Drizzle yolu da kapsamı görür (uygulama bu yolu kullanıyor).
  await withTenantScope({ mode: "org", org: "drizzle-kurum", includeUnassigned: false }, async () => {
    const r = await db.execute(sql`select current_setting('app.org', true) as org`);
    eq((r.rows[0] as { org: string }).org, "drizzle-kurum", "drizzle sorgusu kapsamı görür");
  });

  // Sayaçlar
  resetTenantGucStats();
  await withTenantScope({ mode: "org", org: "sayac", includeUnassigned: false }, async () => { await read(); });
  await read();
  const st = tenantGucStats();
  eq({ scoped: st.scoped, unscoped: st.unscoped }, { scoped: 1, unscoped: 1 }, "sayaç: 1 kapsamlı + 1 kapsamsız sorgu");
  eq(st.unscopedTenant, 0, "sayaç: kapsamsız sorgular kurum tablosuna dokunmadı (current_setting)");

  // Kapsamsız kurum tablosu sorgusu ayrı sayılır (RLS'in asıl ölçütü).
  resetTenantGucStats();
  await db.execute(sql`select count(*) from studies`);
  const st2 = tenantGucStats();
  eq({ unscoped: st2.unscoped, unscopedTenant: st2.unscopedTenant }, { unscoped: 1, unscopedTenant: 1 },
    "sayaç: kapsamsız studies sorgusu 'kurum tablosu' olarak sayıldı");
  // Regresyon: kısa ok biçimi (`() => db.execute(…)`) de kapsamlı koşmalı.
  // Drizzle sorgusu tembel olduğu için `als.run(scope, fn)` yetmiyordu; ölçümde
  // bu biçim sessizce kapsamsız çalışıyordu.
  const lazy = await withTenantScope({ mode: "tum" }, () => db.execute(sql`select current_setting('app.mode', true) as m`));
  eq((lazy.rows[0] as { m: string }).m, "tum", "withTenantScope: kısa ok biçiminde de GUC bağlantıda okunur");

  await withTenantScope({ mode: "tum" }, async () => { await db.execute(sql`select count(*) from studies`); });
  const st3 = tenantGucStats();
  eq({ scoped: st3.scoped, unscopedTenant: st3.unscopedTenant }, { scoped: 2, unscopedTenant: 1 },
    "sayaç: kapsam içindeki studies sorgusu kapsamsız sayılmaz (scoped: GUC okuma + studies)");
  ok(st.gucSets >= 2, `sayaç: kapsam yazımları sayıldı (${st.gucSets})`);

  // Kanca iki kez kurulmaya çalışılsa da sorgular bir kez sayılır.
  const before = tenantGucStats().scoped;
  await withTenantScope({ mode: "org", org: "sayac", includeUnassigned: false }, async () => { await read(); });
  eq(tenantGucStats().scoped - before, 1, "kanca idempotent: çift sayım yok");
}

void pureSection().then(() => dbSection()).then(() => {
  if (failed > 0) { console.error(`\n${failed} test başarısız`); process.exit(1); }
  console.log("\nKurum kapsamı (GUC) testleri geçti");
  process.exit(0);
});
