# ATIKVIEWER — Vision AI Radyoloji İstasyonu

> ⚠️ **Araştırma / demo yazılımıdır; klinik karar için kullanılamaz.**
> Yapay zekâ çıktıları taslak niteliğindedir ve hekim onayı gerektirir.

ATIKVIEWER; DICOM görüntüleme, kesit kesit yapay zekâ destekli inceleme ve
yapısal radyoloji raporu üretimini tek ekranda toplayan, Next.js (App Router) +
PostgreSQL (Drizzle ORM) tabanlı bir radyoloji iş istasyonudur.

## Özellikler

- **DICOM görüntüleyici:** klasör/dosya/ZIP içe aktarma, sürükle-bırak, pencere/seviye
  (WL/WW + BT hazır ayarları), yakınlaştırma, kaydırma, döndürme, ters çevirme, cine
- **GPU pencereleme (büyük görüntüler):** ≥1 MP gri kesitlerde doku bir kez WebGL2'ye
  yüklenir (Int16→R16I, Uint16→R16UI, Float32→R32F — kayıpsız), WL/WW/invert yalnız
  uniform güncellemesi olur; shader CPU LUT'u ile **birebir** aynı gri seviyeyi verir
  (`tests/gpu-window.test.ts`). Bağlam kaybı, doku sınırı aşımı veya renkli seride
  sessizce CPU yoluna döner — davranış değişmez (`src/lib/gpuWindow.ts`).
- **Pencereleme hızı — ölçülmüş (v-perf):** CPU yolu tek geçişli LUT kullanır;
  kazanım **ölçülür**, varsayılmaz. `npm run bench:window` (bu sandbox, tek iş
  parçacığı, 3–30 tur ortalaması, gerçekçi ±1000 HU verisi):

  | Boyut | eski döngü | LUT (önbellek) | kazanç | gri fark |
  |---|---|---|---|---|
  | 512² (0,26 MP) | 3,20 ms | 1,51 ms | 2,1× | 1 |
  | 2048² (4,19 MP) | 43,70 ms | 27,45 ms | 1,6× | 1 |
  | 4096² (16,78 MP) | 210,19 ms | 127,06 ms | 1,7× | 1 |

  Gri farkı 1 (yuvarlama) — hız iddiası doğruluk testiyle birlikte verilir.
  `worker (tahmin)` satırı piksel→RGBA dönüşümünün ayrı iş parçacığına taşınmış
  hâli **artı kopyalama** maliyetidir (1,4–1,8×): toplam süre her zaman kısalmez,
  kazanç **ana iş parçacığının boşalması**dır (kare düşmesini önleyen şey bu).
  **Dürüst sınır:** bu sayılar tek bir sandbox CPU'sunda ölçüldü; tarayıcı
  worker'ı, GPU doku atlası ve gerçek PACS örnekleri bu ortamda ölçülemedi.
  Ölçüm **bütçe testiyle** kilitli: LUT yolu 2 MP'de eski döngüden en az 1,25×
  hızlı olmalı ve gri farkı ≤1 kalmalı (`tests/perf-budget.test.ts`) — donanım
  değişip kazanım kaybolursa test kırmızıya döner. **Gürültü notu:** ilk sürüm
  3 koşunun en iyisini kullanıyordu ve paylaşımlı CI makinesinde tek ölçüm
  1,18× çıkıp bütçeyi düşürdü; aynı kod 5 koşuda 1,31–1,65× veriyordu
  (regresyon yok, CPU çekişmesi var). Tur sayısı 5'e çıkarıldı ve eşiğin altında
  kalan tek ölçüm bir kez yeniden ölçülür — bütçe gerçek kayıpta hâlâ kırmızı.
- **İnme — gecikme düzeltmeli perfüzyon (a-stroke):** Kesilmiş SVD,
  doku eğrisi arter giriş fonksiyonuna (AIF) göre geciktiğinde yanlıdır: CBF
  olduğundan **düşük**, CBV/MTT **yüksek** çıkar — inme triyajında penumbra'yı
  core gibi gösterebilir. `src/lib/ctp.ts` artık çözmeden önce gecikmeyi
  kestirip doku eğrisini hizalar (`delayCorrection`, varsayılan açık).

  Sentetik doğrulama (aynı şekilli doku, bilinen gecikme):

  | Gecikme | Düzeltme KAPALI | Düzeltme AÇIK |
  |---|---|---|
  | 0 sn | CBF 0,300 · MTT 1,0 | CBF 0,300 · MTT 1,0 |
  | 2 sn | CBF 0,131 · MTT 11,1 | CBF 0,300 · MTT 1,0 |
  | 4 sn | CBF 0,128 · MTT 9,6 | CBF 0,300 · MTT 1,0 |
  | 6 sn | CBF 0,128 · MTT 9,6 | CBF 0,300 · MTT 1,0 |

  Kestirilen gecikme sonuçta `delaySec` olarak raporlanır ve Tmax'a geri
  eklenir (düzeltme Tmax'ı yapay olarak sıfırlamaz). **Dağılma kapısı:** doku
  eğrisi AIF'ten ≥1,25× genişse (MTT büyük) kayma ile genişleme birbirine
  karışır; bu rejimde düzeltme **uygulanmaz** — ölçüldü: genişlik oranı 1,0'da
  kaydırma MTT'yi korur, 1,4–1,9'da bozar (4,5→1,5). Sessizce yanlış kaydırma
  yapmak yerine değerler rölatif bırakılır.

  **Güvenlik düzeltmesi:** ρ·k_Hct çarpanının mutlak mL/100 g/dk dönüşümü
  doğrulanmamıştı; artık mutlak değer üretilmez (`null`). Tek doku + AIF içeren
  `ctpSummary` normal doku referansı olmadan core/penumbra kararı vermez, CSV
  «belirlenemedi» yazar. Çok bölgeli analiz sıfır/geçersiz referansı reddeder;
  bölgesel/harita analizleri ayrı heuristiklerdir.
  Tüm doğrulama sentetiktir; gerçek CTP veya klinik performans doğrulanmadı.
  Test: `npm run test:ctp-delay` ve `npm run test:ctp-safety`.
- **Lisans beyanlı şablon paketleri (r-template):** `SEED` içindeki 42 tohum
  şablon **bizim yazdığımız** başlangıç metinleridir; RSNA RadReport / ACR şablonu
  değildir. Bu paketlerin içeriği **lisanslıdır** ve depoya **gömülemez** —
  yazılım paketi dağıtmaz, kurum kendi lisanslı kopyasını yükler
  (Yönetim → **Şablon paketleri**, `src/lib/templatePackages.ts`).

  Kurallar:
  - **Fail-closed:** `rsna-radreport` / `acr` kaynaklı paket, geçerli beyan
    seçilmeden **yüklenmez** (403). «Lisans gerekmez» ve SNOMED-only beyanlar
    lisanslı pakette **kabul edilmez** (beyan paketle çelişemez).
  - **Sessiz kayıp yok:** boş ad/modalite/bölge/gövde, 500'den fazla satır,
    yinelenen ad (Türkçe harf duyarsız) ve kurumdaki tohumla çakışan ad
    **satır numarasıyla** reddedilir; kırpma/atlama yapılmaz.
  - **Köken izi:** her paket `id/source/version` taşır; satırlar **negatif id** ile
    şablon kütüphanesine katılır (`GET /api/templates`), paket geri çekilince
    birlikte düşer. Dipnot: kaynak + kimlik + sürüm + beyan.
  - **Denetime yalnız sayılar** yazılır (`template.package_import` /
    `template.package_remove`): paket kimliği, kaynak, sürüm, satır sayısı, beyan
    türü — **şablon metni denetime girmez**. `GET` yanıtı da metin döndürmez.

  **Dürüst sınır:** yazılım kurumun lisans sözleşmesini **doğrulamaz**; beyan
  kaydedilir, sorumluluk kurumdadır. RadReport şeması birebir dönüştürülmez
  (paket bu satır şemasına çevrilmiş gelmelidir). Paket içeriğinin klinik
  doğruluğu doğrulanmaz; şablonlar hekimin üzerinden geçireceği başlangıç
  metinleridir. Test fixture'ı **kurgusaldır** — depoda lisanslı içerik yoktur
  (`tests/template-packages.test.ts` bunu da denetler). Test:
  `npm run test:template-packages`.
- **Üslup skorunun doğrulanması — skorun kaliteyle ilişkisi (r-genai):** Taslak
  üslup skoru (`styleMatch`) yüksek çıkabilir ama tıbbi anlam tersine dönmüş
  olabilir. `src/lib/styleMatchValidation.ts` skoru **değiştirmeden** bilinen
  bozulmalara karşı sınar ve **duyarsız olduğu yerleri söyler**.

  Kurgusal fixture üzerinde ölçülen (`tests/fixtures/style/kurgusal-ctp.json`):

  | Sonda | Skor | Değişim | Sonuç |
  |---|---|---|---|
  | taban (doğru) | 94 | — | — |
  | olumsuzlama tersine (`saptanmamıştır`→`saptanmıştır`) | 82 | **−12** | eşiği geçer |
  | uydurma 42 mm kitle ekleme | 89 | **−5** | uydurmaya büyük ölçüde **duyarsız** |
  | bulgu çıkarma | 82 | −12 | eksikliği cezalandırır |
  | **yalnız biçim** (nokta→noktalı virgül) | 77 | **−17** | **kararsız** |

  **Bulgular gizlenmiyor:** Skor yalnız biçim değişikliğinde (−17) anlamın tersine
  dönmesinden (−12) **daha çok** sarsılıyor; uydurulmuş bir kitle yalnız −5
  oynatıyor. Yani yüksek skor «iyi rapor» anlamına gelmez — arayüz bunu uyarı
  satırı olarak basar (`style-validation`, duyarsızlıkta amber ton). Denetime
  yalnız sayı + tür listesi yazılır (`validationAudit`), metin yazılmaz.
  Ölçüm yapılamıyorsa skor **uydurulmaz** (`null`).

  **Dürüst sınır:** Bu **insan değerlendirmesinin yerine geçmez**. Sondalar
  kurgusaldır; klinik yeterlilik, üslup tercihi ve tanı uygunluğu ölçülmez.
  Yapılan şey mekanik **duyarlılık ölçümüdür**, bağımsız/kör insan
  değerlendirmesi ve fine-tune kurumda sürer. Test: `npm run test:style-validation`.
- **Gerçek codec desteği:** JPEG, JPEG Lossless, 12-bit JPEG Extended, JPEG 2000,
  HTJ2K, JPEG-LS, RLE, Deflated, Big Endian (WASM + JS çözücüler)
- **Fotometrik yorumlar:** MONOCHROME1/2, RGB, YBR, PALETTE COLOR; DICOM Overlay
  (60xx) ve GSPS sunum durumları
- **Özel nesneler:** DICOM SR (yapısal rapor), Encapsulated PDF, 12-derivasyonlu EKG
- **MPR:** axial/koronal/sagital yeniden kesit; kalın kesitte ortalama/MIP/MinIP;
  oblik (eğimli) MPR ve WebGL 3B hacim. Kesit konumu kaydı (IPP) varsa koronal/sagital
  gerçek hasta geometrisinden, ölçek kayması olmadan örneklenir (`src/lib/mpr.ts` +
  `VolumeView`). Kaynak seri salt okunur tutulur.
- **Segmentasyondan 3B yüzey (STL):** Segmentasyon düzenleyicisinde çizilen maske
  `src/lib/segSurface.ts` ile yüzeye çevrilir; eşik yoluyla **aynı** marching
  tetrahedra çekirdeği kullanılır (geometri/normal yönü aynı). Maske boyutu seriyle
  uyuşmazsa açık hata verilir, boş maske boş yüzey döner; STL indirme menüsünde
  «Kaynak: Segmentasyon maskesi» seçilir. Test: `test:segsurface` (12 assert:
  konum/hacim hizası, anizotropik kesit, kaba örnekleme, boyut uyuşmazlığı,
  maske↔eşik eşdeğerliği).
- **Önceki tetkik karşılaştırması + görsel hizalama:** Geçmiş çalışma ikinci panele
  anatomik senkronla (IPP/kesit konumu) açılır; bulgu kartında çap/hacim farkı
  yazılır. Önceki seri panelde seçilince hizalama **otomatik** denenir (`Oto` ile
  kapatılır); 🎯 **Hizala** yeniden çalıştırır. Normalize çapraz korelasyonla
  **öteleme + izotropik ölçek + küçük düzlem içi döndürme (±12°)** kestirilir;
  Δx/Δy/ölçek/döndürme/skor gösterilir, skor < 0,55 ise sonuç "güvenilir değil"
  sayılır ve uygulanmaz. Döndürme yalnız görüntü katmanına uygulanır — ölçüm
  koordinatları değişmez (`src/lib/registration.ts`). Elastik/deformable kayıt ve
  3B hacim hizalaması yoktur.
- **Takip görevleri:** Onaylı raporun önerisi göreve dönüşür; sonuç tarihine göre
  **geciken / bugün / yaklaşan (14 gün) / ileri / tarihsiz** kovaları, öncelik
  sıralaması, görev tarihçesi CSV'si ve HBYS/RIS **iade eşleme** (rapor kimliği →
  çalışma UID → tek aday; belirsizse eşleşmez) + sonuçla kapatma.
- **Kritik sonuç kapanışı:** Önem derecesine göre süre politikası (kritik 15 dk
  alınma / 30 dk eskalasyon), süresi dolan bildirim için **ikinci hekim / sorumlu
  uzman / kurum nöbeti** eskalasyonu ve 15 dk'lık hatırlatma; her adım denetim
  izine yazılır. 🔔 panelinde süre etiketi ve "⏱ Süre taraması" düğmesi.
- **Akciğer kantitasyonu:** Araç çubuğu → 🫁 Akciğer (CT): LAA-950 (emfizem
  oranı), ortalama HU, PD15, tahmini hacim ve **kesit dağılım profili**. Gövde
  dışı hava dışlanır; lob/fissür ayrımı yoktur, DSBG ile birlikte değerlendirilir.
- **Koroner kalsiyum piksel taraması (a-calcium):** Araç çubuğu → 🫀 Kalsiyum
  (CT). `src/lib/calciumDetect.ts` serinin **gerçek piksellerinde** çalışır:
  ≥130 HU eşiği, 8-komşuluk bağlantı analizi, 1 mm² altı gürültünün ve kenar
  şeridine değen (kaburga/kemik varsayımı) odakların dışlanması. Her odak için
  alan (mm²), tepe HU, Agatston ağırlığı ve skor üretilir; toplam skor
  `structuredReport.agatston()` ile **aynı** kategori/öneri eşiklerinden geçer.
  Damar ataması kullanıcının çizdiği in-plane **ROI kutusundan** gelir (LM/LAD/
  LCx/RCA veya ROI'siz "diger"), sonuç rapora tek satır olarak eklenebilir.
  `test:calcium-detect` (67 assert) + `test:ui-smoke` panel kontrolü. **Sınır:**
  eğitilmiş segmentasyon modeli, damar merkez çizgisi takibi ve **DEXA
  korelasyonu YOK**; skor kesit kalınlığına duyarlıdır, kontrastlı serilerde
  kullanılmaz. Kaburga-kemik ayrımı yapılmadığı için kenar marjı sezgiseldir.
- **Fotometrik yorum (`f-pixel`):** `src/lib/photometric.ts` — MONOCHROME1 ters
  çevirme (tek sabit, tip korunur), RGB 8/16-bit, **Planar Configuration 1**,
  YBR_FULL, **native 4:2:2 / 4:2:0** açma, **PALETTE COLOR** (ikili US tanımlayıcı,
  8/16-bit LUT, `firstMapped`), çok kareli renkli seriler; çıktı 32-bit RGBA
  (`rgbaSlices`) ve görüntüleyicide fotometri rozeti. **Nadir YBR türevleri:**
  YBR_RCT (dönüştürülebilir) ve YBR_ICT (BT.709) tanıma + `rctToRgb`/`ictToRgb`
  matrisleri `colorToRgba` tarafından yönlendiriliyor. **Segmentli palet LUT**
  (0028,1221–1223, DICOM C.7.9.2 opcode akışı) çözülür: kesikli/doğrusal/dolaylı
  segmentler, 8-bit bayt ve 16-bit sözcük akışı; kesik veri `problem` alanıyla
  raporlanır (`LUT eksik: n/m`), sessizce «doğru» sayılmaz. **Renk haritası
  denetimi:** `colorMapInfo()` hangi yol/matris, `paletteLutInfo()` LUT özeti
  (bit, giriş, ilk eşlenen, segment, boş giriş), `paletteCoverage()` gerçek
  kullanım (indeks aralığı, aralık dışı piksel, karşılığı boş indeks) verir;
  sağ panelin **DICOM** sekmesindeki *Renk haritası denetimi* kartı bunları ve
  **pencerenin neden uygulanmadığını** gösterir (renkli seride WL/WW yerine RGBA
  doğrudan çizilir). Demo: Çalışma Listesi → **Güç Doppler (palet LUT)**.
  40 birim + 37 renk haritası + 34 segmentli palet + 16 kart sözleşmesi + 45
  uçtan uca DICOM testi (`test:photometric`, `test:photometric-e2e`,
  `test:photometric-colormap`, `test:photometric-segmented`,
  `test:color-map-panel`).
  **Sıkıştırılmamış renkli çerçeveler Web Worker'da çözülür** (`colorDecode.ts`
  saf çekirdek + `colorWorker.ts`): 4:2:2/4:2:0 yukarı örnekleme, planar
  birleştirme, YBR→RGB, 16-bit endian ve **PALETTE COLOR** (8/16-bit LUT,
  `firstMapped` kayması, `bitsStored` maskeleme) ana iş parçacığını meşgul
  etmez; LUT yoksa/kapsam dışıysa eşzamanlı yola düşer. Palet RGBA'sı
  `paletteToRgba`, gri değeri `toPixels` ile birebir aynıdır. Bit eşdeğerliği
  `test:color-worker` (54) ve uçtan uca `test:color-decode-e2e` (26) ile sabit.
- **Kıyaslama tablosu ve kaynak politikası (`/kiyaslama`):** tablodaki durumlar
  `src/lib/gapAnalysis.ts` + `gapProgress` üzerinden **kodla senkron** hesaplanır
  (sayfada sabit yüzde yok). Her satırın dayanağı `src/lib/gapSources.ts` kayıt
  defterinde: piyasa iddiaları üretici sitesi/dokümantasyon/standarda, "bizde şu an"
  ifadeleri ise **gerçek dosya yollarına** bağlıdır. `npm run test:gap-sources`
  dosyaların varlığını dosya sisteminden doğrular; doğrulanmamış kaynaklar tabloda
  ⚠ ile işaretlenir. Adresler `npm run verify:sources` ile (ağ erişimiyle) yeniden
  kontrol edilebilir.
- **ROI tabanlı TIC (`v-fusion`):** araç çubuğu → **📈 TIC**. Çizilen ROI (dikdörtgen/
  elips/poligon) aynı çerçevedeki dinamik serilerin konumla eşlenen kesitlerine
  uygulanır; zaman ekseni Series/Acquisition Time farkıdır. Eğri **wash-out (Tip 3) /
  plato (Tip 2) / progresif (Tip 1)** olarak sınıflanır, faz tablosu + CSV + özet satırı
  üretilir. Zaman etiketi yoksa yalnız faz sırası gösterilir ve sınıflama yapılmaz.
  `test:tic-roi` (37 assert).
- **Füzyon hizalaması (katı + elastik):** PET/BT bindirmesinde kesit içi **öteleme +
  dönme + ölçek**; «Otomatik hizala (NCC)» kabadan inceye tarama yapar, kaydırıcılarla
  elle ince ayar yapılır. Ardından **«Elastik hizala»** (`src/lib/fusionDeform.ts`)
  7×7 düğümlü yer değiştirme alanını kabadan inceye **blok eşleme + Gauss
  düzleştirmesi** ile kestirir (en çok 12 px); her tarama turu kademe skoruyla kabul
  edilir ve **kazanç yoksa alan sıfırlanır**, böylece bindirme kötüleşmez. Panelde
  NCC öncesi→sonrası ile ortalama/en çok kayma yazılır; katı parametre değişince
  elastik alan sıfırlanır (bayat alan uygulanmaz). `test:fusion-rigid` (36) +
  `test:fusion-deform` (50). **Sınır:** 2B kesit içi; kesitler arası (z) kayma, 3B
  hacim kaydı, simetrik kayıt ve çok modaliteli (BT↔MR) MI metriği yoktur. Sonuç
  tanı aracı değildir, görsel doğrulama gerekir.
- **AI ↔ hekim uyuşmazlık panosu:** Yönetim → Yapay Zeka sekmesinde kategori bazlı
  karar/ret/düzenleme sayıları, **uyuşmazlık oranı** ve hekimlerin yazdığı
  **gerekçe metinleri** (`src/lib/aiDisagreement.ts`). Oran yalnız hekim
  kararlarına dayanır — duyarlılık/özgüllük değildir.
- **İkinci okuma (RADPEER):** rapor ekranındaki uyum kaydına ek olarak Yönetim →
  İş akışı'nda **RADPEER panosu**: deterministik **örneklem** (oran ayarlanabilir,
  varsayılan %5), hedef takibi (beklenen/kalan), uyum oranı, puan dağılımı,
  uyuşmazlık türleri, hekim başına uyumsuzluk ve takip listesi.
- **RADPEER kalite toplantısı (konferans):** aynı kartın altında kurum toplantı
  kaydı: gündeme **yalnız gerçek rapora** bağlı vakalar eklenir (RADPEER puanı ve
  uyuşmazlık türü sunucuda son ikinci okuma kaydından çözülür; ikinci okuma yoksa
  vaka «puansız» sayılır), vaka kararı **tartışıldı / eylem / eğitim / kapatıldı**
  ve «eylem» kararı **sorumlu + termin** zorunlu kılar. Durum geçişi monotondur
  (`planlandı → yapıldı | iptal`; yapılmış/iptal toplantı geri alınmaz — düzeltme
  yeni toplantıyla). **Tutanak metni kimliksizdir:** karar/sorumlu/termin yazar,
  **rapor numarası ve vaka notu yazmaz**; kurumun kendi notu ayrı «hasta bilgisi
  içerebilir» başlığıyla eklenir ve panoya kopyalanır (`src/lib/peerConference.ts`,
  `/api/reports/peer-conferences`). Kalan sınır: takvim/davet entegrasyonu ve
  DOCX/PDF çıktısı yok.
- **Ekip çalışma etiketleri (h-label):** çalışma listesi satırındaki 🏷 ile yedi
  yerleşik etiket (tümör konseyi, ikinci okuma, acil, takip, eğitim, araştırma,
  kalite) işaretlenir; kayıt **append-only** (ekleme/kaldırma olayı silinmez,
  «kim ne zaman» görünür). İş listesinde **etikete göre süzgeç** ve satır
  rozetleri vardır; sayaçlar etkin etiketler üzerinden **kurum kapsamlı** sayılır.
  Yönetici **kuruma özel etiket** tanımlar (kimlik Türkçe metinden slug; kurum
  başına 20). Tanım **silinmez, emekliye ayrılır** — geçmiş kayıtlar görünür
  kalır. `acil`/`ikinci okuma` etiketi eklendiğinde zil bildirimi ve tanımlı dış
  kanallara **kimliksiz** ileti gider (hasta adı/numarası yok).
- **Hasta mektubu:** Rapor ekranı → 💬 Hasta mektubu: onaylı rapordan **TR/EN/DE**
  dillerinde, **sade/standart** okuma düzeyinde özet; sade düzeyde tıbbi terimler
  günlük karşılıklarına çevrilir, yazdırma/PDF ve panoya kopyalama var. Onaysız
  raporda mektup TASLAK olarak kilitlenir.
