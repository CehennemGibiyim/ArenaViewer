/**
 * Kohort **zamanlanmış dışa aktarımı** (h-cohort) — saf politika + metin kurulumu.
 *
 * Desen `resultPullRepo` zamanlamasıyla aynıdır: ayar settings KV'de tutulur
 * (`cohort.schedule.<id>`), vade hesabı burada saftır, çalıştırma cron-auth'lu
 * sweep ucundadır. Dışa aktarım metni burada kurulur ki akışlı satırlar tek
 * kaynakta CSV/JSON biçimine girsin (el aktarımı yolu ile aynı biçim).
 *
 * Dürüst sınırlar:
 *  - Aralık sessizce kırpılmaz: geçersiz değer reddedilir (1 saat–1 yıl).
 *  - Akış tutarlı anlık görüntü değildir (`streamCohortRows` belgesi).
 *  - Kayıt bozuksa `null` döner (fail-closed): sweep o kohortu atlar,
 *    yönetici yeniden kaydeder — uydurma varsayılan yok.
 */
import { MANIFEST_HEADER, manifestCsvRow, type CohortManifestRow } from "./cohort";

export type CohortExportFormat = "csv" | "json";

export interface CohortSchedule {
  enabled: boolean;
  format: CohortExportFormat;
  intervalHours: number;
  lastRunAt: string | null;
  lastStatus: "basarili" | "hata" | null;
  lastError: string | null;
}

export const COHORT_SCHEDULE_PREFIX = "cohort.schedule.";
export const COHORT_INTERVAL_MIN_H = 1;
export const COHORT_INTERVAL_MAX_H = 8760; // 1 yıl
export const COHORT_INTERVAL_BOUNDS = { min: COHORT_INTERVAL_MIN_H, max: COHORT_INTERVAL_MAX_H } as const;

export const cohortScheduleKey = (cohortId: number): string => `${COHORT_SCHEDULE_PREFIX}${cohortId}`;

export function validateScheduleInput(
  input: unknown,
): { ok: true; value: { enabled: boolean; format: CohortExportFormat; intervalHours: number } } | { ok: false; error: string } {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    return { ok: false, error: "Zamanlama nesnesi gerekli ({ enabled, format, intervalHours })." };
  }
  const o = input as Record<string, unknown>;
  if (o.enabled !== undefined && typeof o.enabled !== "boolean") {
    return { ok: false, error: "enabled mantıksal değer olmalı." };
  }
  const format = o.format === undefined ? "csv" : o.format;
  if (format !== "csv" && format !== "json") {
    return { ok: false, error: "format «csv» ya da «json» olmalı." };
  }
  const intervalHours = o.intervalHours === undefined ? 24 : o.intervalHours;
  if (
    typeof intervalHours !== "number" || !Number.isInteger(intervalHours) ||
    intervalHours < COHORT_INTERVAL_MIN_H || intervalHours > COHORT_INTERVAL_MAX_H
  ) {
    return { ok: false, error: `intervalHours ${COHORT_INTERVAL_MIN_H}–${COHORT_INTERVAL_MAX_H} arası tam sayı olmalı.` };
  }
  return { ok: true, value: { enabled: o.enabled === true, format, intervalHours } };
}

/** Saklı kaydı doğrular; herhangi bir uyumsuzlukta `null` (fail-closed). */
export function parseCohortSchedule(raw: unknown): CohortSchedule | null {
  let obj: unknown = raw;
  if (typeof raw === "string") {
    if (!raw.trim()) return null;
    try { obj = JSON.parse(raw); } catch { return null; }
  }
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) return null;
  const o = obj as Record<string, unknown>;
  if (typeof o.enabled !== "boolean") return null;
  if (o.format !== "csv" && o.format !== "json") return null;
  if (
    typeof o.intervalHours !== "number" || !Number.isInteger(o.intervalHours) ||
    o.intervalHours < COHORT_INTERVAL_MIN_H || o.intervalHours > COHORT_INTERVAL_MAX_H
  ) return null;
  let lastRunAt: string | null = null;
  if (o.lastRunAt !== null && o.lastRunAt !== undefined) {
    if (typeof o.lastRunAt !== "string" || Number.isNaN(Date.parse(o.lastRunAt))) return null;
    lastRunAt = o.lastRunAt;
  }
  if (o.lastStatus !== null && o.lastStatus !== undefined && o.lastStatus !== "basarili" && o.lastStatus !== "hata") return null;
  const lastStatus = o.lastStatus === "basarili" || o.lastStatus === "hata" ? o.lastStatus : null;
  if (o.lastError !== null && o.lastError !== undefined && typeof o.lastError !== "string") return null;
  const lastError = typeof o.lastError === "string" && o.lastError ? o.lastError.slice(0, 200) : null;
  return { enabled: o.enabled, format: o.format, intervalHours: o.intervalHours, lastRunAt, lastStatus, lastError };
}

/**
 * Vade: kapalıysa asla; hiç koşmadıysa hemen; son koşu hataysa bir sonraki
 * turda tekrar denenir (kendini iyileştirme); yoksa aralık dolduysa.
 */
export function isDue(schedule: CohortSchedule, nowMs: number): boolean {
  if (!schedule.enabled) return false;
  if (!schedule.lastRunAt) return true;
  if (schedule.lastStatus === "hata") return true;
  const last = Date.parse(schedule.lastRunAt);
  if (Number.isNaN(last)) return true;
  return nowMs - last >= schedule.intervalHours * 3_600_000;
}

/** Sonraki vade (ISO); kapalıysa ya da hemen vadeyse (hiç koşmamış/hata) `null`. */
export function nextDueAt(schedule: CohortSchedule): string | null {
  if (!schedule.enabled || !schedule.lastRunAt) return null;
  if (schedule.lastStatus === "hata") return null;
  const last = Date.parse(schedule.lastRunAt);
  if (Number.isNaN(last)) return null;
  return new Date(last + schedule.intervalHours * 3_600_000).toISOString();
}

/**
 * Akış partilerini dışa aktarım metnine kurar — biçim el aktarımı yoluyla
 * **birebir aynıdır** (CSV: BOM + başlık + CRLF satırlar; JSON: başlık
 * nesnesi + `rows`). Satır üst sınırı üst katmandadır (akış zaten sınırlı).
 */
export async function buildCohortExportText(
  batches: AsyncIterable<readonly CohortManifestRow[]>,
  format: CohortExportFormat,
  meta: { cohortId: number; name: string; count: number; truncated: boolean },
): Promise<string> {
  const parts: string[] = [];
  if (format === "csv") {
    parts.push("\uFEFF" + MANIFEST_HEADER.join(",") + "\r\n");
    for await (const batch of batches) {
      if (batch.length) parts.push(batch.map(manifestCsvRow).join("\r\n") + "\r\n");
    }
    return parts.join("");
  }
  const head = JSON.stringify({ cohort: { id: meta.cohortId, name: meta.name }, count: meta.count, truncated: meta.truncated });
  parts.push(head.slice(0, -1) + ',"rows":[');
  let first = true;
  for await (const batch of batches) {
    if (!batch.length) continue;
    parts.push((first ? "" : ",") + batch.map((x) => JSON.stringify(x)).join(","));
    first = false;
  }
  parts.push("]}");
  return parts.join("");
}
