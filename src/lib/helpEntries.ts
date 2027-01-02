/**
 * Bağlamsal yardım **kayıtları** (`help-center-live`) — çekirdek veri.
 *
 * Bu dosya **hiçbir uygulama modülünü içe aktarmaz** (yalnız tipler): böylece
 * `guideStory.ts` buradan güvenle okuyabilir, döngüsel içe aktarma (CJS'te
 * "Cannot access before initialization") doğmaz. Çözümleme (kılavuz bölümü,
 * adım sırası, URL) `helpCenter.ts` içindedir.
 *
 * Kapsam kuralı: her kayıt gerçek bir arayüz öğesini anlatır, kılavuzdaki
 * **var olan** bir bölüme/adıma bağlanır ve `source` alanı depoda gerçekten
 * bulunan bir dosyayı gösterir (`tests/help-center.test.ts` denetler).
 */

import { ADMIN_TABS } from "./helpDock";

/** Yardım gerektiren alan türü — panelde gruplama ve renk için. */
export type HelpArea = "file" | "view" | "measure" | "ai" | "report" | "export" | "settings" | "system";

export const HELP_AREA_LABELS: Record<HelpArea, string> = {
  file: "Dosya & çalışma",
  view: "Görüntüleme",
  measure: "Ölçüm",
  ai: "Yapay zekâ",
  report: "Rapor",
  export: "Dışa aktarım & PACS",
  settings: "Ayarlar & hesap",
  system: "Sistem & sorun giderme",
};

/** Resimli anlatım hedefi: bölüm + (isteğe bağlı) o bölümdeki adım başlığı. */
export interface HelpTarget {
  /** `GUIDE_SECTIONS[].id` */
  section: string;
  /** O bölümdeki `step.title` — varsa çapa adımda gösterilir. */
  step?: string;
  /** Menü kılavuzundaki dalış bölgesi (ör. "Bölge 8 — Ölçüm araç çubuğu"). */
  menu?: string;
}

export interface HelpEntry {
  /** Kararlı kimlik: koda `helpId="…"` olarak yazılır (URL/çapa için de kullanılır). */
  id: string;
  title: string;
  area: HelpArea;
  /** İki–dört cümle: ne yapar, ne yapmaz. */
  summary: string;
  /** Kullanıcı ne zaman bu yardımı arar. */
  when: string;
  target: HelpTarget;
  /** İlgili kod/kaynak dosya (denetim izi; test dosyanın varlığını arar). */
  source?: string;
  /**
   * Arayüzde ipucu (`title`) metninde geçen, bu kaydı **kendiliğinden** eşleyen
   * anahtar sözcükler. Panel bunlarla "şu an açık olan" öğeyi işaretler.
   */
  match?: string[];
  /**
   * Arayüzdeki gerçek öğelerin `data-help-id` değerleri ("Ekranda göster").
   * Kayıt bir öğe grubuna denk geliyorsa birden çok çapa taşır. Boş/verilmezse
   * panel vurgu düğmesi **göstermez** — var olmayan bir öğeye işaret etmez.
   */
  anchors?: string[];
}

/**
 * Ölçüm araç çubuğunun kısa ipuçları — **tek kaynak**.
 *
 * Daha önce bu metinler yalnız `Workstation.tsx` içindeki dizi içindeydi; panel
 * "açık araç hangi yardım kaydına denk gelir" sorusunu bu sözlükle yanıtlar.
 * `docs/MENU_KILAVUZU.md` §Bölge 8 ve `tests/guide-coverage.test.ts` bu
 * metinlerin birebir geçmesini zorunlu tutar (değiştirirseniz kılavuzu da
 * güncelleyin).
 */
export const TOOL_HINTS: Record<string, string> = {
  wl: "Sürükle: pencere/seviye",
  pan: "Sürükle: kaydır",
  zoom: "Sürükle: yakınlaştır",
  length: "Sürükle: mm",
  angle: "3 nokta",
  cobb: "4 nokta: iki doğru arası açı",
  rect: "ROI istatistiği",
  ellipse: "ROI istatistiği",
  polygon: "Noktalar, çift tık: bitir",
  freehand: "Basılı tutarak çiz, başa dönünce kapanır",
  arrow: "İşaret oku + not",
  calib: "Bilinen uzunluğu çiz, mm gir",
  ellipsoid: "Elips çiz, 3. çapı gir → hacim (mL) = π/6·d1·d2·d3",
  deviation: "2 nokta referans doğrusu + 1 nokta: dik uzaklık (mm)",
  xref: "3B imleç: tıklanan noktada aynı çerçevedeki diğer panellerin kesidi güncellenir",
  edit: "Çizilmiş ölçümü düzenle: tutamağı sürükle → nokta taşınır, gövdeyi sürükle → tümü taşınır",
};

// ─────────────────────────────────────────────────────────────────────────────
// Ölçüm araç çubuğu — **araç başına** kayıt ve "seçili öğe" eşlemesi.
//
// Neden: tek `olcum-araclari` kaydı 15 aracı birlikte anlatıyordu; panelin
// "Ekranda göster" düğmesi hepsini birden işaretliyor ve hangi aracın seçili
// olduğunu söylemiyordu. Artık her aracın kendi kaydı (`olcum-<araç>`) ve kendi
// çapası var; üst kayıt grubu temsil etmeye devam ediyor.
//
// Kanonik insan-okur metin `docs/MENU_KILAVUZU.md` §Bölge 8 tablosudur
// (Araç | İpucu | Not); buradaki satırlar o tablodan **birebir** türetilmiştir ve
// `tests/help-highlight.test.ts` tablodaki her satırın bu listede bulunduğunu,
// `tests/guide-coverage.test.ts` ipucu metinlerinin kılavuzda geçtiğini denetler.
// Yeni bir araç eklenirse: `TOOL_HINTS` + aşağıdaki satır + MENU_KILAVUZU tablosu
// birlikte güncellenir (sesli hata: ikisi ayrışırsa test kırmızı olur).
// ─────────────────────────────────────────────────────────────────────────────

/** Ölçüm araç çubuğu satırı: araç kimliği → kısa "ne yapar" + ne zaman. */
interface ToolRow {
  /** `TOOL_HINTS` anahtarı ve `data-help-id` soneki (`olcum-<id>`). */
  id: string;
  label: string;
  what: string;
  when: string;
}

const TOOL_ROWS: ToolRow[] = [
  { id: "wl", label: "W/L", what: "Pencere genişliği/seviyesini sürükleyerek ayarlar; BT'de HU tabanlıdır. DICOM pikselini değiştirmez, yalnız görüntülemeyi.", when: "Doku kontrastı okunmuyorsa (akciğer, kemik, yumuşak doku)." },
  { id: "pan", label: "Kaydır", what: "Görüntüyü panolar; zoom'u ve kesiti değiştirmez.", when: "İlgi alanı ekran dışına çıktığında." },
  { id: "zoom", label: "Zoom", what: "Yakınlaştırır/uzaklaştırır; ölçümler mm cinsinden kalır (ölçek kalibrasyonu bozulmaz).", when: "Küçük bir lezyonu ayrıntılı incelerken." },
  { id: "length", label: "Uzunluk", what: "İki nokta arası mesafeyi mm olarak ölçer.", when: "Lezyon çapı, mesafe ölçerken." },
  { id: "angle", label: "Açı", what: "Üç noktayla açı ölçer (derece).", when: "Eklem açısı, deformite açısı ölçerken." },
  { id: "cobb", label: "Cobb", what: "İki doğru arasındaki açıyı (Cobb) dört noktayla ölçer.", when: "Skolyoz değerlendirmesinde." },
  { id: "rect", label: "Dikdörtgen (ROI)", what: "Dikdörtgen ROI içinde ortalama/SS/min/maks HU verir.", when: "Bir bölgenin yoğunluğunu sayıyla görmek istediğinizde." },
  { id: "ellipse", label: "Elips (ROI)", what: "Eliptik ROI istatistiği; dikdörtgenle aynı çıktıyı verir, sınırı yumuşatır.", when: "Yuvarlak anatomik yapılarda (nodül, kist)." },
  { id: "polygon", label: "Çokgen", what: "Nokta nokta çokgen çizer; çift tık veya Enter bitirir, Esc iptal eder.", when: "Düzensiz sınırlı alanın (organ, sıvı) istatistiğinde." },
  { id: "freehand", label: "Serbest", what: "Basılı tutarak serbest bir yol çizer; başlangıç noktasına dönülürse kapalı ROI olur (alan + ortalama/SS/min/maks), açık kalırsa yalnız yol uzunluğu gösterilir. PR'a FREEHAND katmanlı POLYLINE olarak yazılır ve geri okunur.", when: "Düzensiz sınırlı bir alanı (lezyon sınırı) elle çevirirken." },
  { id: "arrow", label: "Ok", what: "İşaret oku + not balonu ekler; ölçüm değeri üretmez.", when: "Rapora taşınacak bir bulguyu işaretlerken." },
  { id: "calib", label: "Kalibre", what: "Bilinen uzunluğu çizip mm girerek piksel→mm ölçeğini kurar; ölçek bu cihazda seri bazında saklanır, `kalibre` rozetine tıklanarak kaldırılır.", when: "Ölçek etiketi (PixelSpacing) olmayan görüntülerde." },
  { id: "ellipsoid", label: "Elipsoid", what: "Üç çap girerek hacim tahmini (mL) = π/6·d1·d2·d3 üretir.", when: "Nodül/organ hacmini hızlı tahmin ederken." },
  { id: "deviation", label: "Sapma", what: "İki noktayla referans doğrusu, üçüncü noktayla dik uzaklık (mm) ölçer.", when: "Sarkma/eğrilik (sag) değerlendirmesinde." },
  { id: "xref", label: "İmleç", what: "3B imleç: tıklanan noktada aynı çerçevedeki diğer panellerin kesiti güncellenir.", when: "Aynı lezyonu aksiyel/koronal/sagittal birlikte izlerken." },
  { id: "edit", label: "Düzenle", what: "Çizilmiş ölçümü taşır: tutamağı sürükleyince nokta, gövdeyi sürükleyince tümü taşınır; ROI değerleri yeniden hesaplanır.", when: "Yanlış konulan bir ölçümü silip yeniden çizmeden düzeltirken." },
];

/**
 * Ölçüm aracı başına yardım kayıtları — `olcum-araclari` şemsiye kaydının altında
 * tek tek düğmeler. `section`/`step` şemsiye kayıtla aynıdır (aynı kılavuz adımı);
 * ayrım `anchors` ve kimliktedir, böylece "Ekranda göster" **yalnız seçili
 * aracı** vurgular.
 */
export const TOOL_HELP_ENTRIES: HelpEntry[] = TOOL_ROWS.map((row) => ({
  id: `olcum-${row.id}`,
  title: `Ölçüm aracı: ${row.label}`,
  area: "measure",
  summary: `${row.what} İpucu: \`${TOOL_HINTS[row.id]}\`.`,
  when: row.when,
  target: { section: "calisma-acma", step: "Ölçüm al ve anahtar kesit ekle", menu: "Bölge 8 — Ölçüm araç çubuğu" },
  source: "src/components/Workstation.tsx",
  match: [TOOL_HINTS[row.id]],
  anchors: [`olcum-${row.id}`],
}));

// ─────────────────────────────────────────────────────────────────────────────
// Sağ panel sekmeleri — her sekme **kendi** yardım kaydına bağlı.
//
// Neden: sekmeler bugüne dek yalnız "Vision AI" / "Rapor" şemsiye kayıtlarına
// dağılmıştı; panel hangi sekmenin açık olduğunu bilmiyordu. Sekme başına kayıt,
// "Ekranda göster"in **açık sekmeyi** vurgulamasını ve panelin "şu an seçili"
// bloğunda sekmeyi adıyla yazmasını sağlar.
// Kimlik biçimi: `panel-<sekme>`; çapa aynı dizedir (`data-help-id`).
// ─────────────────────────────────────────────────────────────────────────────

