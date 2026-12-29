/**
 * g-metrics: gözlem örneklerinin sözleşme testi.
 *
 * Denetlenen: `ops/observability/` dosyalarının varlığı, pano JSON'unun
 * geçerliliği ve zorunlu panelleri, **pano sorguları ↔ `/api/metrics` metrik
 * adları** uyumu, Prometheus/Promtail/Loki yapı sözleşmeleri, satır içi gizli
 * değer bulunmaması ve belgenin dürüst sınırları yazması.
 *
 * DenetlenMEyen (bilinçli): gerçek kazıma, Grafana içe aktarımı, Loki sorgu
 * gecikmesi. Örnek dosyalar canlı bir yığında çalıştırılmadı.
 */
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import {
  OBSERVABILITY_DOC, OBSERVABILITY_FILES, OBSERVABILITY_LIMITS, REQUIRED_DASHBOARD_PANELS,
  dashboardMetrics, datasourcePlugins, flattenPanels, logPipelineProblems, metricNamesInExpr,
  missingDashboardPanels, panelExpressions, parseEmittedMetricNames, scrapeConfigProblems,
  validateDashboard, type DashboardLike,
} from "../src/lib/observability";
import { REGISTRY_METRIC_NAMES } from "../src/lib/metricsRegistry";

let failed = 0;
const ok = (cond: boolean, msg: string) => {
  if (cond) console.log(`PASS ${msg}`);
  else { failed++; console.error(`FAIL ${msg}`); }
};

const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");

// ── 1) Dosyalar ────────────────────────────────────────────────────────────
for (const [name, path] of Object.entries(OBSERVABILITY_FILES)) {
  ok(existsSync(new URL(`../${path}`, import.meta.url)) && read(path).trim().length > 50, `${name} örneği mevcut ve boş değil`);
}
ok(existsSync(new URL(`../${OBSERVABILITY_DOC}`, import.meta.url)), "kurulum belgesi mevcut");

const prometheus = read(OBSERVABILITY_FILES.prometheus);
const loki = read(OBSERVABILITY_FILES.loki);
const promtail = read(OBSERVABILITY_FILES.promtail);
const dashboardRaw = read(OBSERVABILITY_FILES.dashboard);
const doc = read(OBSERVABILITY_DOC);
const readme = read("README.md");
const route = read("src/app/api/metrics/route.ts");

// ── 2) Pano JSON'u ─────────────────────────────────────────────────────────
let dashboard: DashboardLike = {};
let parseOk = true;
try {
  dashboard = JSON.parse(dashboardRaw) as DashboardLike;
} catch {
  parseOk = false;
}
ok(parseOk, "pano JSON'u ayrıştırılır");
ok(typeof dashboard.title === "string" && dashboard.title.includes("(örnek)"), "pano başlığı örnek olduğunu söyler");
ok(typeof dashboard.uid === "string" && dashboard.uid.length > 0, "pano sabit uid taşır (içe aktarımda kopya üretmez)");
ok(Array.isArray(dashboard.tags) && dashboard.tags.includes("örnek"), "pano «örnek» etiketli");
ok(flattenPanels(dashboard).length >= REQUIRED_DASHBOARD_PANELS.length, "pano en az zorunlu panel sayısı kadar panel içerir");
ok(missingDashboardPanels(dashboard).length === 0, `zorunlu paneller var (eksik: ${missingDashboardPanels(dashboard).join(", ") || "yok"})`);
ok(REQUIRED_DASHBOARD_PANELS.some((p) => p.type === "logs"), "günlük (Loki) paneli zorunlu listede");
ok(dashboard.__inputs?.every((i) => typeof i.name === "string" && i.name.startsWith("DS_")) ?? false, "veri kaynağı değişkenleri DS_ önekli");
const plugins = datasourcePlugins(dashboard);
ok(plugins.includes("prometheus") && plugins.includes("loki"), "pano hem Prometheus hem Loki veri kaynağı ister");
const solodash = flattenPanels(dashboard).find((p) => p.type === "logs");
ok(Boolean(solodash?.targets?.some((t) => /\{job="atikviewer"\}/.test(t.expr ?? ""))), "günlük paneli job=atikviewer etiketini kullanır");
ok(flattenPanels(dashboard).every((p) => !p.datasource || typeof p.datasource !== "object" || String(p.datasource.uid).startsWith("${DS_")), "paneller sabit veri kaynağı uid'i yerine değişken kullanır");

