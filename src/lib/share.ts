/**
 * Süreli paylaşım bağlantısı (F5): sonuç/anahtar kesitlerin süreli, kapatılabilir
 * ve denetlenen şekilde dışa paylaşılması.
 *
 * Bu dosya yalnızca saf hesaplama ve etiket içerir; DB ve HTTP katmanı ayrıdır.
 */

/** Seçilebilir geçerlilik süreleri (saat). */
export const SHARE_TTL_HOURS = [24, 72, 168, 720] as const;
/**
 * İki paylaşım türü:
 *  - `report`: onaylı rapor metni + anahtar kesit (mevcut).
 *  - `image`:  seçilen kesitlerin **anonim JPEG** hali (ham DICOM DEĞİL; WL/WW
 *    uygulanmış, hasta kimliği yakılmamış, ölçüm/AI çizimi yok). Sunucuda gömülü
 *    tutulur, süre/kapatma sonunda silinir. Ayrıntı: `src/lib/shareImage.ts`.
 */
export const SHARE_KINDS = ["report", "image"] as const;
export type ShareKind = (typeof SHARE_KINDS)[number];

/** Paylaşım sayfasında gösterilecek en fazla anahtar kesit sayısı. */
export const MAX_SHARED_KEY_IMAGES = 12;

const KEY_IMAGE_URL = /^data:image\/[a-zA-Z+.-]+;base64,[A-Za-z0-9+/=]+$/i;

/**
 * Raporun saklı anahtar kesitleri → gösterilecek veri URL'leri. İstasyon bir JSON
 * dizisi (`[{ dataUrl }]`), eski kayıtlar tek veri URL'i saklar. Biçimi görüntü
 * veri URL'i olmayan değer sayfaya konmaz.
 */
export function sharedKeyImages(stored: string): string[] {
  const raw = stored.trim();
  let urls: unknown[] = [raw];
  if (raw.startsWith("[")) {
    try {
      urls = (JSON.parse(raw) as { dataUrl?: unknown }[]).map((k) => k?.dataUrl);
    } catch {
      urls = [];
    }
  }
  return urls.filter((u): u is string => typeof u === "string" && KEY_IMAGE_URL.test(u)).slice(0, MAX_SHARED_KEY_IMAGES);
}

export interface ShareRow {
  id: number;
  token: string;
  kind: string;
  reportId: number | null;
  studyId: number | null;
  createdBy: number | null;
  createdByName: string;
  expiresAt: Date | string;
  revokedAt: Date | string | null;
  accessCount: number;
  /** Görüntüleme üst sınırı; null → sınırsız (f-share). Eski satırlarda undefined olabilir. */
  maxAccessCount?: number | null;
  lastAccessAt: Date | string | null;
  /** Alıcı erişim kodu özeti — API yanıtlarına **konmaz** (f-share). */
  accessHash?: string | null;
  /** Kodlu bağlantıda ardışık yanlış deneme sayısı. */
  failedAttempts?: number | null;
  /** Deneme kilidinin bitişi. */
  lockedUntil?: Date | string | null;
  createdAt: Date | string;
}

const HOUR = 3_600_000;

/** Geçerlilik süresini sona erme zaman damgasına çevirir. */
export function ttlToExpiresAt(ttlHours: number, now = new Date()): Date {
  return new Date(now.getTime() + ttlHours * HOUR);
}

export function isShareKind(v: unknown): v is ShareKind {
  return typeof v === "string" && (SHARE_KINDS as readonly string[]).includes(v);
}

/** Link başına azami görüntüleme sayısının üst sınırı (kötüye kullanım/kazara dev değer yok). */
export const SHARE_MAX_VIEWS_LIMIT = 1000;

/**
 * Son görüntüleme, kare sunumu için ne kadar geçerli sayılır: yükün açıldığı
 * oturumda kareler istenir; limit dolduktan sonra da o oturum bitene kadar
 * (10 dk) sunulur, yeni oturum açmak limiti tüketirdi.
 */
export const SHARE_FRAME_SESSION_MS = 10 * 60_000;

export type MaxViewsParse =
  | { ok: true; value: number | null }
  | { ok: false; error: string };

/**
 * `maxViews` girişini çözer: boş/yok → sınırsız (`null`); tam sayı 1–1000 →
 * limit. Geçersiz değer **sessizce sınırsıza düşürülmez**, reddedilir
 * (kullanıcı limit koyduğunu sanırken bağlantının sınırsız kalması sessiz
 * güvenlik kaybı olurdu).
 */
export function parseMaxViews(v: unknown): MaxViewsParse {
  const err = `Görüntüleme limiti 1–${SHARE_MAX_VIEWS_LIMIT} arası tam sayı ya da boş (sınırsız) olmalı`;
  if (v === undefined || v === null) return { ok: true, value: null };
  if (typeof v === "boolean") return { ok: false, error: err };
  let n: number;
  if (typeof v === "number") {
    n = v;
  } else if (typeof v === "string") {
    const s = v.trim();
    if (!s) return { ok: true, value: null };
    if (!/^\d+$/.test(s)) return { ok: false, error: err };
    n = Number(s);
  } else {
    return { ok: false, error: err };
  }
  if (!Number.isInteger(n) || n < 1 || n > SHARE_MAX_VIEWS_LIMIT) return { ok: false, error: err };
  return { ok: true, value: n };
}

