# Veri sahibi başvurusu: uygulama adımları, kalan kimlik doğrulaması ve yedek imhası

Bu belge, KVKK m.7 (silme) ve m.11 (bilgi talebi) kapsamında gelen bir başvurunun
**uçtan uca** nasıl yürütüleceğini tanımlar. Yazılımın ne yaptığı, neyi
**yapmadığı** ve hangi adımın kurum sorumluluğunda olduğu ayrı ayrı yazılır.

> **Kısa özet:** Yazılım, çalışma ve ölçüm **kimlik kolonlarını** anonimleştirir,
> serbest metni **tarar** ve onay sonrası **yeniden tarayıp** kalan eşleşmeleri
> raporlar. Serbest metni otomatik **silmez/değiştirmez**; DICOM piksellerini ve
> yedekleri **temizlemez**. Bu üç adım kurum prosedürüne aittir ve belgelenmelidir.

## 1. Başvurunun alınması ve kaydı

1. Başvuru sahibinin kimliği ve **hasta numarası** doğrulanır (erişim numarası
   varsa eşleşme daraltılır).
2. Yönetim → Güvenlik → *Veri sahibi başvuruları* ekranından başvuru açılır:
   hasta no, (varsa) erişim no ve **en az 10 karakterlik gerekçe**.
3. Açılış zincirli denetime `privacy.erasure_request` olarak yazılır. Aynı hasta
   için açık başvuru varsa yenisi açılmaz, mevcut kayıt döndürülür.
4. Başvuru sahibine yasal süre (KVKK m.13: **en çok 30 gün**) içinde yanıt
   verileceği bildirilir.

Başvuru tablosu hasta **adı** tutmaz: yalnız hasta no, erişim no, gerekçe, durum ve
karar bilgisi (veri minimizasyonu).

## 2. Karar öncesi tarama (isteğe bağlı, önerilir)

Karar öncesi «🔎 Kimlik tara» düğmesi (`POST /api/privacy/erasure/scan`) şu
kaynakları **okur**, hiçbirini değiştirmez:

| Kaynak | Alan |
|---|---|
| Rapor metni | bulgular, izlenim, öneri, teknik |
| Klinik bilgi | `clinical_info` (şifreli — yalnız bellekte çözülür) |
| İmza meta verisi | `reports.signature_meta` |
| Rapor ekleri | `report_addenda.text` |
| Sürüm geçmişi | `report_versions.snapshot` |
| İkinci okuma notu | `peer_reviews.note` |

Sonuç **maskelidir** (`A*** B***`, `***NN`, `AC***`); bağlamdaki diğer kimlik
geçişleri de kapatılır. Tarama sınırlıdır (en çok 500 çalışma, 500 rapor, 2000 ek
satır); sınıra takılırsa sonuç `tarama-sinirli` olarak işaretlenir ve kalan
kayıtlar için elle inceleme istenir. Kimlik alanları taramaya yetmiyorsa sonuç
`tarama-yapilamadi` + `yuksek` risk olur — **"temiz" denmez**.

## 3. Karar (yalnız yönetici)

Onayda (`PATCH /api/privacy/erasure/{id}`) yazılım şunları yapar:

1. Eşleşen çalışmalarda `patient_name → ANONIM`, `patient_id → TR-000000`,
   `patient_age → -`; ölçüm geçmişinde ad silinir, hasta no anonimleşir.
   **Satırlar silinmez** (tıbbi saklama yükümlülüğü + denetim izi).
2. Ölçüm, lezyon, doz ve HBYS sonuç kayıtları da **tek işlemde (transaction)** anonimleştirilir:
   hasta numarası `TR-000000-<başvuru>` yapılır; takma ad ve emekli numara satırları silinir.
   Eşleşme yalnız **kararı veren yöneticinin etkin kurumuyla** yapılır; `accession` verildiyse
   kapsam o çalışmayla sınırlanır (yalnız o çalışmanın doz ve HBYS satırları değişir).
   Yer tutucu numaralar (`-`, `TR-000000`, `ANONIM`, `ANONYMOUS`) reddedilir ve ikinci bir karar verilemez.
   Ayrıntı ve sınırlar: `docs/SSS.md` §31.
3. Onay **sonrası** tarama yeniden koşar — bu kez **anonimleştirme öncesi**
   kimliklerle ve onay öncesi çalışma kimlikleriyle; aksi hâlde anonimleşmiş
   alanlar hiçbir şeyle eşleşmez ve sonuç yanıltıcı olur.
4. Sonuç başvuru kaydına işlenir (`residual_hits`, `residual_risk`, `verified_at`)
   ve `privacy.erasure_verify` denetim olayına **yalnız sayı/risk** yazılır.

Panelde «Kalan kimlik» sütunu üç durumu ayırır:

| Etiket | Anlamı | Yapılacak |
|---|---|---|
| `eşleşme yok` | Taranan kaynaklarda eşleşme kalmadı | Garanti değil: piksel/yedek adımına geç |
| `N eşleşme (risk)` | Serbest metinde kimlik kaldı | Elle redaksiyon veya ek not; kararı belgele |
| `doğrulanamadı` | Kimlik iğnesi yok/tarama hata verdi | Elle inceleme; "temiz" sayılmaz |

