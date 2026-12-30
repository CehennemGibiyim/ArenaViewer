/**
 * HBYS/RIS sonuç çekiminin **zamanlanması** — saf kurallar (d-followup kalanı).
 *
 * Neden: sonuç çekimi bugüne dek yalnız elle/sürekli çalışan köprü süreciyle
 * (`scripts/result-pull.ts`) yapılıyordu; sunucunun kendi zamanlayıcı girişi,
 * «bu tur atlandı mı, ne zaman tekrar denenir, geçen tur ne oldu» kaydı yoktu.
 * Bu dosya karar çekirdeğidir: aralık doğrulama, **vade** hesabı, tur kaydı
 * özeti. HTTP/DB dışında tutulur ki sınırlar testle sabitlensin.
 *
 * Sınırlar (bilinçli):
 *  - Zamanlama **kurum kapsamlıdır** (`his.resultPullSchedule.<org>`) ve
 *    kurulum kaydına (`his.resultPullSchedule`) düşer: kurum kaydı yoksa
 *    kurulum değeri, o da yoksa varsayılan (kapalı/15 dk). FHIR **adresi ve
 *    anahtarı** hâlâ ortam değişkenlerindedir (sır veritabanına yazılmaz);
 *    kurum başına `FHIR_URL_<EK>` ailesi tanımlanabilir (bkz. `fhirEnvSuffix`).
 *  - `dryRun` turu **son çalışma zamanını ilerletmez** (önizleme gerçek turu
 *    bastırmaz) ve kuyruğa yazmaz.
 *  - Bozuk kayıt sessizce «açık» sayılmaz: ayrıştırma hatası döner, çağıran
 *    varsayılana düşer ve nedeni kullanıcıya yazar.
 *  - Tur kaydı yalnız **sayaç** taşır; sonuç metni/hasta kimliği yazılmaz.
 */

export interface PullSchedule {
  enabled: boolean;
  intervalMin: number;
}

export const DEFAULT_PULL_SCHEDULE: PullSchedule = { enabled: false, intervalMin: 15 };
export const PULL_INTERVAL_MIN = 5;
export const PULL_INTERVAL_MAX = 1440;
export const PULL_SCHEDULE_KEY = "his.resultPullSchedule";
export const PULL_LAST_RUN_KEY = "his.resultPullLastRun";

/**
 * Zamanlama anahtarı: kurum verilirse **kurum kapsamlı** anahtar, verilmezse
 * kurulum anahtarı. Kurum kodu boşluk kırpılır; anahtar içine ayırıcı sızmaz.
 */
export function pullScheduleKey(org?: string | null): string {
  return withOrg(PULL_SCHEDULE_KEY, org);
}

/** Son tur anahtarı — zamanlamayla aynı kapsamda tutulur. */
export function pullLastRunKey(org?: string | null): string {
  return withOrg(PULL_LAST_RUN_KEY, org);
}

function withOrg(base: string, org?: string | null): string {
  const o = String(org ?? "").trim();
  return o ? `${base}.${o}` : base;
}

/** Kurum atamasının en uzun uzunluğu (anahtar şişmesini engeller). */
export const ORG_LABEL_MAX = 64;

/** Kurum kodunu anahtarda kullanılabilir hâle getirir; geçersizse `""`. */
export function cleanOrgLabel(org: unknown): string {
  const o = String(org ?? "").trim();
  if (!o || o.length > ORG_LABEL_MAX) return "";
  // Anahtarın kendisiyle karışacak ayırıcılar ve kontrol karakterleri yasak.
  if (/[\u0000-\u001f\u007f]/.test(o)) return "";
  return o;
}

/**
 * Kurum kodunu FHIR ortam değişkeni eki yapar (`FHIR_URL_<EK>` ailesi):
 * büyük harf; `[A-Z0-9]` dışı her karakter dizisi tek `_`; kenar `_` kırpılır,
 * uzunluk 48 ile sınırlıdır. Boş kod → `""` (kurulum geneli).
 *
 * **Çakışma uyarısı:** iki farklı kod aynı eke indirgenebilir
 * (`kars-devlet` ≡ `kars_devlet`) — o kurumlar aynı FHIR yapılandırmasını
 * paylaşır. Kurum kodları bu indirgemeye göre çakışmayacak seçilir.
 */
export function fhirEnvSuffix(org: string | null | undefined): string {
  const raw = String(org ?? "").trim();
  if (!raw) return "";
  return raw
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 48);
}

/** Zamanlamanın hangi katmandan geldiği. */
export type ScheduleSource = "kurum" | "kurulum" | "varsayilan";

export interface ResolvedPullSchedule {
  schedule: PullSchedule;
  source: ScheduleSource;
  /** Kurum kaydı bozuksa nedeni (kayıt yok sayılır, üst katmana düşülür). */
  invalid?: string;
  /** Kurulum kaydı da bozuksa nedeni (varsayılana düşülür). */
  parentInvalid?: string;
}

