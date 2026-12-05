/**
 * İkinci okuma **atama** kuralları (d-peer) — saf mantık, DB/ağ yok.
 *
 * Akış: `peer-stats` örneklem kuyruğu üretir → yönetici/radyolog bir raporu
 * **başka bir hekime** atar → atanan kişi raporu ikinci okur → `peer_reviews`
 * kaydı doğunca atama `tamamlandi` olur.
 *
 * Neden ayrı modül: kurallar (kendine/atara atayamama, tek bekleyen atama,
 * gecikme eşiği, özet) uçlardan bağımsız sınanabilsin.
 */

import type { NotifyEvent, Severity } from "./notifyChannels";

export const PEER_ASSIGN_STATUSES = ["bekliyor", "tamamlandi", "iptal"] as const;
export type PeerAssignStatus = (typeof PEER_ASSIGN_STATUSES)[number];

export const isPeerAssignStatus = (v: unknown): v is PeerAssignStatus =>
  typeof v === "string" && (PEER_ASSIGN_STATUSES as readonly string[]).includes(v);

export interface PeerAssignRow {
  id: number;
  reportId: number;
  assignedTo: number | null;
  assignedToName: string;
  assignedBy: number | null;
  assignedByName: string;
  note: string;
  status: string;
  createdAt: string;
  completedAt: string | null;
  /** Kaç kez hatırlatıldı (0 = hiç). */
  reminderCount?: number;
  lastReminderAt?: string | null;
  /** Eşik yükseltmesi bir kez yapılır; dolu ise tekrar denenmez. */
  escalatedAt?: string | null;
}

export const PEER_ASSIGN_NOTE_MAX = 200;

export type AssignValidation =
  | { ok: true; value: { assignedTo: number; note: string } }
  | { ok: false; error: string };

/**
 * Atama girdisini doğrular.
 *
 * Kurallar (dar ve gerekçeli):
 *  - Hedef hekim zorunlu, tam sayı ve **kişinin kendisi olamaz**.
 *  - **Raporu yazan kişiye atanamaz** (kendi raporunu ikinci okuyamaz kuralının
 *    atama ayağı; aksi halde RADPEER kaydı doğarken 403 alınırdı).
 *  - Not en çok 200 karakter; satır sonu tekilleştirilir.
 */
export function validateAssignment(
  input: unknown,
  ctx: { actorId: number; authorId: number | null }
): AssignValidation {
  if (!input || typeof input !== "object") return { ok: false, error: "Gövde JSON olmalı" };
  const o = input as Record<string, unknown>;
  const raw = o.assignedTo;
  const assignedTo = typeof raw === "string" ? Number(raw) : raw;
  if (typeof assignedTo !== "number" || !Number.isInteger(assignedTo) || assignedTo <= 0) {
    return { ok: false, error: "Geçerli bir hekim seçin" };
  }
  if (assignedTo === ctx.actorId) return { ok: false, error: "İkinci okumayı kendinize atayamazsınız" };
  if (ctx.authorId && assignedTo === ctx.authorId) {
    return { ok: false, error: "Raporu oluşturan kişiye ikinci okuma atanamaz" };
  }
  const note = typeof o.note === "string" ? o.note.replace(/\s+/g, " ").trim().slice(0, PEER_ASSIGN_NOTE_MAX) : "";
  return { ok: true, value: { assignedTo, note } };
}

/** Yeni atama açılabilir mi? Bekleyen atama varken ikincisi açılmaz (409). */
export function canAssign(status: string | null | undefined): { ok: boolean; reason: string } {
  if (!status) return { ok: true, reason: "" };
  if (status === "bekliyor") return { ok: false, reason: "Bu rapor için zaten bekleyen bir atama var" };
  if (status === "tamamlandi") return { ok: false, reason: "Bu rapor ikinci okumaya alınmış; yeni atama açılmaz" };
  // 'iptal' → yeniden atanabilir (denetim izi iptal satırında kalır).
  return { ok: true, reason: "" };
}

export const PEER_ASSIGN_OVERDUE_DAYS = 14;

/** Bekleyen atama gecikmiş mi? (varsayılan 14 gün; tamamlanan/iptal gecikmez) */
export function isOverdue(row: Pick<PeerAssignRow, "status" | "createdAt">, now = Date.now(), days = PEER_ASSIGN_OVERDUE_DAYS): boolean {
  if (row.status !== "bekliyor") return false;
  const t = Date.parse(row.createdAt);
  if (!Number.isFinite(t)) return false;
  return now - t > days * 86_400_000;
}

export interface PeerAssignSummary {
  total: number;
  pending: number;
  completed: number;
  cancelled: number;
  overdue: number;
  /** Ortalama tamamlanma süresi (gün); tamamlanan yoksa null. */
  meanDays: number | null;
  /** Bekleyen atamaların hekim başına dağılımı (çok → az). */
  pendingBy: { name: string; count: number }[];
  note: string;
}

