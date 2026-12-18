/**
 * Deneysel, salt-okunur düzlem içi aralık karşılaştırması.
 * Çıkarım hattına bağlı değildir: eşleşme geometriyi, kaynak özgünlüğünü,
 * kesit sırasını veya klinik uygunluğu doğrulamaz.
 */
import type { SeriesData } from "./types";

export interface KneeInPlaneSpacingAudit {
  /** Eksik/geçersiz ham aralığı olan kesit indeksleri (0 tabanlı). */
  unavailable: number[];
  /** İşçiye gönderilen düzlem içi değerlerle uyuşmayan kesit indeksleri. */
  different: number[];
}

/**
 * Ham DICOM PixelSpacing değerlerini, işçiye gönderilmiş [z,y,x] aralığıyla
 * karşılaştırır. Protokol gibi dört ondalığa yuvarlar. Kesit aralığını,
 * yönelimi, kimlikleri veya kaynağın doğru ayrıştırılmasını denetlemez.
 * Eksik geometri, varsayılan seri aralığıyla doldurulmaz.
 */
export function auditKneeInPlaneSpacing(
  series: SeriesData,
  wireSpacing: readonly number[],
): KneeInPlaneSpacingAudit {
  if (wireSpacing.length !== 3 || [wireSpacing[0], wireSpacing[1], wireSpacing[2]].some((v) => !Number.isFinite(v) || v <= 0)) {
    throw new Error("Gönderilen aralık üç pozitif sonlu sayı olmalı.");
  }
  if (!series.slices.length) throw new Error("En az bir kesit gerekli.");
  const unavailable: number[] = [];
  const different: number[] = [];
  for (let i = 0; i < series.slices.length; i++) {
    const raw = series.sliceGeometry?.[i]?.pixelSpacing;
    if (!Array.isArray(raw) || raw.length !== 2 || [raw[0], raw[1]].some((v) => !Number.isFinite(v) || v <= 0)) {
      unavailable.push(i);
      continue;
    }
    if (Number(raw[0].toFixed(4)) !== wireSpacing[1] || Number(raw[1].toFixed(4)) !== wireSpacing[2]) {
      different.push(i);
    }
  }
  return { unavailable, different };
}
