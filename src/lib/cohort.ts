/**
 * Kohort tanımı ve de-identified manifest (h-cohort) — **saf** çekirdek.
 *
 * Kohort, çalışma listesi üzerinde **kaydedilmiş bir süzgeçtir**; hasta seçimi
 * elle yapılmaz. Sunucu, kullanıcının kurum kapsamındaki çalışmalara uygular.
 *
 * Gizlilik sınırı: dışa aktarılan manifestte **hasta adı/numarası yoktur**;
 * yalnız çalışma UID'si (PACS'te yeniden kimliklendirilebilir, bu yüzden dışa
 * aktarım yetki + denetim altındadır), modalite, bölge, tarih, kesit sayısı,
 * durum ve triyaj skoru bulunur. Serbest metin (açıklama, kurum) alınmaz.
 *
 * "Büyük veri" iddiası sınırlıdır: yanıt **akışlı** yazılır ama sorgu en çok
 * `COHORT_MAX_ROWS` satır taşır; sınır aşılırsa `truncated` bayrağı döner ve
 * dışa aktarımda `x-cohort-truncated: 1` başlığı yazılır (sessiz kırpma yok).
 */

export const COHORT_NAME_MAX = 80;
export const COHORT_MAX_ROWS = 5000;
export const COHORT_BODY_PART_MAX = 40;
export const COHORT_WORK_STATUSES = ["bekliyor", "okunuyor", "taslak", "onayli"] as const;
export const COHORT_REPORT_STATUSES = ["", "taslak", "onaylandi", "yok"] as const;
export const COHORT_MODALITIES = ["CT", "MR", "CR", "DX", "US", "MG", "NM", "PT", "RF", "XA", "OT"] as const;

export type CohortWorkStatus = (typeof COHORT_WORK_STATUSES)[number];
export type CohortReportStatus = (typeof COHORT_REPORT_STATUSES)[number];
export type CohortModality = (typeof COHORT_MODALITIES)[number];

export interface CohortDefinition {
  modalities: CohortModality[];
  /** Gövde bölgesinde geçen metin (büyük/küçük harf duyarsız, ≤40). */
  bodyPart: string;
  /** YYYY-MM-DD (boş = sınır yok). */
  from: string;
  to: string;
  workStatus: "" | CohortWorkStatus;
  /** Triyaj skoru alt sınırı, 0–1. */
  triageMin: number;
  reportStatus: CohortReportStatus;
  /** Kesit sayısı alt sınırı. */
  minSlices: number;
}

export interface CohortManifestRow {
  studyUid: string;
  modality: string;
  bodyPart: string;
  studyDate: string;
  sliceCount: number;
  workStatus: string;
  triageScore: number;
  reportStatus: string;
}

export const EMPTY_COHORT: CohortDefinition = {
  modalities: [], bodyPart: "", from: "", to: "", workStatus: "", triageMin: 0, reportStatus: "", minSlices: 0,
};

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const CONTROL_RE = /[\u0000-\u001f\u007f]/g;

