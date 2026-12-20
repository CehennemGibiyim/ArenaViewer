# SEG/RTSTRUCT STOW: açık güvenlik sınırı ve değerlendirme planı

Genel segmentasyon editörü, dışa aktarma menüsü ve diz panelindeki
SEG/RTSTRUCT indirme/gönderme kontrolleri güvenlik nedeniyle kapalıdır. Bu
**sunucu genelinde bir engel değildir**: yetkili başka istemciler doğrudan
`/api/pacs/stow` uç noktasını çağırabilir; eski SEG/RTSTRUCT kuyruk nesneleri
yeniden denenebilir. Önceden PACS'e yazılmış nesneler geri alınmış değildir.
Kurum PACS doğrulaması, kaynak referansı veya hasta geometrisi doğrulanmış
sayılmaz.

## İncelenen yollar

- STOW yolu SEG/RTSTRUCT yanında SR, KO, PR, anonim seri ve ölçüm SR gibi ayrı
  iş akışlarını da kullanır. Mevcut doğrulamalar DICOM kimliği ve bazı biçim
  koşullarını denetler; doğru hasta uzayı, piksel hizası ve klinik kullanım için
  yeterli oldukları gösterilmemiştir.
- `stowQueueRepo.attemptQueuedSend` kaydedilen tür üzerinden doğrulayıcı seçer;
  SEG/RTSTRUCT satırlarını da yeniden gönderebilir. Kuyruk listeleme, tekrar
  deneme ve silme mevcut yetki/denetim davranışlarına bağlıdır.
- Nesne türü tek başına uygulamanın kendi çıktısını, başka sistemin güvenilir
  çıktısından ayırt etmez. Yalnız türü yasaklayan geniş bir değişiklik geçerli
  başka istemcileri ve bekleyen işleri durdurabilir; bunun etkisi kurumla
  değerlendirilmeden burada uygulanmadı.

## Değişiklik öncesi karar ve kanıt

1. Etkilenen istemcileri, iş akışlarını ve kuyruk hacmini yetkili yöneticiler
   envanterler; kişisel veri veya DICOM payload'ı bu depoya konmaz.
2. Kaynak/üretim zincirini güvenilir biçimde ayırt etmek ve izin politikası
   belirlemek için tehdit modeli ve kurum kararı gerekir. İstemci beyanına
   güvenmek veya yalnız UI'ı kapatmak yeterli sınır değildir.
3. Bir sunucu kontrolü tasarlanırsa doğrudan istek, kuyruk kayıt ve tekrar
   deneme yolları ile yarış/başlatılmış gönderim davranışı birlikte incelenir.
   Sadece hata döndürmek kuyruk öğelerini yanlışlıkla silmemeli, tüketmemeli
   veya diğer nesne türlerini engellememelidir.
4. Test planı, uygun ve uygunsuz SEG/RTSTRUCT, eski kuyruk, eşzamanlı yeniden
   deneme, yetkilendirme ve denetim kaydı ile KO/PR/SR/sr1500 ve anonim seri
   regresyonlarını kapsamalıdır. Sentetik testler hasta geometri veya PACS
   birlikte çalışabilirliği kanıtı değildir.
5. Serbest bırakma ancak gerçek ve yetkili veriyle kaynak DICOM kimliği, fiziksel
   geometri ve maske yerleşimi incelemesi, kurum PACS geri okuması, klinik/risk
   değerlendirmesi ve açık sorumlu kararından sonra ayrıca değerlendirilebilir.

Bu plan bir geçici operasyon prosedürü veya güvenlik garantisi değildir;
kurum mevcut risk ve PACS erişimini kendi yetkili değişiklik süreciyle yönetir.
