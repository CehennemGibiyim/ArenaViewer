/**
 * Kurum sınırı uçlarda — gerçek PostgreSQL, iki kurum, gerçek rota işleyicileri.
 *
 * Bir kurumun hekimi/yöneticisi, kimliğini bildiği başka kurum kaydını okuyamaz,
 * değiştiremez ve sayamaz; kendi kurumunda ise her şey çalışır. RLS kapalıyken
 * (`TENANT_ISOLATION=org`) koruma yalnız uçlardadır; RLS açıkken ise kapsamı
 * bildirmeyen uç boş yanıt verirdi. Bu yüzden iki yapılandırmada da koşar:
 *
 *   DATABASE_URL=… npm run test:tenant-routes-integration
 *   RLS_ROLE=1 DATABASE_URL=<sahip olmayan rol> …   (FORCE RLS kurulu veritabanında)
 */
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import dicomParser from "dicom-parser";

if (!process.env.DATABASE_URL) {
  console.error("DATABASE_URL gerekli.");
  process.exit(2);
}
const dataDir = mkdtempSync(path.join(tmpdir(), "tenant-routes-"));
const tag = randomBytes(4).toString("hex");
const A = `rota-a-${tag}`;
const B = `rota-b-${tag}`;
process.chdir(dataDir); // `.data` çalışma dizinine göredir; geliştiricinin deposuna yazılmaz
process.env.DATA_ENCRYPTION_KEYS ??= randomBytes(32).toString("base64");
process.env.SESSION_SECRET = "tenant-routes";
process.env.AUTH_MODE = "hesap";
process.env.REQUIRE_TOTP_FOR_ROLES = "";
process.env.CRON_SECRET = "cron";
process.env.HIS_API_KEY = "his";
process.env.TENANT_ISOLATION = "org";
process.env.TENANT_FALLBACK = "hicbiri";
process.env.INGEST_ORG = A;

type Json = Record<string, unknown> | null;

