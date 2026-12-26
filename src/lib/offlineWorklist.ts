/**
 * Çevrimdışı çalışma listesi (i-mobile) — **yalnız okunabilir, maskeli meta veri**.
 *
 * Neden maskeli: cihazda (localStorage) hasta adı/numarası tutmak, cihazı paylaşan
 * birimlerde kimlik sızıntısıdır. Önbellekte ad baş harflere, numara son iki haneye
 * indirgenir; serbest seri açıklaması, görüntü, rapor metni ve çalışma UID'si
 * saklanmaz. Maskeli kopya yine kişisel veri olabilir; TTL yalnız okumada denetlenir.
 *
 * Önbellek sunucunun yerine geçmez: satırlar çevrimdışıyken açılamaz, yalnız
 * "ne vardı" bilgisini verir. Yeniden bağlanınca sunucu listesi tazelenir.
 */
import type { StudyRow } from "./types";

// v1 seri açıklamasında serbest kimlik içerebilir; yeni sürüm onu kabul etmez.
export const OFFLINE_WORKLIST_VERSION = 2 as const;
export const OFFLINE_WORKLIST_TTL_MS = 24 * 60 * 60_000;
export const OFFLINE_WORKLIST_MAX_ITEMS = 200;
export const OFFLINE_WORKLIST_KEY_PREFIX = "av_offline_worklist:";
/** Kopyanın süresi dolmadan önce uyarı eşiği (2 saat). */
export const OFFLINE_WORKLIST_WARN_MS = 2 * 60 * 60_000;

export interface OfflineWorklistItem {
  /** Sunucudaki kayıt kimliği (hasta kimliği değil; çevrimdışı açmada kullanılmaz) */
  id: number;
  /** Maskeli ad: "AHMET YILMAZ" → "A*** Y***" */
  patientLabel: string;
  /** Maskeli numara: yalnız son 2 hane */
  patientRef: string;
  modality: string;
  studyDate: string;
  workStatus: string;
  reportStatus: "taslak" | "onaylandi" | null;
  sliceCount: number;
}

/** Kopyanın durumu: `yok` (hiç yok), `taze`, `yakinda_doluyor`, `suresi_gecte`. */
export type OfflineCopyState = "yok" | "taze" | "yakinda_doluyor" | "suresi_gecte";

export interface OfflineCopyStatus {
  state: OfflineCopyState;
  /** Kalan süre (ms); `yok`/`suresi_gecte` durumunda 0. */
  remainingMs: number;
}

export interface OfflineWorklistCache {
  version: typeof OFFLINE_WORKLIST_VERSION;
  savedAt: number;
  items: OfflineWorklistItem[];
}

interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
  key(index: number): string | null;
  readonly length: number;
}

export const offlineWorklistKey = (userId: number | string, org?: string | null): string =>
  org ? `${OFFLINE_WORKLIST_KEY_PREFIX}${org}:${userId}` : `${OFFLINE_WORKLIST_KEY_PREFIX}${userId}`;
export const offlineOptInKey = (userId: number | string, org?: string | null): string =>
  org ? `av_offline_worklist_on:${org}:${userId}` : `av_offline_worklist_on:${userId}`;

/** İsim: en çok sekiz sözcüğün ilk harfi; bu anonimleştirme değildir. */
export function maskPatientName(name: string): string {
  const words = (name ?? "").trim().split(/\s+/).filter((w) => /^\p{L}/u.test(w)).slice(0, 8);
  if (!words.length) return "—";
  return words.map((w) => `${[...[...w][0]!.toLocaleUpperCase("tr-TR")][0]}***`).join(" ");
}

/** Numara: yalnız son iki harf/rakam; 2'den kısaysa "***". */
export function maskPatientId(id: string): string {
  const s = [...(id ?? "")].filter((c) => /^[\p{L}\p{N}]$/u.test(c));
  if (s.length <= 2) return "***";
  return `***${s.slice(-2).join("")}`;
}

