/**
 * İkinci okuma ataması — GERÇEK PostgreSQL + gerçek rota entegrasyon testi.
 *
 *   DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:55432/app_db \
 *   PEER_ASSIGN_INTEGRATION=1 npm run test:peer-assign-integration
 *
 * Neden entegrasyon: kurallar saf modülde sınanıyor (`tests/peer-assign.test.ts`)
 * ama şunlar yalnız gerçek akışta görülür:
 *   1. Onaysız rapora atama **409**,
 *   2. kendine / raporu yazana atama **400** (gerekçeli),
 *   3. atama kaydı + zil bildirimi (`kind='peer'`) yazılır,
 *   4. aynı rapora ikinci bekleyen atama **409**,
 *   5. ikinci okuma kaydı doğunca atama **kendiliğinden tamamlanır**,
 *   6. `?scope=all` yöneticide tüm kurtarıcıyı verir, olmayan kullanıcıda **403**,
 *   7. hekim kendi atamasını kapatabilir, başkasınınkini **kapatamaz**,
 *   8. iptal edilen atama silinmez (`status='iptal'`) ve rapor yeniden atanabilir.
 *
 * Kimlik: gerçek `user_sessions` + imzalı çerez (sahte başlık yok).
 */
import assert from "node:assert/strict";
import http from "node:http";
import { randomUUID } from "node:crypto";
import { NextRequest } from "next/server";

