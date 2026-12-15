/** Gerçek PostgreSQL + gerçek unlock rota çağrıları; HTTP sunucusu veya tarayıcı değil. */
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { eq, inArray } from "drizzle-orm";
import { NextRequest } from "next/server";

async function main() {
  if (process.env.SHARE_UNLOCK_INTEGRATION !== "1" || !process.env.DATABASE_URL) {
    console.log("ATLANDI: SHARE_UNLOCK_INTEGRATION=1 ve ayrılmış DATABASE_URL gerekli");
    return;
  }
  process.env.SESSION_SECRET = "ci-share-unlock-only-secret";
  const { db, pool } = await import("../src/db");
  const { shareLinks } = await import("../src/db/schema");
  const { hashAccessCode } = await import("../src/lib/server/shareAccess");
  const { shareAccessCookieName } = await import("../src/lib/shareAccess");
  const { shareGate } = await import("../src/lib/server/shareRepo");
  const { POST } = await import("../src/app/api/shares/[token]/unlock/route");
  const tokens: string[] = [];
  const create = async (opts: { hash?: string | null; expiresAt?: Date; revokedAt?: Date } = {}) => {
    const token = randomBytes(24).toString("hex");
    tokens.push(token);
    await db.insert(shareLinks).values({
      token, kind: "report", createdByName: "test", accessHash: opts.hash ?? null,
      expiresAt: opts.expiresAt ?? new Date(Date.now() + 3600_000), revokedAt: opts.revokedAt ?? null,
    });
    return token;
  };
  const unlock = (token: string, code: string) => POST(
    new NextRequest(`http://localhost/api/shares/${token}/unlock`, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ code }),
    }), { params: Promise.resolve({ token }) },
  );
  const waitForShareWaiters = async (count: number) => {
    let waiters = 0;
    const deadline = Date.now() + 3500;
    while (Date.now() < deadline) {
      const res = await pool.query<{ n: string }>(
        "SELECT count(*)::text AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock' AND query LIKE '%share_links%'",
      );
      waiters = Number(res.rows[0]?.n ?? 0);
      if (waiters >= count) break;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    assert.ok(waiters >= count, `${count} DB isteği satır kilidini beklemeli (gözlenen ${waiters})`);
  };
  try {
    const hash = hashAccessCode("123456");
    const token = await create({ hash });
    const badFormat = await unlock(token, "12345");
    assert.equal(badFormat.status, 400);
    assert.equal((await db.select().from(shareLinks).where(eq(shareLinks.token, token)))[0]?.failedAttempts, 0);

    // Dış bağlantıyla satırı kilitle. Bütün isteklerin DB'de beklediğini
    // gözlemlemeden serbest bırakma: eski okuma-sonra-yazma kodu aynı eski
    // sayacı okuyarak bekler, yeni FOR UPDATE ise okuma öncesi bekler.
    const blocker = await pool.connect();
    let attempts: Promise<Response>[] = [];
    try {
      await blocker.query("BEGIN");
      await blocker.query("SELECT id FROM share_links WHERE token = $1 FOR UPDATE", [token]);
      attempts = Array.from({ length: 6 }, () => unlock(token, "123457"));
      await waitForShareWaiters(6);
    } finally {
      await blocker.query("COMMIT");
      blocker.release();
    }
    const results = await Promise.all(attempts);
    assert.deepEqual(results.map((r) => r.status).sort(), [401, 401, 401, 401, 401, 429], "eşzamanlı denemede yalnız beş kod karşılaştırılır");
    const bodies = await Promise.all(results.map((r) => r.json())) as { remaining?: number; locked?: boolean }[];
    assert.deepEqual(bodies.filter((_, i) => results[i]?.status === 401).map((b) => b.remaining).sort(), [0, 1, 2, 3, 4]);
    assert.ok(bodies.some((b) => b.locked && b.remaining === 0));
    const blocked = await unlock(token, "123456");
    assert.equal(blocked.status, 429, "doğru kod da kilit bitene kadar bekler");
    assert.ok(Number(blocked.headers.get("Retry-After")) > 0);
    const lockedRow = (await db.select().from(shareLinks).where(eq(shareLinks.token, token)))[0]!;
    assert.equal(lockedRow.failedAttempts, 0);
    assert.ok(lockedRow.lockedUntil && lockedRow.lockedUntil.getTime() > Date.now());

    // Kilit sona erdiğinde ve başarılı açılışta sayaç doğru sıfırlanır.
    await db.update(shareLinks).set({ lockedUntil: new Date(Date.now() - 1000), failedAttempts: 0 }).where(eq(shareLinks.token, token));
    assert.equal((await unlock(token, "123457")).status, 401);
    assert.equal((await db.select().from(shareLinks).where(eq(shareLinks.token, token)))[0]?.failedAttempts, 1);
    const good = await unlock(token, "123456");
    assert.equal(good.status, 200);
    assert.equal((await db.select().from(shareLinks).where(eq(shareLinks.token, token)))[0]?.failedAttempts, 0);
    const cookie = good.cookies.get(shareAccessCookieName(token))?.value;
    assert.ok(cookie && (await shareGate(token, cookie)).ok, "başarılı kod geçerli erişim çerezi verir");

    // İptal transaction'ı kilidi tutarken başlayan doğru kod isteği, commit
    // sonrasında eski satıra dayanarak çerez almamalı.
    const revoker = await pool.connect();
    let concurrentUnlock: Promise<Response> | undefined;
    try {
      await revoker.query("BEGIN");
      await revoker.query("UPDATE share_links SET revoked_at = now() WHERE token = $1", [token]);
      concurrentUnlock = unlock(token, "123456");
      await waitForShareWaiters(1);
    } finally {
      await revoker.query("COMMIT");
      revoker.release();
    }
    assert.equal((await concurrentUnlock!).status, 410, "bekleyen istek commit edilmiş iptali görür");
    assert.equal((await shareGate(token, cookie)).ok, false, "iptal mevcut çerezi de geçersiz kılar");

    const expired = await create({ hash, expiresAt: new Date(Date.now() - 1000) });
    const revoked = await create({ hash, revokedAt: new Date() });
    assert.equal((await unlock(expired, "123456")).status, 410);
    assert.equal((await unlock(revoked, "123456")).status, 410);
    assert.equal((await unlock(randomBytes(24).toString("hex"), "123456")).status, 404);
    const open = await create();
    assert.equal((await unlock(open, "123456")).status, 200, "kodsuz bağlantı uyumluluğu");
    console.log("share-unlock-concurrency: PASS (gerçek PostgreSQL + gerçek rota, altı eşzamanlı deneme)");
  } finally {
    if (tokens.length) await db.delete(shareLinks).where(inArray(shareLinks.token, tokens));
    await pool.end();
  }
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
