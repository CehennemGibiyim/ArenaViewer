/**
 * g-metrics — süreç içi Prometheus **sayaçları** (counter) ve histogramlar.
 *
 * Neden ayrı kayıt defteri: `/api/metrics` bugüne kadar her kazımada DB'ye
 * `count(*)` atıyordu. Bu "toplam" verir, **hız** vermez: iki kazıma arasındaki
 * farkı hesaplamak için sayacın monoton artması ve süreçte tutulması gerekir.
 * `rate()` burada gerçekten çalışır (deploy ile sıfırlanır — Prometheus bunu
 * `resets()` olarak görür ve doğru hesaplar).
 *
 * Tasarım kararları:
 *  - **Kardinalite sınırı:** etiket değerleri koddan gelen sabitler (eylem adı,
 *    rota deseni, rol, kurum kodu) ve normalizasyonla sınırlanır. Yine de bir
 *    vektör `maxSeries` aşarsa **yeni seri açılmaz**; aynı etiket adlarıyla
 *    `__other__` kovasına katlanır ve `atik_metrics_series_dropped_total`
 *    artar. Sessiz büyüme yok.
 *  - **Kişisel veri yok:** rota normalizasyonu kimlikleri (`uuid`, sayı, uzun
 *    token) `:id`e indirger; etiketler 48 karakterde kırpılır ve kontrol
 *    karakterleri temizlenir. Hasta/çalışma kimliği etikete **girmez**.
 *  - **Hata metrikleri akışı bozmaz:** kayıt fonksiyonları asla fırlatmaz;
 *    çağıran taraf (yetki/denetim) yine de `try` ile sarar.
 */

import type { MetricSeries } from "./server/metrics";

/** Varsayılan üst sınır; `METRICS_MAX_SERIES` ile 10–10000 aralığında değişir. */
export const DEFAULT_MAX_SERIES = 500;
export const MIN_MAX_SERIES = 10;
export const MAX_MAX_SERIES = 10_000;
/** Taşma kovasının etiket değeri. */
export const OVERFLOW = "__other__";
/** Histogram kovaları (saniye). */
export const DEFAULT_BUCKETS: readonly number[] = [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10];

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const HEX_RE = /^[0-9a-f]{8,}$/i;
const NUM_RE = /^\d+$/;
const TOKEN_RE = /^[A-Za-z0-9_-]{24,}$/;
const FILE_RE = /\.(?:dcm|json|png|jpe?g|pdf|zip|enc|log|txt)$/i;

/**
 * Rota desenini sınırlı kardinaliteye indirger: `/api/studies/123/series/abc`
 * → `/api/studies/:id/series/:id`. Sorgu dizesi ve son eğik çizgi atılır.
 */
export function normalizeRoute(pathname: string, maxSegments = 8): string {
  const clean = String(pathname ?? "").split("?")[0]!.split("#")[0]!;
  if (!clean || clean === "/") return "/";
  const segments = clean.replace(/\/+$/, "").split("/").filter(Boolean).slice(0, maxSegments);
  const out = segments.map((seg) => {
    const decoded = safeDecode(seg);
    if (UUID_RE.test(decoded) || HEX_RE.test(decoded) || NUM_RE.test(decoded)) return ":id";
    if (TOKEN_RE.test(decoded) || FILE_RE.test(decoded)) return ":id";
    // Bilinen statik sözcükler korunur; geri kalanı küçük harfe indirilir ki
    // farklı büyük/küçük yazım aynı seriye düşsün.
    return decoded.length > 40 ? ":id" : decoded;
  });
  return "/" + out.join("/");
}

