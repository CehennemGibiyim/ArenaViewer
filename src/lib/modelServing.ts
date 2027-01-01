/**
 * a-modelops: **A/B atamasını gerçek çıkarım isteğine bağlama** ve canarya
 * dayalı **otomatik geri alma** planı.
 *
 * Neden: kayıt defteri trafik payı atayabiliyor, kanarya kararı üretilebiliyordu
 * ama ikisi çıkarım yoluna bağlı değildi — yani "hangi sürüm bu çalışmaya hizmet
 * verdi?" sorusunun kaydı yoktu. Bu modül:
 *  1. **Hizmet veren modeli** çalışma UID'sinden türetilen deterministik tohumla
 *     seçer (`assignModel`), böylece aynı çalışma yeniden analiz edildiğinde aynı
 *     sürüme düşer (A/B karşılaştırması kirlenmez).
 *  2. Koşu kayıtlarını (`ai_model_runs`) rapor sonucuyla eşleştirip sürüm başına
 *     **n / onaylı** sayılarını üretir — karar gerçek veriden çıkar.
 *  3. Geri alma **planını** üretir: kanarya sürümünün trafiğini 0'a çeker,
 *     aşamasını `aday`a indirir ve gerekçeyi nota ekler.
 *
 * DÜRÜST SINIRLAR:
 *  - Onay oranı **klinik doğruluk değildir** (hekimin öneriyi kabul etme oranıdır).
 *  - Vaka karışımı düzeltmesi yoktur; iki kol farklı popülasyondan geliyorsa
 *    karşılaştırma yanıltıcıdır.
 *  - Otomatik **terfi yoktur**: bu modül yalnız geri alma uygular; ilerletme insan
 *    kararıdır. Onay durumu raporun `onayli` olmasına dayanır, bulgu düzeyinde
 *    doğruluk ölçülmez.
 *  - Çıkarım tarayıcıda da çalışabilir; koşu kaydı yalnız **sunucu analizinde**
 *    (ve raporu olan çalışmalarda) tutulur, yani örneklem küçük kalabilir.
 */
import { assignModel, type RegistryEntry } from "./modelRegistry";
import type { CanaryArm, CanaryDecision, CanaryThresholds } from "./modelRollback";

/** Hizmet veren model kaydı (istek yanıtına ve denetime yazılan alanlar). */
export interface ServingRecord {
  name: string;
  version: string;
  task: string;
  /** Atanan kaydın kapsamı: "" = platform, dolu = kurum kopyası. */
  org: string;
  /** Tohumun 0–99 kovası (hangi banttan seçildi). */
  bucket: number;
  fingerprint: string;
  trafficPercent: number;
  reason: string;
}

export interface ServingResolution {
  serving: ServingRecord | null;
  seed: string;
  /** Model seçilemediyse **neden** (sahte atama yok). */
  note: string;
}

export interface ServingRequest {
  studyUid?: string;
  task?: string;
  engine?: string;
}

/**
 * Deterministik tohum: çalışma UID'si varsa ona, yoksa görev+motor çiftine
 * bağlanır. Anonim isteklerde çalışma başına ayrım yapılamaz; bu yüzden tohum
 * sabittir ve yanıtta `note` bunu söyler.
 */
export function servingSeed(req: ServingRequest): string {
  const uid = (req.studyUid ?? "").trim();
  if (uid) return `study:${uid}`;
  return `anonim:${(req.task ?? "").trim()}|${(req.engine ?? "").trim()}`;
}

/** Çalışmaya hizmet edecek modeli seçer; aktif model yoksa `serving: null`. */
export function resolveServing(entries: readonly RegistryEntry[], req: ServingRequest): ServingResolution {
  const seed = servingSeed(req);
  const task = (req.task ?? "").trim();
  const assignment = assignModel(entries, { task: task || undefined, seed });
  if (!assignment.model) {
    return {
      serving: null,
      seed,
      note: (req.studyUid ?? "").trim()
        ? assignment.reason
        : `${assignment.reason} (anonim istek: çalışma UID'si yok, atama çalışmaya bağlanamaz)`,
    };
  }
  const m = assignment.model;
  return {
    serving: {
      name: m.name,
      version: m.version,
      task: m.task,
      org: (m.org ?? "").trim(),
      bucket: assignment.bucket,
      fingerprint: m.fingerprint,
      trafficPercent: m.trafficPercent,
      reason: assignment.reason,
    },
    seed,
    note: assignment.reason,
  };
}

