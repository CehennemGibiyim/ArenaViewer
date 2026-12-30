/**
 * Sonuç çekiminin **sunucu tarafı zamanlayıcısı** (d-followup kalanı).
 *
 * Sözleşme:
 *  - Zamanlama **kurum kapsamlıdır**: `his.resultPullSchedule.<org>`; kurum
 *    kaydı yoksa kurulum kaydı (`his.resultPullSchedule`), o da yoksa varsayılan
 *    (kapalı/15 dk) geçerlidir. Hangi katmanın geçerli olduğu yanıtta yazılır.
 *  - Son tur kaydı aynı kapsamda tutulur (`his.resultPullLastRun[.<org>]`) ve
 *    yalnız **sayaç** taşır.
 *  - Tur gerçekten koştuysa (dryRun hariç) son tur kaydı yazılır; bu, aynı
 *    aralıkta ikinci kez çekim yapılmasını engeller.
 *  - `dryRun` kuyruğa yazmaz, görev kapatmaz ve **son tur zamanını ilerletmez**.
 *  - FHIR adresi/anahtarı **ortamda** kalır (kurum ağı); veritabanına yazılmaz.
 *  - Sonuç metni/hasta kimliği kayda ve denetime yazılmaz (yalnız sayaçlar).
 */
import { audit, type Actor } from "./audit";
import { deleteSetting, getSetting, listSettingKeys, setSetting } from "./settings";
import {
  PULL_ERROR_MAX, PULL_SCHEDULE_KEY,
  cleanOrgLabel, fhirEnvName, missingPullEnv, nextDueAt, parsePullSchedule, pullLastRunKey, pullScheduleKey,
  pullStatus, resolvePullSchedule, sanitizeRunRecord, serializePullSchedule, summarizeRun,
  type PullRunRecord, type PullSchedule, type PullStatus, type ScheduleSource,
} from "@/lib/resultPullSchedule";
import { bundleToResults, resolveResultPullConfig, validateResultConfig } from "@/lib/resultPull";
import { tenantConfig, tenantScope } from "@/lib/tenant";
import { machineTenantScope } from "./machineScope";

/** Kurum kodu (boş = kurulum geneli). Anahtar üretiminde normalize edilir. */
export type PullScope = string;

export interface PullState {
  /** Geçerli zamanlamanın kaynağı: kurum kaydı > kurulum kaydı > varsayılan. */
  scheduleSource: ScheduleSource;
  schedule: PullSchedule;
  /** Kurum kaydı yoksa geçerli olan kurulum kaydı (bilgi amaçlı). */
  installSchedule?: PullSchedule;
  /** Kurum kaydı bozuksa neden (kayıt yok sayıldı, üst katmana düşüldü). */
  scheduleInvalid?: string;
  /** Kurulum kaydı da bozuksa neden (varsayılana düşüldü). */
  installInvalid?: string;
  /** Kapsam: kurum kodu ya da "" (kurulum geneli). */
  org: string;
  last: PullRunRecord | null;
  status: PullStatus;
  lastSummary: string;
  /** Eksik ortam değişken **adları** (değerler asla dönmez). */
  missingEnv: string[];
  configured: boolean;
  /** Kurum kaydı var mı (yoksa değer kurulum/varsayılan katmanından geliyor). */
  orgOverride: boolean;
  /** FHIR yapılandırmasının kaynağı: "org" (kurum değişkenleri) ya da "install". */
  fhirSource: "org" | "install";
  /** Kullanılan değişken öneki (`FHIR` ya da `FHIR_<EK>`; değer taşımaz). */
  fhirPrefix: string;
  /** Kurum yaması olan kurumlar (kurulum geneli görünümde dolu). */
  scheduledOrgs?: string[];
}

async function readRaw(key: string): Promise<string> {
  try {
    return await getSetting(key, "");
  } catch {
    return "";
  }
}

/**
 * Kapsamı anahtar için normalize eder. Geçersiz kurum kodu **sessizce
 * kuruluma düşmez**: `null` döner ve çağıran 400 verir (yazma yanlış yere
 * gitmesin). Boş/`undefined` = kurulum geneli.
 */
