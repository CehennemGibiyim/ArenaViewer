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
| `atik_studies_total` | gauge | `work_status` | `studies` tablosu |
| `atik_reports_total` | gauge | `status` | `reports` tablosu |
| `atik_notifications_total` | gauge | `kind`, `status` | `notifications` tablosu |
| `atik_audit_events_total` | counter | — | `audit_logs` sayısı |

Tablo `/api/metrics` uç noktasının ürettiği adlarla **birebir** tutulur; uç
noktaya metrik eklenirse `npm run test:observability` panonun ve bu tablonun
güncellenmesini ister.

## 6. Sınırlar (bilinçli)

- Örnek dosyalar canlı bir yığında **çalıştırılmadı**; Grafana şeması 10/11 ile
  uyumlu en küçük alt küme kullanılır (`schemaVersion: 39`).
- Metrikler **istek anında** veritabanından sayılır; `rate()` ile türetilen
  paneller gerçek olay hızı değil, toplam sayımın eğimidir. Olay hızı için
  sayaçların uygulama içinde artırılması ayrı bir iştir.
- `atik_*` sayımları **tüm kurumları** kapsar; kiracı bazlı kırılım (etiket)
  yoktur. Çok kurumlu kurulumda pano yalnız toplam gösterge olarak okunmalıdır.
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
