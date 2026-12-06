/**
 * DRL onay kuyruğu için **dış** bildirim (e-posta / SMS / çağrı cihazı / webhook).
 *
 * Neden: kuyruk yalnız uygulamaya giren kişiye görünür. «Onay zorunlu» modda
 * bekleyen sürüm, ikinci radyolog panele hiç girmezse günlerce bekler ve
 * kurumun kalite eşiği eski değerde kalır. Mevcut `notifyChannels` altyapısı
 * (kurumun kendi SMTP/SMS/pager ağ geçidi) burada yeniden kullanılır.
 *
 * Dürüst sınırlar — bunlar bilinçli:
 *  - Bildirim **kimseyi atamaz**: kime gideceğini kanal yapılandırması belirler,
 *    uygulama «şu radyolog onaylasın» demez.
 *  - Bildirim göndermek sürümü **onaylamaz**; canlı DRL değişmez.
 *  - Tekrar koruması vardır: aynı sürüm kümesi için `DRL_NOTIFY_REPEAT_HOURS`
 *    içinde tekrar gönderilmez, her durumda `DRL_NOTIFY_MIN_INTERVAL_MIN`
 *    dakikadan sık gönderim yapılmaz (kanal yorgunluğu / olay fırtınası yok).
 *  - Otomatik zamanlayıcı **yoktur**: gönderim elle tetiklenir (panel/zil) ya da
 *    çağıran iş tarafından; bu dilim bir arka plan işi kurmaz.
 */
import type { DrlQueueSummary } from "./doseDrlQueue";

/** Ayarlar tablosundaki anahtar (kurum kapsamı `dose.drlQueueNotify.<org>`). */
export const DRL_NOTIFY_STATE_KEY = "dose.drlQueueNotify";
/** Aynı sürüm kümesi bu süre içinde yeniden bildirilmez. */
export const DRL_NOTIFY_REPEAT_HOURS = 24;
/** Kümeler değişse bile bundan sık bildirim gitmez. */
export const DRL_NOTIFY_MIN_INTERVAL_MIN = 60;

export function drlNotifyStateKey(org?: string | null): string {
  const clean = (org ?? "").trim().toLowerCase().replace(/[^a-z0-9_-]+/g, "_").replace(/^_+|_+$/g, "");
  return clean ? `${DRL_NOTIFY_STATE_KEY}.${clean}` : DRL_NOTIFY_STATE_KEY;
}

export interface DrlNotifyState {
  /** Son gönderim anı (ISO). */
  at: string;
  /** Gönderilen sürüm kimlikleri (tekrar koruması için). */
  ids: number[];
  /** Gönderim anındaki bekleyen sayısı. */
  pending: number;
  /** Kaç kanala iletildi / kaçı başarılı. */
  channels: number;
  ok: number;
}

/** Bozuk/eksik durum kaydı `null` döner — «bildirildi» varsayılmaz. */
export function parseNotifyState(raw: string | null | undefined): DrlNotifyState | null {
  if (!raw || !raw.trim()) return null;
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!data || typeof data !== "object") return null;
  const o = data as Record<string, unknown>;
  const at = typeof o.at === "string" && Number.isFinite(Date.parse(o.at)) ? o.at : "";
  if (!at) return null;
  const ids = Array.isArray(o.ids)
    ? Array.from(new Set(o.ids.filter((v): v is number => typeof v === "number" && Number.isFinite(v) && v > 0)))
    : [];
  const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? Math.floor(v) : 0);
  return { at, ids, pending: num(o.pending), channels: num(o.channels), ok: num(o.ok) };
}

/** Kuyruğun kimlik imzası (sıra bağımsız). */
export function queueSignature(q: Pick<DrlQueueSummary, "items" | "pending">): number[] {
  return q.items.map((i) => i.id).sort((a, b) => a - b);
}

export type DrlNotifySkip = "bekleyen-yok" | "ayni-kume" | "cok-sik";

