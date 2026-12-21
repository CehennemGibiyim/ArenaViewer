# Diz MR segmentasyon modeli — kaynak ve lisans bildirimi

Bu depo, diz MR segmentasyonu için **önceden eğitilmiş ağırlık barındırmaz**.
Kullanıcı `python ai-worker/setup_knee_model.py` çalıştırdığında aşağıdaki
kaynaktan indirilir; bildirimi burada tutulur.

| Öğe | Değer |
|---|---|
| Kaynak | https://huggingface.co/aagatti/nnunet_knee |
| Lisans | **MIT** (model kartında beyan edilir; depoda ayrıca LICENSE dosyası yoktur) |
| Sürüm | 1.0 (model kartı, 2025) |
| Sabit depo revizyonu | `6ccfbd6c5756c8f203f8f0170305cfb0d7bb3221` (daha önce 2026-11-26 tarihinde listelendiği kaydedildi; bu değişiklikte kaynaktan yeniden doğrulanmadı) |
| Checkpoint'ler | yalnız `Dataset500_KneeMRI/…3d_lowres/fold_1/checkpoint_final.pth` ve `…3d_cascade_fullres/fold_1/checkpoint_final.pth` indirilir (≈1,6 GB: 816.722.566 + 816.083.685 bayt; `3d_fullres` atlanır) |
| Eğitim verisi | OAI-ZIB (yalnız akademik/araştırma erişimli; kullanıcı indirdiğinde ayrı şartlara tabidir) |
| Çerçeve | nnU-Net v2 (Apache-2.0) — `requirements.txt` üzerinden kurulur |

Kurulum betiği yukarıdaki revizyonu indirme isteğine açıkça geçirir. Bu, tek
başına dosya bütünlüğünü veya kaynağın özgünlüğünü doğrulamaz: bağımsız ve
güvenilir SHA-256 değerleri henüz belirlenmedi; yerel önbellekteki dosyalar
sonradan değişebilir ve çıkarımda bunlar yeniden doğrulanmaz. Kurulum ve worker
hazırlık denetimi yalnız iki checkpoint'in boş olmayan normal dosya olduğunu
kontrol eder; bunun özet, kaynak, içerik, okunabilirlik veya kullanım anında
aynı dosya olduğu konusunda güvencesi yoktur. Kurulum ve çalışma
ortamı bağımlılıkları da tam sabitlenmiş değildir. Bu nedenle tekrarlanabilirlik
veya klinik doğrulama iddiası değildir. Revizyonun halen erişilebilirliği ve
kaynak koşulları yetkili kullanıcı tarafından ayrıca doğrulanmalıdır.

**Çevrimdışı gözlem:** `python ai-worker/knee_model_fingerprint.py`, mevcut iki
checkpoint dosyasını bloklar halinde okuyup bayt sayıları ve SHA-256 özetlerini
JSON olarak stdout'a yazar. Dosya indirmez veya ağa veri göndermez; dosya
adlarını/yerel yolları çıktıya eklemez. Betikteki depo/revizyon yalnız beklenen
kurulum yapılandırmasıdır, dosyaların o kaynaktan geldiğinin kanıtı değildir.
Özetler güvenilir bağımsız değerlerle karşılaştırılmaz, model yüklenmez ve
klinik doğrulama yapılmaz. Bazı eşzamanlı değişiklikler tespit edilip reddedilir;
bu, tüm dosya yarışı ve sahteciliğe karşı güvence değildir. Gerçek model
özeti bu depoda kaydedilmedi; yalnız güvenli kurum kayıtlarına konmalıdır.

## Önemli: cascade çalıştırma sözleşmesi henüz doğrulanmadı

