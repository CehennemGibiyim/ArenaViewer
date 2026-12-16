/**
 * Deneysel geometri için meta veri hazırlığı; çıkarım hattına bağlı değildir.
 * Bu kapı kimlik/dizi tutarlılığı denetler, fiziksel ızgarayı veya klinik
 * uygunluğu doğrulamaz. Sayısal ızgara ayrıca knee_affine.py ile denetlenmelidir.
 */
import type { SeriesData } from "./types";

export interface KneeGeometryInput {
  positions: number[][];
  orientations: number[][];
  pixelSpacings: number[][];
}
export type KneeGeometryPreparation = { ok: true; geometry: KneeGeometryInput } | { ok: false; reason: string };

const validUid = (s: unknown): s is string => typeof s === "string" && s.length <= 64 && /^\d+(?:\.\d+)+$/.test(s);
const vector = (v: unknown, n: number): v is number[] => Array.isArray(v) && v.length === n && v.every((x) => typeof x === "number" && Number.isFinite(x));

/** Eksik kaynak/kesit metadatasından veya uyuşmayan kimliklerden geometri uydurma. */
export function prepareKneeGeometry(s: SeriesData): KneeGeometryPreparation {
  const fail = (reason: string): KneeGeometryPreparation => ({ ok: false, reason });
  const count = s.slices.length;
  if (s.modality.toUpperCase() !== "MR" || (s.specialType && s.specialType !== "image") || s.isColor || s.rgbaSlices) return fail("Yalnız gri tonlamalı MR görüntü serisi desteklenir.");
  if (count < 2 || !Number.isInteger(s.width) || s.width < 1 || !Number.isInteger(s.height) || s.height < 1) return fail("Geçerli hacim ve en az iki kesit gerekli.");
  if (s.slices.some((p) => !p || p.length !== s.width * s.height)) return fail("Kesit piksel boyutları uyuşmuyor.");
  if (!validUid(s.seriesUid) || !validUid(s.frameOfRef)) return fail("Seri ve referans çerçevesi kimliği gerekli.");
  if (!s.sliceGeometry || s.sliceGeometry.length !== count || !s.ipp || s.ipp.length !== count || !s.sopUids || s.sopUids.length !== count) return fail("Her kesit için ham geometri, konum ve SOP kimliği gerekli.");
  const seen = new Set<string>();
  const positions: number[][] = [], orientations: number[][] = [], pixelSpacings: number[][] = [];
  for (let i = 0; i < count; i++) {
    const m = s.sliceGeometry[i], uid = s.sopUids[i];
    if (!m || !validUid(uid) || m.sopInstanceUid !== uid || seen.has(uid)) return fail("Kesit SOP kimlikleri eksik, yinelenmiş veya sıra ile uyuşmuyor.");
    seen.add(uid);
    if (m.frameOfReferenceUid !== s.frameOfRef) return fail("Referans çerçevesi uyuşmuyor.");
    if (!vector(m.ipp, 3) || !vector(s.ipp[i], 3) || !m.ipp.every((x, j) => x === s.ipp![i][j]) || !vector(m.iop, 6) || !vector(m.pixelSpacing, 2)) return fail("Kesit geometrisi eksik, sonlu değil veya konumla uyuşmuyor.");
    positions.push([...m.ipp]); orientations.push([...m.iop]); pixelSpacings.push([...m.pixelSpacing]);
  }
  return { ok: true, geometry: { positions, orientations, pixelSpacings } };
}