- **Nükleer tıp:** Araç çubuğu → 🧪 Nükleer (PT/NM ya da SUV çarpanı olan seri):
  eşik tabanlı **MTV/SUVpeak/SUVmean** (mutlak SUV veya maksimumun %41'i) ve
  zaman-aktivite noktalarından **TIC** sınıflandırması (wash-out/plato/progresif).
- **İş akışı panosu:** Yönetim → İş akışı: **haftalık TAT trendi** (modalite
  süzgeçli), ayarlanabilir **hedef TAT** eşiği ve otomatik uyarılar (hedefi aşan
  hafta, %25'ten fazla yavaşlama, bayat taslak).
- **Erişilebilirlik:** görünür klavye odağı, «İçeriğe geç» bağlantısı, diyaloglarda
  `role="dialog"`/`aria-modal` + Escape, **odak tuzağı** (`src/lib/focusTrap.ts` +
  `useFocusTrap`: Tab/Shift+Tab döngüsü, kapanışta odağın geri dönmesi, iç içe
  diyalog ayrımı) ve simge düğmelerinde `aria-label`, `aria-live` geri bildirim, **dört gerçek tema**
  (Koyu · Klinik Mavi · Açık Tema · Yüksek Kontrast — seçim tüm yüzey/kenar renklerine
  uygulanır, `atik-theme` ile saklanır) ve `prefers-reduced-motion` desteği. WCAG kontrast
  matematiği testlidir (`npm run test:a11y`); diyalog semantiği, odak tuzağı kurulumu
  ve isimsiz simge düğmesi denetimi AST ile sabitlenir (`npm run test:focus-trap`).
  **Kaynak düzeyi erişilebilirlik kapısı (`npm run a11y:audit`, `test:a11y-audit`):**
  `src/lib/a11yAudit.ts` + `scripts/a11y-audit.ts` TSX ağacını tarar — **her form alanı**
  erişilebilir ad taşımalı (`aria-label`, `aria-labelledby`, `<label htmlFor>`+`id` ya da
  saran `<label>`; *placeholder ad sayılmaz*), `img` için `alt`, statik **pozitif
  `tabIndex` yasak**, tıklanabilir `div`/`span` ya düğme olmalı ya da
  `role`+`tabIndex`+klavye işleyicisi taşımalı (dekoratif arka perde `role="presentation"`),
  `aria-live` yalnız `polite|assertive|off`, `<html lang>` zorunlu. **ID bağları
  çözülür:** `aria-labelledby`/`aria-describedby`/`aria-controls` ve statik
  `<label htmlFor>` hedefi gerçekten var olan bir `id` olmalı (hedef havuzu tüm
  tarama kümesinden toplanır, dinamik değerler statik çözülemediği için atlanır) —
  kırık bağ sessiz hatadır: ekran okuyucu adı okumaz, tarayıcı hata vermez. Bu
  kural ilk koşuda gerçek bir kusur buldu (iki `?` düğmesi `aria-controls="help-center"`
  diyordu, panelde o `id` yoktu). Yönetim panelindeki
  işlem sonuçları `role="status" aria-live="polite"` ile duyurulur. İlk koşuda bulunan
  **61 adsız form alanı + 5 tıklanabilir `div`** kapatıldı; denetim CI'da ayrı adımdır
  (`test:a11y-audit` 52 assert, 94 dosya, 0 ihlal).
  **Gerçek tarayıcı (Playwright/Chromium, `npm run test:a11y-browser`)** yalnız `inert`
  ve odak tuzağını değil, ayrıca: ilk **Tab** durağının «İçeriğe geç» bağlantısı olduğunu,
  odaklanınca ekranda göründüğünü (`translateY(-200%)` kalkar) ve **Enter** ile odağın
  `#viewer-main` bölgesine taşındığını; belgenin `lang="tr"` + okunur `title` taşıdığını;
  görünür **etkileşimli denetimlerin hesaplanmış renkleriyle** WCAG AA kontrastını
  (4.5 / büyük metin 3.0; saydam katmanlar ata zincirinde harmanlanır, gradyan arkalar
  ölçüm dışı) sağladığını doğrular. **Sınır:** kaynak/tarayıcı denetimleri gerçek ekran
  okuyucu konuşmasını ve %200 yakınlaştırmada yeniden akışı doğrulamaz; NVDA/VoiceOver
  oturumu ve zoom/klavye ile manuel tur kurumda yapılmalıdır.
  Diyalog açıkken **arka plan `inert`** yapılır (`useFocusTrap`): ekran okuyucunun sanal
  imleci kapalı panelin arkasını okuyamaz; diyaloğun ata zinciri korunur, iç içe
  diyaloglar küme tabanlı sayılır, kapanışta önceki `inert`/`aria-hidden` değerleri
  **aynen** geri yazılır (başka katmanın gizlemesi ezilmez). **Sınır:** `inert`
  etkisinin gerçek tarayıcıda ve NVDA/VoiceOver ile uçtan uca doğrulanması henüz
  yapılmadı — kaynak kuralları ve açık-diyalog defteri testlidir.
- **Uluslararasılaştırma:** üst çubuktaki **🌐 Dil seç** iki katmanlıdır — (1) **83 dilin
  tam çevirisi** (`tr en es fr de it pt nl pl ru uk cs sv ro hu bg ar he hi zh ja ko id th` …)
  seçimde lazy-import edilir; (2) **ISO 639-3 canlı dillerinin tümü (7.027)** listelenir, çevirisi
  olmayan dil arayüz İngilizce yedeğiyle açılır ve çeviri katkısı bekler (makine çevirisiyle
  doldurulmuş paket asla yayımlanmaz). Yedek İngilizce. Kapsam: arayüz kromu; belgeler ve AI
  rapor gövdesi Türkçe kalır. Yeni dil: tek komut `npm run i18n:new` + anlamlı çeviri +
  `npm run test:i18n` (CI anahtar paritesini zorlar). Ayrıntı: [docs/CEVIRI_KATKI.md](docs/CEVIRI_KATKI.md) · [docs/GORSEL_ANLATIM.md §7.3](docs/GORSEL_ANLATIM.md).
- **Erişim anomalisi (KVKK):** Yönetim → Güvenlik sekmesindeki «Erişim
  anomalileri» kartı son 7 günün denetim kaydını ve başarısız giriş
  denemelerini kural tabanlı tarar: 10 dk'da ≥25 farklı çalışma açma, 1
  saatte aynı çalışmayı ≥12 kez açma, 22:00–07:00'de ≥15 görüntüleme,
  ≥6 (yüksek ≥20) dışa aktarım/PACS gönderimi/paylaşım bağlantısı, 15 dk'da
  ≥8 başarısız giriş (kullanıcı) veya ≥20 (IP). Yüksek önemdeki yeni
  anomaliler bildirim kanallarına ve denetim kaydına (`security.access_anomaly`)
  bir kez yazılır (`accessAnomalyAlerted` ile tekrar engellenir).
  **Sınırlılık:** heuristiktir, suistimal kanıtı değildir — alarm önce
  kişiye doğrulatılır. `GET /api/security/access-anomaly` yalnız yönetici.
- **Satır düzeyi erişim matrisi (KVKK):** `src/lib/privacyPolicy.ts` +
  `src/lib/server/privacyRepo.ts` — yonetici tüm raporlar; radyolog yalnızca
  kendi oluşturduğu (`createdBy`) ya da kendisine atanmış çalışma
  (`studies.assignedTo`)ın raporu; teknisyen hiçbir rapor görmez.
  `/api/reports` ve `/api/reports/[id]` bu matrisle filtrelenir; erişim
  olmayan kullanıcı **404** alır (varlık sızıntısı önlenir).
- **Saklama (retention) politikası:** `PRIVACY_RETENTION_REPORT_DAYS` /
  `PRIVACY_RETENTION_SHARE_DAYS` / `PRIVACY_RETENTION_NOTIFICATION_DAYS`
  ayarlarından doğan sweep — tanımlı değilse **hiçbir şey silinmez**
  (yanlışlıkla veri kaybı, KVKK ihlalinden büyük hata). **Imzalı (onaylı)
  raporlar korunaklı** — hukuki kayıt olarak silme politikasına tabi değildir.
  Sweep yalnız yönetici çalışır (`POST /api/privacy/retention`), her silme
  `privacy.retention_delete` denetimiyle kaydedilir. Zamanlı çalıştırma:
  `npm run privacy:sweep -- --once`. Sınır: TLS zorunluluğu altyapı katmanı
  kararı, açık rıza/aydinlatma metni prod konfigürasyonu.
- **Rapor snapshot ölçüm/SR hash'leri (r-version):** Kayıt/onay
  snapshot'ına `measurementHash` (ekran ölçüm metninin SHA-256'sı) ve `srHash`
  (SR metnini üreten girdilerin normalize JSON temsili, `src/lib/reportHash.ts`)
  yazılır; client kayıt çağrısı `measurementsText`'i ayrıca gönderir. Geri
  yükleme snapshot'taki hash'leri yeni sürüme taşır (kayıp olmaz) ve yanıtta
  döndürür. Eski snapshot'larda bu alan tanımlı değildir (tolerans).
- **Model kayıt defteri:** Yönetim → AI: model sürümleri (aday/aktif/emekli),
  trafik payı, parmak izi; `/api/ai/registry` deterministik **A/B ataması**
  (tohum → kova) ve aşama değişikliğinde denetim kaydı. **Dört göz onayı
  (a-modelops):** aşama veya trafik payı değişikliği tek yöneticinin doğrudan
  yazabildiği bir alan değildir — `POST /api/ai/registry` bu durumda **409** ile
  onay talebi açar (`model_change_requests`), değişiklik **ikinci** yöneticinin
  `POST /api/ai/registry/requests/<id>` kararıyla (`onay`/`ret`) uygulanır ya da
  reddedilir. Talep sahibi kendi talebini onaylayamaz (403), talep 72 saat
  geçerlidir (`MODEL_CHANGE_TTL_HOURS`), süresi dolmuş/sonuçlanmış talep karara
  kapalıdır, talep açıldıktan sonra kayıt defteri değişmişse onay **uygulanmaz**
  (bayat onay kaydı ezmez) ve aynı değişiklik iki kez açılmaz. Panelde onay
  kuyruğu («Onayla ve uygula» / «Reddet»); her talep/karar/uygulama denetim
  zincirine `model.change_request|approve|reject` + `model.activate|register`
  olarak `requestId` ile yazılır. `MODEL_CHANGE_APPROVAL=serbest` kuralı bilinçli
  kapatır (varsayılan **zorunlu**). **Acil geri alma** (`/api/ai/registry/rollback`)
  dört göz kuralından muaftır — olay müdahalesi geciktirilmez; ancak kim/ne
  zaman/neden denetime yazılır. Testler: `test:model-approval` (43 assert) +
  `test:model-approval-integration` (gerçek PG + rotalar). **Sınır:** onay aynı
  rol içindeki iki kişiyi ayırır (kimlik gücü kurum SSO kurulumuna bağlıdır);
  kayıt defteri platform genelidir, yalnız **onay talepleri** kurum kapsamlıdır.
- **Toplu model değerlendirme:** `POST /api/ai/evaluate` (yönetici) — kayıt
  defterindeki bir model sürümü için skor/etiket listesi (`[{score, label}]`)
  ROC-AUC (Mann-Whitney, bağlar ortalama sıra), 0.3/0.5/0.7 eşik tablosu
  (duyarlılık/özgüllük/PPV/NPV/F1), Brier skoru ve ECE (10 bin) ile
  değerlendirilir; sonuç `model.evaluate` denetim kaydına yazılır, `n≥20` ise
  kayıt defteri notuna `[EVAL …]` satırı eklenir (mevcut not korunur).
  n<20'de karta yazılmaz. Çıkarımın kendisi bu uçta çalışmaz; skorları
  ai-worker doğrulama betikleri / etiketli batch üretir. Örneklem-içi
  metriktir, dış doğrulama yerine geçmez.
- **BI-RADS sözlüğü (a-mg):** skor panelinde kategori seçiminin yanında
  **tanımlayıcı** girişi var (`src/lib/biradsLexicon.ts`): kitle şekli/kenarı/
  dansitesi, kalsifikasyon morfolojisi, eşlik eden bulgular, konum ve boyut.
  Seçimler standart BI-RADS terimleriyle Türkçe cümleye dönüşür, kategoriye göre
  yönetim satırı eklenir ve **tutarlılık uyarıları** üretilir (kategori 1–2 +
  şüpheli tanımlayıcı, kategori 3 + şüpheli, kategori 4/5 ama şüpheli tanımlayıcı
  yok, 0 kategorisi, 6 kategorisi, geçersiz boyut). Kategori **panelde atanmaz**,
  hekim seçer. Test: `test:birads-lexicon` (40 assert) + `test:ui-smoke`
  (mamografi modunda panelin gerçekten render edildiği SSR kontrolü). **Sınır:** BI-RADS 5.
  baskı sözlüğünün özetidir; mamografi + US + klinik birleşimi ve hekim doğrulaması
  gerekir, otomatik yoğunluk segmentasyonu yoktur.
- **Toplu içe aktarma: turlu planlama (f-batch):** tur artık **adet + bayt**
  bütçesiyle planlanır (`planBatchRoundDetailed`, `src/lib/batchImport.ts`);
  due-failed ögeler (backoff dolmuş) kendi içinde FIFO olarak pending'lerden önce
  gelir, imleç (`cursorId`) ile turlar kaldığı yerden sürer ve sona gelince başa
  döner (aç kalma yok). Tek başına bütçeyi aşan dosya **tek başına** işlenir
  (kuyruk kilitlenmez) ve işaretlenir. Worker `BATCH_MAX_BYTES` /
  `--max-bytes=` ile sınırı alır, tur sonunda MB/ertelenen/kesen sınır yazar;
  `GET /api/ingest/batch?plan=1` durumu **değiştirmeden** sıradaki turu önizler.
  Test: `test:batch-round` (27 assert: adet/bayt sınırı, imleç dönüşü, due-failed
  önceliği, kalıcı hata dışlaması, büyük dosya, uç değerler).
- **Toplu içe aktarma: çoklu worker kilidi + gerçek depolama (f-batch):** aynı
  kuyruğa bakan birden çok worker artık ögeleri **atomik** sahiplenir
  (`claimed_by` + `lease_until`, `claimBatchRound`): koşullu `UPDATE` yalnız bir
  worker'a satır verir, etkin kilidi olan öge başka turda alınmaz, sonucu
  **yalnız kilit sahibi** yazabilir (`finishBatchClaim`; geç kalan worker
  başkasının sonucunu ezmez). Worker çökerse kilit süresi dolar ve öge
  devralınır (`staleReclaimed`); `renewBatchLease` uzun işlerde kilidi uzatır,
  `releaseBatchClaim` işi `pending`e geri bırakır. Tur önizlemesi
  (`GET /api/ingest/batch?plan=1`) etkin kilitli ögeleri **saymaz**, öge
  görünümü `claimedBy`/`leaseActive`/`leaseExpiresAt` taşır (payload yine
  dönmez). Worker kimliği `--worker-id=` / `BATCH_WORKER_ID` (varsayılan
  host:süreç), kilit süresi `--lease-ms=` / `BATCH_LEASE_MS`.
  **Gerçek içe aktarma:** `done` artık doğrulama değil **depoya yazma**dır —
  worker baytları upload ile aynı yoldan (`studyFileRepo`: `dicom/<studyId>/…`,
  şifreli, sha256 dedupe) yazar; manifest dosyaları kuyruğa şifreli payload
  olarak girer. Çalışma kaydı yoksa dosya uydurma çalışmaya yazılmaz: öge açık
  hatayla `failed` olur ve yeniden denenebilir. `--no-persist` yalnız doğrulama
  yapar. Testler: `test:batch-lease` (36 assert: kilit etkinliği, uygunluk,
  sahiplenme, devralma, sayaçlar) + `test:batch-queue-integration` (gerçek PG +
  depolama: eşzamanlı iki worker çakışmaz, kilit sahibi kontrolü, bırakma,
  gerçek `stored_files` yazımı, mükerrer yazım yok, devralma, çalışma-yok
  hatası, API önizlemesi). **Sınır:** PACS STOW **gönderim** kuyruğuyla ortak
  yürütücü ve otomatik ölçekleme (KEDA/HPA) kurum altyapısındadır.
- **Toplu içe aktarma: worker pod dağıtımı + manifest üretimi (f-batch):** kuyruk
  artık K8s'e **dağıtılabilir**: `ops/k8s/batch-worker-cronjob.yaml` (15 dk çizelge,
  `concurrencyPolicy: Forbid`, `runAsNonRoot` + `readOnlyRootFilesystem`, sırlar
  Secret'tan, `BATCH_WORKER_ID` pod adından) ve `ops/k8s/batch-worker-job.yaml`
  (tek seferlik büyük göç, `parallelism: 1`). Worker için ayrı imaj hedefi:
  `docker build --target worker` (uygulama `runner` imajı `scripts/**` taşımaz).
  Manifesti elle yazmak yerine **kod üretir**: `src/lib/batchManifest.ts` güvenli
  yol normalleştirme (`..`/mutlak yol reddi), gizli/geçici dosya ve **DICOMDIR**
  indeksi süzgeci, ad + sha256 dedupe, deterministik sıralama, adet/bayt bütçesi;
  `npm run batch:manifest -- --dir=/data/inbox --out=/work/manifest.json` (sha256
  akışlı) CronJob initContainer'ında koşar. Testler: `test:batch-manifest`
  (51 assert; gerçek klasör + gerçek CLI süreci) ve `test:batch-deploy` (115 statik
  sözleşme: bayraklar/ortam adları **gerçek betiklerle** eşleşir, düz metin sır
  yok, imaj etiketi sabit). **Sınır:** `kubectl apply` kabulü ve kümede ilk
  çalıştırma kurumda; test yalnız tanım-kod tutarlılığını kanıtlar.
- **Paylaşım kurum politikası (f-share):** erişim kodu artık isteğe bağlı olmanın
  yanında **kurumca zorunlu** kılınabilir ve geçerlilik süresine tavan konabilir
  (`src/lib/sharePolicy.ts`, Yönetim → Paylaşım). Politika **sunucuda** uygulanır:
  kodsuz istek `400 kod-zorunlu`, tavanı aşan süre `400 sure-politika`; süre
  listesi (24/72/168/720 saat) dışındaki değerler reddedilir — sessiz kırpma yok.
  Ayar yazımı doğrulanır, değişiklik denetime `share.policy` (yalnız bayraklar)
  olarak yazılır. Test: `test:share-policy` (30 assert: ayrıştırma, doğrulama,
  oluşturma kuralları, özet). **Sınır:** politika yalnız **yeni** bağlantıları
  kapsar, mevcut bağlantılar geriye dönük kapatılmaz; kod 6 haneli tek faktördür.
- **Kanarya değerlendirmesi / geri alma kararı (a-modelops):** iki model
  sürümünün hekim onay oranları (ve varsa ECE) karşılaştırılır
  (`src/lib/modelRollback.ts`): Wilson oran aralıkları + fark için **Newcombe
  hibrit skor aralığı**, `terfi | bekle | geri-al` kararı gerekçeleriyle. Kanarya
  örneği `minCanaryN` (50) altındaysa karar verilmez; fark GA'sının üst sınırı
  `−marj` altındaysa geri-al; `minPromoteN` (200) ve `GA alt sınırı > −marj` ve
  GA 0'ı kesiyorsa terfi; ECE artışı eşiği aşarsa geri-al. Yönetim → AI
  «Kanarya değerlendirmesi» kartı ve `POST /api/ai/registry/canary` (yönetici,
  denetim `model.canary_check`). Test: `test:model-canary` (38 assert; Wilson/
  Newcombe bilinen değerleri, yetersiz örnek, marj/eşik davranışı, ECE, uç
  girdiler). **Sınır:** onay oranı klinik doğruluk değildir ve vaka karışımı
  düzeltmesi yoktur.
- **Atama gerçek çıkarım isteğine bağlı + açık onaylı otomatik geri alma
  (a-modelops kalanı):** `/api/analyze` artık kayıt defterinden sürüm seçip yanıtta
  `serving` alanıyla döner (`src/lib/modelServing.ts`, tohum = çalışma UID'si;
  görev = `aiTask` ya da motor adı; `no-model`/`image-review` için atama **yok**).
  Koşu izi `ai_model_runs` tablosuna yazılır ve 24 saat içinde aynı çalışma/görev/
  sürüm **çoğaltılmaz**. `POST /api/ai/registry/rollback` (Bearer `CRON_SECRET`
  ya da yönetici) gerçek koşuları **son rapor durumuyla** (`onaylandi`) eşleştirip
  bazal/kanarya kollarını kurar; varsayılan **kuru** çalıştırmadır, `dryRun:false`
  ile yalnız `geri-al` uygulanır (trafik 0, aşama `aday`, gerekçe notu, denetim
  `model.auto_rollback`). **Terfi otomatik değildir.** Testler: `test:model-serving`
  (72 assert: tohum/görev anahtarı, determinizm, trafik dağılımı, tekilleştirme,
  toplama, eşleştirme, politika, yama sınırları) ve `test:model-serving-integration`
  (gerçek PG + gerçek rotalar: analyze'de atama, koşu tekilleştirme, kurum 404,
  koşu listesi yetkisi/UID kısaltma, kuru çalıştırmanın kaydı değiştirmemesi,
  onaylı uygulamada trafik/aşama değişimi ve denetim). **Sınır:** kayıt defteri ve
  geri alma **platform genelidir**, kurum bazlı değildir; onay oranı klinik
  doğruluk değildir ve vaka karışımı düzeltmesi yoktur.
- **Nodül takip önerisi — bağlama duyarlı (a-track):** panel artık Lung-RADS
  özetini her nodüle uygulamıyor; «Kılavuz bağlamı» seçilir. **Rastlantısal**
  bağlamda Fleischner 2017 özeti (`src/lib/noduleFollowUp.ts`): solid (<6 mm
  rutin izlem yok; 6–8 mm 6–12 ay, gerekirse 18–24; >8 mm 3 ay + PET/BT ve/veya
  doku örneklemesi), kısmen solid (3–6 ay, sonra 5 yıla kadar yıllık; solid
  bileşen ≥8 mm ileri değerlendirme), buzlu cam (<6 mm rutin yok; ≥6 mm 6–12 ay,
  sonra 2 yılda bir). **Tarama** bağlamında Lung-RADS v2022 özeti kullanılır ve
  uygulama izlem ayı uydurmaz. Risk sınıfı (düşük/yüksek) ve «birden çok nodül»
  hekimden alınır; uygulama risk **hesaplamaz**. Test: `test:nodule-followup`
  (34 assert; eşikler, bağlam ayrımı, kısmen solidin Lung-RADS'tan farkı, uç
  girdiler). **Sınır:** öneri özettir, karar aracı değildir; kılavuzlar
  immünsüpresyon/bilinen malignite ve yerel protokolde uygulanmaz.
- **SUVpeak — 1 cm³ küre (a-nm):** Nükleer panel «SUVpeak» diye artık tek
  voksel maksimumunu değil, EANM/EARL tanımına uygun **1 cm³ küre içi ortalama
  SUV'ların en yükseğini** gösterir (`src/lib/suvPeakSphere.ts`); SUVmaks ayrı
  yazılır. Küre yarıçapı hacimden türetilir (1 mL → ≈6,2 mm), vokseller tam
  çözünürlükte okunur, merkez adayları SUVmaks'ın ≥%90'ındaki vokseller arasından
  seçilir. Küre kenarda kırpılırsa gerçek hacim ve sapma uyarısı verilir; ölçüm
  yapılamıyorsa nedeni yazılır. «Rapora ekle» ve geçmişe yaz ön dolgusu bu değeri
  kullanır. Test: `test:suv-peak` (30 assert, düz/sıcak/köşe fantomları + budama).
  **Sınır:** tam 3B kaydırma değildir; doz/decay/atenüasyon düzeltmesi seri
  meta verisine bağlıdır.
- **Kesit alıntıları (r-style-cite):** taslak izlenim hangi doğrulanmış
  bulguya/keside dayandığını söyler (`src/lib/draftCitations.ts`). Alıntı
  tahminle değil kayıttan üretilir: bulgu yalnız taslakta **kesit numarası**
  geçiyorsa ya da etiketinin anlamlı sözcüklerinin çoğu metinde geçiyorsa
  alıntılanır; eşleşmeyen bulgu alıntısız kalır, geçersiz kesit atlanır, aynı
  kesit tek kez yazılır. Yanıt `citations` + `cited/citeTotal` taşır, metne
  `Kesit alıntıları: …` satırı eklenir (taslak kesitleri kendisi yazıyorsa
  tekrarlanmaz), arayüzdeki çipe tıklayınca o kesite gidilir. Denetime yalnız
  `{cited,total}` yazılır. Test: `test:style-cite` (25 assert). **Sınır:** alıntı
  tıbbi doğrulama değildir; görüntü kanıtı/ROI bağlantısı yoktur.
- **Üslup uyumunun ölçülmesi (r-genai):** taslak izlenim, hekimin geçmiş
  (kimliksiz) örneğiyle **yüzeysel** olarak karşılaştırılır
  (`src/lib/styleMatch.ts`): sözcük örtüşmesi (Jaccard), uzunluk oranı, ortalama
  cümle uzunluğu ve temkin kalıpları → 0–100 skor, `yakin|orta|uzak` ve örnek
  sözcük sayısına bağlı güven. Kısa/boş örnekte ölçüm yapılmaz. Yanıt
  `styleMatch` taşır, arayüzde «Üslup uyumu %X …» notu görünür; denetime yalnız
  skor/karar/güven yazılır. Test: `test:style-match` (28 assert). **Sınır:** skor
  kalite/tıbbi doğruluk ölçüsü değildir; kör insan değerlendirmesi ve fine-tune
  yoktur.
- **Dikte kurum sözlüğü (r-dictate):** kurumun «yanlış → doğru» çiftleri
  `GET/PUT /api/dictate/dictionary` (`dictate.dict[.<org>]`) altında tutulur;
  okuyan her oturum, yazan radyolog/yönetici. Anahtar 2–40, karşılık ≤60, en çok
  200 giriş; yinelenen anahtar/aynı metin/özel karakter **400**. Uzun anahtar
  önce uygulanır, Türkçe harf sınırına saygı duyar, İ/I/ı katlanır. Tarayıcı
  dikte katmanı sözlüğü oturumda bir kez çeker; `/api/reports/normalize` temel
  normalizasyondan sonra uygular. Denetime yalnız giriş sayısı yazılır. Test:
  `test:dictate-dictionary` (43 assert). **Yeni — yönetim ekranı + dosya
  aktarımı:** Yönetim → «Dikte sözlüğü» (`DictateDictionaryPanel`) satır satır
  ekleme/silme, süzme ve «CSV indir» ile yedek verir. İçe aktarma **CSV/TSV**
  (`yanlis,dogru` ya da `from,to`; `,`/`;`/sekme sezilir, tırnak ve `""` kaçışı)
  ve **JSON** (`[{from,to}]` / `{entries:[…]}`) biçimlerini okur; biçim
  uzantıdan değil **içerikten** sezilir. Doğrulama istemcide yeniden
  yazılmaz — aynı çekirdek (`normalizeEntry`/`normalizeDictionary`) kullanılır;
  hatalar **dosyadaki satır numarasıyla** birlikte listelenir (sessiz kırpma
  yok) ve dosya reddedilirse sözlük **değişmez**. Dışa aktarım UTF-8 BOM'lu
  CRLF CSV'dir (Excel uyumu), dosya adı tarih taşır. Test:
  `test:dictate-dictionary-file` (40 doğrulama) + yönetim sekmesi/API bağları
  `test:dictate-dictionary` içinde. **Sınır:** sunucu ASR motoru/Türkçe tıbbi
  akustik model yok (tanıma tarayıcı motorunda); sözlük yazı düzeltmesidir,
  konuşmayı tanımaz. İçe aktarma **birleştirmez** (dosya sözlüğün tamamıdır);
  dosya serbest metindir, hasta kimliği yazılırsa yazılım bunu tespit edemez;
  sözlük girdileri sürüm geçmişi tutmaz (eski hâle dönme yalnız elde tutulan
  CSV yedeğiyle olur).
- **Dikte delili ve gözden geçirme kapısı (bu tur):** dikte ile doldurulan
  alanlar (teknik, kesit bazlı bulgular, izlenim, öneri) oturumda **karakter +
  düzeltme sayısıyla** izlenir. Onay penceresi dikte kullanıldıysa
  «dikte metnini okudum / okumadım» sorusunu **zorunlu** kılar; cevapsız onay
  ilerlemez, «okumadım» onayı engellemez ama delile yazılır. Delil
  `signatureMeta.dictation` bloğunda saklanır: alan başına SHA-256 **özeti**,
  karakter/düzeltme sayıları, motor (`browser-webspeech`, `tr-TR`) ve
  gözden geçirme cevabı — **metin taşınmaz**. Sunucu gövdeyi `sanitizeEvidence`
  ile doğrular (bilinmeyen alan/motor/şema düşürülür, hash 64 hex değilse
  boşaltılır, toplamlar istemciden değil yeniden hesaplanır); denetime yalnız
  sayılar + `reviewed` yazılır, hash ve metin kopyalanmaz. Taslakta delil
  saklanmaz; hiç dikte kullanılmadıysa alan üretilmez. Böylece onaylı raporda
  «bu metin makine tanımasından geldi, hekim gözden geçirdi» iddiası içerik
  mührüyle (`contentHash`) aynı blokta durur. **Dürüst sınır:** delil
  **istemci beyanıdır** — metnin mikrofondan geldiğini sunucu kanıtlayamaz
  (tanıma tarayıcı motorundadır); gözden geçirme işareti hekimin fiilen
  okuduğunun kanıtı değil, süreci atlamadığının kaydıdır. Test:
  `test:dictation-evidence` (52 assert).
- **Hasta kimlik eşleştirmesi (r-dose):** kümülatif doz toplamı çalışma
  kaydındaki hasta numarasına göre gruplanır; aynı hasta farklı numaralarla
  girilmişse toplam bölünür. Doz panelindeki «Kimlik eşleştirme» bloğuyla
  (radyolog/yönetici) bir numara diğerine **açıkça** bağlanır
  (`PUT/DELETE /api/dose/patient-aliases`, kurum kapsamlı `patient_aliases`
  tablosu; gerekçe zorunlu, `dose.patient_alias_save/remove` denetimine yalnız
  kurum/eylek/gerekçe uzunluğu yazılır — **hasta numarası denetime girmez**).
  Zincir serbesttir (P3→P2→P1 hepsi tek toplamda) ama **döngü 409 ile
  reddedilir**; depoda bozuk döngü bulunursa toplam yalnız kendi numarasıyla
  hesaplanır ve panel uyarır. Eşleştirme **kayıtları değiştirmez**: yalnız
  toplama sırasında aile çözülür, kaldırılınca toplam yeniden ayrışır.
  **Otomatik eşleştirme yoktur** (isim/doğum tarihi benzerliğiyle birleştirme
  yanlış hastaları tek toplamda gösterebilir); normalleştirme yalnız boşluk
  kırpmadır — `0012` ile `12` kendiliğinden birleşmez. Testler:
  `test:patient-identity` (51 assert: doğrulama, zincir, döngü, aile, sınır) +
  `test:patient-identity-integration` (gerçek PG + rotalar: 401/403, birleşme,
  zincir, 409/400, kaldırma, kurum ayrımı, denetimde numara yok).
- **Kümülatif doz notunun otomatik eklenmesi (r-dose):** kurum politikası
  `GET/PUT /api/dose/cum-note-auto` (`dose.cumNoteAuto[.<org>]`, **varsayılan
  kapalı**; yazan radyolog/yönetici, değişiklik `dose.cum_note_auto` denetimine).
  Açıkken rapor penceresi açıldığında cümle yalnız **taslak** raporda, kayıtlı
  doz varsa ve raporda doz cümlesi yoksa **bir kez** eklenir; mevcut cümle
  otomatik güncellenmez, onaylı rapora dokunulmaz. Durum arayüzde yazılır
  (sessiz ekleme yok). Test: `test:dose-note-auto` (28 assert). **Sınır:** otomatik
  ekleme istemcide, pencere açılırken çalışır; kaydetmeden kapatılırsa metin
  kaybolur — dozimetri kaydı değil, kalite hatırlatıcısıdır.
- **DRL sürüm geçmişinin dışa aktarımı (r-dose):** doz panelindeki «DRL sürüm
  geçmişi» bloğunda **⬇ CSV / ⬇ JSON** bağlantıları vardır
  (`GET /api/dose/drl/history/export?format=csv|json&limit=1–50[&at=ISO][&notes=1]`,
  yalnız radyolog/yönetici). Dosya sürüm başına **kim, ne zaman, hangi eşik**
  bilgisini taşır (`chest.dlp 1000→900`), JSON o günkü eşikleri de verir.
  **Hasta verisi yoktur**; serbest metin gerekçeler **varsayılan olarak dışa
  aktarılmaz**, `notes=1` ile ≤200 karakter kırpılarak eklenir (operatör yazımı
  kimlik içerebilir). CSV hücreleri tırnak/CRLF kaçışı ve formül enjeksiyonu
  savunmasından geçer; en çok 50 satır (`X-Export-Truncated` bayrağı — sessiz
  kırpma yok). Dışa aktarım denetime `dose.drl_export` olarak yalnız format,
  satır sayısı ve `notes` bayrağıyla yazılır. Test: `test:dose-export` (49 assert).
  **Sınır:** dosya DRL'nin kendisini (kalite kanıtı) belgelemez; kurum DRL
  çalışmasının onaylı belgesi ayrı süreçtir.
- **Onay geri almanın iki kişi kuralına bağlanması (r-dose):** kurum politikası
  `GET/PUT /api/dose/drl/revoke-policy` (`dose.drlRevoke[.<org>]`, okuma oturumlu
  herkese, yazma yalnız radyolog/yönetici; değişiklik `dose.drl_revoke_mode`
  denetimine). **Varsayılan `izin`:** gerekçeli geri alma serbest — onay hatasını
  düzeltmek yeni bir onay değildir. **`ayri_kisi`:** onayı **veren kişi kendi
  onayını geri alamaz**; ikinci bir radyolog/yönetici gerekir (uç 409 ve gerekçe,
  geçmiş satırında `canRevoke:false` + `revokeError`, panelde «onayı veren geri
  alamaz» notu — sessiz kilit yok). Ayar okunamazsa geri alma **kısıtlayıcı**
  yönde uygulanır ve yanıt bunu söyler. Geri alma izi (kim/ne zaman/neden) her
  modda tutulur. Test: `test:dose-drl-revoke-policy` (34 assert) + entegrasyon
  bölümü (401/403/400, onaylayan 409, ikinci kişi serbest, mod geri alınınca
  engelin kalkması, denetim). **Sınır:** tek kişilik kurulumda `ayri_kisi`
  geri almayı kilitler; politika kişi bazlı istisna tanımaz.
- **Kuyruk bildiriminin kişi bazlı atanması (r-dose):** `GET/PUT
  /api/dose/drl/queue/assignee` (`dose.drlQueueAssignee[.<org>]`; okuma oturumlu
  herkese, yazma yalnız radyolog/yönetici, değişiklik `dose.drl_queue_assignee`
  denetimine — adres yazılmaz). Atama yalnız **etkin radyolog/yöneticiye**
  yapılabilir (onay yetkisi olmayan kişiye hatırlatma boşa gider → 400/404).
  Atanan kişinin kayıtlı e-postası **ve** kurumun e-posta ağ geçidi varsa bildirim
  o kişiye tek kanaldan gider; yoksa kurum kanallarına düşer ve sonuç metni bunu
  açıkça söyler (`emailMissing`, «kişiye doğrudan ulaşılamadı»). Kuyruk yanıtı ve
  bildirim sonucu `assignee`/`assigneeMode` taşır; panel kartında «Atanan kişi»
  seçicisi vardır. **Atama yetki devri değildir:** onay yine iki kişi kuralına
  tabidir, atanan kişi kendi kaydını onaylayamaz. Test: `test:dose-drl-assignee`
  (43 assert) + entegrasyon bölümü (rol kapısı, e-posta yoksa kanal yedeklemesi,
  denetim, adres sızmaması). **Sınır:** SMS/pager gibi kanallar kişiye
  yönlendirilmez (yalnız e-posta ağ geçidi kullanılır).
- **Şablon endikasyon seçim listeleri (r-template):** rapor penceresindeki
  şablon seçici modalite + gövde bölgesine göre **önerilen endikasyon**
  listesi sunar (`src/lib/templateIndications.ts`): bölgeye özel maddeler →
  modalite geneli → veride geçen özel metinler; yinelenenler tekilleştirilir.
  Endikasyon **normalize** edilir (boşluk/büyük-küçük harf farkı eşleşmeyi
  bozmaz) ve 120 karakteri aşan metin **kırpılmaz — 400** döner
  (`GET /api/templates?indication=…`, POST/PATCH). Liste endikasyona göre
  gruplanır (önerilen → özel alfabetik → endikasyonsuz en sonda) ve
  «N şablon · M endikasyon · K endikasyonsuz» özeti gösterilir. Test:
  `test:template-indications` (42 assert). **Kuruma özel katalog (bu tur):**
  Yönetim → **Şablon endikasyonları** ekranı (`IndicationCatalogPanel` +
  `src/lib/indicationCatalog.ts` + `src/lib/server/indicationCatalogRepo.ts`):
  modalite/gövde bölgesi/etiket girişleri eklenir-silinir, `GET/POST/DELETE
  /api/templates/indications` ile kurum kapsamında saklanır (ayar anahtarı
  `template.indications[.<org>]`, yazma denetime `template.indications_save`
  olarak **sayı + modalite listesi** halinde düşer). Doğrulama kırpmaz: geçersiz
  modalite / boş / 120 karakteri aşan etiket / 40 karakteri aşan bölge 400,
  aynı kapsamda yinelenen 409, katalog sınırı 200 giriş. Rapor ekranındaki
  öneri listesi kataloğu **yerleşik önerilerden sonra, şablon verisinden
  önce** ve bölgeye özel → modalite geneli → alfabetik sırayla ekler; yinelenen
  metin tek kez yazılır. Test: `test:indication-catalog` (56 assert).
  **Yeni — sürüm geçmişi ve geri dönme (`src/lib/catalogHistory.ts`):** her
  yazmadan **önceki** hâl sürüm olarak saklanır (ayar anahtarı
  `template.indications.history[.<org>]`, en çok 20 sürüm; sınır aşılırsa en eski
  düşer ve bu sayı bildirilir). Panelde zaman / yazan / gerekçe / giriş sayısı /
  içerik özeti listelenir, «İçerik» eski listeyi açar, «↩ Geri dön»
  `PATCH /api/templates/indications { index }` ile geri yükler (aralık dışı 404,
  «zaten bu içerik» 409, yazılamadı 503 — sessiz no-op yok). Aynı içerik art arda
  yazılırsa yığın büyümez; **geçmiş yazılamazsa katalog da yazılmaz** (aksi hâlde
  “geri dönülebilir” denip dönülemeyen değişiklik oluşurdu); geri dönüş bozuk
  kaydı diriltmez (yeniden doğrulanır) ve denetime `template.indications_restore`
  olarak **sayı + sürüm no** halinde düşer. Test: `test:catalog-history`
  (34 doğrulama). **Sınır:** bu bir sürüm kontrol sistemi değildir — kim/zaman
  bilgisi yalnız denetim kaydında; geçmiş ayrı bir arşiv/immutable kayıt değil,
  DB yedeğiyle gider; içerik özeti (8 hex) kripto kanıt değildir.
  **Yeni — dört göz onay akışı (`src/lib/catalogApproval.ts`):** kurum politikası
  `zorunlu` iken katalog değişikliği **talep** olarak açılır (`POST {action:"talep"}`,
  hedef liste + ≥10 karakter gerekçe; aynı hedefe bekleyen talep varsa 409) ve katalog
  **değişmez**; ikinci kişi `POST {action:"karar"}` ile onaylar/reddeder — **talep
  sahibi kendi talebini onaylayamaz**, süresi geçen talep otomatik onaylanmaz
  (varsayılan 72 saat, 1–720 ayar). Onaylı talep `PATCH {apply:"talep", id}` ile
  yazılır; **taban kaydıysa uygulanmaz** (talep açıldıktan sonra katalog değiştiyse
  başkasının değişikliği ezilmez) ve önceki hâl sürüm geçmişine düşer. Politika
  `PATCH {policy}` ile değişir (`app_settings` `template.indications.approval[.<org>]`);
  okunamazsa **zorunlu** kabul edilir (fail-closed). Denetime
  `template.indications_approval_policy` / `_request` / `_decide` / `_apply` yazılır
  (metin değil; talep no, fark sayısı, karar). Panelde «Değişiklik onayı (dört göz)»
  bölümü: talep aç, onayla/reddet, uygula, politika. Test: `test:catalog-approval`
  (45 doğrulama). **Sınır:** kural iki ayrı *hesabı* ayırır — kimlik doğrulama gücü
  kurumun SSO/MFA kurulumuna bağlıdır; e-posta/bildirim gönderilmez, atanmış
  onaylayıcı/iş akışı motoru yoktur; talep no'su veritabanı dizisi değildir
  (eşzamanlı iki talep aynı no'yu alabilir).
  **Sınır:** liste projenin/kurumun kendi yerel etiketleridir; RSNA RadReport/ACR
  şablon paketleri ve standart endikasyon sözlükleri lisans/kurum onayı
  gerektirir — katalog klinik sınıflama üretmez.
- **RECIST 1.1 (tam):** Hedef lezyon seçim denetimi (≥10 mm; lenf nodu kısa eksen
  ≥15 mm; organ başına ≤2, toplam ≤5), non-hedef bileşkesi ve **genel yanıt
  tablosu** (yeni lezyon → PD; hedef CR + non-hedef CR → CR). Nodül takibi
  panelinden işaretlenir; CSV'ye genel değerlendirme eklenir. **Çalışmalar arası
  eşleştirme:** en yeni iki çalışma tarihi otomatik karşılaştırılır (anatomi +
  lezyon adı imzası); eşleşen lezyonlarda Δ mm / Δ%, yeni ve saptanmayan
  lezyonlar, **lenf nodu kısa eksen tablosu** (normal/takip/patolojik) gösterilir
  ve CSV'ye eklenir. **Sunucu ölçüm geçmişi:** ölçümler `measurement_history`
  tablosuna (`/api/measurements`, **kurum + hasta + tarih + lezyon** tekil) yazılır;
  satır **kurum kapsamlıdır** (`org` sütunu): başka kurumun hasta numarasıyla
  sorgulama o kurumun ölçümünü/adını döndürmez, yazım o satırı ezmez, etkin
  kurumu olmayan oturum yazamaz (409) — `src/lib/server/measurementRepo.ts`,
  `test:privacy-tenant-measure`. Üç yazan
  arayüz vardır: nodül takibi, **Ölçüm sekmesi → «☁ Ölçümleri geçmişe yaz»**
  (uzunluk/elipsoid/dikdörtgen anotasyonları mm + ROI ortalaması HU ile, etiket
  kullanıcıdan; yazılamayan türler ve 0/>500 mm ölçüler yazılmaz) ve **nükleer tıp
  paneli → «SUV ölçümünü geçmişe yaz»** (çap + SUV, SUVpeak ön dolu ve
  doğrulanabilir). «☁ Sunucu geçmişi» paneli lezyon bazlı trend grafiği (SVG),
  Δ mm/% ve HU değişimini gösterir; **ölçüt seçici** ile çap/HU/SUV serisi ayrı
  çizilir, seçilen ölçütte en az iki kayıt yoksa çizgi çizilmez (nokta uydurulmaz).
- **Segmentasyon editörü + SEG/RTSTRUCT:** Araç çubuğu → 🧩 Segmentasyon:
  **fırça/silgi** (1–40 px), **eşik dolgusu** (HU aralığı), **tohumdan bölge
  büyütme**, kesit gezinme ve «sonraki kesite kopyala». Maske seri kimliğiyle
  tarayıcıda saklanır; **hacim mL/mm³** canlı hesaplanır (piksel aralığı × kesit
  kalınlığı); maskeden **otomatik uzun/kısa eksen** (mm, RECIST çap adayı) okunur.
  RTSTRUCT için **gerçek kenar izleme** (Moore): her bağlı bileşen sıralı kontur
  olarak yazılır, içbükeylikler korunur. Kontur noktaları **Douglas–Peucker**
  (ε = 0,5 mm, `contourToleranceMm` ile ayarlanır) ile sadeleştirilir — düz
  kenarlardaki staircase noktaları yazılmaz, DICOM en az 3 nokta garantilenir.
  **Delikler (iç kontur):** halka/donut segmentlerde dış sınırın içindeki boşluk
  ayrıca izlenir ve RTSTRUCT'a **ikinci CLOSED_PLANAR kontur** olarak yazılır —
  yalnız dış sınır yazılsaydı PACS/TP hacmi dolu silindir hesaplardı. Kenara açılan
  çentik delik sayılmaz.
  **İç içe delikler (delik içinde ada):** `src/lib/segNesting.ts` her konturun
  derinliğini/ebeveynini even-odd ışın izlemeyle bulur (0 dış sınır, 1 delik,
  2 delik içinde ada, 3 adanın deliği…); RTSTRUCT'a konturlar **ebeveyn-önce**
  yazılır, böylece ada ve adanın deliği kaybolmaz. Editörde «⭕ Deliği doldur»
  kapalı boşluğu adaya çevirir, «⧄ Adayı sil» yalnız delik içindeki bileşeni
  siler (dış gövdeye dokunmaz); panel canlı kontur/delik/düzey sayısını gösterir
  (`test:seg-nesting`).
  **AI tohumlama (model çıktısı):** `src/lib/segAiSeed.ts` dışarıdaki model
  servisinin ürettiği RLE maskeyi veya tespit kutusunu (HU penceresi + kutu
  sınırı içinde bölge büyütme) tohuma çevirir. Boyut/RLE doğrulanır (sessiz
  kırpma yok), hekimin elle çizdiği pikseller korunur, köken kaydı (model
  kimliği/sürüm/güven) tutulur ve **hekim onayı olmadan SEG/RTSTRUCT dışa
  aktarımı kapalıdır** (`aiSeedExportGate`; editörde «JSON yükle» → «✔ Tohumu
  onayla», `test:seg-ai-seed`). Sınır: model ağırlıkları/eğitimi bu depoda
  değildir; kutu tohumu eğitilmiş piksel modeli değil, eşikli bölge büyütmedir. Her kontur, ait olduğu kesiti `ContourImageSequence`
  (3006,0016) ile referanslar (SOP UID yoksa uydurma referans yazılmaz).
  DICOM **SEG** (1 bit/piksel, renk/etiket/algoritma) ve **RTSTRUCT**
  (CLOSED_PLANAR konturlar) dışa aktarımı; Dışa aktar menüsündeki işaret tabanlı
  SEG çıktısı elle çizilen maskeyle **birleştirilir**. **Geri al/yinele:** yalnız
  değişen kesitlerin önceki baytları saklanır (40 adım; `src/lib/maskHistory.ts`,
  `test:mask-history`). **Kesitler arası enterpolasyon:** iki boyalı kesit arası
  şekil tabanlı doldurulur (`src/lib/segInterpolate.ts`); var olan boyama ezilmez,
  >20 kesitlik boşluklar ve örtüşmeyen şekiller gerekçesiyle atlanır
  (`test:seg-interp`), doldurulan kesitler hekim onayına tabidir ve tek adımda
  geri alınır. AI aday örtüsü düzenlenebilir maske değildir; SEG/RTSTRUCT hekim
  düzenlemesine açıktır.
- **Yapılandırılmış ölçüm SR (TID 1500):** Ekran ölçümleri (uzunluk, elipsoid,
  ROI, çokgen) DICOM **Comprehensive SR** olarak yazılır: 125007 Measurement
  Group içinde izleme kimliği, kodlu bulgu/bölge, NUM değer + UCUM birimi ve
  referans görüntü. Standart kodlar DCM/SCT/UCUM; eşleşmeyenler `99ATIKVIEWER`
  (uydurma kod yazılmaz). Dışa aktar ▾ → "Ölçümler → DICOM SR (TID 1500)".
  **Kurum kod eşlemesi lisans kapısı:** dosyada SCT/RID satırı varsa lisans türü
  (SNOMED CT ülke üyeliği · RadLex-RSNA · ikisi) **beyan edilmeden yüklenmez**;
  «lisans gerekmez» beyanı SCT/RID içeren dosyada reddedilir, beyan metni sürümlenir
  (`src/lib/codeLicense.ts`, `codemap:v2`) ve SR/rapor çıktısı atıf dipnotu taşır
  (© SNOMED International / © RSNA). Yazılım sözlük dağıtmaz; sözleşme kurumdadır
  (`test:code-license`).
- **İnme / CTP:** ASPECTS 10 bölge skoru (`aspectsAssessment`: on bölgenin
  tamamı değerlendirilmedikçe skor **kesinleşmez** — eksik bölge normal sayılmaz)
  + `ctp.ts` ile kesilmiş SVD dekonvolüsyonu: rölatif CBF/CBV/MTT ve Tmax,
  **otomatik AIF seçimi**, çoklu bölge özeti (core: rCBF<%30, penumbra: Tmax≥6 sn)
  ve mismatch oranı. Panelden `ad | zaman | değer | [voksel]` biçiminde eğri
  yapıştırılır. **4D hattı (`perfusionSeries.ts`):** seriden ROI eğrisi çıkarma,
  yüksek geçiren SAD ile öteleme hareket düzeltmesi (ilk kare referansı; rotasyon
  düzeltilmez), voksel rCBF/Tmax haritaları, eşikli voksel sayımı ve piksel aralığı
  × kesit kalınlığından **geometrik mL**; `POST /api/stroke/{aspects,perfusion}`
  sonucu denetim kaydına (`stroke.aspects`, `stroke.perfusion`) yazılır. Değerler
  **rölatiftir**; mutlak mL/100 g/dk için dansite kalibrasyonu gerekir, otomatik
  kontur segmentasyonu ve klinik validasyon yoktur — klinik karar aracı değildir.
- **Kritik bulgu bildirimi (çok kanallı):** kritik/yüksek aday bulgu uygulama içi
  bildirime ek olarak **e-posta / SMS / çağrı cihazı / webhook** kanallarına gider.
  Kanallar Yönetim → Entegrasyon'da JSON olarak tanımlanır (kurumun SMTP relay'i,
  SMS/pager ağ geçidi veya push köprüsü tek HTTP uç noktası); kanal başına önem
  eşiği ve `enabled` anahtarı vardır, "Test gönder" HTTP durum kodlarını listeler.
  Yük **kimliksizdir** (önem, çalışma UID, modalite, kısa mesaj — hasta adı
  gönderilmez). Bir kanalın hatası diğerlerini engellemez, sonuç denetim kaydına
  kanal bazında yazılır (`src/lib/notifyChannels.ts`).
  **İkinci okuma ataması da aynı hattı kullanır** (`peer_assignment` olayı, önem
  `orta`): örneklenen rapor bir hekime atandığında eşiği tutan kanallara kısa bir
  ileti gider — yük yine kimliksizdir ve **serbest gerekçe notu kanallara
  gönderilmez** (not panelde kalır, içinde hasta bilgisi olabilir). Varsayılan
  eşiklerde (e-posta `yuksek`, SMS/pager `kritik`) atama bildirimi gitmez; kurum
  kanal tanımında `minSeverity` değerini `orta` ya da altına çekerse gider —
  bu bilinçli, uyarı yorgunluğunu önler.
  **Teslim kuyruğu (bu tur):** başarısız kanal gönderimi artık kaybolmaz.
  `src/lib/notifyOutbox.ts` (+ `server/notifyOutboxRepo.ts`) hatayı `notify.outbox`
  anahtarına yazar ve **30 sn → 2 dk → 10 dk** aralıklarla yeniden dener; dört
  başarısız denemeden sonra satır **ölü mektup** olarak işaretlenir ve Yönetim →
  Entegrasyon «Teslim kuyruğu» kartında sayısı görünür. `POST
  /api/notifications/outbox/retry` (`Bearer CRON_SECRET` ya da radyolog/yönetici
  oturumu; `dryRun` yalnız vade sayar) zamanlanmış denemeyi yapar, `GET
  /api/notifications/outbox` maskeli görünümü verir. Kuyruk yalnız **kimliksiz
  olay gövdesini** saklar; görünümde hedef adresin yalnız sunucu adı kalır, hata
  metnindeki adresler maskelenir, denetime sayaç + kanal kimlikleri yazılır.
  En fazla 100 satır; 7 günü geçen teslim kayıtları düşer (düşen sayısı yazılır).
  Test: `test:notify-outbox` (70 assert).
- **Mobil / web push (bu tur):** push artık **sağlayıcı SDK'sı olmadan** standartla
  gönderilir: gövde **RFC 8291 `aes128gcm`** ile `node:crypto` kullanılarak şifrelenir
  (P-256 ECDH → HKDF zinciri → AES-128-GCM; AAD boş — RFC 8188 §2), başlık
  `salt(16)‖rs(4096)‖idlen(65)‖keyid`, imza **RFC 8292 VAPID** ES256 JWT
  (`Authorization: vapid t=…, k=…`), taşıma **RFC 8030** (`TTL` varsayılan 1 saat,
  `Urgency: high`, `Topic`). RFC 8291 §5 test vektörü **bayt-bayt** doğrulanır
  (`test:web-push`, 72 assert) — kendi şifrelemesini yalnız "çalışıyor" diye test
  eden bir uygulama sessizce çözülemeyen push gönderebilir; vektör bunu yakalar.
  Abonelikler `push_subscriptions` tablosunda tutulur; `endpoint`/`p256dh`/`auth`
  **AES-GCM ile şifreli** saklanır, API yanıtında uç adresi dönmez (kimlik 12 hex
  `tag`), kullanıcı başına 5 cihaz. Uçlar: `POST /api/notifications/push/subscribe`,
  `POST …/unsubscribe`, `GET …/status`, `GET …/public-key`; panel Yönetim →
  Entegrasyon «Mobil / web push» kartında VAPID durumu, etkin/ölü/hatalı abone
  sayıları ve hazırlık gerekçesi görünür. Gönderim `sendToChannels` içinde paralel
  kanaldır (varsayılan eşik `yüksek`, kritik her zaman geçer); `404/410` aboneliği
  öldürür, `429/5xx` teslim kuyruğuna düşer, `413` yapılandırma hatasıdır (tekrar
  anlamsız). `public/sw.js` `push`/`notificationclick`/`pushsubscriptionchange`
  işleyicileri taşır. **Dürüst sınır:** iOS/iPadOS'ta push **yalnız Ana Ekran'a
  eklenmiş PWA'da** çalışır, izin **teslim garantisi değildir** (OS geciktirebilir/
  susturabilir) ve kilit ekranında görünen yük **kimliksizdir**. Test:
  `test:web-push` + `test:push-alerts`.
