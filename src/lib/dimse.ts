/**
 * DIMSE C-FIND / C-MOVE sözleşmesi — saf karar çekirdeği (DB/network'siz).
 *
 * Kıyaslama satırı `w-pacs` (P1, kismi) hâlâ şunu eksik gösteriyordu:
 * *"dcm4chee/kurumsal PACS uyumluluğu; DIMSE C-FIND/C-MOVE"*. Node içinde DIMSE
 * TCP/PDU yığını yoktur; bu yüzden `cstore.ts` ile aynı **sözleşme + köprü
 * süreci** deseni kullanılır:
 *
 *  - API (`/api/pacs/retrieve`) isteği doğrular, iş kaydını kuyruğa yazar,
 *  - köprü süreci (`npm run dimse:bridge`) gerçeği dcm4che `findscu`/`movescu`
 *    ile konuşur, **durum kodu + alt işlem sayaçları** raporunu geri getirir,
 *  - API raporu sınıflandırır, yeniden deneme politikasını uygular, ilerleme ve
 *    hata özetini gerçek sayaçlar üzerinden üretir.
 *
 * Dürüst kurallar:
 *  - **Yapılandırma hataları yeniden denenmez**: hedef AET bilinmiyor (0xA801),
 *    yetki yok (0x0124), SOP sınıfı desteklenmiyor (0x0122), tanımlayıcı
 *    uyuşmuyor (0xA900).
 *  - **Geçici hatalar yeniden denenebilir**: kaynak tükendi (0xA700), işlem
 *    hatası (0xC000), kısmi alt işlem hatası (0xB000 → yalnız eksikler).
 *  - Sayaçlar tutarsızsa (toplam ≠ tamam+hatalı+uyarı+kalan) iş **başarılı
 *    sayılmaz**; tutarsızlık görünür uyarı olarak döner.
 *  - Sorgu "her şeyi dök" olamaz: en az bir gerçek filtre anahtarı zorunludur.
 *
 * Klinik/üretim sınırı: bu modül DIMSE'yi **konuşmaz**; sözleşmeyi ve kararları
 * uygular. Gerçek PACS uyumluluğu dcm4chee/Orthanc karşısında elle doğrulanmalıdır.
 */

export const DIMSE_OPERATIONS = ["C-FIND", "C-MOVE"] as const;
export type DimseOperation = (typeof DIMSE_OPERATIONS)[number];

/** DIMSE durum kodları (PS3.7 Annex D.3.1 C-FIND, D.3.3 C-MOVE). */
export const DIMSE_STATUS = {
  SUCCESS: 0x0000,
  PENDING: 0xff00,
  PENDING_WARNING: 0xff01,
  CANCEL: 0xfe00,
  SOP_CLASS_UNSUPPORTED: 0x0122,
  NOT_AUTHORIZED: 0x0124,
  OUT_OF_RESOURCES: 0xa700,
  MOVE_DESTINATION_UNKNOWN: 0xa801,
  IDENTIFIER_MISMATCH: 0xa900,
  SUBOPERATIONS_FAILED: 0xb000,
  UNABLE_TO_PROCESS: 0xc000,
} as const;

export type DimseKind = "success" | "pending" | "warning" | "failure" | "cancel";

export type DimseReason =
  | "ok"
  | "more-results"
  | "optional-keys-ignored"
  | "cancelled"
  | "destination-unknown"
  | "unauthorized"
  | "unsupported"
  | "out-of-resources"
  | "identifier-mismatch"
  | "sub-operations-failed"
  | "processing-failure"
  | "unknown";

export interface DimseClassification {
  kind: DimseKind;
  reason: DimseReason;
  /** Kalıcı yapılandırma hatası mı? (yeniden denemek anlamsız) */
  permanent: boolean;
  label: string;
}

const REASON_LABEL: Record<DimseReason, string> = {
  ok: "başarı",
  "more-results": "sonuçlar sürüyor",
  "optional-keys-ignored": "isteğe bağlı anahtar yok sayıldı",
  cancelled: "iptal edildi",
  "destination-unknown": "hedef AET bilinmiyor",
  unauthorized: "yetki yok",
  unsupported: "SOP sınıfı desteklenmiyor",
  "out-of-resources": "kaynak tükendi",
  "identifier-mismatch": "tanımlayıcı uyuşmuyor",
  "sub-operations-failed": "alt işlemler kısmen başarısız",
  "processing-failure": "işlem hatası",
  unknown: "bilinmeyen durum",
};