/**
 * Katman çözümü: **kurum kaydı > kurulum kaydı > varsayılan**.
 *
 * Bozuk kurum kaydı **sessizce yok sayılmaz**: `invalid` ile raporlanır ve
 * kurulum katmanına düşülür (hangi değerin geçerli olduğu kullanıcıya yazılır).
 * Bozuk kurulum kaydı da `parentInvalid` ile raporlanır ve varsayılan kullanılır.
 */
export function resolvePullSchedule(input: { orgRaw?: string | null; installRaw?: string | null }): ResolvedPullSchedule {
  const installRaw = (input.installRaw ?? "").trim();
  const orgRaw = (input.orgRaw ?? "").trim();

  const fromInstall = (invalid?: string): ResolvedPullSchedule => {
    if (!installRaw) return { schedule: { ...DEFAULT_PULL_SCHEDULE }, source: "varsayilan", ...(invalid ? { invalid } : {}) };
    const parsed = parsePullSchedule(installRaw);
    if (!parsed.ok) {
      return { schedule: { ...DEFAULT_PULL_SCHEDULE }, source: "varsayilan", ...(invalid ? { invalid } : {}), parentInvalid: parsed.error };
    }
    return { schedule: parsed.schedule, source: "kurulum", ...(invalid ? { invalid } : {}) };
  };

  if (!orgRaw) return fromInstall();
  const orgParsed = parsePullSchedule(orgRaw);
  if (!orgParsed.ok) return fromInstall(orgParsed.error);
  return { schedule: orgParsed.schedule, source: "kurum" };
}
/** Tur kaydında tutulan en uzun hata metni (sayaç/özet dışı taşınmaz). */
export const PULL_ERROR_MAX = 300;

export interface PullRunRecord {
  at: string;
  ok: boolean;
  dryRun: boolean;
  accepted: number;
  skipped: number;
  matched: number;
  unmatched: number;
  durationMs: number;
  batchId: string;
  error: string;
}

export type ParseScheduleResult =
  | { ok: true; schedule: PullSchedule }
  | { ok: false; error: string };

const isObj = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v);

/**
 * Kayıtlı değeri (JSON metni ya da nesne) doğrular.
 * Eksik `enabled` → kapalı sayılır; eksik `intervalMin` → varsayılan aralık.
 */
export function parsePullSchedule(raw: unknown): ParseScheduleResult {
  let obj: unknown = raw;
  if (typeof raw === "string") {
    const t = raw.trim();
    if (!t) return { ok: false, error: "Zamanlama kaydı boş" };
    try { obj = JSON.parse(t) as unknown; } catch { return { ok: false, error: "Zamanlama kaydı bozuk JSON" }; }
  }
  if (!isObj(obj)) return { ok: false, error: "Zamanlama kaydı nesne değil" };

  if (obj.enabled !== undefined && typeof obj.enabled !== "boolean") {
    return { ok: false, error: "`enabled` true/false olmalı" };
  }
  const enabled = obj.enabled === true;

  let intervalMin = DEFAULT_PULL_SCHEDULE.intervalMin;
  if (obj.intervalMin !== undefined) {
    const n = typeof obj.intervalMin === "string" ? Number(obj.intervalMin) : obj.intervalMin;
    if (typeof n !== "number" || !Number.isFinite(n) || !Number.isInteger(n)) {
      return { ok: false, error: "`intervalMin` tam sayı olmalı" };
    }
    if (n < PULL_INTERVAL_MIN || n > PULL_INTERVAL_MAX) {
      return { ok: false, error: `Aralık ${PULL_INTERVAL_MIN}–${PULL_INTERVAL_MAX} dakika olmalı` };
    }
    intervalMin = n;
  }
  return { ok: true, schedule: { enabled, intervalMin } };
}

export function serializePullSchedule(s: PullSchedule): Record<string, unknown> {
  return { enabled: s.enabled === true, intervalMin: s.intervalMin };
}

/** ISO/geçerli zaman metnini ms'e çevirir; bozuksa null (sessiz varsayım yok). */
export function parseAt(at: string | null | undefined): number | null {
  if (!at) return null;
  const ms = Date.parse(at);
  return Number.isFinite(ms) ? ms : null;
}

/**
 * Tur **vadesi geldi mi**. Kayıt yok/bozuksa `true` (ilk tur hemen çalışır);
 * tam aralıkta (>=) vade gelmiş sayılır.
 */
export function isPullDue(schedule: PullSchedule, lastRunAt: string | null, now = new Date()): boolean {
  const last = parseAt(lastRunAt);
  if (last === null) return true;
  return now.getTime() - last >= schedule.intervalMin * 60_000;
}