- **Denetim → SIEM:** Her denetim olayı aynı işlemde `audit_delivery` kuyruğuna
  CEF olarak yazılır. `AUDIT_SIEM_URL` (+ isteğe bağlı `AUDIT_SIEM_SECRET`) tanımlıysa
  HMAC-SHA256 imzalı POST ile gönderilir; hata olursa üstel geri çekilmeyle
  yeniden denenir, vazgeçilen olaylar silinmez. Yönetim → Denetim kaydı'ndan
  kuyruk durumu izlenir ve elle boşaltılır.
- **Denetim → WORM (S3 Object Lock):** Şifreli arşiv, kurumun silinemez
  (WORM) kovasına **gövde + imzalı manifesto** olarak aktarılır. `AUDIT_WORM_*`
  tanımlı değilse aktarım kapalıdır (varsayılan); `AUDIT_WORM_REQUIRED=1`
  eksik yapılandırmayı sağlıkta **hata** yapar. Kilit **kova oluşturulurken**
  açılmalıdır — API ile sonradan etkinleştirilemez. Anahtar içerik adreslidir
  (`prefix/YYYY/MM/<ad>-<sha12>.enc`), yani aynı arşiv ikinci kez yüklenmez
  (Object Lock üzerine yazmayı zaten reddeder). `POST /api/audit/archive/worm`
  yönetici oturumu ya da `Bearer CRON_SECRET` ile çalışır; WORM kapalıysa
  **409** döner (sessiz «tamam» yok). `npm run audit-worm` zamanlayıcı betiği
  arşiv koşusundan **sonra** koşmalıdır. Yerel disk adaptörü Object Lock
  isteğini yutmak yerine açıkça reddeder. Yönetim → Denetim kartında WORM
  durumu ve «WORM'a aktar» düğmesi vardır. Test: `test:audit-worm`
  (9 kontrol: yapılandırma/anahtar/plan, sahte ağ ile gerçek SigV4 + Object
  Lock başlıkları, idempotent koşu, FS reddi).
- **WADO multipart bütünlüğü:** kare veya instance piksel baytları içindeki
  sınıra benzeyen metin kesilmez; ayrıştırıcı geçerli MIME sınır satırları ve
  kapanış ister. Eksik kapanış, bozuk başlık, boş parça veya instance yanıtında
  birden fazla parça hatadır. `npm run test:wado-multipart-integrity` yerel sahte
  PACS ile HTTP üzerinden de sınar. Bu kontrol piksel doğruluğunu, kare sırasını
  veya gerçek PACS uyumluluğunu tek başına kanıtlamaz.
- **Kare düzeyinde getirme (WADO-RS frames):** `.../instances/{sop}/frames/1,2,3`
  ile yalnız görünen kareler indirilir; istemcide LRU önbellek (240 kare) ve ±2
  ön getirme penceresi vardır. Büyük çalışmalarda tüm instance indirmek yerine
  kademeli getirme sağlar. **Kare uç noktası olmayan PACS'ler (404/405/406/501):**
  `src/lib/server/frameRetrieve.ts` yalnız **1. kare** için instance indirip
  sıkıştırılmamış LE tek kareli örnekten PixelData'yı çıkarır; çok kareli,
  sıkıştırılmış veya boyutu uyuşmayan örnekte **açık hata** verir (yanlış kare
  etiketlenmez). 401/403/5xx geri dönüşe **girmez** (yanlış tanı olmasın).
  Sunucu istenenden az/fazla parça dönerse istemci (`assignFrameParts`) tüm
  grubu başarısız sayar — sıra kayması sessizce kesit karıştırmaz. Geri dönüş
  denetimde ayrı olaydır (`pacs.retrieve_frames_fallback`, `via` alanı yanıtta).
- **İkinci ekran ve dokunmatik jestler:** Her panelin kendi ⛶ tam ekran düğmesi
  vardır. Araç çubuğu → 🖥 İkinci ekran, aktif seriyi `/ayna` penceresine canlı
  yayınlar (BroadcastChannel; yalnız görüntülenen kesit + WL/WW/zoom gönderilir,
  veri sunucuya gitmez, alıcı salt izlemedir) — pencereyi başka bir monitöre
  sürükleyin. Pencere adresi `basePath` ile üretilir (`/ayna`, GitHub Pages
  demosunda `/ArenaViewer/ayna/`); açılan pencere yayıncıya **el sıkışma**
  (`hello`) gönderir ve kaçırdığı künye/kesidi yeniden ister — bu yüzden ikinci
  pencere ana pencereden sonra açılsa da boş kalmaz (`tests/mirror.test.ts`).
  Dokunmatikte iki parmak kıstırma = zoom, iki parmak = kaydırma,
  tek parmak = kaydırma (`src/lib/gestures.ts`).
- **Canlı XA/US akışı (STOW-RS alımı):** Modalite/ağ geçidi/Orthanc/dcm4chee,
  `POST /api/dicomweb/studies` (başlık `x-api-key: <INGEST_API_KEY>`, gövde
  `multipart/related`, parça başına ≤ 40 MB, istek başına ≤ 64 örnek / 300 MB)
  ile çok kareli örnekleri okuyucuya **gönderir**; örnekler DICM imzası ve
  zorunlu UID etiketleri doğrulandıktan sonra **şifreli** depoya yazılır
  (denetim kaydı: `dicom.ingest`). Worklist'ten açılan XA/US çalışmasında
  araç çubuğundaki **○ Canlı XA/US** düğmesi açılınca `/api/ingest/feed`
  ~2 sn'de bir yoklanır; gelen örnek satırları çekilip açık seriye **ard arda**
  eklenir (seri kimliği ve işaretler korunur). Dürüst sınırlar: bu yol **DIMSE
  C-STORE değildir** (AE başlığı/C-ECHO yok; DIMSE gerekiyorsa önüne ağ geçidi
  konmalıdır) ve modalite tarafında gönderim yapılandırması zorunludur.
- **Anonim seri gönderimi:** Seriyi PACS'e **kimliksiz** göndermek için anonim
  DICOM baytları tarayıcıda sıfırdan üretilir (özel etiket / orijinal UID / ad
  taşınmaz); sunucu örnek sayısı, toplam boyut ve DICM imzasını yeniden denetler.
  Her gönderim denetime yazılır (`/api/pacs/stow` kind=anon).
- **De-identification profili (w-deid, `src/lib/dicomDeid.ts`):** "temizle" değil
  **sıfırdan yaz** yaklaşımı — orijinal dosyadan hiçbir etiket kopyalanmaz; profil
  hangi etiketin **silineceğini/boşaltılacağını/yeniden üretileceğini** tek yerde
  tanımlar (ad, doğum tarihi, cinsiyet, accession, kurum, hekim adı, orijinal
  UID'ler). Çıktı kendini beyan eder: `PatientIdentityRemoved=YES`,
  `DeidentificationMethod` ve `BurnedInAnnotation=NO`. Hasta numarası ihracat
  başına **kriptografik** rastgele `ANON-XXXXXXXX` üretilir (öngörülebilir
  `Math.random()` kullanılmaz) ve serideki tüm kesitler aynı kimliği taşır.
  Dışa aktarma menüsündeki «🧬 Anonim DICOM (ZIP)» diyaloğu **kimlik taşımayan**
  açıklama alanlarını (çalışma açıklaması, bölge, protokol adı) düzenletir; kimlik
  alanları bilinçli olarak düzenlenemez; bu alanlara yazılan tarih kalıbı,
  11 haneli sayı veya uzun rakam dizisi **uyarı** üretir (bloklanmaz — karar
  kullanıcıda, "temiz" garantisi verilmez). `DEID_CUSTOM_TAGS` kuruma özel "taşınmasın"
  listesidir ve `verifyDeidTags` çıktıyı denetler (`tests/deid.test.ts` gerçek
  baytları çözerek işaretleri, UID'leri, etiket sırasını ve kimlik yokluğunu
  doğrular). **Sınır:** piksele gömülü (burned-in) yazı taranmaz/temizlenmez —
  görüntü içi kimlik için `docs/VERI_SAHIBI_BASVURUSU.md` §5'teki elle inceleme
  gerekir.
- **Seçimli PACS gönderme (STOW):** Dışa aktarma menüsünde «PACS'e gönder (STOW)…»
  diyaloğu nesne türünü (KO / PR / anonim seri) seçtirir; anonim gönderimde ayrıca
  **kesit aralığı** (1 tabanlı, seri parçası) seçilebilir. Dilimler istemde birlikte
  kesilir (piksel + kesit konumu + SOP UID; dilimler 1'den numaralanır, SliceLocation
  korunur); sunucu, bildirilen aralığın kesit sayısının gelen örnek sayısına **bire bir
  eşit** olmasını zorunlu kılar — seçim dışı örnek PACS'e iletilmez ve istek 400 ile
  reddedilir. Seçim denetim kaydına yazılır. Rapor SR'ı bilinçli olarak bu diyalogda
  değil — onaylı rapor ekranından gönderilir. Dürüst sınır: C-STORE (DIMSE) hâlâ yok.
- **PACS ilk kare önizleme (metadata-first):** Çalışma listesi → PACS sekmesinde
  satırdaki «👁» düğmesi yalnız **tek kare** getirir (instances → metadata →
  frames?raw=1): MONOCHROME1/2, 8/16 bit, işaretli 12-bit saklanmış örnekler,
  slope/intercept, modality WL/WW ya da min/max yedeği. Sıkıştırılmış aktarım ve
  RGB/palet karelerde açık uyarı verir.
- **PACS lazy-pixel açılış (iskelet + dalgalı indirme):** PACS çalışmasını açarken
  görüntüleyici önce yalnız QIDO künye listesini çeker (InstanceNumber, IPP z,
  kalınlık, Rows/Columns, PixelSpacing), **tüm serilerin** sıfır Int16Array
  iskeletini tahsis edip görüntüyü **indirme bitmeden** açar; pikseller 4'lü
  eşzamanlı dalgalar hâlinde yerinde doldurulur (`fillSkeletonSlice`).
  **Çok kareli örnekler** (US cine, XA, PET; `NumberOfFrames` QIDO
  `includefield` ile gelir) iskelette **kare sayısı kadar kesit** kaplar: tek
  WADO indirmesi kendi aralığını `fillSkeletonFrames` ile doldurur, kare sırası
  korunur ve kare sayısı yanlışsa yalnız sığan kısım yazılıp kalanı «uyumsuz»
  sayılır (sessiz eksik kesit yok). Bellek
  tavanı (2 GiB) **kare** sayısı üzerinden uygulanır; iskeleti kurulamayan seri
  gerekçesiyle atlanır ve kullanıcıya bildirilir (sessiz eksik seri yok). İndirme
  sürerken HUD'da «◉ Kesitler indiriliyor — X/N» rozeti görünür; ölçüm/anotasyon,
  cine, MPR, segmentasyon, analiz ve tüm dışa aktarım işlemleri kilitlidir (eksik
  kesit üzerinde yanıltıcı ölçüm önlenir). GPU pencereleme ve komşu-kesit
  ön-işlemesi indirme bitene kadar kapalıdır. Yalnız **hiçbir** iskelet
  kurulamazsa (Rows/Columns yok, bellek tavanı) eski kademeli tam indirme yoluna
  düşülür. MPR/cine lazy seride bilinçli olarak kapalıdır: eksik kesitlerle
  hesaplanan hacim/ölçüm yanıltıcıdır. Sınırlar: sıkıştırılmış aktarımlı örnekler
  tam indirme + codec yolundan geçer (kare bazlı getirme yalnız sıkıştırılmamış
  veride); analiz/export yalnız tüm kesitler inene dek kilitlidir; CI'daki
  Orthanc'a karşı `test:pacs-lazy` (STOW→QIDO→iskelet→WADO→doldurma, **çok kareli
  3 karelik örnek dahil**: NumberOfFrames → 3 kesit → tek indirme) koruması
  vardır; tarayıcı içi tam akış gerçek bir PACS ile ayrıca doğrulanmalıdır.
- **Cine video dışa aktarma (MP4/WebM):** kesit aralığı ve kare hızı seçilir;
  kapsayıcı `MediaRecorder`'ın **gerçekten** desteklediği biçimden seçilir (MP4
  H.264 → WebM VP9 → VP8, `src/lib/videoCodec.ts`). İndirme uzantısı ve bildirim
  aynı seçimden üretilir — ".mp4" adıyla WebM baytları indirilmez; hiçbir kodlayıcı
  yoksa açık hata verilir (`test:videocodec`).
- **Hasta CD'si (DICOMDIR, w-export):** Dışa aktarma menüsündeki «💿 Hasta CD'si
  (DICOMDIR, ZIP)» sunucuda **CD ağacı** üretir: `DICOMDIR` (PS3.10 Media Storage
  Directory, Explicit VR LE; PATIENT→STUDY→SERIES→IMAGE kayıtları, mutlak
  `next`/`lower-level` ofsetleri), `DICOM/ST####/SE####/IM####` (uzantısız,
  dosya-kimliği kuralına uygun), `INDEX.HTML`, `README.TXT` ve çalışmanın onaylı
  raporu varsa `RAPOR.TXT` (`?rapor=0` ile kapatılabilir). DICOM başlıkları
  `src/lib/dicomHeader.ts` ile okunur (part-10/ham, explicit/implicit, büyük uçlu,
  deflated); DICOMDIR `src/lib/dicomCd.ts` ile üretilir ve **yapısal** olarak
  yeniden okunup doğrulanır (`inspectDicomDir`). Uç `GET /api/studies/cd?studyUid=…`
  yalnız radyolog/yöneticiye açıktır, kurum dışı çalışma 404, kimlik verisi
  dışa aktarımı denetime `study.cd_export` (yalnız sayaçlar) yazılır, sınırlar
  4000 dosya / 700 MB (aşılırsa 413, kırpma yok). DICOM olmayan, bozuk veya
  **farklı çalışmaya** ait dosyalar sessizce atılmaz: `x-cd-excluded` ve
  README'de nedeniyle listelenir. Testler: `test:dicom-cd` (73 assert:
  başlık okuyucu, ağaç/dosya adları, DICOMDIR işaretçileri, metin kaçışı,
  sınırlar) + `test:cd-export-integration` (gerçek PG + depolama + rota:
  DICOMDIR/ZIP içeriği, rapor seçimi, 401/403/404/409/422, dışlama raporu,
  denetim). **Sınır:** ISO kalıbı ve görüntüleyici yazılımı paketlenmez; DICOMDIR
  ticari görüntüleyicilerle (RadiAnt/Weasis/Horos) bu ortamda **test edilmedi**
  — bu README'de ve CD içindeki README.TXT'de açıkça yazar. Süreli paylaşım
  bağlantısı (f-share) ayrı ve zaten mevcuttur.
- **PACS gönderimi (STOW-RS):** Onaylanmış rapor DICOM SR olarak, anahtar
  kesitler KO ve pencere/döndürme ayarı GSPS (PR) olarak PACS'e gönderilebilir.
  KO/PR gönderiminde kesit UID'leri önce QIDO-RS ile PACS'te doğrulanır;
  her gönderim denetim kaydına yazılır (`/api/pacs/stow`, `pacsSend.ts`).
- **C-STORE (DIMSE) köprüsü:** DIMSE TCP/PDU yığını Node içinde olmadığı için
  **sözleşme + köprü süreci** yaklaşımı. `src/lib/cstore.ts` DIMSE durum kodu
  sözleşmesini (0x0000 başarı, 0x0101 eşleşme yok, 0x0102-0x0105 geçici,
  0x0801 attribute hatası) ve yeniden deneme politikasını taşır (içerik reddi
  yeniden denemEZ); `/api/pacs/cstore` kuyruk ögelerini (şifreli payload) tutar,
  köprü sürecinin (dcm4che `cstore-scu`) sonuç raporunu işler. Köprü script'i:

  ```bash
  npm run cstore:bridge -- --enqueue manifest.json   # manifest → kuyruk
  npm run cstore:bridge -- --report report.json b-42  # DIMSE raporunu uygula
  ```
- **DIMSE C-FIND/C-MOVE köprüsü (w-pacs):** Aynı desenle **geri çekme** tarafı
  da sözleşmeye bağlandı. `src/lib/dimse.ts` C-FIND/C-MOVE durum kodlarını
  (0xFF00 sürüyor, 0xA801 hedef AET bilinmiyor, 0x0124 yetki yok, 0xB000 alt işlem
  hatası…) sınıflandırır; **boş sorgu reddedilir** (hasta kimliği / erişim numarası
  / UID / tarih aralığından biri zorunlu, tarih aralığı en çok 366 gün),
  C-FIND yanıtı DICOM JSON'dan normalleştirilir (geçersiz öge gizlenmez, yinelenen
  çalışma tek sayılır), C-MOVE **alt işlem sayaçları** toplamla karşılaştırılır —
  tutarsız sayaç başarı üretmez. Sorgu düzeyi (PATIENT/STUDY/SERIES/IMAGE) ve
  UID hiyerarşisi denetlenir. `/api/pacs/retrieve` işi kuyruğa yazar ve köprü
  raporunu uygular; kuyrukta **yalnız meta veri** (çalışma UID'leri, hedef AET,
  sayaçlar) tutulur — hasta kimliği ve görüntü baytı saklanmaz, denetimde sorgu
  maskelenir (`pacs.retrieve_queue` / `pacs.retrieve_report`). Köprü:

  ```bash
  npm run dimse:bridge -- --query query.json          # findscu komutunu üret (doğrulanmış)
  npm run dimse:bridge -- --cfind report.json         # DICOM JSON → normalleştirilmiş özet
  npm run dimse:bridge -- --plan studies.json         # C-MOVE işini kuyruğa yaz
  npm run dimse:bridge -- --report b-42 report.json   # sayaç raporunu uygula
  ```

  SINIR: taşıma dcm4che `movescu` ile ayrı süreçte yapılır (Node içinde DIMSE
  TCP/PDU yığını yok); DICOMweb yedek yolu değildir ve kurum PACS uyumluluğu
  ayrıca doğrulanmalıdır.
- **TID 1500 gönderimi varsayılan (w-pacs):** Onay ekranındaki «Ölçümleri TID 1500
  SR olarak PACS'e gönder» kutusu artık **PACS yapılandırılmışsa açık** gelir.
  Varsayılan sunucudan yalnız evet/hayır olarak okunur (`GET /api/pacs/ready`;
  URL, kullanıcı adı, token veya sertifika **dönmez**). PACS yoksa kutu kapalı
  kalır — yapılandırılmamış bir kurulumda her onayın başarısız bir STOW
  denemesine dönüşmesi engellenir. Kullanıcı kutuyu değiştirirse tercihi
  korunur; gönderim başarısız olsa da rapor **onaylı** kalır.
- **IHE SWF uyum matrisi (w-pacs):** `src/lib/iheSwf.ts` 13 SWF işlemini
  (RAD-1, 2, 4, 5, 8, 10, 11, 13, 16, 21, 22, 23, 45) `tam / kısmi / yok`
  olarak listeler ve `swfAudit` **kanıtı mekanik denetler**: kaynak dosya diskte
  var mı, `full` satırın test betiği `package.json`'da var mı. Kanıtsız satır
  «uyumlu» sayılmaz (denetim yazılırken gerçek bir hata yakaladı: matristeki
  `test:pacs-send` betiği yoktu). Yönetim → Entegrasyon → **«IHE SWF — uyum
  matrisi»** panelinde satır satır görünür; `GET /api/pacs/swf?format=md`
  indirilebilir rapor üretir (denetim `pacs.swf_report`).

  **Dürüst sınır:** bu bir **uyum kanıtı değildir**. IHE bağlantı testi
  (Connectathon) yapılmadı; `tam` yalnız bizde çalışan bir yol olduğunu söyler.
  Kurumsal PACS doğrulaması için adım adım kontrol listesi:
  [`docs/pacs-dogrulama-runbook.md`](docs/pacs-dogrulama-runbook.md) — her satır
  komut + beklenen çıktı ister; ölçülmeyen şey «doğrulandı» sayılmaz.
- **Seri karşılaştırma: anatomik eşleme (v-compare):** iki kusur ölçülerek
  bulundu ve düzeltildi.

  1. **Ters yönlü serilerde eşleme yığının ucuna kilitleniyordu.** `slicePositions`
     her serinin **kendi** normali üzerindeki işaretli izdüşümüdür; zıt normalli
     serilerde (kraniyokaudal ↔ kaudiokraniyal, ya da 90° çevrilmiş düzlem) aynı
     fiziksel konum **zıt işaret** üretir. `mapSliceByPosition` bu sayıları
     doğrudan karşılaştırıyordu → **19/20 kesit yanlış**; `parallelSeries` zıt
     normali «paralel» saydığı için senkron kapanmıyor, sessizce yanlış kesit
     gösteriliyordu. Artık izdüşümler normal yönelimine göre işaretlenir → 0/20.
  2. **Ref panelinde ±1 kesit.** Bir tekerlek adımı ana paneli ±1 oynatıyordu;
     5 mm ↔ 1 mm karşılaştırmasında bu **4 kesitlik** atlama demek. Ölçüm: 194
     durumun **105'inde** ana panel yanlış anatomik kesite gidiyordu. Yeni
     `stepOtherSeries()` hedef fiziksel konumu ana seride arar; **ana seri
     kapsamıyorsa kıpırdamaz**. Ölçüm: **124/194 daha iyi, 0 daha kötü**.

  Dosya sırası ters gelen serilerde eşleme zaten doğruydu (20/20) — bozulmadı.
  `npm run test:v-compare` (16 doğrulama).

  **Dürüst sınır:** en yakın kesit komşusu kullanılır, interpolasyon yok; hizalama
  katıdır (deformabl değil).

