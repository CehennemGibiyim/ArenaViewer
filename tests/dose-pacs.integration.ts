/**
 * Doz paneli — PACS'tan RDSR bulma, GERÇEK PostgreSQL + gerçek rota + sahte PACS.
 *
 *   DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:55432/app_db \
 *   DOSE_PACS_INTEGRATION=1 npm run test:dose-pacs
 *
 * Neden entegrasyon: saf seçim `tests/dose.test.ts`, QIDO ayrıştırma `tests/pacs.test.ts`
 * içinde sınanıyor; burada uçtan uca kanıtlanan şey şu:
 *   1. uç oturumsuz çağrıda **401** verir (hasta çalışması hakkında bilgi sızmaz),
 *   2. PACS yapılandırılmamışsa **503** (sessizce «doz yok» demez),
 *   3. yapılandırılmış PACS'te yalnız **RDSR** adayı döner; görüntü nesnesi sayılır
 *      ama indirilmez (mock PACS `SOPClassUID` filtresini bilinçli yok sayar),
 *   4. yanıt **hasta kimliği taşımaz** (ad/no yok; yalnız UID'ler ve sayaçlar),
 *   5. dönen SOP Instance WADO-RS ile indirilip tarayıcıdaki ayrıştırıcıyla
 *      (`parseStructuredReport` + `extractDoseReport`) doz raporuna çevrilebilir,
 *   6. denetim kaydına `pacs.dose_sr` yalnız sayaçlarla yazılır.
 */
import assert from "node:assert/strict";
import http from "node:http";
import { spawn, type ChildProcess } from "node:child_process";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { NextRequest } from "next/server";
import { RDSR_SAMPLE, buildRdsrBytes } from "./rdsrFactory";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function waitForReady(child: ChildProcess, ms = 8000): Promise<number> {
  return new Promise<number>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error("mock PACS hazır olmadı")), ms);
    child.stdout?.on("data", (b: Buffer) => {
      const m = /mock-pacs-ready (\d+)/.exec(b.toString());
      if (m) {
        clearTimeout(t);
        resolve(Number(m[1]));
      }
    });
    child.on("exit", () => {
      clearTimeout(t);
      reject(new Error("mock PACS erken kapandı"));
    });
  });
}

