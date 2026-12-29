/**
 * Hasta kimlik eşleştirmesi — GERÇEK PostgreSQL + gerçek rotalar (r-dose).
 *
 *   DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:55432/app_db \
 *   PATIENT_IDENTITY_INTEGRATION=1 npm run test:patient-identity-integration
 *
 * Kanıtlanan (saf kurallar `tests/patient-identity.test.ts`):
 *   1. oturumsuz **401**, teknisyen **403** (eşleştirme klinik rollere açık),
 *   2. çalışma kayıtları değişmeden toplam birleşir: P2 → P1 sonrası iki
 *      çalışmanın kümülatifi **tek toplam** olur (`identity.merged`),
 *   3. alias'tan okunan çalışma da aynı toplamı görür (çift yönlü çözüm),
 *   4. zincir (P3→P2→P1) toplamı üçe katlar,
 *   5. döngü **409** ve toplamlar bozulmaz; gerekçesiz/kendine eşleştirme 400,
 *   6. eşleştirme silinince toplam **yeniden ayrışır**,
 *   7. **kurum ayrımı:** başka kurumun eşleştirmesi bu kurumun toplamını etkilemez,
 *   8. denetimde **hasta numarası yok** (yalnız kurum/eylem/gerekçe uzunluğu),
 *   9. **öneriler salt okunur:** yazım varyantları önerilir (401/403/400),
 *      öneri toplamı/eşleştirmeyi değiştirmez; onaylanan varyant aileye
 *      girince öneriden düşer; havuz kurumla sınırlı.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { NextRequest } from "next/server";
import { eq, inArray } from "drizzle-orm";

async function main() {
  if (process.env.PATIENT_IDENTITY_INTEGRATION !== "1" || !process.env.DATABASE_URL) {
    console.log("ATLANDI hasta kimlik eşleştirme entegrasyonu: PATIENT_IDENTITY_INTEGRATION=1 ve DATABASE_URL gerekli");
    return;
  }
  process.env.AUTH_MODE = "hesap";
  process.env.TENANT_ISOLATION = "org";
  process.env.SESSION_SECRET ??= "ci-only-signing-secret-not-for-production";
  delete process.env.ACCESS_TOKEN;

  const { db, pool } = await import("../src/db");
  const { users, userMemberships, userSessions, studies, doseRecords, auditLogs } = await import("../src/db/schema");
  const { createSession } = await import("../src/lib/server/sessionStore");
  const { issueSessionCookie, SESSION_COOKIE } = await import("../src/lib/server/session");
  const { setActiveOrg } = await import("../src/lib/server/membershipRepo");
  const { ensureDoseRecordSchema } = await import("../src/lib/server/doseRecordRepo");
  const { ensurePatientAliasSchema } = await import("../src/lib/server/patientAliasRepo");
  const records = await import("../src/app/api/dose/records/route");
  const aliases = await import("../src/app/api/dose/patient-aliases/route");
  const suggestions = await import("../src/app/api/dose/patient-aliases/suggestions/route");
  const { patientAliases } = await import("../src/db/schema");

  const tag = randomUUID().slice(0, 8);
  const root = `1.2.826.0.1.3680043.8.499.${Date.now()}`;
  const sP1a = `${root}.1`;
  const sP1b = `${root}.2`;
  const sP2 = `${root}.3`;
  const sP3 = `${root}.4`;
  const sOrgB = `${root}.5`;
  const sVarT = `${root}.6`;
  const sVarCase = `${root}.7`;
  const sVarSep = `${root}.8`;
  const sVarZero = `${root}.9`;
  const sVarOther = `${root}.10`;
  const sOrgBVar = `${root}.11`;
  const P1 = `P1-${tag}`;
  const P2 = `P2-${tag}`;
  const P3 = `P3-${tag}`;
  // Varyant fikstürleri: kuyruk rakamla başlar ("77…") ki baştaki-sıfır
  // varyantı da deterministik anahtar eşitliği versin.
  const VT = `77${tag}`;
  const PVar = `PV-${VT}`;
  const PVarCase = `pv-${VT}`;
  const PVarSep = `PV_${VT}`;
  const PVarZero = `PV-0${VT}`;
  const PVarOther = `QQ-${VT}`;
  const orgA = `orgA-${tag}`;
  const orgB = `orgB-${tag}`;

  const userIds: number[] = [];
  const studyIds: number[] = [];
  const allUids = [sP1a, sP1b, sP2, sP3, sOrgB, sVarT, sVarCase, sVarSep, sVarZero, sVarOther, sOrgBVar];

  const mkUser = async (role: "radyolog" | "teknisyen" | "arator") => {
    const [u] = await db
      .insert(users)
      .values({ username: `pid-${role}-${tag}-${randomUUID().slice(0, 4)}`, passwordHash: "-", fullName: `Test ${role}`, role, active: true })
      .returning({ id: users.id });
    userIds.push(u!.id);
    return u!.id;
  };
  const session = async (uid: number, org: string, role: "radyolog" | "teknisyen" | "arator") => {
    const s = await createSession({ userId: uid, ttlMs: 3_600_000 });
    assert.ok(s, "oturum oluştu");
    await db.insert(userMemberships).values({ userId: uid, org, role }).onConflictDoNothing();
    assert.equal(await setActiveOrg(s!.id, org), true, "etkin kurum yazıldı");
    return `${SESSION_COOKIE}=${issueSessionCookie(uid, s!.id)}`;
  };
  const mkStudy = async (uid: string, patient: string, org: string) => {
    const [s] = await db
      .insert(studies)
      .values({ studyUid: uid, patientName: "TEST^HASTA", patientId: patient, modality: "CT", bodyPart: "CHEST", seriesDescription: "BT Toraks", org })
      .returning({ id: studies.id });
    studyIds.push(s!.id);
  };
  const req = (url: string, cookie: string, init: { method?: string; headers?: Record<string, string>; body?: string } = {}) =>
    new NextRequest(`http://localhost${url}`, { ...init, headers: { ...(init.headers ?? {}), ...(cookie ? { cookie } : {}) } });
  const saveDose = (cookie: string, studyUid: string, dlp: number) =>
    records.POST(req("/api/dose/records", cookie, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ studyUid, totalDlp: dlp, eventCount: 1 }),
    }));
  const getCum = async (cookie: string, studyUid: string) => {
    const res = await records.GET(req(`/api/dose/records?studyUid=${encodeURIComponent(studyUid)}`, cookie));
    assert.equal(res.status, 200, "kümülatif okunur");
    return (await res.json()) as {
      patientKnown: boolean;
      summary: { totalDlp: number; studyCount: number };
      identity: { patientId: string; canonical: string; aliases: string[]; merged: boolean; cycle: boolean } | null;
    };
  };
  const putAlias = (cookie: string, alias: string, canonical: string, reason = "Aynı hasta") =>
    aliases.PUT(req("/api/dose/patient-aliases", cookie, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ alias, canonical, reason }),
    }));
  const delAlias = (cookie: string, alias: string) =>
    aliases.DELETE(req(`/api/dose/patient-aliases?alias=${encodeURIComponent(alias)}`, cookie, { method: "DELETE" }));
  const getSugg = async (cookie: string, studyUid: string) => {
    const res = await suggestions.GET(req(`/api/dose/patient-aliases/suggestions?studyUid=${encodeURIComponent(studyUid)}`, cookie));
    return { status: res.status, body: (await res.json()) as { patientId?: string; suggestions?: { patientId: string; reasons: string[] }[] } };
  };

  try {
    assert.ok(await ensureDoseRecordSchema(), "dose_records şeması hazır");
    assert.ok(await ensurePatientAliasSchema(), "patient_aliases şeması hazır");

    const radId = await mkUser("radyolog");
    const tekId = await mkUser("teknisyen");
    const radBId = await mkUser("radyolog");
    const rad = await session(radId, orgA, "radyolog");
    const tek = await session(tekId, orgA, "teknisyen");
    const radB = await session(radBId, orgB, "radyolog");

    await mkStudy(sP1a, P1, orgA);
    await mkStudy(sP1b, P1, orgA);
    await mkStudy(sP2, P2, orgA);
    await mkStudy(sP3, P3, orgA);
    await mkStudy(sOrgB, P1, orgB);

    assert.equal((await getCum(rad, sP1a)).summary.totalDlp, 0, "başlangıçta kayıt yok");
    assert.equal((await saveDose(rad, sP1a, 600)).status, 200, "P1 çalışma 1");
    assert.equal((await saveDose(rad, sP1b, 100)).status, 200, "P1 çalışma 2");
    assert.equal((await saveDose(rad, sP2, 550)).status, 200, "P2 çalışma");
    assert.equal((await saveDose(rad, sP3, 300)).status, 200, "P3 çalışma");
    assert.equal((await saveDose(radB, sOrgB, 5000)).status, 200, "başka kurumun aynı numarası");
    await mkStudy(sVarT, PVar, orgA);
    await mkStudy(sVarCase, PVarCase, orgA);
    await mkStudy(sVarSep, PVarSep, orgA);
    await mkStudy(sVarZero, PVarZero, orgA);
    await mkStudy(sVarOther, PVarOther, orgA);
    await mkStudy(sOrgBVar, PVar, orgB);
    assert.equal((await saveDose(rad, sVarT, 10)).status, 200, "varyant hedefi");
    assert.equal((await saveDose(rad, sVarCase, 20)).status, 200, "harf varyantı");
    assert.equal((await saveDose(rad, sVarSep, 40)).status, 200, "ayırıcı varyantı");
    assert.equal((await saveDose(rad, sVarZero, 80)).status, 200, "sıfır varyantı");
    assert.equal((await saveDose(rad, sVarOther, 160)).status, 200, "varyant olmayan");
    assert.equal((await saveDose(radB, sOrgBVar, 7)).status, 200, "orgB aynı hedef numara");

    // 1) Yetki
    const anonGet = await aliases.GET(req("/api/dose/patient-aliases", ""));
    assert.equal(anonGet.status, 401, "oturumsuz GET 401");
    assert.equal((await aliases.GET(req("/api/dose/patient-aliases", tek))).status, 403, "teknisyen eşleştirmeyi göremez");
    assert.equal((await putAlias(tek, P2, P1)).status, 403, "teknisyen eşleştiremez");

    // 2) Başlangıç: toplamlar ayrı
    const before = await getCum(rad, sP1a);
    assert.equal(before.summary.totalDlp, 700, "P1 toplamı yalnız kendi çalışmaları");
    assert.equal(before.summary.studyCount, 2, "P1 iki çalışma");
    assert.equal(before.identity?.merged, false, "birleşme yok");
    assert.equal(before.identity?.canonical, P1, "kanonik P1");

    // 3) Eşleştir: P2 → P1
    const link = await putAlias(rad, P2, P1);
    assert.equal(link.status, 200, "radyolog eşleştirir");
    const linkBody = (await link.json()) as { ok: boolean; created: boolean; aliases: { alias: string; canonical: string }[] };
    assert.equal(linkBody.created, true, "yeni eşleştirme");
    assert.ok(linkBody.aliases.some((a) => a.alias === P2 && a.canonical === P1), "liste eşleştirmeyi taşır");

    const merged = await getCum(rad, sP1a);
    assert.equal(merged.summary.totalDlp, 1250, "600 + 100 + 550 tek toplamda");
    assert.equal(merged.summary.studyCount, 3, "üç çalışma toplanır");
    assert.equal(merged.identity?.merged, true, "birleşme işaretlenir");
    assert.deepEqual(merged.identity?.aliases, [P2], "birleştirilmiş numara listelenir");

    const fromAlias = await getCum(rad, sP2);
    assert.equal(fromAlias.summary.totalDlp, 1250, "alias çalışması da aynı toplamı görür");
    assert.equal(fromAlias.identity?.canonical, P1, "alias çalışmasının kanonik numarası P1");

    // 4) Zincir: P3 → P2 → P1
    assert.equal((await putAlias(rad, P3, P2, "Eski numara")).status, 200, "zincir adımı eklenir");
    const chained = await getCum(rad, sP1a);
    assert.equal(chained.summary.totalDlp, 1550, "zincirle üç numara birleşir");
    assert.equal(chained.summary.studyCount, 4, "dört çalışma");
    assert.deepEqual([...(chained.identity?.aliases ?? [])].sort(), [P2, P3].sort(), "iki alias listelenir");

    // 5) Döngü ve doğrulama
    const cycle = await putAlias(rad, P1, P2);
    assert.equal(cycle.status, 409, "döngü 409");
    assert.match(((await cycle.json()) as { error: string }).error, /döngü/i, "döngü nedeni açık");
    assert.equal((await putAlias(rad, P1, P1)).status, 400, "kendine eşleştirme 400");
    assert.equal((await aliases.PUT(req("/api/dose/patient-aliases", rad, {
      method: "PUT", headers: { "content-type": "application/json" },
      body: JSON.stringify({ alias: P2, canonical: P1, reason: "ab" }),
    }))).status, 400, "kısa gerekçe 400");
    assert.equal((await delAlias(rad, "YOK-" + tag)).status, 404, "olmayan eşleştirme 404");
    assert.deepEqual((await getCum(rad, sP1a)).summary.totalDlp, 1550, "reddedilen istekler toplamı bozmadı");

    // 6) Kaldırma: P2 bağlantısı silinir → P2 ayrışır, P3→P2 zinciri P2'de durur
    assert.equal((await delAlias(rad, P2)).status, 200, "eşleştirme kaldırılır");
    const unlinked = await getCum(rad, sP1a);
    assert.equal(unlinked.summary.totalDlp, 700, "yalnız P1 kendi toplamı");
    assert.equal(unlinked.summary.studyCount, 2, "P2 çalışması ayrıştı");
    assert.equal(unlinked.identity?.merged, false, "birleşme bitti");

    // 7) Kurum ayrımı: orgB'de aynı P2→P1 eşleştirmesi orgA'yı etkilemez
    assert.equal((await putAlias(radB, P2, P1)).status, 200, "orgB kendi eşleştirmesini yapar");
    assert.equal((await getCum(radB, sOrgB)).summary.totalDlp, 5000, "orgB kendi hasta toplamı");
    assert.equal((await getCum(rad, sP1a)).summary.totalDlp, 700, "orgB eşleştirmesi orgA toplamını değiştirmez");
    const orgAList = (await (await aliases.GET(req("/api/dose/patient-aliases", rad))).json()) as { aliases: { alias: string }[]; count: number };
    // P2→P1 kaldırıldı; P3→P2 zinciri orgA'da duruyor.
    assert.equal(orgAList.count, 1, "orgA yalnız kendi kalan eşleştirmesini görür");
    assert.equal(orgAList.aliases[0]?.alias, P3, "kalan eşleştirme P3");
    const orgBList = (await (await aliases.GET(req("/api/dose/patient-aliases", radB))).json()) as { aliases: { alias: string }[]; count: number };
    assert.equal(orgBList.count, 1, "orgB kendi eşleştirmesini görür");

    // 8) Gizlilik: denetimde hasta numarası yok
    const audits = await db.select().from(auditLogs).where(eq(auditLogs.action, "dose.patient_alias_save"));
    assert.ok(audits.length >= 3, "eşleştirme denetime yazıldı");
    const auditText = JSON.stringify(audits.slice(-6));
    for (const pid of [P1, P2, P3]) {
      assert.ok(!auditText.includes(pid), `denetimde hasta numarası yok (${pid.replace(tag, "…")})`);
    }
    const removed = await db.select().from(auditLogs).where(eq(auditLogs.action, "dose.patient_alias_remove"));
    assert.ok(removed.length >= 1, "kaldırma da denetlenir");

    // 9) Öneriler: salt okuma — varyantlar bulunur, hiçbir şey birleşmez
    assert.equal((await getSugg("", sVarT)).status, 401, "oturumsuz öneri 401");
    assert.equal((await getSugg(tek, sVarT)).status, 403, "teknisyen öneri göremez");
    assert.equal((await getSugg(rad, "abc")).status, 400, "geçersiz UID öneri 400");
    const unk = await getSugg(rad, `${root}.99`);
    assert.equal(unk.status, 200, "bilinmeyen çalışma 200 (boş öneri)");
    assert.deepEqual(unk.body.suggestions, [], "bilinmeyen çalışmada uydurma öneri yok");

    const sg = await getSugg(rad, sVarT);
    assert.equal(sg.status, 200, "öneri okunur");
    assert.equal(sg.body.patientId, PVar, "öneri hedefi çalışmanın numarası");
    const byId = new Map((sg.body.suggestions ?? []).map((s) => [s.patientId, s.reasons]));
    assert.ok(byId.get(PVarCase)?.includes("case"), "harf varyantı önerilir");
    assert.ok(byId.get(PVarSep)?.includes("separators"), "ayırıcı varyantı önerilir");
    assert.ok(byId.get(PVarZero)?.includes("leading-zeros"), "sıfır varyantı önerilir");
    assert.ok(!byId.has(PVarOther), "farklı numara önerilmez");
    assert.ok(!byId.has(PVar), "numaranın kendisi önerilmez");
    // Salt okuma kanıtı: eşleştirme sayısı ve toplam değişmedi.
    const listAfterSugg = (await (await aliases.GET(req("/api/dose/patient-aliases", rad))).json()) as { count: number };
    assert.equal(listAfterSugg.count, 1, "öneri eşleştirme oluşturmaz");
    assert.equal((await getCum(rad, sVarT)).summary.totalDlp, 10, "öneri toplamı birleştirmez");

    // Onay: harf varyantı gerekçeyle eşlenir → aileye girer, öneriden düşer.
    assert.equal((await putAlias(rad, PVarCase, PVar, "Aynı hasta yazım varyantı")).status, 200, "öneri onaylanır");
    const cumAfter = await getCum(rad, sVarT);
    assert.equal(cumAfter.summary.totalDlp, 30, "onay sonrası toplam birleşir (10 + 20)");
    assert.equal(cumAfter.identity?.merged, true, "birleşme işaretlenir");
    const sg2 = await getSugg(rad, sVarT);
    const ids2 = (sg2.body.suggestions ?? []).map((s) => s.patientId);
    assert.ok(!ids2.includes(PVarCase), "aile üyesi artık önerilmez");
    assert.ok(ids2.includes(PVarSep) && ids2.includes(PVarZero), "diğer varyantlar önerilmeye devam eder");

    // Havuz kurumla sınırlı: orgB'nin önerilerinde orgA varyantları yok.
    const sgB = await getSugg(radB, sOrgBVar);
    assert.equal(sgB.status, 200, "orgB önerisi okunur");
    assert.deepEqual(sgB.body.suggestions, [], "orgB havuzunda orgA varyantı yok");

    console.log("PASS hasta kimlik eşleştirme: 401/403 → birleşme → zincir → döngü/400 → kaldırma → kurum ayrımı → gizlilik → öneri (salt okuma/onay/kurum).");
  } finally {
    await db.delete(doseRecords).where(inArray(doseRecords.studyUid, allUids)).catch(() => {});
    await db.delete(patientAliases).where(inArray(patientAliases.org, [orgA, orgB])).catch(() => {});
    if (studyIds.length) await db.delete(studies).where(inArray(studies.id, studyIds)).catch(() => {});
    if (userIds.length) {
      await db.delete(userSessions).where(inArray(userSessions.userId, userIds)).catch(() => {});
      await db.delete(userMemberships).where(inArray(userMemberships.userId, userIds)).catch(() => {});
      await db.delete(users).where(inArray(users.id, userIds)).catch(() => {});
    }
    await pool.end().catch(() => {});
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
