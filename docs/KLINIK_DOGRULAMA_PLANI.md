# Klinik Doğrulama Planı ve Kayıtları

> Amaç: Her yerel modelin performansını **kendi verimizde** ölçmek, sonuçları ve
> eksikleri açıkça yazmak. AI çıktısı klinik doğrulama olmadan “normal” ya da “hasta”
> demez; bu plan uygulanmadan modeller yalnızca araştırma/demo olarak sunulur.

## 0. Mevcut kayıtlar (tamamlanmış)

| Model | Belge | Kapsam | Özet sonuç |
|---|---|---|---|
| MONAI lung_nodule_ct_detection (BT toraks) | `Dogrulama_Raporu.md` | 6 sentetik fantom vaka | Nodül bazlı eşleşme yüksek; negatif vakalarda FP sinyali var (≥0.05 eşik) |
| ianpan/ct-head-hemorrhage-detection (ICH/SAH) | `Klinik_Dogrulama_ICH.md` | 100 gerçek vaka (Zenodo RHUH, CC BY 4.0) | Vaka duyarlılığı %43; konumlandırma 37/43; kesit düzeyinde FP yok |
| LUNA16 doğrulaması | `Klinik_Dogrulama_LUNA16.md` | LUNA16 split | Bkz. belge |

Üçü de **yerel** yapılmıştır (hasta verisi dış ağa gitmez). Hepsi “aday/yönlendirme”
sonucudur; hiçbiri tanı iddiası taşımaz.

## 1. Açıkta kalan model: CXR (Medical_X DenseNet121)

`Medical_X` için **kendi cohort doğrulamamız yok**. Kaynak metrikler (makro AUROC
0,851) NIH ChestX-ray14 doğrulama split’ine aittir ve bizim hasta popülasyonumuzu
temsil etmez.

Yapılması gereken adımlar (sıra ile):

1. **Veri seti**: Kurum PACS’inden geriye dönük, etik kurul onaylı ~1000 PA graf;
   sınıf dağılımı ve yaş/cihaz karışımı raporlanır.
2. **Altın standart**: En az iki radyoloji uzmanının bağımsız okuması; üçüncü
   uzman uzlaştırma (adjudication). Okuma ortamı AI'dan bağımsız tutulur.
3. **Ölçüm**: Sınıf bazında duyarlılık/özgüllük, AUROC/AUPRC, eşik taraması,
   calibration (ECE — kodda `src/lib/modelOps.ts::expectedCalibrationError` hazır),
   alt grup analizi (yaş/cihaz/projeksiyon).
4. **Gölge mod**: AI sonuçları rapora girilmeden bir süre kaydedilir; hekim okuması
   sonrası bulgu bazında TP/FP/FN etiketlenir (`AI_SHADOW_MODE`, bkz. §2).
5. **Sonuç**: Bu dosyaya rapor eklenir; model kartı güncellenir; eşikler mevcut
   kaynak değerlerden farklıysa belirtilir.

## 2. Gölge mod (shadow mode) — teknik plan

Amaç: Üretimde modeli “görünmez ama çalışır” kılarak hekim geri bildirimini toplamak;
henüz doğrulanmamış modelin bulgularını rapora yazmaktan kaçınmak.

- Etkinleştirme: `NEXT_PUBLIC_AI_SHADOW_MODE=true` (istemci davranışı) + sunucu kaydı.
- Davranış: AI motoru normal çalışır; çıktılar **rapora ve bulgu listesine girmez**,
  bunun yerine `/api/shadow` kaynağına `engine + studyUid + bulgular JSON` yazılır.
- Ekran: Kullanıcı “gölge mod aktif — bulgular kaydedildi, rapora girmedi” satırı görür.
- Değerlendirme: Radyolog raporu onayladığında bulgu bazında onay/red kaydı
  `/api/ai/performance` özetine beslenir (kodda mevcut).
- Kapatma: Doğrulama tamamlanınca `AI_SHADOW_MODE` kapatılır; bulgular yeniden
  “aday” etiketiyle rapora girer.

## 3. Performans izleme (çalışan altyapı)

- `/yonetim → AI performans`: motor/bulgu kategorisi bazında gösterilen, onaylanan,
  reddedilen, düzenlenen sayıları; **PPV = onaylanan / (onaylanan + reddedilen)**;
  kalibrasyon bölmeleri (reliability) ve ECE.
- Veri kaynağı: Rapor kayıtlarındaki `findingsApproval` alanı; denetim zinciri
  (`auditLogs.contentHash`) değişiklikleri izler.