/** Sağ panel sekme kimlikleri — `RightPanel` içindeki `tab` durumunun aynısı. */
export type PanelTab = "ai" | "rapor" | "olcum" | "dicom" | "gecmis";

interface PanelTabRow {
  id: PanelTab;
  label: string;
  what: string;
  when: string;
  /** Kılavuz hedefi (var olan bölüm/adım). */
  section: string;
  step?: string;
  menu: string;
  source: string;
  match: string[];
}

const PANEL_TAB_ROWS: PanelTabRow[] = [
  {
    id: "ai",
    label: "Vision AI",
    what: "Analiz protokolünü seçer, analizi başlatır ve aday bulguları güven skoruyla listeler. Sonuç TASLAK'tır; hiçbir bulgu klinik karar değildir.",
    when: "Çalışma açıldıktan sonra AI adaylarını görmek istediğinizde.",
    section: "ai",
    step: "Protokolü seç",
    menu: "Bölge 11 — Vision AI / Rapor / Ölçüm / DICOM / Geçmiş",
    source: "src/components/RightPanel.tsx",
    match: ["Vision AI", "Analiz protokolü"],
  },
  {
    id: "rapor",
    label: "Rapor",
    what: "Bulguları onaylar/reddeder, gerekçe yazar, taslağı kaydeder ve onaya gönderir. Onaylanan rapor kilitlenir; düzeltme addendum ile yapılır.",
    when: "Bulgular gözden geçirildikten sonra raporu yazarken/onaylarken.",
    section: "rapor",
    step: "Raporu aç",
    menu: "Bölge 11 — Vision AI / Rapor / Ölçüm / DICOM / Geçmiş",
    source: "src/components/ReportPrintModal.tsx",
    match: ["Rapor"],
  },
  {
    id: "olcum",
    label: "Ölçüm",
    what: "Ekrandaki ölçümleri (uzunluk/açı/ROI) listeler, seçilen ölçüme atlar ve sunucu ölçüm geçmişine yazdırır. Kalibrasyon yoksa piksel olarak işaretlenir.",
    when: "Ölçümleri tek listede görmek veya geçmişe kaydetmek istediğinizde.",
    section: "calisma-acma",
    step: "Ölçüm al ve anahtar kesit ekle",
    menu: "Bölge 11 — Vision AI / Rapor / Ölçüm / DICOM / Geçmiş",
    source: "src/components/RightPanel.tsx",
    match: ["Ölçüm"],
  },
  {
    id: "dicom",
    label: "DICOM",
    what: "Seri künyesi, fotometri/renk haritası denetimi, katmanlar ve DICOM eklerini (SR/PDF/ECG) gösterir. Piksel verisini değiştirmez.",
    when: "Teknik künyeyi veya DICOM eklerini denetlerken.",
    section: "calisma-acma",
    step: "Seriyi seç ve pencerele",
    menu: "Bölge 11 — Vision AI / Rapor / Ölçüm / DICOM / Geçmiş",
    source: "src/components/RightPanel.tsx",
    match: ["DICOM"],
  },
  {
    id: "gecmis",
    label: "Geçmiş",
    what: "Bu hastanın önceki raporlarını ve önceki tetkiklerini listeler; birine tıklayınca açar. Erişim rol matrisiyle sınırlıdır.",
    when: "Karşılaştırmalı okuma veya önceki raporu görmek istediğinizde.",
    section: "rapor",
    menu: "Bölge 11 — Vision AI / Rapor / Ölçüm / DICOM / Geçmiş",
    source: "src/components/RightPanel.tsx",
    match: ["Geçmiş"],
  },
];

/** Sağ panel sekmesi başına yardım kaydı (`panel-<sekme>`). */
export const PANEL_TAB_HELP_ENTRIES: HelpEntry[] = PANEL_TAB_ROWS.map((row) => ({
  id: `panel-${row.id}`,
  title: `Sağ panel · ${row.label} sekmesi`,
  area: row.id === "ai" ? "ai" : row.id === "rapor" || row.id === "gecmis" ? "report" : "view",
  summary: row.what,
  when: row.when,
  target: { section: row.section, ...(row.step ? { step: row.step } : {}), menu: row.menu },
  source: row.source,
  match: row.match,
  anchors: [`panel-${row.id}`],
}));

/** Sıralı sekme listesi (arayüzdeki sırayla) — çapa üretiminde tek kaynak. */
export const PANEL_TABS: readonly PanelTab[] = PANEL_TAB_ROWS.map((r) => r.id);

/**
 * Arayüzde **seçili** olan öğe → yardım kaydı eşlemesi.
 *
 * Panel açıldığında kayıt listesinin başında "şu an seçili olan" kayıt durur
 * (ipucu eşleşmesinden farkı: burada metre, ipucu metni değil **durum**).
 * Değer `null` ise hiçbir öğe seçili değildir ve panel bunu söyler.
 */
export interface HelpSelection {
  /** Seçili öğenin türü (panelde okunur etiketle gösterilir). */
  kind: "olcum-araci" | "panel-sekmesi" | "yok";
  /** Öğenin kısa adı (ör. "Uzunluk", "Ölçüm sekmesi"). */
  label: string;
  /** Eşleşen yardım kaydı kimliği; kayıt yoksa `null` (uydurma bağ yok). */
  entryId: string | null;
}

/** Seçili ölçüm aracı → kayıt kimliği (`TOOL_HINTS` dışındaki araç → şemsiye kayıt). */
/** Seçili sağ panel sekmesi → kayıt kimliği (`panel-<sekme>`). */
export function panelTabSelection(tab: string | null | undefined): HelpSelection {
  const id = (tab ?? "").trim();
  if (!id) return { kind: "yok", label: "", entryId: null };
  const row = PANEL_TAB_ROWS.find((r) => r.id === id);
  if (!row) return { kind: "panel-sekmesi", label: id, entryId: null };
  return { kind: "panel-sekmesi", label: row.label, entryId: `panel-${row.id}` };
}

/**
 * Aynı anda birden çok seçim varsa (araç çubuğu + sağ panel) **hangisi önce**
 * gösterilir? Ölçüm aracı kullanıcının o an çizim yaptığı şeydir; sekme yalnız
 * bakış yönüdür. Bu yüzden araç önce gelir; araç seçili değilse sekme gösterilir.
 * Sıra tek yerde yazılıdır (panel ve test aynı işlevi kullanır).
 */
export function primarySelection(
  tool: string | null | undefined,
  tab: string | null | undefined,
): HelpSelection {
  const t = toolSelection(tool);
  if (t.entryId) return t;
  return panelTabSelection(tab);
}

export function toolSelection(toolId: string | null | undefined): HelpSelection {
  const id = (toolId ?? "").trim();
  if (!id) return { kind: "yok", label: "", entryId: null };
  const row = TOOL_ROWS.find((r) => r.id === id);
  if (!row) return { kind: "olcum-araci", label: id, entryId: "olcum-araclari" };
  return { kind: "olcum-araci", label: row.label, entryId: `olcum-${row.id}` };
}

/**
 * Yönetim paneli sekmeleri (`ADMIN_TABS` tek kaynak) → yardım kayıtları.
 *
 * Sekme listesi `helpDock.ts` içinde tanımlıdır (arayüz ve kayıtlar aynı listeyi
 * okur). Kimlik `yonetim-<alan>` biçimindedir; `id` birebir `entry` alanıdır.
 * Çapa `yonetim-<sekme>`: `AdminPanel` her sekme düğmesini bu değerle işaretler.
 */
export const ADMIN_TAB_HELP_ENTRIES: HelpEntry[] = ADMIN_TABS.map((row) => ({
  id: row.entry,
  title: `Yönetim · ${row.label}`,
  area: "settings",
  summary: row.what,
  when: row.when,
  target: { section: "ilk-acilis", menu: "14. Sayfalar" },
  source: "src/components/AdminPanel.tsx",
  match: [row.label],
  anchors: [`yonetim-${row.id}`],
}));

/**
 * Yönetim ekranındaki **kart düzeyi** çapalar (a7).
 *
 * Neden: sekme kaydı ("Yedekleme & DR") doğru sekme düğmesini gösteriyordu ama
 * kullanıcı sekme içinde onlarca kart görüyor ve hangi kartın anlatıldığını
 * bilemiyordu. Bu üç kayıt, kılavuzda en çok sorulan kartı tek tek gösterir.
 * Kural: çapa yalnız **görünür** karta konur (gizli/sr-only çapa yok — panel
 * görünmez öğeyi vurgulayamaz).
 */
export const CARD_HELP_ENTRIES: HelpEntry[] = [
  {
    id: "kart-sistem-sagligi",
    title: "Sistem sağlığı kartı (ortam denetimi)",
    area: "system",
    summary:
      "12 kuralı ortam yapılandırmasına bakar ve /api/metrics metnini tabloya çevirir; liveness/readiness durumu aynı kartta görünür. Sır değerleri hiçbir zaman gösterilmez — yalnız «tanımlı / tanımsız». **Denetlemedikleri:** gerçek PACS/HBYS bağlantısı (Entegrasyon sekmesinde test edilir), model doğruluğu, disk doluluğu ve sertifika süresi.",
    when: "Kurulum sonrası ya da bir kesinti şüphesinde ilk bakılacak kart.",
    target: { section: "sorun", menu: "14. Sayfalar" },
    source: "src/components/AdminPanel.tsx",
    match: ["Sistem sağlığı ve ortam denetimi"],
    anchors: ["kart-sistem-sagligi"],
  },
  {
    id: "kart-yedek-tatbikat",
    title: "Yedek doğrulama kartı (DR tatbikatı)",
    area: "system",
    summary:
      "Manifestteki her dosyanın özetini yeniden hesaplar, depoyla karşılaştırır (eksik/fazla) ve isteğe bağlı geri yükleme provası yapar. Prova **bellek içidir**: depoya yazmaz, dosya silmez. Anahtar yoksa açık içerik doğrulanamaz ve sonuç «çözülemedi» olur — sessiz başarı yoktur. Manifest indirmek yedek değildir; veritabanı yedeği pg_dump ile alınır.",
    when: "Yedek aldıktan sonra gerçekten geri yüklenebildiğini kanıtlamak istediğinizde.",
    target: { section: "sorun", menu: "14. Sayfalar" },
    source: "src/components/AdminPanel.tsx",
    match: ["Yedekleme ve felaket kurtarma (DR) tatbikatı"],
    anchors: ["kart-yedek-tatbikat"],
  },
  {
    id: "kart-yedek-geri-yukle",
    title: "Yedekten geri yükleme planı (sihirbaz)",
    area: "system",
    summary:
      "Dört adım: manifest seç → bütünlük denetimi → plan → onay ve DR raporu. Biçim kontrolü manifestin kökenini doğrulamaz; denetim başarısızsa plan üretilmez. Plan manifest girdilerini karşılaştırır, manifest dışı nesneleri taramaz. **Bayt yazmaz**: manifest içerik taşımaz, veritabanı kapsam dışıdır (pg_dump/pg_restore). Rapor kişisel bilgi içerebilir.",
    when: "Yedeğin gerçekten geri yüklenebilir olduğunu ekrandan kanıtlamak istediğinizde.",
    target: { section: "sorun", menu: "14. Sayfalar" },
    source: "src/components/RestoreWizardPanel.tsx",
    match: ["Yedekten geri yükleme planı"],
    anchors: ["kart-yedek-geri-yukle", "yedek-dosya-sec", "yedek-dogrula", "yedek-plan", "yedek-rapor-indir", "yedek-manifest-ac"],
  },
  {
    id: "kart-denetim-zinciri",
    title: "Denetim kaydı · hash zinciri sonucu",
    area: "system",
    summary:
      "«Hash zincirini doğrula» sonucu bu şeritte yazar: bütünse kayıt sayısını, bozuksa **ilk kırılma noktasının kimliğini** ve nedenini söyler. Zincir kaydı değiştirilmiş/silinmiş olsa da kanıt üretir; sonuç yalnızca o anki taramaya aittir ve otomatik yenilenmez.",
    when: "Bir işlemin kanıtını isterken ya da denetim öncesi bütünlük kontrolünde.",
    target: { section: "sorun", menu: "14. Sayfalar" },
    source: "src/components/AdminPanel.tsx",
    match: ["Hash zincirini doğrula"],
    anchors: ["kart-denetim-zinciri"],
  },
];

