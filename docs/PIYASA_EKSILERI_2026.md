# ATIKVIEWER — 2026 Piyasa Eksikleri ve Ürün Fikirleri

> Bu belge, [PIYASA_ANALIZI.md](PIYASA_ANALIZI.md) ve uygulamadaki **📊 Kıyaslama**
> (`/kiyaslama`) ekranını tamamlar. Amaç: “piyasada var ama bizde yok/kısmi olan”
> her işi tek yerde toplayıp, her biri için **neyi, neden, nasıl** sorusuna somut
> yanıt vermektir.
>
> **Sabit kural:** Tüm özellikler araştırma/demo çerçevesindedir; klinik doğrulama
> olmadan tanı/ölçüm olarak sunulamaz ve “hekim onayı” zorunluluğu bozulmaz.
> Bu listedeki öğeler ürün yol haritası adayıdır, klinik iddia değil.

### AI Triaj İş Listesi (araştırma/demonstrasyon)

Çalışma listesinde **AI Triaj** sekmesi, onaylı iş durumunda olmayan çalışmaları
mevcut AI skoruna göre gösterir; analiz edilmemiş ve simüle edilmiş kayıtlar
açıkça işaretlenir. Liste en fazla 500 kayıt içerir, daha fazla kayıt varsa
uyarı verir. Skor çalışma kaydındaki son analiz veya rapor bilgisinden gelir; bulgu gerekçesi, bağımsız
karar kaydı ve gerçek zamanlı güvenlik ağı bu sürümde yoktur. İş durumu ile
rapor durumu farklı olabilir ve ayrı gösterilir. Statik demo sunucu kuyruğunu
desteklemez. AI sıralaması klinik olarak doğrulanmış değildir ve bir çalışma
listede yoksa veya düşük sıralanmışsa güvenli olduğu anlamına gelmez.

### İlerleme ölçümü ve Dependency Graph

Kıyaslama ekranındaki durumlar elle gözden geçirilir. Tamamlanan madde oranı
`var / toplam`dır; durum endeksi `var=1, kısmi=0,5, yok=0` ağırlıklarıyla
hesaplanır. Endeks gerçek çalışma yüzdesi veya klinik uygunluk değildir. Kısmi
olan bir maddenin gerçek yüzdesi ölçülmemiştir.

G3 hâlâ kısmi: PR dependency-review daha önce `continue-on-error` nedeniyle
başarısız olsa da yeşil görünüyordu; artık hata gizlenmez. Dependency Graph
etkinleştirildi: 25 Kasım 2026'da SBOM API'si 602 paket döndürdü ve PR #21'de
**Bağımlılık denetimi** adımı başarıyla tamamlandı. Kilit dosyası değişikliği
içeren PR'da canlı doğrulandı: özet yorumu taranan dosyalar arasında
`package-lock.json` listelendi ve bulgusuz geçti (önceki
PR'larda «Scanned Files: None» görünüyordu — tarama kanıtı yoktu). Açık içeren
değişikliğin kırmızıya döndürülmesi bilinçli olarak sınanmadı (açıklı
bağımlılık depoya alınmaz); kapı `fail-on-severity` ile kapalıdır ve özet
yorumu görünürlük sözleşmesi `test:supplychain` ile kilitlidir.
SBOM imzalama ve kurumsal HSM gibi kalan işler nedeniyle G3 kısmi kalır.

### P0 — kimlik giriş kaydı (w-auth)

Son başarılı giriş zamanı yalnız parola ve gereken MFA doğrulandıktan ve oturum
imzalanabildikten sonra güncellenir. Yanlış parola/MFA, MFA kurulmamış hesap ve
imzalama anahtarı yokluğu zaman damgasını değiştirmez. PostgreSQL destekli CI
entegrasyon testi bu durumları ve oturum çerezini denetler. Bu değişiklik hesap
kilitleme, oturum iptali veya kurumsal kimlik entegrasyonunu sağlamaz; P0 madde
kısmi kalır ve demo modu gerçek kullanıcı kimliği doğrulamaz.

**Kendi kendine parola sıfırlama eklendi (e-posta + SMTP):** kullanıcı e-postası
şifreli (`email_cipher`) + pepper'lı hash ile saklanır; talep ucu numaralandırma
korumalıdır (hesap yok/adres yok/pasif hesap aynı yanıt), SMTP tanımlı değilse
"gönderildi" denmez (503). SMTP istemcisi bağımlılıksız yazıldı (EHLO/STARTTLS/
AUTH LOGIN), başlık enjeksiyonu reddedilir; IP/kullanıcı saatlik sınırı vardır.
**SSO yaşam döngüsü (bu tur):** giriş politikası tek modülde (`src/lib/ssoPolicy.ts`) — MFA kanıtı (`amr`/`acr`) **varsayılan zorunlu** (`OIDC_MFA=optional` ile gevşetilir), `auth_time` tazeliği (varsayılan 480 dk), isteğe bağlı `OIDC_ALLOWED_EMAIL_DOMAINS`. Yetkilendirme isteğine `max_age`/`acr_values` eklenir; sağlanmazsa callback **403** verir. **Rol yükseltme yalnız açık listeden:** `OIDC_ADMIN_GROUPS` boşsa IdP hiçbir rol veremez; liste doluysa yalnız **tam** grup eşleşmesi `yonetici` yapar (önek/joker yok), düşürme yapılmaz; yükseltme `auth.sso_role_upgrade` denetimine yazılır. **Oturum IdP kimliğine bağlanır** (`user_sessions.idp_sub`/`idp_sid`) ve **back-channel logout** (`POST /api/auth/oidc/backchannel-logout`) imzalı `logout_token` ile o kullanıcının SSO oturumlarını düşürür; token doğrulanmadan hiçbir oturum iptal edilmez, `nonce` taşıyan token reddedilir. `OIDC_SLO=1` ile çıkışta IdP `end_session_endpoint` adresine gidilir (yalnız https/localhost). Gerçek OIDC/SAML **kurum kaydı** ve SAML profili hâlâ kurum işidir; `w-auth` kısmi kalır.

### P0 — veri sahibi başvurusu ve kimlik taraması (t-privacy)

KVKK m.7/m.11 başvurusunda onay, eşleşen çalışmaların **kimlik kolonlarını**
anonimleştirir; rapor serbest metni ve DICOM pikselleri kendiliğinden temizlenmez.
Bu boşluğu görünür kılmak için yönetici, karar öncesi çalışma satırındaki
**🔎 Kimlik tara** düğmesiyle raporları tarar (`POST /api/privacy/erasure/scan`,
denetim `privacy.erasure_scan`). Eşleşme Türkçe katlamalı ve kelime sınırlıdır;
hasta no sayısal (`TR-000123` ≡ `000123` ≡ `123`, `000.123` biçimi dahil), erişim
no noktalamasız (`ACC-2026/1` ≡ `acc20261`) karşılaştırılır. Sonuç **maskelidir**
(`A*** B***`, `***NN`, `AC***`); bağlamdaki diğer kimlik geçişleri de kapatılır ve
hiçbir metin **değiştirilmez/silinmez** — otomatik redaksiyon tıbbi kaydı
bozabileceği için karar hekim/veri sorumlusunda kalır. Risk: hasta adı → `yuksek`,
3+ rapor veya 5+ eşleşme → `orta`, 1–4 → `dusuk`, eşleşme yok → `yok` (bu bir
garanti değildir). Kimlik alanları taramaya yetmiyorsa sonuç `tarama-yapilamadi`
+ `yuksek` olur, "temiz" denmez. Onayda tarama kendiliğinden koşar; sayıları
denetime, maskeli özeti karar yanıtına eklenir. **Yeni — tarama kapsamı genişletildi:** imza meta verisi, rapor ekleri, sürüm geçmişi ve ikinci okuma
notu da taranır (ek satır sınırı 2000; sınır dolunca `tarama-sinirli`). **Yeni — onay sonrası doğrulama:**
onaydan hemen sonra tarama **orijinal** kimliklerle yeniden koşar; kalan eşleşme sayısı/riski başvuru
kaydına (`residual_hits`, `residual_risk`, `verified_at`) ve `privacy.erasure_verify` denetimine yazılır,
panelde «Kalan kimlik» sütununda üç durumla gösterilir (`eşleşme yok` / `N eşleşme` / `doğrulanamadı`).
Uçtan uca prosedür (piksel temizliği, yedek imhası, tutanak, kapanış listesi) `docs/VERI_SAHIBI_BASVURUSU.md`'de.
Kısaltma/takma ad/baş harf, görüntü içi yazılar, PixelData ve yedekler kapsam dışıdır; `t-privacy` kısmi kalır.

## 0. Nasıl okunur

| Öncelik | Anlamı |
|---|---|
| **P0** | Olmadan ya ürün eksik kalır ya güvenlik/açığı vardır |
| **P1** | Rakip dezavantajı yaratır; klinik iş akışında görünür |
| **P2** | Kalite/kapsam artırır; fark yaratır |
| **P3** | İyi olur, öncelikli değil |

Çabalar: **S** (hafta), **M** (1–3 ay), **L** (3+ ay).

---

## 0.1 Modalite bazında donanım durumu (tarama)

Görüntüleme altyapısı (füzyon, ölçüm, pencere, hanging protocol) tüm modalitelerde
ortaktır. **Ortogonal ve oblik MPR var** (axial/koronal/sagittal, serbest eğim/dönüş,
kalın kesit Ort./MIP/MinIP, kavisli MPR); **3B hacim görüntüleme (VolumeView) var**.
Eksik olan: **VR (hacim render — ray-casting) ve MIP'in bağımsız 3B görünümü**.
Modaliteye özel **AI bulgu motoru** ve **rapor şablonu** kapsamı aşağıdadır:

| Modalite | Görüntüleme | AI bulgu/analiz | Rapor şablonu | Asma protokolü |
|---|---|---|---|---|
| CT | Tam (pencereler, kalibrasyon, füzyon, MPR/oblik/kavisli MPR, kalın kesit MIP/MinIP); VR (ray-casting) yok | **Yerel modeller:** toraks nodül (MONAI, bbox) + beyin İCH (6 sınıf, bbox) — hasta verisi dış ağa çıkmaz | 11 | BT Beyin / Toraks / Abdomen-Pelvis / Anjiyo / Ürotrakt |
| MR | Tam (sekans listesi, karşılaştırma, ölçüm) | **Yalnız görüntü incelemesi** (tanı üretmez) — MR'ya özel model yok | 17 | MR Çoklu Sekans (T1/T2/FLAIR/DWI düzeni) |
| CR / DX | Tam (PA/lateral düzeni, teknik kalite kontrolü) | **Yerel derin model:** Medical_X DenseNet121 (Apache-2.0) — 14 torasik bulgu olasılığı + Grad-CAM ısı örtüsü; CTR hesaplayıcı. Lokalizasyon kutusu YOK, skorlar kalibre değil, klinik doğrulaması yok | 2 | Direkt Grafi |
| US | Tam (cine + renkli Doppler) | TI-RADS skor paneli; tanı motoru yok | 6 | Yok |
| MG | Tam (RCC/LCC/RMLO/LMLO 2×2) | BI-RADS/ACR yoğunluk paneli + DBT şablonu; otomatik yoğunluk algılama yok | 3 | Mamografi |
| PET / NM | Füzyon + SUVbw | TIC/DSA/MTV yok | 1 | PET-CT füzyon |

> **Toplam 42 hazır şablon.** Her şablonda `indication` (endikasyon) ve `protocol`
> (önerilen sekans/düzen) alanı vardır; rapor ekranında modaliteye göre aranabilir.

Notlar:
- **MR raporu yazılabiliyor**: rapor penceresi her seride açılır, teknik metin MR'e
  uyarlanır, 24 hazır şablonun 13'ü MR (beyin, boyun, dorsal omurga, diz, kar,
  abdomen, pelvis, MRA, DWI/kontrast şablonları). Eksik olan, MR'ya özel
  tanı/ölçüm motorudur (örn. difüzyon restriksiyonu otomatik skoru).
