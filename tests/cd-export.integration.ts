/**
 * Hasta CD'si (w-export) — **GERÇEK** PostgreSQL + depolama + rotalar.
 *
 *   DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:55432/app_db \
 *   CD_EXPORT_INTEGRATION=1 npx tsx tests/cd-export.integration.ts
 *
 * Doğrulananlar: yetki (401/403), kurum izolasyonu (404), DICOMDIR'ın yapısal
 * doğrulaması, ZIP içeriği (DICOMDIR + INDEX.HTML + README.TXT + DICOM dosyaları),
 * onaylı raporun pakete girmesi ve `rapor=0` ile çıkmaması, bozuk/DICOM olmayan
 * dosyanın **sessizce atlanmaması** (README + `x-cd-excluded`), dosyasız çalışma
 * için 409 ve denetim kaydı.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { eq, inArray } from "drizzle-orm";
import { NextRequest } from "next/server";
import { unzipSync } from "fflate";

async function main() {
  if (process.env.CD_EXPORT_INTEGRATION !== "1" || !process.env.DATABASE_URL) {
    console.log("ATLANDI CD dışa aktarma entegrasyonu: CD_EXPORT_INTEGRATION=1 ve DATABASE_URL gerekli");
    return;
  }
  process.env.AUTH_MODE = "hesap";
  process.env.TENANT_ISOLATION = "org";
  process.env.SESSION_SECRET ??= "ci-only-signing-secret-not-for-production";

  const { db, pool } = await import("../src/db");
  const { users, userMemberships, userSessions, studies, reports, storedFiles, auditLogs } = await import("../src/db/schema");
  const { issueSessionCookie, SESSION_COOKIE } = await import("../src/lib/server/session");
  const { createSession } = await import("../src/lib/server/sessionStore");
  const { setActiveOrg } = await import("../src/lib/server/membershipRepo");
  const { encryptBuffer } = await import("../src/lib/server/crypto");
  const { fileStorage } = await import("../src/lib/server/storage");
  const { GET: CD_GET } = await import("../src/app/api/studies/cd/route");
  const { inspectDicomDir } = await import("../src/lib/dicomCd");
  const { el, str, uidEl, concat } = await import("../src/lib/dicomWrite");
  const { EXPLICIT_VR_LE } = await import("../src/lib/dicomHeader");

  const tag = randomUUID().slice(0, 8);
  const orgA = `cd-a-${tag}`; // kurum kodu uygulamada hep küçük harflidir
  const orgB = `cd-b-${tag}`;
  const userIds: number[] = [];
  const studyIds: number[] = [];
  const storageKeys: string[] = [];

  const ul = (n: number) => { const b = new Uint8Array(4); new DataView(b.buffer).setUint32(0, n, true); return b; };

  /** Gerçek part-10 DICOM (Explicit VR LE). */
  const dicom = (i: number, opts: { patientId?: string; sopUid?: string; studyUid?: string; series?: number } = {}) => {
    const preamble = new Uint8Array(132);
    preamble[128] = 0x44; preamble[129] = 0x49; preamble[130] = 0x43; preamble[131] = 0x4d;
    const sop = opts.sopUid ?? `2.25.${20_000 + i}`;
    const metaBody = concat([
      el(0x0002, 0x0001, "OB", new Uint8Array([0, 1])),
      uidEl(0x0002, 0x0002, "1.2.840.10008.5.1.4.1.1.2"),
      uidEl(0x0002, 0x0003, sop),
      uidEl(0x0002, 0x0010, EXPLICIT_VR_LE),
    ]);
    const meta = concat([el(0x0002, 0x0000, "UL", ul(metaBody.length)), metaBody]);
    const dataset = concat([
      str(0x0008, 0x0016, "UI", "1.2.840.10008.5.1.4.1.1.2"),
      str(0x0008, 0x0018, "UI", sop),
      str(0x0008, 0x0020, "DA", "20260110"),
      str(0x0008, 0x0060, "CS", "CT"),
      str(0x0010, 0x0010, "PN", "DEMIR^AYSE"),
      str(0x0010, 0x0020, "LO", opts.patientId ?? "CD-H-1"),
      str(0x0020, 0x000d, "UI", opts.studyUid ?? `${tag}.cd.1`),
      str(0x0020, 0x000e, "UI", `2.25.${40_000 + (opts.series ?? i)}`),
      str(0x0020, 0x0013, "IS", String(i + 1)),
      el(0x7fe0, 0x0010, "OW", new Uint8Array(32)),
    ]);
    return concat([preamble, meta, dataset]);
  };

  const mkUser = async (role: "yonetici" | "radyolog" | "teknisyen") => {
    const [u] = await db.insert(users).values({
      username: `cd-${role}-${tag}`, passwordHash: "-", fullName: `Test ${role}`, role,
    }).returning({ id: users.id });
    userIds.push(u!.id);
    return u!.id;
  };
  const mkSession = async (uid: number, org: string, role: "yonetici" | "radyolog" | "teknisyen") => {
    const s = await createSession({ userId: uid, ttlMs: 3_600_000 });
    assert.ok(s, "oturum kaydı oluşmalı");
    await db.insert(userMemberships).values({ userId: uid, org, role }).onConflictDoNothing();
    assert.equal(await setActiveOrg(s!.id, org), true, "etkin kurum yazılır");
    return `${SESSION_COOKIE}=${issueSessionCookie(uid, s!.id)}`;
  };
  const mkStudy = async (org: string, uid: string) => {
    const [s] = await db.insert(studies).values({
      studyUid: uid, modality: "CT", bodyPart: "CHEST", seriesDescription: "cd-test", org,
    }).returning({ id: studies.id });
    studyIds.push(s!.id);
    return s!.id;
  };
  const putFile = async (studyId: number, name: string, bytes: Uint8Array) => {
    const key = `dicom-test/${tag}/${studyId}/${randomUUID()}.bin`;
    await fileStorage().put(key, encryptBuffer(Buffer.from(bytes)));
    storageKeys.push(key);
    await db.insert(storedFiles).values({ studyId, name, size: bytes.length, path: key, sha256: randomUUID().replace(/-/g, "") });
  };
  const req = (cookie: string, query: string) =>
    new NextRequest(`http://localhost/api/studies/cd${query}`, { headers: cookie ? { cookie } : {} });

  try {
    const adminId = await mkUser("yonetici");
    const docId = await mkUser("radyolog");
    const techId = await mkUser("teknisyen");
    const admin = await mkSession(adminId, orgA, "yonetici");
    const doc = await mkSession(docId, orgA, "radyolog");
    const tech = await mkSession(techId, orgA, "teknisyen");
    const other = await mkSession(docId, orgB, "radyolog");

    const studyUid = `${tag}.cd.1`;
    const studyId = await mkStudy(orgA, studyUid);
    await putFile(studyId, "im1.dcm", dicom(0));
    await putFile(studyId, "im2.dcm", dicom(1));
    await putFile(studyId, "im3.dcm", dicom(2, { series: 0 }));
    // Başka çalışmanın dosyası: bu CD'ye **girmemeli** (kurum içi olsa bile).
    await putFile(studyId, "baska-calisma.dcm", dicom(3, { studyUid: `${tag}.cd.other` }));
    await putFile(studyId, "notlar.txt", new TextEncoder().encode("bu DICOM değil"));

    // Onaylı rapor (RAPOR.TXT için)
    await db.insert(reports).values({
      studyId, status: "onaylandi", approvedBy: "Dr. Test", approvedAt: new Date(),
      findingsText: "BULGU: test bulgusu", impression: "SONUC: test", recommendation: "ONERI: kontrol",
    });

    // ── 1) Yetki ──────────────────────────────────────────────────────────
    assert.equal((await CD_GET(req("", `?studyUid=${encodeURIComponent(studyUid)}`))).status, 401, "oturumsuz 401");
    assert.equal((await CD_GET(req(tech, `?studyUid=${encodeURIComponent(studyUid)}`))).status, 403, "teknisyen 403");

    // ── 2) Kurum izolasyonu ───────────────────────────────────────────────
    assert.equal((await CD_GET(req(other, `?studyUid=${encodeURIComponent(studyUid)}`))).status, 404, "başka kurum 404");
    assert.equal((await CD_GET(req(doc, ""))).status, 400, "studyUid yok 400");

    // ── 3) CD paketi ──────────────────────────────────────────────────────
    const res = await CD_GET(req(doc, `?studyUid=${encodeURIComponent(studyUid)}`));
    assert.equal(res.status, 200, "radyolog CD indirir");
    assert.equal(res.headers.get("content-type"), "application/zip", "ZIP içerik tipi");
    assert.match(String(res.headers.get("content-disposition")), /attachment; filename="hasta-cd-/, "indirme adı");
    assert.equal(res.headers.get("cache-control"), "no-store", "önbelleklenmez");
    assert.equal(res.headers.get("x-cd-files"), "3", "3 DICOM dosyası paketlendi");
    assert.equal(res.headers.get("x-cd-excluded"), "2", "DICOM olmayan + başka çalışma dışlandı");
    assert.equal(res.headers.get("x-cd-report"), "1", "onaylı rapor pakete girdi");

    const zip = unzipSync(new Uint8Array(await res.arrayBuffer()));
    const names = Object.keys(zip).sort();
    assert.ok(names.includes("DICOMDIR"), "DICOMDIR var");
    assert.ok(names.includes("INDEX.HTML"), "INDEX.HTML var");
    assert.ok(names.includes("README.TXT"), "README.TXT var");
    assert.ok(names.includes("RAPOR.TXT"), "RAPOR.TXT var");
    const dcmEntries = names.filter((n) => /^DICOM\/ST\d{6}\/SE\d{6}\/IM\d{6}$/.test(n));
    assert.equal(dcmEntries.length, 3, "DICOM ağacında 3 dosya (uzantısız, CD kuralı)");

    const insp = inspectDicomDir(zip.DICOMDIR!);
    assert.equal(insp.problems.length, 0, `DICOMDIR yapısal olarak tutarlı (${insp.problems.join("; ")})`);
    assert.equal(insp.sopClassUid, "1.2.840.10008.1.3.10", "DICOMDIR SOP sınıfı");
    const imageIds = insp.records.filter((r) => r.type === "IMAGE").map((r) => r.fileId);
    assert.deepEqual(imageIds.sort(), dcmEntries.sort(), "DICOMDIR Referenced File ID'leri ZIP ile aynı");

    const indexHtml = new TextDecoder().decode(zip["INDEX.HTML"]);
    assert.match(indexHtml, /DEMIR\^AYSE|DEMIR/, "INDEX hasta bilgisini taşır");
    assert.match(indexHtml, /DICOMDIR/, "INDEX kullanım yönergesi");
    const readme = new TextDecoder().decode(zip["README.TXT"]);
    assert.match(readme, /notlar\.txt/, "README dışlanan dosyayı adıyla yazar");
    assert.match(readme, /StudyInstanceUID uyuşmuyor/, "README çalışma uyuşmazlığı nedenini yazar");
    assert.match(readme, /TEST EDİLMEDİ/, "README görüntüleyici uyumluluk sınırını yazar");
    const report = new TextDecoder().decode(zip["RAPOR.TXT"]);
    assert.match(report, /BULGU: test bulgusu/, "rapor bulgusu pakette");
    assert.match(report, /Dr\. Test/, "onaylayan adı pakette");

    // ── 4) Denetim kaydı (yalnız sayaçlar) ─────────────────────────────────
    const auditRows = await db.select().from(auditLogs)
      .where(eq(auditLogs.action, "study.cd_export"));
    const mine = auditRows.filter((r) => r.entityId === studyUid);
    assert.equal(mine.length, 1, "CD dışa aktarma denetime yazıldı");
    const rawDetails = mine[0]!.details;
    const parsed = (typeof rawDetails === "string" ? JSON.parse(rawDetails) : rawDetails) as { files?: number; excluded?: number };
    assert.equal(parsed.files, 3, "denetim dosya sayısını taşır");
    assert.equal(parsed.excluded, 2, "denetim dışlanan sayısını taşır");
    assert.ok(!String(rawDetails).includes("DEMIR"), "denetim hasta adı taşımaz");

    // ── 5) rapor=0 → rapor paketlenmez ────────────────────────────────────
    const noReport = await CD_GET(req(admin, `?studyUid=${encodeURIComponent(studyUid)}&rapor=0`));
    assert.equal(noReport.status, 200, "rapor=0 ile de 200");
    assert.equal(noReport.headers.get("x-cd-report"), "0", "rapor paketlenmedi");
    const zip2 = unzipSync(new Uint8Array(await noReport.arrayBuffer()));
    assert.ok(!Object.keys(zip2).includes("RAPOR.TXT"), "RAPOR.TXT yok");

    // ── 6) Dosyasız çalışma → 409 ─────────────────────────────────────────
    const emptyUid = `${tag}.cd.empty`;
    await mkStudy(orgA, emptyUid);
    const empty = await CD_GET(req(doc, `?studyUid=${encodeURIComponent(emptyUid)}`));
    assert.equal(empty.status, 409, "dosyasız çalışma 409");
    assert.match(String((await empty.json() as { error?: string }).error), /DICOM dosyası yok/, "neden açık");

    // ── 7) Yalnız bozuk dosya → 422 (sahte CD üretilmez) ───────────────────
    const badUid = `${tag}.cd.bad`;
    const badId = await mkStudy(orgA, badUid);
    await putFile(badId, "bozuk.dcm", new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]));
    const bad = await CD_GET(req(doc, `?studyUid=${encodeURIComponent(badUid)}`));
    assert.equal(bad.status, 422, "geçerli DICOM yoksa 422");
    const badBody = (await bad.json()) as { excluded?: { name: string; reasons: string[] }[] };
    assert.ok(badBody.excluded?.some((e) => e.name === "bozuk.dcm"), "dışlanan dosya nedenle raporlanır");

    console.log("PASS hasta CD'si: DICOMDIR yapısı, ZIP içeriği, rapor seçimi, yetki/kurum, dışlama raporu, denetim");
  } finally {
    if (studyIds.length) {
      // Denetim kaydı SİLİNMEZ (hash zinciri bozulur); test satırları görünür kalır.
      await db.delete(storedFiles).where(inArray(storedFiles.studyId, studyIds));
    }
    for (const s of studyIds) await db.delete(reports).where(eq(reports.studyId, s));
    for (const k of storageKeys) await fileStorage().delete(k).catch(() => undefined);
    for (const id of studyIds) await db.delete(studies).where(eq(studies.id, id));
    for (const id of userIds) await db.delete(userSessions).where(eq(userSessions.userId, id));
    for (const id of userIds) await db.delete(userMemberships).where(eq(userMemberships.userId, id));
    for (const id of userIds) await db.delete(users).where(eq(users.id, id));
    await pool.end();
  }
}

main().then(() => process.exit(0)).catch((e) => {
  console.error(e);
  process.exit(1);
});
