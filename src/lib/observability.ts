/**
 * g-metrics: gözlemlenebilirlik **örnek yapılandırmalarının** sözleşmesi.
 *
 * Neden saf modül: `ops/observability/` altındaki Prometheus/Grafana/Loki
 * dosyaları bir kurulum kılavuzudur, ama kılavuzun **koda uyması** gerekir.
 * Burada panonun sorguladığı metrik adları ile `/api/metrics` ucunun gerçekten
 * ürettiği adlar karşılaştırılır; böylece metrik yeniden adlandırıldığında
 * örnek pano sessizce boş panolara dönüşmez.
 *
 * **Dürüst sınır:** bu modül YAML'in tamamını ayrıştırmaz ve örnek dosyalar
 * canlı bir Prometheus/Grafana/Loki yığınına karşı **çalıştırılmamıştır**.
 * Denetlenen şey yapı sözleşmesidir (yol, taşıyıcı kimlik, etiket, kimlik
 * sızıntısı) + pano sorgularının metrik adlarıyla uyumu.
 */

/** Pano paneli (Grafana JSON'unun kullandığımız alt kümesi). */
export interface DashboardPanelLike {
  id?: number;
  title?: string;
  type?: string;
  datasource?: { type?: string; uid?: string } | string;
  targets?: Array<{ refId?: string; expr?: string; datasource?: { type?: string; uid?: string } | string }>;
  panels?: DashboardPanelLike[];
}

export interface DashboardLike {
  title?: string;
  uid?: string;
  tags?: string[];
  schemaVersion?: number;
  panels?: DashboardPanelLike[];
  __inputs?: Array<{ name?: string; pluginId?: string; type?: string }>;
}

export interface PanelExpression {
  panel: string;
  expr: string;
  metrics: string[];
}

/** Örnek dosyaların yolları (tek kaynak; test ve belge aynı yolu kullanır). */
export const OBSERVABILITY_FILES = {
  prometheus: "ops/observability/prometheus.yml",
  dashboard: "ops/observability/grafana-dashboard.json",
  loki: "ops/observability/loki-config.yml",
  promtail: "ops/observability/promtail-config.yml",
} as const;

export const OBSERVABILITY_DOC = "docs/OBSERVABILITY_KURULUM.md";

/** Metrik adı deseni: yalnız uygulamanın kendi öneki. */
const METRIC_RE = /\b(atik_[a-z0-9_]+)\b/g;

/** Panel ağacını (satır/katlanmış paneller dahil) düzleştirir. */
export function flattenPanels(dashboard: DashboardLike | null | undefined): DashboardPanelLike[] {
  const out: DashboardPanelLike[] = [];
  const walk = (panels: DashboardPanelLike[] | undefined) => {
    for (const p of panels ?? []) {
      if (!p || typeof p !== "object") continue;
      out.push(p);
      if (Array.isArray(p.panels)) walk(p.panels);
    }
  };
  walk(dashboard?.panels);
  return out;
}

/** İfadedeki uygulama metrik adları (etiket değerleri sayılmaz). */
export function metricNamesInExpr(expr: string): string[] {
  if (typeof expr !== "string" || !expr) return [];
  const found = expr.match(METRIC_RE) ?? [];
  // Histogram türevleri panoda `_bucket`/`_sum`/`_count` ile sorgulanır ama
  // uç nokta tek taban adı üretir; karşılaştırma taban ad üzerinden yapılır.
  const base = found.map((m) => m.replace(/_(bucket|sum|count)$/, ""));
  return [...new Set(base)];
}

/** Panoların tüm sorguları (boş ifadeler atlanır). */
export function panelExpressions(dashboard: DashboardLike | null | undefined): PanelExpression[] {
  const out: PanelExpression[] = [];
  for (const p of flattenPanels(dashboard)) {
    for (const t of p.targets ?? []) {
      const expr = typeof t?.expr === "string" ? t.expr.trim() : "";
      if (!expr) continue;
      out.push({ panel: p.title ?? p.type ?? `panel-${p.id ?? "?"}`, expr, metrics: metricNamesInExpr(expr) });
    }
  }
  return out;
}

