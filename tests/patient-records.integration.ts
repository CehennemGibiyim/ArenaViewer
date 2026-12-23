/**
 * KVKK onayı, HL7 birleştirmesi ve MPPS — gerçek PostgreSQL, iki kurum.
 *
 * Aynı hasta numarası iki kurumda iki farklı kişiye aittir; her işlem yalnız kendi
 * kurumunun satırlarını değiştirmelidir. Numara `studies` ve `dose_records` içinde
 * şifreli durduğu için eşleştirme SQL'de yapılamaz.
 *
 *   DATABASE_URL=… npm run test:patient-records-integration
 *
 * Tablo sahibi olmayan rolle ve FORCE RLS ile de koşar (`RLS_ROLE=1`): kapsamı
 * bildirmeyen bir sorgu o durumda 0 satır bulurdu.
 */
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";

if (!process.env.DATABASE_URL) {
  console.error("DATABASE_URL gerekli.");
  process.exit(2);
}
process.env.DATA_ENCRYPTION_KEYS ??= randomBytes(32).toString("base64");
process.env.TENANT_ISOLATION = "org";
process.env.TENANT_FALLBACK = "";
delete process.env.INGEST_ORG;

const A = "test-kurum-a";
const B = "test-kurum-b";

async function main() {
  const { db, pool } = await import("../src/db/index");
  const t = await import("../src/db/schema");
  const { and, asc, eq, inArray, like, or, sql } = await import("drizzle-orm");
  const { decryptText, encryptText } = await import("../src/lib/server/crypto");
  const { withTenantScope } = await import("../src/lib/server/tenantContext");
  const { systemTenantScope } = await import("../src/lib/tenant");
  const { createErasureRequest, decideErasure, listErasureRequests } = await import("../src/lib/server/erasureRepo");
  const { applyMerge } = await import("../src/lib/server/adtRepo");
  const { applyMppsEvent } = await import("../src/lib/server/mppsRepo");
  const { scopeForUser } = await import("../src/lib/server/tenantRepo");

  const tag = randomBytes(4).toString("hex");
  const P = `P-${tag}`;
  const uid = (org: string, n: number | string) => `1.2.826.0.1.77.${parseInt(tag, 16)}.${org === A ? 1 : 2}.${n}`;
  const all = <T,>(fn: () => Promise<T>) => withTenantScope(systemTenantScope(), fn);
  const user = (org: string, id: number) => ({ id, username: `yon-${tag}-${org}`, fullName: "Yönetici", title: "", regNo: "", role: "yonetici" as const, org });
  const ids = await db.insert(t.users).values([A, B].map((org) => ({ username: `yon-${tag}-${org}`, passwordHash: "x", fullName: "Yönetici", role: "yonetici" }))).returning({ id: t.users.id });
  const adminA = user(A, ids[0]!.id);
  const adminB = user(B, ids[1]!.id);
  const inOrg = <T,>(u: typeof adminA, fn: () => Promise<T>) => withTenantScope(scopeForUser(u), fn);

  const seed = async (org: string, patient: string, n: number, extra: { accession?: string; studyUid?: string } = {}) => {
    const studyUid = extra.studyUid ?? uid(org, n);
    const accession = extra.accession ?? `ACC-${tag}-${n}`;
    const s = await db.insert(t.studies).values({
      studyUid, accession, org, modality: "CT", bodyPart: "CHEST", seriesDescription: "test",
      patientName: encryptText(`HASTA ${org} ${tag}`), patientId: encryptText(patient),
    }).returning({ id: t.studies.id });
    await db.insert(t.doseRecords).values({ studyUid, org, patientId: encryptText(patient), totalDlp: 100 });
    return { id: s[0]!.id, studyUid, accession };
  };
  const seedPatient = async (org: string, patient: string) => {
    await db.insert(t.measurementHistory).values([
      { org, patientId: patient, patientName: `HASTA ${org}`, studyDate: "2026-01-01", label: `lezyon-${tag}`, longMm: 10 },
      { org, patientId: patient, patientName: `HASTA ${org}`, studyDate: "2026-02-01", label: `lezyon-${tag}`, longMm: 12 },
    ]);
    await db.insert(t.lesionRegistry).values({ org, patientKey: patient, clientId: `c-${tag}`, label: "L1" });
  };

  /** Bir kurumda verilen numarayı taşıyan satır sayıları (şifreli sütunlar çözülerek). */
  const holding = (org: string, patient: string) => all(async () => {
    const st = await db.select().from(t.studies).where(and(eq(t.studies.org, org), like(t.studies.studyUid, `1.2.826.0.1.77.${parseInt(tag, 16)}.%`)));
    const dose = await db.select().from(t.doseRecords).where(and(eq(t.doseRecords.org, org), like(t.doseRecords.studyUid, `1.2.826.0.1.77.${parseInt(tag, 16)}.%`)));
    const n = async (rows: Promise<unknown[]>) => (await rows).length;
    return {
      studies: st.filter((s) => decryptText(s.patientId) === patient).length,
      doses: dose.filter((d) => decryptText(d.patientId) === patient).length,
      measurements: await n(db.select().from(t.measurementHistory).where(and(eq(t.measurementHistory.org, org), eq(t.measurementHistory.patientId, patient)))),
      lesions: await n(db.select().from(t.lesionRegistry).where(and(eq(t.lesionRegistry.org, org), eq(t.lesionRegistry.patientKey, patient)))),
      aliases: await n(db.select().from(t.patientAliases).where(and(eq(t.patientAliases.org, org), or(eq(t.patientAliases.alias, patient), eq(t.patientAliases.canonical, patient))))),
      retired: await n(db.select().from(t.legacyPatientIds).where(and(eq(t.legacyPatientIds.org, org), or(eq(t.legacyPatientIds.oldId, patient), eq(t.legacyPatientIds.newId, patient))))),
    };
  });
  const FULL = { studies: 2, doses: 2, measurements: 2, lesions: 1, aliases: 1, retired: 1 };

  try {
    const rls = (await db.execute(sql`select c.relforcerowsecurity as f, (select rolsuper or rolbypassrls from pg_roles where rolname = current_user) as bypass
      from pg_class c where c.oid = 'public.studies'::regclass`)).rows[0] as { f: boolean; bypass: boolean };
    if (process.env.RLS_ROLE === "1") assert.ok(rls.f && !rls.bypass, "RLS_ROLE=1: FORCE RLS ve onu atlamayan rol beklenir");

    // ── Hazırlık: aynı numara iki kurumda ──
    const [a1, a2] = await all(async () => {
      const rows = [await seed(A, P, 1), await seed(A, P, 2)];
      await seed(B, P, 1); await seed(B, P, 2);
      for (const org of [A, B]) {
        await seedPatient(org, P);
        await db.insert(t.patientAliases).values({ org, alias: `ESKI-${tag}`, canonical: P });
        await db.insert(t.legacyPatientIds).values({ org, oldId: `EMEKLI-${tag}`, newId: P, event: "A40" });
      }
      await db.insert(t.hisResults).values({ batchId: tag, accessionNumber: rows[0]!.accession, patientId: P, textCipher: encryptText("sonuç") });
      return rows;
    });
    assert.deepEqual(await holding(A, P), FULL);
    assert.deepEqual(await holding(B, P), FULL);

    // ── 1) Erişim numarasıyla daraltılmış başvuru: yalnız o çalışma ──
    const narrow = await inOrg(adminA, () => createErasureRequest(adminA, { patientId: P, accession: a1!.accession, reason: "Tek çalışma için silme talebi" }));
    assert.ok(narrow.ok);
    assert.equal((await inOrg(adminB, () => listErasureRequests(scopeForUser(adminB)))).some((r) => r.patientId === P), false, "başka kurumun yöneticisi başvuruyu görmez");
    assert.equal((await inOrg(adminB, () => decideErasure(adminB, narrow.id, "onaylandi", ""))).ok, false, "başka kurumun yöneticisi karar veremez");
    const d1 = await inOrg(adminA, () => decideErasure(adminA, narrow.id, "onaylandi", ""));
    assert.ok(d1.ok);
    assert.equal(d1.affected, 1, "yalnız istenen çalışma anonimleşir");
    assert.equal(d1.records?.measurements, 0, "hastanın diğer çalışmalarına ait ölçümler korunur");
    assert.equal(d1.records?.hisResults, 1, "çalışmaya bağlı sonuç kaydı anonimleşir");
    assert.deepEqual(await holding(A, P), { ...FULL, studies: 1, doses: 1 });
    assert.deepEqual(await holding(B, P), FULL, "diğer kurumdaki aynı numara değişmez");

    // ── 2) Hastanın tamamı ──
    const whole = await inOrg(adminA, () => createErasureRequest(adminA, { patientId: P, reason: "Bütün kayıtların anonimleştirilmesi" }));
    assert.ok(whole.ok && whole.id !== narrow.id, "daraltılmış başvuru tam başvurunun yerine geçmez");
    const d2 = await inOrg(adminA, () => decideErasure(adminA, whole.id, "onaylandi", ""));
    assert.ok(d2.ok);
    assert.equal(d2.affected, 1);
    assert.deepEqual(await holding(A, P), { studies: 0, doses: 0, measurements: 0, lesions: 0, aliases: 0, retired: 0 }, "numara altı tablodan da kalkar");
    assert.deepEqual(await holding(B, P), FULL, "diğer kurumdaki aynı numara değişmez");
    const anon = await all(() => db.select().from(t.measurementHistory).where(eq(t.measurementHistory.patientId, `TR-000000-${whole.id}`)));
    assert.equal(anon.length, 2, "ölçümler başvuruya özgü numarayla kalır (iki anonim hasta birleşmez)");
    assert.ok(anon.every((r) => r.patientName === "ANONIM"), "ölçümdeki ad da temizlenir");
    assert.equal((await inOrg(adminA, () => decideErasure(adminA, whole.id, "reddedildi", ""))).ok, false, "verilmiş karar değiştirilemez");
    const done = (await inOrg(adminA, () => listErasureRequests(scopeForUser(adminA)))).find((r) => r.id === whole.id)!;
    assert.equal(done.status, "onaylandi");
    assert.equal(done.residualHits, 0);

    // ── 3) HL7 A40: eski numara → yeni numara, çakışan ölçüm ezilmez ──
    const OLD = `E-${tag}`;
    const NEW = `Y-${tag}`;
    await all(async () => {
      await seed(A, OLD, 11); await seed(A, NEW, 12); await seed(B, OLD, 11);
      await seedPatient(A, OLD); await seedPatient(B, OLD);
      await db.insert(t.measurementHistory).values({ org: A, patientId: NEW, patientName: "X", studyDate: "2026-02-01", label: `lezyon-${tag}`, longMm: 99 });
    });
    const m = await inOrg(adminA, () => applyMerge({ toId: NEW, fromIds: [OLD], warnings: [] } as never, scopeForUser(adminA), "test"));
    assert.equal(m.merged, 1);
    assert.match(m.details, /1 ölçüm\/lezyon yeni numarada da var/, "çakışma bildirilir");
    const afterNew = await holding(A, NEW);
    assert.deepEqual([afterNew.studies, afterNew.doses, afterNew.measurements, afterNew.lesions], [2, 2, 2, 1], "çalışma, doz, ölçüm ve lezyon yeni numarada");
    const kept = await all(() => db.select().from(t.measurementHistory).where(and(eq(t.measurementHistory.org, A), eq(t.measurementHistory.patientId, OLD))));
    assert.equal(kept.length, 1, "çakışan ölçüm eski numarada kalır");
    const bOld = await holding(B, OLD);
    assert.deepEqual([bOld.studies, bOld.doses, bOld.measurements, bOld.lesions], [1, 1, 2, 1], "diğer kurumda birleştirme yapılmaz");

    // ── 4) MPPS: aynı UID iki kurumda ──
    const shared = uid(A, "ortak");
    await all(async () => { await seed(B, `M-${tag}`, 21, { studyUid: shared }); await seed(A, `M-${tag}`, 22, { studyUid: shared }); });
    process.env.INGEST_ORG = A;
    const ev = await applyMppsEvent({ status: "IN PROGRESS", mppsUid: "1.2.3", accession: "", studyUid: shared, warnings: [] }, "test");
    assert.ok(ev.applied, ev.reason);
    const st = await all(() => db.select({ org: t.studies.org, w: t.studies.workStatus }).from(t.studies).where(eq(t.studies.studyUid, shared)).orderBy(asc(t.studies.org)));
    assert.deepEqual(st, [{ org: A, w: "okunuyor" }, { org: B, w: "bekliyor" }], "yalnız INGEST_ORG kurumunun çalışması değişir");

    // ── 5) Kurumu atanmamış eski satır, geçiş kapsamında kuruma aittir ──
    const U = `U-${tag}`;
    await all(async () => { await seed("", U, 31, { studyUid: uid(A, "atanmamis") }); });
    const un = await inOrg(adminA, () => createErasureRequest(adminA, { patientId: U, reason: "Atanmamış kayıt için talep" }));
    assert.ok(un.ok);
    const d3 = await inOrg(adminA, () => decideErasure(adminA, un.id, "onaylandi", ""));
    assert.ok(d3.ok && d3.affected === 1 && d3.records?.doses === 1, "atanmamış çalışma ve dozu da anonimleşir");

    console.log(`PASS hasta kayıtları (DB${rls.f && !rls.bypass ? ", FORCE RLS" : ""}): KVKK onayı daraltılmış/tam, iki kurum ayrımı, A40 çakışması, MPPS ortak UID, atanmamış satır`);
    void a2;
  } finally {
    await all(async () => {
      const uids = `1.2.826.0.1.77.${parseInt(tag, 16)}.%`;
      const orgs = [A, B, ""];
      await db.delete(t.studies).where(like(t.studies.studyUid, uids));
      await db.delete(t.doseRecords).where(like(t.doseRecords.studyUid, uids));
      await db.delete(t.measurementHistory).where(and(inArray(t.measurementHistory.org, orgs), eq(t.measurementHistory.label, `lezyon-${tag}`)));
      await db.delete(t.lesionRegistry).where(eq(t.lesionRegistry.clientId, `c-${tag}`));
      await db.delete(t.patientAliases).where(eq(t.patientAliases.alias, `ESKI-${tag}`));
      await db.delete(t.legacyPatientIds).where(or(eq(t.legacyPatientIds.oldId, `EMEKLI-${tag}`), eq(t.legacyPatientIds.oldId, `E-${tag}`)));
      await db.delete(t.hisResults).where(eq(t.hisResults.batchId, tag));
      await db.delete(t.erasureRequests).where(like(t.erasureRequests.patientId, `%-${tag}`));
      await db.delete(t.notifications).where(like(t.notifications.studyUid, uids));
      await db.delete(t.users).where(like(t.users.username, `yon-${tag}-%`));
    }).catch((e) => console.error("temizlik:", e));
    await pool.end();
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
