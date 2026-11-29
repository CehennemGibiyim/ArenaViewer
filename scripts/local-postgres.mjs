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

async function loadEmbedded() {
  try {
    const mod = await import("embedded-postgres");
    return mod.default ?? mod;
  } catch {
    console.error(
      "embedded-postgres bulunamadı. Kurulum: npm install --no-save embedded-postgres\n" +
        "Alternatif: kendi PostgreSQL'inizi çalıştırıp DATABASE_URL verin.",
    );
    process.exit(2);
  }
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