export function normalizeScope(org: unknown): PullScope | null {
  if (org === undefined || org === null) return "";
  const raw = String(org).trim();
  if (!raw) return "";
  const cleaned = cleanOrgLabel(raw);
  return cleaned ? cleaned : null;
}

export async function loadPullSchedule(org: PullScope = ""): Promise<{
  schedule: PullSchedule;
  source: ScheduleSource;
  install?: PullSchedule;
  invalid?: string;
  installInvalid?: string;
  orgOverride: boolean;
}> {
  const orgKey = pullScheduleKey(org);
  const orgRaw = org ? await readRaw(orgKey) : "";
  const installRaw = await readRaw(PULL_SCHEDULE_KEY);
  const resolved = resolvePullSchedule({ orgRaw, installRaw });
  let install: PullSchedule | undefined;
  const installParsed = parsePullSchedule(installRaw || "");
  if (installRaw.trim() && installParsed.ok) install = installParsed.schedule;
  return {
    schedule: resolved.schedule,
    source: resolved.source,
    ...(install ? { install } : {}),
    ...(resolved.invalid ? { invalid: resolved.invalid } : {}),
    ...(resolved.parentInvalid ? { installInvalid: resolved.parentInvalid } : {}),
    orgOverride: Boolean(org) && orgRaw.trim().length > 0,
  };
}

export async function loadLastRun(org: PullScope = ""): Promise<PullRunRecord | null> {
  const raw = await readRaw(pullLastRunKey(org));
  if (!raw.trim()) return null;
  return sanitizeRunRecord(raw);
}

/** Kurum yaması bulunan kurumlar (kurulum anahtarı hariç). */
export async function listScheduledOrgs(): Promise<string[]> {
  try {
    const keys = await listSettingKeys(`${PULL_SCHEDULE_KEY}.`);
    const orgs = keys
      .map((k) => k.slice(PULL_SCHEDULE_KEY.length + 1))
      .filter((o) => o.length > 0 && cleanOrgLabel(o) === o);
    return [...new Set(orgs)].sort((a, b) => a.localeCompare(b, "tr"));
  } catch {
    return [];
  }
}

export async function pullState(org: PullScope = "", now = new Date()): Promise<PullState> {
  const loaded = await loadPullSchedule(org);
  const last = await loadLastRun(org);
  const missingEnv = missingPullEnv(process.env, org);
  const fhir = resolveResultPullConfig(process.env, org);
  const state: PullState = {
    scheduleSource: loaded.source,
    schedule: loaded.schedule,
    ...(loaded.install ? { installSchedule: loaded.install } : {}),
    ...(loaded.invalid ? { scheduleInvalid: loaded.invalid } : {}),
    ...(loaded.installInvalid ? { installInvalid: loaded.installInvalid } : {}),
    org,
    last,
    status: pullStatus(loaded.schedule, last, now),
    lastSummary: summarizeRun(last),
    missingEnv,
    configured: missingEnv.length === 0,
    orgOverride: loaded.orgOverride,
    fhirSource: fhir.source,
    fhirPrefix: fhir.prefix,
  };
  // Kurulum geneli görünümde, yaması olan kurumlar da listelenir (cron icin).
  if (!org) state.scheduledOrgs = await listScheduledOrgs();
  return state;
}

/** Zamanlama ayarını kaydeder (kurum verilirse **kurum yaması**). */
export async function savePullSchedule(
  input: unknown,
  actor: Actor | null,
  org: PullScope = ""
): Promise<{ ok: true; schedule: PullSchedule } | { ok: false; error: string }> {
  const parsed = parsePullSchedule(input);
  if (!parsed.ok) return { ok: false, error: parsed.error };
  const key = pullScheduleKey(org);
  await setSetting(key, JSON.stringify(serializePullSchedule(parsed.schedule)));
  await audit(actor, "his.result_pull_schedule", "app_settings", key, {
    scope: org ? "kurum" : "kurulum",
    ...(org ? { org } : {}),
    enabled: parsed.schedule.enabled,
    intervalMin: parsed.schedule.intervalMin,
  });
  return { ok: true, schedule: parsed.schedule };
}

