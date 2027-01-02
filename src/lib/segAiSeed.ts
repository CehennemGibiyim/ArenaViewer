/**
 * AI tohumlama — model çıktısını segmentasyon maskesinin **başlangıç önerisine**
 * çevirir (c-seg-rtstruct kalanı).
 *
 * Neden ayrı modül: segmentasyon editöründe hekimin sıfırdan boyaması yerine
 * modelin ürettiği maskeyi/kutuyu tohum olarak almak zaman kazandırır, ama
 * **klinik sorumluluk** hekimde kalır. Bu modül üç şeyi zorunlu kılar:
 *
 *  1. **Doğrulama:** model maskesi hedef maskenin boyutlarıyla birebir
 *     eşleşmeli; RLE çözümü piksel sayısını tutmalı (sessiz kırpma yok).
 *  2. **Köken kaydı:** hangi model, hangi sürüm, hangi güven, ne zaman.
 *  3. **Onay kapısı:** onaylanmamış AI tohumu dışa aktarılamaz
 *     (`aiSeedExportGate`); `confirmAiSeed` hekim/kullanıcı imzasını ekler.
 *
 * Model ağırlıkları bu depoda değildir: maskeyi üreten servis/kurum modeli
 * dışarıdadır, bu modül onun çıktısını (RLE maske ya da kutu + HU penceresi)
 * güvenle içeri alır.
 *
 * SINIR: tohum **hekim düzenlemesine açıktır** ve tek başına tanı aracı
 * değildir; kutu tohumu basit bağlantılı-bölge büyütmedir, eğitilmiş piksel
 * segmentasyonu değildir.
 */
import { growRegion, SEG_LABEL_MAX, type SegMask } from "./segmentation";

export const AI_SEED_FORMAT = "atikviewer-ai-seed/v1";

export interface RleSliceInput {
  /** Kesit indeksi (0 tabanlı). */
  slice: number;
  /** DICOM tarzı RLE: virgülle ayrılmış koşu uzunlukları, **ilk koşu sıfır**. */
  rle: string;
}

export interface ModelMaskInput {
  width: number;
  height: number;
  slices: RleSliceInput[];
  modelId?: string;
  modelVersion?: string;
  confidence?: number;
  /**
   * Üreticinin bildirdiği segment/ROI etiketi (kurum sözlüğündeki ad).
   * Köken kaydına yazılır ve editör segment adına yansır; verilmezse kayıt
   * `null` olur (uydurma etiket basılmaz). Verilirse boş olamaz, en çok
   * SEG_LABEL_MAX karakter.
   */
  segmentLabel?: string;
}

export interface BoxSeedInput {
  slice: number;
  box: { x: number; y: number; w: number; h: number };
  /** Kesitin HU değerleri (width×height). */
  hu: ArrayLike<number>;
  /** Bölge büyütme penceresi (HU). */
  lo: number;
  hi: number;
  modelId?: string;
  modelVersion?: string;
  confidence?: number;
}

export interface SeedProvenance {
  format: typeof AI_SEED_FORMAT;
  /** Tohumun kaynağı: model maskesi mi, model kutusu + eşik mi. */
  source: "model-mask" | "model-box";
  modelId: string;
  modelVersion: string;
  /** 0…1; model vermediyse `null` (uydurulmaz). */
  confidence: number | null;
  /** Üreticinin bildirdiği segment etiketi; belirtilmediyse `null`. */
  segmentLabel: string | null;
  createdAt: string;
  /** Hekim onayı (yoksa dışa aktarım kapalıdır). */
  confirmedAt: string | null;
  confirmedBy: string | null;
}

/**
 * DICOM tarzı RLE kodlama: koşular sırayla sıfırla başlar (0, 1, 0, 1…).
 * Boş maske `"<uzunluk>"` üretir (tek sıfır koşusu) — geçerli ve kayıpsızdır.
 */
export function packRle(mask: Uint8Array): string {
  if (!mask.length) return "0";
  const runs: number[] = [];
  let current = 0;
  let count = 0;
  for (let i = 0; i < mask.length; i++) {
    const bit = mask[i] ? 1 : 0;
    if (bit === current) {
      count++;
      continue;
    }
    runs.push(count);
    current = bit;
    count = 1;
  }
  runs.push(count);
  return runs.join(",");
}

