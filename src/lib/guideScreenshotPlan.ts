/**
 * Kılavuz ekran görüntüsü **yakalama planı** (`help-center-live`, a7).
 *
 * Neden ayrı dosya: kılavuzdaki 13 adımın henüz görseli yok. Görsel uydurmak
 * (şema çizip "ekran görüntüsü" demek, başka ekranın fotoğrafını kullanmak)
 * kullanıcıyı yanlış düğmeye gönderir. Bu yüzden görseller **gerçek tarayıcıdan**
 * çekilir; bu dosya hangi adımın hangi ekranda, hangi öğe görünürken çekileceğini
 * tek kaynakta tanımlar.
 *
 * Akış (insan çalıştırır, CI değil — tarayıcı ikilisi gerekir):
 *   1. `npm run build && npm start`  (ya da `npm run demo:local`)
 *   2. `node scripts/guide-screenshots.mjs --url http://127.0.0.1:3000`
 *   3. betik `docs/img/ekran-<adım>.jpg` üretir (1600×900, hasta verisi yok,
 *      yalnız sentetik demo serileri) ve `public/kilavuz/` kopyasını yazar
 *   4. `npm run test:guide-images` görselleri **bulur**; adım `image` alanına
 *      dosya adı yazılır → kılavuzda görsel görünür
 *
 * Kural: `stepTitle` ve `image` **kılavuzdaki adım başlığıyla birebir** aynıdır;
 * `anchors` adımın arayüz çapalarıdır (yakalama sırasında o öğelerin görünür
 * olması beklenir). Testler bu üçünün tutarlılığını denetler.
 */

export interface ScreenshotPlan {
  /** Kılavuz bölümü (`GuideSection.id`). */
  section: string;
  /** Kılavuz adımı başlığı — `GuideStep.title` ile **birebir**. */
  stepTitle: string;
  /** Üretilecek dosya adı (`docs/img/` altında). */
  image: string;
  /** Bu görselin sergilediği menü bölgesi (`MENU_KILAVUZU.md` başlığı). */
  zone: string;
  /** Yakalamadan önce ekranda görünmesi gereken arayüz çapaları. */
  anchors: string[];
  /** Yakalama öncesi yapılacaklar (insan/otomasyon için okunur adım). */
  setup: string;
  /** Neden bu görsel gerekli (dürüstçe: hangi soruyu yanıtlıyor). */
  why: string;
  /** Görsel alt metni (erişilebilirlik) — çekim sonrası adıma taşınır. */
  alt: string;
}

/**
 * Görselsiz adımların yakalama planı.
 *
 * Bilinçli olarak **13 adımın tamamı değil**: terminaldeki `curl` çıktısı
 * (`AI worker`), işletim sistemi kurulum ekranı ve hata mesajı gibi adımlar
 * arayüz ekran görüntüsüyle temsil edilemez — onlara şema/diyagram gerekir ve
 * o görseller ayrı bir iştir. Burada yalnız **tarayıcıda gerçekten çekilebilen**
 * adımlar var.
 */