- **STOW kuyruk kapsamı + hata sınıflandırması (e-stow):** iki gerçek boşluk
  ölçülerek kapatıldı.

  1. **Kuyruk yalnız SEG/RTSTRUCT içindi.** KO, PR, rapor SR'ı ve TID 1500 ölçüm
     SR'ı geçici bir PACS hatasında **kayboluyordu**. `QueuedKind` artık
     `ko/pr/sr/sr1500` kapsar; uçtaki her yol (`maybeQueue`) geçici hatada
     kuyruğa başvurur. Anonim seri bilinçli olarak kuyruk dışı (kaynak görüntü
     kullanıcıda; kuyrukta kimliksiz çöp biriktirmiyoruz).
  2. **`isRetryableStowError` 7 kalıcı hatayı «yeniden denenebilir» sayıyordu.**
     Gerçek metinlerle ölçüldü: yapılandırma eksikliği, okunamayan SOP UID,
     geçersiz adres, doğrulanamayan yanıt, `PACS yanıtı: 409`, `PACS yanıtı: 422`,
     İngilizce `0008,1198`. Eski kural metinde `reddetti` ya da **parantezli**
     `(4xx)` arıyordu; `friendlyStatus` parantezsiz üretiyor ve DICOM JSON
     ayrıştırılamadığında red Türkçeleşmeden çıkıyordu. Sonuç: düzelmeyecek hata
     8 kez deneniyor, kuyrukta birikiyordu. Yeni çekirdek `src/lib/stowRetry.ts`:
     **önce kalıcı** koşullar, sonra yalnız **bilinen geçici** (5xx, 429, ağ),
     **bilinmeyen → stop** (asimetri bilinçli: bilinmeyeni geçici saymak sonsuz
     döngüye sokar).
  3. **Tür tahmini:** `attemptQueuedSend` türü koşulsuz `seg` kabul ediyordu;
     yeni türlerde doğru nesne yanlış SOP sınıfıyla doğrulanıp **her zaman**
     başarısız olurdu. Artık türe göre doğrulayıcı seçilir, bilinmeyen tür açık
     hatayla reddedilir.

  `tests/stow-queue.test.ts` içinde **kusuru kilitleyen** bir assertion vardı
  («yapılandırma eksikliği yeniden denenir») — doğru davranışa çevrildi.
  `npm run test:stow-retry` (53 doğrulama).

  **Dürüst sınır:** sınıflandırma metin tabanlıdır; tanımadığımız yeni bir PACS
  hata metni `stop` olur. Gerçek PACS'e gönderim bu testlerde yapılmaz.
- **TID 1500 yapı doğrulaması (c-sr-tid1500):** `src/lib/srTree.ts` üretilen
  DICOM SR belgesini **içerik ağacı olarak** yürür ve DICOM PS3.3 C.17.3.2
  kurallarını denetler: her içerik öğesi **ayrı item**, her item'ın **ilk
  attribute'u ConceptName `(0040,A043)`**, aynı item'da **yinelenen attribute
  yok**. Dışa aktarmada indirmeden **önce** koşar.

  Bu denetim yazılırken **gerçek bir kusur yakaladı**: `measurementGroupItem`
  tüm içerik öğelerini tek item'a düzleştiriyordu — bir ölçüm grubunda
  **5 adet `(0040,A010)` ve 5 adet `(0040,A040)` yinelenen attribute**. Eski
  test baytlarda **düz metin** aradığı için (kodlar ve izleme kimlikleri
  geçiyordu) kusur görünmüyordu. Ayrıca okuyucunun uzun-VR listesi yazıcıyla
  uyuşmadığında belgeyi yanlış ofsette bırakıp **sessizce «0 sorun»** diyordu —
  bu ikinci kusur da düzeltildi ve teste sabitlendi.

  `npm run test:sr-tree` (22 doğrulama): gerçek belgede 0 sorun, **kusurlu
  belgede kusur yakalanır** (doğrulayıcının kendi kanıtı), okuyucu ↔ yazıcı
  uzun-VR tutarlılığı.

  **Dürüst sınır:** tam DICOM doğrulayıcı değildir (IOP/Module, VR uzunluk
  kuralları, karakter setleri denetlenmez) ve belgenin gerçek bir izleyicide
  (dcm4che/Weasis) açıldığını **kanıtlamaz** — kurumun izleyicisinde açılması
  gerekir.
- **Alt grup yanlılık denetimi (t-validation):** `src/lib/modelBias.ts` alt
  grupları yan yana görmenin ötesine geçer: bir **referans grup** seçer (açıkça
  verilir ya da en büyük güvenilir grup — seçim `referenceHow` ile söylenir),
  farkı **karşılaştırma sayısına göre sıkılaşan** eşikle
  (`minDelta × (1 + ln k)`) karşılaştırır ve `fark-yok / uyari / incelenmeli /
  kanit-yok` üretir. Neden gerekli: 20 grubun AUC'sini yan yana görmek yanlılık
  kanıtı değildir — biri şans eseri düşük çıkar (çoklu karşılaştırma).
  `n < minN`, tek sınıf, `null` metrik ve referans yokluğu **hüküm vermez**;
  hiçbir koşulda «yanlılık yok» denmez. `/api/ai/evaluate` yanıtında `bias`
  alanı, denetimde yalnız sayılar; panel: Yönetim → AI performans →
  «Alt grup yanlılık denetimi». `npm run test:model-bias` (83 doğrulama).

  **Dürüst sınır:** istatistiksel yanlılık testi **değildir** (bootstrap, güven
  aralığı, permütasyon yok). `minDelta × (1 + ln k)` bir **büyüklük kuralıdır**,
  p-değeri değildir; klinik veya regülasyon kanıtı değil, kurum doğrulamasına
  girdidir.

- **Üretken taslak + üslup:** Rapor için izlenim taslağı üretilir (LLM varsa
  OpenAI uyumlu uç, yoksa kural tabanlı; yalnızca onaylanmış bulgular, kimlik
  gönderilmez). Hekimin geçmiş onaylı raporlarından kimliksiz üslup örneği
  seçilerek taslağın üsluba uyması sağlanır (`styleProfile.ts`).
- **Şablon makroları:** 24+ hazır bölge/protokol şablonu arasından arama/filtre;
  `[BOYUT]`/`[KONUM]` gibi yer tutucular tanınır, raporu onaylamadan önce
  "doldurulmamış şablon alanları" uyarısı gösterilir (`templateMacro.ts`).
- **Model belirsizliği:** AI skorları sınıf eşiğine göre SINIRDA/ORTA/GÜÇLÜ
  bandında gösterilir; bulgu kartlarına "model emin değil" notu eklenir.
  Bu kalibrasyon değildir — güven aralığı için doğrulama seti gerekir.
- **Önceki tetkik karşılaştırması:** Geçmiş çalışma ikinci panele konum senkronuyla
  açılır; aynı kategoriden bulgular için önceki çap/hacim ölçümüyle karşılaştırma
  notu gösterilir (`priorCompare.ts`). Piksel hizalaması (registration) yapılmaz.
- **Bildirimler:** Kritik/yüksek aday bulgularda uygulama içi zil, sunucudan
  webhook'a JSON POST (denetimde kanıt), alındı/iletildi/eskalasyon kaydı ve
  masaüstü tarayıcı bildirimi (izin akışlı). E-posta/SMS/çağrı için kurumsal
  sağlayıcı gerekir.
- **AI ısı haritası örtüsü:** CXR modeli pozitif sınıflarda aktivasyon haritası
  üretir; görüntüde saydamlık ayarlanabilir renkli katman olarak gösterilir
  (düşük aktivasyon gizlenir). Bu bir klinik araç değildir ve rapora işlenmez.
- **Anahtar kesit ve sunum durumu:** ★ ile seçilen anahtar kesitler rapora
  gider; ayrıca DICOM **Key Object Selection** (KO) ve **Grayscale Softcopy
  Presentation State** (GSPS/PR: pencere, döndürme, çevirme, referanslar) olarak
  dışa aktarılabilir (araç çubuğundaki "Dışa aktar"). PR rapor belgesi değildir.
- **Performans:** Pencere/seviye (WL/WW) dönüşümü tek geçişli tablo + renk
  paletiyle yapılır (`src/lib/window.ts`); bu sandbox'ta ölçülen kazanç 512²'de
  **2,1×**, 2048²'de **1,6×**, 4096²'de **1,7×** (`npm run bench:window`; tam
  tablo ve dürüst sınırlar **Özellikler → «Pencereleme hızı»** maddesinde).
  Kazanç `tests/perf-budget.test.ts` bütçesiyle kilitli (≥1,25×, gri fark ≤1).
  Kaydırmada komşu kesitler boş zamanda ön-işlenir (sınırlı önbellek; büyük
  grafiklerde bellek kapısı uygulanır).
- **3B imleç:** İmleç aracı (araç çubuğu) ile tıklanan noktada aynı çalışmanın
  (Frame of Reference) diğer panellerinin kesidi o hasta koordinatına atlar;
  paralel olmayan serilerde de nokta bazlı en yakın kesit seçilir.
- **Elektronik imza kaydı + NES makbuz doğrulaması:** Rapor ekranında imza kaydı
  paneli; SHA-256 içerik mühürü + imza sahibi + kurum + zaman + sürüm kanonik
  biçimde denetim zincirine (`report.esignature`) yazılır ve yeniden
  doğrulanabilir. Sağlayıcı makbuzu (JWS) **çevrimdışı** doğrulanır: algoritma
  beyaz listesi (`alg:none`/HS* reddi), makbuzdaki özetin rapor SHA-256'sıyla
  birebir eşleşmesi, `iss`/`aud`/`exp`/`nbf`, imzalayan anahtarın yaprak
  sertifikayla aynı olması, zincirin `NES_TRUST_ANCHOR_PEM` köküne bağlanması,
  imza anındaki sertifika geçerliliği **ve sertifika profili** (imzalayan yaprak
  `CA:TRUE` olamaz, ara halkalar CA olmalı, yaprakta EKU varsa belge imzalamayla
  bağdaşmalı). Zincir/profil tutmazsa nitelikli kayıt açılmaz (409) ve
  `POST /api/reports/[id]/signature/verify` saklanan delili yeniden doğrular.
  **Dürüst sınır:** bu kayıt kurumun nitelikli imza altyapısına bağlanmadıkça
  **NES sayılmaz**; arayüz ve her kayıt bunu açıkça yazar. İptal (OCSP/CRL)
  çevrimiçi sorgulanmaz (bilgi yoksa «kontrol edilemedi»), zaman damgası (TST)
  yalnız saklanır **doğrulanmaz**, `keyUsage` bitleri (digitalSignature) Node
  API'sinde okunamadığı için denetlenmez ve güvenilir kök tanımlı değilse
  "zincir-çapa-yok" uyarısı yazılır. Testler `npm run test:esign` +
  `npm run test:esign-receipt` (sertifika zinciri her koşuda `openssl` ile
  üretilir; depoda özel anahtar tutulmaz).
- **MSK ölçüm yardımcısı:** El bileği (radiyal inklinasyon/ulnar varyans), ayak bileği
  (Böhler, tibiofibular mesafe), ayak lateral (Meary, kalkaneal pitch) ve kalça AP
  (CE/Wiberg, asetabular indeks) protokollerini adlandırılmış noktalarla çizer;
  kenar-yapışmalı nokta seçimi ve aralık yorumu sunar (`src/lib/msk.ts`). **Tanısal
  model değildir**; kırık/landmark sınıflandırması bu sürümde yoktur.
- **ICD-10 / istem uygunluğu:** Rapor metninden yaklaşık ICD-10 önerileri ve
  ACR tarzı istem uygunluğu puanı (`src/lib/icd10.ts`). Öneriler raporda açıkça
  "yaklaşık eşleme; radyolog onayı şart" olarak etiketlenir.
  **Kurum kodlama veritabanı:** **Yönetim → Kodlama (ICD-10)** sekmesi kurumun
  kendi kısa kod listesini (kod + etiket + düz metin eşleme terimleri) ve kendi
  uygunluk kurallarını (modalite/bölge/terim/puan 1–9/gerekçe) yönetir
  (`src/lib/icdCatalog.ts`, `/api/templates/icd`, ayar `template.icd[.<org>]`).
  Rapor ekranında kurum kodları ◆ ile önce gelir; aynı kod iki kez önerilmez.
  **İstem endikasyonu:** MWL `0040,1002` (yedek `0040,1400`/`0032,4000`) ve FHIR
  `ServiceRequest.reasonCode`/`note` metni çalışma kaydına yazılır
  (`studies.indication`), iş listesinde
  satır başına uygunluk puanı gösterilir, çalışma açıldığında klinik bilgi
  boşsa ön doldurulur ve rapor ekranı puanı **istem formu** kaynağıyla hesaplar.
  Puan yalnız kural eşleşirse yazılır (eşleşmezse gerekçeli boş). **Sınır:**
  ACR/ICD tam tabloları lisanslıdır, kopyalanmaz — kurum kendi kısa listesini
  yönetir; öneriler kesin kodlama değildir (hekim onayı zorunlu).
- **Mobil/PWA:** `public/manifest.webmanifest` (tr-TR, tek başına ekran), 192/512 simgeler
  ve hizmet işçisi (`public/sw.js`). İşçi yalnızca statik varlıkları önbelleğe alır;
  API yanıtları ve paylaşım sayfaları önbelleğe girmez (`public/offline.html`).
  **Çevrimdışı çalışma listesi (opt-in):** Çalışma listesindeki «çevrimdışı kopya»
  anahtarı açılırsa, filtresiz liste bu cihazda **maskeli ve süreli** olarak saklanır
  (`src/lib/offlineWorklist.ts`): ad baş harflere, hasta no son 2 haneye indirgenir;
  görüntü, rapor metni, kurum ve çalışma UID'si **saklanmaz**; en çok 200 satır ve
  24 saat geçerlidir. Sunucuya/PACS'a hiçbir şey yazılmaz; çevrimdışıyken tablo
  salt-okunurdur (çalışma açılamaz) ve «📴 çevrimdışı kopya» şeridi kayıt zamanını
  gösterir. «kopyayı sil» veya çıkış (`logoutWithSso`) kopyayı cihazdan siler.
  **Bölgesel ölçek ve kaydırmalı düzen seçici (i-mobile):** `🧰 Tercihler` sayfasında
  **yazı tipi ölçeği** (`%100/%110/%125/%140`) ve **kontrast ölçeği** (`normal` /
  `etiketler belirgin` / `en belirgin`) seçilir; seçim anında uygulanır, hesaba ve
  tarayıcıya yazılır (`src/lib/displayScale.ts`, `html[data-font-scale]`,
  `html[data-contrast]`, açılışta `DisplayScaleInit`). Ölçek yalnız **arayüz
  metnini** büyütür: görüntü tuvali ve ölçüm çizgileri kendi piksel ölçüsünde kalır,
  bu yüzden tıbbi ölçüm değişmez. İş istasyonundaki ızgara düzeni açılır listesi yerine
  8 düğmeli **kaydırmalı şerit** (`src/components/LayoutPicker.tsx`) vardır; dokunmatik
  hedef ≥36 px, `radiogroup` semantiği, ok tuşlarıyla döngüsel gezinme ve
  `prefers-reduced-motion` desteği. **Sınır:** px ile sabitlenmiş `text-[10px]`
  mikro etiketler sabit kalır (ölçek zoom değildir) ve kontrast ölçeği tam WCAG
  temasının (`.hc`) yerini tutmaz — `hc` tüm sayfalarda geçerli ayrı tercihtir.
  **Sınır:** maskeleme kimlik sızıntısını azaltır ama kopya yine kişisel veridir;
  paylaşılan cihazda yalnız oturum süresince açık tutulmalı, cihaz saati yanlışsa
  TTL yanıltıcı olabilir.
- **Sesle dikte:** Rapor alanlarında Türkçe dikte (Web Speech API). Sayı sözcükleri
  ("yirmi beş" → 25), noktalama komutları (virgül / iki nokta / yeni satır / yeni
  paragraf / temizle), ölçü birimleri (milimetre → mm) ve tıbbi sözlük düzeltmeleri
  (`src/lib/dictate.ts`); aynı normalize katmanı `/api/reports/normalize` ile
  sunucuda da çağrılabilir. Dikte metni hekim metnidir; tarayıcı konuşma tanıma
  motorunu kullanır.
- **Hanging Protocol motoru:** 1×1'den 3×2'ye düzenler, modaliteye göre otomatik
  protokoller ve görsel özel protokol editörü (JSON içe/dışa aktarma)
- **Görüntü incelemesi:** US renkli Doppler, MR, direkt grafi ve diğer piksel içeren
  modalitelerde bütün kareler gerçek piksellerden ölçülür (sinyal/kontrast, RGB renkli
  alan oranı, kare değişimi); tıklanabilir kare tablosu vardır. **Bu tanısal AI,
  hastalık tespiti veya acil klinik triyaj değildir.** RGB Doppler rengi kan hızı değildir.
- **BT aday odak motoru:** Yalnızca BT beyin (kanama adayı) ve BT toraks (nodül
  adayı) için kural tabanlı, klinik olarak doğrulanmamış inceleme; kesit bazlı kutular,
  aday öncelik skoru ve yöntem kartı. MR/CR örneklerindeki ön tanımlı bulgular DEMO'dur.
- **Derin öğrenme ile gerçek AI çıkarımı (yerel, ücretsiz):** BT toraks serilerinin
  gerçek HU hacmi yerel AI worker'ındaki MONAI `lung_nodule_ct_detection` modeline
  (LUNA16 eğitimi, RetinaNet + ResNet50-3D) gönderilir; model nodül adaylarını kesit
  aralığı, normalize sınır kutusu ve skoruyla döndürür. Bulgular kural tabanlı
  adaylarla birleştirilir, otomatik anahtar kesit önerir ve rapora model kartıyla girer.
  **Çıkarım tamamen bu makinede çalışır; hasta verisi dışarı çıkmaz, ücretli servis
  kullanılmaz. Klinik doğrulanmamıştır; her bulgu radyoloji uzmanı onayı gerektirir.**
- **SUV varyantları:** SUVbw'ye ek olarak **SUVlbm** (Janmahasatian yağsız kütle) ve
  **SUVbsa** (Du Bois vücut yüzey alanı) — boy (0010,1020) ve cinsiyet (0010,0040)
  varsa otomatik, yoksa Nükleer tıp panelinde elle girilerek (`src/lib/suvVariants.ts`).
  Hesaplanamayan varyantta nedeni yazılır; değerler ölçüm değil hesaplanmış tahmindir.
- **Anotasyonlar PR (GSPS) içinde:** dışa aktarma menüsündeki sunum durumu belgesi
  artık ekrandaki ölçüm/işaretleri **grafik katmanı** olarak yazar (uzunluk/açı/ok →
  polyline, dikdörtgen/poligon → kapalı polyline, elips → ellipse, etiketler → metin
  nesnesi, her anotasyon kendi referans görüntüsüne bağlı). Kesiti kaynak SOP Instance
  ile eşleşmeyen anotasyon atlanır ve menü kaç tanesinin yazıldığını söyler
  (`src/lib/gspsGraphics.ts`). Her tür ayrı Graphic Layer kimliğiyle yazılır
  (LENGTH/ANGLE/COBB/RECT/ELLIPSE/POLY/…) ve **geri içe aktarma vardır:** seriyle
  birlikte yüklenen PR dosyası seriye bağlanır, «PR ölçümünü al» düğmesi grafikleri
  kesit eşleşmesiyle (SOP Instance UID) çalışma ölçümlerine çevirir; desteklenmeyen
  türler ve eşleşmeyen kesitler tahmin edilmeden atlanır ve sonuç diyaloğu nedenini
  yazar (`src/lib/gspsImport.ts`). Elips geometrisi DICOM PS3.3 C.10.6'ya uygundur
  (merkez + iki yarı-eksen ucu). **PR güncelleme akışı** da vardır: mevcut bir PR
  (`baseGsps`) verildiğinde eski grafik/metin/katman nesneleri koruyarak yeni
  pencere/anlatma birleştirilerek **yeni** PR üretilir — yeni SOP Instance UID
  üretilir ve eski instance'a not içinde referans verilir; referans kesit bu PR'ın
  sopUids'inde olmayan eski öğeler atlanır, aynı geometri + katman bir kez yazılır
  (`buildUpdatedPresentationState`, `tests/gsps-update.test.ts`). Belge rapor/imza değildir.
- **Sürükleyerek ölçüm düzenleme:** araç çubuğundaki **Düzenle** ile çizilmiş bir ölçümün
  tutamağı sürüklenir (o nokta taşınır) veya gövdesi sürüklenir (tüm şekil taşınır) —
  uzunluk, açı, Cobb, ok, sapma ve dikdörtgen/elips/elipsoid/çokgen ROI. ROI
  istatistikleri bırakınca güncel geometriyle yeniden hesaplanır; ROI taşındığında eski
  istatistik korunmaz, taşıma görüntü sınırına kırpılır (`src/lib/annotationEdit.ts`).
- **Ölçüm tablosu:** raporun «Ölçümler» bölümü **sütunlu tablo** olarak basılır
  (Kesit / Ölçüm / Değer / Ayrıntı) ve başlığında özet satırı («9 ölçüm · 4 kesit ·
  Uzunluk 5 · ROI 4») yer alır; ROI istatistikleri/SUV değerleri «Ayrıntı» sütununa
  taşınır, ayrıştırılamayan serbest satır kaybolmaz (`src/lib/measureTable.ts`).
- **Cümle → bulgu bağlantısı:** rapor metni cümlelere bölünür ve her cümle bir
  bulguya bağlanır (önce metindeki «Kesit N», yoksa bulgu etiketiyle ortak sözcük;
  eşleşme yoksa bağ kurulmaz). Rapor ekranında cümle listesi tıklanabilir: kesiti
  açar ve bulgu kutusunu vurgular; kapsam («3/4 cümle bağlı») yazılır
  (`src/lib/sentenceLinks.ts`). Bağ kalıcı olarak rapora yazılmaz, ekranda hesaplanır.
- **Okunabilirlik & terim sözlüğü:** hasta mektubu ekranı **Ateşman (1997)** indeksini
  (hece/sözcük, sözcük/cümle) hesaplar, sözel düzeyi ve hedef karşılaştırmasını gösterir
  (sade ≥ 70, standart ≥ 50) — hedef tutmuyorsa uyarır (`src/lib/readability.ts`).
  Kuruma özel terim sözlüğü satır başına `terim = karşılık` biçiminde girilir, yalnız
  sade düzeyde ve yerleşik sadeleştirmeden önce uygulanır. Ölçüm yaklaşıktır, yalnız
  Türkçe metinde anlamlıdır ve hekim onayının yerine geçmez.
- **Amaçlanan kullanım & sürüm:** «ℹ️ Hakkında» paneli amaçlanan kullanım cümlesini,
  kullanıcı kitlesini, **amaçlanmayan kullanımları** (klinik tanı, tarama/triyaj, rapor
  yerine geçme), bilinen sınırları ve düzenleyici durumu (**CE/FDA/IVDR belgesi yoktur**)
  tek kaynaktan gösterir (`src/lib/intendedUse.ts`); durum çubuğunda sürüm numarası
  tıklanabilir uyarı olarak durur ve yazdırma raporunun altbilgisine sürüm + düzenleyici
  durum basılır. Sürüm derlemeden gelmezse `0.1.0-demo (derleme dev)` yazar — uydurma
  sürüm numarası kullanılmaz.
- **PET SUV pencereleri:** PET serisinde SUV factor varsa pencere çubuğunda
  **SUV biriminde** hazır ön ayarlar görünür (0–2,5 / 0–5 / 0–10 / 0–15) ve modality
  penceresine çevrilerek uygulanır (`src/lib/petWindows.ts`). Factor yoksa ön ayarlar
  hiç listelenmez; bu bir görüntüleme yardımıdır, eşik tabanlı lezyon seçimi değildir.
- **Kısayollar:** görüntüleyicinin **12 eylemi** (kesit ileri/geri, döndür, yatay/dikey
  çevir, anahtar kesit, renk ters çevir, görünümü sıfırla, yakınlaştır/uzaklaştır, seri
  ileri/geri) Tercihler sayfasından atanabilir (`src/lib/shortcuts.ts`); çakışma uyarılır,
  bozuk kayıt varsayılana döner. Ayar **bu tarayıcıda**, **hesapta** ve — yönetici
  tanımladıysa — **kurum politikasında** saklanır (`org_preference_policies`,
  `src/lib/orgShortcutPolicy.ts`). Kurum, tek tek eylemleri **kilitleyebilir**
  (`locked`): kilitli eylemin tuşu her kullanıcıda kurum değerinden gelir, kişisel kayıt
  onu ezemez; yok sayılan kişisel atama yanıtta `lockedIgnored` ve denetimde açıkça
  raporlanır (sessiz yutma yok). Kilitli eylem tuşsuz olamaz (400). Görüntüleyici etkin
  haritayı açılışta ve sekmeye dönüşte `/api/profile/preferences`'tan alır — **politika ve
  kilit canlı uygulanır**; sunucuya ulaşılamazsa cihaz kopyası kullanılır (çevrimdışı
  görüntüleme tuşsuz kalmaz). Test: `test:shortcuts`, `test:org-shortcut-policy` (79),
  `test:org-shortcut-policy-integration` (kilit: tuşsuz eylem reddi, kişisel kaydın
  kilitli eylemi ezememesi + raporlanması, kilit kalkınca geçerlilik).
- **Kurum görünüm politikası (f-prefs):** aynı Yönetim → **Kurum politikası** sekmesinde
  kurum; **tema**, **yazı tipi ölçeği** (%100/%110/%125/%140) ve **bölgesel kontrast**
  için varsayılan tanımlar (`src/lib/displayPolicy.ts`, `org_preference_policies` anahtarı
  `display`; yönetici ucu `GET/PATCH/DELETE /api/admin/preferences/display`). Alan bazında
  **kilit** vardır: kilitli alan her kullanıcıda kurum değerinden gelir, kişisel kayıt onu
  ezemez; Tercihler sayfasında alan devre dışı bırakılır ve **«kaynak: kurum»** yazar,
  kullanıcı yine yazmaya çalışırsa sunucu değeri geri alır ve `displayLockedIgnored` ile
  **hangi alanın yok sayıldığını** söyler. Kilitli alanın kurum değeri zorunludur (400).
  Politika açılışta `/api/profile/display` ile uygulanır (ilk boyama cihaz kopyasıyla başlar,
  sunucu yanıtı gelince politika devreye girer); kilitli tema görüntüleyici üst çubuğundaki
  seçiciyi de kapatır. `displaySet` işareti sayesinde tercih kaydı tam nesne olarak yazılsa
  bile kurum varsayılanı sessizce kapanmaz. Değişiklikler `admin.display_policy`
  (`admin.display_policy.reset`) olarak denetlenir. Statik demoda kurum deposu yoktur; yazma
  **503** ile açıkça reddedilir. Test: `test:display-policy` (64),
  `test:display-policy-integration` (org kapsamı, 400'ler, kilit + raporlama, silme, denetim).
  **Sınır:** politika arayüz metniyle ilgilidir; işletim sistemi/monitör düzeyindeki
  erişilebilirlik ayarları (OS kontrast teması, renk profili) ve görüntü tuvali ölçeği
  kapsam dışıdır.
- **Seri bütünlüğü:** yükleme sırasında kesit aralığı denetlenir; medyan aralığa göre
  **tahmini eksik kesit** ve **yinelenen kesit** sayısı uyarı olarak gösterilir
  (`src/lib/sliceGaps.ts`). Sayım tahmindir; kesitler otomatik doldurulmaz.
- **Raporlama:** taslak → onay akışı, bulgu bazlı hekim doğrulaması (**reddedilen ve
  düzenlenen her bulgu için hekim gerekçesi zorunlu** — `src/lib/findingReview.ts`;
  gerekçe eksikse onay arayüzde ve `/api/reports` tarafında reddedilir, gerekçeler
  raporda «Hekim gözden geçirme gerekçeleri» olarak basılır ve `findings_reason`
  sütununda saklanır; serbest metindeki cümle → bulgu bağları da kaydet/onayla ile
  `finding_links` sütununa ve sürüm anlık görüntüsüne yazılır, hekimin **elle**
  düzeltmesi metin değişmediği sürece yeniden uygulanır — `src/lib/reportLinks.ts`), sürümleme,
  addendum (ek, imza kaydıyla ilişkilendirilebilir), A4 yazdırma, FHIR R4 DiagnosticReport dışa aktarma, ikinci okuma (peer review) kaydı
- **CSP ihlal raporları → denetim/SIEM:** CSP'ye `report-uri` eklendi; tarayıcı
  raporları `/api/csp-report` ucuna düşer, `csp.report` denetim satırı olarak
  zincire yazılır ve `audit_delivery` kuyruğuyla (CEF, `AUDIT_SIEM_URL` varsa
  HMAC imzalı POST) SIEM'e akar. Kimliksiz uç olduğundan gürültü filtresi
  (IP başına 30/dk + aynı satır 60 sn bastırma) ve kontrol-karakteri temizliği
  uygulanır; rapor gövdesinin tamamı yerine yalnız özet (yönerge|engellenen|köken)
  saklanır. Tek örnekli süreç-içi filtre; çok örnekli dağıtımda Redis sayacı yoktur.
- **Metadata + BulkDataURI (OHIF uyumu):** `/api/pacs/metadata` örnek DICOMweb
  metadata'sını döndürür; pikseli `BulkDataURI` olarak veren sunucularda baytlar
  `/api/pacs/bulkdata` vekilinden indirilir. Vekil yalnız yapılandırılan PACS
  host'una istek yapar (şema/host/port/userinfo denetimi — SSRF koruması), her
  indirme denetime yazılır; istemci yardımcısı `wadoClient.fetchPixelData()`
  (`src/lib/bulkdata.ts`). Görüntüleyicinin içe aktarma hattı henüz instance
  WADO ile tam indirme yapıyor; metadata-first geçiş ayrı iştir.
- **Sürüm geçmişi ve geri yükleme:** her kayıt/onay sürüm olarak anlık görüntüsüyle
  saklanır; rapor ekranındaki «Sürüm geçmişi» panelinde iki sürüm arasında
  **satır bazlı metin farkı** (teknik/bulgular/izlenim/öneri; klinik anlam
  çıkarımı yapılmaz) ve **«Bu sürüme dön»** ile geri yükleme vardır — geri
  yükleme geçmişi değiştirmez, içeriği YENİ sürüm olarak yazar ve rapor
  taslağa döner (yeniden onay gerekir). Onaylı rapora geri yükleme 409 ile
  reddedilir. Eski anlık görüntüler tam bulgu tablosu içermez; yalnız metin
  geri yüklenirken bulgu tablosu korunur ve kullanıcıya bildirilir. Anlık
  görüntü, her kayıt anında teknik/bulgular/izlenim/öneri metinlerini,
  bulgu onay/gerekçe durumunu ve tam bulgu tablosunu (`findingsJson`) içerir
  (`src/lib/reportDiff.ts`, `POST /api/reports/[id]/restore`).
- **Süreli paylaşım:** onaylı rapor için süre seçilebilir (24 saat–30 gün), kapatılabilir,
  filigranlı salt okunur bağlantı (`/paylas/<token>`); her erişim denetimde işlenir.
  **Alıcı doğrulaması:** bağlantı oluştururken isteğe bağlı **6 haneli erişim kodu**
  verilebilir; kod sunucuda yalnız scrypt özeti olarak saklanır, sayfa/JSON/görüntü
  kareleri token'a özgü HttpOnly çerez olmadan **sunulmaz**, 5 yanlış denemede 15 dakika
  kilit uygulanır (`src/lib/shareAccess.ts`, `POST /api/shares/<token>/unlock`).
- **Görüntü paylaşımı (f-share):** Dışa aktar ▾ → *Anonim kesit paylaş* ile seçilen kesit
  aralığı pencere/seviye uygulanmış **anonim JPEG** olarak süreli bağlantıya eklenir
  (en fazla 24 kesit, kesit ≤1024 px, paket ≤6 MB; uzun aralıkta eşit aralıklı örnekleme;
  `src/lib/shareImage.ts`). Kareler `/api/share/<token>/image/<n>` ucundan `image/jpeg` +
  `no-store` ile servis edilir; filigranlı sayfa salt okunur ve indirmesizdir, her açılış
  denetime yazılır. Ham DICOM gönderilmez, hasta kimliği görüntüye yakılmaz, ölçüm/AI
  çizimi paylaşılmaz; bağlantı kapatılınca ya da süresi dolunca görüntü blob'u sunucuda
  **silinir**. Paketteki JPEG'ler uygulama anahtarıyla şifreli nesne deposunda tutulur;
  indirme/zoom engeli yalnız tarayıcı düzeyindedir (ekran görüntüsü alınabilir).
  **Erişim kodu + QR:** aynı diyalogda isteğe bağlı 6 haneli kod verilir (istemci ve
  sunucu aynı kuralla doğrular); bağlantı oluşunca **QR** tarayıcıda üretilir
  (`src/lib/shareLink.ts`, `test:share-link`). QR **yalnız bağlantıyı** taşır; kod
  kareye gömülmez ve ayrı kanaldan iletilmesi uyarısı gösterilir. Kod verilmezse
  «bağlantıyı bilen herkes açar» yazılır. Aynı QR kartı (`ShareQrCard`) onaylı
  rapor ekranındaki bağlantı oluşturma sonucunda da gösterilir.
- **Kohort oluşturucu (h-cohort):** Çalışma listesi → **Kohort** sekmesinde
  süzgeç (modalite, bölge, tarih aralığı, durum, triyaj, rapor durumu, kesit sayısı)
  kaydedilir. Kohort **hasta seçmez**, kaydedilmiş bir süzgeçtir; önizleme sayaç +
  örnek satır verir (`src/lib/cohort.ts`, `cohorts` tablosu, `/api/cohorts`).
  CSV/JSON dışa aktarımı **de-identified manifesttir**: hasta adı/numarası ve
  serbest açıklama yoktur; yalnız UID, modalite, bölge, tarih, kesit, durum,
  triyaj ve rapor durumu. Yanıt akışlıdır, 5000 satırla sınırlıdır (aşılırsa
  `x-cohort-truncated: 1`), CSV'de formül enjeksiyonu kaçışı vardır. UID, PACS'te
  yeniden kimliklendirilebildiği için dışa aktarım radyolog/yönetici yetkisinde,
  kurum kapsamlı ve `cohort.export` denetim kayıtlıdır. **Sınır:** kohort → toplu
  anonim DICOM ZIP orkestrasyonu yoktur (anonim DICOM dışa aktarımı çalışma
  başına yapılır), streaming akışlı yanıttır ama sorgu bellekte 5000 satırla
  sınırlıdır ve bölge araması SQL `lower()` ile yapılır (Türkçe İ/ı katlaması tam
  değildir).
- **Ekip çalışma etiketleri (h-label):** Çalışma listesindeki 🏷 düğmesiyle sabit
  sözlükten etiket eklenir/kaldırılır (tümör konseyi, ikinci okuma, acil, takip,
  eğitim, araştırma, kalite). Serbest metin/not alanı **yoktur** — hasta kimliği
  taşıyamaz. Kayıt **append-only**'dir: olay silinmez, sürüm numarası ve «kim ne
  zaman» geçmişi ekipte görünür (`src/lib/studyLabels.ts`, `study_label_events`,
  `/api/studies/<id>/labels`). Eşzamanlı yazım çalışma satırı kilidi +
  `(study_id, seq)` benzersizliğiyle serileşir; yinelenen istek olay yazmaz.
  Yazma yalnız radyolog/yöneticide, okuma tüm oturumlu rollerde; kurum dışı
  çalışma 404 verir ve her değişiklik denetim kaydına yazılır. **Etikete göre
  süzgeç + rozet:** `GET /api/study-labels` her etiketin **etkin** çalışma sayısını
  (kurum kapsamlı) verir; çalışma listesinde çip süzgeci ve satır rozetleri
  görünür, `/api/studies?label=` sunucu tarafında süzer. **Kuruma özel sözlük:**
  `/api/admin/study-labels` ile yönetici etiket tanımlar (kimlik Türkçe metinden
  slug, kurum başına 20, `study_label_vocabulary`); tanım **silinmez, emekliye
  ayrılır** — yeni işaretlemede önerilmez ama geçmiş kayıtlar görünür kalır.
  **Bildirim/atama:** `acil` (yüksek) ve `ikinci okuma` (orta) eklendiğinde zil
  bildirimi (`kind='label'`) + tanımlı dış kanallara `study_label` olayı gider;
  gövde **kimliksizdir** (etiket, modalite, UID; hasta adı/numarası yok) ve UID
  yoksa bildirim yazılmaz. **Sınır:** etiket klinik karar değildir; dış etiketleme
  platformu (MONAI Label) köprüsü ve bölge/lezyon düzeyi etiketleme yoktur;
  çalışma başına 500 olay sınırı vardır.
- **İş akışı:** çalışma listesi, PACS (DICOMweb QIDO/WADO — hazır sistem ayarları, şifreli kimlik, bağlantı testi), HBYS istem alımı,
  kritik bulgu bildirimleri, şifreli sunucu depolaması, hash zincirli denetim kaydı

## Hızlı başlangıç (Docker Compose — önerilen)

```bash
cp .env.example .env        # POSTGRES_PASSWORD, APP_DB_PASSWORD, DATA_ENCRYPTION_KEY doldurun
docker compose up --build -d
```

Ardından `http://localhost:3000` adresini açın. Compose sırayla `db-init` (uygulama
rolu `arena_app` — sahip değil, NOSUPERUSER/NOBYPASSRLS), `migrate` (şema + RLS
politikası + denetim) ve `app` (`TENANT_RLS=force`, `RLS_STRICT_START=1`) çalıştırır;
denetim kırılırsa uygulama başlamaz. Durum: `http://localhost:3000/api/health`,
ayrıntı: `docs/KURULUM_VE_KULLANIM.md` §3.4.

Varsayılan Compose uygulama portunu Docker varsayılan adresinde yayımlar (genellikle
tüm arayüzler). Aynı hostta
ters vekil kullanıyorsanız `.env` içinde `APP_BIND_ADDRESS=127.0.0.1:` seçip servisi
yeniden oluşturabilirsiniz. Bu, portu yalnız host loopback'e bağlama tercihidir;
vekili, TLS'i veya yükleme korumasını kurmaz ve tüm ağ yollarını kapattığının
kanıtı değildir. Uyumlu Docker sürümü/ağ topolojisinde gerçek erişimi sınayın;
ayrıntı ve kısıtlar: `docs/DIZ_GIRIS_KORUMASI.md`.

Yerel derin AI (MONAI akciğer + ICH beyin + diz MR segmentasyonu modelleri) **ayrı bir servis**tir:

```bash
docker compose --profile ai up --build -d   # ilk açılışta ~231 MB model indirir
```

Worker kapalıyken BT analizi kural tabanlı motora düşer ve ekran “worker: kapalı”
olarak bunu belirtir; hasta verisi bu servise yalnızca makine içinden gider.

## Kurulum paketleri — Windows · Linux · macOS

Tüm kurulum dosyaları **orijinal dosya yollarıyla** tek arşiv üretilir:
`dist/ATIKVIEWER-<sürüm>-kurulum.zip` (`bash packaging/universal/build-source-zip.sh`).
Uygulama içindeki **📦 Kurulum → `/paketler`** sayfası bu arşivi
`public/downloads/` altında bulduğunda doğrudan indirme bağlantısı sunar; yoksa
üretim komutunu gösterir. Ayrıntılı yol ve komut tablosu:
**[packaging/README.md](packaging/README.md)**.

| İşletim sistemi | Tek komutla kurulum | Paket üretimi |
|---|---|---|
| Windows | `windows\Kurulum.bat` | `windows\Paket.ps1` → `dist\*-Setup.exe` |
| Linux (Debian/Ubuntu/Fedora/Arch) | `bash packaging/linux/install.sh` | `bash packaging/linux/build-deb.sh` → `dist/*.deb` |
| macOS | `bash packaging/macos/install.sh` | `bash packaging/macos/build-dmg.sh` → `dist/*.dmg` |
| Her işletim sistemi (Docker) | `docker compose up --build -d` | — |
| Çapraz platform arşivi | `bash packaging/universal/build-source-zip.sh` | `dist/*-kurulum.zip` |
| Kurulum sonrası denetim | `bash packaging/universal/verify.sh` | `dist/ATIKVIEWER-dogrulama-*.log` |

Windows Setup ile kurulan sürüm, her başlatmada en son kararlı GitHub sürümünü
kontrol eder; yeni sürümün kurulum dosyasını SHA-256 ile doğrulayıp sessizce
kurar, Node bağımlılıklarını ve uygulama derlemesini yeniler. Uygulama zaten
çalışıyorsa veya kaynak koddan geliştirme modunda başlatılıyorsa güncelleme
uygulanmaz. `.env` ve `.data` korunur. Linux/macOS paketlerinde güncelleme
şimdilik Releases sayfasından elle yapılır. v0.1.0 Windows kurulumlarının bu
özelliği edinmesi için v0.2.0 Setup'ı bir kez elle kurması gerekir; sonraki
sürümler otomatik alınır.

Ücretsiz yerel yapay zekâ (MONAI akciğer + ICH beyin + diz MR segmentasyonu modelleri) için:
`ai-worker/setup_model.py` → `ai-worker/server.py` (yalnız `127.0.0.1:8787`,
hasta verisi dışarı çıkmaz, ücretli servis kullanılmaz).

## Manuel kurulum

Gerekenler: Node.js 22+, PostgreSQL 16+

```bash
npm ci
cp .env.example .env        # DATABASE_URL doldurun
npx drizzle-kit push        # şemayı uygula
npm run dev                 # http://localhost:3000
```

Üretim derlemesi:

```bash
npm run build
npm start
```

### Uzak/konteyner önizlemede çalıştırma (iframe, farklı köken)

Geliştirme sunucusunu bir bulut sandbox'ında veya IDE önizlemesinde (sayfa **başka
bir kökende** iframe içinde açılır) çalıştırırken iki ayar gerekir — ikisi de
üretim davranışını değiştirmez:

