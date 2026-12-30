import { createHash } from "node:crypto";
import dgram from "node:dgram";
import { isIPv6 } from "node:net";
import { hostname } from "node:os";
import { cefLine, syslogMessage } from "@/lib/server/cef";
import { log } from "@/lib/server/log";

export { cefLine };
import { asc, desc, sql } from "drizzle-orm";
import { db } from "@/db";
import { enqueueDelivery } from "@/lib/server/auditDeliveryRepo";
import { auditLogs } from "@/db/schema";
import { metricsRegistry } from "@/lib/metricsRegistry";
import { auditGuardDdl } from "@/lib/ownerSchemaSql";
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
    for (const stmt of auditGuardDdl()) await db.execute(sql.raw(stmt));
  } catch (e) {
    log().warn("audit", "append-only trigger kurulamadı (audit yazımı sürüyor)", {
      error: e instanceof Error ? e.message.slice(0, 200) : String(e),
    });
  }
}

function computeHash(prev: string, ts: Date, userId: number | null, username: string, action: string, entityType: string, entityId: string, details: string) {
  // SHA-256 burada parola saklamak/türetmek için değil, denetim zincirinin
  // bütünlüğü içindir (önceki özet + kayıt alanları); buraya parola değeri
  // girmez — CodeQL'nin "parola yetersiz özetle" bulgusu yanlış pozitiftir
  // (kaynak olarak gösterdiği yollar e-imza yöntem denetimi ve ortam değişkeni
  // ADLARIDIR; değerler denetim kaydına hiç girmez).
  const input = [prev, ts.toISOString(), userId ?? "", username, action, entityType, entityId, details].join("|");
  // codeql[js/insufficient-password-hash]
  return createHash("sha256").update(input).digest("hex");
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
  const cef = await db.transaction(async (tx) => {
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
    // Kayıt noktası şart: hatayı yalnız yakalamak yetmez, PostgreSQL işlemin
    // tamamını iptal eder ve denetim satırı da sessizce kaybolurdu.
    const line = cefLine({ ts, username, action, entityType, entityId: String(entityId), details: detailsStr });
    if (inserted[0]?.id) {
      const auditId = inserted[0].id;
      try {
        await tx.transaction((sp) => enqueueDelivery(sp, auditId, line));
      } catch (e) {
        log().error("audit", "denetim kuyruğa yazılamadı", { error: e instanceof Error ? e.message : String(e) });
      }
    }
    return line;
  });
  forwardAudit(cef);
}

/**
 * `AUDIT_SYSLOG_HOST` tanımlıysa işlenen her denetim kaydını UDP syslog ile bir kez
 * gönderir. Yanıt beklenmez ve yeniden denenmez: teslim kanıtı gerekiyorsa kuyruklu
 * `AUDIT_SIEM_URL` kullanılır. Hata isteği düşürmez, yalnız günlüğe yazılır.
 */
const udp: { v4?: dgram.Socket; v6?: dgram.Socket } = {};

function forwardAudit(cef: string): void {
  const host = (process.env.AUDIT_SYSLOG_HOST ?? "").trim();
  if (!host) return;
  const failed = (e: unknown) => log().error("audit", "syslog gönderimi başarısız", { error: e instanceof Error ? e.message : String(e) });
  try {
    const family = isIPv6(host) ? "v6" : "v4";
    if (!udp[family]) {
      const socket = dgram.createSocket(family === "v6" ? "udp6" : "udp4");
      socket.on("error", failed); // dinleyici yoksa hata süreci düşürür
      socket.unref(); // açık soket betiklerin bitmesini engellemesin
      udp[family] = socket;
    }
    udp[family].send(Buffer.from(syslogMessage(cef, hostname()), "utf8"), Number(process.env.AUDIT_SYSLOG_PORT || "514"), host, (e) => { if (e) failed(e); });
  } catch (e) {
    failed(e);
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
