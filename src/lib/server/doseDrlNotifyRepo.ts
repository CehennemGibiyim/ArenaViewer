import { and, eq, inArray, isNotNull } from "drizzle-orm";
import { db } from "@/db";
import { doseDrlHistory, users } from "@/db/schema";
import { getUserEmail } from "./emailIdentityRepo";
import {
  assigneeMessage, drlAssigneeSettingKey, parseDrlAssignee, planAssigneeDelivery,
  type DrlAssigneeMode,
} from "@/lib/doseDrlAssignee";
import { audit } from "./audit";
import { loadNotifyChannels, sendToChannels, summarizeSend } from "./notifyDispatch";
import { getSetting, setSetting } from "./settings";
import { loadDrlQueue } from "./doseDrlRepo";
import {
  drlNotifyStateKey, notifyResultNote, parseNotifyState, planQueueNotify, queueSignature,
  type DrlNotifySkip, type DrlNotifyState,
} from "@/lib/doseDrlNotify";

export interface DrlNotifyOutcome {
  send: boolean;
  skip?: DrlNotifySkip;
  sent: number;
  ok: number;
  channels: number;
  note: string;
  /** Son başarılı/denenmiş bildirimin zamanı (varsa). */
  lastAt: string | null;
  /** Atanan kişi (varsa) ve bildirimin gerçekten kime yönlendirildiği. */
  assignee: string | null;
  assigneeMode?: DrlAssigneeMode;
}

/** Kuyruğun son bildirim zamanı (panel «son bildirim» satırı için). */
export async function loadDrlNotifyState(org?: string | null): Promise<DrlNotifyState | null> {
  try {
    return parseNotifyState(await getSetting(drlNotifyStateKey(org)));
  } catch {
    return null;
  }
}

/** Kurumun atanmış DRL onay sorumlusu (kullanıcı adı) ya da null. */
export async function loadDrlAssignee(org?: string | null): Promise<string | null> {
  try {
    const parsed = parseDrlAssignee(await getSetting(drlAssigneeSettingKey(org)));
    return parsed.ok ? parsed.username : null;
  } catch {
    return null;
  }
}

/**
 * Atanan kişiyi çözer: etkin kullanıcı + radyolog/yönetici rolü.
 *
 * Rol kontrolü bilinçli: atama **onay yetkisi olmayan** bir kullanıcıya
 * yapılırsa bildirim boşa gider. E-posta çözümü ayrı ve sessizdir (yoksa "").
 */
export async function resolveDrlAssignee(username: string): Promise<{
  ok: boolean;
  id?: number;
  username?: string;
  email?: string;
  error?: string;
}> {
  try {
    const rows = await db
      .select({ id: users.id, username: users.username, role: users.role, active: users.active })
      .from(users)
      .where(eq(users.username, username))
      .limit(1);
    const u = rows[0];
    if (!u) return { ok: false, error: "Kullanıcı bulunamadı" };
    if (!u.active) return { ok: false, error: "Kullanıcı etkin değil" };
    if (u.role !== "radyolog" && u.role !== "yonetici") {
      return { ok: false, error: "Atama yalnız radyolog veya yöneticiye yapılabilir (onay yetkisi gerekir)" };
    }
    const email = await getUserEmail(u.id).catch(() => "");
    return { ok: true, id: u.id, username: u.username, email };
  } catch {
    return { ok: false, error: "Kullanıcı okunamadı" };
  }
}

/** Atama adayları: etkin radyolog/yöneticiler (e-posta **adresi** dönmez). */
export async function listDrlAssigneeCandidates(): Promise<{ username: string; role: string; hasEmail: boolean }[]> {
  try {
    const rows = await db
      .select({ username: users.username, role: users.role, emailCipher: users.emailCipher })
      .from(users)
      .where(and(eq(users.active, true), inArray(users.role, ["radyolog", "yonetici"])))
      .orderBy(users.username)
      .limit(50);
    return rows.map((r) => ({ username: r.username, role: r.role, hasEmail: !!r.emailCipher }));
  } catch {
    return [];
  }
}

/** Atamayı yazar/kaldırır; değişiklik denetime yazılır (adres yok). */
export async function saveDrlAssignee(p: {
  username: string | null;
  actor: { id: number; username: string; org?: string };
  org?: string | null;
}): Promise<{ ok: true; emailMissing: boolean } | { ok: false; error: string }> {
  let emailMissing = false;
  if (p.username) {
    const who = await resolveDrlAssignee(p.username);
    if (!who.ok) return { ok: false, error: who.error ?? "Atama yapılamadı" };
    emailMissing = !who.email;
  }
  try {
    await setSetting(drlAssigneeSettingKey(p.org), p.username ?? "");
  } catch {
    return { ok: false, error: "Atama yazılamadı" };
  }
  await audit(p.actor, "dose.drl_queue_assignee", "setting", drlAssigneeSettingKey(p.org), {
    scope: (p.org ?? "") ? "kurum" : "genel",
    assignee: p.username,
    cleared: p.username === null,
    emailMissing,
  });
  return { ok: true, emailMissing };
}

/**
 * Onay kuyruğunu kurumun bildirim kanallarına iletir.
 *
 * Tekrar koruması `planQueueNotify` içinde (aynı küme 24 saat, her durumda
 * 60 dakika). Gönderim **sürümü onaylamaz**; canlı DRL değişmez. Kanal yoksa
 * «gönderildi» denmez ve durum kaydı yazılmaz (kanal sonradan yapılandırılınca
 * bildirim gidebilsin).
 */
