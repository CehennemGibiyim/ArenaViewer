/**
 * Tam lazy-pixel görüntüleyici — Adım 1 (altyapı; görüntüleyiciye BAĞLI DEĞİL).
 *
 * Amaç: PACS'ten açılan serinin künye/geometrisini (QIDO includefield ile gelen
 * InstanceNumber, ImagePositionPatient z, Slice Thickness, Rows/Columns) tek
 * sorgudan alıp, piksel baytı henüz indirilmemiş SEYREK iskelet kurmak:
 * dolmamış her kesit slotu **tek bir paylaşılan sıfır Int16Array**'i gösterir
 * (önden kesit başına dizi tahsis edilmez). Adım 2'de iskelet açılır,
 * pikseller dalgalar hâlinde slot değiştirerek doldurulur; paylaşılan boş
 * dizi asla yazılmaz (bkz. lazyFill.ts).
 *
 * Seri sırası: z (IPP[2] / SliceLocation) küçükten büyüğe; z yoksa InstanceNumber;
 * ikisi de yoksa QIDO sırası korunur (kararlı sıralama). z'i eksik ögeler z'li
 * ögelerin arkasına, InstanceNumber'a göre (yoksa ham index) yerleşir.
 */

export interface LazyPacsInstance {
  seriesUid: string;
  sopUid: string;
  instanceNumber?: number;
  sliceLocation?: number;
  sliceThickness?: number;
  rows?: number;
  cols?: number;
  pixelSpacing?: number;
  /** Number of Frames (0028,0008) — >1 ise örnek bu kadar kesit kaplar (çok kareli). */
  numberOfFrames?: number;
  /** Transfer Syntax UID (0002,0010) + piksel öznitelikleri — kare planı için (bkz. frameDecodePlan). */
  transferSyntaxUid?: string;
  samplesPerPixel?: number;
  bitsAllocated?: number;
  bitsStored?: number;
  pixelRep?: number;
  /** PhotometricInterpretation (0028,0004) — renkli kare planı kararı için (RGB/YBR_FULL). */
  photometricInterpretation?: string;
}

/** Seriye göre gruplar; grup ve grup-içi sıra QIDO sırasını izler (kararlı). */
export function groupInstancesBySeries<T extends LazyPacsInstance>(list: T[]): Map<string, T[]> {
  const out = new Map<string, T[]>();
  for (const it of list) {
    if (!it?.seriesUid || !it?.sopUid) continue;
    const arr = out.get(it.seriesUid);
    if (arr) arr.push(it);
    else out.set(it.seriesUid, [it]);
  }
  return out;
}

/**
 * Kare düzeyinde codec çözüm planı (e-wado-frame) — saf işlev.
 *
 * **Sıkıştırılmış, çok kareli** örnekler için plan üretir: `/frames/`
 * parçaları kapsüllenmiş karelerdir ve `decodeSingleFrame` ile çözülür.
 * Şartlardan biri eksikse (TS/bit öznitelikleri QIDO'da yok, codec
 * desteklenmiyor, tek kare) `null` döner — çağıran tam indirme +
 * `loadMedicalFiles` yolunda kalır (mevcut davranış).
 *
 * Renkli (3 örnek) yalnız **RGB / YBR_FULL** fotometrisiyle plana girer:
 * kare codec'i bu iki düzeni interleaved örnek olarak çözer ve dolum,
 * tam yoldaki (`dicom.ts toPixels`) gri+RGBA çiftini üretir. Fotometri
 * bilinmiyorsa ya da YBR alt örneklemeli/türev (YBR_PARTIAL_420, RCT/ICT)
 * veya PALETTE COLOR ise plan kurulmaz — tam indirme yolu aynen kullanılır.
 * Tek örnekli PALETTE COLOR da LUT gerektirdiği için dışarıda kalır.
 *
 * `pixelRep`/`samplesPerPixel` yoksa DICOM varsayılanları (0 / 1) alınır;
 * `bitsStored` yoksa `bitsAllocated` (yaygın eşdeğerlik) — ama ikisi de
 * yoksa ya da TS yoksa plan kurulamaz.
 */