/**
 * Sayfa düzeyi kayıtlar: bu sayfalarda **panel de vardır** (`HelpDock`), yani
 * "Ekranda göster" gerçek bir öğeyi bulur.
 */
export const PAGE_HELP_ENTRIES: HelpEntry[] = [
  {
    id: "yonetim-panosu",
    title: "Yönetim panosu (sayfa)",
    area: "settings",
    summary:
      "Kullanıcı/oturum yönetimi, denetim kaydı, AI performansı, yedek & DR, sağlayıcılar, uyum dosyası ve kurum politikaları sekmeleri tek sayfada toplanır; sekme listesi yardım kayıtlarıyla aynı kaynaktan gelir. Sayfa yalnız yetkili rollere açılır, açılmayan sekme sunucu ucunda da reddedilir.",
    when: "Kurum ayarı, kullanıcı ya da denetim kaydı gerektiğinde.",
    target: { section: "ilk-acilis", menu: "14. Sayfalar" },
    source: "src/components/AdminPanel.tsx",
    match: ["Yönetim paneli"],
    anchors: ["yonetim", "yardim-dock"],
  },
  {
    id: "tercihler-sayfasi",
    title: "Kullanıcı tercihleri sayfası",
    area: "settings",
    summary:
      "Açılış düzeni, varsayılan pencere ön ayarı, otomatik hanging protocol, tema, yazı tipi/kontrast ölçeği, klavye kısayolları ve parola değiştirme tek sayfada. Her alan hesaba ve cihaza iki katmanda yazılır; kurum politikası kilitliyorsa alan gerekçesiyle devre dışı görünür.",
    when: "Çalışma düzenini kalıcı hale getirirken ya da kısayol atarken.",
    target: { section: "tema-dil", step: "Tema seç", menu: "14. Sayfalar" },
    source: "src/components/PreferencesPanel.tsx",
    match: ["Kullanıcı tercihleri"],
    anchors: ["tercihler", "tercihler-tema", "tercihler-kisayol", "yardim-dock"],
  },
  {
    id: "yardim-sayfasi",
    title: "Yardım / S.S.S. sayfası",
    area: "system",
    summary:
      "Bu sayfa sık sorulan soruların uygulama içi kopyasıdır; içerik `docs/SSS.md` ile birebir aynıdır (her soru iki yönde eşleştirilir). Bir sorunun cevabı burada yoksa `?` panelini açıp ekrandaki öğeden arayın.",
    when: "Bir düğmenin ne yaptığını değil, genel davranışı (kurulum, AI worker, yedek) sorarken.",
    target: { section: "sorun", menu: "16. Sorun giderme" },
    source: "src/app/yardim/page.tsx",
    match: ["Yardım / S.S.S."],
    anchors: ["yardim-dock"],
  },
  {
    id: "giris-sayfasi",
    title: "Giriş ve ilk kurulum sayfası",
    area: "settings",
    summary:
      "Kimlik katmanına göre önce **kurulum** ya da **giriş** formunu çizer. Hiç etkin hesap yoksa ilk yönetici hesabı burada oluşturulur; ACCESS_TOKEN kapısı ya da hesap modu (LDAP/SSO) etkinse ilgili seçenek görünür. Parolamı unuttum bağlantısı sıfırlama akışına gider, döngüye sokmaz.",
    when: "İlk kurulumda, parola sıfırlarken ya da hangi kimlik yönteminin açık olduğunu anlamak istediğinizde.",
    target: { section: "ilk-acilis", menu: "14. Sayfalar" },
    source: "src/app/giris/page.tsx",
    match: ["Giriş / kurulum"],
    anchors: ["giris", "yardim-dock"],
  },
  {
    id: "paylas-sayfasi",
    title: "Süreli paylaşım sayfası (alıcı görünümü)",
    area: "export",
    summary:
      "Bağlantı sahibinin ürettiği süreli paylaşımın **alıcı** görünümü: filigranlı ve salt okunur, indirme yok. Kodlu bağlantıda önce kod sorulur; süresi dolmuş, iptal edilmiş ya da kod yanlışsa içerik hiç üretilmez (sessiz gösterim yok) ve her açılış denetime yazılır. Alıcı kurum kullanıcısı olmak zorunda değildir.",
    when: "Paylaşım bağlantısı açmadığında ya da alıcının ne gördüğünü anlamak istediğinizde.",
    target: { section: "sorun", menu: "14. Sayfalar" },
    source: "src/app/paylas/[token]/page.tsx",
    match: ["Süreli paylaşım"],
    anchors: ["paylas", "yardim-dock"],
  },
  {
    id: "ayna-sayfasi",
    title: "İkinci ekran (ayna) sayfası",
    area: "view",
    summary:
      "Aynı oturumdaki ikinci cihaza görüntüyü yayınlar; oturum kapısı ana sayfayla aynıdır (yetkisiz istemci yayını dinleyemez). Yalnız görüntü aktarılır — ölçüm, rapor ve hasta listesi bu ekranda düzenlenmez.",
    when: "Sunum/ikinci monitör kurarken ya da ayna açılmadığında.",
    target: { section: "calisma-acma", menu: "14. Sayfalar" },
    source: "src/app/ayna/page.tsx",
    match: ["İkinci ekran"],
    anchors: ["ayna", "yardim-dock"],
  },
  {
    id: "resimli-anlatim",
    title: "Resimli anlatım (sayfa)",
    area: "system",
    summary:
      "Adım adım görsel kılavuz: her adımda «nerede / ne yapılır / ne olur» ve o adımın statik demoda mı yoksa yalnız yerel kurulumda mı yapılabildiği yazar. Aynı içeriğin belge hâli docs/GORSEL_ANLATIM.md dosyasındadır.",
    when: "Bir işi ilk kez yaparken sırayı görmek istediğinizde.",
    target: { section: "mimari", menu: "14. Sayfalar" },
    source: "src/app/resimlianlatim/page.tsx",
    match: ["Resimli anlatım"],
    anchors: ["yardim-dock"],
  },
];

/**
 * Kayıtlar. Sıra panelde görülme sırasıdır; alan başlıklarıyla gruplanır.
 */