/** Yük (sayfa/JSON) açılışı için limit doldu mu? */
export function shareViewLimitReached(row: Pick<ShareRow, "accessCount" | "maxAccessCount">): boolean {
  const max = row.maxAccessCount;
  return max !== null && max !== undefined && Number.isFinite(max) && row.accessCount >= max;
}

/** Kalan görüntüleme hakkı; sınırsızsa `null`. */
export function shareViewsLeft(row: Pick<ShareRow, "accessCount" | "maxAccessCount">): number | null {
  const max = row.maxAccessCount;
  if (max === null || max === undefined || !Number.isFinite(max)) return null;
  return Math.max(0, max - row.accessCount);
}

/**
 * Kare (görüntü) sunumu limit altında mı? Limit dolmamışsa her zaman evet
 * (mevcut davranış); dolmuşsa yalnız son yük açılışının oturumu (10 dk)
 * içinde evet — yeni bir yük açılışı zaten kapıdan geçemez, bu kural aynı
 * oturumun karelerini kesmemek içindir.
 */
export function shareFrameAllowed(
  row: Pick<ShareRow, "accessCount" | "maxAccessCount" | "lastAccessAt">,
  now = new Date(),
): boolean {
  if (!shareViewLimitReached(row)) return true;
  if (!row.lastAccessAt) return false;
  const last = new Date(row.lastAccessAt).getTime();
  if (!Number.isFinite(last)) return false;
  return now.getTime() - last <= SHARE_FRAME_SESSION_MS;
}

/** Bağlantının şu an kullanılabilir olup olmadığı. */
export function isUsable(s: Pick<ShareRow, "expiresAt" | "revokedAt">, now = new Date()): boolean {
  if (s.revokedAt) return false;
  return new Date(s.expiresAt).getTime() > now.getTime();
}

export type ShareState = "aktif" | "suresi doldu" | "kapatildi";

export function shareState(s: Pick<ShareRow, "expiresAt" | "revokedAt">, now = new Date()): ShareState {
  if (s.revokedAt) return "kapatildi";
  return new Date(s.expiresAt).getTime() > now.getTime() ? "aktif" : "suresi doldu";
}

export function formatExpiry(s: Pick<ShareRow, "expiresAt">, now = new Date()): string {
  const ms = new Date(s.expiresAt).getTime() - now.getTime();
  if (ms <= 0) return "süresi doldu";
  const h = Math.floor(ms / HOUR);
  if (h >= 48) return `${Math.floor(h / 24)} gün sonra`;
  if (h >= 1) return `${h} saat sonra`;
  return `${Math.max(1, Math.round(ms / 60000))} dakika sonra`;
}

export interface ShareSummary {
  total: number;
  active: number;
  expired: number;
  revoked: number;
}

export function summarizeShares(rows: ShareRow[], now = new Date()): ShareSummary {
  let active = 0, expired = 0, revoked = 0;
  for (const r of rows) {
    const st = shareState(r, now);
    if (st === "aktif") active++;
    else if (st === "kapatildi") revoked++;
    else expired++;
  }
  return { total: rows.length, active, expired, revoked };
}

/** Paylaşım sayfasındaki filigran metni (token öneki ile izlenebilirlik). */
export function watermarkText(token: string, name = "ATIKVIEWER"): string {
  return `${name} · SÜRELİ PAYLAŞIM · ${token.slice(0, 8).toUpperCase()} · ${new Date().toISOString().slice(0, 10)}`;
}

/** Görüntü paylaşımının sayfa yükü (anonim başlık + kareler). */
export interface SharedImagePayload {
  kind: "image";
  createdAt: Date | string;
  expiresAt: Date | string;
  /** Bu açılıştan sonra kalan görüntüleme hakkı; sınırsızsa null/yok (f-share). */
  viewsLeft?: number | null;
  /** Seri etiketi (hasta adı YOK) */
  label: string;
  modality: string;
  studyDate: string;
  /** 1 tabanlı kare numaraları ve sunucudaki görüntü ucu */
  frames: { n: number; slice: number; width: number; height: number; bytes: number }[];
  /** `/api/share/{token}/image/{n}` — token dışında parametre yok */
  watermark?: string;
  note: string;
}

/** Paylaşım sayfasının salt okunur yükü. */
export interface SharedPayload {
  kind: string;
  createdAt: Date | string;
  expiresAt: Date | string;
  /** Bu açılıştan sonra kalan görüntüleme hakkı; sınırsızsa null/yok (f-share). */
  viewsLeft?: number | null;
  patient: { name: string; id: string; sex: string; age: string };
  modality: string;
  studyDate: string;
  report: {
    status: string;
    technique: string;
    findings: string;
    impression: string;
    recommendation: string;
    approvedBy: string;
    doctorTitle: string;
    approvedAt: string | null;
    findingCount: number;
  };
  keyImages: string[];
  watermark?: string;
}
