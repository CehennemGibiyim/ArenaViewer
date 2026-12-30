/**
 * `reports.findings_reason_class` sütununun **çalışma anında** hazırlanması (r-review).
 *
 * `ensureReportLinksColumn` ile aynı desen: eski kurulumlar `drizzle-kit push`
 * çalıştırmadan güncellenir; DDL yalnız şema sahibi rolde denenir
 * (`canRunDdl`), yetki yoksa `false` döner ve çağıran dürüstçe davranır.
 */
import { canRunDdl } from "./schemaDdl";

let ready = false;

export async function ensureReportReasonClassColumn(): Promise<boolean> {
  if (ready) return true;
  if (!(await canRunDdl())) return false;
  try {
    const { db } = await import("@/db");
    const { sql } = await import("drizzle-orm");
    await db.execute(sql.raw(`ALTER TABLE reports ADD COLUMN IF NOT EXISTS findings_reason_class jsonb NOT NULL DEFAULT '{}'::jsonb`));
    ready = true;
    return true;
  } catch {
    return false;
  }
}

/** Test/geri alma: önbelleği sıfırlar (şema değiştiyse yeniden ölçülür). */
export function resetReportReasonClassCache(): void {
  ready = false;
}
