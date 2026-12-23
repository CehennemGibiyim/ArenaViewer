/**
 * g-audit-export — denetim arşivini WORM (S3 Object Lock) deposuna aktarma.
 * Çalıştırma: npm run test:audit-worm
 *
 * Kapsam:
 *  1. Saf plan: yapılandırma doğrulama (kapalı/varsayılan/kötü değer), içerik
 *     adresli anahtarlar, kilit modu/süresi, idempotent atlama, adet sınırı.
 *  2. Yürütücü: gerçek `S3Storage` + sahte `fetch` ile **Object Lock başlıkları**
 *     ve SigV4 imzası gerçek istekte görülür; ikinci koşu aynı nesneleri
 *     yüklemez; tek nesne hatası diğerlerini durdurmaz.
 *  3. Yerel disk WORM taklidi **reddedilir**.
 *
 * Sınır: gerçek Object Lock'lı kova (AWS/MinIO) ile uçtan uca doğrulama
 * kurum altyapısındadır; kova oluşturma/saklama politikası bu modülün işi değildir.
 */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  DEFAULT_WORM_DAYS,
  DEFAULT_WORM_MAX_PER_RUN,
  DEFAULT_WORM_PREFIX,
  isSafeArchiveName,
  normalizeWormPrefix,
  planWormUpload,
  retainUntilHeader,
  wormConfig,
  wormObjectKeys,
  wormRetainUntil,
  type WormConfig,
} from "../src/lib/auditWormPlan";
import { assertWormCapable, uploadArchivesToWorm, wormPosture, wormStorage } from "../src/lib/server/auditWorm";
import { FsStorage, type PutOptions, type StorageAdapter, type StoredObject } from "../src/lib/storageAdapter";

let ok = 0;
const pass = (name: string) => { ok += 1; console.log(`PASS ${name}`); };

const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const now = new Date("2026-03-15T10:00:00Z");

const fullEnv = (over: Record<string, string> = {}): Record<string, string> => ({
  AUDIT_WORM_BUCKET: "audit-worm",
  AUDIT_WORM_ENDPOINT: "https://minio.kurum.local:9000",
  AUDIT_WORM_ACCESS_KEY_ID: "AKIAEXAMPLE",
  AUDIT_WORM_SECRET_ACCESS_KEY: "secret-example",
  ...over,
});

// ── 1) Yapılandırma ───────────────────────────────────────────────────
{
  const off = wormConfig({});
  assert.equal(off.config, null, "kova tanımsızken kapalı");
  assert.equal(off.required, false);
  assert.ok(off.issues.some((i) => i.code === "kapali" && i.severity === "uyarı"), "kapalı durum uyarı olarak raporlanır");

  const req = wormConfig({ AUDIT_WORM_REQUIRED: "1" });
  assert.equal(req.config, null);
  assert.ok(req.issues.some((i) => i.code === "eksik-zorunlu" && i.severity === "hata"), "zorunlu ama yoksa HATA");

  const c = wormConfig(fullEnv()).config!;
  assert.equal(c.enabled, true);
  assert.equal(c.mode, "COMPLIANCE", "varsayılan kilit modu COMPLIANCE");
  assert.equal(c.days, DEFAULT_WORM_DAYS, `varsayılan saklama ${DEFAULT_WORM_DAYS} gün`);
  assert.equal(c.prefix, DEFAULT_WORM_PREFIX);
  assert.equal(c.maxPerRun, DEFAULT_WORM_MAX_PER_RUN);
  assert.equal(c.region, "us-east-1");
  assert.equal(c.forcePathStyle, true, "MinIO için yol tarzı adresleme");

  const gov = wormConfig(fullEnv({ AUDIT_WORM_MODE: "governance", AUDIT_WORM_DAYS: "30", AUDIT_WORM_PREFIX: "/kurum/audit/" })).config!;
  assert.equal(gov.mode, "GOVERNANCE");
  assert.equal(gov.days, 30);
  assert.equal(gov.prefix, "kurum/audit", "önek baş/son eğik çizgiden arındırılır");

  const bad = wormConfig(fullEnv({ AUDIT_WORM_DAYS: "5000", AUDIT_WORM_MODE: "sert", AUDIT_WORM_MAX_PER_RUN: "0" }));
  assert.equal(bad.config!.days, DEFAULT_WORM_DAYS, "aralık dışı gün varsayılana çekilir");
  assert.equal(bad.config!.mode, "COMPLIANCE");
  assert.ok(bad.issues.some((i) => i.code === "gun-gecersiz"), "geçersiz gün uyarısı");
  assert.ok(bad.issues.some((i) => i.code === "mod-gecersiz"), "geçersiz mod uyarısı");
  assert.ok(bad.issues.some((i) => i.code === "adet-gecersiz"), "geçersiz adet uyarısı");

  const aws = wormConfig(fullEnv({ AUDIT_WORM_ENDPOINT: "https://s3.eu-central-1.amazonaws.com" })).config!;
  assert.equal(aws.forcePathStyle, false, "AWS S3 sanal-host stili");

  const plain = wormConfig(fullEnv({ AUDIT_WORM_ENDPOINT: "http://10.0.0.5:9000" }));
  assert.ok(plain.issues.some((i) => i.code === "tls-yok"), "http uç noktası uyarılır");
  assert.equal(plain.config!.enabled, true, "uyarı yüklemeyi kapatmaz (kurum içi MinIO)");

  const broken = wormConfig(fullEnv({ AUDIT_WORM_ENDPOINT: "minio:9000" }));
  assert.equal(broken.config, null, "geçersiz URL yapılandırmayı kapatır");
  assert.ok(broken.issues.some((i) => i.code === "uc-gecersiz" && i.severity === "hata"));
  pass("yapılandırma doğrulama (kapalı/zorunlu/varsayılan/kötü değer/AWS stil)");
}

