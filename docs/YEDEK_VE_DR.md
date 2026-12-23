# Yedekleme, geri yükleme ve olağanüstü durum (DR)

Bu belge **ne yedeklenir**, **nasıl doğrulanır** ve **felaket sonrası nasıl geri
dönülür** sorularını yanıtlar. Klinik kullanım öncesi DR tatbikatı bir kez
yapılmalı ve sonucu `docs/KLINIK_DOGRULAMA_PLANI.md` ile birlikte arşivlenmelidir.

## 1. Neyin yedeği alınır?

| Bileşen | İçerik | Yöntem |
|---|---|---|
| PostgreSQL | kullanıcılar, çalışmalar, raporlar, denetim kaydı, ayarlar | `pg_dump` (aşağıdaki playbook) |
| Görüntü dosyaları | DICOM dosyaları, AES-256-GCM ile **şifreli** | `StorageAdapter` (`.data/` ya da S3/MinIO) |
| Anahtar | `DATA_ENCRYPTION_KEY` | **Ayrı** kasada (KMS/parola yöneticisi), yedekle aynı yerde tutulmaz |
| Yedek manifesti | dosya listesi + SHA-256 | `GET /api/admin/backup?download=1` |

> Anahtar ile şifreli veri aynı yerde tutulursa yedek sızıntısı doğrudan hasta
> verisi sızıntısı olur. İkisini ayrı sorumluluk alanlarında saklayın.

## 2. Veritabanı (pg_dump)

```bash
# Günlük tam yedek (sıkıştırılmış, 14 gün saklanır)
pg_dump "$DATABASE_URL" -Fc -Z6 -f "yedek/db-$(date +%Y%m%d-%H%M).dump"

# Doğrulama: yedeğin okunabildiğini ve şemasının beklendiğini denetle
pg_restore --list "yedek/db-YYYYmmdd-HHMM.dump" | grep -q "TABLE DATA studies" \
  || echo "YEDEK BOZUK"

# Geri yükleme (boş veritabanına)
createdb app_db_restore
pg_restore -d app_db_restore --no-owner --clean --if-exists "yedek/db-YYYYmmdd-HHMM.dump"
```

### 2.1 Zamanlanmış, şifreli yedek

`npm run backup:run` tek bir otomasyon işi olarak şu adımları yürütür: `pg_dump`
(custom + sıkıştırma), `pg_restore --list` ile arşiv doğrulaması, kayıtlı dosyaların
manifestini üretme, DB dump'ı ve manifesti **AES-256-GCM** ile şifreleme, ikisini
seçili `StorageAdapter`'a yazma ve `backup.scheduled` denetim kaydı. Manifest en son
yazılır; ikisinin de varlığı koşunun tamamlandığını gösterir. Eksik depo nesnesi,
başarısız doğrulama veya eksik anahtar koşuyu başarısız kılar. `FsStorage` seçiliyse
çıktı aynı makinenin `.data/` dizinindedir — bu tek başına felaket kurtarma/offsite
yedek değildir; offsite için S3/MinIO depolaması ve ayrıca sınanmış geri yükleme gerekir.

```bash
# Linux systemd timer / cron / Kubernetes CronJob; pg_dump ve pg_restore PATH'te olmalı.
# .env'den DATABASE_URL, BACKUP_ENCRYPTION_KEY ve S3_* (veya DB'deki storage ayarı) yüklenir.
npm run backup:run
# Örnek cron (her gün 02:15; uygulama sunucusunda, pg client kurulu):
# 15 2 * * * cd /srv/atikviewer && npm run backup:run >> /var/log/atikviewer-backup.log 2>&1

# S3'ten / depodan database-*.dump.avbkp dosyasını indirdikten sonra:
npm run backup:decrypt -- --in=database.dump.avbkp --out=database.dump
# İsteğe bağlı şifreli manifesti açıp JSON olarak doğrula:
npm run backup:decrypt -- --in=manifest.json.avbkp --out=manifest.json --type=manifest
pg_restore --list database.dump      # betik de bu doğrulamayı yapar
createdb app_db_restore
pg_restore -d app_db_restore --no-owner --clean --if-exists database.dump
```