export const SCREENSHOT_PLAN: readonly ScreenshotPlan[] = [
  {
    section: "calisma-acma",
    stepTitle: "Dosya / klasör / ZIP yükle",
    image: "ekran-dosya-yukle.jpg",
    alt:
      "Boş görüntüleyicide Dosya aç / Klasör aç düğmeleri ve boş görüntüleme alanı",
    zone: "Bölge 1 — Dosya & çalışma listesi",
    anchors: ["dosya-ac", "klasor-ac"],
    setup:
      "Boş görüntüleyici açılır; hiçbir çalışma yüklenmez. Görselin sol üstünde Dosya aç / Klasör aç düğmeleri ve boş görüntüleme alanı görünür.",
    why: "\"Dosyam açılmıyor\" diyen kullanıcı önce düğmelerin nerede olduğunu görmeli.",
  },
  {
    section: "calisma-acma",
    stepTitle: "Seriyi seç ve pencerele",
    image: "ekran-seri-pencere.jpg",
    alt:
      "SERİLER paneli, seçili seri ve pencere ön ayarı açılır menüsü",
    zone: "Bölge 10 — SERİLER paneli",
    anchors: ["seriler-paneli", "pencere-onayari"],
    setup:
      "Sentetik demo çalışması (bt-toraks) yüklenir, SERİLER panelinde ilk seri seçilir. Pencere ön ayarı açılır menüsü ve görüntü üzerindeki W/L bilgisi görünür.",
    why: "Seri seçimi ile pencere ayarının ilişkisi en çok karıştırılan adım.",
  },
  {
    section: "calisma-acma",
    stepTitle: "Ölçüm al ve anahtar kesit ekle",
    image: "ekran-olcum-anahtar-kesit.jpg",
    alt:
      "Ölçüm araç çubuğunda Uzunluk aracı ve anahtar kesit düğmesi",
    zone: "Bölge 8 — Ölçüm araç çubuğu",
    anchors: ["olcum-length", "anahtar-kesit"],
    setup:
      "Sentetik demo serisi açık, Uzunluk aracı seçili ve görüntüde tek bir ölçüm çizgisi var (sentetik). Kesit çubuğunda anahtar kesit işareti görünür.",
    why: "Ölçüm çubuğu ile anahtar kesitin aynı ekranda nerede durduğu.",
  },
  {
    section: "calisma-acma",
    stepTitle: "Sunucuya kaydet (isteğe bağlı)",
    image: "ekran-sunucuya-kaydet.jpg",
    alt:
      "Dosya bölgesinde Sunucuya kaydet düğmesi ve durum metni",
    zone: "Bölge 1 — Dosya & çalışma listesi",
    anchors: ["sunucuya-kaydet"],
    setup:
      "Statik demoda bu düğme pasiftir; **yerel kurulumda** (PostgreSQL açık) bir seri yüklüyken çekilir. Düğme ve yanındaki durum metni görünür.",
    why: "Kalıcılık isteyen kullanıcı düğmenin nerede olduğunu ve ne zaman aktifleştiğini görmeli.",
  },
  {
    section: "ai",
    stepTitle: "Analizi başlat",
    image: "ekran-analiz-baslat.jpg",
    alt:
      "Sağ panel Vision AI sekmesinde Analizi başlat düğmesi",
    zone: "Bölge 11 — Vision AI / Rapor / Ölçüm / DICOM / Geçmiş",
    anchors: ["panel-ai"],
    setup:
      "Sağ panel Vision AI sekmesinde, sendetik seri seçili, \"Analizi başlat (N kesit)\" düğmesi görünür (analiz **başlatılmadan** çekilir; TASLAK listesi sonraki adımın görselidir).",
    why: "\"Analizi nereden başlatacağım?\" sorusunun tek yanıtı.",
  },
  {
    section: "ai",
    stepTitle: "Adayları incele",
    image: "ekran-aday-bulgular.jpg",
    alt:
      "Aday bulgu listesi: güven skoru ve TASLAK etiketi",
    zone: "Bölge 11 — Vision AI / Rapor / Ölçüm / DICOM / Geçmiş",
    anchors: ["panel-ai", "ai-analiz-baslat"],
    setup:
      "Statik demoda kural tabanlı analiz koşturulur (AI worker gerekmez); aday bulgu listesi güven skoru ve \"TASLAK\" etiketiyle görünür.",
    why: "Aday listenin TASLAK olduğu ve güven skorunun nerede yazdığı görsel olarak kanıtlanmalı.",
  },
  {
    section: "rapor",
    stepTitle: "Raporu aç",
    image: "ekran-rapor-ac.jpg",
    alt:
      "Sağ panel Rapor sekmesinde Rapor düğmesi ve rapor özeti",
    zone: "Bölge 11 — Vision AI / Rapor / Ölçüm / DICOM / Geçmiş",
    anchors: ["panel-rapor"],
    setup:
      "Sağ panel Rapor sekmesi açık; \"📄 Rapor\" düğmesi ve rapor özeti görünür (rapor penceresi **açılmadan**).",
    why: "Rapor ekranına giden iki farklı düğme var; hangisinin ne yaptığı görselle ayrışmalı.",
  },
  {
    section: "rapor",
    stepTitle: "Onayla (kilitlenir)",
    image: "ekran-rapor-onay.jpg",
    alt:
      "Rapor penceresinde Onayla düğmesi ve imza satırı",
    zone: "Bölge 11 — Vision AI / Rapor / Ölçüm / DICOM / Geçmiş",
    anchors: ["rapor-onayla"],
    setup:
      "Rapor penceresi açık, tüm bulgular \"Onayla/Düzenlendi\" olarak işaretlenmiş, imza satırı dolu; **gerçek onay verilmeden** düğme görünürken çekilir.",
    why: "Onayın geri alınamaz olduğunu kullanıcı basmadan önce görmeli.",
  },
  {
    section: "rapor",
    stepTitle: "Dışa aktar / paylaş",
    image: "ekran-disa-aktar-paylas.jpg",
    alt:
      "Dışa aktar menüsü: Cine video, kesit PNG ZIP, anonim DICOM, hasta CD'si",
    zone: "Bölge 6 — Segmentasyon · Dışa aktar · Tam ekran · İkinci ekran",
    anchors: ["disa-aktar-menu", "rapor-disa-aktar"],
    setup: "Üst çubuktaki «Dışa aktar ▾» menüsü açık; Cine video / Kesitler → PNG (ZIP) / Anonim DICOM / Hasta CD'si seçenekleri görünür.",
    why: "Dışa aktarımın hangi biçimleri ürettiği tek bakışta görülmeli.",
  },
  {
    section: "tema-dil",
    stepTitle: "Dil seç",
    image: "ekran-dil-sec.jpg",
    alt:
      "Dil seç menüsü: arama alanı, paketler ve EN UI rozeti",
    zone: "Bölge 3 — Izgara düzeni + Oto-düzen · **🖼 Resimli anlatım** · **⚙ Yönetim** · **🧰 Tercihler**",
    anchors: ["dil-sec"],
    setup: "Dil seç menüsü açık, arama alanı ve birkaç paket görünür (\"EN UI\" rozeti dahil).",
    why: "83 paket ve \"EN UI\" rozeti ancak görselle anlaşılır.",
  },
  {
    section: "sorun",
    stepTitle: "Bağlamsal yardım (?) paneli",
    image: "ekran-baglaamsal-yardim.jpg",
    alt:
      "Bağlamsal yardım paneli açık ve ekranda göster vurgusu görünür",
    zone: "Bölge 3 — Izgara düzeni + Oto-düzen · **🖼 Resimli anlatım** · **⚙ Yönetim** · **🧰 Tercihler**",
    anchors: ["yardim"],
    setup:
      "Yardım paneli açık, bir kayıt seçili ve \"◎ Ekranda göster\" vurgusu ekranda görünür (vurgu 6 sn sürer; yakalama o anda yapılır).",
    why: "Panelin ne yaptığını anlatan tek görsel; vurgunun nasıl göründüğünü de gösterir.",
  },
];

