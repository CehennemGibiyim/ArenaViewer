# Kıyaslama adayları — kod dışı iş planı

**Durum: hazırlık, 2026-12-10.** Bu belge bir tatbikat, veri erişim izni,
klinik doğrulama veya uzman onayı yapıldığının kanıtı değildir. Hiçbir veri
kümesi indirilmedi, sözleşme kabul edilmedi, kuruma başvurulmadı ve aşağıdaki
çalışmalar için performans ölçülmedi. Sıra, `/kiyaslama` listesindeki ilk üç
maddeyi izler; kurum bağımlılıkları yüzünden diğer hazırlıklar paralel yürütülebilir.

## 1. Yedekten geri yükleme — önce kurum tatbikatı tasarımı

**Mevcut:** `RestoreWizardPanel` ve `/api/admin/backup` manifest denetimi ve
plan sağlar. Bu uç bayt yazmaz, manifest yedek içeriği taşımaz ve veritabanını
geri yüklemez. Plan raporu gerçek kurtarma başarısı veya hedeflenen RTO/RPO
kanıtı değildir. `docs/YEDEK_VE_DR.md` operasyonel başvuru belgesidir.

**Bekleyen kurum kararları:** hizmet sahibi bir sorumlu ve gözlemci atar;
izole ortamı, gerçek yedeğin erişim koşullarını, anahtar kurtarma yolunu,
uygulama/DB/nesne deposu sürümlerini ve önceden onaylanmış RTO/RPO hedeflerini
belirler. Üretime yazılmamalı; gerçek verinin kullanımı için güvenlik ve
mahremiyet onayı gerekir. Raporlar ve depo anahtarları hassas olabilir.

**Tatbikat planı (henüz yürütülmedi):**
1. Üretimden ayrılmış, izinli ve çıkışları sınırlandırılmış hedefi doğrulayın;
   yedek içeriği, manifest, DB yedeği ve anahtarların aynı kurtarma noktasına
   karşılık gelip gelmediğini kaydedin.
2. İlgili yedekleme/DB/nesne deposu prosedürleriyle geri yüklemeyi kurumun
   yetkili personeli yürütür; sihirbazın planını gerçek işlem sanmayın. Hiçbir
   üretim deposuna veya veritabanına yazmayın.
3. İçerik özeti/şifre çözme, DB–nesne eşleşmesi, uygulama açılışı ve kurumun
   önceden seçtiği örnek okuma kontrollerini kaydedin; eksik ve bozuk nesneleri
   ayrı raporlayın. Başlangıç/bitiş ve en son geri kazanılan veri zamanı ile
   ölçülen RTO/RPO'yu hedeflerle karşılaştırın.
4. İzole ortamı kurum politikasına göre temizleyin. Sorumlu sonuçları ve açık
   hataları onaylamadan tatbikatı başarılı işaretlemeyin.

**Kanıt şablonu:** tarih / sorumlu / ortam ve izolasyon onayı / yedek ve anahtar
sürümleri (sırlar olmadan) / veri kurtarma noktası / başlangıç-bitiş / ölçülen
RTO-RPO ve hedef / kontroller / eksikler / takip sorumlusu / karar. Hasta verisi,
sırlar veya erişim bağlantıları bu depoya eklenmez.

## 2. Rapor çevirisi — sözlük için uzman süreci

**Mevcut:** `reportBodyI18n` eşleşen cümleler için verilen tabloyu uygular,
eşleşmeyenleri kaynak dilde bırakır; kapsam eksikse kısmi işaretler. Bir
sözlüğün hekimce onaylandığını yazılım bağımsız doğrulamaz; %100 eşleşme
klinik anlamın doğru çevrildiğinin kanıtı değildir.

**Bekleyen kurum kararları:** dil çiftleri ve kullanım amacı; radyolog, dil
uzmanı ve onay sahibi; olumsuzluk, taraf, ölçü/birim, belirsizlik ve öneriler
üzerine inceleme kuralları. Gerçek örnekler için gizlilik ve kullanım izni.

**Hazırlanan süreç:**
1. Kurum tanımlayıcısız bir örnek küme ve cümle envanteri seçer. Eğitim veya
   onay için hastaya ait raporlar bu depoya ya da sohbete yüklenmez.
2. Çevirmen ve radyolog her çifti bağımsız inceler, farkları uzlaştırır;
   onaylanmayan veya belirsiz karşılıklar tabloya girmez.
3. Sözlük sürümü, dil çifti, kaynak, gözden geçirme tarihi, onay sahibi ve
   kullanım sınırı kurumun güvenli kaydında tutulur. Test çıktısında karşılıkların
   anlamı ve eşleşmeyen metinler kontrol edilir; klinik yayın öncesi hekim
   her belgeyi inceler. Değişiklikte tekrar gözden geçirme gerekir.
4. Onaylı kurum sözlüğü bulunmadığından bu adım **bekliyor**; otomatik olarak
   oluşturulmuş örnekler klinik sözlük veya uzman onayı sayılmaz.

**Bağlı aday:** `translation-review-governance` onay/sürüm izlemesi için yalnız
öneridir; mevcut eşleme özelliği böyle bir onay iş akışını kanıtlamaz.

### İnceleme kaydı ve güvenli çalışma taslağı — 2026-12-10

