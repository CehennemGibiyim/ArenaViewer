/**
 * a-notify — mobil/web push bildirimi kuralları (saf, testli).
 *
 * Sunucu tarafı gerçek gönderimi `src/lib/server/webPushSender.ts` yapar; bu
 * modül **ne** gönderileceğine ve **kime** gönderilebileceğine karar verir:
 *
 *  - Yük **kimliksiz**tir: önem, çalışma UID'si (hasta kimliği değil), modalite
 *    ve kısa cümle. Hasta adı/TCKN hiçbir alana girmez — push gövdesi cihazın
 *    kilit ekranında görünebilir.
 *  - Push varsayılan olarak yalnız `yuksek`/`kritik` olaylarda tetiklenir; gece
 *    yarısı "bilgi" düzeyi bildirim göndermek bildirimi susturur (alarm yorgunluğu).
 *  - Abonelik başına kullanıcı sınırı ve ölü-abonelik temizliği sunucudadır;
 *    buradaki yardımcılar yalnız karar verir.
 */
import type { NotifyEvent, Severity } from "./notifyChannels";

/** Push ile gönderilecek en düşük önem (yapılandırılabilir, varsayılan `yuksek`). */
export const PUSH_MIN_SEVERITY_DEFAULT: Severity = "yuksek";

/** Kullanıcı başına en fazla abonelik (telefon + tablet + masaüstü). */
export const PUSH_MAX_PER_USER = 5;

/** Gövdede taşınacak en uzun serbest metin (kilit ekranında kırpılmasın). */
export const PUSH_BODY_MAX = 180;

export interface PushPayload {
  /** Kısa başlık (önem + tür). */
  title: string;
  /** Kısa, kimliksiz cümle. */
  body: string;
  severity: Severity;
  /** DICOM StudyInstanceUID — hasta kimliği değildir. */
  studyUid: string;
  modality: string;
  /** Bildirime tıklanınca açılacak uygulama yolu (BASE göreli değil, kök göreli). */
  url: string;
  /** Aynı konudaki bildirimlerin üst üste yığılmasını önleyen etiket. */
  tag: string;
  at: string;
}

const TITLES: Record<NonNullable<NotifyEvent["kind"]>, string> = {
  critical_finding: "Kritik bulgu",
  ai_disagreement: "Yapay zekâ uyuşmazlığı",
  security_anomaly: "Güvenlik uyarısı",
  peer_assignment: "Akran değerlendirme ataması",
  drl_approval: "DRL onayı bekliyor",
  study_label: "Çalışma etiketi",
};

/** Önem sırası (kritik en yüksek) — `notifyChannels` ile aynı ölçek. */
const RANK: Record<Severity, number> = { bilgi: 0, dusuk: 1, orta: 2, yuksek: 3, kritik: 4 };

export function severityAtLeastPush(sev: Severity, min: Severity): boolean {
  return RANK[sev] >= RANK[min];
}

/**
 * Tek satıra indirger ve kırpar. Satır sonları boşluğa çevrilir: push
 * başlığı/gövdesi tek satır gösterir, `\n` bazı istemcilerde kesilir.
 */
export function flattenMessage(raw: string, max = PUSH_BODY_MAX): string {
  const one = String(raw ?? "").replace(/\s+/g, " ").trim();
  if (one.length <= max) return one;
  // Kelime ortasında kesmemeye çalış; olmuyorsa sert kırp.
  const cut = one.slice(0, max - 1);
  const sp = cut.lastIndexOf(" ");
  return (sp > max * 0.6 ? cut.slice(0, sp) : cut).trimEnd() + "…";
}

/**
 * Olaydan push yükü üretir. `title` tür/önemden, `body` **yalnız** kısa
 * kimliksiz cümleden gelir. Yük `JSON.stringify` ile ≤ 3993 bayt kalmalıdır
 * (RFC 8291 §4); gövde kırpıldığı için pratikte sınır aşılmaz, yine de
 * çağıran taraf `pushPayloadBytes` ile doğrular.
 */
export function buildPushPayload(ev: NotifyEvent, now: Date = new Date()): PushPayload {
  const kind = ev.kind ?? "critical_finding";
  const title = TITLES[kind] ?? "Bildirim";
  const parts: string[] = [];
  if (ev.modality) parts.push(ev.modality);
  const msg = flattenMessage(ev.message);
  parts.push(msg);
  const body = parts.join(" · ");
  const studyUid = String(ev.studyUid ?? "");
  return {
    title: ev.severity === "kritik" ? `${title} (kritik)` : title,
    body,
    severity: ev.severity,
    studyUid,
    modality: ev.modality ?? "",
    // Tıklanınca çalışma kuyruğuna gider; UID varsa aramaya taşınır.
    url: studyUid ? `/?study=${encodeURIComponent(studyUid)}` : "/",
    tag: `${kind}-${studyUid || "genel"}`.slice(0, 32),
    at: (ev.at ?? now.toISOString()),
  };
}

/** Yükün bayt ölçüsü (sınır denetimi için; UTF-8). */
export function pushPayloadBytes(p: unknown): number {
  return Buffer.byteLength(JSON.stringify(p), "utf8");
}

/**
 * Bu olay push ile gönderilmeli mi? `enabled` yöneticinin ana anahtarıdır;
 * ayrıca önem eşiği tutmalı. Kritik olaylar eşikten bağımsız **her zaman**
 * geçer (eşik yanlış yapılandırılsa bile kritik bildirim kaybolmaz).
 */
