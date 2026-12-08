/**
 * Piksel tabanlı kalsiyum tespiti (a-calcium).
 *
 * Amaç: hekimin elle girdiği "HU + alan" tablosunu **gerçek piksellerden** üretmek.
 * Görüntü serisi üzerinde HU eşiği (≥130) + 8-komşuluk bağlantı analizi çalışır,
 * her odak için alan (mm²), tepe HU, Agatston ağırlığı ve skor hesaplanır; sonuç
 * `structuredReport.agatston()` ile **aynı** kategori/öneri eşiklerinden geçirilir.
 *
 * SINIRLAR (bilinçli):
 * - Eğitilmiş segmentasyon modeli YOK; eşik + bağlantı sezgiseli kullanılır.
 * - Damar merkez çizgisi takibi YOK; atama kullanıcı ROI kutusundan gelir.
 * - DEXA korelasyonu YOK; trabeküler HU kategorisi ayrı panelde kalır.
 * - Skor kesit kalınlığına duyarlıdır (klasik Agatston yöntemi).
 */
import { agatston, agatstonWeight, type CalciumLesion } from "./structuredReport";

/** Agatston eşiği: ≥130 HU kalsifikasyon sayılır. */
export const CALCIUM_THRESHOLD_HU = 130;
/** Skora girmeyen en küçük odak: 1 mm² altındaki gürültü. */
export const MIN_LESION_MM2 = 1;
/** Bu HU üzerindeki odaklar için kontrast/stent uyarısı verilir. */
export const HIGH_HU_WARN = 600;
/** Varsayılan kenar şeridi: gövde/rib artefaktı sayılan pikseller. */
export const DEFAULT_EDGE_MARGIN_PX = 2;

export type CalciumVessel = "LM" | "LAD" | "LCx" | "RCA" | "diger";

