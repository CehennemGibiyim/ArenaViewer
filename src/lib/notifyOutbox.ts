/**
 * Bildirim teslim kuyruğu (a-notify) — saf kural çekirdeği.
 *
 * Neden: kanal gönderimi **ateşle-ve-unut** idi. Ağ geçidi kapalıysa, DNS
 * düşmüşse ya da 8 sn zaman aşımına uğradıysa kritik bulgu bildirimi yalnız
 * denetim kaydında "hata" satırı olarak kalıyordu; kimse yeniden denemiyordu.
 * Bu modül başarısız gönderimleri **sonlu geri çekilmeli** (30 sn → 2 dk → 10 dk)
 * kuyruğa alır, tekrar dener ve 4. başarısızlıktan sonra **ölü mektup** olarak
 * işaretler. Ölü mektup sessizce kaybolmaz: Yönetim → Entegrasyon kartında
 * sayısı görünür ve denetim kaydına yazılır.
 *
 * Gizlilik: kuyruk **kimliksiz olay gövdesini** taşır (kanal gönderiminin
 * kendisiyle aynı sözleşme); hasta adı/numarası yoktur. Liste görünümünde
 * hedef adres ve gövde **gösterilmez** — yalnız maskelenmiş sunucu adı.
 */
import type { NotifyEvent } from "./notifyChannels";

export type OutboxState = "bekliyor" | "gonderildi" | "olu";

/** Kuyrukta tutulacak en fazla kayıt (eski teslim edilmişler önce düşer). */
export const MAX_OUTBOX = 100;
/** Toplam deneme sınırı: ilk gönderim + 3 tekrar. */
export const MAX_ATTEMPTS = 4;
/** Başarısız denemeden sonra beklenecek süreler (ms): 30 sn, 2 dk, 10 dk. */
export const RETRY_DELAYS_MS = [30_000, 120_000, 600_000] as const;
/** Teslim edilmiş kayıtların görünümde kalma süresi. */
export const DELIVERED_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_ERROR = 160;

export interface OutboxEntry {
  /** `eventKey|channelId` — aynı olay/kanal tekrar kuyruğa girerse güncellenir. */
  key: string;
  channelId: string;
  kind: string;
  /** Kanalın POST adresi (görünümde maskelenir, denetime yazılmaz). */
  url: string;
  /** Kimliksiz olay gövdesi (tekrar gönderimde birebir kullanılır). */
  body: Record<string, unknown>;
  attempts: number;
  firstAt: string;
  lastAt: string;
  /** Bir sonraki deneme zamanı (ölü/teslim edilmişte son deneme zamanı). */
  nextAt: string;
  lastError: string | null;
  state: OutboxState;
}

/** Olay kimliği: aynı olayın tekrar kuyruğa girmesini engeller. */
export function outboxEventKey(ev: NotifyEvent): string {
  const at = (ev.at ?? "").trim();
  return [ev.kind ?? "critical_finding", ev.severity, ev.studyUid, at].join("|");
}

export function outboxKey(ev: NotifyEvent, channelId: string): string {
  return `${outboxEventKey(ev)}|${channelId}`;
}

/** Kaçıncı başarısızlıktan sonra ne kadar beklenir? Sınır aşıldıysa `null` (ölü mektup). */
export function retryDelayMs(failedAttempts: number): number | null {
  if (!Number.isFinite(failedAttempts) || failedAttempts < 1) return RETRY_DELAYS_MS[0];
  if (failedAttempts > RETRY_DELAYS_MS.length) return null;
  return RETRY_DELAYS_MS[failedAttempts - 1];
}

/** Hata metnini kısaltır; satır sonları ve URL'ler görünüm için sadeleşir. */
export function safeErrorText(v: unknown): string {
  const text = String(v ?? "")
    .replace(/[\r\n\t]+/g, " ")
    .replace(/https?:\/\/\S+/gi, "(adres)")
    .replace(/\s+/g, " ")
    .trim();
  if (!text) return "hata";
  return text.length > MAX_ERROR ? `${text.slice(0, MAX_ERROR - 1)}…` : text;
}

/** Hedef adresin yalnız sunucu adı (yol/sorgu/anahtar görünmez). */
export function maskTarget(url: string): string {
  try {
    const u = new URL(url);
    return u.host || "(adres)";
  } catch {
    return "(adres)";
  }
}

/** Alıcı maskesi: `r***@kurum.local` / `+90***42`. */
export function maskRecipient(to: string | undefined): string {
  const v = String(to ?? "").trim();
  if (!v) return "";
  const at = v.indexOf("@");
  if (at > 0) {
    const head = v.slice(0, 1);
    return `${head}***${v.slice(at)}`;
  }
  if (v.length <= 3) return "***";
  return `${v.slice(0, 3)}***${v.slice(-2)}`;
}

