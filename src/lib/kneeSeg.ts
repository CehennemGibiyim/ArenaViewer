/**
 * Diz MR — menisküs/kıkırdak/kemik segmentasyonu istemci entegrasyonu.
 *
 * - MR serisinin gerçek piksel değerleri Int16 little-endian hacme paketlenir
 *   (HU varsayımı YOK — ham sinyal gönderilir), gzip ile sıkıştırılır ve yerel
 *   AI worker'a (127.0.0.1:8787) yalnızca bu makine üzerinden iletilir.
 *   Hasta verisi ağ dışına ÇIKMAZ, ücretli servis KULLANILMAZ.
 * - Model: `aagatti/nnunet_knee` (MIT lisans, nnU-Net v2 cascade, OAI-ZIB
 *   eğitimi; Goyal et al., medRxiv 2025.02.21.25322094). Ağırlıklar depoda
 *   GÖMÜLÜ DEĞİLDİR; `python ai-worker/setup_knee_model.py` ile indirilir.
 * - Çıktı 9 yapının maskesidir; **yırtık/dejenerasyon sınıflaması YAPILMAZ**.
 *   Bulgular araştırma amaçlıdır; radyoloji uzmanı onayı olmadan klinik
 *   olarak kullanılamaz. Segmentlerin örtüsü bu sürümde çizilmez (SEG/RTSTRUCT
 *   indirme ve mL istatistikleri verilir).
 */
import { gzip } from "fflate";
import { decodeKneeMask } from "./kneeMaskStream";
import type { SeriesData } from "./types";
import type { SegMask } from "./segmentation";

/** Modelin etiket uzayıyla bire bir aynı 9 yapı (0 = arka plan). */
export interface KneeStructure {
  id: number;
  tr: string;
  en: string;
}

export const KNEE_STRUCTURES: KneeStructure[] = [
  { id: 1, tr: "Patella kıkırdağı", en: "Patellar cartilage" },
  { id: 2, tr: "Femur kıkırdağı", en: "Femoral cartilage" },
  { id: 3, tr: "Medial tibia kıkırdağı", en: "Medial tibial cartilage" },
  { id: 4, tr: "Lateral tibia kıkırdağı", en: "Lateral tibial cartilage" },
  { id: 5, tr: "Medial menisküs", en: "Medial meniscus" },
  { id: 6, tr: "Lateral menisküs", en: "Lateral meniscus" },
  { id: 7, tr: "Femur kemiği", en: "Femur bone" },
  { id: 8, tr: "Tibia kemiği", en: "Tibia bone" },
  { id: 9, tr: "Patella kemiği", en: "Patella bone" },
];

/** Konnektivite-sınırlı üst sınır: ~120M voksel (sagittal diz ~20M, büyük aksiyel setler sığar). */
const MAX_VOXELS = 120_000_000;

/** Diz segmentasyonu için uygun değilse nedenini döndürür; uygunsa null. */
export function kneeSegEligible(s: SeriesData): string | null {
  if (s.specialType && s.specialType !== "image") return "seri bir görüntü serisi değil";
  if (s.modality.toUpperCase() !== "MR") return "yalnızca MR (diz) serilerinde çalışır";
  if (s.isColor || s.rgbaSlices) return "renkli/görüntü serisi değil";
  if (s.slices.length < 12) return `seri çok kısa (${s.slices.length} kesit; en az 12 gerekli)`;
  const Y = s.height, X = s.width;
  if (!Number.isSafeInteger(Y) || !Number.isSafeInteger(X) || Y < 1 || X < 1) return "kesit boyutları geçersiz";
  for (const sl of s.slices) {
    if (!sl || sl.length !== Y * X) return "kesit boyutları tutarsız";
  }
  if (s.slices.length * Y * X > MAX_VOXELS) return "hacim çok büyük (120M voksel sınırı)";
  return null;
}

export interface PackedKnee {
  bytes: Uint8Array; // gzip(int16 LE)
  dims: [number, number, number];     // Z, Y, X
  spacing: [number, number, number];  // sz, sy, sx mm
}

