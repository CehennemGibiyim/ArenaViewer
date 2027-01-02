/**
 * Bildirim okundu kayıtları (a-notify): kullanıcı başına "gördü" işareti.
 *
 * Tablo çalışma anında `CREATE TABLE IF NOT EXISTS` ile hazırlanır (repo
 * desenleriyle aynı). Okundu, ack'ten ayrı bir sınıftır: ack klinik kapanış
 * döngüsünün kanıtıdır; okundu yalnız görüntüleme işaretidir ve rozetleri
 * değiştirmez.
 */
import { sql } from "drizzle-orm";
import { db } from "@/db";
import type { TenantScope } from "@/lib/tenant";
import { ensureTable } from "./schemaDdl";

/** Kapsamın kurum anahtarı (read kayıtlarında ilişki için; izolasyon kapalıysa ""). */
export function scopeOrg(scope: TenantScope): string {
  return scope.mode === "org" ? scope.org : "";
}

async function ensureReadsTable(): Promise<boolean> {
  return ensureTable("notification_reads", [
    `CREATE TABLE IF NOT EXISTS notification_reads (
       notification_id integer NOT NULL,
       user_id integer NOT NULL,
       org text NOT NULL DEFAULT '',
       read_at timestamptz NOT NULL DEFAULT now(),
       PRIMARY KEY (notification_id, user_id)
     )`,
  ], "org");
}

export interface MarkReadResult {
  /** Kayda ilk kez yazıldı mı? (ikinci işaretleme tekrar denetim üretmez) */
  first: boolean;
  /** Kayıt gerçekten yazıldı mı? (tablo açılamazsa false — sessiz başarı yok) */
  stored: boolean;
}

/** Bildirimi kullanıcı için okundu işaretler (idempotent). */
export async function markNotificationRead(
  notificationId: number,
  userId: number,
  org: string,
): Promise<MarkReadResult> {
  if (!(await ensureReadsTable())) return { first: false, stored: false };
  const res = await db.execute(sql`
    insert into notification_reads (notification_id, user_id, org)
    values (${notificationId}, ${userId}, ${org})
    on conflict (notification_id, user_id) do nothing
    returning notification_id`);
  const rows = (res as unknown as { rows?: unknown[] }).rows ?? [];
  return { first: rows.length > 0, stored: true };
}

/** Verilen bildirimlerden kullanıcının okudukları (id → okuma zamanı). */
export async function notificationReadsFor(
  userId: number,
  ids: readonly number[],
): Promise<Map<number, Date>> {
  const out = new Map<number, Date>();
  const clean = [...new Set(ids.filter((n) => Number.isInteger(n) && n > 0))];
  if (clean.length === 0) return out;
  if (!(await ensureReadsTable())) return out;
  const res = await db.execute(sql`
    select notification_id, read_at from notification_reads
    where user_id = ${userId}
      and notification_id in (${sql.join(clean.map((n) => sql`${n}`), sql`, `)})`);
  const rows = (res as unknown as { rows?: { notification_id: number; read_at: Date | string }[] }).rows ?? [];
  for (const r of rows) {
    const d = r.read_at instanceof Date ? r.read_at : new Date(r.read_at);
    if (!Number.isNaN(d.getTime())) out.set(Number(r.notification_id), d);
  }
  return out;
}