```bash
PORT=38247
npx next dev -p 38247 -H 0.0.0.0   # 0.0.0.0 şart: ters vekil 127.0.0.1'e ulaşamaz
```

- `next.config.ts` → `allowedDevOrigins` (varsayılan `*.e2b.app`, `localhost:38247`,
  `127.0.0.1:38247`; ek kökenler `PREVIEW_ORIGINS=a.example,b.example` ile). Bu liste
  olmadan Next.js 16 sunucu eylemlerini/HMR'i reddeder ve sayfa hidrasyonu sessizce kırılır.
- `PREVIEW_EMBED=1` → **yalnız `NODE_ENV !== "production"` iken** CSP'de
  `frame-ancestors *` yazılır ve `X-Frame-Options` gönderilmez (aksi hâlde önizleme boş
  görünür). Üretimde `frame-ancestors 'self'` + `X-Frame-Options: SAMEORIGIN` aynen kalır.
- `.env` (gitignore'lu) en az `DATABASE_URL` + `DATA_ENCRYPTION_KEY` (base64, 32 bayt)
  içermeli; yerel Postgres yoksa arayüz açılır, DB'ye bağlı uçlar `503` döner
  (`/api/health` → `{"ok":false,"check":"ready"}`) — bu beklenen davranıştır, tahmin edilmez.

> **Windows — tek komutla kurulum (önerilen):** betik önkoşulları (Git, Node.js,
> Python), yapay zekâ paketlerini (`ai-worker/requirements.txt`) ve modelleri
> (akciğer ≈84 MB + beyin ≈147 MB) kendisi kurar:
>
> ```bat
> windows\Kurulum.bat     :: kurulum (ilk seferde PyTorch ≈2 GB iner)
> windows\Baslat.bat      :: AI worker + görüntüleyici + tarayıcı
> windows\Dur.bat         :: çalışırken kapat
> ```
>
> Elle kurulum, PostgreSQL (opsiyonel), CUDA ve **sık karşılaşılan hataların
> çözümleri** için **[docs/WINDOWS_KURULUM.md](docs/WINDOWS_KURULUM.md)** —
> tüm işletim sistemleri için görsel + videolu kılavuz: **[docs/KURULUM_VE_KULLANIM.md](docs/KURULUM_VE_KULLANIM.md)**:
>
> ```powershell
> git clone https://github.com/CehennemGibiyim/ArenaViewer.git
> cd ArenaViewer
> Copy-Item .env.example .env
> npm ci
> npx drizzle-kit push --config=drizzle.config.ts
> npm run dev                 # http://localhost:3000
> ```

### Yerel Derin AI (ai-worker)

Derin öğrenme çıkarımı ayrı bir yerel süreçte çalışır (Next.js'ten bağımsız,
yalnızca `127.0.0.1:8787`):

```bash
# Python 3.11–3.14 + (tercihen) CUDA'lı torch
python -m venv .venv
.venv/Scripts/pip install -r ai-worker/requirements.txt   # torch, monai, cv2, skp, nnunetv2…
python ai-worker/setup_model.py     # akciğer ≈84 MB + beyin ≈147 MB
python ai-worker/setup_knee_model.py # (opsiyonel, diz MR segmentasyonu) ≈1,6 GB, MIT
python ai-worker/server.py          # worker'ı başlatır (CPU'da da çalışır, yavaş olur)
```

- Windows'ta tüm bu adımları betik yapar: `windows\Kurulum.bat` (bkz. docs/WINDOWS_KURULUM.md §0).
- Akciğer (BT) modeli: `~/.cache/atikviewer-ai/model/model.pt` (`ATIK_MODEL_DIR` ile değiştirilebilir).
- Beyin (ICH) modeli: `~/.cache/atikviewer-ai/brain` (7 × `.safetensors`, MIT/RSNA).
- Diz MR segmentasyonu: `~/.cache/atikviewer-ai/knee` (nnU-Net v2 cascade, `aagatti/nnunet_knee`, MIT, OAI-ZIB;
  yalnız fold_1 3d_lowres + 3d_cascade_fullres indirilir; `ATIK_KNEE_DIR` ile değiştirilebilir).
  T2 sagittal diz MR için 9 yapı (medial/lateral menisküs, 4 kıkırdak, femur/tibia/patella kemiği) maskesi ve
  tahmini mL hacmi amaçlanır. **Diz panelinde SEG/RTSTRUCT indirme ve PACS gönderimi geometri doğrulanana
  kadar kapalıdır.** Yırtık/dejenerasyon sınıflaması yoktur; sonuçlar araştırma amaçlıdır, klinik kullanım
  için doğrulanmamıştır. Kendini bildirilen Dice ≈ 0,84 (menisküs) / 0,906 (ortalama); prospektif
  doğrulama yoktur. Ağırlıklar depoda gömülü değildir — `python ai-worker/setup_knee_model.py` ile indirilir.
  **Cascade uyumluluğu açık risk:** Worker yalnız full-resolution komutu çalıştırır; önceki aşama maskesini
  sağlamaz. Plan okunamazsa veya önceki aşama gerektirirse worker çıkarımı başlatmadan reddeder.
  Gerçek model planı ve çalışması henüz doğrulanmadığından çıkarımın başarısı bilinmiyor.
  Ayrıntılar ve çevrimdışı plan incelemesi: `ai-worker/models/NOTICE-KNEE.md`.
- Akciğer grafisi (CXR) modeli: repoda `ai-worker/models/cxr_densenet121_medx_320.onnx`
  (Medical_X DenseNet121, Apache-2.0, 28 MB). Öncelik sırası:
  `CXR_MODEL_PATH` → `~/.cache/atikviewer-ai/cxr/` (`ATIK_CXR_DIR`) → depodaki dosya.
  Türetimi: `python ai-worker/tools/export_cxr_onnx.py --verify`;
  kaynak lisansı/bildirim: `ai-worker/models/LICENSE.Medical_X.txt` + `NOTICE.md`.
- Durum: `GET /api/deep-scan` → `{"worker":"up"|"down", ...}`; worker `/health` içinde
  `cxr.modelFile` / `cxr.modelLoaded` / `knee.modelFile`. Diz MR uç noktası:
  `POST /api/deep-scan?protocol=knee` (gzip int16, ham MR sinyali; yanıt gzip(uint8 etiket hacmi)
  + `x-dims` / `x-elapsed-ms` başlıkları). Uygulamada MR diz serisi açıkken araç çubuğunda
  **🦵 Diz MR** düğmesi görünür (lazy yükleme sürerken kilitlidir).
- Uygulama içinde BT toraks analizi otomatik olarak bu uca gider; worker kapalıysa
  kural tabanlı motor devam eder ve uyarı satırı gösterilir.
- Direkt grafilerde (CR/DX/RG) ise yerel CXR modeli çalışır: 14 torasik bulgu için olasılık
  tablosu + **Grad-CAM ısı haritası** örtüsü. Model lokalizasyon kutusu vermez; bulgular
  "aday" sayılır, klinik doğrulaması yoktur ve skorlar kalibre olasılık değildir.
  Hasta görüntüsü yalnızca bu makinedeki worker'a gider, dış ağa çıkmaz.
- Not: Büyük HU hacimleri için `next.config.ts` içinde gövde sınırı 700 MB'a ayarlıdır.

### HBYS/RIS köprüsü (HL7 v2 MLLP — sipariş + sonuç)

Kurum içi HBYS, teknik olarak `ORM^O01` sipariş ve `ORU^R01` **sonuç** (iadesi)
mesailarını TCP/MLLP ile gönderir. Bu mesailleri ArenaViewer'ın `/api/his/orders`
ve `/api/his/results` ucuna çeviren ayrı bir dinleyici script'i vardır:

```bash
HIS_API_KEY=<ayarlardaki anahtar> HL7_PORT=2575 npm run hl7:mllp
```

- Dinleme: `HL7_HOST`/`HL7_PORT` (varsayılan `127.0.0.1:2575`); kurum ağına açarken `HL7_HOST=0.0.0.0`.
- Hedef: `HIS_BASE_URL` (varsayılan `http://127.0.0.1:3000`) → `/api/his/orders`, `x-api-key` başlığı ile.
- Yanıt: PACS/HBYS'e `MSA|AA` (kabul), `AR` (eksik alan) veya `AE` (ulaşılamadı) ACK'i döner.
- Ayrıştırma: `src/lib/hl7.ts` (saf fonksiyonlar, `npm run test:hl7`).
- **ORU^R01 sonuç:** OBR-2 accession, OBR-4 modalite kodu, OBR-16 vücut bölgesi,
  OBR-7 sonuç zamanı, OBX-5 sonuç metni; `src/lib/resultPull.ts` `resultFromHl7` ile
  çıkarılır → `/api/his/results` kuyruğuna yazılır (belirsizse eşleşme YAPILMAZ).

### Modality Worklist (MWL) — modalite konsolu

Modalitenin "bugün hangi işler beni bekliyor" listesi DICOM MWL'den gelir. ArenaViewer
üç kaynağı sırayla dener (`src/lib/mwl.ts` ayrıştırma, `pacs.ts` `fetchMwl()`):

1. **MWL kökü** — Yönetim → Entegrasyon → *MWL kökü* (ör. `…/dcm4chee-arc/aets/AET/rs`),
2. **DICOMweb** — QIDO/WADO kökü üzerinden `GET …/modality-worklist?modality=CT&scheduled-date=20260115`,
3. **DIMSE C-FIND köprüsü** — Node'da DIMSE yığını yok; köprü ayrı süreçte C-FIND yapar:

```bash
MWL_PACS_HOST=10.0.0.20 MWL_PACS_PORT=104 MWL_PACS_AET=ORTHANC npm run mwl:cfind
# → http://127.0.0.1:2580/cfind ; Yönetim'de "DIMSE köprüsü" alanına yazın
```

- Liste: **Çalışma listesi → İş listesi (MWL)** sekmesi (tarih, modalite, açık işler süzgeci).
- "Çalışmaya al" ögeyi yerel çalışmaya çevirir (`POST /api/his/mwl`, denetim `his.mwl_to_study`);
  DICOM StudyInstanceUID varsa korunur, PACS'ten gelen görüntü aynı UID ile eşleşir.
- `findscu` (dcm4che) yoksa `MWL_BACKEND=bin` + `MWL_BIN` ile kendi C-FIND betiğinizi bağlayın;
  köprü ham Implicit VR yanıtını da DICOM JSON'a çevirir (`parseImplicitVr`).

### MPPS, ADT ve çoklu AET yönlendirme

MWL **yapılacak** işi verir; işin **yapıldığını** modalite MPPS ile bildirir. Node içinde
DIMSE (TCP/PDU) yığını yoktur; ArenaViewer sözleşmeyi ve eşleştirmeyi tutar, ağ geçidi
dcm4che/Orthanc/Mirth olur.

```bash
# Ağ geçidi olayı (DICOM JSON) → /api/his/mpps
HIS_API_KEY=<anahtar> npm run mpps:bridge -- olay.json
cat olay.json | HIS_API_KEY=<anahtar> npm run mpps:bridge
```

- Sözleşme: `src/lib/mpps.ts` (N-CREATE `IN PROGRESS`, N-SET `COMPLETED`/`DISCONTINUED`;
  `COMPLETED` için bitiş saati, `DISCONTINUED` için gerekçe **zorunlu**).
- Uygulama: `IN PROGRESS → okunuyor`, `COMPLETED → bekliyor` (onay değil), `DISCONTINUED`
  çalışma **açmaz**; imzalı (`onayli`) çalışma MPPS ile geri alınmaz, yinelenen bildirim yazılmaz.
- Eşleşme: Study Instance UID, yoksa accession. İkisi de yoksa olay reddedilir (tahmin yok).
- **ADT** (`/api/his/adt`, `src/lib/hl7Adt.ts`): `A08/A31` hasta güncellemesi (boş alan
  yazılmaz → ad silinmez), `A40/A41` birleştirme (MRG-1 eski kimlikler → PID-3 hedef,
  eski kimlikler `legacy_patient_ids`'te emekli). Şifreli `patient_id` alanında SQL eşitliği
  çalışmadığı için arama **çözerek** yapılır.
- **ADT sonrası açık çalışma uyarısı:** kaydı gerçekten etkileyen `A08/A31` güncellemesi
  (`updated > 0`) ya da `A40/A41` birleştirmesi (`merged > 0`) bildirim ziline **kimliksiz**
  `adt` satırı yazar (`src/lib/adtNotify.ts`, `notifyAdtChange` in `src/lib/server/adtRepo.ts`):
  hasta adı/numarası/tarihi metne girmez, birleştirme güncellemeden yüksek önemdedir
  (`orta` / `bilgi`), olay anahtarı HL7 yeniden gönderiminde sabittir → aynı uyarı yinelenmez.
  **Kurum sınırı:** yazma yalnız hasta kimliği kanıtlanabildiğinde yapılır (`matchedUids`);
  kurum kapsamı dışında çalışan işlem uyarı **yazmaz** (kurum dışına hasta hareketi sızmaz).
  Zilde ayrı **«HBYS kimlik»** sekmesi vardır; bu satırlar kapanış döngüsüne (SLA/eskalasyon)
  **girmez** (`GET /api/notifications?kind=adt`). **Açık görüntüleyici kendiliğinden
  yenilenmez** — kullanıcı uyarıyı görüp çalışmayı listeden yeniden açar.
- **Çoklu AET:** `PACS_AET_ROUTES="CT1=https://pacs-a/api,CT;MR1=https://pacs-b/api;*=https://pacs/api,US"`
  — sıra: AE+modality → AE → joker; eşleşme yoksa varsayılan PACS ve gerekçe görünür.
- Testler: `npm run test:hl7-adt`, `npm run test:mpps` (MPPS yükü Implicit VR LE baytlara
  yazılıp `mwl.ts` okuyucusuyla geri okunur).

### FHIR girişi — ServiceRequest/ImagingStudy

Kurum FHIR sunucusu (OHIF/Microsoft Fabric tipik HIS entegrasyonu) **sipariş** ve
**çalışma** bilgilerini FHIR R4 kaynaklarıyla gönderir. ArenaViewer bu girişi
`src/lib/fhirIn.ts` ile ayrıştırır ve çalışma kayıtlarına `fhir` kaynaklı yazar
(HL7/MWL/MPPS ile aynı `upsertStudy` köprüsü):

```bash
# Köprü süreci: periyodik çekim (ServiceRequest + ImagingStudy) → /api/his/fhir
FHIR_URL=https://fhir.kurum/fhir/r4 FHIR_TOKEN=xxx npm run fhir:pull
FHIR_URL=... FHIR_USER=admin FHIR_PASSWORD=xxx FHIR_INTERVAL=300 npm run fhir:pull
```

- **Sözleşme:** `ServiceRequest` (identifier → accession, `code` → modalite/vücut bölgesi,
  `occurrenceDateTime` → tarih) ve `ImagingStudy` (`identifier[urn:dicom:uid]` → Study UID,
  accession). `Bundle` ya da tek kaynak acceptance kabul edilir; ServiceRequest+ImagingStudy
  birleştirilir (UID ImagingStudy'den, modalite ServiceRequest'ten).
- **Tahmin yok:** hasta kimliği/accession/modalite eksikse sipariş **reddedilir**; bilinmeyen
  modalite kodu uyarı üretir (boş bırakır); UID olmayan ImagingStudy reddedilir.
- **Uçlar:** `POST /api/his/fhir` (push Bundle, `x-api-key`), `GET /api/his/fhir?pull=ServiceRequest|ImagingStudy`
  (çekim), `PUT /api/his/fhir` (FHIR kökü + Bearer/Basic token ayarlama; token/parola şifrelenerek saklanır).
- **Çıktı** olarak FHIR R4 DiagnosticReport (`src/lib/fhir.ts`) zaten vardı; girdi ile denge kuruldu.
- **Sonuç çekimi (d-followup):** `DiagnosticReport` kaynakları `diagnosticReportToResult`
  ile sonuç yüküne çevrilir (identifier → accession, `code` → modalite, `conclusion` → metin,
  `imagingStudy` referansı → çalışma UID); kuyruk `/api/his/results` (`his_results` tablosu,
  şifreli metin) eşleme+kapatma sözleşmesini taşır. Köprü:
  `FHIR_URL=… FHIR_TOKEN=… npm run result:pull` (periyodik DiagnosticReport çekimi).
  **Zamanlama kurum kapsamlıdır:** `his.resultPullSchedule.<org>` yaması kurulum kaydını
  (`his.resultPullSchedule`) ezer; yama yoksa kurulum, o da yoksa varsayılan (kapalı/15 dk)
  geçerlidir ve katman yanıtta/arayüzde yazılır. Bozuk kurum kaydı raporlanır ve üst katmana
  düşülür. Son tur kaydı da kurum bazındadır (`his.resultPullLastRun.<org>`). Cron tek çağrıda
  tüm kapsamları `POST {allOrgs:true}` (yalnız Bearer) ile dolaşabilir; oturum yolu kendi
  kurumuyla sınırlıdır. **Sınır:** FHIR adresi/anahtarı kurulum ortamındadır (sır DB'ye yazılmaz).
- Testler: `npm run test:fhir-in` (ham FHIR JSON → ayrıştırma + mock fetch ile gerçek çekim/push akışı),
  `npm run test:result` (ORU^R01 + DiagnosticReport sözleşmesi + eşleme/kapatma).

### Toplu/arka plan içe aktarma kuyruğu (f-batch)

Klasör/seri toplu içe aktarma (tarayıcı) zaten çalışıyordu; arka plan kuyruğu eklendi:

```bash
# Worker: manifest → kuyruk → DICOM doğrulama turu → depoya yazma
# (--worker-id= / --lease-ms= / --no-persist isteğe bağlı)
BATCH_MANIFEST=manifest.json npm run batch:worker -- --once
```

- **Sözleşme:** `src/lib/batchImport.ts` saf karar çekirdeği — öge durum makinesi
  (`pending → processing → done/failed`), **hata sınıflandırma** (geçersiz DICOM ve
  içerik reddi yeniden denemEZ; ağ/zaman aşımı/5xx/429 yeniden denebilir), **backoff**
  (20 sn × 2ⁿ, 10 dk doygun), sha+isim dedupe.
- **İlerleme + hata raporu:** gerçek öge durumları üzerinden hesaplanır (tahmin yok);
  gruplı hata raporu + CSV (`GET /api/ingest/batch?batchId=…&report=csv`).
- **Uçlar:** `POST /api/ingest/batch` (kuyruka öge ekle), `GET /api/ingest/batch?batchId=…`
  (ilerleme + öge listesi, payload sızmaz). Baytlar AES şifreli saklanır.
- **Worker:** `scripts/batch-worker.ts` gerçek `dicom-parser` ile DICOM doğrular
  (Study UID/modalite/hasta), hatalı ögeleri backoff ile yeniden dener ve
  **başarılı ögeyi depoya yazar** (`studyFileRepo`, upload ile aynı yol).
  Çoklu worker güvenliği: `claimed_by`/`lease_until` ile atomik sahiplenme,
  yalnız kilit sahibi sonuç yazar, çöken worker'ın kilidi devralınır.
- **Kuyruk payload'ı:** manifest'teki dosya baytları şifreli olarak kuyruk
  satırına yazılır (`enqueueBatchItems(..., payloads)`); liste uçları payload'ı
  asla döndürmez. 300 MB üstü dosya kuyruğa yazılmaz (`skippedOversize`).
- **Manifest üretimi:** `npm run batch:manifest -- --dir=<inbox> --out=manifest.json`
  (`src/lib/batchManifest.ts` + `scripts/batch-manifest.ts`): gizli/geçici dosyalar,
  `DICOMDIR` ve DICOM olmayan uzantılar atlanır; ad+sha256 dedupe, deterministik
  sıra, `--max-items`/`--max-bytes`; atlananlar nedene göre raporlanır.
- **Kubernetes:** `ops/k8s/` — CronJob (periyodik tur, sabit `BATCH_ID` ile
  yeniden kuyruklama yok), tek seferlik Job (büyük göç) ve kurulum README'si
  (Secret, PVC, RLS rolü, arşivleme). İmaj: `docker build --target worker`.
  Testler: `npm run test:batch-manifest`, `npm run test:batch-deploy`.
- Testler: `npm run test:batch-import` (46 assert; gerçek Explicit VR LE DICOM
  baytları `dicomWrite` ile üretilip `dicom-parser` ile parse edilir),
  `npm run test:batch-lease` (36 assert) ve `npm run test:batch-queue-integration`
  (gerçek PostgreSQL + depolama).

## Tedarik zinciri (SBOM + SLSA)

Her `v*` etiketinde `.github/workflows/sbom.yml` şunları üretir ve Release'e ekler:
CycloneDX 1.6 **SBOM**, kaynak arşivi, `SHA256SUMS` ve **SLSA v1 derleme kökeni**
(`actions/attest-build-provenance`; imza GitHub OIDC ile atılır, özel anahtar yok).
`.github/workflows/supplychain-verify.yml` yayınlanan varlıkları indirip bağımsız
olarak yeniden doğrular.

İndirilen bir sürümü kurumda denetlemek için:

```bash
node scripts/supplychain.mjs verify --dir <indirilen-klasör> --strict
# → SHA256SUMS eşleşmesi, SBOM biçimi (purl/lisans), kanıtın dosya özetleriyle bağlantısı
gh attestation verify <dosya> --repo CehennemGibiyim/ArenaViewer   # imzalı köken
```

Doğrulayıcı, SBOM'u `--sbom`, kanıtı `--provenance` ile başka yoldan da okur;
`SHA256SUMS` üretmek için `node scripts/supplychain.mjs manifest --dir dist`.

**Varlık imzalama (Ed25519).** `scripts/supplychain-sign.mjs` her varlığın
**dosya adı + sha256**'sını Ed25519 ile imzalar (`SIGNATURES.json`; genel anahtar
dosyada, imza manifest dışına taşınamaz). Anahtar `SUPPLYCHAIN_SIGNING_KEY`
(PKCS#8 DER base64) sırrından okunur; anahtar yoksa yayın imzası **atılmaz**
(CI yalnız `--ephemeral` ile yolu sınar ve imzayı sürüme eklemez). `verify`
komutu imzaları da denetler; `--strict` imzasız/geçici anahtarlı yayını reddeder.

```bash
npm run supplychain:keygen                       # anahtar üret (özel anahtar 0600)
SUPPLYCHAIN_SIGNING_KEY=… npm run supplychain:sign -- --dir dist --identity kurum
npm run supplychain:sign-verify -- --dir dist --strict
```

**Kilit dosyası + SBOM kapsamı.** `npm run supplychain:audit` (CI'da `--strict`)
`package-lock.json`'ı denetler: kayıt defteri dışı (`http://`, `git+…`, `file:`)
kaynak = **hata**, `sha512` olmayan integrity = uyarı, bildirilen bağımlılığın
lock'ta olmaması/sürüm uyuşmazlığı = hata. `--sbom` verilirse SBOM'un **her
üretim bağımlılığını** kapsadığı ve sürümlerin bayat olmadığı denetlenir. Bu bir
**güvenlik açığı tarayıcısı değildir** (o dependency-review'ın işi); amaç
bağımlılık değişikliğinde kaynak/özet/bildirim tutarlılığını yakalamaktır.

**Lisans politikası.** `npm run supplychain:licenses -- --sbom sbom.json` SBOM'daki
her bileşenin SPDX lisansını üç kovaya ayırır: **allow** (MIT, Apache-2.0,
BSD, ISC, 0BSD, CC0, CC-BY-4.0…), **review** (MPL-2.0, LGPL-2.1/3.0, EPL, CDDL,
OFL — zayıf copyleft/veri lisansı) ve **deny** (GPL/AGPL, SSPL, BUSL,
`UNLICENSED`…). Lisansı **hiç olmayan**, `NOASSERTION`/`NONE` diyen ya da
politikada **tanınmayan** bileşen **hatadır**; `review` kovası uyarıdır ve
`--strict` ile hataya yükseltilir. SPDX ifadelerinde `OR` alternatif (biri
yeterli), `AND` birlikte, `A WITH <istisna>` taban lisans üzerinden değerlendirilir.
Politika `--policy politika.json` ile sıkılaştırılabilir (`{ "allow": […],
"review": [], "deny": [...] }` — verilen liste varsayılanın **yerine** geçer);
`--json` makine okunur özet verir. `sbom.yml` bu kapıyı SBOM üretildikten hemen
sonra çalıştırır (etiketli sürümde), `supplychain-verify.yml` indirilen sürümün
SBOM'unda da aynı denetimi yapar, `audit-deps --sbom` da aynı katmanı çalıştırır.

```bash
npm run supplychain:licenses -- --sbom sbom.json            # uyarılar geçer
npm run supplychain:licenses -- --sbom sbom.json --strict   # review da hata
```

**Dürüst sınırlar:** imza **keyless değildir** — sigstore/Fulcio kimlik
doğrulaması yoktur; güven, anahtarın kime ait olduğuna dayanır (HSM/KMS ve sır
yönetimi kurumun işidir). `--ephemeral` yalnız sınama içindir ve doğrulayıcı bunu
uyarı olarak söyler; yayın doğrulaması geçici anahtarlı imzayı **reddeder**.
Lisans politikası **hukuki onay değildir**: SPDX kimliği SBOM'un beyanına dayanır,
lisans metni ya da istisnaların (dinamik bağlama, değiştirilmiş dosya) uygunluğu
doğrulanmaz — `review` kovasındaki bileşenler için kurum hukuk onayı gerekir.
Paket lisansı SBOM'da bildirilmemişse (ör. özel bir paket) politika bunu
**göremez**; bu yüzden README'deki güven listesi SBOM'un kendisiyle sınırlıdır.

## Bağımlılık bakımı (sürüm politikası)

Sürümler `npm outdated` ile izlenir; **major** yükseltmeler ayrı PR'da ve tam
test zinciriyle yapılır. Bugünkü durum (2026-12):

- **Güncel:** Next 16.5, React 19.3, `drizzle-orm` 0.45.4, `drizzle-kit` 0.31.11,
  `pg` 8.23.1, ESLint 10.16, Tailwind 4.3.5, Playwright 1.65.2.
- **TypeScript 5.9'da kalınıyor (bilinçli).** TypeScript 7 (yerel derleyici)
  `baseUrl`'ı kaldırıyor *ve* JS derleyici API'sini yayınlamıyor; `tests/focus-trap.test.ts`
  kaynağı bu API ile ayrıştırıyor (`ts.createSourceFile`, `ts.isJsxText`…).
  Ölçüldü: TS 7.0.2 ile 31 tip hatası (30'u bu API'nin yokluğu). Geçiş,
  testin ve `typescript-eslint` zincirinin TS 7 desteğiyle birlikte yapılmalı.
- **`npm audit`:** çalışma zamanı bağımlılıklarında açık **yok**. Kalan 4 *moderate*
  uyarı `drizzle-kit`'in yalnız geliştirmede çalışan `@esbuild-kit/*` zincirinden;
  tek "çözüm" `drizzle-kit`'i 0.18'e düşürmek olduğu için kabul edildi
  (üretim imajına girmez). Kritik `cross-spawn` açığı `npm audit fix` ile kapatıldı.
- **Kullanılmayan bağımlılık** (`dotenv`) kaldırıldı; `.env` dosyalarını Next kendisi okur.

**Kurum bazlı anahtarlar.** `studies` `(org, study_uid)`, `study_state`
(ek açıklama/anahtar kesit) `(org, study_uid, series_key)` ile benzersizdir: aynı
StudyInstanceUID iki kurumda meşru olarak bulunabilir (ortak PACS, ikinci görüş)
ve her kurum kendi ölçüm/anahtar kesit kümesini taşır. `study_state` da RLS
politikasına dahildir. Var olan kurulumda bir kez
`npm run db:migrate:org-uid` (sahip rol, idempotent; çakışma varsa hiçbir şey
değiştirmez ve çakışanları listeler; eski `study_state` satırlarını yalnız tek
anlamlı eşleşmede doldurur). Ayrıntı: `docs/KURUM_IZOLASYONU.md` §4–5.

### Yerel geliştirme veritabanı bir tuzak taşır — artık kendini onarıyor

`embedded-postgres` bilinçli olarak **proje bağımlılığı değil** (CI'da gerçek
PostgreSQL servisi var; her kurulumda ~60 MB ikili istemiyoruz). Bu yüzden
`.localdb/vendor/` altına kurulur:

```bash
npm run db:local          # gerekirse vendor kurulumunu kendisi yapar, sonra başlatır
npm run db:local:status   # çalışıyor mu + plpgsql sağlığı
```

Neden vendor: `npm install` proje ağacını budar. Yaşandı — paket silinince
`plpgsql.so` kayboldu ve her `CREATE FUNCTION … LANGUAGE plpgsql` çağrısı
`58P01 could not access file "plpgsql"` verdi; hata denetim yazımının derinliğinde
göründüğü için teşhisi zordu. Artık: (a) betik vendora kurar, (b) açılışta
`plpgsql` yoklaması yapıp **açıkça uyarır**, (c) `audit` trigger'ı önce
`pg_trigger`'a bakıp zaten kuruluysa DDL denemez.

## Anahtar rotasyonu (KMS)

Şifreli alanlar anahtar kimliğini taşır (`enc:v2:<kid>:…`); bu sayede rotasyon
**veri kaybı olmadan** yapılır. Anahtarlar `DATA_ENCRYPTION_KEYS` içinde virgülle
ayrılır, **en sağdaki yazar**, soldakiler yalnız okuma içindir:

```bash
# 1) Yeni anahtar üret (Yönetim → Güvenlik → Anahtar rotasyonu → "Yeni anahtar üret")
DATA_ENCRYPTION_KEYS=<eski>,<yeni>   # 2) .env'e yaz, servisi yeniden başlat
# 3) "Rotasyonu çalıştır"  (kalan kayıt varsa düğmeye tekrar basılır)
# 4) "Eski anahtarları çıkar" → DATA_ENCRYPTION_KEYS=<yeni> → yeniden başlat
```

- Çözülemeyen tek bir kayıt bile varsa rotasyon **409 ile durur** (anahtar kaybı
  işaretidir; önce yedekten/anahtar kasasından doğrulayın).
- v1 (kimliksiz) kayıtlar halkadaki anahtarlarla okunur ve ilk rotasyonda v2'ye taşınır.
- Rotasyon ilerlemesi `GET /api/admin/status` içindeki `staleKey` alanında görünür.

### Harici KMS ile imzalı anahtar sarmalama

Ana anahtar (KEK) uygulamaya hiç gelmeden de çalışılabilir: veri anahtarları
KMS/Vault'ta sarmalanır, yapılandırmada yalnız `kms:v1:…` kayıtları durur
(`DATA_ENCRYPTION_KEYS_WRAPPED` ya da `.data/enc.keys.wrapped`).

```bash
# 1) Yönetim → Güvenlik → «Yeni DEK üret + sarmala» → çıkan satırı .env'e yaz
DATA_ENCRYPTION_KEYS_WRAPPED=kms:v1:http:kek-1:1a2b3c4d:...
KMS_ENDPOINT=https://kms.kurum.local/v1   # sarmalama servisi (Vault Transit benzeri)
KMS_TOKEN=...            # Bearer
KMS_HMAC_KEY=...         # istek/yanıt imzası (≥16 karakter)
KMS_KEY_ID=kek-1         # KMS'teki KEK kimliği
# 2) Servisi yeniden başlat → açılışta halka çözülür (yalnız bellek)
# 3) «KMS bağlantısını dene (unwrap)» → her kayıt çözülür ve kimliği doğrulanır
```

- İstek gövdesi `x-kms-signature` (HMAC-SHA256) ile imzalanır; yanıt imzası
  **doğrulanmadan** anahtar kabul edilmez. Kimlik (`kid`) uyuşmazlığı, imza
  hatası ya da bozuk satır → halka **kurulmaz** (yanlış anahtarla şifreleme yok).
- `KMS_STRICT_START=1` ise bu durumda süreç açılmaz; değilse açılış sürer ama
  günlükte uyarı yazar ve panelde `source` KMS görünmez.
- `KMS_PROVIDER=local` yalnız geliştirme/test içindir (KEK süreçte türetilir).
- Sınır: KEK'in HSM arkasında tutulması, KMS politikası/erişim denetimi, KMS
  tarafındaki denetim kaydı ve anahtar imha süreci **kurumdadır**; bu depo
  istemciyi, biçimi ve doğrulamayı sağlar.

## Depolama, yedek ve DR

Görüntü dosyaları `StorageAdapter` üzerinden yazılır: yerel disk (`.data/`),
S3/MinIO (`S3_ENDPOINT`, `S3_BUCKET`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`,
`S3_REGION`, `S3_VIRTUAL_HOST=1`) veya Yönetim → Entegrasyon'daki `storage`
ayarı. S3 istemcisi AWS SigV4 kullanır (AWS/MinIO/R2/Wasabi uyumlu).

- Yedek manifesti: `GET /api/admin/backup?download=1` (dosya listesi + SHA-256)
- Doğrulama: `POST /api/admin/backup {"verify": <manifest>}`
- Geri yükleme: `POST /api/admin/backup {"restore": <manifest>}` — idempotent,
  hiçbir dosyayı silmez; aynı özetliler atlanır.
- İşletim playbook'u (pg_dump, felaket senaryoları, tatbikat listesi):
  [docs/YEDEK_VE_DR.md](docs/YEDEK_VE_DR.md)
- **Nesne deposu duruşu:** `GET /api/admin/backup/posture` (sürümleme + Object
  Lock yapılandırması) ve `?probe=1` (kilitli sonda nesnesi yazıp
  `s3:PutObjectRetention` yetkisini **kanıtlar**, nesneyi temizler; `backup.posture`
  denetim kaydı). Yerel disk arka ucunda Object Lock/sürümleme yoktur — panel bunu
  yeşil saymaz; 403 yetki yokluğu **kritik** olarak yazılır.
- **DR defteri:** `GET /api/admin/backup/ledger` (+`?format=csv|jsonl`),
  `POST /api/admin/backup/ledger` son tatbikatı **hash zinciriyle** deftere işler
  (aynı kayıt iki kez işlenmez, `backup.ledger` denetimi). Zincir kırılırsa panel
  kırılma sırasını gösterir. Sınır: kurumun e-imzalı DR defterine aktarım ve dış
  zaman damgası kurumdadır.

> `DATA_ENCRYPTION_KEY` yedekten **ayrı** saklanmalıdır; anahtarsız şifreli
> dosyalar kurtarılamaz.

## Ortam değişkenleri

| Değişken | Zorunlu | Açıklama |
|---|---|---|
| `DATABASE_URL` | Evet | PostgreSQL bağlantı dizesi |
| `DATA_ENCRYPTION_KEY` | Üretimde | Base64, 32 bayt AES-256 anahtarı (boşsa `.data/enc.key` üretilir) |
| `DATA_ENCRYPTION_KEYS` | Hayır | Virgülle ayrılmış anahtar halkası; **en sağdaki yazar**, soldakiler yalnız çözme (rotasyon) |
| `PACS_AUTH_HEADER` | Hayır | DICOMweb kimlik başlığı — yalnızca geriye dönük; kimlik/ayarlar Yönetim → Entegrasyon'dan girilir ve sunucuda şifrelenir |
| `HIS_API_KEY` | Hayır | HBYS istem alımı API anahtarı |
| `INGEST_API_KEY` | Hayır | DICOMweb STOW-RS alımı API anahtarı (`POST /api/dicomweb/studies`); tanımsızsa alım kapalıdır (503) |
| `ACCESS_TOKEN` | Hayır | Tek erişim anahtarı (kapı); tanımlıysa `/giris` kapısı ve 401 koruması açılır |
| `AUTH_MODE` | Hayır | Boş/demo: ACCESS_TOKEN varsa onunla, yoksa tek operatör. `hesap`: kullanıcı adı/parola (+MFA) zorunlu, rol denetimi aktif |
| `SESSION_SECRET` | Hesap modunda | Oturum çerezini imzalayan gizli anahtar (tanımsızsa `DATA_ENCRYPTION_KEY` kullanılır) |
| `REQUIRE_TOTP_FOR_ROLES` | Hayır | MFA zorunluluğu olan roller (varsayılan `yonetici`). Bu rollerdeki hesaplar authenticator kodu olmadan giremez |
| `SESSION_MAX_AGE_SECONDS` | Hayır | Oturum ömrü (varsayılan `28800` = 8 saat, sınır 3600–604800). Sunucu tarafındaki kayıt bu süreden bağımsız iptal edilebilir |
| `LOGIN_LOCK_WINDOW_MIN` / `LOGIN_LOCK_MAX_FAILURES` / `LOGIN_LOCK_MINUTES` | Hayır | Kaba kuvvet kilidi: pencere içinde N hatalı giriş → M dakika kilit (varsayılan 15 / 5 / 15) |
| `REQUIRE_TLS` | Hayır | `0` (kapalı, varsayılan) · `1`/`true`/`forward` (ters vekil `x-forwarded-proto` bildirir) · `direct` (TLS'i uygulama sonlandırır). TLS'siz sayfa istekleri https'e yönlenir, TLS'siz API istekleri `426` alır; `/api/health` ve statik varlıklar muaf |
| `HSTS_MAX_AGE` / `HSTS_SUBDOMAINS` / `HSTS_PRELOAD` | Hayır | HSTS başlığı (varsayılan `31536000` / `1` / `0`). Yalnız TLS'li yanıtlarda yazılır; önce tüm alt alan adlarının https olduğundan emin olun |
| `TRUST_PROXY` | Hayır | `1` ise istemci IP'si `x-forwarded-for` başlığından okunur (giriş kilidi ve denetim kaydı). Yalnız güvenilir ters vekil arkasında açın |
| `LLM_API_URL` / `LLM_API_KEY` / `LLM_MODEL` | Hayır | Taslak izlenim LLM'i (yoksa kural tabanlı yedek). Ücretsiz yerel yol: [docs/OLLAMA.md](docs/OLLAMA.md) |
| `AI_WORKER_URL` | Hayır | Yerel derin AI worker adresi (varsayılan `http://127.0.0.1:8787`) |
| `NES_GATEWAY_URL` + `NES_API_KEY` | Hayır | NES (nitelikli imza) adaptörü — ikisi **birlikte** tanımlanmalı; yarım yapılandırma kapalıdır (fail-closed) |
| `NES_RECEIPT_PUBLIC_KEY` veya `NES_RECEIPT_JWKS` | Hayır* | Sağlayıcı makbuzunu (JWS) doğrulayan anahtar (PEM / JWKS JSON). *Nitelikli imza kaydı için anahtar ya da `NES_TRUST_ANCHOR_PEM` zorunlu; yoksa uç **409** verir |
| `NES_TRUST_ANCHOR_PEM` | Hayır | Makbuzdaki sertifika zincirinin bağlanması gereken güvenilir kök (PEM). Zincir varsa kimlik ancak bu kökle kanıtlanır |
| `NES_RECEIPT_ISSUER` / `NES_RECEIPT_AUDIENCE` | Hayır | Verilirse makbuzun `iss` / `aud` değerleri birebir eşleşmeli (sağlayıcı karışmasını önler) |
| `OIDC_ISSUER` + `OIDC_CLIENT_ID` + `OIDC_CLIENT_SECRET` | Hayır | Kurumsal SSO (OIDC) adaptörü; keşif belgesi doğrulanır |
| `MESSAGING_GATEWAY_URL` | Hayır | SMTP/SMS ağ geçidi adaptörü (tek POST noktası) |
| `SMTP_HOST` + `SMTP_FROM` | Hayır | Kendi kendine parola sıfırlama için SMTP relay (host + gönderen adres). Tanımsızsa gönderim **kapalı**; yönetici bağlantısı kullanılır |
| `SMTP_PORT` / `SMTP_SECURE` / `SMTP_STARTTLS` | Hayır | Port (varsayılan 587), doğrudan TLS (465'te varsayılan açık) ve STARTTLS (587'de varsayılan açık). `SECURE`+`STARTTLS` birlikte verilemez |
| `SMTP_USER` + `SMTP_PASS` | Hayır | Relay kimlik doğrulaması (AUTH LOGIN). Biri boşsa yapılandırma geçersiz sayılır |
| `SMTP_TIMEOUT_MS` | Hayır | SMTP zaman aşımı (varsayılan 15000, 1000–120000) |
| `EMAIL_HASH_PEPPER` | Hayır* | Kullanıcı e-posta hash'i için sunucu sırrı (≥16 karakter önerilir). *Yoksa hash zayıftır; kurumda tanımlanmalıdır |
| `SAML_IDP_SSO_URL` + `SAML_IDP_ENTITY_ID` + `SAML_IDP_CERT` | Hayır | Kurumsal **SAML 2.0** SP bağlayıcısı — üçü birlikte zorunlu; biri eksikse bağlayıcı kapalıdır ve giriş ekranı uyarı gösterir. Ayrıntı: `docs/SAML.md`; IdP'ye kayıt adımları: `docs/SAML_KURULUM.md` |
| `SAML_ACS_URL` / `SAML_ENTITY_ID` | Hayır | SP dönüş adresi (ters vekil arkasında **verin**) ve SP entityID (varsayılan `atikviewer-sp`) |
| `SAML_ADMIN_GROUP` / `SAML_DEFAULT_ROLE` | Hayır | IdP'de bu gruptaki kimlik `yonetici` olur (yükseltir, düşürmez); yeni hesapların rolü |
| `SAML_AUTO_PROVISION` / `SAML_LINK_BY_EMAIL` / `SAML_SKIP_TOTP` | Hayır | Otomatik hesap açma, kullanıcı adı devralma (varsayılan kapalı) ve SSO'da uygulama TOTP'sini atlama |
| `SAML_CLOCK_SKEW_SEC` / `SAML_ALLOW_SHA1` | Hayır | Saat kayması toleransı (varsayılan 120 sn) ve SHA-1 imzaya izin (varsayılan **reddet**) |
| `OIDC_REDIRECT_URL` | Hayır | SSO dönüş adresi (tanımsızsa isteğin kökeni + `/api/auth/oidc/callback`) — sağlayıcıda kayıtlı adresle **birebir** aynı olmalı |
| `CSTORE_BRIDGE_URL` | Hayır | DIMSE C-STORE köprü süreci adresi |

Anahtar üretme: `node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"`

### Kurumsal dış servis adaptörleri (NES · OIDC/SAML · SMTP/SMS · C-STORE)

Kurum dışı bağımlılıklar tek sözleşmeyle bağlanır: `src/lib/integrationAdapters.ts`
(mod seçimi, sahte servisler) + `src/lib/server/integrationProviders.ts` (gerçek
servis çağrıları). Uygulama kodu sağlayıcıya bağlı değildir; gerçek servis
geldiğinde yalnız ortam değişkenleri tanımlanır.

- **Üç mod:** değişken yok → *sahte servis* (ağa çıkmaz); hepsi tanımlı → *gerçek
  servis*; bir kısmı tanımlı → *yapılandırılmamış* ve **sahte servise düşülmez**
  (fail-closed), yöneticiye eksik değişken adları gösterilir.
- **Sahte servisler ne yapmaz:** NES nitelikli imza üretmez, OIDC gerçek bilet
  vermez, SMTP/SMS mesaj göndermez, C-STORE köprüsü PACS'e nesne yazmaz —
  makbuzlarında bunu açıkça yazar. Alıcılar maskelenir (`a***@…`).
- **Açık yönlendirme koruması:** SSO dönüş yolu yalnız göreli (`/rapor/5`);
  `//evil` ve mutlak URL reddedilir.
- **Sırlar:** API/denetim yanıtları yalnız değişken **adlarını** taşır; değer
  yazılmaz. Sınama sonucu `integration.probe` olarak denetim zincirine girer.
- **Arayüz:** Yönetim → **Sağlayıcılar** (mod, eksik değişkenler, «Bağlantıyı sına»).
- **SSO (OIDC) oturum devralma:** giriş ekranındaki «Kurumsal SSO» `/api/auth/oidc/start`
  ile PKCE (S256) başlatır; `/api/auth/oidc/callback` ID token'ı RS256/JWKS ile doğrular
  (`iss`/`aud`/`exp`/`nonce`; `alg:none` ve HS256 reddedilir) ve **yalnız yerel hesabı
  bulunan** kullanıcı için oturum açar — otomatik hesap açılmaz. Sahte/yarım
  yapılandırmada oturum AÇILMAZ; `state`/PKCE yalnız HttpOnly çerezde tutulur.
- **SSO yaşam döngüsü (`src/lib/ssoPolicy.ts`):** token doğrulansa bile oturum
  **koşulsuz açılmaz**. MFA kanıtı (`amr`/`acr`; `OIDC_MFA=optional` ile gevşetilir)
  ve `auth_time` tazeliği (varsayılan 480 dk; `OIDC_MAX_AUTH_AGE_MIN=0` kapatır)
  aranır, isteğe bağlı e-posta alan adı listesi uygulanır; sağlanmazsa callback
  **403** döner. Yetkilendirme isteğine `max_age`/`acr_values` eklenir. **Rol
  yükseltme yalnız açık listeden:** `OIDC_ADMIN_GROUPS` boşsa IdP hiçbir rol
  veremez; liste doluysa yalnız **tam** grup eşleşmesi `yonetici` yapar
  (önek/joker yok, düşürme yok) ve `auth.sso_role_upgrade` denetimine yazılır.
  SSO oturumu IdP kimliğine bağlanır (`idp_sub`/`idp_sid`); **back-channel
  logout** (`POST /api/auth/oidc/backchannel-logout`) imzalı `logout_token` ile
  o kullanıcının SSO oturumlarını düşürür — token doğrulanmadan hiçbir oturum
  iptal edilmez, `nonce` taşıyan token reddedilir. `OIDC_SLO=1` ile çıkışta
  sağlayıcının `end_session_endpoint` adresine gidilir (yalnız https/localhost;
  hata yerel çıkışı engellemez). İdP'ye her istekte sorulmadığı için, kapatma
  bildirimi gelmezse oturum ömrü (varsayılan 8 saat) kadar pencere kalır.
- **SAML 2.0 SP (`src/lib/server/saml.ts` + `xmlC14n.ts`):** giriş ekranındaki
  «Kurumsal kimlikle giriş (SAML)» `/api/auth/saml/start` ile AuthnRequest üretir
  (HTTP-Redirect, DEFLATE+base64; `InResponseTo`/`RelayState` **imzalı HttpOnly
  çerezde**, 10 dk). Dönüşte `/api/auth/saml/callback` sırayla doğrular: imzalı
  durum çerezi → RelayState → XML (DTD/ENTITY **reddedilir**, XXE yok) → imza
  (IdP sertifikası, gömülü/kapsayan) → koşullar (süre, `Audience`, `Recipient`,
  `InResponseTo`, bearer onayı) → **tek kullanım** (`saml_replay` tablosu, çok
  süreçte de çalışır) → hesap eşleme → MFA politikası → sunucu oturumu + denetim.
  `SHA-1` imza varsayılan **reddedilir**. SP meta verisi:
  `/api/auth/saml/metadata` (istenen talepler dahil). Ayrıntı ve dürüst sınırlar: `docs/SAML.md`;
  ADFS/Entra ID/Keycloak ile kurum kaydı: `docs/SAML_KURULUM.md`.
- **Tek noktadan takma:** rapor imzasında `nes-nitelikli` yöntemi adaptörü çağırır;
  sahte servis veya yarım yapılandırma **409** ile reddedilir, yalnız gerçek sağlayıcı
  makbuzu (`mode=live`) nitelikli imza olarak kayda geçer.

### Gözlem: Prometheus, Grafana ve Loki (g-metrics)

`/api/metrics` Prometheus metin biçiminde **10 metrik** yayımlar. DB/derleme
sayımları (`atik_db_up`, `atik_build_info`, `atik_studies_total`,
`atik_reports_total`, `atik_notifications_total`, `atik_audit_events_total`)
istek anında veritabanından okunur. **Süreç içi sayaçlar**
`atik_api_auth_total`, `atik_api_auth_seconds`, `atik_audit_writes_total`,
`atik_metrics_series_dropped_total`) ise `authorize()` ve `audit()` içinde
artırılır; `rate()`/`histogram_quantile()` bunlarla gerçek hız verir ve DB
kapalıyken de kazınabilir. Yetki sayaçları **rota + sonuç + rol + kurum**
etiketlidir: rota normalizasyonu kimlikleri `:id`e indirger, `METRICS_MAX_SERIES`
(varsayılan 500) sınırı aşılırsa seriler `__other__` kovasına katlanır ve düşen
sayısı yayımlanır. `METRICS_TOKEN` tanımlıysa `Authorization: Bearer` zorunludur,
tanımsızsa uç nokta ağ güvenlik duvarıyla sınırlandırılmalıdır. Kurum içi yığın için hazır **örnekler** `ops/observability/`
altındadır: Prometheus kazıma (`prometheus.yml`), içe aktarılabilir Grafana panosu
(`grafana-dashboard.json`), Loki (`loki-config.yml`) ve Promtail
(`promtail-config.yml`). Kurulum adımları, metrik sözlüğü ve dürüst sınırlar:
**[docs/OBSERVABILITY_KURULUM.md](docs/OBSERVABILITY_KURULUM.md)**.
Örnekler canlı bir yığında çalıştırılmadı; `npm run test:observability` yalnız yapı
sözleşmesini ve pano ↔ metrik adı uyumunu denetler (gerçek kazımayı değil),
`npm run test:metrics-registry` ise sayaç/histogram davranışını (rate() için
monotonluk, kardinalite sınırı, Prometheus metin biçimi) gerçek nesnelerle sınar.

## Rol matrisi, veri sahibi başvurusu ve parola sıfırlama

**Rol → izin matrisi (`src/lib/rbac.ts`, f-kimlik-rbac).** "Hangi rol ne yapabilir" tek yerde tanımlıdır: `yonetici` tüm izinler; `radyolog` çalışma/rapor yazma-imzalama-paylaşma, AI ve ölçüm, PACS; `teknisyen` yalnız çalışma durumu, ölçüm, iş listesi ve görüntü aktarımı — **hiçbir rapor izni ve hiçbir yönetim izni yok**; **`arator` (araştırmacı) salt okunur** — yalnız `study.read` + `report.read`, hiçbir yazma/imzalama/atama/PACS izni yok. Bilinmeyen/bozuk rol (DB ya da IdP iddiası) **boş izin kümesi** alır (kapalı varsayılan).

**Ham DICOMweb yanıtlarında maskeleme (`src/lib/dicomwebMask.ts`).** PACS'ten gelen QIDO-RS çalışma listesi (`/api/pacs/studies`) ve WADO-RS metadata (`/api/pacs/metadata`) **ham** etiket taşır; bu iki uç artık sunucuda `fieldAccess` matrisiyle maskelenir (yeni politika değil, aynı `maskValue`): hasta adı baş harf, hasta no/accession son dört hane, doğum tarihi yalnız yıl (araştırmacıda hiç), adres/telefon/anne adı hiçbir rolde, hekim adı alt rollere baş harf. **UID'ler korunur** — görüntüleme zinciri kırılmaz. Denetim kaydına ve `x-atikviewer-masked` başlığına yalnız **etiket sayısı/adı** yazılır, değer sızmaz. Dürüst sınır: serbest metin (StudyDescription/ProtocolName) taranmaz ve piksele gömülü yazı bu yoldan geçmez.

**Çoklu üyelik (`src/lib/membership.ts`, f-kimlik-rbac).** Bir hekim birden çok kurumda farklı rollerle çalışabilir: üyelik `user_memberships` (kurum → rol) tablosunda tutulur, **etkin kurum** oturum kaydında (`user_sessions.active_org`) saklanır ve `authorize()` yetkiyi etkin üyeliğin rolünden alır. Bu yüzden `users.role` artık hesabın **taban** rolüdür (tek kurumlu kurulumda tek başına yeter). Kurallar: kullanıcı yalnız **üye olduğu** kuruma geçebilir (aksi 403 ve denetime `membership.switch_denied`); üyelikten çıkarılırsa taban role dönülür — kilitlenme yok, **yetki artmaz**. Yönetici ataması `/api/users` PATCH ile; IdP eşlemesi `SSO_MEMBERSHIP_PREFIX` (varsayılan `atik`) ve `<önek>:<kurum>:<rol>` grup biçimiyle (OIDC + LDAP), eşleşmeyen gruplar girişi engellemez. Arayüz: Yönetim → Profil → «Kurum üyelikleri». Şema çalışma anında açılır (`CREATE TABLE IF NOT EXISTS`), kısıtlı DB'de üyelik kapalı sayılır.

**Kimlik duruşu / üretimde hesap modu (`src/lib/authPosture.ts`, w-audit).** `AUTH_MODE` tanımsızken uygulama **demo** modundadır: oturumsuz istekler yönetici yetkisiyle çalışır. Bu artık sessizce kabul edilmez:

- `AUTH_MODE` **büyük/küçük harf ve boşluk duyarsız** okunur (`Hesap`/` HESAP ` = hesap). Daha önce `AUTH_MODE=Hesap` sessizce demo'ya düşüyordu — yapılandırma hatası sanılıp atlanabiliyordu. Tanınmayan değer (`hesapp`) **kritik** olarak raporlanır.
- **Üretimde demo modu** davranışı kendiliğinden değiştirmez (kurulum kilitlenmesin) ama görünür olur: `/api/health` → `auth.mode`, `auth.level=kritik`, `degraded:true`; Yönetim → Sistem sağlığı «Kimlik modu» satırı kritik; açılışta günlüğe uyarı yazılır.
- **`REQUIRE_ACCOUNT_AUTH=1`** anonim oturumu tamamen kapatır: girişsiz istekler 401, ad/parola (veya SSO) zorunlu — `AUTH_MODE`'a dokunmadan sertleştirme.
- `/api/health` readiness'i **bozmaz** (`ok:true` kalır); risk `degraded` ve `auth.level` ile bildirilir. Test: `test:auth-posture`.

**Kurum (tenant) izolasyonu** (`src/lib/tenant.ts` + `src/lib/server/tenantRepo.ts`, `TENANT_ISOLATION=org`). Varsayılan **kapalıdır**; açıldığında satırlar kuruma bağlanır ve okuma/yazma kurumla sınırlanır:

- `studies.org` sütunu (çalışma anında `ADD COLUMN IF NOT EXISTS`, indeksli). Boş = *atanmamış* eski satır; görünürlüğü `TENANT_FALLBACK` belirler — `atanmamis` (varsayılan; geçişte kimse kilitlenmez) veya `hicbiri` (backfill sonrası sıkı mod).
- Kapsam, oturumun **etkin üyeliğinden** gelir (`authorize()` → `user.org`). Etkin kurum yoksa sıkı modda liste boş, tek kayıt erişimi reddedilir.
- **Kapsanan uçlar:** `GET /api/studies` (liste), `GET /api/triage-queue`, `GET /api/storage/study/[id]` + `POST /api/storage/upload` (başka kurumun dosyaları **404** — varlık sızdırmaz), `GET /api/reports` + `/api/reports/[id]` (satır matrisinin *üstüne* kurum koşulu), `POST /api/pacs/stow` (SR/SEG/RTSTRUCT/KO/PR gönderimi), `GET /api/ingest/feed` (canlı akış), `POST /api/analyze` + `POST /api/multi-analyze` (başka kurumun çalışmasına triyaj/uyarı yazılamaz), `GET/PUT /api/state` (ek açıklama + anahtar görüntü), `GET/PATCH/POST /api/notifications` (liste, kapanış defteri, kapanış döngüsü işlemleri, takip görevi; boş `studyUid`'li sistem bildirimleri görünür kalır), `POST /api/shadow`, `POST /api/his/orders` (`INGEST_ORG`), `POST /api/studies` ve DICOMweb alımı (`INGEST_ORG`).
- **Erişim kararı fail-closed'dır:** kurum sorgusu hata verirse (şema açılamadı/DB düştü) erişim **reddedilir**; yalnız "satır yok" durumu çağırana 404 bırakır. Aynı `StudyInstanceUID` başka kurumda kayıtlıysa `POST /api/studies` **409** döner — kayıt güncellenmez (bir kurum diğerinin hasta/modality bilgisini ezemez).
- **Yazma kuralı:** yeni çalışma etkin üyelik kurumuna yazılır; **mevcut kurum asla sessizce değiştirilmez** (yalnız boş kurum sahiplenilir). Kurum değiştirmek açık bir yönetici işlemidir.
- **MPPS/DIMSE köprüsü** (`POST /api/his/mpps`): oturumsuz makine ucudur; izolasyon açıkken kurum `INGEST_ORG`'dan alınır ve **zorunludur** — tanımsızsa olay uygulanmaz (fail-closed, `422`). Başka kurumun çalışmasına MPPS durumu yazılmaz.
- **Bakım işlemleri de kapsamlı (`src/lib/maintenanceScope.ts`):** `POST /api/admin/purge-drafts`, `POST /api/admin/encrypt-legacy` ve `POST /api/privacy/retention` artık **etkin kurumla** sınırlıdır — A kurumunun yöneticisi B kurumunun taslağını silemez. Etkin kurum yoksa işlem **403** (fail-closed). Sistem geneli çalıştırma açıkça `?scope=global` **ve** `TENANT_ALLOW_GLOBAL_MAINTENANCE=1` ister; onaysız çapraz kurum silme mümkün değildir. `GET /api/admin/status` yanıtı `scope` bloğuyla hangi kapsamda olduğunu söyler. Anahtar rotasyonu (şifreleme halkası) tanım gereği sistem genelidir.
- **Şema düzeyi bütünlük (`src/lib/server/tenantIntegrity.ts`):** `reports.org` sütunu çalışmasından **türetilir** (BEFORE INSERT/UPDATE trigger) ve `reports_org_study_fk` bileşik yabancı anahtarı `(org, study_id) → studies(org, id)` başka kurumun çalışmasına bağlı rapor satırını **veritabanında** reddeder — uygulama kodu filtreyi unutsa bile. Çalışmanın kurumu değişirse rapor satırı `ON UPDATE CASCADE` ile taşınır; eski (org boş) satırlar açılışta backfill edilir. `drizzle-kit push` şemada tanımlı olmayan kısıtları düşürebildiği için kurulum **açılışta** (`src/instrumentation.ts`) yeniden kurulur. Durum Yönetim → Sistem sağlığı «Kurum bütünlüğü (şema)» satırında canlı katalog sorgusuyla gösterilir (eksik/tutarsız → **kritik**). Ayrıntı: `docs/KURUM_IZOLASYONU.md`. Test: `test:tenant-integrity`.
- **Bağlantı düzeyi kapsam (RLS hazırlığı, `src/lib/server/tenantContext.ts`):** kapsam `AsyncLocalStorage` ile taşınır ve havuzdan alınan her bağlantıya `app.org` / `app.mode` / `app.include_unassigned` Postgres oturum değişkenleri yazılır (kapsam değişmediyse tekrar yazılmaz, kapsam bitince boş yazılır → havuza dönen bağlantı **bayat kurum taşımaz**). Kapsanan yollar: `studies`, `reports` (+ alt uçları), `analyze`, `multi-analyze`, `ingest/feed`, `shadow`, `pacs/stow`, `storage/*`, `state`, `notifications`, `triage-queue`, `ai/feedback`, `ai/performance`, `shares` ve bakım uçları. Kapsam her uçta `authorize()` sonrası `enterTenantScope(scopeForUser(user))` ile bildirilir; `withTenantScope` yalnız daraltmak/genişletmek için kullanılır. Ölçüt `unscopedTenant`: **yalnız `studies`/`reports`** tablolarına kapsamsız dokunan sorgular sayılır (oturum açılışı `users`/`user_sessions` kapsam dışıdır, sayıya karışmaz). Yönetim → Sistem sağlığı «Kurum kapsamı (bağlantı GUC'u)» satırı kapsamsız kurum sorgusu varsa **uyarı** verir; canlı ölçümde `unscopedTenant: 0`. Rota disiplini `tests/tenant-scope-routes.test.ts` ile korunur (kapsam koşulu kullanan her `route.ts` kapsamı bildirmek zorunda). `TENANT_GUC_DEBUG=1` kapsamsız kalan sorgunun metnini günlüğe yazar. Paylaşılan durum `globalThis` üzerindedir (Next/Turbopack modülü rota başına ayrı örnekleyebildiği için; canlı sunucuda ölçüldü) ve panelde **canlı sonda** çalışır: her sağlık isteğinde kapsam yazılıp `current_setting('app.org')` ile geri okunur, uyuşmazsa "sonda başarısız" yazılır. RLS politika katmanı kuruldu ve **canlı dumanda kanıtlandı** (`src/lib/server/tenantRls.ts`, `TENANT_RLS=on|force`, varsayılan **kapalı**; uygulama sahip olmayan `arena_app` rolüyle + `TENANT_RLS=force` çalışırken çalışma/rapor/onay/seri durumu akışı 200, kapsamsız bağlantı üç tabloda 0 satır, başka kurum adına `INSERT` 42501 — tarif `docs/KURUM_IZOLASYONU.md` §6): `arena_tenant_scope` politikası artık **17 tabloda** — `org` sütunlu 11 tablo (`studies`, `reports`, `study_state`, `cohorts`, `dose_records`, `dose_drl_history`, `patient_aliases`, `lesion_registry`, `peer_conferences`, `study_label_vocabulary`, `org_preference_policies`) ve ebeveyn kimliğiyle bağlı 6 tablo (`report_versions`, `report_addenda`, `peer_reviews`, `peer_assignments`, `stored_files`, `study_label_events`; `EXISTS` ile ebeveyn kurumuna bakılır). Kapsam yazılmadıysa **hiçbir satır** görünmez, `WITH CHECK` başka kurum adına yazmayı reddeder. Kapsam dışı tablolar `RLS_EXCLUSIONS` içinde **gerekçeleriyle** listelenir (`user_memberships`, `share_links`, `study_uid` ile bağlı tablolar, arka plan kuyrukları) ve şemadaki her `org` sütunlu tablonun kapsamda ya da listede olması testle zorlanır. Politika yokken panel "ok" demez ("kapalı — garanti uygulama katmanında" der); varsa ama bağlantı rolü atlıyorsa (süper kullanıcı / FORCE'suz sahip) bunu **uyarı** olarak yazar. Kanıt: `test:tenant-rls` (SQL düzeyi, sahip olmayan rolle, sonunda ROLLBACK) ve `test:tenant-rls-e2e` (gerçek rota + gerçek oturum + FORCE: A hekimi yalnız A'yı görür, kapsamsız sorgu boş, politika kapatılınca aynı bağlantı tüm satırları görür). Kurulum/denetim betiği: `npm run db:rls` / `db:rls:check` / `db:rls:drop` — DDL sahip rolle (`DATABASE_URL_OWNER`), denetim uygulama roluyle; çıkış kodu "etkin değil"i saklamaz. Yazma yolu da kanıtlandı (`test:tenant-rls-write-e2e`): `TENANT_RLS=force` + sıkı modda çalışma/rapor yazımı çalışır, başka kuruma yazma 409, doğrudan `INSERT` 42501. Bu sırada üç hata düzeltildi: satır artık kurumu **doğrudan** yazar (`upsertStudy(meta, source, org)`), istek yolundaki şema DDL'i önce ölçer/sorar (`canRunDdl()`), `study_uid` benzersizliği artık **kurum bazlıdır** (`(org, study_uid)`; göç: `npm run db:migrate:org-uid`) — aynı UID iki kurumda meşru, aynı kurumda 409. İstek yolunda DDL çalıştıran **tüm** modüller artık DDL'den önce `canRunDdl()` soruyor (statik: `test:schema-ddl-guard`, boş borç listesi; davranış: `test:schema-ddl-nonowner` — sahip olmayan rolle 14 `ensure*` çağrısı istisna atmıyor). Böylece `TENANT_RLS=force` tüm uçlarda güvenle açılabilir; şema `drizzle-kit push`/migration ile sahip rolle kurulur (`legacy_patient_ids` isteğe bağlı açılır ve açılamazsa birleştirme yine uygulanır, yanıt bunu söyler). Test: `test:tenant-guc` (gerçek PostgreSQL: GUC değeri, temizlik, eşzamanlılıkta sızma yok; kısa ok biçimi `() => db.execute(…)` regresyonu dahil) ve `test:tenant-scope-routes`. Açılışta rol denetimi yapılır (`src/lib/server/startupGuard.ts`): `TENANT_RLS=force` varken bağlantı rolü süper kullanıcı/BYPASSRLS ise izolasyon sessizce kaybolur — bu **kritik** olarak günlüğe ve panele yazılır, `RLS_STRICT_START=1` ise süreç başlamayı reddeder. İstek dışı işler (`runCloseLoopSweep`, `closureLedger`, `collectRotationRows`/`runKeyRotation`, `runArchive`) kapsamı `systemTenantScope()` ile açıkça bildirir; bildirmezlerse FORCE altında 0 satır görüp sessizce iş yapmazlardı (`test:tenant-system-jobs` iki kurumla doğrular). Yedek betiği de (`scripts/backup-run.mjs`) RLS açıkken atlamayan rolle döküm almayı reddeder (`BACKUP_ALLOW_RLS_DUMP=1` bilinçli istisna; öneri: ayrı `BYPASSRLS` yedek rolu — `docs/YEDEK_VE_DR.md`).
- **Sınır (dürüst):** bu bir **tek veritabanı + satır düzeyi güvenlik** çözümüdür; şema/DB başına ayrım (SaaS izolasyonu) yoktur. RLS 17 tabloyu kapsar; kapsam dışı bırakılan tablolar (`RLS_EXCLUSIONS`) uygulama filtresine bağlıdır ve gerekçeleri yazılıdır. Zamanlanmış sistem defteri/e-posta işleri sistem geneli çalışır (`systemTenantScope()` ile açıkça kapsam açar; `test:tenant-system-jobs`). `studies.studyUid` benzersizliği **kurum bazlıdır** (`(org, study_uid)`; aynı UID iki kurumda meşru, aynı kurumda 409). Test: `test:tenant`, `test:tenant-rls`, `test:tenant-scope-routes` (DB yoksa depo bölümü açıkça ATLANDI der).
**Giriş sonrası dönüş yolu — açık yönlendirme (CWE-601) kapatıldı (`src/lib/returnPath.ts`, w-auth).** Giriş akışları "kaldığın yere dön" yolunu URL'den (`?next=`) alır. Eski elle yazılmış kontrol (`startsWith("/") && !startsWith("//")`) `//evil.example` reddediyor ama **`/\evil.example`** yolunu kabul ediyordu; `new URL("/\\evil.example", origin)` **`https://evil.example`** üretir. Yani `…/api/auth/oidc/start?next=/\evil.example` bağlantısına tıklayan yönetici **gerçek** giriş ekranında kimliğini doğrular ve ardından saldırganın sitesine yönlendirilir — sızan şey parola değil, oltalamanın inandırıcılığıdır. Yeni kural biçime değil **çözümlenen kökene** bakar: yol aynı kökende kalmalı; ters bölü, kontrol/boşluk karakteri ve kodlanmış kaçış (`%2f%2f`, `%5c`) reddedilir, uzunluk 256 ile sınırlıdır. Tek kaynak: yerel giriş formu, OIDC başlatma/dönüş, SAML başlatma/dönüş **ve** imzalı SAML durum çerezi aynı fonksiyonu çağırır; `integrationAdapters.safeReturnPath` artık yalnız yeniden dışa aktarımdır. `tests/return-path.test.ts` (53 assert) hem kaçış listesini hem **eski kusurun kanıtını** hem de "depoda elle yazılmış `startsWith(«//»)` kontrolü yok" kuralını denetler.
**Salt-okunur kapısı:** rol listesi belirtilmemiş bir **yazma** isteği, `study.write` izni olmayan rolde (arator) merkezî olarak 403 alır — yeni bir yazma ucu eklenirken rol listesi unutulsa bile salt-okunur rol korunur; yalnız kendi hesap işlemleri (parola/TOTP/tercih/bildirim/çıkış) istisnadır. Satır düzeyinde `arator` **yalnız kendisine atanmış** çalışmanın raporunu görür (yazmadığı için `createdBy` ölçütü aranmaz); alan düzeyinde hasta adı/no/yaş maskelidir, kurum görünür, tarih yıl olarak gelir. `tests/rbac.test.ts` gerçek uç dosyalarını tarar ve şunları zorunlu kılar: her `/api` ucu ya kimlik doğrulaması taşır ya da gerekçesi yazılmış `public`/`machine` listesindedir; `/api/admin`, `/api/users`, `/api/settings`, `/api/integrations`, `/api/security`, `/api/privacy` önekleri yalnız `["yonetici"]` ile korunur (belgeli tek istisna: personel kendi KVKK başvurusu); teknisyen yalnız `/api/his/mwl` ucunda geçer; rapor alt kaynakları (`/fhir`, `/addenda`, `/restore`, `/signature`, `/signature/verify`) **satır düzeyi matrisi** (`reportAccessFor`) uygular ve yetkisize 404 döner (varlık sızıntısı yok). Oturum çerezinde rol taşınmaz — rol her istekte DB'den okunur, pasif hesap anında reddedilir; bu yüzden rol düşürme/pasifleştirme eski oturumda hayatta kalmaz.

**Alan düzeyi maskeleme (`src/lib/fieldAccess.ts`).** Satır düzeyi görünürlük zaten vardı; bu katman aynı satırı gören rollerin **farklı alanları** görmesini sağlar. Maskeleme sunucuda, `GET /api/studies` yanıtı üretilirken uygulanır — istemciye tam değer gönderip arayüzde gizlemek maskeleme değildir.

| Alan | yönetici | radyolog | teknisyen | arator | misafir |
|---|---|---|---|---|---|
| Hasta adı | tam | tam | baş harf (`A. K.`) | baş harf | baş harf |
| Hasta no / accession | tam | tam | son 4 hane | son 4 hane | son 4 hane |
| Yaş | tam | tam | gizli | gizli | gizli |
| Kurum | tam | tam | tam | tam | tam |
| Tetkik tarihi | tam | tam | tam | yıl | yıl |

Arama (`?q=`) yalnız role **görünür** alanlarda çalışır; aksi hâlde tam adla arama, maskelenmiş kimliği doğrulama kanalına dönüşürdü. Ham DICOMweb metadata uçları (`/api/dicomweb/...`) standart uyumu için tam bırakılmıştır; bunlar yetkili oturum ister.

**Veri sahibi başvurusu (silme/anonimleştirme).** KVKK m.7/m.11 kapsamında personel Yönetim → Güvenlik → *Veri sahibi başvuruları*'ndan gerekçeli başvuru açar; kararı **yalnız yönetici** verir. Onayda eşleşen çalışmaların ve ölçüm geçmişinin ad/hasta no/yaş alanları `ANONIM` / `TR-000000` / `-` ile anonimleştirilir, satırlar **silinmez** (tıbbi saklama yükümlülüğü ve denetim izi). Üç aşama da zincirli denetime yazılır (`privacy.erasure_request`, `privacy.erasure_approved`, `privacy.erasure_rejected`). Ölçüm geçmişi **yalnız hasta numarasıyla** eşleştirilir (ada göre eşleşme aynı adlı başka hastanın satırlarını da temizleyebilirdi). Anonimleştirme yalnız **kendi kurumunun** ölçüm satırlarına dokunur (`measurementHistory.org`). Anonim hasta no (`TR-000000`) aynı gün/etiketli ölçümde tekil dizinle (`measurement_history_org_uq`, kurum + hasta + tarih + etiket) çakışırsa o başvuru için `TR-000000-<başvuru>` yazılır — satır silinmez.

**Kalan kimlik doğrulaması (`src/lib/erasureVerify.ts`).** Onaydan hemen sonra tarama **yeniden** koşar — bu kez anonimleştirme **öncesi** kimliklerle ve onay öncesi çalışma kimlikleriyle; aksi hâlde anonimleşmiş alanlar hiçbir şeyle eşleşmez ve sonuç yanıltıcı olur. Kalan eşleşme sayısı/riski başvuru kaydına (`residual_hits`, `residual_risk`, `verified_at`) ve ayrı bir denetim olayına (`privacy.erasure_verify`) yalnız **sayı** olarak yazılır; kimlik metni saklanmaz. Panelde «Kalan kimlik» sütunu üç durumu ayırır: `eşleşme yok` (garanti değil), `N eşleşme (risk)` (elle redaksiyon gerekir) ve `doğrulanamadı` (kimlik iğnesi yok/tarama hatası). Tarama kapsamı rapor alanlarının ötesine geçer: **imza meta verisi**, **rapor ekleri**, **sürüm geçmişi** ve **ikinci okuma notu** da taranır (en çok 500 çalışma / 500 rapor / 2000 ek satır; sınır dolduğunda sonuç `tarama-sinirli`). Uçtan uca prosedür — piksel (burned-in) temizliği, yedek imhası, kapanış kontrol listesi — `docs/VERI_SAHIBI_BASVURUSU.md`'de.

> **Sınır:** rapor serbest metni, DICOM pikselleri/PixelData ve yedekler otomatik temizlenmez. Yanıt ve denetim kaydı bunu `manualReviewRequired` ile açıkça bildirir; bu adımlar kurumun elle inceleme ve yedek imha prosedürüne aittir.

**Kimlik taraması (elle incelemeyi nereye yönelteceğini söyler).** Yönetici, karar vermeden önce **veri sahibi başvurusu** satırındaki *🔎 Kimlik tara* düğmesini kullanır (`POST /api/privacy/erasure/scan`, yalnız `yonetici`, denetim `privacy.erasure_scan`). Uç; verilen hasta numarası, isteğe bağlı erişim numarası ve hastanın adıyla (çalışma kayıtlarından okunur) eşleşen çalışmaların raporlarını tarar: `bulgular`, `izlenim`, `öneri`, `teknik` ve şifreli `clinicalInfo` (okurken çözülür). Sonuç **maskelidir** — eşleşen parça `A*** B***` / `***NN` / `AC***`, çevresi ±40 karakter ve içindeki diğer kimlik geçişleri de (ad → `*`, 4+ hane → `#`) kapatılır; açık kimlik hiçbir alanda dönmez. Tarama **hiçbir metni değiştirmez, silmez** (otomatik redaksiyon tıbbi kaydı bozabilir); karar hekim/veri sorumlusunda kalır.

Eşleşme kuralları: Türkçe harfler ASCII'ye katlanır (`İ/ı/ş/ğ/ç/ö/ü`, büyük/küçük ve aksan bağımsız); ad için ad-soyad ve soyad-ad varyantları, kelime sınırı aranır (3 harften kısa token atılır); hasta no rakam dizisi olarak karşılaştırılır (`TR-000123` ≡ `000123` ≡ `123`; noktalı yazım `000.123` da yakalanır), erişim no noktalama atılarak (`ACC-2026/1` ≡ `acc20261`). Rapor başına en çok 40 eşleşme, en çok 100 ayrıntılı rapor ve 500 rapor taranır. Risk: **ad** eşleşmesi → `yuksek`; 3+ rapor ya da 5+ kimlik eşleşmesi → `orta`; 1-4 → `dusuk`; hiç eşleşme yoksa `yok` ve özet bunun **garanti olmadığını** yazar. Kimlik alanları iğne üretmeye yetmiyorsa sonuç `tarama-yapilamadi` + `yuksek` olur — "temiz" denmez. Karar verildiğinde tarama onaydan **önce** kendiliğinden koşar, sayıları denetime (`leak`) ve maskeli özeti karar yanıtına eklenir.

> **Sınır:** tarama sezgiseldir; kısaltma, takma ad, baş harf ve görüntü içindeki (yanmış) yazılar kapsam dışıdır. DICOM PixelData ve yedekler taranmaz; imza meta verisi, paylaşım metni gibi `clinicalInfo` dışındaki serbest metin alanları da bu turda taranmaz.

**Parola sıfırlama.** `password_reset_tokens` tablosunda jetonun yalnız SHA-256 özeti saklanır; jeton tek kullanımlık (`used_at` atomik güncelleme) ve 30 dakika geçerlidir. Kullanımda kullanıcının **tüm oturumları** iptal edilir.

- Yönetici: Yönetim → Kullanıcılar → *Sıfırlama bağlantısı* → `POST /api/admin/users/[id]/reset-link` tek kullanımlık bağlantı üretir (yalnız bir kez gösterilir, güvenli kanaldan iletilir).
- Kullanıcı: `/sifre-sifirla?token=…` sayfası jetonu önce `/api/auth/password-reset/check` ile doğrular, sonra `/api/auth/password-reset/confirm` ile parolayı belirler.
- Kendi parolasını değiştirme: `/tercihler` → *Parola değiştir* (`POST /api/profile/password`); mevcut parola doğrulanır, diğer oturumlar kapatılır, isteği yapan oturum açık kalır.
- Parola politikası tek kaynakta (`src/lib/passwordReset.ts`): en az 12 karakter, üç karakter sınıfı, kullanıcı adını içeremez, yaygın/zayıf parola listesi. Kurulum, kullanıcı oluşturma, yönetici ataması ve sıfırlama aynı kuralı uygular.

**Kendi kendine sıfırlama (e-posta + SMTP).** Kullanıcı `/sifre-sifirla` sayfasında e-postasını girer (`POST /api/auth/password-reset/request`, herkese açık ve oturumsuz). Kurallar:

- **Numaralandırma koruması:** hesap yok, adres yok veya hesap pasif → yanıt **aynıdır** (200 + genel mesaj). Ayrım yalnız denetim kaydında ve adres **maskeli** (`a***z@…`) yazılır.
- **SMTP yoksa gönderim yok:** `SMTP_HOST` tanımlı değilse 503 + "e-posta gönderimi yapılandırılmadı, yöneticiden bağlantı isteyin". Hiçbir koşulda "gönderildi" denmez; gönderim hatası 502 ve `auth.password_reset_delivery_failed`.
- **Hız sınırı:** IP başına 10/saat, kullanıcı başına 3/saat (429 + `Retry-After`). IP sayacı **süreç içidir**; çok örnekli kurulumda ters vekil/WAF sınırı ayrıca uygulanmalıdır.
- **Adres saklama:** `users.email_cipher` (AES-256-GCM) + arama için `users.email_hash` (pepper'lı SHA-256, `EMAIL_HASH_PEPPER`). Tam adres hiçbir uçtan istemciye dönmez; yönetici listesi maskeli gösterir.
- **SMTP istemcisi kendi yazıldı** (`src/lib/server/smtp.ts`): EHLO → (STARTTLS) → AUTH LOGIN → MAIL/RCPT/DATA. Bağımlılık yok, ek/HTML yok, başlık enjeksiyonu reddedilir, satır başı nokta kaçırılır. Yapılandırma yarım/çelişkiliyse (secure+starttls, eksik parola, geçersiz gönderen) oturum açılmaz.
- **Jeton yine tek kullanımlık ve 30 dakika**: e-posta yalnız kullanıcı adı + bağlantı + süre taşır; hasta/çalışma bilgisi yazılmaz.

**Veritabanı.** İki yeni tablo vardır (`password_reset_tokens`, `erasure_requests`). Var olan kurulumda şemayı güncelleyin: `npm run db:local:push` (yerel) veya `npx drizzle-kit push` (kurum veritabanı). Şema güncellenmezse parola sıfırlama ve başvuru uçları hata verir; diğer işlevler etkilenmez.

### E-imza (NES) makbuz doğrulama ve uzun dönem delil

Nitelikli imza kaydı **referans metnine** değil, çevrimdışı doğrulanabilir bir makbuza dayanır:

1. Sağlayıcı `/sign` yanıtında kompakt JWS makbuz (`receipt`), sertifika zinciri (`certificates`), varsa `revocation` ve `timestamp` döndürür.
2. Sunucu doğrular: algoritma beyaz listesi (RS256/PS384/PS256/ES256/ES384 — `alg:none` ve HS* reddi), makbuzdaki içerik özetinin raporun SHA-256'sıyla **birebir** eşleşmesi, `iss`/`aud`/`exp`/`nbf`, imzalayan anahtarın yaprak sertifikayla aynı olması, zincirin `NES_TRUST_ANCHOR_PEM` köküne bağlanması ve sertifikanın **imza anında** geçerli olması.
3. Doğrulama geçmezse veya anahtar/kök tanımlı değilse istek **409** alır ve nitelikli imza kaydı açılmaz. Sahte NES servisi zaten yalnız "mock" modda çalışır ve nitelikli imza üretmez.
4. Delil (JWS, zincir, iptal bilgisi, zaman damgası) ve doğrulama sonucu denetim satırında birlikte saklanır. Rapor penceresinde **⟲ Makbuzları yeniden doğrula** (`POST /api/reports/[id]/signature/verify`) yıllar sonra delili bugünkü anahtarla yeniden doğrular ve sonucu `report.esignature_verify` olarak denetim zincirine yazar; **orijinal imza satırı değiştirilmez**.

> **Sınırlar:** İptal durumu (OCSP/CRL) çevrimiçi sorgulanmaz — sağlayıcı bilgi vermediyse kayıt «iptal kontrolü yapılmadı» uyarısı taşır ve «geçerli» denmez. Zaman damgası (TST) sunucuda doğrulanmaz, delil olarak saklanır. Sertifika zincirinde CA bayrağı/uzantı politikası denetlenmez. Gerçek nitelikli imza, akreditasyonlu sağlayıcı sözleşmesine bağlıdır; bu modül yalnız kanıtı doğrular.

Testlerde kullanılan sertifika zinciri her koşuda `tests/esignChain.ts` ile `openssl` üzerinden geçici dizinde üretilir; depoda özel anahtar **tutulmaz**, `openssl` yoksa ilgili bölüm ATLANDI olarak raporlanır.

## Komutlar

| Komut | Açıklama |
|---|---|
| `npm run dev` | Geliştirme sunucusu |
| `npx next typegen` | Rota tipleri |
| `npm run typecheck` | TypeScript kontrolü |
| `npm run build` / `npm start` | Üretim derlemesi / sunucusu |
| `npm run build:pages` | GitHub Pages statik derlemesini yerelde sınar (`scripts/prepare-pages.sh` + `next build`, geçici kopyada) |
| `npx drizzle-kit push` | Şemayı yerel DB'ye uygula |
| `npm run hl7:mllp` | HL7 v2 (MLLP) köprü alıcısı — sipariş (`/api/his/orders`) + ORU^R01 sonuç (`/api/his/results`; `HIS_API_KEY` gerekir) |
| `npm run mwl:cfind` | Modality Worklist DIMSE C-FIND köprüsü (`MWL_PACS_HOST`/`MWL_PACS_AET` gerekir) |
| `npm run mpps:bridge` | MPPS (N-CREATE/N-SET) olayını `/api/his/mpps` ucuna iletir (`HIS_API_KEY` gerekir) |
| `npm run fhir:pull` | FHIR çekim köprüsü (ServiceRequest/ImagingStudy → `/api/his/fhir`; `FHIR_URL`+token gerekir) |
| `npm run result:pull` | Sonuç çekim köprüsü (DiagnosticReport → `/api/his/results`; `FHIR_URL`+token gerekir) |
| `npm run privacy:sweep` | Saklama sweep köprüsü (retention politikası açıksa silme; `HIS_API_KEY` gerekir) |
| `npm run batch:worker` | Toplu içe aktarma kuyruğu worker'ı (manifest → kuyruk → DICOM doğrulama turu) |
| `npm run batch:manifest` | Klasörden worker manifesti üretir (süzgeç + sha256 + bütçe; K8s initContainer) |
| `npm run cstore:bridge` | C-STORE (DIMSE) köprü süreci (manifest → kuyruk, DIMSE raporu → uygulanma) |
| `npm run dimse:bridge` | DIMSE C-FIND/C-MOVE köprü süreci (sorgu → `findscu`, plan → kuyruk, sayaç raporu → uygulanma) |
| `npm run integrations:check` | Dış servis adaptörlerini (NES/OIDC/SMTP-SMS/C-STORE) uçtan uca sınar — sahte servislerle, ağa çıkmadan |
| `npx drizzle-kit push --config=drizzle.config.ts` | Şemayı `DATABASE_URL`'deki DB'ye uygula (Docker/üretim) |

## Testler

Tarayıcı regresyon testleri **production** sunucuya karşı çalıştırılır:

```bash
npm ci
npx playwright install chromium     # tarayıcı için (playwright artık devDependency)

# Birim/entegrasyon testleri (sunucu gerektirmez)
npm test                            # tam birim/entegrasyon zinciri (~276 PASS)
npm run test:image-review
npm run test:pacs
npm run test:recist
npm run test:mpr                    # MPR geometrisi + trilinear yeniden kesit
npm run test:dictate                 # sesle dikte: sayılar, komutlar, tıbbi sözlük
npm run test:dictate-dictionary      # kurum dikte sözlüğü kuralları + yönetim sekmesi bağı
npm run test:dictate-dictionary-file # sözlük CSV/TSV/JSON içe-dışa aktarma
npm run test:pwa                     # manifest + hizmet işçisi kapsamı
npm run test:icd10                   # ICD-10 öneri + istem uygunluğu
npm run test:icd-catalog             # kurum kodlama DB + istem endikasyonu + puan önceliği
npm run test:msk                     # MSK protokol hesapları + nokta yapışması
npm run test:esign                   # imza kaydı + NES sınır etiketi
npm run test:report-version       # sürüm diff/geri yükleme + ek imza kaydı ilişkisi
npm run test:bulkdata          # metadata-içi PixelData (BulkDataURI) + SSRF koruması
npm run test:pacspreview       # metadata-first ilk kare önizleme (monokrom kare → RGBA)
npm run test:csp-siem          # CSP raporları → denetim/SIEM + gürültü filtresi
npm run test:xref                    # 3B imleç: en yakın kesit + panel güncellemeleri
npm run test:perf                   # pencere/seviye doğruluğu + önbellek ön-işleme
npm run test:gpu                    # GPU pencereleme kararı + shader≡CPU eşdeğerliği
npm run test:gestures               # dokunmatik jest matematiği (pinch/pan)
npm run test:mirror                 # ikinci ekran yayını + gerçek BroadcastChannel turu
npm run test:ui-smoke               # ikinci ekran + segmentasyon editörü render duman testi
npm run test:registration           # önceki/şimdiki tetkik hizalaması (NCC, öteleme+ölçek)
npm run test:notify-channels        # e-posta/SMS/çağrı kanalları: ayrıştırma, eşik, PHI'siz yük
npm run bench:window                # WL/WW dönüşümü kıyaslaması (eski vs LUT)
npm run test:pr                     # GSPS/PR dışa aktarma + parse doğrulama
npm run test:gsps-import            # PR/GSPS ölçüm içe aktarma (kesit eşleşmesi, uçtan uca)
npm run test:gsps-update           # PR/GSPS güncelleme akışı (eski nesneler korunma, yeni UID)
npm run test:share-images           # süreli paylaşımda anonim JPEG kesit paketi (doğrulama + uç sözleşmesi)
npm run test:share-access           # paylaşım erişim kodu: scrypt, çerez imzası, deneme kilidi
npm run test:feedback               # hekim geri bildirim döngüsü: duyarlılık/özgüllük/FP + eşik önerisi
npm run test:calibration            # ısotonik kalibrasyon, ECE, eşik önerisi ve "hekim incelesin" kararı
npm run test:notify                 # masaüstü bildirimi + izin akışı
npm run test:prior                  # önceki tetkik ölçüm karşılaştırması
npm run test:uncert                 # belirsizlik bandı + CXR bulgu notu
npm run test:template               # şablon yer tutucuları + onay öncesi uyarı
npm run test:indication-catalog     # kurum endikasyon kataloğu: doğrulama, tekilleştirme, birleştirme sırası
npm run test:catalog-history        # katalog sürüm geçmişi: itme, sınır, geri yükleme planı
npm run test:catalog-approval       # dört göz onay akışı: politika, karar, taban kayması
npm run test:style                  # üslup örneği seçimi + LLM prompt entegrasyonu
npm run test:pacssend               # KO/PR → PACS gönderim planı ve uç sözleşmesi
npm run test:siem                   # SIEM kuyruğu, yeniden deneme, HMAC imza
npm run test:audit-purge-plan       # saklama silme planı: ay kararı, eşik, imza, fail-closed
npm run test:ctp                    # CTP kesilmiş SVD dekonvolüsyonu + otomatik AIF
npm run test:sr1500                 # TID 1500 yapılandırılmış ölçüm SR (+köprü)
npm run test:seg                    # segmentasyon maskesi + DICOM SEG/RTSTRUCT
npm run test:seg-holes              # RTSTRUCT delik (iç kontur) + kesit referansı
npm run test:seg-nesting            # iç içe delik/ada (4 düzey) + RTSTRUCT sırası
npm run test:seg-ai-seed            # AI tohumu: RLE doğrulama, köken, onay kapısı
npm run test:dp                     # Douglas–Peucker kontur sadeleştirme
npm run test:recistfull             # RECIST hedef seçimi + non-hedef + genel yanıt
npm run test:tracking               # lezyon eşleştirme + nodül takibi köprüsü
npm run test:measure-history        # sunucu ölçüm geçmişi serileri + trend + CSV
npm run test:privacy-tenant-measure # ölçüm geçmişi kurum kapsamı: sızıntı + yazım ezmesi kapalı (54 assert)
npm run test:measure-history-bridge # anotasyon → geçmiş köprüsü (mm/HU, etiket, sınırlar)
npm run test:lungquant              # LAA-950, PD15, kesit profili, örnekleme
npm run test:calcium-detect         # piksel tabanlı kalsiyum: eşik, komşuluk, ROI, kenar, rapor satırı
npm run test:model-registry         # model kayıt defteri + A/B ataması
npm run test:model-evaluate      # toplu model değerlendirme (AUC/eşik tablosu/Brier/ECE)
npm run test:model-thresholds     # sürüm bazlı eşik izleme: eşiksiz hüküm yok, n<30 belirsiz, regresyon
npm run test:access-anomaly      # erişim anomalisi tespiti (KVKK, heuristik kurallar)
npm run test:privacy               # satır düzeyi rol matrisi + saklama politikası
npm run test:report-hash             # rapor snapshot ölçüm/SR hash'leri (r-version)
npm run test:a11y                   # WCAG kontrastı + tema sabitleri
npm run test:focus-trap              # odak tuzağı çekirdeği + diyalog/ikon adı AST denetimi
npm run test:membership               # çoklu üyelik politikası + depo (DB varsa)
npm run test:membership-integration   # MEMBERSHIP_INTEGRATION=1 + DATABASE_URL: oturum→rol→authorize uçtan uca
npm run test:tenant                   # kurum izolasyonu politikası + studies.org filtresi (DB varsa)
npm run test:auth-posture             # kimlik duruşu: AUTH_MODE normalizasyonu, üretimde demo uyarısı, REQUIRE_ACCOUNT_AUTH
npm run test:a11y-browser             # gerçek Chromium: modal inert + odak tuzağı (uygulama ayakta olmalı; CI ui-tests)
npm run test:maintenance-scope        # bakım işlemleri kurum kapsamı (karar + DB silme sınırı)
npm run test:integrations            # dış servis adaptörleri: mod seçimi, sahte servisler, fail-closed, sır sızdırmama
npm run test:oidc-sso                 # SSO: PKCE vektörü, RS256/JWKS doğrulama, state/PKCE, sahte sağlayıcı oturum açmaz
npm run test:compliance-dossier       # uyum dosyası: amaçlanan kullanım, kanıt izlenebilirliği, açık P0 kalemleri
npm run test:traceability             # IEC 62304 SRS → risk → test → kaynak izlenebilirlik matrisi
npm run mdr:check                     # ISO 14971 risk tabloları: aritmetik, kalan risk, kabul gerekçesi, belge kayması
npm run test:mdr                      # risk motoru: ayrıştırma, kabul düzeyleri, IEC 62304 sınıf önerisi, uyum dosyası
npm run test:field-access             # alan düzeyi rol matrisi: maskeleme biçimleri, sunucuda uygulanma değişmezleri
npm run test:rbac                     # rol→izin matrisi + uç taraması: yönetim önekleri, public/machine listeleri, rapor satır matrisi
npm run test:privacy-erasure          # veri sahibi başvurusu: doğrulama, yalnız yönetici kararı, anonimleştirme
npm run test:password-reset           # parola sıfırlama: tek kullanımlık özetli jeton, politika, oturum iptali
npm run test:password-reset-email     # e-posta ile kendi kendine sıfırlama: numaralandırma, SMTP protokolü, hız sınırı
npm run test:identity-leak            # kimlik sızıntısı taraması: Türkçe katlama, maskeleme, risk eşiği, yalnız-okuma
npm run test:esign-receipt            # NES makbuz doğrulama: JWS imzası, içerik bağı, zincir/çapa + sertifika profili (CA/EKU), iptal, LTV özeti
npm run test:nuclear                # MTV/SUV örnekleme + TIC sınıflandırması
npm run test:patient-letter         # hasta mektubu: TR/EN/DE, okuma düzeyi, taslak kilidi
npm run test:fusion-rigid           # füzyon katı hizalaması: NCC kestirimi, dönme/ölçek, katman kaydırma
npm run test:gap-sources            # kıyaslama tablosu: her satırın kaynağı + dosya yollarının varlığı
npm run test:gap-drift              # yamalar taban metni budamaz; bilinen yanlış iddialar geri gelemez
npm run test:fusion-deform          # elastik kayıt: düğüm alanı, düzleştirme, sentetik geri kazanım
npm run test:fusion-mi              # çok modaliteli MI hizalaması: NMI, monoton olmayan eşleme, öteleme
npm run test:window-worker          # pencereleme Web Worker'ı: kaynak ile windowToRGBA bit eşdeğerliği, yedek yol
npm run test:stream-load            # kademeli yükleme: dalga planı, eşzamanlılık tavanı, hata/iptal muhasebesi
npm run test:gpu-atlas              # doku atlası: katman planı, LRU, sahte GL ile "gereksiz yükleme yok"
npm run test:code-mapping           # kurum RadLex/SNOMED eşleme dosyası: okuma, doğrulama, SR'da lisanslı kod
npm run test:code-license           # SNOMED CT/RadLex lisans kapısı: beyansız yükleme yok, çelişen beyan reddi
npm run test:pixel-worker           # gri piksel çözme worker'ı: node:vm ile bit eşdeğerliği, yedek yol
npm run test:color-worker           # renkli çerçeve worker'ı: saf çekirdek ≡ worker (bit eşdeğeri)
npm run test:color-decode-e2e       # sentetik DICOM → RGBA/gri: YBR, 4:2:2, planar, 16-bit, çok kare
npm run test:gray-e2e               # uçtan uca gri çözme: slope/intercept, Bits Stored maskesi, çok kare sırası
npm run test:fusion-z               # kesitler arası z kayması: konum eşleme, parabolik incelme, katman
npm run test:photometric            # fotometri: MONO1/2, RGB/planar, YBR 4:2:2, palet LUT
npm run test:photometric-e2e        # sentetik DICOM ile renkli/paletli/çok kareli içe aktarma
npm run test:photometric-segmented  # segmentli palet LUT: opcode 0/1/2, kesik veri, LUT/kapsam özeti
npm run test:color-map-panel      # renk haritası denetimi kartı (gri seride gizli, LUT/uyarılar)
npm run test:photometric-colormap    # nadir YBR türevleri (RCT/ICT) + renk haritası denetimi
npm run test:tic-roi                # ROI tabanlı TIC: faz eşleme, zaman ekseni, wash-out/plato/progresif
npm run verify:sources              # (ağ gerekir) kaynak adreslerini yeniden doğrula
npm run test:closeloop              # kapanış döngüsü süre/eskalasyon kuralları
npm run test:followup               # takip görev kovaları + iade eşleme
npm run test:stowanon               # anonim seri → PACS (plan + sunucu doğrulaması)
npm run test:estow                  # seçimli gönderme: kesit aralığı + seçim bütünlüğü
npm run test:wadoframe              # kare düzeyinde getirme + istemci önbelleği
npm run test:wado-frame-fallback    # /frames/ olmayan PACS geri dönüşü + kare sayısı güvenliği
npm run test:wado-multipart-integrity # multipart kare/instance bütünlüğü
npm run test:mwl                    # Modality Worklist (DICOMweb + DIMSE köprüsü)
npm run test:hl7-adt                # ADT A08/A31 güncelleme, A40/A41 birleştirme, çoklu AET
npm run test:adt-notify             # ADT sonrası kimliksiz uyarı (önem, dedupe, kimlik süzgeci)
npm run test:mpps                   # MPPS N-CREATE/N-SET sözleşmesi (Implicit VR gidiş-dönüş)
npm run test:fhir-in                # FHIR girişi (ServiceRequest/ImagingStudy, çekim köprüsü)
npm run test:batch-import           # Toplu içe aktarma kuyruğu (hata sınıflandırma, backoff, gerçek DICOM)
npm run test:batch-manifest         # Manifest üretimi (süzgeç, güvenli yol, dedupe, bütçe, CLI)
npm run test:batch-deploy           # Worker pod dağıtımı (Dockerfile + ops/k8s sözleşmesi)
npm run test:cstore                 # C-STORE (DIMSE) sözleşmesi (durum kodu, yeniden deneme, gerçek DICOM)
npm run test:webhard                # hız sınırı + CSRF + CSP
npm run test:supplychain            # SBOM + SHA256SUMS + SLSA köken doğrulaması
npm run test:backupdr               # depolama adaptörü + yedek/geri yükleme
npm run test:backup-posture          # sürümleme/Object Lock duruşu + yazma sondası
npm run test:dr-ledger               # DR defteri hash zinciri + CSV/JSONL
npm run test:kms                    # anahtar halkası + rotasyon
npm run test:codecs                 # WASM codec (J2K / JPEG-LS) piksel testleri

# Tarayıcı regresyon testleri (production sunucusu gerekir; BASE_URL varsayılanı :3000)
npm run build && npm start &
npm run test:menu                   # menü, sekme, MPR, PNG, iframe, hata senaryoları
npm run test:folder                 # klasör içe aktarma + yükleme raporu
npm run test:review                 # görüntü inceleme ölçümleri
npm run test:report-flow            # rapor onay + derin AI akışı
```

> `tests/menu-interactions.cjs` hem klasik `webkitdirectory` yolunu hem de Chromium'un
> `showDirectoryPicker` yolunu ayrı ayrı sınar. Windows için ayrıntı: [docs/WINDOWS_KURULUM.md](docs/WINDOWS_KURULUM.md)

## GitHub ve yayınlama

Ayrıntılı kılavuz: **[docs/GITHUB_YAYINLAMA.md](docs/GITHUB_YAYINLAMA.md)**

Özet:

```bash
git init && git add . && git commit -m "ATIKVIEWER ilk sürüm"
git branch -M main
git remote add origin https://github.com/CehennemGibiyim/ArenaViewer.git
git push -u origin main
```

- **CI:** her push'ta tip + derleme kontrolü (`.github/workflows/ci.yml`)
- **Docker imajı:** GHCR'a otomatik yayın (`.github/workflows/docker.yml`)
- **Tek tıkla bulut:** `render.yaml` (Render Blueprint) hazır
- **VPS:** `docker compose up --build -d`

> Not: GitHub Pages yalnızca statik site sunar; sunucu + veritabanı gerektiren bu
> uygulamanın tamamını çalıştıramaz. Gerekçe ve alternatifler yayınlama
> kılavuzundadır. Statik demoda `/ayna` (ikinci ekran) oturum kapısı olmadan,
> **demo** etiketiyle istemci tarafında çalışır; `/giris`, `/yonetim`,
> `/tercihler`, `/paylas/*` ve API uçları derlemeden çıkarılır. Derleme yerelde
> `npm run build:pages` ile sınanır.

## Proje yapısı

```text
src/
  app/            Sayfalar ve API uçları (App Router)
  components/     Workstation, Viewport, MPR, SR/PDF/EKG görüntüleyiciler…
  lib/            DICOM okuyucu, codec'ler, AI motoru, hanging protocol…
  lib/server/     Kimlik, denetim, şifreleme, PACS yardımcıları
  lib/vendor/     Lisanslı 12-bit JPEG çözücü (atıflı)
  db/             Drizzle şeması ve istemcisi
public/codecs/    WASM görüntü çözücüleri (repoda tutulur, CDN değildir)
ai-worker/        Yerel derin AI worker (MONAI model çıkarımı, Python)
ops/observability/ Prometheus kazıma, Grafana panosu ve Loki/Promtail ÖRNEKLERİ (docs/OBSERVABILITY_KURULUM.md)
tests/            Playwright menü + klasör yükleme regresyon testleri
docs/             Yayınlama ve işletim kılavuzları (görsel + videolu: docs/KURULUM_VE_KULLANIM.md; her düğme: docs/MENU_KILAVUZU.md; uçtan uca görselli: docs/GORSEL_ANLATIM.md; SSS: docs/SSS.md)
```

## Güvenlik notları

- `.env` ve `.data/` asla commit'lenmez (`.gitignore` ile korunur). Yeni kurulumda
  `cp .env.example .env` yapıp **kendi** `DATA_ENCRYPTION_KEY`'iniz üretin. Eğer bir
  anahtar hiç commitlendiyse (bu depoda ilk sürümde oldu gibi) o anahtarı iptal edin:
  Şifreli hasta kaydı **yoksa** `.env`'deki değeri yenisiyle değiştirip uygulamayı
  yeniden başlatın. **Varsa** önce yedek alın; anahtarı doğrudan değiştirmek eski
  verinin çözülmesini engeller (`[çözülemedi]`). Yönetim → Güvenlik'teki “Mevcut
  kayıtları şifle” yalnız aynı anahtarla yeniden şifreler, anahtar rotasyonu için
  çift anahtarlı çözüm ya da yeni kurulum + içe aktarma gerekir.
- Hasta verisi diskte AES-256-GCM ile şifrelidir; anahtar yedeğini saklayın.
- **Web sertleştirme (G1):** tüm yanıtlarda `nosniff`, `Referrer-Policy`, COOP/CORP,
  `Permissions-Policy`, `X-Frame-Options` ve sayfalarda **nonce tabanlı CSP**
  (`script-src 'self' 'nonce-…' 'strict-dynamic' 'wasm-unsafe-eval'`; `object-src 'none'`,
  `frame-ancestors 'self'`). CSP ihlalleri `/api/csp-report` ucuna raporlanır; günlüğe
  yalnız yönerge/engellenen adres/köken yazılır (hasta bağlamı taşınmaz).
- **Hız sınırı:** API uçları sınıf bazlı kayan pencere ile sınırlanır (giriş 10/dk,
  analiz 30/dk, PACS/HBYS 60/dk, yazma 120/dk, genel 600/dk). Sınır aşımı `429` +
  `Retry-After` döner. **Çok örnekli dağıtım:** `REDIS_URL=redis://…` verilirse sayaçlar
  Redis'te **kayan pencere Lua** ile atomik ve örnekler arası paylaşılır (anahtar
  `av:rate:<IP|kullanıcı>` — yalnız sayaç, PHI yok). `REDIS_URL` yokken `INSTANCE_COUNT>1`
  ise gerçek sınır ≈ `limit × örnek sayısı` olur; uygulama **açılışta uyarır**, 429 yanıtında
  `X-RateLimit-Shared: 0` görünür ve Yönetim → Sağlık bunu **kritik** bulgu olarak listeler.
  Redis erişilemezse hız sınırı **fail-open** çalışır (istek geçer, durum `health()` ile görünür).
  İstemci sürücü bağımlılığı olmadan RESPB ile yazıldı (`src/lib/rateStoreRuntime.ts`); gerçek
  istemci `installRateStore` ile enjekte edilebilir. Ölçüm/test için `AV_RATE_LIMIT=off`.
- **Denetim arşivi:** `AUDIT_RETENTION_DAYS` verilirse eşik dışındaki denetim kayıtları
  **şifreli arşive** (AES-256-GCM) imzalı manifestoyla kopyalanır; `POST /api/audit/archive`
  koşuyu çalıştırır, `/api/audit/archive/verify` imza + içerik + zincir doğrular. Denetim tablosu
  DELETE işlemine kapalı olduğu için silme yapılmaz — saklama DB partisyonuyla uygulanır.
  Ayrıntı: `docs/YEDEK_VE_DR.md`.
- **Denetim zinciri bağımsız doğrulaması + kanıt raporu (w-audit):** zincir, DB'ye
  güvenmeden **yeniden hesaplanabilir**. `GET /api/audit/verify` (yalnız yönetici) tabloyu
  `id` imleciyle parça parça tarar (`batch` ≤ 20000, `maxChunks` ≤ 200); her parça önceki
  parçanın son özetine **çapalanır**, yani parçalama kanıtı zayıflatmaz (`done:false` →
  `nextFromId` ile devam). `/api/audit/verify/report` (sabit yol) **makine-okur kanıt raporu** indirir: doğrulanan
  aralık (ilk/son id), satır sayısı, son özet, zaman ve sonuç; rapor `AUDIT_ARCHIVE_KEY`
  (yoksa ana anahtardan türetilen sır) ile HMAC-SHA256 **imzalanır** — anahtar yoksa
  `signed:false` yazar, "imzalı" denmez. Aynı doğrulama DB'siz çalışan bir araçla da
  yapılabilir:

  ```bash
  DATABASE_URL=... npm run audit-verify                      # canlı tablo (parçalı)
  npm run audit-verify -- --file denetim.jsonl               # dışa aktarılmış dosya
  npm run audit-verify -- --archive m.json --cipher a.enc    # arşiv imzası + SHA-256
  npm run audit-verify -- --file d.jsonl --expect-last <hash> --report kanit.json
  ```

  Çıkış kodları: `0` bütün, `1` zincir/imza bozuk, `2` kullanım/yapılandırma. Yönetim →
  Denetim kaydı'ndaki «⛓ Parçalı zincir doğrula» ve «⬇ İmzalı kanıt raporu» bu uçları
  kullanır; son sonuç `audit.verify.last` ayarında saklanır. **Dürüst sınır:** araç yalnız
  zincir tutarlılığını kanıtlar; dosyadan **sondaki** satırın silinmesi dosya içinde iz
  bırakmaz (`--expect-count`/`--expect-last` ile kapatılır), dış zaman damgası/noter yoktur,
  arşiv satır zincirinin şifre çözülerek doğrulanması uygulama anahtarı ister
  (`/api/audit/archive/verify`), SIEM tarafındaki imza doğrulama sözleşmesi kurumdadır.
  Test: `npm run test:audit-verify`.
- **Saklama: fiziksel silme planı (DDL çalıştırılmaz).** `GET /api/audit/archive/purge`
  (yalnız yönetici) aylık karar üretir: bir ay `silinebilir` olmak için (a) politika eşiğinin
  **tamamen** dışında, (b) arşivi **doğrulanmış** (imza + zincir), (c) o aydan canlı tabloda
  **0 satır** kalmış olmalı. Eksik/fazla her durum kilitlidir (`kismi-arsiv`, `arsiv-gecersiz`,
  `kismi-ay`) ve sayım okunamazsa `0` sayılmaz. Betik yalnız `DETACH PARTITION` + `audit_cold`
  şemasına taşır — **`DROP` üretmez** — ve HMAC ile imzalanır (`AUDIT_PURGE_KEY`); başlığı
  «Uygulama bu betiği ÇALIŞTIRMAZ» der. Panel: Yönetim → Denetim → «🧾 Silme planı (DBA betiği)».
  Ön koşul: `audit_logs` aylık aralıklı partisyonlu olmalı (`PARTITION BY RANGE (ts)`) — geçiş
  kurumun migration'ındadır. Ayrıntı: `docs/YEDEK_VE_DR.md` §3.2. Test: `npm run test:audit-purge-plan`.
- **CSP raporları:** CSP hem `report-uri` (eski) hem `report-to` taşır; yanıtlarda
  `Reporting-Endpoints: csp-endpoint="/api/csp-report"` + `Report-To` grubu verilir. Rapor ucu
  klasik `csp-report` gövdesini, Reporting API'nin `application/reports+json` dizisini ve tekil
  `{type,body}` biçimini işler; her satır türe göre denetim zincirine (ve SIEM kuyruğuna) yazılır,
  dizide en çok 5 satır alınır, özette yalnız yönerge + engellenen köken bulunur.
- **CSRF:** durum değiştiren API istekleri `Origin`/`Referer`/`Sec-Fetch-Site` kontrolünden
  ve `av_csrf` çerezi ↔ `x-csrf-token` başlığı eşleşmesinden geçer (tarayıcı tarafındaki
  yardımcı: `src/lib/csrfClient.ts` → `apiFetch`). İlk sayfa yüklemesindeki çerez yarışı
  için istemci, `needsCsrfToken` yanıtında jetonu tazeleyip bir kez yeniden dener.

- **Erişim kapısı:** `ACCESS_TOKEN` tanımlıysa tüm sayfa/API istekleri `/giris`
  sayfasına düşer; doğru anahtar oturum çerezi (`httpOnly`, 30 gün) yazar. API’ler
  401 döner, `/api/health` ve giriş akışı kapalı kalmaz. Tanım **yoksa** kapı
  açıktır (demo varsayılanı) ve adresi bilen herkes hasta verisini görebilir; bu
  hâlde uygulamayı yalnızca VPN/güvenlik duvarı arkasında açın. Çıkış:
  `POST /api/auth/logout`.
- **Kullanıcı hesapları ve roller (F1):** `AUTH_MODE=hesap` yapıldığında her işlem
  kullanıcı adı/parola ile doğrulanmış bir oturum ister; `yonetici`, `radyolog`,
  `teknisyen` rolleri işlem bazında denetlenir (ör. rapor onayı radyolog/yönetici,
  silme ve ayarlar yalnız yönetici). İlk yönetici `/giris` sayfasındaki kurulum
  formuyla oluşturulur; sonraki hesaplar Yönetim → Kullanıcılar bölümünden eklenir.
  Oturum imzalı bir çerezle taşınır (`SESSION_SECRET`/`DATA_ENCRYPTION_KEY` anahtarı).
- **İki faktörlü doğrulama (F2):** `REQUIRE_TOTP_FOR_ROLES` (varsayılan `yonetici`)
  bu rollere sahip hesaplara TOTP/MFA şart koşar; Yönetim → Profil & MFA ekranından
  authenticator uygulamasıyla kurulur. Hesap MFA kurmadan giriş yapamaz, denetim
  kaydına `auth.login`/`profile.totp.*` olarak yazılır.
- **Sunucu taraflı oturumlar (F3):** çerez yalnız rastgele bir oturum kimliği taşır,
  kaydı veritabanındadır (SHA-256 özeti). Yönetim → **Oturumlar** sekmesinden açık
  oturumlar görülür, tek tek ya da “bu cihaz dışındakiler” topluca kapatılır; iptal
  edilen çerez süresi dolmamış olsa bile reddedilir. Ömür `SESSION_MAX_AGE_SECONDS`
  (varsayılan 8 saat). Çıkış oturumu sunucuda da iptal eder.
- **Hesap kilidi (F4):** `LOGIN_LOCK_WINDOW_MIN` içinde `LOGIN_LOCK_MAX_FAILURES`
  hatalı giriş olursa hesap `LOGIN_LOCK_MINUTES` boyunca kilitlenir (`429` +
  `Retry-After`); sayaç başarılı girişte sıfırlanır ve olay denetim kaydına yazılır.
- **TLS/HSTS (G2):** `REQUIRE_TLS` açıkken TLS'siz sayfa istekleri https'e yönlendirilir,
  TLS'siz API istekleri `426` ile reddedilir (`/api/health` muaf); HSTS başlığı TLS'li
  yanıtlarda yazılır. Ters vekil arkasında `TRUST_PROXY=1` vererek kilidin doğru IP'yi
  görmesini sağlayın. Sertifika sonlandırma kurumun ağında yapılır — uygulama kendi
  sertifikasını üretmez.
- Onay akışı hâlâ kişisel kimlik kanıtı değildir: rapora oturumdaki hekim adı
  yazılır ve içerik SHA-256 ile mühürlenir; mühür yalnızca sonradan değişikliği
  saptar. Gerçek hasta verisi için ağ düzeyinde erişim kısıtı ve kurumsal kimlik
  (SSO/rol) şarttır; bu yazılım tıbbi cihaz değildir.
  Bu yazılım tıbbi cihaz değildir ve düzenleyici onay süreçlerinin (MDR/TİTCK vb.)
  yerini tutmaz.

## Doğrulama, risk ve gölge mod

- **Risk yönetimi:** [docs/RISK_YONETIMI.md](docs/RISK_YONETIMI.md) — ISO 14971
  biçiminde tehlike/hasar/olasılık-şiddet tablosu ve mevcut azaltıcı kontroller
  (genel + CXR/BT toraks/ICH modelleri).
- **Doğrulama kayıtları ve planı:** [docs/KLINIK_DOGRULAMA_PLANI.md](docs/KLINIK_DOGRULAMA_PLANI.md)
  mevcut doğrulama raporlarını (`Dogrulama_Raporu.md`, `Klinik_Dogrulama_ICH.md`,
  `Klinik_Dogrulama_LUNA16.md`) ve açıkta kalan CXR modeli için yapılması gerekenleri
  birleştirir; performans izleme `/yonetim → AI performans` üzerindedir (PPV,
  kalibrasyon bölmeleri).
- **Toplu model değerlendirme + alt gruplar (h-model-eval):** `POST /api/ai/evaluate`
  (yalnız yönetici) kayıt defterindeki sürüm için skor/etiket listesinden AUC,
  Brier, 0.3/0.5/0.7 eşik tablosu ve ECE üretir. **Alt grup analizi:** her örneğe
  isteğe bağlı `group` (ör. `modalite:CT`, `yas:65+`) verilir; grup başına n,
  AUC, duyarlılık/özgüllük ve ECE döner. n<20 veya tek sınıflı gruplar
  **`reliable=false`** + uyarıyla gelir ve kart notuna yazılmaz; **çoklu
  karşılaştırma düzeltmesi yoktur** (10 grupta şansa bağlı yüksek AUC olağandır).
  **CI kapısı:** `scripts/eval-model.ts` aynı çekirdeği dosyadan çalıştırır
  (`npm run eval:model -- --cases … --min-auc … --max-ece …`); eşik altında
  çıkış kodu 1, null metrik başarısız. CI'da sentetik fixture ile
  (`test:model-eval`) ayrı adım olarak koşar. **Sınır:** fixture sentetiktir;
  gerçek klinik performans veya dış kohort doğrulaması **değildir**; çıkarım bu
  uçta/CLI'da çalışmaz, skorlar çağıran tarafından üretilir.
- **Sürüm bazlı performans eşiği izleme (t-validation):** her değerlendirme
  metrikleriyle geçmişe yazılır (`ai_model_evals`: model, sürüm, n, AUC /
  duyarlılık / özgüllük / ECE / Brier, zaman, yapan — hasta kimliği yok).
  `GET/PUT/DELETE /api/ai/thresholds` sürüm eşiğini yönetir; `modelThresholds.ts`
  karar verir: **eşik tanımsızsa hüküm yok** (`esik-yok`, «geçti» denmez), n<30
  ise `belirsiz` (gürültüyle alarm çalmaz), eksik metrik 0 sayılmaz, AUC/duyarlılık
  yönü ile ECE/Brier yönü ayrı tutulur ve **önceki sürüme göre kötüleşme** anlamlı
  farkta uyarı üretir. Panel: Yönetim → AI performans. **Eşik sürümü otomatik
  durdurmaz** — uyarıdır, kapatma kararı klinik/kurumsaldır.
- **Klinik soru ile taslak izlenim (a-vlm):** Rapor penceresindeki «Klinik
  soruyu LLM taslağına ekle» işaretlenirse ≤300 karakterlik soru, hekimin
  doğruladığı bulgu metniyle birlikte isteğe bağlı LLM istemine eklenir
  (`includeClinicalQuestion`, `clinicalQuestion`). **Görüntü gönderilmez** —
  özellik çok kipli değil, yalnız metindir. Sunucu soruyu ekranlar
  (`src/lib/clinicalQuestion.ts`): boş/aşırı uzun, e-posta, telefon, IBAN,
  bağlantı, 10–11 haneli kimlik numarası ve 7+ haneli bitişik sayı **400** ile
  reddedilir; metin kırpılmaz. Kural tabanlı yedek yolda soru hiçbir yere
  gönderilmez ve yanıt `clinicalQuestionIncluded=false` döner (arayüz yazar).
  Soru metni denetime yazılmaz; yalnız «dâhil edildi mi» bayrağı (`report.draft_impression`)
  saklanır. **Sınır:** ekranlama kalıp tabanlıdır, tam de-identification değildir;
  canlı LLM ile uçtan uca doğrulama yapılmadı (anahtar yok), serbest metne
  ad/hasta numarası yazılmamalıdır. Test: `tests/clinical-question.test.ts`.
- **Nodül/lezyon kayıt defteri — sunucu + çok kullanıcı (a-track):**
  `lesion_registry` tablosu hasta bazlı (`patientKey`) lezyonları ölçüm zaman
  serisiyle sunucuda saklar; satır kimliği `(org, patientKey, clientId)`
  benzersizdir ve kurum izolasyonu uygulanır. Uçlar: `GET/POST/DELETE
  /api/lesions` — okuma tüm oturumlu rollerde, yazma **radyolog/yönetici**.
  Denetim: `lesion.create|update|import|delete` (hasta anahtarı **denetime
  yazılmaz**). **Eşzamanlı düzenleme:** istemci `updatedAt` gönderir; sunucudaki
  sürüm yeniyse **409** + güncel satır döner, sessiz üzerine yazma olmaz; arayüz
  son değiştiren adını gösterir. **Geçiş:** ilk açılışta sunucuda olmayan
  `localStorage` kayıtları tek seferlik `local-import` ile aktarılır, sonrasında
  tarayıcı yalnız çevrimdışı önbellektir. **Otomatik ölçüm aktarımı:** her
  lezyonun en yeni ölçümü rapor `measurementsText`ine idempotent blok olarak
  eklenir (aynı blok ikinci kez eklenmez; hasta adı/no yazılmaz). Testler:
  `test:lesion-registry` (41 assert) + `test:lesion-registry-integration` (gerçek
  PostgreSQL: kurum kapsamı, bayat sürüm çakışması, içe aktarma, silme).
  **Sınır:** rapora yalnız en yeni ölçüm gider (tüm seri için CSV), satır kilidi
  yoktur (yalnız `updatedAt` ile optimistic koruma), silme kalıcıdır ve
  `patientKey` PHI olduğundan yedek/erişim kurum politikasına tabidir.
- **Hekim geri bildirim döngüsü (a-feedback):** `GET /api/ai/feedback` +
  `src/lib/feedbackLoop.ts`, onaylı raporlardaki hekim kararlarından **duyarlılık,
  özgüllük ve kesinlik** ile %95 Wilson güven aralıklarını, motor ve kategori
  düzeyinde ayrı satırlar hâlinde üretir; panoda **yanlış pozitif listesi** (etiket,
  kesit, skor, hekim gerekçesi), **AI'nın kaçırdıkları** listesi (hekimin elle
  eklediği bulgular) ve bir **eşik önerisi** tablosu (F1 ızgarası; eşitlikte düşük
  eşik) gösterilir. Dürüst sınırlar: referans standardı hekimin kendi kararıdır,
  düzenlenen bulgu gerçek pozitif sayılır, duyarlılık/özgüllük **motor düzeyinde**
  hesaplanır (elle eklenen bulgu ve temiz çalışma bir kategoriye bağlanamaz),
  özgüllük "onaylı raporda bulgu yok" proxy'sidir ve kaynağı panoda yazılır —
  altın standart (patoloji/takip) verisi yoktur, bu tablo klinik doğrulama
  çalışmasının yerine geçmez. Test: `npm run test:feedback`.
- **Güven kalibrasyonu (a-uncert):** `src/lib/calibration.ts` — hekim kararlarından
  **ısotonik (PAV) kalibrasyon**: ham skor → kalibre olasılık eşlemesi (tekdüze,
  deterministik), **ECE** ve kalite sınıfı (iyi ≤0.05 · orta ≤0.10 · zayıf),
  `meanShift` (skoru ne kadar düzeltiyoruz), **kesinlik hedefli eşik önerisi** ve
  **"hekim incelesin"** karar politikası (`reviewDecision`: göster/incele/gizle).
  Panoda ECE/ortalama düzeltme/önerilen eşik kartları, blok tablosu ve düşük güven
  kuyruğu gösterilir. Derin model adayları da işletim eşiğini taşır
  (`DEEP_SCORE_THRESHOLD`), böylece bulgu kartındaki SINIRDA/ORTA/GÜÇLÜ belirsizlik
  bandı yalnız CXR'de değil tüm AI modellerinde çalışır. Dürüst sınırlar: etiket
  **hekim kararıdır**; düzenlenen/bekleyen bulgular etiketsiz sayılır ve dışarıda
  kalır; eşleme **örneklem-içidir** (dış doğrulama değil); `n<30` ise eşleme
  üretilmez ve skor düzeltilmeden gösterilir; **PAV tek blok üretirse ısotonik
  eşleme reddedilir** (uydurma eğri yok); kalibrasyon eşiği kendiliğinden
  değiştirmez — eşik önerisi yalnız öneridir. **Düzeltme:** PAV birleştirdiği
  bloğun tamamında aynı oran kullanılır; eşit oranlı bloklar tek plato sayılır,
  64 blok üstünde eğri sessizce kesilmez,
  eşleme ve buna dayalı eşik önerisi reddedilir. Panodaki veriler farklı AI
  kaynaklarından havuzlanır ve yalnız onaylı raporların geriye dönük bulgularını
  içerir; model/sürüm/bulgu özelinde veya bağımsız doğrulanmış değildir. Test:
  `npm run test:calibration` ve `npm run test:calibration-integrity`.
- **STOW-RS → TİTCK yol haritası:** [docs/STOW_RS_TITCK_YOL_HARITASI.md](docs/STOW_RS_TITCK_YOL_HARITASI.md)
  — PACS'a geri yazmayı üretim seviyesine çıkarma adımları (A0–A3) ve Türkiye'de
  tıbbi cihaz yazılımı regülasyonu (TİTCK/MDR: sınıflandırma, ISO 13485, ISO 14971,
  IEC 62304, klinik değerlendirme, ÜTS) için dürüst bir envanter ve sıra.
  Hukuki/regülasyon danışmanlığı değildir; hiçbir adım başlamış sayılmaz.
- **Gölge mod:** Henüz doğrulanmamış bir modeli üretimde denemek için
  `NEXT_PUBLIC_AI_SHADOW_MODE=true`. Bu durumda AI adayları **rapora/ekrana girmez**;
  yalnızca etiket/şiddet/skor özeti `shadow_findings` tablosuna yazılır
  (`POST /api/shadow`, özet `GET /api/shadow/summary`). Kapatıldığında bulgular yeniden
  "aday" etiketiyle rapora girer. Yeni tabloyu veritabanına uygulamak için
  `npx drizzle-kit push --config=drizzle.config.ts`.
- **Uyum:** Yönetim → Uyum sekmesi kurumsal süreç takip listesidir (amaçlanan kullanım,
  sınıflandırma, ISO 13485/IEC 62304/14971, klinik değerlendirme, KVKK, NES, satış
  sonrası izleme). Liste kodla tamamlanamaz; sorumluluk üretici kuruma aittir.

- **Risk dosyası otomatik denetimi (ISO 14971 / IEC 62304):** `docs/RISK_YONETIMI.md`
  tabloları `npm run mdr:check` ile makine tarafından denetlenir: ÖKP = O × Ş,
  kalan risk (RR) ≤ başlangıç, azaltıcı kontroller dolu, risk kimlikleri tekil ve
  **kalan riski ≥ 6 olan satırların yazılı kabul gerekçesi** var (§6). Aynı kayıt
  `src/lib/riskRegister.ts` içinde tipli tutulur; belge ayrışırsa `test:mdr` kırılır
  (eskimiş risk dosyası sessizce kalmaz). IEC 62304 sınıfı **önerilir** — kontrollerden
  önceki şiddete göre 3 → Sınıf C, 2 → B, 1 → A; bu depoda Sınıf C önerilir ve
  resmî atama üreticidedir. Uyum dosyası (Yönetim → Uyum) artık §4'te risk özetini,
  kalan risk dağılımını ve kurumsal kabul gerektiren satırları (ör. **T1**) taşır.
  Denetim bir sertifika/beyan değildir; risk kabulü ve sınıflandırma kurumdadır.

- **Yazılım gereksinimleri + izlenebilirlik matrisi (IEC 62304 §5.1–5.8):**
  `src/lib/softwareRequirements.ts` 14 yazılım gereksinimini (SR-AI/IMG/SEC/AUD/
  REP/PACS/OPS/QMS) **veri** olarak tutar: her satır bir IEC 62304 maddesine, ISO
  14971 risk kimliğine, azaltıcı kontrole, **gerçek kaynak dosyaya** ve **gerçek test
  betiğine** bağlıdır. `traceabilityAudit()` bunu mekanik olarak denetler: kimlik
  biçimi/tekilliği, atıfsız satır, `package.json`'da olmayan betik, diskte olmayan
  dosya, risk kaydında olmayan kimlik, boş kontrol ve «doğrulanmış» olup testi
  olmayan satır. Uyum dosyası bu matrisi **§5** olarak taşır (özet satır + tablo +
  `traceable olmayan riskler` listesi); Yönetim → Uyum sekmesindeki
  `ComplianceTraceCard` aynı ucu (`?format=json`) okuyup sayıları/denetim
  sorunlarını ekranda gösterir — artık indirmeden önce görülür. **Sınır:** satırlar
  *yazılım davranışı* düzeyindedir; ürün/kullanıcı gereksinimleri, mimari dosya
  (SDS), bağımsız doğrulama ve onay imzası kurumun kalite sürecindedir. Kart yüzde
  iddiası üretmez ve sertifika göstergesi değildir. Test: `test:traceability`
  (30 doğrulama) + `test:compliance-dossier` (izlenebilirlik bölümü ve kart bağı).

## Lisans

MIT — ayrıntı için [LICENSE](LICENSE) dosyasına bakın.
