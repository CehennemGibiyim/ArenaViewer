/**
 * Uygulama içi **Resimli Anlatım** (`/resimlianlatim`) içeriği.
 *
 * Tek veri kaynağı: sayfa, Yardım sayfasındaki özet ve "kapsam testleri"
 * (`tests/guide-story.test.ts`) aynı listeyi okur. Görseller depodaki
 * **gerçek ekran görüntüleri / elle çizilmiş SVG'ler**dir (`docs/img/`); sayfa
 * bunları olduğu gibi kullanır — üretilmiş sahte ekran görüntüsü yoktur.
 *
 * Kural (docs/KILAVUZ_BAKIMI.md):
 *  - Her adımda `where` = ekranda gördüğünüz yerin **birebir** adı,
 *  - `web` = statik web demosunda da yapılabilir mi?
 *  - Görseli olmayan adım `image` alanını boş bırakır (uydurma görsel eklenmez).
 */

// Yalnız **veri** dosyası içe aktarılır (helpCenter.ts değil): iki yönlü
// içe aktarma CJS'te yükleme sırasında ölü const'a erişime yol açıyordu.
import { HELP_ENTRIES } from "./helpEntries";
// Yakalama planı da **veri**dir; görselsiz adımların dosya adı/alt metni oradan
// gelir ki plan ile içerik ayrışmasın (dosya çekilince görsel kendiliğinden görünür).
import { SCREENSHOT_PLAN } from "./guideScreenshotPlan";

/** Görseller `public/kilavuz/` altında; `docs/img/` ile bayt bayt aynıdır (test denetler). */
export const GUIDE_IMAGE_WIDTHS: Record<string, number> = {
  "diyagram-mimari.jpg": 1200,
  "diyagram-web-yerel-farki.jpg": 1200,
  "diyagram-windows-kurulum.jpg": 1200,
  "diyagram-macos-linux-kurulum.jpg": 1200,
  "diyagram-sorun-giderme.jpg": 1200,
  "diyagram-yol-haritasi.jpg": 1200,
  "ekran-ana-arayuz.jpg": 1366,
  "ekran-menu-haritasi.jpg": 1366,
  // Çekim betiği 1600×900 üretir (scripts/guide-screenshots.mjs).
  "ekran-dosya-yukle.jpg": 1600,
  "ekran-seri-pencere.jpg": 1600,
  "ekran-olcum-anahtar-kesit.jpg": 1600,
  "ekran-sunucuya-kaydet.jpg": 1600,
  "ekran-analiz-baslat.jpg": 1600,
  "ekran-aday-bulgular.jpg": 1600,
  "ekran-rapor-ac.jpg": 1600,
  "ekran-rapor-onay.jpg": 1600,
  "ekran-disa-aktar-paylas.jpg": 1600,
  "ekran-dil-sec.jpg": 1600,
  "ekran-baglaamsal-yardim.jpg": 1600,
  "sema-ai-akisi.svg": 960,
  "sema-tema-dil.svg": 960,
  "sema-resimli-anlatim.svg": 940,
  "sema-ai-worker.svg": 960,
  "sema-ai-dugmeler.svg": 960,
  "sema-dicom-acilmiyor.svg": 960,
};

export interface GuideStep {
  /** Kısa başlık (numaralı adım). */
  title: string;
  /** Ekranda gördüğünüz yer — birebir menü adı. */
  where: string;
  /** Ne yapılır. */
  what: string;
  /** Sonuç / uyarı. */
  result: string;
  /** Statik web demosunda mümkün mü? */
  web: "evet" | "hayir" | "kismi";
  /**
   * `public/kilavuz/` altındaki dosya adı (yoksa yok).
   *
   * Görselsiz adımlar için bu alan **yer tutucu** olabilir: `guideScreenshotPlan`
   * ile tanımlı yakalama planından gelen dosya adı burada durur, ama dosya
   * diskte yoksa sayfa **görsel göstermez** ve "görsel henüz çekilmedi"
   * yazar (`guideImageState`). Böylece plan ile içerik ayrışmaz; dosya
   * çekildiği an görsel kendiliğinden görünür.
   */
  image?: string;
  /** Görsel alt metni (erişilebilirlik). */
  alt?: string;
  /**
   * Görselin **sergilediği** menü bölgesi (`docs/MENU_KILAVUZU.md` başlığı,
   * birebir). Kılavuz ekran görüntüsünü menü kılavuzuna bağlar: kullanıcı
   * görselde gördüğü bölgeyi orada bulur. Uydurma bölge yazılmaz —
   * `tests/guide-images.test.ts` her başlığın belgede geçtiğini denetler.
   */
  zone?: string;
  /**
   * Bu adımın **arayüzdeki karşılığı**: yardım kayıtlarının gösterdiği
   * `data-help-id` çapaları. Kılavuz → yardım yönünde bağ kurar ("bu adımı
   * ekranda bul"). Boş bırakılırsa bağ yoktur; uydurma çapa yazılmaz
   * (`tests/guide-images.test.ts` her çapanın kayıtlarda tanımlı olduğunu
   * denetler).
   */
  anchors?: string[];
}