/** Panoda/raporda okunur etiket: «atik-ct v2 (kanarya)». */
export function servingModelLabel(serving: ServingRecord | null): string {
  if (!serving) return "kayıt defterinde aktif model yok";
  const pct = Math.round(serving.trafficPercent);
  return `${serving.name} ${serving.version} · trafik %${pct} · kova ${serving.bucket}`;
}

/** Denetime yazılacak alanlar (yalnız model kimliği; PHI yok). */
export function servingAuditDetails(serving: ServingRecord | null): Record<string, string | number> {
  if (!serving) return { model: "yok" };
  return { model: `${serving.name}@${serving.version}`, bucket: serving.bucket, task: serving.task };
}

// ── Koşu kayıtları ─────────────────────────────────────────────────────────

export interface ModelRunRow {
  studyUid: string;
  task: string;
  modelName: string;
  modelVersion: string;
  createdAt: Date | string;
  /** Koşunun kurum bağı ("" = alan öncesi/platform koşusu). */
  org?: string;
}

/**
 * Otomatik geri alma yalnız **çağıran kapsamın kendi satırını** değiştirebilir:
 * kurum oturumu platform kaydını (org="") geri alamaz — önce kuruma
 * kopyalanması gerekir. Platform kapsamı (org="") yalnız platform satırlarını
 * değiştirir.
 */
export function rollbackApplyAllowed(entry: Pick<RegistryEntry, "org">, callerOrg: string): boolean {
  return (entry.org ?? "").trim() === (callerOrg ?? "").trim();
}

/** Aynı çalışma/görev/sürüm için 24 saat içinde yinelenen koşu yazılmaz. */
export const RUN_DEDUPE_WINDOW_MS = 24 * 60 * 60 * 1000;
/** Sorgu üst sınırı: pano/geri alma değerlendirmesi belleği şişirmez. */
export const MAX_RUNS = 5000;

export function isDuplicateRun(
  existing: readonly ModelRunRow[],
  candidate: { studyUid: string; task: string; modelVersion: string },
  now: number = Date.now(),
  windowMs: number = RUN_DEDUPE_WINDOW_MS,
): boolean {
  return existing.some((r) =>
    r.studyUid === candidate.studyUid
    && r.task === candidate.task
    && r.modelVersion === candidate.modelVersion
    && now - new Date(r.createdAt).getTime() < windowMs);
}

/** Raporun "onaylandı" durumu — API sözleşmesindeki yazım (`onayli` çalışma durumudur, rapor durumu değildir). */
export const APPROVED_REPORT_STATUS = "onaylandi";

/** Sözlük anahtarı: aynı ad+sürüm tek satırda toplanır. */
export function modelKey(name: string, version: string): string {
  return `${name.trim().toLocaleLowerCase("tr-TR")}|${version.trim()}`;
}

/**
 * Koşuları sürüm başına `n / onaylı` sayısına indirger.
 *
 * `outcomeFor(studyUid)` çalışmanın **rapor** durumunu döner; yalnız
 * `onaylandi` onaylı sayılır. Taslak/eksik rapor ve bilinmeyen çalışma
 * **onaysız** sayılır (`onayli` bir çalışma durumudur, rapor durumu değildir).
 * Bu muhafazakâr seçim eksik veriyi başarı gibi göstermez.
 */
export function aggregateRuns(
  runs: readonly ModelRunRow[],
  outcomeFor: (studyUid: string) => string | null | undefined,
): Record<string, CanaryArm> {
  const out: Record<string, CanaryArm> = {};
  for (const r of runs) {
    const key = modelKey(r.modelName, r.modelVersion);
    const arm = out[key] ?? (out[key] = { n: 0, approved: 0 });
    arm.n += 1;
    if (outcomeFor(r.studyUid) === APPROVED_REPORT_STATUS) arm.approved += 1;
  }
  return out;
}

/** Belirli sürümün sayıları (koşu yoksa `{n:0, approved:0}`). */
export function armOf(stats: Record<string, CanaryArm>, entry: RegistryEntry): CanaryArm {
  const a = stats[modelKey(entry.name, entry.version)];
  return a ? { n: a.n, approved: a.approved, ...(a.ece === undefined ? {} : { ece: a.ece }) } : { n: 0, approved: 0 };
}