`BACKUP_ENCRYPTION_KEY`, `DATA_ENCRYPTION_KEY`'den **ayrı** 32 bayt base64 sırdır
(`openssl rand -base64 32`); yedeklerle aynı depoda tutulmamalıdır. Anahtar olmadan
şifreli döküm kurtarılamaz. Varsayılan `BACKUP_MAX_BYTES=268435456` (256 MiB),
bellek tüketimini sınırlar; gerçek DB boyutuna ve sunucu belleğine göre kontrollü
artırılabilir. Geçici açık döküm yalnızca izinleri `0700/0600` olan dizinde tutulur
ve işlem sonunda kaldırılır (SSD/COW üzerinde adli güvenli silme garantisi verilmez).

**RLS ile yedek (kritik):** `TENANT_RLS=force` kuruluysa dökümü alan rol RLS'i
atlamıyorsa `pg_dump` **eksik döküm** üretir (yalnız kapsam içi satırlar). Bu yüzden
`scripts/backup-run.mjs` dökümden önce rolü ölçer: RLS açık + rol süper kullanıcı ve
`BYPASSRLS` değilse betik açık hatayla **durur**. Yedek için ayrı bir `backup` rolu
tanımlayın:

```sql
CREATE ROLE arena_backup LOGIN PASSWORD '…' BYPASSRLS;
GRANT USAGE ON SCHEMA public TO arena_backup;
GRANT SELECT ON ALL TABLES IN SCHEMA public TO arena_backup;
```

`BYPASSRLS` yalnız yedek rolünde olmalı, **uygulama rolünde asla**. Bilinçli istisna
(test/teşhis): `BACKUP_ALLOW_RLS_DUMP=1` — eksik döküm riskini kabul etmiş olursunuz.
Geri yükleme sonrası `TENANT_RLS=force npm run db:rls` ve `db:rls:check` ile
politikaların hâlâ yerinde olduğunu doğrulayın (döküm politikaları taşımaz).

Saklama: en az 7 günlük, tercihen 30 günlük döngü ve **haftalık offsite** kopya
(3-2-1 kuralı). S3 yedekleri için bucket'ı oluştururken **Versioning + Object Lock**
etkinleştirin; ayrıca `S3_BACKUP_OBJECT_LOCK_DAYS` (1..36500) ve
`S3_BACKUP_OBJECT_LOCK_MODE` (`GOVERNANCE` veya `COMPLIANCE`) ayarlayın. `backup:run`
iki `backups/` nesnesine imzalı PUT isteğinde object-lock mode ve retain-until
başlıkları gönderir. Bucket Object Lock desteklemiyorsa veya IAM rolünde
`s3:PutObjectRetention` izni yoksa koşu hata verir; kilit sessizce atlanmaz.
`COMPLIANCE` süresince nesne hiçbir hesapça silinemez; modu/süreyi kurumun mevzuat
ve yasal saklama politikasıyla belirleyin. `FsStorage` WORM değildir; gerekirse
`BACKUP_REQUIRE_OBJECT_LOCK=1` ile yerel disk koşusunu reddedin. Ayrı hesap/kasa ve
3-2-1 kopya yönetişimi kurum sorumluluğundadır.

## 3. Görüntü dosyaları ve manifest

Adaptör iki arka ucu destekler; seçim sırası **ayar → `S3_*` ortamı → yerel disk**.

```bash
# S3/MinIO (MinIO varsayılan yol tarzı adresleme kullanır)
S3_ENDPOINT=https://minio.kurum.local:9000 S3_BUCKET=atikviewer \
S3_ACCESS_KEY_ID=... S3_SECRET_ACCESS_KEY=... S3_REGION=eu-central-1 npm start
# AWS/R2 gibi sanal host kullanan servisler için: S3_VIRTUAL_HOST=1
```