- Pencere ön ayarları artık tüm modalitelerde listelenir (daha önce yalnız CT'deydi).

---

## A. Klinik yapay zekâ ürün fikirleri

| ID | Özellik | P | Çaba | Piyasa örneği | Bizde şu an | Fikir / nasıl yapılır |
|---|---|---|---|---|---|---|
| A1 | **Akciğer grafisi/filitrio AI** (pnömotoraks, effüzyon, konsolidasyon, katlak, TB) + ısı haritası | P1 | M | Lunit, Aidoc, Gleamer | **Bu sürümde var:** CTR hesabı + CXR teknik kalite modülü (`src/lib/cxr.ts`: projeksiyon, inspirasyon, rotasyon, penetrasyon → rapora teknik satır) **ve** 14 sınıflı CXR modeli (`src/lib/cxrModel.ts`: sınıf başına eşik, `Finding.source = "ai-model"`, Grad-CAM ısı örtüsü, bulgu onay akışına bağlı, gölge mod desteği). Kalan: model ağırlıklarının kurum içi doğrulanmış sürümü ve bbox düzeyinde lokalizasyon (şu an sınıf + ısı haritası).
| A2 | **İnme paketi: ASPECTS + CTP perfüzyon** (CBF/CBV/MTT/Tmax, core/penumbra) | P1 | L | Viz.ai, Aidoc | **Bu sürümde kısmen (4D hattı eklendi):** ASPECTS 10 bölge + `aspectsAssessment` güvenli skor (eksik bölgede skor `null`); `ctp.ts` kesilmiş SVD + otomatik AIF; `perfusionSeries.ts` 4D seriden ROI eğrisi, yüksek geçiren SAD ile öteleme hareket düzeltmesi, voksel rCBF/Tmax haritaları, eşikli voksel hacmi (mL) ve mismatch; `/api/stroke/{aspects,perfusion}` denetime yazar. Sentetik fantomla doğrulandı. | Kalan: mutlak mL/100 g/dk (ρ kalibrasyonu), gecikme düzeltmeli SVD, eğitimli otomatik kontur segmentasyonu, DICOM/PACS seri okuma, klinik validasyon. |
| A3 | **MSK/X-ışını kırık ve landmarke AI** | P2 | L | Gleamer | Yok (görüntü ölçümü var) | Öncelikle açık-kinelig/veya bölge sınıflandırma + heatmap; el/omurGAĞI/ayak Landmarke nokta önerisi. |
| A4 | **Mamografi: BI-RADS yoğunluk + DBT (tomosentez)** | P2 | L | Lunit, iCAD | “MG modu” belgelenmiş; yoğunluk/DBT özel akışı yok (CT/MG pencereleri ve MG görüntüleme var, BI-RADS yoğunluk sınıflandırması ve DBT slab gezinmesi yok). | CC/MLO layout + DBT slab navigasyonu + BI-RADS a/b/c/d yoğunluk önerisi; PI-RADS/RadLex benzeri sözlük. |
| A5 | **Kalsiyum skoru (Agatston) + kemik yoğunluğu** | P2 | M | Aidoc | **Bu sürümde kısmen uygulandı:** `src/lib/structuredReport.ts` içinde damar bazlı Agatston (HU ağırlıkları, ≥1 mm² alan eşiği, S0–S4 kategori) + oportünist L1–L4 trabeküler HU kategorisi; rapor panelinden hekim ölçü değerleri girer. Otomatik piksel segmentasyonu yok. | Kalan: piksel bazlı otomatik kalsiyum/segmentasyon modeli + DEXA korelasyonu. |
| A6 | **Akciğer kvantifikasyonu: lob/emphisema (LAA-950)/volüm** | P2 | L | 3D Slicer, Aidoc | **Bu sürümde eklendi:** histogramdan LAA-950, ortalama HU, PD15 ve hacim mL (`lungQuant.ts`); sınıf normal–hafif/orta/ağır. Lob segmentasyonu yok. | Kalan: lob segmentasyonu (kural/SAM) + kesit/3B dağılım grafiği.
| A7 | **Nükleer tıp: DSA çıkarma, TIC, MTV/SUVpeak** | P3 | L | RadiAnt, Hermes | **Bu sürümde eklendi:** pre/post subtraksiyon özeti, TIC modeli (wash-out/plato/progressif) ve SUV haritasından MTV/SUVpeak (`nuclear.ts`). | Kalan: gerçek rekonstrüksiyon kalibrasyonu + 3B metabolik hacim görselleştirmesi.
| A8 | **Model operasyonları: kayıt, A/B, kalibrasyon, drift** | P2 | L | Tüm üreticiler | **Bu sürümde var:** güven kalibrasyonu (binler + ECE), z tabanlı drift kontrolü, model parmak izi (`modelOps.ts`); `/api/ai/performance` kalibrasyon/ECE dönüyor. **Model kayıt defteri ve A/B ataması var:** `ai_model_registry` tablosu (`src/db/schema.ts`), `/api/ai/registry` CRUD + deterministik **tohum→kova A/B ataması** ve aşama değişikliğinde denetim kaydı (`src/lib/modelRegistry.ts`). **Yeni (a-uncert):** hekim kararlarından **ısotonik (PAV) kalibrasyon**, ECE kalite sınıfı ve kesinlik hedefli eşik önerisi (`src/lib/calibration.ts`) — örneklem-içi, dış doğrulama değil. **Dört göz onayı (bu sürümde tamamlandı):** aşama/trafik payı değişikliği `model_change_requests` ile ikinci yönetici onayına bağlandı; talep sahibi kendi talebini onaylayamaz (403), talep 72 saat geçerlidir, süresi dolmuş/sonuçlanmış talep karara kapalıdır, talep açıldıktan sonra kayıt defteri değişmişse onay uygulanmaz (409) ve aynı değişiklik yinelenmez; her talep/karar/uygulama denetim zincirinde `requestId` ile bağlıdır. Politika `MODEL_CHANGE_APPROVAL=serbest` ile kapatılabilir (varsayılan zorunlu); acil geri alma muaftır ama denetime yazılır. Testler: `test:model-approval` + `test:model-approval-integration`. **Kalite dosyası bağı:** talep kurum kalite dosyası referansı olmadan açılmaz, referans denetim zincirinde taşınır. **Kurum başına kopyalar:** kayıtlar `org` taşır; kurum kopyası platform kaydını gölgeler, kurumdan yazım platformu değiştirmez (fork); atama/geri alma/koşu izleri kurum bağlamındadır (`test:model-registry-org-integration`). | Kalan: kalibrasyonun dış doğrulama setiyle genellenebilirliği; performans eşiği değişikliklerinin dört göz onayı (model değişikliği onayı + kalite bağı tamamlandı; eşik tablosu yalnız yönetici yazımıdır).

**Hızlı kazanç:** A1’in ilk sürümü (CXR sınıflandırma + heatmap) mevcut `ai-worker` mimarisine doğal uyar; `Finding`/`bbox`/onay akışı hazır. A5 (Agatston) kural tabanlı olduğu için en düşük riskli nicel modüllerden biridir.

---

## B. Görüntüleme ve post-processing

| ID | Özellik | P | Çaba | Bizde şu an | Fikir |
|---|---|---|---|---|---|
| B1 | **Kavisli MPR + damar/omurga merkez hattı** | P1 | M | **Bu sürümde eklendi:** `src/lib/curvedMpr.ts` — aksiyel kesit üzerinde işaretlenen merkez hattı, Catmull-Rom splini + yay uzunluğuna göre eşit örnekleme + paralel taşıma çerçevesi (bükülmesiz düzleştirme), yanal yarı genişlik ve kalın kesit ayarı (`tests/curved-mpr.test.ts`). | Kalan: merkez hattının ölçüm/rapor akışına aktarımı; otomatik merkez hattı (IP/centroid) önerisi. |
| B2 | **3B imleç / tıklayınca diğer panele atlama** | P1 | M | Cross-reference çizgileri kısmi; tıklayınca senkron yok | İMPP koordinatını diğer serilerde konuma çevir; “git” olayı. |
| B3 | **Cinematic / fotorealistik VR, kırpma kutusu, kemik çıkarma** | P2 | M | WebGL VR var; kırpma/kemik çıkarma yok | Transfer fonksiyonu genişlet; clip plane + marching cubes ile kemik yüzeyi. |
| B4 | **Çoklu monitör, dokunmatik, stack scroll, referans çizgileri** | P3 | S–M | Tam ekran var; geri kalanı yok | Fullscreen API + window.open port paylaşımı; pointer pinch; scroll-wrap modu. |
| B5 | **Airway analizi** (trakea/bronş çapı) + **dual-energy/spectral** ipuçları | P3 | M | Yok | Merkez hat + çap ölçümü; spectral BT’de virtual non-contrast/iodine haritası (iki enerji serisi gerektirir). |

**Hızlı kazanç:** B4’ün tam ekran/çoklu pencere kısmı küçük ve kullanıcı algısını büyütür.

---

## C. Ölçüm, segmentasyon ve standart çıktılar

| ID | Özellik | P | Çaba | Bizde şu an | Fikir |
|---|---|---|---|---|---|
| C1 | **Yapılandırılmış ölçümler: DICOM SR TID 1500 + RadLex/RSNA CDE** | P1 | M | Basic Text SR üretiliyor; ölçüm/CDE kodlaması yok | Ölçüm modellerini TID 1500 measurement container’ına taşı; RadLex OID eşlemeli sözlük. |
| C2 | **Segmentasyon editörü + DICOM SEG/RTSTRUCT dışa aktarma** | P1 | M | Motor aday maskesi salt-okunur | Fırça/eşik/SAM ile düzenleme; hacim; SEG/RTSTRUCT üretimi; rapora aktarım. |
| C3 | **RECIST tamamlayıcıları:** lenf nodu (kısa eksen), non-hedef lezyon, çalışmalar arası otomatik eşleştirme | P1 | M | **Bu sürümde eklendi:** anatomi+konom eşleştirme (`lesionTracking.ts`; sayı içeren ifadelerde birebir eşleşme), lenf nodu kısa eksen tablosu (<10 normal / 10–<15 takip / ≥15 patolojik), non-hedef lezyon durumu. | Kalan: hedef lezyon seçimi/limitleme arayüzü ve karşılaştırma raporu.
| C4 | **Key Object / GSPS / SR / SEG / RTSTRUCT’ı PACS’a geri gönderme** | P1 | M | Dışa aktarma var; PACS’a gönderme yok | Bkz. E2. |
| C5 | **Ölçüm geçmişi ve trend grafikleri** (çap/HU/SUV zaman serisi) | P2 | M | Sunucu `measurement_history` + `/api/measurements`; üç yazan arayüz (nodül takibi, Ölçüm sekmesi anotasyon köprüsü, nükleer panel SUV girişi); trend panelinde çap/HU/SUV ölçüt seçimi, Δ mm/% ve CSV. | Kalan: çokgen/elips gibi yalnız alan veren ROI'lerde eşdeğer çap politikası; otomatik lezyon eşleştirmesinin trendle birleştirilmesi. |

---

## D. Raporlama ve kapanış döngüsü

| ID | Özellik | P | Çaba | Bizde şu an | Fikir |
|---|---|---|---|---|---|
| D1 | **Kritik sonuç kapanış döngüsü:** ACK + iletim kanıtı + eskalasyon kaydı | P1 | M | Viz.ai, Aidoc | **Bu sürümde tamamlandı:** `closeLoopRules.ts` süre politikası (kritik 15/30 dk, yüksek 60/120, diğer 240) + durum makinesi + eylem planı; `closeLoopSweep.ts` eskalasyon/hatırlatma/takip uyarısı/kanal gönderimini tek idempotent işlemde yapar. **Otomatik:** `POST /api/notifications/sweep` (Bearer `CRON_SECRET`; tanımsızsa kapalı), `scripts/close-loop-sweep.mjs` (cron/systemd, `--direct`), arayüzde 5 dk'lık oturumlu tarama + masaüstü bildirimi. Eskalasyon hedefi ayrıştırılmış alanlarda (rol + kişi); eskalasyon bir kez, hatırlatma 15 dk'da bir. Kanıt: hash zincirli denetim (`notify.ack/relay/escalate/remind/sweep`) + `?ledger=1` kimliksiz kapanış defteri. Gerçek PostgreSQL testi: `tests/close-loop.integration.ts`. Kılavuz: `docs/KAPANIS_DONGUSU.md`. | Kalan yalnız kurum entegrasyonu: nöbet çizelgesi → otomatik hedef, e-posta/SMS sağlayıcısı, HBYS denetim birleştirme. |
| D2 | **Takip önerilerini iş listesine taşıma** | P1 | S | Aidoc, Rad AI | **Bu sürümde tamamlandı:** onaylı raporun «Öneri» metni göreve dönüşür; tarih kovaları ve öncelik, kalan gün etiketi, CSV; **otomatik son tarih uyarısı** kapanış döngüsü taramasında üretilir (24 saatte bir, `notify.followup_due`). **Kapanış kanıtı:** sonuç metni + doğrulayan kişi/zaman saklanır (`outcome_text`, `confirmed_by_name`, `confirmed_at`); arayüz «doğrulama kaydı yok» der. HBYS/RIS iadesi eşleme ve HL7 ORU/FHIR çekimi aynı yolu kullanır. | Kalan: kurum HBYS/RIS prod konfigürasyonu ve otomatik çekimin zamanlanması. |
| D3 | **Peer review / ikinci okuma / uyuşmazlık kaydı (RADPEER)** | P2 | M | **Bu sürümde eklendi:** rapor ekranında ikinci okuma kartı + `peer_reviews` tablosu (sonuç/fark türü/not; uyumsuzda açıklama zorunlu). | Rastgele örnekleme oranı, uzun vadeli uyuşmazlık istatistikleri ve RADPEER puanlama.
| D4 | **Ambient dokümantasyon + yapılandırılmış makrolar** | P2 | M | **Bu sürümde kısmen:** 14 hazır makro bloğu rapor ekranından eklenebilir; ambient tıbbi sözlük yok. | Kalanlar arşiv/KMS ve SLSA attestation; log seviyesi ortam değişkenine bağlanacak.
| D5 | **ICD-10 / ACR Appropriateness / kodlama desteği** | P3 | S | Yok | Bulgu→ICD-10 öneri tablosu; istek uygunluğu sorgulama (RadPal benzeri). |
| D6 | **Hasta dostu sonuç mektubu (çok dilli)** | P3 | S | Hasta özeti var | PDF/e-posta çıktısı; okuma düzeyi seçeneği. |
| D7 | **Üretken AI’da hekim üslubu öğrenme + alıntı** | P2 | M | LLM taslak var; üslup yok | Hekim düzeltmelerinden stil öğrenimi (opsiyonel, gönüllü); çıktıda kesit referansları. |

| D0 | **Rapor sürümleme + ek (addendum) yönetimi** | P0 | M | PowerScribe, Rad AI | **Bu sürümde tamamlandı:** her kayıt/onay anlık görüntüyle sürümlenir; iki sürüm arasında satır bazlı **metin farkı** ve «bu sürüme dön» (geçmişi değiştirmez, yeni sürüm yazar, raporu taslağa çeker, onaylıda 409). Onaylı rapor **değiştirilemez**; düzeltme **ek** olarak yazılır. Ek politikası tek saf modülde (`src/lib/reportAddendum.ts`): boş/anlamsız ek ve **rapordaki metnin aynısı** reddedilir (sunucu + arayüz + statik demo aynı kararı verir); her ek yazarı/zamanıyla saklanır ve **eke ayrıca imza kaydı** düşülebilir (`report.esignature`, ek kimliğiyle ilişkili). Eklerin imza durumu arayüzde açıkça yazar — imzasız ek sessizce "tamam" sayılmaz. **Dışa aktarımda ekler kaybolmaz:** DICOM SR'ye «Ek rapor N (tarih, yazar)» bölümü, FHIR DiagnosticReport gövdesine `EK N` + `urn:atikviewer:addenda` uzantısı girer. | **E-imza (NES) doğrulaması eklendi:** sağlayıcı makbuzu artık çevrimdışı doğrulanır — JWS imzası (RS256/PS256/ES256/ES384; `alg:none`/HS* reddi), makbuzdaki içerik özetinin rapor SHA-256'sıyla birebir eşleşmesi, sertifika zincirinin `NES_TRUST_ANCHOR_PEM` köküne bağlanması ve imza anındaki sertifika geçerliliği. Doğrulanmamış makbuz nitelikli imza olarak **kaydedilmez** (409). Delil (makbuz, zincir, iptal bilgisi, zaman damgası) ve doğrulama sonucu denetim satırında saklanır; "Makbuzları yeniden doğrula" (`report.esignature_verify`) yıllar sonra yeniden doğrular, orijinal kaydı değiştirmez. İptal (OCSP/CRL) çevrimiçi sorgulanmaz — bilgi yoksa "kontrol edilemedi" yazar, "geçerli" denmez. | Kalan: gerçek NES sözleşmesi ve OCSP/CRL bağlantısı (kurum), ek metninin PACS'e ayrı nesne olarak gönderimi. |

**Hızlı kazanç:** D1 + D2 birlikte “kritik bulgu yönetimi” açısını kapatır; denetim zinciri zaten var.

---

### P1 — PACS gönderim doğrulaması (E1/E6)

STOW isteği tek bir DICOM nesnesi gönderir. HTTP 2xx tek başına başarı değildir:
PACS yanıtındaki kabul edilen SOP UID gönderilen nesneyle eşleşmelidir. Red,
karışık sonuç veya boş/ayrıştırılamayan yanıt başarılı gösterilmez; sonuç
belirsizse nesne PACS'te kaydedilmiş olabilir, yeniden göndermeden önce PACS'te
kontrol edilmelidir. Uygulama istemcisinin STOW/QIDO/WADO döngüsü Orthanc CI
testine eklenmiştir; yerel HTTP testleri red ve hatalı yanıtları da sınar.
Bu, dcm4chee veya hastane PACS uyumluluğunun kanıtı değildir. **DIMSE C-FIND/C-MOVE
sözleşmesi eklendi (E7):** sorgu doğrulama (boş sorgu reddi, ≤366 gün tarih aralığı),
C-FIND yanıtı normalleştirme, C-MOVE alt işlem sayaç denetimi (tutarsız sayaç başarı
üretmez), kuyruk ve köprü (`npm run dimse:bridge`). Taşıma hâlâ dcm4che `movescu`
ile ayrı süreçte yapılır; dcm4chee/hastane PACS uyum doğrulaması yapılmadığı için
`w-pacs` kısmi kalır.

## E. Entegrasyon (PACS / HIS / IHE)

| ID | Özellik | P | Çaba | Bizde şu an | Fikir |
|---|---|---|---|---|---|
| E1 | **DICOMweb STOW-RS / DIMSE C-STORE ile PACS’a gönderme** (SR, KO, anonim DICOM) | P1 | M | **Bu sürümde eklendi:** `/api/pacs/stow` + PACS istemcisinde `stowInstance()` (STOW-RS, onaylı rapor → DICOM SR). **Bağlantı adaptörü:** C-STORE köprüsü `CSTORE_BRIDGE_URL` ile tek sözleşmeye bağlanır; sahte köprü PACS'e nesne göndermez (fail-closed yarım yapılandırma).| Anahtar nesne (KO) ve anonim seri gönderimi; C-STORE.|
| E2 | **WADO-RS URI + kare/bulk veri (frame-level) getirme** | P1 | S–M | **Bu sürümde uygulandı:** `/frames/1,2,3` kare getirme + tüm parçaları çıkaran `parseAllMultipart`, `/api/pacs/frames` (tek kare `raw=1`), istemci LRU kare önbelleği + ±2 ön getirme, `BulkDataURI` vekili (`/api/pacs/bulkdata`, SSRF korumalı, denetimli), metadata-first ilk kare önizleme. **Kare uç noktası olmayan PACS'ler (bu tur):** `src/lib/server/frameRetrieve.ts` — 404/405/406/501'de yalnız 1. kare için instance geri dönüşü (sıkıştırılmamış LE tek kareli örnekten PixelData), çok kareli/sıkıştırılmış/boyut uyuşmayan örnekte açık hata; 401/403/5xx geri dönüşe girmez. **Kare sayısı güvenliği:** sunucu eksik/fazla parça dönerse istek reddedilir (`assertFramePartCount`) ve istemci grubu bırakır (`assignFrameParts`) — kesit sırası kaymaz. Testler: `test:wadoframe`, `test:wado-frame-fallback` (26 kontrol), `test:bulkdata`, `test:pacspreview`. **Sıkıştırılmış çok kareli örnekler kare düzeyinde çözülür** (monokrom + renkli RGB/YBR_FULL; QIDO fotometriyle (0028,0004) karar, iskelette RGBA slotları ve tam yoldaki gri+RGBA çifti aynası; kanıt `test:wado-frame-codec`). | Kalan: gerçek PACS'te uçtan uca doğrulama (kurum, runbook); tek kareli sıkıştırılmış ile palet/alt örneklemeli renkli örnekler tam indirme yolunda; MPR/cine lazy modda kapalı. |
| E3 | **HL7 v2 MLLP alıcısı + Modality Worklist (MWL)** | P1 | L | **Bu sürümde eklendi:** MLLP alıcısı (`npm run hl7:mllp`) + HL7 ayrıştırıcı; ORM^O01 siparişini `/api/his/orders`'a çevirip ACK döner. | ADT/değişiklik mesajları ve MWL SCP (C-FIND).
| E4 | **FHIR girişi: ServiceRequest/ImagingStudy/P Çekici** | P2 | M | Çıktı FHIR DR var; giriş yok | FHIR client (kimlik/OAuth), sipariş→çalışma, ImagingStudy→WADO URL eşlemesi. |
| E5 | **IHE profilleri (SWF, AI Results, DICOMweb)** | P2 | L | Yok | Önce SWF (scheduled workflow) + AI Results Storage Profile. |
| E6 | **Gerçek PACS ile uçtan uca test** (Orthanc/dcm4chee) | P1 | S | **Bu sürümde uygulandı:** `tests/pacs.orthanc.e2e.ts` gerçek Orthanc'ta STOW yükle → QIDO bul → WADO geri al → temizlik; CI `pacs-e2e` işi ve `docker compose --profile pacs`. | Kalan: dcm4chee ile de çalıştırma; CI'da C-FIND/C-MOVE ve anonimleştirilmiş DICOM gönderimi. |
| E7 | **DIMSE C-FIND / C-MOVE geri çekme** | P1 | M | **Bu sürümde eklendi:** `src/lib/dimse.ts` durum kodu sözleşmesi + boş sorgu reddi + C-FIND normalleştirme + C-MOVE sayaç denetimi; `/api/pacs/retrieve` kuyruğu (yalnız meta veri; denetim `pacs.retrieve_queue`/`pacs.retrieve_report`); `npm run dimse:bridge` (`findscu`/`movescu`); `tests/dimse.test.ts`. Tutarsız sayaç başarı üretmez, hedef AET bilinmiyorsa yeniden denenmez. | Kalan: dcm4chee/kurumsal PACS ile uyum doğrulaması; taşımanın Node içine alınması ya da köprünün servis olarak paketlenmesi. |

---

## F. İş akışı, kullanıcı ve kurumsal özellikler

| ID | Özellik | P | Çaba | Bizde şu an | Fikir |
|---|---|---|---|---|---|
| F1 | **Kimlik:** kullanıcı adı/parola + MFA + oturum zaman aşımı (SSO sırasıyla) | P0 | L | ACCESS_TOKEN tek kapıydı; parola/oturum/MFA yoktu| **Bu sürümde minimum uygulandı:** `AUTH_MODE=hesap` ile scrypt parola, imzalı oturum çerezi (8 saat), TOTP/MFA (`otplib`), `REQUIRE_TOTP_FOR_ROLES`. **Kurumsal dizin (LDAP/AD) eklendi:** `ldapAuth.ts` (arama + DN şablonu modları, boş parola ağa çıkmadan reddedilir, belirsiz kimlik reddi, pasif hesap reddi, yönetici grubu rolü yükseltir; parola saklanmaz). **Parola sıfırlama eklendi:** tek kullanımlık, yalnız SHA-256 özeti saklanan jeton (30 dk) + kullanımda tüm oturumların iptali; e-posta alanı olmadığı için bağlantıyı **yönetici üretir** (`/api/admin/users/[id]/reset-link`), kullanıcı `/sifre-sifirla` sayfasında parolasını belirler; kullanıcı kendi parolasını `/tercihler` → "Parola değiştir" ile değiştirebilir. Parola politikası 12 karakter + üç sınıf. Kalan: OIDC/SAML kurumsal kayıt ve `users.email` + SMTP ile kendi kendine sıfırlama. **Dış servis adaptörü (bu tur):** `integrationAdapters.ts` mod seçimi (sahte/gerçek/yarım→fail-closed) + sahte servisler; Yönetim → Sağlayıcılar sekmesi, `integration.probe` denetimi, `npm run test:integrations`. Sahte OIDC bilet vermez; dönüş yolu açık yönlendirme korumalıdır. **SSO (OIDC) eklendi:** `/api/auth/oidc/start`+`callback`, PKCE S256, RS256/JWKS ID token doğrulaması (`iss`/`aud`/`exp`/`nonce`), yerel hesap eşlemesi (otomatik hesap yok), `auth.sso_login` denetimi; sahte/yarım yapılandırmada oturum açılmaz (`tests/oidc-sso.test.ts`).|
| F2 | **RBAC detayı:** radyolog/teknisyen/arator/yönetici + hekim profilleri | P0 | M | Tek operatör profili; `authorize()` rolleri yok sayıyordu | **Bu sürümde uygulandı:** `yonetici/radyolog/teknisyen` rol denetimi tüm API uçlarında aktif, Yönetim → Kullanıcılar (ekle/rol/pasif/parola sıfırla). **Alan düzeyi rol matrisi eklendi:** hasta adı teknisyende baş harf, hasta no/accession son 4 hane, yaş gizli; tam ad yalnız radyolog/yöneticide ve maskeleme **sunucuda** (`GET /api/studies`) uygulanır. **Yeni — `arator` (araştırmacı) rolü:** salt okunur — yalnız `study.read` + `report.read`; yazma/imzalama/atama/ölçüm/PACS izni yok. Satır düzeyinde yalnız **kendisine atanmış** çalışmanın raporunu görür; alan düzeyinde hasta adı/no/yaş maskeli, kurum görünür, tarih yıl. Rol listesi belirtilmemiş yazma uçlarında merkezî salt-okunur kapısı 403 verir (`server/auth.ts`); IdP'den atama yalnız `OIDC_VIEWER_GROUPS` + `OIDC_ROLE_SYNC=1` ile. Kalan: hekim profil çoklu üyelikleri ve ham DICOMweb metadata uçlarında maskeleme kararı. **Yeni — rol→izin matrisi ve uç denetimi (`src/lib/rbac.ts`, `tests/rbac.test.ts`):** izinler tek kaynakta; bilinmeyen rol boş izin alır. Uç taraması 93 dosyayı denetler: yönetim önekleri yalnız `["yonetici"]`, teknisyen yalnız `/api/his/mwl`, public/machine uçlar gerekçeli listede, rapor alt kaynakları satır düzeyi matrisi (`reportAccessFor`) uygular. Bu denetimde kapatılan gerçek boşluklar: FHIR dışa aktarımında ve imza/ek/geri yükleme uçlarında satır matrisi yoktu; KVKK başvuru ucu teknisyene açıktı. |
| F3 | **Kullanıcı başına tercihler** (layout, preset, kısayol) sunucuda | P2 | S–M | **Bu sürümde eklendi:** `/tercihler` sayfası + `/api/profile/preferences`; açılış düzeni uygulanır. | Kalanlar arşiv/KMS ve SLSA attestation; log seviyesi ortam değişkenine bağlanacak.
| F4 | **Turnaround/istatistik panosu** (TAT, bulgu/adet, onay süresi) | P2 | M | **Bu sürümde eklendi:** `/api/reports/stats` + Yönetim > İş akışı (TAT medyan/p90, durum/modalite dağılımı, eski taslak). | Haftalık trend grafikleri ve hedef eşik uyarıları.
| F5 | **Toplu/arka plan içe aktarma kuyruğu** | P2 | M | **Bu sürümde uygulandı:** `batch_import_queue` (durum makinesi, hata sınıflandırma, backoff, sha+isim dedupe), tur planlama (adet+bayt bütçesi, imleç), çoklu worker için atomik sahiplenme (`claimed_by`/`lease_until`, devralma), gerçek depolama (upload yolu, şifreli), hata raporu + CSV. **Manifest üretimi ve pod dağıtımı (bu tur):** `src/lib/batchManifest.ts` + `npm run batch:manifest` (güvenli yol, gizli/geçici/DICOMDIR süzgeci, ad+sha dedupe, bütçe); Dockerfile `worker` hedefi; `ops/k8s/batch-worker-cronjob.yaml` (15 dk, `Forbid`, salt okunur kök, Secret) + `batch-worker-job.yaml` (tek seferlik göç); `ops/k8s/README.md`. Testler: `test:batch-import`, `test:batch-round`, `test:batch-lease`, `test:batch-queue-integration`, `test:batch-manifest`, `test:batch-deploy`. | Kalan: PACS STOW gönderim kuyruğuyla ortak yürütücü, KEDA/HPA ile otomatik ölçekleme; kümede ilk çalıştırma ve inbox arşivleme operasyonu kurumda. |
| F6 | **Paylaşım:** süreli bağlantı + watermark + denetim | P2 | M | **Bu sürümde:** `/paylas/{token}` filigranlı salt okunur sayfa + `share_links`; 1–30 gün süreli, kapatılabilir, erişim sayaclı ve denetimli; anonim JPEG kesit paketi şifreli nesne deposunda. **Alıcı doğrulaması eklendi:** isteğe bağlı 6 haneli erişim kodu (yalnız scrypt özeti), token'a özgü HttpOnly çerez, sayfa/JSON/kare uçlarında kapı (`shareGate`), 5 yanlışta 15 dk kilit + `Retry-After`, denetim (`share.unlock*`). | Kalan: QR/kısa bağlantı, görüntü diyaloğunda kod alanı, ölçüm imleci. |
| F7 | **Hasta CD’si / ISO** (DICOM CD, otomatik görüntüleyici) | P3 | M | ZIP + kurulum var | ISO üretimi + DICOMDIR + autostart viewer. |

---

## G. Güvenlik, uyum ve gözlem

| ID | Özellik | P | Çaba | Bizde şu an | Fikir |
|---|---|---|---|---|---|
| G1 | **Web hardening:** CSP, X-Frame-Options, CSRF koruması, rate limiting | P1 | S–M | **Bu sürümde tamamlandı:** nosniff, Referrer-Policy, COOP/CORP, Permissions-Policy ve nonce tabanlı CSP (`strict-dynamic`, `object-src none`, `frame-ancestors self`) tüm yanıtlara + CSP ihlal rapor ucu (denetim + SIEM). **Hız sınırı:** uç sınıfına göre 10–600 istek/dk (`auth` 10, `write` 120, `ai` 30, `pacs` 60, `api` 600), `429` + `Retry-After`, `AV_RATE_LIMIT=off`. **Paylaşılan sayaç GERÇEKTEN devrede:** `REDIS_URL` varsa proxy sayaçları `RedisRateStore`'dan okur (daha önce proxy her zaman bellek sayacındaydı ve çok örnekli kurulumda gerçek sınır ≈ limit × örnek sayısıydı); Redis yavaşsa kısa zaman aşımıyla **fail-open** + `X-RateLimit-Shared: 0` ve Sağlık ekranında görünür durum. Sınıf eşleşmesi düzeltildi: `POST /api/shares/<token>` artık `write` (120/dk) sınıfında. Her yanıtta `X-RateLimit-Limit/Remaining/Shared` yazılır. **CSRF:** Origin/Referer/Sec-Fetch-Site + `av_csrf` ↔ `x-csrf-token` çift gönderim jetonu, `apiFetch` sarmalayıcısı. Test: `npm run test:webhard`, `test:webhard-shared`, `test:ratestore`, `test:rate-limit-proxy`. | Kalan: Redis Cluster/Sentinel topolojisi ve CSP raporlarının toplu alımı (ölçek). |
| G2 | **Denetim dışa aktarımı** (Syslog/CEF/JSON) + uzun vadeli arşiv | P2 | M | **Bu sürümde tamamlandı:** `/api/audit/export` (JSON/JSONL/CEF, yönetici, zincir doğrulamalı) + UDP CEF ve HMAC imzalı HTTP SIEM teslimatı (outbox/yeniden deneme). Denetim kayıtları AES-256-GCM ile şifreli arşivlenir; HMAC imzalı manifesto, içerik özeti ve zincir doğrulaması vardır. `POST /api/audit/archive/sweep` + `npm run audit-archive [-- --until-done]` ile CRON_SECRET korumalı zamanlanmış koşu; her koşu `audit.archive_auto` olarak kaydedilir. Canlı tablodan silme yapılmaz; politika tanımsızsa arşiv kapalıdır. **Bağımsız doğrulama (w-audit, bu sürümde tamamlandı):** `GET /api/audit/verify` imleçli/parçalı zincir doğrulaması (her parça önceki son özete çapalı) ve `/api/audit/verify/report` ile HMAC-SHA256 **imzalı kanıt raporu**; DB`siz araç `npm run audit-verify` (canlı tablo / dışa aktarılmış JSONL / arşiv manifestosu imza+SHA-256, çıkış kodu 0/1/2). Sınır: dış zaman damgası/noter yok; dosyadan sondaki satır kırpması `--expect-count`/`--expect-last` ile kapatılır. **WORM aktarımı (bu sürümde tamamlandı):** şifreli arşiv + imzalı manifesto, S3 Object Lock kovasına **içerik adresli** anahtarla (`prefix/YYYY/MM/<ad>-<sha12>`) yüklenir; mod (`COMPLIANCE`/`GOVERNANCE`) ve saklama günü plana yazılır, `x-amz-object-lock-mode`/`-retain-until-date` başlıkları gerçek PUT isteğinde doğrulanır. İkinci koşu aynı nesneleri yüklemez; tek nesne hatası diğerlerini durdurmaz (`failed[]`). `POST /api/audit/archive/worm` (yönetici / `CRON_SECRET`) + `GET` sağlık görünümü (sır yok), WORM kapalıyken **409**; `npm run audit-worm` arşivden sonra koşar; yerel disk adaptörü Object Lock isteğini reddeder. Yönetim → Denetim kartında durum + «WORM'a aktar». Test: `test:audit-worm` (9 kontrol). | Kalan: gerçek kovanın kurumda **Object Lock açık olarak oluşturulması** (API ile sonradan açılamaz) + `s3:PutObjectRetention` izni ve canlı uçtan uca doğrulama; fiziksel saklama silmesi DB partisyonuyla kurumda uygulanır. |
| G3 | **Tedarik zinciri:** CodeQL, SBOM, imzalı derleme (SLSA), dependency review | P1 | M | **Bu sürümde:** CodeQL, SBOM (release'a yüklenir), PR'de dependency-review; imzalı derleme yok. | Kalanlar arşiv/KMS ve SLSA attestation; log seviyesi ortam değişkenine bağlanacak.
| G4 | **Yedek/geri yükleme/DR + nesne depolama adaptörü** (S3/MinIO) | P1 | L | **Bu sürümde:** `StorageAdapter` (FS + S3 SigV4), yedek manifest/doğrulama/geri yükleme planı ve DR tatbikatı. `npm run backup:run` PostgreSQL dump’ını doğrular, dosya manifestini ekler ve ikisini bağımsız anahtarla AES-256-GCM şifreler. S3 yedeğinde her iki nesneye `GOVERNANCE`/`COMPLIANCE` Object Lock retain-until başlıkları gider; S3 kilit ayarı eksikse koşu başarısız olur. `npm run backup:decrypt` dump’ı açıp doğrular. | Kalan: üretim bucket’ında Versioning/Object Lock + `s3:PutObjectRetention` izinlerini fiilen doğrula; geri yükleme tatbikatını kurum DR defterine kaydet. |
| G5 | **KMS/anahtar rotasyonu** (yazılımsal KMS, otomatik rotation) | P1 | M | **Bu sürümde tamamlandı:** anahtar halkası (`DATA_ENCRYPTION_KEYS`, en sağdaki yazar) + anahtar kimlikli biçim (`enc:v2:<kid>:…`); v1 kayıtlar halkadan okunur. **Rotasyon yürütmesi tek yoldan** (`src/lib/server/keyRotationRun.ts`): panel (`/api/admin/keyring`), zamanlanmış uç (`POST /api/admin/keyring/rotate-sweep`, Bearer `CRON_SECRET`; demo modunda oturum yolu kapalı) ve cron betiği (`npm run key-rotate -- --until-done [--direct]`) aynı fonksiyonu çağırır. **Kapsam tamamlandı:** `app_settings.value` de yeniden şifreleniyor (önce rotasyon planına hiç girmiyordu — "eski anahtar atıldı" dendikten sonra bu satırlar okunamaz kalabilirdi). Çözülemeyen tek kayıt rotasyonu **DURDURUR** (anahtar kaybı sinyali); yarım rotasyon veri kaybına yol açmaz. Test: `test:kms` + `test:key-rotate` (gerçek PostgreSQL + iki anahtarlı halka: taşıma, ayar satırı, eski anahtar atıldıktan sonra okuma, çözülemeyen kayıtta durma). | **Bu sürümde tamamlandı:** harici KMS/Vault ile **imzalı anahtar sarmalama** (`kms:v1:…` kayıtları, HMAC imzalı istek/yanıt, kid doğrulaması, halka yalnız bellekte); `KMS_STRICT_START=1` ile hatalı çözmede açılış durur. Sınır: KEK'in HSM arkasında tutulması ve KMS politikası kurumda. |
| G6 | **Gözlem:** Prometheus metrik, yapılandırılabilir log, readiness/liveness ayrımı | P2 | M | **Bu sürümde tamamlandı:** `/api/metrics` (Prometheus metin, opsiyonel Bearer) + liveness/readiness ayrımı (`/api/health/live`, `/api/health/ready`) + Yönetim → Sağlık sekmesi (`/api/admin/health`: ortam denetimleri, metrik tablosu, hız sınırı deposu). **Yapılandırılabilir günlük:** `LOG_LEVEL` (hareketli/bilgi/uyari/hata/sessiz; İngilizce adlar da) + `LOG_FORMAT` (metin/json). Uyarı-hata **stderr**, diğerleri **stdout**; satır sonları/kontrol karakterleri temizlenir (günlük enjeksiyonu), uzun mesaj kırpılır. Tanınmayan seviye sessizce yutulmaz → Sağlık ekranında uyarı. Sunucu kodundaki `console.*` çağrıları günlükçüye taşındı (proxy Edge istisnası). Test: `test:logging`. **Hazır örnekler:** `ops/observability/` (Prometheus kazıma, Grafana panosu, Loki + Promtail) + `docs/OBSERVABILITY_KURULUM.md`; `test:observability` pano ↔ metrik adı uyumunu denetler. **Süreç içi sayaçlar (bu sürümde tamamlandı):** `src/lib/metricsRegistry.ts` `authorize()`/`audit()` üzerinden gerçek **counter + histogram** üretir — `atik_api_auth_total{route,outcome,role,tenant}`, `atik_api_auth_seconds`, `atik_audit_writes_total{action}`, `atik_metrics_series_dropped_total`; `rate()`/`histogram_quantile()` artık gerçek hız/gecikme verir ve DB kapalıyken de kazınabilir. Rota etiketleri normalize edilir, `METRICS_MAX_SERIES` (varsayılan 500) aşılırsa seri `__other__` kovasına katlanır (sessiz patlama yok); panoya üç yeni panel eklendi, `/api/metrics` 10 metrik yayımlar. Test: `test:metrics-registry` (9 kontrol). | Kalan: örnekler canlı kurum yığınında doğrulanmadı; kiracı kırılımı yalnız yetki denetiminde (iş metrikleri tüm kurumlar), tam HTTP metrikleri için ters vekil erişim günlüğü gerekir. |
| G7 | **Uyum günlüğü:** MDR/TİTCK/FDA sınıflandırma, ISO 13485/62304/14971 takibi | P0 (kurum) | L | Yönetim → Uyum kontrol listesi var | Dokümantal süreç; kodla kapatılamaz. **Uyum dosyası:** `/api/admin/compliance/dossier` (md/json) amaçlanan kullanım + sınıflandırma durumu + test→gereksinim izlenebilirliği + açık P0 kalemlerini üretir; indirme `compliance.dossier` denetimine yazılır (`tests/compliance-dossier.test.ts`). **Yeni — risk dosyası denetimi (`mdrRisk.ts` + `riskRegister.ts` + `scripts/mdr-check.ts`):** `docs/RISK_YONETIMI.md` tabloları ÖKP = O × Ş, RR ≤ ÖKP, kontroller dolu, kimlik tekil ve kalan riski ≥ 6 olan satırlarda yazılı kabul gerekçesi bakımından denetlenir (`npm run mdr:check`, `test:mdr`); belge tipli kayıttan ayrışırsa test kırılır. IEC 62304 sınıfı önerilir (şiddet 3 → C) — bu depoda **Sınıf C**; uyum dosyası §4 artık risk özetini ve kurumsal kabul gerektiren satırı (T1) taşır. Karar/sertifika değildir.|

---

## H. Araştırma ve model işletimi

| ID | Özellik | P | Çaba | Fikir |
|---|---|---|---|---|
| H1 | Etiketleme/annotasyon platformu (fırça, sikayet, ekib) | P2 | L | Mevcut çizim katmanı genişletilir; etiket bloğu DB’de. |
| H2 | Kohort oluşturma / de-id pipeline / veri kuruluşu | P2 | L | Anonim DICOM export + indeks; kohort dışa aktarım. |
| H3 | Model eğitim/değerlendirme hook’u + model kayıt defteri | P2 | L | ai-worker’a evaluate/batch infer; model kartı hash/sürüm. |

---

## I. Mobil, erişilebilirlik ve yerelleştirme

| ID | Özellik | P | Çaba | Fikir |
|---|---|---|---|---|
| I1 | PWA + çevrimdışı okuma (service worker, cached series) | P2 | M | Viewer bundle statik; API’ler çevrimdışı shim’e benzer yaklaşımla. |
| I2 | WCAG: klavye taraması, ekran okuyucu etiketleri, yüksek kontrast | P2 | M | **Bu sürümde tamamlandı (kod düzeyi):** `src/lib/focusTrap.ts` + `useFocusTrap` — modal diyaloglarda Tab/Shift+Tab döngüsü, açılışta ilk odak, kapanışta odağın açan öğeye dönmesi; 14 panel + rapor/onay/segment/çalışma listesi/dışa aktarma diyalogları kapsandı. Yalnız simge içeren düğmelerin tamamı `aria-label` taşır; `npm run test:focus-trap` AST ile diyalog semantiğini ve adları denetler. Kalan: NVDA/VoiceOver turu, modal açıkken arka planı `inert` yapmak ve gerçek tarayıcıda odak sırası testi. |
| I3 | TR/EN (ve diğer) arayüz çevirisi | P2 | M | Şu an tek dil; sabit metinler çevrilebilir. |

---

## J. Önerilen 90 günlük yol haritası

1. **1–2 hafta — güvenlik/altyapı (P0/P1):** F1/F2 kimlik minimumu, G1 hardening, G3 CodeQL/SBOM, E6 gerçek Orthanc testi, `.gitattributes` + migration stratejisi.
2. **3–6 hafta — klinik iş akışı:** D1 kapanış döngüsü, D2 takip önerisi, D0 sürüm/ek yönetimi, C3 RECIST tamamlayıcı, C1/C2 SR TID 1500 + SEG/RTSTRUCT, E1/E2 PACS gönderme/alma.
3. **6–12 hafta — AI ürünleşme:** A1 CXR + heatmap, A2 ASPECTS/CTP, A5 kalsiyum skoru, C5 ölçüm geçmişi, H3 model operasyonları.
4. **Sürekli:** G7 uyum, G4 yedek/DR, I2 erişilebilirlik.

### Açık karar noktaları (sana sorulacaklar)

- Kimlik minimumu mu (erişim anahtarı) yoksa kurumsal SSO mu hedefleniyor?
- PACS entegrasyonunda öncelik **okuma (WADO/STOW)** mı, **yazma (C-STORE)** mı?
- Yeni AI modülleri için lisanslı model mi, kendi verimizle eğitilen model mi?
- Küçük politika: `docs/PIYASA_ANALIZI.md`’deki “bizde eksik” tabloları ile bu liste
  senkron tutulmalı; yeni özellik eklenince `/kiyaslama` öğesi güncellenir.