export interface GuideSection {
  id: string;
  title: string;
  /** Bu bölümün amacı (tek cümle). */
  goal: string;
  steps: GuideStep[];
  /** Bölüm sonu notu (sınır/uyarı). */
  note?: string;
}

export const GUIDE_INTRO = {
  title: "Resimli Anlatım",
  lead:
    "İlk açılıştan rapor onayına kadar her işlem: nerede, ne yapılır, ne olur. Görseller gerçek arayüzden alınmıştır; " +
    "hiçbirinde hasta verisi yoktur.",
  disclaimer:
    "ATIKVIEWER araştırma amaçlıdır ve tıbbi cihaz değildir. Yapay zekâ çıktılarının tamamı taslaktır; son söz radyoloji uzmanınındır.",
  /**
   * Fotoğraf göstermeyen adımlar için elle çizilmiş **özgün** adaptör şeması
   * (`public/kilavuz/sema-resimli-anlatim.svg`). Var olan bir ekran görüntüsünü
   * başka bir adımın kanıtı gibi göstermemek için ayrı bir görsel kullanılır.
   */
  /**
   * Sürüm numarası **elle yazılmaz**: ekran görüntüleri eski bir sürümden
   * kalabilir. Kılavuz bu yüzden "güncel sürümde şu düğmeler var" der.
   */
  versionNote: "Ekran görüntüleri geliştirme derlemesinden alınmıştır; düğme adları güncel sürümle aynıdır.",
  flowImage: "sema-resimli-anlatim.svg",
  flowAlt: "Resimli anlatım akışı: oku → nerede olduğunu bul → adımı uygula → sonucu doğrula",
} as const;