/**
 * Aynı görevde **bazal** ve **kanarya** kolunu seçer.
 *
 * Kural: trafik payı en yüksek aktif model bazal, ikinci sıradaki (trafik > 0)
 * aktif model kanaryadır. Eşitlikte ad/sürüm sırası belirleyicidir (deterministik).
 * İki aktif kolu olmayan görevde değerlendirme yapılmaz.
 */
export function canaryPairing(
  entries: readonly RegistryEntry[],
  task: string,
): { baseline: RegistryEntry; canary: RegistryEntry } | null {
  const active = entries
    .filter((e) => e.stage === "aktif" && e.task === task && Number.isFinite(e.trafficPercent) && e.trafficPercent > 0)
    .sort((a, b) => (b.trafficPercent - a.trafficPercent)
      || a.name.localeCompare(b.name, "tr") || a.version.localeCompare(b.version, "tr"));
  if (active.length < 2) return null;
  return { baseline: active[0], canary: active[1] };
}

/** Aynı görevde en az iki aktif kolu olan görevler (otomatik değerlendirme kapsamı). */
export function taskCandidates(entries: readonly RegistryEntry[]): string[] {
  const tasks = new Set(entries.filter((e) => e.stage === "aktif" && e.task).map((e) => e.task));
  return [...tasks].filter((t) => canaryPairing(entries, t) !== null).sort((a, b) => a.localeCompare(b, "tr"));
}

// ── Otomatik geri alma politikası ──────────────────────────────────────────

/**
 * Otomatik geri alma eşikleri.
 *
 * `minPromoteN` bilinçli olarak erişilemez: bu politika **terfi** üretmez,
 * yalnız kötüleşen kanaryayı geri alır. `minCanaryN` 50 → daha küçük örnekte
 * karar verilmez (yanlış geri alma, iyi bir sürümü engeller).
 */
export function autoRollbackPolicy(overrides: CanaryThresholds = {}): Required<CanaryThresholds> {
  return {
    minCanaryN: 50,
    minPromoteN: Number.MAX_SAFE_INTEGER,
    margin: 0.05,
    maxEceIncrease: 0.05,
    ...overrides,
  };
}

/** Yalnız `geri-al` kararı otomatik uygulanır; terfi insan kararıdır. */
export function shouldAutoApply(decision: CanaryDecision): boolean {
  return decision === "geri-al";
}

/** Not alanı 500 karakterle sınırlıdır (`validateEntry`); ekleme kırpılır. */
export const NOTE_LIMIT = 500;

export function rollbackNote(existing: string, dateIso: string, reasons: readonly string[]): string {
  const day = dateIso.slice(0, 10);
  const line = `Otomatik geri alma ${day}: ${reasons.slice(0, 2).join("; ")}`;
  const base = (existing ?? "").trim();
  const combined = base ? `${base} | ${line}` : line;
  return combined.length > NOTE_LIMIT ? combined.slice(combined.length - NOTE_LIMIT) : combined;
}

/**
 * Kanarya kaydı için geri alma yaması.
 *
 * - Aşama `aday`a iner (yeniden aktifleştirme insan kararıdır), trafik 0 olur.
 * - Karar `geri-al` değilse yama **üretilmez** (boş yere kayıt değişmez).
 */
export function rollbackPatch(
  entry: RegistryEntry,
  decision: CanaryDecision,
  reasons: readonly string[],
  dateIso: string,
): { stage: "aday"; trafficPercent: 0; notes: string } | null {
  if (!shouldAutoApply(decision)) return null;
  return { stage: "aday", trafficPercent: 0, notes: rollbackNote(entry.notes, dateIso, reasons) };
}

/** Değerlendirme özeti (pano/yanıt metni). */
export function describeEvaluation(input: {
  task: string;
  baseline: RegistryEntry;
  canary: RegistryEntry;
  base: CanaryArm;
  canaryArm: CanaryArm;
  decision: CanaryDecision;
}): string {
  const rate = (a: CanaryArm) => (a.n > 0 ? `%${(100 * a.approved / a.n).toFixed(1)}` : "—");
  return `${input.task}: bazal ${input.baseline.name}@${input.baseline.version} ${rate(input.base)} (n=${input.base.n}) · `
    + `kanarya ${input.canary.name}@${input.canary.version} ${rate(input.canaryArm)} (n=${input.canaryArm.n}) → ${input.decision}`;
}