- Sorumlu kullanım: Panel yalnızca yönetici/radyolog rollerindedir; tek hekim
  (yani küçük örnek) istatistikleri yanıltıcı olabilir, örnek sayısı her zaman gösterilir.

## 4. Yanlılık (bias) ve eşitsizlik izleme

- Modalite/modül bazında sonuçlar (AI performans sekmesi) alt kalemlere ayrılabilir.
- Demografik alt gruplar (yaş aralığı, cinsiyet, cihaz) şu an **toplanmıyor**; KVKK
  nedeniyle hasta ile AI skoru eşleştirmesi kurum gerekçesiyle yapılmalı ve etik
  kurula sunulmalıdır. Öneri: Yalnızca yaş aralığı/cihayet ve projeksiyon gibi
  teknik alt gruplar başlayacak şekilde kısıtlı tutmak.
- Görüntü kalitesi değişkenleri (CXR teknik kalite puanı, BT ince/ılımlı kesit)
  skorla birlikte raporlanmalıdır (CXR tarafı zaten üretir: `cxrQuality`).

## 5. Tanı ve sorumluluk sınırı

Bu depodaki hiçbir model tanı koymaz. Rapor her zaman “aday/yönlendirme” dilini
korur ve hekim onayı olmadan “onaylandı” statüsüne geçemez. Doğrulama eksik olan
her model bu listede açıkça “açıkta” sayılır.

## 6. Diz MR — SKM-TEA (Stanford AIMI) karşılaştırması — **YAPILMADI**

> Durum kaydı (2026-11-27): **Bu kıyaslama hiçbir aşamada başlatılmamıştır; ölçülmüş
> değer yoktur.** Bu depoda SKM-TEA verisi indirilmemiş, işlenmemiş ve üzerinde
> Dice/HD95 gibi hiçbir ölçüm çalıştırılmamıştır.

- Kayıtlar (§0) tablosunda SKM-TEA **yer almaz**; diz MR modeli yalnız
  araştırma etiketlidir ve bağımsız referansla ölçümü **bekleyen iş**tir
  (`src/lib/gapAnalysis.ts` → `skm-tea-validation`, `nextUp`).
- Model kartında ve `/kiyaslama` aday listesinde aynı dürüst not vardır:
  bağımsız/prospektif doğrulama yapılmamıştır.
- Ölçüm tamamlandığında bu bölüme aynı §0 biçiminde tablo satırı eklenir
  (kapsam, Dice/HD95, tarih) ve `docs/KURULUM_VE_KULLANIM.md` §7 güncellenir.
- Kullanıcı SKM-TEA kaydını **henüz başlatmadı** (karar bekliyor). Kayıt olmadan
  veri yoktur; veri yoksa kıyaslama yoktur — raporlanır, ölçülmüş gibi yazılamaz.
- Üçüncü taraf örneklerin erişim ve lisans koşulları ayrıca doğrulanmadı; izin
  ve kaynak koşulları açıklığa kavuşmadan bunları indirme veya kullanma varsayılmaz.
- Üretim hattı sıralaması ve TİTCK adımları: [STOW_RS_TITCK_YOL_HARITASI.md](STOW_RS_TITCK_YOL_HARITASI.md).

### 6.1 Ön koşul: geometri ve değerlendirme hattı — inceleme, 2026-12-10

**Engel; giderilmiş veya ölçülmüş değildir.** `src/lib/kneeSeg.ts` worker'a
hacim, boyut ve aralığı gönderir; hasta koordinat yönelimi/başlangıç bilgisi
bu arayüzden geçmez. Eksik aralıklara 1 mm varsayılabilir. `ai-worker/knee_lib.py`
NIfTI girdisini yalnız aralıklardan oluşan köşegen afinle yazar. Eskiden şekil
farklıysa SimpleITK ile yeniden örnekleme deneniyordu; şimdi uyuşmazlık hata
verir ve otomatik yeniden örnekleme yapılmaz. Eşit şekiller de orijinal fiziksel geometrinin,
sağ/sol yönünün veya model giriş düzeninin doğru korunduğunu **kanıtlamaz**.
Önceki sürümlerde panelin hacim aralığı ve worker'a gönderilen aralık farklı
kaynaklardan hesaplanabiliyordu; artık panel gönderilen değeri kullanır. Bu,
kaynak geometrinin doğruluğunu göstermez; çıkarım ve hacim için risk sürer.
Worker `/health` içindeki diz `modelFile`, yalnız checkpoint dosyalarının
boş olmayan normal dosya olup olmadığıdır; plan, bütünlük, ortam veya çıkarım
uyumluluğunu doğrulamaz. Durum ekranı bunu dosya varlığı olarak gösterir;
worker erişilebilirliği de model çalışabilirliği veya veri konumu kanıtı değildir.
Eski worker sürümleri dosya kontrolünü farklı yapabilir.