export interface FrameDecodePlan {
  ts: string;
  info: FrameInfo;
  /** Normalize (büyük harf) fotometri — renkli dönüşüm kararı için; monokromda yalnız bilgi amaçlı. */
  photometric?: string;
}

export function frameDecodePlan(inst: LazyPacsInstance): FrameDecodePlan | null {
  const frames = frameCountOf(inst);
  if (frames <= 1) return null;
  const ts = inst.transferSyntaxUid?.trim() ?? "";
  if (!ts || !isCodecSupported(ts)) return null;
  const samples = inst.samplesPerPixel ?? 1;
  const photo = (inst.photometricInterpretation ?? "").trim().toUpperCase();
  if (samples === 3) {
    // Renkli: yalnız düz RGB/YBR_FULL — alt örneklemeli/türev YBR ve palet tam yolda.
    if (photo !== "RGB" && photo !== "YBR_FULL") return null;
  } else if (samples === 1) {
    if (photo === "PALETTE COLOR") return null; // LUT gerekli — tam indirme yolu
  } else {
    return null; // 2/4+ örnekli düzenler desteklenmez
  }
  const rows = inst.rows ?? 0;
  const cols = inst.cols ?? 0;
  const bitsAllocated = inst.bitsAllocated ?? 0;
  if (!(rows > 0) || !(cols > 0) || !(bitsAllocated > 0)) return null;
  return {
    ts,
    photometric: photo || undefined,
    info: {
      rows: rows | 0,
      cols: cols | 0,
      bitsAllocated: bitsAllocated | 0,
      bitsStored: (inst.bitsStored ?? bitsAllocated) | 0,
      pixelRep: inst.pixelRep ?? 0,
      samples,
      frames,
    },
  };
}

/** Tek serinin dilimlerini kesit sırasına dizer (z → InstanceNumber → ham sıra). */
export function orderInstances<T extends LazyPacsInstance>(instances: T[]): T[] {
  const key = (it: T, index: number): [number, number, number] => {
    const z = Number.isFinite(it.sliceLocation as number) ? (it.sliceLocation as number) : Number.POSITIVE_INFINITY;
    const n = Number.isFinite(it.instanceNumber as number) ? (it.instanceNumber as number) : Number.POSITIVE_INFINITY;
    return [z, n, index];
  };
  return instances
    .map((it, index) => ({ it, k: key(it, index) }))
    .sort((a, b) => a.k[0] - b.k[0] || a.k[1] - b.k[1] || a.k[2] - b.k[2])
    .map((x) => x.it);
}

/**
 * Örneğin iskelette kapladığı kesit sayısı. Sayı gelmezse 1; geçersiz/negatif
 * değer 1'e düşer (0 kesitli örnek sessizce kaybolmaz). Üst sınır 10000 kare:
 * bozuk bir NumberOfFrames tüm belleği tüketmesin.
 */
export function frameCountOf(it: { numberOfFrames?: number }): number {
  const n = Math.trunc(Number(it.numberOfFrames));
  if (!Number.isFinite(n) || n < 1) return 1;
  return Math.min(n, 10000);
}

/**
 * Kesit sırasındaki örneklerin **kare aralıkları**: `sopUid` hangi kesitleri
 * kaplıyor. Çok kareli örnek tek WADO indirmesiyle N kesit doldurur.
 */
export interface FrameRange {
  sopUid: string;
  /** İskeletteki ilk kesit indeksi */
  start: number;
  /** Kapladığı kesit (kare) sayısı */
  count: number;
  /** Örnek çok kareli mi (count > 1) */
  multiFrame: boolean;
}

