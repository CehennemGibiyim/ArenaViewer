/**
 * Anonim örnek piksel üçlemesi (w-deid): bayt doğrulama kapısı başlığı denetler;
 * bu yardımcı piksel köşelerindeki yazı benzeri işaretleri üçler. Tespit
 * değildir ve hiçbir şeyi engellemez — şüphe yalnız sayaç olarak yükselir
 * (kohort ZIP ile aynı dil). Ayrıştırılamayan örnek "taranmadı" sayılır;
 * taranamamak temiz sayılmamalıdır, bu yüzden sonuçta ayrı raporlanır.
 */
import { loadMedicalFiles } from "@/lib/dicom";
import { scanCornersForBurnedIn } from "@/lib/burnedIn";

export interface AnonPixelTriage {
  /** Örnek çözümlenip köşeler taranabildi mi? */
  scanned: boolean;
  /** Köşe üçlemesi şüpheli mi? (taranamadığında false — `scanned` ile okunur) */
  suspect: boolean;
}

export async function scanAnonInstanceCorners(bytes: Uint8Array): Promise<AnonPixelTriage> {
  try {
    const list = await loadMedicalFiles([
      new File([bytes as BlobPart], "anon.dcm", { type: "application/dicom" }),
    ]);
    const series = list.find((s) => s.slices.length > 0 && s.width > 0 && s.height > 0);
    if (!series) return { scanned: false, suspect: false };
    const scan = scanCornersForBurnedIn(series.slices, series.width, series.height);
    return { scanned: scan.sampledSlices.length > 0, suspect: scan.suspect };
  } catch {
    return { scanned: false, suspect: false };
  }
}
