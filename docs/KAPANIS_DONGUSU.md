# Kritik sonuç kapanış döngüsü ve takip görevleri

Bu belge, bir kritik bulgunun **"sistemden çıktı mı, kime ulaştı, kim doğruladı"**
zincirinin nasıl işletildiğini ve denetimde nasıl kanıtlandığını anlatır.
Klinik karar üretmez; iş akışının izlenebilirliğini sağlar.

## 1. Neden

Radyolojide en riskli an, bulgunun **görüldüğü** an değil, **karşı tarafa
ulaşmadığı** andır. Piyasadaki ürünler (PowerScribe, Aidoc, Viz.ai, Nuance) bu
yüzden "closed-loop" kaydı tutar: bildirim → alındı → iletildi →
gerekirse eskalasyon → sonucun hasta kaydına işlendiğinin doğrulanması.

ATIKVIEWER'da bu zincir dört katmandır:

| Katman | Ne yapar | Nerede |
|---|---|---|
| Kural | Süre eşikleri, eylem kararı, kapanış özeti (saf, DB'siz) | `src/lib/closeLoopRules.ts` |
| Uygulama | Eskalasyon, hatırlatma, takip uyarısı, kanal gönderimi | `src/lib/server/closeLoopSweep.ts` |
| Tetikleme | Zil (otomatik 5 dk + elle), zamanlanmış uç/betik | `NotificationsBell.tsx`, `/api/notifications/sweep`, `scripts/close-loop-sweep.mjs` |
| Kanıt | Denetim kaydı + kapanış defteri dışa aktarımı | `audit()`, `GET /api/notifications?ledger=1` |

## 2. Süre politikası

| Önem | Alınmalı | Eskalasyon |
|---|---|---|
| kritik | 15 dk | 30 dk |
| yüksek | 60 dk | 120 dk |
| orta / düşük / bilgi | 4 saat | yok |

Eşikler `policyFor()` içinde tek yerde tanımlıdır. Süre aşımı **hatırlatma**
üretir; hatırlatma aralığı 15 dakikadır ve `notifications.last_reminder_at`
ile damgalanır (aynı bildirim için saniyede bir uyarı üretilmez).

> Politika değerleri kurumunuzun prosedürüne göre değiştirilmelidir; buradaki
> sayılar literatürde yaygın kabul gören başlangıç değerleridir, klinik
> doğrulama değildir.

## 3. Eskalasyon

Eskalasyon hedefi rollerle tanımlıdır: `ikinci-hekim`, `sorumlu-uzman`,
`kurum-nobet`. Hedef hem serbest metin (`relayedTo`) hem **ayrıştırılmış
alanlar** (`escalation_role`, `escalation_contact`) olarak saklanır; böylece
raporlama sorgulanabilir olur. Geçersiz rol sessizce varsayılana düşmez —
istek 400 ile reddedilir (yanlış hedefe kayıt oluşmasın).

Eskalasyon **bir kez** yapılır; sonraki taramalar yalnız hatırlatma üretir.

## 4. Takip görevleri

Onaylı raporun "Öneri" metni otomatik göreve dönüşür (`createFollowupFromReport`).
Son tarih yaklaştığında (14 gün), bugün olduğunda veya geçtiğinde tarama uyarı
üretir; aynı görev için 24 saatte birden fazla uyarı gönderilmez.

Görev kapanışı **kanıtla** yapılır:

- "Tamamlandı" tek başına yeterli değildir; sonuç metni (`outcome_text`) ve
  doğrulayan kişi/zaman (`confirmed_by`, `confirmed_by_name`, `confirmed_at`)
  kaydedilir. HBYS/RIS iadesi eşleştirmesi de bu yolu kullanır.
- Arayüzde kapanış satırı "doğrulayan: …" veya "doğrulama kaydı yok" der;
  eksik adım gizlenmez.

## 5. Zamanlama (üretimde zorunlu)

Kapanış döngüsü **birinin düğmeye basmasına bırakılamaz**. Sunucuda sır tanımlayın
ve 5 dakikada bir çağırın:

```dotenv
CRON_SECRET=<uzun rastgele değer>
ESCALATION_ROLE=ikinci-hekim
ESCALATION_CONTACT=Dr. A. Yılmaz — 0212 000 00 00
```

```cron
*/5 * * * * APP_URL=https://atikviewer.kurum.local CRON_SECRET=... \
  node /opt/atikviewer/scripts/close-loop-sweep.mjs
```

systemd timer:

```ini
# /etc/systemd/system/atikviewer-sweep.timer
[Timer]
OnBootSec=2min
OnUnitActiveSec=5min
[Install]
WantedBy=timers.target
```

```ini
# /etc/systemd/system/atikviewer-sweep.service
[Service]
Type=oneshot
WorkingDirectory=/opt/atikviewer
Environment=APP_URL=https://atikviewer.kurum.local
EnvironmentFile=/etc/atikviewer/cron.env
ExecStart=/usr/bin/node scripts/close-loop-sweep.mjs
```

Uygulama sunucusunda HTTP olmadan (tek örnek, doğrudan DB):

```bash
DATABASE_URL=postgresql://... node scripts/close-loop-sweep.mjs --direct
```

### İkinci okuma hatırlatması (ayrı zamanlayıcı)

Peer atamaları da zamanlanmıştır — ama **farklı** eşiklerle ve farklı bir uçla:

```bash
# her gün 07:00 (Bearer CRON_SECRET; aynı sır iki uçta da geçerli)
curl -fsS -X POST -H "Authorization: Bearer $CRON_SECRET" \
  https://atikviewer.kurum.local/api/reports/peer-assignments/sweep

# kurulum sırasında önizleme: kimseye göndermez, yalnız karar verir
curl -fsS -X POST -H "Authorization: Bearer $CRON_SECRET" \
  "https://atikviewer.kurum.local/api/reports/peer-assignments/sweep?dryRun=1"
```

| Kural | Değer | Neden |
|---|---|---|
| İlk hatırlatma | 3 gün | ikinci okuma bir hafta içinde beklenir; 1. günde uyarmak gürültü |
| Tekrar aralığı | 3 gün | aynı kişiye günde bir kezden fazla ileti yok |
| Eşik yükseltme | 14 gün, **bir kez** | iki hafta geçen atama artık kapanmıyor; önem `orta`→`yuksek` |
| Kanal | kimliksiz | hasta adı/numarası, gerekçe notu gönderilmez |

Yanıt yalnız sayaçtır (`scanned`, `reminded`, `escalated`, `skippedNoStudy`);
`skippedNoStudy` **çalışma UID'i olmayan** atamalardır — bunlar bilinçli olarak
atlanır çünkü UID'siz zil bildirimi bütün kurumlara görünürdü. Denetim:
`peer.assign_remind`, `peer.assign_escalate`, `peer.assign_sweep`.

Aynı kapı kodu iki uçta da tek modüldedir (`src/lib/server/cronAuth.ts`) —
biri Bearer, diğeri oturum yolunu kullanır; demo modunda ikisi de yalnız Bearer.

`CRON_SECRET` tanımlı değilse zamanlanmış uç **kapalıdır** (401). Bu bilinçli bir
karardır: kimlik doğrulaması olmayan bir "herkes eskalasyon açabilir" ucu
bırakılmaz. Oturumlu kullanıcılar için elle "Süre taraması" ve arayüzdeki
otomatik tarama (5 dk, yalnız sekme görünürken) çalışmaya devam eder.

### HBYS/RIS sonuç çekimi (ayrı zamanlayıcı)

Takip görevlerine sonuç taşıyan çekim de zamanlanabilir. Zamanlama **uygulama
içinden** yönetilir (Yönetim → Entegrasyon kartı): açık/kapalı ve aralık
(5–1440 dk) `app_settings` içinde saklanır. Zamanlayıcı yalnız uca POST eder;
vade kontrolünü **uç** yapar, erken çağrı çekim yapmaz.

```bash
# her 5 dakika: uç, aralık dolmadıysa ran:false döner (ağ/DB dışında iş yapmaz)
*/5 * * * * curl -fsS -X POST -H "Authorization: Bearer $CRON_SECRET" \
  https://atikviewer.kurum.local/api/his/results/sweep

# elle: vadeyi beklemeden çalıştır / önizle
curl -fsS -X POST -H "Authorization: Bearer $CRON_SECRET" -H "Content-Type: application/json" \
  -d '{"force":true}' https://atikviewer.kurum.local/api/his/results/sweep
curl -fsS -X POST -H "Authorization: Bearer $CRON_SECRET" -H "Content-Type: application/json" \
  -d '{"dryRun":true}' https://atikviewer.kurum.local/api/his/results/sweep
```

| Kural | Değer | Neden |
|---|---|---|
| Varsayılan | **kapalı**, 15 dk | kurulum kendi HBYS'sini bağlamadan dış çağrı yapılmaz |
| FHIR yapılandırması | `FHIR_URL`, `FHIR_TOKEN` ya da `FHIR_USER`+`FHIR_PASSWORD`; kurum başına `FHIR_URL_<KOD>` ailesi | kimlik **veritabanına yazılmaz**; kurum değişkeni tanımlıysa yalnız o kullanılır (kurulum kimliği kurum adresine sızmaz); eksikse tur 503 + eksik adlar |
| Başarısız tur | kaydedilir, sonraki deneme **aralık kadar** sonra | aynı hatayı saniyede bir tekrarlamamak için |
| Önizleme (`dryRun`) | kuyruğa yazmaz, görev kapatmaz, **son turu ilerletmez** | önizleme gerçek turu bastırmasın |
| Tur kaydı | yalnız sayaç (`accepted/matched/unmatched/duration`) | sonuç metni ve hasta kimliği kayda girmez |
| Denetim | `his.result_pull_schedule`, `his.result_pull` | kim/ne zaman, kaç kayıt |

FHIR `imagingStudy` **dizisi** olarak da okunur (bazı sağlayıcılar tek nesne
döndürür): dizi okunmadığında çalışma UID'si boş kalıyor ve görev sessizce
eşleşmiyordu. Boş/geçersiz sonuç zamanı turu düşürmez; kapanış «şimdi» damgası alır.

## 6. Kanıt ve denetim

Her adım hash zincirli denetim kaydına yazılır:

| Eylem | Ne zaman |
|---|---|
| `notify.critical` | AI kritik bulgu bildirimi gönderildiğinde |
| `notify.ack` | "Alındı" işaretlendiğinde |
| `notify.relay` | İletildi/eskalasyon kaydı eklendiğinde |
| `notify.escalate` | Süre aşımı nedeniyle otomatik eskalasyonda |
| `notify.remind` | Hatırlatma üretildiğinde (sayaç + süre) |
| `notify.followup_due` | Takip son tarihi uyarısı |
| `notify.followup_outcome` | Sonuç hasta kaydına işlendi olarak doğrulandığında |
| `notify.sweep` | Tarama çalıştığında (kim/kaç kayıt) |
| `notify.ledger_export` | Kapanış defteri dışa aktarıldığında |

Akreditasyon/denetim için dışa aktarım:

```bash
curl -H "Cookie: <oturum>" "https://.../api/notifications?ledger=1&format=txt"
```

Satır biçimi: `#id alındı: <ISO> · iletildi: <kanal> @ <ISO> · eskalasyon: rol @ <ISO> · durum: …`
Hasta kimliği bu çıktıda **yoktur** (yalnız bildirim kimliği ve zaman damgaları).

## 7. Gizlilik

- Dış kanallara (webhook/e-posta/SMS/pager) giden özet mesaj hasta adı veya
  hasta kimliği taşımaz.
- Bildirim gövdesinde hasta kimliği yoktur; yalnız modalite ve çalışma UID'si.
- Kapanış defteri kimliksizdir.

## 8. Testler

```bash
# Kural katmanı (DB'siz, hızlı)
npx tsx tests/close-loop-rules.test.ts

# Gerçek PostgreSQL: eskalasyon tekilliği, hatırlatma aralığı, takip uyarısı,
# kapanış kanıtı, defter ve hatalı rol reddi
node scripts/local-postgres.mjs start
DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:55432/app_db \
CLOSE_LOOP_INTEGRATION=1 npm run test:close-loop-integration
```

CI'da `build` işi bu entegrasyon testini de çalıştırır (`CLOSE_LOOP_INTEGRATION=1`).

## 9. Bilinen sınırlar

- Tarama **polling**'dir; olay tabanlı kuyruk (BullMQ/pg_notify) yoktur. 5 dakikalık
  gecikme kabul edilebilir; daha sıkı SLA için aralığı düşürün.
- Mobil push yoktur; masaüstü bildirimi (Notification API) tarayıcı iznine bağlıdır.
- Eskalasyon "ikinci hekim" kişisini sistem **seçmez**; hedef rol + iletişim
  bilgisi operatör tarafından verilir. Nöbet çizelgesi entegrasyonu yoktur.
- Takip uyarısı gönderimi kanal tanımlı değilse yalnız uygulama içinde görünür.
