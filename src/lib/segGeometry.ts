/**
 * SEG/RTSTRUCT geometri doğrulaması (c-seg-rtstruct).
 *
 * Yazıcılar (`dicomSeg.ts`) bilinçli olarak dar bir geometri ailesini
 * destekler: kimlik yönü (IOP = 1\0\0\0\1\0), sabit IPP x/y ve Z boyunca
 * tekdüze aralıklı kesitler. Bu modül, kaynağın gerçekten o aileden olup
 * olmadığını HER kesitin metadatasından denetler; uymayan geometride
 * dışa aktarım açık gerekçelerle kapalı kalır (tahmin/tolerans yok).
 *
 * Toleranslar yazıcının ürettiği biçime göre seçilidir: IPP x/y yazıcıda
 * 2 ondalığa yuvarlanır, Z 3 ondalığa; kesit aralığı tekdüzeliği yazıcının
 * `origin + f·dz` varsayımına göre denetlenir.
 */
import type { SeriesData, SliceGeometryMetadata } from "./types";
import type { SegGeometry } from "./dicomSeg";

export interface SegGeometryVerification {
  ok: boolean;
  /** Kilit gerekçeleri (yalnız denetim başarısızsa dolu). */
  reasons: string[];
  geometry?: SegGeometry;
  /** Kesit indeksi → kaynak SOP Instance UID (RTSTRUCT ContourImageSequence). */
  sliceSopUids?: Record<number, string>;
  sourceSopUids: string[];
  sopClassUid?: string;
  seriesUid?: string;
  frameOfReferenceUid?: string;
}

const IOP_TOL = 1e-3;
const SPACING_TOL = 1e-4;
const XY_TOL = 0.01;
const IDENTITY_IOP = [1, 0, 0, 0, 1, 0];

const finite3 = (v: number[] | null | undefined): v is number[] =>
  !!v && v.length === 3 && v.every((n) => Number.isFinite(n));