export async function notifyDrlQueue(p: {
  org?: string | null;
  actor: { id: number | null; username: string; org?: string };
  now?: Date;
}): Promise<DrlNotifyOutcome> {
  const now = p.now ?? new Date();
  const { queue } = await loadDrlQueue({ org: p.org, actorId: 0 });
  const state = await loadDrlNotifyState(p.org);
  const plan = planQueueNotify({ queue, state, now });

  const assigneeName = await loadDrlAssignee(p.org);
  const who = assigneeName ? await resolveDrlAssignee(assigneeName) : null;
  const assignee = assigneeName
    ? { username: assigneeName, email: who?.ok ? (who.email ?? "") : "" }
    : null;

  if (!plan.send) {
    return {
      send: false, skip: plan.skip, sent: 0, ok: 0, channels: 0,
      note: notifyResultNote({ send: false, skip: plan.skip, sent: 0, ok: 0, channels: 0 }),
      lastAt: state?.at ?? null,
      assignee: assigneeName,
      assigneeMode: assignee ? "kisi" : "kanal",
    };
  }

  const { channels } = await loadNotifyChannels();
  const delivery = planAssigneeDelivery({ assignee, channels });
  if (delivery.channels.length === 0) {
    return {
      send: false, sent: 0, ok: 0, channels: 0,
      note: `${notifyResultNote({ send: true, sent: 0, ok: 0, channels: 0 })} ${delivery.note}`.trim(),
      lastAt: state?.at ?? null,
      assignee: assigneeName,
      assigneeMode: delivery.mode,
    };
  }

  const results = await sendToChannels(delivery.channels, {
    kind: "drl_approval",
    severity: plan.severity,
    studyUid: "",
    message: assigneeMessage(plan.message, assigneeName),
    at: now.toISOString(),
  });
  const ok = results.filter((r) => r.ok).length;

  // Durum kaydı: gönderim **denendiği** an ve sürüm imzası. Kısmi başarı da
  // yazılır (ok sayısı denetimde görünür) — böylece kanal hatası sonsuz tekrar
  // döngüsüne dönüşmez.
  const next: DrlNotifyState = {
    at: now.toISOString(),
    ids: queueSignature(queue),
    pending: queue.pending,
    channels: results.length,
    ok,
  };
  try {
    await setSetting(drlNotifyStateKey(p.org), JSON.stringify(next));
  } catch {
    /* ayar yazılamazsa bildirim yine gitti; durum kaydı bir sonraki çağrıda yeniden denenir */
  }
  await audit(p.actor, "dose.drl_queue_notify", "setting", drlNotifyStateKey(p.org), {
    pending: queue.pending,
    stale: queue.stale,
    assignee: assigneeName,
    assigneeMode: delivery.mode,
    ...summarizeSend(results),
  });

  return {
    send: true, sent: results.length, ok, channels: results.length,
    note: `${notifyResultNote({ send: true, sent: results.length, ok, channels: results.length })} ${delivery.note}`.trim(),
    lastAt: next.at,
    assignee: assigneeName,
    assigneeMode: delivery.mode,
  };
}

/** Zamanlanmış taramada bildirilecek kurum üst sınırı (tek turda iş sınırlı kalsın). */
export const DRL_NOTIFY_SWEEP_MAX_ORGS = 50;

/**
 * Zamanlanmış tarama: **bekleyen DRL sürümü olan** kurumlar için kuyruk
 * bildirimini dener.
 *
 * Neden kurum listesi veritabanından: tarama bir cron'dur, hangi kurumun
 * bekleyen sürümü olduğunu istemci söylemez. Yalnız bekleyen satırı olan
 * kurumlar taranır (boş kurumlara bildirim gitmez); tekrar koruması
 * `planQueueNotify` içindedir — aynı küme 24 saat, her durumda 60 dakika.
 *
 * Hata yutulur ve `failed` sayılır: DRL bildirimi kapanış döngüsü taramasını
 * **düşürmez** (bir kurumun kanal hatası diğerlerini engellemez).
 */
export async function sweepDrlQueueNotify(p?: { now?: Date }): Promise<{
  orgs: number;
  sent: number;
  ok: number;
  skipped: { org: string; skip: DrlNotifySkip }[];
  failed: number;
}> {
  let orgs: string[] = [];
  try {
    const rows = await db
      .select({ org: doseDrlHistory.org })
      .from(doseDrlHistory)
      .where(eq(doseDrlHistory.status, "bekliyor"))
      .groupBy(doseDrlHistory.org);
    orgs = rows.map((r) => r.org ?? "").slice(0, DRL_NOTIFY_SWEEP_MAX_ORGS);
  } catch {
    return { orgs: 0, sent: 0, ok: 0, skipped: [], failed: 0 };
  }

  let sent = 0;
  let ok = 0;
  let failed = 0;
  const skipped: { org: string; skip: DrlNotifySkip }[] = [];
  for (const org of orgs) {
    try {
      const out = await notifyDrlQueue({ org, actor: { id: null, username: "cron" }, now: p?.now });
      if (out.send) {
        sent += out.sent;
        ok += out.ok;
      } else if (out.skip) {
        skipped.push({ org, skip: out.skip });
      }
    } catch {
      failed++;
    }
  }
  return { orgs: orgs.length, sent, ok, skipped, failed };
}
