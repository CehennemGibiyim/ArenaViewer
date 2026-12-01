/**
 * Ekran ölçümleri → sunucu ölçüm geçmişi köprüsü (c-measure-history).
 *
 * Nodül takibi dışındaki ROI/uzunluk ölçümleri de aynı `measurement_history`
 * tablosuna yazılabilsin diye anotasyonları `MeasurementRecord`'a çevirir.
 *
 * İlkeler:
 *  - **Uydurma yok:** yalnız gerçekten uzunluk ekseni olan türler yazılır
 *    (uzunluk, elipsoid, dikdörtgen). Açı/Cobb/ok/MSK noktası ve yalnız alan
 *    veren çokgen/elips yazılmaz.
 *  - **Ölçek zorunlu:** piksel→mm (`pxMm`) geçerli değilse 1 kabul edilir ve bu
 *    durum çağıran tarafından kullanıcıya söylenir (sessiz varsayım yok).
 *  - **Etiket kararlılığı:** aynı hasta+tarih+etiket tekil olduğu için aynı
 *    istekteki çakışan etiketler `(2)`, `(3)` ile ayrılır; trend eşleşmesi
 *    kullanıcının verdiği etikete bağlıdır.
 *  - **Sınırlar API ile aynı:** 0 < mm ≤ 500; aksi kayıt atlanır.
 */
import { dist, ellipsoidD3, KIND_LABEL } from "./geometry";
import type { Annotation } from "./types";
import type { MeasurementRecord } from "./measureHistory";

/** Uzunluk ekseni taşıyan, geçmişe yazılabilen anotasyon türleri. */
export const HISTORY_MEASURABLE_KINDS = ["length", "ellipsoid", "rect"] as const;
export type HistoryMeasurableKind = (typeof HISTORY_MEASURABLE_KINDS)[number];

export const MAX_HISTORY_MM = 500;
export const MAX_LABEL_LENGTH = 128;

export interface HistoryCandidate {
  /** Anotasyon kimliği (etiket eşlemesi bu anahtarla yapılır). */
  id: string;
  kind: HistoryMeasurableKind;
  slice: number;
  /** Ölçülen uzun eksen (mm, 0,1 hassasiyet). */
  longMm: number;
  /** ROI istatistikleri varsa ortalama HU. */
  hu: number | null;
  /** Kullanıcı metni yoksa tür + kesit numarasından üretilen etiket. */
  defaultLabel: string;
}

export function isMeasurableKind(kind: string): kind is HistoryMeasurableKind {
  return (HISTORY_MEASURABLE_KINDS as readonly string[]).includes(kind);
}

const round1 = (n: number) => Math.round(n * 10) / 10;

/** Ölçek: sonlu ve pozitif değilse 1 (API/uygulama ile aynı geri düşüş). */
export function scaleOrDefault(pxMm: number): { pxMm: number; assumed: boolean } {
  return Number.isFinite(pxMm) && pxMm > 0 ? { pxMm, assumed: false } : { pxMm: 1, assumed: true };
}

/**
 * Tek anotasyonun uzun eksenini (mm) hesaplar; yazılamıyorsa `null`.
 * Elipsoidde üç eksenin en büyüğü, dikdörtgende uzun kenar kullanılır.
 */
export function annotationLongMm(a: Annotation, pxMm: number): number | null {
  const p = a.points;
  const mm = (v: number) => round1(v * pxMm);
  if (!Number.isFinite(pxMm) || pxMm <= 0) return null;
  switch (a.kind) {
    case "length":
      return p.length >= 2 ? mm(dist(p[0], p[1])) : null;
    case "ellipsoid": {
      if (p.length < 2) return null;
      const d1 = mm(Math.abs(p[1].x - p[0].x));
      const d2 = mm(Math.abs(p[1].y - p[0].y));
      return Math.max(d1, d2, round1(ellipsoidD3(a, d1, d2)));
    }
    case "rect": {
      if (p.length < 2) return null;
      return Math.max(mm(Math.abs(p[1].x - p[0].x)), mm(Math.abs(p[1].y - p[0].y)));
    }
    default:
      return null;
  }
}

/**
 * Anotasyon listesinden geçmişe yazılabilir adayları üretir.
 * Geçersiz ölçüler (0, NaN, > 500 mm) **sessizce atlanır**; kaç adayın
 * atlandığını göstermek için `skipped` sayılır.
 */