// ── 3) Pano ↔ uç nokta metrik uyumu ────────────────────────────────────────
const emitted = [...new Set([...parseEmittedMetricNames(route), ...REGISTRY_METRIC_NAMES])].sort();
ok(emitted.length === 10, `uç nokta 10 metrik üretiyor (bulunan: ${emitted.join(", ")})`);
ok(
  ["atik_audit_events_total", "atik_build_info", "atik_db_up", "atik_notifications_total", "atik_reports_total", "atik_studies_total"]
    .every((m) => emitted.includes(m)),
  "bilinen DB/derleme metriklerinin tümü rotada tanımlı",
);
ok(
  ["atik_api_auth_total", "atik_api_auth_seconds", "atik_audit_writes_total", "atik_metrics_series_dropped_total"]
    .every((m) => emitted.includes(m)),
  "süreç içi sayaçlar sözleşme listesinde (rate() kaynağı)",
);
const verdict = validateDashboard(dashboard, emitted);
ok(verdict.missing.length === 0, `panoda üretilmeyen metrik yok (${verdict.missing.join(", ") || "yok"})`);
ok(verdict.unused.length === 0, `pano her metriği kullanıyor (kullanılmayan: ${verdict.unused.join(", ") || "yok"})`);
ok(verdict.ok, "pano ↔ uç nokta uzlaşması tam");
ok(dashboardMetrics(dashboard).length === emitted.length, "pano metrik sayısı uç nokta ile aynı");
ok(metricNamesInExpr("sum by (work_status) (atik_studies_total)").join(",") === "atik_studies_total", "etiket adları metrik sanılmaz");
ok(metricNamesInExpr('atik_db_up{ortam="uretim"}').join(",") === "atik_db_up", "etiket değeri metrik sanılmaz");
ok(metricNamesInExpr("atik_db_up or atik_db_up").length === 1, "aynı metrik iki kez sayılmaz");
ok(
  metricNamesInExpr("histogram_quantile(0.95, sum by (le) (rate(atik_api_auth_seconds_bucket[5m])))").join(",") === "atik_api_auth_seconds",
  "histogram _bucket soneki taban metrik adına indirgenir",
);
ok(metricNamesInExpr('{job="atikviewer"} |= "x"').length === 0, "Loki sorgusu metrik olarak sayılmaz");
ok(metricNamesInExpr("").length === 0 && metricNamesInExpr(undefined as unknown as string).length === 0, "boş/tanımsız ifade güvenli");
ok(panelExpressions(dashboard).every((p) => typeof p.panel === "string" && p.panel.length > 0), "her sorgu panel başlığıyla etiketlenir");
const nested: DashboardLike = { panels: [{ title: "Satır", type: "row", panels: [{ title: "İç", type: "stat", targets: [{ expr: "atik_db_up" }] }] }] };
ok(flattenPanels(nested).length === 2 && flattenPanels(nested)[1].title === "İç", "satır içindeki paneller düzleştirilir");
const broken = validateDashboard({ panels: [{ title: "X", type: "stat", targets: [{ expr: "atik_yok_metrik" }] }] }, emitted);
ok(!broken.ok && broken.missing.includes("atik_yok_metrik"), "üretilmeyen metrik yakalanır");
ok(broken.unused.length === emitted.length, "eksik panoda kullanılmayan metrikler de raporlanır");
ok(parseEmittedMetricNames('series.push({ name: "atik_test_total" })').join(",") === "atik_test_total", "rota kaynağından metrik adı okunur");

// ── 4) Prometheus kazıma sözleşmesi ────────────────────────────────────────
ok(scrapeConfigProblems(prometheus).length === 0, `prometheus.yml sözleşmeye uyar (${scrapeConfigProblems(prometheus).join("; ") || "sorun yok"})`);
ok(prometheus.includes("/etc/prometheus/atikviewer-metrics-token"), "token dosya yolundan okunur");
ok(scrapeConfigProblems(prometheus.replace("metrics_path: /api/metrics\n", "")).length > 0, "yanlış metrik yolu yakalanır");
ok(scrapeConfigProblems(prometheus.replace("bearer_token_file:", "bearer_token: gizli")).length > 0, "satır içi token reddedilir");
ok(scrapeConfigProblems(`${prometheus}\n    basic_auth:\n      password: x`).length > 0, "satır içi parola reddedilir");
ok(scrapeConfigProblems(prometheus.replace(/targets: \[[^\]]+\]/, "")).length > 0, "hedefsiz kazıma reddedilir");
ok(/scrape_interval:\s*30s/.test(prometheus), "kazıma aralığı 30 sn (belge ile aynı)");