/**
 * Durum kodunu işleme göre sınıflandırır. C-MOVE'da 0xB000 "alt işlemler
 * tamamlandı ama bazıları başarısız" demektir; C-FIND'da karşılığı yoktur.
 */
export function classifyDimseStatus(op: DimseOperation, code: number): DimseClassification {
  const make = (kind: DimseKind, reason: DimseReason): DimseClassification => ({
    kind,
    reason,
    permanent: reason === "destination-unknown" || reason === "unauthorized" || reason === "unsupported" || reason === "identifier-mismatch",
    label: REASON_LABEL[reason],
  });
  if (code === DIMSE_STATUS.SUCCESS) return make("success", "ok");
  if (code === DIMSE_STATUS.CANCEL) return make("cancel", "cancelled");
  if (code === DIMSE_STATUS.PENDING_WARNING) return make("warning", "optional-keys-ignored");
  if (code === DIMSE_STATUS.PENDING) return make("pending", "more-results");
  if (code === DIMSE_STATUS.MOVE_DESTINATION_UNKNOWN) return make("failure", "destination-unknown");
  if (code === DIMSE_STATUS.NOT_AUTHORIZED) return make("failure", "unauthorized");
  if (code === DIMSE_STATUS.SOP_CLASS_UNSUPPORTED) return make("failure", "unsupported");
  if (code === DIMSE_STATUS.IDENTIFIER_MISMATCH) return make("failure", "identifier-mismatch");
  if (code === DIMSE_STATUS.OUT_OF_RESOURCES) return make("failure", "out-of-resources");
  if (code === DIMSE_STATUS.UNABLE_TO_PROCESS) return make("failure", "processing-failure");
  if (op === "C-MOVE" && code === DIMSE_STATUS.SUBOPERATIONS_FAILED) return make("failure", "sub-operations-failed");
  return make("failure", "unknown");
}

/** Sınıflandırmadan yeniden deneme kararı (kalıcı hatalar asla). */
export function isRetryableDimse(c: DimseClassification): boolean {
  if (c.permanent || c.kind === "success" || c.kind === "cancel") return false;
  return c.kind === "pending" || c.kind === "warning" || c.reason === "out-of-resources" || c.reason === "processing-failure" || c.reason === "sub-operations-failed" || c.reason === "unknown";
}

// ───────────── C-FIND sorgusu ─────────────

export const C_FIND_LEVELS = ["PATIENT", "STUDY", "SERIES", "IMAGE"] as const;
export type CFindLevel = (typeof C_FIND_LEVELS)[number];

export interface CFindQuery {
  level: CFindLevel;
  patientId?: string;
  accession?: string;
  studyUid?: string;
  seriesUid?: string;
  /** Virgülle ayrılmış modalite listesi (en çok 5). */
  modality?: string;
  /** YYYYMMDD (dahil). */
  dateFrom?: string;
  dateTo?: string;
  aeTitle?: string;
  /** Döndürülecek en fazla sonuç. */
  limit?: number;
}

export const MAX_CFIND_RESULTS = 500;
export const MAX_CMOVE_TARGETS = 200;

const isUid = (s: string) => /^[0-9]+(\.[0-9]+)*$/.test(s) && s.length <= 64;
const isDate = (s: string) => {
  if (!/^\d{8}$/.test(s)) return false;
  const y = Number(s.slice(0, 4));
  const m = Number(s.slice(4, 6));
  const d = Number(s.slice(6, 8));
  if (y < 1900 || y > 2100 || m < 1 || m > 12 || d < 1) return false;
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
};

/** AET: 1–16 karakter, büyük harf/rakam/boşluk/alt çizgi/tire. */
export function isValidAet(s: string): boolean {
  return /^[A-Z0-9][A-Z0-9 _-]{0,15}$/.test(s);
}

/**
 * Sorgu anahtarlarını üretir. "Boş sorgu" reddedilir: en az bir gerçek filtre
 * (hasta kimliği, erişim numarası, UID ya da tarih aralığı) zorunludur —
 * arşivin tamamını dökmek gizlilik ve performans açısından kabul edilmez.
 */