export function verifySegGeometry(series: SeriesData): SegGeometryVerification {
  const reasons: string[] = [];
  const fail = (r: string) => reasons.push(r);
  const n = series.slices.length;
  const meta: (SliceGeometryMetadata | null)[] | undefined = series.sliceGeometry;

  if (n === 0) fail("Seride kesit yok");
  if (!(series.width > 0) || !(series.height > 0)) fail("Görüntü boyutları geçersiz");

  if (!meta || meta.length !== n) {
    fail("Kesit geometri metadatası yok (sliceGeometry); kaynak konumları doğrulanamaz");
    return { ok: false, reasons, sourceSopUids: [] };
  }
  if (meta.some((m) => !m)) {
    fail("Bazı kesitlerin geometri metadatası yok (çok kareli seri olabilir); doğrulanamaz");
    return { ok: false, reasons, sourceSopUids: [] };
  }
  const m = meta as SliceGeometryMetadata[];

  // Kesit başına alan geçerliliği
  let spacing: [number, number] | null = null;
  let forUid: string | null = null;
  let sopClass: string | null = null;
  let studyUid: string | null = null;
  let seriesUidMeta: string | null = null;
  const sopUids: string[] = [];
  for (let i = 0; i < n; i++) {
    const g = m[i];
    if (!finite3(g.ipp)) fail(`${i + 1}. kesitte ImagePositionPatient eksik/geçersiz`);
    if (!g.iop || g.iop.length !== 6 || !g.iop.every((v) => Number.isFinite(v))) {
      fail(`${i + 1}. kesitte ImageOrientationPatient eksik/geçersiz`);
    } else if (g.iop.some((v, k) => Math.abs(v - IDENTITY_IOP[k]) > IOP_TOL)) {
      fail("Kesit yönü eksenel (kimlik) değil; SEG yazıcısı eğik geometriyi desteklemez");
    }
    if (!g.pixelSpacing || g.pixelSpacing.length !== 2
      || !g.pixelSpacing.every((v) => Number.isFinite(v) && v > 0)) {
      fail(`${i + 1}. kesitte PixelSpacing geçersiz`);
    } else {
      const cur: [number, number] = [g.pixelSpacing[0], g.pixelSpacing[1]];
      if (!spacing) spacing = cur;
      else if (Math.abs(cur[0] - spacing[0]) > SPACING_TOL || Math.abs(cur[1] - spacing[1]) > SPACING_TOL) {
        fail("Kesitler arası PixelSpacing tutarsız");
      }
    }
    if (!g.sopInstanceUid) fail(`${i + 1}. kesitte SOP Instance UID yok`);
    else sopUids.push(g.sopInstanceUid);
    if (!g.frameOfReferenceUid) fail(`${i + 1}. kesitte FrameOfReferenceUID yok`);
    else if (!forUid) forUid = g.frameOfReferenceUid;
    else if (forUid !== g.frameOfReferenceUid) fail("Kesitler arası FrameOfReferenceUID tutarsız");
    if (!g.sopClassUid) fail(`${i + 1}. kesitte SOP Class UID yok`);
    else if (!sopClass) sopClass = g.sopClassUid;
    else if (sopClass !== g.sopClassUid) fail("Kesitler arası SOP Class UID tutarsız");
    if (g.studyInstanceUid) {
      if (!studyUid) studyUid = g.studyInstanceUid;
      else if (studyUid !== g.studyInstanceUid) fail("Kesitler arası StudyInstanceUID tutarsız");
    }
    if (g.seriesInstanceUid) {
      if (!seriesUidMeta) seriesUidMeta = g.seriesInstanceUid;
      else if (seriesUidMeta !== g.seriesInstanceUid) fail("Kesitler arası SeriesInstanceUID tutarsız");
    }
  }
  if (new Set(sopUids).size !== sopUids.length) fail("SOP Instance UID'leri benzersiz değil");
  if (studyUid && series.studyUid && studyUid !== series.studyUid) {
    fail("Kesit StudyInstanceUID'i seri çalışma UID'iyle uyuşmuyor");
  }
  const seriesUid = series.seriesUid || seriesUidMeta || "";
  if (!seriesUid) fail("Kaynak seri UID'i yok");

  // Konumlar: IPP x/y sabit, z tekdüze aralıklı & tek yönlü
  let dz: number | undefined;
  const ipps = m.map((g) => g.ipp).filter(finite3) as number[][];
  if (ipps.length === n && n > 0) {
    const x0 = ipps[0][0], y0 = ipps[0][1];
    if (ipps.some((p) => Math.abs(p[0] - x0) > XY_TOL || Math.abs(p[1] - y0) > XY_TOL)) {
      fail("Kesit konumları kayıyor (IPP x/y sabit değil); eksenel varsayım bozulur");
    }
    if (n === 1) {
      const cand = series.sliceSpacing ?? series.sliceThickness;
      if (cand && Number.isFinite(cand) && cand > 0) dz = cand;
      else fail("Tek kesitte kesit aralığı türetilemez (sliceSpacing/sliceThickness yok)");
    } else {
      const diffs: number[] = [];
      for (let i = 1; i < n; i++) diffs.push(ipps[i][2] - ipps[i - 1][2]);
      const mean = diffs.reduce((a, b) => a + b, 0) / diffs.length;
      const allPos = diffs.every((d) => d > 0);
      const allNeg = diffs.every((d) => d < 0);
      if (!allPos && !allNeg) {
        fail("Kesit konumları tek yönlü sıralı değil");
      } else {
        const lo = Math.min(...diffs), hi = Math.max(...diffs);
        if (hi - lo > 0.01 + 0.001 * Math.abs(mean)) {
          fail("Kesit aralığı tekdüze değil; SEG çerçeve konumu origin + f·dz varsayımı bozulur");
        } else {
          dz = mean;
        }
      }
    }
  }

  if (reasons.length > 0) {
    return { ok: false, reasons: [...new Set(reasons)], sourceSopUids: sopUids };
  }
  return {
    ok: true,
    reasons: [],
    geometry: {
      pxMm: spacing![1],
      pyMm: spacing![0],
      dz: dz!,
      origin: [ipps[0][0], ipps[0][1], ipps[0][2]],
    },
    sliceSopUids: Object.fromEntries(sopUids.map((u, i) => [i, u])),
    sourceSopUids: sopUids,
    sopClassUid: sopClass ?? undefined,
    seriesUid,
    frameOfReferenceUid: forUid ?? undefined,
  };
}
