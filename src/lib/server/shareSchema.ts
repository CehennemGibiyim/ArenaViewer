import { sql } from "drizzle-orm";
import { db } from "@/db";
import { markDbDown } from "./dbGuard";
import { canRunDdl } from "./schemaDdl";

/**
 * `share_links.max_access_count` sütununu talep üzerine hazırlar (f-share:
 * link başına azami görüntüleme sayısı). `ldapSchema.ts` deseni: DDL yalnız
 * sahip rolde çalışır; uygulama rolü şema kuramıyorsa kolon migration ile
 * gelmiş varsayılır ve akış kilitlenmez. Sütun yoksa sorgular açık hatayla
 * düşer — sessizce sınırsız bağlantıya dönülmez.
 */
let ready = false;
let failing = false;

export async function ensureShareColumns(): Promise<boolean> {
  if (ready) return true;
  if (failing) return false;
  if (!(await canRunDdl())) {
    ready = true;
    return true;
  }
  try {
    await db.execute(sql.raw(`ALTER TABLE share_links ADD COLUMN IF NOT EXISTS max_access_count integer`));
    ready = true;
    return true;
  } catch (e) {
    markDbDown(e);
    failing = true;
    return false;
  }
}

/** Test/geri yükleme için hazırlık durumunu sıfırlar. */
export function resetShareColumnsState(): void {
  ready = false;
  failing = false;
}