export function buildCFindQuery(q: CFindQuery): { ok: true; keys: Record<string, string>; text: string } | { ok: false; error: string } {
  const level = q.level;
  if (!C_FIND_LEVELS.includes(level)) return { ok: false, error: `Geçersiz sorgu düzeyi: ${String(level)}` };
  const keys: Record<string, string> = { QueryRetrieveLevel: level };

  const uidFields: [keyof CFindQuery, string][] = [["studyUid", "StudyInstanceUID"], ["seriesUid", "SeriesInstanceUID"]];
  for (const [field, tag] of uidFields) {
    const v = typeof q[field] === "string" ? (q[field] as string).trim() : "";
    if (!v) continue;
    if (!isUid(v)) return { ok: false, error: `${tag} geçersiz (nokta ayrımlı rakam olmalı): "${v}"` };
    keys[tag] = v;
  }
  if (level === "SERIES" && !keys.StudyInstanceUID) return { ok: false, error: "SERIES düzeyi StudyInstanceUID ister." };
  if (level === "IMAGE" && (!keys.StudyInstanceUID || !keys.SeriesInstanceUID)) {
    return { ok: false, error: "IMAGE düzeyi StudyInstanceUID + SeriesInstanceUID ister." };
  }

  const patientId = (q.patientId ?? "").trim();
  if (patientId) {
    if (patientId.length > 64) return { ok: false, error: "PatientID çok uzun (en çok 64)." };
    if (!/^[A-Za-z0-9_.*? -]+$/.test(patientId)) return { ok: false, error: "PatientID izin verilmeyen karakter içeriyor." };
    if (!/[A-Za-z0-9_]/.test(patientId.replace(/[?*]/g, ""))) return { ok: false, error: "PatientID yalnızca joker olamaz." };
    keys.PatientID = patientId;
  }

  const accession = (q.accession ?? "").trim();
  if (accession) {
    if (accession.length > 32) return { ok: false, error: "AccessionNumber çok uzun (en çok 32)." };
    if (!/^[A-Za-z0-9_.*? -]+$/.test(accession)) return { ok: false, error: "AccessionNumber izin verilmeyen karakter içeriyor." };
    keys.AccessionNumber = accession;
  }

  const modalityRaw = (q.modality ?? "").trim();
  if (modalityRaw) {
    const mods = modalityRaw.split(",").map((m) => m.trim().toUpperCase()).filter(Boolean);
    if (mods.length > 5) return { ok: false, error: "En çok 5 modalite sorgulanabilir." };
    if (mods.some((m) => !/^[A-Z0-9]{1,16}$/.test(m))) return { ok: false, error: `Geçersiz modalite: ${mods.find((m) => !/^[A-Z0-9]{1,16}$/.test(m))}` };
    keys.Modality = mods.join("\\");
  }

  const from = (q.dateFrom ?? "").trim();
  const to = (q.dateTo ?? "").trim();
  if (from || to) {
    if (!from || !to) return { ok: false, error: "Tarih aralığı için başlangıç ve bitiş birlikte verilmeli." };
    if (!isDate(from) || !isDate(to)) return { ok: false, error: "Tarih biçimi YYYYMMDD ve geçerli olmalı." };
    if (from > to) return { ok: false, error: "Başlangıç tarihi bitişten sonra olamaz." };
    const spanDays = (Date.UTC(+to.slice(0, 4), +to.slice(4, 6) - 1, +to.slice(6, 8)) - Date.UTC(+from.slice(0, 4), +from.slice(4, 6) - 1, +from.slice(6, 8))) / 86_400_000;
    if (spanDays > 366) return { ok: false, error: "Tarih aralığı en çok 366 gün olabilir." };
    keys.StudyDate = `${from}-${to}`;
  }

  const aet = (q.aeTitle ?? "").trim();
  if (aet) {
    if (!isValidAet(aet)) return { ok: false, error: "AE başlığı 1–16 karakter (A-Z, 0-9, boşluk, _ , -)." };
    keys.ScheduledStationAETitle = aet;
  }

  if (level === "PATIENT" && !keys.PatientID) {
    return { ok: false, error: "PATIENT düzeyi PatientID ister (arşiv taraması yapılmaz)." };
  }
  const filters = ["PatientID", "AccessionNumber", "StudyInstanceUID", "SeriesInstanceUID", "StudyDate"].filter((k) => keys[k]);
  if (!filters.length) {
    return { ok: false, error: "Boş sorgu reddedildi: hasta kimliği, erişim numarası, UID ya da tarih aralığından en az biri gerekir." };
  }

  const limit = q.limit === undefined ? 100 : Math.floor(q.limit);
  if (!Number.isFinite(limit) || limit < 1 || limit > MAX_CFIND_RESULTS) {
    return { ok: false, error: `limit 1–${MAX_CFIND_RESULTS} arasında olmalı.` };
  }
  keys.limit = String(limit);
  const text = `C-FIND ${level} — ${filters.map((f) => `${f}=${keys[f]}`).join(" ")} (limit ${limit})`;
  return { ok: true, keys, text };
}

