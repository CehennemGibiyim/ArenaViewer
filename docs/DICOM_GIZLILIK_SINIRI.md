# DICOM yeniden yazma: gizlilik ve geçiş sınırları

Bu özellik bir anonimlik veya DICOM PS3.15 uygunluk garantisi değildir.
Üretici bazı kimlik etiketlerini çıkararak ve yeni UID'ler üreterek dosyayı
yeniden yazar; kaynak piksel değerleri gömülü yazı açısından taranmaz veya
temizlenmez. İsteğe bağlı açıklama, bölge ve protokol serbest metni de kimlik
barındırabilir; kalıp uyarıları tüm isimleri veya kimlikleri yakalayamaz.
PNG/video ve paylaşılan görüntüler de piksele gömülü kimlik taşıyabilir.

Bu sürüm doğrulanmamış `PatientIdentityRemoved=YES` ve
`BurnedInAnnotation=NO` beyanlarını ve buna eşlik eden de-identification yöntemi
beyanını yeni DICOM çıktısına yazmaz. `verifyDeidTags` yalnız bazı etiketleri
inceler; piksel ve serbest metin incelenmediği için `ok` her zaman `false` ve
bulguda inceleme eksikliği vardır. Daha önceki dosyalar değişmez. Bu davranış
uygulama veya entegrasyonların önceki işaret ve `ok` beklentisini değiştirir;
kurum, kendi DICOM alıcılarıyla uyumluluğu ayrıca doğrulamalıdır.

Kullanıcı arayüzündeki uyarı anonimlik kontrolü veya güvenlik sınırı değildir.
`/api/pacs/stow` anonim dalı, yetkili istemcinin verdiği baytlarda örnek/boyut
sınırı ve DICM imzasını kontrol eder; içeriğin anonim olduğunu, SOP sınıfını,
pikseli veya metni doğrulamaz. Başka istemciler bu uyarıları görmeyebilir.
SEG/RTSTRUCT arayüz kilidi bu yolu veya eski kuyruk nesnelerini kapatmaz.

Paylaşmadan veya göndermeden önce kurumun yetkili veri sorumluları tüm görüntü,
serbest metin, ekler ve ilgili yeniden kimliklendirme risklerini kendi
prosedürleriyle incelemeli; ihtiyaç halinde uygun araçla temizleyip bağımsız
olarak doğrulamalıdır. Bu değişiklik böyle bir incelemenin yapıldığı anlamına
gelmez. Üretim PACS ve gerçek hasta verisiyle doğrulama yapılmadı.