/**
 * Yakalanması **planlanmayan** görselsiz adımlar ve dürüst gerekçeleri.
 *
 * **Boş:** terminal/hata adımları (`mimari / AI worker (Python)`,
 * `sorun / AI düğmeleri yanıt vermiyor`, `sorun / DICOM açılmıyor`) artık
 * özgün SVG şemalarla temsil ediliyor (`sema-ai-worker.svg`,
 * `sema-ai-dugmeler.svg`, `sema-dicom-acilmiyor.svg` — `guideStory.ts`
 * adım görselleri); ekran görüntüsüyle **uydurulmuyorlar**, şema olarak
 * işaretliler. Yeni görselsiz adım çıkarsa gerekçesiyle buraya yazılır —
 * `test:guide-screenshots` sessiz boşluğu yakalar.
 */
export const UNPLANNED_STEPS: readonly { section: string; stepTitle: string; reason: string }[] = [];

/** Plan dosyasının kendi tutarlılık kuralları (test eder). */
export const PLAN_RULES = {
  /** Her planda en az bir çapa olmalı: görsel, aranan düğmeyi göstermeli. */
  minAnchors: 1,
  /** Menü bölgesi zorunlu: görsel, kılavuzda bulunabilecek bir bölgeyi göstermeli. */
  requireZone: true,
  /** Görsel adı `ekran-` ile başlar (şema/diyagramla karışmaz). */
  imagePrefix: "ekran-",
} as const;
