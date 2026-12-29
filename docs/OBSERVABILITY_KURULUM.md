# Gözlem kurulumu: Prometheus, Grafana ve Loki örnekleri (g-metrics)

Bu belge, ATIKVIEWER'ın `/api/metrics` ucunu bir **kurum içi** gözlem yığınına
bağlamak için hazırlanmış **örnek** yapılandırmaları açıklar. Dosyalar
`ops/observability/` altındadır:

| Dosya | Ne işe yarar |
|---|---|
| `ops/observability/prometheus.yml` | Prometheus kazıma işi (30 sn, `/api/metrics`, Bearer token **dosyadan**) |
| `ops/observability/grafana-dashboard.json` | İçe aktarılabilir pano (6 metrik paneli + 1 Loki günlük paneli) |
| `ops/observability/loki-config.yml` | Loki tek-ikili yapılandırması (7 gün saklama) |
| `ops/observability/promtail-config.yml` | Promtail → journald toplama (`job="atikviewer"`) |

> **Dürüst sınır:** Bu dosyalar canlı bir Prometheus/Grafana/Loki yığınına karşı
> **çalıştırılıp doğrulanmamıştır**. `npm run test:observability` yalnız yapı
> sözleşmesini (metrik yolu, token'ın dosyadan okunması, satır içi gizli değer
> olmaması, etiketler, saklama süresi) ve **pano sorgularının gerçekten üretilen
> metrik adlarıyla uyumunu** denetler. Kurulumun kendisi kurum altyapısında
> sınanmalıdır.

## 1. Metrik uç noktası

| Ayar | Davranış |
|---|---|
| `METRICS_TOKEN` tanımlı | `Authorization: Bearer <token>` zorunlu; eksikse **401** |
| `METRICS_TOKEN` tanımlı değil | Uç nokta kimlik doğrulaması istemez — **ağ güvenlik duvarıyla sınırlandırın** |
| `METRICS_TENANT_BREAKDOWN=1` | İş sayımlarına `tenant` etiketi eklenir (opt-in; varsayılan kapalı = tüm kurumlar tek toplam). Geçersiz değer kapalı kullanır |
| İçerik | Prometheus metin biçimi (`text/plain; version=0.0.4`), `Cache-Control: no-store` |

Token'ı dosyaya yazın (depoya **girmez**, izin `0400`):

```bash
sudo install -m 0400 -o prometheus -g prometheus /dev/null /etc/prometheus/atikviewer-metrics-token
openssl rand -hex 32 | sudo tee /etc/prometheus/atikviewer-metrics-token >/dev/null
```

Uygulama tarafında aynı değer `METRICS_TOKEN` olarak tanımlanır. Sağlık kontrolü:

```bash
curl -fsS -H "Authorization: Bearer $METRICS_TOKEN" http://atikviewer:3000/api/metrics | head
```

## 2. Prometheus

1. `prometheus.yml` içindeki `targets: ["atikviewer:3000"]` satırını kendi
   adresinizle değiştirin; TLS varsa `scheme: https` yapın.
2. `bearer_token_file` yolunu 1. adımdaki dosyaya ayarlayın.
3. Yapılandırmayı doğrulayıp yeniden yükleyin:

```bash
promtool check config /etc/prometheus/prometheus.yml
curl -X POST http://prometheus:9090/-/reload
```

4. `Status → Targets` ekranında `atikviewer` işi **UP** olmalıdır. Değilse:
   `METRICS_TOKEN` uyuşmazlığı (401), güvenlik duvarı veya yanlış `metrics_path`.

## 3. Grafana panosu

`grafana-dashboard.json` **veri kaynağı değişkenleriyle** (`__inputs`) gelir;
içe aktarırken Grafana Prometheus ve Loki veri kaynaklarını sorar:

`Dashboards → New → Import → Upload JSON` → `DS_PROMETHEUS` ve `DS_LOKI` seçin.