**Kaynak incelemesi:** tablo yerel olarak metin/dosya şeklinde girilir; kaynak
rapor onayı çeviri veya sözlük onayı değildir. Sürüm, dil çifti, kimlik ve
uzman onayı için kalıcı, yetkilendirilmiş bir iş akışı bulunmuyor. İlk incelemede
aynı metin eşleşmesi çeviri sayılabiliyor, yüzde yuvarlaması kısmi eşleşmeyi tam
gösterebiliyor ve hedef dil değiştirilince eski tablo yeniden etiketlenebiliyordu.
Bu turda bu durumlar sınırlandı: aynı metin çevrilmiş sayılmaz, tamlık parça
sayısıyla belirlenir, dil değiştirilince girilen tablo temizlenir; kaynak onayı
çeviri onayından ayrılır. Bu tedbirler tablonun gerçekten doğru dilde veya
klinik olarak doğru olduğunu doğrulamaz. Çıktı yine uzman incelemesi gerektirir.

**Kurum için doldurulmamış kontrol kaydı:**
- Kapsam: kullanım amacı / kaynak ve hedef dil / sözlük kimliği, sürümü ve özeti.
- Roller: hazırlayan / bağımsız dil uzmanı / bağımsız radyolog / karar sahibi;
  çıkar çatışmaları ve ayrışan görüşlerin nasıl çözüldüğü.
- Kontroller: olumsuzluk, taraf, ölçü ve birim, belirsizlik, tarih ve öneri;
  çevrilmeyen cümleler ve terminoloji; örnekler sentetik veya yetkili ortamda.
- Karar: inceleme tarihi / kabul veya red / gerekçe / kullanım sınırı / tekrar
  inceleme tarihi / geri çekme ve bildirim sorumlusu; kurumun güvenli kaydında.
- Her çeviri için yetkili hekim kaynakla karşılaştırarak karar verir. Hiçbir
  form alanı bu depoda önceden onaylanmış veya kurum adına doldurulmuş değildir.

**Açık mühendislik adayı:** sürüm, dil çifti ve bağımsız inceleme kararlarının
kimlik ve yetki denetimli kaydı; değişiklik/geri çekme ve denetim izi. Önce
kurum iş akışı ve güvenlik gereksinimleri kararlaştırılmalı; mevcut önizleme
bunları sağlamaz. Hastaya ait raporlar, sözlük sırları veya erişim bağlantıları
bu depoya eklenmemelidir.

## 3. SKM-TEA — veri erişimi ve ön-kayıt