`doğrulanmadı` yalnız onay öncesi/reddedilen başvurularda görülür.

## 4. Serbest metin redaksiyonu (kurum, elle)

- Redaksiyon **hekim onayıyla** yapılır: tıbbi içerik bozulmamalı, kimlik
  çıkarılmalı (ör. ad yerine «hasta», numara yerine «—»).
- Değişiklik raporda **sürüm** oluşturur (`report_versions`) ve denetim izi
  kalır; ek açıklama gerekiyorsa rapor **ek metni** (`report_addenda`) kullanılır.
- Otomatik toplu silme **yapılmaz**: yanlış eşleşme başka hastanın tıbbi
  kaydını bozar ve geri alınamaz.

## 5. DICOM pikselleri (burned-in yazı)

- Pikseller bu yazılım tarafından **temizlenmez**; görüntü üzerine gömülü
  ad/tarih/protokol yazısı ayrı bir de-identification adımı gerektirir.
- Dışa aktarma diyaloğu iki otomatik **üçleme** uyarısı verir: (1) Köşe
  taraması — ilk/orta/son kesitte köşe bloklarındaki tekdüze zeminde yazıya
  benzeyen azınlık işaretleri işaretler; bu bir tespit değildir ve şüphe
  yoksa bile elle inceleme gerekir. (2) Kimlik değeri taraması — serbest
  metin alanlarında hastanın bilinen ad/kimlik/erişim (accession) değerinin geçip
  geçmediğini bildirir (değerin kendisini yazmaz). İki uyarı da engellemez;
  karar yetkili inceleyendedir.
- Adım: ilgili serileri DICOM editöründe (veya PS3.15 Basic Profile uygulayan
  bir araçla) yeni UID'lerle yeniden üretmek, orijinali saklama politikasına göre
  arşivde tutmak, yeni seriyi PACS'e göndermek.
- Uygulama seriyi yeniden yazarken bazı kimlik etiketlerini çıkarır ve UID'leri
  yeniden üretir. Pikselleri ve serbest metni doğrulamadığından artık
  `PatientIdentityRemoved=YES` veya `BurnedInAnnotation=NO` beyanı yazmaz.
  Bu, anonimlik veya PS3.15 uygunluğu kanıtı değildir; yetkili inceleme gerekir.
  Önceki dosyalardaki beyanlar geriye dönük değişmez ve ayrıca incelenmelidir.
- Yapılan işlem başvuru dosyasına (tarih, seri UID, uygulayan, yöntem) yazılır.

## 6. Yedek imhası (kurum, prosedür)

Yedekler uygulama tarafından **silinemez**; amaç, başvurunun yedeklerden geri
gelmemesidir. Önerilen prosedür:

1. **Envanter:** başvuru tarihindeki yedekler listelenir (yerel disk, NAS,
   nesne depolama, off-site kopya) ve her biri için saklama penceresi yazılır.
2. **Doğal sönümleme:** değiştirilemez (immutable/WORM) yedeklerde, saklama
   süresi dolan kopyalar imha edilir. Saklama süresi dolmadan yedek **açılmaz,
   geri yüklenmez**; geri yükleme zorunluysa (felaket kurtarma) anonimleştirme
   adımları geri yükleme sonrası **tekrar** uygulanır.
3. **Doğrulama:** imha edilen kopya sayısı, yöntem (kriptografik silme, fiziksel
   imha), tarih ve uygulayan kişi kayda geçirilir.
4. **Kanıt:** imha tutanağı başvuru dosyasına eklenir; denetim için saklanır.
5. **Bildirim:** başvuru sahibine yapılan işlemler (anonimleştirme, piksel,
   yedek) ve tarihleri yazılı olarak bildirilir.

Yedek politikasının genel çerçevesi için bkz. `docs/YEDEK_VE_DR.md`.

## 7. Kapanış kontrol listesi

- [ ] Başvuru kaydı ve gerekçe var, süre içinde yanıtlandı
- [ ] Çalışma/ölçüm kimlik kolonları anonimleşti (`affected` sayısı kayıtta)
- [ ] Onay sonrası doğrulama koştu; `residual_*` alanları dolu
- [ ] Kalan eşleşme varsa elle redaksiyon yapıldı ve belgelendi
- [ ] Piksel (burned-in) adımı değerlendirildi
- [ ] Yedek imha/envanter adımı tamamlandı, tutanak eklendi
- [ ] Denetim zinciri (`privacy.erasure_request` → `_approved` → `_verify`) tam

## 8. Yazılımın bilinçli sınırları

- Otomatik redaksiyon yok; metinler yalnız **okunur** ve maskeli raporlanır.
- Kısaltma, takma ad, yanlış yazım, baş harf ve görüntü içi yazı **yakalanmaz**.
- "Eşleşme yok" sonucu **temiz garanti** değildir; insan incelemesi zorunludur.
- Başvuru/karar satırları ve rapor satırları **silinmez**; anonimleştirme ve
  denetim izi esas alınır.
