#!/usr/bin/env node
/**
 * Scheduled encrypted database + file-manifest backup.
 * Requires pg_dump/pg_restore, DATABASE_URL, and an independent
 * BACKUP_ENCRYPTION_KEY. The configured StorageAdapter receives encrypted
 * objects; S3 Object Lock retention is configured on the bucket itself.
 */
import { createHash, randomBytes } from "node:crypto";
import { spawn } from "node:child_process";
import { constants } from "node:fs";
import { chmod, mkdtemp, open, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import nextEnv from "@next/env";

nextEnv.loadEnvConfig(process.cwd());
// Döküm RLS'i atlayan ayrı bir rolle alınabilir; uygulama rolü RLS altında eksik döker.
const dumpUrl = (process.env.BACKUP_DATABASE_URL || process.env.DATABASE_URL || "").trim();
const maxBytes = Number(process.env.BACKUP_MAX_BYTES || 256 * 1024 * 1024);
if (!dumpUrl) throw new Error("DATABASE_URL tanımlı değil.");
// Dosya listesi ve denetim kaydı uygulama bağlantısını kullanır; o yoksa döküm rolü yeter.
process.env.DATABASE_URL ||= dumpUrl;
if (!Number.isSafeInteger(maxBytes) || maxBytes < 1024 * 1024) throw new Error("BACKUP_MAX_BYTES en az 1 MiB olmalı.");

function command(file, args, env = process.env) {
  return new Promise((resolve, reject) => {
    const child = spawn(file, args, { env, stdio: ["ignore", "pipe", "pipe"] });
    const out = [];
    const err = [];
    child.stdout.on("data", (b) => out.push(b));
    child.stderr.on("data", (b) => err.push(b));
    child.once("error", reject);
    child.once("close", (code) => {
      if (code !== 0) reject(new Error(`${file} başarısız (çıkış ${code}): ${Buffer.concat(err).toString("utf8").slice(-1200)}`));
      else resolve(Buffer.concat(out));
    });
  });
}

function postgresEnv(connectionString) {
  let url;
  try { url = new URL(connectionString); } catch { throw new Error("BACKUP_DATABASE_URL / DATABASE_URL geçerli bir PostgreSQL URL'si olmalı."); }
  if (url.protocol !== "postgres:" && url.protocol !== "postgresql:") throw new Error("DATABASE_URL PostgreSQL postgresql:// biçiminde olmalı.");
  const host = url.hostname.startsWith("[") ? url.hostname.slice(1, -1) : url.hostname;
  const env = { ...process.env, PGHOST: decodeURIComponent(host), PGPORT: url.port || "5432", PGDATABASE: decodeURIComponent(url.pathname.slice(1)) };
  if (url.username) env.PGUSER = decodeURIComponent(url.username);
  if (url.password) env.PGPASSWORD = decodeURIComponent(url.password);
  for (const [query, variable] of [["sslmode", "PGSSLMODE"], ["sslrootcert", "PGSSLROOTCERT"], ["sslcert", "PGSSLCERT"], ["sslkey", "PGSSLKEY"], ["target_session_attrs", "PGTARGETSESSIONATTRS"], ["application_name", "PGAPPNAME"], ["connect_timeout", "PGCONNECT_TIMEOUT"]]) {
    const value = url.searchParams.get(query);
    if (value) env[variable] = value;
  }
  if (!env.PGDATABASE) throw new Error("DATABASE_URL içinde veritabanı adı yok.");
  return env;
}

/**
 * RLS ön kontrolü: yedek **sahip/BYPASSRLS** rolle alınmalı.
 *
 * Neden: `pg_dump`, döküm sırasında `row_security = off` ister. RLS zorlanan bir
 * tabloda bu, sahip olmayan rolde **hata** verir (sessiz kısmi döküm yerine
 * iyisi). Ama hata mesajı `pg_dump` içinden gelir ve teşhisi zordur; ayrıca
 * `FORCE` kapalıysa pg_dump sahibi rolle **sessizce** yalnız görünen satırları
 * dökebilir. Bu yüzden önce rolü ölçer, koşullar uygun değilse **açık hatayla**
 * dururuz (`BACKUP_ALLOW_RLS_DUMP=1` bilinçli istisna).
 */
async function assertBackupRole(connectionString) {
  if (["1", "true", "evet"].includes((process.env.BACKUP_ALLOW_RLS_DUMP ?? "").trim().toLowerCase())) return;
  let pg;
  try {
    pg = (await import("pg")).default;
  } catch {
    return; // pg yoksa (yalnız pg_dump kurulu) ölçüm atlanır
  }
  const c = new pg.Client({ connectionString });
  try {
    await c.connect();
    const r = (await c.query(`
      select current_user as role,
             (select rolsuper from pg_roles where rolname = current_user) as superuser,
             (select rolbypassrls from pg_roles where rolname = current_user) as bypass_rls,
             coalesce((select bool_and(c.relrowsecurity)
                         from pg_class c join pg_namespace n on n.oid = c.relnamespace
                        where n.nspname = 'public' and c.relname in ('studies','reports','study_state')), false) as rls_on`)).rows[0];
    if (r.rls_on && !r.superuser && !r.bypass_rls) {
      throw new Error(
        `Yedek rolü '${r.role}' RLS'i atlamıyor; döküm eksik olur ya da pg_dump hata verir. ` +
          "Yedeği tablo sahibi/BYPASSRLS rolle alın (BACKUP_DATABASE_URL) ya da " +
          "bilinçli istisna için BACKUP_ALLOW_RLS_DUMP=1 verin.",
      );
    }
  } finally {
    await c.end().catch(() => undefined);
  }
}

async function main() {
  const [{ db }, { storedFiles }, { fileStorage }, { decryptBuffer }, { createManifest, manifestEntryFromStored, stringifyManifest }, { APP_VERSION }, { audit }, { backupEncryptionKey, encryptBackup }, { backupObjectLockOptions }, { ensureKeyring }, { withTenantScope }, { systemTenantScope }] = await Promise.all([
    import("../src/db/index.ts"),
    import("../src/db/schema.ts"),
    import("../src/lib/server/storage.ts"),
    import("../src/lib/server/crypto.ts"),
    import("../src/lib/storageAdapter.ts"),
    import("../src/lib/version.ts"),
    import("../src/lib/server/audit.ts"),
    import("../src/lib/server/backupCrypto.ts"),
    import("../src/lib/server/backupPolicy.ts"),
    import("../src/lib/server/kmsKeyring.ts"),
    import("../src/lib/server/tenantContext.ts"),
    import("../src/lib/tenant.ts"),
  ]);
  await assertBackupRole(dumpUrl);
  const key = backupEncryptionKey();
  await ensureKeyring();
  const storage = fileStorage();
  const objectLock = backupObjectLockOptions(storage.kind);
  const work = await mkdtemp(path.join(os.tmpdir(), "av-backup-"));
  try {
    await chmod(work, 0o700);
    const dumpPath = path.join(work, "database.dump");
    // Connection fields are passed through libpq environment variables, not argv,
    // so the database URL/password is not exposed in the process command line.
    await command("pg_dump", ["--format=custom", "--compress=6", "--file", dumpPath], postgresEnv(dumpUrl));
    const toc = await command("pg_restore", ["--list", dumpPath]);
    if (!toc.toString("utf8").startsWith("; Archive created at")) throw new Error("pg_restore liste doğrulaması başarısız.");

    // Open once, reject symlinks, and use the same descriptor for size + bytes
    // to avoid a path-based stat/read race.
    const dumpHandle = await open(dumpPath, constants.O_RDONLY | constants.O_NOFOLLOW);
    let dumpInfo;
    let dumpPlain;
    try {
      await dumpHandle.chmod(0o600);
      dumpInfo = await dumpHandle.stat();
      if (!dumpInfo.isFile()) throw new Error("pg_dump çıktısı normal dosya değil.");
      if (dumpInfo.size > maxBytes) throw new Error(`Veritabanı dökümü sınırı aşıyor (${dumpInfo.size} > ${maxBytes} bayt); BACKUP_MAX_BYTES değerini kontrollü artırın.`);
      dumpPlain = await dumpHandle.readFile();
    } finally {
      await dumpHandle.close();
    }
    const dumpCipher = encryptBackup(dumpPlain, key);
    const dumpSha256 = createHash("sha256").update(dumpPlain).digest("hex");

    // Sistem işi: tüm kurumların dosyaları. Kapsamsız sorgu RLS altında boş liste verirdi.
    const rows = await withTenantScope(systemTenantScope(), () => db.select({ path: storedFiles.path }).from(storedFiles));
    const files = [];
    for (const row of rows) {
      const encrypted = await storage.get(row.path);
      if (!encrypted) throw new Error("Manifestteki kayıtlı dosyalardan biri depoda bulunamadı.");
      files.push(manifestEntryFromStored(row.path, encrypted, decryptBuffer));
    }
    const fileManifest = createManifest(files, { source: storage.describe(), appVersion: APP_VERSION });
    const now = new Date();
    const stamp = now.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}Z$/, "Z");
    const runId = `${stamp}-${process.pid}-${randomBytes(3).toString("hex")}`;
    const bundle = {
      version: 1,
      createdAt: now.toISOString(),
      appVersion: APP_VERSION,
      storage: storage.describe(),
      objectLock: objectLock ? { mode: objectLock.mode, retainUntil: objectLock.retainUntil.toISOString() } : null,
      database: { format: "pg_dump-custom", sha256: dumpSha256, bytes: dumpInfo.size, tocVerified: true },
      files: JSON.parse(stringifyManifest(fileManifest)),
    };
    const manifestCipher = encryptBackup(Buffer.from(JSON.stringify(bundle), "utf8"), key);
    const prefix = `backups/${stamp}`;
    // Dump first, manifest last: manifest presence marks a complete run.
    const putOptions = objectLock ? { objectLock } : undefined;
    await storage.put(`${prefix}/database-${runId}.dump.avbkp`, dumpCipher, putOptions);
    await storage.put(`${prefix}/manifest-${runId}.json.avbkp`, manifestCipher, putOptions);
    await audit(null, "backup.scheduled", "storage", runId, {
      databaseBytes: dumpInfo.size,
      files: fileManifest.entries.length,
      storage: storage.kind,
      objectLock: objectLock ? { mode: objectLock.mode, retainUntil: objectLock.retainUntil.toISOString() } : null,
      manifestKey: `${prefix}/manifest-${runId}.json.avbkp`,
    });
    console.log(`Yedek tamamlandı: ${runId}; DB ${dumpInfo.size} bayt, ${fileManifest.entries.length} dosya; depo=${storage.kind}.`);
    console.log("Yedek ve manifest AES-256-GCM ile şifrelendi; anahtar içerikte veya çıktıda yok.");
    if (objectLock) console.log(`S3 Object Lock: ${objectLock.mode}, saklama sonu ${objectLock.retainUntil.toISOString()}.`);
    else console.warn("UYARI: bu FS yedeğine WORM/Object Lock uygulanmadı; offsite ve değiştirilemez kopya kurum tarafından sağlanmalı.");
  } finally {
    // Private temporary directory; removal is best-effort and is not claimed as
    // forensic secure erase on SSD/COW filesystems.
    await rm(work, { recursive: true, force: true });
  }
}

main().catch((error) => {
  console.error("Zamanlanmış yedek başarısız:", error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