// ───────────── C-FIND yanıtı ─────────────

export interface CFindStudy {
  studyUid: string;
  patientId: string;
  accession: string;
  studyDate: string;
  modalities: string[];
  description: string;
  seriesCount: number | null;
  instances: number | null;
}

const asText = (v: unknown): string => {
  if (typeof v === "string") return v.trim();
  if (typeof v === "number") return String(v);
  if (Array.isArray(v)) return v.length ? asText(v[0]) : "";
  if (v && typeof v === "object" && "Value" in (v as Record<string, unknown>)) return asText((v as Record<string, unknown>).Value);
  return "";
};
const asList = (v: unknown): string[] => {
  if (!v) return [];
  if (v && typeof v === "object" && !Array.isArray(v) && "Value" in (v as Record<string, unknown>)) {
    return asList((v as Record<string, unknown>).Value);
  }
  if (Array.isArray(v)) return v.map(asText).filter(Boolean);
  const t = asText(v);
  return t ? t.split("\\").map((x) => x.trim()).filter(Boolean) : [];
};
const asInt = (v: unknown): number | null => {
  const t = asText(v);
  if (!t) return null;
  const n = Number(t);
  return Number.isInteger(n) && n >= 0 ? n : null;
};

/**
 * Köprü sürecinin C-FIND çıktısını normalleştirir. İki biçim kabul edilir:
 * DICOM JSON (`{"0020000D":{"Value":["…"]}}`) ve sade anahtar
 * (`{studyUid, patientId, …}`). Geçersiz ögeler atılmaz — `invalid` listesinde
 * görünür (sessizce yutulmaz); aynı StudyInstanceUID bir kez sayılır.
 */
export function parseCFindReport(raw: unknown): { studies: CFindStudy[]; invalid: string[]; duplicates: number } {
  const rows = Array.isArray(raw)
    ? raw
    : raw && typeof raw === "object" && Array.isArray((raw as { results?: unknown }).results)
      ? ((raw as { results: unknown[] }).results)
      : null;
  if (!rows) return { studies: [], invalid: ["rapor: results dizisi yok"], duplicates: 0 };

  const out: CFindStudy[] = [];
  const invalid: string[] = [];
  const seen = new Set<string>();
  let duplicates = 0;
  rows.forEach((row, i) => {
    if (!row || typeof row !== "object") { invalid.push(`#${i + 1}: nesne değil`); return; }
    const r = row as Record<string, unknown>;
    const pick = (...keys: string[]) => {
      for (const k of keys) if (k in r) return r[k];
      return undefined;
    };
    const studyUid = asText(pick("studyUid", "0020000D", "StudyInstanceUID"));
    if (!studyUid) { invalid.push(`#${i + 1}: StudyInstanceUID yok`); return; }
    if (!isUid(studyUid)) { invalid.push(`#${i + 1}: StudyInstanceUID geçersiz (${studyUid.slice(0, 40)})`); return; }
    if (seen.has(studyUid)) { duplicates++; return; }
    seen.add(studyUid);
    const modalities = asList(pick("modalities", "modality", "00080061", "ModalitiesInStudy"));
    if (modalities.length > 10) invalid.push(`#${i + 1}: modalite listesi kırpıldı`);
    out.push({
      studyUid,
      patientId: asText(pick("patientId", "00100020", "PatientID")),
      accession: asText(pick("accession", "00080050", "AccessionNumber")),
      studyDate: asText(pick("studyDate", "00080020", "StudyDate")),
      modalities: modalities.slice(0, 10),
      description: asText(pick("description", "00081030", "StudyDescription")).slice(0, 120),
      seriesCount: asInt(pick("seriesCount", "00201206", "NumberOfStudyRelatedSeries")),
      instances: asInt(pick("instances", "00201208", "NumberOfStudyRelatedInstances")),
    });
  });
  return { studies: out.slice(0, MAX_CFIND_RESULTS), invalid, duplicates };
}

