import { desc, eq } from "drizzle-orm";
import type { TenantScope } from "@/lib/tenant";
import { notificationScopeCondition } from "@/lib/server/tenantRepo";
import { db } from "@/db";
import { audit } from "@/lib/server/audit";
import {
  ESCALATION_ROLES, closureSummary, escalationMessage, loopAuditDetails, loopStatus, planLoopAction,
} from "@/lib/closeLoopRules";
import { notifications } from "@/db/schema";
import { followupAlert, type FollowupTask } from "@/lib/followupQueue";
import { loadNotifyChannels, sendToChannels, summarizeSend } from "@/lib/server/notifyDispatch";
import { withTenantScope } from "./tenantContext";
import { systemTenantScope } from "@/lib/tenant";

/**
 * Kapanış döngüsü süpürmesi (d-close-loop) — tek giriş noktası.
 *
 * Önceki durum: kritik bildirimler için "alındı" ve "iletime" kanıtı tutuluyor,
 * eskalasyon yalnız ELLE "Süre taraması" düğmesiyle açılabiliyordu; takip
 * görevlerinin (d-followup) yaklaşan/geçen son tarihleri hiç bildirilmiyordu.
 * Yani süre denetimi vardı ama **kimse çalıştırmadığı sürece** etkisizdi.
 *
 * Bu işlem şunları yapar (idempotent — sık çağrılabilir):
 *   1. Açık kritik/yüksek bildirimleri tarar; eskalasyon süresi geçmiş ve henüz
 *      eskale edilmemiş olanı eskale eder (rol + kişi ayrı alanlara yazılır).
 *   2. Hatırlatma zamanı gelenleri (15 dk aralıkla) işaretler ve masaüstü
 *      bildirimi üretir; `lastReminderAt`/`reminderCount` damgalanır.
 *   3. Yaklaşan/bugün/geciken takip görevleri için uyarı üretir; aynı görev için
 *      24 saatte birden çok kez bildirim göndermez.
 *   4. Bildirim kanalları tanımlıysa özet mesajı gönderir (kanal hatası akışı
 *      bozmaz) ve her adımı denetim izine yazar.
 *
 * Zamanlama: çağrı, `/api/notifications?action=sweep` ucundan (zil düğmesi,
 * cron, HBYS zamanlayıcısı) veya `scripts/close-loop-sweep.ts` betiğinden gelir.
 * Hasta kimliği hiçbir dış mesaja yazılmaz.
 */

export interface SweepResult {
  scanned: number;
  overdue: number;
  escalated: number;
  reminded: number;
  followupAlerts: number;
  /** Kanal gönderimi özeti (kanal yoksa channels: 0). */
  sent: Record<string, unknown>;
  details: { id: number; state: string; ageMinutes: number }[];
}

const HOUR = 3_600_000;

/** Takip görevi kaydı → kural katmanının beklediği biçim. */
function toFollowupTask(r: typeof notifications.$inferSelect): FollowupTask {
  return {
    id: r.id,
    kind: r.kind ?? "followup",
    status: (r.status ?? "acik") as FollowupTask["status"],
    dueDate: r.dueDate ?? "",
    severity: r.severity,
    message: r.message,
    modality: r.modality,
    bodyRegion: r.bodyRegion,
    studyUid: r.studyUid,
    reportId: r.reportId,
  };
}

export async function runCloseLoopSweep(p: {
  target?: { role: string; contact: string };
  actor: { id: number; username: string; fullName: string } | null;
  now?: number;
  /** Kanal gönderimi yapılsın mı (testte kapatılabilir). */
  dispatch?: boolean;
}): Promise<SweepResult> {
  // Zamanlanmış sistem işi: tüm kurumları gezer. RLS açıkken kapsam
  // bildirilmezse bildirim↔çalışma alt sorguları boş döner ve tarama sessizce
  // hiçbir şey yapmaz (ölçüldü) — bu yüzden kapsam açıkça sistem kapsamıdır.
  return withTenantScope(systemTenantScope(), () => runCloseLoopSweepInner(p));
}