| Panel | Sorgu | Anlamı |
|---|---|---|
| Veritabanı | `atik_db_up` | 1 = sorgu başarılı, 0 = veritabanına ulaşılamıyor |
| Sürüm | `atik_build_info` | Çalışan derlemenin sürüm etiketi (`{{version}}`) |
| Denetim kaydı (toplam) | `atik_audit_events_total` | Tüm kurumların denetim kaydı sayısı |
| Çalışmalar (iş durumu) | `sum by (work_status) (atik_studies_total)` | İş durumuna göre çalışma sayısı |
| Raporlar (durum) | `sum by (status) (atik_reports_total)` | Rapor durumuna göre sayı |
| Bildirim/takip görevleri | `sum by (kind, status) (atik_notifications_total)` | Bildirim ve takip görevi sayısı |
| API yetki kararları (hız) | `sum by (outcome, role) (rate(atik_api_auth_total[5m]))` | Yetki katmanı kararlarının saniyedeki hızı (sonuç + rol) |
| Yetki gecikmesi p95 + kardinalite taşması | `histogram_quantile(0.95, sum by (le) (rate(atik_api_auth_seconds_bucket[5m])))` + `atik_metrics_series_dropped_total` | Yetki katmanı süresi ve kardinalite taşması (0 olmalı) |
| Denetim yazma hızı | `sum by (action) (rate(atik_audit_writes_total[5m]))` | Yazılan denetim kayıtlarının eylem başına hızı |
| Hatalar (günlük) | `{job="atikviewer"} \|~ "(?i)(hata\|error\|uyari\|warn)"` | Loki'den hata/uyarı satırları |

Pano başlığı **«(örnek)»** etiketlidir; üretim panosu olarak değil, başlangıç
şablonu olarak kullanılmalıdır.

## 4. Loki + Promtail (günlük toplayıcı)

- `loki-config.yml` tek kiracılı kurulum içindir (`auth_enabled: false`) ve
  **7 gün** saklama uygular (`retention_period: 168h`). Çok kiracılı/kurumsal
  kurulumda `auth_enabled: true` + kimlik doğrulama proxy'si gerekir.
- `promtail-config.yml` uygulama birimini journald'dan okur
  (`SYSLOG_IDENTIFIER=atikviewer`, etiket `job="atikviewer"`). Docker/Kubernetes
  kurulumunda `journal:` bloğu yerine dosya yolu kullanın.
- Uygulama `LOG_FORMAT=json` ile çalışıyorsa Promtail dosyasındaki **isteğe bağlı
  `json` aşamasını** açın; düz metin günlükte bu aşama satırları düşürebilir.
- Uyarı/hata satırları **stderr**'e yazıldığı için journald'da `PRIORITY` alanıyla
  de ayrılabilir.

## 5. Metrik sözlüğü

| Metrik | Tip | Etiketler | Kaynak |
|---|---|---|---|
| `atik_db_up` | gauge | — | `select 1` denemesi |
| `atik_build_info` | gauge (değer 1) | `version` | `APP_VERSION` |
| `atik_studies_total` | gauge | `work_status` (+ `tenant`, kırılım açıkken) | `studies` tablosu |
| `atik_reports_total` | gauge | `status` (+ `tenant`, kırılım açıkken) | `reports` tablosu |
| `atik_notifications_total` | gauge | `kind`, `status` (+ `tenant`, kırılım açıkken) | `notifications` tablosu (kurum bağlı raporun `org` alanından) |
| `atik_audit_events_total` | counter | — | `audit_logs` sayısı |
| `atik_api_auth_total` | counter | `route`, `outcome`, `role`, `tenant` | `authorize()` her çağrısında (`ok`/`oturum-yok`/`yetki-yok`) |
| `atik_api_auth_seconds` | histogram | `route` (+ `le`) | Yetki katmanı süresi (oturum çözümü + rol denetimi) |
| `atik_audit_writes_total` | counter | `action` | `audit()` başarılı yazımı |
| `atik_metrics_series_dropped_total` | counter | — | Kardinalite sınırı aşıldığında `__other__` kovasına katlanan seriler |

Tablo `/api/metrics` uç noktasının ürettiği adlarla **birebir** tutulur; uç
noktaya metrik eklenirse `npm run test:observability` panonun ve bu tablonun
güncellenmesini ister.

## 6. Sınırlar (bilinçli)

- Örnek dosyalar canlı bir yığında **çalıştırılmadı**; Grafana şeması 10/11 ile
  uyumlu en küçük alt küme kullanılır (`schemaVersion: 39`).
