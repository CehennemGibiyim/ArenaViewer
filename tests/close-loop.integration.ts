/**
 * Kapanış döngüsü + takip uyarısı — GERÇEK PostgreSQL entegrasyon testi.
 *
 * Yalnız ayrılmış test veritabanına karşı çalışır:
 *   DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:55432/app_db \
 *   CLOSE_LOOP_INTEGRATION=1 npm run test:close-loop-integration
 *
 * Yerel veritabanı: `node scripts/local-postgres.mjs start`
 *
 * Kanıtlanan (hepsi kodun gerçek davranışı, mock yok):
 *  1. Süresi geçmiş kritik bildirim ESKALE edilir; rol ve kişi ayrı alanlara yazılır.
 *  2. Eskalasyon bir kez yapılır — ikinci tarama yeni eskalasyon üretmez.
 *  3. Alınmamış bildirim için hatırlatma damgalanır; 15 dk dolmadan tekrar üretilmez.
 *  4. "Alındı" verilmiş bildirim hatırlatma/eskalasyon üretmez (kapanış tamam).
 *  5. Yaklaşan takip görevi uyarı üretir; aynı görev 24 saat içinde tekrar uyarılmaz.
 *  6. Takip kapanışı sonuç metnini ve "kim doğruladı" bilgisini kalıcı yazar.
 *  7. Kapanış defteri (ledger) kim/ne zaman zincirini dışa aktarır.
 *  8. Geçersiz eskalasyon rolü açık hatayla reddedilir (sessiz varsayılana düşmez).
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

async function main() {
  if (process.env.CLOSE_LOOP_INTEGRATION !== "1" || !process.env.DATABASE_URL) {
    throw new Error("Yalnız ayrılmış test veritabanı: CLOSE_LOOP_INTEGRATION=1 ve DATABASE_URL gerekli.");
  }
  const { db, pool } = await import("../src/db/index");
  const { notifications } = await import("../src/db/schema");
  const { eq, sql } = await import("drizzle-orm");
  const { markNotificationRead, notificationReadsFor } =
    await import("../src/lib/server/notificationReadsRepo");
  const { runCloseLoopSweep, confirmFollowupOutcome, closureLedger, parseEscalationTarget } =
    await import("../src/lib/server/closeLoopSweep");
  const { loopStatus } = await import("../src/lib/closeLoopRules");

  const MIN = 60_000;
  const now = Date.now();
  const tag = randomUUID().slice(0, 8);
  const actor = { id: 0, username: "test-sweep", fullName: "Test Tarama" };
  const ids: number[] = [];

  const create = async (v: {
    severity: string;
    ageMinutes: number;
    kind?: string;
    ack?: boolean;
    dueDate?: string;
    ackAt?: boolean;
    relayed?: boolean;
  }) => {
    const row = (await db.insert(notifications).values({
      kind: v.kind ?? "finding",
      severity: v.severity,
      studyUid: `1.2.3.${tag}`,
      message: `test ${v.severity} ${tag}`,
      createdAt: new Date(now - v.ageMinutes * MIN),
      ackAt: v.ack ? new Date(now - 5 * MIN) : null,
      ackBy: v.ack ? 1 : null,
      ackByName: v.ack ? "Test" : "",
      relayedAt: v.relayed ? new Date(now - 4 * MIN) : null,
      relayedTo: v.relayed ? "Test kanalı" : "",
      dueDate: v.dueDate ?? "",
      status: "acik",
    }).returning({ id: notifications.id }))[0].id;
    ids.push(row);
    return row;
  };
  const read = async (id: number) => (await db.select().from(notifications).where(eq(notifications.id, id)).limit(1))[0];

  try {
    // ── 1-2) Eskalasyon bir kez, rol+kişi ayrı alanlarda ────────────────────
    const esc = await create({ severity: "kritik", ageMinutes: 45 });
    const r1 = await runCloseLoopSweep({
      target: { role: "sorumlu-uzman", contact: "Dr. Test — 0212" },
      actor, now, dispatch: false,
    });
    assert.ok(r1.escalated >= 1, `süresi geçmiş kritik bildirim eskale edilmeli (${r1.escalated})`);
    const escRow = await read(esc);
    assert.equal(escRow.escalated, true);
    assert.equal(escRow.escalationRole, "sorumlu-uzman", "eskalasyon rolü ayrı alanda saklanır");
    assert.equal(escRow.escalationContact, "Dr. Test — 0212");
    assert.match(escRow.relayedTo, /^eskalasyon:sorumlu-uzman:/, "iletim kanıtı metni korunur");
    assert.ok(escRow.escalatedAt, "eskalasyon zaman damgası yazılır");

    const r2 = await runCloseLoopSweep({ actor, now: now + 1 * MIN, dispatch: false });
    assert.equal(r2.escalated, 0, "aynı bildirim ikinci kez eskale edilmez");

    // ── 3) Hatırlatma: damga + 15 dk sınırı ─────────────────────────────────
    const rem = await create({ severity: "yuksek", ageMinutes: 70 });
    const r3 = await runCloseLoopSweep({ actor, now: now + 2 * MIN, dispatch: false });
    assert.ok(r3.reminded >= 1, `alınmamış bildirim hatırlatılmalı (${r3.reminded})`);
    const remRow = await read(rem);
    assert.ok(remRow.lastReminderAt, "hatırlatma zamanı damgalanır");
    assert.ok((remRow.reminderCount ?? 0) >= 1, "hatırlatma sayacı artar");
    const stamp1 = remRow.lastReminderAt;
    const r4 = await runCloseLoopSweep({ actor, now: now + 5 * MIN, dispatch: false });
    const remRow2 = await read(rem);
    assert.equal(String(remRow2.lastReminderAt), String(stamp1), "15 dk dolmadan yeniden hatırlatılmaz");
    const r5 = await runCloseLoopSweep({ actor, now: now + 20 * MIN, dispatch: false });
    const remRow3 = await read(rem);
    assert.ok(r5.reminded >= 1);
    assert.notEqual(String(remRow3.lastReminderAt), String(stamp1), "15 dk sonra hatırlatma yenilenir");

    // ── 4) Alınmış bildirim dokunulmaz ─────────────────────────────────────
    const acked = await create({ severity: "kritik", ageMinutes: 120, ack: true, relayed: true });
    await runCloseLoopSweep({ actor, now: now + 25 * MIN, dispatch: false });
    const ackedRow = await read(acked);
    assert.equal(ackedRow.escalated, false, "alınmış bildirim eskale edilmez");
    assert.equal(ackedRow.lastReminderAt, null, "alınmış bildirime hatırlatma yazılmaz");
    const st = loopStatus({
      id: acked, severity: ackedRow.severity, createdAt: ackedRow.createdAt,
      ackAt: ackedRow.ackAt, relayedAt: ackedRow.relayedAt,
    }, now + 25 * MIN);
    assert.equal(st.state, "iletildi", "alındı + iletim → kapanış tamam");

    // ── 5-6) Takip uyarısı ve kapanış kanıtı ───────────────────────────────
    const day = 86_400_000;
    const isoDay = (t: number) => new Date(t).toISOString().slice(0, 10);
    const soon = await create({ severity: "orta", kind: "followup", ageMinutes: 5, dueDate: isoDay(now + 3 * day) });
    const late = await create({ severity: "yuksek", kind: "followup", ageMinutes: 5, dueDate: isoDay(now - 2 * day) });
    const r6 = await runCloseLoopSweep({ actor, now: now + 30 * MIN, dispatch: false });
    assert.ok(r6.followupAlerts >= 2, `yaklaşan + geciken takip uyarılmalı (${r6.followupAlerts})`);
    const soonRow = await read(soon);
    assert.ok(soonRow.lastReminderAt, "takip uyarısı damgalanır");
    const r7 = await runCloseLoopSweep({ actor, now: now + 40 * MIN, dispatch: false });
    assert.equal((await read(soon)).reminderCount, soonRow.reminderCount, "24 saat içinde tekrar uyarı yok");

    await confirmFollowupOutcome({ id: late, outcomeText: "Kontrol BT'de nodül stabil.", actor });
    const lateRow = await read(late);
    assert.equal(lateRow.status, "tamamlandi");
    assert.equal(lateRow.outcomeText, "Kontrol BT'de nodül stabil.", "sonuç metni kalıcı");
    assert.equal(lateRow.confirmedByName, "Test Tarama", "kim doğruladığı saklanır");
    assert.ok(lateRow.confirmedAt, "doğrulama zamanı saklanır");

    // ── 7) Kapanış defteri ─────────────────────────────────────────────────
    const ledger = await closureLedger(now + 45 * MIN);
    assert.ok(ledger.rows.some((l) => l.includes(`#${esc}`) && l.includes("eskalasyon:")), "defter eskalasyon zincirini gösterir");
    assert.ok(ledger.rows.some((l) => l.includes("doğrulandı: Test Tarama")), "defter kapanış doğrulamasını gösterir");
    assert.ok(ledger.rows.every((l) => !l.includes("Hasta")), "defterde hasta kimliği yok");

    // ── 8) Geçersiz rol ────────────────────────────────────────────────────
    const bad = parseEscalationTarget({ escalationRole: "herkes" });
    assert.equal(bad.ok, false);
    assert.ok((bad as { error: string }).error.includes("herkes"));

    // ── 8b) Okundu kayıtları (a-notify): kullanıcı başına, idempotent ──
    const r1read = await markNotificationRead(esc, 4242, "test-org");
    assert.equal(r1read.stored, true, "okundu kaydı yazılır");
    assert.equal(r1read.first, true, "ilk işaretleme first");
    const r2read = await markNotificationRead(esc, 4242, "test-org");
    assert.equal(r2read.stored, true);
    assert.equal(r2read.first, false, "ikinci işaretleme tekrar yazmaz (idempotent)");
    const readsNow = await notificationReadsFor(4242, [esc, late]);
    assert.ok(readsNow.has(esc), "okuma zamanı okunur");
    assert.ok(!readsNow.has(late), "işaretlenmemiş bildirim listede yok");
    const otherUserReads = await notificationReadsFor(777, [esc]);
    assert.equal(otherUserReads.size, 0, "okundu durumu kullanıcıya özeldir");

    // ── 9) Sıfır hata ile ikinci tam tarama (idempotentlik) ────────────────
    const r8 = await runCloseLoopSweep({ actor, now: now + 46 * MIN, dispatch: false });
    assert.equal(r8.escalated, 0, "eskalasyonlar tekrar üretilmez");

    console.log(`PASS kapanış döngüsü: ${r1.escalated} eskalasyon, ${r3.reminded} hatırlatma, ${r6.followupAlerts} takip uyarısı, kapanış kanıtı ve defter doğrulandı.`);
    console.log("PASS takip kapanışı: sonuç metni + doğrulayan kişi kalıcı; geçersiz eskalasyon rolü reddediliyor.");
  } finally {
    await db.execute(sql`delete from notification_reads where notification_id = any(${ids})`).catch(() => {});
    for (const id of ids) await db.delete(notifications).where(eq(notifications.id, id)).catch(() => {});
    await pool.end().catch(() => {});
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
