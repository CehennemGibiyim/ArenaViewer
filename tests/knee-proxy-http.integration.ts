/**
 * Gerçek Next HTTP sunucusu + geçici PostgreSQL oturumu + yerel sahte worker.
 * Yalnız atılabilir DB kullanın: başarılı rota append-only audit kaydı yazar.
 * Model/gerçek hasta/PACS yok; bu test yalnız bu Node/Next ortamını kapsar.
 */
import assert from "node:assert/strict";
import http from "node:http";
import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { gzipSync, gunzipSync } from "node:zlib";
import { eq, inArray } from "drizzle-orm";

async function waitWithin<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([promise, new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(message)), ms); })]);
  } finally { if (timer) clearTimeout(timer); }
}

async function unusedPort(): Promise<number> {
  const server = http.createServer();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const port = (server.address() as { port: number }).port;
  await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  return port;
}

async function main() {
  if (process.env.KNEE_HTTP_INTEGRATION !== "1" || !process.env.DATABASE_URL) {
    console.log("ATLANDI: KNEE_HTTP_INTEGRATION=1, atılabilir DB ve üretim derlemesi gerekli");
    return;
  }
  process.env.SESSION_SECRET = "knee-http-test-only-secret-not-for-production";
  const { db, pool } = await import("../src/db");
  const { users, userSessions } = await import("../src/db/schema");
  const { createSession } = await import("../src/lib/server/sessionStore");
  const { issueSessionCookie, SESSION_COOKIE } = await import("../src/lib/server/session");
  const ids: number[] = [];
  const labelBytes = Buffer.alloc(24); labelBytes[5] = 7;
  let pending = false;
  let busy = false;
  let notifyStarted: (() => void) | undefined;
  let notifyClosed: (() => void) | undefined;
  let workerCalls = 0;
  const worker = http.createServer((req, res) => {
    workerCalls++;
    const url = new URL(req.url ?? "/", "http://localhost");
    if (req.method !== "POST" || url.pathname !== "/infer" || url.searchParams.get("dims") !== "4,2,3" || url.searchParams.get("protocol") !== "knee") {
      res.writeHead(400).end(); return;
    }
    if (busy) {
      res.writeHead(503, { "content-type": "application/json", connection: "close" });
      res.end(JSON.stringify({ error: "Diz worker meşgul; daha sonra tekrar deneyin" }));
      req.resume();
      return;
    }
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      if (!Buffer.concat(chunks).equals(Buffer.alloc(48))) { res.writeHead(400).end(); return; }
      if (pending) {
        res.once("close", () => notifyClosed?.());
        notifyStarted?.();
        return;
      }
      res.writeHead(200, { "content-type": "application/octet-stream", "x-dims": "4,2,3" });
      res.end(gzipSync(labelBytes));
    });
  });
  let app: ChildProcess | undefined;
  let logs = "";
  let notifyTimer: (() => void) | undefined;
  const timerCount = () => (logs.match(/KNEE_TEST_TIMER_HIT/g) ?? []).length;
  const waitForTimerCount = async (count: number) => {
    if (timerCount() >= count) return;
    try {
      await waitWithin(new Promise<void>((resolve) => { notifyTimer = () => { if (timerCount() >= count) resolve(); }; }), 5_000, "test zamanlayıcısı görülmedi");
    } finally { notifyTimer = undefined; }
  };
  try {
    worker.listen(0, "127.0.0.1");
    await once(worker, "listening");
    const workerPort = (worker.address() as { port: number }).port;
    const appPort = await unusedPort();
    const [user] = await db.insert(users).values({ username: `knee-http-${randomUUID()}`, passwordHash: "-", fullName: "Sentetik Test", role: "radyolog" }).returning({ id: users.id });
    ids.push(user.id);
    const session = await createSession({ userId: user.id, ttlMs: 3_600_000 });
    assert.ok(session);
    const cookie = issueSessionCookie(user.id, session.id);
    assert.ok(cookie);
    const env: NodeJS.ProcessEnv = { ...process.env, AUTH_MODE: "hesap", AI_WORKER_URL: `http://127.0.0.1:${workerPort}`, NEXT_TELEMETRY_DISABLED: "1" };
    delete env.ACCESS_TOKEN;
    // Ayrı test sürecinde 15 dk zamanlayıcısını 500 ms yap; üretim yapılandırmasını değiştirme.
    env.NODE_OPTIONS = [env.NODE_OPTIONS, `--require=${path.resolve("tests/fixtures/knee-short-body-timer.cjs")}`].filter(Boolean).join(" ");
    app = spawn(process.execPath, ["node_modules/next/dist/bin/next", "start", "-H", "127.0.0.1", "-p", String(appPort)], { env, stdio: ["ignore", "pipe", "pipe"] });
    const running = app;
    const ready = new Promise<void>((resolve, reject) => {
      const onData = (chunk: Buffer) => { logs = (logs + chunk.toString()).slice(-20_000); notifyTimer?.(); if (/ready/i.test(logs)) resolve(); };
      running.stdout?.on("data", onData);
      running.stderr?.on("data", onData);
      running.once("error", reject);
      running.once("exit", (code) => reject(new Error(`Next erken kapandı (${code}): ${logs}`)));
    });
    await waitWithin(ready, 30_000, "Next sunucusu başlamadı");
    const url = `http://127.0.0.1:${appPort}/api/deep-scan?protocol=knee`;
    const headers = { cookie: `${SESSION_COOKIE}=${cookie}`, "x-dims": "4,2,3", "x-spacing": "1,1,1", "content-type": "application/octet-stream" };
    const good = await fetch(url, { method: "POST", headers, body: Buffer.alloc(48), signal: AbortSignal.timeout(10_000) });
    assert.equal(good.status, 200);
    assert.deepEqual(gunzipSync(Buffer.from(await good.arrayBuffer())), labelBytes);

    // Next proxy'nin gövdeyi route'a ne zaman teslim ettiğini gözlemleriz:
    // ara bekleme, testteki 500 ms deadline'dan daha uzundur.
    await waitForTimerCount(1);
    const timersBeforeSlow = timerCount();
    let expectedWorkerCalls = 2; // normal istek ve aşağıdaki iptal denemesi
    const slow = http.request(url, { method: "POST", headers });
    try {
      let earlyStatus: number | undefined;
      const slowResponse = new Promise<number>((resolve, reject) => {
        slow.once("response", (res) => { res.resume(); earlyStatus = res.statusCode ?? 0; resolve(earlyStatus); });
        slow.once("error", reject);
      });
      // Erken ağ hatası olursa bekleme aralığında yakalanmamış ret üretme.
      void slowResponse.catch(() => {});
      // Parçalar 300 ms arayla gelir: boşta kalma sınırından farklı olarak
      // toplam süre 500 ms'lik test deadline'ını aşar (yavaş trickle).
      for (let i = 0; i < 5 && earlyStatus === undefined; i++) {
        slow.write(Buffer.alloc(8));
        await new Promise<void>((resolve) => setTimeout(resolve, 300));
      }
      assert.equal(workerCalls, 1, "tamamlanmamış gövde worker'a ulaşmamalı");
      if (earlyStatus === 408) {
        // İleride ön katman bu gövdeyi sınırlarsa güvenli davranış da geçerlidir.
        console.log("Yavaş gövde tamamlanmadan 408 ile sınırlandı");
      } else {
        assert.equal(earlyStatus, undefined, "beklenmeyen erken yanıt");
        assert.equal(timerCount(), timersBeforeSlow, "route zamanlayıcısı tamamlanmamış yüklemede başlamadı");
        slow.end(Buffer.alloc(8));
        const slowStatus = await waitWithin(slowResponse, 10_000, "tamamlanan yavaş gövdeye HTTP yanıtı gelmedi");
        assert.equal(slowStatus, 200);
        await waitForTimerCount(timersBeforeSlow + 1);
        assert.ok(timerCount() > timersBeforeSlow, "route zamanlayıcısı gövde tamamlandıktan sonra çalıştırıldı");
        assert.equal(workerCalls, 2);
        expectedWorkerCalls++;
        console.log("Yavaş gövde rota öncesinde bekledi; rota zaman sınırı yüklemeyi kapsamıyor");
      }
    } finally { slow.destroy(); }

    busy = true;
    try {
      const rejected = await fetch(url, { method: "POST", headers, body: Buffer.alloc(48), signal: AbortSignal.timeout(10_000) });
      assert.equal(rejected.status, 503);
      assert.equal((await rejected.json()).error, "Diz worker meşgul; daha sonra tekrar deneyin");
      expectedWorkerCalls++;
    } finally { busy = false; }

    pending = true;
    const started = new Promise<void>((resolve) => { notifyStarted = resolve; });
    const closed = new Promise<void>((resolve) => { notifyClosed = resolve; });
    const controller = new AbortController();
    const response = fetch(url, { method: "POST", headers, body: Buffer.alloc(48), signal: controller.signal }).then(() => false, () => true);
    await waitWithin(started, 10_000, "sentetik worker isteği alınmadı");
    controller.abort();
    assert.equal(await waitWithin(response, 5_000, "istemci isteği iptal edilmedi"), true);
    await waitWithin(closed, 10_000, "Next istemci iptalini worker bağlantısına iletmedi");
    assert.equal(workerCalls, expectedWorkerCalls);
    console.log("Diz proxy HTTP iptali: PASS (yerel Next + izole PostgreSQL + sahte worker)");
  } finally {
    app?.kill("SIGTERM");
    if (app && app.exitCode === null && app.signalCode === null) await waitWithin(once(app, "exit").then(() => undefined), 5_000, "Next kapanmadı").catch(() => { app?.kill("SIGKILL"); });
    worker.closeAllConnections();
    if (worker.listening) await new Promise<void>((resolve) => worker.close(() => resolve()));
    if (ids.length) {
      await db.delete(userSessions).where(inArray(userSessions.userId, ids));
      for (const id of ids) await db.delete(users).where(eq(users.id, id));
    }
    await pool.end();
  }
}
main().catch((error) => { console.error(error); process.exitCode = 1; });
