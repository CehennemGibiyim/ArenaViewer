import type { Config } from "drizzle-kit";

/**
 * Yerel geliştirme şeması uygulaması (`node scripts/local-postgres.mjs start`
 * ile açılan gömülü PostgreSQL'e karşı). CI/üretim `drizzle.config.ts` kullanır;
 * bu dosya yalnız 55432 portundaki yerel kopyayı hedefler ve varsayılan olarak
 * DATABASE_URL verilirse onu kullanır.
 */
export default {
  dialect: "postgresql",
  schema: "./src/db/schema.ts",
  dbCredentials: {
    url: process.env.DATABASE_URL ?? "postgresql://postgres:postgres@127.0.0.1:55432/app_db",
  },
} satisfies Config;
