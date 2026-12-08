import { eq, like } from "drizzle-orm";
import { db } from "@/db";
import { appSettings } from "@/db/schema";

export async function getSetting(key: string, fallback = ""): Promise<string> {
  const r = await db.select().from(appSettings).where(eq(appSettings.key, key)).limit(1);
  return r[0]?.value ?? fallback;
}

export async function setSetting(key: string, value: string): Promise<void> {
  await db.insert(appSettings).values({ key, value }).onConflictDoUpdate({ target: appSettings.key, set: { value } });
}

/** Ayarı siler (kurum yamasını kaldırıp üst katmana dönmek için). */
export async function deleteSetting(key: string): Promise<void> {
  await db.delete(appSettings).where(eq(appSettings.key, key));
}

/** Verilen ön ekle başlayan ayar **anahtarları** (değer okunmaz). */
export async function listSettingKeys(prefix: string): Promise<string[]> {
  const rows = await db
    .select({ key: appSettings.key })
    .from(appSettings)
    .where(like(appSettings.key, `${prefix}%`))
    .limit(500);
  // `LIKE` joker karakterleri (alt çizgi) kurum kodunda geçebilir: ön eki
  // **birebir** doğrula, fazla satırı ele (sessiz genişleme olmasın).
  return rows.map((r) => r.key).filter((k) => k.startsWith(prefix));
}

export function isHttpUrl(s: string): boolean {
  try {
    const u = new URL(s);
    return u.protocol === "http:" || u.protocol === "https:";
  } catch {
    return false;
  }
}
