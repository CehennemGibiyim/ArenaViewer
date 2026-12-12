/**
 * a-notify — gerçek Web Push gönderimi (RFC 8030/8188/8291/8292).
 *
 * Sağlayıcı SDK'sı **yok**: şifreleme `src/lib/webPush.ts` içinde `node:crypto`
 * ile yapılır, taşıma düz `fetch`'tir. Böylece FCM/APNs bağımlılığı ve onların
 * kimlik bilgileri gerekmez — tarayıcının ürettiği abonelik ucu doğrudan kullanılır.
 *
 * Davranış sözleşmesi (çağıran `notifyDispatch` bunlara güvenir):
 *  - **Asla istisna fırlatmaz**; sonuç `PushResult[]` olarak döner.
 *  - VAPID yapılandırılmamışsa gönderim denenmez, `skipped` döner (sessiz atlama
 *    panelde ve denetimde görünür).
 *  - 404/410 → abonelik **ölü** işaretlenir ve bir daha denenmez.
 *  - 429/5xx → sayaç artar; kuyruk (`notifyOutbox`) yeniden dener.
 *  - 413 → yapılandırma hatası (yük küçültülmeli), tekrar denenmez.
 *  - Denetime **uç adresi yazılmaz**, yalnız abonelik `tag`'i ve sonuç kodu.
 */
import { audit } from "./audit";
import {
  PUSH_SETTINGS_DEFAULT, buildPushPayload, flattenMessage, parsePushSettings, pushPayloadBytes, shouldPush,
  type PushSettings,
} from "@/lib/pushAlerts";
import {
  analyzePushResponse, encryptPushPayload, fromB64url, planPushRequest,
  validateSubscription, validateVapid, type VapidConfig,
} from "@/lib/webPush";
import type { NotifyEvent } from "@/lib/notifyChannels";
import { getSetting, setSetting } from "./settings";
import { liveSubscriptions, liveSubscriptionsForUser, markDelivered, markFailed } from "./pushSubscriptions";

/** Ortam değişkenleri (kurumsal kurulumda .env; panelden değiştirilebilir). */
export const PUSH_ENV = {
  publicKey: "VAPID_PUBLIC_KEY",
  privateKey: "VAPID_PRIVATE_KEY",
  subject: "VAPID_SUBJECT",
} as const;

const SETTING_KEY = "pushSettings";
const TIMEOUT_MS = 8000;

export { PUSH_SETTINGS_DEFAULT, parsePushSettings } from "@/lib/pushAlerts";
export type { PushSettings } from "@/lib/pushAlerts";

export async function loadPushSettings(): Promise<PushSettings> {
  try {
    return parsePushSettings(await getSetting(SETTING_KEY));
  } catch {
    return { ...PUSH_SETTINGS_DEFAULT };
  }
}

export async function savePushSettings(patch: Partial<PushSettings>): Promise<PushSettings> {
  const cur = await loadPushSettings();
  const next = parsePushSettings(JSON.stringify({ ...cur, ...patch }));
  await setSetting(SETTING_KEY, JSON.stringify(next));
  return next;
}

/**
 * VAPID yapılandırmasını çözer: ortam değişkenleri **veya** `pushVapid` ayarı.
 * Özel anahtar ayarda tutuluyorsa şifreli saklanmalıdır — bu yüzden ayar
 * yalnız panelden yazılır ve API hiç geri döndürmez (yalnız "tanımlı mı").
 */
export async function loadVapidConfig(): Promise<{ ok: boolean; config?: VapidConfig; errors: string[] }> {
  const envPub = (process.env[PUSH_ENV.publicKey] ?? "").trim();
  const envPriv = (process.env[PUSH_ENV.privateKey] ?? "").trim();
  const envSub = (process.env[PUSH_ENV.subject] ?? "").trim();
  if (envPub && envPriv) {
    const check = validateVapid({ publicKey: envPub, privateKey: envPriv, subject: envSub });
    return check.ok
      ? { ok: true, config: { publicKey: envPub, privateKey: envPriv, subject: envSub }, errors: [] }
      : { ok: false, errors: check.errors };
  }
  return { ok: false, errors: ["VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY tanımlı değil"] };
}

export interface PushResult {
  /** Abonelik kimliği (12 hex) — uç adresi değil. */
  tag: string;
  ok: boolean;
  status: number | null;
  outcome: string;
  ms: number;
  error?: string;
}

export interface PushDispatchOutcome {
  /** Hiç deneme yapıldı mı (yapılandırma/eşik nedeniyle atlandıysa false). */
  attempted: boolean;
  skipped?: string;
  results: PushResult[];
  /** Kuyruk yeniden denemesi için (429/5xx/ağ) başarısızlar. */
  retryable: number;
  /** Ölü işaretlenen abonelik sayısı. */
  dead: number;
}