async function main() {
  const { db, pool } = await import("../src/db/index");
  const t = await import("../src/db/schema");
  const { and, eq, inArray, sql } = await import("drizzle-orm");
  const { NextRequest } = await import("next/server");
  const { encryptText } = await import("../src/lib/server/crypto");
  const { withTenantScope } = await import("../src/lib/server/tenantContext");
  const { systemTenantScope } = await import("../src/lib/tenant");
  const { issueSessionCookie, SESSION_COOKIE } = await import("../src/lib/server/session");
  const { storeStudyFileBytes } = await import("../src/lib/server/studyFileRepo");
  const { fileStorage } = await import("../src/lib/server/storage");
  const { openShare, createShare } = await import("../src/lib/server/shareRepo");
  const { ingestBatchBytes } = await import("../src/lib/server/batchIngest");
  const { sweepPeerAssignments } = await import("../src/lib/server/peerAssignRepo");
  const { setSetting, getSetting } = await import("../src/lib/server/settings");
  const all = <T,>(fn: () => Promise<T>) => withTenantScope(systemTenantScope(), fn);

  // ── Kullanıcılar ve oturumlar ──
  const users: Record<string, { id: number; username: string; cookie: string }> = {};
  for (const [key, org, role] of [["radA", A, "radyolog"], ["rad2A", A, "radyolog"], ["yonA", A, "yonetici"], ["radB", B, "radyolog"], ["yonB", B, "yonetici"]] as const) {
    const username = `${key.toLowerCase()}-${tag}`;
    const id = (await db.insert(t.users).values({ username, passwordHash: "-", fullName: key, role }).returning({ id: t.users.id }))[0]!.id;
    await db.insert(t.userMemberships).values({ userId: id, org, role });
    const sid = randomBytes(24).toString("base64url");
    await db.insert(t.userSessions).values({ idHash: createHash("sha256").update(sid).digest("hex"), userId: id, expiresAt: new Date(Date.now() + 3_600_000), activeOrg: org });
    users[key] = { id, username, cookie: `${SESSION_COOKIE}=${issueSessionCookie(id, sid)}` };
  }
  const { radA, rad2A, yonA, radB, yonB } = users as Record<"radA" | "rad2A" | "yonA" | "radB" | "yonB", (typeof users)[string]>;

  type Handler = (req: InstanceType<typeof NextRequest>, ctx: { params: Promise<never> }) => Promise<Response>;
  const call = async (handler: unknown, who: { cookie: string } | null, opts: { path?: string; method?: string; body?: unknown; params?: Record<string, string>; headers?: Record<string, string> } = {}) => {
    const res = await (handler as Handler)(new NextRequest(`http://localhost${opts.path ?? "/x"}`, {
      method: opts.method ?? (opts.body === undefined ? "GET" : "POST"),
      headers: { ...(who ? { cookie: who.cookie } : {}), "content-type": "application/json", ...opts.headers },
      ...(opts.body === undefined ? {} : { body: JSON.stringify(opts.body) }),
    }), { params: Promise.resolve((opts.params ?? {}) as never) });
    return { status: res.status, body: (await res.json().catch(() => null)) as Json };
  };

  // ── Kayıtlar: aynı UID iki kurumda, ayrı hasta ──
  const uid = `1.2.826.0.1.78.${parseInt(tag, 16)}.1`;
  const seed = (org: string, author: number, name: string) => all(async () => {
    const s = (await db.insert(t.studies).values({
      studyUid: uid, org, modality: "CT", bodyPart: "CHEST", seriesDescription: org, patientName: encryptText(name), patientId: encryptText(`NO-${org}`),
    }).returning({ id: t.studies.id }))[0]!.id;
    const rep = async (status: string) => (await db.insert(t.reports).values({
      studyId: s, status, mode: "test", impression: `${org} ${status}`, findingsText: "", technique: "", recommendation: "",
      findingsJson: [], findingsApproval: {}, triageLevel: "rutin", triageScore: 0, aiModel: "", engine: "", modelCard: "", createdBy: author,
      ...(status === "onaylandi" ? { approvedAt: new Date(), approvedBy: org } : {}),
      keyImageDataUrl: encryptText(JSON.stringify([{ slice: 1, dataUrl: "data:image/jpeg;base64,QUJD" }])),
    }).returning({ id: t.reports.id }))[0]!.id;
    const signed = await rep("onaylandi");
    const draft = await rep("taslak");
    await storeStudyFileBytes({ studyId: s, name: `${org}.dcm`, bytes: new Uint8Array([1, 2, 3, org === A ? 65 : 66]) });
    const file = (await db.select().from(t.storedFiles).where(eq(t.storedFiles.studyId, s)))[0]!;
    await db.insert(t.notifications).values({ kind: "followup", severity: "orta", studyUid: `${uid}.${org === A ? 1 : 2}`, message: `takip ${org}`, modality: "MR", bodyRegion: "DİZ", status: "acik" });
    return { study: s, signed, draft, file };
  });
  const a = await seed(A, radA.id, "HASTA^A");
  const b = await seed(B, radB.id, "HASTA^B");
  // Takip bildirimlerinin bağlı olduğu, kuruma özel UID'li çalışmalar.
  await all(() => db.insert(t.studies).values([A, B].map((org, i) => ({ studyUid: `${uid}.${i + 1}`, org, modality: "MR", bodyPart: "", seriesDescription: "", patientId: encryptText(`NO-${org}`) }))));
  const report = (id: number) => all(async () => (await db.select().from(t.reports).where(eq(t.reports.id, id)))[0]!);
  const oldPacs = await getSetting("pacs", "");

  // ── Sahte PACS: gönderilen nesneleri saklar ──
  const stowed: Buffer[] = [];
  const series = `${uid}.9`;
  const sop = `${uid}.9.1`;
  const pacs = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c)).on("end", () => {
      res.setHeader("content-type", "application/dicom+json");
      if (req.method === "POST") {
        // Çok parçalı gövdeden tek DICOM nesnesi; yanıt kabul edilen SOP UID'sini bildirir.
        const body = Buffer.concat(chunks);
        const obj = body.subarray(body.indexOf("\r\n\r\n") + 4, body.lastIndexOf("\r\n--"));
        stowed.push(obj);
        const uidOf = dicomParser.parseDicom(new Uint8Array(obj)).string("x00080018");
        res.end(JSON.stringify({ "00081199": { vr: "SQ", Value: [{ "00081155": { vr: "UI", Value: [uidOf] } }] } }));
        return;
      }
      res.end(JSON.stringify([{ "0020000E": { vr: "UI", Value: [series] }, "00080018": { vr: "UI", Value: [sop] }, "00080016": { vr: "UI", Value: ["1.2.840.10008.5.1.4.1.1.2"] } }]));
    });
  });
  await new Promise<void>((r) => pacs.listen(0, "127.0.0.1", r));

  try {
    const rls = (await db.execute(sql`select c.relforcerowsecurity as f, (select rolsuper or rolbypassrls from pg_roles where rolname = current_user) as bypass
      from pg_class c where c.oid = 'public.studies'::regclass`)).rows[0] as { f: boolean; bypass: boolean };
    if (process.env.RLS_ROLE === "1") assert.ok(rls.f && !rls.bypass, "RLS_ROLE=1: FORCE RLS ve onu atlamayan rol beklenir");

    // ── 1) Dosya ve çalışma ──
    const file = await import("../src/app/api/storage/file/[id]/route");
    const feed = await import("../src/app/api/ingest/feed/route");
    const study = await import("../src/app/api/studies/[id]/route");
    const idOf = (id: number) => ({ params: { id: String(id) } });
    assert.equal((await call(file.GET, radA, idOf(b.file.id))).status, 404, "başka kurumun dosyası inmez");
    assert.equal((await call(file.GET, radA, idOf(a.file.id))).status, 200, "kendi dosyası iner");
    const fed = await call(feed.GET, radA, { path: `/api/ingest/feed?studyUid=${uid}` });
    assert.deepEqual((fed.body?.files as { name: string }[]).map((f) => f.name), [`${A}.dcm`], "canlı akış kendi kurumunun dosyasını verir");
    assert.equal((await call(study.PATCH, radA, { ...idOf(b.study), method: "PATCH", body: { workStatus: "okunuyor" } })).status, 404);
    assert.equal((await call(study.DELETE, yonA, { ...idOf(b.study), method: "DELETE" })).status, 404, "başka kurumun yöneticisi silemez");
    assert.equal((await call(study.PATCH, radA, { ...idOf(2_000_000_000), method: "PATCH", body: { workStatus: "okunuyor" } })).status, 404, "olmayan çalışma başarı dönmez");
    assert.equal((await call(study.PATCH, radA, { ...idOf(a.study), method: "PATCH", body: { workStatus: "okunuyor" } })).status, 200);
    const files = await import("../src/app/api/storage/study/[id]/route");
    const upload = await import("../src/app/api/storage/upload/route");
    const studiesRoute = await import("../src/app/api/studies/route");
    const labels = await import("../src/app/api/studies/[id]/labels/route");
    assert.equal(((await call(files.GET, radA, idOf(a.study))).body?.files as unknown[]).length, 1, "çalışmanın dosyaları listelenir");
    assert.equal((await call(files.GET, radA, idOf(b.study))).status, 404);
    const up = (studyId: number) => call(upload.POST, radA, { path: `/api/storage/upload?studyId=${studyId}&name=yeni.dcm`, body: "içerik" });
    assert.deepEqual([(await up(a.study)).status, (await up(b.study)).status], [200, 404], "dosya yalnız kendi çalışmasına yüklenir");
    const mark = (studyId: number) => call(labels.POST, radA, { ...idOf(studyId), body: { labelId: "acil" } });
    assert.deepEqual([(await mark(a.study)).status, (await mark(b.study)).status], [200, 404]);
    assert.equal(((await call(labels.GET, radA, idOf(a.study))).body?.labels as unknown[]).length, 1, "etiket geri okunur");
    // Aynı UID iki kurumda meşrudur: kayıt kendi satırını günceller, diğerininkine dokunmaz.
    const again = await call(studiesRoute.POST, radB, { body: { studyUid: `${uid}.1`, modality: "MR", patientName: "B^HASTA" } }); // bölge/seri açıklaması isteğe bağlı
    assert.equal(again.status, 200, JSON.stringify(again.body));
    assert.equal(await all(async () => (await db.select().from(t.studies).where(eq(t.studies.studyUid, `${uid}.1`))).length), 2);
    await all(() => db.delete(t.studies).where(and(eq(t.studies.studyUid, `${uid}.1`), eq(t.studies.org, B))));
    const batch = await ingestBatchBytes({ studyUid: uid, name: "kuyruk.dcm", bytes: new Uint8Array([9]) });
    assert.ok(batch.ok && batch.studyId === a.study, "kuyruk işçisi INGEST_ORG çalışmasına yazar");
    console.log("PASS dosya, canlı akış, çalışma durumu ve silme kurum sınırında kalır");

    // ── 2) Rapor kaydı ──
    const reportsRoute = await import("../src/app/api/reports/route");
    const saveBody = (reportId: number | undefined, studyUid = uid) => ({
      reportId, study: { studyUid, modality: "CT", bodyPart: "CHEST", seriesDescription: "x", sliceCount: 1 },
      report: { mode: "test", clinicalInfo: "", technique: "", findingsText: "EZİLDİ", impression: "EZİLDİ", recommendation: "", findingsJson: [], findingsApproval: {},
        triageLevel: "rutin", triageScore: 0, aiModel: "", engine: "", modelCard: "", keyImageDataUrl: "" },
    });
    assert.equal((await call(reportsRoute.POST, radA, { body: saveBody(b.draft) })).status, 404, "başka kurumun taslağı üzerine yazılmaz");
    assert.equal((await call(reportsRoute.POST, rad2A, { body: saveBody(a.draft) })).status, 404, "yazarı olmayan hekim taslağı ezemez");
    assert.equal((await call(reportsRoute.POST, radA, { body: saveBody(a.draft, `${uid}.1`) })).status, 409, "rapor başka çalışmaya taşınmaz");
    assert.deepEqual([(await report(b.draft)).impression, (await report(a.draft)).impression, (await report(a.draft)).studyId], [`${B} taslak`, `${A} taslak`, a.study]);
    assert.equal((await call(reportsRoute.POST, radA, { body: saveBody(a.draft) })).status, 200, "yazar kendi taslağını kaydeder");
    assert.equal((await report(a.draft)).impression, "EZİLDİ");
    // Çözülemeyen alan: boş/yer tutucu değer asıl kaydın üzerine yazılmaz.
    const unreadable = await call(reportsRoute.POST, radA, { body: { ...saveBody(a.draft), report: { ...saveBody(a.draft).report, clinicalInfo: "[çözülemedi]" } } });
    assert.equal(unreadable.status, 409, JSON.stringify(unreadable.body));
    const stateRoute = await import("../src/app/api/state/route");
    const kept = { studyUid: `${uid}.1`, seriesKey: "s1", annotations: [], keyImages: [{ slice: 3 }] };
    const readState = () => call(stateRoute.GET, radA, { path: `/api/state?studyUid=${uid}.1&seriesKey=s1` });
    assert.equal((await call(stateRoute.PUT, radA, { method: "PUT", body: kept })).status, 200);
    assert.deepEqual((await readState()).body?.keyImages, kept.keyImages);
    await all(() => db.update(t.studyState).set({ keyImages: "enc:v2:deadbeef:AAAA" }).where(eq(t.studyState.studyUid, `${uid}.1`)));
    assert.equal((await readState()).status, 503, "çözülemeyen anahtar kesit boş liste gibi dönmez");
    assert.equal((await call(stateRoute.GET, radB, { path: `/api/state?studyUid=${uid}.1&seriesKey=s1` })).status, 404, "başka kurumun ek açıklaması okunmaz");

    // İmza kaydı raporu görenin işidir; "imzalı" izi başka kurumdan düşürülemez.
    const signature = await import("../src/app/api/reports/[id]/signature/route");
    const sign = (who: typeof radA, id: number) => call(signature.POST, who, { ...idOf(id), body: {} });
    await all(() => db.update(t.reports).set({ contentHash: "abc" }).where(inArray(t.reports.id, [a.signed, b.signed])));
    assert.equal((await sign(yonA, b.signed)).status, 404, "başka kurumun yöneticisi imza kaydı açamaz");
    assert.equal((await sign(radA, a.signed)).status, 200, "raporun hekimi imzalar");
    console.log("PASS rapor: yalnız yazarı/atananı, yalnız kendi çalışmasında kaydeder");

    // ── 3) İkinci okuma ──
    const reviews = await import("../src/app/api/reports/[id]/peer-reviews/route");
    const assign = await import("../src/app/api/reports/[id]/peer-assign/route");
    const assignments = await import("../src/app/api/reports/peer-assignments/route");
    const closeOne = await import("../src/app/api/reports/peer-assignments/[id]/route");
    const review = { result: "uyumlu", discrepancyType: "", note: "" };
    assert.equal((await call(reviews.GET, radA, idOf(b.signed))).status, 404);
    assert.equal((await call(reviews.POST, radA, { ...idOf(b.signed), body: review })).status, 404);
    assert.equal((await call(assign.GET, radA, idOf(b.signed))).status, 404);
    assert.equal((await call(assign.POST, radA, { ...idOf(b.signed), body: { assignedTo: rad2A.id } })).status, 404);
    assert.equal((await call(assign.POST, yonA, { ...idOf(a.signed), body: { assignedTo: radB.id } })).status, 400, "başka kurumun hekimine atanamaz");
    const made = await call(assign.POST, yonA, { ...idOf(a.signed), body: { assignedTo: rad2A.id } });
    assert.equal(made.status, 201, JSON.stringify(made.body));
    assert.equal(made.body?.notified, true, "atama bildirimi yazılır (çalışma kapsamda bulunur)");
    assert.equal((await call(assign.POST, radB, { ...idOf(b.signed), body: { assignedTo: yonB.id } })).status, 201);
    const listA = (await call(assignments.GET, yonA, { path: "/api/reports/peer-assignments?scope=all&radiologists=1" })).body as { assignments: { id: number; reportId: number }[]; radiologists: { id: number }[] };
    assert.deepEqual(listA.assignments.map((x) => x.reportId), [a.signed], "atama listesi kendi kurumunun");
    assert.deepEqual(listA.radiologists.map((x) => x.id).sort(), [radA.id, rad2A.id, yonA.id].sort(), "aday hekimler kurumun üyeleri");
    const listB = (await call(assignments.GET, yonB, { path: "/api/reports/peer-assignments?scope=all" })).body as typeof listA;
    assert.equal((await call(closeOne.PATCH, yonA, { ...idOf(listB.assignments[0]!.id), method: "PATCH", body: { status: "iptal" } })).status, 409, "başka kurumun ataması kapatılamaz");

    // Tarama: önizleme yazmaz; elle çalıştıran yalnız kendi kurumunu tarar.
    await all(() => db.update(t.peerAssignments).set({ createdAt: new Date(Date.now() - 5 * 86_400_000) }).where(inArray(t.peerAssignments.reportId, [a.signed, b.signed])));
    const reminders = () => all(async () => (await db.select().from(t.peerAssignments).where(inArray(t.peerAssignments.reportId, [a.signed, b.signed]))).reduce((n, r) => n + r.reminderCount, 0));
    const mine = (r: { details: { reportId: number }[] }) => r.details.map((d) => d.reportId).filter((x) => x === a.signed || x === b.signed).sort((x, y) => x - y);
    assert.deepEqual(mine(await sweepPeerAssignments({ actor: null, dispatch: false, scope: systemTenantScope() })), [a.signed, b.signed]);
    assert.equal(await reminders(), 0, "önizleme satırları değiştirmez");
    const sweep = await import("../src/app/api/reports/peer-assignments/sweep/route");
    const bySession = await call(sweep.POST, yonA, { path: "/api/reports/peer-assignments/sweep", method: "POST" });
    assert.deepEqual(mine(bySession.body as never), [a.signed], "oturumla çalıştırılan tarama kendi kurumunda");
    const byCron = await call(sweep.POST, null, { path: "/api/reports/peer-assignments/sweep", method: "POST", headers: { authorization: "Bearer cron" } });
    assert.deepEqual(mine(byCron.body as never), [b.signed], "zamanlayıcı kalan kurumları da tarar");
    assert.equal((await call(reviews.POST, rad2A, { ...idOf(a.signed), body: review })).status, 201, "kurum içi ikinci okuma çalışır");
    console.log("PASS ikinci okuma: kayıt, atama, aday listesi ve tarama kurum sınırında");

    // ── 4) İstatistik ──
    const stats = await import("../src/app/api/reports/stats/route");
    const peerStats = await import("../src/app/api/reports/peer-stats/route");
    const total = async (who: typeof radA) => ((await call(stats.GET, who)).body as { stats: { total: number } }).stats.total;
    assert.deepEqual([await total(radA), await total(radB)], [2, 2], "rapor sayıları kurum başına");
    const ps = async (who: typeof radA) => (await call(peerStats.GET, who)).body as { approvedReports: number; stats: { total: number } };
    assert.deepEqual([(await ps(radA)).approvedReports, (await ps(radA)).stats.total, (await ps(radB)).stats.total], [1, 1, 0]);
    console.log("PASS istatistikler başka kurumun raporlarını saymaz");

    // ── 5) Paylaşım ──
    const shares = await import("../src/app/api/shares/route");
    const shareOne = await import("../src/app/api/shares/[token]/route");
    const link = await createShare({ kind: "report", reportId: a.signed, createdBy: radA.id, createdByName: "radA", ttlHours: 24 });
    const image = await createShare({ kind: "image", createdBy: radA.id, createdByName: "radA", ttlHours: 24 });
    const tokens = async (who: typeof radA) => ((await call(shares.GET, who)).body as { shares: { token: string }[] }).shares.map((s) => s.token).filter((x) => x === link.token || x === image.token).length;
    assert.deepEqual([await tokens(radA), await tokens(yonA), await tokens(rad2A), await tokens(yonB)], [2, 2, 0, 0], "bağlantıyı oluşturan ve kurumunun yöneticisi görür");
    const opened = await openShare(link.token);
    assert.ok(opened.ok, "alıcı raporu oturumsuz açar");
    assert.deepEqual([opened.payload.patient.name, opened.payload.keyImages.length], ["HASTA^A", 1], "rapor ve anahtar kesitler görünür");
    const close = (who: typeof radA, token: string) => call(shareOne.DELETE, who, { method: "DELETE", params: { token } });
    assert.equal((await close(rad2A, link.token)).status, 403, "başkasının bağlantısını hekim kapatamaz");
    assert.equal((await close(yonB, link.token)).status, 404, "başka kurumun yöneticisi kapatamaz");
    assert.ok((await openShare(link.token)).ok, "reddedilen istek bağlantıyı kapatmaz");
    assert.equal((await close(yonA, link.token)).status, 200);
    assert.equal((await openShare(link.token)).ok, false, "yönetici kapattıysa bağlantı gerçekten kapalıdır");
    console.log("PASS paylaşım: liste, açılış ve kapatma yetkisi");

    // ── 6) Takip görevi ──
    const notif = await import("../src/app/api/notifications/route");
    const results = await import("../src/app/api/his/results/route");
    const followups = () => all(async () => Object.fromEntries((await db.select().from(t.notifications).where(and(eq(t.notifications.kind, "followup"), inArray(t.notifications.studyUid, [`${uid}.1`, `${uid}.2`]))))
      .map((n) => [n.studyUid === `${uid}.1` ? "A" : "B", n.status])));
    const taskIds = await all(async () => Object.fromEntries((await db.select().from(t.notifications).where(inArray(t.notifications.studyUid, [`${uid}.1`, `${uid}.2`]))).filter((n) => n.kind === "followup").map((n) => [n.studyUid, n.id])));
    const his = async (r: Record<string, string>) => {
      const queued = await call(results.POST, null, { headers: { "x-api-key": "his" }, body: { source: "hl7", results: [{ accessionNumber: `ACC-${tag}`, text: "sonuç", modality: "MR", bodyPart: "DİZ", ...r }] } });
      const applied = await call(results.POST, null, { headers: { "x-api-key": "his" }, body: { apply: true, batchId: queued.body?.batchId } });
      assert.equal(applied.status, 200, JSON.stringify(applied.body));
      return applied.body?.matched;
    };
    assert.equal(await his({ patientId: `NO-${B}`, studyUid: `${uid}.2` }), 0, "INGEST_ORG dışındaki kurumun görevi kapanmaz");
    assert.equal(await his({ patientId: "BASKA-HASTA" }), 0, "başka hastanın sonucu tek açık görevi bile kapatmaz");
    assert.equal(await his({ patientId: "BASKA-HASTA", accessionNumber: String(a.signed) }), 0);
    assert.deepEqual(await followups(), { A: "acik", B: "acik" });
    assert.equal(await his({ patientId: `NO-${A}` }), 1, "aynı hastanın sonucu görevi kapatır");
    assert.deepEqual(await followups(), { A: "tamamlandi", B: "acik" });
    // Zil: otomatik eşleşme id istemez ve yalnız önerir; kaydı hekim onaylar.
    const patch = (who: typeof radA, body: unknown) => call(notif.PATCH, who, { method: "PATCH", body });
    assert.equal((await patch(radA, { action: "outcome", auto: true, studyUid: `${uid}.2`, outcome: "B sonucu" })).status, 409, "başka kurumun görevi önerilmez");
    const offer = await patch(radB, { action: "outcome", auto: true, modality: "MR", outcome: "B sonucu" });
    assert.deepEqual([offer.status, (offer.body?.confirm as { id: number }).id], [200, taskIds[`${uid}.2`]]);
    assert.equal(JSON.stringify(offer.body).includes(`NO-${B}`), false, "hasta numarası yanıta konmaz");
    assert.equal((await followups()).B, "acik", "öneri görevi kapatmaz");
    assert.equal((await patch(radA, { action: "outcome", id: taskIds[`${uid}.2`], outcome: "x" })).status, 404);
    assert.equal((await patch(radB, { action: "outcome", id: taskIds[`${uid}.2`], outcome: "B sonucu" })).status, 200);
    assert.equal((await followups()).B, "tamamlandi");
    console.log("PASS takip görevi yalnız aynı hastanın, kendi kurumundaki sonucuyla kapanır");

    // ── 7) İçe aktarma kuyruğu ──
    const batchRoute = await import("../src/app/api/ingest/batch/route");
    const batchId = `b-${tag}`;
    assert.equal((await call(batchRoute.POST, radA, { body: { batchId, owner: "baskasi", items: [{ name: "1.dcm", size: 1 }] } })).status, 200);
    const seen = async (who: typeof radA) => (await call(batchRoute.GET, who, { path: `/api/ingest/batch?batchId=${batchId}` })).status;
    assert.deepEqual([await seen(radA), await seen(rad2A), await seen(yonA), await seen(yonB)], [200, 404, 200, 404]);
    assert.equal((await call(batchRoute.POST, rad2A, { body: { batchId, items: [{ name: "2.dcm", size: 1 }] } })).status, 404);
    console.log("PASS kuyruk yalnız sahibine ve kurumunun yöneticisine açık");

    // ── 8) PACS'e anahtar kesit: kimlik çözülmüş, doğru kurumun hastası ──
    const stow = await import("../src/app/api/pacs/stow/route");
    const root = `http://127.0.0.1:${(pacs.address() as AddressInfo).port}/dicom-web`;
    await setSetting("pacs", JSON.stringify({ kind: "custom", name: "test", qidoRoot: root, wadoRoot: root }));
    await all(() => db.insert(t.studyState).values([A, B].map((org) => ({ org, studyUid: uid, seriesKey: "s", annotations: "[]", keyImages: encryptText(JSON.stringify([{ slice: 0 }])) }))));
    const ko = await call(stow.POST, radB, { body: { kind: "ko", studyUid: uid, seriesKey: "s", seriesUid: series, sopClassUid: "1.2.840.10008.5.1.4.1.1.2", sopUids: [sop] } });
    assert.equal(ko.status, 200, JSON.stringify(ko.body));
    const sent = stowed.map((x) => x.toString("latin1")).join("");
    assert.ok(sent.includes("HASTA^B") && sent.includes(`NO-${B}`), "KO nesnesi hastanın adını ve numarasını açık taşır");
    assert.ok(!sent.includes("HASTA^A") && !sent.includes("enc:"), "başka kurumun hastası ve şifreli metin gitmez");
    console.log("PASS PACS'e gönderilen anahtar kesit nesnesi doğru hastayı taşır");

    // ── 8b) Model onay talebi kurum satırıdır ──
    const requests = await import("../src/app/api/ai/registry/requests/route");
    await db.insert(t.aiModelRegistry).values({ name: `m-${tag}`, version: "1", modality: "CT", task: `g-${tag}`, stage: "aday", trafficPercent: 0 });
    const asked = await call(requests.POST, yonA, { body: { name: `m-${tag}`, version: "1", toStage: "aktif", toTraffic: 10, reason: "kanarya değerlendirmesi başlasın", qualityRef: "QF-2026-014 Rev C" } });
    assert.equal(asked.status, 201, JSON.stringify(asked.body));
    const pendingOf = async (who: typeof radA) => (await call(requests.GET, who)).body?.pending;
    assert.deepEqual([await pendingOf(yonA), await pendingOf(yonB)], [1, 0], "talep yalnız kendi kurumunda görünür");
    console.log("PASS model onay talebi kurumunda görünür");

    // ── 9) Silme: dosyalar depodan da silinir ──
    const paths = await all(() => db.select({ p: t.storedFiles.path }).from(t.storedFiles).where(eq(t.storedFiles.studyId, a.study)));
    assert.equal(paths.length, 3);
    const del = await call(study.DELETE, yonA, { ...idOf(a.study), method: "DELETE" });
    assert.deepEqual([del.status, del.body?.files, del.body?.filesNotDeleted], [200, 3, 0]);
    for (const { p } of paths) assert.equal(await fileStorage().get(p), null, `${p} depodan silindi`);
    assert.ok(await fileStorage().get(b.file.path), "diğer kurumun dosyası durur");
    console.log("PASS silinen çalışmanın dosyaları depodan kalkar");
    console.log(`PASS kurum sınırı uçları (${process.env.RLS_ROLE === "1" ? "FORCE RLS" : "uygulama katmanı"})`);
  } finally {
    process.chdir(tmpdir());
    pacs.close();
    await setSetting("pacs", oldPacs).catch(() => undefined);
    await all(async () => {
      await db.delete(t.studyState).where(sql`${t.studyState.studyUid} like ${`${uid}%`}`);
      await db.delete(t.notifications).where(sql`${t.notifications.studyUid} like ${`${uid}%`}`);
      await db.delete(t.studies).where(inArray(t.studies.org, [A, B]));
      await db.delete(t.shareLinks).where(inArray(t.shareLinks.createdBy, Object.values(users).map((u) => u.id)));
      await db.delete(t.batchImportQueue).where(eq(t.batchImportQueue.batchId, `b-${tag}`));
      await db.delete(t.hisResults).where(sql`${t.hisResults.accessionNumber} like ${`%-${tag}`}`);
      await db.delete(t.aiModelRegistry).where(eq(t.aiModelRegistry.name, `m-${tag}`));
      await db.delete(t.modelChangeRequests).where(eq(t.modelChangeRequests.org, A));
      await db.delete(t.users).where(inArray(t.users.id, Object.values(users).map((u) => u.id)));
    });
    rmSync(dataDir, { recursive: true, force: true });
    await pool.end();
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
