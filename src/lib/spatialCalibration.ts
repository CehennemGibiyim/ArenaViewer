/**
 * Mekânsal kalibrasyon (m-calib): kullanıcının çizdiği bilinen uzunluktan
 * piksel→mm ölçeği kurar; ölçek seri bazında bu cihazda saklanır.
 *
 * Saf çekirdek: çarpan hesabı, etkin ölçek seçimi ve kalıcı deponun
 * serileştirme/temizleme kuralları. Depo anahtarı `seriesUid`'dir (çalışma
 * zamanında üretilen `series.id` değil) — böylece aynı seri yeniden
 * açıldığında kalibrasyon korunur. Kalibrasyon cihaz yereldir (tarayıcı
 * tercihi); sunucuda/raporda paylaşılan bir durum değildir.
 */

export const SPATIAL_CALIBRATION_KEY = "atik_spatial_calibrations";

/** Kalıcı depo için üst sınırlar (bozuk/büyümüş veri belleği şişirmesin). */
const MAX_ENTRIES = 1000;
const MAX_KEY_LENGTH = 256;

/**
 * Çizilen doğrunun piksel uzunluğundan mm/piksel çarpanı.
 * Geçersiz girdi (sonlu olmayan, ≤0) `null` döner — çağıran reddetmelidir
 * (0 uzunluk eskiden Infinity çarpan üretiyordu).
 */
export function calibrationMmPerPx(pxLength: number, realMm: number): number | null {
  if (!Number.isFinite(pxLength) || !Number.isFinite(realMm) || pxLength <= 0 || realMm <= 0) return null;
  const f = realMm / pxLength;
  return Number.isFinite(f) && f > 0 ? f : null;
}

/**
 * Etkin piksel aralığı (mm): geçerli kalibrasyon ezmesi önceliklidir;
 * yoksa DICOM PixelSpacing; ikisi de geçersizse 1 (ölçüm "piksel biriminde"
 * kalır, sessizce yanlış ölçek uydurulmaz — çağıran 1'i HUD'da gösterir).
 */
export function effectivePxMm(pixelSpacing: number, overrideMmPerPx: number | null | undefined): number {
  if (overrideMmPerPx != null && Number.isFinite(overrideMmPerPx) && overrideMmPerPx > 0) return overrideMmPerPx;
  if (Number.isFinite(pixelSpacing) && pixelSpacing > 0) return pixelSpacing;
  return 1;
}

/** Kalibrasyon deposunun anahtarı: kararlı seri UID'i, yoksa çalışma anı kimliği. */
export function calibrationKeyFor(series: { seriesUid?: string; id: string }): string {
  const uid = (series.seriesUid ?? "").trim();
  return uid.length > 0 ? uid : series.id;
}

/**
 * Kalıcı depoyu temizler: düz nesne beklenir; anahtarlar boş/çok uzun olamaz,
 * değerler sonlu ve pozitif olmak zorunda. Bozuk kayıtlar sessizce atılır.
 */
export function parseCalibrationStore(raw: unknown): Record<string, number> {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return {};
  const out: Record<string, number> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (Object.keys(out).length >= MAX_ENTRIES) break;
    if (typeof k !== "string" || k.trim().length === 0 || k.length > MAX_KEY_LENGTH) continue;
    if (typeof v !== "number" || !Number.isFinite(v) || v <= 0) continue;
    out[k] = v;
  }
  return out;
}

/** Depoyu JSON'a çevirir (önce temizlenir; bozuk değer yazılmaz). */
export function serializeCalibrationStore(map: Record<string, number>): string {
  return JSON.stringify(parseCalibrationStore(map));
}

/** Seri için kalibrasyon var mı? */
export function hasCalibration(map: Record<string, number>, key: string): boolean {
  const v = map[key];
  return v !== undefined && Number.isFinite(v) && v > 0;
}
