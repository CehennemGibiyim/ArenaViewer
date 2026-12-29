/**
 * g-metrics: süreç içi sayaç kayıt defteri (rate() kaynağı).
 * Çalıştırma: npm run test:metrics-registry
 *
 * Kapsam:
 *  - rota normalizasyonu (kardinalite) ve etiket temizliği (kontrol karakteri,
 *    kırpma, boş → "-")
 *  - `METRICS_MAX_SERIES` çözümlemesi (geçersiz değer sessizce yutulmaz)
 *  - sayaç monotonluğu + `rate()` için gerekli olan "azalmaz" özelliği
 *  - kardinalite sınırı: `__other__` kovası + düşen seri sayacı
 *  - histogram kümülatif kovalar, `+Inf`, `_sum`, `_count`
 *  - Prometheus metin çıktısının biçimi (etiketsiz/etiketli satırlar, `le`)
 *  - yetki/denetim kayıtlarının sözleşme adlarıyla üretilmesi
 *
 * Sınır: Prometheus sunucusuna gerçek kazıma ve çok örnekli toplama bu testte
 * yoktur (yapılandırma sözleşmesi `test:observability` kapsamındadır).
 */
import assert from "node:assert/strict";
import {
  CounterVec,
  DEFAULT_MAX_SERIES,
  DEFAULT_MAX_TENANT_SERIES,
  HistogramVec,
  MAX_MAX_SERIES,
  MIN_MAX_SERIES,
  MetricsRegistry,
  OVERFLOW,
  REGISTRY_METRIC_NAMES,
  foldTenantCounts,
  normalizeRoute,
  resetMetricsRegistry,
  sanitizeLabelValue,
  statusClass,
  tenantBreakdownFromEnv,
  maxSeriesFromEnv,
} from "../src/lib/metricsRegistry";
import { prometheusText } from "../src/lib/server/metrics";

let count = 0;
const ok = (name: string) => { count += 1; console.log(`PASS ${name}`); };
const never = () => undefined;

// ── 1) Rota normalizasyonu (kardinalite) ────────────────────────────
{
  const cases: [string, string][] = [
    ["/", "/"],
    ["/api/studies?limit=5", "/api/studies"],
    ["/api/studies/", "/api/studies"],
    ["/api/studies/1234", "/api/studies/:id"],
    ["/api/studies/2f1c9a7e-1111-4c3a-9f2b-aaaaaaaaaaaa/series/42", "/api/studies/:id/series/:id"],
    ["/api/audit/archive/2026/03", "/api/audit/archive/:id/:id"],
    ["/api/share/AbC123xyzTOKENabcdefghijklmn", "/api/share/:id"],
    ["/api/files/report.pdf", "/api/files/:id"],
    ["/api/%C3%A7al%C4%B1%C5%9Fma", "/api/çalışma"],
    ["/paylas/tk_9f8e7d6c5b4a3210abcdef#frag", "/paylas/:id"],
  ];
  for (const [input, expected] of cases) assert.equal(normalizeRoute(input), expected, `rota: ${input}`);
  // Aynı desenin farklı kimlikleri AYNI seriye düşmeli (kardinalite sabit).
  assert.equal(normalizeRoute("/api/studies/1"), normalizeRoute("/api/studies/999999"));
  assert.equal(
    normalizeRoute("/api/studies/2f1c9a7e-1111-4c3a-9f2b-aaaaaaaaaaaa"),
    normalizeRoute("/api/studies/2f1c9a7e-2222-4c3a-9f2b-bbbbbbbbbbbb"),
  );
  // Çok derin yol kırpılır (sınırsız etiket uzunluğu olmaz).
  const deep = normalizeRoute("/a/b/c/d/e/f/g/h/i/j/k/l");
  assert.equal(deep.split("/").filter(Boolean).length, 8);
  // 40+ karakterlik statik segment de kimlik sayılır.
  assert.ok(normalizeRoute("/api/" + "x".repeat(41)).endsWith("/:id"));
  ok("rota normalizasyonu: uuid/sayı/token/dosya → :id, sorgu ve derinlik sınırı");
}

