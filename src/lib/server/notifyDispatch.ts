import { parseChannels, planDispatch, type NotifyChannel, type NotifyEvent } from "@/lib/notifyChannels";
import { getSetting } from "@/lib/server/settings";
import { recordFailures } from "@/lib/server/notifyOutboxRepo";
import { sendPush } from "@/lib/server/webPushSender";

export interface SendResult {
  id: string;
  kind: string;
  ok: boolean;
  status: number | null;
  ms: number;
  error?: string;
  /** Başarısız gönderim teslim kuyruğuna yazıldı mı (a-notify outbox). */
  queued?: boolean;
}

/**
 * Bildirim kanallarını ayarlardan yükler. Eski tek `criticalWebhookUrl`
 * ayarı, `<legacy-webhook>` kimlikli bir webhook kanalı olarak eklenir —
 * mevcut kurulumlar çalışmaya devam eder.
 */
export async function loadNotifyChannels(): Promise<{ channels: NotifyChannel[]; errors: string[] }> {
  const { channels, errors } = parseChannels(await getSetting("notifyChannels"));
  const legacy = (await getSetting("criticalWebhookUrl")).trim();
  if (legacy && !channels.some((c) => c.url === legacy)) {
    channels.unshift({ id: "legacy-webhook", kind: "webhook", url: legacy, minSeverity: "yuksek", enabled: true });
  }
  return { channels, errors };
}

/**
 * Olayı kanallara iletir. Her istek 8 sn ile sınırlıdır; bir kanalın hatası
 * diğerlerini engellemez ve çağrı hiçbir zaman istisna fırlatmaz (bildirim
 * yan etkisi analiz yanıtını bozmamalı).
 */
export async function sendToChannels(
  channels: NotifyChannel[],
  ev: NotifyEvent,
  timeoutMs = 8000
): Promise<SendResult[]> {
  const results: SendResult[] = [];
  const failures: { channelId: string; kind: string; url: string; body: Record<string, unknown>; error?: string }[] = [];
  // Gövde biçimi tek kaynaktan gelir (src/lib/notifyChannels.ts → buildRequest).
  for (const req of planDispatch(channels, ev)) {
    const started = Date.now();
    try {
      const r = await fetch(req.url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(req.body),
        signal: AbortSignal.timeout(timeoutMs),
      });
      results.push({ id: req.channel.id, kind: req.channel.kind, ok: r.ok, status: r.status, ms: Date.now() - started });
      if (!r.ok) failures.push({ channelId: req.channel.id, kind: req.channel.kind, url: req.url, body: req.body, error: `HTTP ${r.status}` });
    } catch (e) {
      const error = e instanceof Error ? (e.name === "TimeoutError" ? "zaman aşımı" : e.message) : "hata";
      results.push({ id: req.channel.id, kind: req.channel.kind, ok: false, status: null, ms: Date.now() - started, error });
      failures.push({ channelId: req.channel.id, kind: req.channel.kind, url: req.url, body: req.body, error });
    }
  }
  // Başarısız gönderimler **kaybolmasın**: sonlu geri çekilmeli kuyruğa alınır
  // (30 sn → 2 dk → 10 dk, 4. hatada ölü mektup). Kuyruk yazımı gönderim
  // sonucunu değiştirmez; hata yutulur ama denetim özetinde görünür.
  // ── Mobil/web push (a-notify) ───────────────────────────────────────────
  // Kanal listesi boş olsa da push çalışır: kullanıcı abonelikleri kanal
  // ayarından bağımsızdır. Push hatası diğer kanalları ve analiz yanıtını
  // etkilemez; VAPID yoksa sessizce atlanır (panelde görünür).
  let pushSkipped: string | undefined;
  try {
    const push = await sendPush(ev, { timeoutMs });
    for (const r of push.results) {
      results.push({
        id: `push:${r.tag}`,
        kind: "push",
        ok: r.ok,
        status: r.status,
        ms: r.ms,
        ...(r.error ? { error: r.error } : {}),
        // Yeniden denenebilir hata (429/5xx/ağ) kuyruğa da yazılır.
        ...(r.outcome === "yeniden-dene" ? { queued: true } : {}),
      });
    }
    if (push.results.length > 0) {
      failures.push(...push.results.filter((r) => !r.ok && r.outcome === "yeniden-dene").map((r) => ({
        channelId: `push:${r.tag}`, kind: "push" as const, url: "", body: {}, error: r.error ?? `HTTP ${r.status ?? "-"}`,
      })));
    }
    if (!push.attempted) pushSkipped = push.skipped;
  } catch {
    pushSkipped = "push hatası";
  }

  if (failures.length > 0) {
    try {
      const q = await recordFailures(ev, failures);
      for (const r of results) {
        if (!r.ok) (r as SendResult & { queued?: boolean }).queued = q.queued;
      }
    } catch {
      for (const r of results) if (!r.ok) (r as SendResult & { queued?: boolean }).queued = false;
    }
  }
  // Atlama gerekçesi sonuçla birlikte taşınır (denetim özetinde görünür).
  if (pushSkipped) (results as SendResult[] & { pushSkipped?: string }).pushSkipped = pushSkipped;
  return results;
}

/** Denetim kaydı için kısa özet (URL/adres yazılmaz, hasta verisi yok). */
export function summarizeSend(results: SendResult[]): Record<string, unknown> {
  const push = results.filter((r) => r.kind === "push");
  const pushSkipReason = (results as SendResult[] & { pushSkipped?: string }).pushSkipped;
  return {
    channels: results.length,
    ok: results.filter((r) => r.ok).length,
    failed: results.filter((r) => !r.ok).map((r) => r.id),
    queued: results.filter((r) => !r.ok && r.queued).length,
    // Push ayrı sayılır: "kanal" (webhook/e-posta) ile abonelik karışmasın.
    ...(push.length ? { push: { count: push.length, ok: push.filter((r) => r.ok).length } } : {}),
    ...(pushSkipReason ? { pushSkipped: pushSkipReason } : {}),
  };
}