const CORE_HELP_ENTRIES: HelpEntry[] = [
  // ── Dosya & çalışma ──
  {
    id: "dosya-ac",
    title: "Dosya aç / Klasör aç",
    area: "file",
    summary:
      "DICOM dosyalarını (ve JPG/PNG, PDF, SR, video) tek tek ya da tüm klasör hiyerarşisiyle açar. Uzantı kısıtı yoktur; başlıksız ham DICOM de denenir. Dosyalar tarayıcıda okunur, sunucuya gönderilmez.",
    when: "Bir çalışmayı açarken; \"dosyam açılmıyor\" dediğinizde.",
    target: { section: "calisma-acma", step: "Dosya / klasör / ZIP yükle", menu: "Bölge 1 — Dosya & çalışma listesi" },
    source: "src/components/FileSelectControl.tsx",
    match: ["DICOM veya görüntü dosyalarını seç", "Klasörü ve tüm alt klasörlerini tara"],
    anchors: ["dosya-ac", "klasor-ac"],
  },
  {
    id: "calisma-listesi",
    title: "Çalışma listesi / PACS",
    area: "file",
    summary:
      "Sunucudaki çalışmaları listeler, PACS'ten (DICOMweb QIDO/WADO) çalışma açar; yalnız açık işler, etiket ve arama süzgeçleri vardır. Statik demoda PACS ve sunucu yoktur.",
    when: "Kurum kurulumunda çalışma seçerken.",
    target: { section: "calisma-acma", menu: "Bölge 1 — Dosya & çalışma listesi" },
    source: "src/components/WorklistModal.tsx",
    match: ["Çalışma listesi / PACS"],
    anchors: ["calisma-listesi"],
  },
  {
    id: "sunucuya-kaydet",
    title: "☁ Sunucuya kaydet",
    area: "file",
    summary:
      "Açık serinin orijinal DICOM dosyalarını AES-256-GCM ile şifreleyip sunucuya yazar; PACS yapılandırılmışsa STOW-RS ile de gönderir. Veritabanı yoksa düğme kapalıdır ve nedeni yazar.",
    when: "Görüntüyü cihazdan bağımsız saklamak/başka hekimle paylaşmak istediğinizde.",
    target: { section: "calisma-acma", step: "Sunucuya kaydet (isteğe bağlı)", menu: "Bölge 1 — Dosya & çalışma listesi" },
    source: "src/components/Workstation.tsx",
    match: ["Görüntüleri şifreli olarak sunucuya kaydet"],
    anchors: ["sunucuya-kaydet"],
  },

  {
    id: "liste-pacs-mwl-islemleri",
    title: "Çalışma listesi: MWL ve PACS işlemleri",
    area: "file",
    summary:
      "MWL sekmesinde tarih ve açık-iş süzgeciyle sorgu yapılır; «Çalışmaya al» kaydı yerel listeye getirir. PACS sekmesinde QIDO-RS ile arama yapılır, 👁 ilk kare önizleme açar ve «Getir ve aç» çalışmayı görüntüleyiciye taşır. PACS adresi Yönetim → Entegrasyon altında tanımlanır.",
    when: "Tetkik çalışma listesinde değil de PACS/MWL sorgusunda ararken.",
    target: { section: "calisma-acma", step: "Dosya / klasör / ZIP yükle", menu: "Bölge 1 — Dosya & çalışma listesi" },
    source: "src/components/WorklistModal.tsx",
    match: ["Çalışmaya al", "Getir ve aç"],
    anchors: ["mwl-yukle", "mwl-al", "liste-pacs-ara", "liste-onizle", "liste-pacs-ac"],
  },
  {
    id: "ekip-etiketleri",
    title: "Ekip etiketleri: aç/kapat ve listede süz",
    area: "file",
    summary:
      "Satırdaki 🏷 düğmesi çalışmanın ekip etiketlerini açar; diyalogda her etiket açılıp kapatılabilir. Etiketler tümör konseyi/ikinci okuma gibi ekip işaretleridir; listede aynı etiketle süzme üstteki hap düğmelerle yapılır. Etiket değiştirmek çalışmanın görüntüsünü değiştirmez.",
    when: "Çalışmayı ekipce işaretleyip sonradan aynı işaretle geri bulmak istediğinizde.",
    target: { section: "calisma-acma", step: "Dosya / klasör / ZIP yükle", menu: "Bölge 1 — Dosya & çalışma listesi" },
    source: "src/components/WorklistModal.tsx",
    match: ["Ekip etiketleri"],
    anchors: ["liste-etiketler", "etiket-ac-kapat"],
  },
  {
    id: "yukleme-sonucu",
    title: "Yükleme raporu: açılamayan dosyalar",
    area: "file",
    summary:
      "Klasör/ZIP yüklemesinin sonucu dosya dosya sayılır: DICOM, piksel verisi olmayan nesneler, desteklenmeyen sıkıştırma ve çözülemeyen dosyalar ayrı satırlarda görünür. Hiç görüntü açılmadıysa kök seçimi, boş klasör ve sıkıştırma biçimi için ne yapılacağı yazılır; Tamam raporu kapatır.",
    when: "Yüklenen klasörden görüntü açılmadığında ya da bazı dosyaların neden atlandığını görmek istediğinizde.",
    target: { section: "calisma-acma", step: "Dosya / klasör / ZIP yükle", menu: "Bölge 1 — Dosya & çalışma listesi" },
    source: "src/components/ImportReportDialog.tsx",
    match: ["Yükleme raporu"],
    anchors: ["rapor-ice-sonuc", "rapor-ice-tamam"],
  },

  // ── Görüntüleme ──
  {
    id: "wl-pencere",
    title: "W/L — pencere / seviye",
    area: "view",
    summary:
      "Görüntü üzerinde sürükleyerek pencere genişliği (WW) ve seviyesini (WL) değiştirir; BT'de değerler HU'dur. Pencere ön ayarları (Beyin, Akciğer, Kemik…) aynı çubuğun sağındadır. PET serisinde SUV biriminde ön ayarlar eklenir.",
    when: "Doku kontrastı okunmuyorsa (akciğer, kemik, yumuşak doku).",
    target: { section: "calisma-acma", step: "Seriyi seç ve pencerele", menu: "Bölge 8 — Ölçüm araç çubuğu" },
    source: "src/lib/window.ts",
    match: ["Sürükle: pencere/seviye"],
  },
  {
    id: "mpr",
    title: "MPR — çok düzlemli yeniden kesit",
    area: "view",
    summary:
      "Aksiyel/koronal/sagital düzlemleri aynı anda üretir; kalın kesit (Ort./MIP/MinIP), oblik ve kavisli MPR sekmeleri vardır. Gri tonlamalı, en az 3 kesitli BT/MR serisi gerekir.",
    when: "Bir lezyonu üç planda birlikte izlerken.",
    target: { section: "calisma-acma", menu: "Bölge 5 — MPR · 3B · PNG · Anonim DICOM · Nodül" },
    source: "src/lib/mpr.ts",
    match: ["Çok düzlemli yeniden kesit"],
    anchors: ["mpr", "3b-hacim"],
  },
  {
    id: "ucb-hacim",
    title: "3B Hacim (VR/MIP, STL)",
    area: "view",
    summary:
      "WebGL2 ile hacim gerçeklemesi: renk/opaklık aktarımı, gölgelendirme, kesme düzlemi, kemik çıkarma; eşik veya segmentasyon maskesinden binary STL indirir; indirme ile birlikte yüzey alanı (cm²) ve hacim (mL) raporlanır, hacim voksel tabanına göre sapması ve uyarı eşiğiyle birlikte yazılır (yüzey kapalı değilse hacim verilmez). Yaklaşık ölçümdür; doz/RT hesabı için değildir.",
    when: "Kemik yüzeyi, kemik dışı yapı ya da 3B baskı ön izlemesi gerektiğinde.",
    target: { section: "calisma-acma", menu: "Bölge 5 — MPR · 3B · PNG · Anonim DICOM · Nodül" },
    source: "src/components/VolumeRender.tsx",
    match: ["3B hacim görünümünü doğrudan aç"],
    anchors: ["3b-hacim"],
  },
  {
    id: "duzen-oto-duzen",
    title: "Izgara düzeni / Oto-düzen",
    area: "view",
    summary:
      "1×1'den 3×3'e yerleşimler ve modaliteye göre otomatik asma protokolleri. ⚙ Protokoller ile kuruma özel kurallar yazılır, JSON olarak içe/dışa aktarılır.",
    when: "Birden fazla seriyi yan yana okurken.",
    target: { section: "ilk-acilis", step: "Ana arayüz", menu: "Bölge 3 — Izgara düzeni + Oto-düzen" },
    source: "src/components/LayoutPicker.tsx",
    match: ["Hanging protocol: modaliteye göre otomatik düzen"],
    anchors: ["oto-duzen", "izgara-duzeni"],
  },
  {
    id: "ikinci-ekran",
    title: "İkinci ekran",
    area: "view",
    summary:
      "Görüntülenen kesiti WL/WW, kesit ve zoom durumuyla ikinci pencereye/monitöre canlı yayınlar (BroadcastChannel). Alıcı salt izlemedir; veri sunucuya gitmez.",
    when: "Çift monitörde sunum/karşılaştırma yaparken.",
    target: { section: "calisma-acma", menu: "Bölge 6 — Segmentasyon · Dışa aktar · Tam ekran · İkinci ekran" },
    source: "src/components/MirrorView.tsx",
    match: ["Aktif seriyi ikinci pencerede/ekranda canlı yayınla"],
    anchors: ["ikinci-ekran"],
  },

  // ── Ölçüm ──
  {
    id: "olcum-araclari",
    title: "Ölçüm araçları (uzunluk, açı, Cobb, ROI)",
    area: "measure",
    summary:
      "Uzunluk mm, açı derece, Cobb açısı, dikdörtgen/elips/çokgen ROI istatistiği (ort./SS/min/maks) üretir. Ölçümler çalışmayla birlikte sunucuya kaydedilir ve rapora girer. Kalibrasyon yoksa piksel olarak işaretlenir.",
    when: "Nodül çapı, açı, alan veya HU ölçerken.",
    target: { section: "calisma-acma", step: "Ölçüm al ve anahtar kesit ekle", menu: "Bölge 8 — Ölçüm araç çubuğu" },
    source: "src/components/Workstation.tsx",
    match: ["Sürükle: mm", "ROI istatistiği", "3 nokta"],
    // Grubu temsil eder: "Ekranda göster" ölçüm çubuğundaki tüm araçları işaretler.
    anchors: TOOL_ROWS.map((r) => `olcum-${r.id}`),
  },
  // Araç başına kayıtlar (`olcum-<araç>`): "Ekranda göster" yalnız seçili düğmeyi vurgular.
  ...TOOL_HELP_ENTRIES,
  // Sağ panel sekmeleri (`panel-<sekme>`): seçili sekme vurgulanır.
  ...PANEL_TAB_HELP_ENTRIES,
  {
    id: "seg-editor",
    title: "🧩 Segmentasyon editörü",
    area: "measure",
    summary:
      "Fırça/silgi ve diğer araçlarla maske boyanır; hacim ve eksen tahminleri gösterilir. Maske bu tarayıcıda saklanır. SEG/RTSTRUCT indirme ve PACS gönderimi geometri doğrulanana kadar kapalıdır.",
    when: "Maske çizimi veya 3B yüzey incelemesi için; ölçümlerin fiziksel doğruluğu ayrıca incelenmelidir.",
    target: { section: "calisma-acma", menu: "Bölge 6 — Segmentasyon · Dışa aktar · Tam ekran · İkinci ekran" },
    source: "src/lib/segmentation.ts",
    match: ["Segmentasyon editörü: fırça/silgi"],
    anchors: ["segmentasyon"],
  },
  {
    id: "olcum-gecmisi",
    title: "Ölçüm geçmişi (sunucu) ve trend",
    area: "measure",
    summary:
      "Aynı hastanın ölçümlerini tarihle saklar (uzunluk/HU/SUV); lezyon bazlı SVG trend grafiği, Δ mm/% ve CSV üretir. Seçilen ölçütte ≥2 kayıt yoksa çizgi çizilmez.",
    when: "Takip çalışmalarında büyüme/küçülme gösterirken.",
    target: { section: "rapor", menu: "Bölge 11 — Vision AI / Rapor / Ölçüm / DICOM / Geçmiş" },
    source: "src/components/MeasureHistoryPanel.tsx",
    anchors: ["olcum-gecmisi", "gecmis-csv-indir", "gecmis-kaydet"],
  },

  {
    id: "yan-paneller",
    title: "Yan panelleri göster / gizle",
    area: "view",
    summary:
      "Sol seri listesini ve sağ inceleme panelini (AI/Rapor/Ölçüm/DICOM/Geçmiş) açıp kapatır. Panel kapanınca yer görüntüleme alanına geçer; ölçüm ve rapor verisi silinmez.",
    when: "Geniş görüntü alanı gerektiğinde ya da paneli yanlışlıkla kapattığınızda.",
    target: { section: "ilk-acilis", step: "Ana arayüz", menu: "Bölge 6 — Segmentasyon · Dışa aktar · Tam ekran · İkinci ekran" },
    source: "src/components/Workstation.tsx",
    match: ["Seri listesini göster/gizle", "AI, rapor, ölçüm ve DICOM panelini göster/gizle"],
    anchors: ["seriler-paneli", "inceleme-paneli"],
  },
  {
    id: "anahtar-kesit",
    title: "Anahtar kesit (★) ve tam ekran",
    area: "view",
    summary:
      "★ geçerli kesiti anahtar kesit olarak işaretler; anahtar kesitler rapora (en fazla 4) ve DICOM KO dışa aktarımına girer. ⛶ yalnız geçerli paneli tam ekrana alır; Esc çıkar. DICOM pikseli değişmez.",
    when: "Rapora görsel eklerken veya sunumda tek paneli büyütürken.",
    target: { section: "calisma-acma", step: "Ölçüm al ve anahtar kesit ekle", menu: "Bölge 6 — Segmentasyon · Dışa aktar · Tam ekran · İkinci ekran" },
    source: "src/components/Workstation.tsx",
    match: ["Anahtar kesit ekle (K)", "Tam ekran"],
    anchors: ["anahtar-kesit", "tam-ekran"],
  },

  {
    id: "pencere-ve-yon",
    title: "Pencere ön ayarı, döndürme ve çevirme, katmanlar",
    area: "view",
    summary:
      "Pencere ön ayarı (BT boyun/toraks/kemik vb.) WL/WW'yi tek tıkla kurar; ⟳/⇆/⇅ görüntüyü 90° döndürür veya yatay/dikey çevirir (yalnız görüntüleme, piksel değişmez). DICOM katmanı (6000-601e) varsa göster/gizle düğmesi çıkar.",
    when: "Aynı tetkikte farklı dokuları hızlı okurken veya yanlış yönlenmiş görüntüyü düzeltirken.",
    target: { section: "calisma-acma", step: "Seriyi seç ve pencerele", menu: "Bölge 9 — Ön ayar · Füzyon · Ref.çizgi · Anahtar kesit" },
    source: "src/components/Workstation.tsx",
    match: ["Pencere ön ayarı", "DICOM Katmanlarını (6000-601e) Göster/Gizle"],
    anchors: ["pencere-onayari", "don-dugme", "cevir-dugme", "katman-dugme"],
  },
  {
    id: "esleme-araclari",
    title: "Senkron, görünüm kilidi ve çapraz referans",
    area: "view",
    summary:
      "Kesit senkronu panelleri anatomik konuma göre birlikte kaydırır; görünüm kilidi zoom+kaydırmayı ana panel ile önceki tetkik paneli arasında paylaşır; çapraz referans çizgileri diğer panellerin kesit düzlemini bu görüntüde çizer.",
    when: "Karşılaştırmalı okumada aynı konumu iki panelde birlikte izlerken.",
    target: { section: "calisma-acma", step: "Seriyi seç ve pencerele", menu: "Bölge 4 — Protokoller · Senkron · Görünüm" },
    source: "src/components/Workstation.tsx",
    match: ["Paneller arası kesit senkronu (anatomik konuma göre)", "Çapraz referans çizgileri: diğer panellerin kesit düzlemlerini bu görüntüde çizgi olarak göster"],
    anchors: ["senkron-dugme", "gorunum-kilit", "capraz-referans"],
  },
  {
    id: "asma-protokolu",
    title: "Asma protokolü editörü (özel kurallar)",
    area: "view",
    summary:
      "Modalite/protokol/bölge eşleşmesine göre ızgara düzenini kuran **kurum kurallarını** düzenler. Kural yoksa uygulama kendi varsayılanını kullanır; editör yalnız kural yazar, görüntüyü değiştirmez. Yeni protokol, JSON içe/dışa aktarım, protokol seçme/silme, kural düzenleme ve uygulama aynı editördendir.",
    when: "Kurumun her tetkik türü için istediği düzeni kalıcı hale getirirken.",
    target: { section: "calisma-acma", step: "Seriyi seç ve pencerele", menu: "Bölge 4 — Protokoller · Senkron · Görünüm" },
    source: "src/components/HangingProtocolEditorModal.tsx",
    match: ["Özel Asma Protokolü Kuralları Editörü"],
    anchors: ["asma-protokolu-dugme", "asma-yeni-protokol", "asma-ice-aktar-ac", "asma-disa-aktar", "asma-ice-tamamla", "asma-protokol-sec", "asma-ozel-protokol-sec", "asma-protokol-sil", "asma-kural-duzenle", "asma-uygula", "asma-duzenleme-vazgec", "asma-kaydet"],
  },
  {
    id: "disa-aktar-hizli",
    title: "Hızlı dışa aktarım: PNG, anonim DICOM, PACS'e gönder",
    area: "export",
    summary:
      "PNG geçerli kesiti pencere uygulanmış olarak kaydeder; yeniden yazılan DICOM ve PNG pikselleri kimlik içerebilir, anonimlik doğrulanmaz (köşe yazısı üçlemesi ve kimlik değeri taraması uyarı verir, tespit/garanti değildir). «PACS'e gönder (STOW)» tür ve aralık seçtirir; her gönderim denetime yazılır.",
    when: "Tek kesit paylaşırken veya çalışmayı PACS'e geri gönderirken.",
    target: { section: "rapor", step: "Dışa aktar / paylaş", menu: "Bölge 6 — Segmentasyon · Dışa aktar · Tam ekran · İkinci ekran" },
    source: "src/components/ExportMenu.tsx",
    match: ["Geçerli kesiti PNG kaydet", "Anonimleştirilmiş DICOM (ZIP)"],
    anchors: ["png-dugme", "anonim-dugme", "pacs-gonder", "png-onizleme", "png-indir", "png-yeni-sekme"],
  },
  {
    id: "nodul-takibi",
    title: "Nodül takibi (ölçüm özeti, otomatik öneriler kapalı)",
    area: "ai",
    summary:
      "Aynı hastanın nodül ölçümlerini zaman serisinde izler ve hacim ikilenme süresini (VDT) hesaplar. Otomatik Lung-RADS kategorisi kapalıdır; risk hesabı yapılmaz. Ölçüm noktaları eklenip silinebilir; hedef seçimi, CSV indirme ve sunucu geçmişi aynı paneldendir.",
    when: "Akciğer nodülünü takip çalışmalarında karşılaştırırken.",
    target: { section: "ai", step: "Adayları incele", menu: "Bölge 5 — MPR · 3B · PNG · Anonim DICOM · Nodül" },
    source: "src/components/NoduleTracker.tsx",
    match: ["Nodül takibi: ölçüm özeti ve tahmini hacim ikilenme süresi (otomatik öneriler kapalı)"],
    anchors: ["nodul-takibi", "nodul-sec", "nodul-sil", "nodul-ekle", "nodul-olcum-ekle", "nodul-olcumden-doldur", "nodul-nokta-sil", "nodul-hedefleri-ac", "nodul-gecmis", "nodul-csv"],
  },
  {
    id: "nukleer-panel",
    title: "Nükleer tıp paneli (MTV / SUV / TIC)",
    area: "ai",
    summary:
      "PET/NM serisinde eşik tabanlı MTV, 1 cm³ küre SUVpeak, SUVmean ve ROI tabanlı TIC sınıflandırması üretir. SUV çarpanı yoksa panel bunu söyler ve elle giriş ister; sonuç ölçüm yardımcısıdır. Özet bulgulara eklenebilir, ölçüm hasta geçmişine yazılabilir; TIC noktaları elle eklenip silinir.",
    when: "PET'te metabolik hacim veya zaman-aktivite eğrisi ölçerken.",
    target: { section: "ai", step: "Adayları incele", menu: "Bölge 5 — MPR · 3B · PNG · Anonim DICOM · Nodül" },
    source: "src/components/NuclearPanel.tsx",
    match: ["Nükleer tıp: eşik tabanlı MTV/SUVpeak ve TIC (zaman-aktivite) sınıflandırması"],
    anchors: ["nukleer-panel", "nukleer-rapora-ekle", "nukleer-gecmise-yaz", "tic-nokta-ekle", "tic-nokta-sil"],
  },
  {
    id: "tic-panel",
    title: "TIC · ROI zaman-yoğunluk eğrisi",
    area: "ai",
    summary:
      "Hekimin çizdiği ROI'yi aynı Frame of Reference'taki dinamik serilerde konumla eşler; wash-out/plato/progresif sınıfı ve faz tablosunu üretir. Zaman etiketi yoksa eksen faz sırası olur ve sınıflama yapılmaz. Özet akışa eklenebilir ve CSV panoya kopyalanabilir.",
    when: "Dinamik kontrastlı seride (karaciğer, meme, prostata) eğri çıkarırken.",
    target: { section: "ai", step: "Adayları incele", menu: "Bölge 8 — Ölçüm araç çubuğu" },
    source: "src/components/TicPanel.tsx",
    match: ["ROI tabanlı TIC: aynı bölgeyi dinamik serilerde ölç, wash-out/plato/progresif sınıfla"],
    anchors: ["tic-panel", "tic-akisa-ekle", "tic-csv-kopyala"],
  },
  {
    id: "akciger-panel",
    title: "Akciğer kantitasyonu (LAA-950, PD15)",
    area: "ai",
    summary:
      "BT'de histogram örnekleyerek LAA-950, ortalama HU, PD15 ve tahmini hacmi hesaplar; kesit dağılım profili çizer. Lob/fissür ayrımı ve SAM tabanlı segmentasyon yoktur, hacim örnekleme tabanlı tahmindir. «Rapora ekle» özeti tek bulgu satırı yazar.",
    when: "Amfizem/obstrüktif patern değerlendirmesinde sayısal özet isterken.",
    target: { section: "ai", step: "Adayları incele", menu: "Bölge 5 — MPR · 3B · PNG · Anonim DICOM · Nodül" },
    source: "src/components/LungQuantPanel.tsx",
    match: ["Akciğer kantitasyonu: LAA-950, ortalama HU, PD15, hacim ve kesit dağılımı (kural tabanlı)"],
    anchors: ["akciger-panel", "akciger-rapora-ekle"],
  },
  {
    id: "kalsiyum-panel",
    title: "Koroner kalsiyum (Agatston, piksel tabanlı)",
    area: "ai",
    summary:
      "≥130 HU eşiği ve 8-komşuluk bağlantı analiziyle odakları **gerçek piksellerden** bulur, Agatston skoru ve S0–S4 kategorisi üretir. Damar ataması ROI kutusundan gelir; eğitilmiş segmentasyon ve DEXA korelasyonu yoktur, kontrastlı seride kullanılmaz. «Rapora ekle» sonucu tek bulgu satırı yazar; yeniden çalıştırma analizi tazeler.",
    when: "Kontrastsız BT'de koroner kalsiyum yükünü sayısal özetlerken.",
    target: { section: "ai", step: "Adayları incele", menu: "Bölge 5 — MPR · 3B · PNG · Anonim DICOM · Nodül" },
    source: "src/components/CalciumPanel.tsx",
    match: ["Koroner kalsiyum: piksellerden eşik + bağlantı analiziyle Agatston (ROI kutulu, model değil)"],
    anchors: ["kalsiyum-panel", "kalsiyum-rapora-ekle", "kalsiyum-yeniden-tara"],
  },
  {
    id: "diz-panel",
    title: "Diz MR segmentasyonu (araştırma amaçlı)",
    area: "ai",
    summary:
      "T2 diz MR'da menisküs/kıkırdak/kemik maskesi üretir, mL hacim tahmini verir. Diz maskesinin DICOM SEG/RTSTRUCT indirme ve PACS aktarımı, fiziksel geometri doğrulanmadığı için kapalıdır. **Yırtık/dejenerasyon sınıflaması yapmaz**; araştırma etiketi zorunludur, klinik karar için kullanılamaz.",
    when: "Araştırma/validasyon çalışmasında dizi yapılarını ölçerken.",
    target: { section: "ai", step: "Adayları incele", menu: "Bölge 6 — Segmentasyon · Dışa aktar · Tam ekran · İkinci ekran" },
    source: "src/components/KneeSegPanel.tsx",
    match: ["Diz MR segmentasyonu: menisküs/kıkırdak/kemik (nnU-Net, MIT, araştırma amaçlı — yırtık tanısı konmaz)"],
    anchors: ["diz-panel", "diz-rapora-ekle", "diz-model-karti"],
  },
  {
    id: "doz-panel",
    title: "Radyasyon dozu paneli (RDSR, DRL)",
    area: "report",
    summary:
      "RDSR dosyasından CTDIvol/DLP ve yaklaşık etkin dozu okur, kurum DRL değerleriyle karşılaştırır ve sürüm geçmişini tutar. Değerler **yalnız belgede yazılanlardır**; dozimetri ölçümü değildir ve cihazdan ölçüm almaz. PACS'ta bu çalışmanın RDSR nesneleri aratılabilir, örnek özet eklenebilir; özet panoya kopyalanır ya da metin dosyası olarak indirilir.",
    when: "Tetkik dozunu DRL ile karşılaştırırken veya doz kaydı raporlarken.",
    target: { section: "rapor", menu: "Bölge 8 — Ölçüm araç çubuğu" },
    source: "src/components/DosePanel.tsx",
    match: ["Radyasyon dozu: RDSR (X-Ray Radiation Dose SR) dosyası oku; CTDIvol/DLP, etkin doz (yaklaşık) ve DRL karşılaştırması. Değerler yalnız belgede yazılanlardır; dozimetri ölçümü değildir."],
    anchors: ["doz-panel", "doz-pacs-bul", "doz-ornek-ekle", "doz-listeyi-temizle", "doz-ozeti-kopyala", "doz-txt-indir"],
  },
  {
    id: "hakkinda-panel",
    title: "Hakkında — amaçlanan kullanım ve sürüm",
    area: "system",
    summary:
      "Amaçlanan kullanım, kullanıcı kitlesi, amaçlanmayan kullanımlar, bilinen sınırlar ve düzenleyici durumu (CE/FDA/IVDR **yoktur**) gösterir; metni panoya kopyalar ve yazdırma altbilgisine sürüm basılır.",
    when: "Yazılımın ne için/ne için olmadığını bir meslektaşa veya denetime göstermek isterken.",
    target: { section: "ilk-acilis", step: "Ana arayüz", menu: "Bölge 8 — Ölçüm araç çubuğu" },
    source: "src/components/IntendedUseModal.tsx",
    match: ["Hakkında: amaçlanan kullanım, amaçlanmayan kullanımlar, sınırlar ve sürüm bilgisi"],
    anchors: ["hakkinda-panel", "hakkinda-modal", "hakkinda-kopyala"],
  },
  {
    id: "calisma-listesi-modal",
    title: "Çalışma listesi ve PACS tarayıcısı",
    area: "file",
    summary:
      "Çalışma listesini süzer, PACS'ten (QIDO/WADO) tetkik getirir ve seçilen çalışmayı açar. Önizleme için tek kare indirilir; tam açılış iskelet kurup pikselleri dalgalar hâlinde doldurur. Sütun görünürlüğü hesaba kaydedilir; çevrimdışı kopya yalnız bu cihazda kalır ve silinebilir.",
    when: "Yerel dosya yerine sunucudaki/PACS'teki çalışmayı açarken.",
    target: { section: "calisma-acma", step: "Dosya / klasör / ZIP yükle", menu: "Bölge 1 — Dosya & çalışma listesi" },
    source: "src/components/WorklistModal.tsx",
    match: ["Çalışma listesi / PACS"],
    anchors: ["calisma-listesi-modal", "liste-sekme", "liste-sutunlar", "liste-sutun-goster", "liste-kopya-sil", "liste-yenile", "liste-filtre-temizle", "liste-etiket-filtre", "liste-kendine-ata", "liste-calismayi-ac"],
  },
  {
    id: "gsps-ice-alma",
    title: "GSPS (sunum durumu) içe alma",
    area: "measure",
    summary:
      "Dışa aktarılmış bir PR (sunum durumu) belgesindeki pencere/anlatma/ölçümleri çalışmaya alır; kesit eşleşmesi SOP Instance UID ile yapılır, eşleşmeyen nesne sessizce eklenmez.",
    when: "Başka bir istasyonda çizilmiş ölçümleri bu çalışmaya taşırken.",
    target: { section: "calisma-acma", step: "Ölçüm al ve anahtar kesit ekle", menu: "Bölge 8 — Ölçüm araç çubuğu" },
    source: "src/components/ExportMenu.tsx",
    match: ["PR (sunum durumu) belgesindeki ölçümleri çalışmaya al — kesit eşleşmesi SOP Instance UID ile yapılır"],
    anchors: ["gsps-ice-alma", "gsps-ice-alma-modal"],
  },

  {
    id: "drl-kayit",
    title: "Kurum DRL'si: kaydet, onayla, geri al",
    area: "report",
    summary:
      "Düzenlenen/kişisel/mevcut kurum değerlerini kurum DRL'si olarak kaydeder; onay zorunlu modunda yeni değer **ikinci kişi onaylayınca** canlıya yazılır. Kaydeden kendi sürümünü onaylayamaz; onay geri alma gerekçelidir ve canlı değer bir önceki onaylı sürüme döner. Örnek değerler yazılmaz, her işlem denetime düşer. Bölge değeri örnek değere döndürülebilir; onay kuyruğu kurum kanallarına bildirilebilir, sürüm ikinci kişiyle onaylanıp gerekçesiyle reddedilebilir.",
    when: "Kurumun doz referans düzeylerini tanımlarken veya sürüm onaylarken (radyolog/yönetici).",
    target: { section: "rapor", menu: "Bölge 8 — Ölçüm araç çubuğu" },
    source: "src/components/DosePanel.tsx",
    match: ["Kurum DRL"],
    anchors: ["drl-kaydet", "drl-ornege-don", "drl-bildir", "drl-onayla", "drl-reddet", "drl-geri-al"],
  },
  {
    id: "drl-gecmis",
    title: "DRL sürüm geçmişi: tarihte geçerli değer ve dışa aktarım",
    area: "report",
    summary:
      "Sürüm geçmişinden eski değer taslağa yüklenebilir (kaydetmeden canlı değişmez); tarih seçilirse o gün geçerli sürüm gösterilir. Geçmiş CSV/JSON olarak indirilebilir; hasta verisi yoktur, gerekçeler yalnız açıkça istenen indirmede yer alır.",
    when: "Eski DRL değerini geri yüklerken veya denetim için geçmişi dışa aktarırken.",
    target: { section: "rapor", menu: "Bölge 8 — Ölçüm araç çubuğu" },
    source: "src/components/DosePanel.tsx",
    match: ["Taslağa yükle", "Bugüne dön"],
    anchors: ["drl-taslaga-yukle", "drl-bugune-don", "drl-dis-aktar"],
  },
  {
    id: "doz-kumulatif",
    title: "Kümülatif hasta dozu ve kimlik eşleştirme",
    area: "report",
    summary:
      "Bu raporun doz özeti hastanın kümülatif kaydına eklenir (aynı çalışma güncellenir, mükerrer toplam olmaz). Aynı hastanın farklı numaraları gerekçeyle eşleştirilebilir; önerilen benzer numaralar onaylanmadan bağlanmaz ve eşleştirme her an kaldırılabilir.",
    when: "Hastanın önceki çalışmalarıyla doz toplamını birleştirirken.",
    target: { section: "rapor", menu: "Bölge 8 — Ölçüm araç çubuğu" },
    source: "src/components/DosePanel.tsx",
    match: ["Bu raporu toplama ekle", "Bağla"],
    anchors: ["doz-toplama-ekle", "alias-bagla", "alias-eslestir", "alias-kaldir"],
  },
  {
    id: "doz-kalite",
    title: "Kurum doz kalitesi ve bölge eşlemesi",
    area: "report",
    summary:
      "Kayıtlı CT çalışmalarının DRL aşım oranı bölge bazında gösterilir; bölgeye eşlenemeyen çalışma metinleri tek tıkla kurumsal eşlemeye eklenebilir ya da silinebilir. Eşleme kurum geneli geçerlidir; oran yalnız eşlenen çalışmalarla hesaplanır, eşlenemeyenler ayrıca sayılır.",
    when: "Bölümün DRL uyumunu izlerken veya eşlenemeyen çalışma başlıklarını düzeltirken.",
    target: { section: "rapor", menu: "Bölge 8 — Ölçüm araç çubuğu" },
    source: "src/components/DosePanel.tsx",
    match: ["Kurum doz kalitesi"],
    anchors: ["kalite-yenile", "bolge-esle", "bolge-esle-sil"],
  },
  {
    id: "seg-editor-araclari",
    title: "Segmentasyon editörü araçları (fırça, ara doldurma, geri al)",
    area: "measure",
    summary:
      "Fırça/silgi ile maske çizer, eşik dolgusu ve bölge büyütme ile tohumdan alan üretir, «Arası doldur» iki boyalı kesit arasındaki boşlukları şekil tabanlı tahmin eder (en çok 20 kesit, **öneridir**). Geri al/yinele geçmişi tutar; maske tarayıcıda saklanır. Hasta geometrisi (eksenel yön, tekdüze kesit aralığı, tutarlı referans) doğrulanırsa SEG/RTSTRUCT indirme açılır; PACS gönderimi kapalıdır. Kesitler arası gezinilir, kesit kopyalanır ya da silinir, maske bu tarayıcıda kaydedilir; AI tohumu JSON'dan yüklenip onaylanır (onay geometri kilidini kaldırmaz).",
    when: "Bir organ/lezyon maskesini elle düzeltirken veya AI tohumunu gözden geçirirken.",
    target: { section: "calisma-acma", step: "Ölçüm al ve anahtar kesit ekle", menu: "Bölge 6 — Segmentasyon · Dışa aktar · Tam ekran · İkinci ekran" },
    source: "src/components/SegEditor.tsx",
    match: ["Segmentasyon editörü: fırça/silgi, eşik dolgusu, bölge büyütme, hacim (mL); geometri doğrulanırsa SEG/RTSTRUCT indirme, PACS gönderimi kapalı"],
    anchors: ["seg-araclari", "seg-geri-al", "seg-arasi-doldur", "seg-yinele", "seg-kesit-onceki", "seg-kesit-sonraki", "seg-wlww", "seg-json-yukle", "seg-tohumu-onayla", "seg-kesite-kopyala", "seg-kesit-sil", "seg-tumunu-sil", "seg-kaydet"],
  },

  {
    id: "seg-indirme",
    title: "SEG/RTSTRUCT indirme ne zaman açık",
    area: "measure",
    summary:
      "Bu editörden DICOM SEG/RTSTRUCT indirme ancak hasta geometrisi (eksenel yön, sabit konum, tekdüze kesit aralığı, tutarlı UID/FOR eşleşmesi) doğrulandığında açılır; doğrulanamazsa düğmeler kapalı kalır ve nedenler listelenir (yanlış hizalama riski). PACS'e gönderim her iki durumda da kapalıdır; maske tarayıcıda saklanır.",
    when: "Segmentasyonu dosyaya aktarmak isteyip indirme düğmelerinin kapalı/açık olduğunu görünce.",
    target: { section: "calisma-acma", step: "Ölçüm al ve anahtar kesit ekle", menu: "Bölge 6 — Segmentasyon · Dışa aktar · Tam ekran · İkinci ekran" },
    source: "src/components/SegEditor.tsx",
    match: ["Hasta geometrisi doğrulanmadı", "Hasta geometrisi doğrulandı"],
    anchors: ["seg-indir"],
  },

  {
    id: "onceki-tetkik-ozeti",
    title: "Önceki tetkikle interval değişim özeti",
    area: "measure",
    summary:
      "Aynı hastanın bazal ve izlem tetkiklerinde eşleşen ölçümlerin interval değişimini özetler; hasta ve tetkik tarihleri başlıkta karşılaştırılır. Özet salt okunur bir penceredir: ölçüm çizilmez, bazal ya da izlem serisi değiştirilmez. Eşleşen ölçümler satır satır değişim değeriyle listelenir.",
    when: "Takip tetkikinde ölçümlerin eskisine göre ne kadar değiştiğini tek pencerede görmek istediğinizde.",
    target: { section: "calisma-acma", step: "Ölçüm al ve anahtar kesit ekle", menu: "Bölge 11 — Vision AI / Rapor / Ölçüm / DICOM / Geçmiş" },
    source: "src/components/PriorCompareSummary.tsx",
    match: ["Önceki tetkikle interval değişim özeti"],
    anchors: ["interval-ozeti", "onceki-ozet"],
  },

  // ── Yapay zekâ ──
  {
    id: "ai-analiz",
    title: "Vision AI — analiz protokolü ve başlatma",
    area: "ai",
    summary:
      "Protokol seçilir (Otomatik · Tüm kareler · BT Beyin kanama adayı · BT Toraks nodül adayı · kapalı) ve analiz **elle** başlatılır. Sonuç TASLAK aday listesidir; onaylamadığınız aday rapora girmez.",
    when: "Analizi ilk kez çalıştırırken ya da sonuç beklenmedik geldiğinde.",
    target: { section: "ai", step: "Analizi başlat", menu: "Bölge 11 — Vision AI / Rapor / Ölçüm / DICOM / Geçmiş" },
    source: "src/components/RightPanel.tsx",
    match: ["Analizi başlat"],
    anchors: ["ai-analiz-baslat"],
  },
  {
    id: "ai-golge",
    title: "Gölge mod",
    area: "ai",
    summary:
      "NEXT_PUBLIC_AI_SHADOW_MODE=true iken AI adayları rapora/ekrana girmez; yalnız sunucudaki gölge kayda yazılır. Doğrulanmamış modeli üretimde sessizce ölçmek içindir.",
    when: "Modeli klinik akışa sokmadan performans izlerken.",
    target: { section: "ai", menu: "Bölge 11 — Vision AI / Rapor / Ölçüm / DICOM / Geçmiş" },
    source: "src/app/api/shadow/route.ts",
    anchors: ["ai-golge"],
  },
  {
    id: "ai-uyusmazlik",
    title: "AI ↔ hekim uyuşmazlık panosu",
    area: "ai",
    summary:
      "Yönetim → Yapay Zeka sekmesinde kategori bazlı onay/ret/düzenleme sayıları ve uyuşmazlık oranı görünür. Hekimin yazdığı gerekçeler listelenir; model yeniden eğitimi bu ekranda başlamaz.",
    when: "Modelin hangi kategoride yanıldığını görmek istediğinizde.",
    target: { section: "ai", menu: "Bölge 11 — Vision AI / Rapor / Ölçüm / DICOM / Geçmiş" },
    source: "src/lib/aiDisagreement.ts",
  },

  // ── Rapor ──
  {
    id: "rapor-onay",
    title: "Rapor: taslak → onay",
    area: "report",
    summary:
      "Rapor TASLAK olarak açılır; her AI bulgusu için Onayla/Reddet/Düzenle (gerekçe zorunlu) işaretlenir. Onayda içerik SHA-256 ile mühürlenir ve denetim zincirine yazılır; onaylı rapor değiştirilemez.",
    when: "Raporu kapatmadan önce; imza/onay kurallarını hatırlamak istediğinizde.",
    target: { section: "rapor", step: "Onayla (kilitlenir)", menu: "Bölge 11 — Vision AI / Rapor / Ölçüm / DICOM / Geçmiş" },
    source: "src/components/ReportPrintModal.tsx",
    match: ["Rapor imzasında görünecek hekim adı"],
    anchors: ["rapor-onayla", "rapor-onayla-ver"],
  },
  {
    id: "rapor-disa-aktar",
    title: "Dışa aktarım: PDF, DICOM SR, FHIR, paylaşım",
    area: "export",
    summary:
      "PDF yazdırma, DICOM Basic/Comprehensive SR (TID 1500), FHIR DiagnosticReport, hasta mektubu, rapor gövdesinin kurum cümle tablosuyla çevirisi ve süreli paylaşım bağlantısı üretir. Çeviri ekranı **makine çevirisi yapmaz**: tabloda olmayan cümle kaynak dilde kalır ve kısmi çeviri işaretlenir. SR kodları sırayla kurum eşleme dosyası, RSNA CDE paketi ve 99ATIKVIEWER özel şemasından gelir; CDE dosyası doğrulanır, geçersiz satır satır numarasıyla reddedilir. Görüntü paylaşımındaki JPEG pikselleri/metaverisi kimlik içerebilir; anonimlik doğrulanmaz. «Kod eşleme kapsamı» standart kodları sayar, **boş** şablon indirir. TID 1500 grupları aynı kesitteki bulguya bağlı cümleleri de TEXT olarak taşır.",
    when: "Raporu HBYS'ye, PACS'e veya hastaya iletirken.",
    target: { section: "rapor", step: "Dışa aktar / paylaş", menu: "Bölge 11 — Vision AI / Rapor / Ölçüm / DICOM / Geçmiş" },
    source: "src/components/ExportMenu.tsx",
    anchors: ["rapor-disa-aktar", "disa-aktar-menu", "rapor-ceviri", "kod-kapsam", "rapor-fhir-indir", "rapor-pacs-gonder", "rapor-yazdir", "paylasim-link-olustur", "paylasim-link-kapat", "dis-olcum-sr"],
  },
  {
    id: "pacs-gonder",
    title: "PACS'e gönderim (STOW-RS) ve kuyruk",
    area: "export",
    summary:
      "SR/KO/PR ve anonim seri için STOW-RS iş akışları vardır. SEG/RTSTRUCT arayüz gönderimi geometri doğrulanana kadar kapalıdır; sunucu ucu ve eski kuyruk bu kilit kapsamında değildir. Kurum PACS kabulü ayrıca doğrulanmalıdır.",
    when: "Sonucu arşive geri yazarken.",
    target: { section: "rapor", step: "Dışa aktar / paylaş", menu: "Bölge 6 — Segmentasyon · Dışa aktar · Tam ekran · İkinci ekran" },
    source: "src/app/api/pacs/stow/route.ts",
    anchors: ["pacs-gonder", "pacs-kuyruk-ac", "kuyruk-kaldir", "kuyruk-gonder", "pacs-stow-gonder"],
  },

  {
    id: "fhir-seri",
    title: "FHIR ImagingStudy → seri eşlemesi ve WADO kökü",
    area: "export",
    summary:
      "`/api/his/fhir/series` bir ImagingStudy'nin serilerini (UID, modalite, örnek sayısı) ve görüntünün çekileceği WADO-RS kökünü çözer; kök ImagingStudy.endpoint'inden gelir ve güvenilmeyen adres reddedilir. UID'siz seri çekilemez olarak işaretlenir, sayı uydurulmaz. Görüntüyü indirmez, nereden çekileceğini söyler.",
    when: "Çalışma PACS kökünde değil de FHIR'in bildirdiği adresten çekilecekse.",
    target: { section: "rapor", step: "Dışa aktar / paylaş", menu: "Bölge 11 — Vision AI / Rapor / Ölçüm / DICOM / Geçmiş" },
    source: "src/app/api/his/fhir/series/route.ts",
    anchors: ["fhir-seri"],
  },

  {
    id: "rapor-yazma-araclari",
    title: "Rapor yazma araçları: dikte ve düzenleme",
    area: "report",
    summary:
      "Sesle dikte (Türkçe) bulgu metnini konuşarak yazdırır. Sesli komutlar: «temizle» alanı boşaltır, «yeni satır/paragraf» böler, «geri al» son dikte parçasını kaldırır; cümle başları büyük harfle düzeltilir. Düzenle/Kaydet yazma alanını açıp taslağı kaydeder. Bulgu satırındaki kesit düğmesi görüntüleyiciyi ilgili kesite taşır, döngü düğmesi aynı bulgunun kesitleri arasında dolaşır. ICD ekle tanıyı kod listesine ekler; onaylı raporun kilidi ayrıca geçerlidir.",
    when: "Rapor yazarken dikteyi, kesit gezinmeyi ya da ICD kod eklemeyi aradığınızda.",
    target: { section: "rapor", step: "Raporu aç", menu: "Bölge 11 — Vision AI / Rapor / Ölçüm / DICOM / Geçmiş" },
    source: "src/components/ReportPrintModal.tsx",
    match: ["Sesle dikte (Türkçe)"],
    anchors: ["rapor-dikte", "rapor-duzenle", "rapor-kaydet", "kesite-git", "bulgu-dongusu", "icd-kod-ekle"],
  },
  {
    id: "rapor-yardimci-icerik",
    title: "Rapor yardımcıları: şablon, taslak, doz notu",
    area: "report",
    summary:
      "Şablonu kaydet geçerli rapor gövdesini kurum şablonu olarak saklar. Taslak, AI önerisinden sonuç taslağı hazırlar; «＋ AI’nın kaçırdığı bulgu» hekimin elle eklediği bulguyu taslağa işler. Doz notu çalışmanın doz özetini bulgu metnine ekler. Bunların hiçbiri raporu kendiliğinden onaylamaz.",
    when: "Şablon saklarken, sonuç taslağı hazırlarken ya da doz özetini metne işlerken.",
    target: { section: "rapor", step: "Raporu aç", menu: "Bölge 11 — Vision AI / Rapor / Ölçüm / DICOM / Geçmiş" },
    source: "src/components/ReportPrintModal.tsx",
    match: ["şablon", "taslak"],
    anchors: ["rapor-sablon-kaydet", "rapor-taslak", "rapor-ai-bulgu-ekle", "rapor-doz-notu"],
  },
  {
    id: "rapor-imza-islemleri",
    title: "İmza paneli, makbuz doğrulama ve ek raporlar",
    area: "report",
    summary:
      "İmza paneli imza bilgisini gösterir; buradan imzalama ve makbuz doğrulama yapılır. Ek raporlar onay sonrası açıklamaları ayrı kayıt olarak ekler; ekleme ve imzalama ayrı adımlardır. İmza/onay kuralları onay penceresinde ayrıca denetlenir; panel tek başına raporu onaylı saymaz.",
    when: "İmzayı atarken, makbuzu yeniden doğrularken ya da ek rapor yazarken.",
    target: { section: "rapor", step: "Onayla (kilitlenir)", menu: "Bölge 11 — Vision AI / Rapor / Ölçüm / DICOM / Geçmiş" },
    source: "src/components/ReportPrintModal.tsx",
    match: ["İmza paneli"],
    anchors: ["imza-paneli-ac", "imza-at", "makbuz-dogrula", "ekrapor-ekle", "ekrapor-imzala"],
  },
  {
    id: "rapor-surum-gecmisi",
    title: "Rapor sürümleri: karşılaştırma ve geri yükleme",
    area: "report",
    summary:
      "Sürüm geçmişi raporun önce kaydedilmiş sürümlerini açar; iki sürüm seçilince farkları karşılaştırılır. Geri yükle, seçilen sürümün içeriğini düzenleme alanına geri getirir; onay ve denetim kuralları ayrıca uygulanır. Geri yükleme, raporun o anki onay durumunu kendiliğinden değiştirmez.",
    when: "Önceki bir rapor sürümüyle farkı görmek ya da içeriği geri getirmek istediğinizde.",
    target: { section: "rapor", step: "Onayla (kilitlenir)", menu: "Bölge 11 — Vision AI / Rapor / Ölçüm / DICOM / Geçmiş" },
    source: "src/components/ReportPrintModal.tsx",
    match: ["Sürüm geçmişi"],
    anchors: ["surum-gecmisi-ac", "surum-sec", "surum-geri-yukle"],
  },
  {
    id: "rapor-akran-inceleme",
    title: "Akran incelemesine gönderme",
    area: "report",
    summary:
      "Raporu ikinci okuma/akran incelemesine gönderir ve bir inceleme isteği oluşturur. Gönderim, raporun onayını kendiliğinden vermez; akran yanıtı ayrıca rapora işlenir. İncelemeyi kimin yapacağı ve yanıtın nerede görüneceği kurum akışına göre değişir.",
    when: "Raporu ikinci bir hekimin gözden geçirmesini istediğinizde.",
    target: { section: "rapor", step: "Onayla (kilitlenir)", menu: "Bölge 11 — Vision AI / Rapor / Ölçüm / DICOM / Geçmiş" },
    source: "src/components/ReportPrintModal.tsx",
    match: ["Akran incelemesi"],
    anchors: ["akran-inceleme"],
  },
  {
    id: "hasta-mektubu",
    title: "Hasta mektubu: kopyala, yazdır, sözlük",
    area: "report",
    summary:
      "Rapor yazma ekranındaki mektup düğmesi sade dilli hasta mektubunu açar; dil ve okuma düzeyi (sade/standart) seçilebilir, bulgular istenirse eklenir. Kopyala metni panoya alır; Yazdır/PDF yalnız rapor onaylıysa çalışır. Terim sözlüğü kuruma özel karşılıkları gösterir; okunabilirlik notu hekim onayı gerektiğini söyler.",
    when: "Hastaya açıklamalı mektup verirken ya da yazdırmanın neden kapalı olduğunu sorarken.",
    target: { section: "rapor", step: "Dışa aktar / paylaş", menu: "Bölge 11 — Vision AI / Rapor / Ölçüm / DICOM / Geçmiş" },
    source: "src/components/PatientLetterModal.tsx",
    match: ["Hasta mektubu"],
    anchors: ["rapor-mektup", "mektup-kopyala", "mektup-yazdir", "mektup-sozluk"],
  },
  {
    id: "rapor-ceviri-islemleri",
    title: "Rapor çevirisi: tablo ve kopyalama",
    area: "report",
    summary:
      "Çeviri kurumun cümle tablosuyla yapılır; tablo dosya olarak yüklenebilir ya da elle yazılabilir. Tabloda olmayan cümle kaynak dilde kalır ve kısmi çeviri yüzdeyle işaretlenir; ekran makine çevirisi yapmaz. Kopyala çevrilmiş metni panoya alır; tam eşleşme rapor onayı demek değildir.",
    when: "Rapor gövdesini başka dilde verirken tablonun nasıl yükleneceğini aradığınızda.",
    target: { section: "rapor", step: "Dışa aktar / paylaş", menu: "Bölge 11 — Vision AI / Rapor / Ölçüm / DICOM / Geçmiş" },
    source: "src/components/ReportTranslationModal.tsx",
    match: ["Rapor çevirisi (kurum tablosuyla)"],
    anchors: ["ceviri-dosya-sec", "ceviri-tablo", "ceviri-kopyala"],
  },
  {
    id: "dis-pencereleri",
    title: "Dışa aktarım pencereleri: video, ZIP, CD, KO, PR",
    area: "export",
    summary:
      "Video, PNG ZIP, anonim DICOM, hasta CD'si, KO ve PR açıcıları türlerine göre pencere açar. Pencerede Başlat aktarımı yapar, İptal işlemi durdurur; anonim penceresi kimlik alanları temizlenmiş ZIP'i indirir. Piksellere gömülü kimlik yine de kalabilir, anonimlik doğrulanmaz.",
    when: "Cine video, kesit ZIP'i, hasta CD'si, KO ya da PR üretirken.",
    target: { section: "rapor", step: "Dışa aktar / paylaş", menu: "Bölge 6 — Segmentasyon · Dışa aktar · Tam ekran · İkinci ekran" },
    source: "src/components/ExportMenu.tsx",
    match: ["Cine video", "Hasta CD'si"],
    anchors: ["dis-video", "dis-zip", "dis-anon", "dis-cd", "dis-ko", "dis-pr", "dis-baslat", "dis-iptal", "anon-uygula"],
  },
  {
    id: "kod-esleme-islemleri",
    title: "Kurum kod eşlemesi ve RSNA CDE işlemleri",
    area: "export",
    summary:
      "Kurum kod eşlemesi lisans beyanıyla yüklenir; yalnız özel 99ATIKVIEWER kodları değişir ve kayıt kaldırılabilir. RSNA CDE paketi yüklenince ayrıntısı gösterilir ve oturumdan kaldırılabilir. Kod kapsamı penceresi CSV ile boş şablon indirir; şablon doldurulup geri yüklenmeden kodlar değişmez.",
    when: "SR kodlarını kuruma göre değiştirirken ya da CDE paketini ayarlarken.",
    target: { section: "rapor", step: "Dışa aktar / paylaş", menu: "Bölge 11 — Vision AI / Rapor / Ölçüm / DICOM / Geçmiş" },
    source: "src/components/ExportMenu.tsx",
    match: ["Kurum kod eşlemesi"],
    anchors: ["kod-dosya-yukle", "kod-kaldir", "kod-claim", "cde-dosya-yukle", "cde-ac", "cde-kaldir", "kapsam-csv", "kapsam-sablon"],
  },
  {
    id: "dis-seg-rtstruct-kapali",
    title: "SEG/RTSTRUCT dışa aktarımı kapalı",
    area: "export",
    summary:
      "SEG ve RTSTRUCT indirme ile PACS'e gönderme düğmeleri menüde kapalı görünür; hasta geometrisi ve kaynak eşlemesi doğrulanana kadar bu yoldan nesne üretilmez. Kapalılık bir hata değildir, bilerek bırakılmış sınırdır; segmentasyon maskesi tarayıcıda düzenlenmeye devam edilebilir.",
    when: "Segmentasyonu dosyaya aktarmak isteyip düğmelerin kapalı olduğunu görünce.",
    target: { section: "rapor", step: "Dışa aktar / paylaş", menu: "Bölge 6 — Segmentasyon · Dışa aktar · Tam ekran · İkinci ekran" },
    source: "src/components/ExportMenu.tsx",
    match: ["Segmentasyon → DICOM SEG (kapalı)"],
    anchors: ["seg-gonder-kapali", "rtstruct-gonder-kapali", "seg-indir-kapali", "rtstruct-indir-kapali"],
  },
  {
    id: "goruntu-paylasim",
    title: "Görüntü paylaşım bağlantısı",
    area: "export",
    summary:
      "Dışa aktar menüsündeki paylaş açıcısı görüntü paylaşım penceresini açar. Kesit aralığı, süre, görüntüleme sınırı ve isteğe bağlı kod seçilir; risk onayı işaretlenmeden oluştur düğmesi çalışmaz. Ekran ölçümleri istenirse (varsayılan açık) etiketleriyle karelere yakılır; ok notu serbest metni de alıcıya görünür. Bağlantı kopyalanabilir ve yeni sekmede açılabilir; JPEG pikselleri/metaverisi kimlik içerebilir, anonimlik doğrulanmaz.",
    when: "Serinin bir bölümünü süreli bağlantıyla paylaşırken.",
    target: { section: "rapor", step: "Dışa aktar / paylaş", menu: "Bölge 6 — Segmentasyon · Dışa aktar · Tam ekran · İkinci ekran" },
    source: "src/components/ShareImageDialog.tsx",
    anchors: ["paylas-ac", "paylas-goruntu-olustur", "paylas-goruntu-kopyala", "paylas-goruntu-ac", "paylas-olcum-yak"],
  },

  // ── Ayarlar & hesap ──
  {
    id: "tema",
    title: "Tema ve yüksek kontrast",
    area: "settings",
    summary:
      "Koyu (varsayılan), Klinik Mavi, Açık Tema ve Yüksek Kontrast arasında geçer; seçim cihazda saklanır, DICOM pikselini etkilemez. Yüksek kontrast ikincil metinleri AA eşiğine çıkarır.",
    when: "Okuma konforu düşük olduğunda ya da parlak ortamda çalışırken.",
    target: { section: "tema-dil", step: "Tema seç", menu: "Bölge 1 — Dosya & çalışma listesi" },
    source: "src/lib/prefsStore.ts",
    match: ["Yüksek kontrast teması (ikincil metinleri AA eşiğine çıkarır)"],
    anchors: ["tema-sec"],
  },
  {
    id: "dil",
    title: "Dil seç",
    area: "settings",
    summary:
      "83 tam çeviri paketi arasında arama yapar; çevirisi olmayan ISO 639-3 dili seçilirse arayüz İngilizce yedeğiyle açılır ve \"EN UI\" rozeti görünür. Belgeler ve rapor gövdesi Türkçe kalır.",
    when: "Arayüz dilini değiştirmek istediğinizde.",
    target: { section: "tema-dil", step: "Dil seç", menu: "Bölge 1 — Dosya & çalışma listesi" },
    source: "src/lib/i18n.ts",
    anchors: ["dil-sec"],
  },
  {
    id: "tercihler",
    title: "🧰 Tercihler (düzen, kısayol, ölçek)",
    area: "settings",
    summary:
      "Açılış düzeni, pencere ön ayarı, tema, yazı tipi/kontrast ölçeği ve klavye kısayolları hesaba ve cihaza iki katmanda yazılır; hangi kaynaktan okunduğu yazar. Kurum politikası kilitliyorsa nedenini söyler.",
    when: "Kendi çalışma düzeninizi kalıcı hale getirirken.",
    target: { section: "tema-dil", menu: "Bölge 3 — Izgara düzeni + Oto-düzen" },
    source: "src/components/PreferencesPanel.tsx",
    match: ["Kullanıcı tercihleri"],
    anchors: ["tercihler"],
  },
  {
    id: "yonetim",
    title: "⚙ Yönetim",
    area: "settings",
    summary:
      "Kullanıcı/oturum yönetimi, denetim kaydı, AI performansı, yedek & DR, sağlayıcılar, uyum dosyası ve kurum politikaları yalnız yetkili rollere açılır. Panelin sağ üstünde 🖼 Kılavuz bağlantısı vardır.",
    when: "Kurum ayarı ya da denetim kaydı gerektiğinde.",
    target: { section: "ilk-acilis", menu: "14. Sayfalar" },
    source: "src/components/AdminPanel.tsx",
    anchors: ["yonetim"],
  },

  // ── Sistem & sorun giderme ──
  {
    id: "ai-kapali",
    title: "AI düğmeleri yanıt vermiyor (worker kapalı)",
    area: "system",
    summary:
      "Görüntüleyici modelleri kendi içinde çalıştırmaz: python ai-worker/server.py (127.0.0.1:8787) kapalıysa BT analizi kural tabanlı yedeğe düşer, CXR/ICH/diz modelleri çalışmaz. Durumu /paketler sayfasındaki kart gösterir.",
    when: "Analiz başlatılamıyor ya da \"worker: kapalı\" uyarısı görüyorsunuz.",
    target: { section: "sorun", step: "AI düğmeleri yanıt vermiyor", menu: "16. Sorun giderme" },
    source: "ai-worker/server.py",
  },
  {
    id: "dicom-acilmiyor",
    title: "DICOM açılmıyor / desteklenmeyen sıkıştırma",
    area: "system",
    summary:
      "Dosyanın gerçekten DICOM olduğu (128 bayt önsöz + \"DICM\"), desteklenen transfer sözdizimi kontrol edilir; desteklenmeyen kodek (ör. JPEG-XL görüntü olarak çözülmez) ekranda adıyla bildirilir. Sessiz boş ekran bırakılmaz.",
    when: "Bir dosya/çalışma açılmadığında.",
    target: { section: "sorun", step: "DICOM açılmıyor", menu: "16. Sorun giderme" },
    source: "src/lib/codecs.ts",
  },
  {
    id: "yardim-sss",
    title: "Yardım / S.S.S. ve tam kılavuz",
    area: "system",
    summary:
      "En sık soruların cevapları (/yardim) ile SSS.md birebir eşleniktir; her düğmenin birebir listesi MENU_KILAVUZU.md'dedir. Bu panel yalnız bağlamsal kısa yanıt verir, belgenin yerini almaz.",
    when: "Cevap bu panelde yoksa.",
    target: { section: "sorun", menu: "16. Sorun giderme" },
    source: "docs/SSS.md",
    anchors: ["yardim"],
  },
];