Manifest üretme ve doğrulama (yönetici oturumu gerekir):

```bash
curl -s -b cookies.txt "https://radyo.kurum.local/api/admin/backup?download=1" -o yedek-$(date +%F).json
# Depodaki dosyaları manifeste karşı doğrula (DR tatbikatının makine adımı)
curl -s -b cookies.txt -X POST -H 'Content-Type: application/json' \
     -H "x-csrf-token: $(grep av_csrf cookies.txt | awk '{print $7}')" \
     -d "{\"verify\": $(cat yedek-2026-01-15.json)}" \
     https://radyo.kurum.local/api/admin/backup
```

Yanıt: `{ ok, errors[], warnings[], checked, summary }`. `summary` örneği:
`412 dosya / 3.2 GB / 412 denetlendi / 0 eksik / sağlam`.

```bash
# Elle (tarayıcıdan bağımsız) doğrulama — CI/otomasyon için
node scripts/supplychain.mjs verify --dir <sürüm-klasörü> --strict
```

### 3.1 Tek tuşla tatbikat (`/api/admin/backup/drill`)

**Yönetim → Yedekleme & DR** panelindeki tatbikat, o anda depoda bulabildiği
kayıtlı dosyalardan yeni bir manifest üretir ve bunları aynı depodan tekrar okuyup
karşılaştırır; istenirse bellekte yazma/okuma provası yapar. Bu, daha önce alınmış
bağımsız bir yedeği, veritabanını veya felaket sonrası gerçek geri yüklemeyi doğrulamaz.
Eksik veya okunamayan DB kayıtları sonuçta hata olarak görünür; boş sonuç başarı sayılmaz.
Depo listesi alınamazsa denetim başarısızdır. Bu, bağımsız yedek, veritabanı veya
kurtarılabilirlik kanıtı değildir; yerel denetim geçse bile DR hazır/yeşil denmez.
Eski sürüm tatbikat kayıtları güvenilir kabul edilmez; yeni denetim gerektirir.

```bash
# Durum: son tatbikat + hazırlık değerlendirmesi
curl -s -b cookies.txt https://radyo.kurum.local/api/admin/backup/drill

# Bellek içi prova (eski bir manifesti doğrulamaz)
curl -s -b cookies.txt -X POST -H 'Content-Type: application/json' \
     -H "x-csrf-token: $(grep av_csrf cookies.txt | awk '{print $7}')" \
     -d '{"restoreTrial": true}' \
     https://radyo.kurum.local/api/admin/backup/drill
```

Dosya başına durum: `saglam`, `ozet-uyusmuyor`, `eksik`, `okunamadi`, `cozulemedi`, `yalniz-sifreli`, `yazilamadi`.
Sözleşmeler:

- Çözücü (anahtar) yoksa **açık içerik özeti doğrulanamaz** → `cozulemedi`.
  Tatbikat `ok: false` döner; sessiz başarı yoktur. `shaScope: "cipher"` olan
  dosyaların yalnız şifreli bayt bütünlüğü doğrulanır; genel sonuç başarılı sayılmaz (bütünlük ≠ içerik kurtarma).
- Geri yükleme provası **bellek içi** yazar-geri okur; gerçek depoya yazmaz,
  dosya silmez. Bozulan bayt prova `failed` sayacına düşer.
- Manifest dışındaki depo dosyaları `extra` olarak raporlanır, **silinmez**.
- Sonuç `drill.last` ayarına ve `backup.drill` denetim kaydına yazılır; tatbikat
  tarihi/süresi/sonucu arşivlenebilir (kontrol listesi §5).

Hazırlık değerlendirmesi (`readiness`) son tatbikat tarihini ve sonucunu kullanır;
bu değer bir bağımsız yedeğin tarihini veya kurtarılabilirliğini kanıtlamaz;
başarılı yerel denetim de **DR hazır demek değildir**.

