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
  let mode: "good" | "mismatch" | "oversized" | "error" | "error-oversized" | "busy" | "busy-oversized" | "pending" | "pending-body" = "good";
  let notifyPending: (() => void) | undefined;
  let workerAborted = false;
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
    if (mode === "pending") {
      const workerSignal = init?.signal;
      assert.ok(workerSignal, "worker isteğinde iptal sinyali gerekli");
      notifyPending?.();
      return await new Promise<Response>((_resolve, reject) => {
        const aborted = () => { workerAborted = true; reject(workerSignal.reason); };
        if (workerSignal.aborted) aborted();
        else workerSignal.addEventListener("abort", aborted, { once: true });
      });
    }
    if (mode === "pending-body") {
      const workerSignal = init?.signal;
      assert.ok(workerSignal);
      const stream = new ReadableStream<Uint8Array>({
        pull(controller) {
          notifyPending?.();
          const aborted = () => { workerAborted = true; controller.error(workerSignal.reason); };
          if (workerSignal.aborted) aborted();
          else workerSignal.addEventListener("abort", aborted, { once: true });
        },
      });
      return new Response(stream, { status: 200, headers: { "x-dims": "4,2,3" } });
    }
    if (mode === "busy") return new Response(JSON.stringify({ error: "Diz worker meşgul; daha sonra tekrar deneyin" }), { status: 503 });
    if (mode === "busy-oversized") return new Response("x".repeat(65_537), { status: 503 });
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
  const req = (cookie = "", bytes = new Uint8Array(48), dims = "4,2,3", signal?: AbortSignal, spacing = "1,1,1") => new NextRequest("http://local.test/api/deep-scan?protocol=knee", {
    method: "POST", headers: { cookie, "x-dims": dims, "x-spacing": spacing, "content-type": "application/octet-stream" },
    body: bytes as Uint8Array<ArrayBuffer>, signal,
  });
  try {
    const radiologist = await makeUser("radyolog");
    const readOnly = await makeUser("arator");
    assert.equal((await POST(req())).status, 401);
    assert.equal((await POST(req(readOnly))).status, 403);
    assert.equal(calls, 0);
    assert.equal((await POST(req(radiologist, new Uint8Array(48), "0,2,3"))).status, 400);
    assert.equal((await POST(req(radiologist, new Uint8Array(48), "3,2,3"))).status, 400);
    for (const spacing of ["0,1,1", "1,0.0,1", `${"9".repeat(310)},1,1`, `0.${"0".repeat(330)}1,1,1`]) {
      assert.equal((await POST(req(radiologist, new Uint8Array(48), "4,2,3", undefined, spacing))).status, 400, spacing);
    }
    let invalidPulls = 0;
    const invalidBody = new ReadableStream<Uint8Array>({ pull() { invalidPulls++; } }, { highWaterMark: 0 });
    const invalidRequest = new NextRequest("http://local.test/api/deep-scan?protocol=knee", {
      method: "POST", headers: { cookie: radiologist, "x-dims": "4,2,3", "x-spacing": "0,1,1" },
      body: invalidBody, duplex: "half" as const,
    });
    assert.equal((await POST(invalidRequest)).status, 400);
    assert.equal(invalidPulls, 0, "geçersiz aralıkta rota gövdeyi okumamalı");
    await invalidBody.cancel();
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
    mode = "busy";
    failed = await POST(req(radiologist));
    assert.equal(failed.status, 503);
    assert.equal((await failed.json()).error, "Diz worker meşgul; daha sonra tekrar deneyin");
    mode = "busy-oversized";
    failed = await POST(req(radiologist));
    assert.equal(failed.status, 503);
    assert.equal((await failed.json()).error, "Diz segmentasyonu worker hatası (503)");
    mode = "error-oversized";
    failed = await POST(req(radiologist));
    assert.equal(failed.status, 502);
    assert.equal((await failed.json()).error, "Diz segmentasyonu worker hatası (500)");
    const priorCalls = calls;
    const preCancelled = new AbortController(); preCancelled.abort();
    assert.equal((await POST(req(radiologist, new Uint8Array(48), "4,2,3", preCancelled.signal))).status, 499);
    assert.equal(calls, priorCalls, "önceden iptal edilmiş istek worker'a ulaşmaz");
    const bodyController = new AbortController();
    let bodyCanceled = 0;
    let startBody!: () => void;
    const bodyReading = new Promise<void>((resolve) => { startBody = resolve; });
    const incoming = new ReadableStream<Uint8Array>({ pull() { startBody(); }, cancel() { bodyCanceled++; } }, { highWaterMark: 0 });
    const streamingInit = {
      method: "POST", headers: { cookie: radiologist, "x-dims": "4,2,3", "x-spacing": "1,1,1" },
      body: incoming, signal: bodyController.signal, duplex: "half" as const,
    };
    const streaming = new NextRequest("http://local.test/api/deep-scan?protocol=knee", streamingInit);
    const streamingResult = POST(streaming);
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([bodyReading, new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error("gövde okunmaya başlamadı")), 10_000); })]);
      bodyController.abort();
      assert.equal((await streamingResult).status, 499);
      assert.equal(bodyCanceled, 1, "istemci gövdesi okunurken iptal edilirse akış kapatılır");
      assert.equal(calls, priorCalls, "yarıda iptal edilen gövde worker'a iletilmez");
    } finally {
      if (timer) clearTimeout(timer);
      bodyController.abort();
    }
    // Üretim 15 dakika; yalnız bu sentetik testte timer kısaltılır.
    const realSetTimeout = globalThis.setTimeout;
    let timedOutCancel = 0;
    const slowBody = new ReadableStream<Uint8Array>({ cancel() { timedOutCancel++; } }, { highWaterMark: 0 });
    const timedInit = { method: "POST", headers: { cookie: radiologist, "x-dims": "4,2,3", "x-spacing": "1,1,1" }, body: slowBody, duplex: "half" as const };
    try {
      globalThis.setTimeout = new Proxy(realSetTimeout, { apply(target, thisArg, args) {
        return Reflect.apply(target, thisArg, args[1] === 900_000 ? [args[0], 50, ...args.slice(2)] : args);
      } });
      const timeoutResponse = await POST(new NextRequest("http://local.test/api/deep-scan?protocol=knee", timedInit));
      assert.equal(timeoutResponse.status, 408);
      assert.equal(timedOutCancel, 1, "zaman aşımında bekleyen istek gövdesi iptal edilir");
      assert.equal(calls, priorCalls, "zaman aşımına uğrayan gövde worker'a gitmez");
    } finally { globalThis.setTimeout = realSetTimeout; }
    mode = "pending";
    const started = new Promise<void>((resolve) => { notifyPending = resolve; });
    const controller = new AbortController();
    const pending = POST(req(radiologist, new Uint8Array(48), "4,2,3", controller.signal));
    await started;
    controller.abort();
    assert.equal((await pending).status, 499);
    assert.equal(workerAborted, true, "istemci iptali sahte worker fetch sinyaline taşınır");
    mode = "pending-body"; workerAborted = false;
    const bodyStarted = new Promise<void>((resolve) => { notifyPending = resolve; });
    const responseController = new AbortController();
    const pendingBody = POST(req(radiologist, new Uint8Array(48), "4,2,3", responseController.signal));
    await bodyStarted;
    responseController.abort();
    assert.equal((await pendingBody).status, 499);
    assert.equal(workerAborted, true, "yanıt akışı okunurken de upstream sinyali iptal edilir");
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