export const GUIDE_SECTIONS: GuideSection[] = [
  {
    id: "mimari",
    title: "1 · İki süreç, tek kural",
    goal: "Görüntüleyici ile AI worker arasındaki ilişkiyi ve veri kuralını anlamak.",
    steps: [
      {
        title: "Görüntüleyici (tarayıcı)",
        where: "Adres çubuğunuzdaki uygulama (yerelde http://127.0.0.1:3000)",
        what: "DICOM okuma, MPR, ölçüm, rapor, paylaşım ve /api/* uçları bu süreçte çalışır.",
        result: "AI worker kapalıyken bile görüntüleme, ölçüm ve rapor tam çalışır.",
        web: "evet",
        image: "diyagram-mimari.jpg",
        alt: "Görüntüleyici, AI worker ve PACS arasındaki veri akışı şeması",
      },
      {
        title: "AI worker (Python)",
        where: "Ayrı terminal: python ai-worker/server.py → 127.0.0.1:8787",
        what: "CXR, BT toraks nodül adayı ve BT beyin (ICH) modelleri yalnız bu süreçte koşar; yalnız bu makinede dinler.",
        result: "Worker kapalıysa BT analizi kural tabanlı yedeğe düşer; ekranda “worker: kapalı” uyarısı çıkar.",
        image: "sema-ai-worker.svg",
        alt: "Tarayıcı ile Python worker arasındaki bağlantıyı ve worker kapalıysa devreye giren kural tabanlı yedeği gösteren şema",
        web: "hayir",
      },
    ],
    note: "Tek kural: görüntüleyiciye yüklediğiniz hasta verisi hiçbir yere gönderilmez.",
  },
  {
    id: "ortam",
    title: "2 · Hangi ortamda çalışıyorsunuz?",
    goal: "Web demosu ile yerel/kurum kurulumunun farkını ayırmak.",
    steps: [
      {
        title: "Web demosu (GitHub Pages)",
        where: "cehennemgibiyim.github.io/ArenaViewer",
        what: "Arayüzün tanıtımı; /api/* yoktur, AI düğmeleri çalışmaz, /ayna ve /yonetim demo etiketlidir.",
        result: "Gerçek görüntüyle çalışmak için yerel veya kurum kurulumu gerekir.",
        web: "evet",
        image: "diyagram-web-yerel-farki.jpg",
        alt: "Web demosu ile yerel kurulum arasındaki farklar şeması",
      },
      {
        title: "Yerel kurulum (Windows / macOS / Linux / Docker)",
        where: "windows\\Baslat.bat · ./baslat.sh · docker compose up -d",
        what: "Görüntüleyici + isteğe bağlı AI worker + PostgreSQL birlikte başlar.",
        result: "Kalıcı çalışma listesi, rapor, denetim ve paylaşım bu kurulumda çalışır.",
        web: "hayir",
        image: "diyagram-windows-kurulum.jpg",
        alt: "Windows kurulum adımları şeması",
      },
    ],
  },
  {
    id: "ilk-acilis",
    title: "3 · İlk açılışta ekranı tanımak",
    goal: "Ana arayüzde hangi bölgenin ne işe yaradığını bir bakışta görmek.",
    steps: [
      {
        title: "Ana arayüz",
        where: "Üst çubuk + sol SERİLER paneli + orta görüntüleme + sağ inceleme paneli",
        what: "Solda seri listesi, ortada görüntü, sağda Vision AI / Rapor / Ölçüm / DICOM / Geçmiş sekmeleri.",
        result: "Hiçbir dosya açılmadan da tüm düğmeler görünür; pasif olanlar tıklanınca nedenini söyler.",
        web: "evet",
        image: "ekran-ana-arayuz.jpg",
        zone: "Bölge 1 — Dosya & çalışma listesi",
        anchors: ["dosya-ac", "calisma-listesi", "panel-ai"],
        alt: "ATIKVIEWER ana arayüz ekran görüntüsü (boş, hasta verisi yok)",
      },
      {
        title: "Menü haritası",
        where: "Aynı ekran; bölgeler 1–11 numaralı",
        what: "Her numaralı bölge ayrı bir araç grubudur (dosya, panel, ızgara, protokol, MPR, anotasyon, ölçüm…).",
        result: "Aradığınız düğmeyi önce bölge numarasıyla bulun; ayrıntısı MENU_KILAVUZU'da aynı numaradadır.",
        web: "evet",
        image: "ekran-menu-haritasi.jpg",
        zone: "Bölge 3 — Izgara düzeni + Oto-düzen · **🖼 Resimli anlatım** · **⚙ Yönetim** · **🧰 Tercihler**",
        anchors: ["izgara-duzeni", "yonetim", "tercihler"],
        alt: "Numaralandırılmış menü haritası ekran görüntüsü",
      },
    ],
  },
  {
    id: "calisma-acma",
    title: "4 · Bir çalışmayı uçtan uca açmak",
    goal: "DICOM'u açmaktan anahtar kesit eklemeye kadar temel akış.",
    steps: [
      {
        title: "Dosya / klasör / ZIP yükle",
        where: "Bölge 1 · Dosya aç · Klasör aç · ya da pencereye sürükle-bırak",
        what: "DCM ayrıştırılır; yukarıda ilerleme rozeti (x / toplam) çıkar, gerekirse iptal edilir.",
        result: "Seriler modalite/boyuta göre gruplanır ve SERİLER panelinde listelenir.",
        web: "evet",
      },
      {
        title: "Seriyi seç ve pencerele",
        where: "Sol SERİLER paneli · Bölge 9 · Pencere ön ayarı + görüntü üzerinde sürükleme",
        what: "Sol tuş sürükleme pencere/seviye, sağ tuş kaydırma; tekerlek kesit değiştirir.",
        result: "BT'de beyin/akciğer/kemik hazır W/L'leri; MR'da elle ayar.",
        web: "evet",
      },
      {
        title: "Ölçüm al ve anahtar kesit ekle",
        where: "Bölge 8 · Uzunluk (U) · Açı · Cobb · Çokgen · K (anahtar kesit)",
        what: "Ölçümler anında seriye bağlanır; K ile o kesit raporun anahtar kesitler bölümüne eklenir.",
        result: "Ölçümler ve anahtar kesitler rapora otomatik aktarılır; sunucu varsa kalıcı saklanır.",
        web: "kismi",
      },
      {
        title: "Sunucuya kaydet (isteğe bağlı)",
        where: "Bölge 1 · ☁ Sunucuya kaydet",
        what: "Görüntü AES-256-GCM ile şifrelenip sunucuya yazılır; PACS yapılandırıldıysa STOW-RS ile gönderilir.",
        result: "DB yoksa bu düğme kapalıdır; ekranda nedeni yazar.",
        web: "hayir",
      },
    ],
  },
  {
    id: "ai",
    title: "5 · Vision AI ile analiz",
    goal: "Analizi bilinçli başlatmak ve sonucu taslak olarak değerlendirmek.",
    steps: [
      {
        title: "Protokolü seç",
        where: "Sağ panel · Vision AI · Analiz protokolü",
        what: "Otomatik · Tüm karelerde görüntü ölçümü · BT Beyin (kanama adayı) · BT Toraks (nodül adayı) · İncelemeyi kapat.",
        result: "Otomatik seçim modalite + içerikten tahmin eder; emin değilse açıkça söyler.",
        web: "evet",
        image: "sema-ai-akisi.svg",
        anchors: ["panel-ai"],
        alt: "Vision AI analiz karar ağacı şeması",
      },
      {
        title: "Analizi başlat",
        where: "Sağ panel · Vision AI · Analizi başlat (N kesit)",
        what: "İşlem sürerken düğmede ilerleme görünür; uzun sürerse İptal sunulur.",
        result: "Sonuç TASLAK listesidir: her aday kesit, güven skoru ve kısa gerekçeyle gelir.",
        web: "hayir",
      },
      {
        title: "Adayları incele",
        where: "Sağ panel · Rapor · bulgu blokları",
        what: "Her adayı Onayla / Reddet / Düzenle olarak işaretleyin; ret ve düzenlemede gerekçe zorunludur.",
        result: "Onaylamadığınız aday rapora girmez; karar AI önerisinden ayrı saklanır.",
        web: "kismi",
      },
    ],
    note: "Gölge mod (NEXT_PUBLIC_AI_SHADOW_MODE=true) yalnız kaydeder, ekrana düşürmez; özeti Yönetim → AI performans.",
  },
  {
    id: "rapor",
    title: "6 · Rapor: taslak → onay → dışa aktarım",
    goal: "Raporu bitirmek ve paylaşılabilir hâle getirmek.",
    steps: [
      {
        title: "Raporu aç",
        where: "Sağ panel · Rapor · 📄 Raporu aç",
        what: "Şablon seçin (Kapsamlı / Acil triyaj / Ayırıcı tanı / Hasta özeti); gövde AI adayları ve ölçümlerle önceden doldurulur.",
        result: "Rapor her zaman TASLAK etiketiyle başlar.",
        web: "kismi",
      },
      {
        title: "Onayla (kilitlenir)",
        where: "Rapor ekranı · Onayla",
        what: "İçerik SHA-256 ile mühürlenir ve denetim zincirine yazılır; yanlışsa yeni sürüm oluşturulur.",
        result: "Onaylı rapor değiştirilemez; düzeltme yeni sürüm veya addendum ile yapılır.",
        web: "hayir",
      },
      {
        title: "Dışa aktar / paylaş",
        where: "Rapor ekranı · 🖨 Aç/yazdır · DICOM SR · Hasta mektubu · Paylaş",
        what: "PDF çıktı, DICOM SR, hasta dostu mektup, FHIR DiagnosticReport; Paylaş süreli bağlantı üretir.",
        result: "Paylaşım bağlantıları Yönetim → Paylaşım sekmesinde izlenir ve kapatılır.",
        web: "kismi",
      },
    ],
  },
  {
    id: "tema-dil",
    title: "7 · Tema, dil ve erişilebilirlik",
    goal: "Okuma konforunu kendi tercihinize göre ayarlamak.",
    steps: [
      {
        title: "Tema seç",
        where: "Üst çubuk · Tema seç",
        what: "Koyu (varsayılan) · Klinik Mavi · Açık Tema · Yüksek Kontrast. Seçim cihazda saklanır, DICOM pikseli etkilenmez.",
        result: "Yüksek kontrast ikincil metinleri AA eşiğine çıkarır.",
        web: "evet",
        image: "sema-tema-dil.svg",
        anchors: ["tema-sec", "dil-sec"],
        alt: "Tema ve dil değiştirme mekanizması şeması",
      },
      {
        title: "Dil seç",
        where: "Üst çubuk · 🌐 Dil seç",
        what: "83 tam çeviri paketi aranır; çevirisi olmayan dil İngilizce yedeğiyle açılır ve “EN UI” rozeti gösterilir.",
        result: "Paket yalnız seçildiğinde indirilir; belgeler ve AI rapor gövdesi Türkçe kalır.",
        web: "evet",
      },
    ],
  },
  {
    id: "sorun",
    title: "8 · Bir şey çalışmıyorsa",
    goal: "En sık üç sorunun hızlı çözümü.",
    steps: [
      {
        title: "AI düğmeleri yanıt vermiyor",
        where: "Terminal: curl http://127.0.0.1:8787/health",
        what: "Worker sürecinin ayakta olduğunu doğrulayın; değilse python ai-worker/server.py ile başlatın.",
        result: "Yanıt {\"ok\": true} değilse model yüklenmemiştir (setup_model.py).",
        web: "hayir",
        image: "sema-ai-dugmeler.svg",
        alt: "AI düğmeleri yanıt vermediğinde /health denetimiyle başlayan sorun giderme akışı şeması",
      },
      {
        title: "Bağlamsal yardım (?) paneli",
        where: "Üst çubuk · ? — her ekranda",
        what: "Düğmenin yanındaki ? bağlamsal yardım panelini açar: o anki aracın ne yaptığını, hangi kılavuz bölgesine/adımına karşılık geldiğini ve hangi dosyada kodlandığını gösterir. Arama ve alan süzgeci (Dosya, Görünüm, Ölçüm, AI, Rapor, Dışa aktarım, Ayarlar, Sistem) vardır.",
        result: "Panel resimli anlatımın **var olan** bölümüne/adımına bağlanır; her düğmeye ipucu uydurulmaz. Cevap panelde yoksa /yardim ve MENU_KILAVUZU bağlantıları verilir.",
        web: "evet",
      },
      {
        title: "DICOM açılmıyor",
        where: "Dosya aç / sürükle-bırak",
        what: "Dosyanın gerçekten DICOM olduğunu doğrulayın; şifreli bölüm ve desteklenmeyen JPEG-XL açıkça bildirilir.",
        result: "Hata mesajı hangi öğede takıldığını söyler; sessizce boş ekran bırakmaz.",
        image: "sema-dicom-acilmiyor.svg",
        alt: "DICOM açılmadığında dosya denetiminden başlayıp takılma noktasını gösteren sorun giderme şeması",
        web: "kismi",
      },
    ],
    note: "Ayrıntılı S.S.S.: /yardim · Envanter ve boyut: docs/GORSEL_ANLATIM.md §9.",
  },
];

