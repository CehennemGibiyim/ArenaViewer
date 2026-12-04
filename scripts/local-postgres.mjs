/**
 * Yerel geliştirme/test için gömülü PostgreSQL yöneticisi.
 *
 * Neden: entegrasyon testleri (`test:auth-integration`, kapanış döngüsü gibi
 * veritabanına dokunan akışlar) gerçek bir PostgreSQL ister. Geliştirici
 * makinesinde sunucu kurulu olmayabilir; bu betik kullanıcı dizininde taşınabilir
 * bir PostgreSQL indirip çalıştırır. Üretimde KULLANILMAZ — üretimde yönetilen
 * PostgreSQL (veya `docker compose`) kullanın.
 *
 * Kullanım:
 *   node scripts/local-postgres.mjs start     # başlat (gerekirse ilk kurulum)
 *   node scripts/local-postgres.mjs status    # çalışıyor mu
 *   node scripts/local-postgres.mjs stop      # durdur (veri korunur)
 *   node scripts/local-postgres.mjs reset     # durdur + veriyi sil
 *
 * Varsayılan bağlantı: postgresql://postgres:postgres@127.0.0.1:55432/app_db
 * (55432 seçildi ki kurulu bir PostgreSQL'in 5432'siyle çakışmasın.)
 */
import { fileURLToPath } from "node:url";
import path from "node:path";
import fs from "node:fs";

const PORT = Number(process.env.LOCAL_PG_PORT ?? 55432);
const DATA_DIR = process.env.LOCAL_PG_DIR ?? path.join(process.cwd(), ".localdb", "pgdata");
const DB_NAME = process.env.LOCAL_PG_DB ?? "app_db";
const CONNECTION = `postgresql://postgres:postgres@127.0.0.1:${PORT}/${DB_NAME}`;

/**
 * `embedded-postgres` **proje bağımlılığı değildir** — CI'da PostgreSQL servisi
 * var, her kurulumda ~60 MB sunucu ikilisi indirmeyi istemiyoruz. Bu yüzden
 * kendi "vendor" klasörüne kurulur: `.localdb/vendor/node_modules`.
 *
 * Neden proje `node_modules`'una değil: `npm install` (bağımlılık güncellemesi,
 * `npm ci`) proje ağacını budar ve `--no-save` ile kurulmuş paketi **siler**.
 * Yaşandı: sunucu çalışırken `plpgsql.so` silindi, her `CREATE FUNCTION ...
 * LANGUAGE plpgsql` çağrısı `58P01 could not access file "plpgsql"` verdi ve
 * hata denetim yazımının derinliğinde göründü. Vendor klasörü `.localdb/`
 * altında (git dışı) olduğu için proje kurulumlarından etkilenmez.
 */
const VENDOR_DIR = path.join(path.dirname(DATA_DIR), "vendor");
let vendorInstallAttempted = false;

async function importVendor() {
  try {
    const { createRequire } = await import("node:module");
    const req = createRequire(path.join(VENDOR_DIR, "index.js"));
    const mod = req("embedded-postgres");
    return mod?.default ?? mod;
  } catch {
    return null;
  }
}

async function importProject() {
  try {
    const mod = await import("embedded-postgres");
    return mod.default ?? mod;
  } catch {
    return null;
  }
}

async function loadEmbedded() {
  const vendored = await importVendor();
  if (vendored) return vendored;
  if (!vendorInstallAttempted) {
    vendorInstallAttempted = true;
    console.log(`embedded-postgres yok; ${VENDOR_DIR} içine kuruluyor (bir kez)…`);
    const { spawnSync } = await import("node:child_process");
    const res = spawnSync(
      "npm",
      ["install", "--prefix", VENDOR_DIR, "--no-save", "--no-audit", "--no-fund", "embedded-postgres"],
      { stdio: "inherit", env: { ...process.env, npm_config_audit: "false", npm_config_fund: "false" } },
    );
    if (res.status === 0) {
      const retry = await importVendor();
      if (retry) return retry;
    }
  }
  // Son çare: proje ağacındaki kopya (eski kurulumlar).
  const legacy = await importProject();
  if (legacy) {
    console.warn(
      "UYARI embedded-postgres proje node_modules'undan kullanılıyor; " +
        "`npm install` bunu silebilir. Önerilen: `npm run db:local` (vendor klasörünü kendisi kurar).",
    );
    return legacy;
  }
  console.error(
    "embedded-postgres kurulamadı. Elle: npm install --prefix .localdb/vendor --no-save embedded-postgres\n" +
      "Alternatif: kendi PostgreSQL'inizi çalıştırıp DATABASE_URL verin.",
  );
  process.exit(2);
}