### 3.1.1 Geri yükleme planı sihirbazı (panel)

**Yönetim → Yedekleme & DR → «Yedekten geri yükleme planı»** dört adımdır; her
adım kanıt üretir ve adım atlanamaz (`src/lib/restoreWizard.ts`):

| Adım | Ne yapılır | Ne yazılır |
|---|---|---|
| 1 · Manifest seç | `GET ?download=1` ile indirilmiş JSON yüklenir; biçim/sürüm doğrulanır | Geçersiz biçim reddedilir; geçerli biçimde değiştirilmiş bir manifestin kökeni veya özgünlüğü bu adımda kanıtlanmaz |
| 2 · Bütünlük denetimi | `POST { verify }` | Depodaki özetler tutuyor mu, kaç hata/uyarı |
| 3 · Plan | `POST { restore }` | Manifestteki aynı, farklı veya eksik girdiler; manifest dışı nesneler taranmaz |
| 4 · Onay ve rapor | Onay kutucuğu + `⤓ DR raporunu indir` | Denetim kanıtı metni (kim, ne zaman, hangi manifest, hangi plan, sınırlar) |

Sözleşmeler:

- **Sihirbaz bayt yazmaz.** Manifest dosya **içeriği** taşımaz; `POST /api/admin/backup`
  yalnız plan üretir. Bu yüzden son adım "geri yükleme tamamlandı" **demez**; planı
  ve sınırları raporlar. Gerçek yazma, depo erişimiyle ayrı bir iştir (madde 4).
- Manifest indirme sırasında kayıtlı bir nesne bulunamazsa **409**, depo okuma
  hatası adaptörden iletilirse **503**, boş kayıt kümesinde **409** döner; kısmi
  veya boş manifest indirilmez. Yerel dosya adaptörü okuma hatalarını da eksik
  sayabildiği için bunlar 409 olarak görünebilir. Bu, önceki sessiz atlama
  davranışından farklıdır; API tüketicileri hatayı ele almalıdır. Denetim yalnız
  manifestteki girdileri kapsar; işlem DB/depo anlık görüntüsü veya bağımsız
  yedek değildir, eşzamanlı değişiklikler ve manifest dışı nesneler doğrulanmaz.
- Denetimde **hata varsa veya sonuç başarısızsa plan üretilmez**; tekrar denetim önceki plan/onayı geçersizleştirir.
- Depoda içeriği olmayan dosya `yazılamaz` olarak sayılır — uydurma başarı yok.
- `shaScope: "cipher"` girdiler için yalnız depodaki bayt özeti karşılaştırılır;
  bunun şifreli içerik olduğunu veya açık içeriğin doğrulandığını kanıtlamaz.
- Önceki sürümlerde, başarıyla çözülen depolanmış baytlar için manifestte
  `encrypted: false` yanlış yazılmış olabilir. Bu eski manifestler değiştirilmez;
  yetkili ekip özgün anahtarlarla kaynağı incelemeli ve gerekirse yeni manifest
  üretmelidir. Tatbikatla indirilen yeni manifestler de şifreleme işaretini korur. Yeni manifest de bağımsız yedek veya kurtarılabilirlik kanıtı değildir.
- Bu uç yalnız manifestteki anahtarları okur; manifest dışı nesneler taranmadığından `extra: []` depoda fazla nesne olmadığı anlamına gelmez (`extraScope: not-enumerated`). Hiçbir nesne silinmez.
- **Veritabanı kapsam dışıdır** (`pg_dump`/`pg_restore`, madde 2).
- DR plan raporu dosya adları, hata/uyarılar, depo anahtarları, sayaçlar ve işlemi yapan kullanıcıyı içerir;
  anahtarlar veya kullanıcı adı kişisel/hassas bilgi içerebilir. Raporu kurumun
  erişim ve saklama politikalarına göre koruyun.
- Test: `npm run test:restore-wizard` (saf mantık; gerçek geri yükleme değildir).

