# Doğrulama kanıt kaydı — kurum çalışma şablonu

Bu şablon kanıt, klinik doğrulama, düzenleyici karar veya onay **değildir**.
Her model ve kullanım bağlamı için ayrı bir kayıt yetkili ekipçe doldurulmalı;
boş veya doğrulanmamış alanlar «bekliyor» kalmalıdır. Hasta verisi, kimlik,
kimliklendirilebilir görüntü, sır veya erişim bağlantısı bu depoya konulmamalıdır.
Kanıtlar kurumun yetkili erişim kontrollü deposunda tutulur; burada yalnız kurumca
uygun görülmüş, kişi verisi içermeyen referans kullanılır.

## 1. Kapsam ve sorumluluk

- Kayıt kimliği ve sürümü: **bekliyor**
- Amaçlanan kullanım, kullanıcı, popülasyon, modalite, ortam ve kapsam dışı durumlar: **bekliyor**
- Sorumlu üretici/kurum, teknik sorumlu, klinik sorumlu ve bağımsız inceleyen: **atanmadı**
- Karar yetkisi, onay tarihi ve geçerlilik koşulları: **bekliyor**
- İlişkili risk kaydı, gereksinimler ve değişiklik kaydı: **bekliyor**

## 2. Kaynak ve izin

- Veri kümesi ve sürümü, veri sahibi ve kullanıma/aktarıma ilişkin yetki: **doğrulanmadı**
- Etik ve yerel mevzuat değerlendirmesi, varsa kurul kararı: **bekliyor**
- Eğitim/validasyon/test ayrımı, hasta ve kurum düzeyinde örtüşme incelemesi: **bekliyor**
- Kod lisansı, ağırlık lisansı, izin verilen kullanım ve türev hakları: **doğrulanmadı**
- Model kaynağı, revizyonu, ağırlık kimliği, bağımsız elde edilen referans özeti ve kontrolü: **bekliyor**
- Çalışma zamanı, bağımlılıklar, donanım ve tekrarlanabilirlik kaydı: **bekliyor**

Bir özetin hesaplanması tek başına kaynağın güvenilirliğini veya hakları doğrulamaz.

## 3. Önceden belirlenmiş protokol

- Referans standardı, değerlendirici niteliği ve görüş ayrılığı çözümü: **bekliyor**
- Veri seçimi, dışlama, örneklem ve alt grup gerekçesi: **bekliyor**
- Sonlanımlar, eşikler, güven aralıkları, başarısızlık ve eksik veri politikası: **bekliyor**
- Körleme, bağımsızlık, kayıtlı protokol sürümü ve değişiklik gerekçesi: **bekliyor**
- DICOM geometri, kaynak eşlemesi, ön/son işlem ve uçtan uca iş akışı: **bekliyor**
- Kurum PACS kabul ve geri okuma planı (uygulanıyorsa): **bekliyor**

## 4. Kanıt envanteri ve karar

| Kalem | Sürüm / bağlam | Kanıt referansı | Gözlenen sonuç | Sorumlu inceleme | Durum |
|---|---|---|---|---|---|
| Yazılım testleri | bekliyor | yok | çalıştırma kaydı incelenmedi | bekliyor | açık |
| Fiziksel geometri / kaynak uyumu | bekliyor | yok | ölçülmedi | bekliyor | açık |
| Bağımsız model değerlendirmesi | bekliyor | yok | ölçülmedi | bekliyor | açık |
| Kurum kabul testi | bekliyor | yok | yapılmadı | bekliyor | açık |
| Klinik ve düzenleyici değerlendirme | bekliyor | yok | yapılmadı | bekliyor | açık |

Test dosyası veya komutunun bulunması, testin bu sürüm ve ortamda başarıyla
çalıştırıldığını göstermez. Sentetik test, klinik doğruluk veya PACS uyumluluğu
kanıtı yerine geçmez. Kanıtları gözden geçiren yetkililer, sınırlamalar ve kalan
risklerle birlikte kullanıma ilişkin kararı kurum sürecinde verir; bu şablon hiçbir
işlevi etkinleştirme yetkisi vermez.

## 5. İzleme ve değişiklik

Dağıtım sonrası performans/olay izlemesi, veri kayması, model veya bağımlılık
sürümü değişikliği, yeniden doğrulama tetikleyicileri, geri alma ve kayıt saklama
süresi: **belirlenmedi**. Önceki kanıtlar yeni sürüme kendiliğinden aktarılmaz.
