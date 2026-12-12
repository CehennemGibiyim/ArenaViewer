/**
 * a-notify — tarayıcı tarafı push aboneliği.
 *
 * Tarayıcının `PushManager` API'sini kullanır; sağlayıcı SDK'sı yoktur. Sunucu
 * VAPID açık anahtarını verir ve abonelik `aes128gcm` ile şifreli gönderilir
 * (bkz. `src/lib/webPush.ts`).
 *
 * **Dürüst sınırlar** (panelde `PUSH_LIMITS` birebir gösterilir):
 *  - iOS/iPadOS'ta yalnız **Ana Ekran'a eklenmiş** uygulamada çalışır.
 *  - İzin verilmesi teslim garantisi değildir; OS geciktirebilir/susturabilir.
 *  - Push yalnız ön planda değilken de görünür ama uygulama açılmadan veri
 *    tazelenmez; tıklama uygulamayı açar.
 */

const BASE = process.env.NEXT_PUBLIC_BASE_PATH ?? "";

export type PushSupport =
  | "destekleniyor"
  | "desteklenmiyor"
  /** iOS Safari sekmesi: yalnız kurulu PWA'da push var. */
  | "ios-kurulum-gerekli"
  | "sunucu-yapilandirilmamis"
  | "guvenli-baglam-gerekli";

export interface PushCapability {
  support: PushSupport;
  /** Tek cümle açıklama (kullanıcıya gösterilir). */
  note: string;
  permission: NotificationPermission | "yok";
}

/** Ortam yeteneğini (abonelik denemeden) belirler. */
export function pushCapability(opts: { vapidConfigured: boolean } = { vapidConfigured: true }): PushCapability {
  if (typeof window === "undefined") {
    return { support: "desteklenmiyor", note: "Sunucu tarafında push yeteneği ölçülmez.", permission: "yok" };
  }
  const ua = navigator.userAgent;
  const isIos = /iPad|iPhone|iPod/.test(ua) || (navigator.platform === "MacIntel" && "ontouchend" in document);
  const standalone = window.matchMedia?.("(display-mode: standalone)").matches
    || (navigator as Navigator & { standalone?: boolean }).standalone === true;
  const permission = typeof Notification !== "undefined" ? Notification.permission : "yok";

  // Güvenli bağlam zorunlu: http üzerinde service worker/push API yok.
  if (!window.isSecureContext) {
    return {
      support: "guvenli-baglam-gerekli",
      note: "Push bildirimi HTTPS üzerinden çalışır. Yerel ağda http:// ile açıldıysa tarayıcı izin vermez.",
      permission,
    };
  }
  if (isIos && !standalone) {
    return {
      support: "ios-kurulum-gerekli",
      note: "iPhone/iPad'de bildirim için Safari'de Paylaş → «Ana Ekran'a Ekle» yapıp uygulamayı oradan açın.",
      permission,
    };
  }
  const api = "serviceWorker" in navigator && "PushManager" in window;
  if (!api) {
    return {
      support: "desteklenmiyor",
      note: "Bu tarayıcı web push API'sini desteklemiyor (Firefox/Chrome/Edge güncel sürüm gerekir).",
      permission,
    };
  }
  if (!opts.vapidConfigured) {
    return {
      support: "sunucu-yapilandirilmamis",
      note: "Sunucuda VAPID anahtarı tanımlı değil; abonelik kaydedilemez. Yönetici .env dosyasına eklemeli.",
      permission,
    };
  }
  return { support: "destekleniyor", note: "Bu cihaz push bildirimi alabilir.", permission };
}

async function serviceWorker(): Promise<ServiceWorkerRegistration | null> {
  if (!("serviceWorker" in navigator)) return null;
  try {
    // sw.js kapsamı basePath'e göre kurulur; BASE boşsa kökte.
    const reg = await navigator.serviceWorker.register(`${BASE}/sw.js`, { scope: `${BASE}/` });
    await navigator.serviceWorker.ready;
    return reg;
  } catch {
    // Zaten kayıtlıysa register hata vermez; hata gerçekten kurulum hatasıdır.
    return null;
  }
}

