/** Gerçek PostgreSQL + gerçek shareRepo: görüntüleme limiti (f-share). */
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { eq, inArray } from "drizzle-orm";

async function main() {
  if (process.env.SHARE_MAXVIEWS_INTEGRATION !== "1" || !process.env.DATABASE_URL) {
    console.log("ATLANDI: SHARE_MAXVIEWS_INTEGRATION=1 ve ayrılmış DATABASE_URL gerekli");
    return;
  }
  process.env.SESSION_SECRET = "ci-share-maxviews-only-secret";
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

    console.log("share-maxviews: PASS (gerçek PostgreSQL: limit, atomik tüketim, kare oturumu)");
  } finally {
    if (tokens.length) await db.delete(shareLinks).where(inArray(shareLinks.token, tokens));
    await pool.end();
  }
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