/** Panoda geçen benzersiz metrik adları (sıralı). */
export function dashboardMetrics(dashboard: DashboardLike | null | undefined): string[] {
  const set = new Set<string>();
  for (const p of panelExpressions(dashboard)) for (const m of p.metrics) set.add(m);
  return [...set].sort();
}

/**
 * Pano ↔ uç nokta uzlaştırması.
 *
 * - `missing`: panoda sorgulanan ama `/api/metrics` ün üretmediği adlar → yanlış pano.
 * - `unused`: uç üretiyor ama panoda yok → örnek pano eksik (yeni metrik eklendiğinde
 *   panonun güncellenmesi gerektiğini gösterir).
 */
export function validateDashboard(
  dashboard: DashboardLike | null | undefined,
  emitted: string[],
): { ok: boolean; missing: string[]; unused: string[] } {
  const inDashboard = dashboardMetrics(dashboard);
  const emittedSet = new Set(emitted);
  const missing = inDashboard.filter((m) => !emittedSet.has(m));
  const unused = [...new Set(emitted)].filter((m) => !inDashboard.includes(m)).sort();
  return { ok: missing.length === 0 && unused.length === 0, missing, unused };
}

/**
 * `/api/metrics` rota kaynağından üretilen metrik adlarını çıkarır
 * (`name: "atik_..."` satırları). Statik sözleşme: uç yeniden adlandırılırsa
 * bu test ve pano birlikte güncellenmek zorunda kalır.
 */
export function parseEmittedMetricNames(routeSource: string): string[] {
  const names = [...routeSource.matchAll(/name:\s*"(atik_[a-z0-9_]+)"/g)].map((m) => m[1]);
  return [...new Set(names)].sort();
}

/** Panonun içe aktarımda istediği veri kaynağı eklentileri. */
export function datasourcePlugins(dashboard: DashboardLike | null | undefined): string[] {
  return [...new Set((dashboard?.__inputs ?? []).map((i) => i.pluginId ?? "").filter(Boolean))].sort();
}

/**
 * Prometheus kazıma dosyası sözleşmesi.
 *
 * Denetlenenler: iş adı, metrik yolu, taşıyıcı token **dosyasından** okunur
 * (satır içi gizli değer yasak), TLS/şema açıkça yazılır, hedef tanımlı.
 * Dönen dizi boşsa dosya sözleşmeye uyar; her öge tek bir eksik/tehlike bildirir.
 */
export function scrapeConfigProblems(text: string): string[] {
  const problems: string[] = [];
  if (!/job_name:\s*atikviewer\b/.test(text)) problems.push("job_name: atikviewer yok");
  if (!/metrics_path:\s*\/api\/metrics\b/.test(text)) problems.push("metrics_path: /api/metrics yok");
  if (!/bearer_token_file:\s*\S+/.test(text)) problems.push("bearer_token_file tanımlı değil (METRICS_TOKEN için gerekli)");
  if (/(^|\n)\s*bearer_token:\s*\S/.test(text)) problems.push("satır içi bearer_token gizli değer taşıyor");
  if (/(^|\n)\s*(basic_auth|password):/.test(text)) problems.push("satır içi parola/basic_auth tanımı var");
  if (!/scrape_interval:\s*\d+[smh]\b/.test(text)) problems.push("scrape_interval tanımlı değil");
  if (!/scheme:\s*https?\b/.test(text)) problems.push("scheme (http/https) açıkça yazılmamış");
  if (!/targets:\s*\[[^\]]+\]/.test(text)) problems.push("static_configs hedefi yok");
  return problems;
}

/**
 * Günlük toplama hattı sözleşmesi (Promtail → Loki).
 *
 * Denetlenenler: push adresi, `job` etiketi, journald yolu, saklama süresi ve
 * satır içi kimlik bilgisi olmaması. Loki çok kiracılı modda `auth_enabled: true`
 * gerektirir; örnek tek kiracılı kurulum içindir ve bu belgede yazılıdır.
 */