### 3.2 Nesne deposu duruşu (`/api/admin/backup/posture`)

"Object Lock var" demek yapılandırmayı okumakla kanıtlanmaz: yedeklerin **kilitli
yazılabildiğini** ve uygulamanın `s3:PutObjectRetention` yetkisi olduğunu
göstermek gerekir. Panel: **Yönetim → Yedekleme & DR → Nesne deposu duruşu**.

```bash
# Salt okuma: sürümleme + Object Lock yapılandırması
curl -s -b cookies.txt https://radyo.kurum.local/api/admin/backup/posture

# Yazma sondası: kilitli sonda nesnesi yaz → PUT ?retention → temizle
curl -s -b cookies.txt "https://radyo.kurum.local/api/admin/backup/posture?probe=1"
```

- Sürümleme `Suspended` ya da Object Lock yok + yedek kilidi zorunlu
  (`S3_BACKUP_OBJECT_LOCK_DAYS`) → **kritik**.
- Sonda `PUT ?retention` **403** dönerse `s3:PutObjectRetention` yetkisi yok →
  **kritik**; yedekler kilitli yazılamaz.
- Sonda nesnesi `_dr-probe/` altına yazılır, GOVERNANCE (5 dk) ile kilitlenir ve
  `x-amz-bypass-governance-retention` ile silinir. Temizlik başarısız olursa nesne
  saklama süresi dolunca silinebilir hâle gelir (raporda görünür).
- Yerel disk arka ucunda sürümleme/Object Lock **yoktur**; panel bunu yeşil saymaz.
- Sonda yalnız düğmeyle çalışır ve `backup.posture` denetim kaydı üretir.

### 3.3 DR defteri (`/api/admin/backup/ledger`)

Tatbikat sonucunun kurumun DR defterine **kanıtla** aktarılması:

```bash
# Defter + hash zinciri doğrulaması
curl -s -b cookies.txt https://radyo.kurum.local/api/admin/backup/ledger

# Son tatbikatı deftere işle (aynı kayıt ikinci kez işlenmez)
curl -s -b cookies.txt -X POST -H 'Content-Type: application/json' \
     -H "x-csrf-token: $(grep av_csrf cookies.txt | awk '{print $7}')" \
     -d '{"note":"yıllık DR tatbikatı"}' \
     https://radyo.kurum.local/api/admin/backup/ledger

# Kurum defterine/Excel'e aktarım
curl -s -b cookies.txt -OJ "https://radyo.kurum.local/api/admin/backup/ledger?format=csv"
```

- Her kayıt `prevHash` taşır; bir satır değişirse **zincir kırılır** ve panel
  kırılma sırasını gösterir (`verify.brokenAt`).
- Defter 500 kayıtta kırpılır; kırpılmış defter geçerlidir ve `truncated: true`
  ile bildirilir.
- **Sınır:** bu, kurumun kendi DR defteri değildir; e-imzalı deftere aktarım ve
  dış zaman damgası kurumun sorumluluğundadır. Zincir yalnız uygulama içi
  bütünlüğü kanıtlar.

## 4. Felaket senaryoları

### 4.1 Disk arızası (veritabanı sağlam, dosyalar gitti)

1. Yeni makinede `.env` içine **aynı** `DATA_ENCRYPTION_KEY` yazılır.
2. `StorageAdapter` yeni diske/S3'e yönlendirilir.
3. Yetkili yönetici, kurumun onaylı depolama prosedürüyle **gerçek yedek
   nesnelerini** yeni depoya kopyalar; hedef izolasyonu ve yazma izinleri önce
   doğrulanır. `POST /api/admin/backup` içindeki `{"restore": <manifest>}`
   yalnız plan üretir; **S3'ten kopyalama veya geri yükleme yapmaz**.
4. Daha önce kaydedilmiş uygun manifestle `verify` çağrısı özetleri kontrol eder;
   ayrıca veri tabanı–nesne eşleşmesi, anahtarla şifre çözme ve kurumun uygulama
   kontrolleri ayrı doğrulanır. Hatalar yok diye tek başına tam DR başarısı denmez.

