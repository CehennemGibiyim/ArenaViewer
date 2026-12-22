/**
 * a-notify — push aboneliği deposu (PostgreSQL).
 *
 * Tablo `push_subscriptions` şemadadır (`src/db/schema.ts`); yükseltilmemiş
 * kurulumda ilk kullanımda açılır. Tablo yoksa ve DDL yetkisi de yoksa abonelik
 * yazılmaz ve uç bunu **açıkça** söyler (`ddl-yok`).
 *
 * Güvenlik/gizlilik kararları:
 *  - `endpoint` push servisinin kişiye özel adresidir: **bearer sırdır**.
 *    Veritabanında AES-GCM ile şifreli tutulur (`encryptText`), API yanıtında
 *    hiç dönmez; denetime yalnız 12 hex `tag` yazılır.
 *  - `auth` sırrı ve `p256dh` de şifrelenir (cihaz anahtarı ele geçerse
 *    abonelik taklit edilebilir).
 *  - Aynı uç yeniden abone olunursa satır güncellenir (yinelenen satır yok).
 *  - Dolgu: kullanıcı başına `PUSH_MAX_PER_USER`; sınır aşılırsa **en eski**
 *    satır düşer (yeni cihaz sessizce reddedilmez).
 */
import { sql } from "drizzle-orm";
import { ensureTable } from "./schemaDdl";
import { decryptText, encryptText, UNREADABLE_TEXT } from "./crypto";
import { PUSH_MAX_PER_USER, summarySubscriptions, type PushSubscriptionView } from "@/lib/pushAlerts";

let tableReady = false;
let dbRef: typeof import("@/db")["db"] | null = null;

async function db() {
  if (!dbRef) dbRef = (await import("@/db")).db;
  return dbRef;
}

export async function ensurePushTable(): Promise<boolean> {
  if (tableReady) return true;
  tableReady = await ensureTable("push_subscriptions", [
    `CREATE TABLE IF NOT EXISTS push_subscriptions (
    id serial PRIMARY KEY,
    user_id integer NOT NULL,
    username text NOT NULL DEFAULT '',
    org text NOT NULL DEFAULT '',
    tag text NOT NULL,
    endpoint_enc text NOT NULL,
    p256dh_enc text NOT NULL,
    auth_enc text NOT NULL,
    label text NOT NULL DEFAULT '',
    key_fp text NOT NULL DEFAULT '',
    created_at timestamp NOT NULL DEFAULT now(),
    last_ok_at timestamp NULL,
    fail_count integer NOT NULL DEFAULT 0,
    dead_at timestamp NULL
  )`,
    `CREATE UNIQUE INDEX IF NOT EXISTS push_subscriptions_tag_idx ON push_subscriptions (tag)`,
    `CREATE INDEX IF NOT EXISTS push_subscriptions_user_idx ON push_subscriptions (user_id)`,
  ]);
  return tableReady;
}

export interface StoredSubscription {
  id: number;
  userId: number;
  username: string;
  org: string;
  tag: string;
  endpoint: string;
  p256dh: string;
  auth: string;
  label: string;
  keyFp: string;
  createdAt: Date;
  lastOkAt: Date | null;
  failCount: number;
  deadAt: Date | null;
}

/** Satırı çözer. Bozuk/şifresi çözülemeyen satır **atlanır** (tek satır tüm gönderimi düşürmez). */
function decodeRow(r: Record<string, unknown>): StoredSubscription | null {
  try {
    // `decryptText` anahtar halkada yoksa istisna atmaz, işaret metni döndürür;
    // o metin uç adresi sanılıp gönderim denenmesin.
    const secrets = [r.endpoint_enc, r.p256dh_enc, r.auth_enc].map((v) => decryptText(String(v)));
    if (secrets.some((v) => v === UNREADABLE_TEXT)) return null;
    return {
      id: Number(r.id),
      userId: Number(r.user_id),
      username: String(r.username ?? ""),
      org: String(r.org ?? ""),
      tag: String(r.tag ?? ""),
      endpoint: secrets[0]!,
      p256dh: secrets[1]!,
      auth: secrets[2]!,
      label: String(r.label ?? ""),
      keyFp: String(r.key_fp ?? ""),
      createdAt: new Date(String(r.created_at)),
      lastOkAt: r.last_ok_at ? new Date(String(r.last_ok_at)) : null,
      failCount: Number(r.fail_count ?? 0),
      deadAt: r.dead_at ? new Date(String(r.dead_at)) : null,
    };
  } catch {
    return null;
  }
}