/** Seriyi ham MR yoğunluk hacmine paketler (gzip dahil). Uygun değilse null. */
export async function packMrVolume(s: SeriesData): Promise<PackedKnee | null> {
  const Z = s.slices.length, Y = s.height, X = s.width;
  if (!Number.isSafeInteger(Z) || !Number.isSafeInteger(Y) || !Number.isSafeInteger(X) || Z < 1 || Y < 1 || X < 1) return null;
  const voxelCount = Z * Y * X;
  if (!Number.isSafeInteger(voxelCount) || voxelCount > MAX_VOXELS) return null;
  if (s.slices.some((sl) => !sl || sl.length !== Y * X)) return null;

  const vol = new Int16Array(voxelCount);
  let o = 0;
  for (let z = 0; z < Z; z++) {
    const sl = s.slices[z];
    for (let i = 0; i < sl.length; i++) {
      const v = sl[i];
      // Geçersiz değerleri veya int16 aralığı dışını sessizce 0/kırpma yapma.
      // Mevcut protokol kesirli değerleri hâlâ en yakın tamsayıya yuvarlar.
      if (!Number.isFinite(v) || v < -32768 || v > 32767) return null;
      vol[o++] = Math.round(v);
    }
  }

  // Kesit aralığı: slicePositions > sliceSpacing > sliceThickness (deep scan ile aynı sıra).
  const dz = Math.abs((s.slicePositions?.[1] ?? 0) - (s.slicePositions?.[0] ?? 0)) || s.sliceSpacing || s.sliceThickness || 1;
  const dy = s.pixelSpacing > 0 ? s.pixelSpacing : 1;
  const dx = s.pixelSpacingX && s.pixelSpacingX > 0 ? s.pixelSpacingX : dy;

  const raw = new Uint8Array(vol.buffer, vol.byteOffset, vol.byteLength);
  const bytes = await new Promise<Uint8Array>((resolve, reject) => {
    gzip(raw, (err, out) => (err ? reject(err) : resolve(out)));
  });
  return { bytes, dims: [Z, Y, X], spacing: [dz, dy, dx] };
}

export interface KneeScanOutput {
  /** Z*Y*X boyutunda etiket hacmi (0 arka plan, 1..9 KNEE_STRUCTURES). */
  labels: Uint8Array;
  dims: [number, number, number];
  /** İşçiye gönderilen yuvarlanmış aralıklar; fiziksel doğrulama değildir. */
  spacing: [number, number, number];
  elapsedMs: number;
  model: string;
}

/**
 * Seriyi yerel AI worker'a gönderir ve 9 yapının maske etiketlerini döndürür.
 * Ağ hatası / worker kapalı / model kurulu değilse hata fırlatır (çağıran akış devam eder).
 */
export async function kneeScan(s: SeriesData, signal?: AbortSignal): Promise<KneeScanOutput> {
  // GitHub Pages (NEXT_PUBLIC_STATIC_DEMO) derlemesinde /api/* yoktur.
  if (process.env.NEXT_PUBLIC_STATIC_DEMO === "true") {
    throw new Error(
      "statik web sürümünde yerel derin AI modeli çalışmaz — diz segmentasyonu için Windows (ai-worker) veya Docker/Render sürümünü kullanın",
    );
  }
  signal?.throwIfAborted();
  const packed = await packMrVolume(s);
  // Paketleme başlatılmışsa sıkıştırma tamamlanabilir; iptal edilmişse ağ isteği açma.
  signal?.throwIfAborted();
  if (!packed) throw new Error("MR hacmi paketlenemedi (geçersiz boyut veya sonlu olmayan/int16 aralığı dışı piksel)");

  const spacingHeader = packed.spacing.map((v) => v.toFixed(4)).join(",");
  const wireSpacing = spacingHeader.split(",").map(Number);
  if (wireSpacing.some((v) => !Number.isFinite(v) || v <= 0) || !/^\d+\.\d{4},\d+\.\d{4},\d+\.\d{4}$/.test(spacingHeader)) {
    throw new Error("işçiye gönderilecek voksel aralığı geçersiz");
  }

  const requestController = new AbortController();
  const forwardAbort = () => requestController.abort(signal?.reason);
  signal?.addEventListener("abort", forwardAbort, { once: true });
  // Kullanıcı iptali verildiğinde de 25 dakikalık ağ süresi korunur.
  const timer = setTimeout(() => requestController.abort(new DOMException("Diz isteği zaman aşımına uğradı", "TimeoutError")), 1_500_000);
  try {
    if (signal?.aborted) forwardAbort();
    const res = await fetch("/api/deep-scan?protocol=knee", {
      method: "POST",
      headers: {
        "Content-Type": "application/octet-stream",
        "X-Dims": packed.dims.join(","),
        "X-Spacing": spacingHeader,
        "X-Protocol": "knee",
      },
      body: packed.bytes.buffer as ArrayBuffer, // fflate taze tampon döndürür
      signal: requestController.signal, // nnU-Net CPU'da dk'lar sürebilir
    });
    requestController.signal.throwIfAborted();
    if (!res.ok) {
      const data = (await res.json().catch(() => null)) as { error?: string } | null;
      requestController.signal.throwIfAborted();
      throw new Error(data?.error ?? `yerel AI worker hatası (${res.status})`);
    }
    // Worker başlığının eksik, kısmi veya aynı çarpımlı farklı eksenleri sessizce
    // kabul edilmemeli. Eşit boyutlar fiziksel hizalama kanıtı değildir.
    const dimsHeader = res.headers.get("x-dims");
    if (!dimsHeader || !/^\d+,\d+,\d+$/.test(dimsHeader)) {
      throw new Error("worker boyut başlığı eksik veya geçersiz (Z,Y,X bekleniyor)");
    }
    const parsedDims = dimsHeader.split(",").map(Number);
    if (parsedDims.some((n, i) => !Number.isSafeInteger(n) || n < 1 || n !== packed.dims[i])) {
      throw new Error("worker maske boyutları girdiyle uyuşmuyor");
    }
    const dims = packed.dims;
    const labels = await decodeKneeMask(res, dims[0] * dims[1] * dims[2]);
    requestController.signal.throwIfAborted();
    return {
      labels,
      dims,
      spacing: [wireSpacing[0], wireSpacing[1], wireSpacing[2]],
      elapsedMs: Number(res.headers.get("x-elapsed-ms")) || 0,
      model: "nnU-Net Knee MRI (aagatti/nnunet_knee, MIT)",
    };
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", forwardAbort);
  }
}

