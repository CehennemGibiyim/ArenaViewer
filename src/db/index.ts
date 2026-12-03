import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { log } from "@/lib/server/log";
import { installTenantGucHooks } from "@/lib/server/tenantContext";

const databaseUrl = process.env.DATABASE_URL;

if (!databaseUrl) {
  // Sık karşılaşılan taze kurulum hatası: `.env` yokken derleme/çalışma burada patlar.
  throw new Error(
    "DATABASE_URL tanımlı değil — `.env` dosyası oluşturulmalı.\n" +
      "  Windows (PowerShell): Copy-Item .env.example .env\n" +
      "  Linux/macOS:          cp .env.example .env\n" +
      "  Ardından veritabanı şemasını uygulayın: npx drizzle-kit push --config=drizzle.config.ts\n" +
      "  Ayrıntı: docs/WINDOWS_KURULUM.md veya README.md (Manuel kurulum)"
  );
}

const globalForDb = globalThis as typeof globalThis & {
  __arenaNextJsPostgresqlPool?: Pool;
};

/**
 * Bağlantı zaman aşımları (saniye).
 *
 * Neden: veritabanı kapalı/yanlış adres olduğunda `pg` varsayılan olarak
 * **süresiz** bekler. Sayfalar (`/`, `/ayna`, `/giris`, `/tercihler`, `/yonetim`)
 * bu yüzden 60 sn+ asılı kalıyordu — tarayıcı «yükleniyor» gösterip 404/hata
 * vermiyordu. Kısa aşımla istek hızla düşer, çağıran `catch` yoluna geçer
 * (ör. `/giris` kurulum ekranını, `/ayna` oturum kapısını gösterir).
 *
 * `DB_CONNECT_TIMEOUT_SECONDS` ile ayarlanabilir (kilitli ağlarda artırılabilir).
 */
const connectTimeout = (() => {
  const raw = Number(process.env.DB_CONNECT_TIMEOUT_SECONDS);
  return Number.isFinite(raw) && raw > 0 ? Math.round(raw) : 5;
})();

export const pool =
  globalForDb.__arenaNextJsPostgresqlPool ??
  new Pool({
    connectionString: databaseUrl,
    // Sunucu seçilemezse (kapalı kapı/güvenlik duvarı) bu süre sonunda hata verir.
    connectionTimeoutMillis: connectTimeout * 1000,
    // Boşta kalan bağlantı PostgreSQL tarafından kapatılmış olabilir: uzun
    // asılı kalmak yerine düşürülür.
    idleTimeoutMillis: 30_000,
    // Tek sorgu asılı kalırsa istek sonsuza kadar beklemesin.
    query_timeout: connectTimeout * 1000,
    statement_timeout: connectTimeout * 2000,
    max: 10,
  });

// Havuz düzeyindeki beklenmeyen hatalar süreci düşürmesin (boşta bağlantı kopması).
export const dbPoolErrorHandlerInstalled = (() => {
  pool.on("error", (e) => {
    log().error("db", "havuz hatası", { error: e instanceof Error ? e.message : String(e) });
  });
  return true;
})();

// Kurum kapsamı bağlantı düzeyinde taşınır (RLS hazırlığı): havuzdan alınan
// bağlantıya `app.org`/`app.mode` yazılır, dönerken temizlenir.
installTenantGucHooks(pool);

if (process.env.NODE_ENV !== "production") {
  globalForDb.__arenaNextJsPostgresqlPool = pool;
}

export const db = drizzle(pool);
