/**
 * DRL sürüm geçmişi — GERÇEK PostgreSQL + gerçek rotalar.
 *
 *   DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:55432/app_db \
 *   DOSE_DRL_HISTORY_INTEGRATION=1 npm run test:dose-drl-history-integration
 *
 * Kanıtlanan: kimlik/rol (401, teknisyen 403), 400 (limit/tarih), kaydetme
 * başına **tek sürüm** satırı ve en yeniden eskiye sıra, değişiklik özeti,
 * `?at=` ile **o tarihte geçerli** sürüm, kurum ayrımı, hasta kimliği yok,
 * CSV/JSON dışa aktarımı (yetki, 400'ler, başlık, gerekçe kapısı, denetim).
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
  const { users, appSettings, userMemberships, doseDrlHistory, auditLogs } = await import("../src/db/schema");
  const { createSession } = await import("../src/lib/server/sessionStore");
  const { issueSessionCookie, SESSION_COOKIE } = await import("../src/lib/server/session");
  const { setActiveOrg } = await import("../src/lib/server/membershipRepo");
  const { ensureDrlHistorySchema, saveDrl } = await import("../src/lib/server/doseDrlRepo");
  const { drlSettingKey, revokeModeSettingKey } = await import("../src/lib/doseDrl");
  const route = await import("../src/app/api/dose/drl/history/route");
  const approveRoute = await import("../src/app/api/dose/drl/history/[id]/approve/route");
  const rejectRoute = await import("../src/app/api/dose/drl/history/[id]/reject/route");
  const drlRoute = await import("../src/app/api/dose/drl/route");
  const modeRoute = await import("../src/app/api/dose/drl/approval-mode/route");
  const queueRoute = await import("../src/app/api/dose/drl/queue/route");
  const notifyRoute = await import("../src/app/api/dose/drl/queue/notify/route");
  const revokeRoute = await import("../src/app/api/dose/drl/history/[id]/revoke/route");
  const { getSetting, setSetting } = await import("../src/lib/server/settings");
  const { drlNotifyStateKey } = await import("../src/lib/doseDrlNotify");
  const { loadDrl, loadApprovalMode, saveApprovalMode } = await import("../src/lib/server/doseDrlRepo");
  const { approvalModeSettingKey } = await import("../src/lib/doseDrl");
  const qualityRoute = await import("../src/app/api/dose/quality/route");
  const exportRoute = await import("../src/app/api/dose/drl/history/export/route");
  const revokePolicyRoute = await import("../src/app/api/dose/drl/revoke-policy/route");
  const assigneeRoute = await import("../src/app/api/dose/drl/queue/assignee/route");
  const { drlAssigneeSettingKey } = await import("../src/lib/doseDrlAssignee");
  const { loadDrlNotifyState, sweepDrlQueueNotify } = await import("../src/lib/server/doseDrlNotifyRepo");

  const tag = randomUUID().slice(0, 8);
  /** Testin geçici bildirim kanalı — bitince önceki değer geri yazılır. */
  let prevChannels: string | null = null;
  let channelsTouched = false;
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
    keys.push(drlSettingKey(orgA), drlSettingKey(orgB), approvalModeSettingKey(orgA));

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

    // 2c) Ret: gerekçe zorunlu, kaydeden reddedemez, canlı DRL değişmez
    const reject = (id: unknown, body: unknown, h: Record<string, string> = cRad) =>
      rejectRoute.POST(new NextRequest(`http://localhost/api/dose/drl/history/${String(id)}/reject`, {
        method: "POST", headers: { ...h, "content-type": "application/json" }, body: JSON.stringify(body),
      }), { params: Promise.resolve({ id: String(id) }) });
    assert.equal((await reject(body.rows[1].id, { reason: "eski" }, {})).status, 401, "oturumsuz ret 401");
    assert.equal((await reject(body.rows[1].id, { reason: "eski" }, cTek)).status, 403, "teknisyen reddedemez");
    assert.equal((await reject(body.rows[1].id, { reason: "" })).status, 400, "gerekçesiz ret 400");
    assert.equal((await reject(body.rows[1].id, { reason: "  a " })).status, 400, "kısa gerekçe 400");
    const selfReject = await reject(body.rows[1].id, { reason: "kendi kaydım" });
    assert.equal(selfReject.status, 409, "kaydeden kendi sürümünü reddedemez");
    const liveBefore = await loadDrl(orgA);
    const rejected = await reject(body.rows[1].id, { reason: "Örnek değerlerden kopyalanmış" }, cRad2);
    assert.equal(rejected.status, 200, "ikinci radyolog reddetti");
    const rejectedBody = (await rejected.json()) as { row: { status: string; rejectReason?: string; rejectedByName?: string } };
    assert.equal(rejectedBody.row.status, "reddedildi");
    assert.equal(rejectedBody.row.rejectReason, "Örnek değerlerden kopyalanmış", "gerekçe saklanır");
    const liveAfter = await loadDrl(orgA);
    assert.deepEqual(liveAfter.entries, liveBefore.entries, "ret canlı DRL'i geri almaz");

    // 2d) Onay zorunlu modu: kayıt canlıya YAZILMAZ, onayla yazılır
    assert.equal(await loadApprovalMode(orgA), "izin", "varsayılan politika izin");
    const badMode = await modeRoute.PUT(new NextRequest("http://localhost/api/dose/drl/approval-mode", {
      method: "PUT", headers: { ...cRad, "content-type": "application/json" }, body: JSON.stringify({ mode: "belki" }),
    }));
    assert.equal(badMode.status, 400, "bilinmeyen mod 400");
    const tekMode = await modeRoute.PUT(new NextRequest("http://localhost/api/dose/drl/approval-mode", {
      method: "PUT", headers: { ...cTek, "content-type": "application/json" }, body: JSON.stringify({ mode: "zorunlu" }),
    }));
    assert.equal(tekMode.status, 403, "teknisyen politikayı değiştiremez");
    const setMode = await modeRoute.PUT(new NextRequest("http://localhost/api/dose/drl/approval-mode", {
      method: "PUT", headers: { ...cRad, "content-type": "application/json" }, body: JSON.stringify({ mode: "zorunlu" }),
    }));
    assert.equal(setMode.status, 200, "zorunlu mod açıldı");
    assert.equal(await loadApprovalMode(orgA), "zorunlu", "politika kalıcı");

    const beforeGate = (await loadDrl(orgA)).entries;
    const gatePut = await drlRoute.PUT(new NextRequest("http://localhost/api/dose/drl", {
      method: "PUT", headers: { ...cRad, "content-type": "application/json" },
      body: JSON.stringify({ entries: [{ region: "chest", dlp: 777 }] }),
    }));
    assert.equal(gatePut.status, 200);
    const gateBody = (await gatePut.json()) as { applied: boolean; approvalMode: string };
    assert.equal(gateBody.applied, false, "zorunlu modda kayıt hemen uygulanmaz");
    assert.equal(gateBody.approvalMode, "zorunlu");
    assert.deepEqual((await loadDrl(orgA)).entries, beforeGate, "canlı DRL değişmedi");
    const gateHistory = (await (await get("?limit=5", cRad2)).json()) as {
      rows: { id: number; status: string; entries: { region: string; dlp?: number }[]; canApprove: boolean }[];
      review: { pending: number; latestPending: boolean; mode: string };
    };
    const gateRow = gateHistory.rows.find((r) => r.entries.some((e) => e.dlp === 777));
    assert.ok(gateRow && gateRow.status === "bekliyor", "onay bekleyen sürüm geçmişte");
    assert.equal(gateHistory.review.mode, "zorunlu", "geçmiş yanıtı modu taşır");

    const qGate = (await (await qualityRoute.GET(new NextRequest("http://localhost/api/dose/quality?days=90", { headers: cRad }))).json()) as {
      drlReview: { mode: string; latestPending: boolean };
    };
    assert.equal(qGate.drlReview.mode, "zorunlu", "kalite yanıtı modu taşır");
    assert.equal(qGate.drlReview.latestPending, true, "onaysız sürüm uyarısı");
    const gateApprove = await approve(gateRow!.id, cRad2);
    assert.equal(gateApprove.status, 200, "onay zorunlu modda sürüm onaylandı");
    assert.equal((await loadDrl(orgA)).entries.find((e) => e.region === "chest")?.dlp, 777, "onay canlıya yazdı");
    const qAfterGate = (await (await qualityRoute.GET(new NextRequest("http://localhost/api/dose/quality?days=90", { headers: cRad }))).json()) as {
      drlReview: { latestPending: boolean };
    };
    assert.equal(qAfterGate.drlReview.latestPending, false, "onaydan sonra uyarı kalkar");

    // Geri alma koruması: onaysız daha yeni sürüm varken eskisini onaylamak 409
    await drlRoute.PUT(new NextRequest("http://localhost/api/dose/drl", {
      method: "PUT", headers: { ...cRad2, "content-type": "application/json" },
      body: JSON.stringify({ entries: [{ region: "chest", dlp: 888 }] }),
    }));
    const stale = await approve(gateRow!.id, cRad);
    assert.equal(stale.status, 409, "daha yeni onaylı sürüm varsa eskiyi onaylamak 409");

    // 2e) Onay kuyruğu: bekleyen sürüm yaşıyla görünür, kendi kaydı onaylanamaz
    // Kuyruk için kendi kaydettiğimiz bekleyen bir sürüm üret.
    const ownPending = await drlRoute.PUT(new NextRequest("http://localhost/api/dose/drl", {
      method: "PUT", headers: { ...cRad, "content-type": "application/json" },
      body: JSON.stringify({ entries: [{ region: "head", dlp: 999 }] }),
    }));
    assert.equal(((await ownPending.json()) as { applied: boolean }).applied, false, "kendi kaydımız onaya gitti");
    const kUrl = "http://localhost/api/dose/drl/queue";
    assert.equal((await queueRoute.GET(new NextRequest(kUrl, { headers: {} }))).status, 401, "oturumsuz kuyruk 401");
    assert.equal((await queueRoute.GET(new NextRequest(kUrl, { headers: cTek }))).status, 403, "teknisyen kuyruğu göremez");
    const kResp = await queueRoute.GET(new NextRequest(kUrl, { headers: cRad }));
    assert.equal(kResp.status, 200);
    const kBody = (await kResp.json()) as {
      pending: number; mine: number; others: number; mode?: string; oldestAt: string | null;
      items: { id: number; canApprove: boolean; bySelf: boolean; ageDays: number; savedByName: string }[];
      note: string | null;
    };
    assert.ok(kBody.pending >= 1, "bekleyen sürüm kuyrukta");
    assert.equal(kBody.mode, "zorunlu", "kuyruk politika modunu taşır");
    const kSelf = kBody.items.find((i) => i.savedByName && !i.canApprove);
    assert.ok(kSelf && kSelf.bySelf, "kendi kaydettiği sürüm «onaylanamaz» görünür");
    const kOther = await (await queueRoute.GET(new NextRequest(kUrl, { headers: cRad2 }))).json() as typeof kBody;
    assert.ok(kOther.mine >= 1, "ikinci radyolog onaylayabileceği sürümü görür");
    assert.ok(kOther.items.some((i) => i.canApprove), "kuyrukta onaylanabilir satır var");
    assert.ok(typeof kOther.note === "string" && kOther.note.includes("onay bekliyor"), "kuyruk notu dürüst özet verir");
    assert.ok(!/studyUid|patient|hasta/i.test(JSON.stringify(kOther)), "kuyruk yanıtı hasta/çalışma kimliği taşımaz");

    // 2f) Dış bildirim: kanal yokken «gönderildi» denmez, tekrar koruması çalışır
    const nUrl = "http://localhost/api/dose/drl/queue/notify";
    const postNotify = (h: Record<string, string>) => notifyRoute.POST(new NextRequest(nUrl, { method: "POST", headers: h, body: "{}" }));
    assert.equal((await postNotify({})).status, 401, "oturumsuz bildirim 401");
    assert.equal((await postNotify(cTek)).status, 403, "teknisyen bildirim tetikleyemez");
    keys.push(drlNotifyStateKey(orgA));
    const noChan = await postNotify(cRad);
    assert.equal(noChan.status, 200);
    const noChanBody = (await noChan.json()) as { send: boolean; channels: number; note: string };
    assert.equal(noChanBody.channels, 0, "kanal yapılandırılmamış");
    assert.ok(noChanBody.note.includes("yapılandırılmamış"), "kanal yokken dürüst metin");
    assert.equal((await loadDrlNotifyState(orgA)), null, "kanal yokken durum kaydı yazılmaz");

    prevChannels = (await getSetting("notifyChannels")) || null;
    channelsTouched = true;
    await setSetting("notifyChannels", JSON.stringify([
      { id: "it-hook", kind: "webhook", url: "http://127.0.0.1:9/drl-notify-test", minSeverity: "orta", enabled: true },
    ]));
    const sent = await postNotify(cRad);
    const sentBody = (await sent.json()) as { send: boolean; channels: number; ok: number; note: string; lastAt: string | null };
    assert.equal(sentBody.send, true, "kanal varken bildirim denenir");
    assert.equal(sentBody.channels, 1, "bir kanala denendi");
    assert.ok(sentBody.note.includes("1 kanala denendi"), "sonuç metni kanal sayısını yazar");
    assert.ok(!!sentBody.lastAt, "son bildirim zamanı döner");
    const repeat = (await (await postNotify(cRad)).json()) as { send: boolean; skip?: string; sent: number };
    assert.equal(repeat.send, false, "hemen tekrar gönderilmez");
    assert.equal(repeat.skip, "cok-sik", "tekrar koruması nedeni bildirilir");
    assert.equal(repeat.sent, 0, "tekrarda kanal çağrısı yok");
    const qAfter = (await (await queueRoute.GET(new NextRequest(kUrl, { headers: cRad }))).json()) as { lastNotifyAt?: string | null };
    assert.ok(!!qAfter.lastNotifyAt, "kuyruk yanıtı son bildirim zamanını taşır");

    // 2g) Zamanlanmış tarama: bekleyen sürümü olan kurumları bulur, tekrar korumasına uyar
    const swept1 = await sweepDrlQueueNotify();
    assert.ok(swept1.orgs >= 1, "tarama bekleyen sürümü olan kurumu bulur");
    assert.ok(
      swept1.skipped.some((x) => x.org === orgA && (x.skip === "cok-sik" || x.skip === "ayni-kume")),
      "az önce bildirilen kuyruk taramada tekrar gönderilmez",
    );
    // Durum kaydı silinirse (ya da 60 dk geçerse) tarama bildirir — «tek seferlik» değil.
    await db.delete(appSettings).where(eq(appSettings.key, drlNotifyStateKey(orgA)));
    const swept2 = await sweepDrlQueueNotify();
    assert.ok(swept2.sent >= 1, "durum kaydı yokken tarama bildirir");
    assert.equal(swept2.failed, 0, "kanal hatası taramayı düşürmez (failed sayılır)");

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

    // 5b) Dışa aktarım: kimlik/rol, 400'ler, CSV başlığı, PHI yok, gerekçe kapısı, JSON eşikleri
    const exGet = (q: string, h: Record<string, string> = cRad) =>
      exportRoute.GET(new NextRequest(`http://localhost/api/dose/drl/history/export${q}`, { headers: h }));
    assert.equal((await exGet("?format=csv", {})).status, 401, "oturumsuz dışa aktarım 401");
    assert.equal((await exGet("?format=csv", cTek)).status, 403, "teknisyen dışa aktaramaz (403)");
    assert.equal((await exGet("?format=xml")).status, 400, "bilinmeyen format 400");
    assert.equal((await exGet("?format=csv&limit=0")).status, 400, "limit alt sınırı 400");
    assert.equal((await exGet("?format=csv&limit=51")).status, 400, "limit üst sınırı 400");
    assert.equal((await exGet("?format=csv&at=yok")).status, 400, "geçersiz tarih 400");

    const csvRes = await exGet("?format=csv&limit=10");
    assert.equal(csvRes.status, 200, "CSV dışa aktarımı 200");
    assert.equal(csvRes.headers.get("content-type"), "text/csv; charset=utf-8", "CSV içerik tipi");
    assert.equal(csvRes.headers.get("cache-control"), "no-store", "dışa aktarım önbelleklenmez");
    assert.ok(/^attachment; filename="drl-gecmisi-\d{4}-\d{2}-\d{2}\.csv"$/.test(csvRes.headers.get("content-disposition") ?? ""), "indirme başlığı dosya adı taşır");
    assert.ok(Number(csvRes.headers.get("x-export-rows")) >= 1, "X-Export-Rows satır sayısı");
    const csv = await csvRes.text();
    const csvLines = csv.split("\r\n");
    assert.equal(csvLines[0], "surum,zaman,kapsam,durum,kaydeden,onaylayan,onay_zamani,reddeden,red_zamani,geri_alan,geri_alma_zamani,degisiklik_sayisi,degisiklikler", "CSV başlığı sabit");
    assert.ok(csvLines.length >= 3, "başlık + en az bir sürüm satırı");
    assert.ok(csv.includes("chest.dlp"), "değişiklik metni satırda");
    assert.ok(/→|\+|-/.test(csvLines[1]), "değişiklik yönü yazılır");
    assert.ok(!csv.includes("red_gerekce"), "gerekçe sütunu varsayılanda yok");
    assert.ok(!/TEST\^HASTA|P-/.test(csv), "CSV'de hasta kimliği yok");
    assert.ok(!csv.includes("gerekçe metni"), "gerekçe metni varsayılanda yok");

    // Kesilme sessiz değil: limit 1 iken ikinci sürüm vardır ve bayrak 1 döner.
    const cutRes = await exGet("?format=csv&limit=1");
    assert.equal(cutRes.headers.get("x-export-rows"), "1", "limit=1 tek satır yazar");
    assert.equal(cutRes.headers.get("x-export-truncated"), "1", "fazla sürüm kesildi olarak bildirilir");
    const cutJson = (await (await exGet("?format=json&limit=1")).json()) as { truncated: boolean; exportRows: number };
    assert.equal(cutJson.truncated, true, "JSON da kesilmeyi söyler");
    assert.equal(cutJson.exportRows, 1, "JSON tek sürüm yazar");

    const notesRes = await exGet("?format=csv&notes=1");
    const notesCsv = await notesRes.text();
    assert.ok(notesCsv.split("\r\n")[0].endsWith("red_gerekce,geri_alma_gerekce"), "notes=1 gerekçe sütunlarını ekler");

    const jsonRes = await exGet("?format=json&limit=10");
    assert.equal(jsonRes.status, 200, "JSON dışa aktarımı 200");
    assert.equal(jsonRes.headers.get("content-type"), "application/json; charset=utf-8", "JSON içerik tipi");
    assert.ok((jsonRes.headers.get("content-disposition") ?? "").includes(".json"), "JSON dosya adı");
    const exBody = (await jsonRes.json()) as {
      kind: string; scope: string; notesIncluded: boolean; exportRows: number;
      summary: { rows: number; byStatus: Record<string, number> };
      versions: { version: number; status: string; savedBy: string; entries: { region: string; dlp?: number }[]; changes: unknown[] }[];
    };
    assert.equal(exBody.kind, "drl-history", "JSON türü");
    assert.equal(exBody.scope, "kurum", "kurum kapsamı");
    assert.equal(exBody.notesIncluded, false, "gerekçeler varsayılanda kapalı");
    assert.equal(exBody.exportRows, exBody.versions.length, "exportRows sürüm sayısıyla uyumlu");
    assert.ok(exBody.versions.length >= 1 && exBody.versions[0].version > 0, "sürüm numarası var");
    assert.ok(exBody.versions.some((v) => v.entries.some((e) => e.region === "chest" && typeof e.dlp === "number")), "JSON o günkü eşikleri taşır");
    assert.ok(Array.isArray(exBody.versions[0].changes), "değişiklik listesi taşınır");
    assert.ok(exBody.summary.rows >= 1, "özet satır sayısı");
    assert.ok(!/TEST\^HASTA|P-/.test(JSON.stringify(exBody)), "JSON'da hasta kimliği yok");
    assert.ok(!JSON.stringify(exBody).includes("redReason"), "JSON varsayılanda gerekçe taşımaz");

    const exAudits = await db.select().from(auditLogs).where(eq(auditLogs.action, "dose.drl_export"));
    assert.ok(exAudits.length >= 3, "her dışa aktarım denetime yazıldı");
    const exDetail = JSON.parse(String(exAudits.at(-1)?.details ?? "{}")) as Record<string, unknown>;
    assert.ok(typeof exDetail.rows === "number", "denetimde satır sayısı var");
    assert.ok(typeof exDetail.format === "string", "denetimde format var");
    const exAll = exAudits.map((r) => JSON.parse(String(r.details ?? "{}")) as Record<string, unknown>);
    assert.ok(exAll.some((d) => d.notes === true), "notes=1 denetime bayrak olarak yazıldı");
    assert.ok(exAll.some((d) => d.notes === false), "varsayılan dışa aktarım notes=false yazar");
    assert.ok(!JSON.stringify(exDetail ?? {}).includes("chest.dlp"), "denetim dosya içeriğini kopyalamaz");

    // 5c) Geri alma politikası: `ayri_kisi` modunda onayı veren kendi onayını geri alamaz
    const polUrl = "http://localhost/api/dose/drl/revoke-policy";
    const polGet = (h: Record<string, string> = cRad) => revokePolicyRoute.GET(new NextRequest(polUrl, { headers: h }));
    const polPut = (body: unknown, h: Record<string, string> = cRad) =>
      revokePolicyRoute.PUT(new NextRequest(polUrl, {
        method: "PUT", headers: { ...h, "content-type": "application/json" }, body: JSON.stringify(body),
      }));
    assert.equal((await polGet({})).status, 401, "oturumsuz politika okuma 401");
    assert.equal((await polPut({ mode: "ayri_kisi" }, {})).status, 401, "oturumsuz politika yazma 401");
    assert.equal((await polPut({ mode: "ayri_kisi" }, cTek)).status, 403, "teknisyen politikayı değiştiremez (403)");
    const polDefault = (await (await polGet()).json()) as { mode: string; modes: string[] };
    assert.equal(polDefault.mode, "izin", "varsayılan geri alma modu serbest");
    assert.deepEqual(polDefault.modes, ["izin", "ayri_kisi"], "iki mod duyurulur");
    assert.equal((await polPut({ mode: "serbest" })).status, 400, "bilinmeyen mod 400");
    const polSet = await polPut({ mode: "ayri_kisi" });
    assert.equal(polSet.status, 200, "radyolog politikayı yazdı");
    const polNote = ((await polSet.json()) as { note: string }).note;
    assert.ok(/ikinci bir radyolog/.test(polNote), "yanıt iki kişi kuralını açıkça söyler");
    keys.push(revokeModeSettingKey(orgA));

    // `body.rows[0]` sürümünün onayı **cRad2** (rad2) tarafından verildi.
    const approverCookie = cRad2;
    const approverBlocked = await revokeRoute.POST(
      new NextRequest(`http://localhost/api/dose/drl/history/${body.rows[0].id}/revoke`, {
        method: "POST", headers: { ...approverCookie, "content-type": "application/json" },
        body: JSON.stringify({ reason: "kendi onayımı geri alıyorum" }),
      }),
      { params: Promise.resolve({ id: String(body.rows[0].id) }) },
    );
    assert.equal(approverBlocked.status, 409, "ayri_kisi: onayı veren geri alamaz (409)");
    assert.match(((await approverBlocked.json()) as { error: string }).error, /iki kişi kuralı/, "gerekçe iki kişi kuralını adlandırır");

    const approverHist = (await (await get("?limit=10", cRad2)).json()) as {
      rows: { id: number; canRevoke: boolean; revokeError?: string }[];
      revoke: { mode: string; label: string };
    };
    assert.equal(approverHist.revoke.mode, "ayri_kisi", "geçmiş yanıtı politikayı yansıtır");
    assert.ok(approverHist.revoke.label.includes("iki kişi"), "politika etiketi okunur");
    const approverRow = approverHist.rows.find((r) => r.id === body.rows[0].id)!;
    assert.equal(approverRow.canRevoke, false, "onaylayan için geri alma kapalı");
    assert.ok((approverRow.revokeError ?? "").includes("iki kişi kuralı"), "satır gerekçeyi taşır (sessiz kilit yok)");

    const otherHist = (await (await get("?limit=10", cRad)).json()) as { rows: { id: number; canRevoke: boolean }[] };
    assert.equal(otherHist.rows.find((r) => r.id === body.rows[0].id)?.canRevoke, true, "ikinci kişi geri alabilir");

    // Politika geri alınınca engel kalkar (onaylayan yine geri alabilir).
    assert.equal((await polPut({ mode: "izin" })).status, 200, "politika serbest moda alındı");
    const unblocked = (await (await get("?limit=10", cRad2)).json()) as { rows: { id: number; canRevoke: boolean; revokeError?: string }[] };
    const unblockedRow = unblocked.rows.find((r) => r.id === body.rows[0].id)!;
    assert.equal(unblockedRow.canRevoke, true, "izin modunda onaylayan geri alabilir");
    assert.equal(unblockedRow.revokeError, undefined, "izin modunda engel gerekçesi yok");
    const polAudits = await db.select().from(auditLogs).where(eq(auditLogs.action, "dose.drl_revoke_mode"));
    assert.ok(polAudits.length >= 2, "her politika değişikliği denetime yazıldı");
    assert.ok(!/TEST\^HASTA|P-/.test(String(polAudits.at(-1)?.details ?? "")), "denetimde hasta kimliği yok");

    // 5d) Kişi bazlı atama: kuyruk bildirimi bir kişiye yönlendirilir (yetki devri değil)
    const asUrl = "http://localhost/api/dose/drl/queue/assignee";
    const asGet = (h: Record<string, string> = cRad) => assigneeRoute.GET(new NextRequest(asUrl, { headers: h }));
    const asPut = (body: unknown, h: Record<string, string> = cRad) =>
      assigneeRoute.PUT(new NextRequest(asUrl, {
        method: "PUT", headers: { ...h, "content-type": "application/json" }, body: JSON.stringify(body),
      }));
    keys.push(drlAssigneeSettingKey(orgA));
    assert.equal((await asGet({})).status, 401, "oturumsuz atama okuma 401");
    assert.equal((await asPut({ username: "dh-rad2-" + tag }, {})).status, 401, "oturumsuz atama yazma 401");
    assert.equal((await asPut({ username: "dh-rad2-" + tag }, cTek)).status, 403, "teknisyen atama yapamaz (403)");

    const asEmpty = (await (await asGet()).json()) as {
      assignee: string | null; candidates: { username: string; role: string; hasEmail: boolean }[]; note: string;
    };
    assert.equal(asEmpty.assignee, null, "başlangıçta atama yok");
    assert.ok(asEmpty.candidates.some((c) => c.username === "dh-rad2-" + tag), "adaylar radyologları içerir");
    assert.ok(asEmpty.candidates.every((c) => c.role === "radyolog" || c.role === "yonetici"), "adaylar yalnız onay yetkili roller");
    assert.ok(!/@/.test(JSON.stringify(asEmpty)), "aday listesi e-posta adresi taşımaz");

    assert.equal((await asPut({ username: "dr ayse" })).status, 400, "boşluklu kullanıcı adı 400");
    assert.equal((await asPut({ username: "yok-" + tag })).status, 404, "bulunmayan kullanıcı 404");
    const wrongRole = await asPut({ username: `dh-tek-${tag}` });
    assert.equal(wrongRole.status, 400, "teknisyene atama 400");
    assert.match(((await wrongRole.json()) as { error: string }).error, /radyolog veya yönetici/, "rol kuralı adlandırılır");

    const asSet = await asPut({ username: "DH-RAD2-" + tag });
    assert.equal(asSet.status, 200, "radyologa atama yazıldı");
    const asSetBody = (await asSet.json()) as { assignee: string; emailMissing: boolean; note: string };
    assert.equal(asSetBody.assignee, "dh-rad2-" + tag, "kullanıcı adı küçük harfe normalize edildi");
    assert.equal(asSetBody.emailMissing, true, "test kullanıcısının e-postası yok — dürüst bayrak");
    assert.ok(asSetBody.note.includes("e-postası yok"), "yanıt doğrudan ulaşılamadığını söyler");

    const kAssign = (await (await queueRoute.GET(new NextRequest(kUrl, { headers: cRad }))).json()) as { assignee?: string | null };
    assert.equal(kAssign.assignee, "dh-rad2-" + tag, "kuyruk yanıtı atamayı taşır");

    // Bildirim atamayı metne koyar; kişiye ulaşılamadığı için kanala düşer.
    await db.delete(appSettings).where(eq(appSettings.key, drlNotifyStateKey(orgA)));
    const nA = await postNotify(cRad);
    assert.equal(nA.status, 200, "atama varken bildirim çalışır");
    const nABody = (await nA.json()) as { send: boolean; note: string; assignee?: string | null; assigneeMode?: string };
    assert.equal(nABody.send, true, "bildirim denendi");
    assert.equal(nABody.assignee, "dh-rad2-" + tag, "sonuç atamayı taşır");
    assert.equal(nABody.assigneeMode, "kanal", "kişiye e-posta yok → kurum kanalı");
    assert.ok(nABody.note.includes("e-postası yok"), "sonuç metni kanal yedeklemesini söyler");
    assert.ok(!nABody.note.includes("@"), "sonuç metninde e-posta adresi yok");
    const asAudits = await db.select().from(auditLogs).where(eq(auditLogs.action, "dose.drl_queue_assignee"));
    assert.ok(asAudits.length >= 2, "atama değişiklikleri denetime yazıldı");
    const asDetail = JSON.parse(String(asAudits.at(-1)?.details ?? "{}")) as Record<string, unknown>;
    assert.equal(asDetail.assignee, "dh-rad2-" + tag, "denetim atanan kişiyi taşır");
    assert.equal(asDetail.emailMissing, true, "denetim e-posta eksikliğini taşır");
    const notifyAudits = await db.select().from(auditLogs).where(eq(auditLogs.action, "dose.drl_queue_notify"));
    const lastNotify = JSON.parse(String(notifyAudits.at(-1)?.details ?? "{}")) as Record<string, unknown>;
    assert.equal(lastNotify.assignee, "dh-rad2-" + tag, "bildirim denetimi atamayı taşır");
    assert.ok(!JSON.stringify(asAudits.map((r) => r.details)).includes("@"), "denetimlerde e-posta adresi yok");

    const cleared = await asPut({ username: null });
    assert.equal(cleared.status, 200, "atama kaldırıldı");
    assert.equal(((await cleared.json()) as { assignee: null }).assignee, null, "yanıt atamanın kalktığını söyler");
    const kAfterClear = (await (await queueRoute.GET(new NextRequest(kUrl, { headers: cRad }))).json()) as { assignee?: string | null };
    assert.equal(kAfterClear.assignee, null, "kuyruk atamayı temizledi");

    // 6) Onay geri alma: canlı DRL önceki onaylı sürüme döner, kim/neden iz bırakır
    keys.push(drlSettingKey(orgA), approvalModeSettingKey(orgA), drlNotifyStateKey(orgA));
    const rvUrl = (id: unknown) => `http://localhost/api/dose/drl/history/${String(id)}/revoke`;
    const rvPost = (id: unknown, body: unknown, h: Record<string, string> = cRad) =>
      revokeRoute.POST(new NextRequest(rvUrl(id), {
        method: "POST", headers: { ...h, "content-type": "application/json" }, body: JSON.stringify(body),
      }), { params: Promise.resolve({ id: String(id) }) });
    const histNow = (await (await get("?limit=50")).json()) as {
      rows: { id: number; status: string; savedByName: string; savedById: number; canApprove: boolean; canRevoke: boolean; entries: { region: string; dlp?: number }[] }[];
    };
    const approvedRow = histNow.rows.find((r) => r.status === "onaylandi")!;
    const pendingRow = histNow.rows.find((r) => r.status === "bekliyor")!;
    assert.ok(approvedRow?.canRevoke === true, "onaylı satırda canRevoke true");
    assert.equal(pendingRow.canRevoke, false, "bekleyen satırda canRevoke false");

    assert.equal((await rvPost(approvedRow.id, { reason: "test" }, {})).status, 401, "oturumsuz geri alma 401");
    assert.equal((await rvPost(approvedRow.id, { reason: "test" }, cTek)).status, 403, "teknisyen geri alamaz");
    assert.equal((await rvPost(approvedRow.id, { reason: "" })).status, 400, "gerekçesiz geri alma 400");
    assert.equal((await rvPost(approvedRow.id, { reason: "ab" })).status, 400, "kısa gerekçe 400");
    assert.equal((await rvPost(pendingRow.id, { reason: "onaylanmamış" })).status, 409, "bekleyen sürümün onayı geri alınamaz");

    const radB = await mkUser(`dh-radb-${tag}`, "radyolog");
    const cRadB = { cookie: await cookieFor(radB, orgB, "radyolog") };
    assert.equal((await rvPost(approvedRow.id, { reason: "başka kurum" }, cRadB)).status, 404, "kurum dışı sürüm 404");

    // Onaylı sürümler **en yeniden eskiye** geri alınır: her adımda canlı DRL bir
    // önceki onaylı sürüme döner, son (en eski) onayda geri yazılacak sürüm
    // kalmadığı için kurum anahtarı silinir — eski değerde bırakmak yalan olurdu.
    const approvedRows = histNow.rows.filter((r) => r.status === "onaylandi");
    assert.ok(approvedRows.length >= 1, "geri alınacak onaylı sürüm var");
    type RvBody = { liveCleared: boolean; restoredFromId: number | null; row: { status: string; revokeReason?: string; revokedByName?: string } };
    let sonuc: RvBody | null = null;
    for (let i = 0; i < approvedRows.length; i++) {
      const cur = approvedRows[i];
      const beklenenOnceki = approvedRows[i + 1] ?? null;
      const res = await rvPost(cur.id, { reason: `Yanlış eşik onaylanmış (#${cur.id})` }, cRad2);
      assert.equal(res.status, 200, `#${cur.id} onayı geri alındı`);
      const b = (await res.json()) as RvBody;
      assert.equal(b!.restoredFromId, beklenenOnceki?.id ?? null, "canlı DRL bir önceki onaylı sürüme döner");
      assert.equal(b!.liveCleared, beklenenOnceki === null, "geri yazılacak sürüm yoksa canlı DRL silinir");
      assert.equal(b!.row.status, "geri_alindi");
      assert.ok(!!b!.row.revokeReason && b!.row.revokeReason.includes(`#${cur.id}`), "gerekçe saklanır");
      assert.equal(b!.row.revokedByName, "dh-rad2-" + tag, "geri alan kim yazılır");
      if (beklenenOnceki) {
        const dlp = beklenenOnceki.entries.find((e) => e.region === "chest")?.dlp;
        if (dlp !== undefined) {
          assert.equal((await loadDrl(orgA)).entries.find((e) => e.region === "chest")?.dlp, dlp, "canlı DRL önceki onaylı değerde");
        }
      }
      sonuc = b;
    }
    assert.equal(sonuc?.liveCleared, true, "son onaylı sürüm geri alınınca canlı DRL silinir");
    assert.equal(await getSetting(drlSettingKey(orgA)), "", "canlı DRL anahtarı silindi");
    assert.equal((await rvPost(approvedRow.id, { reason: "tekrar" })).status, 409, "geri alınmış sürüm tekrar geri alınamaz");

    // Geri alınan (en yeni onaylı) sürüm yeniden onaylanabilir ve canlıya yazar.
    const yenidenOnaylayan = approvedRow.savedById === rad ? cRad2 : cRad;
    assert.equal((await approve(approvedRow.id, yenidenOnaylayan)).status, 200, "geri alınmış sürüm yeniden onaylandı");
    assert.equal(
      (await loadDrl(orgA)).entries.find((e) => e.region === "chest")?.dlp,
      approvedRow.entries.find((e) => e.region === "chest")?.dlp,
      "yeniden onay canlıya yazdı",
    );

    // İki onaylı sürüm: sonuncunun onayı geri alınınca canlı DRL **öncekine** döner.
    const putDrl = async (dlp: number, h: Record<string, string>) => {
      const r = await drlRoute.PUT(new NextRequest("http://localhost/api/dose/drl", {
        method: "PUT", headers: { ...h, "content-type": "application/json" },
        body: JSON.stringify({ entries: [{ region: "chest", dlp }] }),
      }));
      return ((await r.json()) as { pendingId?: number }).pendingId;
    };
    const p2 = await putDrl(555, cRad2);
    assert.equal((await approve(p2!, cRad)).status, 200, "555 onaylandı");
    const p3 = await putDrl(666, cRad);
    assert.equal((await approve(p3!, cRad2)).status, 200, "666 onaylandı");
    assert.equal((await loadDrl(orgA)).entries.find((e) => e.region === "chest")?.dlp, 666, "canlı 666");

    const rv3 = (await (await rvPost(p3!, { reason: "666 yanlış girildi" }, cRad)).json()) as { liveCleared: boolean; restoredFromId: number | null };
    assert.equal(rv3.restoredFromId, p2, "canlı önceki onaylı sürüme döndü");
    assert.equal(rv3.liveCleared, false);
    assert.equal((await loadDrl(orgA)).entries.find((e) => e.region === "chest")?.dlp, 555, "canlı 555'e döndü");
    const rv2 = (await (await rvPost(p2!, { reason: "555 de yanlış" }, cRad2)).json()) as { restoredFromId: number | null };
    assert.equal(rv2.restoredFromId, approvedRow.id, "bir önceki onaylı sürüm geri yazıldı");
    assert.equal((await loadDrl(orgA)).entries.find((e) => e.region === "chest")?.dlp, 777, "canlı 777'ye döndü");

    console.log("PASS DRL geçmişi: 401 → 403 → 400 → iki sürüm → ?at= eski sürüm → kendi onayı 409 → ikinci kişi onayı → gerekçeli ret (canlı değişmez) → onay zorunlu modu (kayıt canlıya yazılmaz, onayla yazılır) → eski sürüm onayı 409 → onay kuyruğu (yaş/kendi kaydı/rol) → dış bildirim (kanalsız dürüstlük, kanal + tekrar koruması) → zamanlanmış tarama → kalite izi → kurum ayrımı → gizlilik → dışa aktarım (401/403/400, CSV başlığı, gerekçe kapısı, JSON eşikleri, denetim) → geri alma politikası (ayri_kisi: onayı veren 409, ikinci kişi serbest, denetim) → kişi bazlı kuyruk ataması (rol kapısı, e-posta yoksa kanal yedeklemesi, denetim) → onay geri alma (canlı önceki onaylı sürüme döner, tek onaysa silinir, yeniden onaylanabilir).");
  } finally {
    await db.delete(doseDrlHistory).where(inArray(doseDrlHistory.org, [orgA, orgB])).catch(() => {});
    await db.delete(userMemberships).where(inArray(userMemberships.org, [orgA, orgB])).catch(() => {});
    if (keys.length) await db.delete(appSettings).where(inArray(appSettings.key, keys)).catch(() => {});
    // Geçici bildirim kanalı: testin dokunduğu global ayarı eski hâline döndür.
    if (channelsTouched) {
      if (prevChannels !== null) await setSetting("notifyChannels", prevChannels).catch(() => {});
      else await db.delete(appSettings).where(eq(appSettings.key, "notifyChannels")).catch(() => {});
    }
    if (created.length) await db.delete(users).where(inArray(users.id, created)).catch(() => {});
    await pool.end().catch(() => {});
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
