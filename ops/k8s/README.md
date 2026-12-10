# Toplu içe aktarma worker'ı — Kubernetes (f-batch)

Bu dizin, `batch_import_queue` kuyruğunu işleyen **worker pod**'unun dağıtım
tanımlarını taşır. Kuyruk, tur planlaması, çoklu-worker kilidi ve hata raporu
uygulama kodundadır (`src/lib/batchImport.ts`, `src/lib/server/batchImportRepo.ts`,
`scripts/batch-worker.ts`); burada yalnız **çalıştırma** vardır.

| Dosya | Ne zaman |
| --- | --- |
| `batch-worker-cronjob.yaml` | Sürekli akış: inbox klasörü 15 dakikada bir taranır, kuyruğa alınır, tek tur işlenir. |
| `batch-worker-job.yaml` | Tek seferlik büyük göç (ilk arşiv yüklemesi). |

## 1. İmaj

```bash
docker build --target worker -t <registry>/atikviewer-worker:0.2.0 .
docker push <registry>/atikviewer-worker:0.2.0
```

Tanımlardaki `image:` etiketi bu sürümle **aynı olmalı**; `npm run test:batch-deploy`
etiketi Dockerfile'daki hedefle birlikte doğrular.

Worker imajı `runner` imajından farklıdır: `scripts/batch-worker.ts`,
`scripts/batch-manifest.ts`, `src/lib/**` ve `tsx` içerir; Next.js sunucusu
çalıştırmaz.

## 2. Ön koşullar

```bash
kubectl create namespace atikviewer

# Uygulama/RLS rolüyle bağlantı — sahip (postgres) rol KULLANMAYIN: RLS atlanır.
kubectl -n atikviewer create secret generic atikviewer-secrets \
  --from-literal=database-url='postgresql://arena_app:***@db:5432/app_db' \
  --from-literal=data-encryption-key="$(openssl rand -hex 32)"

# Worker'ın okuyacağı DICOM'lar (ReadWriteMany).
kubectl -n atikviewer apply -f - <<'EOF'
apiVersion: v1
kind: PersistentVolumeClaim
metadata:
  name: atikviewer-batch-inbox
spec:
  accessModes: [ReadWriteMany]
  resources:
    requests:
      storage: 500Gi
EOF
```

Yerel disk depolama modunda ayrıca `atikviewer-data` (ReadWriteMany, uygulamanın
`.data` birimiyle **aynı**) gerekir. S3/MinIO kullanıyorsanız (`S3_ENDPOINT`,
`S3_BUCKET`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`) `app-data` bağlamasını ve
PVC'yi her iki tanımdan da kaldırın.

## 3. Çalıştırma

```bash
kubectl -n atikviewer apply -f ops/k8s/batch-worker-cronjob.yaml
kubectl -n atikviewer create job --from=cronjob/atikviewer-batch-worker batch-worker-manual
kubectl -n atikviewer logs job/batch-worker-manual -f      # tur özeti + kilit sayaçları
```

## 4. Davranış ve sınırlar

- **Sabit `BATCH_ID`** (`inbox`): aynı dosya her turda yeniden kuyruğa girmez
  (`(batch_id, name)` üzerinde `onConflictDoNothing`). **İşlenen dosyaları
  inbox'tan arşive taşımak operasyonel adımdır** — kuyruk bunu sizin yerinize
  yapmaz; taşınmayan dosyalar turda yeniden denenmez, kuyrukta kalır.
- **Tur bütçesi**: `--max-bytes` (CronJob 200 MiB, Job 500 MiB) ve `BATCH_MAX_BYTES`
  aynı değeri taşır. İş bırakılırsa worker `kuyrukta iş kaldı` yazar; bir sonraki
  tur devam eder (imleç `cursorId` turlar arasında sürer).
- **Kilit**: `BATCH_LEASE_MS` (CronJob 15 dk, Job 30 dk) bir turun üst süresine
  göre seçilir. Pod çökerse kilit süre dolunca devralınır.
- **Yeniden deneme**: geçersiz DICOM yeniden denenmez, hata raporunda gruplanır;
  ağ/5xx/429 backoff ile denenir.
- **Güvenlik**: `runAsNonRoot`, `readOnlyRootFilesystem`, tüm yetenekler kapalı,
  servis hesabı belirteci bağlanmaz; sırlar yalnız Secret'tan gelir. Tanımlarda
  düz metin parola **yoktur** (`npm run test:batch-deploy` bunu da denetler).
- **RLS**: kuyruk ve depolama sistemi geneli işlenir; yine de bağlantı **uygulama
  rolüyle** kurulmalıdır — sahip rolle bağlanmak tenant izolasyonunu sessizce
  atlar (`docs/KURUM_IZOLASYONU.md`).
- **Gözlem**: worker stdout'a tur özeti yazar (Log Loki'ye gidiyorsa
  `kubectl logs` yerine oradan izleyin). Kuyruk durumu API'de:
  `GET /api/ingest/batch?plan=1&limit=&maxBytes=` (durum değiştirmez, payload dönmez).
- **Bu tur teslim edilmedi**: PACS STOW **gönderim** kuyruğuyla ortak yürütücü
  (tek tur döngüsü, tek backoff politikası) ve otomatik ölçekleme (KEDA/HPA
  ölçütü). İkisi de kurum altyapı kararı gerektirir.