// ── 5) Günlük hattı sözleşmesi ────────────────────────────────────────────
const logProblems = logPipelineProblems(promtail, loki);
ok(logProblems.length === 0, `promtail + loki sözleşmeye uyar (${logProblems.join("; ") || "sorun yok"})`);
ok(logPipelineProblems(promtail.replace(/url: [^\n]+/, ""), loki).length > 0, "push adresi olmayan promtail reddedilir");
ok(logPipelineProblems(promtail.replace("job: atikviewer", "job: baska"), loki).length > 0, "yanlış job etiketi yakalanır");
ok(logPipelineProblems(promtail, loki.replace(/retention_period:.*/, "")).length > 0, "saklama süresi olmayan Loki reddedilir");
ok(logPipelineProblems(`${promtail}\n      password: x`, loki).length > 0, "günlük hattında satır içi parola reddedilir");
ok(loki.includes("retention_period: 168h") && doc.includes("7 gün"), "7 gün saklama belgede ve yapılandırmada aynı");
ok(promtail.includes("path: /var/log/journal") && promtail.includes("journal:"), "journald kaynağı tanımlı");

// ── 6) Gizli değer / dürüstlük denetimi ────────────────────────────────────
for (const [name, text] of [["prometheus", prometheus], ["loki", loki], ["promtail", promtail]] as const) {
  ok(!/[0-9a-fA-F]{32,}/.test(text), `${name} örneğinde gömülü token/anahtar yok`);
  ok(/ÖRNE|Örne|örnek/.test(text), `${name} dosyası örnek olduğunu başlıkta yazar`);
}
ok(!/(^|\n)\s*token:\s*\S/.test(prometheus + loki + promtail), "örneklerde düz `token:` alanı yok");

// ── 7) Belge kapsamı ──────────────────────────────────────────────────────
for (const path of Object.values(OBSERVABILITY_FILES)) {
  ok(doc.includes(path), `belge ${path} dosyasını gösterir`);
}
ok(doc.includes("METRICS_TOKEN") && doc.includes("Bearer"), "belge token ve Bearer başlığını açıklar");
ok(doc.includes("/api/metrics") && doc.includes("401"), "belge metrik yolunu ve 401 davranışını açıklar");
ok(doc.includes("LOG_FORMAT=json"), "belge JSON günlük biçimini açıklar");
ok(doc.includes("çalıştırılıp doğrulanmamıştır"), "belge örneklerin canlı yığında doğrulanmadığını yazar");
ok(doc.includes("tüm kurumları"), "belge varsayılan toplam davranışını yazar");
ok(doc.includes("METRICS_TENANT_BREAKDOWN=1"), "belge kiracı kırılımının opt-in anahtarını yazar");
ok(route.includes("tenantBreakdownFromEnv") && route.includes("foldTenantCounts"), "rota kiracı kırılımını opt-in çözümleyip katlar");
ok(OBSERVABILITY_LIMITS.some((x) => x.includes("METRICS_TENANT_BREAKDOWN=1")), "sınır listesi opt-in kırılımı yazar");
ok(doc.includes("hasta kimliği"), "belge günlüklerde hasta kimliği uyarısını yazar");
ok(doc.includes("## 6. Sınırlar") && doc.includes("## 7. Doğrulama"), "belgede sınırlar ve doğrulama bölümleri var");
ok(OBSERVABILITY_LIMITS.length >= 6, "dürüst sınır listesi modülde yaşıyor");
ok(doc.includes("noktasız"), "belge boş seri davranışını (uydurma 0 yok) yazar");
ok(OBSERVABILITY_LIMITS.some((x) => x.includes("noktasız")), "boş seri sınırı modülde tanımlı");
for (const m of emitted) ok(doc.includes(m), `metrik sözlüğü ${m} içerir`);
ok(readme.includes(OBSERVABILITY_DOC), "README kurulum belgesine bağlantı verir");
ok(doc.includes("npm run test:observability"), "belge doğrulama komutunu yazar");

if (failed) {
  console.error(`${failed} gözlem testi başarısız`);
  process.exit(1);
}
assert.equal(failed, 0);
console.log("Tüm gözlem örnekleri testleri geçti.");