/** Bilinmeyen kimlik istendiğinde null döner (uydurma kayıt üretilmez). */
export function helpEntry(id: string): HelpEntry | null {
  return HELP_ENTRIES.find((e) => e.id === id) ?? null;
}

/** Panelin varsayılan süzgeci: tüm alanlar. */
export const HELP_AREAS: HelpArea[] = ["file", "view", "measure", "ai", "report", "export", "settings", "system"];

export interface HelpSearchOptions {
  /** Serbest metin: kimlik, başlık, özet, ne zaman, hedef bölüm/bölge. */
  query?: string;
  /** Alan süzgeci; boş/verilmezse tümü. */
  area?: HelpArea | "all";
  /** Arayüzdeki bir ipucu metni — `match` sözcükleriyle kesişirse öne alınır. */
  hint?: string;
}

export interface HelpSearchHit {
  entry: HelpEntry;
  /** true = verilen `hint` metni bu kaydın `match` sözcükleriyle eşleşiyor. */
  hintMatch: boolean;
}

const norm = (v: string) =>
  v
    .toLocaleLowerCase("tr-TR")
    .replace(/[İI]/g, "i")
    .replace(/[ı]/g, "i")
    .replace(/\s+/g, " ")
    .trim();

/**
 * Panel süzgeci. Saf ve deterministiktir: aynı sorgu + aynı hint her zaman aynı
 * sırayı verir (test bunu kilitler). Eşleşme yoksa boş dizi döner — panel
 * "sonuç yok" der, uydurma kayıt göstermez.
 */
