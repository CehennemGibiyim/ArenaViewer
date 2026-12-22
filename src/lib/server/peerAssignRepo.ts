/**
 * İkinci okuma ataması deposu (d-peer).
 *
 * Desen `membershipRepo`/`audit` ile aynı: önce **ölç**, sonra gerekirse
 * `canRunDdl()` yetkisiyle kur. Kurulu sistemde DDL hiç denenmez; tablo sahibi
 * olmayan rolde (üretim, RLS) `CREATE TABLE IF NOT EXISTS` yine yetki hatası
 * verdiği için "önce ölç" şart.
 *
 * Sınır: bu modül karar vermez — kurallar `src/lib/peerAssign.ts`.
 */
import { and, desc, eq, inArray, sql, type SQL } from "drizzle-orm";
import { db } from "@/db";
import { notifications, peerAssignments, reports, studies, userMemberships, users } from "@/db/schema";
import { canRunDdl } from "./schemaDdl";
import { dbDownRecently } from "./dbGuard";
import { audit } from "./audit";
import { loadNotifyChannels, sendToChannels, summarizeSend } from "./notifyDispatch";
import { peerAssignEvent, reminderDecision, type PeerAssignRow } from "@/lib/peerAssign";
import type { TenantScope } from "@/lib/tenant";
import { withTenantScope } from "./tenantContext";
import { studyOrgConditionFor } from "./tenantRepo";

let schemaState: boolean | null = null;

/** Tabloyu garanti eder. `true` = atama kullanılabilir. */
export async function ensurePeerAssignSchema(): Promise<boolean> {
  if (schemaState === true) return true;
  if (dbDownRecently()) return false;
  try {
    const probe = await db.execute(sql`
      select to_regclass('public.peer_assignments') is not null as ok,
             exists (select 1 from information_schema.columns
                      where table_name = 'peer_assignments' and column_name = 'reminder_count') as cols_ok`);
    const row = ((probe as unknown as { rows?: { ok?: boolean; cols_ok?: boolean }[] }).rows ?? [])[0] ?? {};
    if (row.ok === true && row.cols_ok === true) {
      schemaState = true;
      return true;
    }
  } catch {
    return false; // ölçemiyorsak DDL denemeyiz
  }
  if (!(await canRunDdl())) return false;
  try {
    await db.execute(sql.raw(`
      CREATE TABLE IF NOT EXISTS peer_assignments (
        id serial PRIMARY KEY,
        report_id integer NOT NULL REFERENCES reports(id) ON DELETE CASCADE,
        assigned_to integer REFERENCES users(id) ON DELETE SET NULL,
        assigned_to_name text NOT NULL DEFAULT '',
        assigned_by integer,
        assigned_by_name text NOT NULL DEFAULT '',
        note text NOT NULL DEFAULT '',
        status text NOT NULL DEFAULT 'bekliyor',
        created_at timestamptz NOT NULL DEFAULT now(),
        completed_at timestamptz
      )`));
    // Hatırlatma sütunları: eski kurulumlarda tablo var ama sütunlar yok.
    await db.execute(sql.raw(`ALTER TABLE peer_assignments ADD COLUMN IF NOT EXISTS reminder_count integer NOT NULL DEFAULT 0`));
    await db.execute(sql.raw(`ALTER TABLE peer_assignments ADD COLUMN IF NOT EXISTS last_reminder_at timestamptz`));
    await db.execute(sql.raw(`ALTER TABLE peer_assignments ADD COLUMN IF NOT EXISTS escalated_at timestamptz`));
    await db.execute(sql.raw(`CREATE UNIQUE INDEX IF NOT EXISTS peer_assignments_report_uq ON peer_assignments (report_id)`));
    await db.execute(sql.raw(`CREATE INDEX IF NOT EXISTS peer_assignments_assignee_idx ON peer_assignments (assigned_to, status)`));
    schemaState = true;
    return true;
  } catch {
    return false;
  }
}

const iso = (d: Date | null) => (d ? d.toISOString() : null);

const map = (r: typeof peerAssignments.$inferSelect): PeerAssignRow => ({
  id: r.id,
  reportId: r.reportId,
  assignedTo: r.assignedTo,
  assignedToName: r.assignedToName,
  assignedBy: r.assignedBy,
  assignedByName: r.assignedByName,
  note: r.note,
  status: r.status,
  createdAt: r.createdAt.toISOString(),
  completedAt: iso(r.completedAt),
  reminderCount: r.reminderCount,
  lastReminderAt: iso(r.lastReminderAt),
  escalatedAt: iso(r.escalatedAt),
});