/** Görselin tarayıcıdaki yolunu üretir (GitHub Pages alt yolu dahil). */
export function guideImageSrc(file: string, basePath = ""): string {
  return `${basePath}/kilavuz/${file}`;
}

/** Statik demoda sayfanın üstünde gösterilecek şerit metni. */
export const GUIDE_DEMO_NOTE =
  "Statik demo: /api/* yoktur. Bu sayfadaki görseller ve adımlar gerçek arayüzle birebir aynıdır; " +
  "sunucu gerektiren adımlar “yerel kurulum” olarak işaretlenmiştir.";

/**
 * Bağlamsal yardım **konuları** — `src/lib/helpEntries.ts` içindeki
 * `HELP_ENTRIES` kayıtlarından **türetilir** (tek veri kaynağı).
 *
 * Neden: iki liste (konular ve kayıtlar) ayrı tutulursa biri güncellenmeden
 * diğeri kalır ve yardım düğmesi olmayan bir bölüme götürür. Burada yalnız
 * "öne çıkan konu" görünümü üretilir; kılavuz bölümü **içerikten** çözülür.
 *
 * Not (döngü): `helpEntries.ts` bu dosyayı **içe aktarmaz**; bu yüzden konu
 * listesi modül yüklenirken güvenle hesaplanır. `tests/help-center.test.ts`
 * her konunun var olan bölüme bağlandığını, `tests/guide-story.test.ts` ise
 * konu kimliklerinin ve çapaların tutarlılığını denetler.
 */