// Serbest metin olabilecek alanları uzunlukla kırpmak kimliği gizlemez.
const OFFLINE_MODALITIES = new Set(["CT", "MR", "CR", "DX", "US", "MG", "NM", "PT", "RF", "XA", "OT", "SC", "ES", "ECG", "EEG", "RTSTRUCT", "RTDOSE", "RTPLAN", "SR"]);
const OFFLINE_WORK_STATUSES = new Set(["bekliyor", "okunuyor", "taslak", "onayli"]);
const safeModality = (v: unknown): string => typeof v === "string" && OFFLINE_MODALITIES.has(v) ? v : "";
const safeWorkStatus = (v: unknown): string => typeof v === "string" && OFFLINE_WORK_STATUSES.has(v) ? v : "";
function safeStudyDate(v: unknown): string {
  if (typeof v !== "string" || !/^(?:\d{4}-\d{2}-\d{2}|\d{8})$/.test(v)) return "";
  const digits = v.replace(/-/g, "");
  const year = Number(digits.slice(0, 4)), month = Number(digits.slice(4, 6)), day = Number(digits.slice(6, 8));
  if (year < 1900 || year > 2100) return "";
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day ? v : "";
}

export function toOfflineItem(row: StudyRow): OfflineWorklistItem {
  return {
    id: row.id,
    patientLabel: maskPatientName(row.patientName),
    patientRef: maskPatientId(row.patientId),
    modality: safeModality(row.modality),
    studyDate: safeStudyDate(row.studyDate),
    workStatus: safeWorkStatus(row.workStatus),
    reportStatus: row.reportStatus === "taslak" || row.reportStatus === "onaylandi" ? row.reportStatus : null,
    sliceCount: Number.isFinite(row.sliceCount) ? Math.max(0, Math.trunc(row.sliceCount)) : 0,
  };
}

export function buildOfflineCache(rows: StudyRow[], now = Date.now()): OfflineWorklistCache {
  return {
    version: OFFLINE_WORKLIST_VERSION,
    savedAt: now,
    items: rows.slice(0, OFFLINE_WORKLIST_MAX_ITEMS).map(toOfflineItem),
  };
}

/** Bozuk/eski biçim sessizce "boş liste" sayılmaz: `null` döner, çağıran bildirir. */
export function parseOfflineCache(raw: unknown): OfflineWorklistCache | null {
  if (!raw || typeof raw !== "object") return null;
  const o = raw as Record<string, unknown>;
  if (o.version !== OFFLINE_WORKLIST_VERSION) return null;
  const savedAt = typeof o.savedAt === "number" && Number.isFinite(o.savedAt) ? o.savedAt : null;
  if (savedAt === null || !Array.isArray(o.items)) return null;
  const items: OfflineWorklistItem[] = [];
  for (const it of o.items.slice(0, OFFLINE_WORKLIST_MAX_ITEMS)) {
    if (!it || typeof it !== "object") return null;
    const x = it as Record<string, unknown>;
    const str = (v: unknown) => (typeof v === "string" ? v : null);
    const id = typeof x.id === "number" && Number.isInteger(x.id) ? x.id : null;
    const patientLabel = str(x.patientLabel), patientRef = str(x.patientRef), modality = str(x.modality);
    const studyDate = str(x.studyDate), workStatus = str(x.workStatus);
    const sliceCount = typeof x.sliceCount === "number" && Number.isFinite(x.sliceCount) ? Math.max(0, Math.trunc(x.sliceCount)) : 0;
    const reportStatus = x.reportStatus === "taslak" || x.reportStatus === "onaylandi" ? x.reportStatus : null;
    if (id === null || patientLabel === null || patientRef === null || modality === null || studyDate === null || workStatus === null) return null;
    if (!(patientLabel === "—" || /^\p{L}\*{3}(?: \p{L}\*{3}){0,7}$/u.test(patientLabel))) return null;
    if (!/^\*{3}[\p{L}\p{N}]{0,2}$/u.test(patientRef)) return null;
    if (modality !== safeModality(modality) || studyDate !== safeStudyDate(studyDate) || workStatus !== safeWorkStatus(workStatus)) return null;
    items.push({ id, patientLabel, patientRef, modality, studyDate, workStatus, reportStatus, sliceCount });
  }
  return { version: OFFLINE_WORKLIST_VERSION, savedAt, items };
}

/**
 * Kopyanın yaşına göre durum. `null` → `yok`; gelecekteki `savedAt` (cihaz saati
 * geri alınmış) `isOfflineCacheFresh` ile aynı şekilde **geçersiz** sayılır.
 * Saf fonksiyon: panel sayacı da aynı kuralı kullanır, iki yerde ayrışmaz.
 */
