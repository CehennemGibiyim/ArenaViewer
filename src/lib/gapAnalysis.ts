export type GapStatus = "var" | "kismi" | "yok";
export type GapPriority = "P0" | "P1" | "P2" | "P3";
export type GapEffort = "S" | "M" | "L";
export type CategoryId = "format" | "viewing" | "measure" | "ai" | "report" | "workflow" | "trust";
export type CompetitorType = "viewer" | "ai" | "report";

export interface GapCategory {
  id: CategoryId;
  title: string;
  icon: string;
  blurb: string;
}

export interface GapItem {
  id: string;
  category: CategoryId;
  title: string;
  status: GapStatus;
  priority: GapPriority;
  effort: GapEffort;
  /** Bu özelliği sunduğu bilinen piyasa ürünleri */
  market: string[];
  /** Bizde şu an ne var (dürüst durum) */
  ours: string;
  /** Kapatmak için önerilen aksiyon */
  action: string;
}

export interface Competitor {
  name: string;
  type: CompetitorType;
  focus: string;
  strengths: string[];
  learn: string;
}

/** Rakiplerin resmî siteleri — kartlarda "↗ Resmî site" bağlantısı olarak gösterilir. */
export const COMPETITOR_SITES: Record<string, string> = {
  RadiAnt: "https://www.radiantviewer.com/",
  OHIF: "https://ohif.org/",
  Weasis: "https://weasis.org/",
  // horosproject.org 2026-11'de yanıt vermiyor; canlı kaynak GitHub deposu (bkz. gapSources.ts).
  Horos: "https://github.com/horosproject/horos",
  "3D Slicer": "https://www.slicer.org/",
  MedDream: "https://meddream.com/products/meddream-dicom-viewer/",
  MicroDicom: "https://www.microdicom.com/",
  OsiriX: "https://www.osirix-viewer.com/",
  Aidoc: "https://www.aidoc.com/",
  "Viz.ai": "https://www.viz.ai/",
  Lunit: "https://www.lunit.io/",
  Annalise: "https://annalise.ai/",
  Gleamer: "https://www.gleamer.ai/",
};

export interface RoadmapPhase {
  id: string;
  title: string;
  timeframe: string;
  goal: string;
  itemIds: string[];
}

export const CATEGORIES: GapCategory[] = [
  { id: "format", title: "Format & Veri Okuma", icon: "🗂", blurb: "Gerçek hastane verisini hatasız açabilmek" },
  { id: "viewing", title: "Görüntüleme & Navigasyon", icon: "🖥", blurb: "RadiAnt / OHIF / Weasis düzeyinde okuma konforu" },
  { id: "measure", title: "Ölçüm & Anotasyon", icon: "📐", blurb: "Ölçümlerin doğruluğu ve kalıcılığı" },
  { id: "ai", title: "Yapay Zeka Yetenekleri", icon: "🤖", blurb: "Aidoc / Viz.ai / Lunit / Annalise düzeyinde AI iş akışı" },
  { id: "report", title: "Raporlama & Onay", icon: "📝", blurb: "PowerScribe / Rad AI düzeyinde rapor üretimi" },
  { id: "workflow", title: "İş Akışı & Entegrasyon", icon: "🔗", blurb: "PACS, çalışma listesi, kullanıcılar, denetim" },
  { id: "trust", title: "Güvenlik, Uyum & Güven", icon: "🛡", blurb: "Klinik kullanıma giden yolun şartları" },
];

export const BASE_ITEMS: GapItem[] = [
  // ───────── FORMAT ─────────
  {
    id: "f-codec", category: "format", title: "Sıkıştırılmış DICOM (JPEG, JPEG-LS, JPEG 2000, RLE)",
    status: "var", priority: "P0", effort: "M",
    market: ["RadiAnt", "OHIF", "Weasis", "Horos", "3D Slicer"],
    ours: "**Var:** `src/lib/codecs.ts` + WASM ikilileri (`public/wasm/`): RLE, JPEG Baseline/Extended (8/12-bit), JPEG Lossless, **JPEG 2000** (OpenJPEG) ve **JPEG-LS** (CharLS) çözülür; 16-bit ve renkli biçimler desteklenir. Fixture testleriyle doğrulanmış: JPEG-LS lossless çözümü ham RAW ile birebir eşleşiyor (`tests/codecs.test.ts`). Eksik kalan: MPEG/MJPEG video ve eksiksiz HTJ2K doğrulaması.",
    action: "HTJ2K (1.2.840.10008.1.2.4.201–203) için OpenJPEG WASM üzerinden gerçek DICOM fixture'ı doğrulamak; gerekirse MPEG çözücüsü.",
  },
  {
    id: "f-uncompressed", category: "format", title: "Sıkıştırılmamış DICOM (Implicit/Explicit Little Endian)",
    status: "var", priority: "P3", effort: "S",
    market: ["RadiAnt", "OHIF", "Weasis", "Horos"],
    ours: "dicom-parser ile okunuyor; bit maskeleme (Bits Stored), işaretli/işaretsiz 16-bit, Rescale Slope/Intercept uygulanıyor.",
    action: "Big Endian ve Deflated için ek destek (düşük öncelik).",
  },
  {
    id: "f-pixel", category: "format", title: "Fotometrik yorum: MONOCHROME1/2, RGB, multi-frame",
    status: "var", priority: "P2", effort: "S",
    market: ["RadiAnt", "OHIF", "Weasis"],
    ours: "`src/lib/photometric.ts` (saf, testli) + `dicom.ts` çözücüsü. **Gri:** MONOCHROME2 doğrudan; MONOCHROME1 **tüm kesitlerde tek sabitle** (max+min) ters çevrilir — tip korunur (Uint16 → Uint16, Float32 → Float32). **Renk:** RGB (8 ve 16 bit, `bitsStored` ile 8 bite ölçekleme), **Planar Configuration 1** (8/16 bit) düzlemleri birleştirilir, YBR_FULL ve **native YBR_FULL_422 / YBR_PARTIAL_420** seyreltilmiş veri açılır (4 bayt → 2 piksel, 6 bayt → 4 piksel), dar aralıklı (partial) YBR için BT.601 dönüşümü. **PALETTE COLOR:** tanımlayıcı artık **ikili (US/SS)** okunur (eski metin yolu da korunur), 8-bit girdiler OW kabının alt baytından alınır, 8/16-bit LUT + `firstMapped` ofseti desteklenir. Çıktı her zaman **32-bit RGBA** (`rgbaSlices`); görüntüleyici tuvali bu tamponu doğrudan yazar, sağ altta fotometri rozeti (**RGB/YBR/palet/MONOCHROME2**) görünür. **Çok kare:** native çok kareli renkli (US Doppler/sine) ve kapsüllenmiş kareler ayrı ayrı çözülür; her kare için RGBA üretilir. 40 birim + 37 renk haritası + 33 segmentli palet + **45 uçtan uca DICOM** testi (sentetik dosya üretimi; hasta verisi yok). **Nadir YBR türevleri (YBR_RCT/ICT):** `isYbrDerivative`/`isRct`/`isIct`/`isStandardYbr` tanıma; RCT (dönüştürülebilir) ve ICT (BT.709 tabanlı) matrisleri `rctToRgb`/`ictToRgb` ile üretilir ve `colorToRgba` yönlendirir (standart YBR yolu bozulmaz). **Renk haritası denetimi:** `colorMapInfo()` renkli seride hangi yol/matrisin kullanıldığını, dar aralıklı olup olmadığını ve renk haritasının kendi pencere taşıdığını rapor eder; `photometricLabel` RCT/ICT etiketleri ekler. **Segmentli palet LUT (0028,1221–1223):** DICOM PS3.3 C.7.9.2 opcode akışı çözülür — kesikli (0), doğrusal (1) ve dolaylı (2) segmentler, 8-bit bayt / 16-bit sözcük akışı, derinlik ve konum denetimi; kesik/bozuk veri sessizce «doğru» sayılmaz (`problem` alanı, `LUT eksik: n/m`). Çözücü saf ve testlidir (`decodeSegmentedLut`). **Renk haritası denetimi (UI):** DICOM sekmesinin üstünde «Renk haritası denetimi» kartı — fotometri, kullanılan yol (BT.601 / RCT / ICT / RGB / palet), dar aralık (partial) bilgisi, **pencerenin neden uygulanmadığı** (renkli seride WL/WW yerine RGBA doğrudan çizilir; dosyada tanımlı pencere bilgi olarak yazılır), palet özeti (`paletteLutInfo`: bit/giriş/ilk eşlenen/segment sayısı/boş giriş), örnek renk kareleri ve gerçek kullanım denetimi (`paletteCoverage`: kullanılan indeks aralığı, LUT dışında kalan piksel, karşılığı boş indeks). Kart bilgi amaçlıdır, piksel verisini değiştirmez. Demo: «Güç Doppler (palet LUT)» örneği segmentli LUT ile üretilir. Kanıt: `test:photometric-segmented` (opcode 0/1/2, 8/16-bit, kesik veri, bilinmeyen opcode, özet/kapsam) + `test:photometric-e2e` (gerçek DICOM dosyasından segmentli 16-bit ve 8-bit palet, eksik LUT uyarısı) + `test:color-map-panel` (kart sözleşmesi: gri seride gizli, yol/pencere/LUT/uyarı satırları). Sınır: alfa paleti (0028,1104) ve ICC renk profili uygulanmaz.",
    action: "Kalan: alfa paleti (0028,1104) ve ICC renk profili desteği; segmentli palet conformance seti sentetik akışlarla sınanıyor, üretici dosyalarıyla genişletilebilir.",
  },
  {
    id: "f-series", category: "format", title: "Seri gruplama + anatomik kesit sıralama",
    status: "var", priority: "P3", effort: "S",
    market: ["RadiAnt", "OHIF", "Weasis", "Horos"],
    ours: "SeriesInstanceUID ile gruplama; ImagePositionPatient/ImageOrientation izdüşümüyle sıralama (yoksa InstanceNumber). **Yeni — kesit aralığı denetimi:** `src/lib/sliceGaps.ts` medyan aralıktan sapmayı, **tahmini eksik kesit** ve **yinelenen kesit** sayısını hesaplar; seri yüklenirken tek uyarı olarak gösterilir (`tests/slice-gaps.test.ts`, 21 assert).",
    action: "Kalan: tespit edilen eksik/yinelenen kesitlerin çalışma listesinde rozet olarak gösterilmesi ve eksik kesitlerin PACS tarafından yeniden istenmesi; sayım hâlâ tahmindir (değişken aralıklı serilerde yanılabilir).",
  },
  {
    id: "f-open", category: "format", title: "Klasör / ZIP / çoklu dosya / sürükle-bırak / uzantısız dosyalar",
    status: "var", priority: "P3", effort: "S",
    market: ["RadiAnt", "Weasis", "Horos"],
    ours: "Klasör (alt dizinler dahil), ZIP, sürükle-bırak, her uzantı ve başlıksız ham DICOM deneniyor. DICOMDIR okunmuyor (dosyalar zaten taranıyor).",
    action: "Şifreli ZIP ve DICOMDIR tabanlı ağaç görünümü.",
  },
  {
    id: "f-objects", category: "format", title: "DICOM SR, PDF, video, ECG, Presentation State, overlay",
    status: "kismi", priority: "P2", effort: "M",
    market: ["RadiAnt", "Weasis", "MedDream", "OHIF"],
    ours: "**Kısmen:** DICOM SR, encapsulated PDF, video/ECG, GSPS/overlay, DICOM KO ve piksel olmayan nesneler Workstation'da görüntülenir/dışa aktarılır. XA/US çok kareli akışın canlı kabulü DICOMweb STOW-RS ile yapıldı (bkz. PATCHES f-objects). **GSPS yazma/güncelleme tamamlandı:** yeni PR'lar tıkla/anlatma/katman nesneleriyle üretilir; **mevcut PR güncelleme akışı** (`buildUpdatedPresentationState`) eski grafik/metin/katman nesnelerini koruyarak yeni pencere/anlatma birleştirir, yeni SOP Instance UID ve önceki instance referansı üretir (bkz. PATCHES f-objects). Kalan: DIMSE C-STORE ucu (ağ geçidi gerekir — STOW-RS alımı yapıldı).",
    action: "Kalan: DIMSE C-STORE ucu (ağ geçidi gerekir — STOW-RS alımı yapıldı). (MPEG video oynatma ve tam GSPS yazma/güncelleme yapıldı — bkz. PATCHES f-objects.)",
  },

  // ───────── VIEWING ─────────
  {
    id: "v-wl", category: "viewing", title: "WL/WW, hazır ve özel pencere presetleri, negatif mod",
    status: "var", priority: "P3", effort: "S",
    market: ["RadiAnt", "OHIF", "Weasis", "Horos"],
    ours: "Sürükleyerek WL/WW, BT presetleri, kullanıcı preset kaydı, invert. **PET SUV pencereleri:** seride SUV factor varsa pencere çubuğuna SUV biriminde hazır ön ayarlar (0–2,5 / 0–5 / 0–10 / 0–15) eklenir; SUV aralığı modality penceresine çevrilir (`src/lib/petWindows.ts`, 22 assert). Factor yoksa ön ayarlar hiç gösterilmez.",
    action: "Kalan: presetlerin kullanıcı hesabında (sunucu) saklanması (şu an `atik_presets` tarayıcıda) ve SUVmaks'a göre oransal pencere (ör. SUVmaks %40 alt sınır) — ekranda SUVmaks otomatik hesaplanmıyor.",
  },
  {
    id: "v-geo", category: "viewing", title: "Zoom, pan, döndür, çevir (flip), cine",
    status: "var", priority: "P3", effort: "S",
    market: ["RadiAnt", "OHIF", "Weasis", "Horos"],
    ours: "Zoom, pan, döndür, çevir, cine, tam ekran; kısayollar özelleştirilebilir.",
    action: "Kalan: kısayolların kullanıcı tarafından özelleştirilmesi (cine kare hızı kaydırıcısı var).",
  },
  {
    id: "v-pins", category: "viewing", title: "Kesit zaman çizelgesinde bulgu işaretleri ve kesite atlama",
    status: "var", priority: "P3", effort: "S",
    market: ["Aidoc", "Annalise"],
    ours: "Kesit numaralı bulgu kartları, timeline pinleri, K12 gibi kısayollar — güçlü yanımız.",
    action: "Gerçek model çıktısına bağlanınca değer kazanır (bkz. Yapay Zeka).",
  },
  {
    id: "v-compare", category: "viewing", title: "Seri karşılaştırma + konuma göre otomatik senkronizasyon",
    status: "kismi", priority: "P1", effort: "M",
    market: ["RadiAnt", "OHIF", "Weasis"],
    ours: "İki seri yan yana; senkronizasyon kesit numarasına göre — anatomik konuma göre değil. Farklı kalınlıkta seriler hizalanmaz.",
    action: "Kalan: pan/zoom senkron kilidi (şu an yalnız kesit konumu senkronlanıyor) ve önceki tetkikle otomatik hizalama.",
  },
  {
    id: "v-hanging", category: "viewing", title: "Layout / Hanging Protocol (1×2, 2×2, modaliteye göre otomatik düzen)",
    status: "var", priority: "P1", effort: "M",
    market: ["OHIF", "Weasis", "MedDream", "RadiAnt"],
    ours: "**Var:** `src/lib/hangingProtocols.ts` (modalite/protokol/bölge eşleşmesi) + `CELLS` düzen motoru (1×1/1×2/2×2) + `resolveHangingCellSeries`; raporda önerilen sekans/protokol bilgisi yer alır.",
    action: "Kalan: özel asma protokollerinin tarayıcı yerine kullanıcı hesabında (sunucu) saklanması ve ekipler arası paylaşımı.",
  },
  {
    id: "v-mpr", category: "viewing", title: "MPR (axial / coronal / sagittal) ve oblik MPR",
    status: "kismi", priority: "P1", effort: "L",
    market: ["RadiAnt", "OHIF", "Weasis", "Horos", "3D Slicer"],
    ours: "VolumeView: üçlü koronal/sagital + aksiyel, kalın kesit (Ort./MIP/MinIP), oblik MPR, 3B hacim. Koronal/sagital kalınlık/kesit sayısını serinin ölçeğine ölçekliyor; IPP kaydı yoksa sıralı tarama sanaline dayanır. Kaynak seri yalnızca trilinear örnekleme ile okunur.",
    action: "Ondalıklı (sub-voxel) örnekleme ve dağıtılmış GPU yeniden kesit; kesit konumu etiketi taşımayan eski seriler için otomatik geometri çıkarımı.",
  },
  {
    id: "v-xref", category: "viewing", title: "Cross-reference / localizer çizgileri, 3D imleç",
    status: "var", priority: "P1", effort: "M",
    market: ["RadiAnt", "Weasis", "OHIF", "MedDream"],
    ours: "**Var:** `src/lib/panelRegistry.ts::refLinesFor` → Viewport'ta çapraz referans/localizer çizgileri çizilir (diğer panellerin kesit düzlemi).",
    action: "Düzlem kesişim çizgileri ve eş zamanlı imleç (MPR ile birlikte).",
  },
  {
    id: "v-mip", category: "viewing", title: "MIP / MinIP / Avg kalın kesit (slab)",
    status: "var", priority: "P1", effort: "M",
    market: ["RadiAnt", "Weasis", "Horos", "OHIF"],
    ours: "VolumeView'da kalın kesit kaydırıcısı (mm) + Ort./MIP/MinIP; aksiyel ve yeniden kesit düzlemlerinde uygulanır. Oblik MPR'de de slab + mod vardır.",
    action: "—",
  },
  {
    id: "v-vr", category: "viewing", title: "3D hacim görüntüleme (VR), STL dışa aktarma",
    status: "yok", priority: "P2", effort: "L",
    market: ["RadiAnt", "Horos", "Weasis", "3D Slicer"],
    ours: "Yok.",
    action: "WebGL2 ray-casting VR + hazır transfer fonksiyonları.",
  },
  {
    id: "v-fusion", category: "viewing", title: "Füzyon (PET-CT, MR/MR) ve TIC eğrileri",
    status: "kismi", priority: "P3", effort: "L",
    market: ["RadiAnt", "Horos", "MedDream", "Weasis"],
    ours: "Füzyon: ikinci seri hasta koordinatlarına göre ana serinin üzerine bindirilir (yeniden örnekleme, renk haritası, opaklık, eşik); PET sıcak noktası BT'deki tümörle hizası doğrulandı. **Katı hizalama:** `src/lib/fusionRigid.ts` — kesit içi öteleme + dönme + izotropik ölçek, kabadan inceye NCC (indirgeme 4→2→1), `applyRigid` bilineer ters dönüşüm (dışarısı NaN → şeffaf); panelde X/Y/dönme/ölçek kaydırıcıları, «Otomatik hizala (NCC)» ve sıfırla; sonuç katmana ve görüntü notuna yansır. **TIC (yeni):** `src/lib/ticRoi.ts` + 📈 TIC paneli — hekimin çizdiği ROI (dikdörtgen/elips/poligon) aynı Frame of Reference'taki dinamik serilerin **konumla eşlenen** kesitlerinde yeniden uygulanır, zaman ekseni Series/Acquisition Time farkıdır (`SeriesData.seriesTime`), eğri wash-out ≥%15 / plato / progresif (zirve son fazda) olarak sınıflanır; faz tablosu, CSV ve özet satırı üretilir. Zaman etiketi yoksa eksen **faz sırası** olur ve sınıflama yapılmaz (dürüst sınır). **Elastik (deforme) kayıt (yeni):** `src/lib/fusionDeform.ts` — düğüm ızgaralı (7×7) yer değiştirme alanı, kabadan inceye blok eşleme (yerel NCC, indirgeme 4→2→1) + Gauss düzleştirmesi (elastik düzenlileştirme) ve toplam kayma sınırı (12 px); her tarama turu kademe skoruyla kabul edilir, **kazanç yoksa alan sıfırlanır** (bindirme asla kötüleşmez). Alan katı dönüşümden **sonra** uygulanır, `buildFusionLayer` önbellek anahtarına girer. Panelde «Elastik hizala» / «Sıfırla», NCC öncesi→sonrası ve ortalama/en çok kayma gösterilir; katı parametre değişince alan sıfırlanır (bayat alan uygulanmaz). Dokulu sentetik fantomda (96×96, ±3 px sinüzoidal gerçek alan) NCC 0,54→0,91 ve düğüm başına alan hatası 2,87→1,40 px. **Çok modaliteli hizalama (yeni):** `src/lib/fusionMi.ts` — normalize karşılıklı bilgi (NMI = 2·I/(H_A+H_B)), 32 binli ortak histogram, kabadan inceye öteleme araması; metrik modaliteye göre otomatik seçilir (`metricFor`: aynı modalite → NCC, farklı → MI). Monoton olmayan yoğunluk ilişkisinde (V biçimli eşleme) NCC 0,00 iken MI 0,80 ve 4/3 px kayma geri kazanıldı; eşik altı NMI'de sonuç uygulanmaz. **Kesitler arası (z) kayma (yeni):** `src/lib/fusionZ.ts` + `resampleOnto(..., zMm)` — hasta konumuna göre kesit eşleme, ortalama NCC ile kabadan inceye z araması ve parabolik incelme; 6 mm'lik gerçek kayma 6,0 mm (2,0 kesit) bulundu, füzyon örtüşmesi NCC 0,54→1,00. Kayma 0'a göre kazanç sağlamıyorsa uygulanmaz. 36 katı + 50 elastik + 23 MI + 22 z + 37 TIC testi. KALAN: 3B hacim kaydı (z kayması öteleme; eğim/eğrilik ve kesit aralığı değişimi yok), simetrik (inverse-consistent) kayıt, B-spline süreklilik garantisi, MI ile dönme/ölçek, MR/MR otomatik dizi hizalaması.",
    action: "3B hacim kaydı (eğim/eğrilik dahil), MI ile dönme/ölçek, simetrik deformasyon; dinamik serilerde otomatik faz sıralama ve arteriyel/venöz eşleme.",
  },
  {
    id: "v-perf", category: "viewing", title: "Büyük çalışmalarda performans (GPU, kademeli yükleme, Web Worker)",
    status: "kismi", priority: "P1", effort: "M",
    market: ["RadiAnt", "OHIF", "Weasis"],
    ours: "CPU canvas ile LUT; her kesit Float32 olarak bellekte (512×512 → ~1 MB/kesit). 1000+ kesitlik BT'de bellek ve akıcılık sorunu beklenir.",
    action: "Kalan: doku atlasının ve codec worker'ının gerçek GPU/tarayıcıda ölçülmesi (sandbox'ta WebGL/tarayıcı yok — sözleşme birim test düzeyinde); renkli PACS örnekleriyle (JPEG Extended 12-bit) doğrulama."
  },
  {
    id: "v-multimon", category: "viewing", title: "Tam ekran, çoklu monitör, dokunmatik jestler",
    status: "var", priority: "P3", effort: "S",
    market: ["RadiAnt", "MedDream"],
    ours: "Üç parça da çalışır. **Tam ekran:** her panelin kendi ⛶ düğmesi (Fullscreen API, o paneli tam ekrana alır; Esc çıkar) + çalışma alanı tam ekranı. **Dokunmatik jestler** (`src/lib/gestures.ts`, `tests/gestures.test.ts`): iki parmak kıstırma → zoom, iki parmak kaydırma → pan, tek parmak → kaydırma; tek karede ×2,5 sıçrama sınırı, zoom 0,15–12 aralığı, parmaklar üst üste geldiğinde bölme yapılmaz. Fare/kalem aracı değişmez. **İkinci ekran / çoklu monitör** (`src/lib/mirror.ts` + `/ayna`): ana penceredeki seri künyesi ve **yalnız görüntülenen kesit** BroadcastChannel ile ikinci pencereye canlı yayınlanır (WL/WW, kesit, zoom/pan/çevirme); pencereyi başka bir monitöre sürükleyin. Tüm seriyi kopyalamak yerine kesit kesit aktarım var (alıcıda son 12 kesit, kesit başına 16 MP sınırı), bozuk/eksik mesaj yok sayılır, alıcı salt izlemedir (kazara ölçüm/annotasyon eklenmez), oturum kapısı ana sayfayla aynı ve veri sunucuya gitmez. Gerçek iki pencere arası taşıma testte `BroadcastChannel` ile doğrulanır. Sınır: monitörler arası **otomatik** yerleşim (Window Management API izni) kullanılmaz — pencereyi kullanıcı taşır; eski tarayıcılarda yayın yoksa CPU görüntüleyici normal çalışır.",
    action: "Tarayıcı izni verilirse Window Management API ile ikinci pencereyi otomatik olarak diğer ekrana taşıma (isteğe bağlı iyileştirme).",
  },

  // ───────── MEASURE ─────────
  {
    id: "m-basic", category: "measure", title: "Uzunluk, açı, dikdörtgen ROI (ort/SS/min/max), ok notu",
    status: "var", priority: "P3", effort: "S",
    market: ["RadiAnt", "OHIF", "Weasis", "Horos"],
    ours: "Hepsi var; ROI istatistikleri AI isteğine ROI odağı olarak gönderiliyor. **Sürükleyerek düzenleme:** «Düzenle» aracıyla çizilmiş ölçümün tutamağı sürüklenince o nokta, gövdesi sürüklenince tüm şekil taşınır (uzunluk/açı/Cobb/ok/sapma, dikdörtgen/elips/elipsoid/çokgen); ROI istatistikleri bırakınca güncel geometriyle yeniden hesaplanır, bayat değer kalmaz ve taşıma görüntü sınırına kırpılır (`src/lib/annotationEdit.ts`, `tests/annotation-edit.test.ts`).",
    action: "Kalan: çok noktalı şekillerde ara tutamak ekleme/silme (şu an yalnız var olan noktalar taşınır) ve anotasyonu kesitler arasında taşıma.",
  },
  {
    id: "m-shapes", category: "measure", title: "Elips / çokgen ROI, Cobb açısı, deviation, hacim hesabı",
    status: "var", priority: "P1", effort: "M",
    market: ["RadiAnt", "Weasis", "OHIF"],
    ours: "**Var:** `src/lib/geometry.ts` — elips/çokgen ROI (`ellipseTest`, `pointInPolygon`), açı/deviation (`perpendicular`), uzunluk, çevre ve `regionStats` (ortalama/SS); anotasyon araçları çizim + kalıcılıkla birlikte.",
    action: "Elips ve çokgen araçları (alan, çevre, ort/min/max), elipsoid hacim.",
  },
  {
    id: "m-calib", category: "measure", title: "Manuel kalibrasyon ve SUV (PET)",
    status: "kismi", priority: "P2", effort: "S",
    market: ["RadiAnt", "Weasis"],
    ours: "Pixel Spacing'e göre mm; HU gösteriliyor. Kalibrasyon ve SUV yok.",
    action: "Kalibrasyon çizgisi ve SUVbw dönüşümü.",
  },
  {
    id: "m-persist", category: "measure", title: "Ölçüm/anotasyon kalıcılığı ve rapora otomatik aktarım",
    status: "var", priority: "P1", effort: "S",
    market: ["Weasis", "OHIF", "MedDream"],
    ours: "**Var:** Ölçüm/anotasyon ve anahtar kesitler `study_state` tablosuna (`annotations`, `key_images`) şifreli JSON olarak yazılır ve `/api/state` ile geri okunur; sayfa yenilenince kaybolmaz.",
    action: "Kalan: anotasyonların PR belgesinden geri yüklenmesi (şu an dışa aktarım var, içe aktarım yok) ve grafik katmanına serbest çizim (freehand) eklenmesi.",
  },
  {
    id: "m-key", category: "measure", title: "Anahtar kesit (key image) seçimi, rapora çoklu görsel",
    status: "var", priority: "P1", effort: "S",
    market: ["Weasis", "MedDream"],
    ours: "**Var:** Key image seçimi (manuel yıldız + `suggestKeyImages` bbox'lı bulguları otomatik önerir), rapora çoklu görsel aktarım ve DICOM Key Object Selection (KO) üretimi (`dicomSr.ts::buildKeyObjectSelection`).",
    action: "Kesit yıldızlama, rapora 2–4 görsel ızgarası, DICOM KO dışa aktarma.",
  },
  {
    id: "m-seg", category: "measure", title: "Segmentasyon maskesi ve hacim ölçümü",
    status: "kismi", priority: "P2", effort: "M",
    market: ["3D Slicer", "OHIF"],
    ours: "**Kısmen:** Kesit maskesi örtüsü (`OverlayData.masks`, opaklık kaydırıcısı) çiziliyor; CXR için Grad-CAM ısı örtüsü var. Eksik: etiketli segmentasyon maskesi üretimi ve kafes/küp hacim ölçümü (sıcaklık/sıcaklık haritası dışı).",
    action: "Fırça/eşik/SAM tabanlı maske, hacim (mL) hesabı.",
  },

  // ───────── AI ─────────
  {
    id: "a-model", category: "ai", title: "Gerçek klinik AI modeli çıkarımı (ONNX / MONAI / TorchXRayVision)",
    status: "var", priority: "P0", effort: "L",
    market: ["Aidoc", "Viz.ai", "Lunit", "Annalise", "Gleamer"],
    ours: "**Var:** Üç model motoru yerel ai-worker'da çalışır: BT toraks nodül (MONAI lung_nodule_ct_detection), BT beyin İCH (ianpan/ct-head-hemorrhage-detection) ve **CXR sınıflandırma** (Medical_X DenseNet121, Apache-2.0, 14 sınıf). Hasta verisi dış ağa çıkmaz; worker kapalıysa kural tabanlı motor devam eder.",
    action: "İlk gerçek modül: akciğer grafisi sınıflandırma (ONNX Runtime Web veya sunucu); sonra BT beyin kanama.",
  },
  {
    id: "a-loc", category: "ai", title: "Lezyon yerelleştirme: kutu + kesit aralığı + boyut/dansite",
    status: "kismi", priority: "P1", effort: "M",
    market: ["Aidoc", "Lunit", "Annalise", "Gleamer"],
    ours: "Arayüz ve veri modeli hazır (kesit no, aralık, z, dansite, boyut); fakat yalnızca simüle örneklerde dolu.",
    action: "Model çıktısını (bbox/maske) aynı Finding yapısına eşle.",
  },
  {
    id: "a-heat", category: "ai", title: "Isı haritası / segmentasyon örtüsü (Grad-CAM, U-Net)",
    status: "var", priority: "P1", effort: "M",
    market: ["Lunit", "Annalise", "Gleamer"],
    ours: "**Var:** Bu sürümde eklendi — Viewport'ta CXR Grad-CAM örtü katmanı (mavi→kırmızı renklendirme, alfa eşikli, opaklık kaydırıcısı); maske örtüsü mevcut motorlar için de çiziliyor.",
    action: "Kalan: 3B nodül modeli ve diğer modaliteler için gerçek Grad-CAM ısı haritası (örtü şu an CXR sınıflandırma modelinden geliyor).",
  },
  {
    id: "a-triage", category: "ai", title: "Triyaj skoru + çalışma listesinin yeniden önceliklendirilmesi",
    status: "kismi", priority: "P1", effort: "M",
    market: ["Aidoc", "Viz.ai", "Annalise"],
    ours: "Triyaj seviyesi/skoru hesaplanıyor; AI Triaj sekmesi çalışmaları skora göre sıralar. Eşikler kurum politikasından gelir; ayrıntı yama kaydındadır.",
    action: "Kalan: bağımsız bulgu kararının ve nedenlerinin saklanması; eşik değişikliğinin geçmişe dönük etkisinin raporlanması (bugünkü eşik geçmiş oranları yeniden etiketlemez). Triyaj hâlâ araştırma/demodur: klinik önceliklendirme değildir.",
  },
  {
    id: "a-notify", category: "ai", title: "Kritik bulgu bildirimi (mobil push, e-posta, SMS, çağrı)",
    status: "var", priority: "P1", effort: "M",
    market: ["Viz.ai", "Aidoc"],
    ours: "**Var:** `/api/notifications` — kritik bulgu/takip görevi bildirimi, onay (ack) zinciri (`ackBy`/`ackAt`), CEF + denetim kaydı ve kapanış döngüsü (`closeLoop`) ile birleşik.",
    action: "Bildirim servisi + alındı/okundu kaydı (denetim izine bağlı).",
  },
  {
    id: "a-prior", category: "ai", title: "Önceki tetkikle karşılaştırma / interval değişim",
    status: "kismi", priority: "P1", effort: "L",
    market: ["Aidoc", "Rad AI"],
    ours: "**Kısmen:** Aynı hastanın önceki tetkikleri ve raporları listelenir (`patientReports`, `priorStudies`) ve `openPrior` ile karşılaştırmalı açılır; eksik: otomatik interval-değişim özeti/ödeme grafiği (lesionTracking testi var ama UI bağlantısı sınırlı).",
    action: "Hasta bazlı çalışma geçmişi, kayıt ve değişim özeti.",
  },
  {
    id: "a-track", category: "ai", title: "Nodül/lezyon takibi (Lung-RADS, RECIST, boyut değişimi)",
    status: "var", priority: "P2", effort: "L",
    market: ["Lunit"],
    ours: "**Var:** `src/lib/lesionTracking.ts` — lezyon takibi (RECIST 1.1, Lung-RADS boyut eşikleri, boyut değişimi, follow-up öneri günü) ve `tests/lesion-tracking.test.ts`.",
    action: "Kılavuz önerisi bağlama duyarlı hâle getirildi (`src/lib/noduleFollowUp.ts`, `test:nodule-followup` 34 assert): «Kılavuz bağlamı» seçicisi ile **rastlantısal** nodüllerde Fleischner 2017 özeti (solid/kısmen solid/buzlu cam, solid bileşen ve risk sınıfına göre izlem aralığı + PET/BT/biyopsi adımları), **tarama** bağlamında Lung-RADS v2022 özeti kullanılır; tarama seçiliyken uygulama izlem ayı **uydurmaz**, kategoriyi panel hesabından okur. Risk sınıfı ve «birden çok nodül» hekimden alınır — uygulama risk hesaplamaz. Öneri kartı `nodule-guideline` test kimliğiyle framework, izlem etiketi, adımlar ve dürüst notu gösterir. KALAN: lezyon kimliğinin (kurumlar arası kalıcı ID) ve zaman serisi grafiğinin ötesinde otomatik hacim takibi yok; kılavuz önerisi özet niteliğindedir, immünsüpresyon/bilinen malignite ve yerel protokolde uygulanmaz.",
  },
  {
    id: "a-quant", category: "ai", title: "Nicel biyobelirteçler (hacim, kalsiyum skoru, kemik yoğunluğu)",
    status: "var", priority: "P2", effort: "M",
    market: ["Aidoc", "3D Slicer"],
    ours: "Agatston (damar bazlı HU ağırlıkları, S0–S4), oportünist kemik HU kategorisi, PA kardiyotorasik oran ve nodül hacmi; hekim ölçü değerlerini panelden girer.",
    action: "Ölçümlerin anotasyondan otomatik aktarımı ve zaman serisi grafiği.",
  },
  {
    id: "a-feedback", category: "ai", title: "Hekim geri bildirim döngüsü ve AI performans panosu",
    status: "var", priority: "P1", effort: "S",
    market: ["Aidoc", "Annalise"],
    ours: "Bulgu bazlı onay/red/düzenleme (gerekçeli) kaydediliyor; toplu model değerlendirme (`modelEvaluate.ts` — AUROC/Brier/ECE, eşik tablosu) ve Yönetim → **AI performans** panosunda **yeni (a-feedback):** `GET /api/ai/feedback` + `feedbackLoop.ts` ile **duyarlılık, özgüllük, kesinlik** ve %95 Wilson güven aralıkları; motor ve kategori düzeyinde ayrı satırlar; **yanlış pozitif listesi** (etiket, kesit, skor, hekim gerekçesi) ve **AI'nın kaçırdıkları** listesi (hekimin elle eklediği bulgular); **eşik önerisi** (F1 ızgarası, eşitlikte düşük eşik) + sıkışmışlık uyarıları. Duyarlılık/özgüllük **motor düzeyinde** hesaplanır — elle eklenen bulgu ve temiz çalışma kategoriye bağlanamaz (uydurulmaz). Özgüllük 'onaylı raporda bulgu yok' proxy'siyle hesaplanır ve kaynağı panoda yazılır; **altın standart (patoloji/takip) verisi yoktur**, bu tablo klinik doğrulama çalışmasının yerine geçmez.",
    action: "Kalan: altın standart (patoloji/takip) etiketleriyle gerçek dış doğrulama, model sahibine kapalı döngü raporlama ve yeniden eğitim sonrası otomatik regresyon eşiği (kurumsal süreç).",
  },
  {
    id: "a-card", category: "ai", title: "Model kartı: sürüm, endikasyon, duyarlılık/özgüllük, doğrulama verisi",
    status: "var", priority: "P0", effort: "S",
    market: ["Aidoc", "Viz.ai", "Lunit", "Annalise", "Gleamer"],
    ours: "**Var:** `src/lib/modelCards.ts` (DEEP_MODEL_CARD / DEEP_BRAIN_MODEL_CARD / DEEP_CXR_MODEL_CARD / CV / DEMO / NO_MODEL) — isim, sürüm, amaç, yöntem, sınırlılıklar, doğrulama; rapora model adı+sürüm ve (panelde) kart ile aktarılır.",
    action: "Kalan: duyarlılık/özgüllük ve doğrulama verisinin kurum verisiyle doldurulması (kartlarda şu an 'bilinmiyor' yazıyor).",
  },
  {
    id: "a-vlm", category: "ai", title: "Çok kipli model: görüntü + klinik not (VLM/LLM)",
    status: "kismi", priority: "P2", effort: "M",
    market: ["Annalise", "Rad AI"],
    ours: "Klinik not alanı var; yalnızca hasta özeti metnine ekleniyor, çıkarıma girmiyor.",
    action: "Klinik soruyu modele bağlama; sorumlu kullanım için hekim onayı zorunlu kalmalı.",
  },
  {
    id: "a-uncert", category: "ai", title: "Belirsizlik göstergesi ve kalibre güven skoru",
    status: "kismi", priority: "P1", effort: "S",
    market: ["Lunit", "Annalise"],
    ours: "Yüzde güven gösteriliyor; kalibre edilmemiş ve belirsizlik/'emin değilim' durumu yok.",
    action: "Kalibrasyon eğrisi, eşik ayarı, düşük güvende 'hekim incelesin' etiketi.",
  },

  // ───────── REPORT ─────────
  {
    id: "r-struct", category: "report", title: "Yapısal rapor, A4 çıktı, filigran, anahtar kesit görseli",
    status: "var", priority: "P3", effort: "S",
    market: ["PowerScribe", "Rad AI"],
    ours: "Teknik / Bulgular / Sonuç / Öneri; onaysız taslak filigranı; kanıtsal kesitlerden en fazla 4 anahtar kesit. **Ölçümler sütunlu tablo olarak basılır** (Kesit / Ölçüm / Değer / Ayrıntı) ve tablo başlığında özet satırı («9 ölçüm · 4 kesit · Uzunluk 5 · ROI 4») yer alır; ayrıştırılamayan serbest satır kaybolmaz, «Ayrıntı» sütununda görünür (`src/lib/measureTable.ts`, `tests/measure-table.test.ts`).",
    action: "Kalan: filigran metninin ve anahtar kesit düzeninin (kaç görsel, yerleşim) kuruma özelleştirilmesi — ölçüm tablosu artık sütunlu.",
  },
  {
    id: "r-review", category: "report", title: "Bulgu bazlı hekim doğrulaması (zorunlu gözden geçirme)",
    status: "var", priority: "P1", effort: "S",
    market: ["Aidoc", "Gleamer"],
    ours: "AI bulguları 'Onay Bekliyor' gelir; bekleyen bulgu varken rapor onaylanamaz. **Yeni — gerekçe zorunlu:** reddedilen/düzenlenen her bulgu için hekim gerekçe yazar (`src/lib/findingReview.ts`: normalleştirme, 200 karakter sınırı, eksik gerekçe listesi); gerekçe eksikse onay hem arayüzde hem `/api/reports` tarafında reddedilir. Gerekçeler raporda «Hekim gözden geçirme gerekçeleri» olarak basılır, `findings_reason` sütununda ve sürüm anlık görüntüsünde saklanır (`tests/finding-review.test.ts`, 21 assert). KALAN: gerekçeler serbest metindir — sınıflandırma/NLP ve gerekçe bazlı AI performans raporu yok.",
    action: "Kalan: gerekçe metinlerinin sınıflandırılması (NLP) ve gerekçeden model iyileştirme/yeniden eğitim döngüsüne geri besleme (şu an pano yalnız listeler).",
  },
  {
    id: "r-template", category: "report", title: "Şablon kütüphanesi (modalite/bölge/endikasyon), makro ve seçim listeleri",
    status: "var", priority: "P1", effort: "M",
    market: ["PowerScribe", "Rad AI", "RadPal"],
    ours: "42 hazır şablon (CT 11 / MR 17 / US 6 / MG 3 / NM-PET-CT-CR-DX); her şablonda endikasyon + protokol; /api/templates GET/POST/PATCH/DELETE; rapor ekranında modaliteye göre aranabilir seçici.",
    action: "RSNA RadReport/Radslex ile eşleştirme; kullanıcı başına şablon favorileri.",
  },
  {
    id: "r-structured-score", category: "report", title: "Yapılandırılmış skorlama (Lung-RADS, TI-RADS, BI-RADS, PI-RADS)",
    status: "var", priority: "P1", effort: "M",
    market: ["RadPal", "PowerScribe", "Aidoc"],
    ours: "Skor motoru + rapor paneli: Lung-RADS 1.1, ACR TI-RADS, BI-RADS 0–6, PI-RADS v2.1, ACR meme yoğunluğu; skor rapora 'öneri' satırı olarak eklenir ve takip/biyopsi görevine dönüşür.",
    action: "Bulgu metninden özellik çıkarımı (NLP); hekim onaylı skor revizyon geçmişi.",
  },
  {
    id: "r-dose", category: "report", title: "Radyasyon dozu kaydı (RDSR): CTDIvol / DLP, etkin doz ve DRL karşılaştırması",
    status: "kismi", priority: "P3", effort: "S",
    // Dış kaynak: ürün iddiası değil, DICOM standardı (X-Ray Radiation Dose SR, SOP …88.67).
    market: ["Kurumsal standart"],
    ours: "RDSR (X-Ray Radiation Dose SR) dosyası iş istasyonunda ☢ **Doz** düğmesiyle açılır ve **tarayıcıda** çözülür: ışınlama olayları (113701), CTDIvol (113733), DLP (113738) ve toplam değerler DCM kodlarıyla çıkarılır; eksik/atlanan öğeler uyarı listesine yazılır. Etkin doz DLP × ICRP 103 bölge katsayısıyla **yaklaşık** hesaplanır ve bunu açıkça yazar. DRL değerleri **örnektir**, panelde düzenlenip tarayıcıda saklanır; karşılaştırma uygunluk iddiası taşımaz (`src/lib/dose.ts`, `src/components/DosePanel.tsx`, `tests/dose.test.ts`). **Yeni — PACS’tan otomatik RDSR:** panel «PACS’tan bul (RDSR)» düğmesiyle açık çalışmanın doz SR nesnelerini kendisi bulur — `GET /api/pacs/dose-sr?studyUid=…` QIDO-RS’e `SOPClassUID=…88.67` filtresiyle sorar, PACS filtreyi yok saysa da sonuç **yerelde** `pickDoseSrInstances` ile süzülür (görüntü/SEG nesneleri indirilmez, SOP Class’ı dönmeyen nesneler «belirsiz» diye denenir, sınır aşılırsa `truncated` yazılır — sessiz kırpma yok), her aday WADO-RS ile `/api/pacs/instance` üzerinden alınır ve **tarayıcıda** çözülür (dosya yoluyla aynı ayrıştırıcı). Aynı SOP Instance ikinci kez eklenmez (dosya + PACS çakışması). Erişim `authorize()` + PACS yapılandırma kapısı, denetim `pacs.dose_sr` (yalnız sayaçlar), yanıt hasta kimliği taşımaz. Testler: `test:dose` (seçim/kırpma/belirsiz), `test:pacs` (mock PACS filtreyi yok saydığında bile yalnız RDSR seçilir), `test:dose-pacs` (gerçek PostgreSQL + sahte PACS: 401/503, yalnız RDSR, hasta kimliği yok, indirilen nesne doz raporuna çözülür, `pacs.dose_sr` denetimi). **Yeni — kurumsal DRL sunucuda:** DRL değerleri artık tarayıcıya bağlı değil; `GET/PUT /api/dose/drl` ile **kurumun** seti `app_settings` (`dose.drl` ya da kurum kapsamlı `dose.drl.<org>`) altında tutulur (okuyan her oturum, yazan yalnız radyolog/yönetici; teknisyen 403). Gövde `parseDrlPayload` ile doğrulanır (bilinmeyen bölge/çift kayıt/aralık dışı reddedilir — sessiz yutma yok), kaydetme `dose.drl_save` denetimine **yalnız eski/yeni sayı değişiklikleriyle** yazılır. Panelin öncelik sırası `resolveDrl` ile net: **kurum > kişisel (bu tarayıcı) > örnek**; kurum değeri varsa kişisel değer onu ezmez, kaynak rozet olarak gösterilir (`Kurum DRL` / `Yerel` / `Örnek` / `kaydedilmemiş değişiklik`). Kurum kapsamı etkin üyeliğin `org` alanından gelir; kurum seti yoksa genel kayda düşer, yazma kendi kurumuna yazar. Testler: `test:dose-drl` (anahtar kapsamı, doğrulama, öncelik, denetim farkı) + `test:dose-drl-integration` (401, teknisyen 403, 400, kaydet/oku, denetim, kurum ayrımı). **Yeni — kümülatif hasta dozu:** çalışma başına doz **özeti** sunucuda `dose_records` tablosunda tutulur (`(org, study_uid)` benzersiz → yeniden çekilen RDSR satırı günceller, mükerrer toplam olmaz) ve hasta düzeyinde toplanır (`POST/GET /api/dose/records`). Hasta gruplaması çalışma kaydındaki `patient_id` ile yapılır; çalışma uygulamada yoksa bağ kurulmaz ve panel «toplam yalnız bu çalışma» diye yazar. Toplam `cumulativeSummary` ile hesaplanır: aynı çalışmanın **en yeni** kaydı geçerli, geçersiz değerler toplama girmez (`ignored`), `DLP=0` kaydı reddedilir. Seviye **kurum politikası** eşiklerine göre (`dose.cumThresh`, varsayılan bilgi 1000 / uyarı 3000 mGy·cm, ters eşik düzeltilir) «normal / bilgi / uyarı» olur ve panel bunu «klinik sınır değildir» diye etiketler. Gizlilik: yanıt yalnız çalışma UID'leri + sayılar (hasta adı/numarası yok), denetim `dose.record_save` hasta kimliği taşımaz; yazma radyolog/yönetici/**teknisyen** (çekim sonrası doz kaydı), `arator` salt okunur. Testler: `test:dose-cumulative` (doğrulama, eşik, tekrar kayıt, bozuk değer) + `test:dose-cumulative-integration` (401, arator 403, 400, iki çalışma toplamı, upsert, kurum ayrımı, gizlilik). **Yeni — kümülatif doz rapora yazılıyor (`src/lib/doseReportNote.ts`):** rapor düzenleme araç çubuğundaki «☢ Kümülatif doz notu» cümleyi **Öneri** alanına ekler (`Kümülatif doz: kayıtlı N çalışmada toplam DLP X mGy·cm … Eşikler kurum politikasıdır, klinik sınır değildir.`); seviye `uyari` ise «doz kaydı ve endikasyon gözden geçirilmelidir» eylemi de yazılır. Ekleme **idempotenttir**: ikinci basışta cümle çoğalmaz, toplam değiştiyse **eskisi yenisiyle değiştirilir** (raporda iki farklı DLP yazmaz); kalıp satır başı arar, kullanıcı metninin ortasındaki benzer ifadeye dokunmaz. Kayıtlı doz yoksa cümle eklenmez, hekime doz panelinden kaydetmesi söylenir. Araç çubuğu hastanın kayıtlı dozunu ve eşik durumunu gösterir. Test: `test:dose-report-note` (seviye metinleri, eşik/güvenlik cümlesi, idempotent ekleme, orta satır, çıkarma, uç durumlar). **Yeni — kurum doz kalitesi panosu (`src/lib/doseQuality.ts`, `GET /api/dose/quality?days=`):** kayıtlı çalışmalar gövde bölümü metninden DRL bölgesine eşlenir (Türkçe/İngilizce metin, `BT`=CT; **yalnız CT** — MR/US sayılmaz) ve kurum DRL'siyle karşılaştırılır: toplam çalışma, DRL üstü sayısı, **aşım oranı**, bölge başına medyan/en yüksek DLP ve DRL değeri. Aşım **kesin üstünlüktür** (DLP = DRL aşım sayılmaz). Eşlenemeyen (`noRegion`), bölgesinde DRL olmayan (`noDrl`) ve geçersiz (`invalid`) kayıtlar orana **girmez** ama sayılır — «0 aşım» sessizce yanlış güven vermez. Aynı çalışma iki kayıtta varsa en yenisi geçerlidir; pencere 7–730 gün (geçersiz `days` 400). Kurum kapsamı `dose_records.org` **ve** `studies.org` eşitliğiyle; yanıt yalnız sayaç döner (hasta kimliği, çalışma UID'si, cihaz adı yok). Panelde «Kurum doz kalitesi» kartı: 30/90/365 gün seçimi, çalışma / DRL üstü / oran, bölge tablosu, DRL kaydedilince otomatik tazeleme. Testler: `test:dose-quality` (gün doğrulama, bölge eşleme, kesin aşım, oran/medyan, eşlenemeyenler, pencere, boş giriş) + `test:dose-quality-integration` (gerçek PostgreSQL: 401, 400, bölge eşleme, oran/medyan, kurum ayrımı, pencere, gizlilik). **Yeni — cihaz/protokol kırılımı:** `studies` tablosuna DICOM `StationName` (0008,1010) ve `ProtocolName` (0018,1030) taşınır (DICOMweb alımı ve `POST /api/studies` bu alanları yazar; kolonlar çalışma anında `ADD COLUMN IF NOT EXISTS` ile eklenir, üretimde DDL yetkisi yoksa kırılım boş kalır ama kayıt bozulmaz). Doz kaydı yazılırken cihaz/protokol çalışmadan **kopyalanır** (`dose_records.station_name/protocol_name`) — çalışma sonradan silinse/taşınsa da kayıtlı dozla tutarlı kalır. Kalite yanıtı `byStation` (cihaz+protokol başına çalışma, DRL üstü, oran, medyan DLP, `named`) + `byStationTotal` + `stationUnknown` döner; cihaz adı yoksa satır «—» altında toplanır, bölgeye eşlenemeyen çalışma kırılıma da girmez (uydurma atama yok). Panelde katlanabilir «Cihaz / protokol kırılımı» tablosu (aşım varsa açık). Cihaz adı hasta kimliği değildir; yanıt yine hasta/çalışma kimliği taşımaz. Testler `test:dose-quality` ve `test:dose-quality-integration` içinde genişletildi (aynı cihaz+protokol tek satır, adsız «—», MR kırılıma girmez, liste 10 satırla kırpılır, rota ile yazılan kayıt cihazı kopyalar). **Yeni — bölge eşlemesi tahminden çıktı (`src/lib/regionMap.ts`):** gövde bölümü + seri açıklaması + protokol metni tek yerde normalize edilir (Türkçe diakritik/büyük harf/noktalama farkı eşleşmeyi bozmaz) ve DRL bölgesine çevrilir. Sıra: **kurum eşlemeleri > sözlük > yok**; kurum eşlemesi `GET/PUT /api/dose/region-map` ile `dose.regionMap[.<org>]` altında tutulur (okuyan herkes, yazan yalnız radyolog/yönetici; `dose.region_map_save` denetimi **yalnız eklenen/çıkarılan metin** farkıyla). Eşleşme **kelime sınırıyla** aranır («el» eşlemesi «pelvis» içinde yakalanmaz), liste sırası anlamlıdır (özel kural üste), en çok 50 eşleme; bilinmeyen bölge/çift metin/çok kısa-uzun metin 400. Kalite yanıtı `regionSource {kurum, sozluk, yok}` ve `unmatched[{label, studies}]` (yazım farkları tek satırda gruplanır) döner; panel bu listeyi gösterip **tek tıkla eşleme ekleme/silme** yapar, oran anında tazelenir. Yalnız CT/BT eşlenir (MR/US DRL dışı). Testler: `test:region-map` (44 madde: normalization, sözlük sırası, kurum önceliği, kelime sınırı, gövde doğrulama, eşlenemeyen sayımı) + `test:dose-quality-integration` (eşlenemeyen CT çalışması eşleme öncesi orana girmez → PUT 200 → sonra orana girer, teknisyen 403, 401, 400, denetim, kurum kapsamı). **Yeni — DRL sürüm geçmişi (`dose_drl_history`, `GET /api/dose/drl/history`):** her kurum DRL kaydı bir sürüm satırı yazar (bölge değerleri + alan bazlı değişiklik özeti: eklenen/değişen/kaldırılan + kaydeden + zaman; hasta verisi yok). Kalite oranı hangi eşikle hesaplandıysa o değerle okunabilsin diye `?at=<ISO>` **o tarihte geçerli** sürümü döndürür (`drlVersionAt`: en yeni ≤ tarih; ilk kayıttan önce `null` — uydurma sürüm yok). Geçmiş yalnız radyolog/yönetici (`limit` 1–50, geçersiz tarih/limit 400); kurum kapsamlı (kendi kurumu + `genel`), bozuk satırlar `skipped` olarak sayılır. Panelde «DRL sürüm geçmişi» bloğu: tarih sorgusu, değişiklik çipleri (`chest.dlp: 1200 → 1000`), sürümü **taslağa yükleme** (kaydetmeden kurum değeri değişmez — onay akışı ayrı iş). Geçmiş yazılamazsa DRL kaydı **engellenmez** (kalite referansı yazılamaz olmasın). Testler: `test:dose-drl-history` (değişiklik tür/sayımı, sürüm seçimi, tam kayıt anı, ilk kayıttan önce null, bozuk satır/tarih reddi) + `test:dose-drl-history-integration` (401, teknisyen 403, 400, iki kayıt → iki sürüm en yeniden eskiye, değişiklik özeti, `?at=` eski sürüm, kurum ayrımı, gizlilik). **Yeni — iki kişilik DRL gözden geçirmesi:** her sürüm `bekliyor`/`onaylandi`/`reddedildi` durumu taşır; `POST /api/dose/drl/history/:id/approve` (yalnız radyolog/yönetici) sürümü onaylar ve `dose.drl_approve` denetimine kimlikleri yazar. **Kaydeden kendi sürümünü onaylayamaz** (409), onaylanmış/reddedilmiş sürüm yeniden onaylanmaz, kurum dışı sürüm **404** (varlık sızdırmaz). Geçmiş yanıtı satır başına `canApprove` (sunucu hesaplar) ve `review {pending, approved, rejected, latestPending}` döner; kalite yanıtı da `drlReview` taşır ve panelde «son DRL sürümü onay bekliyor — oran bu sürümle hesaplanıyor» amber uyarısı çıkar. **Yeni — onay artık seçilebilir teknik kapı + ret gerekçesi:** kurum politikası `GET/PUT /api/dose/drl/approval-mode` ile `izin` (varsayılan) ya da `zorunlu` olur (`dose.drlApproval[.<org>]`, yazan yalnız radyolog/yönetici, `dose.drl_approval_mode` denetimi). `zorunlu` modda `PUT /api/dose/drl` canlı DRL'i **değiştirmez**: kayıt onaya gider (`applied:false`, `pendingId`), kalite oranı önceki onaylı eşiklerle hesaplanır ve panel «onay için ikinci kişi şart» uyarısı verir; onay canlıya yazar, canlıya yazılamazsa onay `bekliyor`a **geri alınır** (503 — yarım durum bırakmaz). Sürüm `POST /api/dose/drl/history/:id/reject {reason}` ile **gerekçeyle** reddedilir: gerekçe 3–300 karakter (boş/kısa 400), kaydeden kendi sürümünü reddedemez, onaylı/reddedilmiş sürüm yeniden reddedilmez (409), canlı DRL değişmez, denetim `dose.drl_reject`. Eski sürümü onaylamak daha yeni onaylı sürüm varsa **409** (canlıyı sessizce geriye alma yok). **Yeni — onay kuyruğu (`GET /api/dose/drl/queue`):** bekleyen sürümler **yaşıyla** görünür (`src/lib/doseDrlQueue.ts`): `pending`, `mine` (bu kullanıcının onaylayabilecekleri), `others` (ikinci kişi bekleyenler), `stale` (3 günü aşan), `oldestDays/oldestAt` ve en eskiden yeniye liste (20 satır; sayaçlar tam). Kuyruk yalnız radyolog/yöneticiye açıktır (401/403), hasta/çalışma kimliği taşımaz, gelecek tarihli satır negatif yaşa düşmez ve tarihi okunamayan satır kaybolmaz (0 yaşla görünür). Panelde «Onay kuyruğu» kartı ve bildirim zilinde ayrı sekme; rozet **onaylayabileceğiniz** sürümleri sayar, kuyruktan doğrudan «Onayla» aynı uçtan geçer. Dürüst sınır: kuyruk bir *dikkat* yüzeyidir — kendiliğinden dış bildirim göndermez, kimseyi atamaz; son 50 sürüm taranır. **Yeni — kuyruk için dış bildirim (`src/lib/doseDrlNotify.ts`, `POST /api/dose/drl/queue/notify`):** radyolog/yönetici kuyruğu kurumun mevcut bildirim kanallarına (webhook/e-posta/SMS/pager — Yönetim → kanallar) iletir; olay türü `drl_approval`, kimliksiz metin («DRL onayı bekliyor: N sürüm · en eskisi X gündür onaylanmadı · onay ikinci bir radyologda; canlı DRL değişmedi»), hasta/çalışma kimliği yok, çalışma UID'si olmadığı için SMS'e «UID» eklenmez. Önem: 3 günü aşan bekleyen varken `yuksek` (SMS/pager yalnız kritik dinler — alarm yorgunluğu yok), aksi halde `orta`. Tekrar koruması: aynı sürüm kümesi 24 saat içinde, her durumda 60 dakikadan sık gönderilmez; kanal yapılandırılmamışsa «gönderildi» denmez ve durum kaydı yazılmaz (kanal sonradan kurulunca gidebilsin); kısmi başarı (`ok/channels`) denetime `dose.drl_queue_notify` olarak yazılır. **Yeni — zamanlanmış tarama:** aynı iletim kapanış döngüsü taramasına bağlandı (`sweepDrlQueueNotify`, `POST /api/notifications/sweep`). Tarama, `dose_drl_history` içinde **bekleyen sürümü olan** kurumları bulur (en çok 50 kurum), her biri için aynı tekrar korumasıyla bildirimi dener; yanıt `drlQueue {orgs, sent, ok, failed}`, denetim `notify.sweep` bu sayaçları taşır. `dryRun` dış çağrıyı da kapatır; bir kurumun kanal hatası taramayı **düşürmez** (`failed` sayılır). **Yeni — onayın geri alınması (`POST /api/dose/drl/history/:id/revoke`):** onaylanmış bir sürümün onayı gerekçeyle (3–300 karakter) geri alınır; durum `geri_alindi` olur ve kim/ne zaman/neden izi geçmişte saklanır (`revoke_reason`, `revoked_by(_name)`, `revoked_at`), denetim `dose.drl_revoke`. **Canlı DRL geri yazılır**: bu sürümden eski en yeni **onaylı** sürümün eşikleri canlıya döner; önceki onaylı sürüm yoksa kurum DRL anahtarı **silinir** (`liveCleared: true`, genel/kişisel/örnek sırasına düşülür) — eski değeri bırakıp «onaylı sürüm yok» demek yalan olurdu. Daha yeni onaylı sürüm varsa 409 (canlı DRL ondan geliyor), yalnız `onaylandi` sürüm geri alınabilir, kurum dışı 404, yazma başarısızsa geri alma **iptal** (503). Geri alınmış sürüm yeniden onaylanabilir (düzeltme yolu), ama reddedilemez. Dürüst sınırlar: geri alma **iki kişi kuralına tabi değildir** (anlaşılan bir onay hatasını düzeltir, yeni onay değildir) — bu yüzden gerekçe zorunlu ve iz kalıcıdır; canlı DRL'i geri almak kalite oranını **anında** değiştirir (pano yeni eşikle hesaplar); önceki sürümün `entries`'i okunamıyorsa boş küme yazılır (uydurma değer yok). Tarama/kuyruk açısından geri alınan sürüm **onay beklemez** (kuyruğa girmez). Dürüst sınırlar: gönderim yine **elle** de tetiklenebilir; tarama yalnız çağrıldığında çalışır (cron yapılandırılmazsa ya da panel açık değilse bildirim gitmez), sürümü onaylamaz ve kime gideceğini kanal yapılandırması belirler — uygulama «şu kişi onaylasın» demez. Dürüst sınırlar: varsayılan `izin` — onay **teknik kapı değildir**; `zorunlu` modda **tek kişilik kurulumda hiçbir DRL canlıya yazılamaz** (bilinçli: sessiz kendini onaylama yok, yönetici ikinci kişiyi atamalı); ret kaydı **geri almaz** (izin modunda yazılmış değer yerinde kalır), politika değişikliği bekleyen sürümleri otomatik onaylamaz — **onayı geri alma** ayrı ve izli bir iştir (aşağıda). **Yeni — kümülatif doz notunun otomatik eklenmesi (kurum politikası):** `GET/PUT /api/dose/cum-note-auto` ile `dose.cumNoteAuto[.<org>]` ayarı tutulur (varsayılan **kapalı**; yazan yalnız radyolog/yönetici, değişiklik `dose.cum_note_auto` denetimine mod + kapsam olarak yazılır, hasta verisi yok). Politika açıkken rapor penceresi açıldığında `decideCumNoteAuto` kararı verir: yalnız **taslak** raporda, kayıtlı doz varsa (studyCount>0) ve raporda doz cümlesi **yoksa** cümle `mergeDoseNote` ile bir kez eklenir; raporda cümle varsa otomatik **güncellenmez** (toplam değişince güncelleme hekimin düğmesindedir), onaylı rapora dokunulmaz. Eklenen/atlanan durum arayüzde açıkça yazılır (sessiz ekleme yok) ve rapor başına bir kez çalışır. Ayar anahtarı kurum kapsamlıdır (`dose.cumNoteAuto.<org>`), kurum yoksa genel kayda düşer. Test: `test:dose-note-auto` (28 assert: anahtar kapsamı, ayrıştırma, karar matrisi, satır başı eşleşmesi, mesajlar). Testler: `test:dose-drl-history` (45 madde: politika modları, gerekçe sınırları, `canRejectDrl`, ret alanları) + `test:dose-drl-history-integration` (zorunlu modda kayıt canlıyı değiştirmez → onay sonrası değişir, gerekçesiz ret 400, kendi sürümünü ret 409, eski sürüm onayı 409, 401/403/404). **Yeni — DRL sürüm geçmişinin dosya olarak dışa aktarımı:** `GET /api/dose/drl/history/export?format=csv|json&limit=1–50[&at=ISO][&notes=1]` (yalnız radyolog/yönetici) sürüm geçmişini indirilebilir dosyaya çevirir — satır başına sürüm no, zaman, kapsam, durum, kaydeden/onaylayan/reddeden/geri alan ve `chest.dlp 1000→900` biçiminde değişiklik metni; JSON ayrıca **o günkü eşikleri** taşır. Dosyada **hasta verisi yoktur**; serbest metin gerekçeler **varsayılan olarak dışa aktarılmaz**, `notes=1` ile ≤200 karakter kırpılarak eklenir. CSV hücreleri tırnak/CRLF kaçışı + formül enjeksiyonu savunmasından geçer, en çok 50 satır (`X-Export-Truncated`), dışa aktarım denetime `dose.drl_export` olarak yalnız format/satır/notes bayrağıyla yazılır; panelde «⬇ CSV / ⬇ JSON» bağlantıları vardır (`src/lib/doseExport.ts`, `tests/dose-export.test.ts`, 49 assert). **Yeni — onay geri almanın iki kişi kuralına bağlanması:** kurum politikası `GET/PUT /api/dose/drl/revoke-policy` ile `dose.drlRevoke[.<org>]` ayarında tutulur (okuma oturumlu herkese, yazma yalnız radyolog/yönetici, değişiklik `dose.drl_revoke_mode` denetimine). Varsayılan `izin`: gerekçeli geri alma serbest (onay hatasını düzeltmek yeni onay değildir); `ayri_kisi`: **onayı veren kişi kendi onayını geri alamaz**, ikinci bir radyolog/yönetici gerekir — uç 409 + gerekçe, geçmiş satırında `canRevoke:false`/`revokeError`, panelde seçici ve «onayı veren geri alamaz» notu (sessiz kilit yok). Ayar okunamazsa geri alma **kısıtlayıcı** yönde uygulanır ve yanıt bunu söyler; onayı verenin kimliği bilinmeyen eski satırlar engellenmez (yanlış kilit açmamak için). Testler: `test:dose-drl-revoke-policy` (34 assert) + entegrasyon bölümü (401/403/400, onaylayan 409, ikinci kişi serbest, mod geri alınınca engelin kalkması, denetim). **Yeni — kuyruk bildiriminin kişi bazlı atanması:** `GET/PUT /api/dose/drl/queue/assignee` ile `dose.drlQueueAssignee[.<org>]` ayarı tutulur (okuma oturumlu herkese, yazma yalnız radyolog/yönetici, değişiklik `dose.drl_queue_assignee` denetimine — e-posta adresi yazılmaz). Atama yalnız **etkin radyolog/yöneticiye** yapılabilir (onay yetkisi olmayan kişiye hatırlatma boşa gider → 400/404); aday listesi e-posta adresi döndürmez, yalnız `hasEmail` bayrağı. Atanan kişinin kayıtlı e-postası **ve** kurumun e-posta ağ geçidi varsa bildirim o kişiye tek kanaldan gider (`assigneeMode` = «kisi»); yoksa kurum kanallarına düşer ve sonuç metni bunu açıkça söyler (`emailMissing`, «kişiye doğrudan ulaşılamadı»). Kuyruk yanıtı `assignee` taşır; panel kartında «Atanan kişi» seçicisi vardır. **Atama yetki devri değildir:** onay yine iki kişi kuralına tabidir. Testler: `test:dose-drl-assignee` (43 assert) + entegrasyon bölümü (401/403/400/404, rol kapısı, e-posta yoksa kanal yedeklemesi, denetim, adres sızmaması).",
    action: "Kalan: hasta kimlik eşleştirmesi (farklı hasta numaralarıyla girilen çalışmalar ayrı toplanıyor) ve dozimetri cihazı/registri entegrasyonu. Ayrıca `ayri_kisi` geri alma modu kişi bazlı istisna tanımaz (tek kişilik kurulumda geri alma kilitlenir) ve kuyruk ataması SMS/pager kanallarını kişiye yönlendirmez. (RDSR’yi PACS’tan otomatik bulma, kurum DRL’si, kümülatif hasta dozu, rapora yazılması, kurum doz kalitesi panosu, cihaz/protokol kırılımı, kurum bölge eşlemesi, DRL sürüm geçmişi, iki kişilik onay izi, onay zorunlu modu, gerekçeli ret, onay kuyruğu, kuyruk için dış bildirim, zamanlanmış tarama, onayın geri alınması, DRL sürüm geçmişinin dışa aktarımı, geri almanın kurum politikasına (iki kişi kuralı) bağlanması ve kuyruk bildiriminin kişi bazlı atanması bu sürümde tamamlandı.)",
  },
  {
    id: "r-dictate", category: "report", title: "Sesle dikte (Türkçe) ve sesli komutlar",
    status: "kismi", priority: "P1", effort: "M",
    market: ["PowerScribe", "Rad AI", "RadPal"],
    ours: "Rapor alanlarında mikrofon (Web Speech API, tr-TR). src/lib/dictate.ts: sayı sözcükleri (yirmi beş → 25), noktalama komutları (virgül, iki nokta, yeni satır/paragraf, temizle), ölçü birimleri (milimetre → mm) ve tıbbi sözlük düzeltmeleri (akciger → akciğer); aynı katman /api/reports/normalize ile sunucuda da çalışır. Tanınmayan terimler ve yoğun ters çevrimler dışında tam değildir; cihaz/tarayıcı motoru harici bağımlılıktır.",
    action: "Sunucu tarafı tam konuşma tanıma motoru (vb. faster-whisper) ve kurum sözlüğü; Türkçe tıbbi modül.",
  },
  {
    id: "r-genai", category: "report", title: "Üretken yapay zeka ile izlenim/rapor taslağı ve hekim üslubuna uyum",
    status: "kismi", priority: "P1", effort: "M",
    market: ["Rad AI", "RadPal", "Annalise"],
    ours: "Kural tabanlı metin üretimi; LLM yok, hekim üslubu öğrenilmiyor.",
    action: "LLM ile bulgu→izlenim; çıktının yalnızca doğrulanmış bulgulara dayanmasını zorunlu kıl.",
  },
  {
    id: "r-version", category: "report", title: "Rapor sürümleme, değişiklik geçmişi, addendum",
    status: "kismi", priority: "P0", effort: "M",
    market: ["PowerScribe", "Rad AI"],
    ours: "**Kısmen (önce):** Addendum eklenir, sürümler saklanırdı. **Şimdi:** sürüm geçmişi panelinde iki sürüm arasında satır bazlı metin farkı (LCS; Teknik/Bulgular/İzlenim/Öneri), anlık görüntüsü olan sürümü «Bu sürüme dön» ile YENİ sürüm olarak geri yükleme (onaylı rapora 409 ile engellenir; raporu taslağa çeker) ve addendumların imza kayıtlarıyla ilişkilendirilmesi (ek metninin karması `report.esignature` kaydına addendumId ile yazılır).",
    action: "NES entegrasyonunda imzalı eklerin nitelikli dayanağı; snapshot kapsamı klinik dışı metinlerle sınırlı (ölçüm/SR hash'i yok).",
  },
  {
    id: "r-esign", category: "report", title: "Kimlik doğrulamalı e-imza (NES / mobil imza / e-Devlet)",
    status: "kismi", priority: "P0", effort: "L",
    market: ["PowerScribe"],
    ours: "**Kısmen:** Rapor onayı PIN ile korunur ve hekim adı/sicil/sicilNo yazdırılır; PIN doğrulaması simülasyon (NES/e-Devlet mobil imza entegrasyonu yok).",
    action: "Kullanıcı kimliğinden gelen hekim bilgisi + gerçek imza sağlayıcı entegrasyonu.",
  },
  {
    id: "r-export", category: "report", title: "Standart çıktı: DICOM SR / PDF, HL7 FHIR DiagnosticReport, RSNA CDE",
    status: "var", priority: "P1", effort: "M",
    market: ["PowerScribe", "Weasis"],
    ours: "**Var:** `src/lib/fhir.ts` (FHIR DiagnosticReport), `src/lib/dicomSr.ts` (DICOM SR + KO), `src/lib/exportMedia.ts` (PNG/JPEG/AH-SR/ZIP), tarayıcı PDF yazdırma, `src/lib/hl7.ts` (v2 mesajları) ve PACS'e STOW-RS gönderme.",
    action: "FHIR DiagnosticReport + ImagingStudy dışa aktarma, SR üretimi.",
  },
  {
    id: "r-patient", category: "report", title: "Hasta dostu özet",
    status: "var", priority: "P3", effort: "S",
    market: ["Rad AI"],
    ours: "Hasta mektubu (`src/lib/patientLetter.ts` + rapor ekranındaki «Hasta mektubu»): onaylı rapordan **TR/EN/DE** dillerinde ve **sade/standart** okuma düzeyinde özet; sade düzeyde tıbbi terimler günlük dile çevrilir. **Kuruma özel terim sözlüğü** (`terim = karşılık` satırları, en uzun terim önce, yerleşik listeden önce uygulanır) ve **okunabilirlik ölçümü** var: Ateşman (1997) indeksi (hece/sözcük, sözcük/cümle), sözel düzey ve hedef karşılaştırması (sade ≥ 70, standart ≥ 50) mektup ekranında uyarı olarak gösterilir (`src/lib/readability.ts`, `tests/readability.test.ts`). Çıktı tanı koymaz, hekim onayı gerektirir; ölçüm yaklaşıktır.",
    action: "Kalan: sözlüğün kurum düzeyinde (sunucu) saklanıp tüm hekimlere dağıtılması — şu an mektup ekranında elle giriliyor; okunabilirlik hedefi yalnız Türkçe için tanımlı.",
  },
  {
    id: "r-link", category: "report", title: "Rapor–görüntü bağlama (cümleye tıkla → kesite git)",
    status: "kismi", priority: "P2", effort: "S",
    market: ["PowerScribe", "OHIF"],
    ours: "Bulgu kartından kesite gidiliyor. **Cümle düzeyinde bağ:** rapor metni cümlelere bölünür, her cümle bir bulguya bağlanır (açık «Kesit N» önce, yoksa etiketle ortak sözcük) ve rapor ekranındaki «Cümle → bulgu bağlantısı» listesinde tıklanabilir olur; tıklama kesiti açar ve bulgu kutusunu vurgular. Bağlanamayan cümle soluk gösterilir (uydurma bağ yok); kapsam oranı yazılır (`src/lib/sentenceLinks.ts`, `tests/sentence-links.test.ts`).",
    action: "Kalan: bağın rapora kalıcı yazılması (şu an ekranda hesaplanır) ve cümle–bulgu bağının SR çıktısına (TID 1500 ilişki düğümü) taşınması.",
  },

  // ───────── WORKFLOW ─────────
  {
    id: "w-pacs", category: "workflow", title: "PACS / DICOMweb bağlantısı (QIDO-RS, WADO-RS, STOW-RS, C-FIND/C-MOVE)",
    status: "kismi", priority: "P1", effort: "L",
    market: ["OHIF", "Weasis", "RadiAnt", "Horos", "Aidoc"],
    ours: "QIDO/WADO istemcisi + yapılandırılabilir bağlantı profilleri; 'bağlantıyı test et' raporu. STOW/QIDO/WADO uçtan uca doğrulaması CI'da gerçek Orthanc üzerinde çalışır (tests/pacs.orthanc.e2e.ts). **Eklenen (DIMSE C-FIND/C-MOVE):** `src/lib/dimse.ts` durum kodu sözleşmesi + **boş sorgunun reddi** (hasta kimliği/erişim no/UID/tarih zorunlu, ≤366 gün), C-FIND yanıtı normalleştirme (geçersiz öge gizlenmez, yinelenen çalışma tek sayılır), C-MOVE alt işlem sayaç denetimi (tutarsız sayaç başarı üretmez), `/api/pacs/retrieve` kuyruğu (yalnız meta veri; hasta kimliği ve görüntü baytı saklanmaz) ve `npm run dimse:bridge` köprüsü (`findscu`/`movescu`).",
    action: "dcm4chee/kurumsal PACS ile C-FIND/C-MOVE doğrulaması; DICOMweb taşıma-fallback seçenekleri ve IHE SWF profili.",
  },
  {
    id: "w-worklist", category: "workflow", title: "Çalışma listesi: hasta/tetkik, durum, atama, öncelik",
    status: "kismi", priority: "P1", effort: "M",
    market: ["Aidoc", "OHIF", "MedDream"],
    ours: "Yalnızca kayıtlı raporlar listeleniyor (Geçmiş). Okunmayı bekleyen tetkik kuyruğu yok.",
    action: "Kalan: kullanıcı bazlı filtre/kolon tercihlerinin sunucuda saklanması ve liste yenilemenin HBYS/PACS olaylarıyla tetiklenmesi.",
  },
  {
    id: "w-auth", category: "workflow", title: "Kullanıcı girişi ve roller (Yönetici / Radyolog / Teknisyen)",
    status: "var", priority: "P0", effort: "M",
    market: ["Aidoc", "Viz.ai", "PowerScribe", "MedDream"],
    ours: "**Var:** `src/lib/server/auth.ts` + `accounts.ts` — hesap modu (AUTH_MODE=hesap), kullanıcı/rol tabloları, scrypt parola, MFA/TOTP (`/api/profile/totp`), oturum çerezi, isteğe bağlı erişim kapısı (`ACCESS_TOKEN`) ve roller (Yönetici/Radyolog/Teknisyen).",
    action: "Oturum yönetimi, rol tabanlı yetki, hekim profili (ad, unvan, sicil).",
  },
  {
    id: "w-audit", category: "workflow", title: "Denetim kaydı (audit trail): kim, ne zaman, hangi tetkik/rapor",
    status: "var", priority: "P0", effort: "M",
    market: ["Aidoc", "Viz.ai", "PowerScribe"],
    ours: "**Var:** `src/lib/server/audit.ts` — kim/ne zaman/hangi tetkik-rapor; zincir bütünlüğü (`verifyChain`), CEF satırı (`cefLine`) ve CSV/XML dışa aktarım (`/api/audit/export`).",
    action: "Değiştirilemez olay tablosu: açma, analiz, onay, yazdırma, dışa aktarma, bildirim.",
  },
  {
    id: "w-his", category: "workflow", title: "HIS/RIS entegrasyonu (HL7 v2, Modality Worklist, FHIR)",
    status: "kismi", priority: "P2", effort: "L",
    market: ["Aidoc", "PowerScribe", "MedDream"],
    ours: "**Kısmen:** HL7 v2 istemi (`scripts/hl7-mllp-server.ts` MLLP dinler, ACK döner, `/api/his/orders`'a yazar), MWL C-FIND köprüsü, **MPPS bildirimi** (`/api/his/mpps` + `npm run mpps:bridge`), **ADT A08/A31 hasta güncelleme ve A40/A41 birleştirme** (`/api/his/adt`), **çoklu AET yönlendirme** (`PACS_AET_ROUTES`) + FHIR rapor çıktısı. Eksik: DIMSE TCP yığını (ağ geçidi sürecinde) ve RIS'ten otomatik sipariş çekme.",
    action: "Kurum ağ geçidiyle DIMSE bağlantısı; RIS'ten periyodik sipariş çekme.",
  },
  {
    id: "w-storage", category: "workflow", title: "Kalıcı görüntü depolama ve çok kullanıcılı erişim",
    status: "var", priority: "P1", effort: "L",
    market: ["OHIF", "Weasis", "Horos"],
    ours: "**Var:** `/api/storage/upload|file|study` + `stored_files`/`studies` tabloları — DICOM yüklenir, sha256 ile dedupe, kalıcı indirme; rapor ve keyImage da veritabanında.",
    action: "Orthanc veya nesne depolama; yetkilendirilmiş akış (stream).",
  },
  {
    id: "w-deid", category: "workflow", title: "Anonimleştirme (DICOM de-identification) ve etiket düzenleme",
    status: "var", priority: "P1", effort: "S",
    market: ["RadiAnt", "Weasis"],
    ours: "**Var:** `src/lib/dicomWrite.ts::zipAnonymized` — anonimleştirilmiş DICOM ZIP'i (ad/kimlik/tarih/kurum taşınmaz). **Yeni — PS3.15 tabanlı profil (`src/lib/dicomDeid.ts`):** etiket politikası tek yerde (sil/boşalt/değiştir/UID), çıktı `PatientIdentityRemoved=YES` + `DeidentificationMethod` + `BurnedInAnnotation=NO` beyanı taşır; hasta numarası ihracat başına **kriptografik** rastgele `ANON-XXXXXXXX` (Math.random değil). **Etiket düzenleyici:** dışa aktarma menüsündeki «Anonim DICOM (ZIP)» diyaloğu yalnız kimlik taşımayan alanları (çalışma açıklaması/bölge/protokol) düzenletir; kimlik alanları düzenlenemez; serbest metne yazılan tarih/11 haneli sayı/uzun rakam dizisi uyarı üretir (blok yok, karar kullanıcıda). `DEID_CUSTOM_TAGS` kuruma özel taşınmayacaklar listesi; `verifyDeidTags` çıktıyı denetler, `tests/deid.test.ts` gerçek baytları çözerek işaret/UID/sıra/kimlik yokluğunu doğrular.",
    action: "Kalan: piksele gömülü (burned-in) yazının otomatik tespiti/temizliği — bu adım elle inceleme prosedüründe (docs/VERI_SAHIBI_BASVURUSU.md §5); kuruma özel tam etiket tablosunun kurumda onaylanması.",
  },
  {
    id: "w-export", category: "workflow", title: "Dışa aktarma: JPEG/PNG, video, DICOM, CD/paylaşım bağlantısı",
    status: "kismi", priority: "P2", effort: "S",
    market: ["RadiAnt", "Weasis", "Horos"],
    ours: "Rapor PDF/yazdır var; görüntü, video veya DICOM dışa aktarma yok.",
    action: "Kesit PNG, cine MP4/GIF, anotasyonlu görüntü; süreli paylaşım bağlantısı.",
  },

  // ───────── TRUST ─────────
  {
    id: "t-disclaimer", category: "trust", title: "Her ekranda net 'demo / klinik karar için kullanılamaz' uyarısı",
    status: "var", priority: "P0", effort: "S",
    market: ["Aidoc", "Viz.ai", "Lunit"],
    ours: "Üst çubukta, durum çubuğunda ve AI sonuç panelinde uyarı; rapor çıktısında da var. **Amaçlanan kullanım + sürüm:** tek kaynak `src/lib/intendedUse.ts` — amaçlanan kullanım cümlesi, kullanıcı kitlesi, amaçlanmayan kullanımlar, bilinen sınırlar ve düzenleyici durum (CE/FDA/IVDR **yoktur**) metni; «ℹ️ Hakkında» paneli bunu gösterir, panoya kopyalar, durum çubuğunda `v<sürüm> (derleme <kimlik>)` yazar ve yazdırma raporunun altbilgisine sürüm + düzenleyici durum basılır (`tests/intended-use.test.ts`, 27 assert; abartılı CE/FDA iddiası testte yasak).",
    action: "Kalan: sürüm bilgisinin derleme hattından otomatik gömülmesi (`NEXT_PUBLIC_APP_VERSION`/`NEXT_PUBLIC_BUILD_ID` şu an boşsa \"0.1.0-demo\"/\"dev\" görünür) ve amaçlanan kullanım metninin çok dilli (EN) sürümü.",
  },
  {
    id: "t-mdr", category: "trust", title: "Tıbbi cihaz yazılımı uyumu (CE-MDR/TİTCK, FDA 510(k), ISO 13485, IEC 62304)",
    status: "kismi", priority: "P0", effort: "L",
    market: ["Aidoc", "Viz.ai", "Lunit", "Annalise", "Gleamer"],
    ours: "**Kısmen (süreç/ belge tarafı):** `docs/RISK_YONETIMI.md` (ISO 14971 risk tablosu: genel + CXR/BT toraks/ICH), `docs/KLINIK_DOGRULAMA_PLANI.md`, Yönetim → Uyum takip listesi ve model kartları (amaç/sınırlılıklar) hazır. **Yeni — risk dosyası makine denetimi (`src/lib/mdrRisk.ts` + `riskRegister.ts` + `scripts/mdr-check.ts`):** `docs/RISK_YONETIMI.md` tabloları otomatik doğrulanır (ÖKP = O × Ş, RR ≤ ÖKP, kontroller dolu, kimlik tekil, belge ↔ tipli kayıt uyumu); kalan riski ≥ 6 olan satırların yazılı kabul gerekçesi zorunludur (§6, ör. T1). IEC 62304 sınıfı **önerilir**: kontrollerden önceki şiddet 3 → Sınıf C, 2 → B, 1 → A; bu depoda öneri **Sınıf C** (resmî atama üreticide). Uyum dosyası §4 risk özetini, kalan risk dağılımını ve kurumsal kabul gerektiren satırları taşır. Testler: `test:mdr`, `test:compliance-dossier`. **Kodla kapatılamaz kısım:** sınıflandırma/hukuki danışmanlık, kalite yönetim sistemi belgelendirmesi, teknik dosya ve ulusal kayıt süreci kurumda yürütülmelidir.",
    action: "Kurum için: amaçlanan kullanım onayı, ISO 13485 süreç belgeleri, teknik dosya ve TİTCK/AB MDR başvuru hazırlığı; bu depodaki belgeler başlangıç taslağıdır.",
  },
  {
    id: "t-privacy", category: "trust", title: "KVKK/HIPAA: şifreleme, erişim kontrolü, saklama politikası",
    status: "kismi", priority: "P0", effort: "M",
    market: ["Aidoc", "Viz.ai", "RadPal"],
    ours: "**Kısmen:** Veritabanında anahtar alanlar AES-256-GCM ile şifrelenir (`src/lib/server/crypto.ts`, DATA_ENCRYPTION_KEY veya yerel 0600 anahtar dosyası), erişim kapısı/oturum ve denetim zinciri var. **Yeni — satır düzeyi rol matrisi (`privacyPolicy.ts`):** yonetici tüm raporlar; radyolog yalnızca kendi oluşturduğu (createdBy) ya da kendisine atanmış çalışma (assignedTo)ın raporu; teknisyen hiçbir rapor görmez; `/api/reports` ve `/api/reports/[id]` bu matrisle filtrelenir (erişim olmayan kullanıcı 404 alır — varlık sızıntısı önlenir). **Yeni — saklama politikası (`privacyPolicy.ts` + `privacyRepo.ts` + `/api/privacy/retention` + `scripts/retention-sweep.ts`):** `PRIVACY_RETENTION_REPORT_DAYS`/`SHARE_DAYS`/`NOTIFICATION_DAYS` ayarlarından doğan sweep — tanımlı değilse hiçbir şey silinmez (yanlışlıkla veri kaybı, KVKK ihlalinden büyük hata); imzalı (onaylı) raporlar **korunaklı**, her silme `privacy.retention_delete` denetimiyle kaydedilir; sweep yalnız yönetici çalışır. **Yeni — kimlik sızıntısı taraması (`identityLeakScan.ts` + `privacyScanRepo.ts` + `/api/privacy/erasure/scan`):** karar öncesi rapor serbest metni taranır (bulgular/izlenim/öneri/teknik + şifreli `clinicalInfo` çözülerek); Türkçe katlama, ad-soyad/soyad-ad ve kelime sınırı, hasta no sayısal (`TR-000123` ≡ `123`, `000.123` dahil), erişim no noktalamasız eşleşir. Çıktı **maskeli** (`A*** B***`/`***NN`/`AC***`; bağlamdaki diğer kimlik geçişleri de kapatılır), açık kimlik dönmez; tarama **hiçbir metni değiştirmez/silmez** (otomatik redaksiyon tıbbi kaydı bozabilir). Risk: ad → yuksek, 3+ rapor veya 5+ eşleşme → orta, 1-4 → dusuk, 0 → yok (garanti değil); iğne üretilemezse `tarama-yapilamadi` + yuksek, 'temiz' denmez. Karar onayında tarama kendiliğinden koşar, sayıları denetime yazılır; testler: `test:privacy-erasure`, `test:identity-leak`. **Yeni — onay sonrası kalan kimlik doğrulaması (`erasureVerify.ts` + `erasureSchema.ts`):** onaydan hemen sonra tarama **orijinal** kimliklerle ve onay öncesi çalışma kimlikleriyle yeniden koşar (anonimleşmiş kolonlarla tarama yanıltıcı olurdu); kalan eşleşme sayısı/riski başvuru kaydına (`residual_hits`, `residual_risk`, `verified_at`) ve `privacy.erasure_verify` denetimine yalnız sayı olarak yazılır, kimlik metni saklanmaz; panelde üç durumlu «Kalan kimlik» sütunu (`eşleşme yok` / `N eşleşme (risk)` / `doğrulanamadı`). **Tarama kapsamı genişletildi:** imza meta verisi, rapor ekleri, sürüm geçmişi ve ikinci okuma notu da taranır (500 çalışma / 500 rapor / 2000 ek satır sınırı; dolunca `tarama-sinirli`). **Prosedür:** `docs/VERI_SAHIBI_BASVURUSU.md` — piksel (burned-in) temizliği, yedek envanteri/imhası ve kapanış kontrol listesi; kod bu adımları yapmaz, sınırı açıkça yazar. **Kalan:** TLS zorunluluğu (altyapı katmanı), açık rıza/aydinlatma metni ve alan düzeyi şifreleme prod konfigürasyonu.",
    action: "TLS, alan düzeyi şifreleme, rol tabanlı erişim, silme/saklama süreleri, açık rıza ve aydınlatma metni.",
  },
  {
    id: "t-validation", category: "trust", title: "Klinik doğrulama, gölge mod (shadow mode) ve performans/yanlılık izleme",
    status: "kismi", priority: "P1", effort: "L",
    market: ["Aidoc", "Viz.ai", "Lunit"],
    ours: "**Kısmen:** Üç model için doğrulama kaydı var (`Dogrulama_Raporu.md` sentetik fantom, `Klinik_Dogrulama_ICH.md` 100 gerçek vaka, `Klinik_Dogrulama_LUNA16.md`); performans izleme `/yonetim → AI performans` (PPV, kalibrasyon bölmeleri, ECE — `modelOps.ts`) ve **gölge mod** uygulanmıştır: `NEXT_PUBLIC_AI_SHADOW_MODE=true` ile AI adayları rapora girmez, `/api/shadow` kaydı tutulur, özet `/api/shadow/summary`'den izlenir. Açıkta: CXR modelinin kendi cohort doğrulaması, demografik/alt grup izlemesi ve sürüm bazlı karşılaştırma.",
    action: "CXR için kurum verisiyle doğrulama (adımlar: docs/KLINIK_DOGRULAMA_PLANI.md §1) ve sürüm bazlı performans eşik izleme.",
  },
  {
    id: "t-automation", category: "trust", title: "Otomasyon yanlılığına karşı tasarım (AI bulgusu ön onaylı gösterilmez)",
    status: "var", priority: "P1", effort: "S",
    market: ["Gleamer", "Aidoc"],
    ours: "Bulgular 'Onay Bekliyor' gelir; hekim her bulguyu onaylar/reddeder; simülasyon ve 'model yok' durumu açıkça etiketlenir.",
    action: "Hekim kararlarının AI önerisinden ayrı kaydı ve uyuşmazlık raporu.",
  },

  // ───────── 2026 PIYASA TARAMASI EKLEMELERİ ─────────
  // Detaylı analiz ve 90 günlük plan için docs/PIYASA_EKSILERI_2026.md dosyasına bakın.
  {
    id: "a-cxr", category: "ai", title: "Akciğer grafisi/filitrio AI + ısı haritası (pnömotoraks, effüzyon, konsolidasyon, TB)",
    status: "var", priority: "P1", effort: "M",
    market: ["Lunit", "Aidoc", "Gleamer"],
    ours: "**Tamamlandı:** CTR hesabı + **CXR teknik kalite modülü** (`src/lib/cxr.ts`: projeksiyon PA/AP/yandan, kosta sayısı, rotasyon, penetrasyon) + **yerel derin CXR sınıflandırması** (`Medical_X` DenseNet121, NIH ChestX-ray14, Apache-2.0; `ai-worker/models/cxr_densenet121_medx_320.onnx`, 14 sınıf, sigmoid + kaynak eşik tablosu). Çıkarım ONNX Runtime ile istemciden gelen gri tek kare üzerinde çalışır (`cxr_lib.py`); pozitif sınıflar için **Grad-CAM ısı haritası** (norm5 katmanı, gerçek gradyan referansıyla r=0,995 doğrulandı) Viewport'a örtü olarak çizilir. Model lokalizasyon KUTUSU vermez; raporda \"aday\" olarak işaretlenir, klinik doğrulama yoktur ve skorlar kalibre olasılık değildir. Kaynak lisansı/bildirim: `ai-worker/models/LICENSE.Medical_X.txt` + `NOTICE.md`; türetim: `ai-worker/tools/export_cxr_onnx.py`. Hasta verisi istemciden sunucuya gider ama dış ağa ÇIKMAZ (yalnızca yerel ai-worker 127.0.0.1:8787).",
    action: "Opsiyonel sonraki adım: pnömotoraks/solitüd segmentasyonu (bbox'lı model) ve kendi cohort'unuzla in-vitro doğrulama; mevcut model yalnızca aday olasılık + ısı haritası üretir.",
  },
  {
    id: "a-stroke", category: "ai", title: "İnme paketi: ASPECTS skoru + CTP perfüzyon (CBF/CBV/MTT/Tmax)",
    status: "kismi", priority: "P1", effort: "L",
    market: ["Viz.ai", "Aidoc"],
    ours: "**Bu sürümde kısmen uygulandı.** `src/lib/stroke.ts` — ASPECTS 10 bölge skoru; ek olarak `aspectsAssessment` **güvenli** değerlendirme (değerlendirilmemiş bölge normal sayılmaz: 10 bölgenin tamamı işaretlenmedikçe `score=null`, damar alanı kırılımı, geçersiz/tekrar giriş raporu). `src/lib/ctp.ts` — cSVD dekonvolüsyonu (rölatif CBF/CBV/MTT+Tmax), otomatik AIF seçimi, bölge özeti ve mismatch. **Eklenen (a-stroke, 4D hattı):** `src/lib/perfusionSeries.ts` — 4D seriden eğri çıkarma (ROI ortalaması), yüksek geçiren SAD ile **öteleme hareket düzeltmesi** (ilk kare referansı; rotasyon düzeltilmez, sınır notta), otomatik AIF adayı, tek SVD ile tüm voksel **rCBF/Tmax haritaları**, eşikli voksel sayımı ve piksel aralığı × kesit kalınlığından **geometrik mL** + mismatch oranı; `POST /api/stroke/aspects` ve `POST /api/stroke/perfusion` sonucu `stroke.aspects` / `stroke.perfusion` denetimine yazar; panelde voksel boyutu girdileri ve 'sunucuda hesapla' düğmesi vardır. Sentetik fantomla (bilinen öteleme geri kazanımı, SAD düşüşü, core ~49 / penumbra ~100 voksel, mismatch ~2) doğrulandı. KALAN: mutlak mL/100 g/dk için dansite (ρ) kalibrasyonu, **model tabanlı otomatik kontur segmentasyonu**, DICOM/PACS seri okuma, gecikmeye duyarlı SVD (delay-corrected) ve klinik validasyon.",
    action: "Mutlak akım kalibrasyonu (ρ) + gecikme düzeltmeli dekonvolüsyon; eğitimli otomatik kontur segmentasyonu ve DICOM seri okuma; klinik doğrulama.",
  },
  {
    id: "a-msk", category: "ai", title: "MSK/X-ışını kırık ve landmarke AI",
    status: "kismi", priority: "P2", effort: "L",
    market: ["Gleamer"],
    ours: "Ölçüm yardımcısı: src/lib/msk.ts ile 4 protokol (el bileği AP, ayak bileği Böhler+tibiofibular, ayak lateral Meary/pitch, kalça AP CE+indeks); adlandırılmış anatomik noktaları sırayla alma, kenar-yapışmalı (snapPoint) nokta seçimi, mm/derece hesabı ve aralık yorumu. Araç çubuğunda 🦴 MSK ve Ölçüm sekmesinde panel; sonuçlar akışa/panoya kopyalanır. Kırık sınıflandırması ve heatmap için eğitimli model YOKTUR. **Yeni — diz MR segmentasyonu (a-knee):** T2 diz MR'da menisküs/kıkırdak/kemik yapı sınırı çıkarımı eklendi (ai-worker/knee_lib.py, src/lib/kneeSeg.ts) — X-ray kırık değildir, rapor panelinde ayrı kalemdir.",
    action: "El/omurga/ayak landmark ve kırık sınıflandırma modeli (eğitim verisi + heatmap). Diz MR tarafında yırtık/dejenerasyon için bkz. a-knee.",
  },
  {
    id: "a-knee", category: "ai", title: "Diz MR'da menisküs/kıkırdak/kemik segmentasyonu (araştırma)",
    status: "kismi", priority: "P2", effort: "M",
    market: ["Incepto (KEROS)"],
    ours: "**Kısmen (araştırma amaçlı):** `ai-worker/knee_lib.py` + `src/lib/kneeSeg.ts` — T2 diz MR'da 9 yapının (medial/lateral menisküs, 4 kıkırdak bölgesi, femur/tibia/patella kemiği) maskesi; mL hacim istatistikleri (`kneeVolumeStats`) ve DICOM SEG/RTSTRUCT dışa aktarımı (SEG: `src/lib/dicomSeg.ts`, segmentler AUTOMATIC algoritma türüyle). Arayüz: araç çubuğu → 🦵 Diz MR (yalnız MR, ≥12 kesit; `lazyPending` kilidi), panel `src/components/KneeSegPanel.tsx`. Model: `aagatti/nnunet_knee` (**MIT**, OAI-ZIB eğitimi, nnU-Net v2 cascade ResEncUNetM, fold 1); kendini bildirilen Dice ≈ 0,84 (menisküs) / ≈ 0,86 (kıkırdak) / ≈ 0,95 (kemik) / 0,906 ortalama — **prospektif klinik doğrulama YOKTUR**. Ağırlıklar depoda gömülü değildir; `python ai-worker/setup_knee_model.py` ≈1,6 GB indirir (nnunetv2 Apache-2.0 çerçeve bağımlılığı). **Yırtık/dejenerasyon sınıflaması YAPILMAZ**; çıktı klinik karar için kullanılamaz, arayüzde ve raporda araştırma etiketi zorunludur.",
    action: "Bağımsız validasyon (SKM-TEA / OAI iMorphics referans maskeleriyle Dice), gölge mod + hekim geri bildirim panosu (a-feedback), kurum içi prospektif değerlendirme; yırtık/derece sınıflaması için MRNet Research Use Agreement eğitimi veya KEROS (Incepto, CE MDR) ticari lisansı ve TİTCK/MDR yolu.",
  },
  {
    id: "a-mg", category: "ai", title: "Mamografi: BI-RADS yoğunluk + DBT (tomosentez) okuma akışı",
    status: "kismi", priority: "P2", effort: "L",
    market: ["Lunit", "iCAD", "Therapixel"],
    ours: "CC/MLO 2×2 düzeni + slab navigasyonu var; BI-RADS 0–6 ve ACR meme yoğunluğu (a–d) rapor panelinde hesaplanır; otomatik yoğunluk algılama/DBT sınıflandırma modeli yok.",
    action: "**Yeni — BI-RADS sözlük/makro yardımcısı (`src/lib/biradsLexicon.ts`, `test:birads-lexicon` 40 assert):** skor panelinde kategori yanında kitle şekli/kenarı/dansitesi, kalsifikasyon morfolojisi, eşlik eden bulgular, konum ve boyut girilir; seçimler BI-RADS 5. baskı terimleriyle Türkçe cümleye dönüşür, kategoriye göre yönetim satırı (0 ek görüntüleme, 3 kısa aralıklı takip, 4A/4B/4C/5 biyopsi, 6 bilinen malignite) eklenir ve **tutarlılık uyarıları** verilir (kategori 1/2 + şüpheli tanımlayıcı, 3 + şüpheli, 4/5 ama şüpheli tanımlayıcı yok, geçersiz/aşırı boyut). Kategori **atanmaz** — hekim seçer; «sözlük satırını rapora ekle» yalnız özet metin yazar. KALAN: otomatik yoğunluk segmentasyonu (model) ve RadLex kod eşlemesi (lisans/kurum sözlüğü) yoktur.",
  },
  {
    id: "a-calcium", category: "ai", title: "Agatston kalsiyum skoru + kemik yoğunluğu ölçümü",
    status: "kismi", priority: "P2", effort: "M",
    market: ["Aidoc", "3D Slicer"],
    ours: "**Piksel tabanlı tarama çalışıyor:** Araç çubuğu → 🫀 Kalsiyum (CT). `src/lib/calciumDetect.ts` gerçek piksellerde ≥130 HU eşiği + 8-komşuluk bağlantı analizi yapar, 1 mm² altı gürültüyü ve kenar şeridine değen (kaburga/kemik varsayımı) odakları dışlar; her odak için alan (mm²), tepe HU, Agatston ağırlığı/skoru üretir ve toplam `agatston()` eşikleriyle S0–S4 kategorisine bağlanır. Damar ataması in-plane ROI kutusundan (LM/LAD/LCx/RCA) gelir, sonuç rapora tek satır eklenir. Elle giriş yolu (HU + alan), oportünist L1–L4 trabeküler HU kategorisi ve PA kardiyotorasik oran hesaplayıcı da duruyor. 67 test + panel render kontrolü. SINIR: eğitilmiş segmentasyon modeli, damar merkez çizgisi takibi ve **DEXA korelasyonu YOK**; kenar marjı sezgiseldir, skor kesit kalınlığına duyarlıdır, kontrastlı serilerde kullanılmaz.",
    action: "Eğitilmiş (veya çok-sınıflı bağlamsal çekirdek) kalsiyum segmentasyonu + damar merkez çizgisi takibiyle ROI'siz otomatik damar ataması; DEXA ile doğrulanmış kemik yoğunluğu korelasyonu.",
  },
  {
    id: "a-lungquant", category: "ai", title: "Akciğer kvantifikasyonu: lob/emphisema (LAA-950)/volüm",
    status: "kismi", priority: "P2", effort: "L",
    market: ["3D Slicer", "Aidoc"],
    ours: "**Panel olarak çalışıyor:** Araç çubuğu → 🫁 Akciğer (CT). `src/lib/lungQuant.ts` seriden histogram örnekler (gövde dışı hava dışlanır: satır uçlarından gövde sınırı), LAA-950 (−950 HU altı oran), ortalama HU, PD15, tahmini hacim (mL) ve sınıf (normal–hafif/orta/ağır) üretir. Panelde **kesit dağılım profili** (kesit bazlı LAA-950 çubukları, en yüksek kesit işaretli), apikal–bazal fark notu, HU histogramı ve «Rapora ekle» satırı var (36 test; adım/örnekleme, gövde-dışı hava, kısmi −950 kümesi, hacim ölçekleme doğrulandı). SINIR: **lob/fissür ayrımı, yağ-doku sınırı ve SAM tabanlı segmentasyon YOK**; örnekleme (kesit/piksel adımı) nedeniyle hacim yaklaşıktır.",
    action: "Lob segmentasyonu (fissür tespiti/SAM) ve yağ-doku sınırı; solunum fazına göre normalizasyon.",
  },
  {
    id: "a-nm", category: "ai", title: "Nükleer tıp: DSA çıkarma, TIC eğrileri, MTV/SUVpeak",
    status: "kismi", priority: "P3", effort: "L",
    market: ["RadiAnt", "Hermes"],
    ours: "**Panel olarak çalışıyor:** Araç çubuğu → 🧪 Nükleer (PT/NM veya SUV çarpanı olan seri). `sampleSuvVoxels` seri piksellerini `SuvInfo.factor` ile SUV'a çevirip örnekler (2 piksel / ≤64 kesit); eşik **mutlak SUV** ya da **maksimumun %'si** (varsayılan %41) olarak seçilir, `metabolicTumorVolume` ile **MTV/SUVpeak**, eşik üstü **SUVmean** ve voksel sayısı gösterilir. Hekimin girdiği noktalardan **TIC** sınıflandırması (wash-out ≥%15 / plato / progresif) + zirve, wash-in, wash-out yüzdeleri; «Rapora ekle» satırı. SUV çarpanı yoksa panel uyarır ve elle çarpan girişi verir. Pre/post subtraksiyon özeti (`subtractionSummary`) kütüphanede. 31 test (TIC sınırları, örnekleme adımları, eşik modları). **Yeni — SUVpeak 1 cm³ küre (`src/lib/suvPeakSphere.ts`, `test:suv-peak` 30 assert):** panel artık «SUVpeak» olarak **tek voksel maksimumunu** değil, EANM/EARL tanımına uygun **1 cm³ küre içi ortalama SUV'ların en yükseğini** gösterir; SUVmaks ayrıca yazılır. Küre yarıçapı hacimden türetilir (1 mL → 6,2 mm), vokseller **tam çözünürlükte** (örnekleme yok) taranır, aday merkezler SUVmaks'ın ≥%90'ındaki vokseller arasından seçilir ve her adayda küre ortalaması alınır. Küre kesit/kenar sınırında kırpılırsa `clipped` + gerçek hacim (`effectiveMl`) ve %25'ten fazla sapmada uyarı yazılır; homojen fantomda aday budaması hacme yayılır (aksi hâlde tüm adaylar köşede toplanıp küre kırpılıyordu). Ölçüm yapılamıyorsa **nedeni** gösterilir (çarpan/aralık/pozitif piksel yok). «Rapora ekle» satırı küre SUVpeak + SUVmaks yazar; geçmişe yaz ön dolgusu küre değerini kullanır. **Dürüst sınır:** merkez yalnız en yüksek adaylar arasında aranır — **tam 3B kaydırma değildir**; doz/decay/atenüasyon düzeltmesi seri meta verisine bağlıdır. SINIR: **3B metabolik hacim görselleştirmesi ve gerçek rekonstrüksiyon/decay kalibrasyonu yok**; MTV örnekleme tabanlı tahmindir.",
    action: "3B MTV görselleştirmesi, doz/decay/atenüasyon kalibrasyonu ve ROI tabanlı SUVpeak (1 cm³ küre) tanımı.",
  },
  {
    id: "a-modelops", category: "ai", title: "Model operasyonları: kayıt defteri, A/B, kalibrasyon ve drift izleme",
    status: "kismi", priority: "P2", effort: "L",
    market: ["Tüm üreticiler"],
    ours: "`src/lib/modelOps.ts` güven kalibrasyonu (binler + ECE), z tabanlı drift kontrolü ve model parmak izi; `/api/ai/performance` kalibrasyon/ECE üretir. **Yeni — model kayıt defteri:** `ai_model_registry` tablosu (ad+sürüm tekil; aşama aday/aktif/emekli, trafik %0–100, parmak izi, not) ve `/api/ai/registry` (GET liste + aşama sayımı + tutarlılık uyarıları + `?seed=` ile **deterministik A/B ataması**; POST yalnız yönetici, `model.register`/`model.activate` denetim kaydı ve aşama değişikliği notu). Yönetim → AI sekmesinde kayıt tablosu + ekleme/güncelleme formu (`src/lib/modelRegistry.ts`: FNV-1a tohum, kümülatif trafik bantları, eksik toplamda kalan pay ilk aktif modele, >%100 normalize; 38 test). **Yeni — kanarya değerlendirmesi ve geri alma kararı (`src/lib/modelRollback.ts`, `test:model-canary` 38 assert):** iki sürümün hekim onay oranları (ve varsa ECE) karşılaştırılır; oranlar için Wilson, **fark için Newcombe hibrit skor aralığı** kullanılır. Karar `terfi | bekle | geri-al` olarak **gerekçeleriyle** döner: kanarya n<50 → karar yok; fark GA üst sınırı −marj altında → geri-al; n≥200 ve GA alt sınırı −marj üstünde ve GA 0'ı kesiyorsa terfi; ECE artışı eşiği aşarsa geri-al. Yönetim → AI sekmesinde «Kanarya değerlendirmesi» kartı (bazal/kanarya n+onay+ECE) ve `POST /api/ai/registry/canary` (yalnız yönetici, `Cache-Control: no-store`, denetim `model.canary_check` yalnız karar+sayı+fark/GA yazar). Çevrimdışı demo aynı saf hesabı kullanır. SINIR: onay oranı **klinik doğruluk değildir**, vaka karışımı düzeltmesi yoktur, karar trafiği **otomatik değiştirmez** (insan onayı); A/B ataması hâlâ çıkarım yoluna bağlanmadı (çıkarım tarayıcıda çalışıyor).",
    action: "Atamayı gerçek çıkarım isteğine bağla, kanarya metrikleriyle otomatik geri alma; etiket/sürüm değişikliği süreç onayı.",
  },
  {
    id: "c-sr-tid1500", category: "measure", title: "Yapılandırılmış ölçümler: DICOM SR TID 1500 + RadLex/RSNA CDE",
    status: "kismi", priority: "P1", effort: "M",
    market: ["PowerScribe", "Weasis"],
    ours: "Basic Text SR (rapor) + **yeni:** `src/lib/sr1500.ts` — DICOM Comprehensive SR (…88.33) TID 1500 Imaging Measurement Report: her ölçüm 125007 Measurement Group içinde izleme kimliği (112039), kararlı izleme UID'si (112040), kodlu bulgu (121071) ve bulgu yeri (363698007), NUM değeri + UCUM birimi ve referans görüntü (121191) ile yazılır. Ekran ölçümleri `measurementExport.ts` ile bu yapıya çevrilir (uzunluk/elipsoid/ROI/çokgen). Kod UYDURULMAZ: standart kodlar DCM/SCT/UCUM, diğerleri 99ATIKVIEWER. **Kurum kod eşlemesi (yeni):** `src/lib/codeMapping.ts` — kurumun lisanslı RadLex/SNOMED CT eşleme dosyası (CSV/TSV/JSON) okunur ve **doğrulanır** (şema adları normalize, kod biçimi RID/SCT/LN/DCM/UCUM, satır numaralı hata listesi, yinelenen anahtar uyarısı); Türkçe anahtarlar katlanarak eşlenir. Yalnız `99ATIKVIEWER` özel kodları değiştirilir — standart DCM/SCT/UCUM kodları ezilmez; eşleşme yoksa özel kod korunur (`mappingCoverage` ile kapsam). Dışa aktarma menüsünden «Kurum kod eşlemesi yükle…» ile yüklenir, tarayıcıda saklanır ve TID 1500 çıktısında kullanılır. `tests/code-mapping.test.ts` (50 assert): CSV/TSV/JSON okuma + bozuk satır reddi + iki SR belgesinin dicom-parser ile kodu/şeması. KALAN: sözlük dosyasının kendisi (lisans kurumda) ve eşleme kapsam raporunun arayüzde gösterimi.",
    action: "RadLex/SNOMED CT sözlük dosyasıyla kod eşleme tablosu (lisans kurumda).",
  },
  {
    id: "c-seg-rtstruct", category: "measure", title: "Segmentasyon editörü + DICOM SEG/RTSTRUCT dışa aktarma",
    status: "kismi", priority: "P1", effort: "M",
    market: ["3D Slicer", "OHIF"],
    ours: "`src/lib/segmentation.ts` — fırça/silgi, eşik dolgusu, tohumdan bölge büyütme, kesit kopyalama, hacim (px×py×dilim, mL), maskeden otomatik uzun/kısa eksen, maske JSON kalıcılığı; tuval içi fırça arayüzü (`SegEditor`) ve DICOM **SEG** (1 bit/piksel) + **RTSTRUCT** dışa aktarma çalışıyor. **Gerçek kenar izleme:** `traceContours` Moore komşuluk izlemesiyle (Jacob durum kuralı) her bağlı bileşenin sıralı sınır poligonunu üretir; RTSTRUCT kesit başına bileşen başına ayrı CLOSED_PLANAR kontur yazar (`sliceContourPoints`). **Douglas–Peucker sadeleştirme:** `contourSimplify.ts` ε=0,5 mm (kapalı halka iki yaya ayrılır, ≥3 nokta güvencesi); `toleranceMm=0` ile kapatılabilir. **Yeni — delikler (iç kontur):** `floodOutside` ile görüntü kenarından erişilemeyen boşluk bölgeleri **delik** olarak bulunur; `traceContours` dış sınırları (büyükten küçüğe) ve delikleri (içten dışa) birlikte döndürür, `traceContoursWithHoles` ayırır. Donut segmentler artık RTSTRUCT'ta **dış sınır + delik konturu** olarak yazılır — önceden yalnız dış sınır yazıldığı için PACS/TP hacmi dolu silindir olarak hesaplıyordu (klinik ölçüm hatası); kenara açılan çentik yanlışlıkla delik sayılmaz. **Yeni — DICOM düzeltmesi:** (3006,0040) iki farklı varlıkta (ContourImageSequence ve ContourSequence) kullanılırken kontur öğesine IS olarak da yazılıyordu (geçersiz DICOM, okuyucular kesit eşlemesini kaybediyordu); kaldırıldı ve kesit referansı `ContourImageSequence (3006,0016)` ile veriliyor (`sliceSopUids` + `sliceSopMap`; SegEditor/ExportMenu/KneeSegPanel besliyor, UID yoksa uydurma referans yazılmaz). Test: `npm run test:seg`, `test:seg-holes` (35 assert, gerçek DICOM baytları `dicom-parser` ile geri okunur). SINIR: AI tohumlama (model) yok.",
    action: "AI tohumlama (model tabanlı ön segmentasyon) ve iç içe deliklerin (delik içinde ada) çok düzeyli kontur editörü kaldı."
  },
  {
    id: "c-recist-full", category: "measure", title: "RECIST tamamlayıcıları: lenf nodu, non-hedef lezyon, otomatik lezyon eşleştirme",
    status: "var", priority: "P1", effort: "M",
    market: ["Lunit", "Aidoc", "qure.ai"],
    ours: "Üç bileşen de çalışır durumda. **Lenf nodu:** `lymphNodeTable`/`lymphNodeCategory` (kısa eksen <10 normal, <15 takip, ≥15 patolojik) ve hedef seçim denetiminde ≥15 mm kuralı. **Non-hedef:** `nonTargetStatus` (CR / non-CR-non-PD / PD) + genel yanıt bileşkesi (`recistFull.ts`; hedef CR + non-hedef CR → CR, yeni lezyon → PD). **Otomatik eşleştirme:** `summarizeNoduleTracking` en yeni iki çalışmayı anatomi + lezyon adı imzasıyla eşleştirir; Δ mm/%, yeni ve saptanmayan lezyonlar Nodül takibi panelindeki «Çalışmalar arası eşleştirme» bölümünde (CSV dahil). **Otomatik ölçüm:** segmentasyon maskesinden uzun/kısa eksen (`segmentation.ts → maxAxes`/`sliceAxes`: dışbükey zarf + en uzak çift, minimum genişlik) editörde «Eksen: uzun … / kısa … mm» olarak gösterilir. Sınır: eşleştirme kural tabanlıdır (3B deformable kayıt yok) ve maske hekim tarafından çizilmelidir; çaplar hekim onayına tabidir.",
    action: "3B deformable kayıt ile otomatik lezyon eşleştirme (kurumsal doğrulama gerektirir).",
  },
  {
    id: "c-measure-history", category: "measure", title: "Ölçüm geçmişi ve trend grafikleri (çap/HU/SUV zaman serisi)",
    status: "var", priority: "P2", effort: "M",
    market: ["Lunit", "Aidoc"],
    ours: "**Sunucu tarafı yapılandırılmış geçmiş tam:** `measurement_history` (hasta + tarih + lezyon tekil; `long_mm`/`hu`/`suv`) ve `/api/measurements` (GET hasta geçmişi, POST toplu yazma + aynı üçlüde güncelleme + `measurement.save` denetim kaydı). Üç yazan arayüz var: (1) nodül takibi (tracks → otomatik POST), (2) **Ölçüm sekmesi → «☁ Ölçümleri geçmişe yaz»**: uzunluk/elipsoid/dikdörtgen anotasyonları mm'ye çevrilir (`src/lib/measurementHistoryBridge.ts`), ROI istatistikleri varsa ortalama HU taşınır, etiket kullanıcıdan alınır (boşsa «Uzunluk · K12»), istek içi etiket çakışması `(2)`/`(3)` ile çözülür; yazılamayan türler (açı/Cobb/ok/çokgen/elips) ve geçersiz ölçüler (0 veya >500 mm) sessizce yazılmaz, kaçının atlandığı bildirilir. (3) **Nükleer tıp paneli → «SUV ölçümünü geçmişe yaz»**: çap (mm) + SUV (hesaplanan SUVpeak ön dolu, kullanıcı doğrular) `kind=pet` olarak yazılır — SUV kolonu artık yazan arayüze sahip. Trend paneli («☁ Sunucu geçmişi») lezyon bazlı SVG grafik + Δ mm/% + HU değişimi + gün aralığı + CSV üretir; **ölçüt seçici** ile çap/HU/SUV serisi ayrı çizilir, seçilen ölçütte ≥2 kayıt yoksa çizgi çizilmez (nokta uydurulmaz). Testler: `tests/measure-history.test.ts` + `tests/measure-history-bridge.test.ts`. KALAN: çokgen/elips yalnız alan verdiği için çap yazmıyor; `lesionTracking` eşleştirmesi ölçüm geçmişiyle tek raporda birleşik değil.",
    action: "Kalan: alan tabanlı ROI'lerde eşdeğer çap (√(4A/π)) politikası ve otomatik lezyon eşleştirmesinin trend serileriyle birleştirilmesi.",
  },
  {
    id: "d-close-loop", category: "report", title: "Kritik sonuç kapanış döngüsü: ACK + iletim kanıtı + eskalasyon kaydı",
    status: "kismi", priority: "P1", effort: "M",
    market: ["Aidoc", "Viz.ai"],
    ours: "ACK + iletildi kanıtı (relayedTo/relayedAt) + eskalasyon kaydı. **Yeni:** `closeLoopRules.ts` — önem derecesine göre SÜRE politikası (kritik 15 dk alınma/30 dk eskalasyon, yüksek 60/120, diğer 240), durum makinesi (yeni/gecikmis/eskalasyon-gerekli/eskale-edildi/alinmis/iletildi), 15 dk'lık hatırlatma aralığı ve ikinci hekim/sorumlu uzman/kurum nöbeti hedefli eskalasyon mesajı. `/api/notifications?escalation=1` gecikmişleri listeler; PATCH `action=sweep` süresi dolanları eskale eder (denetim: notify.escalate/notify.sweep). Bildirim zilinde süre etiketi + 'Süre taraması' ve hedef seçimi var. KALAN: hatırlatmanın e-posta/SMS ile dışarı gönderimi (sağlayıcı kurumda) ve HBYS denetim satırı eşlemesi.",
    action: "Dış iletişim sağlayıcısı (e-posta/SMS/çağrı) ve HBYS denetim birleştirme (kurum entegrasyonu).",
  },
  {
    id: "d-followup", category: "report", title: "Takip önerilerini çalışma listesine taşıma",
    status: "kismi", priority: "P1", effort: "S",
    market: ["Aidoc", "Rad AI"],
    ours: "Onaylı rapordaki öneri otomatik göreve dönüşüyor; modalite/bölge/süre/durum takibi var. **Yeni (`followupQueue.ts`):** sonuç tarihine göre kova/öncelik (geciken → bugün → yaklaşan 14 gün → ileri → tarihsiz; eşit tarihte kritik önce), yaklaşan/geçiken için uyarı metni, görev tarihçesi CSV'si ve HBYS/RIS iadesi eşleme (rapor kimliği → çalışma UID → tek aday; belirsizse eşleşme YAPILMAZ) + sonuç metniyle kapatma (denetim: notify.followup_outcome). `/api/notifications?followup=summary|csv`; 🔔 panelinde kalan gün etiketi, 'İade bağla' ve görev başına 'Sonuç' düğmesi. **Yeni — HBYS/RIS'ten otomatik sonuç çekme (`resultPull.ts`):** HL7 v2 ORU^R01 ayrıştırma (OBR-2 accession, OBR-4 modalite kodu, OBR-16 vücut bölgesi, OBR-7 sonuç zamanı, OBX-5 sonuç metni) + FHIR DiagnosticReport çıkarma (identifier accession, code modalite, conclusion metni, imagingStudy referansından çalışma UID); dedupe (accession+UID+metin), `/api/his/results` kuyruğu (`his_results` tablosu, AES-256-GCM şifreli metin, pending/matched/unmatched), çekilen sonuca pas three eşleme+kapatma (belirsizse eşleşme YAPILMAZ; denetim: notify.followup_outcome) ve `scripts/result-pull.ts` FHIR çekim köprüsü + MLLP ORU dalısı. SINIR: tam OAuth PKCE kurum entegrasyonu ve kurum HBYS/RIS prod konfigürasyonu yok.",
    action: "HBYS/RIS'ten otomatik sonuç çekme (HL7 ORU / FHIR DiagnosticReport).",
  },
  {
    id: "d-peer", category: "report", title: "Peer review / ikinci okuma / uyuşmazlık kaydı (RADPEER)",
    status: "var", priority: "P2", effort: "M",
    market: ["RADPEER (ACR)", "PeerVue", "RadPeer"],
    ours: "`peer_reviews` tablosu + `/api/reports/[id]/peer-reviews` (GET/POST) + rapor ekranında «İkinci okuma» kartı (uyumlu/kısmen/uyumsuz + fark türü + not; uyumsuzda açıklama zorunlu, raporu oluşturan kişi yorumlayamaz). **Yeni — RADPEER gözetimi:** puan eşlemesi (1 uyumlu / 2 anlamsız fark / 3 anlamlı fark), **deterministik örnekleme** (`shouldSampleReport`: aynı rapor her zaman aynı sonuca düşer), oran **ayarı** (`peerReviewSamplePct`, varsayılan %5, Yönetim → İş akışı'ndan kaydedilir) ve **hedef takibi** (`samplingTarget`: onaylı rapor × oran → beklenen/kalan). `/api/reports/peer-stats` uyum oranını (puan 1–2 uyumlu), RADPEER dağılımını, uyuşmazlık türlerini, hekim başına uyumsuzluk oranını, takip gerektiren uyumsuz okumaları ve **örneklem kuyruğunu** verir; panelde çubuklarla gösterilir. **Yeni — uyum oranının güven aralığı (`wilsonInterval`):** küçük örnekte oran tek başına yanıltıcı olduğu için `peerStats` artık **%95 Wilson skor aralığı** döndürür (`agreementCi`; puan 1–2 toplamı üzerinden, `n=0` → null — «0 ± 0» yazılmaz) ve Yönetim → İş akışı «Uyum oranı (%95 GA)» kutusunda oran + aralık şeridi + aralık genişliği gösterilir; Wald aralığı yerine Wilson seçildi çünkü RADPEER örneklemi küçük ve oran 0/1'e yaklaşır. 34 test (puan eşlemesi, %10 örnek dağılımı ±1,5, hedef matematği, boş küme, bilinmeyen sonuç) + `test:peer-ci` (bilinen sabitler, **tanım denklemi** ile bağımsız doğrulama, kırpma, güven düzeyi, örnek büyüdükçe daralma). **Yeni — ikinci okuyucuya atama + bildirim (`src/lib/peerAssign.ts`, `server/peerAssignRepo.ts`):** örneklenen rapor **başka bir hekime** atanır (`POST /api/reports/[id]/peer-assign`; kendine ve raporu yazana atama reddedilir, yalnız onaylı rapor, rapor başına **tek** atama satırı), atama zile `kind='peer'` bildirimi olarak düşer (`study_uid` üzerinden kurum kapsamlı; UID yoksa bildirim yazılmaz ve denetimde `notified:false` görünür), hekim kendi kuyruğunu `GET /api/reports/peer-assignments?scope=mine` ile görür (yönetici `scope=all`), atama **ikinci okuma kaydı doğunca kendiliğinden** tamamlanır; hekim kendi atamasını iptal eder, başkasınınkini edemez (409); iptal satırı silinmez, yeniden atama **aynı satırı** açar. Panelde atama formu (kuyruktan doldur), bekleyen liste ve 14 günü aşan atama uyarısı var. Testler: `test:peer-assign` (saf kurallar) + `test:peer-assign-integration` (gerçek PostgreSQL + gerçek rotalar + imzalı oturum çerezi; CI'da). **Yeni — atama bildirimi dış kanallara (`notifyChannels` hattı):** atama zile ek olarak tanımlı **e-posta/SMS/çağrı cihazı/webhook** kanallarına `peer_assignment` olayıyla iletilir (önem `orta`; kurum `minSeverity` eşiğini `orta` ya da altına çekmeli — varsayılan eşiklerde yalnız zil). Kanal yükü **kimliksiz**: rapor numarası, atanan/atayan adı, modalite, çalışma UID; **serbest gerekçe notu kanallara gönderilmez** (panelde kalır — içinde hasta bilgisi olabilir). Kanallar yoksa no-op, iletişim hatası atamayı düşürmez; sonuç denetime `dispatched` özetiyle yazılır (`test:peer-assign` kanal eşiği/SMS 160/gizlilik, `test:peer-assign-integration` sahte HTTP ağ geçidiyle gerçek POST). **Yeni — GA hekim başına (`byReviewer.agreementCi`):** her hekim için `known` (bilinen sonuç sayısı), uyum oranı ve **%95 Wilson aralığı** döner; panel «uyum %75 (GA %30–%95)» biçiminde yazar. Bilinmeyen sonuçlu okumalar orana girmez (`null`), tek okumalı hekimde aralık `%21–%100` olur — yani **tek okumayla «düşük uyumlu hekim» ilan edilemez**; uyumsuzluk oranı da artık bilinen sonuç üzerinden hesaplanır. Test: `test:peer-ci` (Dr. A 3/4 GA'sı Wilson ile birebir, tek okumada geniş aralık, bilinmeyen sonuçta null). **Yeni — zamanlanmış hatırlatma ve eşik yükseltme:** bekleyen atama 3 gün sonra hatırlatılır, sonra en çok 3 günde bir (`reminderDecision`: `reminder_count` + `last_reminder_at` kotası), 14 günü aşan atama **bir kez** yükseltilir (`escalated_at`; önem `orta`→`yuksek`, başlık «İkinci okuma GECİKTİ»). Uç `POST /api/reports/peer-assignments/sweep` (`cronAuth`: Bearer `CRON_SECRET` ya da hesap modunda radyolog/yönetici oturumu; `?dryRun=1` önizleme, yanıt yalnız sayaç) — kapanış döngüsüyle aynı sır; okuma yolu iki uçta da **tek modülde** (`server/cronAuth.ts`) ki birinde kapı unutulmasın. Bildirim yine `study_uid` kapsamlı; UID’siz atama **atlanır** (`skippedNoStudy`, kurumlar arası görünürlük olmasın). Kimliksiz kanal iletisi yeniden kullanılır, denetime `peer.assign_remind` / `peer.assign_escalate` / `peer.assign_sweep` yazılır. Testler: `test:peer-assign` (eşik/kota/bozuk tarih) + `test:peer-assign-integration` (20 günlük atama yükseltilir, hemen ikinci tarama 0 gönderir, dryRun göndermez). SINIR: kurum RADPEER konferans/toplantı iş akışı yok; hatırlatma **e-posta şablonu** ayrı değil, atama bildirimiyle aynı gövdeyi kullanır.",
    action: "Örneklenen raporu ikinci okuyucuya ata + bildirim gönder; RADPEER konferans/toplantı kaydı.",
  },
  {
    id: "d-ambient", category: "report", title: "Ambient dokümantasyon + yapılandırılmış makrolar",
    status: "kismi", priority: "P2", effort: "M",
    market: ["Nuance", "Rad AI"],
    ours: "**Bu sürümde eklendi:** rapor düzenleme ekranında 14 hazır makro (teknik/bulgu/öneri; RadReport benzeri cümle blokları) + Türkçe Web Speech dikte. Ambient tıbbi sözlük/otomatik konuşmadan metne çevrim yok.",
    action: "Konuşmadan yapılandırılmış metin üretimi; Radlex/ACR ile eşleştirilmiş makro sözlüğü.",
  },
  {
    id: "d-icd", category: "report", title: "ICD-10 / ACR Appropriateness ve kodlama desteği",
    status: "kismi", priority: "P3", effort: "S",
    market: ["RadPal"],
    ours: "src/lib/icd10.ts: 28 kayıtlık bulgu→ICD-10 yaklaşık eşleme (hekim onayı zorunlu etiketiyle) ve 10 kurala dayalı istem uygunluğu puanı (1–9, ACR tarzı). Rapor düzenleme ekranında önerileri listeler, basıldıkça izlenim satırına 'ICD-10: kod — tanı' ekler; klinik bilgiden uygunluk notu gösterir. Öneriler kesin kodlama değildir.",
    action: "Kurum kodlama veritabanı ve ACR Appropriateness tam tablo; elektronik istem formundan çekilen endikasyonla otomatik puanlama.",
  },
  {
    id: "d-patient-letter", category: "report", title: "Hasta dostu sonuç mektubu (çok dilli)",
    status: "var", priority: "P3", effort: "S",
    market: ["Rad AI"],
    ours: "**Çalışıyor:** Rapor ekranı → «💬 Hasta mektubu». `src/lib/patientLetter.ts` hekimin onayladığı rapordan **TR/EN/DE** dillerinde, **sade/standart** okuma düzeyinde şablon tabanlı mektup üretir; sade düzeyde tıbbi terimler günlük karşılıklarıyla değiştirilir (nodül → küçük yumru, efüzyon → sıvı birikmesi, malign → kötü huylu olabilecek…). Uzun metinler cümle sınırında kısaltılır, tarih seçilen dilin biçimine çevrilir; mektup **yazdırılabilir/PDF**, panoya kopyalanabilir. Rapor onaylı değilse mektup **TASLAK** olarak işaretlenir ve yazdırma kilitlenir; sorumluluk notu ve «hekiminize başvurun» ilkesi her dilde sabittir. 39 test (üç dil, sadeleştirme, tarih biçimi, kısaltma, boş alan yedekleri, taslak uyarısı) + SSR duman testi. SINIR: e-posta/SMS ile gönderim ve hasta portalı entegrasyonu yok (kurum sağlayıcısına bağlı); dil seti TR/EN/DE ile sınırlı.",
    action: "Kurumsal: e-posta/SMS gönderimi, hasta portalı entegrasyonu ve ek diller (çeviri onayı).",
  },
  {
    id: "r-style-cite", category: "report", title: "Üretken AI'da hekim üslubu öğrenme + kesit alıntısı",
    status: "kismi", priority: "P2", effort: "M",
    market: ["Rad AI", "RadPal"],
    ours: "LLM taslak var; üslup öğrenimi ve alıntı yok.",
    action: "Gönüllü düzeltmelerden stil öğrenimi; çıktıda kesit referansları.",
  },
  {
    id: "e-stow", category: "workflow", title: "PACS'a geri gönderme: STOW-RS / C-STORE (SR, KO, anonim DICOM)",
    status: "kismi", priority: "P1", effort: "M",
    market: ["Weasis", "OHIF"],
    ours: "`/api/pacs/stow` tek uçtan dört nesne türü: **SR** (yalnız onaylı rapor → DICOM Basic Text SR), **KO** (anahtar kesitler), **PR** (GSPS sunum durumu) ve **anonim seri**. KO/PR'de kesit UID'leri önce QIDO-RS ile PACS'te doğrulanır; anonim gönderimde baytlar TARAYICIDA sıfırdan üretilir (kimlik/özel etiket/orijinal UID taşımaz), sunucu örnek sayısı + toplam boyut + DICM imzasını yeniden denetler (`stowPayload.ts`), her gönderim denetime yazılır (pacs.send_anon / _partial). **Yeni — seçimli gönderme diyaloğu:** dışa aktarma menüsü «PACS'e gönder (STOW)…» tek diyalogda nesne türünü (KO / PR / anonim seri) ve anonim gönderimde **kesit aralığını** (1 tabanlı kapalı, seri parçası) seçtirir; istemde dilimler `subSeriesForRange` ile kesilir (piksel + kesit konumu + SOP UID birlikte, dilim 1'den numaralanır, SliceLocation korunur), sunucu bildirilen aralığın kesit sayısının gelen örnek sayısına **bire bir eşitliğini** zorunlu kılar (`parseAnonSelection` + `selectionInstanceCountError`) — seçim dışı/eksik örnek PACS'e iletilmez; seçim denetime yazılır (`pacs.send_anon` audit'inde `selection: {from,to,total}`). **Bu sürümde eklendi — C-STORE (DIMSE) köprüsü:** DIMSE TCP/PDU yığını Node içinde olmadığı için **sözleşme + köprü süreci** yaklaşımı benimsendi. `src/lib/cstore.ts` (saf karar çekirdeği): DIMSE C-STORE **durum kodu sözleşmesi** (0x0000 başarı, 0x0101 eşleşme yok, 0x0102-0x0105 geçici, 0x0801 attribute hatası), **yeniden deneme politikası** (içerik reddi yeniden denemEZ; ağ/zaman aşımı/5xx/0x0901 yeniden denebilir), backoff (30 sn × 2^n, 1 saat doygun), sha256+sopUid dedupe, ilerleme/hata raporu gerçek durumlar üzerinden. `src/lib/server/cstoreRepo.ts` + `/api/pacs/cstore` kuyruk ögelerini (**şifreli payload**) tutar; köprü sürecinin (dcm4che `cstore-scu`) DIMSE sonuç raporunu işler; `scripts/cstore-bridge.ts` (`npm run cstore:bridge`) manifest → kuyruk + rapor uygular. Testler: `tests/cstore.test.ts` (63 assert; gerçek DICOM baytları `dicomWrite` ile üretilip sha256/boyut doğrulanır, durum kodu sınıflandırma + backoff + tur + rapor gerçek kararlar üzerinden). SR gönderimi bilinçli olarak bu diyalogda değil — onaylı rapor ekranından yapılır.",
    action: "Gerçek DIMSE C-STORE ağ geçidi (dcm4che cstore-scu kurulumu + AET/port); KO/PR için PACS tarafında kapsam (App konseyi kararıyla) değerlendirilmeli. Adaptör hattı sahte köprüyle hazır (`CSTORE_BRIDGE_URL`, `npm run integrations:check`).",
  },
  {
    id: "e-wado-frame", category: "workflow", title: "WADO-RS URI + kare/bulk (frame-level) getirme",
    status: "kismi", priority: "P1", effort: "S",
    market: ["OHIF", "Weasis"],
    ours: "Instance bazlı WADO + **yeni:** kare düzeyinde getirme — `wadoFrames()` (`.../instances/{sop}/frames/1,2,3`), çok parçalı yanıtın TÜM parçalarını çıkaran `parseAllMultipart()`, `/api/pacs/frames?studyUid=…&seriesUid=…&sopUid=…&frames=1,2,3` (tek kare `raw=1` ile doğrudan ikili; her getirme denetime yazılır). İstemcide LRU kare önbelleği (`FrameCache`, 240 kare), grup istekleri ve ±2 ön getirme penceresi (`wadoClient.ts`). **Yeni — metadata+BulkDataURI (OHIF uyumu):** `/api/pacs/metadata` örnek metadata'sını döndürür; PixelData'sı BulkDataURI olan sunucularda piksel baytları `/api/pacs/bulkdata` vekilinden indirilir. Vekil yalnız yapılandırılan PACS host'una (qidoRoot/wadoRoot) istek yapar — SSRF koruması (şema/host/port/userinfo/fragment denetimi, `isAllowedBulkdataUri`); her indirme denetime yazılır (`pacs.retrieve_bulkdata`). İstemci yardımcısı `wadoClient.fetchPixelData()` (inline-binary çözülür, bulkdata vekil üzerinden; `tests/bulkdata.test.ts` gerçek HTTP). **Yeni — metadata-first ilk kare önizleme:** PACS listesinde «👁» düğmesi yalnız 1 kare getirir (`/api/pacs/instances` → `/api/pacs/metadata` → `/api/pacs/frames?raw=1`); MONOCHROME1/2 · 8/16 bit · işaretli 12-bit BitsStored (işaret uzantısı) · slope/intercept · modality WL/WW ya da min/max yedeği; sıkıştırılmış aktarım ve RGB/palet açık reddedilir (`pacsPreview.ts`, `tests/pacs-preview.test.ts`). **Tam lazy-pixel görüntüleyici (MPR/cine dahil) süreci:** Adım 1 tamamlandı — QIDO includefield ile InstanceNumber/IPP/kalınlık/Rows/Columns/PixelSpacing (0028,0030) tek sorguda alınır (strict PACS'lerde eski 2 alanla geriye uyumlu), `parseQidoInstances` (`server/pacs.ts`), `lazySeries.ts`: seri gruplama, z→InstanceNumber→ham sıra sıralaması, sıfır-Int16Array iskelet tahsisi + 2 GiB bellek tavanı + açık hatalar (`tests/lazy-series.test.ts`). **Adım 2 (görüntüleyiciye bağlama) da tamamlandı:** `openPacs` (Workstation) artık önce QIDO listesini çeker; çalışmanın en büyük serisi için iskelet kurulur, görüntü **indirme bitmeden** sıfır dizilerle açılır (`skeletonToSeriesData`), pikseller 4'lü eşzamanlı dalgalar hâlinde yerinde doldurulur (`fillSkeletonSlice`; Int16 yerinde `.set()`, Uint16/Float32 slot değiştirme, boyut uyuşmazlığında dokunulmaz). İndirme sürerken HUD'da «◉ Kesitler indiriliyor — X/N» rozeti gösterilir; GPU pencereleme ve komşu-kesit ön-işlemesi indirme bitene kadar kapalı (doku önbelleği bayat kalmaması için), CPU taban önbellek anahtarına `lazyPending` dahildir. Ölçüm/anotasyon, cine, MPR, segmentasyon, nodül takibi, nükleer/TIC/akciğer/MSK analizi, anahtar kesit, PNG/Anonim DICOM ve dışa aktarım menüsünün tümü `lazyPending > 0` iken toast ile kilitlidir. **Yeni — çok serili çalışmada tüm seriler için iskelet:** `planLazySkeletons` (`lazySeries.ts`) serileri büyükten küçüğe planlar, **bellek tavanını toplam üzerinden** uygular ve iskeleti kurulamayan seriyi gerekçesiyle `skipped` olarak raporlar (sessiz eksik seri yok); Workstation tüm iskeletleri açar, SOP→(seri, kesit) eşlemesiyle tek dalga akışında doldurur ve rozetleri seri bazında günceller. Yalnız **hiçbir** iskelet kurulamazsa (Rows/Columns yok, bellek tavanı) eski kademeli tam indirme yoluna düşer. MPR/cine lazy seride kapalıdır (eksik kesitlerle ölçüm/hacim yanıltıcı). Birim testler: `tests/lazy-fill.test.ts` (18 senaryo). **Yeni — çok kareli (multi-frame) örnekler iskelete bağlandı:** NumberOfFrames (0028,0008) QIDO `includefield` ile alınır (`parseQidoInstances`), iskelet **kare** sayısı kadar kesit tahsis eder (`frameRanges`/`totalFrameCount`), tek WADO indirmesi kendi aralığını `fillSkeletonFrames` ile doldurur; kare sırası korunur, kare sayısı yanlışsa yalnız sığan kısım yazılır ve kalan «uyumsuz» sayılır, telemetry `pending` kare üzerinden güncellenir, ilerleme rozeti kesit (kare) sayar. Bellek tavanı da kare üzerinden uygulanır (bozuk bir NumberOfFrames tüm belleği tüketmez; 10000 kare üstü kırpılır). **SINIR:** sıkıştırılmış aktarımlı örnekler tam indirme + codec yolundan geçer (kare bazlı WADO yolu sıkıştırılmamış veride kullanılır); eksik kesitler siyah görünür; PACS zinciri CI `pacs-e2e` işinde gerçek Orthanc'a karşı doğrulanır (`test:pacs-lazy`: STOW→QIDO(includefield parse)→iskelet→WADO→fillSkeletonSlice; iş `continue-on-error` — birleştirme engeli değildir, sonuç pacs-e2e günlüğünden görülür); tarayıcı içi lazy açılış hâlâ gerçek PACS'ta elle doğrulanmalı (gerçek PACS); sıkıştırılmış aktarım/kayıpsız codec hâlâ instance WADO'dan tam indirme yolunu kullanır; MPR/cine çalışma zamanında lazy modda KAPALI.",
    action: "Kalan: sıkıştırılmış aktarımlı (J2K/JPEG) çok kareli örneklerin gerçek PACS'te uçtan uca doğrulanması; MPR/cine lazy modda kapalı tutuluyor — «dolan kesitlerle» kısmi analiz ancak ölçüm güvenliği kanıtlanırsa açılabilir.",
  },
  {
    id: "e-hl7-mwl", category: "workflow", title: "HL7 v2 MLLP alıcısı + Modality Worklist (MWL)",
    status: "kismi", priority: "P1", effort: "L",
    market: ["Aidoc", "PowerScribe", "MedDream"],
    ours: "`scripts/hl7-mllp-server.ts` + `src/lib/hl7.ts` — MLLP/TCP dinleyici ORM^O01/ORU^R01 mesajını ayrıştırıp `/api/his/orders`'a çevirir ve ACK verir (`npm run hl7:mllp`). Modality Worklist: `src/lib/mwl.ts` (DICOM JSON → worklist ögesi, Implicit VR LE okuyucu, süzme/sıralama/özet, öge → çalışma eşlemesi), `pacs.ts` `fetchMwl()`, `/api/his/mwl` ve `scripts/mwl-cfind-proxy.ts` (`npm run mwl:cfind`). **Bu sürümde eklendi — MPPS + ADT + çoklu AET:** (1) `src/lib/mpps.ts` N-CREATE/N-SET **DICOM JSON sözleşmesi** üretir/okur (durum, bitiş zamanı, Scheduled Step Attributes Sequence, üretilen seriler; COMPLETED için bitiş saati, DISCONTINUED için gerekçe zorunlu), `/api/his/mpps` olayı çalışmaya uygular (`IN PROGRESS → okunuyor`, `COMPLETED → bekliyor`, `DISCONTINUED` çalışma açmaz; **onaylı çalışma geri alınmaz**, yinelenen bildirim yazılmaz) ve `scripts/mpps-bridge.ts` (`npm run mpps:bridge`) ağ geçidi olayını iletir. (2) `src/lib/hl7Adt.ts` + `/api/his/adt`: **A08/A31** hasta güncellemesi (boş alan yazılmaz — ad silinmez), **A40/A41** birleştirme (MRG-1 eski kimlikler → PID-3 hedef; MRG-3 hesap numarası kimlik sanılmaz; eski kimlikler `legacy_patient_ids`'te emekliye ayrılır) ve şifreli hasta kimliğinde **çözerek** tam eşleşme (SQL `WHERE` şifreli alanda 0 satır döner — sessiz eşleşmeme hatası önlenir). (3) **Çoklu AET yönlendirme:** `PACS_AET_ROUTES` (`CT1=url,CT;MR1=url;*=url,US`) → AE+modality, AE, joker eşleşmesi; kural yoksa varsayılan PACS ve görünür gerekçe. `tests/hl7-adt.test.ts` (49 assert) + `tests/mpps.test.ts` (50 assert; MPPS yükü Implicit VR LE baytlara yazılıp `mwl.ts` okuyucusuyla geri okunur). KALAN: gerçek DIMSE (C-FIND/N-CREATE/N-SET) TCP yığını Node içinde değil, köprü sürecinde (dcm4che `findscu`/`mpps-scu`).",
    action: "Köprü sürecinin kurum ağ geçidine bağlanması (AET/port/TS seçimi kurumda); RIS'ten otomatik sipariş çekme; A08 sonrası açık çalışma oturumlarının canlı yenilenmesi.",
  },
  {
    id: "e-fhir-in", category: "workflow", title: "FHIR girişi: ServiceRequest/ImagingStudy çekici",
    status: "kismi", priority: "P2", effort: "M",
    market: ["OHIF", "Microsoft Fabric"],
    ours: "**Bu sürümde eklendi — FHIR girişi:** `src/lib/fhirIn.ts` ServiceRequest/ImagingStudy (FHIR R4) → sipariş sözleşmesi ayrıştırır (identifier → hasta kimliği, code → modalite/vücut bölgesi, Bundle/tek kaynak/birleştirme kabulı); **eksik bilgi reddedilerek** tahmin edilmez (bilinmeyen modalite kodu, geçersiz tarih atılır, UID olmayan ImagingStudy reddedilir). `src/lib/server/fhirRepo.ts` + `/api/his/fhir` (POST push Bundle, GET `?pull=ServiceRequest|ImagingStudy` çekim, PUT yapılandırma) çalışma kayıtlarına **`fhir` kaynaklı** yazılır — HL7/MWL/MPPS ile aynı `upsertStudy` köprüsü; `scripts/fhir-pull.ts` (`npm run fhir:pull`) Bearer/Basic token ile periyodik çekim köprüsüdür. Testler: `tests/fhir-in.test.ts` (48 assert; ham FHIR JSON → ayrıştırma + mock fetch ile gerçek çekim/push akışı). **Çıktı olarak FHIR DR** (`src/lib/fhir.ts`) zaten vardı. KALAN: tam OAuth (Authorization Code/PKCE) akışı kurum tarafında; ImagingStudy'den WADO seri eşlemesi ek modül (kurumun DICOMweb'i WADO-RS'yi zaten konuşuyor).",
    action: "Kurum FHIR sunucusunun tam OAuth akışı (client-credentials/PKCE) ve ImagingStudy → WADO-RS seri eşlemesi; ServiceRequest'ten ImagingStudy'ye bağlanan replika.",
  },
  {
    id: "f-prefs", category: "workflow", title: "Kullanıcı başına tercihler sunucuda (layout, preset, kısayol)",
    status: "kismi", priority: "P2", effort: "S",
    market: ["RadiAnt", "OHIF"],
    ours: "`/tercihler` + `/api/profile/preferences` (beyaz-listeli GET/PATCH/DELETE): tema, açılış düzeni, pencere ön ayarı ve klavye kısayolları. **Yeni — iki katman:** hesap kopyası (cihazlar arası) + cihaz kopyası (`localStorage`, `src/lib/prefsStore.ts`); sunucu yoksa cihaz kopyası kullanılır ve hangi kaynaktan okunduğu yazılır. **Statik demoda `/tercihler` artık açılıyor** (404 idi): sayfa Pages derlemesinde demo sarmalayıcıyla üretilir, `/api/profile/preferences` tarayıcı içinde karşılanır, seçimler kalıcıdır (`tests/prefs-store.test.ts`). Kısayol tuşları hesaba değil tarayıcıya bağlıdır.",
    action: "Kısayolların da hesaba bağlanması; kurum düzeyinde varsayılan politika (yönetici belirler).",
  },
  {
    id: "f-tat", category: "workflow", title: "Turnaround/istatistik panosu (TAT, onay süresi, bulgu/adet)",
    status: "var", priority: "P2", effort: "M",
    market: ["Aidoc", "Viz.ai"],
    ours: "`/api/reports/stats` + Yönetim > İş akışı: toplam/onaylanan, durum ve modalite dağılımı, ortalama/medyan/p90 TAT, eski taslak ve hekim kırılımı. **Yeni:** **haftalık TAT trendi** (`weeklyTrend`, 8 hafta, onaylanma tarihine göre, boş haftalar dahil) + **modalite süzgeci**, **hedef TAT eşiği** (varsayılan 24 sa, panelden değiştirilebilir; ≤hedef içinde, ≤1,25×hedef sınırda, üstü hedef dışı) ve otomatik **uyarılar**: hedefi aşan hafta, önceki haftaya göre %25'ten fazla yavaşlama, bayat taslak. Panelde çubuk grafik + kesikli hedef çizgisi (`?targetHours=`/`?modality=` parametreleri; `src/lib/workflowStats.ts`, 37 test).",
    action: "Kurumsal: modalite bazlı ayrı hedefler ve e-posta/Slack raporu (sağlayıcı kurumda).",
  },
  {
    id: "f-batch", category: "workflow", title: "Toplu/arka plan içe aktarma kuyruğu",
    status: "kismi", priority: "P2", effort: "M",
    market: ["OHIF", "Weasis"],
    ours: "**Bu sürümde eklendi — arka plan kuyruğu:** Klasör/seri toplu içe aktarma (tarayıcı) çalışıyor; buna **arka plan kuyruğu** eklendi. `src/lib/batchImport.ts` kuyruğun saf karar çekirdeği: öge durum makinesi (pending/processing/done/failed), **hata sınıflandırma** (geçersiz DICOM/içerik reddi yeniden denemEZ; ağ/zaman aşımı/5xx/429 yeniden denebilir), **backoff** (20 sn × 2ⁿ, 10 dk doygun), dedupe (sha+isim) ve **ilerleme/hata raporu** gerçek durumlar üzerinden hesaplanır (tahmin yok). `src/lib/server/batchImportRepo.ts` + `/api/ingest/batch` kuyruk ögelerini (şifreli baytlar + meta veri) tutar; `scripts/batch-worker.ts` (`npm run batch:worker`) gerçek `dicom-parser` ile DICOM doğrulayarak tur çalıştırır ve **hata raporu CSV** üretir. Testler: `tests/batch-import.test.ts` (46 assert; gerçek Explicit VR LE DICOM baytları `dicomWrite` ile üretilip `dicom-parser` ile parse edilir, backoff/tur/hata raporu gerçek kararlar üzerinden). **Yeni — turlu planlama (`planBatchRoundDetailed`, `test:batch-round` 27 assert):** tur **adet + bayt** bütçesiyle planlanır; due-failed ögeler kendi içinde FIFO olarak pending'lerden önce gelir, `cursorId` imleci turlar arasında sürer ve sona gelince başa döner; tek başına bütçeyi aşan dosya **tek başına** işlenir (kuyruk kilitlenmez) ve `oversized` olarak işaretlenir; tur sonucu `bytes/deferred/truncatedBy/nextCursor` döner. Worker `BATCH_MAX_BYTES` veya `--max-bytes=` ile sınırı alır ve tur özetini yazar; `GET /api/ingest/batch?plan=1&limit=&maxBytes=` **durum değiştirmeden** sıradaki turu önizler (öge payload'ı dönmez). KALAN: gerçek PACS/STOW kuyruğu birleştirmesi ve worker pod dağıtımı (kurum altyapısı).",
    action: "Çok büyük klasörler için tur parçalama + worker pod çalıştırma; gerçek PACS STOW kuyruğu birleştirmesi.",
  },
  {
    id: "f-share", category: "workflow", title: "Süreli paylaşım bağlantısı + watermark + denetim (rapor + anonim görüntü)",
    status: "kismi", priority: "P2", effort: "M",
    market: ["RadiAnt", "Weasis"],
    ours: "`share_links` tablosu + `/api/shares` (GET/POST), `/api/shares/{token}` (DELETE) ve herkese açık `/paylas/{token}` sayfası (filigranlı salt okunur rapor özeti + anahtar kesitler). Süre seçimi (24/72/168/720 saat), kapatılabilir, her erişim sayaç + denetim kaydı üretir. Yönetim → **Paylaşım** sekmesi bağlantıları listeler/kapatır. **Yeni (f-share):** süreli paylaşım artık **görüntü** de taşır — Dışa aktar ▾ → *Anonim kesit paylaş*: seçilen aralık pencere/seviyeyle **anonim JPEG** olarak üretilir (en fazla 24 kesit, ≤1024 px, ≤6 MB, uzun aralıkta eşit aralıklı örnekleme), nesne deposunda tutulur ve `/api/share/{token}/image/{n}` ucundan `image/jpeg` + `no-store` ile servis edilir. Ham DICOM gönderilmez, hasta kimliği yakılmaz, ölçüm/AI çizimi paylaşılmaz; kapatma/süre dolumu blob'u **siler**. **Alıcı doğrulaması (f-share):** bağlantı oluştururken isteğe bağlı **6 haneli erişim kodu** verilebilir; kod yalnız scrypt özeti olarak saklanır (`src/lib/server/shareAccess.ts`), düz metin hiç yazılmaz. Kodlu bağlantıda sayfa, JSON ucu ve **her görüntü karesi** token'a özgü HttpOnly + SameSite=Lax imzalı çerez ister (`shareGate`); çerez bağlantıdan uzun yaşamaz, yük çerez yokken **üretilmez** ve erişim sayacı artmaz. 5 yanlış denemede 15 dakika kilit (`Retry-After`) uygulanır, denemeler denetime yazılır (`share.unlock`/`share.unlock_fail`). Bağlantı listesinde kodlu bağlantı «🔒 kodlu» olarak işaretlenir; özet/sayaçlar API yanıtına konmaz. **Yeni — QR kod + görüntü paylaşımında erişim kodu alanı:** görüntü paylaşım diyaloğu artık isteğe bağlı **6 haneli kodu** doğrudan alır (istemci aynı kuralla doğrular; sunucu reddederse mesaj görünür) ve bağlantı oluştuktan sonra **QR kod** üretir (`qrcode`, tarayıcıda; dış servise URL gitmez). QR **yalnız bağlantıyı** taşır — kod kareye gömülmez, ayrı kanaldan iletilir; sonuçta kod büyük ve uyarılı gösterilir (`src/lib/shareLink.ts`, `test:share-link` 8 assert; kodun QR metnine girmediği testlidir). Kod verilmemişse «bağlantıyı bilen herkes açar» açıkça yazılır. QR kartı (`ShareQrCard`) **rapor bağlantısında da** kullanılır: onaylı rapor ekranında bağlantı oluşturunca kod ve QR birlikte gösterilir (kod yine kareye gömülmez). Kalan: indirme/zoom engeli yalnız tarayıcı düzeyinde (ekran görüntüsü alınabilir) ve bağlantı başına farklı kod politikası yoktur.",
    action: "**Yeni — kurum politikası (`src/lib/sharePolicy.ts`, `test:share-policy` 30 assert):** Yönetim → Paylaşım «Kurum politikası» kartından erişim kodu **zorunlu** kılınabilir ve geçerlilik süresine tavan (24/72/168/720 saat) konabilir. Politika `share.policy` ayarında tutulur, yazımı doğrulanır (geçersiz süre **reddedilir**, sessiz kırpma yok) ve denetime yalnız bayraklarla yazılır. `/api/shares` politikayı **sunucuda** uygular: kodsuz istek `400 kod-zorunlu`, tavan aşımı `400 sure-politika`. SINIR: politika yalnız **yeni** bağlantıları kapsar (mevcutlar geriye dönük kapatılmaz), kod 6 haneli **tek faktördür** (kimlik doğrulaması değil) ve indirme/zoom engeli yalnız tarayıcı düzeyindedir. KALAN: ölçüm imleci paylaşımında yok.",
  },
  {
    id: "f-kimlik-rbac", category: "trust", title: "Kullanıcı hesapları, rol denetimi (RBAC) ve iki faktörlü doğrulama",
    status: "kismi", priority: "P0", effort: "M",
    market: ["Tüm kurumsal ürünler"],
    ours: "AUTH_MODE=hesap ile scrypt parola, imzalı oturum, TOTP/MFA ve rol bazlı authorize() aktif. **Yeni:** oturum listesi/iptali (kullanıcı kendi, yönetici tümü), «bu cihaz dışındakileri kapat» ve hatalı giriş kilidi (5 hata/15 dk → 429) uygulandı; oturum kimliği veritabanında SHA-256 özetiyle saklanır. **Eklenen:** SSO/OIDC oturum devralma (PKCE + ID token doğrulama, yerel hesap eşlemesi; otomatik hesap açılmaz) ve sahte sağlayıcının oturum açmaması (`tests/oidc-sso.test.ts`). **Yeni — alan düzeyi rol matrisi (`src/lib/fieldAccess.ts`):** aynı satırı gören roller farklı alanları görür — hasta adı teknisyende baş harf (`A. K.`), hasta no/accession son 4 hane, yaş gizli; yönetici/radyolog tam; kurum herkese açık, tarih misafirde yıl. Maskeleme **sunucuda** `GET /api/studies` yanıtında uygulanır (istemciye tam değer gitmez); arama da yalnız görünür alanlarda yapılır (tam adla arama kimlik doğrulama kanalına dönüşmez). `test:field-access`. **Parola sıfırlama:** tek kullanımlık, özetlenmiş jeton + tüm oturumların iptali; kullanıcı kendi parolasını değiştirebilir, yönetici bağlantı üretir veya parola atar (atamada hedefin oturumları iptal edilir). **Yeni — rol → izin matrisi (`src/lib/rbac.ts`) ve uç denetimi:** izinler tek kaynakta (yönetici tümü; radyolog rapor yazma/imza/paylaşma; teknisyen yalnız çalışma durumu/ölçüm/iş listesi/aktarım — rapor ve yönetim izni yok); bilinmeyen rol boş izin alır. `tests/rbac.test.ts` 93 uç dosyasını tarar: yönetim önekleri yalnız `['yonetici']`, teknisyen yalnız MWL, public/machine uçlar gerekçeli listede, rapor alt kaynakları satır düzeyi `reportAccessFor` uygular; FHIR dışa aktarımı ve imza/ek/geri yükleme uçlarındaki **satır matrisi boşluğu kapatıldı**, KVKK başvuru ucu teknisyene kapatıldı. **Yeni — `arator` (araştırmacı) rolü:** salt okunur, yalnız `study.read` + `report.read`; yazma/imzalama/atama/ölçüm/PACS yok. Satır düzeyinde yalnız kendisine atanmış çalışmanın raporu; alan düzeyinde hasta adı/no/yaş maskeli (kurum tam, tarih yıl). Rol listesi belirtilmemiş yazma uçlarında merkezî salt-okunur kapısı 403 verir (`server/auth.ts`); IdP ataması `OIDC_VIEWER_GROUPS` + `OIDC_ROLE_SYNC=1` ile. Kalan: hekim profili çoklu üyelik eşleme (SAML köprüsü kurumsal); ham DICOMweb uçlarında alan maskelemesi kapatıldı. **Yeni — ham DICOMweb maskelemesi (`src/lib/dicomwebMask.ts`):** `/api/pacs/studies` (QIDO-RS) ve `/api/pacs/metadata` (WADO-RS) yanıtları sunucuda, `fieldAccess` matrisinin **tek kaynağıyla** maskelenir — arayüzde «A. Y.» gören teknisyen ham yanıttan tam adı okuyamaz; adres/telefon/anne adı hiçbir rolde dönmez, hekim adı alt rollere baş harf; UID'ler görüntüleme zinciri için korunur, maskeleme denetim kaydına yalnız etiket **adlarıyla** yazılır (`tests/dicomweb-mask.test.ts`). **Yeni — çoklu üyelik (`src/lib/membership.ts` + `server/membershipRepo.ts`):** tek kullanıcı → birden çok kurum/rol (`user_memberships`); etkin kurum oturumda (`user_sessions.active_org`) tutulur ve `authorize()` **etkin üyeliğin rolünü** kullanır — yönetici bir kurumda araştırmacı olabilir, tek `users.role` alanı artık tek başına yetki vermez. Kullanıcı yalnız **üye olduğu** kuruma geçebilir (403), üyelikten çıkılınca taban role dönülür (kilitlenme yok, yetki artmaz). IdP eşlemesi `SSO_MEMBERSHIP_PREFIX` ile `<önek>:<kurum>:<rol>` (OIDC `groups` iddiası + LDAP grupları, kaynak `oidc`/`ldap`); eşleşmeyen gruplar girişi engellemez, yalnız sayı denetime yazılır. Yönetici ataması `/api/users` PATCH (`membership` / `membershipRemove`) üzerinden; arayüzde Profil → «Kurum üyelikleri» seçicisi. Şema çalışma anında `CREATE TABLE IF NOT EXISTS` ile açılır (yükseltmede ayrı adım yok); kısıtlı DB'de üyelik kapalı sayılır ve tek kurumlu kurulum aynen çalışır (`tests/membership.test.ts`). **Yeni — kurum (tenant) izolasyonu (`src/lib/tenant.ts`, `server/tenantRepo.ts`, `TENANT_ISOLATION=org`, varsayılan kapalı):** `studies.org` satır düzeyi kurum bağı (çalışma anında eklenir, indeksli). Kapsam oturumun etkin üyeliğinden gelir; kurumu boş eski satırlar `TENANT_FALLBACK=atanmamis|hicbiri` ile yönetilir. **Kapsanan okuma/yazma:** çalışma listesi, triage kuyruğu, çalışma dosyaları + dosya yükleme (başka kurum → 404, varlık sızdırmaz), rapor listesi/tek rapor (satır matrisinin üstüne kurum koşulu), PACS STOW gönderimi, canlı akış (`/api/ingest/feed`), `analyze`/`multi-analyze` (başka kurumun çalışmasına triyaj/uyarı yazılamaz), `GET/PUT /api/state` (ek açıklama/anahtar görüntü), `/api/notifications` (liste + kapanış döngüsü işlemleri; boş UID'li sistem bildirimleri görünür), `POST /api/shadow`, `POST /api/studies`, DICOMweb ve HBYS (`/api/his/orders`) alımı (`INGEST_ORG`), kapanış defteri dışa aktarımı ve **MPPS/DIMSE köprüsü** (izolasyon açıkken `INGEST_ORG` zorunlu; tanımsızsa olay uygulanmaz — fail-closed). Erişim kararı **fail-closed**: kurum sorgusu hata verirse erişim reddedilir; aynı UID başka kurumdaysa yazma 409 ile durur. Yeni çalışma etkin kuruma yazılır, mevcut kurum sessizce değişmez. `tests/tenant.test.ts` (politika + DB filtresi + sahiplenme kuralı). **Bakım kapsamı (`src/lib/maintenanceScope.ts`):** `purge-drafts`, `encrypt-legacy` ve `/api/privacy/retention` etkin kurumla sınırlı; etkin kurum yoksa 403 (fail-closed); sistem geneli çalıştırma `?scope=global` + `TENANT_ALLOW_GLOBAL_MAINTENANCE=1` ister. `GET /api/admin/status` kapsamı `scope` bloğunda bildirir. `tests/maintenance-scope.test.ts`. **Şema düzeyi bütünlük (`server/tenantIntegrity.ts`):** `reports.org` çalışmasından türetilir (BEFORE INSERT/UPDATE trigger) ve `reports_org_study_fk` bileşik yabancı anahtarı `(org, study_id) → studies(org, id)` başka kurumun çalışmasına bağlı rapor satırını **veritabanında** reddeder (uygulama filtresi unutulsa bile; Postgres 23503); çalışma kurumu değişirse satır `ON UPDATE CASCADE` ile taşınır, eski (org boş) satırlar açılışta backfill edilir. `drizzle-kit push` şemada tanımlı olmayan kısıtları düşürdüğü için kurulum **açılışta** (`src/instrumentation.ts`) yeniden yapılır; durum Yönetim → Sistem sağlığı «Kurum bütünlüğü (şema)» satırında canlı katalog sorgusuyla gösterilir (eksik/tutarsız → kritik, okunamaz → uyarı). `tests/tenant-integrity.test.ts`, `docs/KURUM_IZOLASYONU.md`. **Bağlantı düzeyi kapsam (RLS hazırlığı, `server/tenantContext.ts`):** kapsam `AsyncLocalStorage` ile taşınır; havuzdan alınan bağlantıya `app.org`/`app.mode`/`app.include_unassigned` yazılır (kapsam değişmediyse tekrar yazılmaz, kapsam bitince boşaltılır). `GET /api/studies`, `purge-drafts`/`encrypt-legacy` ve `privacy/retention` artık kapsam içinde çalışır; kapsamsız sorgular sayılır ve Yönetim → Sistem sağlığı «Kurum kapsamı (bağlantı GUC'u)» satırında **uyarı** olarak görünür (RLS açılmadan önce sıfıra inmeli). Paylaşılan durum `globalThis` üzerinde (Next/Turbopack rota başına modülü ayrı örnekleyebiliyor — canlı sunucuda ölçüldü) ve panelde canlı sonda kapsamı yazıp `current_setting('app.org')` ile geri okur. Politika (RLS) hâlâ yok. `tests/tenant-guc.test.ts`. **Sınır:** tek DB + satır filtresi (şema/DB ayrımı veya **RLS** değil — kısıtlar *yazmayı* korur, `SELECT` hâlâ uygulama filtresine bağlı); zamanlanmış sistem defteri/e-posta işleri sistem geneli; anahtar rotasyonu tanım gereği global; `studyUid` hâlâ global benzersiz.",
    action: "Kalan: kurum başına şema/DB veya RLS seçeneği (RLS için bağlantı başına kapsam GUC'u + tüm depolama katmanının kapsamda çalıştırılması gerekir), `studyUid` çakışmasının kurum içine alınması (şu an global benzersiz + çakışmada 409), sistem defteri/e-posta zamanlayıcısının kurum bazlı çalıştırılması ve SAML köprüsü (kurumsal).",
  },
  {
    id: "g-webhard", category: "trust", title: "Web hardening: CSP, X-Frame-Options, CSRF, rate limiting",
    status: "var", priority: "P1", effort: "S",
    market: ["Kurumsal standart"],
    ours: "**Bu sürümde tamamlandı:** statik başlıklar (nosniff, Referrer-Policy, COOP/CORP, Permissions-Policy, no-store) + `src/proxy.ts` içinde **nonce tabanlı CSP** (`strict-dynamic`, `object-src none`, `frame-ancestors self`, `wasm-unsafe-eval`), `X-Frame-Options: SAMEORIGIN`, CSP ihlal rapor ucu (`/api/csp-report` → denetim + SIEM). **Hız sınırı:** `RateLimiter`/`RateStore` (kayan pencere, IP/kullanıcı anahtarı, sınıfa göre 10–600 istek/dk, `429` + `Retry-After`, `AV_RATE_LIMIT=off`). **Paylaşılan sayaç gerçekten devrede:** `REDIS_URL` varsa proxy sayaçları `RedisRateStore`'dan okur — daha önce proxy her zaman kendi bellek sayacını kullanıyordu, yani çok örnekli kurulumda gerçek sınır ≈ limit × örnek sayısıydı ve bu hiçbir yerde görünmüyordu. Ağ deposu yavaşlarsa kısa zaman aşımıyla **fail-open**; sonuç gizlenmez (`X-RateLimit-Shared: 0`, Sağlık ekranında FAIL-OPEN). Her yanıtta `X-RateLimit-Limit/Remaining/Shared`. Sınıf eşleşmesi düzeltildi: `POST /api/shares/<token>` artık `write` (120/dk) sınıfında — kelime sınırı yüzünden gevşek `api` sınırına düşüyordu. **CSRF:** Origin/Referer/Sec-Fetch-Site + `av_csrf` ↔ `x-csrf-token` çift gönderim; istemci `apiFetch` sarmalayıcısı (403 `needsCsrfToken` → bir kez yeniden dene). Testler: `test:webhard`, `test:webhard-shared`, `test:ratestore`, `test:rate-limit-proxy`.",
    action: "Kalan: Redis Cluster/Sentinel topolojisi ve CSP raporlarının toplu (batch) alımı — ölçek işi, tek sunuculu hedefte gerekmez."
  },
  {
    id: "g-audit-export", category: "trust", title: "Denetim dışa aktarımı (Syslog/CEF/JSON) + uzun vadeli arşiv",
    status: "kismi", priority: "P2", effort: "M",
    market: ["Aidoc", "Viz.ai"],
    ours: "**Bu sürümde eklendi:** `/api/audit/export?format=json|jsonl|cef` (yonetici only, zincir dogrulamali), `AUDIT_SYSLOG_HOST` ile UDP CEF ve `AUDIT_SIEM_URL` ile imzali (HMAC) HTTP teslimati — outbox kuyrugu + ustel yeniden deneme; kuyruk durumu yonetici ekraninda izlenir/elle bosaltilir. **Yeni — şifreli arşiv + saklama politikası:** `src/lib/auditArchivePlan.ts` saf çekirdek (`retentionConfig`: `AUDIT_RETENTION_DAYS` yoksa politika **kapalı** — varsayılan yok, sessiz veri kaybı olmaz; `cutoffIso`, `isExpired`, `selectForArchive` yalnız **bitişik en eski bloğu** seçer, zincir bozuksa **hiçbir şey taşınmaz**) + `src/lib/server/auditArchive.ts` yürütücü. Arşiv dosyası **AES-256-GCM** ile şifrelenir (`encryptBuffer`), yanına **HMAC-SHA256 imzalı manifesto** yazılır (`count/firstId/lastId/prevHash/lastHash/cipherSha256`); imza anahtarı `AUDIT_ARCHIVE_KEY` yoksa ana halkadan türetilir. Doğrulama (GET `/api/audit/archive/verify`) imzayı, şifre çözmeyi, içerik SHA-256`sını ve satır zincirini **yeniden üretir** — kurcalanan dosya/manifesto reddedilir. Uçlar: `GET /api/audit/archive` (politika + son arşivler + depolama), `POST` (elle koşu; `audit.archive`) ve `POST /api/audit/archive/sweep` (Bearer `CRON_SECRET`, `audit.archive_auto`); `npm run audit-archive [-- --until-done]` zamanlayıcı betiği. Yönetim → Sağlık `archive` alanını ve politika tanımsızsa uyarıyı gösterir; Yönetim → Denetim ekranında arşiv kartı (koşu + doğrula). Saklama politikasının fiziksel silme kısmı **bilinçli olarak yok**: denetim tablosu DB tetikleyicisiyle UPDATE/DELETE işlemlerine kapalı (değiştirilemezlik); arşiv kopyalar, silme DB tarafında (partisyon/bakım penceresi) uygulanır. Test: `npm run test:audit-archive` (68 assert, saf + sözleşme) + `test:audit-archive-e2e` (27 assert, gerçek AES + dosya sistemi + kurcalama).",
    action: "Kalan: arşivin kurum log collector/uzun vadeli WORM/S3 Object Lock deposuna aktarımı; fiziksel saklama silmesi DB partisyonuyla kurumda uygulanır.",
  },
  {
    id: "g-supplychain", category: "trust", title: "Tedarik zinciri: CodeQL, SBOM, imzalı derleme (SLSA), dependency review",
    status: "kismi", priority: "P1", effort: "M",
    market: ["Tüm kurumsal ürünler"],
    ours: "CodeQL (JS/TS, security-and-quality), Dependabot ve PR dependency-review yapılandırması var. Dependency Graph etkinleştirildi; PR #21 üzerinde dependency-review adımı başarıyla çalıştı ve SBOM API erişimi doğrulandı. Bu PR bağımlılık değişikliği içermediğinden güvenlik açığı tespiti ayrıca sınanmadı. **Diğer işler:** `sbom.yml` artık CycloneDX 1.6 SBOM + kaynak arşivi + `SHA256SUMS` üretir ve **SLSA v1 derleme kökenini** GitHub OIDC ile imzalar (`actions/attest-build-provenance`, `gh attestation verify` ile üretimden hemen sonra doğrulanır). `scripts/supplychain.mjs` bağımsız doğrulayıcı: özet eşleşmesi, SBOM biçimi (purl/lisans), kanıtın `subject[].digest.sha256` bağlantısı — `npm run test:supplychain`. `supplychain-verify.yml` yayınlanan varlıkları indirip yeniden denetler.",
    action: "Bağımlılık değişikliği içeren güvenli bir PR ile denetim çıktısını doğrula; SBOM imzalama ve kurumsal HSM değerlendirilmeli.",
  },
  {
    id: "g-backup-dr", category: "trust", title: "Yedek/geri yükleme/DR + nesne depolama adaptörü (S3/MinIO)",
    status: "kismi", priority: "P1", effort: "L",
    market: ["OHIF", "Weasis"],
    ours: "**Bu sürümde eklendi:** `src/lib/storageAdapter.ts` — `StorageAdapter` arayüzü (`put/get/delete/list`), `FsStorage` (atomik yazma, path traversal koruması) ve `S3Storage` (AWS SigV4 elle imzalanır; AWS/MinIO/R2/Wasabi, resmî test vektörüyle doğrulandı). Etkin arka uç `src/lib/server/storage.ts`: ayar → `S3_*` ortam değişkenleri → yerel disk; yükleme/indirme uçları adaptörden geçer (doğrudan `fs` yok). Yedek: `createManifest`/`verifyManifest`/`planRestore` + `/api/admin/backup` (manifest indirme, doğrulama, idempotent geri yükleme; tümü `backup.*` denetim kaydı). Test: `npm run test:backupdr`. **Yeni — DR tatbikatı:** `/api/admin/backup/drill` (POST) manifestteki **her dosyanın özetini yeniden hesaplar**, depo listesiyle karşılaştırır (eksik/fazla), isteğe bağlı **geri yükleme provası** yazar-geri okur ve özeti doğrular; çözücü yoksa açık içerik doğrulanamaz → `cozulemedi` (sessiz başarı yok), fazla dosya **silinmez**, sonuç `drill.last` + `backup.drill` denetimine yazılır. Hazırlık eşikleri (`drReadiness`) ve Yönetim → **Yedekleme & DR** sekmesi (durum, eksik dosya tablosu, prova sonucu) eklendi. Test: `npm run test:backup-drill`. **Yeni — zamanlanmış şifreli DB yedeği:** `npm run backup:run` `pg_dump` + `pg_restore --list` doğrulaması yapar, kayıtlı dosya manifestini ekler, dump ve manifesti DATA anahtarından ayrı `BACKUP_ENCRYPTION_KEY` ile AES-256-GCM şifreleyip etkin depoya yazar; `backup.scheduled` denetim kaydı oluşturur. Kurtarma `npm run backup:decrypt` ile doğrulamadan geçer. Test: `npm run test:backup-run`. `S3Storage.put` per-object SigV4 Object Lock başlıklarını destekler; `backup:run` S3 depoda `S3_BACKUP_OBJECT_LOCK_DAYS` + `S3_BACKUP_OBJECT_LOCK_MODE` yoksa durur, Object Lock etkin değilse S3 PUT başarısız olur. `FsStorage` kilit seçeneğini açıkça reddeder. Test: `test:backupdr`.",
    action: "Üretim bucket'ında Versioning/Object Lock + s3:PutObjectRetention yetkisini doğrula; geri yükleme tatbikatını kurum DR defterine aktar.",
  },
  {
    id: "g-kms", category: "trust", title: "KMS/anahtar rotasyonu (otomatik rotation, eski anahtarla çöz/yeniyle şifrele)",
    status: "kismi", priority: "P1", effort: "M",
    market: ["Aidoc", "Viz.ai"],
    ours: "**Bu sürümde tamamlandı:** anahtar halkası (`DATA_ENCRYPTION_KEYS`, en sağdaki yazar) ve anahtar kimlikli şifreli biçim (`enc:v2:<kid>:…`); v1 kayıtlar halkadan okunur. **Rotasyon yürütmesi TEK yoldan** (`src/lib/server/keyRotationRun.ts`): yönetim paneli (`POST /api/admin/keyring`), **zamanlanmış uç** (`POST /api/admin/keyring/rotate-sweep`, sabit zamanlı Bearer `CRON_SECRET`; demo modunda oturum yolu kapalı) ve cron betiği (`npm run key-rotate -- --until-done [--direct]`) aynı fonksiyonu çağırır — rotasyon artık birinin düğmeye basmasına bağlı değil. **Kapsam boşluğu kapatıldı:** `app_settings.value` de yeniden şifreleniyor (önce rotasyon planına hiç girmiyordu; eski anahtarlar atıldıktan sonra ayar satırları okunamaz kalabilirdi). Çözülemeyen tek kayıt rotasyonu **DURDURUR** (anahtar kaybı sinyali) ve betik 1 ile çıkar; yarım rotasyon veri kaybına yol açmaz çünkü her kayıt kendi anahtar kimliğini taşır. Her çalıştırma denetime düşer (`security.key_rotate`, `security.key_rotate_auto`, `security.rotation_blocked`). Test: `test:kms` + `test:key-rotate` (gerçek PostgreSQL, iki anahtarlı halka).",
    action: "Kalan: harici KMS/Vault'tan imzalı anahtar sarmalama (anahtarın uygulamaya açık gelmemesi)."
  },
  {
    id: "g-metrics", category: "trust", title: "Gözlem: Prometheus metrik, yapılandırılabilir log, readiness/liveness ayrımı",
    status: "kismi", priority: "P2", effort: "M",
    market: ["Tüm kurumsal ürünler"],
    ours: "**Bu sürümde tamamlandı:** `/api/metrics` (Prometheus metin, opsiyonel Bearer), liveness/readiness ayrımı (`/api/health/live`, `/api/health/ready`) ve Yönetim → Sağlık sekmesi (`/api/admin/health`: ortam denetimleri + metrik tablosu + hız sınırı deposu durumu; sır değeri yanıta yazılmaz). **Yapılandırılabilir günlük:** `LOG_LEVEL` (hareketli/bilgi/uyari/hata/sessiz; İngilizce adlar da kabul) ve `LOG_FORMAT` (metin/json). Uyarı/hata **stderr**'e, diğerleri **stdout**'a yazılır (journald ayrımı); satır sonları ve kontrol karakterleri temizlenir (günlük enjeksiyonu), uzun mesaj kırpılır. Tanınmayan seviye sessizce yutulmaz: `bilgi`ye düşer ve Sağlık ekranında uyarı olarak listelenir. Sunucu kodundaki `console.*` çağrıları günlükçüye taşındı (proxy Edge çalışma zamanı istisnası, belgeli). Test: `test:logging`.",
    action: "Kalan: Grafana panosu örneği ve günlük toplayıcı (Loki) örnek yapılandırması — belgeleye işi."
  },
  {
    id: "i-mobile", category: "trust", title: "Mobil/PWA + çevrimdışı okuma",
    status: "kismi", priority: "P2", effort: "M",
    market: ["OHIF", "Weasis"],
    ours: "PWA: public/manifest.webmanifest (tr-TR, standalone, 192/512 simge), layout viewport/themeColor/appleWebApp ve ServiceWorkerRegister. public/sw.js yalnızca statik varlıkları (_next/static, /wasm, /codecs, /icons, **/kilavuz**) önbelleğe alır; /api ve /paylas hiç önbelleğe girmez, çevrimdışıda hasta verisi gösterilmez (public/offline.html). Viewport'ta dokunmatik (touchAction none) var. **Yeni — çevrimdışı çalışma listesi:** `src/lib/offlineWorklist.ts` saf çekirdek + `tests/offline-worklist.test.ts` (35 assert): kopya **varsayılan kapalı**, cihaz başına opt-in (`av_offline_worklist_on:<kullanıcı>`); yalnız filtresiz listeden en çok 200 satır ve **maskeli** meta veri (ad baş harf, hasta no son 2 hane; görüntü, rapor metni, kurum ve çalışma UID'si saklanmaz), 24 saat TTL, bozuk/eski kayıt reddi; sunucuya/PACS'a yazılmaz. Modalda anahtar, kayıt zamanı + «kopyayı sil», çevrimdışıyken «📴 çevrimdışı kopya» şeridi ve salt-okunur tablo (açma/atama/paylaşım yok). `logoutWithSso` çıkışta cihazdaki tüm kopyaları siler. **Dokunmatik:** çalışma listesinde sekmeler/düğmeler ≥36 px hedef, arama alanı tam genişlik, dar ekranda Tarih (<sm) ile Atanan/Rapor (<md) kolonları gizlenir. Kalan: kaydırmalı düzen seçici, bölgesel yazı tipi/kontrast ölçeği (mevcut `hc` teması tüm sayfalarda).",
    action: "Kalan: kaydırmalı düzen seçici ve bölgesel yazı tipi/kontrast ölçeği. Çevrimdışı kopya yalnız maskeli meta veridir; çevrimdışıyken görüntü/rapor açılamaz, 24 saatlik pencere cihaz saatiyle denetlenir ve kopya paylaşılan cihazda KVKK kapsamında kişisel veri sayılır.",
  },
  {
    id: "i-a11y", category: "trust", title: "Erişilebilirlik: WCAG, klavye taraması, ekran okuyucu etiketleri, yüksek kontrast",
    status: "kismi", priority: "P2", effort: "M",
    market: ["OHIF", "Weasis"],
    ours: "**Klavye/odak:** global `:focus-visible` halkası (fare odağında çizilmez), «İçeriğe geç» bağlantısı (`#viewer-main` ana bölgeye atlar), panellerde `role=\"dialog\"` + `aria-modal` + `aria-label` ve **Escape ile kapatma** (`useEscapeKey`); `aria-live` bildirim bölgesi mevcut. **Odak tuzağı:** `src/lib/focusTrap.ts` saf çekirdek (sekme sırası, Tab/Shift+Tab döngüsü, pozitif tabindex, gizli/pasif/`aria-hidden` öğelerin dışlanması) + `useFocusTrap` kancası; 14 panelin tamamı, rapor penceresi, onay diyaloğu, segment düzenleyici, çalışma listesi/PACS önizlemesi ve dışa aktarma diyalogları tuzağa alındı; kapanışta odak açan öğeye döner, iç içe diyaloglarda Tab olayı üst katmana sızmaz. **İsimler:** yalnız simge içeren düğmelerin hepsi `aria-label`/`title` taşır. **Kontrast:** `src/lib/a11y.ts` WCAG 2.1 kontrast matematiği (bağıl parlaklık, oran, AA/AAA eşikleri) ve arayüz paleti denetimi — `npm run test:a11y` (28 test). Etiket rengi `slate-500` zemin üzerinde 4,03:1 olduğu için **yüksek kontrast teması** (`.hc`: ikincil metinler ≥4,5:1) ve araç çubuğunda «◐ Kontrast» düğmesi eklendi (tercih cihazda saklanır, tüm sayfalarda uygulanır). **Hareket:** `prefers-reduced-motion` ile animasyon/geçişler kapatılır. **Kaynak denetimi:** `npm run test:focus-trap` TypeScript AST ile her diyaloğun `aria-modal` + erişilebilir adı olduğunu, diyalog bileşenlerinin tuzağı kurduğunu ve isimsiz simge düğmesi kalmadığını doğrular. **Yeni — arka plan `inert`:** `useFocusTrap` açık diyalogları kaydeder ve diyalog açıkken **ata zinciri dışındaki** kardeş dalları `inert` + `aria-hidden=\"true\"` yapar (desteklemeyen tarayıcı için yedek); iç içe diyaloglar küme tabanlı sayılır ve kapanışta önceki değerler **aynen** geri yazılır (başka katmanın gizlemesi ezilmez), `script/style/link/meta` gibi kaynak etiketlerine dokunulmaz. **Yeni — gerçek tarayıcı (Playwright/Chromium) doğrulaması (`tests/a11y-modal.cjs`, `npm run test:a11y-browser`, CI `ui-tests`):** «Hakkında» paneli açıkken (1) `role=dialog`/`aria-modal`, (2) odağın diyaloğa taşınması, (3) arka planın `inert` olması — **açan düğme dâhil** (ekran okuyucu sanal imleci arka içeriğe ulaşamaz), (4) Tab × 12 ve Shift+Tab × 6 sonrası odağın diyalog içinde kalması, (5) Escape ile kapanışta `inert` temizlenmesi ve odağın açan öğeye dönmesi, (6) ikinci açılışta durum sızmaması. KALAN: NVDA/VoiceOver ile ekran okuyucu oturumu (betik `inert` erişilebilirlik ağacından dışlanmasını doğrular, ekran okuyucu konuşmasını değil).",
    action: "Kalan: NVDA/VoiceOver ile ekran okuyucu oturumu (kurumda); odak tuzağı + `inert` etkisi artık gerçek Chromium ile CI ui-tests içinde doğrulanıyor (test:a11y-browser).",
  },
  {
    id: "i-i18n", category: "trust", title: "Arayüz çevirisi (TR/EN ve diğer diller)",
    status: "kismi", priority: "P2", effort: "M",
    market: ["OHIF", "Weasis"],
    ours: "**Yanlış bilinen:** arayüz çok dilli. 83 dilin **tam çeviri paketi** (`src/i18n/<kod>.json`, `en` ile anahtar birebir; `npm run test:i18n`), `LanguageMenu` (RTL desteği; çevrilen katman **arayüz kromu**: üst çubuk, durum şeridi ve ~30 ortak düğme — piksellerin tamamı değil) ve ISO 639-3'ün **7.027 canlı dili**ni listeleyen katalog seçici; çevirisi olmayan dil İngilizce yedeğiyle çalışır. Hasta mektubu **TR/EN/DE**, hasta sözlüğü dile bağlı. **Açık:** rapor gövdesi/taslak metinleri ve uzun modal içerikleri hâlâ yalnız Türkçe; otomatik/makine çevirisi bilinçli olarak yayımlanmıyor (`docs/CEVIRI_KATKI.md`).",
    action: "Rapor gövdesi + uzun içeriklerin çevirisi (tıbbi metin hekim/kurum onayından geçmeli); yeni diller için katkı akışı `npm run i18n:new`.",
  },
  {
    id: "h-label", category: "workflow", title: "Etiketleme/annotasyon platformu (fırça, sikayet, ekip)",
    status: "kismi", priority: "P2", effort: "L",
    market: ["3D Slicer", "MONAI Label"],
    ours: "**Kısmen:** Tek kişilik etiketleme + filigranlı salt okunur paylaşım var (F5). Eksik: ekip içi ortak etiket/akış bloğu, işaretleme/statü ve hakim radiology platformu.",
    action: "Etiket tablosu + versiyon; ekip paylaşımı.",
  },
  {
    id: "h-cohort", category: "workflow", title: "Kohort oluşturma / de-id pipeline / veri kuruluşu",
    status: "kismi", priority: "P2", effort: "L",
    market: ["3D Slicer", "MONAI"],
    ours: "Anonim DICOM export var; indeks/kohort yok.",
    action: "Kohort tablosu + dışa aktarım; büyük veri için streaming.",
  },
  {
    id: "h-model-eval", category: "ai", title: "Model eğitim/değerlendirme hook'u + model kayıt defteri",
    status: "kismi", priority: "P2", effort: "L",
    market: ["MONAI", "Aidoc"],
    ours: "ai-worker'da validate*.py betikleri var. **Yeni — toplu değerlendirme API'si:** `POST /api/ai/evaluate` (yönetici) kayıt defterindeki bir model için skor/etiket listesini kabul eder; ROC-AUC (Mann-Whitney, bağlar ortalama sıra), 0.3/0.5/0.7 eşik tablosu (duyarlılık/özgüllük/PPV/NPV/F1), Brier skoru ve ECE (10 bin, `modelOps.ts`) hesaplar; sonuçlar `model.evaluate` denetim kaydına yazılır, n≥20 ise kayıt defteri notuna `[EVAL …]` satırı EKlenir (mevcut not korunur, 500 karakter sınırı). n<20 ise karta yazılmaz, rapora uyarı eklenir. Çıkarımın kendisi bu uçta çalışmaz (ai-worker/Workstation üretir). Dürüst sınır: örneklem-içi metrik, dış doğrulama YOK, CI kayıt defterine bağlı değil.",
    action: "CI'ya evaluate adımını bağlamak; dış kohort doğrulaması ve alt grup analizi (kurumsal).",
  },
];

type Patch = Partial<Pick<GapItem, "status" | "ours" | "action" | "priority">>;
/** Son güncelleme: yapılanlar gerçek testlerle doğrulandı; "kismi" olanların sınırı `ours` alanında yazılı. */
/**
 * SONRADAN GÜNCELLENEN SATIRLAR — **buradaki metin kazanır** (BASE_ITEMS'in üzerine
 * yazılır). Bir özelliği güncellerken satırın `ours`/`action` metnini **BU blokta**
 * güncelleyin; yalnız BASE_ITEMS'i düzenlerseniz canlı tablo eski metni göstermeye
 * devam eder (2026-11-25'te altı satırda bu sessiz hata oluştu). Koruma:
 * `tests/gap-patch-drift.test.ts` — yama taban metni budayamaz ve bilinen yanlış
 * iddialar geri gelemez. Aynı satırı iki yerde tutmak yerine tek yerde tutmayı
 * tercih edin: güncel metin BASE_ITEMS'te ayrıntılıysa buradaki kısa yamayı silin.
 */
const PATCHES: Record<string, Patch> = {
  "f-prefs": { status: "kismi", ours: "`/api/profile/preferences` + `/tercihler`: tema, açılış düzeni ve pencere ön ayarı iki katmanda (hesap + `localStorage`); hangi kaynaktan okunduğu yazılır. **Yeni — kısayollar hesaba bağlandı:** atamalar `user_preferences` içinde `shortcuts` anahtarıyla saklanır; `GET` yanıtı `shortcuts` + `shortcutsSource` taşır, `PATCH {shortcuts}` **kısmi** yamadır (yalnız gönderilen eylem değişir). Sunucu doğrular: bilinmeyen eylem yok sayılır, tuşlar normalize edilip eylem başına 4 tuşla sınırlanır, **çakışan tuş 409** ile reddedilir ve **yazılmaz** (sessiz «ilk eylem kazanır» hesaba taşınmaz), boş liste «eylem kapalı» demektir, yalnız tema yaması atamaları silmez, `DELETE` sıfırlar. Panel iki katmanı birlikte yazar (cihaz her zaman, hesap girişliyse) ve kaynağı gösterir; denetim `profile.shortcuts` (yalnız atama değerleri). **Yeni — tüm eylemler atanabilir + kurum kilidi + canlı uygulama:** katalog 6 → **12 eyleme** çıktı (renk ters çevirme, görünümü sıfırlama, yakınlaştır/uzaklaştır, sonraki/önceki seri eklendi; varsayılan harita çakışmasız, `test:shortcuts`). Kurum politikası artık `{ shortcuts, locked }` saklar: **kilitli eylemin tuşu** her kullanıcıda kurum değerinden gelir, kişisel kayıt onu ezemez (`effectiveShortcuts` + `applyShortcutLock`); yok sayılan kişisel atama yanıtta `lockedIgnored`, profilde `shortcutsLocked` ve denetimde raporlanır (sessiz yutma yok). Kilitli ama **tuşsuz** eylem 400 döner; bilinmeyen eylem kilidi 400. Görüntüleyici etkin haritayı açılışta ve sekmeye dönüşte `/api/profile/preferences`'tan alır — politika ve kilit **canlı** uygulanır, sunucuya ulaşılamazsa cihaz kopyası kullanılır (çevrimdışı tuşsuz kalmaz). Yönetim panelinde eylem başına «kilitle» kutusu, Tercihler'de kilitli alanlar 🔒 ile kapalı. Kanıt: `test:org-shortcut-policy` (79 doğrulama: kilit çözümleme, eski kayıt uyumu, kilit matrisi, yok sayılan atama) + `test:org-shortcut-policy-integration` (tuşsuz eylem reddi, kilitli eylemi kişisel kaydın ezememesi + raporlanması, kilit kalkınca geçerlilik) + `test:shortcuts` (12 eylem). Kanıt: `test:prefs-shortcuts` (29 doğrulama) + `test:prefs-shortcuts-integration` (gerçek PostgreSQL: 401, 400×4, kısmi kayıt, okuma, **409 + yazılmadı**, tema koruması, eylem kapatma, kullanıcı ayrımı, DELETE). **Yeni — kurum düzeyi varsayılan politika:** yönetici **Yönetim → Kurum politikası**'nda etkin kurumun varsayılan kısayol haritasını tanımlar (`org_preference_policies`, `(org,key)` benzersiz; açılışta `CREATE TABLE IF NOT EXISTS`). Katman sırası **kişisel kayıt > kurum politikası > yerleşik varsayılan**; `GET /api/profile/preferences` etkin haritayı, `shortcutsSource` (`hesap`|`kurum`|`varsayilan`) ve `shortcutsPolicy` alanlarını döner. `GET/PATCH/DELETE /api/admin/preferences/shortcuts` yalnız yöneticiye açıktır; kısmi yama, bilinmeyen eylem yok sayılır, eylem başına 4 tuş, **çakışma 409 ve yazılmaz**, politika silme kişisel kayıtları silmez; denetim `admin.shortcut_policy` (eylem adları + sayaç, tuş içeriği yok). Politika **kilit değildir** (kullanıcı kişisel atamasıyla ezer). Kanıt: `test:org-shortcut-policy` (44) + `test:org-shortcut-policy-integration` (gerçek PostgreSQL: 401/403, org A≠B, 400/409 + yazılmadı, kişisel öncelik, silme, denetim). Sınır: atama hâlâ altı görüntüleyici eylemiyle sınırlı, açık görüntüleyici yeniden açılmadan yeni tuşu kullanmaz ve politika kurum **kilidi** değildir.", action: "Kalan: tema/erişilebilirlik ön ayarlarının (yazı tipi ölçeği, bölgesel kontrast) da kurum politikasına bağlanması. Görüntüleyicinin 12 eylemi atanabilir, kurum kilidi ve canlı uygulama bu sürümde tamamlandı." },
  "f-codec": { status: "var", priority: "P2", ours: "RLE, JPEG 2000, HTJ2K, JPEG-LS, JPEG Lossless, JPEG Baseline, 12-bit JPEG Extended, Deflated ve Big Endian okunuyor; her biri gerçek dosyayla (pydicom/DCMTK referansı) doğrulandı. 12-bit JPEG için alınan çözücüdeki +15 seviye kayması hatası düzeltildi. JPEG-XL görüntü olarak çözülmüyor; rapor ekranında açıkça bildiriliyor. (MPEG video, kare düzeyinde kod çözmez — oynatma f-objects'ta: Blob + <video>.)", action: "JPEG-XL desteği; gerçek PACS verisiyle geniş kapsamlı test." },
  "f-uncompressed": { status: "var", ours: "Implicit/Explicit LE ve Explicit BE okunuyor ve doğrulandı; bit maskeleme, işaretli/işaretsiz, Rescale uygulanıyor." },
  "f-open": { status: "var", ours: "Klasör (alt dizinler), ZIP, sürükle-bırak, her uzantı, başlıksız ham DICOM, sunucu depolaması ve PACS (DICOMweb) ile açılır." },
  "f-objects": { status: "var", priority: "P2", ours: "DICOM Yapısal Raporlar (SR - TID ağaç yapısı ve ölçümler), Encapsulated PDF (belge görüntüleyici ve indirme), 12-Derivasyonlu EKG dalga formu (kalibre pembe kağıt ve kaliper ölçüm aracı), DICOM Katmanları (6000-601e), GSPS okuma **ve yazma** (pencere/döndürme/çevirme + anotasyon grafik katmanı) ve DICOM Key Object Selection tam desteklenir. **Yeni — video oynatma:** MPEG-2 (1.2.840.10008.1.2.4.100/.101), MPEG-4 AVC/H.264 (…102–105) ve HEVC/H.265 (…106/.107) nesneleri video akışı olarak oynatılır: payload fragment'ları birleştirilip Blob URL ile <video> öğesinde oynatılır; oynatma tarayıcı codec'ine bağlıdır (MPEG-2/HEVC çoğu tarayıcıda çözülemez — bu durumda indirme düğmesiyle yerel oynatıcı önerilir). Fixture: tests/fixtures/video/video-h264.dcm + tests/dicom-video.test.ts. **Yeni — XA/US çok kareli akışın canlı kabulü (STOW-RS):** `POST /api/dicomweb/studies` (başlık `x-api-key` = `INGEST_API_KEY`, gövde `multipart/related`; parça ≤ 40 MB, istek ≤ 64 örnek / 300 MB) örnekleri DICM imzası + zorunlu UID etiketleriyle doğrulayıp **şifreli** depoya yazar (`dicom.ingest` denetim kaydı) ve application/dicom+json yanıt döner (00081199/00081198, kod 272). Workstation'da Worklistten açılan XA/US çalışmasında **○ Canlı XA/US** düğmesi açılınca `/api/ingest/feed` ~2 sn'de bir yoklanır; gelen örnekler çekilip açık seriye `mergeSeriesData` ile ard arda eklenir (seri id'si, anotasyonlar ve kesit imleci korunur). Dürüst sınırlar: **DIMSE C-STORE DEĞİLDİR** (AE başlığı/C-ECHO yok; DIMSE gereken kurumlar Orthanc/dcm4chee gibi ağ geçidi kullanmalı); modalite tarafında gönderim yapılandırması gerekir; uçtan uca canlı modalite olmadan doğrulanmadı (doğrulama saf birleştirme/doğrulama testlerine dayanır — `tests/dicom-ingest.test.ts`). **Yeni — GSPS güncelleme akışı:** `buildUpdatedPresentationState(baseGsps, …)` eski PR'ın grafik/metin/katman nesnelerini koruyarak yeni pencere/anlatma birleştirir; yeni SOP Instance UID üretir ve eski instance'a not içinde referans verir; referans kesit bu PR'ın sopUids'inde olmayan eski öğeler atlanır, aynı geometri + katman tekilleştirilir (`tests/gsps-update.test.ts`). **Kalan:** DIMSE C-STORE ucu." },
  "v-geo": { ours: "Zoom, pan, döndür, çevir, cine (kare hızı ayarlı, 2–30 fps kaydırıcı), tam ekran. **Yeni — özelleştirilebilir kısayollar:** `src/lib/shortcuts.ts` (tuş normalleştirme, eylem başına en çok 4 tuş, çakışma bildirimi, bozuk kayıtta varsayılana dönüş) + Tercihler sayfasında düzenleme; varsayılanlar R/H/V/K ve ok tuşları (`tests/shortcuts.test.ts`, 28 assert).", action: "Kalan: tüm görüntüleyici eylemlerinin (zoom/pan/ölçüm araçları) atanabilir olması — kısayollar hesaba bağlandı (bkz. f-prefs)." },
  "v-compare": { status: "var", ours: "Çok panelde seri karşılaştırma; ImagePositionPatient'a göre anatomik konum senkronu (konum yoksa oransal yedek); önceki çalışma sunucudan yan panelde açılır. **Yeni — Görünüm kilidi (zoom/pan paylaşımı):** ‘Görünüm’ düğmesi açıkken ana panel ile referans paneli yakınlaştırma ve kaydırmayı paylaşır; iki tarafta da değiştirilebilir (RefPanel→onViewSync→Workstation), ‘1:1’ düğmesi görünümü sıfırlar, paylaşılan kesit senkronuyla (‘Senkron’) birlikte çalışır (tests/ui-smoke.test.tsx). **Yeni — düğmesiz oto hizalama + döndürme:** önceki seri karşılaştırma panelinde seçilince hizalama **otomatik** çalışır (varsayılan açık, ‘Oto’ ile kapatılır; otomatik yol 192, manuel yol 384 px’e indirgenmiş görüntüde ~0,3–0,7 sn). `estimateAlignment` artık **küçük düzlem içi döndürmeyi** de kestirir (±12°, 3° adım; `angleDeg`) ve Viewport bu açıyı yalnız görüntü katmanına uygular; sonuç notunda «döndürme ±x°» yazar, güven eşiği (NCC ≥ 0,55) korunur (`tests/registration.test.ts`: döndürme geri kazanımı, `searchAngle:false`, çalışma boyutu sınırı) ve oto tetikleyicisi/kablolama statik kontratla sabitlenir. Sınır: elastik/deformable kayıt ve 3B hacim hizalaması yoktur; döndürme telafisi görseldir, işaretleme koordinatlarını değiştirmez." , action: "Kalan: elastik/deformable kayıt ve 3B hacim hizalaması; büyük açı farklarında kesit senkronu düzlem dışına çıkar." },
  "v-hanging": { status: "var", priority: "P1", ours: "1×1, 1×2, 2×1, 2×2, 1×3, 3×1, 2×3, 3×2 düzenler + modalite/bölgeye göre otomatik sistem protokolleri + görsel Kullanıcı Tanımlı Asma Protokolü Editörü (oluşturma, düzenleme, silme, JSON içe/dışa aktarma ve tek tıkla uygulama) tam çalışır durumda." },
  "v-mpr": { status: "var", ours: "Ortogonal MPR (axial/koronal/sagittal) + OBLİK MPR: üç eksende serbest eğim/dönüş, kalın kesit (Ort./MIP/MinIP). Oblik düzlem mm uzayında örneklenir (küre testinde alan hatası <%1). **Yeni — kavisli (curved) MPR:** ‘MPR → Kavisli MPR’ sekmesinde aksiyel kesit üzerinde merkez hattı noktaları işaretlenir (damar/omurga seyri; farklı kesitlerde eklenen noktalar tek hatta eklenir); Catmull-Rom splini yay uzunluğuna göre eşit örneklenir, paralel taşıma çerçevesiyle bükülmesiz düzleştirilir, trilinear takip örneklemesi yapılır (`src/lib/curvedMpr.ts`; sentetik çeyrek-tüp hacminde yay 24,7/25,1 mm, merkez-kenar kontrastı 722/0 HU, tests/curved-mpr.test.ts). Yanal yarı genişlik (5–60 mm) ve kalın kesit (Ort./MIP) ayarlanabilir.", action: "Kalan: merkez hattının ölçüm/rapor akışına aktarımı. **Yeni — oblik düzlem çizgisi:** ‘Oblik çizgisi’ anahtarı açıkken aksiyel/koronal/sagital panellerde oblik düzlemin kesişim çizgisi (lime) gösterilir; hasta uzayındaki afin panel çerçevesiyle düzlem denkleminin kesişimi uç dikdörtgene kırpılır (src/lib/obliqueLine.ts; tests/oblique-line.test.ts — sıfır dönmede aksiyelde null, X/Y eğiminde yatay/dikey, genel eğimde denklemi sağlayan kırpılmış uçlar; ObliquePanel kontrollü `rot` prop'una bağlandı)." },
  "v-xref": { status: "var", ours: "panelRegistry + planes::sliceIndexAtPoint: 'İmleç' aracıyla tıklanan nokta hasta koordinatına (IPP/IOP) çevrilir ve aynı Frame of Reference'i paylaşan diğer panellerin en yakın kesidine geri çağırma ile atlanır; kaynak panel de kilitlenmez. Çapraz referans/localizer çizgileri mevcut. Yalnızca aynı çerçeve geçerlidir (farklı hasta/çerçeve sessizce atlanır).", action: "—" },
  "v-perf": { status: "kismi", ours: "Üç katmanlı hızlandırma var. (1) **GPU pencereleme** (`src/lib/gpuWindow.ts` + Viewport): ≥1 MP gri kesitlerde doku bir kez WebGL2'ye yüklenir (Int16→R16I, Uint16→R16UI, Float32→R32F — hepsi kayıpsız), WL/WW/invert yalnız uniform güncellemesi olur; shader `windowToRGBA`+`buildWindowLUT` ile birebir aynı gri seviyeyi verir (tests/gpu-window.test.ts: 84 kombinasyonda 0 fark), bağlam kaybı/doku sınırı/renkli seride sessizce CPU'ya döner. (2) **Tek geçişli LUT** (`src/lib/window.ts`): 512²'de ~3.4→1.8 ms, 4096²'de ~230→105 ms. (3) **Komşu kesit ön-işleme**: ±2 kesit boş zamanda `baseCache`'e (6 tuval, ≤2 MP kapısı). (4) **Web Worker ile pencereleme (yeni)**: `src/lib/windowWorker.ts` — LUT uygulaması (piksel→RGBA) kendi kendine yeterli Blob worker'da yapılır, `putImageData` ana iş parçacığında kalır; worker yoksa/başarısızsa (CSP, eski tarayıcı, SSR) sessizce eşzamanlı yola düşer. Worker kaynağı ile `windowToRGBA` arasındaki **bit eşdeğerliği** `tests/window-worker.test.ts` içinde `node:vm` ile doğrulanır (5 WL/WW/invert kombinasyonu + float32 + uç değer/NaN). (5) **Kademeli (streaming) PACS yükleme (yeni)**: `src/lib/streamLoad.ts` — kesitler geometrik dalgalarla (ilk 12, ×4, en çok 4 dalga) ve sınırlı eşzamanlılıkla (4) getirilir; ilk dalga gelir gelmez çalışma açılır, kalan kesitler arka planda sürer (seri kimliği korunur, listede kopya oluşmaz). Her kesit en fazla bir kez istenir, tek kesit hatası tüm çalışmayı düşürmez (başarısızlar sayılır ve bildirilir; yarıdan fazlası gelmezse açık hata), iptalde yeni istek başlatılmaz. `tests/stream-load.test.ts`: 32 assert. (6) **Piksel çözme Web Worker'da (yeni)**: `src/lib/pixelDecode.ts` + `src/lib/pixelWorker.ts` — sıkıştırılmamış gri (8/16 bit, tek örnek) çerçevelerin çözülmesi (bayt→örnek, endian, Bits Stored maskesi/işaret, Rescale Slope/Intercept, Int16/Uint16/Float32 paketleme) kendi kendine yeterli Blob worker'da yapılır; worker yoksa/başarısızsa eşzamanlı yola düşer. Bit eşdeğerliği `tests/pixel-worker.test.ts` (26 assert, `node:vm`) ile, seri düzeyi doğruluk `tests/gray-decode-e2e.test.ts` (12 assert: slope/intercept, 12 bit maske, işaret, çok kare sırası) ile sabitlendi. (7) **Doku atlası (TEXTURE_2D_ARRAY) (yeni)**: `src/lib/gpuAtlas.ts` + `gpuWindow.ts` — çok kesitli/kareli gri serilerde kesitler tek dizi dokusunun katmanlarına yerleşir; kaydırmada atlasta duran kesit **yeniden yüklenmez** (LRU tahliye). Katman sayısı cihaz sınırıyla (`MAX_ARRAY_TEXTURE_LAYERS`) ve 256 MB bellek bütçesiyle sınırlanır, gerekçesi arayüz/tanılama için metin olarak tutulur. `tests/gpu-atlas.test.ts` (37 assert): katman planı, LRU sırası, sahte (kayıt tutan) GL ile «gereksiz yükleme yok» sözleşmesi (64 kesitlik taramada 64 yükleme, geri dönüşte 8 isabet/0 yükleme) ve atlas shader metni. Atlas yolunda herhangi bir GL hatası olursa kalıcı olarak kapanır ve tek doku yolu kullanılır. MPR ayırımsız döngüyle 2–3×, 3B hacim GPU'da. (8) **Kapsüllenmiş (sıkıştırılmış) çerçeveler Web Worker'da (yeni)**: `src/lib/codecWorker.ts` + `src/lib/codecClient.ts` + commit'li `public/codecs/codecWorker.bundle.js` (`scripts/build-codec-worker.mjs`, esbuild IIFE) — JPEG/JLS/J2K/HTJ2K/RLE/JPEG Lossless ve 12-bit JPEG Extended çözümleri worker'da yapılır; J2K/JLS WASM köprüsü worker'da importScripts ile yüklenir (sayfada <script>). Worker oluşturulamazsa/yanıt vermezse/hata verirse sessizce eşzamanlı `decodeEncapsulatedFrames` yoluna düşülür (davranış değişmez). Sözleşme `tests/codec-worker.test.ts` ile sabitlendi: fixture'larda worker yolu ≡ eşzamanlı yol (birebir piksel), bundle'ın vm'de çalıştırılması (installCodecWorker + gerçek mesaj akışı), esbuild ile bundle tazelik denetimi. Turbopack `new Worker(new URL(import.meta.url))` desenini derlemediği için (ham .ts'i statik medya olarak kopyalar) public/ altında statik bundle + commit usulü benimsendi. **Yeni — renkli çerçeveler Web Worker'da:** `src/lib/colorDecode.ts` saf çekirdek (4:2:2/4:2:0 yukarı örnekleme, planar→piksel sıralı, YBR→RGB, 16-bit endian, gri karşılık = Y veya BT.601) + `src/lib/colorWorker.ts` kendi kendine yeterli Blob worker; `dicom.ts` sıkıştırılmamış renkli çerçevelerde artık worker'ı kullanır (yoksa/başarısızsa eşzamanlı saf yola düşer), RGBA ve gri tampon `ArrayBuffer` olarak transfer edilir. Bit eşdeğerliği `tests/color-worker.test.ts` (54 assert, `node:vm`; palet 8/16-bit, `firstMapped`, maskeleme dahil) ve uçtan uca `tests/color-decode-e2e.test.ts` (26 assert: sentetik DICOM → `loadMedicalFiles` → RGBA/gri, çok kareli sıra, planar, 16-bit, 4:2:2, palet 8/16-bit) ile sabitlendi. **Yeni — PALETTE COLOR da worker'da:** indeks → RGBA dönüşümü (8/16-bit LUT, `firstMapped` kayması ve kırpma, `bitsStored` maskesi/işaret) `colorDecode.ts`/`colorWorker.ts` içinde `paletteToRgba` ve `toPixels` ile **birebir** aritmetikle yapılır; LUT yoksa eşzamanlı yola düşülür. Böylece sıkıştırılmamış tüm renkli çerçeveler (RGB/YBR/palet) ana iş parçacığı dışında çözülür. Kademeli akış önizlemesi dalga başına seri önekini yeniden parse eder (≤4 dalga), 8192 px üstü/2 GB üstü hacimlerde GPU yolu kapalı. ATLAS SINIRI: gerçek GPU'da görsel/performans doğrulaması yapılmadı (sandbox'ta WebGL yok) — sözleşme birim test düzeyinde; worker yolu da gerçek tarayıcıda ölçülmedi.", action: "Kalan: doku atlasının ve codec worker'ının gerçek GPU/tarayıcıda ölçülmesi; sıkıştırılmış renkli (J2K/JPEG renk) PACS örnekleriyle worker yolunun doğrulanması." },
  "v-multimon": { status: "var", ours: "Üç parça da çalışır. **Tam ekran:** her panelin kendi ⛶ düğmesi (o paneli tam ekrana alır, Esc çıkar) + çalışma alanı tam ekranı. **Dokunmatik jestler** (`src/lib/gestures.ts`): iki parmak kıstırma → zoom, iki parmak kaydırma → pan, tek parmak → kaydırma; tek karede ×2,5 sıçrama sınırı, zoom 0,15–12, parmaklar üst üste gelince bölme yapılmaz; fare/kalem aracı değişmez. **İkinci ekran / çoklu monitör** (`src/lib/mirror.ts` + `/ayna`): seri künyesi ve yalnız görüntülenen kesit BroadcastChannel ile ikinci pencereye canlı yayınlanır (WL/WW, kesit, zoom/pan/çevirme); pencere başka monitöre sürüklenir. Tüm seri kopyalanmaz (kesit kesit aktarım, alıcıda son 12 kesit, kesit başına 16 MP sınırı), bozuk mesaj yok sayılır, alıcı salt izlemedir, oturum kapısı ana sayfayla aynı, veri sunucuya gitmez; iki pencere arası taşıma testte gerçek `BroadcastChannel` ile doğrulanır (tests/mirror.test.ts). Sınır: monitörler arası otomatik yerleşim (Window Management API izni) kullanılmaz — pencereyi kullanıcı taşır.", action: "İsteğe bağlı: tarayıcı izniyle ikinci pencereyi otomatik diğer ekrana taşıma." },
  "m-shapes": { status: "var", ours: "Elips/dikdörtgen/çokgen ROI, Cobb açısı, SAPMA (referans doğrusuna dik uzaklık, mm) ve ELİPSOİD HACİM (π/6·d1·d2·d3, mL; 3. çap girilir) çalışıyor ve tarayıcıda sayısal olarak doğrulandı. Segmentasyondan hacim ayrı madde (m-seg).", action: "**Yeni — 3. çap tahmini:** elips çizildiğinde 3. eksen için ‘başka kesitten’ tahmini üretilir — aynı elips ayak izi komşu kesitlerde taranır, kesit başına elips içi ortalama HU bulunur, 1B Otsu ile iki sınıfa ayrılır, çizilen kesiti içeren parlak koşu × kesit aralığı varsayılan 3. çap olarak «Elipsoid hacmi» sorusuna doldurulur (en az 30 HU kontrast gerekir; yoksa ortalama kullanılır) — `src/lib/ellipsoid3d.ts` (tests/ellipsoid-3d.test.ts). Hekim hâlâ elle değiştirebilir; hacim hekim onayına tabidir." },
  "m-calib": { status: "var", ours: "Manuel uzunluk kalibrasyonu + PET için SUVbw (hasta ağırlığı, toplam doz, yarı ömür, enjeksiyon–çekim süresi; bozunma düzeltmeli). ROI ve fare altı değerinde SUV gösterilir; gerçek DICOM etiketleriyle beklenen değer (tümör 8,29 / zemin 0,83) doğrulandı. Etiket eksik/uyumsuzsa SUV hesaplanmaz ve nedeni yazılır. SUVlbm/SUVbsa **(yeni)**: `src/lib/suvVariants.ts` — Janmahasatian yağsız kütle ve Du Bois vücut yüzey alanı; boy (0010,1020) ve cinsiyet (0010,0040) etiketlerinden okunur, yoksa panelde elle girilir; hesaplanamayan varyantta nedeni yazılır (`tests/suv-variants.test.ts`).", action: "Kalan: üretici-özel PET etiketleri (Philips/Siemens özel SUV ölçekleri) ve SUVpeak/SUVmean için ROI tabanlı otomatik hesabın varyantlarla birlikte rapora yazılması." },
    "m-persist": { status: "var", ours: "Ölçümler ve anahtar kesitler çalışma+seri bazında sunucuya kaydedilir (autosave, `study_state`), rapora 'Ölçümler' bölümü olarak girer (ReportPrintModal) ve dışa aktarma menüsündeki «Ölçümler → DICOM SR (TID 1500)» ile sayısal ölçüm ağacı olarak yazılır. **PR (GSPS) anotasyonları taşır:** `src/lib/gspsGraphics.ts` her ölçümü grafik nesnesine (uzunluk/açı/ok → POLYLINE, dikdörtgen/poligon → kapalı POLYLINE, elips/elipsoid → ELLIPSE, tek nokta → POINT) çevirir, etiketleri Text Object olarak yazar, anotasyonu kendi referans görüntüsüne (0008,1140) bağlar ve her tür için ayrı Graphic Layer (LENGTH/ANGLE/COBB/RECT/ELLIPSE/POLY/…) tanımlar. **İçe aktarma da var:** yüklenen PR dosyası seriye bağlanır (dosya sırasından bağımsız), «PR ölçümünü al» düğmesi GSPS grafiklerini kesit eşleşmesiyle (SOP Instance UID) çalışma ölçümlerine çevirir; desteklenmeyen türler (INTERPOLATED vb.) ve eşleşmeyen kesitler **tahmin edilmeden** atlanır, sonuç diyaloğu kaç ölçümün alındığını/atlandığını ve nedenini yazar, aynı ölçüm iki kez eklenmez (`src/lib/gspsImport.ts`; `tests/gsps-annotations.test.ts` + `tests/gsps-import.test.ts`, 55 assert). **Düzeltme:** elips geometrisi artık DICOM PS3.3 C.10.6'ya uygun yazılıp okunuyor (merkez + iki yarı-eksen ucu); eski kod sınırlayıcı kutunun dört köşesini yazıyordu ve dış görüntüleyicilerde/PR geri okumada şekil bozuluyordu. **KALAN:** ROI istatistikleri (ort/SS/min/maks) GSPS'te taşınmaz — içe aktarılan ölçümde bu alanlar boştur; anotasyonu kesitler arasında taşıma ve serbest çizim (freehand) yok." },
  "m-key": { status: "var", ours: "★ ile anahtar kesit (en fazla 8); rapora ilk 4 görsel, zaman çizelgesinde işaret. Dışa aktarma: DICOM Key Object Selection (TID 2010, KO) VE Grayscale Softcopy Presentation State (GSPS/PR: referans seri+kesitler, VOI LUT WL/WW, döndürme, çevirme; üretilen belgeler dicom-parser ile doğrulanır). PR rapor/imza belgesi değildir.", action: "—" },
  "m-seg": { status: "var", ours: "İnteraktif segmentasyon editörü var (araç çubuğu → 🧩 Segmentasyon, `src/components/SegEditor.tsx` + testli çekirdek `src/lib/segmentation.ts`): **fırça / silgi** (1–40 px yarıçap, sürükleme boyunca ara nokta doldurma), **eşik dolgusu** (HU aralığı, tek tıkla tüm kesit), **tohumdan bölge büyütme** (4-komşuluk flood fill, eşik dışına taşmaz), kesit gezinme, «sonraki kesite kopyala», kesit/tüm maske silme. Hacim **mL ve mm³** olarak canlı hesaplanır (piksel aralığı × kesit kalınlığı; kesit aralığı gösterilir). Maske seri kimliğiyle tarayıcıda saklanır ve **DICOM SEG (1 bit/piksel) / RTSTRUCT** olarak dışa aktarılır; Dışa aktar menüsündeki işaret tabanlı SEG çıktısı elle çizilen maskeyle **birleştirilir** (`unionMasks`, boyut uyuşmazsa sessiz bozulma yok). AI aday örtüsü düzenlenebilir maske değildir. **Yeni — geri al/yinele:** `src/lib/maskHistory.ts` yalnız **değişen kesitlerin önceki baytlarını** saklar (her fırça darbesinde tüm hacmi kopyalamaz), geçmiş 40 adımla sınırlıdır; yeni değişiklik yineleme yığınını temizler, kesit hiç yokken de doğru geri yüklenir (test: `test:mask-history`, 14 assert). **Yeni — kesitler arası enterpolasyon:** `src/lib/segInterpolate.ts` iki boyalı kesit arasındaki boş kesitleri **şekil tabanlı** doldurur (işaretli uzaklık haritalarının doğrusal karışımı, iki geçişli şamfer); var olan boyama ezilmez, 20 kesitten büyük boşluklar ve çağrı bütçesi **gerekçesiyle** atlanır, örtüşmeyen şekiller sessizce yutulmaz (test: `test:seg-interp`, 16 assert). Doldurulan kesitler sıradan maskedir: hekim düzenler, tek adımda geri alınır. Kalan: SAM tabanlı hızlı seçim; hacim hekim onayına tabidir.", action: "(İsteğe bağlı) SAM tabanlı ön segmentasyon — dış model/ağırlık gerekir; enterpolasyon ve geri al/yinele tamamlandı." },
  "a-model": { status: "var", priority: "P0", ours: "DERİN ÖĞRENME VAR (yerel, ücretsiz): `ai-worker`'da dört motor koşar. (1) MONAI lung_nodule_ct_detection bundle (LUNA16, RetinaNet+ResNet50-3D, Apache-2.0) — BT toraks; sentetik fantomlarda 12/9 mm nodüller mm düzeyinde konum isabetiyle bulundu. (2) BT beyin ICH — ianpan/ct-head-hemorrhage-detection (MIT, RSNA): 5 kanama alt tipi + kesit dağılımı; ilgili CT serilerinde dilim olasılıklarından ROI üretir. (3) Akciğer grafisi — Medical_X DenseNet121 (Apache-2.0, NIH ChestX-ray14, 14 sınıf) + Grad-CAM örtüsü. (4) **Diz MR — nnU-Net Knee MRI** (MIT, OAI-ZIB, `ai-worker/knee_lib.py`; a-knee maddesine bakın; araştırma amaçlı, yırtık tanısı YOK). Hasta verisi dış ağa çıkmaz; worker kapalıysa kural tabanlı motor devam eder. Diğer modalitelerde kare bazlı nicel ölçüm vardır; bu tanı DEĞİLDİR. Klinik doğrulama YOKTUR — tüm bulgular radyoloji uzmanı onayı gerektirir.", action: "Kendi kohortunuzda klinik doğrulama (duyarlılık/özgüllük); diz MR segmentasyonunun bağımsız referansla ölçülmesi (SKM-TEA/OAI)." },
  "a-loc": { status: "var", ours: "Kesit bazlı kutu, kesit aralığı, anahtar kesit, z konumu, ölçülen HU/boyut/hacim — BT'de gerçek hesaplanır. Derin öğrenme kutuları (worker → Finding) kesit aralığı + normalize bbox olarak gelir ve otomatik anahtar kesit önerisine girer; MR/CR demo.", action: "Kalan: MR/CR/mamografi için gerçek model çıktısı (şu an demo) ve modelin kutu yerine lezyon sınırı (piksel maskesi) üretmesi." },
  "a-heat": { status: "var", ours: "CXR modeli (Medical_X) pozitif sınıflar için Grad-CAM benzeri aktivasyon haritası döner; Viewport'ta renkli yarı saydam örtü (mavi→yeşil→sarı→kırmızı, düşük aktivasyon eşikli, saydamlık kaydırıcı, tuval önbelleği). 3B maskeler ve derin model aday alanları aynı örtü katmanında (ayarlanabilir opaklıkla) çizilir. src/lib/heat.ts ile paylaşılan kurallar test edilir; örtü KLINİK onay gerektiren görselleştirmedir ve rapora işlenmez." },
  "a-triage": { status: "var", ours: "AI Triaj sekmesi onaylanmamış iş durumundaki çalışmaları mevcut skora göre listeler; analizsiz çalışmalar da görünür. En fazla 500 kayıt gösterilir. Bulguların nedenleri ve bağımsız bulgu kararı saklanmaz; araştırma/demodur, klinik önceliklendirme değildir. Triyaj seviyesi/skoru hesaplanıyor ve AI Triaj sekmesi çalışmaları skora göre sıralıyor. **Yeni — kurum triyaj eşikleri (`src/lib/triagePolicy.ts`, `GET/PUT /api/ai/triage-policy`):** «kritik aday» ve «yüksek aday» eşikleri artık sabit 0,8/0,6 değil, **kurum politikası** (`ai.triagePolicy[.<org>]`; okuyan her oturum, yazan yalnız radyolog/yönetici). Doğrulama: iki eşik de 0–1 arası, `kritik > yuksek`, arada en az 0,05 ayrım; geçersiz gövde 400, yazılamazsa 503. Gruplama **`>`** kuralıyla çalışır (tam eşikteki çalışma sessizce kritik sayılmaz) ve istemci sabit eşik kullanmaz: kuyruk yanıtı `policy {policy, source, canEdit, note, invalid?}` blokunu taşır, ekran gruplamayı onunla yapar. Bozuk kayıt **sessizce «kurum politikası» sayılmaz**: sunucu varsayılana düşüp `source: \"varsayilan\"` + `invalid` nedenini bildirir. Değişiklik denetim `ai.triage_policy` (yalnız iki sayı). Testler: `test:triage-policy` (40 madde: doğrulama, sınır davranışı, eşik kaydırma, sayaç, not) + `test:triage-policy-integration` (gerçek PostgreSQL: 401, teknisyen 403/okuma, 5 doğrulama kuralı, kaydet/oku, kuyrukla aynı politika, kurum ayrımı, bozuk kayıt dürüstlüğü)." },
  "a-notify": { status: "kismi", ours: "Kritik/yüksek aday bulguda uygulama içi bildirim (zil) + masaüstü tarayıcı bildirimi (src/lib/notify.ts). **Yeni — kanal yönlendirici (`src/lib/notifyChannels.ts` + `src/lib/server/notifyDispatch.ts`):** aynı olay **e-posta / SMS / çağrı cihazı / webhook** kanallarına paralel POST edilir; kanal başına önem eşiği (webhook+e-posta `yüksek`, SMS/çağrı `kritik`, ayarlanabilir) ve `enabled` anahtarı var. Yük **kimliksizdir** (önem, çalışma UID, modalite, kısa mesaj; hasta adı/numarası yok — tests/notify-channels.test.ts ile sabitlenir). Eski tek `criticalWebhookUrl` ayarı `legacy-webhook` kanalı olarak korunur (gövde sözleşmesi aynı). Yönetim → Entegrasyon'da kanal JSON'u, kanal başına **test gönderimi** (`POST /api/notifications/test`) ve HTTP durum/kod listesi; her gönderim `notify.critical`/`notify.test` olarak denetim kaydına (kanal bazında ok/hata) yazılır. 8 sn zaman aşımı, bir kanalın hatası diğerlerini engellemez. **Yeni — teslim kuyruğu (`src/lib/notifyOutbox.ts` + `server/notifyOutboxRepo.ts`):** başarısız kanal gönderimi `notify.outbox` kuyruğuna yazılır ve **30 sn → 2 dk → 10 dk** aralıklarla yeniden denenir; dört başarısız denemeden sonra **ölü mektup** olarak işaretlenir (sessiz kayıp yok). `POST /api/notifications/outbox/retry` (Bearer `CRON_SECRET` ya da radyolog/yönetici oturumu, `dryRun` yalnız vade sayar) zamanlanmış denemeyi yapar; `GET /api/notifications/outbox` maskeli görünümü (hedefin yalnız sunucu adı, deneme sayısı, olay türü) verir ve Yönetim → Entegrasyon «Teslim kuyruğu» kartında bekleyen/vadesi gelmiş/ölü/teslim sayıları görünür. Kuyruk kimliksiz gövde saklar, en fazla 100 satır tutar, 7 günü geçen teslim kayıtlarını düşer (düşen sayısı raporlanır); denetime `notify.outbox_retry` sayı + kanal kimlikleriyle yazılır. Test: `test:notify-outbox` (70 assert: geri çekilme takvimi, ölü mektup, mükerrer satır yok, budama, maskeleme, denetim özeti). Kalan: gerçek sağlayıcı sözleşmeleri/anahtarları (SMTP relay, SMS operatörü, FCM/APNs) ve çağrı merkezi entegrasyonu — kurumun ağında tanımlanır, kod tarafı hazır. Adaptör hattı (bu tur): `src/lib/integrationAdapters.ts` + `src/lib/server/integrationProviders.ts` — değişken yok → sahte servis, hepsi tanımlı → gerçek servis, yarım → yapılandırılmamış (fail-closed); Yönetim → Sağlayıcılar sekmesi modu/eksik değişkenleri gösterir, «Bağlantıyı sına» sonucu `integration.probe` denetimine yazılır (`npm run test:integrations`). Mesajlaşma adaptörü: SMTP/SMS ağ geçidi `{MESSAGING_GATEWAY_URL}` tek POST noktası; alıcı maskelenir, sahte ağ geçidi mesajı göndermez.", action: "Kurumun SMTP/SMS/push ağ geçidi adreslerini ve alıcı listelerini tanımlaması (sözleşme/anahtar kurumda)." },
  "a-prior": { status: "var", ours: "Hasta bazlı geçmiş çalışmalar/raporlar listelenir; önceki çalışma ikinci panele **anatomik senkronla** açılır (paralel serilerde IPP/kesit konumuna göre eşleme, `mapSliceByPosition`) ve bulgu kartında önceki nicel ölçümle çap/hacim farkı gösterilir (`src/lib/priorCompare.ts`, testli). **Yeni — görsel kayıt (registration):** karşılaştırma panelinde 🎯 **Hizala** düğmesi iki kesidi normalize çapraz korelasyonla (NCC) hizalar; katı dönüşüm (öteleme + izotropik ölçek) kabadan inceye aranır (`src/lib/registration.ts`: indirgeme → sentetik kaydırmalarla tam geri kazanım testi, `tests/registration.test.ts`). Sonuç Δx/Δy/ölçek/skor olarak yazılır, skor < 0,55 ise «GÜVENİLİR DEĞİL» uyarısı verilir ve **uygulanmaz**; güvenilir hizada görüntü `alignPx` ile kaydırılır, ölçüm/annotasyon koordinatları değişmez. Farklı matris boyutları (64² ↔ 128²) ve farklı HU ölçeği NCC sayesinde sorun değildir; hesaplama düğmeye basınca yapılır (512²'de ≈0,5 sn). Sınır: **döndürme, elastik/deformable ve 3B hacim kaydı yok**; BT↔MR gibi farklı modalitelerde güvenilmez; uygulama hekim görsel doğrulamasına tabidir.", action: "İsteğe bağlı: döndürme/deformable kayıt ve otomatik (düğmesiz) ön hizalama; farklı modalite için karşılıklı bilgi (MI) tabanlı ölçüt." },
  "a-vlm": { status: "kismi", ours: "İsteğe bağlı LLM (OpenAI uyumlu) yalnızca hekimin doğruladığı bulgu metninden taslak izlenim üretir; **görüntü modele verilmez**. **Yeni — klinik soru (opt-in, metin):** rapor penceresinde «Klinik soruyu LLM taslağına ekle» işaretlenirse ≤300 karakterlik soru LLM istemine eklenir (ayrı sistem yönergesi: soruya yalnız bulgularla yanıt ver, ölçüm uydurma). Kimlik sızıntısına karşı sunucu tarafı ekranlama (`src/lib/clinicalQuestion.ts`): boş/aşırı uzun reddedilir; e-posta, telefon, IBAN, bağlantı, 10–11 haneli kimlik numarası ve 7+ haneli bitişik sayı kalıpları **400** ile reddedilir (ayrık tarih serbest; kırpma yapılmaz). Soru metni **denetime yazılmaz**; denetime yalnız `clinicalQuestion: <dâhil edildi mi>` bayrağı girer. Kural tabanlı yedekte soru hiçbir yere gönderilmez ve yanıt `clinicalQuestionIncluded=false` döner — arayüz bunu açıkça yazar (sessiz gönderim yok). Test: `tests/clinical-question.test.ts` (32 assert: kalıp reddi, uzunluk, kırpma yok, uç kablolaması, denetimde soru metni olmaması). **Kalan:** (1) gerçek görüntü girişi (VLM) yok — çok kipli değil, yalnız metin; (2) canlı LLM ile uçtan uca doğrulama yapılmadı (yapılandırma/anahtar yok; yalnız kural tabanlı yedek ve ekranlama yolları doğrulandı); (3) ekranlama kalıp tabanlıdır, **tam de-identification değildir** (ad, kurum, tarih gibi serbest metin geçebilir); (4) soru ile bulgu çelişkisi denetlenmez, hekim onayı zorunlu kalır.", action: "Gerçek VLM/görüntü girişi, canlı LLM ile uçtan uca doğrulama, kalıp ötesi (NLP tabanlı) kimlik ekranlaması ve kurum onaylı istem şablonları." },
  "a-track": { status: "kismi", ours: "**Kısmen + yeni — sunucu kayıtlı, çok kullanıcılı lezyon defteri:** Nodül takibi (`src/components/NoduleTracker.tsx`) nodül başına tarih–çap zaman serisi + grafik, Lung-RADS v2022 özet kategorisi, hacim ikilenme süresi ve CSV üretir; RECIST 1.1 bazal/izlem toplamı, % değişim, CR/PR/SD/PD, organ/toplam sınırları, «yeni lezyon»/«tümü kayboldu» hekim işareti ve non-hedef bileşeni `recistFull.ts` içindedir. **Yeni — `lesion_registry` tablosu** (`src/db/schema.ts`, `src/lib/server/lesionRepo.ts`): hasta bazlı (`patientKey`) lezyonlar ölçüm zaman serisiyle **sunucuda** saklanır; satır kimliği `(org, patientKey, clientId)` benzersizdir, kurum izolasyonu uygulanır (kurum dışı liste/silme yok). Uçlar `GET/POST/DELETE /api/lesions`; okuma tüm oturumlu rollerde, yazma **radyolog/yönetici**; her değişiklik `lesion.create|update|import|delete` denetim satırına yazılır (hasta anahtarı denetime **girmez**). **Eşzamanlı düzenleme:** istemci `updatedAt` gönderir; sunucudaki sürüm daha yeniyse yazım **409** + güncel satırla reddedilir (sessiz üzerine yazma yok). Arayüzde son değiştiren adı görünür. **Geçiş:** ilk açılışta sunucuda olmayan yerel (`localStorage`) kayıtlar tek seferlik `local-import` ile aktarılır; tarayıcı bundan sonra yalnız çevrimdışı önbellektir. **Otomatik ölçüm aktarımı:** her lezyonun en yeni ölçümü rapor `measurementsText`ine idempotent bloğu olarak eklenir (`appendLesionMeasurements`); aynı blok ikinci kez eklenmez, hasta adı/no rapora yazılmaz. Saf test `test:lesion-registry` (41 assert) + gerçek PostgreSQL testi `test:lesion-registry-integration` (kurum kapsamı, bayat sürüm çakışması, içe aktarma işareti, silme). **Kalan/sınır:** rapora yalnız **en yeni** ölçüm aktarılır (tüm zaman serisi için CSV kullanılmalı); eşleştirme kural tabanlıdır ve aynı lezyon olduğu hekimce doğrulanmalıdır; gerçek çok kullanıcılı eşzamanlılık yalnız `updatedAt` ile korunur (satır kilidi yok); silme kalıcıdır (geri alma yok); `patientKey` PHI olduğu için veritabanı yedeği/erişimi kurum politikasına tabidir." },
  "a-quant": { status: "var", ours: "Nicel çıktılar dört kaynaktan gelir. (0) **Diz MR segmentasyonu (araştırma):** 9 yapı için mL hacmi (`src/lib/kneeSeg.ts` — menisküs/kıkırdak/kemik; voksel × spacing³); çıktı klinik karar için kullanılamaz. (1) **Aday/ROI bazlı** (`src/lib/analyze.ts`, ROI istatistikleri): hacim (mL/mm³), ortalama/maks HU, çap. (1) **Aday/ROI bazlı** (`src/lib/analyze.ts`, ROI istatistikleri): hacim (mL/mm³), ortalama/maks HU, çap. (2) **Agatston kalsiyum skoru** (`src/lib/structuredReport.ts`, testli): damar bazlı (LM/LAD/LCx/RCA) pik HU ağırlıkları (130/200/300/400 eşikleri), Σ(alan × ağırlık), kategori ve takip önerisi — Rapor ekranı → Yapılandırılmış skorlar. (3) **Oportünist kemik yoğunluğu**: vertebra trabeküler HU ile normal/sınırda/yüksek-risk kategorisi; DEXA T-skoru OLMADIĞI açıkça yazar. Ek olarak PA akciğer grafisinde kardiyotorasik oran (CTR) hesaplanır. Zaman serisi/trend grafiği ayrı maddede (c-measure-history) izlenir. Sınır: insidental bulgu tarama iş akışı (otomatik kuyruk) ve DEXA eşdeğeri ölçüm yoktur.", action: "Kurumsal: insidental bulgu tarama/triage iş akışı ve DEXA ile korelasyon çalışması." },
  "a-feedback": { status: "var", ours: "Bulgu bazlı onay/red/düzenleme + 'AI'nın kaçırdığı bulgu' girişi; Yönetim → AI performans'ta kesinlik (PPV) tablosu. **Yeni — uyuşmazlık panosu:** `src/lib/aiDisagreement.ts` + `/api/ai/performance` yanıtındaki `disagreement` bloğu; Yönetim → AI sekmesinde kategori bazlı karar/ret/düzenleme sayıları, **uyuşmazlık oranı** ve hekim **gerekçe metinleri** (en çok 20 satır) görünür (`tests/ai-disagreement.test.ts`). SINIR: oran yalnız hekim kararlarına dayanır — duyarlılık/özgüllük değildir (kaçırılan bulgu için elle ekleme gerekir)." },
  "a-uncert": { status: "var", priority: "P1", ours: "Belirsizlik bandı (`uncertainty.ts`): skor−eşik mesafesinden SINIRDA/ORTA/GÜÇLÜ üç bant + radyologa \"emin değil\" notu; CXR skor listesinde etiket, tüm AI bulgu kartlarında not (`Finding.threshold`), **derin model adaylarında da** (`DEEP_SCORE_THRESHOLD` — sabit kodda tek yerde). **Yeni (a-uncert):** `src/lib/calibration.ts` ile hekim kararlarından **ısotonik (PAV) kalibrasyon** — skor → kalibre olasılık eşlemesi, **ECE** ve kalite sınıfı (iyi/orta/zayıf), `meanShift` (ne kadar düzeltiyoruz), **kesinlik hedefli eşik önerisi** (`chooseThreshold`) ve **\"hekim incelesin\"** karar politikası (`reviewDecision`: göster/incele/gizle). `GET /api/ai/feedback` yanıtı `calibration`, `thresholds` ve `lowConfidence` kuyruğunu taşır; Yönetim → AI performans panosunda ECE/ortalama düzeltme/önerilen eşik kartları, blok tablosu ve düşük güven listesi gösterilir (statik demo aynı hesapla). Dürüst sınırlar: etiket **hekim kararıdır** (altın standart yok → \"hekimle uyum kalibrasyonu\"); düzenlenen/bekleyen bulgular etiketsiz sayılır ve dışarıda kalır; eşleme **örneklem-içidir** (dış doğrulama değil); `n<30` ise eşleme **üretilmez** ve skor düzeltilmeden gösterilir; ters (azalan) ilişkide ısotonik eşleme **reddedilir** (uydurma eğri yok); kalibrasyon **eşiği kendiliğinden değiştirmez** — eşik önerisi yalnız öneridir, üretim değişikliği klinik onay ister.", action: "Kalan: dış doğrulama setiyle kalibrasyonun genellenebilirliği ve eşik değişikliğinin klinik süreçle onaylanması (kurumsal)." },
  "r-dictate": { status: "kismi", ours: "Rapor alanlarında mikrofon (Web Speech API, tr-TR). `src/lib/dictate.ts`: sayı sözcükleri (yirmi beş → 25), noktalama komutları (virgül, iki nokta, yeni satır/paragraf, temizle), ölçü birimleri (milimetre → mm) ve tıbbi sözlük düzeltmeleri (akciger → akciğer); aynı katman `/api/reports/normalize` ile sunucuda da çalışır. **Yeni — kurum dikte sözlüğü (`src/lib/dictateDictionary.ts`):** kurumun tanımladığı «yanlış → doğru» çiftleri (`GET/PUT /api/dictate/dictionary`, `dictate.dict[.<org>]`; okuyan her oturum, yazan radyolog/yönetici) dikte çıktısına uygulanır. Kurallar: anahtar 2–40, karşılık ≤60, en çok 200 giriş; yinelenen anahtar/aynı metin/özel karakter **400** ile reddedilir (sessiz kırpma yok); uzun anahtar önce uygulanır, Türkçe harf sınırına saygı duyar («BT» → «BTX» içinde yakalanmaz), İ/I/ı katlanır. Tarayıcı katmanı sözlüğü oturumda bir kez çeker; sunucu normalize yolu (`/api/reports/normalize`) temel normalizasyondan **sonra** uygular ve denetime yalnız giriş sayısını yazar (girdi metni denetime kopyalanmaz). Test: `test:dictate-dictionary` (29 assert: anahtar/normalize, sınırlar, yinelenen, uzun-önce uygulama, Türkçe sınır, özet). **Kalan:** sunucu tarafı tam konuşma tanıma motoru (ör. faster-whisper) ve Türkçe tıbbi akustik model yok — tanıma hâlâ tarayıcı motoruna bağlı; sözlük yazı düzeltmesidir, konuşmayı tanımaz ve serbest metin girdisi kimlik taşıyabilir (yalnız uzunluk/denetim uygulanır); kurum sözlüğü için **yönetim ekranı yok** (API ile yönetilir).", action: "Gerçek sunucu ASR motoru (faster-whisper benzeri) + Türkçe tıbbi akustik model; kurum sözlüğü için yönetim ekranı ve içe/dışa aktarma." },
  "r-template": { status: "kismi", priority: "P1", ours: "24+ hazır şablon (BT beyin/toraks, MR beyin/boyun/omurga/diz/kar/abdomen/pelvis/prostat/MRA/DWI, US, EKO, Doppler, MG, PET-CT, CR/DX PA/lateral vb.); modaliteye göre filtreleme + arama, `/api/templates` CRUD, rapordan şablonu kaydet; tohum eksiksiz. Yer tutucu (makro) yardımcısı: `src/lib/templateMacro.ts` — [BOYUT]/[KONUM] gibi alanları tanır, onay öncesi 'doldurulmamış şablon alanları' uyarısı, fillPlaceholders ile doldurma. **Yeni — endikasyon seçim listeleri (`src/lib/templateIndications.ts`):** modalite + gövde bölgesine göre önerilen endikasyon listesi (bölgeye özel → modalite geneli → veride geçen özel metinler, yinelenenler tekilleştirilir); endikasyonlar **normalize** edilir (boşluk/büyük-küçük harf farkı eşleşmeyi bozmaz) ve 120 karakteri aşan metin **sessizce kırpılmaz — 400**. `GET /api/templates?indication=…` sunucu tarafında süzer; raporda «Tüm endikasyonlar (n)» seçimi, şablon listesi endikasyon sırasına göre gruplanır (önerilen → özel alfabetik → endikasyonsuz en sonda) ve «N şablon · M endikasyon · K endikasyonsuz» özeti görünür. Test: `test:template-indications` (42 assert: anahtar/normalize/kırpma yok, öneri birleşimi, süzgeç, gruplama sırası/sayaç, tohum kapsaması). **Kalan:** RSNA RadReport/ACR şablon paketleri ve standart endikasyon sözlükleri (lisans/kurum onayı gerekir); buradaki liste projenin kendi yerel etiketleridir, klinik sınıflama değildir. **Yeni — kuruma özel endikasyon kataloğu yönetimi:** Yönetim → «Şablon endikasyonları» ekranı (`IndicationCatalogPanel` + `src/lib/indicationCatalog.ts` + `src/lib/server/indicationCatalogRepo.ts`); modalite/gövde bölgesi/etiket girişleri satır bazında eklenir-silinir, `GET/POST/DELETE /api/templates/indications` ile kurum kapsamında (`template.indications[.<org>]`) saklanır. Doğrulama kırpmaz (geçersiz modalite, boş/120+ karakter etiket, 40+ karakter bölge → 400; yinelenen → 409; sınır 200 giriş), bozuk satırlar okumada atlanır ve sayılır. Rapor ekranındaki öneri listesi kataloğu **yerleşik önerilerden sonra, şablon verisinden önce**, bölgeye özel → modalite geneli → alfabetik sırayla ekler. Denetime `template.indications_save` yalnız sayı + modalite listesi olarak yazılır. Test: `test:indication-catalog` (47 assert). Kalan: RSNA RadReport/ACR paketleri ve standart endikasyon sözlükleri (lisans/kurum onayı).", action: "RSNA RadReport/ACR şablon paketleri ve standart endikasyon sözlükleri (lisans/kurum süreci) ile eşleştirme; katalog girişlerinin sürüm geçmişi/onay akışı." },
  "r-style-cite": { status: "kismi", ours: "Üslup öğrenimi iki katmanda: (1) **üretim** — hekimin geçmiş onaylı raporlarından kimliksiz örnek seçilip LLM sistem talimatına eklenir (`src/lib/styleProfile.ts`); (2) **ölçüm** — taslak ile örnek yüzeysel karşılaştırılır, 0–100 skor + `yakin|orta|uzak` + güven (`src/lib/styleMatch.ts`, `test:style-match` 28 assert). **Yeni — kesit alıntısı (`src/lib/draftCitations.ts`, `test:style-cite` 25 assert):** taslak izlenim yanıtı `citations` listesi taşır; bir bulgu yalnız taslakta **kesit numarası** geçiyorsa (`Kesit 42`) ya da etiketinin anlamlı sözcüklerinin **çoğu** metinde geçiyorsa alıntılanır — eşleşmeyen bulgu alıntılanmaz, geçersiz/<=0 kesit atlanır, aynı kesit/etiket tek kez yazılır. LLM istemine «cümle sonunda (Kesit N) yaz, listede olmayan numara uydurma» kuralı eklendi. Taslak metnine `Kesit alıntıları: …` satırı eklenir (taslak kesitleri zaten yazıyorsa **tekrarlanmaz**); arayüzde `data-testid=\"draft-citations\"` çipleri görünür, çipe tıklayınca ilgili kesite gidilir. Alıntı sayısı denetime `{cited,total}` olarak yazılır (bulgu etiketi/metni yazılmaz). **Dürüst sınır:** alıntı **tıbbi doğrulama değildir**; yalnız yüzeysel eşleşmedir — LLM taslağı bir bulgunun sözcüklerini kullanmadan yazarsa o bulgu alıntısız kalır (kapsam arayüzde `X/Y` olarak dürüstçe gösterilir). Gerçek «kesit alıntısı» görüntü pikseline bağlı kanıt (bounding box/görüntü kesiti) içermez; üslup klonu/fine-tune yok.", action: "Alıntıyı görüntü kanıtına (ROI/bbox) bağlama ve üslup öğrenimini kör insan değerlendirmesiyle doğrulama." },
  "r-genai": { status: "kismi", ours: "Taslak izlenim: yalnızca doğrulanmış bulgulardan (hasta kimliği ASLA gönderilmez); LLM varsa OpenAI uyumlu uç kullanılır, yoksa kural tabanlı. Üslup uyumu: `src/lib/styleProfile.ts` — hekimin geçmiş ONAYLI raporlarından (bölge tercihli, en uzun) kimliksiz örnek seçilir ve LLM sistem talimatına eklenir. **Yeni — üslup uyumunun ölçülmesi (`src/lib/styleMatch.ts`):** taslak ile örnek **yüzeysel** olarak karşılaştırılır — sözcük örtüşmesi (Jaccard), uzunluk oranı, ortalama cümle uzunluğu farkı ve temkin kalıpları («klinik korelasyon», «önerilir», «ayırıcı tanı» …) → 0–100 skor + `yakin|orta|uzak` + örnek sözcük sayısına bağlı güven (`dusuk|orta|yuksek`). Yanıt `styleMatch` taşır, arayüzde «Üslup uyumu %X …» notu görünür; denetime yalnız skor/karar/güven yazılır (metin yazılmaz). Kısa/boş örnekte ölçüm **yapılmaz** (uydurma skor yok). Test: `test:style-match` (28 assert: normalizasyon, aynı/farklı metin, uzunluk cezası, güven düzeyleri, denetim özeti). **Dürüst sınır:** skor **kalite/tıbbi doğruluk ölçüsü değildir**, yalnız yüzeysel benzerliktir; tam «üslup klonu»/fine-tune ve bağımsız insan değerlendirmesi (kör karşılaştırma) yoktur.", action: "Üslup uyumunu kurum raporları üzerinde bağımsız/kör insan değerlendirmesiyle doğrulama ve fine-tune; skorun klinik kaliteyle ilişkisi ölçülmedi." },
  "r-version": { status: "var", priority: "P0", ours: "Her kayıt/onay sürüm olarak saklanır (anlık görüntü: metin alanları + approvals/reasons + tam findingsJson + ölçüm/SR hash'leri); onay sonrası rapor sunucuda kilitlenir (409); düzeltme **ek (addendum)** ile. **Sürümler:** iki sürüm arasında satır bazlı metin farkı (LCS) ve «bu sürüme dön» (geçmişi değiştirmez, yeni sürüm yazar, raporu taslağa çeker, onaylıda 409). **Ek politikası** tek saf modülde (`reportAddendum.ts`): boş/anlamsız ek ve rapordaki metnin aynısı reddedilir; sunucu, arayüz ve statik demo aynı kararı verir. Ek yazarı/zamanı saklanır, eke **ayrı imza kaydı** düşülebilir (`report.esignature` + ek kimliği); imzasız ek arayüzde açıkça işaretlenir, sessizce tamam sayılmaz. **Dışa aktarım:** DICOM SR'ye «Ek rapor N (tarih, yazar)» bölümü, FHIR DiagnosticReport'a `EK N` + `urn:atikviewer:addenda` uzantısı eklenir; dışa aktarımda ek sayısı denetim kaydına yazılır. Testler: `tests/report-addendum.test.ts` (saf) + `tests/report-addendum.integration.ts` (gerçek PostgreSQL: onaylı metin değişmez, yinelenen/anlamsız ek reddi, SR/FHIR, imza eşleşmesi). SINIR: NES sağlayıcısı olmadan nitelikli imza dayanağı yok; ek PACS'e ayrı nesne olarak gönderilmiyor.", action: "NES sağlayıcı entegrasyonu ve ekin PACS'e ayrı SR nesnesi olarak gönderimi." },
  "r-esign": { status: "kismi", priority: "P0", ours: "src/lib/esign.ts: kanonik imza kaydı (SHA-256 hash, imza sahibi, kurum, zaman, sürüm, yöntem), verifySignatureRecord bütünlük denetimi, signatureNote etiketi. Rapor ekranında 'İmza kaydı' paneli: yöntem seçimi (NES seçeneği entegre olmadan devre dışı), NES olmadığını açık yazan onay kutusu ve son kayıtlar. /api/reports/[id]/signature POST/GET: onaylı (hash'i olan) içeriğe kayıt düşürür, kaydı denetim zincirine report.esignature olarak yazar. HÂLÂ NES DEĞİLDİR: akreditasyonlu mobil imza/kart okuyucu entegrasyonu kurumsal süreç. Adaptör hattı (bu tur): `src/lib/integrationAdapters.ts` + `src/lib/server/integrationProviders.ts` — değişken yok → sahte servis, hepsi tanımlı → gerçek servis, yarım → yapılandırılmamış (fail-closed); Yönetim → Sağlayıcılar sekmesi modu/eksik değişkenleri gösterir, «Bağlantıyı sına» sonucu `integration.probe` denetimine yazılır (`npm run test:integrations`). NES adaptörü: `POST {NES_GATEWAY_URL}/sign`; yalnız `NES_GATEWAY_URL` + `NES_API_KEY` birlikte tanımlıysa gerçek sağlayıcı. Rapor imza ucu (`/api/reports/[id]/signature`) `nes-nitelikli` yönteminde adaptörü çağırır: sahte servis/yarım yapılandırma **409** ile reddedilir, yalnız gerçek sağlayıcı makbuzu nitelikli imza olarak kayda geçer (referans denetime yazılır). Yeni (bu tur) — **makbuz doğrulama + LTV (`src/lib/esignReceipt.ts`):** nitelikli imza kaydı artık sağlayıcıdan gelen makbuzun **çevrimdışı doğrulanmasına** bağlı. Doğrulama: JWS imzası (RS256/PS384/PS256/ES256/ES384; `alg:none` ve HS* reddi), makbuzdaki `digest`in rapor SHA-256'sıyla birebir eşleşmesi, `iss`/`aud`/`exp`/`nbf` denetimi, imzalayan anahtarın yaprak sertifikayla aynı olması, sertifika zincirinin `NES_TRUST_ANCHOR_PEM` köküne bağlanması ve **imza anındaki** sertifika geçerliliği. Anahtar/kök verilmemişse, makbuz yoksa ya da doğrulama geçmezse uç **409** döner ve nitelikli kayıt AÇILMAZ (referans metni kanıt sayılmaz — eski `LIVE-NES` fallback'i kaldırıldı). Delil (JWS, zincir, iptal bilgisi, zaman damgası) ve doğrulama sonucu denetim satırında birlikte saklanır; `POST /api/reports/[id]/signature/verify` saklanan delili bugünkü anahtarla **yeniden doğrular** ve `report.esignature_verify` yazar (orijinal imza satırı değişmez). Arayüz doğrulama rozetini, anahtar parmak izini, delil özetini ve nedenleri gösterir; NES yöntemi yalnız canlı sağlayıcı + doğrulama yapılandırılmışsa seçilebilir. **Dürüst sınır:** iptal (OCSP/CRL) çevrimiçi sorgulanmaz — bilgi yoksa «kontrol edilemedi» uyarısı yazılır, «geçerli» denmez; zaman damgası sunucuda doğrulanmaz, yalnız saklanır; sertifika zincirinde CA bayrağı/uzantı politikası denetlenmez. Testler: `test:esign-receipt` (gerçek RSA/EC anahtarları; sertifika zinciri her koşuda `tests/esignChain.ts` ile `openssl` üzerinden üretilir, depoda özel anahtar **tutulmaz**; `openssl` yoksa zincir/iptal bölümü ATLANDI yazar; kurcalama/`alg:none`/süre/verici/zincir/iptal senaryoları).", action: "Gerçek NES/mobil imza sağlayıcısıyla sözleşmenin kurumda imzalanması ve OCSP/CRL bağlantısı; adaptör, makbuz doğrulama, yeniden doğrulama ucu ve testler hazır." },
  "r-export": { status: "var", ours: "Rapor çıktıları: DICOM Basic Text SR (Türkçe UTF-8, onaylıysa VERIFIED işareti, anahtar kesit kanıt listesi; pydicom ile doğrulandı), HL7 FHIR DiagnosticReport, yazdırma/PDF; ayrıca dışa aktarma menüsünden ölçümler **DICOM Comprehensive SR (TID 1500)** olarak yazılır ve SR/KO/PR PACS'e STOW-RS ile gönderilir. Onay penceresindeki opt-in «Ölçümleri TID 1500 SR olarak PACS'e gönder» seçeneği (varsayılan kapalı) ölçümleri onay sonrası otomatik STOW-RS yapar (w-pacs). SR bir elektronik imza değildir. RSNA CDE kodlaması yok.", action: "Kalan: RSNA CDE kod paketi." },
  "r-link": { status: "var", ours: "Rapor metnindeki ve tablodaki 'Kesit N' bağlantıları görüntüleyicide o kesite götürür. **Cümle → bulgu bağlantısı:** `src/lib/sentenceLinks.ts` serbest metni cümlelere bölüp her cümleyi bir bulguya bağlar (önce açık «Kesit N», yoksa bulgu etiketiyle ortak sözcük; eşleşme yoksa bağ kurulmaz) ve rapor ekranında cümle listesi olarak gösterilir; cümleye tıklamak kesiti açar **ve bulguyu vurgular** (`onGotoFinding` → Viewport aktif bulgu kutusu). Kapsam «3/4 cümle bağlı» olarak yazılır; eşleme kural tabanlıdır, LLM kullanılmaz (`tests/sentence-links.test.ts`). **Kalıcı bağ (r-link tamamlandı):** kaydet/onayla sırasında bağların anlık görüntüsü `reports.finding_links` sütununa ve sürüm snapshot'ına yazılır; hekimin **elle** düzeltmesi (`elle` rozeti) yeniden açılışta cümle metni aynı kaldığı sürece yeniden uygulanır, metin değişirse bayat bağ gösterilmez. Raporda olmayan bulguya bağ sunucuda reddedilir; sütun açılışta `ALTER TABLE … ADD COLUMN IF NOT EXISTS` ile hazırlanır (`src/lib/reportLinks.ts`, `src/lib/server/reportLinksRepo.ts`, `tests/report-links.test.ts`, `tests/report-links.integration.ts`)." },
  "w-pacs": { status: "kismi", ours: "DICOMweb QIDO/WADO/STOW istemcisi ve SR/KO/PR gönderimi var. Onay ekranında opt-in «Ölçümleri TID 1500 SR olarak PACS’e gönder» seçeneği, ölçümleri onay sonrası PACS’e STOW-RS ile yollar (uç: onaylı rapor kapısı, DICM imza + Comprehensive SR SOP sınıfı doğrulaması, audit «pacs.send_sr1500»); ölçümler istemcide yeniden türetilir, içerik sunucu tarafından doğrulanmaz. STOW yalnızca gönderilen SOP UID ile eşleşen kabul kaydını başarı sayar (red/kısmi red/doğrulanamayan yanıt hata). **Bu sürümde eklendi — DIMSE C-FIND/C-MOVE:** `src/lib/dimse.ts` (durum kodları 0xFF00/0x0124/0xA801/0xB000…; kalıcı hatalar yeniden denenmez; boş sorgu reddedilir; tarih aralığı ≤366 gün; C-FIND DICOM JSON normalleştirme + tekilleştirme; C-MOVE sayaçları toplamla karşılaştırılır, tutarsızlık başarı üretmez), `src/lib/server/dimseRepo.ts` + `POST/GET /api/pacs/retrieve` (yalnız meta veri: çalışma UID'leri, hedef AET, sayaçlar; hasta kimliği ve görüntü baytı yok; denetim `pacs.retrieve_queue`/`pacs.retrieve_report`, sorgu maskeli) ve `scripts/dimse-bridge.ts` (`npm run dimse:bridge`: `--query` → doğrulanmış `findscu` komutu, `--cfind` → normalleştirme, `--plan` → kuyruk, `--report` → sayaç uygulama). `tests/dimse.test.ts` (105+ assert). SINIR: taşıma dcm4che `movescu` ile ayrı süreçte; Node içinde DIMSE TCP/PDU yığını yok ve DICOMweb yedek yolu değildir. Sahte sunucu/Orthanc testleri hastane PACS uyumunu garanti etmez.", action: "dcm4chee ve kurumsal PACS ile C-FIND/C-MOVE uyum doğrulaması; TID 1500 gönderiminin varsayılan yapılması; IHE SWF profili." },
  "w-worklist": { status: "var", ours: "Çalışma listesi: durum, atama, triyaj sıralaması, arama; yerel/HBYS/PACS kaynaklı. **Yeni — görünüm tercihleri hesapta (`src/lib/worklistPrefs.ts`):** sekme (liste/triaj/pacs/mwl), durum süzgeci, arama metni ve MWL modalite/«yalnız açık işler» seçimi `user_preferences` içinde ayrı `worklist` anahtarıyla saklanır; modal açılışta hesap kopyasını yükler, değişiklik 700 ms sonra kısmi yamayla yazılır (`PATCH {worklist}`), başka cihazda aynı görünüm açılır. Sunucu doğrular: sekme/durum/modalite beyaz listesi, `mwlOpen` boolean, arama metni kırpılıp **80 karakterle** sınırlanır; yalnız geçersiz alan → 400 (sessiz yazma yok). Kısayol yaması görünümü, görünüm yaması kısayolları silmez; `DELETE` ikisini birlikte sıfırlar. Denetim `profile.worklist` (arama metni **içeriği değil uzunluğu**). Kanıt: `test:worklist-prefs` (29 doğrulama) + `test:worklist-prefs-integration` (gerçek PostgreSQL: 401, 400×4, kaydet/oku, kısmi koruma, kırpma, özellik ayrımı, kullanıcı ayrımı, DELETE). SINIR: **sütun görünürlüğü kişiselleştirilemez**, HBYS/PACS olaylarıyla otomatik liste yenileme yok.", action: "Liste yenilemenin HBYS/PACS olaylarıyla tetiklenmesi ve sütun görünürlüğü seçimi." },
  "w-auth": { status: "kismi", priority: "P0", ours: "ACCESS_TOKEN tek kapı + AUTH_MODE=hesap ile scrypt parola, TOTP/MFA ve rol denetimi tüm API uçlarında aktif. **Yeni — sunucu taraflı oturum kaydı:** her giriş `user_sessions` satırı oluşturur (çerez yalnız rastgele kimlik taşır; veritabanında SHA-256 özeti tutulur); Yönetim → **Oturumlar** sekmesinde açık oturumlar IP/istemci/zaman ile listelenir, tek tek veya «bu cihaz dışındakiler» topluca kapatılır, yönetici tüm kullanıcılarınkini görür/kapatır. İptal edilen oturumun çerezi süresi dolmamış olsa bile reddedilir (test: `tests/session-policy.test.ts`; PostgreSQL akışı: `tests/auth-login.integration.ts`). **Hesap kilidi:** 15 dk içinde 5 hatalı giriş → 15 dk kilit, 429 + `Retry-After` (`LOGIN_LOCK_*`). Çıkış oturumu sunucuda da iptal eder. **Kurumsal dizin (LDAP/AD):** `src/lib/server/ldapAuth.ts` — arama (servis hesabı + filtre) ve DN şablonu modları; boş parola ağa çıkmadan reddedilir, aynı ada çok kayıt → belirsiz kimlik reddi, pasif hesap reddi, yönetici grubu rolü yükseltir (düşürmez); parola uygulamada saklanmaz (`docs/LDAP.md`). Kilit/MFA/oturum/denetim dizin girişinde de geçerlidir. **Parola sıfırlama (bu tur):** `password_reset_tokens` tablosunda jetonun **yalnız SHA-256 özeti** durur; jeton tek kullanımlık (`used_at` atomik) ve 30 dk ömürlüdür. E-posta alanı olmadığı için kendi kendine gönderim YOKTUR: yönetici Yönetim → Kullanıcılar'dan tek kullanımlık bağlantı üretir (`POST /api/admin/users/[id]/reset-link`, `auth.password_reset_issued` denetimi), kullanıcı `/sifre-sifirla` sayfasında parolasını belirler (`/api/auth/password-reset/{check,confirm}`); kullanımda **tüm oturumlar** iptal edilir (`auth.password_reset`). Kullanıcı kendi parolasını `/api/profile/password` + `/tercihler` ile değiştirebilir (mevcut parola doğrulanır, diğer oturumlar kapanır). Parola politikası tek kaynakta 12 karakter + üç sınıf + kullanıcı adı/zayıf liste denetimi; kurulum, kullanıcı oluşturma ve yönetici ataması aynı kuralı uygular. Testler: `test:password-reset`. **Kendi kendine parola sıfırlama (bu tur):** `users.email_cipher` (şifreli) + `email_hash` (pepper’lı SHA-256) ile adres saklanır; `POST /api/auth/password-reset/request` (herkese açık) numaralandırma korumalıdır — hesap yok/adres yok/pasif hesap **aynı** 200 mesajını alır, ayrım yalnız maskeli adresle denetime yazılır. `SMTP_HOST` yoksa 503 (“gönderildi” denmez), gönderim hatası 502 + `auth.password_reset_delivery_failed`. Bağımlılıksız SMTP istemcisi (`server/smtp.ts`: EHLO/STARTTLS/AUTH LOGIN/DATA, başlık enjeksiyonu reddi, nokta kaçırma) ve IP/kullanıcı saatlik hız sınırı (10/3, 429 + Retry-After; IP sayacı süreç içi). `tests/password-reset-email.test.ts`. Eksik: gerçek SMTP relay’in kurumda tanımlanması ve OIDC/SAML kurumsal kayıt. Adaptör hattı (bu tur): `src/lib/integrationAdapters.ts` + `src/lib/server/integrationProviders.ts` — değişken yok → sahte servis, hepsi tanımlı → gerçek servis, yarım → yapılandırılmamış (fail-closed); Yönetim → Sağlayıcılar sekmesi modu/eksik değişkenleri gösterir, «Bağlantıyı sına» sonucu `integration.probe` denetimine yazılır (`npm run test:integrations`). SSO adaptörü: OIDC keşif belgesi doğrulanır, akış `client_id`/`state` ile kurulur; sahte sağlayıcı bilet vermez, dönüş yolu yalnız göreli (açık yönlendirme korumalı). **SSO (OIDC) oturum devralma (bu tur):** `/api/auth/oidc/start` state/nonce/PKCE (S256) üretip HttpOnly çerezde saklar ve sağlayıcıya yönlendirir; `/api/auth/oidc/callback` kodu değişir, ID token'ı **RS256/JWKS** ile doğrular (`iss`/`aud`/`exp`/`nonce`; `alg:none`/HS256 reddi) ve yalnız yerel hesabı bulunan kullanıcı için oturum açar (otomatik hesap açılmaz; sonuç `auth.sso_login`/`auth.sso_denied` denetimine yazılır). Sahte/yarım yapılandırmada **oturum açılmaz** (503) — demo SSO'su gerçek kimlik gibi görünmez. `tests/oidc-sso.test.ts` (RFC 7636 vektörü + gerçek RSA anahtarıyla imza/`nonce`/`aud` hataları). **Yeni — SSO yaşam döngüsü (bu tur):** giriş politikası tek modülde (`src/lib/ssoPolicy.ts`): MFA kanıtı (`amr`/`acr`) **varsayılan zorunlu**, `auth_time` tazeliği (varsayılan 480 dk) ve isteğe bağlı e-posta alan adı listesi; sağlanmazsa callback 403 verir, yetkilendirme isteğine `max_age`/`acr_values` eklenir. **Rol yükseltme yalnız açık listeden:** `OIDC_ADMIN_GROUPS` boşsa IdP hiçbir rol veremez; liste doluysa yalnız **tam** grup eşleşmesi `yonetici` yapar (önek/joker yok), düşürme yapılmaz ve yükseltme `auth.sso_role_upgrade` denetimine yazılır. **Oturum IdP kimliğine bağlanır** (`user_sessions.idp_sub`/`idp_sid`, çalışma anında eklenir) ve **back-channel logout** (`POST /api/auth/oidc/backchannel-logout`) imzalı `logout_token` ile o kullanıcının SSO oturumlarını düşürür — token doğrulanmadan hiçbir oturum iptal edilmez, `nonce` taşıyan token reddedilir. `OIDC_SLO=1` ile çıkışta IdP `end_session_endpoint` adresine gidilir (yalnız https/localhost). **Yeni — SAML 2.0 SP (`src/lib/server/saml.ts` + `xmlC14n.ts`, `docs/SAML.md`):** kendi XML DSig/C14N doğrulayıcısı (DTD/ENTITY reddi, exclusive c14n, gömülü ve kapsayan imza), koşullar (süre/Audience/Recipient/InResponseTo/bearer), **tek kullanım** `saml_replay` tablosuyla (çok süreçte çalışır), `SAML_ALLOW_SHA1=0` ile SHA-1 reddi; AuthnRequest/RelayState imzalı HttpOnly çerezde (10 dk) taşınır, dönüş kodu kullanıcıya geneldir (`saml_error=dogrulama`), ayrıntı denetime yazılır. Uçlar: `/api/auth/saml/{start,callback,metadata}`; giriş ekranında düğme ve yarım yapılandırma uyarısı. Grup talebi `SSO_MEMBERSHIP_PREFIX` biçimindeyse çoklu üyelik senkronlanır; otomatik hesap açma `SAML_AUTO_PROVISION` ile kapatılabilir. Testler: `test:saml` (ağ/DB yok) ve `test:saml-integration` (sahte IdP + gerçek PostgreSQL).", action: "SAML SP kodu hazır ve **kurum kaydı rehberi** yazıldı (`docs/SAML_KURULUM.md`: ADFS/Entra ID/Keycloak talep kuralları, grup→rol, sertifika rotasyonu, 10 adımlı doğrulama, sorun giderme); SP metadata artık istenen talepleri (`AttributeConsumingService`) yayınlıyor. Kurulumda IdP metadata + sertifika girilmeli, ters vekil arkasında `SAML_ACS_URL` verilmeli. Gerçek OIDC sağlayıcısıyla kurum kaydı; SMTP relay’in kurumda tanımlanması ve kullanıcı e-postalarının doldurulması (kod hazır)." },
  "w-audit": { status: "kismi", priority: "P1", ours: "Hash zincirli, DB tetikleyicisiyle değiştirilemez denetim kaydı çalışıyor (kurcalama testi). AUTH_MODE=hesap kullanıldığında her işlem oturumdaki gerçek kullanıcıya atfedilir. SIEM aktarımı: her kayıt AYNI işlemde `audit_delivery` kuyruğuna CEF olarak yazılır; `AUDIT_SIEM_URL` tanımlıysa HMAC imzalı POST ile gönderilir, başarısızlıkta üstel geri çekilmeyle yeniden denenir (vazgeçilen satır silinmez, yönetici ekranında görünür). UDP syslog da isteğe bağlı. **Yeni — kimlik duruşu (`src/lib/authPosture.ts`):** `AUTH_MODE` artık büyük/küçük harf ve boşluk duyarsız okunur (önce `AUTH_MODE=Hesap` sessizce demo'ya düşüyordu); tanınmayan değer **kritik** raporlanır. Üretimde demo modu sessiz kalmaz: `/api/health` `auth.level=kritik` + `degraded:true`, Yönetim → Sistem sağlığı kritik satır, açılışta günlük uyarısı. `REQUIRE_ACCOUNT_AUTH=1` anonim oturumu tamamen kapatır (girişsiz istekler 401) — `AUTH_MODE`'a dokunmadan sertleştirme; readiness bozulmaz (`ok:true` + `degraded`). `tests/auth-posture.test.ts`. KALAN: üretimde `AUTH_MODE=hesap` zorunluluğunun **kurum politikası/dağıtım denetimi** olarak işletilmesi (kod tarafı hazır: uyarı + isteğe bağlı sert zorlama) ve SIEM imza sözleşmesi.", action: "Kurum politikası: üretimde AUTH_MODE=hesap + REQUIRE_ACCOUNT_AUTH=1; SIEM tarafında imza doğrulama sözleşmesi (kurum)." },
  "w-his": { status: "kismi", ours: "REST istem alımı (API anahtarlı, `x-api-key`) + FHIR R4 DiagnosticReport çıktısı. **Bu kayıt seviyesinde yapılanlar:** HL7 v2 MLLP alıcısı (`npm run hl7:mllp`, ORM^O01/ORU^R01 → ACK + sipariş yazımı), Modality Worklist (MWL C-FIND köprüsü + `/api/his/mwl`), **MPPS N-CREATE/N-SET** (`/api/his/mpps` + `npm run mpps:bridge`), **ADT A08/A31 güncelleme + A40/A41 birleştirme** (`/api/his/adt`) ve **çoklu AET yönlendirme** (`PACS_AET_ROUTES`). Ayrıntılı sınırlar `e-hl7-mwl` maddesinde. Kalan: DIMSE TCP yığını kurum ağ geçidinde ve RIS'ten otomatik sipariş çekme.", action: "Kurum ağ geçidi DIMSE bağlantısı; RIS'ten periyodik sipariş çekme." },
  "w-storage": { status: "var", ours: "Görüntüler sunucuda AES-256-GCM ile şifreli saklanır, tekilleştirilir, çalışma listesinden geri açılır. Tek düğüm dosya sistemi; nesne depolama/yedekleme sizin altyapınızdadır." },
  "w-deid": { status: "var", ours: "**Var:** `src/lib/dicomWrite.ts::zipAnonymized` — anonimleştirilmiş DICOM ZIP'i (ad/kimlik/tarih/kurum taşınmaz). **Yeni — PS3.15 tabanlı profil (`src/lib/dicomDeid.ts`):** etiket politikası tek yerde (sil/boşalt/değiştir/UID), çıktı `PatientIdentityRemoved=YES` + `DeidentificationMethod` + `BurnedInAnnotation=NO` beyanı taşır; hasta numarası ihracat başına **kriptografik** rastgele `ANON-XXXXXXXX` (Math.random değil). **Etiket düzenleyici:** dışa aktarma menüsündeki «Anonim DICOM (ZIP)» diyaloğu yalnız kimlik taşımayan alanları (çalışma açıklaması/bölge/protokol) düzenletir; kimlik alanları düzenlenemez; serbest metne yazılan tarih/11 haneli sayı/uzun rakam dizisi uyarı üretir (blok yok, karar kullanıcıda). `DEID_CUSTOM_TAGS` kuruma özel taşınmayacaklar listesi; `verifyDeidTags` çıktıyı denetler, `tests/deid.test.ts` gerçek baytları çözerek işaret/UID/sıra/kimlik yokluğunu doğrular.", action: "Kalan: piksele gömülü (burned-in) yazının otomatik tespiti/temizliği — bu adım elle inceleme prosedüründe (docs/VERI_SAHIBI_BASVURUSU.md §5); kuruma özel tam etiket tablosunun kurumda onaylanması." },
  "w-export": { status: "kismi", ours: "PNG, anonim DICOM (ZIP), cine video, tüm kesitler PNG (ZIP), anahtar kesitler DICOM KO, SR, FHIR, STL. **Yeni — MP4 çıktısı:** cine videosunda kapsayıcı `src/lib/videoCodec.ts` ile tarayıcının **gerçekten desteklediği** biçimden seçilir (MP4/H.264 → WebM/VP9 → VP8); `MediaRecorder.isTypeSupported` istisna atarsa aday atlanır, hiçbiri yoksa açık hata verilir. İndirme dosya adı ve bildirim aynı seçimden (`cineVideoFileName`) üretilir — \".mp4\" adıyla WebM baytları indirilmez. `tests/video-codec.test.ts` (13 assert: destek sırası, `prefer` yalnız sıralama, hata toleransı, kaynak sözleşmesi). CD/DVD/ISO ve süreli paylaşım bağlantısı yoktur.", action: "Kalan: hasta CD'si/ISO ve süreli paylaşım bağlantısı (tarayıcıda üretilemez, sunucu/nesne depolama gerekir); MP4 üretimi tarayıcı kodek desteğine bağlıdır (desteklenmeyen tarayıcıda WebM)." },
  "h-model-eval": { status: "kismi", ours: "**Kısmen + yeni — toplu değerlendirme, alt grup analizi ve CI kapısı:** `POST /api/ai/evaluate` (yalnız yönetici) kayıt defterindeki model sürümü için skor+etiket listesinden ROC-AUC (Mann-Whitney, bağlar ortalama sıra), 0.3/0.5/0.7 eşik tablosu (duyarlılık/özgüllük/PPV/NPV/F1), Brier ve ECE (10 bin) üretir; n≥20 ise kart notuna `[EVAL …]` satırı eklenir. **Alt grup analizi (yeni):** her örneğe isteğe bağlı `group` etiketi (≤40 karakter, kontrol karakterleri temizlenir; PHI taşımamalı) verilir; `evaluateSubgroups` grup başına n/P/N, AUC, Brier, ECE ve @0.5 metriklerini döndürür. n<20 veya tek sınıflı gruplar **`reliable=false`** + gerekçeli uyarıyla gelir; gruplar güvenilir → n → ad sırasıyla dizilir, en çok 20 grup rapora alınır (kalan `truncatedGroups`). **Çoklu karşılaştırma düzeltmesi YOKTUR**; alt gruplar kart/not güncellemesine girmez (yalnız genel rapor). Yanıt ve `model.evaluate` denetim satırı grup sayısı/güvenilir sayı/gruplanmamış/kırpma taşır (vaka kimliği taşımaz). **CI kapısı (yeni):** `scripts/eval-model.ts` aynı saf çekirdeği JSON dosyasından çalıştırır (`npm run eval:model -- --cases … [--min-auc] [--min-sensitivity] [--min-specificity] [--max-ece] [--json]`); eşik altında **çıkış kodu 1**, geçersiz girdi 2; null metrik başarısızdır (sessiz geçiş yok). CI'da `test:model-eval` sentetik fixture ile ayrı adım olarak koşar (`tests/fixtures/model-eval-cases.json`). Testler: `test:model-eval-subgroups` (43 assert: grup doğrulama, sıralama/kırpma, tek sınıf, eşik kapısı, CLI argümanları) + mevcut `test:model-evaluate`. **Kalan:** gerçek dış kohort doğrulaması ve alt grup analizinin kurum verisiyle yorumlanması (çoklu karşılaştırma düzeltmesi/Fine-Gray gibi istatistiksel plan dâhil), CI'da gerçek model skorlarının üretilmesi (ai-worker entegrasyonu), alt grup bazlı eşik politikası. Dürüst sınır: CI fixture'ı sentetiktir; klinik performans kanıtı değildir.", action: "Kalan: dış kohort/alt grup doğrulaması kurum verisiyle (istatistiksel plan), CI'da gerçek model skorları (ai-worker) ve alt grup bazlı eşik politikası." },
  "h-cohort": { status: "kismi", ours: "**Kısmen + yeni — kohort oluşturucu:** `src/lib/cohort.ts` saf çekirdek (49 assert): yedi süzgeç — modalite, gövde bölgesi (içerir), tarih aralığı, çalışma durumu, triyaj alt sınırı, rapor durumu, kesit alt sınırı — ad/tanım doğrulaması, insan-okur özet ve CSV formül enjeksiyonu savunması (`= + - @` → tek tırnak). `cohorts` tablosu **kurum kapsamlı kayıtlı süzgeçler** tutar (aynı kurumda ad benzersiz). Uçlar: `GET/POST /api/cohorts`, `POST /api/cohorts/preview`, `DELETE /api/cohorts/[id]`, `GET /api/cohorts/[id]/export?format=csv|json`. «Rapor durumu» **en son rapor** üzerinden değerlendirilir; «yok» hiç raporu olmayan çalışmalardır. Dışa aktarım **de-identified manifesttir**: hasta adı/numarası ve serbest açıklama YOK; yalnız çalışma UID'si, modalite, bölge, tarih, kesit sayısı, durum, triyaj skoru, rapor durumu. Yanıt akışlı yazılır (parça parça), en çok 5000 satır — sınır aşılırsa sessiz kırpma yerine `truncated` + `x-cohort-truncated: 1`. Önizleme ilk 50 satırı gösterir. Yetki: önizleme/okuma oturumlu tüm roller, kaydetme/silme/dışa aktarım radyolog/yönetici; kurum dışı kohort 404/403, çalışma sorgusu `studyOrgCondition` ile sınırlanır. Arayüz: Çalışma listesi → **Kohort** sekmesi (süzgeç formu, sayaç + örnek tablo, kayıtlı kohortlar, CSV/JSON indirme). Denetim: `cohort.create`, `cohort.delete`, `cohort.export` (sayı + kırpma bayrağı; PHI yok). Testler: `test:cohort` + `test:cohort-integration` (gerçek PostgreSQL: süzgeçler, son-rapor kuralı, kurum kapsamı, de-id manifest, silme). **Kalan:** kohort → toplu anonim DICOM ZIP orkestrasyonu (mevcut anonim DICOM dışa aktarımı çalışma başına çalışır), gerçek veritabanı imleciyle streaming (şu an akışlı yanıt + bellek içi 5000 satır), kohort istatistik panosu ve zamanlanmış dışa aktarım.", action: "Kalan: kohort → anonim DICOM ZIP toplu dışa aktarım, DB imleçli streaming, kohort istatistikleri ve zamanlanmış aktarım." },
  "h-label": { status: "kismi", ours: "**Kısmen + yeni — ekip çalışma etiketleri:** Sabit sözlük (`src/lib/studyLabels.ts`): tümör konseyi, ikinci okuma, acil, takip, eğitim, araştırma, kalite — **serbest metin/not yoktur**, dolayısıyla hasta kimliği taşımaz. Kayıt **append-only** (`study_label_events`): ekleme/kaldırma olayı silinmez; görünen küme olayların `seq` sırasıyla katlanmasıyla türetilir, sürüm = son olay sırası, geçmiş «kim ne zaman» olarak ekipte görünür. Eşzamanlı yazım çalışma satırı `select … for update` kilidi + `(study_id, seq)` benzersiz indeksiyle serileşir; yinelenen ekleme/olmayanı kaldırma **olay yazmaz** (idempotent). `GET/POST/DELETE /api/studies/[id]/labels`: okuma tüm oturumlu rollerde, yazma yalnız radyolog/yöneticide; kurum kapsamı dışındaki çalışma **404** (varlık sızıntısı yok), her değişiklik `study.label_add/remove` denetim satırına yazılır. Arayüz: çalışma listesi satırındaki 🏷 düğmesi → etiket çipleri, sürüm ve geçmiş; salt okunur roller düğmeleri pasif görür. Testler: `test:study-labels` (34 assert: katlama/sıra/yineleme/geçersiz seq) + `test:study-labels-integration` (gerçek PostgreSQL: idempotentlik, sürüm, append-only, CASCADE). **Kalan:** etikete göre iş listesi filtresi/rozeti ve bildirim/atama akışı, özel (kuruma ait) etiket sözlüğü yönetimi, dış etiketleme platformu (MONAI Label) köprüsü; çalışma başına 500 olay sınırı vardır.", action: "Kalan: etikete göre filtre/rozet ve bildirim-Atama akışı, kuruma özel sözlük yönetimi, dış platform köprüsü." },
  "t-disclaimer": { ours: "Üst çubuk, durum çubuğu, panel ve rapor çıktısında; model kartı ve DEMO/kural tabanlı etiketleri. **Amaçlanan kullanım ve sürüm tek kaynaktan** (`src/lib/intendedUse.ts`): «ℹ️ Hakkında» paneli kullanıcı kitlesini, amaçlanan/amaçlanmayan kullanımları, bilinen sınırları ve düzenleyici durumu (CE/FDA/IVDR YOKTUR) gösterir ve panoya kopyalar; durum çubuğunda `v<sürüm> (derleme <kimlik>)` tıklanabilir uyarı, yazdırma raporunun altbilgisinde sürüm + düzenleyici durum yer alır (`tests/intended-use.test.ts`)." },
  "t-mdr": { status: "kismi", ours: "Kodla tamamen çözülemez; belgeler ve izlenebilirlik eklendi. docs/RISK_YONETIMI.md (ISO 14971 biçiminde genel + model bazlı risk tabloları, kalan risk) ve docs/KLINIK_DOGRULAMA_PLANI.md hazır. Yönetim → Uyum sekmesindeki 12 maddelik takip listesi devrede. **Uyum dosyası üreteci (bu tur):** `src/lib/complianceDossier.ts` amaçlanan kullanımı, sınıflandırma durumunu (MDR/FDA/IEC 62304 — karar değil), 10 satırlık kanıt→gereksinim izlenebilirliğini (her satır gerçek test komutuna bağlı; komutsuz satır «kanıtlı» sayılmaz) ve **canlı kıyaslama tablosundan türetilen açık P0 kalemlerini** tek dosyada toplar. `/api/admin/compliance/dossier` (yalnız yönetici, `format=md|json`, indirme `compliance.dossier` denetimine yazılır) ve Yönetim → Uyum sekmesindeki indirme düğmeleri; `tests/compliance-dossier.test.ts`. Sertifika/beyan değildir. Amaçlanan kullanım/sınıflandırma, ISO 13485/62304/14971 sertifikası ve klinik değerlendirme kurumsal süreçler olarak açık.", action: "Kurum kalite dosyasına kabul: sınıflandırma kararı, klinik değerlendirme ve sertifikalar; hukuki danışmanlık (dosya iskeleti hazır)." },
  "t-privacy": { status: "kismi", priority: "P0", ours: "Veriler diskte AES-256-GCM ile şifreli ve saklama politikası var; kimlik+MFA+rol denetimi ve sunucu taraflı oturum iptali çalışıyor. **Yeni — TLS zorunluluğu:** `REQUIRE_TLS=1` (ters vekil `x-forwarded-proto` bildirir) veya `REQUIRE_TLS=direct` ile TLS'siz sayfa istekleri https'e yönlendirilir, TLS'siz API istekleri **426** ile reddedilir; sağlık uçları/statik varlıklar muaf. HSTS başlığı (`max-age`, `includeSubDomains`, isteğe bağlı `preload`) TLS'li yanıtlarda yazılır (`tests/webhard.test.ts`). **Yeni — erişim anomalisi (KVKK):** Yönetim → Güvenlik sekmesi, son 7 günün denetim kaydını ve başarısız giriş denemelerini kural tabanlı tarar (10 dk'da ≥25 farklı çalışma açma, 1 saatte aynı çalışmayı ≥12 kez açma, 22:00–07:00 görüntüleme, ≥6/20 dışa aktarım-paylaşım, 15 dk'da ≥8 başarısız giriş/kullanıcı veya ≥20/IP); yüksek önemdeki YENİ anomaliler bildirim kanallarına + denetim kaydına (`security.access_anomaly`) bir kez yazılır (idempotency `accessAnomalyAlerted`). Heuristiktir, disiplin kanıtı değildir — önce kişiye sorulur. **SSO gizliliği:** oturum jetonları URL'de taşınmaz; `state`/`nonce`/PKCE verifier yalnız HttpOnly çerezde (10 dk) tutulur, callback sonrası silinir; ID token doğrulanmadan oturum açılmaz. **Yeni — alan düzeyi maskeleme:** `src/lib/fieldAccess.ts` matrisi `GET /api/studies` yanıtında sunucuda uygulanır (hasta adı baş harf, hasta no son 4, yaş gizli; yönetici/radyolog tam). **Yeni — veri sahibi başvuru/silme akışı (`erasurePolicy.ts` + `erasureRepo.ts` + `/api/privacy/erasure` + Yönetim → Güvenlik):** personel gerekçeli başvuru açar, kararı yalnız yönetici verir; onayda eşleşen çalışmaların ve ölçüm geçmişinin ad/hasta no/yaş alanları `ANONIM`/`TR-000000` ile anonimleştirilir, satırlar **silinmez** (tıbbi saklama yükümlülüğü ve denetim izi); üç aşama da denetime yazılır (`privacy.erasure_request/approved/rejected`). **Sınır açıkça:** rapor serbest metni, DICOM pikselleri/PixelData ve yedekler otomatik temizlenmez — elle inceleme ve yedek imha prosedürü gerekir (yanıt/denetim `manualReviewRequired` yazar). Testler: `test:privacy-erasure`, `test:field-access`. Eksik: kurumsal KMS/süreçler, e-posta ile kendi kendine parola sıfırlama ve yedeklerdeki kimliğin imhası (kurum prosedürü).", action: "Kurumda TLS sonlandırma + `REQUIRE_TLS=1`; başvuru kayıtlarının kurumsal süreçle (yazışma, kimlik doğrulama) eşlenmesi, rapor metni/DICOM piksel temizliği ve yedek imhası (elle/kurum prosedürü)." },
  "t-automation": { ours: "Bulgular 'Onay bekliyor' gelir; hekim her bulguyu işaretlemeden onay verilemez (sunucuda da zorunlu); reddedilen/düzenlenen bulgu için gerekçe zorunlu (`findingsReason`) ve hekim kararı AI önerisinden ayrı saklanır (onay haritası + gerekçe, sürüm anlık görüntüsünde); skor 'kalibre değil' etiketli; demo/motor yok durumları açık. Uyuşmazlık panosu Yönetim → AI sekmesinde (kategori bazlı oran + gerekçeler). Kesinlik tablosu **model + beyan edilen kart sürümü** bazındadır ve her çalışma için **yalnız en son rapor** sayılır (revizyonlar sayıyı şişirmez; taslak sayısı panelde ayrıca yazılır). **Yeni — eşik uyarısı:** /api/ai/performance, ≥10 kararlı kategoride uyuşmazlık ≥%30 olduğunda yöneticiye bildirim üretir: tanımlı kanallara (yükselen oran yükselmedikçe bir kez — dedupe `aiDisagreementAlerted`) ve her durumda denetim kaydına (`ai.disagreement_alert`, motor/kategori/oran/kanal sonucu); panelde rose banner ve gerekçe sınıfı özeti gösterilir. Gerekçeler kural tabanlı sınıflara ayrılır (artefakt/kalibrasyon/yanlış pozitif/anatomik varyant/teknik/diğer; LLM yok — `src/lib/disagreementAlert.ts`, `tests/disagreement-alert.test.ts`). Uyarı modeli DEĞİŞTİRMEZ.", action: "Kalan: sınıflandırılmış gerekçe özetinin model sahibine teslim iş akışı ve yeniden eğitim sonrası doğrulama protokolü (kurumsal); kalibrasyon geri beslemesi." },
  "v-vr": { status: "var", ours: "WebGL2 ışın izleme: VR (renk/opaklık aktarım işlevi, gölgelendirme) ve MIP; kemik/yumuşak doku/gri/sıcak ön ayarları, fare ile döndürme/yakınlaştırma. Eşik yüzeyinden ikili STL dışa aktarma (RAS, mm; normaller dışa bakıyor, küre testinde hacim hatası %0,4). **Yeni — kesme düzlemi:** ‘Kırp’ ile Sağ/Sol · Üst/Alt · Ön/Arka ekseninde düzlem konumu kaydırıcısı; ‘Yön ⇄’ düğmesi düzlemin hangi yarısının görüneceğini takaslar; ışın izlemede düzlemin attığı taraftaki örnekler atlanır (`src/lib/vrClip.ts`; tests/vr-clip.test.ts, shader sözleşmesi kaynak denetimli — WebGL ile görsel doğrulama yapılmadı). VR yalnızca görselleştirmedir. **Yeni — segmentasyondan yüzey (STL):** hekimin düzenleyicide çizdiği maske (`localStorage`, `segSurface.ts`) 0/1 hacme çevrilip **eşik yoluyla aynı** marching tetrahedra çekirdeğiyle (`volume.ts::marchingTets`) yüzeye dönüştürülür; ölçek/kesit aralığı ve RAS mm dönüşümü seri geometrisinden gelir. Maske boyutu seriyle uyuşmazsa sessiz yanlış konum yerine **açık hata**, boş maske boş mesh döner; STL indirme menüsünde «Kaynak: Segmentasyon maskesi» seçilir (eşik alanı devre dışı). `tests/seg-surface.test.ts` (12 assert): x/z hizası, hacim (izotropik + anizotropik kesit), kaba örnekleme, boş maske, boyut uyuşmazlığı, JSON gidiş-dönüşü ve maske↔eşik üçgen eşdeğerliği. SINIR: yüzey voksel sınırlarından üretilir (yarım voksel yumuşatma yok), radyoterapi doz hesabı için değildir.", action: "Kalan: gerçek GPU'da görsel doğrulama ve segmentasyon yüzeyinden alan/hacim raporlaması (3B baskı doğrulaması dahil). **Yeni — kemik çıkarma (BT):** ‘Kemik çıkar’ belirli HU eşiğinin üstündeki vokselleri gizler (kaydırıcı 100–1000 HU, varsayılan 300); VR/MIP ışın izlemede atlanır. **Yeni — mesh düzgünleştirme:** STL indirme sırasında opsiyonel Taubin λ|μ (varsayılan 12 çift) — sentetik kürede hacim kayması %0,17, pürüzlülük 0,41→0,07 mm (tests/mesh-smooth.test.ts)." },
  "d-close-loop": { status: "var", priority: "P1", ours: "Tam zincir: bildirim → **alındı** → **iletim kanıtı** (relayedTo/relayedAt) → **eskalasyon** (rol + kişi ayrı alanlarda) → **sonucun doğrulandığı kayıt**. Süre politikası önem derecesine göre (kritik 15 dk alınma / 30 dk eskalasyon, yüksek 60/120, diğer 240) `src/lib/closeLoopRules.ts` içinde saf kural; uygulama `src/lib/server/closeLoopSweep.ts`. **Otomatik çalışır:** `POST /api/notifications/sweep` (Bearer `CRON_SECRET`; tanımsızsa uç kapalı) + `scripts/close-loop-sweep.mjs` (cron/systemd, `--direct` DB yolu) + arayüzde 5 dakikalık oturumlu tarama ve masaüstü bildirimi. Eskalasyon bir kez; hatırlatma 15 dk'da bir (`last_reminder_at`, `reminder_count`). Takip görevlerinin geciken/bugün/yaklaşan tarihleri aynı taramada uyarı üretir (24 saatte bir). **Kanıt:** her adım hash zincirli denetim kaydında (`notify.ack/relay/escalate/remind/followup_due/sweep`); `GET /api/notifications?ledger=1` kimliksiz kapanış defteri verir. Gerçek PostgreSQL testi: `tests/close-loop.integration.ts`. Ayrıntı: `docs/KAPANIS_DONGUSU.md`. SINIR: e-posta/SMS/çağrı sağlayıcısı ve nöbet çizelgesi kurum entegrasyonu, HBYS denetim birleştirme.", action: "Kurum entegrasyonu: nöbet çizelgesi → eskalasyon hedefi, HBYS denetim birleştirme, mobil push." },
  "d-followup": { status: "var", priority: "P1", ours: "Onaylı raporun «Öneri» metni otomatik takip görevine dönüşür (modalite/bölge/süre/durum; biyopsi ve kritik ifadelerde varsayılan süre). **Tarih disiplini:** kovalar (geciken → bugün → yaklaşan 14 gün → ileri → tarihsiz; eşit tarihte kritik önce), kalan gün etiketi, CSV. **Otomatik uyarı:** kapanış döngüsü taraması geciken/bugün/yaklaşan görevler için uyarı üretir ve `notify.followup_due` denetim satırı yazar (24 saatte bir). **Kapanış kanıtı:** «Sonuç» ile kapatmada sonuç metni (`outcome_text`) ve doğrulayan kişi/zaman (`confirmed_by_name`, `confirmed_at`) saklanır; arayüz «doğrulama kaydı yok» derse sessizce tamam sayılmaz. HBYS/RIS iadesi eşleme (rapor kimliği → çalışma UID → tek aday; belirsizse eşleşme YAPILMAZ) + HL7 ORU/FHIR DiagnosticReport çekimi (`resultPull.ts`) aynı kapanış yolunu kullanır. **Yeni — zamanlanmış çekim (sunucu):** `POST /api/his/results/sweep` (`cronAuth`: Bearer CRON_SECRET ya da hesap modunda radyolog/yönetici; demo modunda yalnız Bearer) vade kontrolünü kendisi yapar: süre dolmadıysa `ran:false` + `nextDueAt`, kapalıysa `ran:false`, elle `force:true`, önizleme `dryRun:true` (kuyruğa yazmaz, son turu ilerletmez). Zamanlama `his.resultPullSchedule` (varsayılan kapalı/15 dk, aralık 5–1440 tam sayı), son tur `his.resultPullLastRun` yalnız **sayaç** taşır. FHIR adresi/anahtarı ortamda (`FHIR_URL`, `FHIR_TOKEN` ya da `FHIR_USER`+`FHIR_PASSWORD`); eksikse **503** + eksik değişken adları, başarısız tur kaydedilir ve sonraki deneme aralık kadar bekler (aynı hatayı saniyede bir tekrarlamaz). Gerçek tur: Bundle → `bundleToResults` (köprüyle aynı ayrıştırma) → şifreli `his_results` → görev kapatma. Düzeltmeler: FHIR `imagingStudy` **dizisi** okunuyor (tek nesne de) — dizi okunmadığında çalışma UID'si boş kalıp görev sessizce eşleşmiyordu; boş/geçersiz sonuç zamanı turu düşürmüyor. Yönetim → Entegrasyon kartı aralığı kaydeder, son tur/vade gösterir, «Şimdi çek»/«Önizleme» sunar. Denetim: `his.result_pull_schedule`, `his.result_pull`. Kanıt: `test:result-pull-schedule` (44) + `test:result-pull-sweep-integration` (gerçek PostgreSQL: 401/yanlış Bearer, 400, kayıt/okuma, 503+eksik env+başarısız tur, erken tur atlanır, gerçek çekimde 2 kabul/1 görev kapanır/şifreli metin, önizleme yazmaz ve ilerletmez). SINIR: zamanlama **kurulum düzeyinde** (kurum başına aralık yok), cron zamanlayıcısı ve FHIR kimliği kurumdadır.", action: "Kurum HBYS/RIS prod konfigürasyonu (FHIR adresi/anahtarı ortamda) ve kurum başına ayrı çekim aralığı." },
};
export const GAP_ITEMS: GapItem[] = BASE_ITEMS.map((i) => ({ ...i, ...(PATCHES[i.id] ?? {}) }));

export const COMPETITORS: Competitor[] = [
  {
    name: "RadiAnt", type: "viewer", focus: "Windows masaüstü; hız ve sadelik",
    strengths: [
      "Çok hızlı 2D, MPR, 3D VR; MIP/MinIP/Avg kalın kesit",
      "Seri senkronizasyonu, cross-reference çizgileri, 3D imleç",
      "Elips/çokgen/Cobb/deviation ölçümleri, füzyon, TIC, DSA",
      "CD/DVD, klasör, ZIP; JPEG/JPEG2000/JPEG-LS/RLE sıkıştırma çözme",
    ],
    learn: "Hız, ölçüm çeşitliliği ve hasta CD'sinden tek tıkla açma.",
  },
  {
    name: "OHIF", type: "viewer", focus: "Web tabanlı, sıfır kurulum, DICOMweb",
    strengths: [
      "Tarayıcıda çalışır; PACS ile DICOMweb üzerinden konuşur",
      "MPR, hanging protocol, segmentasyon, SR desteği",
      "Eklenti mimarisi; MONAI Label ile AI destekli etiketleme",
    ],
    learn: "Mimari olarak bize en yakın rakip; DICOMweb ve eklenti modeli yol gösterici.",
  },
  {
    name: "Weasis", type: "viewer", focus: "Çapraz platform, PACS entegrasyonlu",
    strengths: [
      "Key Object notları, hanging protocol, SR/ECG/RT desteği",
      "MPR, MIP ve v4 ile 3D hacim görüntüleme",
      "Hastane ve araştırma kullanımı; DICOMweb",
    ],
    learn: "Key image ve yapısal rapor nesneleriyle klinik iş akışı.",
  },
  {
    name: "Horos", type: "viewer", focus: "macOS; OsiriX tabanlı",
    strengths: [
      "MPR, 3D VR, füzyon",
      "Geniş eklenti ekosistemi",
      "OsiriX MD ile FDA/CE onaylı klinik kullanım seçeneği",
    ],
    learn: "Eklenti mimarisi ve klinik onaylı sürüm modeli.",
  },
  {
    name: "3D Slicer", type: "viewer", focus: "Araştırma düzeyi analiz ve segmentasyon",
    strengths: [
      "Segmentasyon, registration, 3D/4D görselleştirme",
      "150+ eklenti; yapay zeka araştırma araçları",
    ],
    learn: "Segmentasyon ve nicel analiz derinliği.",
  },
  {
    name: "MedDream", type: "viewer", focus: "Web radyoloji görüntüleyici",
    strengths: [
      "Hanging protocol, Key Object, Presentation State, CAD işaretleri",
      "PET-CT füzyon, 4D, montaj, panel bölme",
    ],
    learn: "Klinik düzen ve ilişkili tetkik yönetimi.",
  },
  {
    name: "MicroDicom", type: "viewer", focus: "Windows; ücretsiz başlangıç sürümü",
    strengths: [
      "Ücretsiz sürüm kişisel/ticari olmayan kullanım için tam işlevli",
      "DICOM görüntüleme, temel ölçüm, MPR, DVD/CD okuma",
      "Kurulumu hafif; klinik dışı istasyonlarda yaygın",
    ],
    learn: "Ücretsiz sürümün kapsamını net anlatmak — beklenti yönetimi ve sadelik.",
  },
  {
    name: "OsiriX", type: "viewer", focus: "macOS; araştırma + MD (onaylı) sürümü",
    strengths: [
      "MPR, 3D VR, PET-CT füzyon, TIC eğrisi",
      "Açık kaynak temel + OsiriX MD ile regüle klinik sürüm ayrımı",
      "Geniş eklenti ve betik ekosistemi",
    ],
    learn: "Açık kaynak çekirdeği korurken regüle edilmiş sürümle iş modeli kurma.",
  },
  {
    name: "Aidoc", type: "ai", focus: "Akut bakım triyajı ve çok bulgulu BT yapay zekası",
    strengths: [
      "PACS'e DICOM ile entegre; çalışma listesini yeniden önceliklendirir",
      "EHR gelen kutusu, mobil push ve çağrı cihazıyla çok kanallı bildirim",
      "Analitik panoları: bildirim→okuma→tedavi süreleri",
      "Çok sayıda ayrı onaylı modül (üretici/derleme kaynaklarına göre; ICH, PE, C-omurga kırığı, inme)",
    ],
    learn: "Yapay zekayı ayrı bir ekran değil, çalışma listesinin içine gömmek; bildirim ve denetim izi.",
  },
  {
    name: "Viz.ai", type: "ai", focus: "İnme ve nörovasküler/kardiyak ekip koordinasyonu",
    strengths: [
      "Büyük damar tıkanıklığı ve kanama odaklı tespit",
      "Mobil uygulamayla bakım ekibine anında bildirim",
      "Tedavi süresinde ölçülmüş iyileşme (kaynaklarda dakika düzeyinde azalma bildirilir)",
    ],
    learn: "Tespitten sonra iletişim: kim, ne zaman, ne gördü — kayıt altında.",
  },
  {
    name: "Lunit", type: "ai", focus: "Akciğer grafisi ve mamografi yapay zekası",
    strengths: [
      "Isı haritası (heatmap) çıktısı ve REST API",
      "Lezyon olasılık skorları; nodül odaklı BT modülü",
    ],
    learn: "Isı haritası + olasılık skoru ile açıklanabilir sunum.",
  },
  {
    name: "Annalise", type: "ai", focus: "Geniş anatomik kapsam (akciğer grafisi, BT beyin)",
    strengths: [
      "Çok sayıda bulguyu tek geçişte tarama",
      "Rutin PACS iş akışına entegrasyon",
    ],
    learn: "Tek modelle geniş bulgu kapsamı ve bulgu-bazlı sunum.",
  },
  {
    name: "Gleamer", type: "ai", focus: "Travma/MSK ve akciğer grafisi",
    strengths: [
      "Bayraklar PACS içinde görünür; hekim kabul/ret eder",
      "Kırık ve akciğer bulguları için hafif iş akışı",
    ],
    learn: "Hekimin tek tıkla kabul/ret ettiği hafif etkileşim.",
  },
  {
    name: "Rad AI", type: "report", focus: "Üretken yapay zeka ile rapor/izlenim",
    strengths: [
      "Dikte edilen bulgulardan taslak izlenim ve kılavuz önerisi",
      "Hekimin dilini ve üslubunu öğrenir",
      "Değişmeyen kontrollerde yalnızca değişimin dikte edilmesi",
    ],
    learn: "İzlenim taslağı ve kişiselleştirme; takip önerilerinde standartlaşma.",
  },
  {
    name: "PowerScribe", type: "report", focus: "Konuşma tanıma ve yapısal raporlama",
    strengths: [
      "Konuşma tanıma, ortam (ambient) modu",
      "Yapısal veri ve RSNA/ACR ortak veri öğeleri (CDE)",
      "Karar desteği ve takip izleme",
    ],
    learn: "Yapısal veri modeli ve standart terminoloji.",
  },
  {
    name: "RadPal", type: "report", focus: "Dikte tabanlı rapor/izlenim asistanı",
    strengths: [
      "Dikteden yapısal rapor ve izlenim",
      "ACR Appropriateness Criteria sihirbazı",
      "Sıfır veri saklama iddiası",
    ],
    learn: "Hafif, mevcut dikte araçlarına eklenen yardımcı modeli.",
  },
];

const ROADMAP_OLD: RoadmapPhase[] = [
  {
    id: "faz0", title: "Faz 0 — Dürüstlük ve güvenlik zemini", timeframe: "Bu turda yapıldı",
    goal: "Yanıltıcı çıktıları kaldır; okunamayan veriyi sessizce işleme.",
    itemIds: ["t-disclaimer", "t-automation", "r-review", "f-pixel", "f-open", "f-series"],
  },
  {
    id: "faz1", title: "Faz 1 — Gerçek ve güvenli çekirdek", timeframe: "1–3 hafta",
    goal: "Gerçek veriyi aç, kullanıcıyı tanı, her şeyi kaydet.",
    itemIds: ["f-codec", "w-auth", "w-audit", "r-version", "m-persist", "a-card", "w-deid", "t-privacy"],
  },
  {
    id: "faz2", title: "Faz 2 — Workstation çekirdeği", timeframe: "3–6 hafta",
    goal: "RadiAnt/OHIF düzeyinde okuma konforu.",
    itemIds: ["v-mpr", "v-xref", "v-mip", "v-hanging", "v-compare", "m-shapes", "m-key", "v-perf"],
  },
  {
    id: "faz3", title: "Faz 3 — Gerçek yapay zeka", timeframe: "6–12 hafta",
    goal: "Simülasyonu gerçek model çıktısıyla değiştir; hekimi sürece bağla.",
    itemIds: ["a-model", "a-heat", "a-triage", "a-feedback", "a-uncert", "a-notify", "r-template", "r-dictate", "r-genai"],
  },
  {
    id: "faz4", title: "Faz 4 — Entegrasyon ve uyum", timeframe: "3–6 ay",
    goal: "Hastane ortamına ve düzenleyici yola hazırlan.",
    itemIds: ["w-pacs", "w-storage", "w-worklist", "r-esign", "r-export", "a-prior", "t-validation", "t-mdr", "w-his"],
  },
];

export const ROADMAP: RoadmapPhase[] = [
  { id: "done", title: "Bu turda tamamlananlar (test edildi)", timeframe: "Tamam", goal: "Gerçek veri, güvenlik temeli, workstation çekirdeği.", itemIds: ["f-codec", "w-auth", "w-audit", "r-version", "t-privacy", "m-persist", "w-storage", "w-worklist", "v-mip", "v-mpr", "a-model", "a-card", "w-deid", "r-template", "r-structured-score", "a-calcium"] },
  { id: "code", title: "Sıradaki mühendislik işleri (kodla yapılabilir)", timeframe: "1–3 ay", goal: "Kalan teknik boşluklar.", itemIds: ["v-vr", "v-mpr", "f-codec", "m-shapes", "r-export", "w-pacs", "v-perf", "v-hanging", "f-objects"] },
  { id: "ai", title: "Gerçek model ve doğrulama", timeframe: "3–9 ay", goal: "Lisanslı/doğrulanmış modeller + kendi verinizde ölçüm.", itemIds: ["a-model", "a-heat", "a-uncert", "t-validation", "a-track", "a-prior", "a-knee"] },
  { id: "org", title: "Kurum/üretici süreçleri (kodla bitmez)", timeframe: "Sürekli", goal: "Düzenleyici uyum, NES, altyapı ve entegrasyon sözleşmeleri.", itemIds: ["t-mdr", "r-esign", "t-privacy", "w-his", "a-notify", "w-pacs"] },
];

/**
 * Eski serbest "kaynak listesi" kaldırıldı: kaynaklar artık satır bazında
 * `src/lib/gapSources.ts` kayıt defterinden gelir (doğrulama tarihi + yöntemi ile).
 */

/**
 * Önerilen aday modüller — **henüz KOD YOKTUR**.
 *
 * Kıyaslama tablosuna (GAP_ITEMS) girmezler: tablo yalnız gerçek kod varsa
 * "var/kısmi" der. Bu liste, yol haritasını seçerken değerlendirilecek
 * dürüst adaylardır; her biri ancak kod + test + kaynaklı satır ile tabloya
 * taşınır. Lisans/kanıt satırları 2026-11-26 tarihinde incelenmiştir.
 */
export interface CandidateModule {
  id: string;
  /** Kısa ad + ne yapar */
  title: string;
  /** Görüntüleme alanı / modalite */
  field: string;
  /** Lisans durumu — tabloya girmeden ÖNCE çözülmesi gereken ilk engel */
  license: string;
  /** Kanıt/kanıt düzeyi (varsa) */
  evidence: string;
  /** Kodla kapanmayan önkoşul */
  blocker: string;
  /** Beklenen klinik/operasyonel değer */
  value: string;
  /** Sıradaki aday olarak işaretli mi */
  nextUp?: boolean;
}

export const CANDIDATE_MODULES: CandidateModule[] = [
  {
    id: "help-center-live",
    title: "Canlı kılavuz — arayüzden “bu düğme ne yapar?” sorusuna yerinde yanıt",
    field: "Uygulama içi yardım · her ekran",
    license: "Özgün içerik — lisans engeli yok (depo içi metin + ekran görüntüsü)",
    evidence: "Bugün /resimlianlatim + /yardim + MENU_KILAVUZU var; hiçbiri ekranın kendisinden bağlamsal olarak açılmıyor",
    blocker: "Her düğmeye kararlı `helpId` etiketi eklenmesi (Workstation 2.000+ satır), içerik şeması ve guide-coverage testinin genişletilmesi",
    value: "Yeni kullanıcı için öğrenme süresini kısaltır; yanlış düğme riskini azaltır (klinik yazılımda doğrudan güvenlik)",
  },
  {
    id: "admin-backup-restore-ui",
    title: "Yedekten geri yükleme sihirbazı (manifest seç → plan → onay → rapor)",
    field: "Yönetim · DR",
    license: "Özgün kod — ek lisans yok",
    evidence: "`/api/admin/backup` POST plan üretiyor; arayüzü yok. `planRestore`/`verifyManifest` testli",
    blocker: "Gerçek dosya içeriği manifestte olmadığı için depo erişimi gerekir; çok adımlı onay + denetim kaydı tasarımı",
    value: "DR tatbikatı ekrandan uçtan uca yapılabilir; yedek gerçekten geri yüklenebilir mi sorusu kanıtlanır",
  },
  {
    id: "i18n-report-body",
    title: "Rapor gövdesi ve hasta mektubunun tam çok dilli üretimi",
    field: "Raporlama · çok dillilik",
    license: "Özgün şablonlar — tıbbi çeviri için kurum/uzman onayı gerekir",
    evidence: "83 dil arayüz çevirisi var; hasta mektubu TR/EN/DE. Rapor gövdesi Türkçe",
    blocker: "Tıbbi metin çevirisinin hekim onayından geçmesi; şablon makrolarının dile duyarlı hâle getirilmesi",
    value: "Yabancı hastaya taburculuk/takip mektubu; kurumlar arası paylaşımda dil engeli kalkar",
  },
  {
    id: "skm-tea-validation",
    title: "Doğrulama hattı — SKM-TEA (Stanford AIMI) / OAI referans maskeleriyle Dice ölçümü",
    field: "MR diz · segmentasyon validasyonu",
    license: "SKM-TEA: Stanford AIMI kaydı + ücretsiz araştırma lisansı; OAI (iMorphics 88 tarama): kayıt/DUC gerekli",
    evidence: "NeurIPS 2021 Datasets & Benchmarks — 155 qDESS MR, 6 yapı maskesi + 16 patoloji kutusu (DICOM/NIfTI/HDF5); OAI 88 iMorphics taraması (nnunet_knee'nin eğitim alanıyla aynı aile)",
    blocker: "KIYASLAMA HENÜZ YAPILMADI — depoda ölçülmüş hiçbir Dice/HD95 değeri yoktur; veri indirilmemiştir. Kayıt (kullanıcı kararında) + ~15–20 vaka indirme + Dice/HD95 ölçüm betiği gerekir (dipnot: sekans farkı nedeniyle skorlar eğitim Dice'ından düşük beklenir)",
    value: "a-knee modülünün dürüst sayısal kalite ölçümü — sonuç kıyaslama sayfasına ve model kartına yazılır",
    nextUp: true,
  },
  {
    id: "mrnet-tear",
    title: "Diz MR menisküs yırtık / anormallik sınıflaması — MRNet (Stanford)",
    field: "MR diz · yırtık sınıflandırma",
    license: "Veri: Research Use Agreement (Stanford) — yeniden dağıtım yok; hazır kod/ağırlık kamuya açık değil",
    evidence: "Bien P., PLOS Medicine 2018;15(11):e1002699 — 1.370 MRM, 508'inde menisküs yırtığı; menisküs AUC ≈ 0,85 (retrospektif, tek merkez, prospektif değil)",
    blocker: "DUA + GPU eğitimi + kurumsal validasyon; yırtık tanısı klinik kullanım için TİTCK/MDR çerçevesi ister",
    value: "Rapora 'menisküs yırtığı adayı' satırı; triyajla birlikte iş listesi önceliği — tanı koymaz",
  },
  {
    id: "rsna-knee-2026",
    title: "RSNA Knee Abnormality Detection 2026 çatısı — 12 bulgu tek model",
    field: "MR diz · çok-bulgu sınıflandırma",
    license: "MIRA — yeniden dağıtım ve ticari yeniden kullanım yasak; yarışma 2026-10-22'de kapandı",
    evidence: "4.407 çalışma, 12 bulgu (ACL, menisküs, kemik iliği ödemi, efüzyon…), 58 etiketli örnek + serbest metin raporlar; Kaggle",
    blocker: "MIRA katılımcı erişimi + kendi sunucunuzda eğitim + sonuç lisansının hukuki incelemesi",
    value: "Tek modelden 12 bulgu adayı — triyaj ve rapor taslağı için geniş kapsama",
  },
  {
    id: "keros-due-diligence",
    title: "Incepto KEROS (ticari, CE MDR) — diz MR AI lisansı karşılaştırması",
    field: "MR diz · yırtık tespiti (ticari)",
    license: "Ticari lisans — kaynak kapalı; üreticiyle teklif/entegrasyon sözleşmesi gerekir",
    evidence: "Physica Medica 2021 (Rizk — dış geçerleme); International Orthopaedics 2025 (artroskopi bağıntılı crossover); SOFCOT/EFFORT 2024 sunumları",
    blocker: "Ticari due-diligence (fiyat, PACS entegrasyonu, kurumsal doğrulama, sözleşme/KVKK)",
    value: "Klinik doğrulamalı diz MR AI için en kısa yol — satın alınabilir tek olgun seçenek",
  },
  {
    id: "goyal-cascade-grade",
    title: "Menisküs dejenerasyon derecesi — Cascade nnU-Net + ResNet-18 (Goyal 2025)",
    field: "MR diz · yırtık dereceleme",
    license: "Kod/ağırlık yayınlanmadı — yazarlarla iletişime geçilmesi gerekir",
    evidence: "medRxiv 2025.02.21.25322094 — 562 hasta / 608 diz; sağlıklı vs dejeneratif vs grade-III; grade-III sensitivite %60 → %80 (asistan etkisi), okuma süresi −%38",
    blocker: "Yazar izni/hukuk incelemesi; yeniden uygulama veya yazarla iş birliği; kurum validasyonu",
    value: "Grade-III menisküs yırtığında asistan desteği — literatürde kanıtlı okuma etkisi",
  },
  {
    id: "vindr-mammo",
    title: "Mamografi yoğunluğu + BI-RADS a–d — VinDr-Mammo (araştırma)",
    field: "Mamografi · yoğunluk/BI-RADS",
    license: "CC BY-NC — ticari kullanıma uygun değil; araştırma yalnız",
    evidence: "VinDr-Mammo: 5.000 mamogram, ACR yoğunluk + 22 bulgu kutusu; MONAI ile eğitilebilir; karşılaştırma Lunit/therapixel (ticari)",
    blocker: "NC lisansı ticari kullanıma engel; DBT (tomosentez) farkı; kurum validasyonu",
    value: "Otomatik ACR yoğunluğu + BI-RADS yoğunluk desteği (a-mg satırındaki hesap makinesini modele taşır)",
  },
  {
    id: "aspects-auto",
    title: "Otomatik ASPECTS (beyin BT — inme)",
    field: "BT beyin · inme skoru",
    license: "Açık ağırlık ve adımlı kamu veri seti yok; ISLES vb. çoğunlukla DUA/kayıtlı",
    evidence: "Şu an elde: elle ASPECTS (src/lib/stroke.ts — 10 bölge işaretleme); otomatik skorlama için eğitim verisi + kurum onayı gerekir",
    blocker: "Eğitim verisi (ISLES-CTP tarzı) veya ticari lisans (Viz.ai/Aidoc) due-diligence'ı",
    value: "İnme triyajında dakikalar kazanılır; büyük damar oklüzyon iş akışına bağlanır",
  },
  {
    id: "lung-rads-layer",
    title: "BT toraks nodül Lung-RADS sınıflama tabakası (tespitin üstüne)",
    field: "BT toraks · Lung-RADS",
    license: "MONAI tespit modeli var (a-model, LUNA16); sınıflama katmanı için kurum eşik politikası gerekir",
    evidence: "a-track: Lung-RADS boyut eşikleri kuralı kodda ve testli; eksik olan çaptan otomatik Lung-RADS dağıtımı + kalibre olasılık",
    blocker: "Kurum eşik/karar politikası + kalibrasyon (a-uncert) + prospektif ölçüm",
    value: "Takip aralığı önerisi otomatikleşir; nodül takibi panoya bağlanır",
  },
  {
    id: "seg-stow-return",
    title: "SEG / RTSTRUCT'u PACS'e STOW-RS ile geri yazma",
    field: "Entegrasyon · PACS (AI değil)",
    license: "Açık — mevcut DICOMweb istemcisi (src/lib/server/pacs.ts) genişletilir",
    evidence: "A0.1 uygulandı (2026-11): `/api/pacs/stow` kind=seg/rtstruct (DICM+SOP Class+Study UID doğrulaması), üç arayüzde gönder düğmesi, `tests/seg-stow.test.ts` (mock PACS kabul + 0008,1198 reddetme), Orthanc e2e senaryosu. SR/KO/PR STOW zaten testliydi.",
    blocker: "Gerçek kurum PACS kabul testi (dcm4chee + ticari PACS; Faz A1); PACS'ın SEG/RTSTRUCT SOP sınıflarını kabul ettiğinin doğrulanması — kod bunu garanti edemez",
    value: "Segmentasyon PACS'te kalıcı olur; OHIF/RadiAnt/Weasis doğrudan açar",
  },
  {
    id: "ct-colon-polyp",
    title: "BT kolongrafisinde polip triyajı — ≥6 mm lezyon adayı işaretleme",
    field: "BT kolongrafi · polip tespiti",
    license: "Hazır permissive ağırlık yok; veri açık: TCIA 'CT Colonography' (ACRIN 6664, 825 vaka, prone/supine DICOM + polip XLS); kolonoskopi Kvasir-SEG modelleri optik video için geçerli — CTC değil",
    evidence: "ACR AI use-case 18020002 (CT colonography polyp detection, C-RADS, ≥6 mm); TCIA ACRIN 6664 (NEJM 2008 ACRIN 6664 National CT Colonography Trial); Focus U-Net (arXiv 2105.07467, kod açık) yalnız kolonoskopi verisinde valide — CTC'de henüz yok",
    blocker: "TCIA indirme + prone/supine hizalama + kendi sunucunuzda 3D eğitim + CTC protokol standardizasyonu (PACS'ten gelen varyasyon); kurum validasyonu",
    value: "≥6 mm polip adayı triyajı; iş listesi önceliği — ikinci okuma aracıdır, tanı koymaz",
  },
  {
    id: "dx-hip-fracture",
    title: "DX'te kalça kırığı adayı triyajı — ekstremite/pelvis grafilerinde kırık şüphesi",
    field: "DX pelvis/kalça · kırık tespiti",
    license: "Hazır kalça-özgü permissive ağırlık yok; veri açık: FracAtlas (CC BY 4.0, 4.083 grafi / 717 kırık, el-bacak-kalça-omuz, kutu+maske; Figshare 10.6084/m9.figshare.22363012); MURA (Stanford) kayıt/RA ister",
    evidence: "Abedeen I. et al., FracAtlas, Sci Data 2023;10:521 — Hip alt-kümesi sınırlı; PAGAN_PXR (NYCUciflab, zayıf denetimli pelvis sınıflayıcı, kod açık — ağırlık/lisans netliği düşük, due-diligence gerekir)",
    blocker: "Hip alt-kümesi küçük (genelleme riski); triyaj/tanı ayrımının çerçevesi (MDR/TİTCK); kurum validasyonu — klinik iddia yok",
    value: "Travma pelvis grafisinde dikkat işareti; iş listesi önceliği ve ikinci okuma — tanı koymaz",
  },
  {
    id: "cxr-rsna-pneumonia",
    title: "Akciğer grafisinde pnömoniye özgü ikinci skor — TorchXrayVision RSNA ağırlığı (mevcut Medical_X'e alternatif)",
    field: "DX göğüs · pnömoni skoru",
    license: "Kod Apache-2.0 (mlmed/torchxrayvision, PyPI 1.5.2); RSNA Pneumonia densenet121-res224-rsna ağırlığı aynı lisansla",
    evidence: "Cohen JP et al., TorchXrayVision, MIDL 2022 — densenet121-res224-rsna; RSNA Pneumonia Detection Challenge 2018 (26.684 hasta, stage-2). Mevcut hat zaten Medical_X (Apache-2.0, 28 MB) ile 14-etiket + Pnömoni eşiği 0.36 içerir; bu aday RSNA-özgü, kalibre İkinci skor verir",
    blocker: "Kurum eşik/kalibrasyon politikası (a-uncert hattı) + prospektif doğrulama; ayrı ağırlık indirme + model kartı; otomatik rapora doğrudan eklenemez",
    value: "Mevcut pnömoni etiketine RSNA'ya özgü ikinci, kalibre skor — triyaj ve uyum ölçümü; tanı koymaz",
  },
];