export interface BoxRoi {
  /** Sol üst köşe (piksel, kapsayıcı). */
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface CalciumScanInput {
  /** Kesit başına `width * height` uzunluğunda HU dizisi. */
  slices: ArrayLike<number>[];
  width: number;
  height: number;
  /** [satır aralığı (mm), kolon aralığı (mm)]. */
  pixelSpacingMm: [number, number];
  sliceThicknessMm: number;
  /** Damar başına in-plane ROI. Verilmezse tüm kesit taranır ("diger"). */
  rois?: Partial<Record<"LM" | "LAD" | "LCx" | "RCA", BoxRoi>>;
  /** Gövde dışı pikselleri dışlayan maske (true = gövde içi). */
  bodyMask?: (z: number, y: number, x: number) => boolean;
  edgeMarginPx?: number;
  /** Yalnız bu kesit aralığı (kapsayıcı) taranır; verilmezse tüm seri. */
  sliceRange?: { from: number; to: number };
}

export interface CalciumLesionDetail {
  z: number;
  vessel: CalciumVessel;
  pxCount: number;
  areaMm2: number;
  volumeMm3: number;
  peakHu: number;
  weight: number;
  score: number;
  centroid: { x: number; y: number };
}

export interface CalciumScanResult {
  total: number;
  perVessel: Record<string, number>;
  category: string;
  advice: string;
  lesions: CalciumLesionDetail[];
  /** `agatston()` girdisi olarak üretilen lezyon listesi (damar, tepe HU, alan). */
  scored: CalciumLesion[];
  slicesScanned: number;
  excluded: { small: number; edge: number };
  volumeMm3: number;
  warnings: string[];
  basis: string;
}

const VESSEL_KEYS = ["LM", "LAD", "LCx", "RCA"] as const;

/** Merkez tabanlı ROI kutusu: mm cinsinden genişlik/yükseklik. */
export function centerBoxRoi(
  width: number,
  height: number,
  sizeMm: { w: number; h: number },
  pixelSpacingMm: [number, number],
  center?: { x: number; y: number },
): BoxRoi {
  const sx = pixelSpacingMm[1] > 0 ? pixelSpacingMm[1] : 1;
  const sy = pixelSpacingMm[0] > 0 ? pixelSpacingMm[0] : 1;
  const cx = clampInt(center?.x ?? width / 2, 0, width);
  const cy = clampInt(center?.y ?? height / 2, 0, height);
  const w = Math.max(1, Math.min(width, Math.round(sizeMm.w / sx)));
  const h = Math.max(1, Math.min(height, Math.round(sizeMm.h / sy)));
  const x = clampInt(cx - Math.floor(w / 2), 0, Math.max(0, width - w));
  const y = clampInt(cy - Math.floor(h / 2), 0, Math.max(0, height - h));
  return { x, y, w, h };
}

function clampInt(v: number, lo: number, hi: number): number {
  const n = Number.isFinite(v) ? Math.round(v) : lo;
  return Math.max(lo, Math.min(hi, n));
}

/**
 * Kesitlerdeki kalsifikasyon odaklarını bulur.
 *
 * 8-komşuluk bağlantı analizi her kesitte ayrı yapılır (klasik Agatston: her
 * kesit kendi tepe HU ağırlığıyla puanlanır). 1 mm² altı odaklar ve kenar
 * şeridine değen odaklar skora girmez, sayıları raporlanır.
 */
export function detectCalciumLesions(input: CalciumScanInput): CalciumScanResult {
  const warnings: string[] = [];
  const empty: CalciumScanResult = {
    total: 0, perVessel: {}, category: "—", advice: "Tarama yapılmadı.", lesions: [], scored: [],
    slicesScanned: 0, excluded: { small: 0, edge: 0 }, volumeMm3: 0, warnings, basis: "tarama yapılmadı",
  };

  const { width, height } = input;
  if (!Array.isArray(input.slices) || input.slices.length === 0 || !(width > 0) || !(height > 0)) {
    warnings.push("Seri/piksel boyutu yetersiz: kalsiyum taraması için en az bir kesit gerekir.");
    return { ...empty, total: 0 };
  }

  const sy = input.pixelSpacingMm?.[0];
  const sx = input.pixelSpacingMm?.[1];
  if (!(sx > 0) || !(sy > 0)) {
    warnings.push("Piksel aralığı (mm) okunamadı: alan mm² hesaplanamaz, skor üretilmedi.");
    return { ...empty };
  }
  const dz = input.sliceThicknessMm > 0 ? input.sliceThicknessMm : 0;
  if (!(dz > 0)) warnings.push("Kesit kalınlığı okunamadı: hacim (mm³) raporlanmaz.");
  else if (Math.abs(dz - 3) > 0.01) warnings.push(`Kesit kalınlığı ${dz.toFixed(1)} mm (klasik Agatston 3.0 mm): skor kalınlığa duyarlıdır, seriler arası karşılaştırmada dikkat.`);

  const from = Math.max(0, Math.floor(input.sliceRange?.from ?? 0));
  const to = Math.min(input.slices.length - 1, Math.floor(input.sliceRange?.to ?? input.slices.length - 1));
  if (to < from) {
    warnings.push("Kesit aralığı boş: taranacak kesit yok.");
    return { ...empty };
  }

  const rois = input.rois ?? {};
  const hasRoi = VESSEL_KEYS.some((k) => rois[k]);
  if (!hasRoi) warnings.push("Damar ROI'si verilmedi: tüm kesit tarandı, odaklar \"diger\" olarak atandı (kaburga/kemik yanlış pozitifi riski yüksek).");

  // Kesit başına aynı ROI geometrisi geçerli: atama tablosu bir kez kurulur.
  const assign = new Uint8Array(width * height); // 0 = ROI dışı, 1..4 = damar+1
  if (hasRoi) {
    VESSEL_KEYS.forEach((key, i) => {
      const r = rois[key];
      if (!r) return;
      const x0 = clampInt(r.x, 0, width - 1);
      const y0 = clampInt(r.y, 0, height - 1);
      const x1 = Math.min(width - 1, x0 + Math.max(1, Math.round(r.w)) - 1);
      const y1 = Math.min(height - 1, y0 + Math.max(1, Math.round(r.h)) - 1);
      for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) assign[y * width + x] = i + 1;
    });
  }
  const vesselOf = (x: number, y: number): CalciumVessel => {
    if (!hasRoi) return "diger";
    const v = assign[y * width + x];
    return v === 0 ? "diger" : VESSEL_KEYS[v - 1];
  };
  const inRoi = (x: number, y: number): boolean => (hasRoi ? assign[y * width + x] !== 0 : true);

  const margin = Math.max(0, Math.floor(input.edgeMarginPx ?? DEFAULT_EDGE_MARGIN_PX));
  const details: CalciumLesionDetail[] = [];
  const scored: CalciumLesion[] = [];
  const excluded = { small: 0, edge: 0 };
  const visited = new Uint8Array(width * height);
  const queue = new Int32Array(width * height);
  const areaPerPx = sx * sy;