Worker ayrıca NIfTI-1 başlığında temsil edilemeyecek eksen boyutlarını
(32767 üstü) ve float32 yazımında sıfır veya sonsuza dönüşen pozitif aralıkları
gövde okunmadan reddeder. Bu, sayısal biçim sınırıdır; kabul edilen aralıkların
fiziksel makullüğünü, yeterli hassasiyetini veya model uyumunu doğrulamaz.
Diz panelinin SEG/RTSTRUCT indirme ve PACS gönderimi bu nedenle kapalıdır.

Worker model sürecini başlatmadan, kaydettiği yapay NIfTI girdisini tekrar
başlık olarak açıp amaçlanan yapay afin ve boyutla karşılaştırır. Sonlu ama
sayısal olarak kararsız veya yazım sonucu teknik toleransı aşan başlıklar bu
noktada reddedilir; hasta geometrisi yine doğrulanmış olmaz.

Worker ayrıca model çıktı NIfTI başlığındaki kodlu qform/sform ızgarasını,
kendi yarattığı yapay giriş afinine ve şekline karşılaştırır; fark varsa etiketleri
okumadan reddeder. Kodlu iki form varsa kodları ve ızgaraları birbirleriyle de
uyumlu olmalıdır. 3B veya son ekseni tek öğeli 4B desteklenir. Köşe merkezlerinde
0,01 mm sayısal eşik klinik tolerans değildir. Açık mm yanında mevcut yapay
girdi/nnU-Net uyumluluğu için `unknown` birim kabul edilir; bu birim doğrulaması
değildir. Gerçek nnU-Net çıktı başlığı bu testlerle incelenmedi; uyumsuz model
çıktıları üretimde reddedilir. Başlık eşleşmesi gerçek hasta geometrisini, modelin
veriyi doğru eksen sırasıyla işlediğini veya klinik uygunluğu kanıtlamaz.