// ── 2) Anahtar ve süre ────────────────────────────────────────────────
{
  assert.equal(isSafeArchiveName("audit-2026-03-01.enc"), true);
  for (const bad of ["../x.enc", "a/b.enc", "a\\b.enc", "x\u0000.enc", "x".repeat(201)]) {
    assert.equal(isSafeArchiveName(bad), false, `güvensiz ad reddedilir: ${JSON.stringify(bad)}`);
  }
  assert.equal(normalizeWormPrefix("../kacak"), DEFAULT_WORM_PREFIX, "`..` içeren önek varsayılana döner");
  assert.equal(normalizeWormPrefix(""), DEFAULT_WORM_PREFIX);

  const until = wormRetainUntil(now, 90);
  assert.equal(until.getTime() - now.getTime(), 90 * 86_400_000, "kilit bitişi = şimdi + gün");
  assert.equal(retainUntilHeader(until), "2026-06-13T10:00:00Z", "Object Lock başlık biçimi (saniye, Z)");
  assert.equal(wormRetainUntil(now, 0).getTime() - now.getTime(), 86_400_000, "en az 1 gün");
  assert.equal(wormRetainUntil(now, 99999).getTime() - now.getTime(), 3650 * 86_400_000, "en çok 3650 gün");

  const cfg: WormConfig = wormConfig(fullEnv({ AUDIT_WORM_PREFIX: "audit-worm" })).config!;
  const digest = sha("cipher");
  const keys = wormObjectKeys("arsiv-2026-03.enc", digest, cfg, now)!;
  assert.equal(keys.cipherKey, `audit-worm/2026/03/arsiv-2026-03-${digest.slice(0, 12)}.enc`);
  assert.equal(keys.manifestKey, `audit-worm/2026/03/arsiv-2026-03-${digest.slice(0, 12)}.manifest.json`);
  assert.deepEqual(wormObjectKeys("arsiv-2026-03.enc", digest, cfg, new Date("2026-09-01T00:00:00Z")), keys, "anahtar koşu ayına bağlı değil (arşiv her ay yeniden yüklenmez)");
  assert.equal(wormObjectKeys("arsiv.enc", "kisa", cfg, now), null, "sha yoksa anahtar üretilmez");
  assert.equal(wormObjectKeys("../arsiv.enc", digest, cfg, now), null, "güvensiz ad anahtar üretmez");
  pass("içerik adresli anahtar + saklama süresi sınırları");
}

// ── 3) Plan ───────────────────────────────────────────────────────────
{
  const cfg: WormConfig = wormConfig(fullEnv({ AUDIT_WORM_DAYS: "120", AUDIT_WORM_MODE: "GOVERNANCE" })).config!;
  const a = "audit-archive/2026-01.enc";
  const b = "audit-archive/2026-02.enc";
  const archives = [
    { key: a, cipherSha256: sha("A") },
    { key: b, cipherSha256: sha("B") },
    { key: "audit-archive/bozuk.enc" },
    { key: "audit-archive/not.txt" },
  ];
  const plan = planWormUpload(archives, cfg, now);
  assert.equal(plan.archives, 2, "sha'sı olan iki arşiv planlanır");
  assert.equal(plan.uploads.length, 4, "her arşiv için gövde + manifesto");
  assert.deepEqual(plan.uploads.filter((u) => u.kind === "cipher").map((u) => u.sourceKey), [b, a], "en yeni arşiv önce");
  assert.ok(plan.uploads.every((u) => u.mode === "GOVERNANCE"), "kilit modu plana yansır");
  assert.ok(plan.uploads.every((u) => u.retentionUntilHeader.endsWith("Z")), "başlık biçimi");
  assert.ok(plan.skips.some((s) => s.reason === "sha-yok" && s.sourceKey.endsWith("bozuk.enc")));
  assert.ok(plan.skips.some((s) => s.reason === "arsiv-degil"));

  const manifestUpload = plan.uploads.find((u) => u.sourceKey === `${b}.manifest.json`)!;
  assert.ok(manifestUpload && manifestUpload.kind === "manifest", "manifesto kaynağı doğru eşlenir");

  const existing = new Set(plan.uploads.map((u) => u.key));
  const again = planWormUpload(archives, cfg, now, existing);
  assert.equal(again.uploads.length, 0, "zaten yüklüyse tekrar yüklenmez");
  assert.equal(again.skips.filter((s) => s.reason === "zaten-yuklu").length, 2, "iki arşiv atlanır");

  const one = planWormUpload(archives, { ...cfg, maxPerRun: 1 }, now);
  assert.equal(one.archives, 1, "adet sınırı uygulanır");
  assert.equal(one.truncated, true, "sınır kesmesi bildirilir");
  assert.ok(one.skips.some((s) => s.reason === "sinir"));
  pass("plan: gövde+manifesto, sıra, atlama, idempotent, adet sınırı");
}