function validDate(s: string): boolean {
  if (!DATE_RE.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

const cleanText = (v: unknown, max: number): string =>
  typeof v === "string" ? v.replace(CONTROL_RE, " ").trim().slice(0, max) : "";

export function normalizeCohortName(raw: unknown): { ok: true; name: string } | { ok: false; error: string } {
  const name = cleanText(raw, COHORT_NAME_MAX + 1);
  if (!name) return { ok: false, error: "Kohort adı boş olamaz" };
  if ([...name].length > COHORT_NAME_MAX) return { ok: false, error: `Kohort adı en fazla ${COHORT_NAME_MAX} karakter` };
  return { ok: true, name };
}

/**
 * Bilinmeyen alanlar yok sayılır; geçersiz değer **sessizce düzeltilmez**,
 * açık hata döner (kohort kimin neyi süzdüğünü yanlış göstermesin).
 */
export function normalizeCohortDefinition(raw: unknown): { ok: true; definition: CohortDefinition } | { ok: false; error: string } {
  if (!raw || typeof raw !== "object") return { ok: false, error: "Kohort tanımı nesne olmalı" };
  const o = raw as Record<string, unknown>;
  const definition: CohortDefinition = { ...EMPTY_COHORT, modalities: [] };

  if (o.modalities !== undefined) {
    if (!Array.isArray(o.modalities)) return { ok: false, error: "Modaliteler dizi olmalı" };
    const mods: CohortModality[] = [];
    for (const m of o.modalities) {
      if (typeof m !== "string") return { ok: false, error: "Modalite metin olmalı" };
      const up = m.trim().toUpperCase();
      if (!(COHORT_MODALITIES as readonly string[]).includes(up)) return { ok: false, error: `Bilinmeyen modalite: ${up.slice(0, 8)}` };
      if (!mods.includes(up as CohortModality)) mods.push(up as CohortModality);
    }
    definition.modalities = mods;
  }
  if (o.bodyPart !== undefined) {
    if (typeof o.bodyPart !== "string") return { ok: false, error: "Bölge metin olmalı" };
    const bp = cleanText(o.bodyPart, COHORT_BODY_PART_MAX + 1);
    if ([...bp].length > COHORT_BODY_PART_MAX) return { ok: false, error: `Bölge en fazla ${COHORT_BODY_PART_MAX} karakter` };
    definition.bodyPart = bp;
  }
  for (const k of ["from", "to"] as const) {
    if (o[k] === undefined) continue;
    if (typeof o[k] !== "string") return { ok: false, error: `${k === "from" ? "Başlangıç" : "Bitiş"} tarihi metin olmalı` };
    const v = o[k].trim();
    if (v && !validDate(v)) return { ok: false, error: "Tarih YYYY-MM-DD biçiminde ve geçerli olmalı" };
    definition[k] = v;
  }
  if (definition.from && definition.to && definition.from > definition.to) {
    return { ok: false, error: "Başlangıç tarihi bitişten sonra olamaz" };
  }
  if (o.workStatus !== undefined) {
    if (typeof o.workStatus !== "string") return { ok: false, error: "Durum metin olmalı" };
    const w = o.workStatus.trim();
    if (w && !(COHORT_WORK_STATUSES as readonly string[]).includes(w)) return { ok: false, error: `Bilinmeyen durum: ${w.slice(0, 16)}` };
    definition.workStatus = w as CohortDefinition["workStatus"];
  }
  if (o.triageMin !== undefined) {
    const t = typeof o.triageMin === "string" ? Number(o.triageMin) : o.triageMin;
    if (typeof t !== "number" || !Number.isFinite(t) || t < 0 || t > 1) return { ok: false, error: "Triyaj alt sınırı 0–1 arasında olmalı" };
    definition.triageMin = Math.round(t * 100) / 100;
  }
  if (o.reportStatus !== undefined) {
    if (typeof o.reportStatus !== "string") return { ok: false, error: "Rapor durumu metin olmalı" };
    const r = o.reportStatus.trim();
    if (!(COHORT_REPORT_STATUSES as readonly string[]).includes(r)) return { ok: false, error: `Bilinmeyen rapor durumu: ${r.slice(0, 16)}` };
    definition.reportStatus = r as CohortReportStatus;
  }
  if (o.minSlices !== undefined) {
    const n = typeof o.minSlices === "string" ? Number(o.minSlices) : o.minSlices;
    if (typeof n !== "number" || !Number.isInteger(n) || n < 0 || n > 100_000) return { ok: false, error: "Kesit alt sınırı 0–100000 tam sayı olmalı" };
    definition.minSlices = n;
  }
  return { ok: true, definition };
}

/** Kullanıcıya gösterilecek kısa özet. Boş tanım "tüm çalışmalar" demektir. */
export function cohortSummary(def: CohortDefinition): string {
  const parts: string[] = [];
  if (def.modalities.length) parts.push(def.modalities.join("/"));
  if (def.bodyPart) parts.push(`bölge: ${def.bodyPart}`);
  if (def.from || def.to) parts.push(`${def.from || "…"} → ${def.to || "…"}`);
  if (def.workStatus) parts.push(`durum: ${def.workStatus}`);
  if (def.triageMin > 0) parts.push(`triyaj ≥ ${def.triageMin.toFixed(2)}`);
  if (def.reportStatus) parts.push(`rapor: ${def.reportStatus === "yok" ? "yok" : def.reportStatus}`);
  if (def.minSlices > 0) parts.push(`kesit ≥ ${def.minSlices}`);
  return parts.length ? parts.join(" · ") : "tüm çalışmalar";
}

/**
 * CSV hücresi: tırnak/CRLF kaçışı + **formül enjeksiyonu** savunması.
 * `= + - @` (ve sekme/CR) ile başlayan değer Excel'de formül olarak çalışabilir;
 * başına tek tırnak konur. Bu, DICOM'dan gelen serbest metin (bölge) için gereklidir.
 */
export function csvCell(v: unknown): string {
  const s = v === null || v === undefined ? "" : String(v);
  const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
  return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

export const MANIFEST_HEADER = [
  "study_uid", "modality", "body_part", "study_date", "slice_count", "work_status", "triage_score", "report_status",
] as const;

export function manifestCsvRow(r: CohortManifestRow): string {
  return [
    csvCell(r.studyUid), csvCell(r.modality), csvCell(r.bodyPart), csvCell(r.studyDate),
    csvCell(r.sliceCount), csvCell(r.workStatus), csvCell(r.triageScore), csvCell(r.reportStatus),
  ].join(",");
}

export function manifestCsv(rows: readonly CohortManifestRow[]): string {
  return [MANIFEST_HEADER.join(","), ...rows.map(manifestCsvRow)].join("\r\n") + "\r\n";
}

/** Manifest satırına dönüşüm — hasta adı/numarası ve serbest açıklama **alınmaz**. */
export function toManifestRow(r: {
  studyUid: string; modality: string; bodyPart: string; studyDate: string; sliceCount: number;
  workStatus: string; triageScore: number; reportStatus: string;
}): CohortManifestRow {
  return {
    studyUid: r.studyUid, modality: r.modality, bodyPart: r.bodyPart, studyDate: r.studyDate,
    sliceCount: r.sliceCount, workStatus: r.workStatus,
    triageScore: Math.round((Number.isFinite(r.triageScore) ? r.triageScore : 0) * 100) / 100,
    reportStatus: r.reportStatus,
  };
}