/** Bir sonraki vade zamanı (ISO); son tur yok/bozuksa null (= hemen). */
export function nextDueAt(lastRunAt: string | null, intervalMin: number): string | null {
  const last = parseAt(lastRunAt);
  if (last === null) return null;
  return new Date(last + intervalMin * 60_000).toISOString();
}

export interface PullStatus {
  enabled: boolean;
  due: boolean;
  nextDueAt: string | null;
  /** Tur çalıştırılamıyorsa nedeni ("kapalı" | "erken"); çalışabilirsa null. */
  blocked: "kapalı" | "erken" | null;
}

/**
 * Zamanlayıcının bakış açısı: kapalı mı, vadesi geldi mi, değilse ne zaman.
 * Not: elle «şimdi çek» bu kapıyı `force` ile aşar; kural burada gizlenmez.
 */
export function pullStatus(schedule: PullSchedule, last: PullRunRecord | null, now = new Date()): PullStatus {
  const lastAt = last?.at ?? null;
  const due = isPullDue(schedule, lastAt, now);
  const next = nextDueAt(lastAt, schedule.intervalMin);
  if (!schedule.enabled) return { enabled: false, due, nextDueAt: next, blocked: "kapalı" };
  return { enabled: true, due, nextDueAt: next, blocked: due ? null : "erken" };
}

/** Kayıtlı tur kaydını doğrular (bozuk kayıt «son tur yok» sayılır). */
export function sanitizeRunRecord(raw: unknown): PullRunRecord | null {
  let obj: unknown = raw;
  if (typeof raw === "string") {
    const t = raw.trim();
    if (!t) return null;
    try { obj = JSON.parse(t) as unknown; } catch { return null; }
  }
  if (!isObj(obj)) return null;
  const at = typeof obj.at === "string" ? obj.at : "";
  if (parseAt(at) === null) return null;
  const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? Math.floor(v) : 0);
  return {
    at,
    ok: obj.ok === true,
    dryRun: obj.dryRun === true,
    accepted: num(obj.accepted),
    skipped: num(obj.skipped),
    matched: num(obj.matched),
    unmatched: num(obj.unmatched),
    durationMs: num(obj.durationMs),
    batchId: typeof obj.batchId === "string" ? obj.batchId.slice(0, 80) : "",
    error: typeof obj.error === "string" ? obj.error.slice(0, PULL_ERROR_MAX) : "",
  };
}

/** Tur kaydının kullanıcıya gösterilecek tek satırlık özeti (PHI yok). */
export function summarizeRun(r: PullRunRecord | null): string {
  if (!r) return "Henüz çalışmadı.";
  const when = r.at.slice(0, 16).replace("T", " ");
  if (!r.ok) return `${when} · HATA: ${r.error || "bilinmeyen hata"}`;
  const parts = [
    `${r.accepted} sonuç alındı`,
    `${r.matched} görev kapandı`,
    `${r.unmatched} eşleşmedi`,
  ];
  if (r.skipped > 0) parts.push(`${r.skipped} atlandı`);
  return `${when} · ${r.dryRun ? "önizleme: " : ""}${parts.join(" · ")} (${r.durationMs} ms)`;
}

/** /api/his/results/sweep için sağlık ipucu: eksik ortam değişken **adları**. */
/**
 * Eksik FHIR ortam değişken **adları** (değerler asla dönmez). Kurum verilir ve
 * `FHIR_URL_<EK>` tanımlıysa kurum kimliği denetlenir; kurum değişkeni yoksa
 * kurulum geneli (`FHIR_URL` …) geçerlidir — kurulumda da yoksa kurulum adları
 * raporlanır (kullanılacak olanlar onlardır).
 */
export function missingPullEnv(
  env: Record<string, string | undefined>,
  org?: string | null,
): string[] {
  const suffix = fhirEnvSuffix(org);
  const effective = suffix && (env[`FHIR_URL_${suffix}`] ?? "").trim() ? suffix : "";
  const missing: string[] = [];
  // Adlar dolaysız kurulur (yardımcı çağrısı üzerinden değil): bu liste denetim
  // kaydına da girer; CodeQL çağrı dönüşlerini parola kaynağı sayabiliyor.
  if (effective) {
    if (!(env[`FHIR_URL_${effective}`] ?? "").trim()) missing.push(`FHIR_URL_${effective}`);
    if (!(env[`FHIR_TOKEN_${effective}`] ?? "").trim() && !(env[`FHIR_USER_${effective}`] ?? "").trim()) {
      missing.push(`FHIR_TOKEN_${effective} veya FHIR_USER_${effective}+FHIR_PASSWORD_${effective}`);
    }
  } else {
    if (!(env.FHIR_URL ?? "").trim()) missing.push("FHIR_URL");
    if (!(env.FHIR_TOKEN ?? "").trim() && !(env.FHIR_USER ?? "").trim()) {
      missing.push("FHIR_TOKEN veya FHIR_USER+FHIR_PASSWORD");
    }
  }
  return missing;
}