export interface FailureItem {
  channelId: string;
  kind: string;
  url: string;
  body: Record<string, unknown>;
  error?: string;
}

/**
 * Başarısız gönderimleri kuyruğa ekler.
 *
 * Aynı olay + kanal ikinci kez kuyruğa girerse **yeni satır açılmaz**: mevcut
 * satırın deneme sayısı artar (tekrar denemesinin kendisi de başarısız olduysa
 * aynı satır ilerler). Dönen `added`/`updated` sayaçları denetim özetine gider.
 */
export function enqueueFailures(
  existing: OutboxEntry[],
  ev: NotifyEvent,
  failures: FailureItem[],
  now: Date = new Date(),
): { entries: OutboxEntry[]; added: number; updated: number } {
  const at = now.toISOString();
  const map = new Map(existing.map((e) => [e.key, e] as const));
  let added = 0;
  let updated = 0;
  for (const f of failures) {
    const key = outboxKey(ev, f.channelId);
    const prev = map.get(key);
    const attempts = (prev?.attempts ?? 0) + 1;
    const delay = retryDelayMs(attempts);
    const state: OutboxState = delay === null ? "olu" : "bekliyor";
    const entry: OutboxEntry = {
      key,
      channelId: f.channelId,
      kind: f.kind,
      url: f.url,
      body: f.body,
      attempts,
      firstAt: prev?.firstAt ?? at,
      lastAt: at,
      nextAt: delay === null ? at : new Date(now.getTime() + delay).toISOString(),
      lastError: safeErrorText(f.error ?? "gönderim başarısız"),
      state,
    };
    if (prev) updated++;
    else added++;
    map.set(key, entry);
  }
  return { entries: [...map.values()], added, updated };
}

/** Bir deneme sonucunu satıra uygular (tekrar denemesi veya teslim). */
export function applyAttempt(
  entry: OutboxEntry,
  result: { ok: boolean; error?: string },
  now: Date = new Date(),
): OutboxEntry {
  const at = now.toISOString();
  if (result.ok) {
    return { ...entry, attempts: entry.attempts + 1, lastAt: at, nextAt: at, lastError: null, state: "gonderildi" };
  }
  const attempts = entry.attempts + 1;
  const delay = retryDelayMs(attempts);
  return {
    ...entry,
    attempts,
    lastAt: at,
    nextAt: delay === null ? at : new Date(now.getTime() + delay).toISOString(),
    lastError: safeErrorText(result.error ?? "gönderim başarısız"),
    state: delay === null ? "olu" : "bekliyor",
  };
}

/** Şu anda denenmesi gereken satırlar (bekleyen + zamanı gelmiş). */
export function dueEntries(entries: OutboxEntry[], now: Date = new Date()): OutboxEntry[] {
  const t = now.getTime();
  return entries
    .filter((e) => e.state === "bekliyor")
    .filter((e) => {
      const n = Date.parse(e.nextAt);
      return Number.isNaN(n) || n <= t;
    })
    .sort((a, b) => Date.parse(a.nextAt) - Date.parse(b.nextAt));
}

/**
 * Kuyruğu sınırlar: bekleyen ve ölü mektuplar korunur, teslim edilmişler
 * önce yaşlandırılır (7 gün), sonra en eski olanlar düşürülür. Sessiz kayıp
 * yok: `dropped` sayısı çağırana döner.
 */
export function pruneOutbox(
  entries: OutboxEntry[],
  now: Date = new Date(),
  max = MAX_OUTBOX,
): { entries: OutboxEntry[]; dropped: number } {
  const cutoff = now.getTime() - DELIVERED_RETENTION_MS;
  let kept = entries.filter((e) => {
    if (e.state !== "gonderildi") return true;
    const t = Date.parse(e.lastAt);
    return Number.isNaN(t) || t >= cutoff;
  });
  let dropped = entries.length - kept.length;
  if (kept.length > max) {
    const keepPending = kept.filter((e) => e.state !== "gonderildi");
    const delivered = kept
      .filter((e) => e.state === "gonderildi")
      .sort((a, b) => Date.parse(b.lastAt) - Date.parse(a.lastAt));
    const room = Math.max(0, max - keepPending.length);
    dropped += Math.max(0, delivered.length - room);
    kept = [...keepPending, ...delivered.slice(0, room)];
  }
  return { entries: kept, dropped };
}