// ── 2) Etiket temizliği ─────────────────────────────────────────────
{
  assert.equal(sanitizeLabelValue("  yonetici  "), "yonetici");
  assert.equal(sanitizeLabelValue(""), "-");
  assert.equal(sanitizeLabelValue(undefined), "-");
  assert.equal(sanitizeLabelValue("a\u0000b\u001fc"), "a b c");
  const long = sanitizeLabelValue("x".repeat(200));
  assert.equal(long.length, 48);
  assert.ok(long.endsWith("…"));
  assert.equal(sanitizeLabelValue(42), "42");
  assert.equal(statusClass(200), "2xx");
  assert.equal(statusClass(401), "4xx");
  assert.equal(statusClass(503), "5xx");
  assert.equal(statusClass(Number.NaN), "diger");
  assert.equal(statusClass(999), "diger");
  ok("etiket temizliği (kontrol karakteri, kırpma, boş) + durum sınıfı");
}

// ── 3) METRICS_MAX_SERIES ───────────────────────────────────────────
{
  assert.deepEqual(maxSeriesFromEnv({}), { max: DEFAULT_MAX_SERIES, issue: null });
  assert.deepEqual(maxSeriesFromEnv({ METRICS_MAX_SERIES: "1000" }), { max: 1000, issue: null });
  for (const bad of ["abc", "9", "0", String(MAX_MAX_SERIES + 1), "12.5"]) {
    const r = maxSeriesFromEnv({ METRICS_MAX_SERIES: bad });
    assert.equal(r.max, DEFAULT_MAX_SERIES, `geçersiz ${bad} → varsayılan`);
    assert.ok(r.issue && r.issue.includes("METRICS_MAX_SERIES"), "geçersiz değer için gerekçe döner");
  }
  assert.equal(maxSeriesFromEnv({ METRICS_MAX_SERIES: String(MIN_MAX_SERIES) }).max, MIN_MAX_SERIES);
  ok("METRICS_MAX_SERIES: aralık denetimi + sessiz sıfırlama yok");
}

// ── 4) Sayaç: monotonluk ve determinist anlık görüntü ───────────────
{
  const c = new CounterVec("atik_test_total", "test", { maxSeries: 10, onDrop: never });
  c.inc({ b: "2", a: "1" }, 2);
  c.inc({ a: "1", b: "2" }, 1); // etiket sırası farklı, aynı seri
  c.inc({ a: "3" }, 1);
  const first = c.snapshot();
  assert.equal(first.name, "atik_test_total");
  assert.equal(first.type, "counter");
  assert.equal(first.points.length, 2, "etiket sırası yeni seri açmaz");
  const byA = first.points.find((p) => p.labels.a === "1")!;
  assert.equal(byA.value, 3);
  assert.deepEqual(Object.keys(byA.labels), ["a", "b"], "etiket adları sıralı üretilir");
  const labels1 = first.points.map((p) => JSON.stringify(p.labels));
  assert.deepEqual(labels1, [...labels1].sort(), "seriler determinist sırada");
  // Geri alma yok: negatif/NaN artışı yok sayılır, sayaç azalmaz.
  c.inc({ a: "1", b: "2" }, -5);
  c.inc({ a: "1", b: "2" }, Number.NaN);
  assert.equal(c.snapshot().points.find((p) => p.labels.a === "1")!.value, 3);
  // Geçersiz etiket adı atılır (Prometheus kuralı).
  c.inc({ "geçersiz-ad": "x" } as unknown as Record<string, string>, 1);
  assert.equal(c.snapshot().points.length, 3);
  assert.equal(c.snapshot().points.at(-1)!.labels["geçersiz-ad"], undefined);
  ok("sayaç: etiket sırası, monotonluk, negatif/NaN yok sayma, sıralı çıktı");
}

// ── 5) Kardinalite sınırı ───────────────────────────────────────────
{
  let dropped = 0;
  const c = new CounterVec("atik_cap_total", "test", { maxSeries: 2, onDrop: () => { dropped += 1; } });
  c.inc({ r: "a" });
  c.inc({ r: "b" });
  assert.equal(c.size, 2);
  c.inc({ r: "c" }); // sınır aşıldı → __other__
  assert.equal(dropped, 1);
  assert.equal(c.size, 3, "taşma kovası tek seri");
  c.inc({ r: "d" }); // yine taşma, aynı kovaya
  assert.equal(dropped, 2);
  assert.equal(c.size, 3, "taşma kovası büyümez");
  const overflow = c.snapshot().points.find((p) => p.value === 2)!;
  assert.deepEqual(overflow.labels, { r: OVERFLOW });
  assert.ok(!c.snapshot().points.some((p) => p.labels.r === "c"), "yeni etiket değeri seri açmadı");
  ok("kardinalite: __other__ kovası, düşen seri sayacı, sınırsız büyüme yok");
}

