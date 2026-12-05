/**
 * Kurumsal DRL — GERÇEK PostgreSQL + gerçek rota entegrasyon testi.
 *
 *   DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:55432/app_db \
 *   DOSE_DRL_INTEGRATION=1 npm run test:dose-drl-integration
 *
 * Kanıtlanan (saf kurallar `tests/dose-drl.test.ts` içinde):
 *   1. oturumsuz GET/PUT **401**,
 *   2. teknisyen **kaydedemez** (403) — DRL kalite referansıdır,
 *   3. geçersiz gövde **400** ve hata metni alanı söyler,
 *   4. radyolog kaydeder → GET aynı değerleri döner (`scope='genel'`, kurum yok),
 *   5. denetimde `dose.drl_save` **yalnız sayısal** değişikliklerle yazılır,
 *   6. kurum kapsamı: `saveDrl(org)` ayrı anahtara yazar, `loadDrl(org)` onu
 *      okur, genel kayıt başka kurumu etkilemez (tenant ayrımı),
 *   7. temizlikte yazılan ayarlar silinir (test verisi kalmaz).
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { NextRequest } from "next/server";

async function main() {
  if (process.env.DOSE_DRL_INTEGRATION !== "1" || !process.env.DATABASE_URL) {
    console.log(
      "ATLANDI: kurumsal DRL entegrasyon testi ayrılmış bir veritabanı ister.\n" +
        "  DATABASE_URL=postgresql://… DOSE_DRL_INTEGRATION=1 npm run test:dose-drl-integration"
    );
    return;
  }
  process.env.SESSION_SECRET = process.env.SESSION_SECRET || "ci-only-dose-drl-secret-0123456789";
  process.env.AUTH_MODE = "hesap";
  delete process.env.ACCESS_TOKEN;

  const { db, pool } = await import("../src/db/index");
  const { eq, inArray } = await import("drizzle-orm");
  const { users, auditLogs, appSettings } = await import("../src/db/schema");
  const { createSession } = await import("../src/lib/server/sessionStore");
  const { issueSessionCookie, SESSION_COOKIE } = await import("../src/lib/server/session");
  const { loadDrl, saveDrl } = await import("../src/lib/server/doseDrlRepo");
  const route = await import("../src/app/api/dose/drl/route");

  const tag = randomUUID().slice(0, 8);
  const created: number[] = [];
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

  const org = `drl-${tag}`;
  const keys = ["dose.drl", `dose.drl.${org}`];

  try {
    const radiologist = await mkUser(`drl-rad-${tag}`, "radyolog");
    const technician = await mkUser(`drl-tek-${tag}`, "teknisyen");
    const cRad = { cookie: await cookieFor(radiologist) };
    const cTek = { cookie: await cookieFor(technician) };

    const get = (h: Record<string, string> = cRad) =>
      route.GET(new NextRequest("http://localhost/api/dose/drl", { headers: h }));
    const put = (body: unknown, h: Record<string, string> = cRad) =>
      route.PUT(
        new NextRequest("http://localhost/api/dose/drl", {
          method: "PUT",
          headers: { ...h, "content-type": "application/json" },
          body: JSON.stringify(body),
        })
      );

    // 1) Oturumsuz: 401
    assert.equal((await get({})).status, 401, "oturumsuz GET 401");
    assert.equal((await put({ entries: [{ region: "chest", dlp: 400 }] }, {})).status, 401, "oturumsuz PUT 401");

    // 2) Teknisyen okuyabilir, yazamaz
    const tekGet = await get(cTek);
    assert.equal(tekGet.status, 200);
    assert.equal(((await tekGet.json()) as { canEdit: boolean }).canEdit, false, "teknisyen canEdit=false");
    const tekPut = await put({ entries: [{ region: "chest", dlp: 400 }] }, cTek);
    assert.equal(tekPut.status, 403, "teknisyen kaydedemez (403)");

    // 3) Geçersiz gövde: 400 + alanı söyleyen mesaj
    const bad = await put({ entries: [{ region: "kuyruk", dlp: 100 }] });
    assert.equal(bad.status, 400);
    assert.match(((await bad.json()) as { error: string }).error, /Bilinmeyen bölge/);

    // 4) Radyolog kaydeder → GET aynı değerleri döner
    const entries = [
      { region: "chest", ctdiVol: 12.5, dlp: 420 },
      { region: "head", ctdiVol: 58, dlp: 980 },
    ];
    const saved = await put({ entries });
    assert.equal(saved.status, 200);
    const savedBody = (await saved.json()) as { entries: typeof entries; updatedBy?: string; scope?: string };
    assert.equal(savedBody.entries.length, 2);
    assert.equal(savedBody.updatedBy, `drl-rad-${tag}`, "son kaydeden yazılır");
    assert.equal(savedBody.scope, "genel", "kurum yoksa genel kapsam");

    const again = (await (await get()).json()) as { entries: typeof entries; scope: string; canEdit: boolean };
    assert.deepEqual(
      again.entries.map((e) => [e.region, e.ctdiVol, e.dlp]),
      [["head", 58, 980], ["chest", 12.5, 420]].sort((a, b) => (a[0] === "head" ? -1 : 1)),
      "okunan değerler kaydedilenle aynı (bölge sırası sabit)"
    );
    assert.equal(again.canEdit, true, "radyolog canEdit=true");

    // 5) Denetim: yalnız sayısal değişiklikler, hasta verisi yok
    const audits = await db.select().from(auditLogs).where(eq(auditLogs.action, "dose.drl_save"));
    const mine = audits.filter((a) => String(a.details ?? "").includes("changeCount"));
    assert.ok(mine.length >= 1, "dose.drl_save denetim kaydı yazıldı");
    const detail = String(mine.at(-1)?.details ?? "");
    assert.match(detail, /changes/, "değişiklik özeti denetimde");
    assert.ok(!/hasta|patient|TCKN/i.test(detail), "denetimde hasta verisi yok");

    // 6) Kurum kapsamı: ayrı anahtar, genel kayıt etkilenmez
    const orgEntries = [{ region: "spine" as const, ctdiVol: 28, dlp: 720 }];
    await saveDrl({ entries: orgEntries, actor: { id: radiologist, username: `drl-rad-${tag}` }, org });
    const orgLoaded = await loadDrl(org);
    assert.deepEqual(orgLoaded.entries.map((e) => e.region), ["spine"], "kurum kendi setini okur");
    assert.equal(orgLoaded.scope, "kurum");
    const globalLoaded = await loadDrl("");
    assert.deepEqual(globalLoaded.entries.map((e) => e.region).sort(), ["chest", "head"], "genel set kurum yazımından etkilenmez");
    const otherOrg = await loadDrl(`baska-${tag}`);
    assert.deepEqual(otherOrg.entries.map((e) => e.region).sort(), ["chest", "head"], "başka kurum genel sete düşer");
    assert.equal(otherOrg.scope, "genel");

    console.log("PASS DRL: 401 → teknisyen 403 → 400 → kaydet/oku → denetim → kurum ayrımı.");
  } finally {
    await db.delete(appSettings).where(inArray(appSettings.key, keys)).catch(() => {});
    if (created.length) await db.delete(users).where(inArray(users.id, created)).catch(() => {});
    await pool.end().catch(() => {});
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