/**
 * Olayı kullanıcıların canlı aboneliklerine gönderir.
 *
 * `userId` verilirse yalnız o kullanıcı, verilmezse tüm canlı abonelikler
 * hedeflenir (kritik bulgu tüm cihazlara düşer; rol filtresi çağırandadır).
 */
export async function sendPush(
  ev: NotifyEvent,
  opts: { userId?: number; timeoutMs?: number; now?: Date } = {},
): Promise<PushDispatchOutcome> {
  const settings = await loadPushSettings();
  if (!shouldPush(ev, { enabled: settings.enabled, minSeverity: settings.minSeverity })) {
    return { attempted: false, skipped: settings.enabled ? "önem eşiği" : "push kapalı", results: [], retryable: 0, dead: 0 };
  }
  const vapid = await loadVapidConfig();
  if (!vapid.ok || !vapid.config) {
    return { attempted: false, skipped: "VAPID tanımlı değil", results: [], retryable: 0, dead: 0 };
  }
  const subs = opts.userId != null
    ? await liveSubscriptionsForUser(opts.userId)
    : await liveSubscriptions();
  if (subs.length === 0) {
    return { attempted: false, skipped: "abonelik yok", results: [], retryable: 0, dead: 0 };
  }

  const payload = buildPushPayload(ev, opts.now);
  const bytes = pushPayloadBytes(payload);
  if (bytes > 3993) {
    // Nadiren: gövde kırpılmış olsa da UID/etiketler şişebilir. Küçültüp devam et.
    payload.body = flattenMessage(payload.body, 80);
  }
  const plaintext = JSON.stringify(payload);
  const timeoutMs = opts.timeoutMs ?? TIMEOUT_MS;
  const results: PushResult[] = [];
  let retryable = 0;
  let dead = 0;

  // Sıralı gönderim: push servisleri abone başına hızlı art arda isteği 429'lar.
  for (const sub of subs) {
    const started = Date.now();
    const check = validateSubscription({ endpoint: sub.endpoint, p256dh: sub.p256dh, auth: sub.auth });
    if (!check.ok) {
      await markFailed(sub.tag, { dead: true });
      dead++;
      results.push({ tag: sub.tag, ok: false, status: null, outcome: "gecersiz-abonelik", ms: 0, error: check.errors[0] });
      continue;
    }
    try {
      const enc = encryptPushPayload({
        plaintext,
        uaPublic: fromB64url(sub.p256dh),
        authSecret: fromB64url(sub.auth),
      });
      const plan = planPushRequest({
        subscription: { endpoint: sub.endpoint, p256dh: sub.p256dh, auth: sub.auth },
        payload: plaintext,
        vapid: vapid.config,
        ttl: settings.ttl,
        urgency: ev.severity === "kritik" ? "high" : "normal",
        topic: sub.tag,
        // Şifreleme yukarıda yapıldı; plan yalnız başlıkları üretir.
        precomputedBody: enc.body,
      });
      const r = await fetch(plan.url, {
        method: "POST",
        headers: plan.headers,
        body: new Uint8Array(enc.body),
        signal: AbortSignal.timeout(timeoutMs),
      });
      const retryAfter = r.headers.get("retry-after");
      const verdict = analyzePushResponse(r.status, retryAfter);
      const ms = Date.now() - started;
      if (verdict.outcome === "kabul") {
        await markDelivered(sub.tag);
      } else if (verdict.outcome === "abonelik-oldu") {
        await markFailed(sub.tag, { dead: true });
        dead++;
      } else if (verdict.outcome === "yeniden-dene") {
        await markFailed(sub.tag, { dead: false });
        retryable++;
      } else {
        await markFailed(sub.tag, { dead: false });
      }
      results.push({ tag: sub.tag, ok: verdict.outcome === "kabul", status: r.status, outcome: verdict.outcome, ms });
    } catch (e) {
      const error = e instanceof Error ? (e.name === "TimeoutError" ? "zaman aşımı" : e.message) : "hata";
      await markFailed(sub.tag, { dead: false });
      retryable++;
      results.push({ tag: sub.tag, ok: false, status: null, outcome: "yeniden-dene", ms: Date.now() - started, error });
    }
  }

  await audit(null, "notify.push", "notification", 0, {
    severity: ev.severity,
    subscriptions: subs.length,
    ok: results.filter((r) => r.ok).length,
    dead,
    retryable,
    tags: results.slice(0, 10).map((r) => `${r.tag}:${r.outcome}`),
  }).catch(() => undefined);

  return { attempted: true, results, retryable, dead };
}
