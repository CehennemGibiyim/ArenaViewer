/** Gerçek PostgreSQL + gerçek rota fonksiyonu; depolama sahte, HTTP sunucusu yok. */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { eq, inArray } from "drizzle-orm";
import { NextRequest } from "next/server";
import type { StorageAdapter } from "../src/lib/storageAdapter";

async function main() {
  if (process.env.BACKUP_DRILL_INTEGRATION !== "1") {
    console.log("ATLANDI: BACKUP_DRILL_INTEGRATION=1 gerekli");
    return;
  }
  if (!process.env.DATABASE_URL) throw new Error("Bu test için izole bir PostgreSQL DATABASE_URL gerekli");
  process.env.AUTH_MODE = "hesap";
  process.env.SESSION_SECRET ??= "ci-only-signing-secret-not-for-production";
  process.env.DATA_ENCRYPTION_KEY = Buffer.alloc(32, 77).toString("base64");
  const { db, pool } = await import("../src/db");
  const { users, userSessions, studies, storedFiles, appSettings } = await import("../src/db/schema");
  const { createSession } = await import("../src/lib/server/sessionStore");
  const { issueSessionCookie, SESSION_COOKIE } = await import("../src/lib/server/session");
  const { encryptBuffer } = await import("../src/lib/server/crypto");
  const { setStorage, resetStorage } = await import("../src/lib/server/storage");
  const { GET, POST } = await import("../src/app/api/admin/backup/drill/route");
  const { GET: MANIFEST_GET } = await import("../src/app/api/admin/backup/route");
  const { POST: LEDGER_POST } = await import("../src/app/api/admin/backup/ledger/route");
  const tag = randomUUID();
  const userIds: number[] = [];
  let studyId: number | null = null;
  const prior = await db.select().from(appSettings).where(eq(appSettings.key, "drill.last"));
  const keys = new Map<string, Buffer>();
  const baselineRows = await db.select({ path: storedFiles.path }).from(storedFiles);
  for (const row of baselineRows) {
    keys.set(row.path, encryptBuffer(Buffer.from("synthetic baseline")));
  }
  const baseCount = baselineRows.length;
  let listFail = false;
  let failKey = "";
  const fake: StorageAdapter = {
    kind: "fs",
    describe: () => "synthetic-memory-store",
    get: async (k) => { if (k === failKey) throw new Error("synthetic I/O failure"); return keys.get(k) ?? null; },
    put: async () => { throw new Error("unexpected write"); },
    delete: async () => { throw new Error("unexpected delete"); },
    list: async () => { if (listFail) throw new Error("synthetic listing failure"); return [...keys].map(([key, b]) => ({ key, size: b.length })); },
  };
  const req = (cookie = "", method = "GET", body?: unknown) => new NextRequest("http://localhost/api/admin/backup/drill", {
    method, headers: { "content-type": "application/json", cookie },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  try {
    setStorage(fake);
    const cookieFor = async (role: "yonetici" | "radyolog") => {
      const [u] = await db.insert(users).values({ username: `dr-${role}-${tag}`, passwordHash: "-", fullName: "Test", role }).returning({ id: users.id });
      userIds.push(u.id);
      const session = await createSession({ userId: u.id, ttlMs: 3_600_000 });
      assert.ok(session);
      return `${SESSION_COOKIE}=${issueSessionCookie(u.id, session.id)}`;
    };
    const admin = await cookieFor("yonetici");
    const reader = await cookieFor("radyolog");
    assert.equal((await POST(req("", "POST", {}))).status, 401);
    assert.equal((await POST(req(reader, "POST", {}))).status, 403);
    assert.equal((await MANIFEST_GET(req())).status, 401);
    assert.equal((await MANIFEST_GET(req(reader))).status, 403);
    const manifestReq = () => new NextRequest("http://localhost/api/admin/backup?download=1", { headers: { cookie: admin } });
    const expectFailure = async (code: string, status: number) => {
      const response = await MANIFEST_GET(manifestReq());
      assert.equal(response.status, status);
      assert.equal(response.headers.get("content-disposition"), null);
      assert.equal(response.headers.get("cache-control"), "no-store");
      const text = await response.text();
      assert.equal(JSON.parse(text).code, code);
      assert.ok(!text.includes(`test-${tag}`));
    };
    if (baseCount === 0) await expectFailure("BACKUP_INVENTORY_EMPTY", 409);

    await db.insert(appSettings).values({ key: "drill.last", value: JSON.stringify({ at: new Date().toISOString(), ok: true, summary: "legacy", checked: 0 }) })
      .onConflictDoUpdate({ target: appSettings.key, set: { value: JSON.stringify({ at: new Date().toISOString(), ok: true, summary: "legacy", checked: 0 }) } });
    const legacy = await (await GET(req(admin))).json();
    assert.equal(legacy.last.ok, null);
    assert.equal(legacy.last.legacy, true);
    assert.equal(legacy.readiness.level, "uyari");
    assert.match(legacy.readiness.text, /Eski/);
    assert.equal((await LEDGER_POST(req(admin, "POST", {}))).status, 409);

    if (baseCount === 0) {
      const empty = await (await POST(req(admin, "POST", { restoreTrial: true }))).json();
      assert.equal(empty.ok, false);
      assert.equal(empty.report.checked, 0);
      assert.equal(empty.report.restoreTrial.ok, false);
    }
    const [study] = await db.insert(studies).values({ studyUid: `1.2.999.${tag}`, modality: "CT", bodyPart: "test", seriesDescription: "synthetic" }).returning({ id: studies.id });
    studyId = study.id;
    const present = `test-${tag}/present`;
    const missing = `test-${tag}/missing`;
    const failedKey = `test-${tag}/failed`;
    await db.insert(storedFiles).values([present, missing, failedKey].map((path) => ({ studyId: study.id, name: "synthetic", size: 3, path, sha256: "test" })));
    keys.set(present, encryptBuffer(Buffer.from("one")));
    keys.set(failedKey, encryptBuffer(Buffer.from("two")));
    failKey = "";
    await expectFailure("BACKUP_OBJECT_MISSING", 409);
    keys.set(missing, encryptBuffer(Buffer.from("three")));
    failKey = failedKey;
    await expectFailure("BACKUP_STORE_READ_FAILED", 503);
    keys.delete(missing);
    const bad = await (await POST(req(admin, "POST", { restoreTrial: true }))).json();
    assert.equal(bad.ok, false);
    assert.equal(bad.report.results.find((x: { key: string }) => x.key === missing)?.state, "eksik");
    assert.equal(bad.report.results.find((x: { key: string }) => x.key === failedKey)?.state, "okunamadi");
    assert.equal(bad.report.restoreTrial.ok, false);
    assert.equal(bad.record.semanticsVersion, 2);
    assert.equal(bad.readiness.level, "kritik");
    const badDownload = await POST(req(admin, "POST", { download: true }));
    assert.equal(badDownload.status, 409);
    assert.notEqual(badDownload.headers.get("content-disposition"), "attachment");

    keys.set(missing, encryptBuffer(Buffer.from("three")));
    failKey = "";
    listFail = true;
    const unlisted = await (await POST(req(admin, "POST", {}))).json();
    assert.equal(unlisted.ok, false);
    assert.ok(unlisted.report.notes.some((n: string) => n.includes("listesi alınamadı")));
    listFail = false;
    const good = await (await POST(req(admin, "POST", { restoreTrial: true }))).json();
    assert.equal(good.ok, true);
    assert.equal(good.report.checked, baseCount + 3);
    assert.equal(good.readiness.level, "uyari");
    assert.match(good.readiness.text, /gerçek geri yükleme doğrulanmadı/);
    const last = await (await GET(req(admin))).json();
    assert.equal(last.last.semanticsVersion, 2);
    assert.equal(last.readiness.level, "uyari");
    const download = await POST(req(admin, "POST", { download: true }));
    assert.equal(download.status, 200);
    assert.match(download.headers.get("content-disposition") ?? "", /attachment/);
    const drillManifest = await download.json();
    const drillEntry = drillManifest.entries.find((entry: { key: string }) => entry.key === present);
    assert.equal(drillEntry.encrypted, true);
    assert.equal(drillEntry.shaScope, "plain");
    const manifestDownload = await MANIFEST_GET(manifestReq());
    assert.equal(manifestDownload.status, 200);
    assert.match(manifestDownload.headers.get("content-disposition") ?? "", /attachment/);
    const manifest = await manifestDownload.json();
    assert.equal(manifest.entries.length, baseCount + 3);
    const entry = manifest.entries.find((x: { key: string }) => x.key === present);
    assert.equal(entry.encrypted, true);
    assert.equal(entry.shaScope, "plain");
    console.log("backup-drill entegrasyonu: PASS (gerçek PostgreSQL + rota, sahte depolama)");
  } finally {
    resetStorage();
    if (studyId !== null) await db.delete(studies).where(eq(studies.id, studyId));
    if (userIds.length) {
      await db.delete(userSessions).where(inArray(userSessions.userId, userIds));
      await db.delete(users).where(inArray(users.id, userIds));
    }
    if (prior.length) await db.insert(appSettings).values({ key: "drill.last", value: prior[0].value }).onConflictDoUpdate({ target: appSettings.key, set: { value: prior[0].value } });
    else await db.delete(appSettings).where(eq(appSettings.key, "drill.last"));
    await pool.end();
  }
}
main().catch((error) => { console.error(error); process.exitCode = 1; });