// ── 4) Sağlık görünümü ────────────────────────────────────────────────
{
  const off = wormPosture({});
  assert.equal(off.enabled, false);
  assert.match(off.summary, /kapalı/);
  const on = wormPosture(fullEnv());
  assert.equal(on.enabled, true);
  assert.equal(on.bucketHost, "minio.kurum.local:9000");
  assert.match(on.summary, /COMPLIANCE/);
  assert.ok(!JSON.stringify(on).includes("secret-example"), "sağlık görünümü sır sızdırmaz");
  pass("sağlık görünümü (açık/kapalı, sır yok)");
}

// ── 5) Yürütücü: gerçek S3Storage, sahte ağ ───────────────────────────
class MemStore implements StorageAdapter {
  readonly kind: "fs" | "s3";
  objects = new Map<string, Buffer>();
  puts: { key: string; bytes: number; mode?: string; retainUntil?: string }[] = [];
  failKeys = new Set<string>();
  constructor(kind: "fs" | "s3" = "s3") { this.kind = kind; }
  async put(key: string, body: Buffer, options?: PutOptions) {
    if (this.failKeys.has(key)) throw new Error("disk dolu");
    this.objects.set(key, body);
    this.puts.push({ key, bytes: body.byteLength, mode: options?.objectLock?.mode, retainUntil: options?.objectLock?.retainUntil?.toISOString() });
  }
  async get(key: string) { return this.objects.get(key) ?? null; }
  async delete(key: string) { this.objects.delete(key); }
  async list(prefix = ""): Promise<StoredObject[]> {
    return [...this.objects.entries()].filter(([k]) => k.startsWith(prefix)).map(([key, v]) => ({ key, size: v.byteLength }));
  }
  describe() { return this.kind; }
}