async function makePg() {
  const EmbeddedPostgres = await loadEmbedded();
  return new EmbeddedPostgres({
    databaseDir: DATA_DIR,
    user: "postgres",
    password: "postgres",
    port: PORT,
    persistent: true,
  });
}

const STARTED = path.join(DATA_DIR, "PG_VERSION");

/**
 * Sunucu açıldıktan sonra `plpgsql` gerçekten çalışıyor mu? (Paylaşımlı
 * kütüphane eksikse `CREATE FUNCTION ... LANGUAGE plpgsql` `58P01` verir ve bu
 * hata uygulamanın derinliklerinde görünür.) Sessizce geçmeyiz.
 */
async function plpgsqlProbe(quiet = false) {
  let Client;
  try {
    ({ Client } = await import("pg"));
  } catch {
    return; // pg yoksa ölçüm atlanır (uygulama zaten kurulu olmalı)
  }
  const c = new Client({ connectionString: CONNECTION });
  try {
    await c.connect();
    await c.query("create or replace function pg_temp.probe() returns int as $$ begin return 1; end; $$ language plpgsql");
    await c.query("drop function pg_temp.probe()");
    if (quiet) console.log("plpgsql: TAMAM");
  } catch (e) {
    console.warn(
      `UYARI plpgsql çalışmıyor (${e?.code ?? "?"}: ${e?.message ?? e}). ` +
        "Genelde `npm install` embedded-postgres ikililerini silmiştir: " +
        "`npm install --no-save embedded-postgres` sonrası sunucuyu yeniden başlatın.",
    );
  } finally {
    await c.end().catch(() => undefined);
  }
}

async function start() {
  const pg = await makePg();
  const fresh = !fs.existsSync(STARTED);
  if (fresh) {
    console.log(`İlk kurulum: ${DATA_DIR}`);
    await pg.initialise();
  }
  await pg.start();
  try {
    await pg.createDatabase(DB_NAME);
    console.log(`Veritabanı oluşturuldu: ${DB_NAME}`);
  } catch {
    /* zaten var */
  }
  await plpgsqlProbe();
  console.log(`HAZIR  ${CONNECTION}`);
  console.log("Durdurmak için: node scripts/local-postgres.mjs stop");
  // Süreç açık kalsın: Ctrl-C / SIGTERM ile düzgün kapanır.
  const stop = async () => {
    try {
      await pg.stop();
    } finally {
      process.exit(0);
    }
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
  // Sunucu süreci çocuk olarak yaşadığı için ana süreç beklemeli.
  await new Promise(() => {});
}

async function stop() {
  const pg = await makePg();
  await pg.stop().catch(() => {});
  console.log("Durduruldu.");
}

async function status() {
  if (!fs.existsSync(STARTED)) {
    console.log("Kurulu değil (veri dizini yok). `start` ile kurulur.");
    return;
  }
  try {
    const net = await import("node:net");
    await new Promise((resolve, reject) => {
      const s = net.connect(PORT, "127.0.0.1");
      s.once("connect", () => { s.destroy(); resolve(); });
      s.once("error", reject);
      s.setTimeout(1500, () => { s.destroy(); reject(new Error("timeout")); });
    });
    console.log(`ÇALIŞIYOR  ${CONNECTION}`);
    await plpgsqlProbe(true);
  } catch {
    console.log("DURDU (veri korunuyor). `start` ile başlatın.");
  }
}

async function reset() {
  await stop();
  fs.rmSync(DATA_DIR, { recursive: true, force: true });
  console.log("Veri silindi.");
}

const cmd = process.argv[2] ?? "status";
const main = { start, stop, status, reset }[cmd];
if (!main) {
  console.error(`Bilinmeyen komut: ${cmd} (start|stop|status|reset)`);
  process.exit(2);
}
// Doğrudan çalıştırıldığında (import edilerek kullanılmaz) komutu yürüt.
if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  await main();
}
export { CONNECTION, PORT, DB_NAME };