**Durum:** Doğrulama yapılmadı; Dice/HD95 sonucu yok. Stanford'un
[veri kümesi sayfası](https://aimi.stanford.edu/datasets/skm-tea-knee-mri)
155 qDESS, altı doku etiketi ve 86/33/36 bölünmesini bildirir. Resmî
[veri belgeleri](https://github.com/StanfordMIMI/skm-tea/blob/main/DATASET.md)
900 GB sıkıştırılmış / 1,6 TB açılmış boyut ve iki ayrı görüntü–maske yolunu
belirtir; kısmi indirmenin mümkün olduğu varsayılmamalı. Koşullar, erişim
başvurusundaki asıl sözleşmeden ve hukuk sorumlusuyla doğrulanmalıdır; kod
lisansı veriye veya ağırlıklara otomatik olarak uygulanmaz.

**Başlamadan önce kurumun kararı:** araştırma amacı, sorumlu ve yasal veri
kullanım zemini; sözleşme/yeniden kullanım ve türev çıktı hakları, depolama ve
silme; gerekiyorsa etik kurul değerlendirmesi; hesap ve güvenli hesaplama
kaynakları. Kayıt açma veya sözleşme kabulü yetkili kullanıcıya aittir.

**Önceden kaydedilecek protokol taslağı (onaylanmadı):**
- Model ve ağırlık sürümü/özeti, ön işleme ve ortamı sabitleyin; eğitim verisi
  geçmişi ve hasta düzeyinde çakışma bilinmiyorsa bağımsızlık iddia etmeyin.
  OAI-ZIB/iMorphics ile eğitim örtüşmesi özellikle araştırılmalı. Farklı veri
  kümesi tek başına bağımsızlık veya prospektif doğrulama kanıtı değildir.
- Kohort seçimi, dahil/haric kriterleri, kalite sorunları ve bölünme önceden
  tanımlanmalı. 15–20 vaka olsa olsa fizibilite çalışmasıdır; istatistiksel
  güç ve klinik kabul için yeterli olduğu varsayılamaz.
- SKM-TEA DICOM hattı ile ona karşılık gelen referans maskesini eşleyin;
  SENSE ham-veri hattının ayrı maskesini karıştırmayın. Yönelim, uzamsal
  dönüşüm, çözünürlük, görüntü–maske ve sağ/sol eşleşmeleri görsel ve sayısal
  olarak doğrulanmadan metrik üretmeyin.
- Modelin dokuz etiketinden yalnız ortak altı yumuşak doku etiketi açık bir
  eşlemeyle karşılaştırılabilir; üç kemik etiketi SKM-TEA ile ölçülemez.
  Eksik yapı/boş maske, başarısız çıkarım, yeniden örnekleme ve HD95 yüzey/mesafe
  tanımları önceden belirlenmeli ve atılan vakalar sayılmalıdır.
- Vaka ve yapı bazında Dice/HD95 (mm), dağılım ve uygun belirsizlik aralıkları,
  donanım/çalışma süresi ve hataları raporlayın. Eşikleri önceden belirleyin;
  zayıf sonuçları da yayımlayın. Dış kohort tek merkezli/tek sekans sınırlıdır;
  sonuçlar klinik kullanım izni değildir.

**Teknik ön koşul (2026-12-10):** kaynak incelemesinde mevcut diz çıkarımına
hasta yönelimi/orijini aktarılmadığı ve yalnız aralıkla afin üretildiği görüldü;
bu nedenle geometri, sağ/sol ve çıktı hizalaması kanıtlanmış değildir. Aralık
varsayımları ve indirilen modelin dosya bütünlüğü de kontrol gerektirir.
İndirme artık tarihsel depo revizyonunu açıkça ister; bu, dosya özetlerinin
bağımsız doğrulaması veya çalıştırılan modelin kanıtı değildir.
Çıkarım çıktısının şekli uyuşmadığında otomatik yeniden örnekleme artık
reddedilir; bu, fiziksel geometriyi doğrulamaz. Ayrıntılı sentetik geometri
kapıları ve resmi HDF5/maske ayrımı için
`docs/KLINIK_DOGRULAMA_PLANI.md` §6.1. Hasta koordinatları için deneysel afin
hesabı ve sentetik NIfTI testleri hazırlandı; **çıkarım hattına bağlanmadı** ve
uzman doğrulamasının yerine geçmez. Henüz model veya veri çalıştırılmadı.

**Bağlı aday:** `validation-evidence-dossier` izin, veri/protokol sürümü ve
kanıt bağlantılarını izlemek için öneridir; mevcut model kartı ve
`docs/KLINIK_DOGRULAMA_PLANI.md` zaten vardır, bu öneri henüz uygulanmamıştır.

## 4. MRNet yırtık sınıflandırması — kaynak ve önkoşul incelemesi

**Durum:** Yalnız kaynak incelemesi; model, veri veya ağırlık indirilmedi,
eğitilmedi ve çalıştırılmadı. Rapor, triyaj ve hasta bakımına bağlanmadı.

- [Stanford MRNet veri/yarışma sayfası](https://stanfordmlgroup.github.io/competitions/mrnet/):
  1.370 muayene, 508 menisküs ve 319 ACL yırtığı; eğitim 1.130, erişim
  koşullarına tabi doğrulama/tuning 120, gizli test 120 muayene. Yarışma kapalıdır;
  gizli test setini kurumun erişebildiği bir kohort olarak varsaymayın.
- [Orijinal makale](https://journals.plos.org/plosmedicine/article?id=10.1371/journal.pmed.1002699):
  iç doğrulamada menisküs AUC 0,847 (%95 GA 0,780–0,914). Eğitim etiketleri
  raporlardan çıkarılmıştır; sınama standardı üç radyoloğun çoğunluk oyudur.
  Makaledeki dış doğrulama sagittal ACL modeli içindir; menisküs için harici
  doğrulama yapılmış gibi yorumlanamaz. Yayın sonucu kurum performansı değildir.
- **Veri:** Makale erişimi Dataset Research Use Agreement kabulüne bağlar;
  [Stanford AIMI/Redivis veri kartı](https://stanford.redivis.com/datasets/4a2c-4cpkzrn2c)
  dağıtım kaynağıdır. Güncel sözleşmenin tam koşulları ve amaçlanan kullanım,
  kurumun yetkili hukuk/veri sorumlularınca doğrulanmalıdır. Kullanıcı adına
  kayıt veya sözleşme kabulü yapılmadı. Makale lisansı veri lisansı değildir.
- **Kod:** Makale yazarlarından Nicholas Bien'in
  [MRNet deposu](https://github.com/nicholasbien/MRNet/tree/18a48f954bdd726e8325722d4c69724099fc9ed8)
  dış ACL doğrulama deneyinin kodunu yayımlar; incelenen revizyonda lisans
  dosyası görülmedi. Herkese açık olması yeniden kullanım izni anlamına gelmez;
  tüm Stanford menisküs eğitim/çıkarım hattının yayımlandığı da gösterilmedi.
- **Ağırlık:** İncelenen yazar deposunda hazır checkpoint dosyası görülmedi;
  bu, başka bir yerde hiçbir ağırlık olmadığı anlamına gelmez. Yayınlanan
  ağırlığın kökeni, izinleri, bütünlüğü ve veri koşulları ayrıca doğrulanmalı.
  ImageNet başlangıç ağırlıkları ile eğitilmiş MRNet checkpoint'i aynı değildir.
- **Sonraki kararlar:** Hedef kullanım ve çıktı tanımı (muayene düzeyinde
  sınıflama, lezyon lokalizasyonu veya derecelendirme değil), kaynak/etiket
  izinleri, dizi seçimi ve ön işleme sözleşmesi, sızıntısız hasta düzeyi
  kohortlar, eğitim ortamı/versiyon ve tohum kayıtları, dış merkez bağımsız
  doğrulama, kalibrasyon, alt gruplar ve önceden tanımlı eşik/protokol.
  Klinik kullanıma geçiş ve düzenleyici yol kurum ve yetkili uzman kararıdır.

## 5. RSNA Knee Abnormality Detection 2026 — kaynak ve lisans incelemesi

**Durum:** Yalnız kaynak incelemesi; kayıt, kural kabulü, veri veya model
indirme, eğitim, çıkarım ve klinik validasyon yapılmadı. Bu aday uygulanmadı.

- [RSNA sonuç sayfası](https://www.rsna.org/artificial-intelligence/ai-image-challenge/knee-mri-ai-challenge):
  yarışma 12 bulguyu hedefledi; veri 19 merkezden 5.000'den fazla muayene ve
  çok dilli raporlar içerir. Kazanan Team Kangaroo'dur; yarışma sıralaması
  bağımsız klinik doğrulama veya düzenleyici izin değildir.
- [Kaggle veri açıklaması](https://www.kaggle.com/competitions/rsna-knee-abnormality-detection/data):
  eğitim muayenelerinin yalnız küçük bir alt kümesinde bulgu etiketleri vardır;
  sınama aşamasında rapor verilmez. Çıktı çalışma başına 12 skor, girdi çok
  serili DICOM'dur. Sıkıştırma, yönelim, çözünürlük, seri seçimi ve özellikle
  sağ/sol ile medial/lateral ayrımı yerel verilere genellenmeden doğrulanmalı.
  Sayfa 569,76 GB listeler; gerçek depolama/işleme ihtiyacı ayrıca ölçülmeli.
- **Erişim ve veri:** [Yarışma kuralları](https://www.kaggle.com/competitions/rsna-knee-abnormality-detection/rules)
  veriyi MIRA koşullarına bağlar ve katılmayanlara dağıtımı kısıtlar.
  [MIRA v2.0 (2025-11-05)](https://www.rsna.org/mira-license) §1, satışa
  sunulacak ürün üretimi için araştırmaya izin verirken diğer ticari kullanım,
  satış ve parasallaştırmayı yasaklar; §4 dağıtımı yazılı izne bağlar, §6
  değişiklik/türevleri sınırlar, §7 hasta bakımında kullanımı yasaklar. Bu
  koşulların model, türev etiket ve erişim sonrasındaki somut kullanıma nasıl
  uygulandığı yetkili hukuk birimi ve gerekirse RSNA ile netleştirilmeli.
  Kaggle'a göre yarışmaya giriş 15 Ekim, son gönderim 22 Ekim 2026'da
  kapandı; güncel veri erişimi ayrıca doğrulanmalı, erişim varsayılmamalı.
- **Kazanan lisansındaki belirsizlik:** Kaggle'ın yarışmaya özgü §1.6 ve
  §2.5'i CC BY-NC 4.0 derken aynı §2.5 metni ticari kullanımı sınırlamayan
  OSI onaylı lisans ifadesi de içerir. Bunlar birbiriyle uyumlu görünmüyor;
  bu belge hangi hükmün geçerli olduğunu çözmez. Veri lisansı, yarışma şartı,
  her gerçek kod deposunun ve her ağırlığın lisansı ayrı incelenmeli; ticari
  hak veya klinik kullanım izni çıkarılmamalı.
- **Yayımlanan örnek:** Kazanan ekip üyesinin
  [deposu (c0df0cb)](https://github.com/ShuzhiLiu/RSNA-2026-Knee-MRI-Abnormality-Detection-1st-place-Team-Kangaroo-/tree/c0df0cbfbc8ecaadb74a943b9f253df7346c3dc7)
  yalnız kendi üç modelini kapsadığını, kodunun MIT olduğunu ve ağırlıkları
  ayrı Kaggle veri kümelerinde sunduğunu söylüyor. Aynı depo 4.407 eğitim
  muayenesinden 58'inde resmi insan etiketi olduğunu bildirir; bu sayı bağımsız
  olarak veri indirilerek doğrulanmadı. Depo, takımın tam ensemble'ı veya tüm
  bileşenlerin aynı lisansa tabi olduğu kanıtı değildir; ağırlıkların
  ayrı lisansı ve erişilebilirliği burada doğrulanmadı. Kurulum, bağımlılık,
  eğitim verisi kaynakları ve hakları ayrı inceleme gerektirir.
- **Sonraki kararlar:** hedef kullanım ve düzenleyici yol; görüntü/rapor ve
  model hakları; çok serili DICOM ve fiziksel geometri sözleşmesi; etiketlerin
  kökeni ve zayıf etiket gürültüsü; veri sızıntısını önleyen hasta/merkez
  ayrımı; bulgu başına güven aralıkları, kalibrasyon ve eşikler; bağımsız dış
  kohort, alt grup, insan faktörü ve kurum validasyonu. Yarışma ortalaması
  yerel performans veya kalibre olasılık garantisi değildir.

## 6. KEROS — ticari değerlendirme ve kanıt sınırları

**Durum:** Masa başı inceleme; üreticiye başvurulmadı, teklif alınmadı,
ürün kurulmadı veya test edilmedi. Satın alma veya klinik kullanım kararı
verilmedi. Bu aday mevcut diz segmentasyon modelinin doğrulanması değildir.

- [Üretici ürün sayfası](https://incepto-medical.com/product/keros), son
  güncelleme 28 Ekim 2026: diz MR için birden çok bulgu ve ölçüm, TANGO
  raporlama entegrasyonu, CE sınıf IIa ve IMQ 0051 beyan ediyor; tek başına
  bakım önerisi için kullanılmaması gerektiğini belirtiyor. Bu **üretici
  beyanıdır**: ürün sürümü, amaçlanan kullanım, güncel sertifika/geçerlilik,
  MDR kapsamı ve Türkiye'de TİTCK/ÜTS durumu bağımsız doğrulanmadı.
- [Rizk ve ark. 2021](https://pubmed.ncbi.nlm.nih.gov/33714850/):
  retrospektif menisküs modelinin 299 muayenelik iç testi ve MRNet üzerinde
  harici deneyi raporlanmıştır. Harici AUC ek eğitim olmadan 0,83, MRNet ile
  ince ayardan sonra 0,89; bunlar farklı koşullardır. Model ve kohort, bugün
  teklif edilecek ürün sürümünün performansıyla eşitlenmemelidir.
- [Behr ve ark. 2025 özeti](https://link.springer.com/article/10.1007/s00264-025-06531-2):
  88 artroskopik onarım olgusu ile eşleştirilmiş 98 görüntüden oluşan seçilmiş
  186 muayene, üç hekim ve üç hafta arayla yardımlı tekrar okuması incelendi.
  Medial menisküste hekim duyarlılığı arttı; lateral menisküste duyarlılık ve
  özgüllük benzerdi. Özet, tüm olgularda artroskopik referans veya tüm
  bulgularda fayda gösterdiği şeklinde yorumlanmamalıdır; tam metin incelenmedi.
- [Rizk ve ark. 2026 iş akışı çalışması](https://www.ejrai.com/article/S3050-5771(26)00007-1/fulltext):
  İsviçre'de 10 merkez, 8 radyolog ve 1.285 muayeneyle üç ardışık iş akışı
  karşılaştırıldı; tam entegre aşamada daha kısa raporlama süresi bildirildi.
  Yazarlar tanısal performansı değerlendirmediklerini ve ameliyat sonrası gibi
  amaçlanan kullanım dışı olguları dışladıklarını belirtiyor; süre sonucu
  kurumlar arası doğrudan karşılaştırma veya doğruluk kanıtı değildir.

### Kurumun üreticiden istemesi gerekenler

1. **Düzenleyici/kapsam:** sürüme özgü IFU, amaçlanan kullanıcı/popülasyon,
   kontrendikasyonlar, desteklenen sekanslar ve alan güçleri; güncel CE/MDR
   belgeleri, Türkiye'de ürün kaydı/uygunluğu ve değişiklik bildirimleri.
2. **Teknik ve veri:** mimari ve veri işleme yeri, bulut/yerel seçenekler,
   alt işleyenler ve sınır ötesi aktarım; DICOM girdi/çıktı SOP sınıfları,
   PACS/RIS entegrasyonu, iş akışı, kimlik/eşleme, hata ve eksik seri davranışı.
   Üretici sayfasındaki TANGO entegrasyonu bu uygulamada entegrasyon kanıtı değil.
3. **Güvenlik ve sözleşme:** KVKK, veri işleme anlaşması, şifreleme, erişim ve
   denetim kayıtları, saklama/silme, olay bildirimi, iş sürekliliği; sürüm,
   güncelleme, destek, SLA, ücret ve çıkış/migrasyon koşulları.
4. **Yerel kanıt:** radyolog denetiminde bağımsız protokol ve veri izni;
   cihaz/sekans/popülasyon alt grupları, eksik ve hatalı incelemeler, doğru/
   yanlış pozitif ve negatiflerin değerlendirilmesi, insan faktörü ve izleme.
   Sonuçlar kurumun ve ürünün spesifik sürümüne bağlanmalı.

## 7. Menisküs dereceleme — iki farklı yayının ayrılması

**Önemli kaynak düzeltmesi:** `/kiyaslama` adayında Goyal 2025 DOI'si ile
562 hasta/608 diz ve nnU-Net + ResNet-18 dereceleme sonuçları yanlışlıkla
aynı çalışmaya bağlanmıştı. Bunlar farklı çalışmalardır. Mevcut
`goyal-cascade-grade` kimliği bağlantı uyumu için korunmuştur; başlık ve kanıt
Li ve arkadaşlarına göre düzeltilmiştir.

- [Li ve ark., Research Square 2026, v1](https://www.researchsquare.com/article/rs-10358033/v1):
  tek merkezli retrospektif **ön baskı** (sayfada incelemede), 562 hasta,
  608 diz ve 1,5 T. 3D nnU-Net menisküs segmentasyonu ve 2D ResNet-18 ile
  sağlıklı/dejeneratif/grade-III sınıflaması kullanılmıştır. İki kıdemsiz
  okuyucunun 100 seçilmiş olgudaki yardımlı okuma sonuçları bildirilir;
  üç sınıf doğruluğu %68,01, yaralı menisküste Dice 0,32–0,40'tır. Tüm
  örneklerde artroskopik referans yoktur; dış, çok merkezli ve prospektif
  doğrulama gereklidir. Sonuçlar bu uygulamanın performansı değildir.
- Li ön baskısının metni CC BY 4.0 olarak sunulur; veri makaleye göre makul
  taleple yazarlardan istenebilir. İncelenen kaynaklarda kod ve ağırlıkların
  yayımlandığı ya da lisansı doğrulanmadı; bu, hiçbir yerde bulunmadıklarını
  kanıtlamaz. Yayın lisansı veri veya ağırlık kullanım izni anlamına gelmez.
- [Goyal ve ark. 2025 ön baskısı](https://www.medrxiv.org/content/10.1101/2025.02.21.25322094v1.full):
  farklı bir çalışmadır; qDESS tabanlı diz dokusu segmentasyonu ve osteoartrit
  görüntüleme biyobelirteçlerini inceler. İlk sürümde 2D U-Net açıklanır,
  Li'nin üç sınıflı dereceleme deneyi değildir. Yayınlanmış makale
  [OpenMSK 2026](https://doi.org/10.1016/j.ocarto.2026.100886) adını taşır;
  [proje deposu](https://github.com/gattia/OpenMSK) ayrı bileşenler içerir.
  Yayının mevcut worker'daki `aagatti/nnunet_knee` checkpoint'iyle birebir
  aynı model/validasyon olduğunu varsaymayın; kaynak, eğitim, sürüm ve
  ağırlık eşleşmesi bağımsız doğrulama gerektirir.

**Sonraki adımlar:** Li model ve veri izinleri, seri seçimi, hasta geometrisi,
patolojiye göre segmentasyon başarısızlığı, eğitim/test bağımsızlığı,
alt gruplar ve kurum onaylı dış doğrulama planı. Bu dereceleme ürüne
uygulanmadı; yazarlarla kullanıcı adına iletişim kurulmadı.

## 8. VinDr-Mammo — araştırma verisi ve hedef tanımı

**Durum:** Yalnız [PhysioNet v1.0.0 veri kartı](https://physionet.org/content/vindr-mammo/1.0.0/)
ve [bu sürümün lisansı](https://physionet.org/content/vindr-mammo/view-license/1.0.0/)
incelendi. Kayıt/DUA kabulü, veri indirme, model eğitimi veya klinik
geçerleme yapılmadı; otomatik yoğunluk ya da BI-RADS modeli uygulanmadı.

- **Veri ve etiketler:** Vietnam'daki iki hastaneden 5.000 dört görüntülü
  FFDM muayenesi, 20.000 DICOM görüntüsü; varsayılan ayrım 4.000 eğitim ve
  1.000 test muayenesi. İki okuyucu bağımsız değerlendirmiş, uyuşmazlıklar
  üçüncü radyologla çözülmüştür. Meme düzeyinde **yoğunluk A–D**, ayrı olarak
  meme BI-RADS değerlendirmesi **1–5** bulunur; bunlar aynı sınıflama değildir.
  Lezyon kutuları BI-RADS 3–5 bulguları içindir; BI-RADS 2 bulgularının
  kutulanmamış olması görüntünün tüm yönleriyle normal olduğu anlamına gelmez.
- **İzin ve sorumluluk:** Veri kartı dosyalar için proje DUA'sını ister;
  Restricted Health Data License 1.5.0 verinin yalnız yasal bilimsel araştırma
  için kullanımını, erişimin paylaşılmamasını ve yayınlarla ilişkili kodun
  araştırma topluluğuna açık bir depoya katkısını şart koşar. Güncel koşullar,
  kurumsal veri yönetimi, etik karar ve hedef kullanım yetkili kişilerce
  doğrulanmalı; belge/yayın lisansı ile veri veya model ağırlığı izni
  karıştırılmamalıdır. Başkası adına hesap açılmaz veya DUA kabul edilmez.
- **Ayrım ve hata riski:** Etiketler görüntü satırlarında meme düzeyindedir;
  sağ/sol, CC/MLO ve muayene eşleşmesi açık doğrulanmalı; hasta düzeyinde
  olası tekrarlar ve sızıntı incelenmelidir. Kaynak FFDM'dir; DBT performansı
  veya cihazlar arası genelleme kanıtı değildir. Referans okuyucu etiketleri
  tüm olgularda patoloji doğrulaması anlamına gelmez.
- **Ön koşullar:** amacın yoğunluk mu yoksa BI-RADS değerlendirmesi mi olduğu,
  referans/etiket sürümü ve metrikler önceden belirlenmeli. Veri/hesap erişimi,
  görüntü yorumlama ve DICOM fotometrisi, hasta/kurum ayrımı, çoklu görüntü
  eşlemesi, üretici/yoğunluk alt grupları, bağımsız kohort ve kalibrasyon;
  klinik amaç için ayrıca ilgili düzenleyici ve uzman kararı gerekir.

## 9. Otomatik ASPECTS — araştırma ve manuel skor güvenliği

**Durum:** Otomatik model, veri indirme veya klinik doğrulama yoktur. Mevcut
panel hekimin elle işaretlemesidir. Bu çalışmada onay başlangıçta kapalıdır;
bölge değişikliğinde yeniden onay gerekir. Onaysız skor ve rapora ekleme
engellenir; API açık bölge listeleri ister ve geçersiz girdiyi reddeder.
Bunlar sentetik testlerle sınanmış yazılım davranışlarıdır; etkileşimli
klinik iş akışı, hasta bağlamı veya tıbbi doğruluk validasyonu değildir.
API sözleşmesindeki `assessed` alanı artık zorunludur; istemciler açık liste
sunmalıdır.

- [ASPECTS-281 atlas çalışması](https://pmc.ncbi.nlm.nih.gov/articles/PMC11480093/):
  281 sağlıklı kişinin NCCT görüntülerinden atlas üretilmiştir. Bu atlas
  iskemik değişiklik belirleyicisi veya hazır otomatik skor modeli değildir.
  M4–M6, M1–M3'ün üst düzey karşılıklarıdır. Veri, atlas, kod ve ağırlık
  hakları makale lisansından ayrı incelenmelidir.
- [MR CLEAN araştırması](https://pmc.ncbi.nlm.nih.gov/articles/PMC7966210/)
  ve [kesit kalınlığı karşılaştırması](https://pmc.ncbi.nlm.nih.gov/articles/PMC10116051/)
  otomatik çıktının okuyucu ve görüntüleme koşullarına bağlı sınırlamalarını
  gösterir; yerel sonuç veya tek bir ürün için genellenemez.
- **Ön koşullar:** NCCT protokolü ve amaçlanan popülasyon, taraf/lateralite,
  bölgesel uzman referansı ve uyuşmazlık çözümü, hasta düzeyi ayrım ve etik/veri
  izni, cihaz ve kesit kalınlığı alt grupları, önceden belirlenmiş bölge/skor
  metrikleri, bağımsız dış doğrulama ve düzenleyici değerlendirme. Ticari
  sistemin lisansı ve yetkili kullanım alanı ayrıca doğrulanmalıdır.

## 10. Lung-RADS — yapılandırılmış skor panelinde güvenlik durdurması

Yapılandırılmış skor panelinin eski hesabı, ölçüm yokken malign kalsifikasyonu
benign sayabiliyor; yalnız solid komponentten kısmi solid kategori çıkarıyor,
tarama bağlamını veya yeni/büyüyen nodülü almıyor ve büyük solid nodüller için
ayrımı eksik bırakıyordu. Bu nedenle **yalnız bu panelde** sınıflama, rapora
eklenti ve görev üretimi kapatıldı; aynı hesap fonksiyonu da sınıflanmamış
sonuç döndürür. Mevcut raporlar veya daha önce oluşmuş görevler değiştirilmez.

Ek güvenlik değişikliğinde `lungrads.ts` nodül izleyicisinin otomatik kategorisi,
`deepScan.ts` ve `ai/engine.ts` yeni adaylarının kategori üretimi, `analyze.ts`
otomatik Lung-RADS takip önerisi ve eski kategori metriklerinin ayrı gösterimi
kapatılmıştır. **Bu, tüm nodül iş akışlarının klinik doğrulanması değildir.**
Önceden saklanmış raporlar, serbest bulgu metinleri veya oluşturulmuş görevler
değiştirilmez; eski Lung-RADS metni içermeye devam edebilir ve yetkili uzman
incelemesi gerekir. Ayrı Fleischner özetinde eksik bileşenin sıfır, belirsiz riskin düşük
sayılması ve uygunluk bağlamının eksik olması nedeniyle otomatik öneri de
güvenlik incelemesi boyunca kapatılmıştır. Bu, takip gerekmediği veya kılavuz
uygulamasının doğrulandığı anlamına gelmez; geçmiş sonuçlar değiştirilmez.

Nodül izleyicisindeki ölçüm özeti de klinik stabilite kararı değildir: önceki
12 ayda farklı tarihli geçerli bir ölçüm yoksa «karşılaştırma yetersiz» gösterilir.
Eşikli çap değişimi ve küre varsayımlı ikilenme süresi yalnız sayısal özetlerdir;
kılavuz kategorisi, hasta düzeyi karar veya klinik doğrulama yerine geçmez.

[ACR v2022 açıklaması](https://www.jacr.org/article/S1546-1440(23)00761-5/fulltext)
tarama koşulu, morfoloji ve geçmişin önemini ve sürüm değişikliklerini açıklar.
Yeniden etkinleştirme için yetkili uzmanların seçtiği güncel rehber/sürüm ve
kullanım bağlamı, her yolun kapsamlı testleri, bağımsız klinik doğrulama,
kurum politikası ve düzenleyici karar gerekir. Bu çalışma kılavuz uygulaması
veya klinik doğrulama değildir.

## İlave güvenlik bulgusu — TI-RADS

Yapılandırılmış panelde önceki TI-RADS kodunda boyundan enine oranı yüksek
şekil için ACR kaynağıyla uyuşmayan puan ve takip/FNA boyut eşiklerinin ters
aktarıldığı öneriler tespit edildi. Kullanıcı boyutu girmeden takip/biyopsi
görevi de oluşabiliyordu. Bu nedenle panel ve saf `tiRads` fonksiyonunda
kategori, takip/biyopsi önerisi ve rapora aktarım güvenlik incelemesi için
kapatıldı. [ACR 2017 beyaz kitap](https://www.jacr.org/article/S1546-1440(17)30186-2/pdf)
hem kategori hem boyuta dayalı öneriyi tanımlar. Bu geçici kapatma kılavuzun
yeniden uygulanması veya klinik doğrulama değildir. Önceden kaydedilmiş
raporlar ve görevler değişmez; yetkili uzman incelemesi gerekir.

## 11. SEG/RTSTRUCT STOW — geometri için arayüz güvenlik durdurması

**Bulgular:** Üretici `dicomSeg.ts` ilk konum + sabit z artışı ve eksenlere
paralel geometri varsayar; genel editör ve dışa aktar menüsü eksik aralık/konum
bilgisinde 1 mm ve sıfır orijine düşebiliyordu. Bu, eğik veya ters sıralı
serilerde doğru hasta koordinatı/kaynak görüntü eşlemesi kanıtı değildir.

Bu yüzden genel segmentasyon editörü ve dışa aktar menüsünden SEG/RTSTRUCT
indirme ve PACS gönderimi devre dışı bırakılmıştır; diz paneli zaten kapalıydı.
Maske düzenleme/saklama korunur. **Kapsam sınırı:** doğrudan STOW API, başka
istemciler ve daha önce biriken yeniden deneme kuyruğu bu arayüz değişikliğiyle
kapatılmaz. API'nin SOP sınıfı ve çalışma UID denetimi fiziksel hizalamayı,
kaynak hasta kimliğini veya PACS görüntülemeyi doğrulamaz. Eski nesne/kuyruklar
için kurumdaki yetkili kişiler değerlendirme yapmalıdır.

Mock PACS ve sentetik statik render testleri gerçek PACS veya klinik doğrulama
değildir. Yeniden açılmadan önce IOP/IPP ve kesit sırası, piksel aralığı,
Frame of Reference, kaynak SOP/seri/çalışma ve maske boyutları uçtan uca
kanıtlanmalı; farklı geometri/kesit testleri, geri okuma ve bağımsız kurumsal
PACS/viewer kabulü yapılmalıdır. DICOM standardı: [PS3.3 C.7.6.2](https://dicom.nema.org/medical/dicom/current/output/chtml/part03/sect_C.7.6.2.html).

## Diğer adaylar — sıradaki ön inceleme kuyruğu

Aşağıdakiler **tamamlandı** anlamına gelmez. Önkoşullar açık kaynak erişimiyle
kısmen incelense dahi kurum/yetkili kişi tarafından karara bağlanmalıdır.
Ürün, lisans ve araştırma sonuçlarına ilişkin tüm kartlar ayrı doğrulanmalıdır.

| Sıra / aday | Öncelikli kod dışı karar / kanıt |
|---|---|
| 4 `mrnet-tear` | Veri anlaşması, mevcut kod/ağırlığın ayrı lisansı ve eğitim kaynakları; harici doğrulama tasarımı. |
| 5 `rsna-knee-2026` | Yarışma/veri/model lisansları ve veri erişimini birincil kaynaktan doğrula; kapalı erişim varsayımıyla kayıt açma. |
| 6 `keros-due-diligence` | Üreticiden yetkili kurum talebiyle güncel ruhsat kapsamı, kanıt, entegrasyon, fiyat ve KVKK/sözleşme koşulları iste; iddiaları doğrulamadan üstünlük çıkarma. |
| 7 `goyal-cascade-grade` | Makale, varsa kod/ağırlık sürümü ve izinleri incele; yazarla temas kurum kararıdır. |
| 8 `vindr-mammo` | PhysioNet kayıt/DUA ve hedef kullanım uygunluğunu incele; FFDM–DBT farkı ve kurum verisiyle doğrulama. |
| 9 `aspects-auto` | Kullanım amacı, kaynak veri/etiket hakkı ve düzenleyici yol; mevcut elle skorlama otomatik doğrulama değildir. |
| 10 `lung-rads-layer` | Uygulanacak rehber sürümü, lisans/kullanım şartları, kurum politikası ve klinik değerlendirme. |
| 11 `seg-stow-return` | [Sunucu/kuyruk sınırı ve değerlendirme planı](SEG_STOW_GUVENLIK_INCELEMESI.md); kurum PACS geri okuması bekliyor, Orthanc ticari PACS garantisi değildir. |
| 12 `validation-evidence-dossier` | [Boş kanıt kaydı şablonu](DOGRULAMA_KANIT_KAYDI_SABLONU.md) hazır; kurum sorumluları, izin ve gerçek kanıtlar bekliyor. Yazılım veya onay değil. |
| 13 `translation-review-governance` | [Önerilen inceleme süreci](CEVIRI_INCELEME_YONETISIMI.md) hazır; kurum yetkilileri, onay/sürüm ve gerçek uzman değerlendirmesi bekliyor. |
| 14 `ct-colon-polyp` | [Kaynak incelemesi](SON_UC_ADAY_KAYNAK_NOTLARI.md): TCIA etiketlerinin konum sınırları; referans ve kurum validasyonu bekliyor. |
| 15 `dx-hip-fracture` | [Kaynak incelemesi](SON_UC_ADAY_KAYNAK_NOTLARI.md): sınırlı kalça alt kümesi, hasta bağımsızlığı ve dış doğrulama bekliyor. |
| 16 `cxr-rsna-pneumonia` | [Kaynak incelemesi](SON_UC_ADAY_KAYNAK_NOTLARI.md): ağırlık hakları ayrı doğrulanmalı; bağımsız kalibrasyon/kurum validasyonu bekliyor. |

## Kaynak kontrolü — bu tur

- [Stanford AIMI SKM-TEA](https://aimi.stanford.edu/datasets/skm-tea-knee-mri)
  ve [resmî veri formatı belgeleri](https://github.com/StanfordMIMI/skm-tea/blob/main/DATASET.md):
  veri boyutu, bölünme ve altı maske; erişim anlaşması henüz kabul edilmedi.
- [PhysioNet VinDr-Mammo v1.0.0](https://physionet.org/content/vindr-mammo/1.0.0/)
  ve [bu sürümün lisansı](https://physionet.org/content/vindr-mammo/view-license/1.0.0/):
  5.000 muayene / 20.000 görüntü ve Restricted Health Data License 1.5.0.
  Önceki karttaki “5.000 mamogram / CC BY-NC” açıklaması bu sürümün güncel
  erişim kaydıyla uyumlu değildi; lisans koşulları değişebilir.
- [OAI-ZIB araştırma verisi kaydı](https://opus4.kobv.de/opus4-zib/frontdoor/index/index/docId/6995):
  507 referans ile 88 ilave iMorphics referansı aynı veri kümesi değildir;
  görüntü ve her maske kaynağı için ayrı koşullar incelenmelidir.

## İlk iş: geri yükleme hazırlığının inceleme kaydı — 2026-12-10

**Yapılan:** `backupDrill.ts`, tatbikat uç noktası, yönetim paneli ve
`docs/YEDEK_VE_DR.md` kaynakları incelendi. Sahte, boş manifest ile saf fonksiyon
çalıştırıldığında `ok=true`, `checked=0`, bellek provası `ran=true`, `ok=true`,
`written=0`, `failed=0` döndü; sonuçta ayrıca boş manifest notu vardı. Bu,
gerçek bir yedekten kurtarma veya gerçek dosya/DB/anahtar denemesi değildir.

**Diğer bulgular (kaynak incelemesi):**
- `/api/admin/backup/drill` yeni manifesti mevcut depoda bulunan kayıtlardan
  üretirdi; o incelemede `get` null dönen kayıtlar atlanıyordu. Düzeltme artık
  eksikleri raporlar. Eski yedek manifesti alınmaz ve DB'deki referansların
  bağımsız yedekte bulunduğu doğrulanmaz.
- Ekrandaki prova, baytları bir bellek `Map`'ine yazıp geri okur; bağımsız
  hedef depoya veya PostgreSQL'e geri yükleme yapmaz. Son tatbikat zamanı
  `readiness` için kullanılır; gerçek yedeğin zamanı olarak yorumlanmamalıdır.
- Kılavuz §4.1 `POST {restore}` işlemini yanlışlıkla S3'ten kopyalama gibi
  anlatıyordu. Kod yalnız plan döndürür; belge ve panel açıklaması düzeltildi.
- Bu inceleme sırasında boş manifestte başarılı görünme ve eksiklerin atlanması
  açıktı. Sonraki düzeltmede bu durumlar ve erişim/listeleme hataları başarısız
  sayılır; eski sonuçlar güvenilir kabul edilmez. Bunlar gerçek bağımsız yedeği,
  veritabanı kurtarmasını veya kurum tatbikatını doğrulamaz.

**Kurumda bekleyen:** gerçek bağımsız yedek, izole hedef, yetkili sorumlular,
anahtar yönetimi ve onaylı RTO/RPO hedefleri sağlandıktan sonra yukarıdaki §1
uygulanabilir. Hiçbiri sağlanmış veya tatbikat yapılmış kabul edilmemiştir.