export function frameRanges(instances: { sopUid: string; numberOfFrames?: number }[]): FrameRange[] {
  const out: FrameRange[] = [];
  let start = 0;
  for (const it of instances) {
    const count = frameCountOf(it);
    out.push({ sopUid: it.sopUid, start, count, multiFrame: count > 1 });
    start += count;
  }
  return out;
}

/** Toplam kesit (kare) sayısı — bellek tavanı ve ilerleme sayaçları bunu kullanır. */
export function totalFrameCount(instances: { numberOfFrames?: number }[]): number {
  return instances.reduce((a, it) => a + frameCountOf(it), 0);
}

export interface SkeletonInput {
  /** Tek seriye ait örnekler (QIDO instance listesi, istenen seri) */
  instances: LazyPacsInstance[];
  studyUid: string;
  modality?: string;
  description?: string;
  defaultWL?: number;
  defaultWW?: number;
  pixelSpacing?: number;
  /** Öğe başına rows/cols yoksa kullanılacak yedek (ör. metadata'dan) */
  rows?: number;
  cols?: number;
  sopClassUid?: string;
  /** İskelet için azami bellek (bayt). Aşılırsa RangeError fırlatır. Varsayılan 2 GiB */
  maxBytes?: number;
}

export interface SeriesSkeleton {
  studyUid: string;
  seriesUid: string;
  modality: string;
  description: string;
  /**
   * Kesit sıralı piksel slotları. Dolmamış slotlar **tek paylaşılan sıfır
   * Int16Array**'i gösterir (seyrek iskelet); dolum slotu gerçek diziyle
   * değiştirir, paylaşılan diziye asla yazılmaz (lazyFill sözleşmesi).
   */
  slices: Int16Array[];
  /**
   * Renkli seri mi (örneklerin herhangi birinde SamplesPerPixel=3 — tam
   * yoldaki `some(isColor)` kuralının aynısı). Renkli dolum gri slotun
   * yanına RGBA slotunu da doldurur; görüntüleyici RGBA'yı doğrudan çizer.
   */
  isColor: boolean;
  /** İlk renkli örneğin (normalize) fotometrisi — bilgi amaçlı; monokromda tanımsız. */
  photometric?: string;
  /**
   * Renkli seride kesit başına RGBA slotları. Dolmamış slotlar tek
   * paylaşılan sıfır Uint32Array'i gösterir (tam saydam — siyah görünür);
   * dolum slotu gerçek diziyle değiştirir. Monokromda tanımsız.
   */
  rgbaSlices?: Uint32Array[];
  /** Kesit sıralı SOP Instance UID'leri (indirme/çerçeve eşlemesi) */
  sopUids: string[];
  /** Kesit sıralı kare aralıkları: hangi örnek hangi kesitleri doldurur */
  frameRanges: FrameRange[];
  /** Örnek (SOP) sayısı — çok kareli olduğunda kesit sayısından küçüktür */
  instanceCount: number;
  /** Çok kareli örnek sayısı (bilgi amaçlı) */
  multiFrameInstances: number;
  sopClassUid?: string;
  /** Tüm kesitlerde z tam tanımlıysa konumlar, değilse [] */
  slicePositions: number[];
  sliceThickness: number;
  width: number;
  height: number;
  pixelSpacing: number;
  defaultWL: number;
  defaultWW: number;
  /** Önden gerçekten tahsis edilen bayt: paylaşılan tek sıfır dizi (px × 2) */
  allocatedBytes: number;
  /** Tüm kesitler dolduğunda oluşacak toplam bayt (tavan denetimi bunu kullanır) */
  potentialBytes: number;
}

export const SKELETON_MAX_BYTES = 2 * 1024 * 1024 * 1024; // 2 GiB