> Manifest dosya **içeriği taşımaz**; içerik depoda (S3/disk) durur. Depo da
> kaybolduysa dosya düzeyi yedek (S3 versiyonlama / offsite kopya) gerekir.

### 4.2 Veritabanı kaybı

`pg_restore` ile en son dökümü geri yükle → uygulamayı başlat → `Yönetim →
Güvenlik → Mevcut kayıtları şifle` durumunu kontrol et. Denetim kaydı
zinciri (`audit_logs.prev_hash/hash`) bozulmuşsa döküm sonrası ilk satırdan
itibaren doğrulanmalıdır.

### 4.3 Anahtar kaybı

Şifreli dosyalar çözülemez (`[çözülemedi]`). Manifestte bu dosyalar
`shaScope: "cipher"` olarak işaretlenir; bütünlükleri doğrulanabilir ama içerik
kurtarılamaz. **Anahtar kaybı = veri kaybı**; bu yüzden anahtar yedeği zorunludur.

## 5. Tatbikat kontrol listesi

- [ ] `pg_dump` alındı ve `pg_restore --list` ile doğrulandı
- [ ] Boş bir veritabanına geri yükleme yapıldı, uygulama açıldı, bir rapor görüntülendi
- [ ] Manifest indirildi, `verify` → `ok: true`
- [ ] Rastgele bir görüntü dosyası silinip `restore` ile geri getirildi
- [ ] Silinen dosya `verify` ile **hata** olarak raporlandı (negatif test)
- [ ] Anahtar ayrı kasada; yedekle aynı ortamda değil
- [ ] Tatbikat tarihi, süresi ve sonucu arşivlendi
- [ ] `/api/admin/backup/posture?probe=1` → sürümleme + Object Lock + `s3:PutObjectRetention` doğrulandı
- [ ] Tatbikat sonucu DR defterine işlendi (`POST /api/admin/backup/ledger`) ve CSV arşivlendi
- [ ] `/api/admin/backup/drill` (POST, `restoreTrial: true`) → `ok: true`, `readiness.level: ok`
- [ ] Bozulmuş kopya ile tatbikat **başarısız** dönüyor (negatif test: bir dosyanın son baytını değiştir)

## Denetim arşivi ve saklama politikası (g-audit-export)

Denetim kayıtları hukuken **değiştirilemez** olmalıdır; bu yüzden `audit_logs` tablosu
DB tetikleyicisiyle UPDATE/DELETE işlemlerine kapalıdır. Saklama politikası bu yüzden
"siler" değil, **şifreli arşive kopyalar**:

```bash
AUDIT_RETENTION_DAYS=2190        # 6 yıl (mevzuata göre; TANIMSIZ = politika kapalı)
AUDIT_ARCHIVE_DIR=audit-archive  # depolama adaptörü içindeki dizin (fs veya S3)
AUDIT_ARCHIVE_BATCH=1000         # koşu başına en çok kayıt (üst sınır 5000)
# AUDIT_ARCHIVE_KEY=...          # yoksa imza anahtarı ana halkadan türetilir
```

- **Varsayılan yok:** `AUDIT_RETENTION_DAYS` tanımsızsa hiçbir kayıt arşivlenmez/silinmez.
  Yanlış yapılandırılmış bir "0 gün" kurulumu tüm izi silmek olurdu; bu yüzden değer
  sayı değilse/0/negatifse politika kapalı sayılır.
- **Zincir bozuksa hiçbir şey taşınmaz** (`verifyChain()` yeşil olmalı) — delil korunur.
- Arşiv: AES-256-GCM şifreli `.jsonl.enc` + **HMAC-SHA256 imzalı** `.manifest.json`
  (`count`, `firstId`, `lastId`, `prevHash`, `lastHash`, `cipherSha256`).