/** Atama listesi özeti (panoda tek satır + sayaçlar). */
export function peerAssignSummary(rows: readonly PeerAssignRow[], now = Date.now()): PeerAssignSummary {
  const pending = rows.filter((r) => r.status === "bekliyor");
  const completed = rows.filter((r) => r.status === "tamamlandi");
  const cancelled = rows.filter((r) => r.status === "iptal");
  const overdue = pending.filter((r) => isOverdue(r, now)).length;
  const by = new Map<string, number>();
  for (const r of pending) {
    const name = r.assignedToName.trim() || "(isimsiz)";
    by.set(name, (by.get(name) ?? 0) + 1);
  }
  const durations = completed
    .map((r) => (r.completedAt ? Date.parse(r.completedAt) - Date.parse(r.createdAt) : NaN))
    .filter((v) => Number.isFinite(v) && v >= 0);
  const meanDays = durations.length
    ? Math.round((durations.reduce((a, b) => a + b, 0) / durations.length / 86_400_000) * 10) / 10
    : null;
  const note =
    rows.length === 0
      ? "İkinci okuma ataması yok."
      : `${pending.length} bekleyen` +
        (overdue ? ` (${overdue} tanesi ${PEER_ASSIGN_OVERDUE_DAYS} günü aştı)` : "") +
        ` · ${completed.length} tamamlandı` +
        (cancelled.length ? ` · ${cancelled.length} iptal` : "") +
        (meanDays !== null ? ` · ortalama tamamlanma ${meanDays} gün` : "");
  return {
    total: rows.length,
    pending: pending.length,
    completed: completed.length,
    cancelled: cancelled.length,
    overdue,
    meanDays,
    pendingBy: [...by.entries()].map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count),
    note,
  };
}

/**
 * Atama bildiriminin **dış kanallara** (e-posta/SMS/webhook) gidecek olayı.
 *
 * Gizlilik: yük **kimliksizdir** — hasta adı/numarası, rapor metni ve serbest
 * gerekçe notu kanallara **gönderilmez** (not, panelde kalır). Yalnız rapor
 * numarası, atanan/atayan adı, modalite ve kimliksiz cümle taşınır.
 *
 * Önem: `orta` — atama eyleme dönük ama acil değil; kurum kanal tanımlarında
 * `minSeverity` değerini `orta` ya da altına çekmedikçe SMS/çağrı cihazı
 * varsayılan eşiğiyle (kritik) tetiklenmez. Bu bilinçli: gereksiz uyarı yorgunluğu.
 */
export const PEER_ASSIGN_NOTIFY_SEVERITY: Severity = "orta";

export function peerAssignEvent(p: {
  reportId: number;
  studyUid: string;
  assignedToName: string;
  byName: string;
  modality?: string;
  at?: string;
}): NotifyEvent {
  const who = p.assignedToName.trim() || "hekim";
  const by = p.byName.trim();
  return {
    kind: "peer_assignment",
    severity: PEER_ASSIGN_NOTIFY_SEVERITY,
    studyUid: (p.studyUid ?? "").slice(0, 64),
    modality: (p.modality ?? "").slice(0, 16) || undefined,
    message: `İkinci okuma atandı: rapor #${p.reportId} → ${who}${by ? ` (${by})` : ""}`,
    at: p.at,
  };
}

/* ── Hatırlatma / eşik yükseltme (zamanlanmış tarama) ───────────────────── */

/** İlk hatırlatma ve tekrar aralığı (gün). */
export const PEER_ASSIGN_REMIND_DAYS = 3;
/** Bu süreyi aşan bekleyen atama **bir kez** yükseltilir (gün). */
export const PEER_ASSIGN_ESCALATE_DAYS = PEER_ASSIGN_OVERDUE_DAYS;

export type ReminderAction = "yok" | "hatirlat" | "eskalasyon";

export interface ReminderDecision {
  action: ReminderAction;
  /** Atama kaç gündür bekliyor (kırpılmış, tam sayı). */
  ageDays: number;
  reason: string;
}

/**
 * Bekleyen atama için **ne yapılmalı**? (saf, deterministik)
 *
 * Kurallar:
 *  - Yalnız `bekliyor` satırlar hatırlatılır; bitmiş/iptal edilmiş atama sessizdir.
 *  - `PEER_ASSIGN_REMIND_DAYS` (3) günden önce hatırlatma yok (gürültü değil).
 *  - Son hatırlatmadan bu yana 3 gün geçmediyse **tekrar gönderilmez** (kota).
 *  - `PEER_ASSIGN_ESCALATE_DAYS` (14) günü aşan atama **bir kez** yükseltilir
 *    (`escalatedAt` doluysa artık normal hatırlatmaya döner).
 *  - Bozuk tarih → hatırlatma yok (yanlış kişiye uyarı göndermektense sessizlik).
 */
export function reminderDecision(
  row: Pick<PeerAssignRow, "status" | "createdAt" | "reminderCount" | "lastReminderAt" | "escalatedAt">,
  now = Date.now(),
  opts: { remindDays?: number; escalateDays?: number } = {}
): ReminderDecision {
  const remindDays = opts.remindDays ?? PEER_ASSIGN_REMIND_DAYS;
  const escalateDays = opts.escalateDays ?? PEER_ASSIGN_ESCALATE_DAYS;
  const created = Date.parse(row.createdAt);
  if (row.status !== "bekliyor") return { action: "yok", ageDays: 0, reason: "atama kapalı" };
  if (!Number.isFinite(created)) return { action: "yok", ageDays: 0, reason: "tarih okunamadı" };
  const ageDays = Math.floor(Math.max(0, now - created) / 86_400_000);
  if (ageDays < remindDays) return { action: "yok", ageDays, reason: `henüz ${remindDays} gün dolmadı` };

  const last = row.lastReminderAt ? Date.parse(row.lastReminderAt) : NaN;
  if (Number.isFinite(last) && now - last < remindDays * 86_400_000) {
    return { action: "yok", ageDays, reason: "son hatırlatmadan bu yana süre dolmadı" };
  }

  const escalated = Boolean(row.escalatedAt);
  if (!escalated && ageDays >= escalateDays) {
    return { action: "eskalasyon", ageDays, reason: `${escalateDays} günü aştı: yükseltme yapılır (bir kez)` };
  }
  return {
    action: "hatirlat",
    ageDays,
    reason: (row.reminderCount ?? 0) > 0 ? `${ageDays} gündür bekliyor (tekrar hatırlatma)` : `${ageDays} gündür bekliyor`,
  };
}