// ── 6) Histogram ────────────────────────────────────────────────────
{
  const h = new HistogramVec("atik_lat_seconds", "test", { maxSeries: 10, onDrop: never, buckets: [0.1, 1] });
  h.observe({ route: "/a" }, 0.05);
  h.observe({ route: "/a" }, 0.5);
  h.observe({ route: "/a" }, 5);
  const series = h.snapshot();
  assert.deepEqual(series.map((s) => s.name), ["atik_lat_seconds_bucket", "atik_lat_seconds_sum", "atik_lat_seconds_count"]);
  const buckets = series[0]!.points;
  assert.equal(buckets.find((p) => p.labels.le === "0.1")!.value, 1);
  assert.equal(buckets.find((p) => p.labels.le === "1")!.value, 2, "kovalar kümülatif");
  assert.equal(buckets.find((p) => p.labels.le === "+Inf")!.value, 3, "+Inf = toplam gözlem");
  assert.equal(series[1]!.points[0]!.value, 5.55);
  assert.equal(series[2]!.points[0]!.value, 3);
  // Negatif süre yok sayılır.
  h.observe({ route: "/a" }, -1);
  assert.equal(h.snapshot()[2]!.points[0]!.value, 3);
  ok("histogram: kümülatif kovalar, +Inf, _sum/_count, negatif yok sayma");
}

// ── 7) Kayıt defteri uçtan uca ──────────────────────────────────────
{
  const reg = resetMetricsRegistry({ maxSeries: 50 });
  reg.recordAuth({ route: "/api/studies/123", outcome: "ok", role: "radyolog", tenant: "acibadem", seconds: 0.02 });
  reg.recordAuth({ route: "/api/studies/123", outcome: "ok", role: "radyolog", tenant: "acibadem", seconds: 0.04 });
  reg.recordAuth({ route: "/api/studies/999", outcome: "ok", role: "radyolog", tenant: "acibadem", seconds: 0.01 });
  reg.recordAuth({ route: "/api/audit", outcome: "yetki-yok", role: "teknisyen", tenant: "medipol", seconds: 0.005 });
  reg.recordAuth({ route: "/api/audit", outcome: "oturum-yok", seconds: 0.003 });
  reg.recordAuditWrite("study.view");
  reg.recordAuditWrite("study.view");
  reg.recordAuditWrite("report.sign");
  // Aykırı girdiler kaydı bozmamalı.
  reg.recordAuth({ route: "", outcome: "ok", seconds: Number.NaN });
  reg.recordAuditWrite("");

  const series = reg.snapshot();
  const names = series.map((s) => s.name);
  for (const base of REGISTRY_METRIC_NAMES) {
    assert.ok(names.includes(base) || names.some((n) => n.startsWith(base + "_")), `sözleşme metrik ${base}`);
  }
  const auth = series.find((s) => s.name === "atik_api_auth_total")!;
  // 123 ve 999 aynı rota desenine düşer → tek seri, 3 artış.
  const okSeries = auth.points.filter((p) => p.labels.outcome === "ok" && p.labels.tenant === "acibadem");
  assert.equal(okSeries.length, 1, "123 ve 999 aynı rota desenine düşer → tek seri");
  assert.equal(okSeries[0]!.value, 3);
  // Boş rota "/" olur, rol/kurum "-" kalır: ayrı (ama sınırlı) seri.
  const unknownRoute = auth.points.find((p) => p.labels.outcome === "ok" && p.labels.tenant === "-")!;
  assert.equal(unknownRoute.labels.route, "/");
  const denied = auth.points.find((p) => p.labels.outcome === "yetki-yok")!;
  assert.equal(denied.labels.route, "/api/audit");
  assert.equal(denied.labels.role, "teknisyen");
  const anon = auth.points.find((p) => p.labels.outcome === "oturum-yok")!;
  assert.equal(anon.labels.tenant, "-", "oturumsuz istekte kurum etiketi '-'");
  assert.equal(anon.labels.role, "-");

  const writes = series.find((s) => s.name === "atik_audit_writes_total")!;
  assert.equal(writes.points.find((p) => p.labels.action === "study.view")!.value, 2);
  assert.equal(writes.points.find((p) => p.labels.action === "report.sign")!.value, 1);
  assert.ok(writes.points.some((p) => p.labels.action === "-"), "boş eylem '-' etiketine düşer");

  // Sayaçlar anlık görüntüler arasında azalmaz (rate() için gerekli).
  const before = auth.points.reduce((a, p) => a + p.value, 0);
  reg.recordAuth({ route: "/api/studies/1", outcome: "ok", role: "radyolog", tenant: "acibadem", seconds: 0.001 });
  const after = reg.snapshot().find((s) => s.name === "atik_api_auth_total")!.points.reduce((a, p) => a + p.value, 0);
  assert.ok(after > before);

  // Prometheus metni geçerli biçimde üretilir.
  const text = prometheusText(series);
  assert.match(text, /^# HELP atik_api_auth_total /m);
  assert.match(text, /^# TYPE atik_api_auth_seconds_bucket histogram$/m);
  assert.match(text, /atik_api_auth_seconds_bucket\{[^}]*le="\+Inf"[^}]*\}/);
  for (const line of text.split("\n").filter((l) => l && !l.startsWith("#"))) {
    assert.match(line, /^atik_[a-z0-9_]+(\{[a-z_][a-z0-9_]*="[^"]*"(,[a-z_][a-z0-9_]*="[^"]*")*\})? -?\d/, `geçersiz satır: ${line}`);
  }
  assert.ok(!text.includes("undefined"), "etiket değeri 'undefined' sızmaz");
  ok("kayıt defteri: rota birleşmesi, kurum/rol etiketi, monotonluk, geçerli Prometheus metni");
}

