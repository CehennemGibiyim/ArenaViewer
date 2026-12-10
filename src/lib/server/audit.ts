import { createHash } from "node:crypto";
import dgram from "node:dgram";
import { cefLine } from "@/lib/server/cef";
import { log } from "@/lib/server/log";

export { cefLine };
import { asc, desc, sql } from "drizzle-orm";
import { db } from "@/db";
import { enqueueDelivery } from "@/lib/server/auditDeliveryRepo";
import { auditLogs } from "@/db/schema";
import { metricsRegistry } from "@/lib/metricsRegistry";
import { canRunDdl } from "./schemaDdl";

/**
 * Hash zincirli denetim kaydı: her satır, bir önceki satırın hash'ini içerir.
 * Satırlar veritabanı tetikleyicisiyle değiştirilemez/silinemez; zincir `verifyChain` ile doğrulanır.
 * Not: veritabanı yöneticisi tetikleyiciyi kaldırabilir — zincir bu durumda değişikliği ortaya çıkarır.
 */
let triggerReady = false;

async function ensureTrigger() {
  if (triggerReady) return;
  // Bir kez denenir; başarısızlık istek yolunu kilitlemez (audit yazımı
  // sürer, zincir kurcalamayı yine ortaya çıkarır).
  triggerReady = true;

  // 1) ÖLÇ: trigger zaten kurulu mu? Kuruluysa hiç DDL denenmez.
  //    (Ölçüldü: gereksiz `CREATE OR REPLACE` her istekte DDL deniyordu;
  //    yerel/dev PostgreSQL'de `plpgsql` paylaşımlı kütüphanesi eksikse
  //    istek `58P01` ile düşüyordu.)
  try {
    const probe = await db.execute(
      sql`select 1 from pg_trigger where tgname = 'audit_logs_guard' and tgrelid = to_regclass('public.audit_logs') limit 1`
    );
    const rows = (probe as unknown as { rows?: unknown[] }).rows ?? [];
    if (rows.length > 0) return;
  } catch {
    return; // ölçemiyorsak DDL denemeyiz
  }

  // 2) YETKİ: append-only trigger'ı **sahip rol** kurar (migration).
  if (!(await canRunDdl())) return;

  // 3) KUR: başarısızlık günlüğe yazılır, istek düşmez.
  try {
    await db.execute(
      sql.raw(`CREATE OR REPLACE FUNCTION audit_logs_immutable() RETURNS trigger AS $$ BEGIN RAISE EXCEPTION 'audit_logs yalnızca eklemeye açıktır'; END; $$ LANGUAGE plpgsql`)
    );
    await db.execute(sql.raw(`DROP TRIGGER IF EXISTS audit_logs_guard ON audit_logs`));
    await db.execute(
      sql.raw(`CREATE TRIGGER audit_logs_guard BEFORE UPDATE OR DELETE ON audit_logs FOR EACH ROW EXECUTE FUNCTION audit_logs_immutable()`)
    );
  } catch (e) {
    log().warn("audit", "append-only trigger kurulamadı (audit yazımı sürüyor)", {
      error: e instanceof Error ? e.message.slice(0, 200) : String(e),
    });
  }
}

function computeHash(prev: string, ts: Date, userId: number | null, username: string, action: string, entityType: string, entityId: string, details: string) {
  return createHash("sha256")
    .update([prev, ts.toISOString(), userId ?? "", username, action, entityType, entityId, details].join("|"))
    .digest("hex");
}

export interface Actor {
  id: number | null;
  username: string;
}

export async function audit(
  actor: Actor | null,
  action: string,
  entityType = "",
  entityId: string | number = "",
  details: Record<string, unknown> = {}
): Promise<void> {
  await ensureTrigger();
  await db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(7001)`);
    const last = await tx.select({ hash: auditLogs.hash }).from(auditLogs).orderBy(desc(auditLogs.id)).limit(1);
    const prevHash = last[0]?.hash ?? "GENESIS";
    const ts = new Date();
    const detailsStr = JSON.stringify(details);
    const username = actor?.username ?? "sistem";
    const hash = computeHash(prevHash, ts, actor?.id ?? null, username, action, entityType, String(entityId), detailsStr);
    const inserted = await tx.insert(auditLogs).values({
      ts,
      userId: actor?.id ?? null,
      username,
      action,
      entityType,
      entityId: String(entityId),
      details: detailsStr,
      prevHash,
      hash,
    }).returning({ id: auditLogs.id });
    // Süreç içi sayaç: /api/metrics'teki DB toplamı hız vermez; bu sayaç
    // rate() ile gerçek denetim yazma hızını verir (deploy'da sıfırlanır).
    metricsRegistry().recordAuditWrite(action);
    // SIEM teslimat kuyruğu: denetim satırıyla AYNI işlemde yazılır; böylece
    // kuyruk ile kayıt arasında kaçak oluşmaz. Kuyruk yazılamazsa denetim
    // kaydı yine de tutulur (asıl kaynak audit_logs; dışa aktarma yedeği var).
    if (inserted[0]?.id) {
      try {
        await enqueueDelivery(tx, inserted[0].id, cefLine({ ts, username, action, entityType, entityId: String(entityId), details: detailsStr }));
      } catch (e) {
        log().error("audit", "denetim kuyruğa yazılamadı", { error: e instanceof Error ? e.message : String(e) });
      }
    }
  });
}

/**
 * Denetim kaydını dış toplayıcıya iletmek için UDP/syslog hat askısı.
 * `AUDIT_SYSLOG_HOST`/`AUDIT_SYSLOG_PORT` tanımlıysa her kayıt tek bir CEF satırı
 * olarak gönderilir; hata üretim akışını bloklamaz (ateşle-unut).
 */
let udpClient: dgram.Socket | null = null;

export async function forwardAudit(row: { ts: Date | string; username: string; action: string; entityType: string; entityId: string; details: string }): Promise<void> {
  const host = process.env.AUDIT_SYSLOG_HOST;
  if (!host) return;
  try {
    udpClient ??= dgram.createSocket("udp4");
    const port = Number(process.env.AUDIT_SYSLOG_PORT ?? "514");
    const payload = Buffer.from(cefLine(row), "utf8");
    await new Promise<void>((resolve) => {
      udpClient!.send(payload, port, host, () => resolve());
    });
  } catch (e) {
    log().error("audit", "denetim dışa aktarımı başarısız", { error: e instanceof Error ? e.message : String(e) });
  }
}

export async function verifyChain(): Promise<{ ok: boolean; count: number; brokenAtId?: number; reason?: string }> {
  const rows = await db.select().from(auditLogs).orderBy(asc(auditLogs.id));
  let prev = "GENESIS";
  for (const r of rows) {
    if (r.prevHash !== prev) return { ok: false, count: rows.length, brokenAtId: r.id, reason: "Önceki hash uyuşmuyor (satır silinmiş/araya eklenmiş olabilir)" };
    const h = computeHash(prev, r.ts, r.userId, r.username, r.action, r.entityType, r.entityId, r.details);
    if (h !== r.hash) return { ok: false, count: rows.length, brokenAtId: r.id, reason: "Satır içeriği hash ile uyuşmuyor (değiştirilmiş)" };
    prev = r.hash;
  }
  return { ok: true, count: rows.length };
}
