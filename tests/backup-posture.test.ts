/**
 * g-backup-dr kalanı — nesne deposu **duruş denetimi**.
 *
 * Neden gerekli: "Object Lock var" demek yapılandırmayı okumakla kanıtlanmaz;
 * yedeklerin kilitli yazılabildiğini ve uygulamanın `s3:PutObjectRetention`
 * yetkisi olduğunu göstermek gerekir. Bu test sahte bir S3'e karşı (fetch
 * enjeksiyonu) gerçek imzalı istekleri üretir ve verilen kararı doğrular.
 */
import assert from "node:assert/strict";
import { bucketPosture, postureLines, worstLevel } from "../src/lib/bucketPosture";
import { parseBucketVersioning, parseObjectLockConfig, S3Storage } from "../src/lib/storageAdapter";

let pass = 0, fail = 0;
const ok = (c: boolean, m: string) => { if (c) { pass++; console.log(`PASS ${m}`); } else { fail++; console.log(`FAIL ${m}`); } };

interface Call { method: string; url: string; headers: Record<string, string>; body: string }

/** Sahte S3: senaryo bayraklarına göre XML/HTTP yanıtı üretir. */
function fakeS3(opts: {
  versioning?: "Enabled" | "Suspended" | "yok";
  lock?: "acik" | "yok" | "hata";
  retention?: 200 | 403 | 500;
  versionId?: boolean;
} = {}) {
  const calls: Call[] = [];
  const f = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    const method = (init?.method ?? "GET").toUpperCase();
    const headers: Record<string, string> = {};
    const h = init?.headers as Record<string, string> | undefined;
    if (h) for (const [k, v] of Object.entries(h)) headers[k.toLowerCase()] = String(v);
    const body = init?.body ? Buffer.from(init.body as Uint8Array).toString("utf8") : "";
    calls.push({ method, url: url.toString(), headers, body });

    if (method === "GET" && url.searchParams.has("versioning")) {
      if (opts.versioning === "yok") return new Response("", { status: 200 });
      return new Response(
        `<VersioningConfiguration xmlns="http://s3.amazonaws.com/doc/2006-03-01/"><Status>${opts.versioning ?? "Enabled"}</Status></VersioningConfiguration>`,
        { status: 200 },
      );
    }
    if (method === "GET" && url.searchParams.has("object-lock")) {
      if (opts.lock === "hata") return new Response("boom", { status: 500 });
      if (opts.lock === "yok") return new Response("", { status: 404 });
      return new Response(
        `<ObjectLockConfiguration><ObjectLockEnabled>Enabled</ObjectLockEnabled><Rule><DefaultRetention><Mode>COMPLIANCE</Mode><Days>30</Days></DefaultRetention></Rule></ObjectLockConfiguration>`,
        { status: 200 },
      );
    }
    if (method === "PUT" && url.searchParams.has("retention")) {
      const status = opts.retention ?? 200;
      return new Response(status === 200 ? "" : "yetkisiz", { status });
    }
    if (method === "PUT") {
      const vs: Record<string, string> = opts.versionId === false ? {} : { "x-amz-version-id": "3HL4kqtJlcpXroDTDmJ+rmSpXd3dIbrHY+MTRCxf3vjVBH40Nr8X8gdRQBpUMLUo" };
      return new Response("", { status: 200, headers: vs });
    }
    if (method === "DELETE") return new Response(null, { status: 204 });
    return new Response("?", { status: 400 });
  }) as typeof fetch;
  return { fetchImpl: f, calls };
}

const store = (f: typeof fetch) => new S3Storage({
  endpoint: "http://minio.local:9000", bucket: "klinik",
  accessKeyId: "minio", secretAccessKey: "minio123", forcePathStyle: true, fetchImpl: f,
});

