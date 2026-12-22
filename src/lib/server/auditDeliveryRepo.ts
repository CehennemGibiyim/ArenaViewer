import { createHmac } from "node:crypto";
import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import { db } from "@/db";
import { auditDelivery } from "@/db/schema";
import { cefLine } from "@/lib/server/cef";
import { afterAttempt, DELIVERY_BATCH, dueForDelivery, MAX_DELIVERY_ATTEMPTS, siemEvent, signatureHeader, targetUnavailable, type DeliveryStatus } from "@/lib/server/auditDelivery";
import { log } from "@/lib/server/log";
import { canRunDdl } from "./schemaDdl";

/**
 * Denetim → SIEM teslimat deposu (w-audit).
 *
 * Tablo çalışma anında `CREATE TABLE IF NOT EXISTS` ile hazırlanır (mevcut
 * `ensureTrigger()` deseniyle aynı): kurulumda ek geçiş adımı gerekmez.
 */
let tableReady = false;

export async function ensureDeliveryTable() {
  if (tableReady) return;
  // DDL **sahip rolün** işidir (migration). Uygulama rolü şema kuramıyorsa
  // denemeyiz: `42501` istek yolunu kilitliyordu (RLS yazma ölçümünde görüldü).
  if (!(await canRunDdl())) {
    tableReady = true;
    return;
  }
  await db.execute(sql.raw(`CREATE TABLE IF NOT EXISTS audit_delivery (
    id serial PRIMARY KEY,
    audit_id integer,
    payload text NOT NULL,
    status text NOT NULL DEFAULT 'bekliyor',
    attempts integer NOT NULL DEFAULT 0,
    last_error text NOT NULL DEFAULT '',
    last_attempt_at timestamp,
    created_at timestamp NOT NULL DEFAULT now()
  )`));
  await db.execute(sql.raw(`CREATE INDEX IF NOT EXISTS audit_delivery_status_idx ON audit_delivery (status)`));
  tableReady = true;
}

/** Denetim kaydını teslimat kuyruğuna ekler (denetim satırıyla aynı işlemde çağrılır). */
export async function enqueueDelivery(tx: { insert: typeof db.insert }, auditId: number | null, cef: string) {
  await ensureDeliveryTable();
  await tx.insert(auditDelivery).values({ auditId, payload: cef, status: "bekliyor" });
}

export interface DeliveryRun {
  configured: boolean;
  tried: number;
  sent: number;
  failed: number;
  error?: string;
}

/**
 * Kuyruktaki olayları SIEM'e gönderir. `AUDIT_SIEM_URL` yoksa hiçbir şey yapmaz
 * (kuyruk birikir; kayıt kaybolmaz). `AUDIT_SIEM_SECRET` varsa gövde HMAC ile imzalanır.
 * `all`: yöneticinin elle gönderimi — vazgeçilen ve bekleme süresindeki olaylar da denenir.
 *
 * Olay gönderilmeden önce ayrılır; zamanlayıcı ile düğme (ya da iki sunucu) aynı
 * olayı iki kez göndermez. Hedefe ulaşılamıyorsa tur ilk hatada durur.
 */