export function historyCandidates(
  list: readonly Annotation[],
  pxMm: number,
): { candidates: HistoryCandidate[]; skipped: number } {
  const scale = scaleOrDefault(pxMm).pxMm;
  const candidates: HistoryCandidate[] = [];
  let skipped = 0;
  for (const a of list) {
    // Uzunluk ekseni olmayan türler (açı/Cobb/ok/çokgen/elips/…) yazılmaz ve
    // "atlandı" sayılmaz — kullanıcıya yalnız gerçekten ölçülemeyen adaylar bildirilir.
    if (!isMeasurableKind(a.kind)) continue;
    const longMm = annotationLongMm(a, scale);
    if (longMm === null || !Number.isFinite(longMm) || longMm <= 0 || longMm > MAX_HISTORY_MM) {
      skipped++;
      continue;
    }
    const mean = a.stats?.mean;
    candidates.push({
      id: a.id,
      kind: a.kind,
      slice: a.slice,
      longMm,
      hu: typeof mean === "number" && Number.isFinite(mean) ? round1(mean) : null,
      defaultLabel: defaultLabelFor(a),
    });
  }
  return { candidates, skipped };
}

/** Kullanıcı metni varsa o, yoksa "Uzunluk · K12" biçiminde kararlı varsayılan. */
export function defaultLabelFor(a: Annotation): string {
  const own = (a.text ?? "").trim();
  if (own) return own.slice(0, MAX_LABEL_LENGTH);
  const kind = KIND_LABEL[a.kind] ?? a.kind;
  return `${kind} · K${a.slice + 1}`;
}

/** Etiket normalizasyonu: boşluk sadeleştirme, kırpma, boşsa varsayılan. */
export function normalizeLabel(value: string | undefined | null, fallback: string): string {
  const text = (value ?? "").replace(/\s+/g, " ").trim().slice(0, MAX_LABEL_LENGTH);
  return text || fallback.slice(0, MAX_LABEL_LENGTH);
}

/**
 * Aynı istekte aynı etiketi iki kez göndermek sunucuda son kaydın diğerini
 * ezmesine yol açar; bu yüzden çakışanlar `(2)`, `(3)` ile ayrılır.
 * Girdi sırası korunur.
 */
export function dedupeLabels(
  items: readonly { id: string; label: string }[],
): { id: string; label: string }[] {
  const used = new Map<string, number>();
  return items.map((item) => {
    const base = item.label;
    const key = base.toLocaleLowerCase("tr-TR");
    const seen = used.get(key) ?? 0;
    used.set(key, seen + 1);
    return seen === 0 ? { id: item.id, label: base } : { id: item.id, label: `${base} (${seen + 1})` };
  });
}

export interface BuildEntriesInput {
  candidates: readonly HistoryCandidate[];
  /** Kullanıcı düzenlemeleri: anotasyon kimliği → etiket. */
  labels?: Record<string, string>;
  /** Yalnız bu kimlikler yazılır; verilmezse tümü. */
  selectedIds?: readonly string[];
  patientId: string;
  patientName?: string;
  /** ISO (yyyy-mm-dd). */
  studyDate: string;
  anatomy?: string;
  kind?: string;
}

export interface BuildEntriesResult {
  entries: MeasurementRecord[];
  /** Etiketsiz/geçersiz olduğu için yazılmayan aday sayısı. */
  skipped: number;
}

/**
 * Sunucuya gönderilecek kayıtları üretir. Hasta kimliği veya geçerli tarih
 * yoksa boş liste döner (uydurma değer yazılmaz).
 */
export function buildHistoryEntries(input: BuildEntriesInput): BuildEntriesResult {
  const patientId = (input.patientId ?? "").trim();
  const studyDate = (input.studyDate ?? "").trim().slice(0, 10);
  if (!patientId || !/^\d{4}-\d{2}-\d{2}$/.test(studyDate)) return { entries: [], skipped: input.candidates.length };

  const selected = input.selectedIds ? new Set(input.selectedIds) : null;
  const chosen = input.candidates.filter((c) => !selected || selected.has(c.id));
  const labelled = dedupeLabels(
    chosen.map((c) => ({
      id: c.id,
      label: normalizeLabel(input.labels?.[c.id], c.defaultLabel),
    })),
  );
  const byId = new Map(chosen.map((c) => [c.id, c]));

  let skipped = input.candidates.length - chosen.length;
  const entries: MeasurementRecord[] = [];
  for (const item of labelled) {
    const c = byId.get(item.id);
    if (!c) { skipped++; continue; }
    if (!Number.isFinite(c.longMm) || c.longMm <= 0 || c.longMm > MAX_HISTORY_MM) { skipped++; continue; }
    entries.push({
      patientId,
      patientName: (input.patientName ?? "").trim().slice(0, 200) || undefined,
      studyDate,
      label: item.label,
      anatomy: (input.anatomy ?? "").trim().slice(0, 200) || undefined,
      kind: (input.kind ?? c.kind).trim().slice(0, 40) || c.kind,
      longMm: c.longMm,
      hu: c.hu,
    });
  }
  return { entries, skipped };
}