- Uçlar (yalnız yönetici): `GET /api/audit/archive` (durum), `POST /api/audit/archive`
  (koşu, `audit.archive` olarak denetlenir), `GET /api/audit/archive/verify` (imza +
  şifre çözme + içerik SHA-256 + satır zinciri doğrulaması). Doğrulama **ayrı uçtur**:
  duyarlı işlem kullanıcı parametresiyle seçilmez.
- Panel: Yönetim → Denetim → "Şifreli arşiv ve saklama politikası" (koşu + doğrula).
- **Zamanlanmış koşu:** makine ucu `POST /api/audit/archive/sweep` yalnızca
  `Authorization: Bearer $CRON_SECRET` kabul eder (sabit zamanlı karşılaştırma; sır
  tanımsızsa 503, yanlışsa 401). `npm run audit-archive` bir parti çalıştırır;
  `npm run audit-archive -- --until-done` en çok 50 partiyle eski kayıtları bitirir.
  Cron/K8s CronJob/Task Scheduler ortamında `CRON_SECRET` ve `APP_URL` verin.
  Her başarılı çağrı `audit.archive_auto` olarak denetlenir. Elle yönetici koşusu
  için `POST /api/audit/archive` kullanılmaya devam eder.
- **Fiziksel silme (plan üretilir, DDL çalıştırılmaz):** arşiv kopyaladıktan sonra
  canlı tablodan silme DB tarafında (tablo partisyonu + bakım penceresi) yapılır;
  uygulama "sildim" demez. `GET /api/audit/archive/purge` (yalnız yönetici) bu işi
  **denetlenebilir bir plana** çevirir:
  - `src/lib/auditPurgePlan.ts` saf çekirdek: **aylık** karar (`silinebilir`,
    `kismi-ay`, `kismi-arsiv`, `arsiv-yok`, `arsiv-gecersiz`, `pencere-ici`, `ayrilmis`, `kapali`).
  - Bir ay `silinebilir` olmak için üç şart birden gerekir: ay **tamamen** politika
    eşiğinin dışında, arşivi **doğrulanmış** (imza + zincir) ve o ayın arşivleri
    canlı tablodaki satır sayısı kadar satır içeriyor (canlıda satır kalmadıysa `ayrilmis`).
    Eksik/fazla her durum **kilitlidir** — "muhtemelen tamamdır" diye silme önerilmez.
  - Sayım okunamazsa (`null`) ay kilitlidir; bağlantı yokken "0 satır" denmez.
  - Betik `DETACH PARTITION` + `audit_cold` şemasına taşıma üretir; **`DROP TABLE`
    üretmez** (ayrı karar) ve başlığı "Uygulama bu betiği ÇALIŞTIRMAZ" der.
  - Plan **HMAC-SHA256** ile imzalanır (`AUDIT_PURGE_KEY`; yoksa imzasız olduğu
    açıkça söylenir) — DBA çalıştırdığı betiğin bu plandan geldiğini doğrular.
  - Ön koşul: `audit_logs` aylık aralıklı partisyonludur (`PARTITION BY RANGE (ts)`);
    partisyon geçişi kurulumun migration'ında yapılır, uygulama çalışma anında DDL
    üretmez. Partisyon yoksa plan yine üretilir ama aylık liste boş kalır.
  - Denetim: `audit.purge_plan` (ay sayısı, silinebilir sayısı, imzalı mı, arşiv
    doğrulaması) — arşiv içeriği veya hasta verisi denetime yazılmaz.
  Test: `npm run test:audit-purge-plan` (47 doğrulama).

## Veri sahibi başvurusunda yedek imhası

Yedekler uygulama tarafından silinemez; başvuru geldiğinde yedek kopyaların
envanteri, saklama penceresi ve imha kanıtı kurum prosedürüne göre yürütülür.
Adım adım akış (piksel temizliği ve kapanış kontrol listesiyle birlikte):
`docs/VERI_SAHIBI_BASVURUSU.md` §6.