const FEATURED_HELP_IDS = ["dosya-ac", "olcum-araclari", "ai-analiz", "rapor-onay", "tema", "ai-kapali"] as const;

export const HELP_TOPICS = FEATURED_HELP_IDS.map((id) => {
  const e = HELP_ENTRIES.find((x) => x.id === id);
  if (!e) throw new Error(`Yardım konusu bulunamadı: ${id}`);
  return { id, section: e.target.section, label: e.title } as const;
});

export type HelpTopicId = (typeof HELP_TOPICS)[number]["id"];

/** Kılavuz sayfasındaki çapa kimliği (bölüm bazlı). */
export const helpAnchor = (sectionId: string) => `bolum-${sectionId}`;

/**
 * Adım çapası — bağlamsal yardım (`helpCenter.ts`) ve kılavuz sayfası aynı
 * biçimi kullanır: `#bolum-<bölüm>-adim-<sıra>`. Sıra **1 tabanlıdır** ve
 * içerik sırasından türetilir; bağlantı elle yazılmaz.
 */
export const stepAnchor = (sectionId: string, index: number) => `${helpAnchor(sectionId)}-adim-${index + 1}`;

/**
 * Bağlamsal yardım bağlantısı. `base` GitHub Pages alt yoludur
 * (`NEXT_PUBLIC_BASE_PATH`); statik demoda da doğru URL üretir.
 */