async function main() {
  // ── 1. Saf ayrıştırma ──
  ok(parseBucketVersioning("<VersioningConfiguration><Status>Enabled</Status></VersioningConfiguration>") === "Enabled", "versioning XML → Enabled");
  ok(parseBucketVersioning("<VersioningConfiguration><Status>Suspended</Status></VersioningConfiguration>") === "Suspended", "versioning XML → Suspended");
  ok(parseBucketVersioning("") === "bilinmiyor", "boş XML → bilinmiyor (uydurulmaz)");
  const lock = parseObjectLockConfig("<ObjectLockConfiguration><ObjectLockEnabled>Enabled</ObjectLockEnabled><Rule><DefaultRetention><Mode>GOVERNANCE</Mode><Days>14</Days></DefaultRetention></Rule></ObjectLockConfiguration>");
  ok(lock.enabled && lock.mode === "GOVERNANCE" && lock.days === 14, "Object Lock XML → mod + gün");
  const noLock = parseObjectLockConfig("<ObjectLockConfiguration><ObjectLockEnabled>Disabled</ObjectLockEnabled></ObjectLockConfiguration>");
  ok(!noLock.enabled && noLock.notConfigured, "Object Lock kapalı → notConfigured");

  // ── 2. S3 istemcisi: kova duruşu + yazma sondası ──
  const happy = fakeS3();
  const s3 = store(happy.fetchImpl);
  ok(await s3.bucketVersioning() === "Enabled", "GetBucketVersioning imzalı istekle okunur");
  const olc = await s3.objectLockConfiguration();
  ok(olc.enabled && olc.mode === "COMPLIANCE" && olc.days === 30, "GetObjectLockConfiguration okunur");
  const probe = await s3.probeObjectRetention();
  ok(probe.ok && probe.step === "tamam" && probe.retentionStatus === 200, `yazma sondası başarılı (${probe.step})`);
  ok(probe.versioned && probe.cleanupStatus === 204, "sonda nesnesi sürümlenir ve temizlenir");
  const putCall = happy.calls.find((c) => c.method === "PUT" && !c.url.includes("retention"))!;
  ok(putCall.headers["x-amz-object-lock-mode"] === "GOVERNANCE", "sonda nesnesi Object Lock GOVERNANCE ile yazılır");
  ok(/x-amz-object-lock-retain-until-date/.test(Object.keys(putCall.headers).join(",")), "saklama tarihi başlığı gönderilir");
  const retCall = happy.calls.find((c) => c.method === "PUT" && c.url.includes("retention"))!;
  ok(retCall.url.includes("versionId=") && retCall.body.includes("<Retention"), "PUT ?retention sürüm kimliği ve XML gövdesiyle yapılır");
  ok(retCall.headers.authorization?.includes("Credential=minio/"), "istek SigV4 ile imzalanır");
  const delCall = happy.calls.find((c) => c.method === "DELETE")!;
  ok(delCall.headers["x-amz-bypass-governance-retention"] === "true", "temizlik bypass başlığıyla yapılır");
  ok(happy.calls.every((c) => /^AWS4-HMAC-SHA256 /.test(c.headers.authorization ?? "")), "tüm istekler imzalı");

  // Yetki yok: 403 açık hata olarak döner.
  const denied = await store(fakeS3({ retention: 403 }).fetchImpl).probeObjectRetention();
  ok(!denied.ok && denied.retentionStatus === 403 && /PutObjectRetention/.test(denied.error ?? ""), `403 yetki hatası açık: ${denied.error}`);

  // Sürüm kimliği yok: kilitli yazım kanıtlanamaz.
  const noVid = await store(fakeS3({ versionId: false }).fetchImpl).probeObjectRetention();
  ok(!noVid.ok && noVid.step === "retention" && /sürüm kimliği/.test(noVid.error ?? ""), "sürüm kimliği yoksa kanıt sayılmaz");

  // Object Lock yok → 404 → notConfigured (hata değil, açık durum).
  const noLockStore = store(fakeS3({ lock: "yok" }).fetchImpl);
  const nlc = await noLockStore.objectLockConfiguration();
  ok(!nlc.enabled && nlc.notConfigured, "404 → Object Lock yapılandırılmamış");

  // Okuma hatası: sessizce yutulmaz.
  await assert.rejects(() => store(fakeS3({ lock: "hata" }).fetchImpl).objectLockConfiguration(), /object-lock 500/, "okuma hatası yükselir");

  // ── 3. Karar katmanı ──
  const good = bucketPosture({
    storeKind: "s3", storeLabel: "S3 minio.local:9000/klinik", versioning: "Enabled",
    objectLock: { enabled: true, notConfigured: false, mode: "COMPLIANCE", days: 30 },
    probe: { ok: true, step: "tamam", versioned: true, retentionStatus: 200, cleanupStatus: 204 },
    probed: true, backupLockDays: 30, backupLockMode: "COMPLIANCE",
  });
  ok(good.level === "ok" && good.ok, `tam duruş yeşil: ${good.text}`);
  ok(good.checks.every((c) => c.state === "ok"), "her kontrol ok");
  ok(good.checks.some((c) => c.id === "retention" && /PutObjectRetention|saklama/.test(c.detail)), "yazma yetkisi kanıtı satırı var");

  const unprobed = bucketPosture({
    storeKind: "s3", storeLabel: "S3", versioning: "Enabled",
    objectLock: { enabled: true, notConfigured: false }, probed: false, backupLockDays: 30,
  });
  ok(unprobed.level === "bilgi" && unprobed.ok, "sonda denenmedi → bilgi (yeşil değil, engel de değil)");
  ok(unprobed.checks.some((c) => c.id === "retention" && c.state === "bilgi"), "sonda yokluğu satırı 'bilgi'");

  const suspended = bucketPosture({
    storeKind: "s3", storeLabel: "S3", versioning: "Suspended",
    objectLock: { enabled: true, notConfigured: false }, probed: true, backupLockDays: 30,
  });
  ok(suspended.level === "kritik" && !suspended.ok, "sürümleme askıda → kritik");

  const noLockVerdict = bucketPosture({
    storeKind: "s3", storeLabel: "S3", versioning: "Enabled",
    objectLock: { enabled: false, notConfigured: true }, probed: false, backupLockDays: 30,
  });
  ok(noLockVerdict.level === "kritik", "Object Lock yok + yedek kilidi zorunlu → kritik");
  const noLockSoft = bucketPosture({
    storeKind: "s3", storeLabel: "S3", versioning: "Enabled",
    objectLock: { enabled: false, notConfigured: true }, probed: false, backupLockDays: null,
  });
  ok(noLockSoft.level === "uyari" && noLockSoft.checks.some((c) => c.id === "lock-policy" && c.state === "uyari"), "kilit politikası yoksa uyarı");

  const forbidden = bucketPosture({
    storeKind: "s3", storeLabel: "S3", versioning: "Enabled",
    objectLock: { enabled: true, notConfigured: false },
    probe: { ok: false, step: "retention", versioned: true, retentionStatus: 403, cleanupStatus: 403, error: "S3 PUT ?retention 403" },
    probed: true, backupLockDays: 30,
  });
  ok(forbidden.level === "kritik" && forbidden.checks.some((c) => c.id === "retention" && /YOK \(403\)/.test(c.detail)), "403 → kritik yetki satırı");

  const fs = bucketPosture({ storeKind: "fs", storeLabel: "fs:./.data", probed: false, backupLockDays: null });
  ok(fs.level === "kritik" && fs.checks.some((c) => /WORM/.test(c.detail)), "yerel disk yeşil sayılmaz");

  ok(worstLevel(["ok", "bilgi", "uyari"]) === "uyari" && worstLevel(["uyari", "kritik"]) === "kritik", "en kötü düzey seçilir");
  ok(postureLines(good).length === good.checks.length && postureLines(good)[0].startsWith("✔"), "panel satırları kontrol başına üretilir");

  console.log(`\n${pass} PASS · ${fail} FAIL`);
  assert.equal(fail, 0, `${fail} test başarısız`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