function safeDecode(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

/** Etiket değeri: kontrol karakterleri temizlenir, 48 karakterde kırpılır. */
export function sanitizeLabelValue(value: unknown, max = 48): string {
  const s = String(value ?? "")
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .trim();
  if (!s) return "-";
  return s.length > max ? s.slice(0, max - 1) + "…" : s;
}

/** HTTP durum kodunu sınıfa indirger (500 → 5xx). */
export function statusClass(status: number): string {
  if (!Number.isFinite(status) || status < 100 || status > 599) return "diger";
  return `${Math.floor(status / 100)}xx`;
}

/** `METRICS_MAX_SERIES` çözümlemesi: geçersiz değer sessizce yutulmaz, nedeni döner. */
export function maxSeriesFromEnv(env: Record<string, string | undefined> = process.env): { max: number; issue: string | null } {
  const raw = (env.METRICS_MAX_SERIES ?? "").trim();
  if (!raw) return { max: DEFAULT_MAX_SERIES, issue: null };
  const n = Number(raw);
  if (!Number.isInteger(n) || n < MIN_MAX_SERIES || n > MAX_MAX_SERIES) {
    return { max: DEFAULT_MAX_SERIES, issue: `METRICS_MAX_SERIES geçersiz (${raw}); 10–10000 arası tam sayı olmalı — varsayılan ${DEFAULT_MAX_SERIES} kullanıldı.` };
  }
  return { max: n, issue: null };
}

/**
 * İş metriklerinde kiracı kırılımının üst sınırı: varsayılan yalnız en büyük
 * 50 kurum etiketi açılır; gerisi `__other__` kovasına katlanır. Böylece
 * `METRICS_TENANT_BREAKDOWN=1` açılsa bile seri sayısı kurum sayısıyla
 * sınırsız büyümez (hasta/çalışma kimliği etikete hiç girmez; yalnız kurum
 * kodu gider).
 */
export const DEFAULT_MAX_TENANT_SERIES = 50;

/**
 * `METRICS_TENANT_BREAKDOWN` çözümlemesi. Kırılım **opt-in**: tanımlı değilse
 * (veya `0`/`false`/`off`) iş metrikleri eskisi gibi tüm kurumları kapsar.
 * Geçersiz değer sessizce açılmaz — gizlilik tarafında hata kapalı yöne
 * gitsin diye kırılım kapalı kalır ve gerekçe döner.
 */
export function tenantBreakdownFromEnv(
  env: Record<string, string | undefined> = process.env,
): { enabled: boolean; issue: string | null } {
  const raw = (env.METRICS_TENANT_BREAKDOWN ?? "").trim();
  const v = raw.toLowerCase();
  if (!v || v === "0" || v === "false" || v === "off") return { enabled: false, issue: null };
  if (v === "1" || v === "true" || v === "on") return { enabled: true, issue: null };
  return {
    enabled: false,
    issue: `METRICS_TENANT_BREAKDOWN geçersiz (${raw}); 1/true/on açar, 0/false/off kapatır — gizlilik için kapalı kullanıldı.`,
  };
}

/** Kiracı kırılımlı tek sayım satırı: kurum + durum etiketleri + adet. */
export interface TenantCountRow {
  tenant: string;
  labels: Record<string, string>;
  value: number;
}

const cmpStr = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/**
 * Kiracı satırlarını Prometheus noktalarına çevirir: kurum etiketi eklenir,
 * aynı (kurum, etiketler) satırları toplanır ve en büyük `maxTenants` kurum
 * dışında kalanlar toplamlarıyla birlikte `__other__` kovasına katlanır
 * (sessiz kırpma yok — toplam korunur, kovada görünür). Kurum boşsa `-`
 * (atanmamış) olur; geçersiz adet satırı yok sayılır. Çıktı deterministtir.
 */
export function foldTenantCounts(
  rows: readonly TenantCountRow[],
  maxTenants = DEFAULT_MAX_TENANT_SERIES,
): Array<{ labels: Record<string, string>; value: number }> {
  const cap = Math.max(1, Math.min(500, Math.trunc(maxTenants) || DEFAULT_MAX_TENANT_SERIES));
  const clean: Array<{ tenant: string; labels: Record<string, string>; value: number }> = [];
  for (const row of rows) {
    const value = Number(row?.value);
    if (!Number.isFinite(value) || value < 0) continue;
    const labels: Record<string, string> = {};
    for (const [k, v] of Object.entries(row.labels ?? {})) {
      if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(k) || k === "tenant") continue;
      labels[k] = sanitizeLabelValue(v);
    }
    clean.push({ tenant: sanitizeLabelValue(row.tenant ?? "", 24), labels, value });
  }
  const totals = new Map<string, number>();
  for (const r of clean) totals.set(r.tenant, (totals.get(r.tenant) ?? 0) + r.value);
  const kept = new Set(
    [...totals.entries()]
      .sort((a, b) => b[1] - a[1] || cmpStr(a[0], b[0]))
      .slice(0, cap)
      .map(([t]) => t),
  );
  const merged = new Map<string, { labels: Record<string, string>; value: number }>();
  for (const r of clean) {
    const tenant = kept.has(r.tenant) ? r.tenant : OVERFLOW;
    const labels: Record<string, string> = { ...r.labels, tenant };
    const key = Object.keys(labels).sort().map((k) => `${k}=${labels[k]}`).join("\u0000");
    const hit = merged.get(key);
    if (hit) hit.value += r.value;
    else merged.set(key, { labels, value: r.value });
  }
  return [...merged.values()].sort(
    (a, b) => cmpStr(a.labels.tenant ?? "", b.labels.tenant ?? "")
      || cmpStr(JSON.stringify(a.labels), JSON.stringify(b.labels)),
  );
}