/**
 * Seri iskeletini kurar: künye + paylaşılan sıfır dizi slotları + z konumları.
 * Boyut bilinmiyorsa ya da **potansiyel** boyut (tam dolumda) bellek tavanını
 * aşarsa açık hata fırlatır (sessizce eksik tahsis yapılmaz). Önden yalnız
 * bir Int16Array ayrılır; bellek kesitler geldikçe büyür.
 */
export function buildSeriesSkeleton(input: SkeletonInput): SeriesSkeleton {
  const ordered = orderInstances(input.instances);
  if (!ordered.length) throw new Error("İskelet için örnek listesi boş.");
  const width = Math.trunc(input.cols ?? ordered[0].cols ?? 0);
  const height = Math.trunc(input.rows ?? ordered[0].rows ?? 0);
  if (!(width > 0) || !(height > 0) || width > 16384 || height > 16384) {
    throw new Error("İskelet için Rows/Columns bilinmiyor (QIDO includefield ya da metadata gerekli).");
  }
  const px = width * height;
  // Çok kareli örnek N kesit kaplar: bellek ve kesit sayısı **kare** üzerinden hesaplanır.
  const ranges = frameRanges(ordered);
  const sliceCount = ranges.reduce((a, r) => a + r.count, 0);
  // Renkli seri: gri slotun yanına kesit başına RGBA slotu gerekir (tam yol çifti).
  const isColor = ordered.some((i) => (i.samplesPerPixel ?? 1) === 3);
  const photometric = isColor
    ? ordered.find((i) => (i.samplesPerPixel ?? 1) === 3 && i.photometricInterpretation)?.photometricInterpretation?.trim().toUpperCase()
    : undefined;
  // Seyrek iskelet: önden yalnız paylaşılan sıfır diziler ayrılır. Tavan,
  // tam dolumdaki potansiyel boyuta uygulanır (dizi doldukça bellek büyür —
  // potansiyeli tavanı aşan seri önden reddedilir, yarıda tükenme olmaz).
  // Monokrom dolum Int16 (2 bayt/px); renkli dolum Float32 gri (4) + RGBA (4) = 8 bayt/px.
  const allocatedBytes = px * 2 + (isColor ? px * 4 : 0);
  const potentialBytes = sliceCount * px * (isColor ? 8 : 2);
  const cap = input.maxBytes ?? SKELETON_MAX_BYTES;
  if (potentialBytes > cap) {
    throw new Error(`Seri çok büyük (${(potentialBytes / 1024 / 1024 / 1024).toFixed(1)} GiB); parçalı indirme gerekli — iskelet tahsis edilmedi.`);
  }
  const emptySlice = new Int16Array(px);
  const slices = Array.from({ length: sliceCount }, () => emptySlice);
  const emptyRgba = isColor ? new Uint32Array(px) : undefined;
  const rgbaSlices = isColor ? Array.from({ length: sliceCount }, () => emptyRgba as Uint32Array) : undefined;
  const sopUids: string[] = [];
  for (const r of ranges) for (let k = 0; k < r.count; k++) sopUids.push(r.sopUid);
  // Kareler örneğin z'sini paylaşır; konum dizisi kesit sırasıyla hizalanır.
  const zs = ranges.flatMap((r) => Array.from({ length: r.count }, () => ordered.find((i) => i.sopUid === r.sopUid)?.sliceLocation));
  const slicePositions = zs.every((z): z is number => Number.isFinite(z as number)) ? (zs as number[]) : [];
  const th = ordered.map((i) => i.sliceThickness).find((t) => Number.isFinite(t as number));
  return {
    studyUid: input.studyUid,
    seriesUid: ordered[0].seriesUid,
    modality: (input.modality ?? "CT").slice(0, 16),
    description: input.description ?? "PACS serisi",
    slices,
    isColor,
    photometric,
    rgbaSlices,
    sopUids,
    frameRanges: ranges,
    instanceCount: ordered.length,
    multiFrameInstances: ranges.filter((r) => r.multiFrame).length,
    sopClassUid: input.sopClassUid,
    slicePositions,
    sliceThickness: (th as number) ?? 1,
    width,
    height,
    pixelSpacing: input.pixelSpacing ?? 1,
    // Renkli seride pencere uygulanmaz (RGBA doğrudan çizilir); tam yoldaki
    // 128/256 yedeğiyle aynı başlangıç. Monokromda CT tipik varsayılanı.
    defaultWL: input.defaultWL ?? (isColor ? 128 : 40),
    defaultWW: input.defaultWW ?? (isColor ? 256 : 400),
    allocatedBytes,
    potentialBytes,
  };
}

