/**
 * Bayt bütçeli LRU önbellek (v-perf).
 *
 * Neden: Kare/kesit önbellekleri yalnız **adet** sayısıyla sınırlanıyordu
 * (240 kare). Kare boyutu modaliteye göre 10–50 kat değişir; adet tavanı
 * 1024² serilerde yüzlerce MB tutabilir. Bu çekirdek her girdinin bayt
 * maliyetini muhasebeleştirir ve bütçe (varsa adet tavanıyla birlikte)
 * aşıldığında en eski girdiden itibaren düşürür.
 *
 * Sözleşme:
 *  - `get` dokunma sırasını tazeler; `has` tazelemez (yalnız varlık sorar).
 *  - Az önce yazılan girdi, tek başına bütçeyi aşsa bile **düşürülmez**
 *    (bütçe bir sonraki yazmada uygulanır) — çağıran her zaman kendi
 *    yazdığını okuyabilir; sessiz veri kaybı yok.
 *  - Aynı anahtarın üzerine yazılması bayt muhasebesini düzeltir.
 *  - Sayaçlar (`stats`) kümülatiftir; `clear()` girdileri boşaltır ama
 *    sayaçları sıfırlamaz (gözlem sürekliliği).
 */
import type { Pixels } from "./types";

export interface ByteLruOptions<V> {
  /** Toplam bayt tavanı (0 = sınırsız değil, her şey düşer; pratikte pozitif verin). */
  maxBytes: number;
  /** Adet tavanı (verilmezse yalnız bayt bütçesi). */
  maxEntries?: number;
  /** Girdinin bayt maliyeti. */
  sizeOf: (value: V) => number;
}

export interface ByteLruStats {
  hits: number;
  misses: number;
  evictions: number;
  sets: number;
}

interface Entry<V> { value: V; bytes: number }

export class ByteLruCache<V> {
  private map = new Map<string, Entry<V>>();
  private totalBytes = 0;
  private hits = 0;
  private misses = 0;
  private evictions = 0;
  private sets = 0;

  constructor(private opts: ByteLruOptions<V>) {}

  get size(): number { return this.map.size; }
  get bytes(): number { return this.totalBytes; }

  has(key: string): boolean { return this.map.has(key); }

  get(key: string): V | undefined {
    const e = this.map.get(key);
    if (!e) { this.misses++; return undefined; }
    this.hits++;
    // Dokunma: en son kullanılan sona taşı.
    this.map.delete(key);
    this.map.set(key, e);
    return e.value;
  }

  set(key: string, value: V): void {
    this.sets++;
    const bytes = Math.max(0, Math.floor(this.opts.sizeOf(value)) || 0);
    const prev = this.map.get(key);
    if (prev) {
      this.totalBytes -= prev.bytes;
      this.map.delete(key);
    }
    this.map.set(key, { value, bytes });
    this.totalBytes += bytes;
    this.evict();
  }

  delete(key: string): boolean {
    const e = this.map.get(key);
    if (!e) return false;
    this.map.delete(key);
    this.totalBytes -= e.bytes;
    return true;
  }

  clear(): void {
    this.map.clear();
    this.totalBytes = 0;
  }

  /** Anahtarlar eskiden yeniye (LRU → MRU). */
  keys(): string[] { return [...this.map.keys()]; }

  stats(): ByteLruStats {
    return { hits: this.hits, misses: this.misses, evictions: this.evictions, sets: this.sets };
  }

  private evict(): void {
    const over = () =>
      this.totalBytes > this.opts.maxBytes ||
      (this.opts.maxEntries !== undefined && this.map.size > this.opts.maxEntries);
    // Tek girdi bile bütçeyi aşsa tutulur: az önce yazılan değer çağıranın elindedir.
    while (this.map.size > 1 && over()) {
      const oldest = this.map.keys().next().value;
      if (oldest === undefined) break;
      const e = this.map.get(oldest);
      if (!e) break;
      this.map.delete(oldest);
      this.totalBytes -= e.bytes;
      this.evictions++;
    }
  }
}

/** Bir dizi belleğinin bayt karşılığı (null/undefined 0 sayılır). */
export function arrayBytes(a: { byteLength: number } | null | undefined): number {
  return a ? a.byteLength : 0;
}

/**
 * Serinin kesit bellek toplamı (bayt): gri kesitler + varsa renk (RGBA) kopyaları.
 * Yalnız `byteLength` okur; dizi içeriğine dokunmaz (ucuz muhasebe).
 * Aynı dizi nesnesi birden çok slotta paylaşılıyorsa (seyrek lazy iskelet:
 * dolmamış slotlar tek sıfır diziyi gösterir) yalnız BİR kez sayılır.
 */
export function seriesSliceBytes(
  slices: readonly (Pixels | null | undefined)[],
  rgbaSlices?: readonly (Uint32Array | null | undefined)[] | null,
): number {
  const seen = new Set<unknown>();
  let total = 0;
  const add = (s: { byteLength: number } | null | undefined) => {
    if (!s || seen.has(s)) return;
    seen.add(s);
    total += s.byteLength;
  };
  for (const s of slices) add(s);
  if (rgbaSlices) for (const s of rgbaSlices) add(s);
  return total;
}

/** Bayt sayısını okunur biçime çevirir (KB/MB/GB, tek basamak). */
export function formatMemoryBytes(bytes: number): string {
  const n = Math.max(0, Math.floor(bytes) || 0);
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1).replace(/\.0$/, "")} MB`;
  return `${(n / (1024 * 1024 * 1024)).toFixed(2).replace(/\.?0+$/, "")} GB`;
}