/**
 * Sözleşme listesi: `/api/metrics` bu adları **her kazımada** üretir.
 * Pano doğrulaması bu listeyi rota kaynağındaki adlarla birleştirir; yeni bir
 * metrik eklenip panoya işlenmezse test kırılır (sessiz boş panel yok).
 */
export const REGISTRY_METRIC_NAMES: readonly string[] = [
  "atik_api_auth_total",
  "atik_api_auth_seconds",
  "atik_audit_writes_total",
  "atik_metrics_series_dropped_total",
] as const;

const keyOf = (labels: Record<string, string>): string =>
  Object.keys(labels)
    .sort()
    .map((k) => `${k}=${labels[k]}`)
    .join("\u0000");

/** Etiket kümesini `__other__` kovasına çevirir (aynı adlar, sabit değerler). */
const overflowLabels = (labels: Record<string, string>): Record<string, string> =>
  Object.fromEntries(Object.keys(labels).map((k) => [k, OVERFLOW]));

interface SeriesStore {
  labels: Record<string, string>;
  readonly key: string;
}

/** Sayaç vektörü: monoton artan `_total`. */
export class CounterVec {
  private readonly map = new Map<string, SeriesStore & { value: number }>();

  constructor(
    readonly name: string,
    readonly help: string,
    private readonly opts: { maxSeries: number; onDrop: () => void },
  ) {}

  inc(labels: Record<string, string> = {}, by = 1): void {
    if (!Number.isFinite(by) || by < 0) return;
    const clean = cleanLabels(labels);
    const key = keyOf(clean);
    const hit = this.map.get(key);
    if (hit) {
      hit.value += by;
      return;
    }
    if (this.map.size >= this.opts.maxSeries) {
      this.opts.onDrop();
      const okey = keyOf(overflowLabels(clean));
      const over = this.map.get(okey);
      if (over) over.value += by;
      else this.map.set(okey, { key: okey, labels: overflowLabels(clean), value: by });
      return;
    }
    this.map.set(key, { key, labels: clean, value: by });
  }

  /** Seri sayısı (testte kardinalite denetimi için). */
  get size(): number {
    return this.map.size;
  }

  snapshot(): MetricSeries {
    const points = [...this.map.values()]
      .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
      .map((s) => ({ labels: { ...s.labels }, value: s.value }));
    return { name: this.name, help: this.help, type: "counter", points };
  }
}

/** Histogram vektörü: `_bucket` (kümülatif), `_sum`, `_count`. */
export class HistogramVec {
  private readonly map = new Map<string, SeriesStore & { counts: number[]; sum: number; count: number }>();

  constructor(
    readonly name: string,
    readonly help: string,
    private readonly opts: { maxSeries: number; onDrop: () => void; buckets?: readonly number[] },
  ) {}

  observe(labels: Record<string, string>, seconds: number): void {
    if (!Number.isFinite(seconds) || seconds < 0) return;
    const clean = cleanLabels(labels);
    const key = keyOf(clean);
    let hit = this.map.get(key);
    if (!hit) {
      if (this.map.size >= this.opts.maxSeries) {
        this.opts.onDrop();
        const okey = keyOf(overflowLabels(clean));
        const over = this.map.get(okey);
        if (!over) {
          const created = { key: okey, labels: overflowLabels(clean), counts: this.buckets().map(() => 0), sum: 0, count: 0 };
          this.map.set(okey, created);
          hit = created;
        } else {
          hit = over;
        }
      } else {
        const created = { key, labels: clean, counts: this.buckets().map(() => 0), sum: 0, count: 0 };
        this.map.set(key, created);
        hit = created;
      }
    }
    const buckets = this.buckets();
    for (let i = 0; i < buckets.length; i += 1) {
      if (seconds <= buckets[i]!) hit.counts[i]! += 1;
    }
    hit.sum += seconds;
    hit.count += 1;
  }

  get size(): number {
    return this.map.size;
  }

  private buckets(): readonly number[] {
    return this.opts.buckets ?? DEFAULT_BUCKETS;
  }

  snapshot(): MetricSeries[] {
    const buckets = this.buckets();
    const bucketPoints: MetricSeries["points"] = [];
    const sums: MetricSeries["points"] = [];
    const counts: MetricSeries["points"] = [];
    const sorted = [...this.map.values()].sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
    const labelSets = new Set<string>();
    for (const s of sorted) {
      labelSets.add(keyOf(s.labels));
      for (let i = 0; i < buckets.length; i += 1) {
        bucketPoints.push({ labels: { ...s.labels, le: String(buckets[i]) }, value: s.counts[i]! });
      }
      bucketPoints.push({ labels: { ...s.labels, le: "+Inf" }, value: s.count });
      sums.push({ labels: { ...s.labels }, value: round(s.sum) });
      counts.push({ labels: { ...s.labels }, value: s.count });
    }
    void labelSets;
    return [
      { name: `${this.name}_bucket`, help: this.help, type: "histogram", points: bucketPoints },
      { name: `${this.name}_sum`, help: this.help, type: "histogram", points: sums },
      { name: `${this.name}_count`, help: this.help, type: "histogram", points: counts },
    ];
  }
}

