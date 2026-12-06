/**
 * Sonuç çekiminin **sunucu tarafı zamanlayıcısı** (d-followup kalanı).
 *
 * Sözleşme:
 *  - Zamanlama `app_settings` içinde (`his.resultPullSchedule`) tutulur; son tur
 *    kaydı `his.resultPullLastRun` altında yalnız **sayaç** taşır.
 *  - Tur gerçekten koştuysa (dryRun hariç) son tur kaydı yazılır; bu, aynı
 *    aralıkta ikinci kez çekim yapılmasını engeller.
 *  - `dryRun` kuyruğa yazmaz, görev kapatmaz ve **son tur zamanını ilerletmez**.
 *  - FHIR adresi/anahtarı **ortamda** kalır (kurum ağı); veritabanına yazılmaz.
 *  - Sonuç metni/hasta kimliği kayda ve denetime yazılmaz (yalnız sayaçlar).
 */
import { audit, type Actor } from "./audit";
import { getSetting, setSetting } from "./settings";
import {
  DEFAULT_PULL_SCHEDULE, PULL_ERROR_MAX, PULL_LAST_RUN_KEY, PULL_SCHEDULE_KEY,
  missingPullEnv, nextDueAt, parsePullSchedule, pullStatus, serializePullSchedule, summarizeRun,
  type PullRunRecord, type PullSchedule, type PullStatus,
} from "@/lib/resultPullSchedule";
import { bundleToResults, resultPullConfigFromEnv, validateResultConfig } from "@/lib/resultPull";

export interface PullState {
  schedule: PullSchedule;
  /** Zamanlama kaydı bozuksa neden (varsayılana düşüldü). */
  scheduleInvalid?: string;
  last: PullRunRecord | null;
  status: PullStatus;
  lastSummary: string;
  /** Eksik ortam değişken **adları** (değerler asla dönmez). */
  missingEnv: string[];
  configured: boolean;
}

async function readRaw(key: string): Promise<string> {
  try {
    return await getSetting(key, "");
  } catch {
    return "";
  }
}

export async function loadPullSchedule(): Promise<{ schedule: PullSchedule; invalid?: string }> {
  const raw = await readRaw(PULL_SCHEDULE_KEY);
  if (!raw.trim()) return { schedule: { ...DEFAULT_PULL_SCHEDULE } };
  const parsed = parsePullSchedule(raw);
  if (!parsed.ok) return { schedule: { ...DEFAULT_PULL_SCHEDULE }, invalid: parsed.error };
  return { schedule: parsed.schedule };
}

export async function loadLastRun(): Promise<PullRunRecord | null> {
  const raw = await readRaw(PULL_LAST_RUN_KEY);
  if (!raw.trim()) return null;
  const { sanitizeRunRecord } = await import("@/lib/resultPullSchedule");
  return sanitizeRunRecord(raw);
}

export async function pullState(now = new Date()): Promise<PullState> {
  const { schedule, invalid } = await loadPullSchedule();
  const last = await loadLastRun();
  const missingEnv = missingPullEnv(process.env);
  return {
    schedule,
    ...(invalid ? { scheduleInvalid: invalid } : {}),
    last,
    status: pullStatus(schedule, last, now),
    lastSummary: summarizeRun(last),
    missingEnv,
    configured: missingEnv.length === 0,
  };
}

/** Zamanlama ayarını kaydeder; doğrulama hatası sessizce yutulmaz. */
export async function savePullSchedule(
  input: unknown,
  actor: Actor | null
): Promise<{ ok: true; schedule: PullSchedule } | { ok: false; error: string }> {
  const parsed = parsePullSchedule(input);
  if (!parsed.ok) return { ok: false, error: parsed.error };
  await setSetting(PULL_SCHEDULE_KEY, JSON.stringify(serializePullSchedule(parsed.schedule)));
  await audit(actor, "his.result_pull_schedule", "app_settings", PULL_SCHEDULE_KEY, {
    enabled: parsed.schedule.enabled,
    intervalMin: parsed.schedule.intervalMin,
  });
  return { ok: true, schedule: parsed.schedule };
}

async function recordRun(record: PullRunRecord): Promise<void> {
  await setSetting(PULL_LAST_RUN_KEY, JSON.stringify(record));
}

export interface RunPullOptions {
  /** Kuyruğa yazmadan yalnız sayar (görev kapatmaz, son turu ilerletmez). */
  dryRun?: boolean;
  /** Zamanlama kapalı/vadesi gelmemiş olsa da çalıştır (elle tetikleme). */
  force?: boolean;
  actor?: Actor | null;
  via?: "cron" | "session" | "manual";
  /** Test/köprü enjeksiyonu: FHIR Bundle'ı döndürür (verilirse ortam şartı aranmaz). */
  fetchBundle?: () => Promise<unknown>;
  now?: Date;
}

