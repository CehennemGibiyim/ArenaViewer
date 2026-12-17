/**
 * Sentetik worker + gerçek rota ve PostgreSQL kimlik doğrulaması.
 * Yalnız atılabilir/izole DB'de çalıştırın: append-only denetim kaydı yazar.
 * Gerçek hasta, worker modeli veya klinik doğrulama yoktur.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { eq, inArray } from "drizzle-orm";
import { gzipSync, gunzipSync } from "fflate";
import { NextRequest } from "next/server";

async function main() {
  if (process.env.KNEE_PROXY_INTEGRATION !== "1" || !process.env.DATABASE_URL) {
    console.log("ATLANDI: KNEE_PROXY_INTEGRATION=1 ve atılabilir DATABASE_URL gerekli");
    return;
  }
  process.env.AUTH_MODE = "hesap";
  process.env.SESSION_SECRET ??= "synthetic-ci-only-not-for-production";
  process.env.AI_WORKER_URL = "http://knee-test.invalid";
  const { db, pool } = await import("../src/db");
  const { users, userSessions } = await import("../src/db/schema");
  const { createSession } = await import("../src/lib/server/sessionStore");
  const { issueSessionCookie, SESSION_COOKIE } = await import("../src/lib/server/session");
  const { POST } = await import("../src/app/api/deep-scan/route");
  const originalFetch = globalThis.fetch;
  const ids: number[] = [];
  let calls = 0;
  let mode: "good" | "mismatch" | "oversized" | "error" | "error-oversized" = "good";
  const mask = new Uint8Array(24); mask[5] = 7;
  const packed = gzipSync(mask);

  globalThis.fetch = async (input, init) => {
    const url = new URL(String(input));
    assert.equal(url.origin, "http://knee-test.invalid", "hiçbir dış servise istek gönderilmez");
    assert.equal(url.pathname, "/infer");
    assert.equal(url.searchParams.get("dims"), "4,2,3");
    assert.equal(url.searchParams.get("protocol"), "knee");
    assert.equal(init?.method, "POST");
    calls++;
    if (mode === "error") return new Response(JSON.stringify({ error: "sentetik worker hatası" }), { status: 500 });
    if (mode === "error-oversized") return new Response("x".repeat(65_537), { status: 500 });
    const data = mode === "oversized" ? new Uint8Array(2 * 24 + 65_537) : packed;
    return new Response(data as Uint8Array<ArrayBuffer>, { status: 200, headers: { "x-dims": mode === "mismatch" ? "3,2,4" : "4,2,3", "x-elapsed-ms": "12" } });
  };

  const makeUser = async (role: "radyolog" | "arator") => {
    const [user] = await db.insert(users).values({ username: `knee-${role}-${randomUUID()}`, passwordHash: "-", fullName: "Sentetik Test", role }).returning({ id: users.id });
    ids.push(user.id);
    const session = await createSession({ userId: user.id, ttlMs: 3_600_000 });
    assert.ok(session);
    const cookie = issueSessionCookie(user.id, session.id);
    assert.ok(cookie);
    return `${SESSION_COOKIE}=${cookie}`;
  };
  const req = (cookie = "", bytes = new Uint8Array(48), dims = "4,2,3") => new NextRequest("http://local.test/api/deep-scan?protocol=knee", {
    method: "POST", headers: { cookie, "x-dims": dims, "x-spacing": "1,1,1", "content-type": "application/octet-stream" },
    body: bytes as Uint8Array<ArrayBuffer>,
  });
  try {
    const radiologist = await makeUser("radyolog");
    const readOnly = await makeUser("arator");
    assert.equal((await POST(req())).status, 401);
    assert.equal((await POST(req(readOnly))).status, 403);
    assert.equal(calls, 0);
    assert.equal((await POST(req(radiologist, new Uint8Array(48), "0,2,3"))).status, 400);
    assert.equal((await POST(req(radiologist, new Uint8Array(24 * 4 + 65_537)))).status, 413);
    assert.equal(calls, 0, "geçersiz istekler worker'a ulaşmaz");
    const ok = await POST(req(radiologist));
    assert.equal(ok.status, 200);
    assert.equal(ok.headers.get("x-dims"), "4,2,3");
    assert.deepEqual(gunzipSync(new Uint8Array(await ok.arrayBuffer())), mask);
    mode = "mismatch";
    assert.equal((await POST(req(radiologist))).status, 502);
    mode = "oversized";
    assert.equal((await POST(req(radiologist))).status, 502);
    mode = "error";
    let failed = await POST(req(radiologist));
    assert.equal(failed.status, 502);
    assert.equal((await failed.json()).error, "sentetik worker hatası");
    mode = "error-oversized";
    failed = await POST(req(radiologist));
    assert.equal(failed.status, 502);
    assert.equal((await failed.json()).error, "Diz segmentasyonu worker hatası (500)");
    console.log("Diz proxy entegrasyonu: PASS (PostgreSQL + gerçek rota; sahte worker)");
  } finally {
    globalThis.fetch = originalFetch;
    if (ids.length) {
      await db.delete(userSessions).where(inArray(userSessions.userId, ids));
      for (const id of ids) await db.delete(users).where(eq(users.id, id));
    }
    await pool.end();
  }
}
main().catch((error) => { console.error(error); process.exitCode = 1; });