// ── 8) Taşma, kayıt defteri düzeyinde de raporlanır ──────────────────
{
  const reg = new MetricsRegistry({ maxSeries: 1 });
  reg.recordAuth({ route: "/api/a", outcome: "ok", seconds: 0.1 });
  reg.recordAuth({ route: "/api/b", outcome: "ok", seconds: 0.1 });
  reg.recordAuth({ route: "/api/c", outcome: "ok", seconds: 0.1 });
  const series = reg.snapshot();
  const dropped = series.find((s) => s.name === "atik_metrics_series_dropped_total")!;
  assert.ok(dropped.points[0]!.value >= 2, "taşan her seri sayılır");
  const auth = series.find((s) => s.name === "atik_api_auth_total")!;
  const other = auth.points.find((p) => p.labels.route === OVERFLOW);
  assert.ok(other && other.value === 2, "taşan iki istek __other__ kovasında toplanır");
  ok("taşma kayıt defterinde görünür (__other__ + düşen seri sayacı)");
}

// ── 9) Sınır değerleri ──────────────────────────────────────────────
{
  assert.equal(new MetricsRegistry({ maxSeries: 1 }).httpAuth.size, 0);
  const tiny = resetMetricsRegistry({ maxSeries: 1 });
  tiny.recordAuditWrite("a");
  assert.equal(tiny.auditWrites.size, 1, "küçük sınır yine en az bir seri açar");
  const bad = new MetricsRegistry({ env: { METRICS_MAX_SERIES: "abc" } });
  assert.ok(bad.issues[0]!.includes("METRICS_MAX_SERIES"), "geçersiz env kayıt defterinde raporlanır");
  resetMetricsRegistry();
  ok("sınır değerleri: en az bir seri, geçersiz env raporlanır");
}

