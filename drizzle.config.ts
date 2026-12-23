import { defineConfig } from "drizzle-kit";

// Şema (DDL) tablo sahibinin işidir. Önerilen kurulumda uygulama sahip olmayan bir
// rolle bağlanır (`DATABASE_URL`) ve tablo açamaz; bu yüzden önce sahip bağlantısı
// (`DATABASE_URL_OWNER`) kullanılır. İkisi de yoksa yerel varsayılana düşer.
// Kullanım: npx drizzle-kit push --config=drizzle.config.ts && npm run db:check
export default defineConfig({
  dialect: "postgresql",
  schema: "./src/db/schema.ts",
  dbCredentials: {
    url: process.env.DATABASE_URL_OWNER || process.env.DATABASE_URL || "postgresql://postgres:postgres@127.0.0.1:5432/app_db",
  },
});