export function helpHref(topic: HelpTopicId, base = ""): string {
  const t = HELP_TOPICS.find((x) => x.id === topic);
  if (!t) return `${base}/resimlianlatim`;
  return `${base}/resimlianlatim#${helpAnchor(t.section)}`;
}

/** Çapa kimlikleri bölümlerde gerçekten var mı? (test + geliştirici için) */
export function helpTopicSection(sectionId: string): GuideSection | undefined {
  return GUIDE_SECTIONS.find((s) => s.id === sectionId);
}

export function guideStats(sections: readonly GuideSection[] = GUIDE_SECTIONS) {
  const steps = sections.flatMap((s) => s.steps);
  return {
    sections: sections.length,
    steps: steps.length,
    web: steps.filter((s) => s.web === "evet").length,
    local: steps.filter((s) => s.web === "hayir").length,
    partial: steps.filter((s) => s.web === "kismi").length,
    images: new Set(steps.map((s) => s.image).filter(Boolean)).size,
  };
}

/**
 * Bağlamsal yardım kaydı → kılavuz **ekran görüntüsü** bağı.
 *
 * Kayıt kılavuzun bir adımına bağlanır (`target.section` + `target.step`);
 * adımın görseli varsa o kaydın kartında "🖼 Bu adımın görseli" bağlantısı
 * çıkar. Böylece "Ekranda göster" (hangi düğme?) ile "görseli" (kılavuzda
 * nerede?) çift yönlü bağlanır.
 *
 * Kural: **görseli olmayan adım için `null`** — uydurma görsel yok.
 * Varsayılan liste `GUIDE_SECTIONS_PLANNED`'tır: yakalama planındaki görseller
 * de (dosyası çekilmişse) adımın görselidir; yalnız `GUIDE_SECTIONS`'a bakmak,
 * çekilmiş planlı görselleri "henüz görsel yok" diye gösterirdi.
 */
export function stepImageFor(
  sectionId: string,
  stepTitle?: string,
  sections: readonly GuideSection[] = GUIDE_SECTIONS_PLANNED,
): string | null {
  if (!stepTitle) return null;
  const section = sections.find((s) => s.id === sectionId);
  const step = section?.steps.find((s) => s.title === stepTitle);
  return step?.image ?? null;
}