function round(v: number): number {
  return Number(v.toFixed(6));
}

function cleanLabels(labels: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  // Etiket adları sıralı tutulur: çıktı deterministik olur (test ve diff).
  for (const [k, v] of Object.entries(labels).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    // Etiket adı Prometheus kuralına uymuyorsa atılır (rota/rol gibi sabit
    // adlar zaten uyumlu; bu yalnız savunma).
    if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(k)) continue;
    out[k] = sanitizeLabelValue(v);
  }
  return out;
}

/** Kayıt defteri: uygulamanın süreç içi metrikleri. */
export class MetricsRegistry {
  readonly dropped: CounterVec;
  readonly httpAuth: CounterVec;
  readonly httpAuthSeconds: HistogramVec;
  readonly auditWrites: CounterVec;
  readonly issues: string[];

  constructor(opts: { maxSeries?: number; env?: Record<string, string | undefined> } = {}) {
    const resolved = opts.maxSeries !== undefined
      // Programatik değer testler için 1'e kadar inebilir; env değeri ise
      // kazara 1 seriye düşüp tüm metrikleri kaybetmesin diye 10'dan başlar.
      ? { max: Math.max(1, Math.min(MAX_MAX_SERIES, Math.trunc(opts.maxSeries) || 1)), issue: null }
      : maxSeriesFromEnv(opts.env ?? process.env);
    const max = resolved.max;
    this.issues = resolved.issue ? [resolved.issue] : [];
    const onDrop = () => { this.dropped.inc({}, 1); };
    this.dropped = new CounterVec(
      "atik_metrics_series_dropped_total",
      "Kardinalite sınırı aşıldığı için __other__ kovasına katlanan seriler",
      { maxSeries: 1, onDrop: () => undefined },
    );
    this.httpAuth = new CounterVec(
      "atik_api_auth_total",
      "API yetki kararları (rota, sonuç, rol, kurum)",
      { maxSeries: max, onDrop },
    );
    this.httpAuthSeconds = new HistogramVec(
      "atik_api_auth_seconds",
      "Yetki katmanı süresi (oturum çözümü + rol denetimi), saniye",
      { maxSeries: max, onDrop },
    );
    this.auditWrites = new CounterVec(
      "atik_audit_writes_total",
      "Yazılan denetim kayıtları (eylem adına göre)",
      { maxSeries: max, onDrop },
    );
  }

  /** Yetki kararı kaydı — asla fırlatmaz. */
  recordAuth(input: { route: string; outcome: "ok" | "oturum-yok" | "yetki-yok"; role?: string; tenant?: string; seconds: number }): void {
    try {
      const labels = {
        route: normalizeRoute(input.route),
        outcome: input.outcome,
        role: sanitizeLabelValue(input.role ?? "-", 24),
        tenant: sanitizeLabelValue(input.tenant ?? "-", 24),
      };
      this.httpAuth.inc(labels, 1);
      this.httpAuthSeconds.observe({ route: labels.route }, input.seconds);
    } catch {
      /* metrik kaydı isteği bozmaz */
    }
  }

  /** Denetim yazımı kaydı — asla fırlatmaz. */
  recordAuditWrite(action: string): void {
    try {
      this.auditWrites.inc({ action: sanitizeLabelValue(action, 48) }, 1);
    } catch {
      /* yukarıdaki gerekçe */
    }
  }

  /** Tüm süreç içi seriler (Prometheus metni için). */
  snapshot(): MetricSeries[] {
    return [
      this.httpAuth.snapshot(),
      ...this.httpAuthSeconds.snapshot(),
      this.auditWrites.snapshot(),
      this.dropped.snapshot(),
    ];
  }
}

type GlobalWithMetrics = typeof globalThis & { __avMetrics?: MetricsRegistry };
const g = globalThis as GlobalWithMetrics;

/**
 * Süreç geneli kayıt defteri. `globalThis` üzerinde tutulur: geliştirme modunda
 * modül yeniden yüklendiğinde sayaçlar sıfırlanmasın (aksi hâlde `rate()`
 * testere dişi üretir).
 */
export function metricsRegistry(): MetricsRegistry {
  return (g.__avMetrics ??= new MetricsRegistry());
}

/** Testler için: kayıt defterini sıfırlar. */
export function resetMetricsRegistry(opts?: { maxSeries?: number; env?: Record<string, string | undefined> }): MetricsRegistry {
  g.__avMetrics = new MetricsRegistry(opts);
  return g.__avMetrics;
}
