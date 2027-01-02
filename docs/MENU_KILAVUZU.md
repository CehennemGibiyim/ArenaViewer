# Menü ve Araç Çubuğu Kılavuzu — ATIKVIEWER

> Bu belge, ana pencerenin **her düğmesini ve menüsünü** tek tek açıklar.
> Görseller [`ekran-menu-haritasi.jpg`](img/ekran-menu-haritasi.jpg) numaralı bölgelerine göre düzenlenmiştir;
> ham arayüz için [`ekran-ana-arayuz.jpg`](img/ekran-ana-arayuz.jpg).
> Tüm yapay zekâ çıktıları **research** etiketlidir; klinik karar radyoloji uzmanına aittir.
>
> ⚠️ Ekran görüntülerindeki en alttaki gri şerit **tarayıcının arama çubuğudur** (bulunan kelimeler),
> uygulama bileşeni değildir. Uygulamanın durum şeridi bir üstünde yer alır.

## Bu kılavuzu güncel tutmak zorunludur

Arayüze **her eklenen/kaldırılan/yeniden adlandırılan düğme** bu belgede de güncellenir.
Bu kural yalnızca iyi niyet değil, **CI tarafından zorlanır**:

1. `tests/guide-coverage.test.ts` — bu üç kaynak dosyadaki her statik `title="…"` / `aria-label="…"` metninin
   ve her ekran-anchor'ünün bu belgede **birebir** geçmesini denetler. Güncelleme unutulursa `npm test` kırmızıya döner.
2. Yeni UI öğesi eklerken [`CONTRIBUTING.md`](../CONTRIBUTING.md) ve [PR şablonu](../.github/pull_request_template.md)
   kılavuz adımını hatırlatır.
3. Yeni özellik **aynı PR** içinde kılavuza işlenir; sonradan "dökmeye" bırakılmaz.

Ayrıntı: [docs/KILAVUZ_BAKIMI.md](KILAVUZ_BAKIMI.md).

---

> **Uygulama içi resimli anlatım:** `/resimlianlatim` (gerçek ekran görüntüleriyle adım adım; ana araç çubuğundaki **🖼 Resimli anlatım**, `/yardim` ve `/tercihler` bağlantıları).
> **Akış odaklı resimli anlatım:** adım adım uçtan uca kullanım (web demosu / Windows / macOS-Linux /
> Docker), AI analiz karar ağacı ve tema-dil mekanizması için **[GORSEL_ANLATIM.md](GORSEL_ANLATIM.md)**.
> Her düğme/sekmenin birebir açıklaması bu belgededir.

## İçindekiler

