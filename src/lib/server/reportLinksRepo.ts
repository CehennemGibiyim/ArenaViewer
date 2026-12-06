/**
 * `reports.finding_links` sütununun **çalışma anında** hazırlanması (r-link).
 *
 * Neden ayrı modül: eski kurulumlar `drizzle-kit push` çalıştırmadan güncellenir;
 * sütun yoksa rapor okuma (`select *`) düşer. DDL yalnız **şema sahibi** rolün
 * işidir (`canRunDdl`); yetki yoksa denemeyiz ve çağıran `false` alır — bu durumda
 * migration kurumun sorumluluğundadır (dürüst hata, sessiz varsayım yok).
 */
import { canRunDdl } from "./schemaDdl";

let ready = false;

export async function ensureReportLinksColumn(): Promise<boolean> {
  if (ready) return true;
  if (!(await canRunDdl())) return false;
  try {
    const { db } = await import("@/db");
    const { sql } = await import("drizzle-orm");
    await db.execute(sql.raw(`ALTER TABLE reports ADD COLUMN IF NOT EXISTS finding_links jsonb NOT NULL DEFAULT '[]'::jsonb`));
    ready = true;
    return true;
  } catch {
    return false;
  }
}

/** Test/geri alma: önbelleği sıfırlar (şema değiştiyse yeniden ölçülür). */
export function resetReportLinksCache(): void {
  ready = false;
}