import type { SeriesData } from "./types";
import { isCodecSupported, type FrameInfo } from "./codecs";

export interface LazySkeletonPlanEntry {
  skeleton: SeriesSkeleton;
  /** Bu iskeletin dolacağı örnekler (kesit sırasında) */
  instances: LazyPacsInstance[];
  /** En büyük seri mi? (açılışta seçilecek) */
  primary: boolean;
}

export interface LazySkeletonSkip {
  seriesUid: string;
  instanceCount: number;
  reason: string;
}

export interface LazySkeletonPlan {
  entries: LazySkeletonPlanEntry[];
  skipped: LazySkeletonSkip[];
  /** Çalışmadaki toplam örnek (tüm seriler) */
  totalInstances: number;
  seriesCount: number;
  /** Önden tahsis edilen toplam bayt (seriler başına paylaşılan tek dizi) */
  allocatedBytes: number;
  /** Tam dolumdaki toplam potansiyel bayt (tavan denetimi bunu kullanır) */
  potentialBytes: number;
  /** Hiç iskelet kurulamadıysa eski kademeli yola düşülmeli */
  fallback: boolean;
}

/**
 * Çok serili çalışma için iskelet planı (e-wado-frame: "tüm seriler için lazy
 * iskelet"). Seriler büyükten küçüğe denenir; **bellek tavanı potansiyel
 * toplam üzerinden** uygulanır (tek seri tavanı yetmez: üç seri × 1 GiB
 * potansiyel sessizce 3 GiB olurdu; önden ayrılan ise paylaşılan dizilerle
 * küçük kalır).
 *
 * Kurulamayan seri planı düşürmez, `skipped` içinde **gerekçesiyle** görünür —
 * çağıran bunu kullanıcıya bildirmelidir. Hiçbiri kurulamazsa `fallback: true`.
 */