async function main() {
  const cipherA = Buffer.from("CIPHER-A");
  const manifestA = JSON.stringify({ manifest: { name: "a.enc", cipherSha256: sha("CIPHER-A") }, signature: "x" });
  const cipherB = Buffer.from("CIPHER-B");
  const orphan = Buffer.from("CIPHER-C"); // manifestosu yok → sha yok → yüklenmez
  const source = new MemStore("fs");
  source.objects.set("audit-archive/a.enc", cipherA);
  source.objects.set("audit-archive/a.enc.manifest.json", Buffer.from(manifestA));
  source.objects.set("audit-archive/b.enc", cipherB);
  source.objects.set("audit-archive/b.enc.manifest.json", Buffer.from(JSON.stringify({ manifest: { name: "b.enc", cipherSha256: sha("CIPHER-B") } })));
  source.objects.set("audit-archive/orphan.enc", orphan);

  const worm = new MemStore("s3");
  const env = fullEnv({ AUDIT_WORM_DAYS: "30", AUDIT_WORM_MODE: "GOVERNANCE", AUDIT_WORM_PREFIX: "audit-worm" });
  const run = await uploadArchivesToWorm({ source, worm, env, now });
  assert.equal(run.ran, true, "koşu yapıldı");
  assert.equal(run.uploaded.length, 4, "iki arşiv × (gövde + manifesto)");
  assert.equal(run.failed.length, 0);
  assert.ok(run.plan!.skips.some((s) => s.reason === "sha-yok"), "manifestosuz arşiv atlanır");
  const cipherPut = worm.puts.find((p) => p.key.endsWith(".enc"))!;
  assert.equal(cipherPut.mode, "GOVERNANCE", "Object Lock modu depoya geçirildi");
  assert.equal(cipherPut.retainUntil, "2026-04-14T10:00:00.000Z", "kilit bitişi 30 gün");
  const storedA = worm.puts
    .filter((p) => p.key.endsWith(".enc"))
    .map((p) => worm.objects.get(p.key)!)
    .find((b) => b.toString("utf8") === "CIPHER-A");
  assert.ok(storedA, "A arşivinin şifreli gövdesi kovada");
  assert.deepEqual([...storedA!], [...cipherA], "şifreli gövde değiştirilmeden taşınır");

  const again = await uploadArchivesToWorm({ source, worm, env, now });
  assert.equal(again.uploaded.length, 0, "ikinci koşu idempotent (aynı nesneler yüklenmez)");
  assert.ok(again.plan!.skips.filter((s) => s.reason === "zaten-yuklu").length === 2, "iki arşiv zaten yüklü");
  pass("yürütücü: Object Lock başlıkları, içerik aynen, idempotent koşu");

  const failing = new MemStore("s3");
  const firstKey = run.uploaded[0]!.key;
  failing.failKeys.add(firstKey);
  const partial = await uploadArchivesToWorm({ source, worm: failing, env, now });
  assert.equal(partial.failed.length, 1, "hata kaydedilir");
  assert.equal(partial.failed[0]!.error, "disk dolu");
  assert.equal(partial.uploaded.length + partial.failed.length, 4, "hata diğer nesneleri durdurmaz");
  pass("yürütücü: tek nesne hatası diğerlerini durdurmaz");

  // yapılandırma yoksa hiç yükleme yok, neden döner
  const offRun = await uploadArchivesToWorm({ source, worm: new MemStore("s3"), env: {} });
  assert.equal(offRun.ran, false, "WORM kapalıyken koşu yapılmaz");
  assert.match(offRun.reason, /AUDIT_WORM_BUCKET/, "eksik değişken adı bildirilir");
  pass("yürütücü: kapalıyken yükleme yok, neden açık");

  // gerçek S3Storage + sahte fetch: SigV4 + Object Lock başlıkları
  const calls: { method: string; url: string; auth: string; mode: string | null; until: string | null; body: string }[] = [];
  const fakeFetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const h = new Headers(init?.headers);
    calls.push({
      method: init?.method ?? "GET",
      url,
      auth: h.get("authorization") ?? "",
      mode: h.get("x-amz-object-lock-mode"),
      until: h.get("x-amz-object-lock-retain-until-date"),
      body: init?.body ? Buffer.from(init.body as Uint8Array).toString("utf8") : "",
    });
    return new Response("", { status: 200 });
  }) as unknown as typeof fetch;
  const cfg = wormConfig(env).config!;
  const s3 = wormStorage(cfg, { accessKeyId: env.AUDIT_WORM_ACCESS_KEY_ID, secretAccessKey: env.AUDIT_WORM_SECRET_ACCESS_KEY, fetchImpl: fakeFetch });
  // Gerçek "şimdi" kullanılır: S3Storage geçmiş saklama tarihini reddeder (doğru davranış).
  const realUntil = wormRetainUntil(new Date(), 30);
  await s3.put("audit-worm/2026/03/x.enc", Buffer.from("CIPHER-X"), { objectLock: { mode: "COMPLIANCE", retainUntil: realUntil } });
  assert.equal(calls.length, 1);
  assert.equal(calls[0]!.method, "PUT");
  assert.match(calls[0]!.url, /audit-worm\/2026\/03\/x\.enc$/, "yol tarzı adres (kova/anahtar)");
  assert.match(calls[0]!.auth, /^AWS4-HMAC-SHA256 Credential=AKIAEXAMPLE\//, "SigV4 imzası gönderilir");
  assert.equal(calls[0]!.mode, "COMPLIANCE", "Object Lock modu başlıkta");
  assert.equal(calls[0]!.until, retainUntilHeader(realUntil), "retain-until başlıkta");
  assert.equal(calls[0]!.body, "CIPHER-X", "gövde değişmeden gider");
  pass("S3Storage: SigV4 + Object Lock başlıkları gerçek istekte");

  // yerel disk WORM taklidi reddedilir
  assert.throws(() => assertWormCapable(new MemStore("fs")), /Object Lock/, "fs adaptörü WORM sayılmaz");
  assert.doesNotThrow(() => assertWormCapable(new MemStore("s3")));
  const fsStore = new FsStorage(mkdtempSync(join(tmpdir(), "audit-worm-")));
  await assert.rejects(
    () => fsStore.put("audit/x.enc", Buffer.from("y"), { objectLock: { mode: "COMPLIANCE", retainUntil: wormRetainUntil(now, 1) } }),
    /Object Lock/,
    "yerel disk Object Lock istemini sessizce yutmaz",
  );
  pass("yerel disk WORM taklidi reddedilir");

  console.log(`\ng-audit-export WORM testleri: ${ok} kontrol geçti.`);
}

main().catch((e) => { console.error("FAIL", e instanceof Error ? e.message : e); process.exit(1); });