async function main() {
  if (process.env.DOSE_PACS_INTEGRATION !== "1" || !process.env.DATABASE_URL) {
    console.log(
      "ATLANDI: doz/PACS entegrasyon testi ayrılmış bir veritabanı ister.\n" +
        "  DATABASE_URL=postgresql://… DOSE_PACS_INTEGRATION=1 npm run test:dose-pacs"
    );
    return;
  }
  process.env.SESSION_SECRET = process.env.SESSION_SECRET || "ci-only-dose-pacs-secret-0123456789";
  process.env.AUTH_MODE = "hesap";
  delete process.env.ACCESS_TOKEN;

  const { db, pool } = await import("../src/db/index");
  const { eq, inArray } = await import("drizzle-orm");
  const { users, auditLogs } = await import("../src/db/schema");
  const { createSession } = await import("../src/lib/server/sessionStore");
  const { issueSessionCookie, SESSION_COOKIE } = await import("../src/lib/server/session");
  const { getSetting, setSetting } = await import("../src/lib/server/settings");
  const { parseDicom } = await import("dicom-parser");
  const { applyCharset } = await import("../src/lib/dicomCharset");
  const { parseStructuredReport } = await import("../src/lib/dicomSpecial");
  const { extractDoseReport, SOP_RADIATION_DOSE_SR } = await import("../src/lib/dose");
  const pacsRoute = await import("../src/app/api/pacs/[action]/route");

  const child = spawn(process.execPath, [path.join(__dirname, "mockPacsServer.cjs"), "0"], {
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stderr?.on("data", (b: Buffer) => process.stderr.write(b));
  const port = await waitForReady(child);
  const root = `http://127.0.0.1:${port}/dicom-web`;

  // WADO ayağı ayrı bir yerel sunucudan: mock PACS'in sahte gövdesi yerine
  // GERÇEK sentetik RDSR verilir, böylece "indir → tarayıcıda çöz" zinciri
  // uçtan uca kanıtlanır (dicom-parser + SR ayrıştırıcı + doz çıkarımı).
  const rdsrBytes = buildRdsrBytes();
  const boundary = "atikdoseboundary";
  const wado = http.createServer((req, res) => {
    if (!/\/instances\/[0-9.]+$/.test(req.url ?? "")) {
      res.writeHead(404).end();
      return;
    }
    const payload = Buffer.concat([
      Buffer.from(`--${boundary}\r\nContent-Type: application/dicom\r\n\r\n`, "latin1"),
      Buffer.from(rdsrBytes),
      Buffer.from(`\r\n--${boundary}--\r\n`, "latin1"),
    ]);
    res.writeHead(200, { "Content-Type": `multipart/related; type="application/dicom"; boundary=${boundary}` });
    res.end(payload);
  });
  await new Promise<void>((r) => wado.listen(0, "127.0.0.1", () => r()));
  const wadoRoot = `http://127.0.0.1:${(wado.address() as { port: number }).port}/dicom-web`;

  const tag = randomUUID().slice(0, 8);
  const username = `dose-${tag}`;
  let userId = 0;
  const prevPacs = await getSetting("pacs");

  try {
    const ins = await db
      .insert(users)
      .values({ username, passwordHash: "-", fullName: username, role: "radyolog", active: true })
      .returning({ id: users.id });
    userId = ins[0].id;
    const rec = await createSession({ userId, ttlMs: 60 * 60_000, ip: "127.0.0.1", userAgent: "test" });
    const cookie = issueSessionCookie(userId, rec?.id, 60 * 60_000);
    assert.ok(cookie, "oturum çerezi imzalandı");
    const headers = { cookie: `${SESSION_COOKIE}=${cookie}` };
    const studyUid = "1.2.840.113619.2.55.3.604688119.868.1699000000.1";

    const call = (sp: string, h: Record<string, string> = headers) =>
      pacsRoute.GET(new NextRequest(`http://localhost/api/pacs/dose-sr?${sp}`, { headers: h }), {
        params: Promise.resolve({ action: "dose-sr" }),
      });

    // 1) Oturumsuz: hasta çalışması hakkında hiçbir şey söylenmez.
    const anon = await call(`studyUid=${studyUid}`, {});
    assert.equal(anon.status, 401, "oturumsuz çağrı 401");

    // 2) PACS yapılandırılmamış → 503 (sessiz «doz yok» değil).
    await setSetting("pacs", "");
    const noPacs = await call(`studyUid=${studyUid}`);
    assert.equal(noPacs.status, 503, "PACS yoksa 503");

    // 3) Sahte PACS'e bağlan: filtre yok sayılsa da yerel süzme yalnız RDSR verir.
    await setSetting(
      "pacs",
      JSON.stringify({
        name: "Mock PACS",
        kind: "custom",
        qidoRoot: root,
        wadoRoot,
        auth: { type: "basic", username: "atik", password: "atik123", token: "", headerName: "", headerValue: "" },
        allowSelfSigned: false,
        limit: 50,
        includefield: true,
        notes: "",
      })
    );
    const res = await call(`studyUid=${studyUid}`);
    assert.equal(res.status, 200);
    const body = (await res.json()) as {
      dose: { seriesUid: string; sopUid: string }[];
      unknown: unknown[];
      other: number;
      truncated: number;
    };
    assert.equal(body.dose.length, 1, "yalnız RDSR adayı döner");
    assert.equal(body.dose[0].sopUid, "1.2.840.113619.2.55.3.604688119.868.1699000000.12");
    assert.equal(body.other, 1, "görüntü nesnesi sayılır, indirilmez");
    assert.equal(body.unknown.length, 0, "SOP Class bilindiğinde belirsiz aday yok");
    assert.equal(body.truncated, 0);

    // 4) Gizlilik: yanıt hasta adı/numarası taşımaz.
    const raw = JSON.stringify(body);
    assert.ok(!/YILMAZ|P123456/i.test(raw), "yanıtta hasta kimliği yok");

    // 5) Uçtan uca: aynı çalışmanın instance'ı indirilip tarayıcı ayrıştırıcısıyla okunur.
    const instRes = await pacsRoute.GET(
      new NextRequest(`http://localhost/api/pacs/instance?${new URLSearchParams({ studyUid, seriesUid: body.dose[0].seriesUid, sopUid: body.dose[0].sopUid })}`, { headers }),
      { params: Promise.resolve({ action: "instance" }) }
    );
    assert.equal(instRes.status, 200);
    const bytes = new Uint8Array(await instRes.arrayBuffer());
    const ds = applyCharset(parseDicom(bytes));
    const doc = parseStructuredReport(ds);
    const doseReport = doc ? extractDoseReport(doc, { label: "pacs" }) : null;
    assert.ok(doseReport, "PACS'tan gelen nesne doz raporu olarak çözüldü");
    assert.equal(doseReport!.events.length, 1, "tek ışınlama olayı okundu");
    assert.equal(doseReport!.procedure, RDSR_SAMPLE.procedure, "işlem adı baytlardan okundu");
    assert.equal(doseReport!.events[0].ctdiVol, RDSR_SAMPLE.ctdiVol, "CTDIvol PACS baytlarından");
    assert.equal(doseReport!.events[0].dlp, RDSR_SAMPLE.dlp, "DLP PACS baytlarından");
    assert.equal(doseReport!.events[0].protocol, RDSR_SAMPLE.protocol, "protokol adı korunuyor");

    // 6) Denetim: yalnız sayaçlar (hasta kimliği yok).
    const audits = await db.select().from(auditLogs).where(eq(auditLogs.action, "pacs.dose_sr"));
    const mine = audits.filter((a) => String(a.entityId ?? "").includes(studyUid));
    assert.ok(mine.length >= 1, "pacs.dose_sr denetim kaydı yazıldı");
    const detail = JSON.stringify(mine.at(-1)?.details ?? {});
    assert.ok(!/YILMAZ|P123456/i.test(detail), "denetimde hasta kimliği yok");
    assert.ok(detail.includes("doseSr"), "denetim sayaçları taşır");

    console.log("PASS doz/PACS: 401 → 503 → yalnız RDSR, gizlilik, uçtan uca çözüm, denetim.");
    console.log(`RDSR SOP Class: ${SOP_RADIATION_DOSE_SR}`);
  } finally {
    await setSetting("pacs", prevPacs).catch(() => {});
    if (userId) await db.delete(users).where(inArray(users.id, [userId])).catch(() => {});
    child.kill();
    await new Promise<void>((r) => wado.close(() => r()));
    await pool.end().catch(() => {});
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