// ───────────── C-MOVE planı ve raporu ─────────────

export interface CMovePlan {
  destinationAet: string;
  /** Hedef AET'ye taşınacak tekil çalışma UID'leri. */
  studyUids: string[];
  skipped: string[];
  /** Köprü sürecine verilecek komut metni (dcm4che `movescu`). */
  command: string;
}

/**
 * C-MOVE planı: hedef AET + tekil çalışma listesi. Aynı çalışma iki kez
 * taşınmaz; geçersiz UID atlanır ve `skipped` içinde bildirilir.
 */
export function planCMove(studies: readonly { studyUid: string }[], destinationAet: string, opts: { limit?: number; movescuPath?: string } = {}): { ok: true; plan: CMovePlan } | { ok: false; error: string } {
  const aet = (destinationAet ?? "").trim();
  if (!aet) return { ok: false, error: "Hedef AET gerekli." };
  if (!isValidAet(aet)) return { ok: false, error: "Hedef AET 1–16 karakter (A-Z, 0-9, boşluk, _ , -)." };
  const limit = opts.limit ?? MAX_CMOVE_TARGETS;
  if (!Number.isFinite(limit) || limit < 1 || limit > MAX_CMOVE_TARGETS) return { ok: false, error: `Hedef sayısı 1–${MAX_CMOVE_TARGETS} olmalı.` };
  const seen = new Set<string>();
  const studyUids: string[] = [];
  const skipped: string[] = [];
  for (const s of studies) {
    const uid = (s?.studyUid ?? "").trim();
    if (!isUid(uid)) { skipped.push(uid || "(boş)"); continue; }
    if (seen.has(uid)) { skipped.push(uid); continue; }
    seen.add(uid);
    if (studyUids.length >= limit) { skipped.push(uid); continue; }
    studyUids.push(uid);
  }
  if (!studyUids.length) return { ok: false, error: "Taşınacak geçerli çalışma yok." };
  const movescu = opts.movescuPath ?? "movescu";
  const command = `${movescu} -c ${aet} --dest ${aet} -m StudyInstanceUID=${studyUids[0]}${studyUids.length > 1 ? ` (+${studyUids.length - 1} çalışma; köprü her UID için tekrarlar)` : ""}`;
  return { ok: true, plan: { destinationAet: aet, studyUids, skipped, command } };
}

export interface CMoveReportInput {
  /** C-MOVE son yanıt durum kodu (0x0000 başarı). */
  status?: number;
  /** Alt işlem sayaçları (dcm4che `movescu` özetinden). */
  completed?: number;
  failed?: number;
  warning?: number;
  remaining?: number;
  /** Başarısız çalışmalar (varsa). */
  failures?: { studyUid?: string; message?: string }[];
  message?: string;
}

export interface CMoveCounters {
  completed: number;
  failed: number;
  warning: number;
  remaining: number;
}

export interface CMoveEvaluation {
  counters: CMoveCounters;
  statusCode: number;
  classification: DimseClassification;
  /** Toplam = tamam + hatalı + uyarı + kalan tutuyor mu? */
  consistent: boolean;
  issues: string[];
}

/**
 * Alt işlem sayaçlarını değerlendirir. Tutarsız sayaç (toplam bilinmiyorsa
 * yalnız `requiredTotal` verilirse karşılaştırılır) başarı sayılmaz.
 */