export function offlineCopyStatus(
  savedAt: number | null,
  now = Date.now(),
  ttlMs = OFFLINE_WORKLIST_TTL_MS,
  warnMs = OFFLINE_WORKLIST_WARN_MS,
): OfflineCopyStatus {
  if (savedAt === null || !Number.isFinite(savedAt)) return { state: "yok", remainingMs: 0 };
  const age = now - savedAt;
  if (age < 0 || age > ttlMs) return { state: "suresi_gecte", remainingMs: 0 };
  const remainingMs = ttlMs - age;
  return { state: remainingMs <= warnMs ? "yakinda_doluyor" : "taze", remainingMs };
}

/** Kalan süreyi «2 sa 05 dk» / «45 dk» biçiminde yazar; süre yoksa «—». */
export function formatRemaining(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return "—";
  const totalMin = Math.floor(ms / 60_000);
  if (totalMin < 1) return "1 dk'dan az";
  const h = Math.floor(totalMin / 60);
  const m = totalMin % 60;
  if (!h) return `${m} dk`;
  return `${h} sa ${String(m).padStart(2, "0")} dk`;
}

export function isOfflineCacheFresh(cache: OfflineWorklistCache, now = Date.now(), ttlMs = OFFLINE_WORKLIST_TTL_MS): boolean {
  const age = now - cache.savedAt;
  return age >= 0 && age <= ttlMs;
}

/** Diskteki önbelleği okur; yoksa/bozuksa/eskidiyse `null` (ve bayat kayıt silinir). */
export function readOfflineCache(
  storage: StorageLike, userId: number | string, now = Date.now(), ttlMs = OFFLINE_WORKLIST_TTL_MS,
): OfflineWorklistCache | null {
  const key = offlineWorklistKey(userId);
  const raw = storage.getItem(key);
  if (!raw) return null;
  let parsed: OfflineWorklistCache | null = null;
  try { parsed = parseOfflineCache(JSON.parse(raw)); } catch { parsed = null; }
  if (!parsed) { storage.removeItem(key); return null; }
  if (!isOfflineCacheFresh(parsed, now, ttlMs)) { storage.removeItem(key); return null; }
  return parsed;
}

/**
 * Diskteki kopyayı **silmeden** okur (süre denetimi yapmaz).
 *
 * Neden: `readOfflineCache` bayat/bozuk kaydı siler, ama kullanıcıya «bu cihazda
 * kopya yok» demek ile «kopya vardı, süresi doldu» demek aynı şey değildir.
 * Çevrimdışıyken ikincisi doğru mesajdır (yeniden bağlanınca tazelenir).
 */
export function peekOfflineCache(storage: StorageLike, userId: number | string): OfflineWorklistCache | null {
  const raw = storage.getItem(offlineWorklistKey(userId));
  if (!raw) return null;
  try { return parseOfflineCache(JSON.parse(raw)); } catch { return null; }
}

export function writeOfflineCache(storage: StorageLike, userId: number | string, rows: StudyRow[], now = Date.now()): OfflineWorklistCache {
  const cache = buildOfflineCache(rows, now);
  storage.setItem(offlineWorklistKey(userId), JSON.stringify(cache));
  return cache;
}

export function clearOfflineCache(storage: StorageLike, userId: number | string): void {
  storage.removeItem(offlineWorklistKey(userId));
}

/** Açılışta v1 kopyalarını sil: serbest açıklamada kimlik bulunabilir. */
export function clearLegacyOfflineCaches(storage: StorageLike): number {
  const keys: string[] = [];
  for (let i = 0; i < storage.length; i++) {
    const key = storage.key(i);
    if (!key?.startsWith(OFFLINE_WORKLIST_KEY_PREFIX)) continue;
    try {
      const raw = storage.getItem(key);
      const data: unknown = raw ? JSON.parse(raw) : null;
      const version = data && typeof data === "object" ? (data as { version?: unknown }).version : undefined;
      if (version === 1 || typeof version !== "number") keys.push(key);
    } catch { keys.push(key); }
  }
  for (const key of keys) storage.removeItem(key);
  return keys.length;
}

/** Çıkışta cihaz hijyeni: bu tarayıcıdaki tüm kullanıcı önbelleklerini siler. */
export function clearAllOfflineCaches(storage: StorageLike): number {
  const keys: string[] = [];
  for (let i = 0; i < storage.length; i++) {
    const k = storage.key(i);
    if (k && k.startsWith(OFFLINE_WORKLIST_KEY_PREFIX)) keys.push(k);
  }
  for (const k of keys) storage.removeItem(k);
  return keys.length;
}