/** Atamayı raporunun kurumuna bağlayan koşul (`peer_assignments` kurum sütunu taşımaz). */
function assignmentScopeCondition(scope: TenantScope | undefined): SQL | undefined {
  if (!scope || scope.mode === "tum") return undefined;
  return sql`${peerAssignments.reportId} in (select r.id from reports r join studies s on s.id = r.study_id where ${studyOrgConditionFor(scope, sql`s.org`)})`;
}

/** Rapor için mevcut atama (yoksa null). */
export async function assignmentForReport(reportId: number): Promise<PeerAssignRow | null> {
  if (!(await ensurePeerAssignSchema())) return null;
  const rows = await db.select().from(peerAssignments).where(eq(peerAssignments.reportId, reportId)).limit(1);
  return rows[0] ? map(rows[0]) : null;
}

/**
 * Atama oluşturur. Benzersizlik ihlali (yarışta ikinci atama) `null` döner —
 * çağıran 409 verir; kural motoru `canAssign` ile önce kontrol eder.
 */
export async function createAssignment(p: {
  reportId: number;
  assignedTo: number;
  assignedToName: string;
  assignedBy: number;
  assignedByName: string;
  note: string;
}): Promise<PeerAssignRow | null> {
  if (!(await ensurePeerAssignSchema())) throw new Error("peer-assign-schema");
  try {
    const ins = await db
      .insert(peerAssignments)
      .values({
        reportId: p.reportId,
        assignedTo: p.assignedTo,
        assignedToName: p.assignedToName,
        assignedBy: p.assignedBy,
        assignedByName: p.assignedByName,
        note: p.note,
        status: "bekliyor",
      })
      .returning();
    return ins[0] ? map(ins[0]) : null;
  } catch {
    return null;
  }
}

/**
 * İptal edilmiş atamayı **yeniden açar** (aynı satır).
 *
 * Neden update, neden yeni satır değil: rapor başına tek atama satırı vardır
 * (`peer_assignments_report_uq`); iptal edilen atama silinmediği için yeniden
 * atama aynı satırı `bekliyor` durumuna döndürür ve hedefi günceller. Böylece
 * "kim ne zaman atadı" geçmişi tek yerde, satır kimliği değişmeden kalır.
 */
export async function reassign(
  id: number,
  p: { assignedTo: number; assignedToName: string; assignedBy: number; assignedByName: string; note: string }
): Promise<PeerAssignRow | null> {
  if (!(await ensurePeerAssignSchema())) return null;
  const upd = await db
    .update(peerAssignments)
    .set({
      assignedTo: p.assignedTo,
      assignedToName: p.assignedToName,
      assignedBy: p.assignedBy,
      assignedByName: p.assignedByName,
      note: p.note,
      status: "bekliyor",
      createdAt: new Date(),
      completedAt: null,
    })
    .where(and(eq(peerAssignments.id, id), eq(peerAssignments.status, "iptal")))
    .returning();
  return upd[0] ? map(upd[0]) : null;
}

/** Listeleme: `assignedTo` verilirse yalnız o hekimin atamaları (kuyruk). */
export async function listAssignments(opts: { assignedTo?: number; limit?: number; scope?: TenantScope } = {}): Promise<PeerAssignRow[]> {
  if (!(await ensurePeerAssignSchema())) return [];
  const rows = await db.select().from(peerAssignments)
    .where(and(opts.assignedTo ? eq(peerAssignments.assignedTo, opts.assignedTo) : undefined, assignmentScopeCondition(opts.scope)))
    .orderBy(desc(peerAssignments.createdAt))
    .limit(Math.min(Math.max(opts.limit ?? 200, 1), 1000));
  return rows.map(map);
}

/** Durum değiştirir; yalnız `bekliyor` satırlar kapanır (idempotent değil, açık). */
export async function closeAssignment(
  id: number,
  status: "tamamlandi" | "iptal",
  opts: { assignedTo?: number; scope?: TenantScope } = {}
): Promise<PeerAssignRow | null> {
  if (!(await ensurePeerAssignSchema())) return null;
  const where = and(
    eq(peerAssignments.id, id),
    eq(peerAssignments.status, "bekliyor"),
    opts.assignedTo ? eq(peerAssignments.assignedTo, opts.assignedTo) : undefined,
    assignmentScopeCondition(opts.scope),
  );
  const upd = await db
    .update(peerAssignments)
    .set({ status, completedAt: status === "tamamlandi" ? new Date() : null })
    .where(where)
    .returning();
  return upd[0] ? map(upd[0]) : null;
}