export interface SaveSubscriptionInput {
  userId: number;
  username: string;
  org: string;
  tag: string;
  endpoint: string;
  p256dh: string;
  auth: string;
  label: string;
  keyFp: string;
}

/**
 * Aboneliği yazar (aynı `tag` varsa uç/anahtarları tazeler, ölü işaretini
 * kaldırır). Kullanıcı sınırı aşılırsa en eski **ölü olmayan** satır silinir.
 * Dönen: `"yazildi" | "tazelendi" | "ddl-yok" | "hata"`.
 */
export async function saveSubscription(input: SaveSubscriptionInput): Promise<"yazildi" | "tazelendi" | "ddl-yok" | "hata"> {
  if (!(await ensurePushTable())) return "ddl-yok";
  const d = await db();
  try {
    const enc = (v: string) => encryptText(v);
    const existing = await d.execute(sql`
      select id from push_subscriptions where tag = ${input.tag} limit 1
    `);
    const rows = existing.rows as Array<{ id: number }>;
    if (rows[0]) {
      await d.execute(sql`
        update push_subscriptions set
          user_id = ${input.userId}, username = ${input.username}, org = ${input.org},
          endpoint_enc = ${enc(input.endpoint)}, p256dh_enc = ${enc(input.p256dh)},
          auth_enc = ${enc(input.auth)}, label = ${input.label}, key_fp = ${input.keyFp},
          fail_count = 0, dead_at = null
        where tag = ${input.tag}
      `);
      return "tazelendi";
    }
    await d.execute(sql`
      insert into push_subscriptions
        (user_id, username, org, tag, endpoint_enc, p256dh_enc, auth_enc, label, key_fp)
      values
        (${input.userId}, ${input.username}, ${input.org}, ${input.tag},
         ${enc(input.endpoint)}, ${enc(input.p256dh)}, ${enc(input.auth)},
         ${input.label}, ${input.keyFp})
    `);
    // Sınır: en eski canlı satırı düşür (yeni cihaz reddedilmesin).
    await d.execute(sql`
      delete from push_subscriptions
      where user_id = ${input.userId} and id not in (
        select id from push_subscriptions
        where user_id = ${input.userId} and dead_at is null
        order by created_at desc limit ${PUSH_MAX_PER_USER}
      )
    `);
    return "yazildi";
  } catch (e) {
    console.error("push aboneliği yazılamadı:", e);
    return "hata";
  }
}

/** Kullanıcının (ölü olmayan) abonelikleri — gönderim için, uç adresleriyle. */
export async function liveSubscriptionsForUser(userId: number): Promise<StoredSubscription[]> {
  if (!(await ensurePushTable())) return [];
  const d = await db();
  try {
    const r = await d.execute(sql`
      select * from push_subscriptions
      where user_id = ${userId} and dead_at is null
      order by created_at desc limit ${PUSH_MAX_PER_USER}
    `);
    return (r.rows as Array<Record<string, unknown>>).map(decodeRow).filter((x): x is StoredSubscription => x !== null);
  } catch {
    return [];
  }
}

/** Gönderilecek tüm canlı abonelikler (olay başına tek sorgu). */
export async function liveSubscriptions(limit = 500): Promise<StoredSubscription[]> {
  if (!(await ensurePushTable())) return [];
  const d = await db();
  try {
    const r = await d.execute(sql`
      select * from push_subscriptions where dead_at is null order by id asc limit ${limit}
    `);
    return (r.rows as Array<Record<string, unknown>>).map(decodeRow).filter((x): x is StoredSubscription => x !== null);
  } catch {
    return [];
  }
}

