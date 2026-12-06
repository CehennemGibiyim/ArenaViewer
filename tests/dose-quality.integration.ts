/**
 * Kurum doz kalitesi — GERÇEK PostgreSQL + gerçek rota.
 *
 *   DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:55432/app_db \
 *   DOSE_QUALITY_INTEGRATION=1 npm run test:dose-quality-integration
 *
 * Kanıtlanan:
 *   1. oturumsuz **401**, geçersiz `days` **400**,
 *   2. bölge eşlemesi çalışma satırından (gövde bölümü) okunur; CT dışı orana girmez,
 *   3. aşım **kesin** üstünlüktür; oran/medyan doğru,
 *   4. **kurum ayrımı:** başka kurumun kayıtları ne toplama ne orana girer,
 *   5. pencere (days) çalışır,
 *   6. yanıt hasta kimliği/çalışma UID'si taşımaz.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { NextRequest } from "next/server";

async function main() {
  if (process.env.DOSE_QUALITY_INTEGRATION !== "1" || !process.env.DATABASE_URL) {
    console.log(
      "ATLANDI: doz kalitesi entegrasyon testi ayrılmış bir veritabanı ister.\n" +
        "  DATABASE_URL=postgresql://… DOSE_QUALITY_INTEGRATION=1 npm run test:dose-quality-integration"
    );
    return;
  }
  process.env.SESSION_SECRET = process.env.SESSION_SECRET || "ci-only-dose-quality-secret-0123456789";
  process.env.AUTH_MODE = "hesap";
  delete process.env.ACCESS_TOKEN;

  const { db, pool } = await import("../src/db/index");
  const { and, eq, inArray } = await import("drizzle-orm");
  const { users, studies, doseRecords, appSettings, userMemberships, auditLogs } = await import("../src/db/schema");
  const { createSession } = await import("../src/lib/server/sessionStore");
  const { issueSessionCookie, SESSION_COOKIE } = await import("../src/lib/server/session");
  const { ensureDoseRecordSchema } = await import("../src/lib/server/doseRecordRepo");
  const { ensureStudyMetaColumns } = await import("../src/lib/server/studyRepo");
  const { regionMapSettingKey } = await import("../src/lib/regionMap");
  const mapRoute = await import("../src/app/api/dose/region-map/route");
  const { setActiveOrg } = await import("../src/lib/server/membershipRepo");
  const { drlSettingKey } = await import("../src/lib/doseDrl");
  const route = await import("../src/app/api/dose/quality/route");

  const tag = randomUUID().slice(0, 8);
  const root = `1.2.826.0.1.3680043.8.498.${Date.now()}`;
  const orgA = `qa-${tag}`;
  const orgB = `qb-${tag}`;
  const uid = (n: string) => `${root}.${n}`;
  const created: number[] = [];
  const createdStudies: number[] = [];
  const createdSettings: string[] = [];

  const mkUser = async (username: string, role: string) => {
    const ins = await db.insert(users).values({ username, passwordHash: "-", fullName: username, role, active: true }).returning({ id: users.id });
    created.push(ins[0].id);
    return ins[0].id;
  };
  /** Oturum + üyelik + etkin kurum: uç, toplamı oturumun kurumundan okur. */
  const cookieFor = async (uidNum: number, org: string, role: string) => {
    await db.insert(userMemberships).values({ userId: uidNum, org, role, source: "yerel" });
    const rec = await createSession({ userId: uidNum, ttlMs: 60 * 60_000, ip: "127.0.0.1", userAgent: "test" });
    assert.ok(rec, "oturum açıldı");
    assert.ok(await setActiveOrg(rec.id, org), "etkin kurum yazıldı");
    const cookie = issueSessionCookie(uidNum, rec.id, 60 * 60_000);
    assert.ok(cookie, "oturum çerezi imzalandı");
    return `${SESSION_COOKIE}=${cookie}`;
  };
  const mkStudy = async (studyUid: string, org: string, modality: string, bodyPart: string, station = "", protocol = "") => {
    const ins = await db.insert(studies).values({
      studyUid, patientName: "TEST^HASTA", patientId: `P-${tag}`, modality, bodyPart,
      seriesDescription: "BT", org, stationName: station, protocolName: protocol,
    }).returning({ id: studies.id });
    createdStudies.push(ins[0].id);
  };
  const mkDose = async (studyUid: string, org: string, totalDlp: number, daysAgo = 1) => {
    await db.insert(doseRecords).values({
      studyUid, org, patientId: `P-${tag}`, totalDlp, eventCount: 1, source: "dosya",
      capturedAt: new Date(Date.now() - daysAgo * 86_400_000),
    });
  };

  try {
    assert.ok(await ensureDoseRecordSchema(), "dose_records şeması hazır");
    assert.ok(await ensureStudyMetaColumns(), "studies cihaz/protokol kolonları hazır");
    const rad = await mkUser(`dq-rad-${tag}`, "radyolog");
    const tek = await mkUser(`dq-tek-${tag}`, "teknisyen");
    const cRad = { cookie: await cookieFor(rad, orgA, "radyolog") };
    const cTek = { cookie: await cookieFor(tek, orgA, "teknisyen") };

    // Bu kurumun DRL'si (chest 1000, head 1200)
    const key = drlSettingKey(orgA);
    const drlValue = JSON.stringify({ entries: [{ region: "chest", dlp: 1000 }, { region: "head", dlp: 1200 }] });
    const existing = await db.select().from(appSettings).where(eq(appSettings.key, key));
    if (existing.length) {
      await db.update(appSettings).set({ value: drlValue }).where(eq(appSettings.key, key));
    } else {
      await db.insert(appSettings).values({ key, value: drlValue });
      createdSettings.push(key);
    }

    // Kurum A: 3 toraks (1100, 900, 1300) + 1 kafa (500) + 1 MR + 1 eski (200 gün)
    await mkStudy(uid("1"), orgA, "CT", "CHEST", "BT-A", "TORAKS RUTIN");
    await mkStudy(uid("2"), orgA, "CT", "CHEST", "BT-A", "TORAKS RUTIN");
    await mkStudy(uid("3"), orgA, "CT", "TORAKS", "BT-B", "TORAKS DUSUK DOZ");
    await mkStudy(uid("4"), orgA, "CT", "BEYİN", "BT-A", "BEYIN RUTIN");
    await mkStudy(uid("5"), orgA, "CT", "TORAKS", "BT-B", "TORAKS DUSUK DOZ");
    await mkStudy(uid("6"), orgA, "MR", "CHEST", "MR-1", "TORAKS MR");
    await mkStudy(uid("7"), orgA, "CT", "CHEST", "BT-A", "TORAKS RUTIN");
    await mkDose(uid("1"), orgA, 1100);
    await mkDose(uid("2"), orgA, 900);
    await mkDose(uid("3"), orgA, 1300);
    await mkDose(uid("4"), orgA, 500);
    await mkDose(uid("5"), orgA, 1000); // DRL'ye eşit → aşım sayılmaz
    await mkDose(uid("6"), orgA, 5000); // MR → orana girmez
    await mkDose(uid("7"), orgA, 4000, 200); // pencere dışı

    // Kurum B: aynı UID'ler, çok yüksek DLP — A'ya sızmamalı
    await mkStudy(uid("1"), orgB, "CT", "CHEST");
    await mkDose(uid("1"), orgB, 99999);

    const get = (q: string, h: Record<string, string> = cRad) =>
      route.GET(new NextRequest(`http://localhost/api/dose/quality${q}`, { headers: h }));

    // 1) Kimlik ve parametre
    assert.equal((await get("", {})).status, 401, "oturumsuz 401");
    assert.equal((await get("?days=5")).status, 400, "gün alt sınırı 400");
    assert.equal((await get("?days=900")).status, 400, "gün üst sınırı 400");
    assert.equal((await get("?days=abc")).status, 400, "sayı olmayan gün 400");

    // 2) Kurum A özeti (oturum kurumu orgA olmalı)
    const res = await get("?days=90");
    assert.equal(res.status, 200, "kurum A 200");
    const body = (await res.json()) as {
      windowDays: number; studies: number; withDrl: number; exceeded: number; ratePct: number;
      noRegion: number; noDrl: number; invalid: number; days: number;
      byRegion: { region: string; studies: number; exceeded: number; ratePct: number; medianDlp: number; drlDlp: number }[];
      byStation: { station: string; protocol: string; studies: number; exceeded: number; ratePct: number; named: number }[];
      byStationTotal: number;
      stationUnknown: number;
      note: string;
    };
    assert.equal(body.windowDays, 90, "pencere 90 gün");
    assert.equal(body.days, 90, "gün yankılanır");
    const chest = body.byRegion.find((r) => r.region === "chest");
    assert.ok(chest, "chest bölgesi var");
    assert.equal(chest.studies, 4, "pencere içi 4 toraks (eski kayıt hariç)");
    assert.equal(chest.exceeded, 2, "1100 ve 1300 aşım; 900 ve 1200 (eşit) değil");
    assert.equal(chest.ratePct, 50, "oran %50");
    assert.equal(chest.medianDlp, 1050, "medyan (900+1000+1100+1300) → 1050");
    assert.equal(chest.drlDlp, 1000, "kurum DRL'si kullanıldı");
    assert.equal(body.withDrl, 5, "payda: 4 toraks + 1 kafa");
    assert.equal(body.exceeded, 2, "genel aşım 2");
    assert.equal(body.ratePct, 40, "genel oran 2/5 = %40");
    assert.equal(body.noRegion, 1, "MR orana girmez ama sayılır");
    assert.equal(body.note.includes("kurum politikasıdır"), true, "dürüstlük notu var");

    // 2b) Cihaz / protokol kırılımı: kayıt anında çalışma satırından kopyalanır
    const btA = body.byStation.find((x) => x.station === "BT-A" && x.protocol === "TORAKS RUTIN");
    const btB = body.byStation.find((x) => x.station === "BT-B" && x.protocol === "TORAKS DUSUK DOZ");
    assert.ok(btA, "BT-A / TORAKS RUTIN kırılımı var");
    assert.equal(btA.studies, 2, "BT-A iki toraks (900 ve 1100)");
    assert.equal(btA.exceeded, 1, "BT-A'da yalnız 1100 aşım");
    assert.equal(btA.ratePct, 50, "BT-A oranı %50");
    assert.ok(btB, "BT-B / TORAKS DUSUK DOZ kırılımı var");
    assert.equal(btB.studies, 2, "BT-B iki toraks (1300 ve 1000)");
    assert.equal(btB.exceeded, 1, "BT-B'de yalnız 1300 aşım (1000 = DRL, aşım değil)");
    assert.equal(body.byStationTotal, 3, "üç cihaz/protokol kombinasyonu (MR kırılıma girmez)");
    assert.equal(body.stationUnknown, 0, "tüm kayıtlarda cihaz adı var");
    assert.ok(!body.byStation.some((x) => x.station === "MR-1"), "MR çalışması cihaz kırılımına girmez");

    // Kayıt deposundaki kopya: rota ile yazılan kayıt cihaz/protokolü çalışmadan alır
    const recordsRoute = await import("../src/app/api/dose/records/route");
    await mkStudy(uid("8"), orgA, "CT", "CHEST", "BT-C", "TORAKS RUTIN");
    const posted = await recordsRoute.POST(new NextRequest("http://localhost/api/dose/records", {
      method: "POST",
      headers: { ...cRad, "content-type": "application/json" },
      body: JSON.stringify({ studyUid: uid("8"), totalDlp: 950, eventCount: 1 }),
    }));
    assert.equal(posted.status, 200, "rota ile doz kaydı yazıldı");
    const stored = await db.select({ s: doseRecords.stationName, p: doseRecords.protocolName })
      .from(doseRecords).where(and(eq(doseRecords.org, orgA), eq(doseRecords.studyUid, uid("8"))));
    assert.equal(stored[0]?.s, "BT-C", "doz kaydı cihaz adını çalışmadan kopyalar");
    assert.equal(stored[0]?.p, "TORAKS RUTIN", "doz kaydı protokolü çalışmadan kopyalar");
    const afterPost = (await (await get("?days=90")).json()) as { byStation: { station: string; studies: number }[] };
    const btC = afterPost.byStation.find((x) => x.station === "BT-C");
    assert.ok(btC && btC.studies === 1, "yeni kayıt cihaz kırılımında görünür");

    // 3) Kurum ayrımı: B'nin 99999 kaydı A'ya sızmaz
    assert.ok(!JSON.stringify(body).includes("99999"), "başka kurumun dozu yanıtta yok");
    assert.ok(chest.medianDlp < 2000, "başka kurum medyanı bozmadı");

    // 4) Pencere daralır
    const narrow = (await (await get("?days=7")).json()) as { studies: number };
    // 90 gün 6 kayıt, 7 gün 7 kayıt olamaz; POST edilen yeni kayıt sonrası
    // beklenti: 90 gün = 7, 7 gün = 7 (200 günlük hariç, diğerleri son 7 gün içinde).
    assert.equal(narrow.studies, 7, "7 günlük pencerede 200 günlük kayıt dışı, 7 kayıt içeride");

    // 4b) Bölge eşlemesi: eşlenemeyen CT çalışması eşlemeyle orana girer
    await mkStudy(uid("9"), orgA, "CT", "AYAK", "BT-A", "AYAK RUTIN");
    await mkDose(uid("9"), orgA, 800);
    const preMap = (await (await get("?days=90")).json()) as {
      unmatched: { label: string; studies: number }[]; byRegion: { region: string; studies: number }[];
      regionSource: { kurum: number; sozluk: number; yok: number };
    };
    assert.ok(preMap.unmatched.some((u) => u.label === "AYAK"), "eşlenemeyen bölüm listede");
    assert.equal(preMap.regionSource.kurum, 0, "başlangıçta kurum eşlemesi yok");
    assert.equal(preMap.byRegion.find((r) => r.region === "chest")?.studies, 5, "eşlenemeyen çalışma orana girmiyor (5 kayıtlı toraks)");

    // Rol/doğrulama
    const putMap = (body: unknown, h: Record<string, string> = cRad) =>
      mapRoute.PUT(new NextRequest("http://localhost/api/dose/region-map", {
        method: "PUT", headers: { ...h, "content-type": "application/json" }, body: JSON.stringify(body),
      }));
    assert.equal((await putMap({ entries: [] }, {})).status, 401, "oturumsuz PUT 401");
    assert.equal((await putMap({ entries: [{ match: "ayak", region: "chest" }] }, cTek)).status, 403, "teknisyen eşleme yazamaz");
    assert.equal((await putMap({ entries: [{ match: "ayak", region: "kalp" }] })).status, 400, "bilinmeyen bölge 400");

    const savedMap = await putMap({ entries: [{ match: "AYAK", region: "chest" }] });
    assert.equal(savedMap.status, 200, "radyolog eşlemeyi kaydeder");
    const afterMap = (await (await get("?days=90")).json()) as {
      unmatched: { label: string }[]; byRegion: { region: string; studies: number; drlDlp: number }[];
      regionSource: { kurum: number; sozluk: number; yok: number }; ratePct: number;
    };
    assert.equal(afterMap.byRegion.find((r) => r.region === "chest")?.studies, 6, "eşleme sonrası çalışma orana girer");
    assert.ok(afterMap.regionSource.kurum >= 1, "bölge kurum eşlemesinden geldi");
    assert.ok(!afterMap.unmatched.some((u) => u.label === "AYAK"), "eşlenen bölüm listeden çıktı");
    const mapRes = await mapRoute.GET(new NextRequest("http://localhost/api/dose/region-map", { headers: cRad }));
    const mapBody = (await mapRes.json()) as { entries: { match: string; region: string }[]; scope: string; canEdit: boolean };
    assert.equal(mapBody.entries[0]?.match, "ayak", "eşleme normalize edilerek saklandı");
    assert.equal(mapBody.scope, "kurum", "kurum kapsamlı eşleme");
    assert.equal(mapBody.canEdit, true, "radyolog düzenleyebilir");
    const mapAudits = await db.select().from(auditLogs).where(eq(auditLogs.action, "dose.region_map_save"));
    assert.ok(mapAudits.length >= 1, "dose.region_map_save denetimi yazıldı");
    assert.ok(!/TEST\^HASTA|P-/.test(JSON.stringify(mapAudits.at(-1)?.details ?? {})), "denetimde hasta kimliği yok");

    // 5) Teknisyen de okuyabilir; gizlilik
    const tekRes = await get("?days=90", cTek);
    assert.equal(tekRes.status, 200, "teknisyen kalite oranını okuyabilir");
    const raw = JSON.stringify(await tekRes.json());
    assert.ok(!/TEST\^HASTA|P-/.test(raw), "yanıtta hasta kimliği yok");
    assert.ok(!raw.includes(root), "yanıtta çalışma UID'si yok");

    console.log("PASS doz kalitesi: 401 → 400 → bölge eşleme → kesin aşım → oran/medyan → cihaz/protokol → kurumsal bölge eşlemesi → kurum ayrımı → gizlilik.");
  } finally {
    await db.delete(doseRecords).where(inArray(doseRecords.org, [orgA, orgB])).catch(() => {});
    await db.delete(userMemberships).where(inArray(userMemberships.org, [orgA, orgB])).catch(() => {});
    if (createdStudies.length) await db.delete(studies).where(inArray(studies.id, createdStudies)).catch(() => {});
    if (created.length) await db.delete(users).where(inArray(users.id, created)).catch(() => {});
    for (const k of [...createdSettings, regionMapSettingKey(orgA)]) await db.delete(appSettings).where(eq(appSettings.key, k)).catch(() => {});
    await pool.end().catch(() => {});
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