export function shouldPush(ev: NotifyEvent, opts: { enabled: boolean; minSeverity?: Severity }): boolean {
  if (!opts.enabled) return false;
  if (ev.severity === "kritik") return true;
  return severityAtLeastPush(ev.severity, opts.minSeverity ?? PUSH_MIN_SEVERITY_DEFAULT);
}

/* ───────────────────── ayarlar (saf ayrıştırma) ───────────────────── */

export interface PushSettings {
  /** Ana anahtar: yönetici push'u tamamen kapatabilir. */
  enabled: boolean;
  minSeverity: Severity;
  /** Varsayılan yaşam süresi (sn). Klinik uyarı bayatlamamalı: 1 saat. */
  ttl: number;
}

export const PUSH_SETTINGS_DEFAULT: PushSettings = { enabled: true, minSeverity: "yuksek", ttl: 3600 };

/**
 * Ayarı ayrıştırır; bozuk/eksik alan varsayılana döner (fail-safe: hatalı ayar
 * push'u **sessizce kapatmaz**, varsayılan güvenli değere döner).
 */
export function parsePushSettings(raw: string): PushSettings {
  try {
    const o = JSON.parse(raw || "{}") as Partial<PushSettings>;
    const sev = (["kritik", "yuksek", "orta", "dusuk", "bilgi"] as const).includes(o.minSeverity as Severity)
      ? (o.minSeverity as Severity) : PUSH_SETTINGS_DEFAULT.minSeverity;
    const ttl = Number(o.ttl);
    return {
      enabled: o.enabled !== false,
      minSeverity: sev,
      ttl: Number.isFinite(ttl) && ttl >= 60 ? Math.min(86_400, Math.round(ttl)) : PUSH_SETTINGS_DEFAULT.ttl,
    };
  } catch {
    return { ...PUSH_SETTINGS_DEFAULT };
  }
}

export interface PushSubscriptionView {
  /** 12 hex kimlik (uç adresi yerine). */
  tag: string;
  createdAt: string;
  lastOkAt: string | null;
  failCount: number;
  /** Sunucu adı (uç yolunda değil) — teşhis için. */
  host: string;
  /** Cihaz etiketi (tarayıcıdan gelen, serbest metin, kırpılmış). */
  label: string;
}

/** Abonelik etiketini kullanıcıya gösterilecek kısa ada çevirir. */
export function subscriptionLabel(userAgent: string, max = 40): string {
  const ua = String(userAgent ?? "").toLowerCase();
  const os = ua.includes("android") ? "Android"
    : ua.includes("iphone") || ua.includes("ipad") ? "iOS"
    : ua.includes("windows") ? "Windows"
    : ua.includes("mac os") ? "macOS"
    : ua.includes("linux") ? "Linux" : "";
  const br = ua.includes("edg/") ? "Edge"
    : ua.includes("chrome") || ua.includes("crios") ? "Chrome"
    : ua.includes("firefox") || ua.includes("fxios") ? "Firefox"
    : ua.includes("safari") ? "Safari" : "";
  const out = [os, br].filter(Boolean).join(" · ") || "Cihaz";
  return out.slice(0, max);
}

/**
 * Abonelik listesi özeti (panel kartı). `dead` sayaç ayrı tutulur: ölü
 * abonelik "kayıt var" gibi görünmemeli — teslim edilemeyeceği bilinmeli.
 */
export function summarySubscriptions(rows: Array<{ deadAt: string | null; failCount: number }>): {
  total: number; active: number; dead: number; failing: number;
} {
  let dead = 0, failing = 0;
  for (const r of rows) {
    if (r.deadAt) dead++;
    else if (r.failCount > 0) failing++;
  }
  return { total: rows.length, active: rows.length - dead, dead, failing };
}

/**
 * Tarayıcıya gösterilecek **dürüst sınırlar** (panel ve yardım metni bunu
 * birebir kullanır; "push destekleniyor" demek yetmez).
 */
export const PUSH_LIMITS: readonly string[] = [
  "iOS/iPadOS'ta web push yalnız Ana Ekran'a eklenmiş (kurulu) uygulamada çalışır; Safari sekmesi bildirim alamaz.",
  "Bildirim izni verilmesi teslim garantisi değildir: işletim sistemi pil/rahatsız-etme kurallarına göre geciktirebilir veya susturabilir.",
  "Kilit ekranında görünebilen başlık/gövde kimliksizdir; hasta adı, TCKN veya tetkik görüntüsü gönderilmez.",
  "VAPID anahtarı yapılandırılmamışsa push sessizce atlanır; e-posta/SMS/çağrı kanalları çalışmaya devam eder.",
] as const;

/** Yapılandırma özeti: anahtar var mı, kaç abone var, neden gönderilmiyor. */
export function pushReadiness(input: {
  hasVapid: boolean;
  enabled: boolean;
  activeSubscriptions: number;
}): { ready: boolean; reason: string } {
  if (!input.hasVapid) return { ready: false, reason: "VAPID anahtarı tanımlı değil" };
  if (!input.enabled) return { ready: false, reason: "push kapalı" };
  if (input.activeSubscriptions === 0) return { ready: false, reason: "abonelik yok" };
  return { ready: true, reason: `${input.activeSubscriptions} abonelik` };
}