/** Depodan gelen JSON'u tolere ederek çözer; bozuk satırlar sayılır. */
export function parseOutbox(raw: unknown): { entries: OutboxEntry[]; skipped: number } {
  let data = raw;
  if (typeof raw === "string") {
    if (!raw.trim()) return { entries: [], skipped: 0 };
    try {
      data = JSON.parse(raw);
    } catch {
      return { entries: [], skipped: 1 };
    }
  }
  if (!Array.isArray(data)) return { entries: [], skipped: 0 };
  const out: OutboxEntry[] = [];
  const seen = new Set<string>();
  let skipped = 0;
  for (const item of data) {
    if (!item || typeof item !== "object") { skipped++; continue; }
    const r = item as Record<string, unknown>;
    const key = String(r.key ?? "").trim();
    const channelId = String(r.channelId ?? "").trim();
    const url = String(r.url ?? "").trim();
    const body = r.body;
    const state = String(r.state ?? "");
    if (!key || !channelId || !/^https?:\/\//i.test(url) || !body || typeof body !== "object" || Array.isArray(body)) { skipped++; continue; }
    if (state !== "bekliyor" && state !== "gonderildi" && state !== "olu") { skipped++; continue; }
    if (seen.has(key)) { skipped++; continue; }
    seen.add(key);
    const attempts = Number(r.attempts);
    out.push({
      key,
      channelId,
      kind: String(r.kind ?? "webhook"),
      url,
      body: body as Record<string, unknown>,
      attempts: Number.isFinite(attempts) && attempts > 0 ? Math.floor(attempts) : 1,
      firstAt: String(r.firstAt ?? ""),
      lastAt: String(r.lastAt ?? ""),
      nextAt: String(r.nextAt ?? ""),
      lastError: r.lastError ? safeErrorText(r.lastError) : null,
      state: state as OutboxState,
    });
  }
  return { entries: out, skipped };
}

export interface OutboxSummary {
  pending: number;
  dead: number;
  delivered: number;
  due: number;
  nextAt: string | null;
  lastError: string | null;
}

export function outboxSummary(entries: OutboxEntry[], now: Date = new Date()): OutboxSummary {
  const pending = entries.filter((e) => e.state === "bekliyor");
  const dead = entries.filter((e) => e.state === "olu");
  const delivered = entries.filter((e) => e.state === "gonderildi");
  const due = dueEntries(entries, now);
  const next = pending
    .map((e) => e.nextAt)
    .filter((v) => v)
    .sort((a, b) => Date.parse(a) - Date.parse(b));
  const lastDead = dead
    .slice()
    .sort((a, b) => Date.parse(b.lastAt) - Date.parse(a.lastAt))[0];
  return {
    pending: pending.length,
    dead: dead.length,
    delivered: delivered.length,
    due: due.length,
    nextAt: next[0] ?? null,
    lastError: lastDead?.lastError ?? pending.find((e) => e.lastError)?.lastError ?? null,
  };
}

/** Liste görünümü: hedef adres ve gövde **çıkarılır**, yalnız maske kalır. */
export interface OutboxView {
  key: string;
  channelId: string;
  kind: string;
  target: string;
  attempts: number;
  state: OutboxState;
  firstAt: string;
  lastAt: string;
  nextAt: string;
  lastError: string | null;
  event: string;
}

export function outboxView(entries: OutboxEntry[], limit = 20): OutboxView[] {
  const order: Record<OutboxState, number> = { bekliyor: 0, olu: 1, gonderildi: 2 };
  return entries
    .slice()
    .sort((a, b) => (order[a.state] - order[b.state]) || (Date.parse(b.lastAt) - Date.parse(a.lastAt)))
    .slice(0, Math.max(0, limit))
    .map((e) => ({
      key: e.key,
      channelId: e.channelId,
      kind: e.kind,
      target: maskTarget(e.url),
      attempts: e.attempts,
      state: e.state,
      firstAt: e.firstAt,
      lastAt: e.lastAt,
      nextAt: e.nextAt,
      lastError: e.lastError,
      event: String(e.body.event ?? "—"),
    }));
}

/** Denetim için kısa özet: sayaç + kanal kimlikleri (URL/gövde/kişi yok). */
export function summarizeOutbox(
  entries: OutboxEntry[],
  extra: Record<string, unknown> = {},
  now: Date = new Date(),
): Record<string, unknown> {
  const s = outboxSummary(entries, now);
  return {
    pending: s.pending,
    dead: s.dead,
    delivered: s.delivered,
    due: s.due,
    deadChannels: entries.filter((e) => e.state === "olu").map((e) => e.channelId).slice(0, 10),
    ...extra,
  };
}