  for (let z = from; z <= to; z++) {
    const sl = input.slices[z];
    if (!sl || sl.length < width * height) {
      warnings.push(`Kesit ${z} eksik/kısa: atlandı.`);
      continue;
    }
    visited.fill(0);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const idx = y * width + x;
        if (visited[idx]) continue;
        const v = sl[idx];
        if (!(v >= CALCIUM_THRESHOLD_HU)) continue;
        if (!inRoi(x, y)) { visited[idx] = 1; continue; }
        if (input.bodyMask && !input.bodyMask(z, y, x)) { visited[idx] = 1; continue; }

        // BFS: 8-komşuluk, aynı ROI içinde kalır.
        let head = 0; let tail = 0;
        queue[tail++] = idx;
        visited[idx] = 1;
        let px = 0; let peak = -Infinity; let sumX = 0; let sumY = 0;
        let minX = x; let maxX = x; let minY = y; let maxY = y;
        while (head < tail) {
          const cur = queue[head++];
          const cy = Math.floor(cur / width);
          const cx = cur - cy * width;
          px++;
          const hu = sl[cur];
          if (hu > peak) peak = hu;
          sumX += cx; sumY += cy;
          if (cx < minX) minX = cx; if (cx > maxX) maxX = cx;
          if (cy < minY) minY = cy; if (cy > maxY) maxY = cy;
          for (let dy = -1; dy <= 1; dy++) {
            const ny = cy + dy;
            if (ny < 0 || ny >= height) continue;
            for (let dx = -1; dx <= 1; dx++) {
              if (dx === 0 && dy === 0) continue;
              const nx = cx + dx;
              if (nx < 0 || nx >= width) continue;
              const nIdx = ny * width + nx;
              if (visited[nIdx]) continue;
              if (!(sl[nIdx] >= CALCIUM_THRESHOLD_HU)) continue;
              if (!inRoi(nx, ny)) continue;
              if (input.bodyMask && !input.bodyMask(z, ny, nx)) continue;
              visited[nIdx] = 1;
              queue[tail++] = nIdx;
            }
          }
        }

        const areaMm2 = px * areaPerPx;
        const touchesEdge = margin > 0 && (minX < margin || minY < margin || maxX >= width - margin || maxY >= height - margin);
        if (areaMm2 < MIN_LESION_MM2) { excluded.small++; continue; }
        if (touchesEdge) { excluded.edge++; continue; }
        const weight = agatstonWeight(peak) ?? 1;
        const vessel = vesselOf(Math.round(sumX / px), Math.round(sumY / px));
        const detail: CalciumLesionDetail = {
          z, vessel, pxCount: px, areaMm2: Math.round(areaMm2 * 100) / 100,
          volumeMm3: Math.round(areaMm2 * dz * 100) / 100, peakHu: Math.round(peak),
          weight, score: Math.round(areaMm2 * weight),
          centroid: { x: Math.round(sumX / px), y: Math.round(sumY / px) },
        };
        details.push(detail);
        scored.push({ vessel, peakHu: peak, areaMm2 });
      }
    }
  }

  const agg = agatston(scored);
  const highHu = details.filter((l) => l.peakHu >= HIGH_HU_WARN);
  if (highHu.length > 0) {
    warnings.push(`Tepe HU ≥ ${HIGH_HU_WARN} olan ${highHu.length} odak: kontrast, stent veya cerrahi materyal olabilir; skoru kontrastsız seride doğrulayın.`);
  }
  if (details.length === 0 && warnings.length === 0) {
    warnings.push("Eşik üstünde skorlanabilir odak bulunmadı (≥130 HU, ≥1 mm²).");
  }
  if (excluded.edge > 0) warnings.push(`Gövde/kenar şeridine değen ${excluded.edge} odak skora katılmadı (kaburga-kemik ayrımı yapılmadı).`);
  if (excluded.small > 0) warnings.push(`1 mm² altındaki ${excluded.small} odak gürültü sayıldı.`);

  const vesselText = Object.keys(agg.perVessel).length
    ? VESSEL_KEYS.filter((v) => agg.perVessel[v]).map((v) => `${v} ${agg.perVessel[v]}`).join(", ")
    : "atfedilebilir damar yok";
  const volumeMm3 = Math.round(details.reduce((s, l) => s + l.volumeMm3, 0) * 10) / 10;

  return {
    total: agg.total,
    perVessel: agg.perVessel,
    category: agg.category,
    advice: agg.advice,
    lesions: details,
    scored,
    slicesScanned: Math.max(0, to - from + 1),
    excluded,
    volumeMm3,
    warnings,
    basis: `${details.length} odak (≥${CALCIUM_THRESHOLD_HU} HU, ≥${MIN_LESION_MM2} mm²); ${vesselText}; kesit ${dz > 0 ? dz.toFixed(1) : "?"} mm`,
  };
}

/** Rapora eklenecek Türkçe özet satırı. */
export function calciumScanReportLine(r: CalciumScanResult, opts?: { vesselLabel?: string }): string {
  const v = opts?.vesselLabel ? ` [${opts.vesselLabel}]` : "";
  const detail = Object.keys(r.perVessel).length
    ? VESSEL_KEYS.filter((k) => r.perVessel[k]).map((k) => `${k} ${r.perVessel[k]}`).join(", ")
    : "damar bazında atama yok";
  return `Koroner kalsiyum (piksel tabanlı Agatston)${v}: ${r.total} — ${r.category}. ${r.basis}; ${detail}. ` +
    `Eşik + bağlantı analiziyle otomatik ölçüm; damar ataması ROI kutusuna dayanır, hekim doğrulaması gerekir.`;
}
