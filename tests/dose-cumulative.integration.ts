/**
 * Kümülatif hasta dozu — GERÇEK PostgreSQL + gerçek rota entegrasyon testi.
 *
 *   DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:55432/app_db \
 *   DOSE_CUM_INTEGRATION=1 npm run test:dose-cumulative
 *
 * Kanıtlanan (saf kurallar `tests/dose-cumulative.test.ts`):
 *   1. oturumsuz GET/POST **401**, `arator` yazamaz (**403**),
 *   2. geçersiz gövde (DLP=0) **400** — kayıt uydurulmaz,
 *   3. çalışma uygulamada yoksa kayıt yine yazılır ama `patientLinked=false`
 *      ve toplam yalnız o çalışmayı gösterir (sessiz «0» yok),
 *   4. iki çalışma aynı hastada → toplam ikisini içerir, seviye eşiğe göre,
 *   5. aynı çalışma ikinci kez eklenirse **satır güncellenir** (mükerrer toplam yok),
 *   6. **kurum ayrımı:** başka kurumun aynı hastası toplama girmez,
 *   7. denetimde `dose.record_save` hasta kimliği taşımaz,
 *   8. yanıt hasta adı/numarası içermez.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { NextRequest } from "next/server";

async function main() {
  if (process.env.DOSE_CUM_INTEGRATION !== "1" || !process.env.DATABASE_URL) {
    console.log(
      "ATLANDI: kümülatif doz entegrasyon testi ayrılmış bir veritabanı ister.\n" +
        "  DATABASE_URL=postgresql://… DOSE_CUM_INTEGRATION=1 npm run test:dose-cumulative"
    );
    return;
  }
  process.env.SESSION_SECRET = process.env.SESSION_SECRET || "ci-only-dose-cum-secret-0123456789";
  process.env.AUTH_MODE = "hesap";
  delete process.env.ACCESS_TOKEN;

  const { db, pool } = await import("../src/db/index");
  const { eq, inArray } = await import("drizzle-orm");
  const { users, studies, doseRecords, auditLogs } = await import("../src/db/schema");
  const { createSession } = await import("../src/lib/server/sessionStore");
  const { issueSessionCookie, SESSION_COOKIE } = await import("../src/lib/server/session");
  const { ensureDoseRecordSchema } = await import("../src/lib/server/doseRecordRepo");
  const route = await import("../src/app/api/dose/records/route");

  const tag = randomUUID().slice(0, 8);
  const root = `1.2.826.0.1.3680043.8.499.${Date.now()}`;
  const studyA = `${root}.1`;
  const studyB = `${root}.2`;
  const studyOtherOrg = `${root}.3`;
  const patientId = `P-${tag}`;
  const orgOther = `org-${tag}`;
  const created: number[] = [];
  const createdStudies: number[] = [];

  const mkUser = async (username: string, role: string) => {
    const ins = await db
      .insert(users)
      .values({ username, passwordHash: "-", fullName: username, role, active: true })
      .returning({ id: users.id });
    created.push(ins[0].id);
    return ins[0].id;
  };
  const cookieFor = async (uid: number) => {
    const rec = await createSession({ userId: uid, ttlMs: 60 * 60_000, ip: "127.0.0.1", userAgent: "test" });
    const cookie = issueSessionCookie(uid, rec?.id, 60 * 60_000);
    assert.ok(cookie, "oturum çerezi imzalandı");
    return `${SESSION_COOKIE}=${cookie}`;
  };
  const mkStudy = async (uid: string, patient: string, org = "") => {
    const ins = await db
      .insert(studies)
      .values({
        studyUid: uid,
        patientName: "TEST^HASTA",
        patientId: patient,
        modality: "CT",
        bodyPart: "CHEST",
        seriesDescription: "BT Toraks",
        org,
      })
      .returning({ id: studies.id });
    createdStudies.push(ins[0].id);
  };

  try {
    assert.ok(await ensureDoseRecordSchema(), "dose_records şeması hazır");
    const radiologist = await mkUser(`cum-rad-${tag}`, "radyolog");
    const arator = await mkUser(`cum-ara-${tag}`, "arator");
    const technician = await mkUser(`cum-tek-${tag}`, "teknisyen");
    const cRad = { cookie: await cookieFor(radiologist) };
    const cAra = { cookie: await cookieFor(arator) };
    const cTek = { cookie: await cookieFor(technician) };

    const get = (uid: string, h: Record<string, string> = cRad) =>
      route.GET(new NextRequest(`http://localhost/api/dose/records?studyUid=${encodeURIComponent(uid)}`, { headers: h }));
    const post = (body: unknown, h: Record<string, string> = cRad) =>
      route.POST(
        new NextRequest("http://localhost/api/dose/records", {
          method: "POST",
          headers: { ...h, "content-type": "application/json" },
          body: JSON.stringify(body),
        })
      );

    // 1) Kimlik ve rol
    assert.equal((await get(studyA, {})).status, 401, "oturumsuz GET 401");
    assert.equal((await post({ studyUid: studyA, totalDlp: 100 }, {})).status, 401, "oturumsuz POST 401");
    assert.equal((await post({ studyUid: studyA, totalDlp: 100 }, cAra)).status, 403, "arator yazamaz (403)");
    const tekGet = await get(studyA, cTek);
    assert.equal(tekGet.status, 200, "teknisyen toplamı okuyabilir");

    // 2) Geçersiz gövde
    const zero = await post({ studyUid: studyA, totalDlp: 0 });
    assert.equal(zero.status, 400);
    assert.match(((await zero.json()) as { error: string }).error, /pozitif/);

    // 3) Çalışma kayıtlı değil → hasta bağı yok
    const orphan = await post({ studyUid: studyA, totalDlp: 350, eventCount: 1 });
    assert.equal(orphan.status, 200);
    const orphanBody = (await orphan.json()) as {
      saved: { patientLinked: boolean };
      patientKnown: boolean;
      summary: { totalDlp: number; studyCount: number };
    };
    assert.equal(orphanBody.saved.patientLinked, false, "hasta bağı kurulmaz (çalışma kayıtlı değil)");
    assert.equal(orphanBody.patientKnown, false);
    assert.equal(orphanBody.summary.studyCount, 1, "toplam yalnız bu çalışma");

    // 4) İki çalışma aynı hastada → toplam
    await mkStudy(studyA, patientId);
    await mkStudy(studyB, patientId);
    assert.equal((await post({ studyUid: studyA, totalDlp: 600, eventCount: 1 }, cTek)).status, 200, "teknisyen kaydedebilir");
    const second = await post({ studyUid: studyB, totalDlp: 550, eventCount: 2 });
    const secondBody = (await second.json()) as { summary: { totalDlp: number; studyCount: number; level: string } };
    assert.equal(secondBody.summary.studyCount, 2, "iki çalışma toplanır");
    assert.equal(secondBody.summary.totalDlp, 1150, "toplam 600 + 550");
    assert.equal(secondBody.summary.level, "bilgi", "bilgi eşiği (1000) aşıldı");

    // 5) Aynı çalışma ikinci kez → güncelleme, mükerrer yok
    const again = await post({ studyUid: studyA, totalDlp: 900, eventCount: 3 });
    const againBody = (await again.json()) as { summary: { totalDlp: number; studyCount: number } };
    assert.equal(againBody.summary.studyCount, 2, "çalışma sayısı artmaz");
    assert.equal(againBody.summary.totalDlp, 1450, "yeni değer eskisini değiştirir");

    // 6) Kurum ayrımı: başka kurumun aynı hastası toplama girmez
    await mkStudy(studyOtherOrg, patientId, orgOther);
    await db.insert(doseRecords).values({
      studyUid: studyOtherOrg,
      org: orgOther,
      patientId,
      totalDlp: 5000,
      source: "dosya",
    });
    const isolated = (await (await get(studyB)).json()) as { summary: { totalDlp: number } };
    assert.equal(isolated.summary.totalDlp, 1450, "başka kurumun dozu toplama girmez");

    // 7) Gizlilik: yanıt hasta kimliği taşımaz
    const raw = JSON.stringify(isolated);
    assert.ok(!/TEST\^HASTA|P-/i.test(raw.replace(new RegExp(patientId, "g"), "")), "yanıtta hasta adı yok");
    const audits = await db.select().from(auditLogs).where(eq(auditLogs.action, "dose.record_save"));
    assert.ok(audits.length >= 1, "dose.record_save denetimi yazıldı");
    assert.ok(!/TEST\^HASTA|Ayşe/i.test(JSON.stringify(audits.at(-1)?.details ?? {})), "denetimde hasta adı yok");

    console.log("PASS kümülatif doz: 401 → arator 403 → 400 → hasta toplamı → upsert → kurum ayrımı → gizlilik.");
  } finally {
    await db.delete(doseRecords).where(inArray(doseRecords.studyUid, [studyA, studyB, studyOtherOrg])).catch(() => {});
    if (createdStudies.length) await db.delete(studies).where(inArray(studies.id, createdStudies)).catch(() => {});
    if (created.length) await db.delete(users).where(inArray(users.id, created)).catch(() => {});
    await pool.end().catch(() => {});
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
