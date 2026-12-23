/**
 * w-audit: denetim → SIEM/syslog teslimatı — **GERÇEK** PostgreSQL, HTTP ve UDP.
 *
 *   DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:55432/app_db \
 *   AUDIT_DELIVERY_INTEGRATION=1 npx tsx tests/audit-delivery.integration.ts
 *
 * Ayrılmış test veritabanı ister: bekleyen bütün kuyruk sahte SIEM'e gönderilir ve
 * `audit_delivery` tablosu bir adımda geçici olarak yeniden adlandırılır.
 */
import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";
import dgram from "node:dgram";
import { once } from "node:events";
import http from "node:http";
import type { AddressInfo } from "node:net";

async function main() {
  if (process.env.AUDIT_DELIVERY_INTEGRATION !== "1" || !process.env.DATABASE_URL) {
    console.log("ATLANDI denetim teslimatı entegrasyonu: AUDIT_DELIVERY_INTEGRATION=1 ve ayrılmış DATABASE_URL gerekli");
    return;
  }
  const { eq, sql, desc } = await import("drizzle-orm");
  const { db, pool } = await import("../src/db");
  const { auditDelivery, auditLogs } = await import("../src/db/schema");
  const { audit } = await import("../src/lib/server/audit");
  const { deliverPending, deliveryStats } = await import("../src/lib/server/auditDeliveryRepo");
  const { MAX_DELIVERY_ATTEMPTS } = await import("../src/lib/server/auditDelivery");

  const tag = randomUUID().slice(0, 8);
  const secret = "siem-test-secret";
  let answer = 200;
  const seen: { auditId: number; cef: string }[] = [];
  const siem = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c)).on("end", () => {
      const body = Buffer.concat(chunks).toString("utf8");
      assert.equal(req.headers["x-atik-signature"], `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`, "gövde imzalı");
      if (answer === 200) seen.push(JSON.parse(body) as { auditId: number; cef: string });
      res.writeHead(answer).end();
    });
  });
  siem.listen(0, "127.0.0.1");
  await once(siem, "listening");
  const collector = dgram.createSocket("udp4");
  collector.bind(0, "127.0.0.1");
  await once(collector, "listening");
  const packets: string[] = [];
  collector.on("message", (m) => packets.push(m.toString("utf8")));

  const last = async () => (await db.select().from(auditDelivery).orderBy(desc(auditDelivery.id)).limit(1))[0]!;
  const row = async (id: number) => (await db.select().from(auditDelivery).where(eq(auditDelivery.id, id)))[0]!;
  const old = (id: number) => db.update(auditDelivery).set({ lastAttemptAt: new Date(Date.now() - 7_200_000) }).where(eq(auditDelivery.id, id));

  try {
    // ── 1) UDP: işlenen kayıt tek ileti olarak gider; biçim ayrıştırılabilir ──
    process.env.AUDIT_SYSLOG_HOST = "127.0.0.1";
    process.env.AUDIT_SYSLOG_PORT = String((collector.address() as AddressInfo).port);
    await audit({ id: null, username: "dr=a|b" }, "test.deliver", "report", tag, { not: "x=y" });
    for (let i = 0; i < 40 && packets.length === 0; i++) await new Promise((r) => setTimeout(r, 25));
    delete process.env.AUDIT_SYSLOG_HOST;
    assert.equal(packets.length, 1, "AUDIT_SYSLOG_HOST tanımlıyken kayıt gönderilir");
    assert.match(packets[0]!, /^<110>[A-Z][a-z]{2} [ \d]\d \d\d:\d\d:\d\d \S+ CEF:0\|ArenaViewer\|ATIK\|1\.0\|test\.deliver\|report\|4\|rt=\d+ suser=dr\\=a\|b cs1=report /);
    console.log("PASS syslog: işlenen kayıt UDP ile, ayrıştırılabilir CEF olarak gider");

    // ── 2) Kuyruk: imzalı POST; eşzamanlı iki tur aynı olayı iki kez göndermez ──
    process.env.AUDIT_SIEM_URL = `http://127.0.0.1:${(siem.address() as AddressInfo).port}/`;
    process.env.AUDIT_SIEM_SECRET = secret;
    while ((await deliverPending(200, { all: true })).tried) { /* önceki testlerin birikmiş kuyruğu */ }
    seen.length = 0;
    for (let i = 0; i < 5; i++) await audit(null, "test.queue", "x", `${tag}-${i}`);
    const rounds = await Promise.all([deliverPending(), deliverPending()]);
    assert.equal(rounds[0].sent + rounds[1].sent, 5);
    assert.equal(new Set(seen.map((e) => e.auditId)).size, 5, "her olay bir kez gider");
    assert.equal(seen.length, 5);

    // ── 3) Hedef kapalı: tur durur, olay denemesini tüketmez ──
    answer = 503;
    await audit(null, "test.down", "x", `${tag}-a`);
    const first = (await last()).id;
    await audit(null, "test.down", "x", `${tag}-b`);
    const second = (await last()).id;
    const down = await deliverPending();
    assert.deepEqual([down.sent, down.failed, down.error], [0, 1, "HTTP 503"], "ilk hatada durur");
    assert.deepEqual([(await row(first)).attempts, (await row(second)).status], [0, "bekliyor"]);
    for (let i = 0; i < MAX_DELIVERY_ATTEMPTS + 2; i++) { await old(first); await deliverPending(1); }
    assert.equal((await row(first)).status, "denendi", "uzun kesinti olayı vazgeçilmiş yapmaz");

    // ── 4) Olay reddedilirse sınırda vazgeçilir; elle gönderim onu yeniden dener ──
    answer = 422;
    for (let i = 0; i < MAX_DELIVERY_ATTEMPTS; i++) { await old(first); await old(second); await deliverPending(); }
    assert.deepEqual([(await row(first)).status, (await row(second)).status], ["vazgecildi", "vazgecildi"]);
    answer = 200;
    assert.equal((await deliverPending()).tried, 0, "zamanlayıcı vazgeçileni denemez");
    assert.equal((await deliverPending(200, { all: true })).sent, 2, "düğme vazgeçilenleri gönderir");
    const stats = await deliveryStats();
    assert.deepEqual([stats.pending, stats.failed, stats.abandoned], [0, 0, 0]);
    console.log("PASS kuyruk: imza, tek gönderim, kesintide bekleme, ret sınırı, elle yeniden gönderim");

    // ── 5) Kuyruk yazılamasa da denetim kaydı kalır ──
    await db.execute(sql.raw("alter table audit_delivery rename to audit_delivery_gecici"));
    try {
      await audit(null, "test.noqueue", "x", tag);
    } finally {
      await db.execute(sql.raw("alter table audit_delivery_gecici rename to audit_delivery"));
    }
    assert.equal((await db.select().from(auditLogs).where(sql`${auditLogs.action} = 'test.noqueue' and ${auditLogs.entityId} = ${tag}`)).length, 1);
    console.log("PASS kuyruk tablosu kullanılamazken denetim kaydı kaybolmaz");
  } finally {
    siem.close();
    collector.close();
    await pool.end();
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