- **İki metrik ailesi vardır ve karıştırılmamalıdır:** (a) `atik_studies_total`,
  `atik_reports_total`, `atik_notifications_total`, `atik_audit_events_total`
  istek anında **veritabanından sayılır** (gauge eğilimlidir; `_total` adı
  tarihseldir). (b) `atik_api_auth_total`, `atik_api_auth_seconds`,
  `atik_audit_writes_total` süreç içinde **artırılan gerçek sayaçlardır**;
  `rate()`/`histogram_quantile()` bunlarla doğru çalışır. Süreç içi sayaçlar
  deploy/restart ile sıfırlanır — Prometheus bunu `resets()` olarak algılar ve
  hızı doğru hesaplar; **kurulumda `rate()` penceresi restart'tan uzun olmalı**.
- Çok örnekli (replica) kurulumda her örnek kendi sayaçlarını üretir;
  Prometheus ikisini ayrı seri olarak kazır ve `sum(...)` ile toplar. Örnek
  başına kırılım gerekmiyorsa `sum by (...)` kullanın (pano böyle yapar).
- Kiracı etiketi yetki denetiminde her zaman vardır (`tenant` = etkin üyelik
  kodu; oturumsuz istekte `-`). İş sayımlarında (çalışma/rapor/bildirim)
  kırılım **opt-in**'dir: `METRICS_TENANT_BREAKDOWN=1` tanımlanırsa aynı
  metriklere `tenant` etiketi eklenir, tanımlı değilse sayımlar tüm kurumları
  kapsar (varsayılan). Kırılım açıkken en büyük **50 kurum** ayrı seri açar,
  gerisi toplamlarıyla `__other__` kovasına katlanır — seri sayısı kurum
  sayısıyla sınırsız büyümez ve toplam korunur. Bildirim tablosunda kurum
  sütunu olmadığı için kurum, bağlı raporun `org` alanından türetilir;
  raporu olmayan bildirim `-` (atanmamış) kovasındadır. Hasta/çalışma
  kimliği etikete hiç girmez. Pano sorguları `sum by (...)` kullandığından
  kırılım açıkken de toplam panelleri aynen çalışır; kurum bazlı görmek
  isterseniz `by (tenant, ...)` ile toplamak yeterlidir.
- Yetki sayaçları **tüm HTTP isteklerini kapsamaz**: yalnız `authorize()`
  çağıran uçlar (API'nin çoğunluğu) sayılır. Statik sayfalar, proxy katmanı ve
  oturumsuz sağlık uçları bu sayaçlarda görünmez; tam HTTP metrikleri için
  ters vekil (nginx/envoy) erişim günlüğü kullanın.
- Rota etiketleri normalize edilir (`uuid`/sayı/uzun token → `:id`); etiket
  değerleri 48 karakterde kırpılır. `METRICS_MAX_SERIES` (varsayılan 500) her
  vektörde seri sayısını sınırlar; aşılırsa yeni seri **açılmaz**, aynı etiket
  adlarıyla `__other__` kovasına katlanır ve
  `atik_metrics_series_dropped_total` artar. Bu sayaç sürekli artıyorsa rota
  normalizasyonu ya da etiket kaynağı gözden geçirilmelidir.
- `METRICS_TOKEN` tanımlı değilse uç nokta açıktır; yalnız güvenlik duvarıyla
  korunmalıdır.
- Günlüklerde **hasta kimliği bulunmamalıdır**; toplayıcı yapılandırması günlük
  içeriğini temizlemez, yalnız taşır.
- Bir iş/rapor durumu hiç yoksa ilgili seri **noktasız** döner (uydurma `0`
  üretilmez); pano o paneli boş gösterir — bu bir hata değil, veri yokluğudur.

## 7. Doğrulama

```bash
npm run test:observability
```

Bu test: dosyaların varlığını, pano JSON'unun geçerliliğini, zorunlu panelleri,
pano sorguları ile `/api/metrics` kaynağındaki metrik adlarının eşleşmesini,
Prometheus/Promtail/Loki sözleşmelerini, satır içi gizli değer bulunmamasını ve
bu belgenin yukarıdaki sınırları yazdığını denetler. **Denetlemediği:** gerçek
kazıma, Grafana içe aktarımı, Loki sorgu gecikmesi ve kurum ağ topolojisi.