async function main() {
  if (process.env.PEER_ASSIGN_INTEGRATION !== "1" || !process.env.DATABASE_URL) {
    console.log(
      "ATLANDI: ikinci okuma atama entegrasyon testi ayrılmış bir veritabanı ister.\n" +
        "  DATABASE_URL=postgresql://… PEER_ASSIGN_INTEGRATION=1 npm run test:peer-assign-integration"
    );
    return;
  }
  process.env.SESSION_SECRET = process.env.SESSION_SECRET || "ci-only-peer-assign-secret-0123456789";
  process.env.AUTH_MODE = "hesap";
  delete process.env.ACCESS_TOKEN;

  const { db, pool } = await import("../src/db/index");
  const { eq, inArray } = await import("drizzle-orm");
  const { users, studies, reports, notifications, peerReviews, peerAssignments } = await import("../src/db/schema");
  const { createSession } = await import("../src/lib/server/sessionStore");
  const { issueSessionCookie, SESSION_COOKIE } = await import("../src/lib/server/session");
  const { ensurePeerAssignSchema } = await import("../src/lib/server/peerAssignRepo");
  const assignRoute = await import("../src/app/api/reports/[id]/peer-assign/route");
  const listRoute = await import("../src/app/api/reports/peer-assignments/route");
  const itemRoute = await import("../src/app/api/reports/peer-assignments/[id]/route");
  const peerReviewRoute = await import("../src/app/api/reports/[id]/peer-reviews/route");
  const sweepRoute = await import("../src/app/api/reports/peer-assignments/sweep/route");
  process.env.CRON_SECRET = process.env.CRON_SECRET || "ci-only-cron-secret-0123456789";
  const { getSetting, setSetting } = await import("../src/lib/server/settings");

  // ── Sahte bildirim ağ geçidi (gerçek HTTP): atama dış kanala iletilir mi? ──
  const received: { event?: string; severity?: string; message?: string; studyUid?: string; subject?: string; text?: string }[] = [];
  const gateway = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => { raw += String(c); });
    req.on("end", () => {
      try { received.push(JSON.parse(raw) as (typeof received)[number]); } catch { received.push({}); }
      res.writeHead(200, { "content-type": "application/json" }).end('{"ok":true}');
    });
  });
  await new Promise<void>((r) => gateway.listen(0, "127.0.0.1", () => r()));
  const gwPort = (gateway.address() as { port: number }).port;

  const prevChannels = await getSetting("notifyChannels");
  const prevLegacy = await getSetting("criticalWebhookUrl");

  const tag = randomUUID().slice(0, 8);
  const created: number[] = [];
  const usernames = [`pe-author-${tag}`, `pe-reader-${tag}`, `pe-admin-${tag}`];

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
    await ensurePeerAssignSchema();
    const authorId = await mkUser(usernames[0], "radyolog");
    const readerId = await mkUser(usernames[1], "radyolog");
    const adminId = await mkUser(usernames[2], "yonetici");
    const [cAuthor, cReader, cAdmin] = [await cookieFor(authorId), await cookieFor(readerId), await cookieFor(adminId)];

    const studyId = (
      await db.insert(studies).values({
        studyUid: `1.2.826.0.1.${tag}`, modality: "MR", bodyPart: "BREAST", seriesDescription: "MR Meme",
        patientName: "ANONIM", patientId: `PID-${tag}`,
      }).returning({ id: studies.id })
    )[0].id;

    const mkReport = async (status: string) => {
      const ins = await db
        .insert(reports)
        .values({
          studyId, status, version: 1, technique: "T", findingsText: "F", impression: "I", recommendation: "R",
          createdBy: authorId, contentHash: `h-${randomUUID().slice(0, 6)}`,
        })
        .returning({ id: reports.id });
      return ins[0].id;
    };
    const approvedId = await mkReport("onaylandi");
    const draftId = await mkReport("taslak");

    /* ── 1) Onaysız rapora atama 409 ─────────────────────────────────────── */
    const draftRes = await assignRoute.POST(json("POST", { assignedTo: readerId }, cAdmin), params(draftId));
    assert.equal(draftRes.status, 409, "taslak rapora atama yapılmaz");
    console.log("PASS atama: onaysız rapor reddedildi (409).");

    /* ── 2) Kendine ve yazara atama 400 ──────────────────────────────────── */
    const selfRes = await assignRoute.POST(json("POST", { assignedTo: adminId }, cAdmin), params(approvedId));
    assert.equal(selfRes.status, 400, "kendine atama reddedilir");
    assert.match(((await selfRes.json()) as { error: string }).error, /kendinize/);
    const authorRes = await assignRoute.POST(json("POST", { assignedTo: authorId }, cAdmin), params(approvedId));
    assert.equal(authorRes.status, 400, "raporu yazana atama reddedilir");
    console.log("PASS atama: kendine/raporu yazana atama reddedildi (400, gerekçeli).");

    /* ── 3) Geçerli atama + bildirim ─────────────────────────────────────── */
    const okRes = await assignRoute.POST(json("POST", { assignedTo: readerId, note: "örneklem %5" }, cAdmin), params(approvedId));
    assert.equal(okRes.status, 201, `atama oluşturuldu (${okRes.status})`);
    const okBody = (await okRes.json()) as { assignment: { id: number; status: string; assignedToName: string }; notified: boolean };
    assert.equal(okBody.assignment.status, "bekliyor");
    assert.equal(okBody.notified, true, "bildirim yazıldı (çalışma UID'i var)");
    const notes = await db
      .select({ kind: notifications.kind, message: notifications.message, reportId: notifications.reportId })
      .from(notifications)
      .where(eq(notifications.reportId, approvedId));
    assert.equal(notes.length, 1, "tek bildirim");
    assert.equal(notes[0].kind, "peer", "bildirim türü peer");
    assert.match(notes[0].message, new RegExp(`rapor #${approvedId}`));
    console.log("PASS atama: kayıt + zil bildirimi (kind=peer) yazıldı.");

    /* ── 3b) Dış kanal iletimi (e-posta/SMS/webhook ağ geçidi) ───────────── */
    // Kanal tanımı: eşiği `orta` olan webhook + varsayılan eşikli e-posta.
    await setSetting("criticalWebhookUrl", "");
    await setSetting(
      "notifyChannels",
      JSON.stringify([
        { id: "gw-hook", kind: "webhook", url: `http://127.0.0.1:${gwPort}/hook`, minSeverity: "orta", enabled: true },
        { id: "gw-mail", kind: "email", url: `http://127.0.0.1:${gwPort}/mail`, to: "okuyucu@hastane.local", enabled: true },
      ])
    );
    const thirdId = await mkReport("onaylandi");
    const withChannel = await assignRoute.POST(
      json("POST", { assignedTo: readerId, note: "GİZLİ-NOT hasta Ayşe K." }, cAdmin),
      params(thirdId)
    );
    assert.equal(withChannel.status, 201);
    const chanBody = (await withChannel.json()) as { dispatched: { channels: number; ok: number } };
    assert.equal(chanBody.dispatched.ok, 1, "eşiği tutan tek kanala iletildi (e-posta varsayılan 'yuksek' eşiğini geçmez)");
    assert.equal(received.length, 1, "ağ geçidine tek POST");
    assert.equal(received[0].event, "peer_assignment", "olay türü peer_assignment");
    assert.equal(received[0].severity, "orta");
    assert.match(received[0].message ?? "", new RegExp(`rapor #${thirdId}`));
    assert.ok(!JSON.stringify(received[0]).includes("GİZLİ-NOT"), "serbest gerekçe notu dış kanala gitmez");
    assert.ok(!JSON.stringify(received[0]).includes("Ayşe K."), "not içindeki isim dış kanala gitmez");
    console.log("PASS kanal: atama eşiği tutan kanala iletildi; gerekçe notu kanala sızmadı.");

    /* ── 4) İkinci bekleyen atama 409 ────────────────────────────────────── */
    const dup = await assignRoute.POST(json("POST", { assignedTo: authorId === readerId ? adminId : adminId }, cAdmin), params(approvedId));
    assert.equal(dup.status, 409, "bekleyen atama varken ikincisi açılmaz");
    console.log("PASS atama: ikinci bekleyen atama engellendi (409).");

    /* ── 5) İkinci okuma kaydı atamayı kapatır ───────────────────────────── */
    const reviewRes = await peerReviewRoute.POST(
      json("POST", { result: "kismen-uyumlu", discrepancyType: "", note: "" }, cReader),
      params(approvedId)
    );
    assert.equal(reviewRes.status, 201, "ikinci okuma kaydı yazıldı");
    const closed = (await db.select().from(peerAssignments).where(eq(peerAssignments.reportId, approvedId)))[0];
    assert.equal(closed.status, "tamamlandi", "atama kendiliğinden kapandı");
    assert.ok(closed.completedAt, "tamamlanma zamanı yazıldı");
    console.log("PASS akış: ikinci okuma kaydı atamayı tamamladı.");

    /* ── 6) Liste kapsamı ────────────────────────────────────────────────── */
    const mine = await listRoute.GET(get("http://localhost/api/reports/peer-assignments?scope=mine", cReader));
    assert.equal(mine.status, 200);
    const mineBody = (await mine.json()) as { assignments: { reportId: number }[] };
    assert.ok(mineBody.assignments.some((a) => a.reportId === approvedId), "hekim kendi atamasını görür");
    const forbidden = await listRoute.GET(get("http://localhost/api/reports/peer-assignments?scope=all", cReader));
    assert.equal(forbidden.status, 403, "radyolog tüm atamaları göremez");
    const all = await listRoute.GET(get("http://localhost/api/reports/peer-assignments?scope=all&radiologists=1", cAdmin));
    const allBody = (await all.json()) as { assignments: unknown[]; radiologists?: { id: number }[] };
    assert.equal(all.status, 200);
    assert.ok((allBody.radiologists ?? []).length > 0, "atanabilir hekim listesi döner");
    assert.ok(!JSON.stringify(allBody.radiologists).includes("passwordHash"), "parola özeti sızmaz");
    console.log("PASS liste: kapsam (mine/all) ve 403 doğru; hekim listesi kimlik sızdırmıyor.");

    /* ── 7) Kapatma yetkisi ──────────────────────────────────────────────── */
    const secondId = await mkReport("onaylandi");
    const made = await assignRoute.POST(json("POST", { assignedTo: readerId }, cAdmin), params(secondId));
    assert.equal(made.status, 201);
    const madeBody = (await made.json()) as { assignment: { id: number } };
    const foreign = await itemRoute.PATCH(json("PATCH", { status: "iptal" }, cAuthor), params(madeBody.assignment.id));
    assert.equal(foreign.status, 409, "başkasının ataması kapatılamaz");
    const own = await itemRoute.PATCH(json("PATCH", { status: "iptal" }, cReader), params(madeBody.assignment.id));
    assert.equal(own.status, 200, "hekim kendi atamasını iptal eder");
    const cancelled = (await db.select().from(peerAssignments).where(eq(peerAssignments.id, madeBody.assignment.id)))[0];
    assert.equal(cancelled.status, "iptal", "iptal satırı silinmez");
    console.log("PASS kapatma: sahibi iptal eder, başkası edemez (409), satır silinmez.");

    /* ── 8) İptal sonrası yeniden atama (aynı satır) ─────────────────────── */
    const again = await assignRoute.POST(json("POST", { assignedTo: readerId, note: "yeniden" }, cAdmin), params(secondId));
    assert.equal(again.status, 201, "iptal edilen atama yeniden açılır");
    const againBody = (await again.json()) as { assignment: { id: number; status: string; note: string } };
    assert.equal(againBody.assignment.id, madeBody.assignment.id, "aynı atama satırı kullanılır (yeni satır açılmaz)");
    assert.equal(againBody.assignment.status, "bekliyor");
    assert.equal(againBody.assignment.note, "yeniden");
    const rowCount = await db.select({ id: peerAssignments.id }).from(peerAssignments).where(eq(peerAssignments.reportId, secondId));
    assert.equal(rowCount.length, 1, "rapor başına tek atama satırı");
    console.log("PASS tekillik: rapor başına tek satır; iptal sonrası yeniden atama aynı satırı açar.");

    /* ── 9) Zamanlanmış tarama: hatırlatma + eşik yükseltme ───────────────── */
    // Kimlik kapısı: CRON_SECRET yoksa/yanlışsa 401.
    const noSecret = await sweepRoute.POST(new NextRequest("http://localhost/api/reports/peer-assignments/sweep", { method: "POST" }));
    assert.equal(noSecret.status, 401, "CRON_SECRET olmadan tarama çağrılamaz");

    // İki bekleyen atama: biri 5 günlük (hatırlatma), biri 20 günlük (yükseltme).
    const remindId = await mkReport("onaylandi");
    const escalateId = await mkReport("onaylandi");
    await assignRoute.POST(json("POST", { assignedTo: readerId }, cAdmin), params(remindId));
    await assignRoute.POST(json("POST", { assignedTo: readerId }, cAdmin), params(escalateId));
    const DAYMS = 86_400_000;
    await db.update(peerAssignments)
      .set({ createdAt: new Date(Date.now() - 5 * DAYMS), reminderCount: 0, lastReminderAt: null })
      .where(eq(peerAssignments.reportId, remindId));
    await db.update(peerAssignments)
      .set({ createdAt: new Date(Date.now() - 20 * DAYMS), reminderCount: 0, lastReminderAt: null, escalatedAt: null })
      .where(eq(peerAssignments.reportId, escalateId));

    received.length = 0;
    const sweep1 = await sweepRoute.POST(
      new NextRequest("http://localhost/api/reports/peer-assignments/sweep", {
        method: "POST",
        headers: { authorization: `Bearer ${process.env.CRON_SECRET}` },
      })
    );
    assert.equal(sweep1.status, 200);
    const sw1 = (await sweep1.json()) as { scanned: number; reminded: number; escalated: number; details: { reportId: number; action: string }[] };
    assert.ok(sw1.scanned >= 2, "bekleyen atamalar tarandı");
    assert.equal(sw1.reminded, 1, "5 günlük atama hatırlatıldı");
    assert.equal(sw1.escalated, 1, "20 günlük atama yükseltildi");
    assert.ok(received.length >= 2, "her iki karar için kanal iletisi gitti");
    const escalatedRow = (await db.select().from(peerAssignments).where(eq(peerAssignments.reportId, escalateId)))[0];
    assert.ok(escalatedRow.escalatedAt, "yükseltme zamanı yazıldı");
    assert.equal(escalatedRow.reminderCount, 1);

    // Kota: hemen ikinci tarama yeni ileti üretmez, yükseltme tekrarlanmaz.
    received.length = 0;
    const sweep2 = await sweepRoute.POST(
      new NextRequest("http://localhost/api/reports/peer-assignments/sweep", {
        method: "POST",
        headers: { authorization: `Bearer ${process.env.CRON_SECRET}` },
      })
    );
    const sw2 = (await sweep2.json()) as { reminded: number; escalated: number };
    assert.equal(sw2.reminded, 0, "son hatırlatmadan sonra kota: tekrar gönderim yok");
    assert.equal(sw2.escalated, 0, "eşik yükseltme bir kez yapılır");

    // dryRun: karar verir, göndermez.
    const dry = await sweepRoute.POST(
      new NextRequest("http://localhost/api/reports/peer-assignments/sweep?dryRun=1", {
        method: "POST",
        headers: { authorization: `Bearer ${process.env.CRON_SECRET}` },
      })
    );
    assert.equal(dry.status, 200);
    const dryBody = (await dry.json()) as { dryRun: boolean };
    assert.equal(dryBody.dryRun, true);
    console.log("PASS tarama: hatırlatma (3 gün) + yükseltme (14 gün, bir kez), kota ve dryRun çalışıyor.");
  } finally {
    // Bildirim ayarları ve sahte ağ geçidi geri alınır (kurulum bozulmasın).
    await setSetting("notifyChannels", prevChannels).catch(() => undefined);
    await setSetting("criticalWebhookUrl", prevLegacy).catch(() => undefined);
    await new Promise<void>((r) => gateway.close(() => r()));
    // Temizlik: yalnız bu testin ürettiği satırlar.
    for (const id of created) {
      const uid = (await db.select({ id: users.id }).from(users).where(eq(users.id, id)))[0];
      if (!uid) continue;
      await db.delete(peerReviews).where(inArray(peerReviews.reviewedBy, [id]));
      await db.delete(reports).where(eq(reports.createdBy, id));
      await db.delete(users).where(eq(users.id, id));
    }
    await db.delete(studies).where(eq(studies.studyUid, `1.2.826.0.1.${tag}`));
    await db.delete(notifications).where(eq(notifications.message, `x-${tag}`)).catch(() => undefined);
    await pool.end().catch(() => undefined);
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