async function runCloseLoopSweepInner(p: {
  target?: { role: string; contact: string };
  actor: { id: number; username: string; fullName: string } | null;
  now?: number;
  dispatch?: boolean;
}): Promise<SweepResult> {
  const now = p.now ?? Date.now();
  const target = p.target ?? { role: "ikinci-hekim", contact: "" };
  const rows = await db.select().from(notifications).orderBy(desc(notifications.id)).limit(1000);
  const open = rows.filter((r) => (r.status ?? "acik") === "acik");

  const details: { id: number; state: string; ageMinutes: number }[] = [];
  const reminderLines: string[] = [];
  let escalated = 0;
  let reminded = 0;
  let followupAlerts = 0;

  for (const r of open) {
    // Takip görevleri kendi dalında işlenir (SLA'sı son tarihe bağlıdır).
    if ((r.kind ?? "") === "followup") continue;
    // ADT uyarısı (e-hl7-mwl) bir bulgu değildir: kimlik düzeltmesi bir SLA'ya
    // bağlanmaz, kimseye eskale edilmez. Süre taraması onu atlar; aksi hâlde
    // "kritik bulgu" sayaçlarına ve eskalasyon zincirine karışırdı.
    if ((r.kind ?? "") === "adt") continue;

    const row = {
      id: r.id, severity: r.severity, createdAt: r.createdAt, ackAt: r.ackAt,
      relayedAt: r.relayedAt, relayedTo: r.relayedTo, escalated: r.escalated, escalatedAt: r.escalatedAt,
      lastReminderAt: r.lastReminderAt, reminderCount: r.reminderCount,
      escalationRole: r.escalationRole, escalationContact: r.escalationContact,
    };
    const st = loopStatus(row, now);
    if (!st.remind) continue;
    details.push({ id: r.id, state: st.state, ageMinutes: st.ageMinutes });
    const action = planLoopAction(row, st, now);
    if (!action) continue;

    if (action.kind === "escalate") {
      const msg = escalationMessage(row, st, target);
      await db.update(notifications).set({
        escalated: true,
        escalatedAt: new Date(now),
        escalationRole: target.role.slice(0, 40),
        escalationContact: target.contact.slice(0, 120),
        // İletim kanıtı: eskalasyon metni `relayedTo` içinde görünür kalır.
        relayedTo: `eskalasyon:${target.role}${target.contact ? `:${target.contact}` : ""}`.slice(0, 160),
        relayedAt: new Date(now),
        message: r.message.includes(msg) ? r.message : `${r.message}\n---\n${msg}`.slice(0, 8000),
      }).where(eq(notifications.id, r.id));
      await audit(p.actor, "notify.escalate", "notification", r.id, {
        ...loopAuditDetails(row, st),
        role: target.role,
      });
      reminderLines.push(`[ESKALASYON] ${closureSummary(row, st)}`);
      escalated++;
      continue;
    }

    // Hatırlatma: damga + sayaç (tekrar üretim `shouldRemind` ile sınırlı).
    await db.update(notifications).set({
      lastReminderAt: new Date(now),
      reminderCount: (r.reminderCount ?? 0) + 1,
    }).where(eq(notifications.id, r.id));
    await audit(p.actor, "notify.remind", "notification", r.id, loopAuditDetails(row, st));
    reminderLines.push(`[HATIRLATMA] ${closureSummary(row, st)}`);
    reminded++;
  }

  // ── Takip görevleri: geciken / bugün / yaklaşan ────────────────────────────
  for (const r of open) {
    if ((r.kind ?? "") !== "followup") continue;
    const task = toFollowupTask(r);
    const alert = followupAlert(task, now);
    if (!alert) continue;
    // Aynı görev için 24 saatte bir uyarı (denetim satırı tarama gürültüsünü önler).
    const last = r.lastReminderAt ? new Date(r.lastReminderAt).getTime() : 0;
    if (now - last < 24 * HOUR) continue;
    await db.update(notifications).set({
      lastReminderAt: new Date(now),
      reminderCount: (r.reminderCount ?? 0) + 1,
    }).where(eq(notifications.id, r.id));
    await audit(p.actor, "notify.followup_due", "notification", r.id, {
      severity: r.severity, dueDate: r.dueDate, kind: "followup",
    });
    reminderLines.push(`[TAKİP] ${alert}`);
    followupAlerts++;
  }

  // ── Kanal gönderimi (opsiyonel): tek özet mesaj ───────────────────────────
  let sent: Record<string, unknown> = { channels: 0, skipped: "değişiklik yok" };
  if (p.dispatch !== false && reminderLines.length > 0) {
    const { channels } = await loadNotifyChannels();
    if (channels.length) {
      const worst = open.some((r) => r.severity === "kritik" && !r.ackAt) ? "kritik" : "yuksek";
      const body = reminderLines.slice(0, 20).join("\n") + (reminderLines.length > 20 ? `\n… +${reminderLines.length - 20} kayıt` : "");
      const results = await sendToChannels(channels, {
        severity: worst,
        studyUid: "",
        message: `Kapanış döngüsü taraması: ${escalated} eskalasyon, ${reminded} hatırlatma, ${followupAlerts} takip uyarısı.\n${body}`,
        modality: "",
      });
      sent = summarizeSend(results);
      await audit(p.actor, "notify.sweep_dispatch", "notification", 0, sent);
    } else {
      sent = { channels: 0, skipped: "kanal tanımlı değil" };
    }
  }

  return {
    scanned: open.length,
    overdue: details.length,
    escalated,
    reminded,
    followupAlerts,
    sent,
    details,
  };
}