export function evaluateCMoveReport(report: CMoveReportInput, requiredTotal?: number): CMoveEvaluation {
  const issues: string[] = [];
  const num = (v: unknown, name: string): number => {
    if (v === undefined) return 0;
    const n = Number(v);
    if (!Number.isInteger(n) || n < 0) { issues.push(`${name} negatif/ondalık olamaz: ${String(v)}`); return 0; }
    if (n > 1_000_000) { issues.push(`${name} mantıksız büyük: ${n}`); return 0; }
    return n;
  };
  const counters: CMoveCounters = {
    completed: num(report.completed, "completed"),
    failed: num(report.failed, "failed"),
    warning: num(report.warning, "warning"),
    remaining: num(report.remaining, "remaining"),
  };
  const statusCode = Number.isInteger(report.status) ? Number(report.status) : DIMSE_STATUS.SUCCESS;
  const classification = classifyDimseStatus("C-MOVE", statusCode);
  const sum = counters.completed + counters.failed + counters.warning + counters.remaining;
  let consistent = true;
  if (requiredTotal !== undefined) {
    if (requiredTotal < 0 || !Number.isInteger(requiredTotal)) issues.push("toplam geçersiz");
    else if (sum !== requiredTotal) {
      consistent = false;
      issues.push(`sayaçlar toplamla uyuşmuyor: ${sum} ≠ ${requiredTotal}`);
    }
  }
  if (counters.completed + counters.failed + counters.warning === 0 && counters.remaining === 0 && classification.kind === "failure" && !issues.length) {
    issues.push(`durum ${statusCode}: ${classification.label}`);
  }
  if (Array.isArray(report.failures) && report.failures.length > counters.failed + counters.warning + 1) {
    issues.push(`başarısız çalışma listesi sayaçtan büyük (${report.failures.length})`);
  }
  return { counters, statusCode, classification, consistent, issues };
}

// ───────────── İş (job) durumu ─────────────

export type RetrievalStatus = "queued" | "running" | "retrieved" | "partial" | "failed" | "cancelled";

export interface RetrievalJob {
  batchId: string;
  destinationAet: string;
  queryText: string;
  studyUids: string[];
  total: number;
  counters: CMoveCounters;
  status: RetrievalStatus;
  statusCode: number;
  attempts: number;
  lastError: string;
  createdAt: Date;
  lastAttemptAt: Date | null;
}

export interface RetrievalEvaluation {
  job: RetrievalJob;
  issues: string[];
  /** Gerçek sayaçlardan ilerleme yüzdesi. */
  percent: number;
}

/** Sayaç + durum kodundan iş durumunu türetir (tahmin yok). */
export function retrievalStatusFrom(counters: CMoveCounters, classification: DimseClassification, consistent: boolean): RetrievalStatus {
  if (classification.kind === "cancel") return "cancelled";
  if (!consistent) return "running";
  const settled = counters.completed + counters.failed + counters.warning;
  if (counters.remaining > 0 || classification.kind === "pending") return "running";
  if (settled === 0) return classification.kind === "failure" ? "failed" : "running";
  if (counters.failed > 0 && counters.completed === 0 && counters.warning === 0) return "failed";
  // Uyarılı alt işlemler "tamamlandı (uyarı)" demektir; tek başına başarıyı
  // engellemez. Gerçek başarısızlık (`failed > 0`) kısmi sayılır.
  if (counters.failed > 0) return counters.completed + counters.warning > 0 ? "partial" : "failed";
  return "retrieved";
}

/** Köprü raporunu işe uygular; sayaç tutarsızlığı başarı üretmez. */
export function applyCMoveReport(job: RetrievalJob, report: CMoveReportInput, now = new Date()): RetrievalEvaluation {
  const evaluation = evaluateCMoveReport(report, job.total);
  const counters = { ...job.counters, ...evaluation.counters };
  const status = retrievalStatusFrom(counters, evaluation.classification, evaluation.consistent);
  const issues = [...evaluation.issues];
  const failures = Array.isArray(report.failures) ? report.failures.filter((f) => f && (f.studyUid || f.message)) : [];
  if (failures.length && failures.length <= 50) {
    for (const f of failures) issues.push(`${f.studyUid ?? "?"}: ${String(f.message ?? "hata").slice(0, 160)}`);
  }
  const settled = counters.completed + counters.failed + counters.warning;
  const percent = job.total > 0 ? Math.min(100, Math.round((settled / job.total) * 100)) : 0;
  return {
    job: {
      ...job,
      counters,
      status,
      statusCode: evaluation.statusCode,
      attempts: job.attempts + 1,
      lastAttemptAt: now,
      lastError: status === "retrieved" ? "" : issues.join(" · ").slice(0, 500) || (evaluation.classification.kind === "failure" ? evaluation.classification.label : ""),
    },
    issues,
    percent,
  };
}