export function planLazySkeletons(input: {
  instances: LazyPacsInstance[];
  studyUid: string;
  modality?: string;
  description?: string;
  pixelSpacing?: number;
  maxBytes?: number;
}): LazySkeletonPlan {
  const groups = groupInstancesBySeries(input.instances);
  const orderedGroups = [...groups.entries()]
    .map(([seriesUid, list], index) => ({ seriesUid, list, index }))
    .sort((a, b) => b.list.length - a.list.length || a.index - b.index);
  const cap = input.maxBytes ?? SKELETON_MAX_BYTES;
  let usedPotential = 0;
  let usedAllocated = 0;
  const entries: LazySkeletonPlanEntry[] = [];
  const skipped: LazySkeletonSkip[] = [];
  for (const { seriesUid, list } of orderedGroups) {
    const ordered = orderInstances(list);
    const ilk = ordered[0];
    const w = Math.trunc(ilk?.cols ?? 0), h = Math.trunc(ilk?.rows ?? 0);
    if (w > 0 && h > 0) {
      // Çok kareli örnekler kesit sayısını büyütür: tavan kare üzerinden uygulanır.
      // Renkli seride kesit başına Float32 gri + RGBA = 8 bayt/px (buildSeriesSkeleton ile aynı).
      const bytesPerPx = ordered.some((i) => (i.samplesPerPixel ?? 1) === 3) ? 8 : 2;
      const need = totalFrameCount(ordered) * w * h * bytesPerPx;
      if (usedPotential + need > cap) {
        const frames = totalFrameCount(ordered);
        skipped.push({
          seriesUid,
          instanceCount: list.length,
          reason: `bellek tavanı (${(need / 1024 / 1024 / 1024).toFixed(1)} GiB gerekli, kalan ${((cap - usedPotential) / 1024 / 1024 / 1024).toFixed(1)} GiB)${frames !== list.length ? ` — ${list.length} örnek / ${frames} kare` : ""}`,
        });
        continue;
      }
    }
    try {
      const skeleton = buildSeriesSkeleton({
        instances: ordered,
        studyUid: input.studyUid,
        modality: input.modality,
        description: input.description,
        // Serinin kendi PixelSpacing'i çalışma düzeyindeki yedeğe tercih edilir:
        // aynı çalışmada farklı seriler farklı piksel aralığı taşıyabilir.
        pixelSpacing:
          ordered.find((i) => Number.isFinite(i.pixelSpacing as number))?.pixelSpacing ?? input.pixelSpacing,
        rows: ilk?.rows,
        cols: ilk?.cols,
        maxBytes: Math.max(0, cap - usedPotential),
      });
      usedPotential += skeleton.potentialBytes;
      usedAllocated += skeleton.allocatedBytes;
      entries.push({ skeleton, instances: ordered, primary: false });
    } catch (e) {
      skipped.push({
        seriesUid,
        instanceCount: list.length,
        reason: e instanceof Error ? e.message : "iskelet kurulamadı",
      });
    }
  }
  if (entries.length) entries[0].primary = true;
  return {
    entries,
    skipped,
    totalInstances: input.instances.length,
    seriesCount: groups.size,
    allocatedBytes: usedAllocated,
    potentialBytes: usedPotential,
    fallback: entries.length === 0,
  };
}

export interface SkeletonSeriesMeta {
  patientName?: string;
  patientId?: string;
  studyDate?: string;
  institution?: string;
}

/**
 * İskeleti `SeriesData`'ya dönüştürür (görüntüleyiciye bağlama Adım 2).
 * Dolmamış slotlar tek paylaşılan sıfır diziyi gösterir (seyrek iskelet —
 * siyah görünür, okuyucular için ayırt edilemez); `lazyPending = slices.length`.
 * Kimlikler tazedir (iskelet her açılışta yeniden kurulur).
 */
export function skeletonToSeriesData(sk: SeriesSkeleton, meta: SkeletonSeriesMeta = {}): SeriesData {
  const uidTail = sk.studyUid.replace(/\D/g, "").slice(-6) || "pacs";
  return {
    id: `lazy-${uidTail}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
    seriesUid: sk.seriesUid,
    modality: sk.modality as SeriesData["modality"],
    description: sk.description,
    bodyPart: "",
    patientName: meta.patientName?.trim() || "ANONİM",
    patientId: meta.patientId?.trim() || "",
    patientAge: "-",
    patientSex: "-",
    studyDate: meta.studyDate ?? "",
    institution: meta.institution ?? "",
    studyUid: sk.studyUid,
    width: sk.width,
    height: sk.height,
    pixelSpacing: sk.pixelSpacing,
    sliceThickness: sk.sliceThickness,
    sliceSpacing: sk.sliceThickness,
    slicePositions: sk.slicePositions.length ? [...sk.slicePositions] : undefined,
    sopUids: [...sk.sopUids],
    sopClassUid: sk.sopClassUid,
    defaultWL: sk.defaultWL,
    defaultWW: sk.defaultWW,
    unit: sk.isColor ? "RGB" : sk.modality === "CT" ? "HU" : "SI",
    photometric: sk.photometric,
    isColor: sk.isColor ? true : undefined,
    rgbaSlices: sk.rgbaSlices,
    slices: sk.slices,
    lesions: [],
    tags: [],
    isSample: false,
    lazyPending: sk.slices.length,
  };
}