/**
 * Eskalasyon hedefi çözümü: istek gövdesindeki rol/kisi doğrulanır.
 * Geçersiz rol sessizce "ikinci-hekim"e düşmez — açık hata döner ki
 * yanlış hedefe eskalasyon kaydı oluşmasın.
 */
export function parseEscalationTarget(body: { escalationRole?: string; escalationContact?: string }):
  | { ok: true; target: { role: string; contact: string } }
  | { ok: false; error: string } {
  const role = (body.escalationRole ?? "ikinci-hekim").trim();
  if (!ESCALATION_ROLES.some((r) => r.id === role)) {
    return { ok: false, error: `Geçersiz eskalasyon rolü: ${role}` };
  }
  const contact = (body.escalationContact ?? "").trim().slice(0, 120);
  return { ok: true, target: { role, contact } };
}

/** Takip görevi kapanışı: sonuç metni + kim doğruladı. */
export async function confirmFollowupOutcome(p: {
  id: number;
  outcomeText: string;
  actor: { id: number; username: string; fullName: string };
}): Promise<void> {
  const text = p.outcomeText.trim();
  if (text.length < 1) throw new Error("Sonuç metni gerekli");
  const stamp = new Date();
  await db.update(notifications).set({
    status: "tamamlandi",
    completedAt: stamp,
    outcomeText: text.slice(0, 4000),
    confirmedBy: p.actor.id,
    confirmedByName: p.actor.fullName.slice(0, 120),
    confirmedAt: stamp,
  }).where(eq(notifications.id, p.id));
}

/**
 * Kapanış zinciri dışa aktarımı (denetim/akreditasyon için): açık veya geçmiş
 * tüm bildirimlerin "kim, ne zaman" satırları. Hasta kimliği içermez.
 */
export async function closureLedger(now = Date.now(), scope?: TenantScope): Promise<{
  generatedAt: string;
  open: number;
  overdueUnacked: number;
  rows: string[];
}> {
  // Kurum izolasyonu: kullanıcı defteri indirdiğinde yalnız erişilebilir
  // bildirimler listelenir. `scope` verilmezse (zamanlanmış sistem defteri)
  // tüm kurumlar kapsanır — bu bilinçli bir sistem işidir, uç değildir.
  const cond = scope ? notificationScopeCondition(scope) : undefined;
  // Kapsam verilmediyse **sistem defteri**dir: RLS açıkken de tüm kurumlar
  // görülsün diye kapsam açıkça yazılır (aksi hâlde alt sorgu boş döner).
  const rows = await withTenantScope(scope ?? systemTenantScope(), () =>
    db.select().from(notifications).where(cond).orderBy(desc(notifications.id)).limit(2000));
  const lines: string[] = [];
  let openCount = 0;
  let overdueUnacked = 0;
  for (const r of rows) {
    // ADT uyarısı defterde ayrı listelenir, SLA sayacına girmez.
    if ((r.kind ?? "") === "adt") { lines.push(`ADT · ${r.message}`); continue; }
    const row = {
      id: r.id, severity: r.severity, createdAt: r.createdAt, ackAt: r.ackAt,
      relayedAt: r.relayedAt, relayedTo: r.relayedTo, escalated: r.escalated, escalatedAt: r.escalatedAt,
      lastReminderAt: r.lastReminderAt, reminderCount: r.reminderCount,
      escalationRole: r.escalationRole, escalationContact: r.escalationContact,
    };
    const st = loopStatus(row, now);
    if ((r.status ?? "acik") === "acik") openCount++;
    if ((r.status ?? "acik") === "acik" && !r.ackAt && st.state !== "yeni") overdueUnacked++;
    lines.push(`${closureSummary(row, st)}${r.confirmedAt ? ` · doğrulandı: ${r.confirmedByName}` : ""}`);
  }
  return { generatedAt: new Date(now).toISOString(), open: openCount, overdueUnacked, rows: lines };
}
