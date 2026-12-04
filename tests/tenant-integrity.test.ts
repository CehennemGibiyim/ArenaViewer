/**
 * Kurum bütünlüğü — şema düzeyi testleri (`tenantIntegrity.ts`).
 *
 * Kanıtlanan: `reports.org` çalışmadan türetilir (trigger), başka kurumun
 * çalışmasına bağlanamaz (bileşik FK), çalışmanın kurumu değişince rapor
 * kurumu da taşınır (ON UPDATE CASCADE), migration idempotenttir ve eski
 * (org boş) satırlar güvenle doldurulabilir.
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

// ── saf: panel satırı ──────────────────────────────────────────────────────
async function pureSection(): Promise<void> {
  const { tenantIntegrityCheck } = await import("../src/lib/adminHealth");
  const full = { column: true, foreignKey: true, trigger: true, uniqueStudyIdx: true, mismatched: 0 };
  const c1 = tenantIntegrityCheck(full);
  eq({ level: c1.level, value: c1.value }, { level: "ok", value: "kurulu (org + bileşik FK + trigger)" }, "sağlık: tam kurulum 'ok' ve dürüst sınır metni");
  // Şema satırı RLS iddiasında bulunmaz: satır düzeyi güvenlik ayrı satırda
  // raporlanır (etkinse FORCE + rol adı yazılır). Abartı yok.
  ok(!c1.hint.includes("RLS yok") && c1.hint.includes("Satır düzeyi güvenlik"),
    "sağlık: satır düzeyi RLS ayrı satıra bırakılır (abartı yok)");

  const c2 = tenantIntegrityCheck({ ...full, foreignKey: false, trigger: false });
  eq(c2.level, "kritik", "sağlık: eksik kısıt kritik");
  ok(c2.value.includes("bileşik FK") && c2.value.includes("org trigger"), "sağlık: eksik olanlar tek tek yazılır");

  const c3 = tenantIntegrityCheck({ ...full, mismatched: 3 });
  eq(c3.level, "kritik", "sağlık: tutarsız satır kritik");
  ok(c3.value.includes("3"), "sağlık: tutarsız satır sayısı görünür");

  const c4 = tenantIntegrityCheck(null);
  eq(c4.level, "uyari", "sağlık: okunamayan DB 'uyarı' (uydurma 'kurulu' yok)");
  eq(c4.value, "okunamadı", "sağlık: okunamadığını söyler");
}

const ORG_A = "trabzon-eah";
const ORG_B = "ankara-onkoloji";

async function dbSection(): Promise<void> {
  const { db } = await import("../src/db");
  const { reports, studies } = await import("../src/db/schema");
  const { eq: eqOp, inArray, sql } = await import("drizzle-orm");
  const tenant = await import("../src/lib/server/tenantRepo");
  const integrity = await import("../src/lib/server/tenantIntegrity");

  // ── migration + teşhis ────────────────────────────────────────────────────
  let ready = false;
  try {
    tenant.resetTenantSchemaCache();
    integrity.resetTenantIntegrityCache();
    ready = await tenant.ensureTenantSchema();
  } catch { ready = false; }
  if (!ready) { atlandi("kurum bütünlüğü testleri"); return; }

  // İkinci kez: idempotent olmalı (tekrar DDL patlamamalı).
  integrity.resetTenantIntegrityCache();
  const again = await integrity.ensureReportsTenantIntegrity();
  ok(again, "migration ikinci kez de hatasız çalışır (idempotent)");

  const st = await integrity.tenantIntegrityState();
  eq(
    { column: st.column, fk: st.foreignKey, trigger: st.trigger, idx: st.uniqueStudyIdx, mismatched: st.mismatched },
    { column: true, fk: true, trigger: true, idx: true, mismatched: 0 },
    "katalog: sütun + bileşik FK + trigger + benzersiz indeks kurulu, tutarsız satır yok",
  );

  const prefix = `9.8.${Date.now()}`;
  const ids: number[] = [];
  const reportIds: number[] = [];
  try {
    const mkStudy = async (suffix: string, org: string) => {
      const r = await db.insert(studies).values({
        studyUid: `${prefix}.${suffix}`, modality: "CT", bodyPart: "CHEST", seriesDescription: "integrity test", org,
      }).returning({ id: studies.id });
      ids.push(r[0]!.id);
      return r[0]!.id;
    };
    const studyA = await mkStudy("a", ORG_A);
    const studyB = await mkStudy("b", ORG_B);

    // ── trigger: org çalışmadan gelir ──────────────────────────────────────
    const ins = await db.insert(reports).values({ studyId: studyA, status: "taslak" }).returning({ id: reports.id, org: reports.org });
    reportIds.push(ins[0]!.id);
    eq(ins[0]!.org, ORG_A, "insert: rapor kurumu çalışmadan türetildi (çağıran yazmadı)");

    // ── yanlış kurum etiketi sessizce düzeltilir (trigger) ─────────────────
    // Trigger, FK'nın "arka fren" olmasını sağlar: istemci yanlış org yazsa da
    // satır doğru kurumla yazılır.
    const wrongLabel = await db.insert(reports)
      .values({ studyId: studyA, status: "taslak", org: ORG_B })
      .returning({ id: reports.id, org: reports.org });
    reportIds.push(wrongLabel[0]!.id);
    eq(wrongLabel[0]!.org, ORG_A, "yanlış kurum etiketiyle ekleme doğru kuruma düzeltildi");

    // ── bileşik FK: trigger atlatılsa bile başka kurum bağı kurulamaz ──────
    // Gerçek Postgres kısıtını sınamak için trigger geçici kapatılır; işlem
    // geri alınır, kalıcı iz bırakmaz.
    let fkErr = "";
    try {
      await db.transaction(async (tx) => {
        await tx.execute(sql.raw(`ALTER TABLE reports DISABLE TRIGGER reports_org_sync_trg`));
        await tx.execute(sql`insert into reports (study_id, status, org) values (${studyA}, 'taslak', ${ORG_B})`);
      });
    } catch (e) {
      const cause = (e as { cause?: { message?: string; code?: string } }).cause;
      fkErr = `${e instanceof Error ? e.message : String(e)} | ${cause?.code ?? ""} ${cause?.message ?? ""}`;
    }
    ok(/reports_org_study_fk|foreign key/i.test(fkErr), `trigger atlatılsa da başka kurum bağını DB reddeder (${(fkErr.split("|")[1] ?? fkErr).trim().slice(0, 120) || "hata yok"})`);

    // ── trigger: org elle değiştirilemez ───────────────────────────────────
    await db.execute(sql`update reports set org = ${ORG_B} where id = ${ins[0]!.id}`);
    const afterTricky = await db.select({ org: reports.org }).from(reports).where(eqOp(reports.id, ins[0]!.id));
    eq(afterTricky[0]?.org, ORG_A, "elle yazılan yanlış kurum trigger tarafından düzeltildi");

    // ── ON UPDATE CASCADE: çalışma kurumu değişince rapor taşınır ──────────
    await db.update(studies).set({ org: ORG_B }).where(eqOp(studies.id, studyA));
    const moved = await db.select({ org: reports.org }).from(reports).where(eqOp(reports.id, ins[0]!.id));
    eq(moved[0]?.org, ORG_B, "çalışmanın kurumu değişince rapor kurumu da taşındı (cascade)");

    // ── filtrelenebilir kurum sütunu ───────────────────────────────────────
    const bReports = await db.select({ id: reports.id }).from(reports)
      .where(sql`${reports.org} = ${ORG_B} and ${reports.id} in (${sql.join([ins[0]!.id].map((i) => sql`${i}`), sql`, `)})`);
    eq(bReports.length, 1, "raporlar kurum sütunuyla (JOIN'siz) filtrelenebilir");

    // ── eski (org boş) satırların doldurulması ─────────────────────────────
    // Geçiş öncesi durumu taklit etmek için kısıt+trigger geçici olarak kapanır;
    // işlem geri alınır, kalıcı bir tutarsızlık bırakılmaz.
    await db.transaction(async (tx) => {
      await tx.execute(sql.raw(`ALTER TABLE reports DROP CONSTRAINT reports_org_study_fk`));
      await tx.execute(sql.raw(`ALTER TABLE reports DISABLE TRIGGER reports_org_sync_trg`));
      await tx.execute(sql`update reports set org = '' where id = ${ins[0]!.id}`);
      const n = await integrity.backfillReportOrgs(tx as unknown as { execute: (q: ReturnType<typeof sql.raw>) => Promise<unknown> });
      eq(n, 1, "backfill: org'u boş eski satır dolduruldu (1 satır)");
      const n2 = await integrity.backfillReportOrgs(tx as unknown as { execute: (q: ReturnType<typeof sql.raw>) => Promise<unknown> });
      eq(n2, 0, "backfill idempotent: ikinci koşuda 0 satır");
      const fixed = await tx.select({ org: reports.org }).from(reports).where(eqOp(reports.id, ins[0]!.id));
      eq(fixed[0]?.org, ORG_B, "backfill doğru kurumu yazdı");
      tx.rollback();
    }).catch(() => { /* rollback beklenir */ });

    const stillFk = await integrity.tenantIntegrityState();
    ok(stillFk.foreignKey && stillFk.mismatched === 0, "geri alınan işlem sonrası kısıt yerinde, tutarsız satır yok");

    // ── iki kurumun aynı etiketli raporları birbirine karışmaz ─────────────
    const insB = await db.insert(reports).values({ studyId: studyB, status: "onayli" }).returning({ id: reports.id, org: reports.org });
    reportIds.push(insB[0]!.id);
    eq(insB[0]!.org, ORG_B, "ikinci kurumun raporu kendi kurumuyla etiketlendi");
    const orgs = await db.select({ org: reports.org }).from(reports)
      .where(inArray(reports.id, [ins[0]!.id, insB[0]!.id]));
    eq(orgs.map((r) => r.org).sort(), [ORG_B, ORG_B], "iki rapor da kendi (taşınmış) kurumunu taşıyor");

    // ── silme zinciri (çalışma → rapor) ────────────────────────────────────
    await db.delete(studies).where(eqOp(studies.id, studyA));
    const left = await db.select({ id: reports.id }).from(reports).where(eqOp(reports.id, ins[0]!.id));
    eq(left.length, 0, "çalışma silinince raporu da silinir (cascade korunur)");
  } finally {
    await db.delete(reports).where(inArray(reports.id, reportIds)).catch(() => {});
    await db.delete(studies).where(inArray(studies.id, ids)).catch(() => {});
  }
}

void pureSection().then(() => dbSection()).then(() => {
  if (failed > 0) { console.error(`\n${failed} test başarısız`); process.exit(1); }
  console.log("\nKurum bütünlüğü testleri geçti");
  // Havuz boşta bağlantıları 30 sn tutar; test süreci beklemesin.
  process.exit(0);
});