/** İkinci okuma kaydı doğunca atamayı kapatır (rapor başına tek atama). */
export async function completeAssignmentForReport(reportId: number): Promise<boolean> {
  if (!(await ensurePeerAssignSchema())) return false;
  const upd = await db
    .update(peerAssignments)
    .set({ status: "tamamlandi", completedAt: new Date() })
    .where(and(eq(peerAssignments.reportId, reportId), eq(peerAssignments.status, "bekliyor")))
    .returning({ id: peerAssignments.id });
  return upd.length > 0;
}

/**
 * Atama bildirimi: zil listesine `kind = 'peer'` satırı yazar.
 *
 * Bildirim `study_uid` üzerinden kuruma bağlanır (notifications kapsam kuralı);
 * bu yüzden çalışmanın UID'i zorunludur — boşsa bildirim yazılmaz (kurumlar arası
 * sızıntı olmasın) ve çağıran bunu denetimde `notified: false` olarak görür.
 */
export async function notifyAssignment(p: {
  reportId: number;
  studyUid: string;
  assignedToName: string;
  byName: string;
  note: string;
}): Promise<boolean> {
  const uid = (p.studyUid ?? "").trim();
  if (!uid) return false;
  try {
    await db.insert(notifications).values({
      kind: "peer",
      severity: "bilgi",
      studyUid: uid.slice(0, 64),
      message:
        `İkinci okuma atandı: rapor #${p.reportId}` +
        (p.byName ? ` (${p.byName})` : "") +
        (p.note ? ` — ${p.note}` : ""),
      reportId: p.reportId,
      status: "acik",
    });
    return true;
  } catch {
    return false;
  }
}

/** Rapora bağlı çalışma UID'i (atama bildirimi ve kurum kapsamı için). */
export async function studyUidForReport(reportId: number): Promise<string> {
  const rows = await db
    .select({ uid: studies.studyUid })
    .from(reports)
    .leftJoin(studies, eq(studies.id, reports.studyId))
    .where(eq(reports.id, reportId))
    .limit(1);
  return (rows[0]?.uid ?? "").slice(0, 64);
}

/**
 * Atanabilir hekimler: etkin, rolü radyolog/yönetici. İzolasyon açıkken yalnız
 * etkin kurumun üyeleri ve **o kurumdaki** rolleri. Parola/2FA alanı dönmez.
 */
export async function assignableRadiologists(scope: TenantScope = { mode: "tum" }): Promise<{ id: number; name: string; role: string }[]> {
  if (scope.mode === "yok") return [];
  const roles = ["radyolog", "yonetici"];
  const base = { id: users.id, fullName: users.fullName, title: users.title };
  const rows = scope.mode === "org" && scope.org
    ? await db.select({ ...base, role: userMemberships.role }).from(users)
        .innerJoin(userMemberships, and(eq(userMemberships.userId, users.id), eq(userMemberships.org, scope.org)))
        .where(and(eq(users.active, true), inArray(userMemberships.role, roles)))
    : await db.select({ ...base, role: users.role }).from(users).where(and(eq(users.active, true), inArray(users.role, roles)));
  return rows.map((r) => ({ id: r.id, name: `${r.title ? r.title + " " : ""}${r.fullName}`, role: r.role }));
}

/** Denetim yazımı atama akışını bozmamalı. */
export async function safeAudit(user: { id: number; username: string }, action: string, id: number, details: Record<string, unknown>) {
  try {
    await audit(user, action, "report", id, details);
  } catch {
    /* akış sürer */
  }
}

/**
 * Atamayı **dış kanallara** (e-posta/SMS/çağrı cihazı/webhook) iletir.
 *
 * Kanallar Yönetim → Sağlayıcılar/ayarlardaki `notifyChannels` tanımından gelir;
 * tanımlı kanal yoksa `channels: 0` döner (hata değil — kurum henüz kurmamış).
 * Fonksiyon **asla istisna fırlatmaz**: iletişim hatası atamayı düşürmez; sonuç
 * denetime özetle yazılır (URL/adres yazılmaz).
 */
export async function dispatchAssignmentNotice(p: {
  reportId: number;
  studyUid: string;
  assignedToName: string;
  byName: string;
  modality?: string;
}): Promise<Record<string, unknown>> {
  try {
    const { channels, errors } = await loadNotifyChannels();
    if (channels.length === 0) return { channels: 0, ok: 0, failed: [], configErrors: errors.length };
    const ev = peerAssignEvent({
      reportId: p.reportId,
      studyUid: p.studyUid,
      assignedToName: p.assignedToName,
      byName: p.byName,
      modality: p.modality,
    });
    const results = await sendToChannels(channels, ev);
    return { ...summarizeSend(results), targeted: results.length === 0 ? 0 : results.length };
  } catch {
    return { channels: 0, ok: 0, failed: ["hata"], error: true };
  }
}