/** İşin yeniden denenip denenmeyeceği. */
export function shouldRetryRetrieval(job: RetrievalJob, maxAttempts = 5): boolean {
  if (job.attempts >= maxAttempts) return false;
  if (job.status !== "failed" && job.status !== "partial") return false;
  return isRetryableDimse(classifyDimseStatus("C-MOVE", job.statusCode));
}

export interface RetrievalProgress {
  total: number;
  completed: number;
  failed: number;
  warning: number;
  remaining: number;
  percent: number;
}

export function retrievalProgress(job: RetrievalJob): RetrievalProgress {
  const settled = job.counters.completed + job.counters.failed + job.counters.warning;
  return {
    ...job.counters,
    total: job.total,
    percent: job.total > 0 ? Math.min(100, Math.round((settled / job.total) * 100)) : 0,
  };
}

/** Kullanıcıya gösterilecek kısa özet (sayaçlar + sınır notu). */
export function dimseText(job: RetrievalJob): string {
  const p = retrievalProgress(job);
  const statusLabel: Record<RetrievalStatus, string> = {
    queued: "kuyrukta",
    running: "sürüyor",
    retrieved: "tamamlandı",
    partial: "kısmi",
    failed: "başarısız",
    cancelled: "iptal",
  };
  const cls = classifyDimseStatus("C-MOVE", job.statusCode);
  return (
    `C-MOVE → ${job.destinationAet}: ${statusLabel[job.status]} (${p.completed}/${job.total} tamam, ${p.failed} hata, ${p.warning} uyarı, ${p.remaining} kalan; %${p.percent}). ` +
    `Son durum kodu 0x${job.statusCode.toString(16).toUpperCase().padStart(4, "0")} — ${cls.label}. ` +
    "Taşıma DIMSE köprüsünde (dcm4che movescu) yapılır; DICOMweb yedek yolu değildir. Kurum PACS uyumluluğu ayrıca doğrulanmalıdır."
  );
}

// ───────────── API isteği ─────────────

export interface RetrievalRequest {
  destinationAet: string;
  query: { level: CFindLevel } & Omit<CFindQuery, "level">;
  studies: { studyUid: string }[];
  batchId?: string;
}

/** API gövdesini doğrular: hedef AET + sorgu anahtarları + tekil çalışmalar. */
export function validateRetrievalRequest(body: unknown): { ok: true; request: RetrievalRequest; plan: CMovePlan; queryText: string } | { ok: false; error: string } {
  const b = body as Partial<RetrievalRequest> | null;
  if (!b || typeof b !== "object") return { ok: false, error: "İstek JSON nesnesi değil" };
  if (!b.destinationAet || typeof b.destinationAet !== "string") return { ok: false, error: "destinationAet gerekli" };
  if (!b.query || typeof b.query !== "object") return { ok: false, error: "query gerekli (C-FIND anahtarları)" };
  const q = buildCFindQuery(b.query as CFindQuery);
  if (!q.ok) return { ok: false, error: q.error };
  if (!Array.isArray(b.studies) || b.studies.length === 0) return { ok: false, error: "studies boş olamaz" };
  for (const s of b.studies) {
    if (!s || typeof s !== "object" || typeof s.studyUid !== "string") return { ok: false, error: "studies[].studyUid gerekli" };
  }
  const plan = planCMove(b.studies, b.destinationAet);
  if (!plan.ok) return { ok: false, error: plan.error };
  if (b.batchId !== undefined && (typeof b.batchId !== "string" || !/^[A-Za-z0-9._-]{1,64}$/.test(b.batchId))) {
    return { ok: false, error: "batchId 1–64 karakter (harf, rakam, . _ -) olmalı." };
  }
  return {
    ok: true,
    request: {
      destinationAet: plan.plan.destinationAet,
      query: b.query as RetrievalRequest["query"],
      studies: b.studies,
      batchId: b.batchId,
    },
    plan: plan.plan,
    queryText: q.text,
  };
}