/**
 * Kurum yamasını siler (üst katmana döner). Kayıt yoksa **sessizce başarılı
 * sayılmaz**: `notFound` döner (arayüz «zaten kurulum değeri geçerli» der).
 */
export async function clearPullSchedule(
  actor: Actor | null,
  org: PullScope
): Promise<{ ok: true } | { ok: false; notFound: true }> {
  if (!org) return { ok: false, notFound: true };
  const key = pullScheduleKey(org);
  const existing = await readRaw(key);
  if (!existing.trim()) return { ok: false, notFound: true };
  await deleteSetting(key);
  await audit(actor, "his.result_pull_schedule_clear", "app_settings", key, { org });
  return { ok: true };
}

async function recordRun(record: PullRunRecord, org: PullScope): Promise<void> {
  await setSetting(pullLastRunKey(org), JSON.stringify(record));
}

export interface RunPullOptions {
  /** Kuyruğa yazmadan yalnız sayar (görev kapatmaz, son turu ilerletmez). */
  dryRun?: boolean;
  /** Zamanlama kapalı/vadesi gelmemiş olsa da çalıştır (elle tetikleme). */
  force?: boolean;
  actor?: Actor | null;
  via?: "cron" | "session" | "manual";
  /** Kapsam: kurum kodu ya da "" (kurulum geneli). */
  org?: PullScope;
  /** Test/köprü enjeksiyonu: FHIR Bundle'ı döndürür (verilirse ortam şartı aranmaz). */
  fetchBundle?: () => Promise<unknown>;
  now?: Date;
}

export type RunPullResult =
  | { ok: true; ran: false; reason: "kapalı" | "erken"; schedule: PullSchedule; last: PullRunRecord | null; nextDueAt: string | null; org: string }
  | { ok: true; ran: true; dryRun: boolean; accepted: number; skipped: number; matched: number; unmatched: number; batchId: string; durationMs: number; nextDueAt: string | null; org: string }
  | { ok: false; error: string; configured: false; missing: string[]; org: string }
  | { ok: false; error: string; configured: true; org: string };

