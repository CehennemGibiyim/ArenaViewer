/**
 * `(org, study_uid)` benzersizliği — aynı StudyInstanceUID **farklı kurumlarda**
 * meşrudur, aynı kurumda değil.
 *
 * Kabul kriteri (RLS üretimde açılmadan önce):
 *  (a) aynı UID iki kurumda iki ayrı çalışma olarak var olabilir,
 *  (b) aynı kurumda ikinci kez yazılamaz (unique ihlali → anlaşılır hata),
 *  (c) erişim kararı "kapsamımdaki **herhangi biri**" mantığıyla verilir,
 *  (d) eski/atanmamış (`org=''`) satır, sahiplenildiğinde **yerinde** kuruma
 *      bağlanır (yeni kopya açılmaz).
 *
 * Gerçek PostgreSQL + gerçek repo fonksiyonları; sahte katman yok.
 */
import { randomBytes } from "node:crypto";
process.env.DATA_ENCRYPTION_KEYS ??= randomBytes(32).toString("base64");
process.env.DATABASE_URL ??= "postgresql://postgres:postgres@127.0.0.1:5432/app_db";
process.env.TENANT_ISOLATION = "org";
process.env.TENANT_FALLBACK = "hicbiri";

let failed = 0;
const ok = (cond: boolean, msg: string) => {
  if (cond) console.log(`PASS ${msg}`);
  else { failed++; console.error(`FAIL ${msg}`); }
};
const eq = (a: unknown, b: unknown, msg: string) =>
  ok(JSON.stringify(a) === JSON.stringify(b), `${msg} (beklenen ${JSON.stringify(b)}, gelen ${JSON.stringify(a)})`);
const atlandi = (what: string) => console.log(`ATLANDI ${what}`);

const tag = randomBytes(3).toString("hex");
const UID = `ORGUID-${tag}`;
const LEGACY = `ORGUID-${tag}-legacy`;
const A = "trabzon-eah";
const B = "ankara-onkoloji";

async function main(): Promise<void> {
  let pool: { query: (q: string, v?: unknown[]) => Promise<{ rows: Record<string, unknown>[] }>; end: () => Promise<void> };
  try {
    const { Pool } = await import("pg");
    pool = new Pool({ connectionString: process.env.DATABASE_URL }) as unknown as typeof pool;
    await pool.query("select 1");
  } catch {
    atlandi("org-uid benzersizliği: veritabanına erişilemedi");
    return;
  }

  const { upsertStudy } = await import("../src/lib/server/studyRepo");
  const { studyOrgLookupByUid } = await import("../src/lib/server/tenantRepo");
  const { canAccessStudyLookup } = await import("../src/lib/tenant");

  const meta = { studyUid: UID, modality: "CT", bodyPart: "CHEST", seriesDescription: "org-uid" };
  try {
    await pool.query("delete from studies where study_uid = any($1::text[])", [[UID, LEGACY]]);

    // (a) Aynı UID iki kurumda
    const a1 = await upsertStudy(meta, "yerel", A);
    ok(a1.created, "A kurumunda çalışma oluşturuldu (created)");
    const b1 = await upsertStudy(meta, "yerel", B);
    ok(b1.created, "aynı UID B kurumunda da oluşturuldu (meşru)");
    ok(b1.id !== a1.id, "iki kurumun çalışması AYRI satırlar");

    const rows = (await pool.query("select id, org from studies where study_uid = $1 order by org", [UID])).rows as { id: number; org: string }[];
    eq(rows.map((r) => r.org), [B, A].sort(), "veritabanında aynı UID iki kurumda yan yana duruyor");

    // Aynı kurumda tekrar: güncelleme (yeni satır değil)
    const a2 = await upsertStudy(meta, "yerel", A);
    eq([a2.created, a2.id], [false, a1.id], "aynı kurumda tekrar yazınca güncellenir (yeni satır açılmaz)");

    // (b) Aynı kurumda ikinci satır DB düzeyinde reddedilir
    let rejected = false;
    let code = "";
    try {
      await pool.query(
        "insert into studies (study_uid, modality, body_part, series_description, org) values ($1,'CT','CHEST','dup',$2)",
        [UID, A]);
    } catch (e) {
      rejected = true;
      code = (e as { code?: string }).code ?? "";
    }
    ok(rejected && code === "23505", `aynı kurumda ikinci satır reddedildi (kod ${code || "yok"})`);

    // (c) Erişim kararı: kapsamdaki herhangi bir kurum yeter
    const look = await studyOrgLookupByUid(UID);
    ok(look.status === "ok" && (look.orgs ?? []).length === 2, `UID lookup iki kurumu getirir (${look.status})`);
    ok(canAccessStudyLookup({ mode: "org", org: A, includeUnassigned: false }, look), "A kapsamı: erişim var");
    ok(canAccessStudyLookup({ mode: "org", org: B, includeUnassigned: false }, look), "B kapsamı: erişim var");
    ok(!canAccessStudyLookup({ mode: "org", org: "ucuncu-kurum", includeUnassigned: false }, look), "üçüncü kurum: erişim yok");
    ok(!canAccessStudyLookup({ mode: "yok", reason: "x" }, look), "kapsam yok: erişim yok");

    // (d) Eski atanmamış satır sahiplenilir (yerinde)
    const legacyIns = (await pool.query(
      "insert into studies (study_uid, modality, body_part, series_description, org) values ($1,'MR','BRAIN','legacy','') returning id",
      [LEGACY])).rows[0].id as number;
    const adopted = await upsertStudy({ ...meta, studyUid: LEGACY }, "yerel", A);
    eq([adopted.created, adopted.id], [false, legacyIns], "eski (org='') satır yerinde sahiplenildi");
    const legacyOrg = (await pool.query("select org from studies where id = $1", [legacyIns])).rows[0].org;
    eq(legacyOrg, A, "sahiplenilen satırın kurumu A oldu");

    // Dolu kurum sessizce değişmez: B ile aynı UID yazınca A'nın satırı taşınmaz
    await upsertStudy(meta, "yerel", B);
    const orgsAfter = (await pool.query("select org from studies where study_uid = $1 order by org", [UID])).rows.map((r) => r.org);
    eq(orgsAfter, [B, A].sort(), "B yazımı A'nın satırını taşımadı (iki kurum ayrı kaldı)");
  } finally {
    await pool.query("delete from studies where study_uid = any($1::text[])", [[UID, LEGACY]]).catch(() => undefined);
    await pool.end().catch(() => undefined);
  }
}

void main().then(() => {
  if (failed > 0) { console.error(`\n${failed} test başarısız`); process.exit(1); }
  console.log("\nKurum bazlı UID benzersizliği testleri geçti");
  process.exit(0);
}).catch((e) => {
  console.error("Kurum bazlı UID testi beklenmeyen hata:", e);
  process.exit(1);
});