1. [Bölge 1 — Dosya & çalışma listesi](#bölge-1--dosya--çalışma-listesi)
2. [Bölge 2 — Seriler / AI-Rapor paneli](#bölge-2--seriler--ai-rapor-paneli)
3. [Bölge 3 — Izgara düzeni + Oto-düzen](#bölge-3--ızgara-düzeni--oto-düzen)
4. [Bölge 4 — Protokoller · Senkron · Görünüm](#bölge-4--protokoller--senkron--görünüm)
5. [Bölge 5 — MPR · 3B · PNG · Anonim DICOM · Nodül](#bölge-5--mpr--3b--png--anonim-dicom--nodül)
6. [Bölge 6 — Segmentasyon · Dışa aktar · Tam ekran · İkinci ekran](#bölge-6--segmentasyon--dışa-aktar--tam-ekran--i̇kinci-ekran)
7. [Bölge 7 — Uyarı bandı + Yönetim kısayolları](#bölge-7--uyarı-bandı--yönetim-kısayolları)
8. [Bölge 8 — Ölçüm araç çubuğu](#bölge-8--ölçüm-araç-çubuğu)
9. [Bölge 9 — Ön ayar · Füzyon · Ref.çizgi · Anahtar kesit](#bölge-9--ön-ayar--füzyon--refçizgi--anahtar-kesit)
10. [Bölge 10 — SERİLER paneli](#bölge-10--seriler-paneli)
11. [Bölge 11 — Vision AI / Rapor / Ölçüm / DICOM / Geçmiş](#bölge-11--vision-ai--rapor--ölçüm--dicom--geçmiş)
12. [Klavye kısayolları](#12-klavye-kısayolları) · [Fare](#13-fare-ve-tekerlek) · [Sayfalar](#14-sayfalar) · [Durum şeridi](#15-durum-şeridi)
16. [Sorun giderme](#16-sorun-giderme) · [İpucu referansı (birebir)](#17-i̇pucu-referansı-birebir)

![Menü haritası](img/ekran-menu-haritasi.jpg)

---

## Bölge 1 — Dosya & çalışma listesi

| Düğme | İpucu / işlev |
|---|---|
| **A** logo + `ATIKVIEWER` | Marka bloğu; sağındaki numara derleme (build) anlamına gelir. |
| ↻ **Yenile** | `Arayüz paketini temiz biçimde yeniden yükle` — service worker/önbelleği atlayıp temiz yükleme yapar (`/?fresh=`). |
| **Tema seç** | `Koyu (Varsayılan)` · `Klinik Mavi` · `Açık Tema` · `Yüksek Kontrast`. Seçim `atik-theme` anahtarıyla saklanır ve **tüm arayüz renklerine uygulanır** (koyu = eski görünümle birebir; açık tema kontrast ≈18:1). DICOM pikseli temadan etkilenmez. Ayrıntı: [GORSEL_ANLATIM §7.1](GORSEL_ANLATIM.md). |
| **🌐 Dil seç** | `Dil seç` — 83 tam çeviri dilinden (`tr` varsayılan; `en es fr de it pt nl pl ru uk …`) arama ile seçim; ayrıca **ISO 639-3 canlı dillerinin tümü (7.027)** 2+ harf aramasıyla listelenir — çevirisi olmayan dil **İngilizce yedeğiyle** açılır ve satırda "EN UI" rozeti vardır. Paket `atik-lang` ile saklanır ve **lazy-import** edilir (yalnız seçilen dil indirilir, yedek `en`). Çevrilen katman = arayüz kromu; belgeler ve AI rapor gövdesi Türkçe kalır. Ayrıntı: [GORSEL_ANLATIM §7.3](GORSEL_ANLATIM.md) · [CEVIRI_KATKI.md](CEVIRI_KATKI.md). |
| **Dosya aç** | Çoklu DICOM/görsel dosyası seç (`.dcm`, `.jpg/.png`, video, PDF, SR). |
| **Klasör aç** | Tüm klasör hiyerarşisini yükler (`showDirectoryPicker`; FSAPI yoksa `webkitdirectory`). |
| 📋 **Liste** | `Çalışma listesi / PACS` — kayıtlı incelemeleri açar, PACS (QIDO/WADO) sorgusu başlatır. |
| ☁ **Sunucuya kaydet** | `Görüntüleri şifreli olarak sunucuya kaydet` — AES-256-GCM ile şifreleyip sunucuya yazar. |

Yükleme sırasında `Dosya yükleme ilerlemesi` rozeti görünür; takılırsa **Yüklemeyi iptal et** ile durdurun.

## Bölge 2 — Seriler / AI-Rapor paneli

| Düğme | İpucu |
|---|---|
| **Seriler** | `Seri listesini göster/gizle` — sol paneli aç/kapat. |
| **AI / Rapor paneli** | `AI, rapor, ölçüm ve DICOM panelini göster/gizle` — sağ paneli aç/kapat. |

## Bölge 3 — Izgara düzeni + Oto-düzen · **🖼 Resimli anlatım** · **⚙ Yönetim** · **🧰 Tercihler**

Sağ üstteki sayfa düğmeleri: **📦 Kurulum** (`/paketler`), **📊 Kıyaslama** (`/kiyaslama`), **⚙ Yönetim** (`/yonetim`),
**🧰 Tercihler** (`/tercihler`), **🖼 Resimli anlatım** (`/resimlianlatim`), **?** (bağlamsal yardım — doğrudan kılavuzun «çalışma açma / AI» bölümüne atlar) ve **⎋ Çıkış**.
`Resimli anlatım: adım adım görsel kullanım kılavuzu` ipucu, gerçek ekran görüntüleriyle 8 bölümlük kılavuzu açar.

| Denetim | İşlev |
|---|---|
| **Izgara düzeni** (`1×1 … 3×2`) | Paneller arası ızgara: `1×1`, `1×2`, `2×1`, `2×2`, `1×3`, `3×1`, `2×3`, `3×2`. Seçenekler **kaydırmalı şerit** olarak görünür (dar ekranda yatay kayar; her düğme ≥36 px, ok tuşlarıyla gezinilir, `aria-checked` ile bildirilir). Seçim sonrası otomatik düzen kapatılır. |
| **Oto-düzen** | `Hanging protocol: modaliteye göre otomatik düzen` — modalite/vücut bölgesine göre panelleri kendisi yerleştirir. |
| ⚙ **Protokoller** | `Özel Asma Protokolü Kuralları Editörü` — kural tabanlı özel hanging protocol tanımlar. |

## Bölge 4 — Protokoller · Senkron · Görünüm

| Düğme | İpucu |
|---|---|
| ⚙ **Protokoller** | `Özel Asma Protokolü Kuralları Editörü` — modalite/bölge/seri açıklamasına göre otomatik düzen kuralları tanımlanır (oluşturma, düzenleme, silme, JSON içe/dışa aktarma, tek tıkla uygulama). Oturum açıkken kurallar **kullanıcı hesabında (sunucu)** saklanır ve her cihazda aynı liste gelir; hesap yoksa (demo) ya da sunucuya ulaşılamazsa bu cihazda yinelenen yerel kopya sürer ve sunucuya yazılamazsa uyarı gösterilir. Kendi kuralınız **Kurumla paylaş** ile etkin kurumla paylaşılabilir; ekip arkadaşları paylaşılan kuralı uygulayabilir ama düzenleyemez/silemez. Eşleştirme sırası: sizin kurallarınız > kurumla paylaşılanlar > sistem kuralları. |
| **Senkron** | `Paneller arası kesit senkronu (anatomik konuma göre)` — referans panelinin kesiti, aynı vücut konumundaki diğer panellere eşlenir. |
| **Görünüm** | `Görünüm kilidi (zoom + kaydır): ana panel ve önceki tetkik paneli aynı görünümü paylaşır; iki tarafta da değiştirilebilir` |

## Bölge 5 — MPR · 3B · PNG · Anonim DICOM · Nodül

| Düğme | İpucu |
|---|---|
| **MPR** | `Çok düzlemli yeniden kesit: aksiyel, koronal, sagittal ve MIP` |
| **Kavisli MPR** (MPR sekmesi) | Aksiyel kesitte işaretlenen merkez hattı yay uzunluğuna göre düzleştirilir; canlı **yay/kiriş uzunluğu** (mm) gösterilir ve «Ölçüm olarak kaydet» kaydı çalışma bazında saklayıp raporun **ÖLÇÜMLER** bölümüne işler (bu cihazda kayıtlıdır; yay örneklenmiş spline'a göredir, hat hekimce doğrulanır) |
| **3B Hacim** | `3B hacim görünümünü doğrudan aç (WebGL2 gerekir)` |
| **PNG** | `Geçerli kesiti PNG kaydet` |
| **Anonim DICOM** | `Anonimleştirilmiş DICOM (ZIP)` — bazı kimlik etiketlerini çıkararak yeniden yazar; piksel ve serbest metin kimlik içerebilir, anonimlik doğrulanmaz. [Gizlilik sınırları](DICOM_GIZLILIK_SINIRI.md). |
| **Nodül takibi** | `Nodül takibi: ölçüm özeti ve tahmini hacim ikilenme süresi (otomatik öneriler kapalı)` |

## Bölge 6 — Segmentasyon · Dışa aktar · Tam ekran · İkinci ekran

| Düğme | İpucu |
|---|---|
| 🧩 **Segmentasyon** | `Segmentasyon editörü: fırça/silgi, eşik dolgusu, bölge büyütme, hacim (mL); geometri doğrulanırsa SEG/RTSTRUCT indirme, PACS gönderimi kapalı` |
| ☁️ **SEG → PACS / RTSTRUCT → PACS** | Dışa aktar menüsünde SEG/RTSTRUCT indirme ve PACS gönderimi kapalıdır; segmentasyon editöründe indirme yalnızca hasta geometrisi (eksenel yön, tekdüze kesit aralığı, tutarlı UID/FOR) doğrulandığında açılır, PACS gönderimi editörde de kapalıdır. Sunucu STOW ucu ve eski kuyruk bu arayüz kilidiyle kapatılmaz; önceki nesneler ayrıca incelenmelidir. |
| **Dışa aktar ▾** | Anahtar kesitler ve ölçümlerle TIFF/PNG/DICOM SR çıktı menüsü (`ExportMenu`). Menüdeki `☁ SEG → PACS'e gönder (STOW)` ve `☁ RTSTRUCT → PACS'e gönder (STOW)` ile editördeki `☁ SEG → PACS (STOW)` / `☁ RTSTRUCT → PACS (STOW)` seçenekleri kapalıdır (editörde yalnız indirme, geometri doğrulanırsa açılır). Menüdeki **🔖 Kurum kod eşlemesi yükle…** kurumun lisanslı RadLex/SNOMED CT dosyasını okur (yalnız özel `99ATIKVIEWER` kodları değiştirir). **🏷 RSNA CDE paketi yükle…** ortak veri öğeleri (CDE) dosyasını (JSON) açar: geçerli satırlar çekirdek paketin üzerine biner, geçersiz satırlar **satır numarasıyla reddedilir**, yinelenen anahtarda son satır geçerli olur ve uyarı üretilir; **🏷 CDE paketi ayrıntısı…** yüklenen eşlemeleri/reddedilen satırları listeler, **🗑 CDE paketini kaldır** paketi bu oturumdan siler (saklanmaz). Kod sırası: kurum eşlemesi → CDE → `99ATIKVIEWER`; SR belgesine uydurma kod hiçbir zaman yazılmaz. **📊 Kod eşleme kapsamı…** belgeye girecek kodları terim bazında gösterir: kaçı standart (DCM/SCT/LN/UCUM/SRT), kaçı kurum tablosuyla eşlendi, kaçı `99ATIKVIEWER` olarak kaldı; kapsam yüzdesi ve eşlenmeyen terim listesi yazılır, **⬇ Kapsam CSV** ve **⬇ Eksikler için şablon** (kod kolonu **boş** — kod tahmin edilmez) indirilir. Kapsam yalnız “özel kod yerine standart kod yazıldı mı” sorusunu ölçer; kodun doğru kavramı gösterdiğinin kanıtı değildir. |
| 💿 **Hasta CD'si (DICOMDIR, ZIP)** | Sunucudaki dosyalardan **CD ağacı** üretir: `DICOMDIR` (PS3.10; PATIENT→STUDY→SERIES→IMAGE), `DICOM/ST######/SE######/IM######` (uzantısız, CD dosya-kimliği kuralı), `INDEX.HTML`, `README.TXT` ve onaylı rapor varsa `RAPOR.TXT`. RadiAnt/Weasis/Horos gibi görüntüleyicilerde **DICOMDIR** açılır; görüntüleyici yazılımı ve ISO kalıbı paketlenmez. Yalnız radyolog/yönetici indirir; kurum dışı çalışma 404. Kimlik verisi içerdiği için her indirme denetime `study.cd_export` (yalnız sayaçlar) yazılır. DICOM olmayan/bozuk/**başka çalışmaya ait** dosyalar sessizce atlanmaz: üst bilgi `x-cd-excluded` ve `README.TXT` nedeni yazar. 4000 dosya / 700 MB sınırı aşılırsa 413. **Sınır:** DICOMDIR yapısı testlerle doğrulanır ama ticari görüntüleyici uyumluluğu bu ortamda test edilmedi. |
| 🔗 **Görüntü kesitlerini paylaş** | Seçili kesitler JPEG olarak süreli bağlantıyla paylaşılır (en fazla 24 kesit, 1024 px, 6 MB). Ham DICOM gönderilmez; **piksel veya JPEG metaverisi kimlik içerebilir**, anonimlik kontrol edilmez. Diyalog bu sınırın anlaşılmasını ister; bu onay inceleme veya anonimleştirme kanıtı değildir. Yeni paketler seri açıklaması ve tarihi saklamaz; tanınmayan modalite OT olur. Eski paketler değişmez. Filigran ve indirme düğmesinin yokluğu ekran görüntüsü veya kopyalamayı engellemez. Erişim kodu isteğe bağlıdır; kurum politikasına uyun. Depo silme işlemi hataya uğrayabilir; süresi dolmuş bağlantıya erişim engellenmesi, fiziksel silinme garantisi değildir. |
| **PR ölçümünü al** | `PR (sunum durumu) belgesindeki ölçümleri çalışmaya al — kesit eşleşmesi SOP Instance UID ile yapılır` — yalnız seride ölçüm taşıyan PR (GSPS) yüklüyse görünür; düğmede belgedeki grafik sayısı yazar. Ölçümler kesit eşleşmesiyle çalışma ölçümlerine (ölçüm listesi → rapor "Ölçümler" bölümü) eklenir; aynı PR iki kez alınırsa kopya oluşmaz. Sonuç diyaloğu **kaç ölçümün alındığını, kaçının atlandığını ve nedenini** yazar; desteklenmeyen grafik türleri (ör. INTERPOLATED) ve eşleşmeyen kesitler tahmin edilmeden atlanır. GSPS ROI istatistiği (ort/SS/min/maks) taşımaz — bu alanlar boş kalır; hekim onayı olmadan rapora girmez. Ayrıntı: `src/lib/gspsImport.ts`. |
| ⛶ | `Tam ekran` |
| 🖥 **İkinci ekran** | Aktif seriyi ikinci pencerede/ekranda canlı yayınla (WL/WW, kesit, zoom); `İkinci ekran yayınını durdur` ile kapatılır. |
| ● **Canlı XA/US** | `DICOMweb STOW-RS ile depolanmış çalışmaya gelen yeni XA/US örneklerini ~2 sn'de bir yokla ve açık seriye ekle. DIMSE C-STORE değildir; modalite/ağ geçidi STOW-RS POST kullanmalıdır.` (yalnız canlı kaynak tanımlıysa görünür) |

## Bölge 7 — Uyarı bandı + Yönetim kısayolları

| Öğe | İşlev |
|---|---|
| **KLİNİK KARAR İÇİN KULLANILAMAZ** | Kalıcı yasal/güvenlik bandı; her ekranda görünür. |
| 📦 **Kurulum** | `Windows · Linux · macOS kurulum paketleri ve dosya yolları` → [`/paketler`](/paketler) |
| 📊 **Kıyaslama** | Özellik kıyaslama tablosu ve aday modüller → [`/kiyaslama`](/kiyaslama) |
| ⚙ **Yönetim** | Kullanıcılar, roller, **kurum üyelikleri** (`Kullanıcılar` tablosundaki **Kurum** sütunu), oturumlar/MFA, denetim kaydı, uyum listesi, AI performans, **Yedekleme & DR** (tatbikat, **geri yükleme planı sihirbazı**, nesne deposu duruşu, DR defteri), **Paylaşım**, **Sistem sağlığı** → [`/yonetim`](/yonetim) |
| 🧰 **Tercihler** | `Kullanıcı tercihleri (düzen, pencere ön ayarı, otomatik protokol)` → [`/tercihler`](/tercihler) |
| ⎋ **Çıkış** | `Oturumu kapat` |
| 🔔 | Bildirim zili (kritik bulgu / sistem bildirimleri; radyolog-yöneticide ayrıca **DRL onayı** sekmesi — onay bekleyen DRL sürümleri yaşlarıyla, «Onayla» doğrudan sürümü onaylar, «Kanallara bildir» kuyruğu e-posta/SMS/pager/webhook kanallarına iletir; onay «ikinci kişi» kuralına bağlıdır, kendi kaydınız onaylanamaz) |
| 📄 **Rapor TASLAK/ONAYLI** | Rapora gider; rozet `TASLAK` (kırmızı) veya `ONAYLI` (yeşil) gösterir. |
| **İsim / ünvan / sicil** | `Rapor imzasında görünecek hekim adı — düzenlemek için tıklayın` → `/yonetim` |

## Bölge 8 — Ölçüm araç çubuğu

Araç seçildikten sonra görüntü üzerinde sürükleme ile çizilir; seçim vurgulanır (`Görüntü araçları`).
`İmleç` hariç tüm ölçümler **mm** cinsindendir (ölçek kalibresi yoksa piksel olarak işaretlenir; sağ üstteki `kalibre` rozeti görünür).

| Araç | İpucu | Not |
|---|---|---|
| **W/L** | `Sürükle: pencere/seviye` | Pencere genişliği/seviyesi; BT'de HU tabanlı. |
| **Kaydır** | `Sürükle: kaydır` | Görüntüyü panolar. |
| **Zoom** | `Sürükle: yakınlaştır` | |
| **Uzunluk** | `Sürükle: mm` | İki nokta arası mesafe. |
| **Açı** | `3 nokta` | Üç noktayla açı. |
| **Cobb** | `4 nokta: iki doğru arası açı` | Skolyoz Cobb açısı. |
| **Dikdörtgen** | `ROI istatistiği` | Ortalama/SS/min/max HU. |
| **Elips** | `ROI istatistiği` | Aynı, eliptik ROI. |
| **Çokgen** | `Noktalar, çift tık: bitir` | Enter de çokgeni bitirir; Esc iptal eder. |
| **Serbest** | `Basılı tutarak çiz, başa dönünce kapanır` | Başlangıç noktasına dönülürse kapalı ROI (alan + istatistik); açık kalırsa yol uzunluğu. Esc iptal eder. |
| **Ok** | `İşaret oku + not` | Not balonuyla işaret. |
| **Kalibre** | `Bilinen uzunluğu çiz, mm gir` | Piksel→mm dönüşümü; sonrasında `kalibre` rozeti çıkar. Ölçek bu cihazda seri bazında saklanır (aynı seri yeniden açılınca korunur); rozete tıklamak kalibrasyonu kaldırır (`Kalibrasyonu kaldır (PixelSpacing'e dön)`). |
| **Elipsoid** | `Elips çiz, 3. çapı gir → hacim (mL) = π/6·d1·d2·d3` | 3B hacim tahmini. |
| **Sapma** | `2 nokta referans doğrusu + 1 nokta: dik uzaklık (mm)` | Sarkık/sag çizgi ölçümü. |
| **İmleç** | `3B imleç: tıklanan noktada aynı çerçevedeki diğer panellerin kesidi güncellenir` | Tıkla → tüm paneller o konuma atlar. |
| **Düzenle** | `Çizilmiş ölçümü düzenle: tutamağı sürükle → nokta taşınır, gövdeyi sürükle → tümü taşınır` | |

Bu satırın sağındaki bağlama göre görünen düğmeler:

| Düğme | Ne zaman görünür | İpucu |
|---|---|---|
| 🦴 **MSK** | MR veya BT serisi | `MSK ölçüm protokolleri: adlandırılmış noktalar, ölçümler ve aralık yorumu (ölçüm yardımcısı)` — tanı koymaz, ölçüm yardımcısıdır. |
| 🧪 **Nükleer** | PT/NM/SUV içeren seriler | `Nükleer tıp: eşik tabanlı MTV/SUVpeak ve TIC (zaman-aktivite) sınıflandırması` |
| ☢ **Doz** | Her zaman (RDSR dosyası seçilir **ya da** «PACS'tan bul» ile açık çalışmanın RDSR'si otomatik aranır; DRL değerleri kurumdan gelir — radyolog/yönetici «Kurum DRL'sine kaydet» ile tüm kullanıcılar için sabitler, «DRL sürüm geçmişi» bloğu kim/ne zaman değiştirdiğini ve **o tarihte geçerli** değerleri gösterir, ikinci bir radyolog sürümü **onaylar**, gerekçe yazarak **reddedebilir**; onaylanmış bir sürümün onayı **gerekçeyle geri alınabilir** (canlı DRL bir önceki onaylı sürüme döner, önceki yoksa kurum DRL'si silinir — eski değerde bırakılmaz) (kaydeden kendi sürümünü onaylayamaz/reddedemez; onay bekleyen sürüm panoda uyarı olarak görünür; kurum «onay zorunlu» modu seçerse yeni DRL canlıya **hemen yazılmaz**, ikinci kişi onaylayınca yazılır — tek kişilik kurulumda hiçbir DRL canlıya yazılamaz; bekleyenler «Onay kuyruğu» kartında ve zilin **DRL onayı** sekmesinde yaşıyla görünür, 3 günü aşanlar gecikmiş sayılır; «Atanan kişi» seçicisi kuyruk bildirimini bir radyolog/yöneticiye yönlendirir (yalnız etkin onay yetkilileri listelenir; kişinin kayıtlı e-postası ve kurumun e-posta ağ geçidi yoksa bildirim kurum kanallarına düşer ve sonuç bunu yazar — atama yetki devri değildir, onay yine iki kişi kuralına tabidir); «Kanallara bildir» bekleyenleri kurumun bildirim kanallarına iletir, «⏱ Süre taraması» (ve zamanlanmış cron) aynı iletiyi bekleyen sürümü olan kurumlar için kendisi dener — aynı sürümler 24 saat, her durumda 60 dakika içinde tekrar gönderilmez ve bildirim sürümü onaylamaz); geçmiş bloğundaki «Onay geri alma kuralı» seçicisi kurum politikasını belirler (serbest: gerekçeli geri alma herkese açık; «onayı veren geri alamaz»: onayı veren kendi onayını geri alamaz, ikinci kişi gerekir — tek kişilik kurulumda geri alma kilitlenir ve panel bunu yazar); «DRL sürüm geçmişi» bloğundaki **⬇ CSV / ⬇ JSON** bağlantıları geçmişi dosya olarak indirir (dosyada hasta verisi yok; gerekçe metinleri yalnız «⬇ CSV + gerekçe» ile ve kırpılarak eklenir, dışa aktarım denetime yazılır); «Bu raporu toplama ekle» ile hastanın kümülatif dozu tutulur ve kurum eşiklerine göre uyarı verilir; **«Kimlik eşleştirme»** bloğu (radyolog/yönetici) aynı hastanın farklı numaralı çalışmalarını tek toplamda birleştirir — numara + gerekçe girilir, eşleştirme her an ✕ ile kaldırılabilir (kayıtlar değişmez, otomatik eşleştirme yok); alttaki «Kurum doz kalitesi» kartı son 30/90/365 günün **DRL aşım oranını** bölge ve **cihaz/protokol** bazında gösterir; eşlenemeyen gövde bölümleri listelenir ve radyolog/yönetici tek tıkla **kurum bölge eşlemesi** ekleyip oranı düzeltebilir — yalnız sayaç, hasta kimliği yok) | `Radyasyon dozu: RDSR (X-Ray Radiation Dose SR) dosyası oku; CTDIvol/DLP, etkin doz (yaklaşık) ve DRL karşılaştırması. Değerler yalnız belgede yazılanlardır; dozimetri ölçümü değildir.` |
| 📈 **TIC** | 2+ seri yüklü dinamik çalışma | `ROI tabanlı TIC: aynı bölgeyi dinamik serilerde ölç, wash-out/plato/progresif sınıfla` |
| 🦵 **Diz MR** | MR ve ≥ 12 kesit | Araştırma amaçlı menisküs/kıkırdak/kemik segmentasyonu ve hacim tahmini. Diz maskesi SEG/RTSTRUCT indirme ve PACS gönderimi fiziksel geometri doğrulanmadığı için kapalıdır; yırtık tanısı konmaz. |
| 🫁 **Akciğer** | BT ve > 1 kesit | `Akciğer kantitasyonu: LAA-950, ortalama HU, PD15, hacim ve kesit dağılımı (kural tabanlı)` |
| 🫀 **Kalsiyum** | BT ve > 1 kesit | `Koroner kalsiyum: piksellerden eşik + bağlantı analiziyle Agatston (ROI kutulu, model değil)` — ≥130 HU eşiği + 8-komşuluk bağlantı analiziyle odakları **gerçek piksellerden** bulur; damar ataması ROI kutusundan gelir (LM/LAD/LCx/RCA veya ROI'siz «diger»), 1 mm² altı gürültü ve kenar şeridine değen odaklar skora girmez, sonuç rapora tek satır eklenir. Eğitilmiş model, merkez çizgisi takibi ve DEXA korelasyonu **yoktur**; kontrastlı seride kullanılmaz. |
| ℹ️ **Hakkında** | her zaman | `Hakkında: amaçlanan kullanım, amaçlanmayan kullanımlar, sınırlar ve sürüm bilgisi` |

Görünüm düğmeleri: **◐ Kontrast** (`Yüksek kontrast teması (ikincil metinleri AA eşiğine çıkarır)`) · **Ters** (negatif mod) · **⟳ Döndür** (90°; kısayol `R`) · **⇆** (`H`, yatay çevir) · **⇅** (`V`, dikey çevir) · **Sıfırla** (görünüm/WL/°yi başa döner) · **Katman (60xx)** (`DICOM Katmanlarını (6000-601e) Göster/Gizle`; yalnız seri overlay içeriyorsa) · **▶ Cine** + **fps** kaydırıcısı (2–30 fps; oynatırken düğme `■ Durdur` olur).

Ölçüm listesindeki **Tüm kesitlere kopyala** düğmesi (⧉) anotasyonu aynı piksel konumlarıyla serinin tüm kesitlerine kopyalar; ROI istatistikleri her kesitte piksellerden yeniden hesaplanır (pikseli yüklü olmayan kesitte boş kalır), aynı ölçümün zaten olduğu kesit atlanır.

## Bölge 9 — Ön ayar · Füzyon · Ref.çizgi · Anahtar kesit

| Denetim | İşlev |
|---|---|
| **Pencere ön ayarı ▾** | Hazır WL/WW listesi (yumuşak doku, kemik, akciğer, beyin vb.). `Pencere ön ayarı` listesi kurulumdan gelir. |
| ＋ **Ön ayar** | Geçerli WL/WW'yu kullanıcı ön ayarı olarak kaydeder. |
| **Füzyon** | PET-CT / MR-MR örtme; opaklık ve renk haritası seçimi (`FusionControl`). |
| **Ref. çizgi** | `Çapraz referans çizgileri: diğer panellerin kesit düzlemlerini bu görüntüde çizgi olarak göster` |
| ★ **Anahtar kesit** | `Anahtar kesit ekle (K)` — geçerli kesiti rapora girecek anahtar kesitlere ekler (en fazla 4'ü rapora girer). |
| `kalibre` rozeti | Kalibrasyon tanımlıysa gösterilir. |

## Bölge 10 — SERİLER paneli

`Seri listesi` paneli:

- Üstte `Seriler (N)` + **Temizle** (açılan dosyaları listeden çıkarır; sunucudaki kayıtlar silinmez).
- Yükleme raporu satırı (ör. `58 dosya → 3 seri`) ve uyarıları (`<details>` açılır).
- **Açılan** seriler ve PACS'ten gelen örnekler kart olarak listelenir: modalite rozeti, açıklama, kesit sayısı.
- Seçili serinin altında **KESİT k / n** kaydırıcısı; AI bulgu noktaları renkli işaretlenir:
  `cyan` seçili kesit · `kırmızı kritik` · `turuncu yüksek` · `sarı diğer`; anahtar kesitler `★` ile alt satırda.

## Bölge 11 — Vision AI / Rapor / Ölçüm / DICOM / Geçmiş

Sağ panel (`İnceleme paneli`) beş sekmeden oluşur.

### Vision AI sekmesi

Dört analiz modu (her biri yalnız **taslak** üretir):

| Mod | Ne yapar |
|---|---|
| **Kapsamlı rapor** (`▤`) | Kesit bazlı bulgu adayları listesi |
| **Acil triyaj** (`⚠`) | Kritik olabilecek adayların taranması (acil karar vermez). «Kritik aday» ve «yüksek aday» eşikleri **kurum politikasıdır** — radyolog/yönetici ekrandan düzenler (0–1, kritik > yüksek, en az 0,05 ayrım); değişiklik denetime yazılır, bozuk kayıt varsayılan eşiklere düşer ve nedenini söyler |
| **Ayırıcı tanı** (`⇄`) | Ayırıcı tanı "olabilir/olası/muhtemel" olasılık + gerekçe listesi |
| **Hasta özeti** (`☺`) | Hastanın anlayacağı dilde özet |

- **Analiz protokolü** seçimi: `Otomatik` · `Tüm karelerde görüntü ölçümü` · `BT Beyin — kanama adayı` · `BT Toraks — nodül adayı` · `İncelemeyi kapat`. Altında çözümlenen protokol `→` satırıyla gösterilir.
- **Klinik bilgi / hekim notu** kutusu (isteğe bağlı).
- **Analizi başlat** (veya görüntü ölçümü modunda `Görüntü incelemesini başlat`); varsa **Tüm yüklenen serileri birlikte AI ile analiz et**.
- Çalışırken `Analiz günlüğü` satırları akar; bitince sonuç kartı motor türüne göre etiketlenir
  (`cxr-model` yerel ONNX · `cv-heuristic` kural tabanlı · `image-review` piksel ölçümü · `no-model` kapalı)
  ve **model kartını göster/gizle** bağlantısı çıkar.

### Rapor sekmesi

- Üstte durum bandı: `⚠ ONAYLANMAMIŞ TASLAK` veya `✓ ONAYLI · KİLİTLİ`.
- **📄 Raporu aç** / **onayla** → kilitlenir; SR/yazdırma akışı buradan ilerler; sürüm geçmişi tutulur.

#### Rapor çevirisi (`🌐`) — makine çevirisi yok

Rapor penceresindeki **🌐 Rapor çevirisi** düğmesi gövdeyi başka dilde önizler
(hedef dil: `Türkçe · English · Deutsch · Français · Español · العربية`; Arapça sağdan sola açılır).

| Ne çevrilir | Nasıl |
|---|---|
| Bölüm başlıkları, tarih/etiketler, "ek bilgi yok" satırı | Şablon metni; seçilen dilde hazır gelir (tıbbi yorum değil) |
| Gövde cümleleri (teknik, bulgular, izlenim, öneri) | Girilen cümle tablosuyla (onayı yazılım doğrulamaz): satır başına `kaynak cümle = karşılık` |

- Tabloda **olmayan cümle çevrilmez**, kaynak dilde kalır ve altında «N cümle çevrilmedi» olarak işaretlenir.
  Yarı çeviri yapılmaz (cümlenin bir kısmı çevrilip diğeri bırakılmaz).
- Kapsam %100 değilse başlık **«KISMİ ÇEVİRİ — %75»** olarak yazar; hiç eşleşme yoksa **«ÇEVİRİ YOK»**.
  Bu belge **tam çeviri sayılmaz**; uyarı metni bunu açıkça söyler.
- Tablo satırları doğrulanır: hedef boş, kaynak 8 karakterden kısa, biçim hatası **satır numarasıyla
  reddedilir**; yinelenen satırda son satır geçerli + uyarı; `kaynak = aynı metin` çeviri sayılmaz (uyarı).
- Kopyalanan/yazdırılan metin çeviri durumunu **belgenin başında** taşır (kısmi çeviri fark edilmeden kullanılmasın).
- Otomatik/makine çeviri, çeviri servisi veya ağ çağrısı **yoktur**. Çevrilen belge klinik kullanım için hekim onayı gerektirir.

#### Cümle → bulgu bağlantısı (kalıcı)

Rapor penceresinde bulguların altında **«Cümle → bulgu bağlantısı»** listesi çıkar: serbest metin
cümlelere bölünür, her cümle önce açık **«Kesit N»** ifadesine, yoksa bulgu etiketiyle ortak sözcüğe
göre bir bulguya bağlanır. Kapsam «3/4 cümle bağlı (%75)» olarak yazılır; eşleme kural tabanlıdır,
LLM kullanılmaz.

- Cümleye tıklamak ilgili **kesiti açar ve bulguyu vurgular**.
- **Düzenle** kipinde her cümlenin altındaki açılır listeden bağ **elle** düzeltilebilir
  (`bağ yok` seçimi otomatik bağı susturur). Elle düzeltmeler `elle` rozetiyle işaretlenir.
- **Kaydet/onayla** dendiğinde bağların anlık görüntüsü rapora ve sürüm geçmişine yazılır;
  bağlantı yeniden açılışta kaybolmaz. Otomatik bağlar metinden **yeniden** hesaplanır (metin
  değiştiyse bayat bağ gösterilmez), **elle** düzeltmeler yalnız cümle metni aynı kaldıysa
  yeniden uygulanır. Raporda olmayan bir bulguya bağ sunucuda reddedilir.
- Yazdırmada elle düzeltme varsa tek satırlık **bağ özeti** (kaç cümle bağlı, kaçı elle) basılır;
  cümle listesi ekranda kalır, kâğıda dökülmez.

**AI taslak izleniminde kesit alıntıları (ROI'li):** taslak üretilince, taslakta gerçekten
geçen doğrulanmış bulgular **Kesit alıntıları** çipleri olarak görünür (kapsam `X/Y bulgu`
olarak yazılır; eşleşmeyen bulgu alıntılanmaz, uydurma kesit üretilmez). Bulguda görüntü
kutusu (ROI) varsa çipte **· ROI** yazar ve tıklamak kesite gitmenin yanında bulguyu
etkinleştirip kutuyu görüntüde **vurgular** (bulgu o anki görüntüde değilse yalnız kesite
gidilir). Taslak metnine de `Kesit alıntıları: …` satırı eklenir; ROI'li alıntıda `(ROI)`
görünür. Alıntı **tıbbi doğrulama değildir** — yalnız hangi metnin hangi kayıtlı bulguya
denk düştüğünü gösterir; ROI varlığı da bulgunun doğruluğunu kanıtlamaz.

### Ölçüm sekmesi

- **MSK ölçüm protokolü** kartı: adlandırılmış anatomik noktalar, parametreler ve aralık yorumu
  (ör. el bileği PA, diz AP). Noktalara tıklayarak işaretleyin; kenarlara yapışır. Tanı koymaz.
- **Ölçümler (N)** listesi: her satırda `K#` (kesite git), özet (`uzunluk/açı/ROI …`) ve `✕` sil.
  `Tümünü sil` hepsini temizler.
- **Anahtar kesitler (N)** galerisi: küçültülmüş kareler; kesite tıklayarak gidilir, `✕` ile çıkarılır.

### DICOM sekmesi

Açık serinin etiket tablosu: `Tag · Ad · Değer` (ör. `(0008,1030) · StudyDescription · …`). Salt okunurdur.
Tablonun üstünde `Kesit belleği: ~X MB · N kesit` satırı açık serinin bellek karşılığını gösterir; Kesit dizilerinin toplam bellek karşılığı (yalnız tipik dizi baytları; tarayıcı üst yükü hariç) yaklaşık bir değerdir.

**Renk haritası denetimi (renkli serilerde):** tablonun üstünde bir kart açılır. Hangi fotometrinin
hangi yolla çözüldüğünü (BT.601 YBR, RCT/ICT, RGB doğrudan, palet LUT), dar aralıklı (partial) olup
olmadığını ve **pencerenin neden uygulanmadığını** yazar (renkli seride WL/WW yerine RGBA tamponu
doğrudan çizilir; dosyada tanımlı pencere varsa değeri bilgi olarak gösterilir). Palet serilerinde
LUT özeti (bit derinliği, giriş sayısı, ilk eşlenen indeks, **segmentli** ise segment sayısı), örnek
renk kareleri ve gerçek kullanım denetimi görünür: hangi indeks aralığı kullanıldı, kaç piksel LUT
aralığının dışında kaldı (uç girişe kırpılır) ve kaç kullanılan indeksin karşılığı boş (siyah).
Eksik/kesik LUT sessizce «doğru» sayılmaz; kart `LUT eksik: n/m` uyarısını basar. Bu kart bilgi
amaçlıdır, piksel verisini değiştirmez. Palet serisini denemek için: Çalışma Listesi →
**Güç Doppler (palet LUT)** örneği (256 renkli segmentli LUT).

**Alfa paleti ve ICC (renkli serilerde):** dosyada alfa LUT'u varsa ((0028,1104) tanımlayıcı +
(0028,1204) düz ya da (0028,1224) segmentli veri) kartta **Alfa kanalı** satırı görünür ve piksellerin
opaklığı alfa kanalından alınır; alfa yoksa görüntü tam opak çizilir (eski davranış). Gömülü ICC
profili ((0028,2000)) varsa kartta boyutu, girdi renk uzayı ve PCS yazar; imza geçersizse açıkça
işaretlenir. ICC **uygulanmaz** — yalnızca tanımlanır; renkler ICC'siz yorumlanır ve kart bunu yazar.

### Geçmiş sekmesi

- `Bu hastanın çalışmaları` listesi + **⟳ yenile**; karta **Karşılaştırma panelinde aç** (önceki tetkik, senkron referans).
- **Önceki tetkik ile interval değişim özeti (tracking kayıtları üzerinden)**: karşılaştırma panelinde önceki seri seçildiğinde tracking kayıtları üzerine inşa edilen bazal → izlem aralık değişimi özeti açılır; eşleşen lezyon çiftlerinin Δ mm/Δ %, yeni/kaybolan sinyaller ve lenf nodu tablosu gösterilir. Eşleştirme anatomi + konum metnine dayalı kuralıdır; hekim doğrulaması gerekir, klinik karar aracı değildir.
- Karşılaştırma panelinde önceki seri seçilince **oto hizalama** bir kez çalışır (NCC; öteleme + ölçek +
  küçük döndürme). `🎯 Hizala` yeniden hesaplar, `Oto` otomatik hizalamayı kapatır/açar, `↺` hizalamayı
  kaldırır. Hizalama görsel referanstır; kesit senkronunu veya ölçümleri kendiliğinden değiştirmez.
  Döndürme yalnız görüntü katmanına uygulanır (işaretleme koordinatları değişmez) ve ±12° ile sınırlıdır;
  elastik/deformable kayıt yoktur.
- **Raporlar** listesi: `ONAYLI/TASLAK` rozeti, tarih, `vN` sürüm, **🖨 Aç / yazdır**.
- Kayıt yoksa uyarı: önce çalışma listesinden `☁ Sunucuya kaydet` gerekir.

## 12. Klavye kısayolları

Varsayılanlar (Tercihler → `Klavye kısayolları` ile değiştirilebilir, çakışma uyarısı gösterir):

| Eylem | Tuşlar |
|---|---|
| Önceki kesit | `ArrowUp`, `ArrowLeft` |
| Sonraki kesit | `ArrowDown`, `ArrowRight` |
| 90° döndür | `R` |
| Yatay çevir | `H` |
| Dikey çevir | `V` |
| Anahtar kesit | `K` |
| Renkleri ters çevir | `I` |
| Görünümü sıfırla | `0` |
| Yakınlaştır / uzaklaştır | `+` / `-` |
| Sonraki / önceki seri | `PageDown` / `PageUp` |
| Çokgen bitir | `Enter` veya çift tık |
| İptal | `Esc` |

Metin kutusu/select içindeyken kısayollar çalışmaz.

**Hesaba bağlama:** `Tercihler → Klavye kısayolları → Kısayolları kaydet` atamaları hem bu tarayıcıya
hem hesabınıza yazar (`/api/profile/preferences`, `shortcuts` anahtarı); başka cihazda giriş yaptığınızda
hesap kopyası yüklenir ve kaynak «hesap» olarak gösterilir. Çakışan tuş ataması **hesaba kaydedilmez**
(409) — panel hangi tuşun çakıştığını yazar; bu tarayıcıda listedeki ilk eylem çalışır. Bir eylemin
tuşlarını tamamen silmek «o eylemde kısayol yok» demektir ve geçerlidir. Açık görüntüleyici yeni tuşu
ancak sayfa yenilendiğinde kullanır.

**Kurum kilidi:** Yönetim → Kurum politikası ekranında her eylemin yanındaki «kilitle» kutusu
işaretlenirse o eylemin tuşu **her kullanıcıda** kurum değerinden gelir; kişisel atama o eylemi
ezemez ve panelde kilit simgesiyle (🔒) gösterilir. Kilitli eylem tuşsuz olamaz. Kilidi yönetici
kaldırır; kaldırılınca kişisel atama yeniden geçerli olur.

## 13. Fare ve tekerlek

| Girdi | Etki |
|---|---|
| Tekerlek | Kesit ileri/geri |
| Sol sürükle | Aktif araç (W/L, Kaydır, Zoom, ölçüm çizimi) |
| Çift tık | Çokgen ölçümü bitir |
| Sağ sürükle | Panel kaydırma (bağlama göre); MPR çapraz takibi |

## 14. Sayfalar

| Adres | Sayfa | İçerik |
|---|---|---|
| `/` | Ana iş istasyonu | Bu belge |
| `/kiyaslama` | Özellik kıyaslaması | GAP tablosu + `Önerilen aday modüller ve kalan işler` |
| `/yardim` | Yardım / S.S.S. | En çok sorulan sorular ve cevapları (docs/SSS.md ile bire bir eşlenik) + resimli anlatım kartı |
| `/resimlianlatim` | Resimli anlatım | Adım adım görsel kılavuz: nerede / ne yapılır / ne olur + gerçek ekran görüntüleri (statik; demoda da açılır) |
| Bağlamsal yardım paneli (`help-center-live`) | Ana araç çubuğu **?** ve sayfalardaki **?** (`HelpDock`: `/yonetim`, `/tercihler`, `/yardim`, `/resimlianlatim`) (`title="Bağlamsal yardım: ekrandaki düğme ne yapar, kılavuzun hangi bölümüne bakmalı"`) | `src/components/HelpCenter.tsx` + `src/lib/helpEntries.ts` (82 kayıt: çekirdek + 16 yönetim sekmesi + 4 sayfa) + `src/lib/helpCenter.ts` (bölüm/adım çözümlemesi). Her kayıt resimli anlatımın **var olan** bölümüne (`/resimlianlatim#bolum-<bölüm>`) ya da adımına (`#bolum-<bölüm>-adim-<sıra>`) gider; adım sırası başlıktan türetilir. Öne çıkan konular (`src/lib/guideStory.ts` `HELP_TOPICS`) ve ölçüm aracı ipuçları (`TOOL_HINTS`) aynı kayıttan gelir. `test:help-center` + `test:guide-coverage` hedeflerin gerçekliğini denetler; ayrıntı §17. |
| `/yonetim` | Yönetim | Kullanıcılar, roller, oturumlar/MFA, denetim kaydı, uyum listesi, **AI performans** — bu sekmede **duyarlılık/özgüllük/kesinlik** kartları, **yanlış pozitif listesi** (hekim gerekçesinin sınıfıyla: gerekçe yazılırken kural tabanlı sınıf önerilir, hekim seçer/değiştirir; seçim saklanır, panoda «öneri» etiketiyle ayırt edilir) ve **AI'nın kaçırdıkları** listesi, eşik önerisi tablosu (`GET /api/ai/feedback`, `src/lib/feedbackLoop.ts`). Duyarlılık/özgüllük **motor düzeyinde** hesaplanır; özgüllük "onaylı raporda bulgu yok" proxy'sidir ve kaynağı kartta yazılır. **Altın standart (patoloji/takip) verisi yoktur** — bu tablo hekimle uyumu gösterir, klinik doğrulama çalışması değildir. Uyuşmazlık kartındaki **«Model sahibi paketi (JSON)»** düğmesi sınıflı gerekçe özetini (hekim seçimi/öneri ayrımı) + kalibrasyonu tek dosyada indirir; üretim denetime sayaçlarla yazılır, kurumsuz kapsamda paket üretilmez. Aynı sekmede **güven kalibrasyonu** kartı vardır: ısotonik (PAV) eşleme, **ECE** ve kalite sınıfı, ortalama düzeltme, **kesinlik hedefli eşik önerisi** ve **"hekim incelesin" düşük güven kuyruğu** (`src/lib/calibration.ts`). Eşleme **örneklem-içidir**, `n<30` ise üretilmez ve skor düzeltilmeden gösterilir; ters (azalan) ilişkide eşleme reddedilir. Aynı sekmedeki **«Vaka karışımı standardizasyonu»** hesaplayıcısı sürüm başına tabaka dökümlerini (`{version, strata:[{key, n, value}]}` JSON'u; `weights` ile açık referans ağırlık da verilebilir) ortak ağırlıklarla karşılaştırır: ham farkla standardize fark yan yana yazılır — vaka karışımı değiştiyse ham sıralama yanıltır (örn. zor vakalar yeni sürümün örnekleminde ağırsa ham değer düşük görünür). Eksik tabakalı sürüm standardize edilmez, geçersiz girdi açıkça yazılır; hesap tarayıcıda yapılır, eşik hükmü vermez, klinik kanıt değildir. **Aynı standardizasyon değerlendirme geçmişine de gömülüdür:** `/api/ai/evaluate` ile koşulan gruplu değerlendirmeler tabaka dökümünü `ai_model_evals` geçmişine saklar; «Sürüm bazlı performans eşiği izleme» kartı sürüm başına **son** kaydın dökümünü havuzlanmış ağırlıklarla (duyarlılıkta pozitif, özgüllükte negatif sayıları) karşılaştırır ve ham/standardize değerleri yan yana gösterir. Döküm yalnız güvenilir (`reliable`) tabakalardan kurulur; dökümsüz sürüm standardize edilmeden gerekçesiyle listelenir. AUC standardize edilmez (rank istatistiğidir). Aynı sekmedeki **model kayıt defteri**nde aşama/trafik değişikliği dört göz onayı gerektirir ve talep **kurum kalite dosyası referansı** (örn. `QF-2026-014 Rev C`) olmadan açılmaz; referans talep, karar ve uygulama denetim kayıtlarında birlikte görünür. Alan öncesi açılmış referanssız talepler kuyrukta uyarıyla gösterilir — onayları, kararı veren yönetici onay anında referansı tamamlamadan uygulanmaz. Kayıt defteri **kurum başına kopya** tutar: «Kapsam» sütunundaki kurum etiketi sizin kopyanızdır, aynı ad+sürümdeki platform kaydını gölgeler; platform satırları kurum bağlamından değişmez, değişiklikler kopya olarak yazılır. Atama, geri alma ve koşu izleri de çağıran kurumun bağlamındadır. |
| `/tercihler` | Tercihler | Tema, açılış düzeni, pencere ön ayarı, klavye kısayolları. **Statik demoda da açılır** (seçimler tarayıcıda saklanır). |
| `/paketler` | Kurulum paketleri | Windows/Linux/macOS/Docker yolları ve dosya adları |
| `/ayna` | İkinci ekran | BroadcastChannel ile salt ayna; pencere adresi `basePath` ile üretilir (Pages demosunda `/ArenaViewer/ayna/`), el sıkışma (`hello`) ile sonradan açılan pencere künye+kesidi yeniden alır, «⟳ Yeniden iste» düğmesi vardır; statik demoda demo etiketiyle |
| `/gizlilik` | KVKK aydınlatma | Şablon metin |
| `/paylas/<token>` | Salt okunur paylaşım | Süre sınırlı bağlantı; her erişim denetlenir |
| `/giris` | Oturum | `AUTH_MODE=hesap` ise kurulum/giriş; MFA. Altında **Yardım / S.S.S.**, **🖼 Resimli anlatım** ve **📦 Kurulum** bağlantıları (giriş yapmadan ulaşılır) |

### Çalışma listesi görünümü hesabınızda

`📋 Liste` ile açılan çalışma listesinde **sekme** (Yerel/HBYS · AI Triaj · PACS · MWL),
**durum süzgeci**, **arama metni** ve MWL tarafında **modalite / yalnız açık işler**
seçimi hesabınıza yazılır (`/api/profile/preferences`, `worklist` anahtarı) ve 700 ms
sonra kaydedilir; başka cihazda açtığınızda aynı görünüm yüklenir («Görünüm
hesabınızdan yüklendi»). Kaydedilemezse (oturum yok/çevrimdışı) filtreler yine
çalışır, yalnız bu oturumda geçerli olduğu yazılır. **Hasta kimliği saklanmaz**;
arama metni sizin yazdığınız serbest metindir ve 80 karakterle sınırlanır.
**Sütun görünürlüğü henüz kişiselleştirilemez** (liste sütunları sabittir).

**Kohortlar (Çalışma Listesi → Kohort sekmesi):** modalite, gövde bölgesi, tarih aralığı,
çalışma/rapor durumu, triyaj ve kesit alt sınırlarıyla kuruma özel kohort tanımlanır;
kaydedilen kohorttan **CSV/JSON manifest** (hasta kimliği yok) ya da **DICOM ZIP** indirilir.
DICOM ZIP, PACS'ten (QIDO/WADO) çekilen görüntü örneklerini anonimleştirip (hasta adı/numarası
yok, UID'ler yeniden üretilmiştir) tek arşivde sunar; içinde manifest ve üretim bilgisi
(`EXPORT_INFO.txt`) bulunur. Sınırlar sıkıdır — en çok 25 çalışma / 250 örnek / 256 MB —
ve aşılanda kırpma **gizlenmez**, arşiv içinde gerekçesiyle yazılır. PACS yapılandırılmadıysa
DICOM ZIP açık hata verir (manifest yine çalışır). İndirme denetime yazılır.

### PACS'ten açma: hızlı (iskelet) açılış

PACS sekmesinden bir çalışma açıldığında görüntüleyici önce yalnız künye listesini
(QIDO) çeker, serilerin boş iskeletini kurar ve görüntüyü **indirme bitmeden** açar.
Pikseller dalgalar hâlinde dolar; sağ üstte «◉ Kesitler indiriliyor — X/N» rozeti
ilerlemeyi gösterir. Bu sırada ölçüm, anotasyon, cine, MPR, segmentasyon, analiz ve
dışa aktarım **kilitlidir** (eksik kesitle yanıltıcı sonuç üretilmemesi için).

**Çok kareli örnekler** (US cine, anjiyografi, PET gibi tek dosyada N kare taşıyan
DICOM'lar) iskelette **kare sayısı kadar kesit** kaplar: tek indirme kendi kesit
aralığını doldurur, kare sırası korunur. Böyle bir seride kesit sayısı örnek (dosya)
sayısından büyük olabilir. Kare sayısı dosyadan beklenenden az/çok gelirse yalnız
sığan kesitler dolar; kalan kesitler siyah kalır ve çalışma sonunda kaç kesidin
doldurulamadığı yazılır. Seri iskeleti bellek tavanını aştığında (çok kareli seriler
tavanı daha hızlı doldurur) o seri **gerekçesiyle** atlanır ve bildirilir. Tüm
kesitler inene kadar analiz/dışa aktarım kilitli kalır.

**Sıkıştırılmış çok kareli örnekler** (JPEG / JPEG 2000 / JPEG-LS / RLE aktarımı):
aktarım türü ve piksel bilgileri QIDO'dan gelirse örnek, tam dosya indirilmeden
**kare düzeyinde** çözülür — her kare ayrı istenir ve codec ile açılır; kare sayısı
tutmazsa ya da bir kare çözülemezse o kareler boş kalır (diğerleri dolar) ve hiçbiri
çözülemezse otomatik olarak tam indirme yoluna dönülür. Bu yol yalnız **monokrom**
çok kareli örneklerde kullanılır; renkli çok kareli ve tek kareli örnekler her
zaman tam indirme + codec yolundan geçer. QIDO bu alanları döndürmezse (sıkı
PACS) davranış değişmez.

### Şablon endikasyonları (yönetici)

**Yönetim → Şablon endikasyonları** sekmesi, kurumun kendi endikasyon etiketlerini yönetir
(`GET/POST/DELETE /api/templates/indications`, ayar anahtarı `template.indications[.<org>]`).
Her satır **modalite + gövde bölgesi (boş = genel) + endikasyon** taşır; ekleme/silme satır
bazındadır ve her yazma denetime `template.indications_save` olarak **sayı + modalite listesi**
halinde düşer (metinler denetime kopyalanmaz).

- Doğrulama **kırpmaz**: geçersiz modalite, boş etiket, 120 karakteri aşan endikasyon veya
  40 karakteri aşan bölge **400** döner; aynı kapsamda yinelenen giriş **409**; katalog
  en fazla **200** giriş tutar. Bozuk satırlar okuma sırasında atlanır ve panelde sayısı yazılır.
- Rapor penceresindeki öneri listesi katalogu **yerleşik önerilerden sonra, şablon verisinden
  önce** ve **bölgeye özel → modalite geneli → alfabetik** sırayla ekler; aynı metin (yazım/boşluk
  farkıyla) iki kez yazılmaz. Yerleşik öneriler silinemez.
- Bu etiketler **kurumun kendi metinleridir**; RSNA RadReport/ACR seçim listesi veya standart
  endikasyon sözlüğü değildir, klinik sınıflama üretmez.

### Kodlama (ICD-10) (yönetici)

**Yönetim → Kodlama (ICD-10)** sekmesi kurumun kodlama veritabanını yönetir
(`GET/PUT/POST/DELETE /api/templates/icd`, ayar anahtarı `template.icd[.<org>]`, yazma yalnız
radyolog/yönetici). İki bölüm vardır:

- **Kurum kodları:** ICD-10 kodu + Türkçe tanı etiketi + **düz metin** eşleme terimleri
  (virgülle, en çok 6 terim). Terimler regex değildir; Türkçe harf sınırıyla aranır. Rapor
  ekranındaki öneri listesinde kurum kodları ◆ ile **yerleşik eşlemeden önce** gelir; aynı kod
  iki kez yazılmaz ve kurumun yazımı korunur.
- **Kurum uygunluk kuralları:** modalite + gövde bölgesi (DICOM kodu, boş = genel) + endikasyon
  terimleri + **puan (1–9)** + gerekçe. Kurum kuralı eşleşirse puanda yerleşik kuraldan önce
  değerlendirilir: yüksek puan kazanır, eşitlikte **kurum kuralı** seçilir ve gerekçede
  «kurum kuralı» yazar. Eşleşme yoksa puan **`null`** döner — «0» ya da uydurma puan üretilmez.

Doğrulama **kırpmaz**: geçersiz ICD kodu, boş/uzun etiket, 1–9 dışı puan, terimsiz kayıt **400**
döner; aynı kod+etiket veya aynı kural **409**; sınır aşımı **400**. Bozuk satırlar okuma sırasında
atlanır ve panelde sayısı yazılır. Her yazma denetime `template.icd_save` olarak yalnız **sayı +
modalite** halinde düşer (kod/etiket metni denetime kopyalanmaz).

**İstem endikasyonu:** MWL yanıtındaki `0040,1002` (yoksa `0040,1400`, `0032,4000`) veya FHIR
`ServiceRequest.reasonCode`/`note` metni çalışma kaydına (`studies.indication`) yazılır. Çalışma listesindeki MWL sekmesinde satır başına
endikasyon ve **uygunluk puanı** görünür («Çalışmaya al» endikasyonu kayda işler). Çalışma
açıldığında klinik bilgi **boşsa** endikasyon oraya aktarılır (dolu alan ezilmez) ve rapor
ekranındaki uygunluk notu «Endikasyon kaynağı: istem formu (MWL/HBYS)» ile hesaplanır; hekim
kendi klinik bilgisini yazarsa o önceliklidir.

**Dürüst sınır:** ACR Appropriateness Criteria ve ICD-10 tam tabloları **lisanslıdır**; bu ekran
onları kopyalamaz, kurumun kendi kısa listesini tutar. Öneriler **kesin kodlama değildir**;
hekim onayı zorunludur ve basıda «yaklaşık eşleme» olarak etiketlenir. Faturalama/denetim
entegrasyonu yoktur.

### Dikte sözlüğü (yönetici, r-dictate)

**Yönetim → Dikte sözlüğü** sekmesi kurumun dikte düzeltme listesini yönetir
(`GET/PUT /api/dictate/dictionary`, ayar anahtarı `dictate.dict[.<org>]`; okuma her oturuma açık,
yazma yalnız radyolog/yönetici).

- **Neden:** tarayıcı konuşma tanıma motoru kuruma özgü kısaltmaları (hekim adları, protokol
  kısaltmaları, cihaz adları) tanımıyor; her hekim aynı düzeltmeyi elle yapıyordu.
- **Kurallar:** anahtar 2–40 karakter, karşılık ≤60, en çok 200 giriş. Yinelenen anahtar, aynı
  metin ve özel karakter **400** ile reddedilir; sessiz kırpma yoktur. Uzun anahtar önce uygulanır,
  Türkçe harf sınırına saygı duyar («BT» → «BTX» içinde yakalanmaz), İ/I/ı katlanır.
- **Satır işlemleri:** ekle, sil, süz. Uygulanma yeri dikteliğin **metin** katmanıdır: tarayıcıda
  dikte çıktısına, sunucuda `/api/reports/normalize` akışında temel normalizasyondan **sonra**.
- **Dışa aktarma:** «CSV indir» sözlüğün tamamını UTF-8 (BOM'lu, CRLF) CSV olarak indirir; dosya adı
  tarih taşır (`dikte-sozlugu-YYYY-AA-GG.csv`). Excel'de Türkçe karakterler bozulmaz.
- **İçe aktarma:** CSV/TSV (`yanlis,dogru` ya da `from,to`; ayırıcı `,`/`;`/sekme ilk satırdan
  sezilir, tırnak ve `""` kaçışı desteklenir) ve JSON (`[{from,to}]` ya da `{entries:[…]}`).
  Biçim dosya uzantısından değil **içerikten** sezilir. Doğrulama istemcide yeniden yazılmaz; aynı
  çekirdek kural hem ekranda hem uçta çalışır. Hatalı satırlar **dosyadaki satır numarasıyla**
  listelenir ve dosya reddedilirse sözlük **değişmez**. Bozuk kayıtlar okunurken atlanırsa panelde
  sayısı yazılır.
- **Denetim:** her yazma `dictate.dict_save` olarak yalnız **kapsam + giriş sayısı** ile düşer;
  girdi metinleri (kimlik taşıyabilir) denetim kaydına kopyalanmaz.

**Dürüst sınır:** bu bir **konuşma tanıma motoru değildir** — yalnız yazı düzeltmesidir; tanıma
hâlâ tarayıcı motoruna bağlıdır (sunucu ASR/Türkçe tıbbi akustik model yok). İçe aktarma
**birleştirmez**: dosya sözlüğün tamamı sayılır, dosyada olmayan mevcut girişler düşer — önce
«CSV indir» ile yedek alın. Dosya serbest metindir; içine hasta adı/numarası yazılırsa yazılım bunu
**tespit etmez**. Girdiler sürüm geçmişi tutmaz; eski hâle dönüş yalnız elde tutulan CSV yedeğiyle
olur.

### Kurum kısayol politikası (yönetici)

**Yönetim → Kurum politikası** sekmesinde, etkin kurumun **varsayılan** görüntüleyici kısayolları
tanımlanır (kesit ileri/geri, döndür, yatay/dikey çevir, anahtar kesit; eylem başına en çok 4 tuş,
boş alan «kısayol yok»). Çakışan tuş **kaydedilmez** (409).

- Politika **kilit değildir**: kullanıcı **Tercihler → Klavye kısayolları**'nda kendi atamasını
  kaydederse kişisel kayıt kazanır. Kişisel kaydı olmayan kullanıcılar (ve yeni hesaplar) bir
  sonraki açılışta kurum varsayılanlarını alır; Tercihler sayfasında kaynak **«kurum politikası»**
  olarak yazılır.
- **Politikayı sil** kişisel kayıtları silmez; kaydı olmayanları yerleşik varsayılana döndürür.
- Kapsam, oturumun **etkin kurumudur**. Kurum atanmamış hesaplarda (org boş) politika bu grup için
  geçerlidir ve panel bunu açıkça yazar. Statik demoda kurum deposu yoktur; bu sekme sunucu ister
  ve bunu söyler.
- Değişiklikler denetim kaydına (`admin.shortcut_policy`, silmede `admin.shortcut_policy.reset`)
  yalnız eylem adları ve sayaçlarla yazılır; tuş içerikleri denetime kopyalanmaz.

### Kurum görünüm politikası: tema, yazı tipi ve kontrast (yönetici, f-prefs)

Aynı **Yönetim → Kurum politikası** sekmesinde, kısayolların altında **«Kurum görünüm politikası»** kartı vardır.
Üç alan tanımlanır: **görünüm teması**, **yazı tipi ölçeği** (%100/%110/%125/%140) ve **bölgesel kontrast ölçeği**.

- Politika **varsayılandır**: kullanıcı bir alanı **Tercihler** sayfasında açıkça kaydettiyse onun seçimi geçerlidir.
  Hiç seçmemiş kullanıcıya (ve yeni hesaplara) kurum değeri uygulanır; Tercihler sayfasında alanın yanında
  **«kaynak: kurum»** yazar.
- **Kilit**: işaretlenen alan her zaman kurumdan gelir, kullanıcının kişisel kaydı o alanı **ezemez**.
  Kilitli alan Tercihler sayfasında **devre dışı** bırakılır ve nedeni yazılır; kullanıcı yine de kaydetmeye
  çalışırsa sunucu değeri kurum değerine döndürür ve **hangi alanların yok sayıldığını** söyler (sessiz yutma yok).
  Görüntüleyicinin üst çubuğundaki tema seçici de kilitliyse kapanır.
- Kilitli alanın kurum değeri olmak **zorundadır**; varsayılanı tanımlanmamış alan kilitlenemez
  (arayüz onay kutusunu kapatır, sunucu da 400 ile reddeder).
- **Politikayı sil** kişisel kayıtları silmez; kaydı olmayanları yerleşik varsayılana döndürür.
- Politika açılışta `/api/profile/display` üzerinden uygulanır; ilk boyama cihaz kopyasıyla başlar, sunucu
  yanıtı gelince politika devreye girer. Değişiklikler denetim kaydına (`admin.display_policy`, silmede
  `admin.display_policy.reset`) yalnız alan adları ve kilit listesiyle yazılır.
- **Dürüst sınır:** görünüm politikası arayüz metnini ilgilendirir; görüntü tuvali/ölçüm ölçeği değişmez.
  İşletim sistemi/monitör düzeyindeki erişilebilirlik ayarları (işletim sistemi kontrast teması, monitör
  renk profili) kapsam dışıdır.

### Model hizmet izi ve otomatik geri alma (a-modelops)

**Yönetim → AI performans** sekmesindeki **«Hizmet veren model · çıkarım izi»** kartı, kayıt
defterindeki A/B atamasının **gerçek çıkarım isteğine** bağlandığını gösterir.

- Atama **sunucuda** yapılır: `/api/analyze` istek geldiğinde kayıt defterinden o görevin aktif
  modelleri alınır, tohum **çalışma UID'si**dir. Aynı çalışma yeniden analiz edilirse **aynı sürüme**
  düşer; böylece A/B karşılaştırması kirlenmez. Yanıt `serving` alanıyla (ad, sürüm, kova, trafik)
  döner ve görüntüleyici akışında **«Hizmet veren model»** satırı olarak yazılır.
- **Görev anahtarı**: istemci `aiTask` gönderirse o kullanılır; göndermezse **motor adı**
  (`cv-heuristic`, `cxr-model`) görev sayılır. `no-model` ve `image-review` gerçek model
  çalıştırmadığı için **atama yapılmaz**; yanıt nedeni yazar (insan okumasına model atamak sahte iz olurdu).
- **Koşu izi** (`ai_model_run`) yalnız sunucu analizinde ve çalışma UID'siyle yazılır; aynı çalışma +
  görev + sürüm 24 saat içinde tekrar gelirse **yeni satır açılmaz**. Tarayıcı-içi (statik) demo
  sunucu kayıt defterini kullanmadığı için atama yapmaz ve bunu yazar.
- **Otomatik geri alma** (`POST /api/ai/registry/rollback`) gerçek veriden karar üretir: aynı görevde
  trafiği en yüksek aktif model **bazal**, ikinci aktif model **kanarya**dır; onay = çalışmanın **son
  raporu `onaylandi`** (raporu olmayan koşu onaysız sayılır). Karar `modelRollback` eşikleriyle
  verilir. Varsayılan **kuru çalıştırmadır**; `dryRun:false` ile **yalnız `geri-al`** uygulanır:
  kanarya trafiği 0'a iner, aşaması `aday` olur, gerekçe nota eklenir ve `model.auto_rollback`
  denetime yazılır. **Terfi otomatik değildir** (politika `minPromoteN` erişilemez kılar).
- **Dürüst sınırlar**: onay oranı **klinik doğruluk değildir**, vaka karışımı düzeltmesi yoktur,
  örneklem `50`nin altındaysa karar verilmez. Kayıt defteri ve geri alma ucu **platform genelidir**
  (kurum bazlı değil); bu yüzden uç yalnız yönetici oturumu veya `CRON_SECRET` ile açılır. Çıkarım
  tarayıcıda çalışabildiği için koşu sayısı sunucudan geçen analizlerle sınırlıdır.

### Yönetim → Entegrasyon: sonuç çekimi zamanlaması

`/yonetim` → **Entegrasyon** sekmesinin en üstündeki kart, HBYS/RIS sonuç çekimini
zamanlar: **açık/kapalı** ve **aralık (5–1440 dk)** kaydedilir, son turun sayaçları
(`kaç sonuç · kaç görev kapandı · kaç eşleşmedi`) ve **sonraki vade** gösterilir.
«Önizleme» kuyruğa yazmadan kaç sonuç çekileceğini söyler, «Şimdi çek» vadeyi
beklemeden çalıştırır. Zamanlayıcı sunucuda `POST /api/his/results/sweep` çağırır
(Bearer `CRON_SECRET` ya da radyolog/yönetici oturumu); FHIR adresi ve anahtarı
**sunucu ortamında** tanımlanır (`FHIR_URL`, `FHIR_TOKEN` ya da `FHIR_USER`+`FHIR_PASSWORD`).
Kurum başına `FHIR_URL_<KOD>` ailesi tanımlanırsa o kurum yalnız kendi değişkenlerini
kullanır; kart yapılandırma kaynağını (**kurum**) yazar.
FHIR yapılandırılmamışsa tur **503** döner ve eksik değişkenlerin **adlarını** yazar;
başarısız tur kaydedilir ve bir sonraki deneme aralık kadar bekler. Sonuç metni ve
hasta kimliği bu kartta/tur kaydında tutulmaz.

**Kapsam (d-followup kalanı):** aralık **kurum kapsamlıdır**
(`his.resultPullSchedule.<org>`); kaydetme oturumun **etkin kurumuna** yama yazar.
Kurum yaması yoksa **kurulum kaydı** (`his.resultPullSchedule`), o da yoksa varsayılan
(kapalı / 15 dk) geçerlidir ve kart hangi katmanın geçerli olduğunu yazar
(«kurum kaydı» / «kurulum kaydı» / «varsayılan»). Bozuk kurum kaydı **sessizce
yutulmaz**: nedeni kartta görünür ve üst katmana düşülür. «Kurulum varsayılanına dön»
kurum yamasını siler; yama yokken tekrar denemek **404** döner (sessiz başarı yok).
Son tur kaydı da kurum bazındadır — bir kurumun turu diğerinin vadesini ilerletmez.

**Zamanlayıcı (cron):** Bearer `CRON_SECRET` ile çağrıda kapsam `?org=` ya da gövdede
`org` ile verilir; verilmezse kurulum geneli çalışır. Tek çağrıda **tüm kapsamları**
dolaşmak için `{ "allOrgs": true }` gönderilir (kurulum + yaması olan kurumlar; yalnız
Bearer — oturum yolu kendi kurumuyla sınırlıdır, `403`). Kapsam dışı bir kurum için
kurum kodu en fazla 64 karakter olabilir; kontrol karakteri/taşma **400** döner.

**Dürüst sınır:** FHIR adresi ve anahtarı **kurulum ortamındadır** (sır veritabanına
yazılmaz) — yani tüm kurumlar aynı HBYS köprüsünü kullanır; kurum başına ayrı FHIR
kimliği bu sürümde yoktur.

#### FHIR girişi: sipariş ve **seri eşlemesi** (`e-fhir-in`)

FHIR girişi iki iş yapar:

| Ne | Uç | Ne yapar |
|---|---|---|
| Sipariş/çalışma | `POST /api/his/fhir`, `GET ?pull=ServiceRequest` | ServiceRequest/ImagingStudy → çalışma kaydı (`fhir` kaynaklı) |
| **Seri eşlemesi** | `GET /api/his/fhir/series?studyUid=…` | ImagingStudy'nin serilerini ve **WADO-RS kökünü** çözer |

Seri eşlemesi (`src/lib/fhirSeries.ts`):

- Her seri için `seriesUid`, DICOM seri numarası (`number` — **UID değildir**), modalite,
  açıklama, örnek sayısı ve örnek UID'leri okunur. `numberOfInstances` yoksa **null** döner (0 uydurulmaz).
- **UID uydurulmaz:** `series.uid` geçersizse seri «çekilemez» olarak işaretlenir ve gerekçesi yazılır;
  `numberOfInstances` ile örnek UID sayısı tutarsızsa uyarı verilir.
- **Endpoint güvenliği:** yalnız mutlak `http(s)` adres; `user:pass@`, `#fragment` ve diğer şemalar
  **reddedilir** (ImagingStudy içeriği dış kaynaklı veridir). Seriye özel endpoint çalışma düzeyini
  geçersiz kılar; endpoint yoksa yapılandırılmış PACS kökü kullanılacağı yazılır.
- Uç dönen kaynağın UID'sini istenen UID ile **doğrular** (yanlış tetkikin serileri gösterilmez),
  2 MB üstü yanıtı reddeder ve denetime yalnız **host** yazar (tam URL yazılmaz).
- `?modality=CT` yalnız o modalitedeki **çekilebilir** serileri süzer; eşleşme yoksa boş liste + gerekçe.
- Bu uç görüntüyü **indirmez**; nereden çekileceğini söyler. Gösterilen görüntünün doğru hasta olduğunu kanıtlamaz.

### Yönetim → İş akışı: RADPEER kalite toplantısı (konferans)

`/yonetim` → **İş akışı** sekmesindeki «İkinci okuma (RADPEER)» kartının altındaki
«Kalite toplantısı (konferans)» bölümü, ikinci okuma sonuçlarının **kurum
toplantısında** nasıl ele alındığını kaydeder.

1. **Toplantı oluştur:** başlık, tarih (YYYY-MM-DD), başkan ve katılımcılar (virgülle).
   Toplantı `Planlandı` durumunda açılır.
2. **Gündeme vaka ekle:** rapor numarası yazılır ya da «Kuyruktan doldur» ile son
   ikinci okuma vakalarından biri seçilir. Vaka **yalnız gerçek bir rapora**
   bağlanabilir; olmayan ya da başka kuruma ait rapor **400** döner, aynı rapor
   toplantıya iki kez eklenmez (toplantı başına en fazla 40 vaka).
   RADPEER puanı ve uyuşmazlık türü **sunucuda** son ikinci okuma kaydından çözülür —
   ekranda puan yazılmaz; ikinci okuma yoksa vaka **«puansız»** sayılır ve uydurulmaz.
3. **Karar ver:** `Tartışıldı`, `Eylem gerekli`, `Eğitim konusu`, `Klinik etki yok —
   kapatıldı`. **«Eylem»** kararı **sorumlu kişi + termin** (gerçek takvim günü)
   zorunlu kılar; termini geçen eylemler kartta **gecikmiş** sayılır (sistem eylemi
   kendiliğinden kapatmaz).
4. **Kapat / iptal:** «Yapıldı olarak kapat» en az bir vaka ister; «İptal» gerekçe
   ister. Her ikisi de **terminaldir**: yapılmış/iptal toplantı geri alınmaz, gündemi
   değişmez — düzeltme **yeni toplantıyla** kayda geçer.
5. **Tutanak:** toplantı yapıldıktan sonra da yazılabilir (iptal toplantıya yazılmaz).
   «Tutanak metnini kopyala» **kimliksiz** metni panoya verir: vaka sıra numarası,
   RADPEER puanı, karar, sorumlu ve termin yazılır; **rapor numarası ve vaka notu
   yazılmaz**. Kurumun kendi notu metnin sonunda açık bir «Kurum notu (hasta bilgisi
   içerebilir; paylaşmadan önce gözden geçirin)» başlığıyla eklenir.

Vaka notu yalnız bu ekranda görünür; tutanağa, dışa aktarıma ve denetim kaydına
girmez. Dürüst sınırlar: toplantı **takvim/davet entegrasyonu değildir** (davet
gönderilmez), dışa aktarım panoya kopyalanan **metin** ile sınırlıdır (DOCX/PDF
üretilmez) ve toplantı hatırlatma e-postası ayrı bir şablon değildir.

### Ekip çalışma etiketleri: filtre, rozet ve kurum sözlüğü (h-label)

Çalışma listesindeki 🏷 düğmesi bir çalışmaya **ekip etiketi** ekler/kaldırır
(tümör konseyi, ikinci okuma, acil, takip, eğitim, araştırma, kalite). Serbest
metin/not alanı yoktur — etiket hasta kimliği taşımaz. Her değişiklik
**append-only** geçmişe yazılır; sürüm numarası ve «kim ne zaman» listesi görünür.

- **Etikete göre süzgeç ve rozet:** listenin üstündeki «Etiket:» çubuğunda her
  etiketin **etkin çalışma sayısı** görünür; bir çipe basınca liste yalnız o
  etiketi taşıyan çalışmalara iner («Tümü» sıfırlar). Satırlarda en çok üç çip
  gösterilir, fazlası `+n` olur. Sayılar **kurum kapsamlıdır**; kaldırılmış
  etiket sayılmaz.
- **Kuruma özel etiket:** **Yönetim → İş akışı → «Ekip çalışma etiketleri»**
  kartında yeni etiket tanımlanır (ad, isteğe bağlı kimlik, renk). Kimlik Türkçe
  metinden üretilir (`Çocuk Nöro` → `cocuk-noro`), yerleşik kimlik/ad ile
  çakışamaz, kurum başına en fazla 20 etikettir.
- **Silme yok, emekliye ayırma var:** tanım silinirse geçmiş olaylar tanımsız
  kalırdı; bu yüzden «Emekliye ayır» yeni işaretlemede önerilmez ama **eski
  kayıtlar görünür kalır**. «Geri aç» yeniden kullanılabilir yapar; «Adı düzelt»
  kimliği değiştirmeden adı düzeltir.
- **Bildirim:** `acil` (yüksek önem) ve `ikinci okuma` (orta) etiketi
  eklendiğinde zil bildirimi yazılır ve tanımlı dış kanallara (e-posta/SMS/çağrı/
  webhook) iletilir. İleti **kimliksizdir**: etiket, modalite ve çalışma UID'si
  yazar; hasta adı/numarası ve serbest not yoktur. Çalışma UID'si yoksa bildirim
  yazılmaz; diğer etiketler (takip, eğitim, kurum etiketleri) yalnız geçmişe
  yazılır — bildirim gürültüsü üretmez.
- **Dürüst sınır:** etiketler **çalışma düzeyi** işaretlerdir; bölge/lezyon
  düzeyi etiketleme ve dış etiketleme platformu (MONAI Label) köprüsü yoktur;
  çalışma başına 500 olay sınırı vardır.

### Bölgesel yazı tipi/kontrast ölçeği ve kaydırmalı düzen seçici (i-mobile)

`🧰 Tercihler` → **Kullanıcı tercihleri** sayfasında iki yeni **bölgesel** ayar vardır;
ikisi de seçildiği anda uygulanır, «Kaydet» ile hesaba ve bu tarayıcıya yazılır:

| Ayar | Kademeler | Etkisi |
|---|---|---|
| **Yazı tipi ölçeği** | `%100` · `%110` · `%125` · `%140` | Kök yazı tipini büyütür; rem tabanlı tipografi ve boşluklar birlikte ölçeklenir (`src/lib/displayScale.ts`, `html[data-font-scale]`). |
| **Kontrast ölçeği** | `Normal` · `Etiketler belirgin` · `En belirgin` | Yalnız ikincil/etiket metin değişkenlerini (`--sl300…--sl600`) belirginleştirir (`html[data-contrast]`). |

- **Neden «bölgesel»:** görüntü tuvali (kesit, ölçüm çizgileri, DICOM yerleşimi) kendi
  piksel ölçüsüyle çizilir; ölçek büyütmek **tıbbi ölçümü değiştirmez**. `hc` (◐ Kontrast)
  ise tüm sayfalarda geçerli **tam** kontrast temasıdır ve bundan bağımsızdır.
- **Dürüst sınır:** px ile sabitlenmiş mikro etiketler (`text-[10px]`) bilinçli olarak
  sabit kalır — yalnız rem tabanlı metin/boşluk büyür; ölçek bir zoom değildir.
#### Çevrimdışı çalışma listesi kopyası ve kalan süre (i-mobile)

`Bölge 1` → **📋 Çalışma listesi** → `Yerel / HBYS` sekmesindeki **«çevrimdışı kopya»**
onay kutusu, listeyi bu cihaza **maskeli** olarak yazar (ad baş harf, hasta no son 2 harf/rakam;
seri açıklaması, görüntü, rapor metni ve çalışma UID'si saklanmaz). Önceki sürüm serbest seri
metni içerebildiğinden eski kopyalar yeni uygulama açıldığında silinir ve çevrimiçi yeniden oluşturulur.
Kopya anonim değildir: tarih, kayıt kimliği ve maskeli veriler cihazda şifresiz kalır. 24 saatlik
süre cihaz saatine göre **okuma sırasında** denetlenir; süre dolunca anında fiziksel silme garantisi
yoktur. Başarılı çıkış veya «kopyayı sil» cihaz kopyasını siler.

| Arayüz öğesi | Ne gösterir |
|---|---|
| `kalan 2 sa 05 dk` | Kopyanın süresi dolmadan önce **kalan süre**; son 2 saatte sarı ve «süre doluyor» notuyla. |
| `kopyanın süresi doldu` | Süre geçmiş: kayıt cihazdan silinmiştir, sunucuya bağlanınca tazelenir. |
| `kopyayı sil` | Kopyayı hemen siler (ayar açık kalır, sonraki yüklemede yeniden yazılır). |

- **Neden kalan süre:** süre dolduğunda liste sessizce kayboluyordu; kullanıcı «çevrimdışıyken
  elimde ne var» sorusunun yanıtını ancak ağ koptuğunda görüyordu. Sayaç 30 saniyede bir tazelenir.
- **Ayrı mesajlar:** «çevrimdışı kopya yok» ile «kopyanın süresi doldu» artık ayrı yazılır —
  ikincisi kopyanın **var olduğunu ve silindiğini** söyler, birincisi söylemez.
- **Dürüst sınır:** kalan süre cihaz saatiyle hesaplanır; saat geri alınırsa okuma sırasında kopya
  geçersiz sayılır ve silinir. Silme için uygulamanın çalışması ve depolamaya erişebilmesi gerekir;
  kapalı cihazlarda, eski sekmelerde veya yedeklerde otomatik imha garantisi yoktur. Kopya kullanıcı
  kimliğiyle anahtarlanır, kurum bazlı değildir; kurum değiştiren hesaplarda eski kurum kopyası
  çevrimdışı gösterilebilir. Sunucunun 401/403 yanıtı da ağ hatası gibi çevrimdışı yola düşebilir.
  Bu nedenle paylaşılan cihazlarda kopyayı kullanmayın; yetki iptali çevrimdışı doğrulanamaz.

- **Kaydırmalı düzen seçici:** iş istasyonunun üst çubuğunda açılır liste yerine 8 düğmeli
  yatay şerit vardır (`src/components/LayoutPicker.tsx`). Dokunmatikte şerit kayar,
  `aria-label` «2×2 — 4 panel» gibi panel sayısını söyler; ok tuşları döngüsel gezer.
  `prefers-reduced-motion` tercihinde kaydırma animasyonu kapanır.

### Bildirim teslim kuyruğu (a-notify)

Kritik bulgu bildirimi kanallarından biri (e-posta/SMS/çağrı/webhook) **başarısız olursa**
gönderim kaybolmaz: `/yonetim` → **Entegrasyon** sekmesindeki «Teslim kuyruğu» kartı
başarısız gönderimi saklar ve **30 sn → 2 dk → 10 dk** aralıklarla yeniden dener.
Dört başarısız denemeden sonra satır **ölü mektup** olarak işaretlenir (sessizce silinmez).

- Yeniden deneme `POST /api/notifications/outbox/retry` ile yapılır; uç `Bearer CRON_SECRET`
  ya da hesap modunda radyolog/yönetici oturumu ister, `dryRun` ile yalnız vade sayısını döner.
- Kartta **bekleyen / vadesi gelmiş / ölü mektup / teslim** sayıları, sonraki deneme zamanı ve
  kanal satırları (**maskeli** hedef sunucu adı, deneme sayısı, olay türü) görünür.
- Kuyruk **kimliksiz olay gövdesi** saklar (hasta adı/numarası yok); hedef adresin yolu ve
  sorgu parametreleri görünümde maskelenir, denetime yalnız sayaç ve kanal kimlikleri yazılır.
- Kuyruk en fazla 100 satır tutar; 7 günü geçen teslim edilmiş kayıtlar düşer (düşen sayısı yazılır).

#### Kuyruk turu kuralları — toplu içe aktarma ve PACS gönderimi ortak

İki kuyruk (**toplu içe aktarma** ve **PACS'a geri gönderim**) aynı tur döngüsünü kullanır
(`src/lib/queueRunner.ts`); kuyruğa özgü farklar politika nesnesiyle verilir:

| | Toplu içe aktarma | PACS gönderim kuyruğu |
|---|---|---|
| Yeniden deneme | 20 sn × 2ⁿ, tavan 10 dk | 30 sn × 2ⁿ, tavan 1 saat |
| Vazgeçme | 6. denemede | 8. denemede |
| Yeniden denenmez | geçersiz DICOM, içerik reddi, 4xx | içerik reddi (`0008,1198`), 4xx |

- Her ögenin kaderi üç durumdan biridir: **başarılı**, **yeniden denenecek**, **vazgeçildi**.
- **Vazgeçilen öge silinmez**: kuyrukta görünür kalır, deneme sayacı artmaz.
- Bir ögenin hatası turu **durdurmaz**; kalan ögeler işlenir.
- Duraklatma yalnız **öge sınırında** uygulanır: yarıda kalan öge için «işlendi» denmez,
  sonraki tura bırakılır.
- Çok worker'lı kurulumda sonucu yalnız **kilidi tutan** worker yazar; kilidi kaybeden
  turu durdurmaz ama o öge başarı sayılmaz.

### Resimli anlatım tam olarak nerede? (dört yer)

Kullanıcılar en çok bunu soruyor; bu yüzden sayfa **dört ayrı yerden** açılıyor:

| # | Yer | Ne görürsünüz |
|---|---|---|
| 1 | **Ana ekranın üst araç çubuğu** (sağ blok) | `🖼 Resimli anlatım` düğmesi — `⚙ Yönetim` ile `🧰 Tercihler` arasında |
| 2 | **Yardım / S.S.S.** (`/yardim`) | Sayfanın en üstünde «Resimli anlatım — adım adım, ekran görüntüleriyle» kartı + iki örnek görsel |
| 3 | **Tercihler** (`/tercihler`) | En altta «Yardım ve resimli anlatım» kutusu |
| 4 | **Giriş ekranı** (`/giris`) | Formun altında `🖼 Resimli anlatım` bağlantısı (oturum açmadan) |

Ek olarak **bağlamsal** giriş: ana araç çubuğundaki küçük **?** düğmesi doğrudan kılavuzun
«çalışma açma / AI» bölümüne atlar; **Yönetim** panelinin sağ üstünde `🖼 Kılavuz` vardır.

**Statik web demosunda da açılır:** `https://cehennemgibiyim.github.io/ArenaViewer/resimlianlatim/`
(sayfa tamamen statiktir; hiçbir API çağırmaz).

## 15. Durum şeridi

Alt şerit soldan sağa: `HAZIR` / `HAZIRLANIYOR…` / `ANALİZ: <aşama>` / `ANALİZ TAMAM — <motor>`;
varsa `<genişlik>×<yükseklik>` · `Ölçüm: N` · `★ N` · `Katman: N`;
en sağda `DEMO / ARAŞTIRMA — klinik karar için kullanılamaz` uyarısı ve
`Amaçlanan kullanım ve sürüm bilgisi` → **Hakkında** penceresi açan sürüm düğmesi.
Yardım / sık sorulan sorular için: **`/yardim`** (depodaki karşılığı [SSS.md](SSS.md)).

**Hakkında penceresi (`Hakkında ve amaçlanan kullanım`)** içeriği: üstte `Kopyala` (`Metni panoya kopyala` — metni panoya alır),
orada `ATIKVIEWER bir tıbbi cihaz değildir…` amber bandı, `Kullanıcılar`, `Amaçlanan kullanım`,
`Amaçlanmayan kullanımlar` (kırmızı), `Bilinen sınırlar` (amber) bölümleri, alt satırda düzenleme bilgisi ve **Yardım / S.S.S. →** bağlantısı (`/yardim`).

AI çalışanının sağlık durumu ana ekranda değil, **`/paketler`** sayfasındaki `AiWorkerStatus` kartında
gösterilir (model dosyaları ve worker erişilebilirliği).

## 16. Sorun giderme

- AI düğmeleri yanıt vermiyor → `curl http://127.0.0.1:8787/health`
- DICOM açılmıyor → dosya gerçekten DICOM mu; şifreli bölüm desteklenmez
- "worker: kapalı" uyarısı → `python ai-worker/server.py`

Ayrıntı: [KURULUM_VE_KULLANIM.md §6](KURULUM_VE_KULLANIM.md) · [WINDOWS_KURULUM.md](WINDOWS_KURULUM.md).

## 17. İpucu referansı (birebir)

### Bağlamsal yardım paneli (`?`)

Üst çubuktaki **?** düğmesi sağ tarafta **bağlamsal yardım** panelini açar (pencere değil, yan panel — görüntüleyici kullanılabilir kalır; `Esc` kapatır).
Panel, o an seçili ölçüm aracının ipucuyla eşleşen kaydı **öne alır**; her kayıt dört soruyu yanıtlar: *ne yapar*, *ne zaman kullanılır*, *hangi ekran öğesi* (bölge + düğme), *hangi belge/kod*.
Bağlantılar resimli anlatımın **var olan** bölümüne (`#bolum-<bölüm>`) veya adımına (`#bolum-<bölüm>-adim-<sıra>`) gider; olmayan bir çapa uydurulmaz (`tests/help-center.test.ts` bunu denetler).
Arama Türkçe küçük/büyük harf ve aksan bağımsızdır; alan süzgeci: Dosya · Görünüm · Ölçüm · AI · Rapor · Dışa aktarım · Ayarlar · Sistem. Cevap panelde yoksa panel `/yardim` ve bu kılavuza yönlendirir.
**Sağ panel sekmeleri:** Vision AI · Rapor · Ölçüm · DICOM · Geçmiş sekmelerinin **her biri** kendi kaydını (`panel-<sekme>`) ve çapasını (`data-help-id="panel-<sekme>"`) taşır; sekme düğmeleri açık sekmeyi `aria-current` ile de bildirir. Panelde açık sekmenin adı geçer ve "Ekranda göster" o sekmeyi vurgular.

**Şu an seçili:** panel açıldığında seçili öğe ayrı bir blokta yazar ("Şu an seçili: ölçüm aracı — Cobb") ve o aracın kaydı listenin **başına** alınır. Ölçüm aracı seçili değilse blok hiç çizilmez. Seçili araç için ayrı kayıt yoksa (ör. şemsiye bir kayda düşen araç) panel bunu açıkça söyler. Seçili araç arayüzde yalnız renkle değil `aria-current` ile de bildirilir.

**Öncelik:** aynı anda hem ölçüm aracı hem açık sekme seçiliyse panel **aracı** gösterir (kullanıcı o an onunla çalışıyor); araç seçili değilse sekme gösterilir (sıra tek yerde: `primarySelection`).

**Araç başına kayıt:** ölçüm çubuğundaki **16 aracın her biri** kendi kaydını (`olcum-<araç>`) ve kendi çapasını (`data-help-id="olcum-<araç>"`) taşır; böylece "Ekranda göster" yalnız o düğmeyi vurgular. Şemsiye kayıt (`olcum-araclari`) grubu temsil eder ve çubuktaki **tüm** araçları işaretler. Araç kayıtlarının metni bu tablodaki (Bölge 8) satırlardan türetilir; ikisi ayrışırsa `tests/help-highlight.test.ts` kırmızı olur.

**Ekranda göster:** kaydın `anchors` çapaları varsa kartta **◎ Ekranda göster** düğmesi çıkar. Düğme, o kayda karşılık gelen arayüz öğesini (`data-help-id`) sayfada arar, ~1,1 sn'lik bir çerçeveyle vurgular ve görünür alana kaydırır; vurgu 6 sn sonra ya da panel kapanınca kalkar (kalıcı iz yok). Öğe **o an ekranda değilse** panel bunu açıkça yazar ("şu an ekranda yok — ilgili seri/panel açılmamış olabilir") ve kılavuz bağlantısı geçerli kalır; uydurma bir öğe işaretlenmez. Vurgu yalnız `outline` çizer — odağı çalmaz, tıklamayı engellemez, `prefers-reduced-motion` açıkken animasyon yapmaz. Çapaların arayüzde gerçekten bulunduğunu `tests/help-highlight.test.ts` depo taramasıyla denetler.

**Modal içi öğeler:** bazı kayıtlar modal **içindeki** bir öğeyi gösterir (ör. doz panelinde «Kurum DRL'sine kaydet», segmentasyon editöründe fırça/ara doldurma/geri al). O durumda modal kapalıyken vurgu bulunamaz ve panel bunu dürüstçe söyler; kılavuz bağlantısı geçerli kalır.

**Modal açıkken:** bir pencere (modal) açıksa arkadaki düğmeler görünmez ve tıklanamaz olduğu için panel vurgu yapmaz; «Şu an bir pencere (modal) açık — kapatıp yeniden deneyin» der. Açık modalın kendi kökü de çapalıdır (ör. `nukleer-panel`), yani kayıt açık pencereyi de gösterebilir.

**Kart düzeyi çapalar:** yönetim ekranında üç kart tek tek gösterilebilir — **Sistem sağlığı** kartı (`kart-sistem-sagligi`, 12 kural + liveness/readiness, neyi *denetlemediği* yazılı), **Yedek doğrulama** kartı (`kart-yedek-tatbikat`, özet yeniden hesaplama + bellek içi geri yükleme provası) ve **denetim hash zinciri sonucu** şeridi (`kart-denetim-zinciri`, yalnız doğrulama çalıştırıldıktan sonra görünür). Sekme kaydı doğru sekmeyi, kart kaydı doğru kartı gösterir.

**Kılavuz görseli ↔ adım:** kaydın bağlandığı kılavuz adımının gerçek ekran görüntüsü varsa kartta **🖼 Bu adımın görseli** bağlantısı çıkar (aynı adım çapası; görseli olmayan adımda bağlantı basılmaz). Ters yönde `/resimlianlatim` adımları arayüzdeki karşılığını `?yardim=<çapa>` bağlantısıyla gösterir: görüntüleyici yardım panelini o öğe için açar (öğe yoksa ya da modal açıksa dürüstçe söyler). Ekran görüntüleri ayrıca bu belgedeki **bölge başlığını** taşır; şema/diyagramlara bölge yazılmaz.

**Sayfalarda da panel var (dock):** aynı panel `/yonetim`, `/tercihler`, `/yardim` ve `/resimlianlatim` sayfalarının üst şeridinde **?** düğmesiyle açılır (`src/components/HelpDock.tsx`; panelin kendisi tektir, kopya panel yoktur). Görüntüleyicide "şu an seçili" ölçüm aracından gelir; bu sayfalarda **sayfa bağlamından**: `/yonetim`'de açık sekme (ör. «Denetim kaydı»), diğerlerinde sayfanın kendi kaydı. Seçim yoksa panel "seçim yok" der. Yol eşlemesi tek kaynakta (`src/lib/helpDock.ts`) ve alt yolu (`/ArenaViewer/...`) korur.

**Yönetim sekmeleri:** 16 sekmenin her biri kendi kaydını (`yonetim-<sekme>`) ve çapasını (`data-help-id="yonetim-<sekme>"`) taşır; sekme listesi **tek kaynaktan** (`ADMIN_TABS`) gelir, `AdminPanel` listeyi elle yazmaz — ekrandaki sekme ile kayıt ayrışamaz (`tests/help-dock.test.ts`). Her sekme açıkken `aria-current` ile bildirilir.

**Planlı ama henüz çekilmemiş görsel:** adımda dosya adı **yer tutucu** olarak durur (yakalama planından gelir). Dosya `public/kilavuz/` altında yoksa kılavuz kırık görsel göstermez; «Görsel henüz çekilmedi — yakalama planı hazır» notunu basar. Dosya çekilip iki klasöre de konduğu an görsel kendiliğinden görünür (sayfa sunucu bileşeni, varlığı derleme anında denetler).

**Görseli olmayan adımlar (dürüst sınır):** planlı 11 ekran görüntüsünün tamamı **çekildi** (2026-12-31, CI iş akışı `.github/workflows/guide-screenshots.yml`; her kare gözle denetlendi) — artık adımda yer tutucu kalmadı. Görsel **uydurulmaz** (şema çizip «ekran görüntüsü» demek ya da başka ekranın fotoğrafını kullanmak yanlış düğmeye gönderir). Terminal/hata adımları (`AI worker (Python)`, `AI düğmeleri yanıt vermiyor`, `DICOM açılmıyor`) ekran görüntüsü **uydurulmadan** özgün SVG şemalarla temsil edilir (`sema-ai-worker.svg`, `sema-ai-dugmeler.svg`, `sema-dicom-acilmiyor.svg`); `UNPLANNED_STEPS` boştur ve `test:guide-screenshots` sessiz görselsiz adımı yakalar. Yeniden çekim: `src/lib/guideScreenshotPlan.ts` hangi adımın hangi ekranda çekileceğini tanımlar; betik `npm run guide:screenshots` otomatik hazırlıkla çeker, çapası ekranda görünür olmayan ya da hazırlığı tutmayan görseli **yazmaz**. Adım adım çekim listesi: `docs/KILAVUZ_GORSEL_CEKIMI.md`. `test:guide-images` görseli iki klasörde birden ister, `test:guide-screenshots` planın kılavuza ve çapalara bağlı kaldığını denetler.

Panel statik demoda da çalışır: içerik TS sabitidir, API/DB çağrısı yoktur; `NEXT_PUBLIC_BASE_PATH` alt yolu korunur.

`tests/guide-coverage.test.ts` bu tablonun kaynak dosyalardaki `title=` / `aria-label=` metinlerini içermesini zorunlu tutar.
Yeni statik ipucu eklenirse test düşer — bu davranış **bilinçlidir**.

- `Dosya yükleme ilerlemesi` · `Ana işlemler` · `Görüntü araçları` · `Seri listesi` · `Görüntüleme alanı` · `İnceleme paneli` · `Tema seç` · `Izgara düzeni` · `Izgara Düzeni` · `Pencere ön ayarı`
- `Arayüz paketini temiz biçimde yeniden yükle` · `Çalışma listesi / PACS` · `Görüntüleri şifreli olarak sunucuya kaydet` · `Seri listesini göster/gizle` · `AI, rapor, ölçüm ve DICOM panelini göster/gizle`
- `Hanging protocol: modaliteye göre otomatik düzen` · `Özel Asma Protokolü Kuralları Editörü` · `Paneller arası kesit senkronu (anatomik konuma göre)` · `Görünüm kilidi (zoom + kaydır): ana panel ve önceki tetkik paneli aynı görünümü paylaşır; iki tarafta da değiştirilebilir`
- `Çok düzlemli yeniden kesit: aksiyel, koronal, sagittal ve MIP` · `3B hacim görünümünü doğrudan aç (WebGL2 gerekir)` · `Geçerli kesiti PNG kaydet` · `Anonimleştirilmiş DICOM (ZIP)` · `Nodül takibi: ölçüm özeti ve tahmini hacim ikilenme süresi (otomatik öneriler kapalı)` · `Segmentasyon editörü: fırça/silgi, eşik dolgusu, bölge büyütme, hacim (mL); geometri doğrulanırsa SEG/RTSTRUCT indirme, PACS gönderimi kapalı` · `Tam ekran`
- `DICOMweb STOW-RS ile depolanmış çalışmaya gelen yeni XA/US örneklerini ~2 sn'de bir yokla ve açık seriye ekle. DIMSE C-STORE değildir; modalite/ağ geçidi STOW-RS POST kullanmalıdır.`
- `Windows · Linux · macOS kurulum paketleri ve dosya yolları` · `Kullanıcı tercihleri (düzen, pencere ön ayarı, otomatik protokol)` · `Oturumu kapat` · `Rapor imzasında görünecek hekim adı — düzenlemek için tıklayın`
- `MSK ölçüm protokolleri: adlandırılmış noktalar, ölçümler ve aralık yorumu (ölçüm yardımcısı)` · `Nükleer tıp: eşik tabanlı MTV/SUVpeak ve TIC (zaman-aktivite) sınıflandırması` · `Hakkında: amaçlanan kullanım, amaçlanmayan kullanımlar, sınırlar ve sürüm bilgisi` · `ROI tabanlı TIC: aynı bölgeyi dinamik serilerde ölç, wash-out/plato/progresif sınıfla` · `Diz MR segmentasyonu: menisküs/kıkırdak/kemik (nnU-Net, MIT, araştırma amaçlı — yırtık tanısı konmaz)` · `Akciğer kantitasyonu: LAA-950, ortalama HU, PD15, hacim ve kesit dağılımı (kural tabanlı)` · `Koroner kalsiyum: piksellerden eşik + bağlantı analiziyle Agatston (ROI kutulu, model değil)`
- `Bağlamsal yardım: ekrandaki düğme ne yapar, kılavuzun hangi bölümüne bakmalı` · `Bağlamsal yardım (?) paneli`
- `Yüksek kontrast teması (ikincil metinleri AA eşiğine çıkarır)` · `DICOM Katmanlarını (6000-601e) Göster/Gizle` · `Çapraz referans çizgileri: diğer panellerin kesit düzlemlerini bu görüntüde çizgi olarak göster` · `Anahtar kesit ekle (K)`
- `Amaçlanan kullanım ve sürüm bilgisi` · `Skor−eşik mesafesine göre belirsizlik bandı; kalibrasyon değildir.` · `Diz MR segmentasyonu`