export function searchHelp(o: HelpSearchOptions = {}): HelpSearchHit[] {
  const q = norm(o.query ?? "");
  const area = o.area && o.area !== "all" ? o.area : null;
  const hint = norm(o.hint ?? "");
  const out: HelpSearchHit[] = [];
  for (const entry of HELP_ENTRIES) {
    if (area && entry.area !== area) continue;
    const hintMatch = !!hint && (entry.match ?? []).some((m) => hint.includes(norm(m)) || norm(m).includes(hint));
    if (q) {
      const hay = norm(
        [
          entry.id, entry.title, entry.summary, entry.when,
          HELP_AREA_LABELS[entry.area], entry.target.section, entry.target.step ?? "", entry.target.menu ?? "",
        ].join(" "),
      );
      // Her sözcük ayrı aranır: "ai analiz" → iki sözcük de metinde geçmeli.
      const words = q.split(" ").filter(Boolean);
      if (!words.every((w) => hay.includes(w)) && !hintMatch) continue;
    }
    out.push({ entry, hintMatch });
  }
  // Eşleşen ipucu önce, sonra alan sırasına göre (kayıt sırası korunur).
  return out.sort((a, b) => Number(b.hintMatch) - Number(a.hintMatch));
}

/** Panel/a11y metinleri tek yerde (çeviri katmanına taşınacak yüzey). */
export const HELP_PANEL_TEXT = {
  title: "Bağlamsal yardım",
  lead: "Ekrandaki öğe ne yapar, ne yapmaz ve kılavuzun hangi bölümüne bakmalı? Yanıtlar kılavuzla aynı kaynaktan gelir; kılavuz güncellenmezse test kırmızı olur.",
  search: "Ara: düğme adı, ölçüm, rapor, PACS…",
  empty: "Bu süzgeçle eşleşen yardım kaydı yok. Süzgeci temizleyin ya da Yardım / S.S.S. sayfasına bakın.",
  openGuide: "Resimli anlatımda aç",
  openMenu: "Menü kılavuzu",
  noTarget: "Bu kaydın kılavuz bölümü henüz yazılmadı.",
  /**
   * Kılavuz görseli bağlantısı: kaydın gösterdiği öğenin **kılavuzdaki kanıtı**
   * (aynı adım çapası). Yalnız adımı olan ve görseli bulunan kayıtta basılır.
   */
  stepImage: "Bu adımın görseli",
  stepImageNoImage: "Bu adımın henüz görseli yok",
} as const;

/**
 * Panelin gördüğü **tek** kayıt listesi: elle yazılan çekirdek kayıtlar +
 * yönetim sekmeleri (`ADMIN_TABS`) + sayfa kayıtları. Sıra panelde görülme
 * sırasıdır; alan başlıklarıyla gruplanır.
 */
export const HELP_ENTRIES: HelpEntry[] = [
  ...CORE_HELP_ENTRIES,
  ...ADMIN_TAB_HELP_ENTRIES,
  ...PAGE_HELP_ENTRIES,
  ...CARD_HELP_ENTRIES,
];

