import { eq } from "drizzle-orm";
import { db } from "@/db";
import { doseDrlHistory } from "@/db/schema";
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
}

/** Kuyruğun son bildirim zamanı (panel «son bildirim» satırı için). */
export async function loadDrlNotifyState(org?: string | null): Promise<DrlNotifyState | null> {
  try {
    return parseNotifyState(await getSetting(drlNotifyStateKey(org)));
  } catch {
    return null;
  }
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

  if (!plan.send) {
    return {
      send: false, skip: plan.skip, sent: 0, ok: 0, channels: 0,
      note: notifyResultNote({ send: false, skip: plan.skip, sent: 0, ok: 0, channels: 0 }),
      lastAt: state?.at ?? null,
    };
  }

  const { channels } = await loadNotifyChannels();
  if (channels.length === 0) {
    return {
      send: false, sent: 0, ok: 0, channels: 0,
      note: notifyResultNote({ send: true, sent: 0, ok: 0, channels: 0 }),
      lastAt: state?.at ?? null,
    };
  }

  const results = await sendToChannels(channels, {
    kind: "drl_approval",
    severity: plan.severity,
    studyUid: "",
    message: plan.message,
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
    ...summarizeSend(results),
  });

  return {
    send: true, sent: results.length, ok, channels: results.length,
    note: notifyResultNote({ send: true, sent: results.length, ok, channels: results.length }),
    lastAt: next.at,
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