/**
 * Bir adımın arayüzdeki karşılığı: `anchors` alanı **tek doğruluk kaynağıdır**
 * (yardım kayıtlarındaki çapalar). Kılavuz sayfası bu listeyi "ekranda bul"
 * düğmelerine çevirir; boşsa bağ kurulmaz.
 */
export function stepAnchors(
  sectionId: string,
  stepTitle: string,
  sections: readonly GuideSection[] = GUIDE_SECTIONS,
): readonly string[] {
  const section = sections.find((s) => s.id === sectionId);
  return section?.steps.find((s) => s.title === stepTitle)?.anchors ?? [];
}

/** Görselleri olan adımların listesi (kılavuz → menü bölgesi dizini). */
export function guideImageIndex(sections: readonly GuideSection[] = GUIDE_SECTIONS) {
  return sections.flatMap((s) =>
    s.steps
      .map((st, i) => ({ file: st.image, zone: st.zone, alt: st.alt ?? st.title, section: s.id, step: st.title, anchor: stepAnchor(s.id, i) }))
      .filter((x): x is typeof x & { file: string } => !!x.file),
  );
}

/**
 * Görsel türü: **ekran görüntüsü** (`ekran-*.jpg`) ile **şema/diyagram**
 * (`sema-*`, `diyagram-*`) ayrılır.
 *
 * Neden ayrım: bir şema kavramı anlatır (veri akışı, karar ağacı) ve
 * **arayüzde bir bölgeye** karşılık gelmez; ekran görüntüsü ise gerçek bir
 * bölgenin kanıtıdır. Şemaya "Bölge N" yazmak kullanıcıyı yanlış yere
 * gönderir. Bu yüzden `zone` yalnız ekran görüntülerinde **zorunludur**.
 */
export const GUIDE_SCREENSHOT_PREFIX = "ekran-";
export function isScreenshot(file: string): boolean {
  return file.startsWith(GUIDE_SCREENSHOT_PREFIX);
}

/**
 * Adımın görselinin **durumu**: çekilmiş mi, planlı ama eksik mi, hiç yok mu?
 *
 * Neden: yalnız `image` alanına bakmak iki farklı durumu karıştırır — (a) görsel
 * var ve gösterilir, (b) görsel **planlandı** ama henüz çekilmedi. İkincisinde
 * kırık bir `<img>` göstermek yerine dürüstçe "görsel henüz çekilmedi, yakalama
 * planı hazır" denir. Kılavuz sayfası ve testler bu tek işlevi kullanır.
 */
export type GuideImageState =
  | { state: "var"; file: string }
  | { state: "planli"; file: string }
  | { state: "yok" };

export function guideImageState(
  step: { image?: string },
  fileExists: (file: string) => boolean,
): GuideImageState {
  if (!step.image) return { state: "yok" };
  return fileExists(step.image) ? { state: "var", file: step.image } : { state: "planli", file: step.image };
}

/** Yakalama planındaki adımlara görsel adı **eklemez**; plan tek kaynak kalır. */
export function stepImageField(sectionId: string, stepTitle: string): string | undefined {
  const sec = GUIDE_SECTIONS.find((s) => s.id === sectionId);
  return sec?.steps.find((st) => st.title === stepTitle)?.image;
}

/**
 * Planlanan görselleri adımlara **bağlar**. Adımda `image` zaten varsa
 * dokunulmaz (çekilmiş görsel önceliklidir). Böylece `image` alanı "çekildi"
 * değil "beklenen dosya" anlamına da gelebilir; ayırt etme işi
 * `guideImageState` + dosya varlığı denetimindedir.
 */
export const GUIDE_SECTIONS_PLANNED: GuideSection[] = GUIDE_SECTIONS.map((sec) => ({
  ...sec,
  steps: sec.steps.map((st) => {
    if (st.image) return st;
    const plan = SCREENSHOT_PLAN.find((p) => p.section === sec.id && p.stepTitle === st.title);
    if (!plan) return st;
    return { ...st, image: plan.image, alt: plan.alt };
  }),
}));
