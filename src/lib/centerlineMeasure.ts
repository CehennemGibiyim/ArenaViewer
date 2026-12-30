/**
 * Kavisli MPR merkez hattı ölçümlerinin kalıcılığı + rapora aktarımı (v-mpr kalanı).
 *
 * Akış: hekim Kavisli MPR'de hattı işaretler → «Ölçüm olarak kaydet» yay/kiriş
 * istatistiğini **çalışma bazında** saklar (`centerlineStats`, curvedMpr.ts) →
 * rapor kurulurken kayıtlar `measurementsText`e idempotent blok olarak girer
 * (`appendCenterlineMeasurements`; lezyon aktarımıyla aynı desen —
 * `lesionRegistry.ts`). Blok raporda «ÖLÇÜMLER» bölümünde basılır.
 *
 * Depo bu cihazda (`localStorage`, `browserPreferences` üzerinden; yazılamazsa
 * bellek katmanı). Sunucu kaydı değildir: başka cihazda görünmez ve kayıt
 * anındaki değerler dondurulur (hat sonra değişse bile kayıt değişmez).
 * Hasta adı/no rapora yazılmaz; yalnız seri etiketi, mm değerleri ve tarih.
 */
import { readPreference, writePreference } from "./browserPreferences";

export interface CenterlineEntry {
  id: string;
  /** Serinin kalıcı kimliği (bkz. spatialCalibration.calibrationKeyFor). */
  seriesId: string;
  /** Seriyi tanıtan etiket (seri açıklaması ya da kimlik); hasta bilgisi değildir. */
  seriesLabel: string;
  /** ISO tarih (kayıt anı). */
  at: string;
  pointCount: number;
  /** Örneklenmiş spline yay uzunluğu (mm). */
  arcMm: number;
  /** İlk–son nokta düz uzaklığı (mm). */
  chordMm: number;
}

export const CENTERLINE_HEADER = "Kavisli merkez hattı ölçümleri";
const STORAGE_KEY = "atik_centerline_measurements_v1";
/** Çalışma başına saklanan en çok kayıt (eski kayıtlar kuyruktan düşer). */
export const CENTERLINE_ENTRY_MAX = 20;

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/** Saklı kaydı doğrular; bozuksa null (uydurma düzeltme yapılmaz). */
export function parseCenterlineEntry(raw: unknown): CenterlineEntry | null {
  if (!isRecord(raw)) return null;
  const { id, seriesId, seriesLabel, at, pointCount, arcMm, chordMm } = raw;
  if (typeof id !== "string" || !id.trim() || id.length > 64) return null;
  if (typeof seriesId !== "string" || !seriesId.trim() || seriesId.length > 200) return null;
  if (typeof seriesLabel !== "string" || seriesLabel.length > 120) return null;
  if (typeof at !== "string" || at.length > 40 || Number.isNaN(Date.parse(at))) return null;
  if (typeof pointCount !== "number" || !Number.isInteger(pointCount) || pointCount < 2 || pointCount > 100_000) return null;
  if (typeof arcMm !== "number" || !Number.isFinite(arcMm) || arcMm <= 0 || arcMm > 1e6) return null;
  if (typeof chordMm !== "number" || !Number.isFinite(chordMm) || chordMm < 0 || chordMm > 1e6) return null;
  return { id, seriesId, seriesLabel: seriesLabel.trim(), at, pointCount, arcMm, chordMm };
}

/** Ham depodan bir çalışmanın geçerli kayıtlarını okur (tarih sırasıyla). */
export function parseCenterlineEntries(raw: unknown, studyUid: string): CenterlineEntry[] {
  if (!isRecord(raw)) return [];
  const list = raw[studyUid];
  if (!Array.isArray(list)) return [];
  const out: CenterlineEntry[] = [];
  for (const item of list) {
    const e = parseCenterlineEntry(item);
    if (e) out.push(e);
  }
  return out.sort((a, b) => a.at.localeCompare(b.at));
}

function loadMap(): Record<string, unknown> {
  const raw = readPreference(STORAGE_KEY);
  return isRecord(raw) ? raw : {};
}

/** Çalışmanın kayıtlı merkez hattı ölçümleri (bu cihazda). */
export function loadCenterlineEntries(studyUid: string): CenterlineEntry[] {
  return parseCenterlineEntries(loadMap(), studyUid);
}

/** Kaydı ekler (aynı kimlik varsa günceller); üst sınırda en eskiler düşer. Depo yazılamazsa false. */
export function saveCenterlineEntry(studyUid: string, entry: CenterlineEntry): boolean {
  const clean = parseCenterlineEntry(entry);
  if (!clean) return false;
  const map = loadMap();
  const list = parseCenterlineEntries(map, studyUid).filter((e) => e.id !== clean.id);
  list.push(clean);
  list.sort((a, b) => a.at.localeCompare(b.at));
  map[studyUid] = list.slice(-CENTERLINE_ENTRY_MAX);
  return writePreference(STORAGE_KEY, map);
}

/** Kaydı kaldırır; bulunamazsa da başarılı sayılır (idempotent silme). */
export function removeCenterlineEntry(studyUid: string, id: string): boolean {
  const map = loadMap();
  const list = parseCenterlineEntries(map, studyUid).filter((e) => e.id !== id);
  map[studyUid] = list;
  return writePreference(STORAGE_KEY, map);
}

const mmText = (v: number) => v.toFixed(1);

/** Rapor `measurementsText` bloğu: kayıtlar tarih sırasıyla. Kayıt yoksa "". */
export function centerlineMeasurementsBlock(entries: CenterlineEntry[]): string {
  const lines = [...entries]
    .sort((a, b) => a.at.localeCompare(b.at))
    .map((e) => `- ${e.seriesLabel || e.seriesId}: yay ${mmText(e.arcMm)} mm · kiriş ${mmText(e.chordMm)} mm · ${e.pointCount} nokta · ${e.at.slice(0, 10)}`);
  if (lines.length === 0) return "";
  return `${CENTERLINE_HEADER}:\n${lines.join("\n")}`;
}

/** Bloğu rapor metnine **bir kez** ekler (aynı blok varsa metin değişmez). */
export function appendCenterlineMeasurements(existing: string, block: string): { text: string; added: boolean } {
  const base = String(existing ?? "");
  const add = String(block ?? "").trim();
  if (!add) return { text: base, added: false };
  const norm = (s: string) => s.replace(/\r\n/g, "\n").replace(/[ \t]+$/gm, "").trim();
  if (norm(base).includes(norm(add))) return { text: base, added: false };
  return { text: base.trim() ? `${base.replace(/\s+$/, "")}\n\n${add}` : add, added: true };
}
