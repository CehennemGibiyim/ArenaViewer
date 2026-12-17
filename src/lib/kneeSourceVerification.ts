/**
 * Deneysel, yalnız yerel DICOM kaynak karşılaştırması. Üretim çıkarımına bağlı
 * değildir; bu sonuç orijinal dosyaların gerçekliğini/klinik uygunluğunu kanıtlamaz.
 */
import { loadMedicalFiles } from "./dicom";
import { prepareKneeGeometry } from "./kneeGeometryInput";
import type { SeriesData } from "./types";

export type KneeSourceCheck = { ok: true } | { ok: false; reason: string };
const MAX_SOURCE_BYTES = 1024 * 1024 * 1024;
const MAX_FILE_BYTES = 64 * 1024 * 1024;
const MAX_SLICES = 512;
const MAX_VOXELS = 120_000_000;

/**
 * Dosyaları yeniden ayrıştırarak mevcut dizi ile karşılaştırır. Dosyaların her
 * biri tek kare olmalı; eksik, ek veya farklı kaynak başarısızdır. Async işlem
 * bitiminden sonra nesne değiştirilebilir: bu nedenle bu işlev tek başına bir
 * güvenlik kapısı değildir ve sonraki çıkarıma onay olarak aktarılamaz.
 */
export async function compareKneeWithSource(s: SeriesData, signal?: AbortSignal): Promise<KneeSourceCheck> {
  const fail = (reason: string): KneeSourceCheck => ({ ok: false, reason });
  if (signal?.aborted) return fail("İşlem iptal edildi.");
  const count = s.slices.length;
  if (count < 2 || count > MAX_SLICES || !s.files || s.files.length !== count) return fail("Her kesit için bir yerel kaynak dosyası gerekli (üst sınır 512).");
  if (!Number.isSafeInteger(s.width * s.height * count) || s.width * s.height * count > MAX_VOXELS) return fail("Hacim sınırı aşıldı.");
  if (s.files.some((file) => file.name.toLowerCase().endsWith(".zip"))) return fail("Arşivler kaynak karşılaştırması için desteklenmez.");
  if (s.files.some((file) => !Number.isSafeInteger(file.size) || file.size <= 0 || file.size > MAX_FILE_BYTES) || s.files.reduce((sum, file) => sum + file.size, 0) > MAX_SOURCE_BYTES) return fail("Kaynak dosyası geçersiz, 64 MiB üstünde veya toplam 1 GiB üstünde.");
  const files = [...s.files];
  if (!prepareKneeGeometry(s).ok) return fail("Mevcut seri kimlik/geometri ön kontrolünden geçmedi.");
  if (signal?.aborted) return fail("İşlem iptal edildi.");
  let imported: SeriesData[];
  let warned = false;
  try {
    imported = await loadMedicalFiles(files, undefined, () => { warned = true; }, { signal });
  } catch {
    return fail(signal?.aborted ? "İşlem iptal edildi." : "Kaynaklar okunamadı.");
  }
  if (signal?.aborted) return fail("İşlem iptal edildi.");
  if (!s.files || s.files.length !== files.length || files.some((file, i) => file !== s.files![i])) return fail("Kaynak dosya listesi işlem sırasında değişti.");
  if (warned || imported.length !== 1) return fail("Kaynaklar eksik, okunamadı veya birden çok seri içeriyor.");
  const fresh = imported[0];
  const actual = prepareKneeGeometry(s), source = prepareKneeGeometry(fresh);
  if (!actual.ok || !source.ok) return fail("Kaynak veya mevcut seri kimlik/geometri kontrolünden geçmedi.");
  if (fresh.slices.length !== count || fresh.width !== s.width || fresh.height !== s.height || fresh.studyUid !== s.studyUid || fresh.seriesUid !== s.seriesUid || fresh.frameOfRef !== s.frameOfRef || fresh.sopClassUid !== s.sopClassUid) return fail("Kaynak seri künyesi veya boyutu uyuşmuyor.");
  if (JSON.stringify(fresh.sopUids) !== JSON.stringify(s.sopUids) || JSON.stringify(source.geometry) !== JSON.stringify(actual.geometry)) return fail("Kaynak kesit kimlikleri veya geometrisi uyuşmuyor.");
  for (let z = 0; z < count; z++) {
    const a = s.slices[z], b = fresh.slices[z];
    if (a.length !== b.length) return fail("Kaynak piksel boyutu uyuşmuyor.");
    for (let i = 0; i < a.length; i++) {
      if (!Number.isFinite(a[i]) || a[i] !== b[i]) return fail("Kaynak pikselleri mevcut hacimle uyuşmuyor.");
    }
  }
  return { ok: true };
}