// ── 10) Kiracı kırılımı: opt-in + __other__ katlaması ───────────────
{
  // Opt-in: tanımlı değilse ve kapatma değerlerinde kapalı (varsayılan global).
  assert.deepEqual(tenantBreakdownFromEnv({}), { enabled: false, issue: null });
  for (const off of ["0", "false", "off", "FALSE"]) {
    assert.deepEqual(tenantBreakdownFromEnv({ METRICS_TENANT_BREAKDOWN: off }), { enabled: false, issue: null }, off);
  }
  for (const on of ["1", "true", "on", "TRUE", " On "]) {
    assert.deepEqual(tenantBreakdownFromEnv({ METRICS_TENANT_BREAKDOWN: on }), { enabled: true, issue: null }, on);
  }
  // Geçersiz değer gizlilik yönünde kapalı kalır ve gerekçe döner (sessiz açılma yok).
  const bad = tenantBreakdownFromEnv({ METRICS_TENANT_BREAKDOWN: "evet" });
  assert.equal(bad.enabled, false, "geçersiz değer kırılımı açmaz");
  assert.ok(bad.issue && bad.issue.includes("METRICS_TENANT_BREAKDOWN"), "geçersiz değer gerekçelendirilir");

  // Katlama: en büyük 2 kurum kalır, gerisi toplamlarıyla __other__ olur.
  const rows = [
    { tenant: "acibadem", labels: { work_status: "onaylandi" }, value: 10 },
    { tenant: "acibadem", labels: { work_status: "bekliyor" }, value: 2 },
    { tenant: "", labels: { work_status: "onaylandi" }, value: 5 },
    { tenant: "", labels: { work_status: "bekliyor" }, value: 4 },
    { tenant: "medipol", labels: { work_status: "onaylandi" }, value: 7 },
    { tenant: "kucuk-a", labels: { work_status: "onaylandi" }, value: 3 },
    { tenant: "kucuk-b", labels: { work_status: "onaylandi" }, value: 1 },
    { tenant: "kucuk-b", labels: { work_status: "bekliyor" }, value: 4 },
  ];
  const folded = foldTenantCounts(rows, 2);
  const tenants = [...new Set(folded.map((p) => p.labels.tenant))].sort();
  assert.deepEqual(tenants, ["-", OVERFLOW, "acibadem"].sort(), "en büyük 2 kurum + taşma kovası");
  // Toplam korunur: katlama hiçbir satırı sessizce düşürmez.
  assert.equal(
    folded.reduce((s, p) => s + p.value, 0),
    rows.reduce((s, r) => s + r.value, 0),
    "katlama toplam adedi korur",
  );
  const overflowOnay = folded.find((p) => p.labels.tenant === OVERFLOW && p.labels.work_status === "onaylandi")!;
  assert.equal(overflowOnay.value, 11, "taşan kurumların onaylandi adetleri kovada toplanır (7+3+1)");
  const overflowBek = folded.find((p) => p.labels.tenant === OVERFLOW && p.labels.work_status === "bekliyor")!;
  assert.equal(overflowBek.value, 4);
  // Boş kurum '-' (atanmamış) etiketiyle görünür; hasta/çalışma kimliği etikete girmez.
  assert.ok(folded.some((p) => p.labels.tenant === "-" && p.labels.work_status === "onaylandi" && p.value === 5), "boş kurum '-' olur");
  assert.ok(folded.every((p) => p.labels.tenant && !p.labels.tenant.includes("TR-")), "etikette yalnız kurum kodu var");
  // Determinizm: girdi sırası çıktıyı değiştirmez.
  const shuffled = foldTenantCounts([...rows].reverse(), 2);
  assert.deepEqual(shuffled, folded, "çıktı girdi sırasından bağımsız");
  // Geçersiz adet satırı yok sayılır; sınır en az 1 kuruma düşer, varsayılan sabit.
  const withBad = foldTenantCounts(
    [
      { tenant: "a", labels: { status: "x" }, value: Number.NaN },
      { tenant: "a", labels: { status: "x" }, value: -3 },
      { tenant: "a", labels: { status: "x" }, value: 2 },
    ],
    1,
  );
  assert.deepEqual(withBad, [{ labels: { status: "x", tenant: "a" }, value: 2 }]);
  assert.equal(DEFAULT_MAX_TENANT_SERIES, 50);
  assert.equal(foldTenantCounts(rows).filter((p) => p.labels.tenant === OVERFLOW).length, 0, "varsayılan sınırda tüm kurumlar kalır");
  ok("kiracı kırılımı: opt-in çözümleme (fail-closed), __other__ katlaması, toplam korunur, determinizm");
}

console.log(`\ng-metrics kayıt defteri: ${count} kontrol geçti.`);