/** Zamanlanmış/elle sonuç çekimi turu — kapsam (kurum) bazında. */
export async function runResultPull(opts: RunPullOptions = {}): Promise<RunPullResult> {
  const now = opts.now ?? new Date();
  const dryRun = opts.dryRun === true;
  const force = opts.force === true;
  const via = opts.via ?? "manual";
  const org = opts.org ?? "";

  const { schedule } = await loadPullSchedule(org);
  const last = await loadLastRun(org);

  if (!force) {
    const status = pullStatus(schedule, last, now);
    if (status.blocked) {
      return { ok: true, ran: false, reason: status.blocked, schedule, last, nextDueAt: status.nextDueAt, org };
    }
  }

  // Çekilen sonuç yalnız bu kurumun takip görevini kapatır. Kurulum geneli turda
  // kurum, makine isteklerindeki gibi INGEST_ORG'dan gelir.
  const target = org ? { ok: true as const, scope: tenantScope({ org }, tenantConfig()) } : machineTenantScope();
  const resolved = resolveResultPullConfig(process.env, org);
  const cfg = resolved.cfg;
  const rawCfgError = target.ok ? (opts.fetchBundle ? "" : validateResultConfig(cfg) ?? "") : target.error;
  // Kurum kimliği bekleniyorsa hata, gerçek değişken önekleriyle söylenir.
  const cfgError = rawCfgError && target.ok && resolved.source === "org"
    ? `${rawCfgError} (kurum değişkenleri: ${fhirEnvName("URL", resolved.suffix)} + ${fhirEnvName("TOKEN", resolved.suffix)} ya da ${fhirEnvName("USER", resolved.suffix)}/${fhirEnvName("PASSWORD", resolved.suffix)})`
    : rawCfgError;
  if (!target.ok || cfgError) {
    const missing = target.ok ? missingPullEnv(process.env, org) : ["INGEST_ORG"];
    if (!dryRun) {
      await recordRun({
        at: now.toISOString(), ok: false, dryRun: false, accepted: 0, skipped: 0, matched: 0,
        unmatched: 0, durationMs: 0, batchId: "", error: cfgError.slice(0, PULL_ERROR_MAX),
      }, org);
    }
    await audit(opts.actor ?? null, "his.result_pull", "his_results", "", {
      ok: false, dryRun, via, error: cfgError.slice(0, PULL_ERROR_MAX), missingEnv: missing,
      ...(org ? { org } : {}),
    });
    return { ok: false, error: cfgError, configured: false, missing, org };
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
        ...(org ? { org } : {}),
      });
      return {
        ok: true, ran: true, dryRun: true, accepted: results.length, skipped: skipped.length,
        matched: 0, unmatched: 0, batchId: "", durationMs: elapsed(),
        nextDueAt: nextDueAt(last?.at ?? null, schedule.intervalMin), org,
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
      const applied = await applyResultMatches(batchId, target.scope, opts.actor?.username ?? "zamanlayici");
      matched = applied.matched;
      unmatched = applied.unmatched;
    }

    const record: PullRunRecord = {
      at: now.toISOString(), ok: true, dryRun: false, accepted, skipped: skipped.length,
      matched, unmatched, durationMs: elapsed(), batchId, error: "",
    };
    await recordRun(record, org);
    await audit(opts.actor ?? null, "his.result_pull", "his_results", batchId, {
      ok: true, dryRun: false, via, accepted, skipped: skipped.length, matched, unmatched,
      durationMs: record.durationMs, ...(org ? { org } : {}),
    });
    return {
      ok: true, ran: true, dryRun: false, accepted, skipped: skipped.length, matched, unmatched,
      batchId, durationMs: record.durationMs,
      nextDueAt: nextDueAt(record.at, schedule.intervalMin), org,
    };
  } catch (e) {
    const error = (e instanceof Error ? e.message : String(e)).slice(0, PULL_ERROR_MAX);
    // Önizleme turu gerçek turu bastırmasın: dryRun hatası son turu ilerletmez.
    if (!dryRun) {
      await recordRun({
        at: now.toISOString(), ok: false, dryRun: false, accepted: 0, skipped: 0, matched: 0,
        unmatched: 0, durationMs: Date.now() - started, batchId: "", error,
      }, org);
    }
    await audit(opts.actor ?? null, "his.result_pull", "his_results", "", {
      ok: false, dryRun, via, error, durationMs: Date.now() - started, ...(org ? { org } : {}),
    });
    return { ok: false, error, configured: true, org };
  }
}

export interface ScopeRunSummary {
  org: string;
  ran: boolean;
  reason?: "kapalı" | "erken";
  dryRun?: boolean;
  accepted?: number;
  matched?: number;
  unmatched?: number;
  nextDueAt?: string | null;
  error?: string;
  configured?: boolean;
}

/**
 * Kurulum geneli + **tüm kurum yamaları** için tur (cron keşfi).
 *
 * Neden: kurum başına ayrı zamanlama varsa tek bir cron çağrısı tüm kurumları
 * dolaşmalı; aksi hâlde her kurum için ayrı çağrı gerekir ve biri unutulur.
 * Kurulum kaydı da kapsama girer (yamayı kaldırmış kurumlar için).
 * `dryRun` hiçbir kapsamda son turu ilerletmez.
 */
export async function runScheduledScopes(opts: RunPullOptions = {}): Promise<{
  scopes: ScopeRunSummary[];
  ran: number;
  skipped: number;
  failed: number;
}> {
  const orgs = [""].concat(await listScheduledOrgs());
  const scopes: ScopeRunSummary[] = [];
  for (const org of orgs) {
    const r = await runResultPull({ ...opts, org });
    if (!r.ok) {
      scopes.push({ org, ran: false, error: r.error, configured: r.configured });
      continue;
    }
    if (!r.ran) {
      scopes.push({ org, ran: false, reason: r.reason, nextDueAt: r.nextDueAt });
      continue;
    }
    scopes.push({
      org, ran: true, dryRun: r.dryRun, accepted: r.accepted,
      matched: r.matched, unmatched: r.unmatched, nextDueAt: r.nextDueAt,
    });
  }
  return {
    scopes,
    ran: scopes.filter((s) => s.ran).length,
    skipped: scopes.filter((s) => !s.ran && !s.error).length,
    failed: scopes.filter((s) => s.error).length,
  };
}