/** base64url → Uint8Array (applicationServerKey için). */
export function decodeVapidKey(publicKey: string): Uint8Array<ArrayBuffer> {
  const s = publicKey.replace(/-/g, "+").replace(/_/g, "/");
  const padded = s + "=".repeat((4 - (s.length % 4)) % 4);
  const raw = atob(padded);
  const out = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

export interface SubscribeResult {
  ok: boolean;
  /** Sunucuda kaydedilen abonelik kimliği (uç adresi değil). */
  tag?: string;
  error?: string;
}

/**
 * Abone olur: izin ister → service worker → VAPID açık anahtarı → PushManager
 * → sunucuya kayıt. Herhangi bir adım başarısızsa **anlaşılır** hata döner
 * (sessiz başarı yok).
 */
export async function subscribeToPush(): Promise<SubscribeResult> {
  if (typeof window === "undefined") return { ok: false, error: "tarayıcı gerekli" };

  const keyRes = await fetch(`${BASE}/api/notifications/push/public-key`, { credentials: "include" });
  if (!keyRes.ok) return { ok: false, error: "Sunucu VAPID anahtarını veremedi." };
  const keyBody = (await keyRes.json()) as { configured?: boolean; publicKey?: string };
  if (!keyBody.configured || !keyBody.publicKey) {
    return { ok: false, error: "Sunucuda VAPID anahtarı tanımlı değil; yönetici ayarlamalı." };
  }

  const perm = typeof Notification !== "undefined" ? Notification.permission : "denied";
  if (perm !== "granted") {
    const got = typeof Notification !== "undefined" ? await Notification.requestPermission() : "denied";
    if (got !== "granted") {
      return { ok: false, error: got === "denied" ? "Bildirim izni reddedildi. Tarayıcı site ayarlarından açabilirsiniz." : "Bildirim izni verilmedi." };
    }
  }

  const reg = await serviceWorker();
  if (!reg) return { ok: false, error: "Hizmet işçisi kurulamadı (offline kabuk gerekli)." };

  let sub: PushSubscription | null;
  try {
    sub = await reg.pushManager.getSubscription();
    if (!sub) {
      sub = await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: decodeVapidKey(keyBody.publicKey),
      });
    }
  } catch (e) {
    return { ok: false, error: `Abonelik oluşturulamadı: ${e instanceof Error ? e.message : "bilinmeyen hata"}` };
  }

  const res = await fetch(`${BASE}/api/notifications/push/subscribe`, {
    method: "POST",
    credentials: "include",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(sub.toJSON()),
  });
  const out = (await res.json().catch(() => ({}))) as { ok?: boolean; tag?: string; error?: string };
  if (!res.ok || !out.ok) {
    // Sunucu kaydı olmazsa tarayıcı aboneliği öksüz kalır: geri al.
    await sub.unsubscribe().catch(() => undefined);
    return { ok: false, error: out.error ?? `Sunucu kaydedemedi (HTTP ${res.status}).` };
  }
  return { ok: true, tag: out.tag };
}

/** Abonelikten çıkar: tarayıcı aboneliği + sunucu satırı. */
export async function unsubscribeFromPush(): Promise<SubscribeResult> {
  if (typeof window === "undefined") return { ok: false, error: "tarayıcı gerekli" };
  const reg = await navigator.serviceWorker?.getRegistration(`${BASE}/`);
  const sub = await reg?.pushManager.getSubscription().catch(() => null);
  const endpoint = sub?.endpoint;
  if (sub) await sub.unsubscribe().catch(() => undefined);
  const res = await fetch(`${BASE}/api/notifications/push/unsubscribe`, {
    method: "POST",
    credentials: "include",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(endpoint ? { endpoint } : {}),
  });
  if (!res.ok) return { ok: false, error: `Sunucu aboneliği silemedi (HTTP ${res.status}).` };
  return { ok: true };
}

/** Bu cihaz zaten abone mi (panel düğmesi durumu). */
export async function currentSubscription(): Promise<PushSubscription | null> {
  if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) return null;
  const reg = await navigator.serviceWorker.getRegistration(`${BASE}/`);
  return reg ? reg.pushManager.getSubscription().catch(() => null) : null;
}