export async function deliverPending(limit = DELIVERY_BATCH, opts: { all?: boolean } = {}): Promise<DeliveryRun> {
  const url = (process.env.AUDIT_SIEM_URL ?? "").trim();
  if (!url) return { configured: false, tried: 0, sent: 0, failed: 0 };
  await ensureDeliveryTable();
  const open: DeliveryStatus[] = opts.all ? ["bekliyor", "denendi", "vazgecildi"] : ["bekliyor", "denendi"];
  // Reddedilen olaylar sona kalır; bekleme süreleri yenilerini geciktirmez.
  const rows = await db.select().from(auditDelivery).where(inArray(auditDelivery.status, open)).orderBy(asc(auditDelivery.attempts), asc(auditDelivery.id)).limit(limit);
  const now = Date.now();
  const due = opts.all ? rows : rows.filter((r) => dueForDelivery({ status: r.status as DeliveryStatus, attempts: r.attempts }, r.lastAttemptAt, now));
  const secret = process.env.AUDIT_SIEM_SECRET ?? "";
  let sent = 0, failed = 0;
  let lastError = "";

  for (const r of due) {
    const seen = r.lastAttemptAt ? eq(auditDelivery.lastAttemptAt, r.lastAttemptAt) : isNull(auditDelivery.lastAttemptAt);
    const claimed = await db.update(auditDelivery).set({ status: "denendi", lastAttemptAt: new Date() })
      .where(and(eq(auditDelivery.id, r.id), eq(auditDelivery.status, r.status), seen)).returning({ id: auditDelivery.id });
    if (!claimed[0]) continue; // bu sırada başka bir tur aldı

    const body = JSON.stringify({ source: "ArenaViewer", cef: r.payload, auditId: r.auditId });
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (secret) headers["X-Atik-Signature"] = signatureHeader(createHmac("sha256", secret).update(body).digest("hex"));
    let ok = false;
    let err = "";
    let status = 0;
    try {
      const res = await fetch(url, { method: "POST", headers, body, signal: AbortSignal.timeout(10000) });
      ok = res.ok;
      status = res.status;
      if (!ok) err = `HTTP ${res.status}`;
    } catch (e) {
      err = e instanceof Error ? (e.cause instanceof Error ? e.cause.message || e.message : e.message) : String(e);
    }
    const down = !ok && targetUnavailable(status);
    const next = afterAttempt({ attempts: r.attempts }, ok, err, down);
    await db.update(auditDelivery).set({ status: next.status, attempts: next.attempts, lastError: next.lastError, lastAttemptAt: new Date() }).where(eq(auditDelivery.id, r.id));
    if (ok) sent++; else { failed++; lastError = err; }
    if (down) break;
  }
  return { configured: true, tried: sent + failed, sent, failed, ...(lastError ? { error: lastError.slice(0, 300) } : {}) };
}

/**
 * Kuyruğu düzenli boşaltan zamanlayıcı; sunucu açılışında bir kez kurulur.
 * Hata her turda değil, yalnız değiştiğinde günlüğe yazılır.
 */
export function startDeliveryTimer(everyMs = 30_000): void {
  let busy = false;
  let problem = "";
  const tick = async () => {
    if (busy) return;
    busy = true;
    let error = "";
    try {
      let run = await deliverPending();
      while (run.sent === DELIVERY_BATCH) run = await deliverPending(); // birikmiş kuyruk tek turda erisin
      error = run.error ?? "";
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
    } finally {
      busy = false;
    }
    if (error && error !== problem) log().warn("audit", "SIEM teslimatı yapılamıyor; olaylar kuyrukta bekliyor", { error: error.slice(0, 300) });
    if (!error && problem) log().info("audit", "SIEM teslimatı yeniden çalışıyor");
    problem = error;
  };
  setInterval(() => void tick(), everyMs).unref();
}

/** Kuyruk durumu: yönetici ekranı için özet (vazgeçilenler dahil). */
export async function deliveryStats(): Promise<{ pending: number; failed: number; sent: number; abandoned: number; configured: boolean; maxAttempts: number }> {
  await ensureDeliveryTable();
  const rows = await db.select({ status: auditDelivery.status, n: sql<number>`count(*)::int` }).from(auditDelivery).groupBy(auditDelivery.status);
  const count = (s: string) => rows.find((r) => r.status === s)?.n ?? 0;
  return {
    pending: count("bekliyor"),
    failed: count("denendi"),
    sent: count("gonderildi"),
    abandoned: count("vazgecildi"),
    configured: !!process.env.AUDIT_SIEM_URL,
    maxAttempts: MAX_DELIVERY_ATTEMPTS,
  };
}

export { cefLine, siemEvent };
