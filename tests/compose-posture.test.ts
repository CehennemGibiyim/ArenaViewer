/**
 * `docker-compose.yml` üretim postürünü koruyor mu?
 *
 * Neden: RLS'in tek koruması doğru **rol ayrımıdır** — uygulama tablo sahibi ya
 * da süper kullanıcı ile bağlanırsa Postgres politikayı atlar (sessiz kayıp).
 * Compose dosyası kolayca "postgres:" ile geri dönebilir; bu test onu yakalar.
 *
 * Statik metin denetimi bilinçli: YAML ayrıştırıcı yeni bağımlılık olurdu ve
 * asıl sözleşme "hangi değerler var" sorusudur.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

let failed = 0;
const ok = (cond: boolean, msg: string) => {
  if (cond) console.log(`PASS ${msg}`);
  else { failed++; console.error(`FAIL ${msg}`); }
};

const root = join(__dirname, "..");
const compose = readFileSync(join(root, "docker-compose.yml"), "utf8");
const dockerfile = readFileSync(join(root, "Dockerfile"), "utf8");
const roleScript = readFileSync(join(root, "scripts", "docker", "init-app-role.mjs"), "utf8");

/** Servis bloğunu kabaca çıkarır (girinti tabanlı; YAML bağımlılığı olmadan). */
function serviceBlock(name: string): string {
  const lines = compose.split("\n");
  const start = lines.findIndex((l) => new RegExp(`^ {2}${name}:\\s*$`).test(l));
  if (start < 0) return "";
  const out: string[] = [];
  for (let i = start + 1; i < lines.length; i++) {
    const l = lines[i]!;
    if (/^ {2}[A-Za-z][\w-]*:\s*$/.test(l)) break; // bir sonraki servis
    out.push(l);
  }
  return out.join("\n");
}

const app = serviceBlock("app");
const migrate = serviceBlock("migrate");
const dbInit = serviceBlock("db-init");

ok(app.length > 0, "compose: app servisi tanımlı");
ok(migrate.length > 0, "compose: migrate servisi tanımlı");
ok(dbInit.length > 0, "compose: db-init servisi tanımlı");

// 1) Uygulama bağlantısı sahip olmayan rolle.
ok(!/DATABASE_URL:\s*postgresql:\/\/postgres:/.test(app),
  "app: bağlantı 'postgres' (sahip) roluyle DEĞİL");
ok(/DATABASE_URL:\s*postgresql:\/\/\$\{APP_DB_ROLE:-arena_app\}/.test(app),
  "app: bağlantı APP_DB_ROLE (varsayılan arena_app) ile");
ok(/TENANT_RLS:\s*force/.test(app), "app: TENANT_RLS=force");
ok(/RLS_STRICT_START:\s*"1"/.test(app), "app: RLS_STRICT_START=1 (yanlış rolde açılış reddi)");
ok(/command:\s*\["npm",\s*"start"\]/.test(app.replace(/\s+/g, " ").replace(/\[ /g, "[")) ||
  /command:\s*\["npm", "start"\]/.test(app), "app: DDL çalıştırmıyor (yalnız npm start)");

// 2) Kurulum sırası: db-init → migrate → app.
ok(/db-init:[\s\S]*?condition:\s*service_completed_successfully/.test(migrate),
  "migrate: db-init tamamlanmasını bekler");
ok(/migrate:[\s\S]*?condition:\s*service_completed_successfully/.test(app),
  "app: migrate tamamlanmasını bekler");

// 3) Şema + RLS politikası sahip rolle kurulur, denetim uygulama roluyle.
ok(/drizzle-kit push/.test(migrate), "migrate: şemayı uygular");
ok(/scripts\/rls-setup\.ts/.test(migrate), "migrate: RLS politikasını kurar ve denetler");
ok(/DATABASE_URL_OWNER:/.test(migrate), "migrate: DDL için sahip bağlantısı ayrı");
ok(/DATABASE_URL_OWNER:/.test(dbInit), "db-init: rol kurulumu sahip bağlantısıyla");

// 4) Rol betiği atlayan yetkileri kapatır.
ok(/nosuperuser nobypassrls/.test(roleScript), "rol betiği: NOSUPERUSER NOBYPASSRLS");
ok(/rolsuper as s, rolbypassrls as b/.test(roleScript), "rol betiği: kurulum sonrası doğrular");
ok(/alter default privileges/.test(roleScript), "rol betiği: sonraki tablolar için varsayılan haklar");

// 5) İmaj kurulum betiklerini içerir (compose içinde çalışabilsin).
ok(/scripts\/rls-setup\.ts/.test(dockerfile), "Dockerfile: rls-setup.ts imajda");
ok(/scripts\/docker/.test(dockerfile), "Dockerfile: rol kurulum betikleri imajda");
ok(/src\/lib\/tenantRlsSql\.ts/.test(dockerfile), "Dockerfile: politika SQL'inin tek kaynağı imajda");

if (failed > 0) { console.error(`\n${failed} compose postür testi başarısız`); process.exit(1); }
console.log("\nDocker compose postürü (rol ayrımı + FORCE + sıkı açılış) korunuyor");