Ek sentetik uyumluluk testinde nibabel girdisi SimpleITK 2.5.3 ile okunur;
sahte etiket dizisi girişin spacing, origin ve direction bilgileriyle NIfTI
olarak yazılır, worker kapısı ve işaretli voksel konumu sınanır. Kaydırılmış
orijin reddedilir. Bu köprü, incelenen [nnU-Net SimpleITK okuma/yazma yaklaşımını](https://github.com/MIC-DKFZ/nnUNet/blob/4a0a0b54731f74a0b67fe85bef111ea09d47f7b2/nnunetv2/imageio/simpleitk_reader_writer.py)
yalnızca basitleştirilmiş biçimde taklit eder: nnU-Net çalıştırılmaz, gerçek
modelin hangi okuyucuyu kullandığı veya başlık çıktısı doğrulanmaz. Model
revizyonu ve ağırlıkları bu ortamda mevcut değildir; kaynak sunucuya erişim de
bu ortamda kısıtlıdır. Gerçek modelle sentetik girdi üzerinde ayrıca çalışma,
sürüm ve ağırlık kaydı hâlâ gereklidir.

[SKM-TEA resmi veri belgesi](https://github.com/StanfordMIMI/skm-tea/blob/main/DATASET.md)
DICOM hattında `image_files` HDF5 içinde `echo1`, `echo2` ve altı kanallı
`seg` (X,Y,Z,6) bildirir; `dicoms/` görselleştirme için işaretlenmiştir.
Raw-data track ve onun maskesi ayrı yoldur. Echo seçimi veya birleşimi,
boyutların dönüşümü, NIfTI geometrisi ve maske eşlemesi önceden tanımlanıp
fiziksel uzayda kontrol edilmedikçe veri bağdaştırıcısı hazır değildir.

Diz istemcisi paketleme sırasında sonlu olmayan ve int16 aralığı dışındaki
pikselleri sessizce sıfırlamak veya kırpmak yerine reddeder. Mevcut int16
protokolü kesirli pikselleri yine yuvarlar; tam yoğunluk korunumu değildir.

Diz panelinde hacim tahmini, o çıkarımda işçiye gönderilmiş dört ondalıklı
aralıklarla hesaplanır; rapor özeti de bu aralığı ve tahmin niteliğini taşır.
Geçersiz sayısal aralıklar uydurma 1 mm³ hacme dönüştürülmez. Bu tutarlılık kaynak geometrisinin doğru olduğunu
kanıtlamaz; varsayılan aralıklar ve ilk iki kesitten çıkarılan aralık hâlâ
doğrulanmamış olabilir. Diz panelindeki SEG/RTSTRUCT indirme ve PACS gönderimi,
maske ve kaynak fiziksel geometrisi doğrulanmadığından kapalıdır. Bu kapı
diğer segmentasyon/dışa aktarım yollarını kapsamıyor.

Deneysel düzlem içi aralık karşılaştırması (`kneeSpacingAudit`), işçiye
gönderilen dört ondalıklı satır/sütun aralıklarını her kesitin ham DICOM
PixelSpacing değeriyle karşılaştırır; eksikleri ve farkları ayrı bildirir.
Çıkarım hattına bağlı değildir ve eşleşme kaynak özgünlüğünü, kesit aralığını,
yönelim veya geometri doğruluğunu kanıtlamaz. Aynı parser kullanılır; pozitif
varsayılan seri aralığı eksik ham veri yerine geçmez.

Deneysel `knee_spacing_audit` ayrıca ön denetimden geçmiş ham IPP/IOP ile
hesaplanan afin kesit ekseninin normunu gönderilen kesit aralığıyla karşılaştırır.
Yarım son ondalık + sayısal pay teknik eşiği klinik tolerans değildir. Eşleşme
kaynak veya kimlik doğruluğunu, yönün modele uygunluğunu ya da klinik uyumu
kanıtlamaz; bu karşılaştırma da üretim çıkarımına bağlı değildir.

Diz paneli kapandığında veya seri değiştiğinde istemci isteği iptal edilir;
paketleme sırasında iptal daha önce başlamış gzip işlemini zorunlu olarak
durdurmaz, ancak tamamlandığında ağ isteği açılmaz. İptal sunucuda veya
worker'da başlamış hesaplamanın durduğunu garanti etmez. Diz proxy'si istek
sinyalini upstream fetch'e ve bekleyen istek gövdesi okumasına da aktarır;
bu yalnızca platformun bağlantı
kesilmesini request sinyaline yansıttığı durumlarda etkili olabilir. Sentetik
entegrasyon testi bunu yalnızca yerel Next.js üretim sunucusunda, gerçek HTTP
bağlantısı ve sahte worker ile sınar; ters vekil veya diğer dağıtımlar için kanıt
değildir. Test yalnız atılabilir PostgreSQL'de çalıştırılmalıdır: append-only
denetim kaydı üretir. Ağ isteğinde 25 dakikalık zaman aşımı kullanıcı iptali
verilse de korunur. Diz rotasının gövde okuması, yetkilendirme ve başlık
kontrollerinden sonra 15 dakikayla sınırlıdır; rota okuması süresi aşılırsa 408
döner. **Bu, istemcinin yükleme süresinin sınırlandığı anlamına gelmez.** Yerel
Next.js 16 üretim sunucusuyla yapılan sentetik HTTP testinde, tamamlanmamış
chunked gövde rota zamanlayıcısı başlamadan beklemiş; gövde tamamlanınca rotaya
ulaşmıştır. Dolayısıyla bu katmanda 15 dakikalık süre, rota öncesi tamponlama
ve yavaş istemciye karşı koruma sağlamaz. Ön katmanda gövde boyutu/yükleme
süresi ve kaynak sınırları ayrıca tasarlanıp gerçek dağıtımda doğrulanmalıdır;
böyle bir korumanın burada kurulduğu iddia edilmez. Giriş katmanı tasarım ve
yalıtılmış kabul kontrol listesi: `docs/DIZ_GIRIS_KORUMASI.md`. Sayaç olay
döngüsüne de bağlıdır; kesin süreç belleği/süre veya model iptali garantisi
değildir.

Diz worker'ı bir süreçte gövde okumadan yanıt yazımı bitene kadar yalnız bir
aktif diz isteğini kabul eder; yeni istekler kuyruğa alınmadan 503 ile ve
gövdeleri okunmadan bağlantı kapatılarak reddedilir. Diz proxy'si worker 503
yanıtını alabilirse 503 durumunu ve sınırlı hata mesajını iletir; yükleme
sırasında bağlantı koparsa genel 502 bağlantı hatası da görülebilir. Bu sınır süreçler/örnekler arasında
paylaşılmaz; başlıkları bekleyen bağlantıları, diğer protokolleri, belleği veya
model hesabı süresini sınırlamaz. Yavaş bir istemci slotu meşgul
edip diğerlerini reddettirebilir; kurum giriş politikası yine gereklidir.

Diz model alt sürecinin stdout ve stderr akışları ayrı ayrı boşaltılır ve her
biri için yalnız son 64 KiB worker belleğinde tutulur; hata mesajı ayrıca
kısaltılır. Bu, model/worker toplam belleği veya süreç ağacı sınırı değildir.
Model timeout'unda doğrudan çocuk hâlâ çalışıyorsa POSIX'te ayrı süreç grubuna
SIGKILL gönderilmesi denenir; Windows'ta yalnız doğrudan alt süreç öldürülür.
Windows CI'daki sentetik test yalnız çıktı sınırı ve doğrudan çocuk timeout'unu
sınamak üzere tanımlıdır; başarı için ilgili CI sonucu incelenmelidir. Torun
temizliğini sınamaz. Çocuğun normal/erken çıkışından sonra kalanlar, gruptan ayrılan torunlar, sinyal
hataları ve miras alınan borular için temizlenme garantisi yoktur. Sentetik alt süreç testleri
gerçek model çalışması veya klinik doğrulama değildir.

Diz worker'ının ikili maske yanıtını sokete yazması da toplam 15 dakika ile
sınırlıdır; aşımda bağlantı kapatılır ve slot bırakılır. Başlıklar gönderilmiş
olabileceği için yeni hata yanıtı garanti edilmez. Bu süre sıkıştırma, model
hesabı veya dış katmanların istemciye yazımını kapsamaz; yavaş alıcılarda
meşru yanıtlar kesilebilir. İşletim sistemi/süreç zamanlamasına bağlıdır.

Doğrudan diz worker'ında gövde okuması ayrıca toplam 15 dakika ile sınırlıdır;
süre dolarsa bağlantı kapatılıp mümkünse 408 döndürülür. Başlık okuması, diğer
protokoller, ön katman ve eşzamanlı bağlantı sayısı kapsam dışındadır. Süre
sistem zamanlamasına bağlıdır; kesin kaynak sınırı veya başlamış model hesabının
iptali değildir. Çok yavaş meşru yüklemeler reddedilebilir.

Diz proxy ve worker girişleri pozitif ve sonlu olmayan sayısal aralıkları,
proxy ayrıca dört kesitten kısa hacimleri, rota/worker gövdesini okumadan
reddeder. Bu doğrulama Next veya ters vekildeki önceki tamponlamayı önlemez;
birimleri, kaynak DICOM doğruluğunu veya fiziksel hizalamayı kanıtlamaz.

Worker maske yanıtında eksik/geçersiz boyut başlığı, girdiyle eksen bazında
uyuşmazlık istemcide gövde açılmadan, 0–9 dışı etiketler gzip açıldıktan sonra
reddedilir. Diz worker yanıtının sıkıştırılmış boyutu proxy ve istemcide,
açılmış boyutu istemcide akış sırasında sınırlandırılır. Tarayıcıda gzip
DecompressionStream desteği yoksa işlem reddedilir. Bu sınırlar tek taşıma
parçası, iç tamponlar ve kopyalar nedeniyle kesin süreç bellek tavanı değildir.
Diz protokolü için proxy istek ve worker hata gövdeleri de sınırlandırılır;
diğer protokoller bu kapsamda değildir. Şekil kapısı ve sahte model/array
kullanan sentetik işlev testi eklendi. Model
çıktısındaki NaN, sonsuz, kesirli veya 0–9 dışı etiketler artık yuvarlanıp
kırpılmak yerine reddedilir; sentetik NumPy testleri vardır. Bu kontroller
aynı boyuttaki yanlış yönelimi veya fiziksel hizalamayı saptamaz ve model
performansını ölçmez. Hasta koordinatlarına dayalı uçtan uca çözüm bekliyor.

**Cascade sözleşmesi açık riski:** Mevcut worker tek `3d_cascade_fullres`
komutu çalıştırır; `3d_lowres` aşaması veya `-prev_stage_predictions` geçişi
yoktur. İncelenen nnU-Net v2.4.2, seçili plan bir önceki aşama tanımlıyorsa
bu maskeleri zorunlu tutar. Gerçek model planı ve çalışması henüz incelenmediği
için sonuç bilinmiyor; iki dosyanın varlığı çıkarım başarısı kanıtı değildir.
Plan okunamadığında veya önceki aşama gerektirdiğinde worker artık modeli
başlatmadan hata verir; plan denetimiyle modelin okuması arasındaki dosya
değişikliği engellenmez. Önceki aşama beyan edilmemiş olması gerçek uyumluluk
kanıtı değildir. İncelenen checkpoint yolu, tam veri kümesi adı, plan/eğitici,
konfigürasyon ve fold ile kurulan beklenen yolla karşılaştırılır; aynı kimlikler
model komutuna verilir. Bu ad eşleşmesi dosya özgünlüğünü veya sonradan aynı
verinin okunmasını kanıtlamaz. Worker Python yorumlayıcısının CLI giriş fonksiyonu çağrılır; PATH'teki farklı
ortamın CLI'sı seçilmez. Modül arama yolu ve bağımlılıklar tam sabit değildir;
gerçek model test edilmemiştir. Çevrimdışı dağıtım sürüm meta verisi gözlemi
`ai-worker/knee_runtime_info.py` ile alınabilir; bu kilit veya doğrulama değildir.
Yerel ve sentetik ön inceleme aracı ile kaynak bağlantısı için
`ai-worker/models/NOTICE-KNEE.md` → cascade bölümü.

**Deneysel hazırlık:** `ai-worker/knee_affine.py`, her kesitin IPP, IOP ve
PixelSpacing değerlerini girdide isteyerek (z,y,x) indisinden NIfTI RAS mm'ye
afin üretir. Aynı geometride ileri veya ters kesit sırası korunur; eksik,
değişken, yinelenmiş, düzensiz ve kaymalı ızgaralar reddedilir. Sonlu
uç değerler aritmetik taşmaya yol açarsa sonlu olmayan ara değerler ve afin de
reddedilir; bu fiziksel olarak makul aralık kontrolü değildir. Eşikler yalnız
teknik ön elemedir. Asimetrik ve eğik sentetik testler ile gerçek nibabel üzerinde
sentetik NIfTI kaydetme/okuma ve ters koordinat dönüşümü testleri eklendi.
DICOM hasta koordinatlarının tanımı için [DICOM PS3.3 C.7.6.2](https://dicom.nema.org/medical/dicom/current/output/chtml/part03/sect_C.7.6.2.html).

**Kesit meta verisi hazırlığı:** Yerel tek-kare DICOM alımında her kaynak
kesidin ham IPP/IOP/PixelSpacing, Study/Series/Frame of Reference ve SOP
Class/Instance UID bilgisi, piksel sırasıyla `sliceGeometry` alanında korunur.
Eksik kimlikler ve eksik/geçersiz sayısal alanlar `null` olur; kimlik biçimi
hazırlık katmanında ayrıca denetlenir;
çok-kare kaynakları için kare düzeyi geometri uydurulmaz. Aralık seçimi ve canlı
seri birleşimi dizi hizasını korur; MPR türevi kaynak meta verisini devralmaz.
Lazy PACS/çok-kare ve diğer kaynaklar kapsam dışıdır; alanın varlığı tek başına
kimlik, Frame of Reference, aralık veya afin doğruluğu garantisi değildir.
Sentetik DICOM ile bu hazırlık test edilmiştir, gerçek klinik veri denenmemiştir.

**Sentetik köprü hazırlığı:** `src/lib/kneeGeometryInput.ts` her kesitte piksel
boyutu, çalışma/seri/SOP kimliği ve sırasını, referans çerçevesini ve ham
konumu tutarlı olmadan geometri üretmez; yalnız klasik tek-kare MR Image Storage
kabul edilir. Bir kesitin çalışma/seri/sınıf kimliği eksik veya uyuşmuyorsa
reddeder; Enhanced MR'a ait per-frame geometriyi varsaymaz. Başarı yalnız bu
yapısal kontrollerdir; doğrultu ve
aralık düzenliliği `knee_affine.py` tarafından ayrıca kontrol edilmelidir.
Sentetik DICOM dosyalarından JS alımı → bu kapı → Python afinine test geçer;
uyuşmayan FoR/SOP/IPP, eksik ve düzensiz veriler reddedilir. Bu yerel testte
HTTP, model veya gerçek MRI kullanılmaz. Kesit meta verileri ve seri
künyelerinin eşleşmesi kaynağın gerçekliğini
kanıtlamaz: yükleme sonrası piksel dizilerinin değiştirilmesi veya yanlış
ilişkilendirilmesi ayrıca saptanmaz. Piksel–SOP kökeninin bütün dönüşümlerde
bağımsız teyidi, seri içindeki görüntü uygunluğu ve model bağlantısı bekler.

**Kaynak piksel karşılaştırması (deneysel):** `compareKneeWithSource`, yalnızca
her keside karşılık bir yerel dosya varsa bunları yeniden ayrıştırır; DICOM
kimlikleri, sıra, geometri ve çözümlenen piksel değerlerini mevcut seriyle
karşılaştırır. Eksik/ek kaynak, uyarı, uyumsuz kimlik veya piksel reddedilir;
sentetik dosyalarla değişen piksel ve dosya testleri vardır. 512 kesit, dosya
başına 64 MiB, toplam 1 GiB kaynak ve 120 milyon voksel üst sınırı vardır; ZIP girdi reddedilir. Bu sınırlar kod
çözücüdeki olası yüksek bellek kullanımına tam bir koruma değildir; iptal,
senkron ayrıştırma veya piksel karşılaştırmasını anında kesemez; bekleyen dosya
okuma işlemini de fiziksel olarak durdurduğu garanti değildir. Bu, aynı
uygulama ayrıştırıcısıyla
çift okuma olduğundan dosyanın özgünlüğünü veya ayrıştırıcının doğruluğunu
kanıtlamaz; doğrulama sonrası mutable dizi değişebilir (TOCTOU). Hedef çıkarım
baytlarıyla atomik bağlı değildir, klinik veya güvenlik onayı sayılmaz.

**Bu fonksiyon henüz çıkarım hattına bağlanmadı.** Çağıranın gerçek kesitlerin
kaynağını, sırasını, Frame of Reference ve her kesitin meta verisini doğru
bağlaması, uygunluk, modelin beklediği oryantasyon, etiket/afinin geri dönüşü ve
SEG/RTSTRUCT fiziksel çıktısı uçtan uca doğrulanmalıdır. Bu testler gerçek MRI,
model çıkarımı, klinik kabul veya hasta verisi üzerinde doğrulama değildir.

**Deneysel çıktı ızgarası karşılaştırması:** `knee_spatial_check.py` aynı
boyuttaki 3B referans ve çıktı ızgaralarının RAS mm afinlerini ve köşe voksel
merkezlerini karşılaştırır; kayma, eksen çevrimi ve bozuk afinleri reddeder.
Varsayılan 0,01 mm yalnız teknik test toleransıdır. Asimetrik sentetik afinler
ve NIfTI kaydetme/okuma testleri vardır. Çıkarım veya değerlendirmeye bağlı
değildir. Başlıkların doğru olduğunu, aynı görüntüye ait olduğunu, model
oryantasyonunu veya sağ/sol doğruluğunu kanıtlamaz; yeniden örnekleme yapmaz.
`knee_nifti_preflight.py` ayrıca 3B boyut, açık mm birimi, qform/sform
kodları ve çelişkili matrisler için deneysel başlık kontrolü sağlar. Aynı kod
ve matrisler hasta/seri kimliğini veya başlığın doğruluğunu kanıtlamaz; bu
kontrol de çıkarım ve değerlendirmeye bağlanmamıştır.

**Deneysel NIfTI bayt hazırlığı:** `knee_nifti_snapshot.py`, kesit başı
geometriyi ve `(z,y,x)` NumPy dizisini kullanarak, fiziksel affine bağlı yeni bir
float32 kopyasından NIfTI baytları üretir ve oluşturulan başlığı yeniden okur.
Kesit ve piksel sınırları, geçersiz geometri ve sonlu olmayan/float32 taşan
pikseller reddedilir; yeniden örnekleme yapılmaz. Asimetrik ve ters sıralı
sentetik testler vardır. Üretilmiş `bytes` daha sonra ilk dizinin değiştirilmesi
ile değişmez; **kopyalama sırasında eşzamanlı mutasyon, kaynak gerçekliği ve
bağımsız parser doğruluğu çözülmemiştir**. Deneysel sınırlar toplam bellek tavanı
değildir; ağ/worker/çıkarıma bağlı değil ve klinik doğrulama sayılmaz.

**Deneysel maske dönüşü:** `knee_mask_snapshot.py` yalnız sınırlı,
sıkıştırılmamış NIfTI-1 baytları için başlık/boyut ön kontrolü, referans–maske
ızgara denetimi ve 0–9 tamsayı etiket kontrolü yapar; eşleşirse C sıralı maske
baytları ve boyut döner. Sentetik testler farklı yön/orijin, tutarsız başlık,
bozuk/büyük girdi ve geçersiz etiketleri reddeder. Bu yol model çalıştırmaz ve
çıkarıma/ölçüme bağlı değildir; aynı yanlış başlıklar yine eşleşebilir, hasta
kimliği veya kaynak gerçekliği kanıtlanmaz. Sınırlar bir süreç bellek tavanı
veya kötü niyetli dosyaya karşı tam koruma değildir.

**Diz işçisi girdi sınırı:** Diz protokolünün boyutları gövde okunmadan önce
doğrulanır; gzip açılması beklenen int16 bayt sayısı + 1
ile sınırlanır, bozuk gzip ve boyut uyuşmazlığı reddedilir. Ham int16 uyumluluğu
korunur, fakat gzip sihirli baytıyla başlayan ham girdi güvenlik nedeniyle artık
reddedilebilir. Sentetik HTTP testinde reddedilen gövdeler model fonksiyonuna
ulaşmaz. Proxy diz istek gövdesini boyuta göre, worker hata yanıtını 64 KiB ile
sınırlar. Yardımcı testlerin yanı sıra atılabilir PostgreSQL ve gerçek yetkili
proxy rotası ile sahte worker entegrasyon testi; oturum/rol, boyut ve hata
durumlarını sınar. Test append-only denetim kaydı yazdığından kullanıcı verisi
olan veritabanında çalıştırılmamalıdır. Sınırlar kesin süreç bellek tavanı değildir; yavaş istemciler ve diğer protokollerin gzip okuması bu
kapsamda değildir. Bu işlem fiziksel geometri ya da klinik doğrulama sağlamaz.

**Sıradaki güvenli bağlantı taslağı (uygulanmadı):**
- Karşılaştırmanın boolean sonucu başka bir zamanda değiştirilebilir hacim için
  yetki sayılmamalı. Doğrulama ve tüketimin aynı, özel sahiplikteki veri
  kopyasına bağlanması; aktarım ve worker tarafında kimlik/boyut kontrolleri
  tasarlanmalı ve mutasyon/yarış testleriyle sınanmalıdır.
- Dosya boyutu, açılmış piksel boyutunu sınırlamaz. Kod çözmeden önce güvenilir
  sınır denetimi ve mümkünse ayrılmış worker/sonlandırma mekanizması ayrıca
  incelenmeli; mevcut sınırlar bellek tavanı veya kötü niyetli dosya koruması
  değildir. Bu ön koşullar çözülmeden üretim çıkarımına bağlanmamalıdır.

**Ölçümden önce teknik kapılar (öneri, henüz uygulanmadı):**
1. Girdi sözleşmesini, DICOM hasta koordinatları ile NIfTI koordinatları arasındaki
   dönüşümü, eksen sırasını, yön/orijin/aralık ve kesit sıralamasını belirtin.
   Eksik, düzensiz veya uyumsuz geometriyi sessiz varsayımlarla kabul etmeyin.
2. Asimetrik sentetik görüntü/maskelerle eksen çevrimi, sağ-sol, eğik yön,
   farklı aralık, ters sıralama, eksik meta veri ve çıktı→girdi geri dönüşünü
   ayrı test edin. Geometrisi uyuşmayan çıktıda sessiz en iyi çaba yerine hata
   veya açıkça doğrulanmış referans-geometri resampling politikası belirleyin.
3. İzinli örneklerde görüntü/maskenin yerleşimini yetkili uzman gözle incelesin;
   model dosyaları, konfigürasyon, kaynak revizyonu ve checksum sabitlensin.
   İndirme betiği NOTICE'daki tarihsel depo revizyonunu ister; bağımsız dosya
   özetleri doğrulanmaz ve yerel dosyaların sonradan değişmesi engellenmez.
   Bu nedenle istenen revizyon çalıştırılan modeli tek başına kanıtlamaz.
4. Altı yumuşak doku etiketini sürümlü tabloyla eşleyin; üç kemik için SKM-TEA
   referansı yoktur. Uyumsuz sekans, başarısız vaka ve boş maske kararlarını,
   Dice ve HD95 tanımlarını ve dağılım özetini önceden kaydedin. Sentetik
   geometri testi, gerçek model performansı veya klinik doğrulama değildir.

**İzin ve kaynak kapısı:** veriye erişim, kullanım anlaşması ve kurumsal onay;
model ve veri haklarının ayrı incelenmesi; veri güvenliği ve hesaplama kapasitesi
beklemektedir. Veri veya model indirilmedi, kayıt açılmadı, çıkarım yapılmadı ve
Dice/HD95 üretilmedi. Nihai protokol ve uzman kararı kuruma aittir.

### Sayısal ızgara karşılaştırması sınırı

Yapay worker girdi/çıktı ve deneysel NIfTI kontrollerindeki ortak RAS ızgara
karşılaştırması, büyük ortak orijinlerde küçük adım farklarının iki dönüşümün
sonradan çıkarılmasında yuvarlanarak gizlenmemesi için afin farkını önce hesaplar.
Sentetik büyük-orijin ve taşma testleri eklendi. Bu hesaplama bir güvenlik
önlemidir; başlığa yazılmadan önce kaybolmuş duyarlılığı geri getirmez,
anatomiyi veya hasta/kaynak eşleşmesini doğrulamaz. Worker hâlâ hasta yönelimi
ve orijinini model girdisine aktarmamaktadır; gerçek model ve veriyle bağımsız
doğrulama beklemektedir.