export interface DrlNotifyPlan {
  send: boolean;
  /** Gönderim yoksa nedeni (kullanıcıya açık metinle gösterilir). */
  skip?: DrlNotifySkip;
  /** `send` ise kanal önem eşiği: 3 günü aşan bekleyen varken `yuksek`. */
  severity: "orta" | "yuksek";
  /** Kimliksiz, tek cümlelik olay metni (hasta/çalışma bilgisi yok). */
  message: string;
  /** Son gönderimden bu yana geçen dakika (yoksa null). */
  sinceMinutes: number | null;
}

const MIN_MS = 60_000;

/**
 * Bildirim gönderilsin mi?
 *
 * Sıra: bekleyen yok → gönderilmez; son gönderim çok yakın → gönderilmez;
 * aynı sürüm kümesi 24 saat içinde bildirildi → gönderilmez; aksi halde gönder.
 */
export function planQueueNotify(p: {
  queue: Pick<DrlQueueSummary, "pending" | "stale" | "oldestDays" | "items">;
  state: DrlNotifyState | null;
  now?: Date | string | number;
}): DrlNotifyPlan {
  const nowMs = p.now === undefined ? Date.now() : typeof p.now === "string" ? Date.parse(p.now) : p.now instanceof Date ? p.now.getTime() : Number(p.now);
  const ms = Number.isFinite(nowMs) ? nowMs : Date.now();
  const sinceMs = p.state ? ms - Date.parse(p.state.at) : null;
  const sinceMinutes = sinceMs === null || !Number.isFinite(sinceMs) ? null : Math.max(0, Math.floor(sinceMs / MIN_MS));

  const severity: "orta" | "yuksek" = p.queue.stale > 0 ? "yuksek" : "orta";
  const parca = [`DRL onayı bekliyor: ${p.queue.pending} sürüm`];
  if (p.queue.stale > 0) parca.push(`en eskisi ${p.queue.oldestDays} gündür onaylanmadı`);
  parca.push("onay ikinci bir radyologda; canlı DRL değişmedi");
  const message = `${parca.join(" · ")}.`;

  if (p.queue.pending === 0) return { send: false, skip: "bekleyen-yok", severity, message, sinceMinutes };
  if (sinceMinutes !== null && sinceMinutes < DRL_NOTIFY_MIN_INTERVAL_MIN) {
    return { send: false, skip: "cok-sik", severity, message, sinceMinutes };
  }
  if (p.state && sinceMinutes !== null && sinceMinutes < DRL_NOTIFY_REPEAT_HOURS * 60) {
    const same = queueSignature(p.queue).join(",") === [...p.state.ids].sort((a, b) => a - b).join(",");
    if (same) return { send: false, skip: "ayni-kume", severity, message, sinceMinutes };
  }
  return { send: true, severity, message, sinceMinutes };
}

/** Kullanıcıya gösterilecek kısa sonuç metni (uydurma «gönderildi» yok). */
export function notifyResultNote(r: { send: boolean; skip?: DrlNotifySkip; sent: number; ok: number; channels: number }): string {
  if (!r.send) {
    if (r.skip === "bekleyen-yok") return "Bekleyen DRL sürümü yok; bildirim gönderilmedi.";
    if (r.skip === "ayni-kume") return `Aynı sürümler ${DRL_NOTIFY_REPEAT_HOURS} saat içinde bildirildi; tekrar gönderilmedi.`;
    if (r.skip === "cok-sik") return `Son bildirimden bu yana ${DRL_NOTIFY_MIN_INTERVAL_MIN} dakika geçmedi; tekrar gönderilmedi.`;
    return "Bildirim gönderilmedi.";
  }
  if (r.channels === 0) return "Bildirim kanalı yapılandırılmamış (Yönetim → bildirim kanalları).";
  return `Bildirim ${r.channels} kanala denendi, ${r.ok} başarılı.`;
}