/** Başarılı gönderim izi. Sessiz: telemetri gönderimi bozmaz. */
export async function markDelivered(tag: string, now: Date = new Date()): Promise<void> {
  try {
    const d = await db();
    await d.execute(sql`
      update push_subscriptions set last_ok_at = ${now.toISOString()}, fail_count = 0 where tag = ${tag}
    `);
  } catch { /* yutulur */ }
}

/** Başarısız gönderim: sayaç artar; `dead` ise abonelik kapatılır (404/410). */
export async function markFailed(tag: string, opts: { dead: boolean; now?: Date }): Promise<void> {
  try {
    const d = await db();
    const now = (opts.now ?? new Date()).toISOString();
    if (opts.dead) {
      await d.execute(sql`update push_subscriptions set dead_at = ${now} where tag = ${tag}`);
      return;
    }
    await d.execute(sql`update push_subscriptions set fail_count = fail_count + 1 where tag = ${tag}`);
  } catch { /* yutulur */ }
}

/** Kullanıcı kendi aboneliğini siler. */
export async function removeSubscription(userId: number, tag: string): Promise<boolean> {
  if (!(await ensurePushTable())) return false;
  const d = await db();
  try {
    const r = await d.execute(sql`delete from push_subscriptions where user_id = ${userId} and tag = ${tag}`);
    return (r.rowCount ?? 0) > 0;
  } catch {
    return false;
  }
}

/** Kullanıcının abonelik görünümü (uç adresi yok). */
export async function listSubscriptions(userId: number): Promise<PushSubscriptionView[]> {
  if (!(await ensurePushTable())) return [];
  const d = await db();
  try {
    const r = await d.execute(sql`
      select tag, created_at, last_ok_at, fail_count, dead_at, label from push_subscriptions
      where user_id = ${userId} order by created_at desc
    `);
    return (r.rows as Array<Record<string, unknown>>).map((x) => ({
      tag: String(x.tag ?? ""),
      createdAt: new Date(String(x.created_at)).toISOString(),
      lastOkAt: x.last_ok_at ? new Date(String(x.last_ok_at)).toISOString() : null,
      failCount: Number(x.fail_count ?? 0),
      host: "",
      label: String(x.label ?? ""),
    }));
  } catch {
    return [];
  }
}

/** Kurum/panel sayaçları: ölü abonelik "kayıt var" gibi görünmez. */
export async function subscriptionSummary(): Promise<{ total: number; active: number; dead: number; failing: number }> {
  if (!(await ensurePushTable())) return summarySubscriptions([]);
  const d = await db();
  try {
    const r = await d.execute(sql`select dead_at, fail_count from push_subscriptions`);
    return summarySubscriptions((r.rows as Array<{ dead_at: string | null; fail_count: number }>).map((x) => ({
      deadAt: x.dead_at ? String(x.dead_at) : null,
      failCount: Number(x.fail_count ?? 0),
    })));
  } catch {
    return summarySubscriptions([]);
  }
}

/** Ölü abonelikleri temizler (bakım işi). */
export async function purgeDead(olderThanDays = 30): Promise<number> {
  if (!(await ensurePushTable())) return 0;
  const d = await db();
  try {
    const since = new Date(Date.now() - olderThanDays * 86_400_000).toISOString();
    const r = await d.execute(sql`delete from push_subscriptions where dead_at is not null and dead_at < ${since}`);
    return r.rowCount ?? 0;
  } catch {
    return 0;
  }
}

/** Kullanıcının canlı abonelik sayısı (panel). */
export async function countForUser(userId: number): Promise<number> {
  if (!(await ensurePushTable())) return 0;
  const d = await db();
  try {
    const r = await d.execute(sql`select count(*)::int as n from push_subscriptions where user_id = ${userId} and dead_at is null`);
    return Number((r.rows as Array<{ n: number }>)[0]?.n ?? 0);
  } catch {
    return 0;
  }
}
