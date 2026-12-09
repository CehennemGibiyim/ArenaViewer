/**
 * RADPEER konferans/toplantı — GERÇEK PostgreSQL + gerçek rota entegrasyon testi.
 *
 *   DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:55432/app_db \
 *   PEER_CONFERENCE_INTEGRATION=1 npm run test:peer-conference-integration
 *
 * Neden entegrasyon: kurallar saf modülde sınanıyor
 * (`tests/peer-conference.test.ts`); şunlar yalnız gerçek akışta görülür:
 *   1. yeni tablo `canRunDdl()` ile kurulur (ölç → kur),
 *   2. vaka **gerçek rapora** bağlanır; olmayan rapor **400**,
 *   3. RADPEER puanı **sunucuda** çözülür (istemci puan gönderse de yok sayılır),
 *   4. aynı rapor toplantıya iki kez eklenmez (400),
 *   5. vakasız toplantı kapatılamaz; kapatılan toplantı **değişmez** (400),
 *   6. iptal gerekçesiz olmaz, iptal/yapılmış toplantı geri açılmaz,
 *   7. tutanak metni **rapor numarası ve vaka notu içermez**, `no-store`,
 *   8. kurum kapsamı: başka kurum kodu toplantıyı göremez,
 *   9. gündeme giren vaka kuyruktan düşer.
 *
 * Kimlik: gerçek `user_sessions` + imzalı çerez (sahte başlık yok).
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { NextRequest } from "next/server";

async function main() {
  if (process.env.PEER_CONFERENCE_INTEGRATION !== "1" || !process.env.DATABASE_URL) {
    console.log(
      "ATLANDI: konferans entegrasyon testi ayrılmış bir veritabanı ister.\n" +
        "  DATABASE_URL=postgresql://… PEER_CONFERENCE_INTEGRATION=1 npm run test:peer-conference-integration",
    );
    return;
  }
  process.env.SESSION_SECRET = process.env.SESSION_SECRET || "ci-only-peer-conf-secret-0123456789";
  process.env.AUTH_MODE = "hesap";
  delete process.env.ACCESS_TOKEN;

  const { db, pool } = await import("../src/db/index");
  const { eq, inArray } = await import("drizzle-orm");
  const { users, studies, reports, peerReviews, peerConferences } = await import("../src/db/schema");
  const { createSession } = await import("../src/lib/server/sessionStore");
  const { issueSessionCookie, SESSION_COOKIE } = await import("../src/lib/server/session");
  const { ensurePeerConferenceSchema, getConference, conferenceCaseQueue } = await import("../src/lib/server/peerConferenceRepo");
  const listRoute = await import("../src/app/api/reports/peer-conferences/route");
  const itemRoute = await import("../src/app/api/reports/peer-conferences/[id]/route");
  const minutesRoute = await import("../src/app/api/reports/peer-conferences/[id]/minutes/route");

  const tag = randomUUID().slice(0, 8);
  const created: number[] = [];
  const conferenceIds: number[] = [];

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
  const json = (method: string, body: unknown, cookie: string) =>
    new NextRequest("http://localhost/api/x", {
      method,
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify(body),
    });
  const get = (url: string, cookie: string) => new NextRequest(url, { headers: { cookie } });
  const params = (id: number) => ({ params: Promise.resolve({ id: String(id) }) });

  try {
    assert.equal(await ensurePeerConferenceSchema(), true, "konferans şeması kuruldu/ölçüldü");

    const adminId = await mkUser(`pc-admin-${tag}`, "yonetici");
    const readerId = await mkUser(`pc-doc-${tag}`, "radyolog");
    const [cAdmin, cReader] = [await cookieFor(adminId), await cookieFor(readerId)];

    const studyId = (
      await db
        .insert(studies)
        .values({
          studyUid: `1.2.826.0.1.${tag}`,
          modality: "MR",
          bodyPart: "BREAST",
          seriesDescription: "MR Meme",
          patientName: "ANONIM",
          patientId: `PID-${tag}`,
        })
        .returning({ id: studies.id })
    )[0].id;

    const mkReport = async () => {
      const ins = await db
        .insert(reports)
        .values({
          studyId,
          status: "onaylandi",
          version: 1,
          technique: "T",
          findingsText: "F",
          impression: "I",
          recommendation: "R",
          createdBy: adminId,
          contentHash: `h-${randomUUID().slice(0, 6)}`,
        })
        .returning({ id: reports.id });
      return ins[0].id;
    };
    const r1 = await mkReport();
    const r2 = await mkReport();
    // r1'in ikinci okuması: uyumsuz (puan 3). r2'nin kaydı yok → puansız vaka.
    await db.insert(peerReviews).values({
      reportId: r1,
      result: "uyumsuz",
      discrepancyType: "yorum farkı",
      note: "iç not",
      reviewedBy: readerId,
      reviewedByName: `pc-doc-${tag}`,
      contentHash: "x",
    });

    /* ── 1) Toplantı oluşturma + doğrulama ───────────────────────────────── */
    const badDay = await listRoute.POST(json("POST", { title: "Kalite", heldAt: "2026-02-31" }, cAdmin));
    assert.equal(badDay.status, 400, "olmayan gün reddedilir");

    const made = await listRoute.POST(
      json(
        "POST",
        { title: "  Kalite toplantısı  ", heldAt: "2026-05-04", chair: "Dr. A", participants: "Dr. A, Dr. B", minutes: "" },
        cAdmin,
      ),
    );
    assert.equal(made.status, 201, `toplantı oluşturuldu (${made.status})`);
    const madeBody = (await made.json()) as { conference: { id: number; status: string; title: string; participants: string[] } };
    const confId = madeBody.conference.id;
    conferenceIds.push(confId);
    assert.equal(madeBody.conference.status, "planlandi");
    assert.equal(madeBody.conference.title, "Kalite toplantısı");
    assert.equal(madeBody.conference.participants.length, 2);
    console.log("PASS toplantı: doğrulama ve oluşturma (planlandi) çalışıyor.");

    /* ── 2) Vaka: gerçek rapor zorunlu, puan sunucuda çözülür ─────────────── */
    const ghost = await itemRoute.POST(
      json("POST", { reportId: 999_999_999, decision: "tartisildi", note: "" }, cAdmin),
      params(confId),
    );
    assert.equal(ghost.status, 400, "olmayan rapor gündeme giremez");
    assert.match(((await ghost.json()) as { error: string }).error, /bulunamadı/);

    const noOwner = await itemRoute.POST(
      json("POST", { reportId: r1, decision: "eylem", owner: "", dueDate: "2026-06-01", note: "" }, cAdmin),
      params(confId),
    );
    assert.equal(noOwner.status, 400, "«eylem» sorumlusuz reddedilir");

    const added = await itemRoute.POST(
      json(
        "POST",
        // İstemci puan/uyuşmazlık göndermeye çalışsa da sunucu kendi çözer.
        { reportId: r1, decision: "eylem", owner: "Dr. B", dueDate: "2026-06-01", note: "hasta Ayşe K. — iç not", score: 1 },
        cAdmin,
      ),
      params(confId),
    );
    assert.equal(added.status, 201, `vaka eklendi (${added.status})`);
    const addedBody = (await added.json()) as {
      conference: { cases: { reportId: number; score: number | null; reviewId: number | null; decision: string }[] };
      summary: { actions: number };
    };
    assert.equal(addedBody.conference.cases.length, 1);
    assert.equal(addedBody.conference.cases[0].score, 3, "puan sunucuda çözüldü (istemcinin 1'i yok sayıldı)");
    assert.ok(addedBody.conference.cases[0].reviewId, "vaka son ikinci okuma kaydına bağlandı");
    assert.equal(addedBody.summary.actions, 1);
    console.log("PASS vaka: gerçek rapora bağlandı, puan sunucuda çözüldü, istemci puanı yok sayıldı.");

    const dup = await itemRoute.POST(json("POST", { reportId: r1, decision: "tartisildi" }, cAdmin), params(confId));
    assert.equal(dup.status, 400, "aynı rapor iki kez eklenmez");
    assert.match(((await dup.json()) as { error: string }).error, /zaten var/);

    // İkinci okuması olmayan rapor: puansız vaka kabul edilir (gündem planlanır).
    const unscored = await itemRoute.POST(json("POST", { reportId: r2, decision: "tartisildi" }, cReader), params(confId));
    assert.equal(unscored.status, 201, "radyolog da gündeme vaka ekleyebilir");
    const unscoredBody = (await unscored.json()) as { conference: { cases: { score: number | null; reviewId: number | null }[] }; summary: { unscored: number } };
    assert.equal(unscoredBody.conference.cases[1].score, null);
    assert.equal(unscoredBody.conference.cases[1].reviewId, null);
    assert.equal(unscoredBody.summary.unscored, 1);
    console.log("PASS vaka: tekrar reddedildi; ikinci okuması olmayan vaka «puansız» olarak izleniyor.");

    /* ── 3) Kuyruk: gündeme giren vaka kuyruktan düşer ────────────────────── */
    const queue = await conferenceCaseQueue("", 50);
    assert.ok(!queue.some((q) => q.reportId === r1), "gündemdeki vaka kuyruğa dönmez");
    assert.ok(!queue.some((q) => q.reportId === r2), "gündemdeki puansız vaka da kuyruğa dönmez");
    console.log("PASS kuyruk: toplantıya giren vakalar kuyruktan düştü.");

    /* ── 4) Gündemden çıkarma + vakasız kapatma ──────────────────────────── */
    const removed = await itemRoute.DELETE(
      new NextRequest(`http://localhost/api/x?reportId=${r2}`, { method: "DELETE", headers: { cookie: cAdmin } }),
      params(confId),
    );
    assert.equal(removed.status, 200, "vaka gündemden çıkarılır");
    const missing = await itemRoute.DELETE(
      new NextRequest(`http://localhost/api/x?reportId=${r2}`, { method: "DELETE", headers: { cookie: cAdmin } }),
      params(confId),
    );
    assert.equal(missing.status, 400, "gündemde olmayan vaka çıkarılamaz");
    console.log("PASS gündem: vaka çıkarma ve tekrar çıkarma reddi doğru.");

    /* ── 5) Durum geçişleri: monoton ─────────────────────────────────────── */
    const noReason = await itemRoute.PATCH(json("PATCH", { status: "iptal" }, cAdmin), params(confId));
    assert.equal(noReason.status, 400, "gerekçesiz iptal reddedilir");

    const held = await itemRoute.PATCH(json("PATCH", { status: "yapildi" }, cAdmin), params(confId));
    assert.equal(held.status, 200, "vakalı toplantı kapatılır");
    assert.equal(((await held.json()) as { conference: { status: string } }).conference.status, "yapildi");

    const reopen = await itemRoute.PATCH(json("PATCH", { status: "planlandi" }, cAdmin), params(confId));
    assert.equal(reopen.status, 400, "yapılmış toplantı geri alınamaz");
    const lateCancel = await itemRoute.PATCH(json("PATCH", { status: "iptal", cancelReason: "geç" }, cAdmin), params(confId));
    assert.equal(lateCancel.status, 400, "yapılmış toplantı iptal edilemez");
    const lateCase = await itemRoute.POST(json("POST", { reportId: r2, decision: "tartisildi" }, cAdmin), params(confId));
    assert.equal(lateCase.status, 400, "kapanmış toplantıya vaka eklenmez");
    const lateRemove = await itemRoute.DELETE(
      new NextRequest(`http://localhost/api/x?reportId=${r1}`, { method: "DELETE", headers: { cookie: cAdmin } }),
      params(confId),
    );
    assert.equal(lateRemove.status, 400, "kapanmış toplantının gündemi değişmez");
    console.log("PASS durum: yapıldı terminal — geri alma, iptal, vaka ekleme/çıkarma reddedildi.");

    /* ── 6) Tutanak: yapıldıktan sonra yazılır, iptalde yazılmaz ──────────── */
    const minutes = await itemRoute.PATCH(
      json("PATCH", { minutes: "Uzlaşıldı: kontrol listesi güncellenecek." }, cAdmin),
      params(confId),
    );
    assert.equal(minutes.status, 200, "kapanmış toplantıya tutanak yazılır");
    const headerLate = await itemRoute.PATCH(json("PATCH", { title: "Yeni başlık" }, cAdmin), params(confId));
    assert.equal(headerLate.status, 400, "kapanmış toplantının başlığı değişmez");
    console.log("PASS tutanak: kapanmış toplantıda tutanak yazılabilir, başlık kilitli.");

    /* ── 7) Kimliksiz tutanak metni ──────────────────────────────────────── */
    const minutesRes = await minutesRoute.GET(get(`http://localhost/api/x`, cAdmin), params(confId));
    assert.equal(minutesRes.status, 200);
    assert.equal(minutesRes.headers.get("cache-control"), "no-store", "tutanak önbelleklenmez");
    const minutesBody = (await minutesRes.json()) as { text: string; privacyNote: string };
    assert.match(minutesBody.text, /RADPEER kalite toplantısı/);
    assert.match(minutesBody.text, /sorumlu: Dr\. B/);
    assert.ok(!minutesBody.text.includes(String(r1)), "rapor numarası tutanağa girmez");
    assert.ok(!minutesBody.text.includes("Ayşe K."), "vaka notu tutanağa girmez");
    assert.match(minutesBody.text, /Kurum notu/, "kurum notu ayrı başlıkla eklenir");
    assert.match(minutesBody.privacyNote, /hasta bilgisi/);
    console.log("PASS tutanak: metin kimliksiz (rapor no + vaka notu yok), uyarı dönüyor, no-store.");

    /* ── 8) Kurum kapsamı ───────────────────────────────────────────────── */
    assert.equal(await getConference(confId, "baska-kurum"), null, "başka kurum toplantıyı göremez");
    const missingConf = await itemRoute.GET(get("http://localhost/api/x", cAdmin), params(987_654_321));
    assert.equal(missingConf.status, 404, "olmayan toplantı 404");
    console.log("PASS kapsam: kurum dışı erişim repo düzeyinde reddedildi.");

    /* ── 9) Liste + iptal akışı (ikinci toplantı) ────────────────────────── */
    const c2 = await listRoute.POST(json("POST", { title: "İkinci toplantı", heldAt: "2026-05-11" }, cReader));
    assert.equal(c2.status, 201);
    const c2Id = ((await c2.json()) as { conference: { id: number } }).conference.id;
    conferenceIds.push(c2Id);
    const noCasesClose = await itemRoute.PATCH(json("PATCH", { status: "yapildi" }, cReader), params(c2Id));
    assert.equal(noCasesClose.status, 400, "vakasız toplantı kapatılamaz");
    const cancelled = await itemRoute.PATCH(json("PATCH", { status: "iptal", cancelReason: "  başkan izinli " }, cReader), params(c2Id));
    assert.equal(cancelled.status, 200, "gerekçeli iptal kabul edilir");
    const cancelledBody = (await cancelled.json()) as { conference: { status: string; cancelReason: string } };
    assert.equal(cancelledBody.conference.cancelReason, "başkan izinli", "gerekçe kırpılıp saklandı");
    const revive = await itemRoute.PATCH(json("PATCH", { status: "yapildi" }, cReader), params(c2Id));
    assert.equal(revive.status, 400, "iptal toplantı yeniden açılamaz");
    const cancelMinutes = await itemRoute.PATCH(json("PATCH", { minutes: "x" }, cReader), params(c2Id));
    assert.equal(cancelMinutes.status, 400, "iptal toplantıya tutanak yazılmaz");

    const list = await listRoute.GET(get("http://localhost/api/reports/peer-conferences?queue=1", cAdmin));
    assert.equal(list.status, 200);
    const listBody = (await list.json()) as {
      conferences: { id: number; status: string; summary: { cases: number } }[];
      queue: { reportId: number }[];
      privacyNote: string;
    };
    const seen = new Map(listBody.conferences.map((c) => [c.id, c]));
    assert.equal(seen.get(confId)?.status, "yapildi");
    assert.equal(seen.get(c2Id)?.status, "iptal");
    assert.ok(Array.isArray(listBody.queue), "gündem kuyruğu döner");
    assert.match(listBody.privacyNote, /Vaka notları/);
    console.log("PASS liste: durumlar, özet ve kuyruk tek yanıtta; iptal terminal.");
  } finally {
    // Temizlik: yalnız bu testin ürettiği satırlar.
    if (conferenceIds.length) await db.delete(peerConferences).where(inArray(peerConferences.id, conferenceIds)).catch(() => undefined);
    for (const id of created) {
      const uid = (await db.select({ id: users.id }).from(users).where(eq(users.id, id)))[0];
      if (!uid) continue;
      await db.delete(peerReviews).where(eq(peerReviews.reviewedBy, id));
      await db.delete(reports).where(eq(reports.createdBy, id));
      await db.delete(users).where(eq(users.id, id));
    }
    await db.delete(studies).where(eq(studies.studyUid, `1.2.826.0.1.${tag}`));
    await pool.end().catch(() => undefined);
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
