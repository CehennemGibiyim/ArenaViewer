# Son üç aday — kaynak ve uygulanabilirlik notları

Bu inceleme model entegrasyonu, eğitim veya klinik doğrulama değildir. Hiçbir
veri ya da ağırlık indirilmedi; kullanım/dağıtım hakkı ve kurum kabulü ayrıca
incelenmelidir.

## BT kolongrafi polip

[TCIA CT COLONOGRAPHY, ACRIN 6664 sürüm 2](https://www.cancerimagingarchive.net/collection/ct-colonography/)
825 kişi ve prone/supine BT içerir; görüntü ve polip XLS listeleri CC BY 3.0,
klinik TSV CC BY 4.0 olarak listelenir. Koleksiyon sayfası 35 ≥10 mm polipli,
69 adet 6–9 mm polipli ve 243 aynı gün iki yöntemle polipsiz kaydedilmiş vaka
bildirir; bunları bütün 825 vaka için eksiksiz etiket gibi kullanmayın. NCI,
konum tablolarında hata olasılığı ve kesit numaralarının eksikliği konusunda
uyarır. Segment düzeyi tarif, voksel maskesi veya güvenilir 3B kutu değildir.
Hasta düzeyi veri ayrımı, etiketlerin uzman denetimi, duruşların eşleştirilmesi,
model/kod/ağırlık hakları ve bağımsız kurum testi hâlâ gerekir. Optik
kolonoskopi video modeli BT kolongrafi modeli kabul edilemez.

## Kalça kırığı

[FracAtlas makalesi](https://www.nature.com/articles/s41597-023-02432-4) ve
[veri kaydı](https://figshare.com/articles/dataset/The_dataset/22363012),
CC BY 4.0 lisanslı karma anatomili 4.083 JPG görüntüyü tanımlar. Makale 338
kalça görüntüsünün 63'ünde kırık bulunduğunu bildirir; bunlar hasta sayısı veya
bağımsız kalça testi değildir. DICOM'un JPG'ye dönüştürülmesi, sınırlı pozitif
sayı ve görüntü/hasta/kurum düzeyinde sızıntı olasılığı çalışma tasarımında
incelenmelidir. Veri lisansı model ağırlıklarının lisansı değildir. Gerçek yerel
kalça grafileriyle önceden belirlenmiş bağımsız protokol ve kurum kararı gerekir.

## RSNA pnömoni skoru

[TorchXRayVision kodu](https://github.com/mlmed/torchxrayvision) ve
[model tanımları](https://github.com/mlmed/torchxrayvision/blob/master/torchxrayvision/models.py)
RSNA ağırlığını ayrı GitHub release varlığından çağırır. Depo kodu Apache-2.0
lisansı taşır; incelenen kaynaklarda bu ayrı ağırlığın lisansını ayrıca teyit
etmedik. Kod lisansını ağırlık/dağıtım izni saymayın. Model tanımı pnömoni ve
akciğer opasitesini listeler; diğer çıktıların eğitildiği varsayılmamalıdır.
Kütüphanenin eşik değeri yerel kalibrasyon veya pnömoni tanısı anlamına gelmez.
Model kimliği, ön işleme, skor semantiği, veri hakları, bağımsız kalibrasyon ve
kurum doğrulaması ayrı kararlardır.
