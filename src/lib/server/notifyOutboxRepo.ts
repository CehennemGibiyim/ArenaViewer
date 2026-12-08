/**
 * Bildirim teslim kuyruğu — PostgreSQL ayar deposu (a-notify).
 *
 * Kural `src/lib/notifyOutbox.ts` içinde (saf, testli). Kuyruk `notify.outbox`
 * ayar anahtarında JSON dizi olarak tutulur (en fazla 100 satır). Gönderim
 * hatası **bildirimi düşürmez**: kayıt yazılamazsa uygulama yoluna devam eder,
 * yalnız denetim özetinde `queued:false` görünür.
 *
 * Gizlilik: satırlar kimliksiz olay gövdesini taşır; görünümde hedef adres ve
 * gövde maskelenir, denetime yalnız sayaç ve kanal kimlikleri yazılır.
 */
import { getSetting, setSetting } from "./settings";
import { audit } from "./audit";
import {
  applyAttempt,
  dueEntries,
  enqueueFailures,
  maskTarget,
  outboxSummary,
  outboxView,
  parseOutbox,
  pruneOutbox,
  summarizeOutbox,
  type FailureItem,
  type OutboxEntry,
  type OutboxView,
  type OutboxSummary,
} from "@/lib/notifyOutbox";
import type { NotifyEvent } from "@/lib/notifyChannels";

const KEY = "notify.outbox";
const RETRY_TIMEOUT_MS = 8000;

export interface LoadedOutbox {
  entries: OutboxEntry[];
  skipped: number;
}

export async function loadOutbox(): Promise<LoadedOutbox> {
  let raw = "";
  try {
    raw = await getSetting(KEY);
  } catch {
    return { entries: [], skipped: 0 };
  }
  return parseOutbox(raw);
}

async function saveOutbox(entries: OutboxEntry[]): Promise<boolean> {
  const pruned = pruneOutbox(entries);
  try {
    await setSetting(KEY, JSON.stringify(pruned.entries));
    return true;
  } catch {
    return false;
  }
}

/**
 * Başarısız gönderimleri kuyruğa yazar. Çağıran yol (bildirim gönderimi)
 * yalnız bu fonksiyonu `catch` ile sarar; kuyruk yazılamazsa olay yine
 * gönderilmiş/denenmiş olarak kalır.
 */
export async function recordFailures(
  ev: NotifyEvent,
  failures: FailureItem[],
  now: Date = new Date(),
): Promise<{ added: number; updated: number; queued: boolean }> {
  if (failures.length === 0) return { added: 0, updated: 0, queued: true };
  const loaded = await loadOutbox();
  const { entries, added, updated } = enqueueFailures(loaded.entries, ev, failures, now);
  const queued = await saveOutbox(entries);
  return { added, updated, queued };
}

export interface OutboxSnapshot {
  summary: OutboxSummary;
  items: OutboxView[];
  skipped: number;
}

export async function outboxSnapshot(limit = 20): Promise<OutboxSnapshot> {
  const loaded = await loadOutbox();
  return { summary: outboxSummary(loaded.entries), items: outboxView(loaded.entries, limit), skipped: loaded.skipped };
}

export interface RetryResult {
  ran: boolean;
  due: number;
  sent: number;
  failed: number;
  dead: number;
  remaining: number;
  error?: string;
  /** Yanıtta kimlik/adres yok: yalnız kanal kimliği + maskeli sunucu. */
  details: { channelId: string; target: string; ok: boolean; status: number | null }[];
}

/**
 * Zamanı gelmiş kuyruk satırlarını dener. `dryRun` hiçbir istek atmaz ve
 * kuyruğu yazmaz. Her satır 8 sn ile sınırlıdır; bir kanalın hatası diğerini
 * engellemez.
 */
export async function retryDue(opts: {
  now?: Date;
  dryRun?: boolean;
  limit?: number;
  actor?: { id: number; username: string } | null;
}): Promise<RetryResult> {
  const now = opts.now ?? new Date();
  const loaded = await loadOutbox();
  const due = dueEntries(loaded.entries, now).slice(0, Math.max(1, Math.min(20, opts.limit ?? 5)));
  if (due.length === 0) {
    return { ran: true, due: 0, sent: 0, failed: 0, dead: 0, remaining: loaded.entries.filter((e) => e.state === "bekliyor").length, details: [] };
  }
  if (opts.dryRun) {
    return {
      ran: false,
      due: due.length,
      sent: 0,
      failed: 0,
      dead: 0,
      remaining: loaded.entries.filter((e) => e.state === "bekliyor").length,
      details: due.map((e) => ({ channelId: e.channelId, target: maskTarget(e.url), ok: false, status: null })),
    };
  }

  const byKey = new Map(loaded.entries.map((e) => [e.key, e] as const));
  const details: RetryResult["details"] = [];
  let sent = 0;
  let failed = 0;
  for (const entry of due) {
    const started = Date.now();
    let ok = false;
    let status: number | null = null;
    let error = "";
    try {
      const r = await fetch(entry.url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(entry.body),
        signal: AbortSignal.timeout(RETRY_TIMEOUT_MS),
      });
      ok = r.ok;
      status = r.status;
      if (!ok) error = `HTTP ${r.status}`;
    } catch (e) {
      error = e instanceof Error ? (e.name === "TimeoutError" ? "zaman aşımı" : e.message) : "hata";
    }
    const updated = applyAttempt(entry, { ok, error }, now);
    byKey.set(entry.key, updated);
    details.push({ channelId: entry.channelId, target: maskTarget(entry.url), ok, status });
    if (ok) sent++;
    else failed++;
  }

  const entries = [...byKey.values()];
  const queued = await saveOutbox(entries);
  const summary = outboxSummary(entries, now);
  const dead = entries.filter((e) => e.state === "olu").length;
  // Zamanlanmış (Bearer) çağrıda actor yoktur: `audit` bunu "sistem" olarak
  // yazar. Denemeler her durumda denetime düşer (adres/gövde yazılmaz).
  await audit(opts.actor ?? null, "notify.outbox_retry", "setting", KEY, {
    due: due.length,
    sent,
    failed,
    dead,
    persisted: queued,
    ms: Date.now() - now.getTime(),
  });
  return {
    ran: true,
    due: due.length,
    sent,
    failed,
    dead,
    remaining: summary.pending,
    details,
    ...(queued ? {} : { error: "Kuyruk yazılamadı (denemeler yapıldı)" }),
  };
}

/** Kayıt sonrası denetim özeti (tekrar kullanılabilir). */
export function outboxAuditSummary(entries: OutboxEntry[], extra: Record<string, unknown> = {}): Record<string, unknown> {
  return summarizeOutbox(entries, extra);
}