/** RLE çözümü; toplam uzunluk tutmazsa `null` (kırpma/uydurma yok). */
export function unpackRle(rle: string, length: number): Uint8Array | null {
  const parts = String(rle ?? "").split(/[,\s]+/).filter((p) => p !== "");
  if (!parts.length) return null;
  const runs: number[] = [];
  for (const p of parts) {
    if (!/^\d+$/.test(p)) return null;
    const n = Number(p);
    if (!Number.isSafeInteger(n)) return null;
    runs.push(n);
  }
  const total = runs.reduce((a, b) => a + b, 0);
  if (total !== length) return null;
  const out = new Uint8Array(length);
  let pos = 0;
  for (let r = 0; r < runs.length; r++) {
    if (r % 2 === 1) out.fill(1, pos, pos + runs[r]);
    pos += runs[r];
  }
  return out;
}

function provenance(
  input: { modelId?: string; modelVersion?: string; confidence?: number; segmentLabel?: string },
  source: SeedProvenance["source"],
  now: string,
): SeedProvenance {
  const confidence = typeof input.confidence === "number" && Number.isFinite(input.confidence)
    ? Math.min(1, Math.max(0, input.confidence))
    : null;
  const lbl = typeof input.segmentLabel === "string" ? input.segmentLabel.trim() : "";
  return {
    format: AI_SEED_FORMAT,
    source,
    modelId: String(input.modelId ?? "bilinmeyen").slice(0, 120),
    modelVersion: String(input.modelVersion ?? "bilinmeyen").slice(0, 60),
    confidence,
    segmentLabel: lbl ? lbl.slice(0, SEG_LABEL_MAX) : null,
    createdAt: now,
    confirmedAt: null,
    confirmedBy: null,
  };
}

export interface SeedResult {
  /** Maskeye eklenen piksel sayısı. */
  added: number;
  /** Dokunulan kesit sayısı. */
  slices: number;
  provenance?: SeedProvenance;
  error?: string;
}

/**
 * Model maskesini (RLE) mevcut maskeye **birleştirir** (OR): hekimin elle
 * çizdiği pikseller korunur. `replace: true` yalnız gelen kesitleri sıfırlar.
 */
export function seedFromModelMask(
  target: SegMask,
  input: ModelMaskInput,
  opts: { replace?: boolean; now?: string } = {},
): SeedResult {
  if (!input || !Number.isInteger(input.width) || !Number.isInteger(input.height) || input.width <= 0 || input.height <= 0) {
    return { added: 0, slices: 0, error: "Model maskesi geçersiz (width/height)" };
  }
  if (input.width !== target.width || input.height !== target.height) {
    return {
      added: 0, slices: 0,
      error: `Model maskesi boyutu seriyle uyuşmuyor (model ${input.width}×${input.height}, seri ${target.width}×${target.height})`,
    };
  }
  if (!Array.isArray(input.slices) || input.slices.length === 0) {
    return { added: 0, slices: 0, error: "Model maskesi boş (kesit yok)" };
  }
  const px = target.width * target.height;
  const decoded: { slice: number; data: Uint8Array }[] = [];
  for (const s of input.slices) {
    if (!Number.isInteger(s.slice)) return { added: 0, slices: 0, error: `Kesit indeksi geçersiz: ${s.slice}` };
    const data = unpackRle(s.rle, px);
    if (!data) return { added: 0, slices: 0, error: `RLE çözülemedi ya da uzunluk tutmuyor (kesit ${s.slice})` };
    decoded.push({ slice: s.slice, data });
  }
  // Segment etiketi verildiyse geçerli olmalı; sessizce yok sayılmaz (köken kaydı yalan söylemesin).
  if (input.segmentLabel !== undefined) {
    const lbl = typeof input.segmentLabel === "string" ? input.segmentLabel.trim() : "";
    if (!lbl || lbl.length > SEG_LABEL_MAX) {
      return { added: 0, slices: 0, error: `segmentLabel geçersiz (boş olamaz, en çok ${SEG_LABEL_MAX} karakter).` };
    }
  }
  let added = 0;
  let slices = 0;
  for (const { slice, data } of decoded) {
    let cur = target.slices.get(slice);
    if (!cur || opts.replace) {
      cur = new Uint8Array(px);
      target.slices.set(slice, cur);
    }
    let touched = false;
    for (let i = 0; i < px; i++) {
      if (data[i] && !cur[i]) {
        cur[i] = 1;
        added++;
        touched = true;
      }
    }
    if (touched || opts.replace) slices++;
  }
  return {
    added, slices,
    provenance: provenance(input, "model-mask", opts.now ?? new Date().toISOString()),
  };
}

/**
 * Model **kutusunu** tohuma çevirir: kutu merkezine en yakın eşik-içi pikselden
 * başlayıp kutunun içinde kalan bölgeyi büyütür. Kutu dışına taşmaz.
 */