/** Etiket hacmini yapı başına binary SegMask'lara böler (boş yapılar dahil edilmez). */
export function splitKneeLabels(labels: Uint8Array, dims: [number, number, number]): Map<number, SegMask> {
  const [Z, Y, X] = dims;
  const out = new Map<number, SegMask>();
  for (const st of KNEE_STRUCTURES) out.set(st.id, { slices: new Map(), width: X, height: Y });
  for (let z = 0; z < Z; z++) {
    const base = z * Y * X;
    const perLabel = new Map<number, Uint8Array>();
    for (let i = 0; i < Y * X; i++) {
      const v = labels[base + i];
      if (v === 0 || v > 9) continue;
      let m = perLabel.get(v);
      if (!m) { m = new Uint8Array(Y * X); perLabel.set(v, m); }
      m[i] = 1;
    }
    for (const [label, sliceMask] of perLabel) {
      out.get(label)!.slices.set(z, sliceMask);
    }
  }
  return out;
}

export interface KneeVolumeStat {
  id: number;
  label: string;
  voxels: number;
  ml: number;
  /** En az bir dolu voxeli olan dilim sayısı */
  slices: number;
}

/** Teknik sayısal denetim; aralıkların fiziksel olarak doğru olduğunu doğrulamaz. */
function kneeVoxelVolumeMm3(spacing: [number, number, number]): number {
  if (spacing.length !== 3 || [spacing[0], spacing[1], spacing[2]].some((v) => !Number.isFinite(v) || v <= 0)) {
    throw new Error("Hacim hesabı için üç pozitif sonlu aralık gerekli");
  }
  const mm3 = spacing[0] * spacing[1] * spacing[2];
  if (!Number.isFinite(mm3) || mm3 <= 0) throw new Error("Voksel hacmi hesaplanamıyor");
  return mm3;
}

/** Voksel × voksel hacmi → tahmini mL. spacing [dz, dy, dx] (mm). */
export function kneeVolumeStats(masks: Map<number, SegMask>, spacing: [number, number, number]): KneeVolumeStat[] {
  const mm3 = kneeVoxelVolumeMm3(spacing);
  return KNEE_STRUCTURES.map((st) => {
    let voxels = 0;
    const m = masks.get(st.id);
    let slices = 0;
    if (m) {
      for (const slice of m.slices.values()) {
        let any = 0;
        for (let i = 0; i < slice.length; i++) { if (slice[i]) { voxels++; any = 1; } }
        slices += any;
      }
    }
    const ml = (voxels * mm3) / 1000;
    if (!Number.isFinite(ml) || (voxels > 0 && ml === 0)) throw new Error("Yapı hacmi hesaplanamıyor");
    return { id: st.id, label: st.tr, voxels, ml, slices };
  });
}

/** Rapor/akış satırı — araştırma amaçlı etiketi zorunlu olarak içerir. */
export function kneeSegSummaryText(stats: KneeVolumeStat[], meta: { elapsedMs: number; model: string; spacing: [number, number, number] }): string {
  kneeVoxelVolumeMm3(meta.spacing);
  if (meta.spacing.some((v) => Number(v.toFixed(4)) !== v)) throw new Error("Rapor aralığı gönderilen dört ondalıklı değer olmalı");
  const lines = [
    "DİZ MR SEGMENTASYONU — nnU-Net Knee MRI (araştırma amaçlı; yırtık tanısı KONULMAZ; klinik karar için kullanılamaz):",
  ];
  lines.push(`  Gönderilen aralık (z, y, x): ${meta.spacing.map((v) => v.toFixed(4)).join(", ")} mm (kaynak geometri doğrulanmadı).`);
  for (const st of stats) {
    lines.push(`  ${st.label}: tahmini ${st.ml.toFixed(2)} mL (${st.voxels} voksel, ${st.slices} kesitte)`);
  }
  lines.push("  UYARI: Fiziksel geometri ve maske hizalaması doğrulanmadı; konum ve hacim hatalı olabilir.");
  lines.push(`  Model: ${meta.model} · süre: ${(meta.elapsedMs / 1000).toFixed(1)} sn · Dice kendini bildirilen ≈ 0,84 (menisküs) / 0,906 (ortalama); prospektif doğrulama YOK.`);
  return lines.join("\n");
}