export function logPipelineProblems(promtail: string, loki: string): string[] {
  const problems: string[] = [];
  if (!/url:\s*https?:\/\/\S+\/loki\/api\/v1\/push\b/.test(promtail)) problems.push("Loki push adresi yok");
  if (!/job:\s*atikviewer\b/.test(promtail)) problems.push("job: atikviewer etiketi yok");
  if (!/journal:/.test(promtail)) problems.push("journald kazıma bloğu yok");
  if (!/path:\s*\/var\/log\/journal\b/.test(promtail)) problems.push("journald yolu (/var/log/journal) yok");
  if (!/retention_period:\s*\d+[smhd]\b/.test(loki)) problems.push("retention_period yok (sınırsız disk riski)");
  if (!/auth_enabled:\s*(true|false)\b/.test(loki)) problems.push("auth_enabled açıkça yazılmamış");
  for (const [name, text] of [["promtail", promtail], ["loki", loki]] as const) {
    if (/(^|\n)\s*(password|basic_auth|secret):\s*\S/.test(text)) problems.push(`${name} satır içi gizli değer taşıyor`);
  }
  return problems;
}

/** Örnek panonun taşıması gereken asgari paneller (başlık → beklenen veri kaynağı). */
export const REQUIRED_DASHBOARD_PANELS: ReadonlyArray<{ title: string; type: string }> = [
  { title: "Veritabanı", type: "stat" },
  { title: "Sürüm", type: "stat" },
  { title: "Çalışmalar (iş durumu)", type: "timeseries" },
  { title: "Raporlar (durum)", type: "timeseries" },
  { title: "Bildirim/takip görevleri", type: "timeseries" },
  { title: "Denetim kaydı (toplam)", type: "stat" },
  { title: "API yetki kararları (hız)", type: "timeseries" },
  { title: "Yetki gecikmesi p95 + kardinalite taşması", type: "timeseries" },
  { title: "Denetim yazma hızı", type: "timeseries" },
  { title: "Hatalar (günlük)", type: "logs" },
];

/** Panel başlıklarının eksiklerini döner (boş = tam). */
export function missingDashboardPanels(dashboard: DashboardLike | null | undefined): string[] {
  const panels = flattenPanels(dashboard);
  return REQUIRED_DASHBOARD_PANELS
    .filter((req) => !panels.some((p) => p.title === req.title && (p.type ?? "") === req.type))
    .map((req) => `${req.title} (${req.type})`);
}

/**
 * Dürüst sınırlar — belge ve pano başlığı bu metinlerle aynı şeyi söyler.
 * (Örnekler canlı yığında çalıştırılmadı; metrikler istek anında DB sayımıdır.)
 */
export const OBSERVABILITY_LIMITS = [
  "Örnek dosyalar canlı bir Prometheus/Grafana/Loki yığınına karşı çalıştırılıp doğrulanmamıştır.",
  "Metrikler istek anında veritabanından sayılır; `rate()` ile türetilen paneller toplam sayımın eğimini gösterir, gerçek olay hızı değildir.",
  "`/api/metrics` iş sayımları varsayılan olarak tüm kurumları kapsar; kiracı kırılımı `METRICS_TENANT_BREAKDOWN=1` ile açılır (en büyük 50 kurum ayrı seri, gerisi `__other__`).",
  "`METRICS_TOKEN` tanımlı değilse uç nokta kimlik doğrulaması istemez; ağ güvenlik duvarıyla sınırlandırılmalıdır.",
  "Günlüklerde hasta kimliği bulunmamalıdır; JSON biçimi (`LOG_FORMAT=json`) toplayıcıda ayrıştırmayı kolaylaştırır.",
  "Bir iş/rapor durumu hiç yoksa ilgili seri **noktasız** döner; panel boş görünür — uydurma 0 üretilmez.",
] as const;