export interface PeerAssignSweepResult {
  scanned: number;
  reminded: number;
  escalated: number;
  /** Çalışma UID'i olmadığı için **bilinçli olarak** atlananlar (kurum sızıntısı olmasın). */
  skippedNoStudy: number;
  details: { id: number; reportId: number; action: string; ageDays: number }[];
}

/**
 * Bekleyen atamaları tarar: hatırlatma ve **bir kez** eşik yükseltme (d-peer).
 *
 * Neden zamanlanmış: "3 gün oldu, hâlâ okunmadı" iletisi kimsenin düğmesine
 * basmasına bağlı olamaz. Bu fonksiyon cron ucundan çağrılır.
 *
 * Güvenlik/gizlilik kuralları:
 *  - Bildirim (zil) `study_uid` üzerinden kuruma bağlanır; **çalışma UID'i yoksa
 *    satır atlanır** (boş UID'li bildirim tüm kurumlara görünürdü).
 *  - Kanal iletisi kimliksizdir (rapor no + hekim adı); hasta verisi yok.
 *  - Her işlem denetime yazılır (`peer.assign_remind` / `peer.assign_escalate`).
 *  - Hata tek satırı düşürür, tarama devam eder.
 *  - `dispatch: false` yalnız karar verir: bildirim yazmaz, kanal çağırmaz,
 *    satır güncellemez (yoksa önizleme gerçek hatırlatmayı 3 gün susturur).
 *  - `scope` zorunludur: RLS altında kapsamsız sorgu çalışmayı göremez ve her
 *    atama "çalışması yok" diye atlanırdı.
 */
export async function sweepPeerAssignments(p: {
  now?: number;
  actor: { id: number; username: string } | null;
  dispatch?: boolean;
  scope: TenantScope;
}): Promise<PeerAssignSweepResult> {
  return withTenantScope(p.scope, () => sweepInScope(p));
}

async function sweepInScope(p: Parameters<typeof sweepPeerAssignments>[0]): Promise<PeerAssignSweepResult> {
  const now = p.now ?? Date.now();
  const out: PeerAssignSweepResult = { scanned: 0, reminded: 0, escalated: 0, skippedNoStudy: 0, details: [] };
  if (!(await ensurePeerAssignSchema())) return out;

  const rows = await db
    .select({ a: peerAssignments, uid: studies.studyUid })
    .from(peerAssignments)
    .leftJoin(reports, eq(reports.id, peerAssignments.reportId))
    .leftJoin(studies, eq(studies.id, reports.studyId))
    .where(and(eq(peerAssignments.status, "bekliyor"), assignmentScopeCondition(p.scope)))
    .limit(500);

  for (const { a, uid } of rows) {
    const row = map(a);
    out.scanned++;
    const d = reminderDecision(row, now);
    if (d.action === "yok") continue;
    const studyUid = (uid ?? "").trim();
    if (!studyUid) {
      out.skippedNoStudy++;
      continue;
    }
    const escalate = d.action === "eskalasyon";
    const count = () => {
      if (escalate) out.escalated++;
      else out.reminded++;
      out.details.push({ id: row.id, reportId: row.reportId, action: d.action, ageDays: d.ageDays });
    };
    if (p.dispatch === false) {
      count();
      continue;
    }
    try {
      await db.insert(notifications).values({
        kind: "peer",
        severity: escalate ? "yuksek" : "orta",
        studyUid: studyUid.slice(0, 64),
        message:
          `${escalate ? "İkinci okuma GECİKTİ" : "İkinci okuma hatırlatması"}: rapor #${row.reportId} → ${row.assignedToName || "hekim"}` +
          ` (${d.ageDays} gün)`,
        reportId: row.reportId,
        status: "acik",
      });
      await dispatchAssignmentNotice({
        reportId: row.reportId,
        studyUid,
        assignedToName: row.assignedToName,
        byName: escalate ? "sistem (eşik yükseltme)" : row.assignedByName,
      }).catch(() => ({}));
      await db
        .update(peerAssignments)
        .set({
          reminderCount: (row.reminderCount ?? 0) + 1,
          lastReminderAt: new Date(now),
          ...(escalate ? { escalatedAt: new Date(now) } : {}),
        })
        .where(and(eq(peerAssignments.id, row.id), eq(peerAssignments.status, "bekliyor")));
      await safeAudit(p.actor ?? { id: 0, username: "cron" }, escalate ? "peer.assign_escalate" : "peer.assign_remind", row.reportId, {
        assignmentId: row.id,
        ageDays: d.ageDays,
        reminderCount: (row.reminderCount ?? 0) + 1,
      });
      count();
    } catch {
      // Tek satır hatası taramayı durdurmaz.
    }
  }
  return out;
}
