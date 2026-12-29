/** Gerçek PostgreSQL + gerçek shareRepo/route: görüntüleme limiti (f-share). */
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { eq, inArray } from "drizzle-orm";
import { NextRequest } from "next/server";

async function main() {
  if (process.env.SHARE_MAXVIEWS_INTEGRATION !== "1" || !process.env.DATABASE_URL) {
    console.log("ATLANDI: SHARE_MAXVIEWS_INTEGRATION=1 ve ayrılmış DATABASE_URL gerekli");
    return;
  }
  process.env.SESSION_SECRET = "ci-share-maxviews-only-secret";
  process.env.AUTH_MODE = "hesap";
  process.env.TENANT_ISOLATION = "org";
  const { db, pool } = await import("../src/db");
  const { shareLinks } = await import("../src/db/schema");
  const { createShare, getShareLink, openShare, shareGate } = await import("../src/lib/server/shareRepo");
  const { hashAccessCode } = await import("../src/lib/server/shareAccess");
  const tokens: string[] = [];
  const track = (t: string) => { tokens.push(t); return t; };
  try {
    // 1) Limitli bağlantı: iki açılış tüketir, üçüncüsü kapıdan geçemez.
    const limited = await createShare({
      kind: "report", createdBy: null, createdByName: "test", ttlHours: 24, maxAccessCount: 2,
    });
    track(limited.token);
    assert.equal(limited.maxAccessCount, 2, "limit satıra yazılır");
    assert.equal((await shareGate(limited.token, null)).ok, true, "limit dolmadan kapı açık");
    // Rapor bağlı değil: yük 410 döner ama **açılış sayılır** (sayaç artar) —
    // limit davranışı rapor varlığından bağımsız sınanır.
    assert.equal((await openShare(limited.token)).ok, false);
    assert.equal((await getShareLink(limited.token))?.accessCount, 1);
    assert.equal((await openShare(limited.token)).ok, false);
    assert.equal((await getShareLink(limited.token))?.accessCount, 2);
    const gate3 = await shareGate(limited.token, null);
    assert.equal(gate3.ok, false);
    if (!gate3.ok) {
      assert.equal(gate3.status, 410);
      assert.ok(gate3.error.includes("görüntüleme limiti"), `limit mesajı: ${gate3.error}`);
    }
    const third = await openShare(limited.token);
    assert.equal(third.ok, false);
    if (!third.ok) assert.ok(third.error.includes("görüntüleme limiti"));
    assert.equal((await getShareLink(limited.token))?.accessCount, 2, "limit dolunca sayaç artmaz");

    // 2) Eşzamanlı açılışlar son hakkı paylaşamaz: sayaç limiti aşmaz.
    const race = await createShare({
      kind: "report", createdBy: null, createdByName: "test", ttlHours: 24, maxAccessCount: 3,
    });
    track(race.token);
    await Promise.all(Array.from({ length: 6 }, () => openShare(race.token)));
    assert.equal((await getShareLink(race.token))?.accessCount, 3, "eşzamanlı açılışta sayaç 3'te kalır");

    // 3) Kare yüzeyi: limit dolmuşsa son oturumda sunulur, oturum bitince kesilir.
    const framed = await createShare({
      kind: "image", createdBy: null, createdByName: "test", ttlHours: 24, maxAccessCount: 1,
    });
    track(framed.token);
    await db.update(shareLinks)
      .set({ accessCount: 1, lastAccessAt: new Date() })
      .where(eq(shareLinks.token, framed.token));
    assert.equal((await shareGate(framed.token, null, new Date(), "frame")).ok, true, "son oturum karesi serbest");
    assert.equal((await shareGate(framed.token, null)).ok, false, "yük açılışı limite takılır");
    await db.update(shareLinks)
      .set({ lastAccessAt: new Date(Date.now() - 11 * 60_000) })
      .where(eq(shareLinks.token, framed.token));
    const frameGate = await shareGate(framed.token, null, new Date(), "frame");
    assert.equal(frameGate.ok, false, "oturum bitince kare de kesilir");
    if (!frameGate.ok) assert.equal(frameGate.status, 410);

    // 4) Sınırsız bağlantı eskisi gibi davranır.
    const unlimited = await createShare({ kind: "report", createdBy: null, createdByName: "test", ttlHours: 24 });
    track(unlimited.token);
    assert.equal(unlimited.maxAccessCount ?? null, null);
    for (let i = 0; i < 3; i++) await openShare(unlimited.token);
    assert.equal((await shareGate(unlimited.token, null)).ok, true, "sınırsız bağlantıda kapı kapanmaz");

    // 5) Tükenmiş kodlu bağlantı kod sormadan 410 döner (dead-end yok).
    const codedToken = randomBytes(24).toString("hex");
    track(codedToken);
    await db.insert(shareLinks).values({
      token: codedToken, kind: "report", createdByName: "test",
      accessHash: hashAccessCode("123456"),
      expiresAt: new Date(Date.now() + 3600_000),
      accessCount: 0, maxAccessCount: 0,
    });
    const codedGate = await shareGate(codedToken, null);
    assert.equal(codedGate.ok, false);
    if (!codedGate.ok) {
      assert.equal(codedGate.status, 410);
      assert.ok(!codedGate.needsCode, "tükenmiş bağlantı kod istemez");
    }

    // 6) Kurum görüntüleme tavanı rota üzerinden zorlanır (yalnız yeni bağlantılar).
    const { users, userMemberships, userSessions, studies, reports, appSettings } = await import("../src/db/schema");
    const { createSession } = await import("../src/lib/server/sessionStore");
    const { issueSessionCookie, SESSION_COOKIE } = await import("../src/lib/server/session");
    const { setActiveOrg } = await import("../src/lib/server/membershipRepo");
    const { encryptText } = await import("../src/lib/server/crypto");
    const sharesRoute = await import("../src/app/api/shares/route");
    const settingsRoute = await import("../src/app/api/settings/route");
    const tag6 = randomBytes(4).toString("hex");
    const org6 = `org-cap-${tag6}`;
    const uid6 = `1.2.826.0.1.78.${Date.now()}.6`;
    const userIds6: number[] = [];
    const mkUser6 = async (role: "radyolog" | "yonetici") => {
      const [u] = await db.insert(users).values({ username: `cap-${role}-${tag6}`, passwordHash: "-", fullName: `Cap ${role}`, role, active: true }).returning({ id: users.id });
      userIds6.push(u!.id);
      return u!.id;
    };
    const session6 = async (uid: number, role: "radyolog" | "yonetici") => {
      const s = await createSession({ userId: uid, ttlMs: 3_600_000 });
      assert.ok(s, "oturum oluştu");
      await db.insert(userMemberships).values({ userId: uid, org: org6, role }).onConflictDoNothing();
      assert.equal(await setActiveOrg(s!.id, org6), true, "etkin kurum yazıldı");
      return `${SESSION_COOKIE}=${issueSessionCookie(uid, s!.id)}`;
    };
    const rad6 = await mkUser6("radyolog");
    const yon6 = await mkUser6("yonetici");
    const radCookie = await session6(rad6, "radyolog");
    const yonCookie = await session6(yon6, "yonetici");
    const [st6] = await db.insert(studies).values({
      studyUid: uid6, org: org6, modality: "CT", bodyPart: "CHEST", seriesDescription: "BT",
      patientName: encryptText("TEST^CAP"), patientId: encryptText(`CAP-${tag6}`),
    }).returning({ id: studies.id });
    const [rep6] = await db.insert(reports).values({
      studyId: st6!.id, status: "onaylandi", mode: "test", impression: "cap testi", findingsText: "", technique: "", recommendation: "",
      findingsJson: [], findingsApproval: {}, triageLevel: "rutin", triageScore: 0, aiModel: "", engine: "", modelCard: "", createdBy: rad6,
      approvedAt: new Date(), approvedBy: "Dr Cap", keyImageDataUrl: encryptText(JSON.stringify([])),
    }).returning({ id: reports.id });
    const req6 = (path: string, cookie: string, body: unknown) => new NextRequest(`http://localhost${path}`, {
      method: "POST", headers: { cookie, "content-type": "application/json" }, body: JSON.stringify(body),
    });
    const postShare = async (body: Record<string, unknown>) => {
      const res = await sharesRoute.POST(req6("/api/shares", radCookie, body));
      return { status: res.status, body: (await res.json()) as { token?: string; code?: string; maxViews?: number | null; error?: string } };
    };
    try {
      // Tavan yokken sınırsız bağlantı açılır (mevcut davranış).
      const preCap = await postShare({ kind: "report", reportId: rep6!.id, ttlHours: 24 });
      assert.equal(preCap.status, 201, `tavansız sınırsız açılır: ${preCap.body.error}`);
      track(preCap.body.token!);

      // Yazma doğrulaması: liste dışı tavan reddedilir.
      const badCap = await settingsRoute.PUT(req6("/api/settings", yonCookie, { sharePolicy: { requireCode: false, maxTtlHours: 720, maxViewsCap: 7 } }));
      assert.equal(badCap.status, 400, "liste dışı tavan 400");
      assert.equal(((await badCap.json()) as { code?: string }).code, "gecersiz-tavan");

      // Tavan yazılır (10).
      const setCap = await settingsRoute.PUT(req6("/api/settings", yonCookie, { sharePolicy: { requireCode: false, maxTtlHours: 720, maxViewsCap: 10 } }));
      assert.equal(setCap.status, 200, "tavan yazılır");

      const over = await postShare({ kind: "report", reportId: rep6!.id, ttlHours: 24, maxViews: 25 });
      assert.equal(over.status, 400, "tavan üstü limit 400");
      assert.equal(over.body.code, "goruntuleme-politika");
      const unlimited = await postShare({ kind: "report", reportId: rep6!.id, ttlHours: 24 });
      assert.equal(unlimited.status, 400, "tavan varken sınırsız 400");
      assert.equal(unlimited.body.code, "goruntuleme-politika");
      const atCap = await postShare({ kind: "report", reportId: rep6!.id, ttlHours: 24, maxViews: 10 });
      assert.equal(atCap.status, 201, `tavan sınırında açılır: ${atCap.body.error}`);
      assert.equal(atCap.body.maxViews, 10);
      track(atCap.body.token!);

      // Mevcut (tavan öncesi) bağlantı etkilenmez: kapı hâlâ açık.
      assert.equal((await shareGate(preCap.body.token!, null)).ok, true, "önceki sınırsız bağlantı tavandan etkilenmez");

      // Tavan kaldırılınca sınırsız yeniden açılır.
      const clearCap = await settingsRoute.PUT(req6("/api/settings", yonCookie, { sharePolicy: { requireCode: false, maxTtlHours: 720, maxViewsCap: null } }));
      assert.equal(clearCap.status, 200, "tavan kaldırılır");
      const again = await postShare({ kind: "report", reportId: rep6!.id, ttlHours: 24 });
      assert.equal(again.status, 201, "tavan kalkınca sınırsız açılır");
      track(again.body.token!);
    } finally {
      await db.delete(appSettings).where(eq(appSettings.key, "share.policy")).catch(() => {});
      if (userIds6.length) {
        await db.delete(userSessions).where(inArray(userSessions.userId, userIds6)).catch(() => {});
        await db.delete(userMemberships).where(inArray(userMemberships.userId, userIds6)).catch(() => {});
        await db.delete(users).where(inArray(users.id, userIds6)).catch(() => {});
      }
      await db.delete(reports).where(eq(reports.id, rep6!.id)).catch(() => {});
      await db.delete(studies).where(eq(studies.id, st6!.id)).catch(() => {});
    }

    console.log("share-maxviews: PASS (gerçek PostgreSQL: limit, atomik tüketim, kare oturumu, kurum görüntüleme tavanı)");
  } finally {
    if (tokens.length) await db.delete(shareLinks).where(inArray(shareLinks.token, tokens));
    await pool.end();
  }
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