Worker yalnız `3d_cascade_fullres` için tek `nnUNetv2_predict` komutu çağırır;
`3d_lowres` aşamasını çalıştırmaz ve `-prev_stage_predictions` vermez. İncelenen
[nnU-Net v2.4.2 kaynak kodunda](https://github.com/MIC-DKFZ/nnUNet/blob/v2.4.2/nnunetv2/inference/predict_from_raw_data.py),
planın seçili konfigürasyonu `previous_stage` gerektiriyorsa önceki aşama
maskelerinin klasörü zorunludur. Depodaki bağımlılık `nnunetv2>=2.2` olarak
sabitlenmemiştir; gerçek model planına ve ağırlıklara bu ortamda erişilmedi.
Dolayısıyla gerçek çalışmanın nasıl sonuçlanacağı **bilinmiyor**; iki checkpoint
varlığı başarılı veya doğru cascade çıkarımı göstermez. Worker artık yerel
cascade `plans.json` okunamazsa veya önceki aşama gerektiriyorsa model sürecini
başlatmadan hata verir. Beyan yoksa devam etmesi model uyumluluğu kanıtı
değildir. Denetim ve komut aynı veri kümesi, eğitici, plan, yapılandırma ve
fold kimliklerini kullanır; checkpoint yolu bunların oluşturduğu beklenen yolla
uyuşmazsa reddedilir. CLI'ya sayısal kimlik yerine `Dataset500_KneeMRI` tam adı
verilir. Bu, dosyaların gerçekliğini veya nnU-Net'in ne yüklediğini kanıtlamaz;
sembolik bağlantılar, modül arama yolu ve denetimle okuma arasındaki değişiklik
kontrol edilmez. Health `modelFile` yalnız iki checkpoint'in dosya durumudur.

İncelenen nnU-Net v2.4.2 CLI varsayılanı `nnUNetPlans`, ancak kurulumdaki model
klasörü `nnUNetResEncUNetMPlans` adını taşır; worker artık `-p` ve `-tr`
seçeneklerini açık verir. Model süreci PATH'teki başka bir CLI yerine worker'ın
Python yorumlayıcısıyla CLI giriş fonksiyonunu çağırır. `python -m
...predict_from_raw_data` bazı sürümlerde CLI olmayıp örnek çalıştırdığı için
kullanılmaz. nnU-Net worker yorumlayıcısına kurulmuş olmalıdır; yalnız farklı
bir ortamın CLI dosyasını PATH'e eklemek artık yeterli değildir. Yorumlayıcının
aynı olması PYTHONPATH, çalışma dizini, paket içeriği, bağımlılıklar veya
çalışma anında dosya değişikliği açısından tam sabitleme sağlamaz.

**Ortam gözlemi:** Worker'ın Python ortamında `python ai-worker/knee_runtime_info.py`,
Python sürümü/platformu ve seçili dağıtımların kurulu sürüm meta verisini
çevrimdışı JSON olarak gösterir; meta verisi bulunmayanları `null` bildirir.
Paketleri import etmez, model yüklemez, ağ kullanmaz veya yerel yol toplamaz.
Bu gözlem gerçekten import edilen kodu, CUDA/cihazı, bağımlılık kilidini veya
ilerideki çıkarım ortamını doğrulamaz; uygun güvenli kurum kaydına alınabilir.

`python ai-worker/knee_cascade_plan_audit.py` yerel cascade `plans.json` içindeki
konfigürasyon kalıtımında `previous_stage` alanını sınırlı biçimde inceler.
Ayrıştırılan aynı baytların uzunluğu ve SHA-256 özeti de gözlem olarak döner;
bu özet bağımsız kaynak/bütünlük doğrulaması değildir. Boyut ve dosya kimliği
okuma öncesi/sonrası denetlenir; gözlenen bazı değişiklikler reddedilir. Bu,
sonradan değişiklik veya tüm yarış ve sahtecilik biçimlerini önlemez.
Plan yoksa veya çözümlenemezse hata verir; önceki aşama beyanı varsa mevcut
worker'ın bunu sağlamadığını bildirir. Beyan yoksa uyumluluk **belirsiz** kalır.
Bu araç bağımsız plan doğrulaması veya nnU-Net çalıştırması değildir; worker
komutu değiştiğinde sabit durum açıklaması da güncellenmelidir. Önce gerçek
plan, seçili nnU-Net sürümü, iki aşamanın ızgara/etiket sözleşmesi ve kaynak
izinleri doğrulanmalı; ardından sentetik ve gerçek modelle test edilmelidir.

## Model kartında istenen atıf — checkpoint eşleşmesi doğrulanmadı

Model kartı aşağıdaki çalışmaya atıf ister. Çalışmanın 2025 ön baskısı 2D
U-Net açıklar; bu, indirilmesi planlanan nnU-Net checkpoint'inin makalede
sınanan modelle aynı olduğunu veya sonuçların bu ağırlığa ait olduğunu
kanıtlamaz. Yayın/model sürümü ve ağırlık kökeni ayrıca doğrulanmalıdır.

    Goyal, A., Belibi, F., Sahani, V., Pedersen, R., Vainberg, Y., Williams, A.,
    Chu, C., Haddock, B., Gold, G., Chaudhari, A., Kogan, F., Gatti, A. (2025).
    Automating Imaging Biomarker Analysis for Knee Osteoarthritis Using an
    Open-Source MRI-Based Deep Learning Pipeline. medRxiv 2025.02.21.25322094.
    https://doi.org/10.1101/2025.02.21.25322094

## Sınırlar

Çıktı **yalnız anatomik yapı sınırıdır** (medial/lateral menisküs, 4 kıkırdak
bölgesi, femur/tibia/patella kemiği; etiket 1..9). Yırtık veya dejenerasyon
derecesi **sınıflamaz**. Model T2 ağırlıklı **sagittal** diz MR ile
eğitilmiştir; başka sekans/düzlemlerde kalite düşer. Kendini bildirilen Dice:
≈0,84 menisküs / ≈0,86 kıkırdak / ≈0,95 kemik / 0,906 ortalama; **prospektif
klinik doğrulaması yoktur**. Araştırma amaçlıdır; radyoloji uzmanı onayı
olmadan klinik olarak kullanılamaz; tıbbi cihaz değildir.