export function seedFromBox(target: SegMask, input: BoxSeedInput, opts: { now?: string } = {}): SeedResult {
  const px = target.width * target.height;
  if (!Number.isInteger(input.slice) || input.slice < 0) return { added: 0, slices: 0, error: "Kesit indeksi geçersiz" };
  if (input.hu.length !== px) return { added: 0, slices: 0, error: `HU dizisi boyutu uyuşmuyor (${input.hu.length} ≠ ${px})` };
  const b = input.box;
  const x0 = Math.max(0, Math.floor(b.x));
  const y0 = Math.max(0, Math.floor(b.y));
  const x1 = Math.min(target.width - 1, Math.ceil(b.x + b.w) - 1);
  const y1 = Math.min(target.height - 1, Math.ceil(b.y + b.h) - 1);
  if (x1 < x0 || y1 < y0) return { added: 0, slices: 0, error: "Kutu görüntü dışında" };

  const inWindow = (x: number, y: number) => {
    const v = input.hu[y * target.width + x];
    return v >= input.lo && v <= input.hi;
  };
  // Tohum: kutu merkezine en yakın eşik-içi piksel.
  const cx = (x0 + x1) / 2;
  const cy = (y0 + y1) / 2;
  let seed: { x: number; y: number } | null = null;
  let best = Infinity;
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      if (!inWindow(x, y)) continue;
      const d = (x - cx) ** 2 + (y - cy) ** 2;
      if (d < best) {
        best = d;
        seed = { x, y };
      }
    }
  }
  if (!seed) return { added: 0, slices: 0, error: "Kutu içinde eşik aralığında piksel yok" };

  // Kutu sınırlarına kırpılmış geçici maske + mevcut tohum bölgesi.
  const before = target.slices.get(input.slice)?.slice() ?? new Uint8Array(px);
  let cur = target.slices.get(input.slice);
  if (!cur) {
    cur = new Uint8Array(px);
    target.slices.set(input.slice, cur);
  }
  const grown = growRegion(target, input.slice, input.hu, seed, input.lo, input.hi);
  // Kutu dışına taşan pikselleri geri al (model kutusu sınırıdır).
  let added = 0;
  for (let y = 0; y < target.height; y++) {
    for (let x = 0; x < target.width; x++) {
      const i = y * target.width + x;
      if (!cur[i]) continue;
      const outsideBox = x < x0 || x > x1 || y < y0 || y > y1;
      if (outsideBox && !before[i]) cur[i] = 0;
      if (!outsideBox && cur[i] && !before[i]) added++;
    }
  }
  if (!grown) {
    cur.set(before);
    return { added: 0, slices: 0, error: "Tohumdan bölge büyütülemedi" };
  }
  return { added, slices: added ? 1 : 0, provenance: provenance(input, "model-box", opts.now ?? new Date().toISOString()) };
}

/** Panel/günlük için kısa köken satırı (hasta verisi içermez). */
export function aiSeedNote(p: SeedProvenance | null | undefined): string {
  if (!p) return "";
  const conf = p.confidence === null ? "güven belirtilmedi" : `güven ${(p.confidence * 100).toFixed(0)}%`;
  const src = p.source === "model-mask" ? "model maskesi" : "model kutusu + eşik";
  const onay = p.confirmedAt ? `hekim onayı ${p.confirmedAt}${p.confirmedBy ? ` (${p.confirmedBy})` : ""}` : "hekim onayı bekliyor";
  const seg = p.segmentLabel ? `; segment: ${p.segmentLabel}` : "";
  return `AI tohumu — ${src} (${p.modelId} ${p.modelVersion}, ${conf}${seg}); ${onay}`;
}

/** Hekim/kullanıcı onayını işler (yeni nesne; girdi değişmez). */
export function confirmAiSeed(p: SeedProvenance, user: string, at = new Date().toISOString()): SeedProvenance {
  return { ...p, confirmedAt: at, confirmedBy: String(user ?? "").slice(0, 120) || "bilinmeyen" };
}

export function isAiSeedConfirmed(p: SeedProvenance | null | undefined): boolean {
  return Boolean(p?.confirmedAt);
}

/**
 * Dışa aktarım kapısı: onaylanmamış AI tohumu varsa yayın **engellenir**.
 * Elle çizilmiş maskelerde (kayıt yok) kapı açıktır.
 */
export function aiSeedExportGate(seeds: readonly (SeedProvenance | null | undefined)[]): { allowed: boolean; reason: string } {
  const pending = seeds.filter((s): s is SeedProvenance => Boolean(s) && !isAiSeedConfirmed(s));
  if (!pending.length) return { allowed: true, reason: "" };
  const models = [...new Set(pending.map((p) => `${p.modelId} ${p.modelVersion}`))].join(", ");
  return {
    allowed: false,
    reason: `AI tohumu hekim onayı bekliyor (${models}); onaylanmadan DICOM SEG/RTSTRUCT dışa aktarılamaz.`,
  };
}
