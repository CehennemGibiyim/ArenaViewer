/**
 * DRL sürüm geçmişi — GERÇEK PostgreSQL + gerçek rotalar.
 *
 *   DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:55432/app_db \
 *   DOSE_DRL_HISTORY_INTEGRATION=1 npm run test:dose-drl-history-integration
 *
 * Kanıtlanan: kimlik/rol (401, teknisyen 403), 400 (limit/tarih), kaydetme
 * başına **tek sürüm** satırı ve en yeniden eskiye sıra, değişiklik özeti,
 * `?at=` ile **o tarihte geçerli** sürüm, kurum ayrımı, hasta kimliği yok.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { NextRequest } from "next/server";

async function main() {
  if (process.env.DOSE_DRL_HISTORY_INTEGRATION !== "1" || !process.env.DATABASE_URL) {
    console.log(
      "ATLANDI: DRL geçmişi entegrasyon testi ayrılmış bir veritabanı ister.\n" +
        "  DATABASE_URL=postgresql://… DOSE_DRL_HISTORY_INTEGRATION=1 npm run test:dose-drl-history-integration"
    );
    return;
  }
  process.env.SESSION_SECRET = process.env.SESSION_SECRET || "ci-only-drl-history-secret-0123456789";
  process.env.AUTH_MODE = "hesap";
  delete process.env.ACCESS_TOKEN;

  const { db, pool } = await import("../src/db/index");
  const { and, eq, inArray } = await import("drizzle-orm");
  const { users, appSettings, userMemberships, doseDrlHistory } = await import("../src/db/schema");
  const { createSession } = await import("../src/lib/server/sessionStore");
  const { issueSessionCookie, SESSION_COOKIE } = await import("../src/lib/server/session");
  const { setActiveOrg } = await import("../src/lib/server/membershipRepo");
  const { ensureDrlHistorySchema, saveDrl } = await import("../src/lib/server/doseDrlRepo");
  const { drlSettingKey } = await import("../src/lib/doseDrl");
  const route = await import("../src/app/api/dose/drl/history/route");
  const approveRoute = await import("../src/app/api/dose/drl/history/[id]/approve/route");
  const qualityRoute = await import("../src/app/api/dose/quality/route");

  const tag = randomUUID().slice(0, 8);
  const orgA = `dha-${tag}`;
  const orgB = `dhb-${tag}`;
  const created: number[] = [];
  const keys: string[] = [];

  const mkUser = async (username: string, role: string) => {
    const ins = await db.insert(users).values({ username, passwordHash: "-", fullName: username, role, active: true }).returning({ id: users.id });
    created.push(ins[0].id);
    return ins[0].id;
  };
  const cookieFor = async (uid: number, org: string, role: string) => {
    await db.insert(userMemberships).values({ userId: uid, org, role, source: "yerel" });
    const rec = await createSession({ userId: uid, ttlMs: 60 * 60_000, ip: "127.0.0.1", userAgent: "test" });
    assert.ok(rec, "oturum açıldı");
    assert.ok(await setActiveOrg(rec.id, org), "etkin kurum yazıldı");
    const cookie = issueSessionCookie(uid, rec.id, 60 * 60_000);
    assert.ok(cookie);
    return `${SESSION_COOKIE}=${cookie}`;
  };

  try {
    assert.ok(await ensureDrlHistorySchema(), "dose_drl_history şeması hazır");
    const rad = await mkUser(`dh-rad-${tag}`, "radyolog");
    const rad2 = await mkUser(`dh-rad2-${tag}`, "radyolog");
    const tek = await mkUser(`dh-tek-${tag}`, "teknisyen");
    const cRad = { cookie: await cookieFor(rad, orgA, "radyolog") };
    const cRad2 = { cookie: await cookieFor(rad2, orgA, "radyolog") };
    const cTek = { cookie: await cookieFor(tek, orgA, "teknisyen") };
    keys.push(drlSettingKey(orgA), drlSettingKey(orgB));

    const get = (q: string, h: Record<string, string> = cRad) =>
      route.GET(new NextRequest(`http://localhost/api/dose/drl/history${q}`, { headers: h }));

    // 1) Kimlik ve parametre
    assert.equal((await get("", {})).status, 401, "oturumsuz 401");
    assert.equal((await get("", cTek)).status, 403, "teknisyen geçmişi okuyamaz (403)");
    assert.equal((await get("?limit=0")).status, 400, "limit alt sınırı 400");
    assert.equal((await get("?limit=51")).status, 400, "limit üst sınırı 400");
    assert.equal((await get("?limit=abc")).status, 400, "sayı olmayan limit 400");
    assert.equal((await get("?at=yok")).status, 400, "geçersiz tarih 400");

    // 2) İki kayıt → iki sürüm, en yeniden eskiye
    const t0 = new Date();
    const first = await saveDrl({ entries: [{ region: "chest", dlp: 1200 }], actor: { id: rad, username: "dr-a" }, org: orgA });
    assert.equal(first.scope, "kurum");
    const firstAt = new Date(Math.max(Date.now(), t0.getTime() + 1)).toISOString();
    await new Promise((r) => setTimeout(r, 15));
    await saveDrl({ entries: [{ region: "chest", dlp: 1000 }, { region: "head", dlp: 900 }], actor: { id: rad, username: "dr-a" }, org: orgA });

    const res = await get("?limit=10");
    assert.equal(res.status, 200);
    const body = (await res.json()) as {
      rows: {
        id: number; scope: string; entries: { region: string; dlp?: number }[]; changeCount: number;
        savedByName: string; savedAt: string; status: string; savedById: number; canApprove: boolean;
      }[];
      skipped: number; counts: { eklendi: number; degisti: number; kaldirildi: number }; note: string;
      review: { pending: number; approved: number; rejected: number; latestPending: boolean };
    };
    assert.equal(body.rows.length, 2, "her kaydetme bir sürüm yazar");
    assert.equal(body.skipped, 0, "bozuk satır yok");
    assert.equal(body.rows[0].entries.find((e) => e.region === "chest")?.dlp, 1000, "en yeni sürüm başta");
    assert.equal(body.rows[1].entries.find((e) => e.region === "chest")?.dlp, 1200, "eski sürüm ikinci");
    assert.equal(body.rows[0].changeCount, 2, "değişiklik sayısı (chest + head)");
    assert.equal(body.rows[0].savedByName, "dr-a", "kaydeden kullanıcı");
    assert.ok(body.rows[0].savedAt >= body.rows[1].savedAt, "sıra tarihe göre azalan");
    assert.ok(body.counts.degisti >= 1 && body.counts.eklendi >= 1, "değişiklik sayıları türlere ayrılır");

    // 2b) İki kişilik onay: kaydeden kendi sürümünü onaylayamaz
    const approve = (id: unknown, h: Record<string, string> = cRad) =>
      approveRoute.POST(new NextRequest(`http://localhost/api/dose/drl/history/${String(id)}/approve`, { method: "POST", headers: h }), {
        params: Promise.resolve({ id: String(id) }),
      });
    assert.equal((await approve(body.rows[0].id, {})).status, 401, "oturumsuz onay 401");
    assert.equal((await approve(body.rows[0].id, cTek)).status, 403, "teknisyen onaylayamaz (403)");
    assert.equal((await approve("abc")).status, 400, "sayı olmayan sürüm kimliği 400");
    assert.equal((await approve(999999)).status, 404, "başka/bulunmayan sürüm 404");
    const selfApprove = await approve(body.rows[0].id);
    assert.equal(selfApprove.status, 409, "kaydeden kendi sürümünü onaylayamaz (409)");
    assert.match(((await selfApprove.json()) as { error: string }).error, /Kendi kaydettiğiniz/);
    assert.equal(body.review.pending, 2, "iki sürüm onay bekliyor");
    assert.equal(body.rows[0].canApprove, false, "kaydeden için onay düğmesi kapalı");

    // İkinci radyolog onaylar
    const approved = await approve(body.rows[0].id, cRad2);
    assert.equal(approved.status, 200, "ikinci radyolog onayladı");
    const approvedBody = (await approved.json()) as { row: { status: string; approvedByName?: string } };
    assert.equal(approvedBody.row.status, "onaylandi", "durum onaylandı");
    assert.ok(approvedBody.row.approvedByName, "onaylayan adı yazıldı");
    assert.equal((await approve(body.rows[0].id, cRad2)).status, 409, "aynı sürüm ikinci kez onaylanmaz");

    const afterApprove = (await (await get("?limit=10", cRad2)).json()) as {
      rows: { id: number; status: string; canApprove: boolean }[];
      review: { pending: number; approved: number };
    };
    assert.equal(afterApprove.rows.find((r) => r.id === body.rows[0].id)?.status, "onaylandi", "geçmişte durum güncellendi");
    assert.equal(afterApprove.review.approved, 1, "bir sürüm onaylı");
    assert.equal(afterApprove.review.pending, 1, "eski sürüm hâlâ bekliyor");
    assert.equal(afterApprove.rows.find((r) => r.id === body.rows[0].id)?.canApprove, false, "onaylı sürümde düğme kapalı");

    const qRes = await qualityRoute.GET(new NextRequest("http://localhost/api/dose/quality?days=90", { headers: cRad }));
    assert.equal(qRes.status, 200, "kalite ucu çalışır");
    const qBody = (await qRes.json()) as { drlReview: { pending: number; latestPending: boolean } };
    assert.ok(qBody.drlReview, "kalite yanıtı onay izi taşır");
    assert.equal(qBody.drlReview.latestPending, false, "en yeni sürüm onaylı → uyarı yok");

    // 3) ?at= → o tarihte geçerli sürüm (bugünkü değil)
    const before = new Date(Date.parse(body.rows[1].savedAt) + 1).toISOString();
    const atRes = (await (await get(`?at=${encodeURIComponent(before)}&limit=10`)).json()) as {
      effective: { entries: { region: string; dlp?: number }[]; savedAt: string } | null; at: string;
    };
    assert.equal(atRes.effective?.entries.find((e) => e.region === "chest")?.dlp, 1200, "ara tarihte ESKİ sürüm geçerli");
    assert.equal(atRes.effective?.entries.length, 1, "o tarihte yalnız toraks tanımlıydı");
    const early = (await (await get("?at=2000-01-01T00:00:00.000Z")).json()) as { effective: unknown };
    assert.equal(early.effective, null, "ilk kayıttan önce sürüm yok");

    // 4) Kurum ayrımı: B kurumunun geçmişi A'da görünmez
    await saveDrl({ entries: [{ region: "head", dlp: 1300 }], actor: { id: rad, username: "dr-b" }, org: orgB });
    const aOnly = (await (await get("?limit=50")).json()) as { rows: { savedByName: string }[] };
    assert.ok(!aOnly.rows.some((r) => r.savedByName === "dr-b"), "başka kurumun sürümü görünmez");
    keys.length = 0;

    // 5) Gizlilik: yanıt hasta kimliği taşımaz
    const raw = JSON.stringify(aOnly);
    assert.ok(!/TEST\^HASTA|P-/.test(raw), "yanıtta hasta kimliği yok");

    console.log("PASS DRL geçmişi: 401 → 403 → 400 → iki sürüm → ?at= eski sürüm → kendi onayı 409 → ikinci kişi onayı → kalite izi → kurum ayrımı → gizlilik.");
  } finally {
    await db.delete(doseDrlHistory).where(inArray(doseDrlHistory.org, [orgA, orgB])).catch(() => {});
    await db.delete(userMemberships).where(inArray(userMemberships.org, [orgA, orgB])).catch(() => {});
    if (keys.length) await db.delete(appSettings).where(inArray(appSettings.key, keys)).catch(() => {});
    if (created.length) await db.delete(users).where(inArray(users.id, created)).catch(() => {});
    await pool.end().catch(() => {});
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