export type RunPullResult =
  | { ok: true; ran: false; reason: "kapalı" | "erken"; schedule: PullSchedule; last: PullRunRecord | null; nextDueAt: string | null }
  | { ok: true; ran: true; dryRun: boolean; accepted: number; skipped: number; matched: number; unmatched: number; batchId: string; durationMs: number; nextDueAt: string | null }
  | { ok: false; error: string; configured: false; missing: string[] }
  | { ok: false; error: string; configured: true };

/** Zamanlanmış/elle sonuç çekimi turu. */
export async function runResultPull(opts: RunPullOptions = {}): Promise<RunPullResult> {
  const now = opts.now ?? new Date();
  const dryRun = opts.dryRun === true;
  const force = opts.force === true;
  const via = opts.via ?? "manual";

  const { schedule } = await loadPullSchedule();
  const last = await loadLastRun();

  if (!force) {
    const status = pullStatus(schedule, last, now);
    if (status.blocked) {
      return { ok: true, ran: false, reason: status.blocked, schedule, last, nextDueAt: status.nextDueAt };
    }
  }

  const cfg = resultPullConfigFromEnv();
  const cfgError = opts.fetchBundle ? null : validateResultConfig(cfg);
  if (cfgError) {
    const missing = missingPullEnv(process.env);
    if (!dryRun) {
      await recordRun({
        at: now.toISOString(), ok: false, dryRun: false, accepted: 0, skipped: 0, matched: 0,
        unmatched: 0, durationMs: 0, batchId: "", error: cfgError.slice(0, PULL_ERROR_MAX),
      });
    }
    await audit(opts.actor ?? null, "his.result_pull", "his_results", "", {
      ok: false, dryRun, via, error: cfgError.slice(0, PULL_ERROR_MAX), missingEnv: missing,
    });
    return { ok: false, error: cfgError, configured: false, missing };
  }

  const started = Date.now();
  try {
    const bundle = opts.fetchBundle
      ? await opts.fetchBundle()
      : await (async () => {
          const { fetchFhirRaw, fhirQueryUrl } = await import("./fhirRepo");
          // ResultPullConfig ile FHIRConfig aynı alanları taşır; dönüşüm gerekmez.
          return fetchFhirRaw(cfg, fhirQueryUrl(cfg.baseUrl, "DiagnosticReport"));
        })();

    const { results, skipped } = bundleToResults(bundle);
    const elapsed = () => Date.now() - started;

    if (dryRun) {
      await audit(opts.actor ?? null, "his.result_pull", "his_results", "", {
        ok: true, dryRun: true, via, wouldAccept: results.length, wouldSkip: skipped.length,
      });
      return {
        ok: true, ran: true, dryRun: true, accepted: results.length, skipped: skipped.length,
        matched: 0, unmatched: 0, batchId: "", durationMs: elapsed(),
        nextDueAt: nextDueAt(last?.at ?? null, schedule.intervalMin),
      };
    }

    const batchId = `res-auto-${now.getTime()}-${Math.floor(Math.random() * 1e6).toString(36)}`;
    let accepted = 0;
    let unmatched = 0;
    let matched = 0;
    if (results.length > 0) {
      const { applyResultMatches, enqueueResults } = await import("./resultRepo");
      const res = await enqueueResults(results, batchId);
      if (!res.ok) throw new Error(res.error);
      accepted = res.accepted;
      const applied = await applyResultMatches(batchId, opts.actor?.username ?? "zamanlayici");
      matched = applied.matched;
      unmatched = applied.unmatched;
    }

    const record: PullRunRecord = {
      at: now.toISOString(), ok: true, dryRun: false, accepted, skipped: skipped.length,
      matched, unmatched, durationMs: elapsed(), batchId, error: "",
    };
    await recordRun(record);
    await audit(opts.actor ?? null, "his.result_pull", "his_results", batchId, {
      ok: true, dryRun: false, via, accepted, skipped: skipped.length, matched, unmatched,
      durationMs: record.durationMs,
    });
    return {
      ok: true, ran: true, dryRun: false, accepted, skipped: skipped.length, matched, unmatched,
      batchId, durationMs: record.durationMs,
      nextDueAt: nextDueAt(record.at, schedule.intervalMin),
    };
  } catch (e) {
    const error = (e instanceof Error ? e.message : String(e)).slice(0, PULL_ERROR_MAX);
    // Önizleme turu gerçek turu bastırmasın: dryRun hatası son turu ilerletmez.
    if (!dryRun) {
      await recordRun({
        at: now.toISOString(), ok: false, dryRun: false, accepted: 0, skipped: 0, matched: 0,
        unmatched: 0, durationMs: Date.now() - started, batchId: "", error,
      });
    }
    await audit(opts.actor ?? null, "his.result_pull", "his_results", "", {
      ok: false, dryRun, via, error, durationMs: Date.now() - started,
    });
    return { ok: false, error, configured: true };
  }
}
