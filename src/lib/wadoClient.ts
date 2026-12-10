/**
 * İstemci tarafı kare getirme + önbellek (e-wado-frame).
 *
 * Kullanım amacı: büyük çalışmalarda sunucudan tek seferde tüm instance
 * indirmek yerine, kaydırıcı hareket ettikçe YALNIZ görünen kareleri istemek
 * (kademeli getirme). Önbellek sınırlıdır (LRU benzeri) ve istekler
 * `AbortController` ile iptal edilebilir.
 */

import { decodeInlineBinary, extractPixelSource } from "./bulkdata";

export interface FrameKey {
  studyUid: string;
  seriesUid: string;
  sopUid: string;
}

export interface FrameRequest extends FrameKey {
  /** 1 tabanlı kare numaraları */
  frames: number[];
}

/** Önbellekte tutulacak azami kare sayısı (bellek koruması). */
export const FRAME_CACHE_MAX = 240;

const keyOf = (k: FrameKey, frame: number) => `${k.studyUid}|${k.seriesUid}|${k.sopUid}|${frame}`;

/** Basit LRU kare önbelleği. */
export class FrameCache {
  private map = new Map<string, Uint8Array>();
  constructor(private max = FRAME_CACHE_MAX) {}
  get size() {
    return this.map.size;
  }
  has(k: FrameKey, frame: number) {
    return this.map.has(keyOf(k, frame));
  }
  get(k: FrameKey, frame: number): Uint8Array | undefined {
    const key = keyOf(k, frame);
    const v = this.map.get(key);
    if (v) {
      // Dokunma sırasını güncelle (en son kullanılan sona)
      this.map.delete(key);
      this.map.set(key, v);
    }
    return v;
  }
  set(k: FrameKey, frame: number, data: Uint8Array) {
    const key = keyOf(k, frame);
    this.map.delete(key);
    this.map.set(key, data);
    while (this.map.size > this.max) {
      const oldest = this.map.keys().next().value;
      if (oldest === undefined) break;
      this.map.delete(oldest);
    }
  }
  clear() {
    this.map.clear();
  }
}

/** Kare numaralarını gruplara böler (tek istekte en fazla `size`). */
export function chunkFrames(frames: number[], size = 12): number[][] {
  const uniq = [...new Set(frames.filter((f) => Number.isInteger(f) && f > 0))].sort((a, b) => a - b);
  const out: number[][] = [];
  for (let i = 0; i < uniq.length; i += size) out.push(uniq.slice(i, i + size));
  return out;
}

/**
 * Sunucudan dönen parçaları istenen karelere **yalnız sayı tutuyorsa** eşler.
 *
 * Neden: `parça[i] → istenen[i]` eşlemesi, sunucu eksik/fazla parça döndürdüğünde
 * kesitleri kaydırır ve yanlış kareyi doğru sanmaya yol açar. Sayı tutmuyorsa
 * `null` döner; çağıran tüm grubu başarısız saymalıdır (sessiz kayma yok).
 */
export function assignFrameParts(
  requested: readonly number[],
  parts: readonly { data?: string }[],
): { frame: number; data: string }[] | null {
  if (parts.length !== requested.length) return null;
  return requested.map((frame, i) => ({ frame, data: parts[i]?.data ?? "" }));
}

/**
 * Eksik kareleri sunucudan ister. Önbellekte olanlar atlanır.
 * `accept` ile sıkıştırılmış aktarım istenebilir (JPEG/JPEG-LS/JPEG2000).
 */
export async function fetchFrames(
  req: FrameRequest,
  cache: FrameCache,
  opts: { accept?: string; signal?: AbortSignal; baseUrl?: string } = {},
): Promise<{ loaded: number[]; failed: number[] }> {
  const missing = req.frames.filter((f) => !cache.has(req, f));
  const loaded: number[] = [];
  const failed: number[] = [];
  for (const group of chunkFrames(missing)) {
    const q = new URLSearchParams({ seriesUid: req.seriesUid, sopUid: req.sopUid, frames: group.join(",") });
    if (opts.accept) q.set("accept", opts.accept);
    const base = opts.baseUrl ?? "";
    let res: Response;
    try {
      res = await fetch(`${base}/api/pacs/frames?studyUid=${encodeURIComponent(req.studyUid)}&${q}`, { signal: opts.signal });
    } catch {
      failed.push(...group);
      continue;
    }
    if (!res.ok) {
      failed.push(...group);
      continue;
    }
    const body = (await res.json().catch(() => null)) as { frames?: { data?: string }[] } | null;
    const mapped = assignFrameParts(group, body?.frames ?? []);
    if (!mapped) {
      // Sayı uyuşmuyor: hangi parçanın hangi kare olduğu kanıtlanamaz → grup başarısız.
      failed.push(...group);
      continue;
    }
    for (const { frame, data } of mapped) {
      if (!data) { failed.push(frame); continue; }
      const bin = typeof atob === "function" ? atob(data) : Buffer.from(data, "base64").toString("binary");
      cache.set(req, frame, Uint8Array.from(bin, (c) => c.charCodeAt(0)));
      loaded.push(frame);
    }
  }
  return { loaded, failed };
}

export interface PixelDataResult {
  bytes: Uint8Array;
  source: "inline" | "bulkdata";
  vr: string;
}

/**
 * metadata içinden piksel verisini getirir (OHIF uyumu):
 *  - PixelData BulkDataURI ise `/api/pacs/bulkdata` vekilinden indirilir
 *    (vekil, URI'nin PACS ile aynı sunucuda olduğunu doğrular — diğer adreslere istek yapılmaz);
 *  - InlineBinary ise yerelde çözülür;
 *  - aksi hâlde açıklayıcı hata fırlatır.
 */
export async function fetchPixelData(
  metadata: unknown,
  opts: { metadataUrl: string; baseUrl?: string; signal?: AbortSignal },
): Promise<PixelDataResult> {
  const src = extractPixelSource(metadata, opts.metadataUrl);
  if (src.kind === "inline-binary") return { bytes: decodeInlineBinary(src.base64), source: "inline", vr: src.vr };
  if (src.kind === "unsupported") throw new Error(src.reason);
  if (src.kind === "missing") throw new Error("Piksel verisi metadata içinde bulunamadı (7FE0,0010).");
  const base = opts.baseUrl ?? "";
  const res = await fetch(`${base}/api/pacs/bulkdata?uri=${encodeURIComponent(src.uri)}`, { signal: opts.signal });
  if (!res.ok) {
    let msg = `BulkDataURI indirilemedi (${res.status})`;
    try { const d = (await res.json()) as { error?: string }; if (d.error) msg = d.error; } catch { /* gövde JSON değil */ }
    throw new Error(msg);
  }
  return { bytes: new Uint8Array(await res.arrayBuffer()), source: "bulkdata", vr: src.vr };
}

/** Ön getirme penceresi: geçerli kare ±`radius` (sınırlar içinde). */
export function prefetchWindow(current: number, total: number, radius = 2): number[] {
  const out: number[] = [];
  for (let f = current - radius; f <= current + radius; f++) {
    if (f >= 1 && f <= total) out.push(f);
  }
  return out;
}
