# S.S.S. — Sık Sorulan Sorular (kurulum, çalıştırma, yapay zekâ)

> Bu dosya, ATIKVIEWER'ı ilk kez kullananların en çok sorduğu soruları ve dürüst cevaplarını toplar.
> Arayüzün karşılığı uygulama içindeki **`/yardim`** sayfasıdır — ikisi **aynı soruları** taşır;
> biri güncellenirse diğeri de **aynı PR** içinde güncellenir (kural: [KILAVUZ_BAKIMI.md](KILAVUZ_BAKIMI.md)).
> Son güncelleme: 2026-11-26.

## 1. Yapay zekâ analizi için AI worker'ı ayrıca başlatmam gerekiyor mu?

**Evet — gereklidir.** Görüntüleyici (Node.js/Next.js) yapay zekâ modellerini kendi içinde
çalıştırmaz. Gerçek çıkarım, ayrı bir **yerel** süreçte çalışır:

```
python ai-worker/server.py     # 127.0.0.1:8787 — yalnız bu makinede dinler
```

Windows'ta tek tuş: `windows\Baslat.bat` (AI worker + görüntüleyici + tarayıcı birden).
Linux/macOS: `bash packaging/linux/install.sh` veya `packaging/macos/install.sh` kurulumu tamamlar;
ai-worker'ı elle başlatmanız gerekir. Docker: `docker compose --profile ai up -d`.

Worker kapalıysa:

| Sonuç | Davranış |
|---|---|
| BT analizi | **Kural tabanlı** (heuristic) motora düşer; ekranda `worker: kapalı` uyarısı çıkar |
| CXR (göğüs grafi) skoru | Çalışmaz (yerel ONNX, worker üzerinden koşar) |
| Beyin kanama (ICH) | Çalışmaz (147 MB ağırlık gerekir) |
| Diz MR segmentasyonu | Çalışmaz (ayrı ~1,6 GB kurulum: `setup_knee_model.py`) |

## 2. Peki bir görüntüyü nasıl analiz ederim — "otomatik" algılar mı?

**Kendiliğinden çalışmaz; siz başlatırsınız.** Görüntüyü açmak AI'ı tetiklemez (bu bilinçli bir tasarımdır —
research etiketli çıktılar, karar desteği değil). Adımlar:

1. DICOM'i açın (klasör/dosya/ZIP sürükle-bırak veya çalışma listesinden seçin).
2. Sağ panelde **Vision AI** sekmesine geçin.
3. **Analiz protokolünü** seçin: `Otomatik` · `Tüm karelerde görüntü ölçümü` · `BT Beyin — kanama adayı` · `BT Toraks — nodül adayı` · `İncelemeyi kapat`.
4. **▶ Analizi başlat** (kaç kare/kesit işleneceği düğmede yazar).
5. Sonuçlar **TASLAK** olarak rapora girer; "KLİNİK KARAR İÇİN KULLANILAMAZ" etiketiyle işaretli olan
   adayları **radyoloji uzmanı** gözden geçirir; onay onun sorumluluğundadır.

İsteğe bağlı: **Tüm yüklenen serileri birlikte AI ile analiz et** düğmesi, birden çok seriyi sırayla işler.
Gölge mod açıkken (`NEXT_PUBLIC_AI_SHADOW_MODE=true`) AI adayları rapora/ekrana **hiç girmez**, yalnız
`shadow_findings` tablosuna yazılır — doğrulama süreci için kullanılır.

## 3. Worker'ın gerçekten çalıştığını nasıl anlarım?

- Terminalde `ATIKVIEWER AI worker: http://127.0.0.1:8787` satırı + `Model yüklendi.`
- `curl http://127.0.0.1:8787/health` → `{"ok": true, ...}`
- Ya da tarayıcıda **📦 Kurulum** sayfası (`/paketler`) → AI durumu kartı (model dosyaları + erişim).
- Ana ekranın alt şeridindeki `HAZIR / ANALİZ: …` ifadesi görüntüleyicinin durumudur, worker'ın değil.

## 4. Web demosunda (GitHub Pages) AI çalışır mı?

**Hayır.** Statik demoda `/api/*` uçları yoktur; AI düğmeleri çalışmaz, `/ayna` demo etiketlidir.
Arayüzü ve iş akışını görmek içindir; gerçek görüntüyle çalışmak için yerel/kurum kurulumu gerekir.
Adres: `https://cehennemgibiyim.github.io/ArenaViewer/` (hem kurulum hem arayüz tanıma).

## 5. GPU şart mı? Kaç GB indirme var?

GPU **şart değil**; CPU'da da çalışır ama yavaştır (diz MR'da ~80 sn/hacim). İndirmeler:

| Bileşen | Boyut |
|---|---|
| CXR modeli (depoda) | 28 MB |
| MONAI BT toraks | ≈ 84 MB |
| Beyin kanama (ICH) | ≈ 147 MB |
| Diz MR (nnU-Net, opsiyonel) | ≈ 1,6 GB (`Kurulum.bat -Knee` veya `setup_knee_model.py`) |

## 6. PostgreSQL kurmadan çalışır mı?

**Görüntüleyici + ölçüm + AI için evet.** DB yoksa yalnız **kalıcı** özellikler çalışmaz:
çalışma listesi, sunucuya kaydetme, kayıtlı raporlar, denetim kaydı, STOW-RS geri yazma.
Denemek için yeterli; kurumsal kullanım için PostgreSQL 16+ önerilir (Docker yolunda otomatik).

## 7. Verilerim dışarı çıkar mı?

Hayır. Worker yalnız `127.0.0.1`'de dinler; görüntü/hasta verisi makinenizden ayrılmaz.
İsteğe bağlı LLM taslak izlenim özelliği açıkken bile yalnız hekimin onayladığı bulgu metinleri
(hasta kimliği **olmadan**) yapılandırılan servise gider; varsayılan kapalıdır.

## 8. AI raporu neden "TASLAK" ve kırmızı uyarıyla geliyor?

ATIKVIEWER bir **tıbbi cihaz değildir** ve tanı koymaz. Tüm çıktılar araştırma taslağıdır;
rapor onayı, içeriğin sorumluluğu radyoloji uzmanındadır. Bu etiket kaldırılamaz.

## 9. Kırmızı "ConnectionResetError / WinError 10054" traceback'i görüyorum. Arıza mı?

Hayır. Keep-alive bağlantısını istemci aniden kapattığında worker yığın izi basardı; **2026-11-26**
güncellemesiyle tek satır loga indi (`istemci bağlantıyı kapattı (istek yok, yoksayıldı)`).
`git pull` ile alın; worker çalışmaya devam eder, `/health` 200 dönmüştür.

## 10. Kurulum adımlarını ve menülerin ne işe yaradığını nereden öğrenirim?

- Kurulum (tüm işletim sistemleri, görsel + videolu): [KURULUM_VE_KULLANIM.md](KURULUM_VE_KULLANIM.md)
- Her düğme/menü: [MENU_KILAVUZU.md](MENU_KILAVUZU.md) (numaralı ekran haritasıyla)
- Windows ayrıntı: [WINDOWS_KURULUM.md](WINDOWS_KURULUM.md)
- Bu SSS'nin uygulama içi karşılığı: **`/yardim`** sayfasıdır (adres Türkçe karaktersizdir).

## 11. Görüntü açılmıyor / DICOM hatası alıyorum.

Dosyanın gerçekten DICOM olduğundan emin olun (`.dcm`, `.ima`; JPEG/TIFF değilse). Şifreli/bozuk
dosyalar desteklenmez. Sık karşılaşılan hatalar ve Windows özel durumlar: [WINDOWS_KURULUM.md §6](WINDOWS_KURULUM.md).

## 12. Raporu nasıl onaylarım / PDF alırım?

Vision AI sonuçları **TASLAK** rapora düşer → sağ panel **Rapor** sekmesi → **📄 Raporu aç** →
içerik/anahtar kesitler düzenlenir → **Onayla** (kilitlenir) → **🖨 Aç / yazdır** veya DICOM SR dışa aktarım.
Onaylanan sürümler `Geçmiş` sekmesinde listelenir.

## 13. Yeni bir AI modülü eklenecek mi? "BT kolon polip", "kalça kırığı"?

Adaylar `/kiyaslama` sayfasında **"Önerilen aday modüller ve kalan işler"** listesinde durur
(BT kolongrafi polip, DX kalça kırığı, CXR RSNA pnömoni 2. skor). Her biri ancak
**açık kaynak model + yerelde çalışma + research etiketi + kurum doğrulaması** çerçevesinden geçince eklenir;
doktor talepleriniz öncelik sırasını belirler. Ayrıntı: [KURULUM_VE_KULLANIM.md §7](KURULUM_VE_KULLANIM.md).

## 14. Tema seçiyordum ama renkler değişmiyordu — düzeldi mi?

Evet (2026-11-26). Seçici her zaman çalışıyordu; ancak arayüzün yüzey/kenar renkleri sabit hex olduğundan
hiçbir şey değişmiyor gibi görünüyordu. Tüm yapısal renkler artık `globals.css` değişkenlerine bağlıdır;
`Koyu (Varsayılan)` eski görünümle birebir, `Klinik Mavi`, `Açık Tema` (kontrast ≈18:1) ve
`Yüksek Kontrast` artık gerçekten uygulanır. Seçim `atik-theme` anahtarında saklanır.
Ayrıntı: [GORSEL_ANLATIM.md §7.1](GORSEL_ANLATIM.md).

## 15. Dili nasıl değiştiririm? Kaç dil destekliyorsunuz?

Üst çubuktaki **🌐 Dil seç** düğmesinden seçebilirsiniz (arama kutusuna yazmak yeterli). İki katman vardır:

1. **Çevirisi hazır 83 dil** — `tr en es fr de it pt nl pl ru uk cs sv ro hu bg ar he hi zh ja ko id th bn ur fa ta te mr gu kn ml pa or vi ms fil ceb da fi el sk sl et lv lt sr hr bs mk sq hy ka az kk ky uz mn sw ha yo ig zu af am ne si my km lo rw so mg ht ca eu gl tuk tat uig bak crh`. Seçtiğiniz dil paketi **anında ve yalnız o dil** indirilir; yedek İngilizce.
2. **ISO 639-3'teki 7.027 canlı dilin tümü** — 2+ harf yazınca listelenir. Çevirisi henüz yapılmamış bir dili de seçebilirsiniz: arayüz **İngilizce yedeğiyle** açılır ve "EN UI" rozetiyle işaretlenir; o dilin çevirisi katkı ile beklenir.

Çeviriden dürüstçe yapılmayan seçenek yok sayılmış değildir; fakat 7.000+ dilin her biri için **doğrulanmış** çeviri ancak katkının kendisiyle gelir — bu yüzden her çevirisi olmayan dil açıkça "İngilizce arayüz" etiketiyle işaretlidir, makine çevirisiyle doldurulmuş paket asla yayımlanmaz. Çevrilen katman arayüzün kromudur (üst çubuk, durum şeridi, ortak düğmeler, Tema/Dil seçicileri). **Belgeler, AI rapor gövdesi ve bazı uzun metinler henüz yalnız Türkçe'dir.**
`ar`/`he` seçiminde ekran okuyucu dili doğru ayarlanır; yerleşim LTR kalır. Yeni dil eklemek tek komut: `npm run i18n:new` + anlamlı çeviri + `npm run test:i18n` (ayrıntı: [CEVIRI_KATKI.md](CEVIRI_KATKI.md)). Ayrıntı: [GORSEL_ANLATIM.md §7.3](GORSEL_ANLATIM.md).

## 16. Görsel anlatım nerede? Nasıl bu kadar az yer kaplıyor?

**Uygulama içinde: `/resimlianlatim`** — ilk açılıştan rapor onayına kadar her adım, gerçek ekran görüntüleriyle;
her adımda "nerede / ne yapılır / ne olur" ve o adımın statik web demosunda mı yoksa yalnız yerel kurulumda mı
yapılabildiği yazar. Bağlantılar: ana ekran araç çubuğu (**🖼 Resimli anlatım** ve bağlamsal **?**
düğmesi → doğrudan ilgili bölüm), `/yardim` sayfası ve `/tercihler` (Ayarlar) alt bölümü. Sayfa tamamen statiktir, GitHub Pages demosunda da açılır; görseller
`public/kilavuz/` altındadır ve `docs/img/` ile **bayt bayt aynıdır** (`tests/guide-story.test.ts` denetler).

Belge hâli: **[GORSEL_ANLATIM.md](GORSEL_ANLATIM.md)** — uçtan uca, ekran ekran. PDF sürümü tag (`v*`) yayımında
Release asset'i olarak üretilir (`.github/workflows/docs-pdf.yml`). Görseller sıkıştırılmış JPEG (q82,
~52–84 KB) ve elle çizilmiş SVG şemalardır; toplam ≈ 666 KB. Lisanslı/dış kaynaklı PDF'ler depoya
alınmaz, yalnızca özgün şemalar kullanılır; PDF dağıtımı isterseniz `pandoc` ile üretip Release'e koyarız.

## 17. Bu belge ile uygulama içi `/yardim` sayfası farkı?

Yok — **içerik aynıdır**. Uygulama sürümü belgeyi sadeleştirir ama soru listesi ve cevaplar bire bir eşlenir;
biri güncellenmeden diğeri güncellenemez (CI denetimi: kılavuz bakımı kuralı).

## 18. Yönetim panelindeki «Sistem sağlığı» neyi denetler, neyi denetlemez?

`/api/admin/health` **12 kuralı** ortam değişkenlerine bakar (kimlik modu, TLS zorunluluğu, anahtar kaynağı,
veritabanı, depo, `METRICS_TOKEN`, SIEM aktarımı, LLM, istem alımı, HBYS, MFA zorunluluğu, sürüm) ve
liveness/readiness ile `/api/metrics` metinlerini ayrıştırıp gösterir. Sır değerleri (anahtar, parola, jeton)
**hiçbir zaman yanıta yazılmaz** — yalnız «tanımlı / tanımsız».

Denetlemedikleri dürüstçe: gerçek PACS/HBYS bağlantısı, model doğruluğu, disk doluluğu, TLS sertifika süresi.
Bunlar için `Yönetim → Entegrasyon` testleri, `docs/KLINIK_DOGRULAMA_PLANI.md` ve kurumun izleme sistemi gerekir.
Statik web demosunda DB/TLS olmadığı için kart **kırmızı** görünür; yanıt bunu «DEMO VERİSİ» notuyla yazar.

## 19. Yedek gerçekten geri yüklenebilir mi — nasıl kanıtlarım?

**Yönetim → Yedekleme & DR** yerel depodaki dosyalardan yeni manifest üretip yeniden okur;
isteğe bağlı prova yalnız bellektedir. Bu, önceki bağımsız yedeğin veya gerçek geri yüklemenin
kanıtı değildir. Boş, eksik, okunamayan veya yalnız şifreli doğrulanan sonuçlar başarısızdır;
eski denetim sonuçları güvenilir sayılmaz. Kurumun izole hedefte gerçek dosya ve veritabanı
kurtarması yapması gerekir. Ayrıntı: [YEDEK_VE_DR.md §3.1](YEDEK_VE_DR.md).

## 20. Gölge mod nedir, raporu etkiler mi?

`NEXT_PUBLIC_AI_SHADOW_MODE=true` ile açılır: AI adayları rapora ve ekrana **girmez**, yalnız
`shadow_findings` tablosuna yazılır. Amaç doğrulanmamış modeli üretimde sessizce ölçmektir. Özet,
Yönetim → AI performans sekmesindeki **Gölge mod özeti** kartıdır (`/api/shadow/summary`: motor/model,
kayıt ve bulgu sayısı, ilk/son kayıt). Gölge kayıtları hiçbir koşulda rapor metnine dönüşmez.

## 21. Resimli anlatımı nerede bulurum? Statik demoda da var mı?

**Dört yerden** açılır: (1) ana ekranın üst araç çubuğunda `🖼 Resimli anlatım` (Yönetim ile
Tercihler arasında), (2) `/yardim` sayfasının en üstündeki kart, (3) `/tercihler` sayfasının
altındaki «Yardım ve resimli anlatım» kutusu, (4) `/giris` ekranındaki bağlantı (oturum açmadan).
Ayrıca araç çubuğundaki **?** düğmesi bağlamsal yardım panelini açar; kılavuzun ilgili bölümüne
panelden gidilir (§23). Yönetim panelinin sağ üstünde `🖼 Kılavuz` vardır. Doğrudan adres: `/resimlianlatim`.
Statik demoda da **açılır** (`…github.io/ArenaViewer/resimlianlatim/`): sayfa tamamen statiktir,
hiçbir API çağırmaz; görseller `public/kilavuz/` altındadır ve service worker çevrimdışı önbelleğe alır.
Kısayollar listesi: [MENU_KILAVUZU.md](MENU_KILAVUZU.md) §14.

## 22. Resimli anlatım / Yardım sayfasında aşağı kaydırma çalışmıyordu — düzeldi mi?

Düzeldi. Kök neden `globals.css` içindeki `html, body { height: 100%; overflow: hidden }` kuralıydı:
görüntüleyicinin tek ekran davranışı için konmuştu ama **tüm doküman sayfalarını** kilitliyordu;
içerik ekrandan uzun olduğunda alt kısım okunamıyordu (sayfa "sabit" görünüyordu).

Yeni kural: kök kaydırma açık (`html { height:auto; overflow-y:auto }`, `body{min-height:100dvh}`),
doküman sayfaları `.doc-page` sınıfı taşır ve kendi `h-screen` kaydırma alanını **kurmaz** (çift
kaydırma çubuğu olmaz). Görüntüleyici `h-dvh` kabuğunda kaldığı için tek ekran davranışı değişmedi.
Kılavuz sayfasına ayrıca **↑ Başa dön** düğmesi eklendi ve bölüm başlıkları yapışkan çubuğun altında
kalmıyor (`scroll-mt`). Bu davranış `tests/scroll-pages.test.ts` ile kilitlendi (kök kural + tüm sayfalar).

## 23. Bağlamsal yardım (?) düğmesi ne yapar?

Ana araç çubuğundaki **?** düğmesi sağda **bağlamsal yardım panelini** açar (pencere değil — arkadaki görüntüleyici kullanılabilir kalır, `Esc` kapatır). Panelde her kayıt dört soruyu yanıtlar: *ne yapar*, *ne zaman kullanılır*, *hangi ekran öğesi* (menü bölgesi + düğme), *hangi belge/kod*. Açık olan ölçüm aracının ipucu eşleşen kaydı **öne alır**; arama Türkçe büyük/küçük harf ve aksan bağımsızdır, alan süzgeci vardır (Dosya · Görünüm · Ölçüm · AI · Rapor · Dışa aktarım · Ayarlar · Sistem). Kayıtlar `src/lib/helpEntries.ts` içindedir (24 kayıt) ve `src/lib/helpCenter.ts` her kaydı resimli anlatımın **var olan** bölümüne (`/resimlianlatim#bolum-<bölüm>`) ya da adımına (`#bolum-<bölüm>-adim-<sıra>`) bağlar; var olmayan bir çapa uydurulmaz. Öne çıkan konular `src/lib/guideStory.ts` → `HELP_TOPICS` aynı kayıtlardan **türetilir** (ikinci liste yok). Eşleşme yoksa panel uydurma kayıt göstermez, `/yardim` ve `MENU_KILAVUZU.md`e yönlendirir. Statik demoda da çalışır (API/DB yok). Testler: `tests/help-center.test.ts` (hedef bölüm/adım/menü bölgesi gerçekliği, kaynak dosyaların varlığı, arama determinizmi, panel erişilebilirlik sözleşmesi) + `tests/guide-story.test.ts` + `tests/guide-coverage.test.ts`. Seçili öğe panelin başında «Şu an seçili» bloğunda yazar ve kaydı listenin başına alınır; 15 ölçüm aracının ve sağ panelin 5 sekmesinin (Vision AI · Rapor · Ölçüm · DICOM · Geçmiş) her birinin kendi kaydı vardır, ikisi birden seçiliyse araç önceliklidir. Karttaki **◎ Ekranda göster** düğmesi kaydın arayüz öğesini (seçili araç için yalnız o düğmeyi) vurgular; öğe o an ekranda değilse (modal içindeki öğeler dahil) ya da bir modal açıksa panel bunu açıkça söyler. `?` paneli görüntüleyicinin yanı sıra **panelli olmayan sayfalarda da** vardır: `/yonetim`, `/tercihler`, `/yardim`, `/resimlianlatim`, `/giris` (kurulum/giriş), `/paylas/<jeton>` (alıcı görünümü ve kod sorma ekranı) ve `/ayna` (ikinci ekran). O sayfalarda seçim sayfa bağlamından gelir; değişken yollu paylaşım tek bir aile köküne indirgenir (`/paylas/<jeton>` → `/paylas`) ve panel istemci taraflıdır — giriş öncesi ekranda kimlik/veri çağrısı yapmaz. **Dürüst sınır:** kayıtlar araç/alan düzeyindedir, her tek düğme için ayrı kayıt yoktur.

## 24. RSNA CDE kod paketi nedir, ne işe yarar?

Dışa aktar menüsündeki **🏷 RSNA CDE paketi yükle…** ortak veri öğeleri (Common Data Elements) dosyasını okur; amaç DICOM SR (TID 1500) belgesindeki bulgu/bölge/miktar kodlarının farklı kurumlarda aynı kavramla kodlanmasıdır. Kod sırası: kurum kod eşlemesi → CDE → `99ATIKVIEWER`; standart DICOM/SNOMED CT kodu ezilmez, çevrilemeyen terim özel şemada kalır. Yüklenen dosya doğrulanır: geçersiz satır **satır numarasıyla reddedilir**, yinelenen anahtarda son satır geçerli olur ve uyarı çıkar, sürüm etiketi bildirimde görünür. Çekirdek paket yalnız doğrulanmış kodları taşır; **RID numarası gömülmez** (çevrimdışı doğrulanamadığı için yanlış atıf yazılmaz) — RID'ler kurum dosyasından gelir. Paket tarayıcıya yazılmaz, oturumluktur. Ayrıntı: [RSNA_CDE.md](RSNA_CDE.md). Test: `npm run test:rsnacde`.

## 25. Raporu başka dile nasıl çeviririm — otomatik çeviri var mı?

Rapor penceresindeki **🌐 Rapor çevirisi** hedef dili seçip gövdeyi önizlemenizi sağlar
(Türkçe · English · Deutsch · Français · Español · العربية). **Otomatik/makine çeviri yoktur:**
radyoloji metninde tek bir yanlış çeviri anlamı ters çevirebildiği için gövde cümleleri yalnız
girilen cümle tablosuyla (`kaynak cümle = karşılık`) değişir; yazılım tablo veya çeviri onayını doğrulamaz.

Tabloda olmayan cümle **kaynak dilde kalır** ve işaretlenir; kapsam %100 değilse ekran
«KISMİ ÇEVİRİ — %75» yazar ve belge **tam çeviri sayılmaz**. Bölüm başlıkları, tarih ve
«ek bilgi yok» gibi şablon satırları seçilen dilde hazır gelir (tıbbi yorum değildir).
Yüklenen tablo doğrulanır: geçersiz satırlar **satır numarasıyla** reddedilir.
Ayrıntı: [MENU_KILAVUZU.md](MENU_KILAVUZU.md) → Bölge 11 · Rapor çevirisi. Test: `npm run test:report-body-i18n`.

## 26. PACS'e giden belgede kaç kodun standart olduğunu nereden görürüm?

Dışa aktar menüsündeki **📊 Kod eşleme kapsamı…** belgeye girecek kodları terim bazında listeler:
kaçı standart (DCM/SCT/LN/UCUM/SRT), kaçı kurumun lisanslı eşleme tablosuyla çevrildi, kaçı
`99ATIKVIEWER` özel kodu olarak kaldı. Kapsam yüzdesi ve eşlenmeyen terimler adıyla yazılır;
**⬇ Eksikler için şablon** indirdiğinizde kod kolonu **boş** gelir — yazılım kod tahmin etmez,
kurum kendi lisanslı sözlüğünden doldurur. Kapsam yalnız “özel kod yerine standart kod yazıldı mı”
sorusunu ölçer; kodun doğru kavramı gösterdiğinin kanıtı değildir ve hekim onayı gerektirir.
Ayrıntı: [MENU_KILAVUZU.md](MENU_KILAVUZU.md) → Bölge 6 · Dışa aktar. Test: `npm run test:code-coverage`.

## 27. FHIR'deki bir çalışmanın serilerini görüntüleyicide nasıl açtırırım?

`GET /api/his/fhir/series?studyUid=<StudyInstanceUID>` ImagingStudy kaynağını FHIR sunucusundan çeker,
serileri (UID, modalite, açıklama, örnek sayısı) ve **WADO-RS kökünü** döndürür. Kök, ImagingStudy'nin
`endpoint` alanından gelir; adres güvenilmiyorsa (göreli, `ftp:`, `user:parola@`, `#fragment` içeren)
**reddedilir** ve yapılandırılmış PACS kökü kullanılır. `series.uid` geçersizse seri «çekilemez» olarak
işaretlenir — **UID uydurulmaz**, `numberOfInstances` yoksa 0 yazılmaz. Uç görüntüyü indirmez, yalnız
nereden çekileceğini söyler; gösterilen görüntünün doğru hasta olduğunu kanıtlamaz.
Ayrıntı: [MENU_KILAVUZU.md](MENU_KILAVUZU.md) → Bölge 11 · FHIR girişi. Test: `npm run test:fhir-series`.

## 28. Kuyruktaki bir dosya neden yeniden denenmiyor; vazgeçilen dosya kaybolur mu?

İki kuyruk da (toplu içe aktarma ve PACS'a gönderim) **aynı** tur döngüsünü kullanır:
her ögenin kaderi üç durumdan biridir — **başarılı**, **yeniden denenecek**, **vazgeçildi**.

- **İçerik hatası** (geçersiz DICOM, PACS'ın nesneyi reddetmesi `0008,1198`, 4xx kimlik/adres hatası)
  yeniden **denenmez**: aynı içerik aynı cevabı verir. Bu ögeler «vazgeçildi» olur.
- **Ağ/zaman aşımı/5xx/429** yeniden denenir; bekleme süresi her denemede ikiye katlanır
  (toplu içe aktarma 20 sn'den 10 dk'ya, PACS gönderimi 30 sn'den 1 saate kadar).
  Deneme sınırı aşılınca öge vazgeçmiş sayılır.
- **Vazgeçilen öge silinmez.** Kuyrukta görünür kalır, deneme sayacı artmaz; sorunu
  giderdikten sonra elle silebilir veya yeniden kuyruğa alabilirsiniz.
- Bir dosyanın hatası turu **durdurmaz**: kalan dosyalar işlenmeye devam eder.
  Duraklatma istenirse yalnız **öge sınırında** uygulanır; yarıda kalan dosya için
  «gönderildi/işlendi» denmez, sonraki tura bırakılır.
- Çok worker'lı kurulumda sonucu **yalnız kilidi tutan** worker yazabilir; kilidi
  kaybeden worker'ın sonucu yazılmaz ve o öge başarı sayılmaz.

Test: `npm run test:queue-runner` (47 doğrulama) + `npm run test:batch-import`,
`npm run test:stow-queue`, `npm run test:batch-round`, `npm run test:batch-lease`.

## 29. Giriş yaptıktan sonra «kaldığım yere dön» bağlantısı beni başka bir siteye götürebilir mi?

Hayır. Giriş sonrası dönüş yolu yalnız **bu uygulamanın kendi adreslerine** izin verir;
başka bir alan adına çıkan yol **sessizce** ana sayfaya çevrilir (hata mesajı çıkmaz,
çünkü kullanıcı için yapılacak doğru şey girişi tamamlamaktır).

- Bu kural tek yerde durur (`src/lib/returnPath.ts`) ve **yerel giriş formu, OIDC/SSO
  başlatma ve dönüşü, SAML başlatma ve dönüşü** aynı kuralı kullanır — birinde düzeltilen
  bir açık diğerinde açık kalmaz.
- Daha önce `//baska-site` reddediliyordu ama `/<ters bölü>baska-site` gibi bir yol kabul
  ediliyordu ve tarayıcı bunu **başka bir siteye** çeviriyordu. Kötü niyetli bir bağlantıya
  tıklayan kullanıcı gerçek giriş ekranında kimliğini doğruladıktan sonra saldırganın
  sitesine düşebilirdi (oltalama). Bu kapatıldı: adresin **çözümlenen kökeni** bu uygulamayla
  aynı olmak zorunda.
- **Dürüst sınır:** bu, tarayıcıdaki diğer sekmelerde açık bağlantılara karşı bir koruma
  değildir; adres çubuğundaki alan adını yine siz doğrulamalısınız. Test: `npm run test:return-path`.

Test: `npm run test:return-path` (53 assert).

## 30. Rapordaki e-imza kaydı nitelikli elektronik imza (NES) sayılır mı?

**Kurumun kendi NES/mobil imza altyapısı bağlanmadıkça hayır.** Uygulama imza
kaydını ve sağlayıcıdan gelen makbuzu **doğrular**, ama doğrulamak imza atmak
değildir.

Ne yapılıyor:

- Rapor onaylandığında SHA-256 içerik mühürü, imza sahibi, kurum, zaman, sürüm ve
  yöntem kanonik biçimde denetim zincirine (`report.esignature`) yazılır; kayıt
  yeniden doğrulanabilir.
- Sağlayıcı makbuzu (JWS) **çevrimdışı** doğrulanır: `alg:none`/HS\* reddedilir,
  makbuzdaki özet raporun SHA-256'sıyla birebir eşleşmek zorundadır,
  `iss`/`aud`/`exp`/`nbf` denetlenir, imzalayan anahtar yaprak sertifikayla aynı
  olmalı, zincir `NES_TRUST_ANCHOR_PEM` köküne bağlanmalı ve sertifika **imza
  anında** geçerli olmalıdır.
- **Sertifika profili de denetlenir:** imzalayan yaprak sertifika `CA:TRUE`
  olamaz, zincirdeki ara halkalar CA olmak zorundadır ve yaprakta genişletilmiş
  anahtar kullanımı (EKU) tanımlıysa belge imzalamayla bağdaşmalıdır. Bunlar
  tutmazsa neden (`imzalayan-sertifika-ca`, `zincir-arasi-ca-değil`,
  `imzalayan-sertifika-amaci-uygun-değil`) denetime yazılır ve nitelikli kayıt
  **açılmaz** (409).
- Saklanan makbuz, «Makbuzları yeniden doğrula» ile bugünkü anahtarla yeniden
  doğrulanır; sonuç `report.esignature_verify` olarak denetim zincirine yazılır,
  orijinal imza satırı **değiştirilmez**.

**Dürüst sınırlar:** iptal (OCSP/CRL) **çevrimiçi sorgulanmaz** — makbuzda iptal
bilgisi yoksa sonuç «kontrol edilemedi» uyarısıyla döner, «geçerli» denmez.
Zaman damgası (TST) saklanır ama **doğrulanmaz**. `keyUsage` bitleri (ör.
`digitalSignature`) tarayıcı/sunucu API'sinde okunamadığı için denetlenmez;
yalnız EKU denetlenir. Güvenilir kök tanımlı değilse zincir yalnız kendi içinde
tutarlılık açısından denetlenir ve kayda `zincir-çapa-yok` uyarısı düşer.

Kısacası: kayıt **delil** üretir ve delili doğrular; **nitelikli imza statüsü**
kurumun akreditasyonlu sağlayıcısıyla sözleşmeye bağlıdır. Arayüzde ve her
kayıtta bu sınır açıkça yazılır.

Test: `npm run test:esign` + `npm run test:esign-receipt` (sertifika zinciri her
koşuda `openssl` ile üretilir, depoda özel anahtar tutulmaz).

## 31. Ölçüm geçmişimde başka kurumun hastasını görebilir miyim?

Hayır — ama bu eskiden mümkündü, bu yüzden ayrıntılı yazıyoruz.

Ölçüm geçmişi (`measurement_history`) yalnız **hasta numarasıyla** bağlıydı ve
satırın kurumu yoktu. Sonuç: B kurumunun bir kullanıcısı, A kurumunun hasta
numarasını (ör. `TR-000123`) bilerek `GET /api/measurements?patientId=…`
çağırdığında **başka kurumun hasta adını, lezyon etiketlerini ve mm/HU/SUV
ölçümlerini** okuyabiliyordu. Yazım tarafı daha ağırdı: tekil anahtar
`(hasta, tarih, etiket)` olduğu için B'nin yazımı A'nın satırını
**eziyordu** — geri dönüşü olmayan veri bozulması.

Artık:

- Her satırda **kurum** (`org`) var; tekil anahtar **kurum + hasta + tarih +
  etiket**.
- Okuma **her zaman** kurum koşuluyla yapılır. Etkin kurum yoksa **hiçbir satır**
  dönmez (fail-closed). Hasta numarası olmadan tüm ölçümleri listeleyen bir yol
  **yoktur**.
- Yazım kullanıcının kurumuna düşer; **etkin kurum seçili değilse yazım 409 ile
  reddedilir** (boş kurum anahtarı tüm kurumların geçiş satırlarını paylaşır).
- Eski kurumsuz satırlar (`org = ''`) geçiş döneminde **okunur ama ezilmez**.
- Veri sahibi başvurusunda anonimleştirme yalnız **kendi kurumunun** ölçüm
  satırlarına dokunur.

**Dürüst sınırlar:** bu tablo için veritabanı düzeyi satır güvenliği (RLS)
bilinçli olarak kurulmaz — satır sahibi hasta numarasıyla belirsizdi; kapsam
**uygulama katmanında** (`measurementRepo`) uygulanır ve gerekçesi
`tenantRlsSql.ts` muafiyet listesinde yazılıdır. Şema geçişi (org sütunu + yeni
tekil dizin) çalışma anında yalnız DDL yetkisi varsa yapılır; uygulama rolü tablo
sahibi değilse geçiş **migration'ın** işidir ve kapsam yine uygulanır (sütun
yoksa sorgu açık hatayla düşer, sessizce kapsamsız okumaya dönmez). Kapsam
**uygulama katmanındadır**: aynı veritabanına doğrudan bağlanabilen bir yönetici
bu kuralı atlar.

Test: `npm run test:privacy-tenant-measure` (54 assert) + `npm run
test:privacy-tenant-measure-integration` (gerçek PostgreSQL + gerçek rota).

## 32. Kurum dikte sözlüğünü yönetim ekranından kurabilir miyim — dosyadan yükleyebilir miyim?

**Evet.** Yönetim → **«Dikte sözlüğü»** sekmesinde kurumun «yanlış → doğru» çiftleri
satır satır eklenir/silinir ve süzülür. Ekran yalnız dikte çıktısını **düzeltir**;
konuşmayı tanımaz.

- **Dışa aktarma:** «CSV indir» sözlüğün tamamını UTF-8 (BOM'lu, CRLF) CSV olarak
  indirir, dosya adı tarih taşır. Yedek/taşıma içindir; Excel'de Türkçe karakterler
  bozulmaz.
- **İçe aktarma:** CSV/TSV (`yanlis,dogru` ya da `from,to`; ayırıcı `,`/`;`/sekme
  ilk satırdan sezilir, tırnak ve `""` kaçışı desteklenir) ve JSON
  (`[{from,to}]` ya da `{entries:[…]}`) kabul edilir. Biçim dosya uzantısından
  değil **içerikten** sezilir.
- **Hata davranışı:** satır sınırı (anahtar 2–40, karşılık ≤60, en çok 200 giriş,
  yinelenen anahtar yok) ihlal edilirse dosya **reddedilir**, sözlük **değişmez**
  ve hatalar **dosyadaki satır numarasıyla** listelenir. Sessiz kırpma yoktur.
- Doğrulama istemcide yeniden yazılmaz: aynı çekirdek kural hem ekranda hem
  `PUT /api/dictate/dictionary` ucunda çalışır. Okuma her oturuma açık, yazma
  **radyolog/yönetici** yetkisindedir; denetime yalnız **giriş sayısı** yazılır.

**Dürüst sınırlar:** sözlük bir konuşma tanıma motoru değildir — tanıma hâlâ
tarayıcı motoruna bağlıdır (sunucu ASR/Türkçe tıbbi akustik model yok). İçe
aktarma **birleştirmez**, sözlüğün tamamını değiştirir; önce dışa aktarıp yedek
alın. Dosya serbest metindir: içine hasta adı/numarası yazılırsa yazılım bunu
**tespit etmez** (yalnız uzunluk ve karakter kümesi denetlenir). Girdiler sürüm
geçmişi tutmaz — eski hâle dönüş yalnız elde tutulan CSV yedeğiyle olur.

Test: `npm run test:dictate-dictionary-file` (40 doğrulama) +
`npm run test:dictate-dictionary` (43 assert, yönetim sekmesi/API bağları dahil).

## 33. Hangi test hangi IEC 62304 gereksinimini kanıtlıyor — bunu nerede görürüm?

**Yönetim → Uyum** sekmesindeki *Yazılım gereksinimleri · izlenebilirlik* kartında ve
indirilen **uyum dosyasının §5**'inde. Kart uydurma tablo göstermez: satırlar
`src/lib/softwareRequirements.ts` içindeki tipli kayıttan gelir ve her satır
**gerçekten** var olan bir test betiğine, var olan bir kaynak dosyaya ve ISO 14971
risk kaydındaki bir kimliğe bağlıdır.

Her satır şunları taşır: gereksinim kimliği (ör. `SR-SEC-01`), IEC 62304 maddesi,
tek cümlelik yazılım gereksinimi, risk kimlikleri (ör. `G5`), azaltıcı kontrolün
adı, kaynak dosya, `npm run …` testleri ve durum (doğrulanmış / kısmi / kurumsal).

Denetim mekaniktir ve dosya üretilirken **çalışır**:

- kimlik biçimi ve tekilliği (`SR-<alan>-<sıra>`),
- **atıfsız** gereksinim yok (test komutu olmayan satır yalnız «kurumsal» olabilir),
- her betik `package.json`'da gerçekten var, her kaynak yol diskte gerçekten var,
- her risk kimliği risk kaydında var, azaltıcı kontrol adı boş değil,
- hiçbir gereksinime bağlanmayan riskler **adıyla** listelenir (ISO 14971 §7.1 boşluğu).

Denetim başarısızsa uyum dosyası bunu «İzlenebilirlik denetimi BAŞARISIZ» şerhiyle
yazar ve o hâliyle kalite dosyasına kanıt olarak konmaması gerektiğini söyler.

**Dürüst sınırlar:** bu bir SRS onayı, mimari dosya (SDS) veya sertifika değildir;
gereksinimler **yazılım davranışı** düzeyinde tutulur. Ürün/kullanıcı gereksinimleri,
mimari ayrıştırma, bağımsız doğrulama ve onay imzası kurumun kalite sürecindedir.
Testin geçmesi «gereksinim karşılandı» kanıtıdır, «klinik olarak yeterli» kanıtı
değildir. Kart yüzde iddiası üretmez.

Test: `npm run test:traceability` (30 doğrulama) + `npm run test:compliance-dossier`.

## 34. Kurum endikasyon kataloğunda yanlış bir değişiklik yaptım — geri dönebilir miyim?

**Evet.** Yönetim → **Şablon endikasyonları** ekranındaki *Sürüm geçmişi* bölümü son 20 değişikliği
listeler. Her satırda zaman, yazan kullanıcı, gerekçe (kaydet / ekle / sil / geri-yükle), o andaki giriş
sayısı ve 8 haneli **içerik özeti** görünür; «İçerik» o sürümdeki listeyi açar, «↩ Geri dön»
`PATCH /api/templates/indications { index }` ile o sürümü geri yükler.

- **Ne zaman sürüm oluşur?** Her yazmadan **önceki** hâl saklanır. Yani “kaydet”e bastığınızda
  katalogun o anki hâli geçmişe girer; geri dönerek ona dönersiniz.
- **Aynı içerik iki kez yazılırsa** geçmiş şişmez (en yeni sürümün içerik özeti aynıysa yeni satır açılmaz).
- **Sınır:** en çok 20 sürüm saklanır; sınır aşılırsa **en eski** düşer ve panel bunu söyler.
- **Hata davranışı:** aralık dışı sürüm 404, «zaten bu içerik» 409, yazılamazsa 503 — hiçbir durumda
  “sessizce yapılmış gibi” davranılmaz. **Geçmiş yazılamazsa katalog da yazılmaz**; aksi hâlde
  “geri dönülebilir” denip dönülemeyen bir değişiklik oluşurdu.
- **Geri dönme yeni bir sürüm açar:** böylece “kim, ne zaman geri döndü” kaybolmaz; denetime
  `template.indications_restore` olarak **sayı + sürüm numarası** yazılır (endikasyon metinleri denetime
  yazılmaz). Geri dönüş, bozuk bir kaydı diriltmez — kayıt yeniden doğrulanır.

**Dürüst sınırlar:** bu bir **sürüm kontrol sistemi değildir**; kim/zaman bilgisi yalnız denetim
kaydındadır. Geçmiş ayrı bir arşiv/immutable kayıt değildir, veritabanı yedeğiyle birlikte gider.
İçerik özeti (8 hex, FNV-1a) yalnız “iki liste aynı mı?” sorusu içindir — **kriptografik kanıt
değildir** (bütünlük kanıtı için denetim zinciri kullanılır). Katalog etiketleri kurumun kendi
metinleridir; RSNA RadReport/ACR şablon paketleri ve standart endikasyon sözlükleri lisans/kurum onayı
gerektirir.

Test: `npm run test:catalog-history` (34 doğrulama) + `npm run test:indication-catalog` (56 assert).

## 35. Katalog değişikliğini ikinci bir kişi onaylamadan yayına alabilir miyim?

**Kurum politikası `zorunlu` iken hayır.** Yönetim → **Şablon endikasyonları** ekranındaki
*Değişiklik onayı (dört göz)* bölümünde:

1. Listeyi düzenlersiniz, en az 10 karakter gerekçe yazıp **«Onaya sun»** dersiniz. Talep açılır,
   **katalog değişmez**.
2. **Başka bir hesap** talebi **onaylar** ya da **reddeder**. **Talep sahibi kendi talebini
   onaylayamaz**; süresi geçen talep (varsayılan 72 saat) otomatik onaylanmaz.
3. Onaylanan talep **«Uygula»** ile yazılır. Önceki hâl sürüm geçmişine düşer, yani geri dönülebilir.

Kurallar:

- Aynı hedef liste için **bekleyen** talep varsa ikincisi açılmaz (**409**) — iki yönetici aynı işi iki
  kez onaylamasın.
- Katalog talep açıldıktan sonra değiştiyse uygulama **reddedilir**: onaylanan liste eski bir taban
  üzerine kuruluydu, körü körüne yazmak başkasının değişikliğini silmek olurdu.
- Kurum politikasını **yönetici** `PATCH /api/templates/indications { policy }` ile değiştirir
  (`serbest` → değişiklikler doğrudan uygulanır). Politika ayarı okunamazsa **zorunlu** kabul edilir.
- Denetime `template.indications_request` / `_decide` / `_apply` / `_approval_policy` olarak
  **talep no, eklenen/çıkarılan satır sayısı ve karar** yazılır; endikasyon metinleri denetime
  kopyalanmaz.

**Dürüst sınırlar:** dört göz kuralı **iki ayrı hesabı** ayırır — kimlik doğrulamanın gücü kurumun
SSO/MFA kurulumuna bağlıdır (iki tarayıcı sekmesi iki kişi değildir, ama yazılım bunu ayırt etmez).
E-posta/bildirim **gönderilmez** (talep panelde bekler), atanmış onaylayıcı ve iş akışı motoru yoktur.
Talep numarası veritabanı dizisi değildir; eşzamanlı iki talep aynı numarayı alabilir (bu yüzden panel
numarayı zaman ve farkla birlikte gösterir).

Test: `npm run test:catalog-approval` (45 doğrulama) + `npm run test:indication-catalog` (66 assert).

## 36. HBYS'den hasta güncellemesi (ADT) gelince açık çalışmayı yenilemiyor mu, uyarı alıyor muyum?

**Uyarı alırsınız; görüntü kendiliğinden yenilenmez.** HBYS köprüsü `A08/A31` hasta güncellemesi
ya da `A40/A41` birleştirme gönderdiğinde ve olay kaydı **gerçekten etkilediyse** (`updated`/`merged`
sayısı > 0) bildirim ziline `adt` türünde bir satır düşer:

1. Zilde (🔔) ayrı **«HBYS kimlik»** sekmesi vardır; satır neyin değiştiğini **kimliksiz** söyler
   (hasta adı, numarası, doğum tarihi yazılmaz — ör. «Hasta bilgileri güncellendi · 3 çalışma»).
   Birleştirme güncellemeden **yüksek** önemdedir (`orta` / `bilgi`).
2. Çalışmayı listeden **yeniden açarsınız**; açık görüntüleyicinin serisi altından içerik
   değiştirilmez (otomatik yeniden yükleme bilinçli olarak yoktur — hekimin gördüğü seri habersiz
   değişmemeli).

Kurallar:

- Kaydı etkilemeyen olay (0 güncelleme) **sessizdir**; HL7 yeniden gönderimi aynı olay anahtarını
  taşıdığı için aynı uyarı **yinelenmez**.
- **Kurum sınırı:** uyarı yalnız hasta kimliği **kanıtlanabildiğinde** yazılır. İşlem kurum kapsamı
  dışında çalışıyorsa kimlik çözülemez ve uyarı **hiç yazılmaz** — başka kurumun kullanıcısına
  hasta hareketi sızdırılmaz.
- Bu satırlar **kapanış döngüsüne girmez**: SLA/eskalasyon sayılmaz, açık/gecikmiş sayacına eklenmez
  (`GET /api/notifications?kind=adt`), zil sayacında görünür ama «kapatılmadı» diye kimseye iş
  çıkarmaz.

**Dürüst sınır:** ağ geçidi (AET/port/TS) ve RIS'ten otomatik sipariş çekme kurumdadır; uyarı
sunucuya yazılan ADT olayına dayanır — köprü kapalıysa uyarı da gelmez, e-posta/SMS gönderilmez.

Test: `npm run test:adt-notify` (33 doğrulama) + `npm run test:hl7-adt`.

## 37. Saklama süresi dolan denetim kayıtlarını uygulama kendisi siliyor mu?

**Hayır — plan üretir, silmez.** Denetim tablosu (`audit_logs`) DB tetikleyicisiyle `UPDATE`/`DELETE`
işlemlerine kapalıdır; partisyon `DROP` ise geri alınamaz. Bu yüzden Yönetim → **Denetim** →
«🧾 Silme planı (DBA betiği)» (`GET /api/audit/archive/purge`, yalnız yönetici) yalnız **karar ve
betik** üretir:

1. **Ay bazlı karar:** her ay `silinebilir`, `kismi-ay`, `kismi-arsiv`, `arsiv-yok`, `arsiv-gecersiz`,
   `ayrilmis` ya da `pencere-ici` olur. Panel her kilit için **nedeni** yazar.
2. **Üç şart birden:** bir ay silinebilir olmak için politika eşiğinin **tamamen** dışında olmalı,
   arşivi **doğrulanmış** (imza + hash zinciri) olmalı ve arşivler canlı tablodaki kadar satır
   içermeli (canlıda satır yoksa `ayrilmis`). Eksik/fazla her durum kilitlidir — "muhtemelen
   tamamdır" diye silme önerilmez.
3. **Okuma hatası sıfır sayılmaz:** sayım alınamazsa (yetki/bağlantı) değer `null` olur ve ay
   kilitlenir; boş sonuç ile okunamayan sonuç karıştırılmaz.
4. **Betik ne yapar:** yalnız `ALTER TABLE ... DETACH PARTITION` + partisyonu `audit_cold`
   şemasına taşır. **`DROP TABLE` üretmez** (ayrı ve bilinçli bir karardır) ve başlığı «Uygulama
   bu betiği ÇALIŞTIRMAZ» der.
5. **İmza:** plan HMAC-SHA256 ile imzalanır (`AUDIT_PURGE_KEY`). Anahtar yoksa plan **imzasız**
   olduğunu açıkça söyler; imzasız betik çalıştırılmamalıdır. Betik/plan oynanırsa imza düşer.
6. **Denetim:** her plan isteği `audit.purge_plan` olarak yazılır — ay sayısı, silinebilir sayısı,
   imzalı mı, arşiv doğrulaması geçti mi. Arşiv içeriği veya hasta verisi denetime kopyalanmaz.

**Dürüst sınır:** plan, tablonun **aylık aralıklı partisyonlu** olmasına dayanır
(`PARTITION BY RANGE (ts)`); partisyon geçişi kurumun migration'ında yapılır, uygulama çalışma
anında DDL üretmez. Betiği çalıştırma, bakım penceresi, `DROP` kararı ve mevzuata uygunluk
kurumun DBA'sındadır; yedeklerin fiziksel imhası ayrı prosedürdür (`docs/VERI_SAHIBI_BASVURUSU.md`).

Test: `npm run test:audit-purge-plan` (47 doğrulama).

## 38. Kurum kod eşlemesini yüklerken lisans beyanı neden zorunlu?

**Çünkü SNOMED CT ve RadLex ücretsiz kopyalanabilir sözlükler değildir.** Ölçüm kodu eşlemesi
kurumun **kendi lisanslı kopyasından** gelir; yazılım sözlük dağıtmaz ama dosyanın lisanssız bir
kopyadan üretilip üretilmediğini de ayırt edemez. Bu yüzden yükleme bir **lisans kapısından** geçer
(`src/lib/codeLicense.ts`):

1. Dosyada **SCT** veya **RID** satırı varsa **beyan şarttır** — beyan olmadan dosya yüklenmez.
   Yalnız `99ATIKVIEWER`/DCM/LN/UCUM satırı taşıyan dosya beyansız yüklenebilir.
2. Beyan **seçilir**, yazılmaz: «SNOMED CT ülke üye lisansı», «RadLex / RSNA kullanım koşulları» ya
   da «her ikisi». Serbest metin kutusu yoktur — kullanıcı lisans uyduramaz.
3. **Beyan dosyayla çelişemez:** «lisans gerekmez» seçilip SCT/RID içeren dosya yüklenmek istenirse
   yükleme reddedilir.
4. Beyan metni **sürümlenir**; metin değişirse eski onay geçersiz olur ve yeniden onay istenir.
   Beyan, tabloyla birlikte saklanır (`codemap:v2`); **beyansız eski kayıt yüklenmez**.
5. Rapor tarafı atıf taşır: TID 1500 çıktısı ve kapsam raporu «© SNOMED International / © RSNA»
   dipnotunu beyanın türüne göre yazar.

**Dürüst sınır:** beyan «lisansım var» demektir; **sözleşmenin kendisi kurumdadır** ve yazılım onu
doğrulamaz. Beyan bir kullanıcı oturumunda verilir ve o tarayıcıda saklanır (istemci tarafı) — merkezi
lisans kaydı, lisans bitiş tarihi takibi ve kurum SSO'suna bağlı değiştirilemez denetim kaydı yoktur.
Eşlenen kodun **klinik olarak doğru kavramı** gösterdiğinin kanıtı da değildir; hekim onayı gerekir.

Test: `npm run test:code-license` (33 doğrulama) + `npm run test:code-mapping`.

## 39. Modelin yeni sürümü eskisinden kötü çıkarsa bunu nasıl fark ederim?

**Sürüm bazlı performans eşiği izleme** ile. Her `/api/ai/evaluate` çağrısı metrikleriyle
birlikte **geçmişe yazılır** (`ai_model_evals`: model, sürüm, n, AUC/duyarlılık/özgüllük/ECE/Brier,
zaman, yapan) ve Yönetim → **AI performans** → «Sürüm bazlı performans eşiği izleme» tablosunda
sürüm sürüm görünür.

1. **Kurum eşiği tanımlar** (`PUT /api/ai/thresholds`): ör. `{"auc": 0.85, "sensitivity": 80}`.
2. Değer eşiğin **iyi tarafındaysa** `gecerli`, kötü tarafındaysa `altinda` olur ve uyarı metni
   hangi metriğin kaç olduğunu yazar. Eşik **tanımlı değilse** durum `esik-yok` olur — yazılım
   «geçti» demez, yalnız değerleri ve sürümler arası farkı raporlar.
3. **Örneklem n<30 ise** eşik altında olsa bile hüküm `belirsiz` kalır; küçük örneklemle alarm
   çalınmaz.
4. **Önceki sürüme göre kötüleşme** anlamlı farkta ayrıca uyarı üretir (AUC −0,03 · duyarlılık
   −5 puan · ECE +0,03 gibi). AUC/duyarlılıkta **yüksek**, ECE/Brier'de **düşük** iyi olduğu için
   işaret yönü metrik başına ayrıdır.
5. Eksik metrik **0 sayılmaz** (`hesaplanamadi`); tek sınıflı örneklemde AUC gibi değerler yoksa
   karşılaştırmaya girmez.

**Dürüst sınır:** eşik bir **uyarıdır**, sürümü otomatik durdurmaz (devre dışı bırakma kurumsal ve
klinik bir karardır). Karşılaştırma **kayıtlı değerlendirmeler** üzerindendir; dış kohort
doğrulaması, çoklu karşılaştırma düzeltmesi ve vaka karışımı düzeltmesi **yoktur**. Örneklem-içi
metrikler yanıltıcı olabilir; alt grup analizi kart notuna yazılmaz.

Test: `npm run test:model-thresholds` (49 doğrulama).

## 40. Telefona kritik bulgu bildirimi (mobil push) geliyor mu, hangi sınırlarla?

**Evet — kurum VAPID anahtarını tanımladıysa gerçek Web Push gelir.** Kritik/yüksek bir aday bulgu, kapanış döngüsü hatırlatması ya da erişim anomalisi, Yönetim → **Entegrasyon** → «Mobil / web push» kartında «Bu cihazı abone et» ile kaydettiğiniz cihazlara bildirim olarak düşer. Gönderim standartla yapılır (RFC 8291 `aes128gcm` şifreleme + RFC 8292 VAPID imza); sağlayıcı SDK'sı yoktur, cihazın tarayıcısının ürettiği abonelik ucu doğrudan kullanılır. Bildirime dokunduğunuzda uygulama açılır ve ilgili çalışma aranır.

**Ne gönderilmez:** yük **kimliksizdir** — önem, çalışma UID'si (hasta kimliği değil), modalite ve kısa cümle. Hasta adı, TCKN veya görüntü **hiçbir zaman** push gövdesinde olmaz; çünkü bildirim kilit ekranında görünebilir. Abonelik ucunuz sunucuda **şifreli** saklanır ve panelde geri gösterilmez (yalnız kısa kimlik ve son teslim zamanı).

**Dürüst sınır (üçü birlikte okunmalı):**
1. **iPhone/iPad'de** web push yalnız Safari'de **Paylaş → «Ana Ekran'a Ekle»** ile kurulan uygulamada çalışır; sekme açıkken bildirim gelmez, kilitli ekranınızda ancak kurulu uygulama uyarır.
2. **İzin vermek teslim garantisi değildir:** iOS/Android pil ve «rahatsız etme» kurallarına göre bildirimi geciktirebilir ya da susturabilir. Push «sunucu kabul etti» demek cihaza ulaştı demek değildir.
3. Sunucuda `VAPID_PUBLIC_KEY`/`VAPID_PRIVATE_KEY` tanımlı değilse push **sessizce atlanır** — e-posta/SMS/webhook kanalları çalışmaya devam eder. Bu durum kartta ve durum ucunda açıkça yazar.

Varsayılan önem eşiği `yüksek`'tir; `kritik` olaylar eşik yanlış ayarlansa bile gönderilir. Bir cihazın aboneliği artık geçersizse (tarayıcı aboneliği silmiş → push servisi `404/410` döner) kayıt **ölü** işaretlenir ve bir daha denenmez; panelde «ölü» sayısı görünür. Geçici hatalar (`429/5xx/ağ`) teslim kuyruğuna düşer ve geri çekilmeyle yeniden denenir.

Ayrıntı: `docs/SSS.md` → 40. Test: `npm run test:web-push` + `npm run test:push-alerts`.

## 41. Dikte ile yazdığım rapor metni makine üretimi mi, onayladığımda bu kayıt altına alınıyor mu?

**Evet — dikte kullandıysanız onay anında bunun kanıtı rapora bağlanır.** Rapor alanlarına mikrofonla metin eklediğinizde uygulama hangi alanların dikte ile dolduğunu, kaç karakter tanındığını ve sözlük/normalizasyonun kaç kez düzeltme yaptığını oturum boyunca sayar. **Onay penceresinde** «dikte metnini okudum / okumadım» sorusu çıkar; cevap vermeden onay düğmesi ilerlemez. «Okumadım» demek onayı engellemez ama bu cevap da kayda geçer.

Onayladığınızda her dikte alanının metni **SHA-256 özetiyle** (metnin kendisi değil, parmak izi) imza bloğuna (`signatureMeta.dictation`) yazılır: motor (`browser-webspeech`, `tr-TR`), alan bazında karakter/düzeltme sayısı ve gözden geçirme cevabı. Böylece rapordaki içerik mührü (`contentHash`) ile «bu metin makine tanımasından geldi, hekim şu tarihte gözden geçirdi» bilgisi **aynı yerde** durur. Denetim kaydına yalnız sayılar (kaç alan, kaç karakter, kaç düzeltme, cevap) yazılır; dikte metni ve özeti denetime **kopyalanmaz**. Taslak kayıtta delil tutulmaz; hiç dikte kullanmadıysanız delil alanı hiç oluşmaz.

**Dürüst sınır (üç nokta):**
1. Delil bir **istemci beyanıdır**: konuşmayı tanıyan motor sunucuda değil **tarayıcınızda** çalışır; sunucu metnin gerçekten mikrofondan geldiğini kanıtlayamaz. Kanıtlanan şey beyan + onay + metin özetidir.
2. «Okudum» işareti hekimin metni fiilen okuduğunun kanıtı değildir; yalnızca sürecin atlanmadığını belgelendirir.
3. Tanıma **kalitesi** (kelime hatası oranı) ölçülmez; sözlük yazı düzeltmesidir, konuşmayı yeniden tanımaz. Sunucu tarafı ASR motoru ve Türkçe tıbbi akustik model bu sürümde yoktur.

Test: `npm run test:dictation-evidence`.

## 42. Görüntü kaydırırken pencereleme neden hızlı, hız iddiası ölçülüyor mu?

**Evet — hızın kendisi testte kilitli.** Pencere/seviye dönüşümü tek geçişli bir tablo (LUT) ile yapılır; tablo seri için bir kez kurulur ve her pikselde yalnız dizi araması olur. Eski yol her pikselde WL/WW formülünü yeniden hesaplıyordu.

**Ölçüm (bu sandbox, tek iş parçacığı, gerçekçi ±1000 HU verisi, 3–30 tur ortalaması):** 512²'de 3,20 → 1,51 ms (**2,1×**), 2048²'de 43,70 → 27,45 ms (**1,6×**), 4096²'de 210,19 → 127,06 ms (**1,7×**). Her boyutta tablo yolunun gri değeri eski yolla en çok **1** fark eder (yuvarlama). Sayılar `npm run bench:window` ile üretilir.

**Neden çürümez:** `tests/perf-budget.test.ts` her koşuda 2 MP'lik veride iki yolu karşılaştırır; LUT yolu eski döngüden **en az 1,25× hızlı** olmalı ve gri farkı **≤1** kalmalıdır. Donanım/tarayıcı değişip kazanç kaybolursa test kırmızıya döner — «hızlı» iddiası sessizce yanlışa dönmez.

**Dürüst sınır:** Yukarıdaki sayılar tek bir sandbox CPU'sunda ölçüldü. Tarayıcı **Web Worker** yolunun gerçek süresi, GPU doku atlası ve sıkıştırılmış gerçek PACS örnekleri bu ortamda ölçülemedi (sandbox'ta WebGL/tarayıcı yok); worker satırı dönüşüm + kopyalama tahminidir (1,4–1,8×) ve kazancı toplam süre değil **ana iş parçacığının boşalmasıdır** — kaydırmada kare düşmesini önleyen şey budur. Kendi kurumunuzda gerçek sayı için: `npm run bench:window`.

Test: `npm run test:perf-budget` + `npm run bench:window`.

## 43. CTP'de doku eğrisi artere göre gecikirse perfüzyon değerleri yanlış mı çıkar?

**Bazı sentetik durumlarda evet; düzeltmenin genellenebilirliği doğrulanmadı.** Kesilmiş SVD dekonvolüsyonu, doku eğrisi arter giriş fonksiyonuna (AIF) göre geciktiğinde bilinen şekilde yanlıdır: CBF olduğundan **düşük**, CBV/MTT **yüksek** çıkar. Sentetik doğrulamada 2 sn gecikme CBF'i 0,300'den 0,131'e düşürüyordu (%57); 4–6 sn gecikmede MTT 1,0 iken 9,6–11,1 sn görünüyordu. Bu, penumbra'yı core gibi gösterebilecek bir hatadır.

**Düzeltme:** çözmeden önce doku↔AIF gecikmesi taban-çıkarılmış normalize çapraz korelasyonla kestirilir (arama penceresi bolus varış zamanı ±2 örnek), doku eğrisi o kadar erken kaydırılıp yeniden çözülür. Sonuç: gecikme 0/2/4/6 sn'de CBF hep 0,300, CBV 0,30, MTT 1,0 — gecikmeden bağımsız. Kestirilen gecikme raporlanır ve Tmax'a geri eklenir.

**Düzeltmenin uygulanmadığı durum:** doku eğrisi AIF'ten ≥1,25× genişse (MTT büyük) kayma ile dağılma birbirine karışır. Ölçüldü: bu rejimde kaydırma MTT'yi bozuyor (4,5→1,5). Bu yüzden düzeltme **uygulanmaz**; değerler rölatif kalır. Sessizce yanlış kaydırma yapılmaz.

**Güvenlik düzeltmesi:** Önceki ρ·k_Hct çarpanı mutlak birim dönüşümü olarak doğrulanmamıştı. Bu nedenle mutlak akım artık **hesaplanmaz** (`null`). Tek doku + AIF içeren `ctpSummary` normal doku referansı olmadan core/penumbra sınıfı üretmez; CSV «belirlenemedi» yazar. Çok bölgeli hesap sıfır/geçersiz referansta sonuç üretmez. Bölgesel/harita sonuçları ayrı, klinik olarak doğrulanmamış heuristiklerdir.

**Dürüst sınır:** Tüm doğrulama sentetik eğrilerledir. Gerçek CTP verisiyle, farklı tarayıcı protokollerinde ve gürültülü ölçümlerde bağımsız doğrulama yapılmadı. Core/penumbra eşikleri (rCBF %30, Tmax 6 sn) göstergedir, doğrulanmış klinik eşik değildir; klinik karar aracı değildir.

Test: `npm run test:ctp-delay` + `npm run test:ctp` + `npm run test:ctp-safety`.

## 44. RSNA RadReport veya ACR şablon paketlerini yükleyebilir miyim?

**Evet — kendi lisanslı kopyanızı, lisans beyanıyla.** Yönetim → **Şablon paketleri** sekmesi JSON paketini içe aktarır. Paket içeriği yazılımla **gelmez**: RSNA RadReport ve ACR şablonları lisanslıdır ve depoya gömülemez; yazılım yalnız doğrulayıcı ve içe aktarma aracıdır.

**Lisans kapısı (fail-closed):** kaynak `rsna-radreport` veya `acr` ise geçerli bir beyan seçilmeden yükleme **yapılmaz** (403). RadLex-RSNA ya da «her ikisi» beyanı gerekir; «lisans gerekmez» ve yalnız SNOMED beyanı lisanslı pakette **kabul edilmez** — beyan paketle çelişemez. Kurum kendi setini (`institution`) beyansız yükleyebilir.

**Doğrulama:** paket `id`, `source`, `version` taşımalı; her satırda ad, modalite, gövde bölgesi ve bulgular/izlenimden en az biri dolu olmalı. En çok 500 satır; fazlası **kırpılmaz, reddedilir**. Aynı ad pakette iki kez geçemez (Türkçe harf duyarsız) ve kurumdaki mevcut bir şablonla çakışamaz. Hata **satır numarasıyla** döner.

**Köken ve denetim:** yüklenen paket kimlik/kaynak/sürüm ve beyanla saklanır; satırlar şablon kütüphanesine **negatif id** ile katılır ve paket geri çekilince birlikte düşer (silme tek yerden). Yeniden yükleme aynı kimliğin üzerine yazar ve önceki yükleme zamanını `replacedFrom` olarak saklar. Denetime yalnız sayılar yazılır (`template.package_import`); **şablon metni denetime girmez** ve listeleme ucu metin döndürmez.

**Dürüst sınır:** yazılım kurumun lisans sözleşmesini **doğrulamaz** — beyan kaydedilir, sorumluluk kurumdadır. RadReport'un kendi şeması birebir dönüştürülmez; paket bu satır şemasına çevrilmiş olarak gelmelidir. Paket içeriğinin klinik doğruluğu doğrulanmaz; şablonlar hekimin üzerinden geçireceği başlangıç metinleridir. Test fixture'ı kurgusaldır; depoda lisanslı içerik yoktur.

Test: `npm run test:template-packages`.

## 45. Üslup uyumu skoru yüksekse taslak güvenilir mi?

**Hayır — ve bunun neden ölçüldüğünü artık biliyoruz.** Taslak üslup skoru (`styleMatch`) yalnız **yüzeysel benzerliği** ölçer: sözcük örtüşmesi, uzunluk, cümle uzunluğu, temkin kalıpları. Tıbbi doğruluk hakkında hiçbir şey söylemez.

**Ölçüm (kurgusal fixture):** doğru metin 94 puan. «saptanmamıştır» → «saptanmıştır» yapıp **anlamı tersine çevirdiğinizde** 82'ye düşüyor (−12; hâlâ «yakın»). Metne **uydurma 42 mm kitle** eklediğinizde ise yalnız 89'a iniyor (−5) — skor uydurmaya büyük ölçüde **duyarsız**.

**En çarpıcı bulgu:** yalnız **biçimi** değiştirmek (cümle sonu noktasını noktalı virgüle çevirmek, anlam aynı) skoru 77'ye indiriyor (−17). Yani skor, anlamın tersine dönmesinden çok **noktalama** değişikliğine duyarlı. Bu bir kusurdur ve gizlenmez.

**Arayüz ne yapıyor:** Taslak üretildiğinde skorun doğrulanması da döner ve duyarsız olduğu bozulmalar **uyarı satırı** olarak gösterilir (amber ton). Yani yüksek skor «onaylayabilirsin» demek değildir. Denetime yalnız sayı ve sonda türleri yazılır, metin yazılmaz.

**Dürüst sınır:** Bu bir **insan değerlendirmesi değildir**. Sondalar kurgusaldır; klinik yeterlilik, üslup tercihi ve tanı uygunluğu ölçülmez. Bağımsız/kör insan değerlendirmesi ve fine-tune kurumsal süreçtir — buradaki mekanik duyarlılık ölçümü onun yerine geçmez. Skor tek başına taslak onayı için **kullanılmamalıdır**.

Test: `npm run test:style-validation` + `npm run test:style-match`.

## 46. IHE SWF uyumlu muyuz? PACS bağlantısı kanıtlanmış mı?

**Kısa yanıt:** Hayır, «uyumluyuz» demiyoruz. Elimizde **kanıtı mekanik denetlenen
bir eşleme matrisi** var; uyum iddiası ise ancak kurumun bağlantı testiyle doğar.

**Ne var:** `src/lib/iheSwf.ts` 13 SWF işlemini (RAD-1, 2, 4, 5, 8, 10, 11, 13,
16, 21, 22, 23, 45) `tam / kısmi / yok` olarak listeler. Her satır bizde **hangi
yoldan** yapıldığını, **hangi kaynak dosyada** olduğunu ve **hangi testle**
doğrulandığını yazar. `swfAudit` bunu tahmin etmez — **diskteki dosyaya ve
`package.json`'daki test betiğine bakar**. Kaynağı ya da testi olmayan `tam` satır
«iddia edilebilir» sayılmaz. Bu denetim yazılırken gerçek bir hata yakaladı:
matristeki `test:pacs-send` betiği depoda yoktu.

**Nerede görürüm:** Yönetim → Entegrasyon → **«IHE SWF — uyum matrisi»**.
Satırların yanında kaynak dosya ve test adı yazar; tutarsız satır amber işaretlenir.
`GET /api/pacs/swf?format=md` aynı matrisi indirilebilir Markdown olarak verir
(denetim kaydı: `pacs.swf_report`).

**Neden «uyum kanıtı değildir»:** IHE uyumluluğu bir bağlantı testi (Connectathon)
veya kurumun kendi test ortamında yapılan doğrulamayla belirlenir. Burada PACS yok;
ölçülmeyen bir şeyi «doğrulandı» diye yazmak, bu projenin hiçbir yerinde
yapmadığımız şeydir. `tam` işareti yalnız «bizde bu yol çalışıyor ve testi var»
demektir.

**Kurumsal PACS doğrulaması nasıl yapılır:** `docs/pacs-dogrulama-runbook.md`
adım adım kontrol listesidir (QIDO-RS, WADO-RS, STOW-RS, C-ECHO/C-FIND/C-MOVE,
TID 1500, SWF kapsamı). Her madde **komut + beklenen çıktı** ister; sonuçlar
kuruma özel yeni bir belgeye yazılır. Başarısız satırlar gizlenmez.

**TID 1500 gönderimi artık varsayılan mı?** Evet — **ancak PACS yapılandırılmışsa**.
Onay ekranındaki kutu sunucudan gelen tek bir evet/hayır ile açılır
(`GET /api/pacs/ready`; URL, kullanıcı adı veya token dönmez). PACS tanımlı
değilse kutu kapalı gelir: yapılandırılmamış bir kurulumda her onayın başarısız
bir gönderim denemesine dönüşmesi istenmez. Kullanıcı kutuyu değiştirirse
tercihi korunur ve gönderim başarısız olsa bile rapor **onaylı** kalır.

Test: `npm run test:ihe-swf` (49 doğrulama).

## 47. Alt gruplarda yanlılık var mı? «Yanlılık yok» sonucu neden yok?

**Kısa yanıt:** Alt gruplar ölçülüyor ve artık **denetleniyor**; ama yazılım size
«yanlılık yok» demez — diyemez. En iyi hâl **«bu örneklemde eşiği aşan fark
görülmedi»**dir (`fark-yok`). Bu, adalet kanıtı değildir.

**Neden bu kadar temkinli:** 20 alt grubun AUC'sini yan yana görmek yanlılık
kanıtı değildir. Yirmi gruptan birinin şans eseri düşük çıkması **beklenir** —
düzeltme yapılmadan «en kötü grup»u seçmek veri madenciliğidir. Bu yüzden
`modelBias.ts` üç şey yapar:

1. **Referans grup** seçer (açıkça verirsiniz; vermezseniz en büyük güvenilir
   grup) ve seçimin nasıl yapıldığını `referenceHow` ile söyler — gizli varsayım yok.
2. Farkı **karşılaştırma sayısına göre sıkılaşan** eşikle karşılaştırır:
   `minDelta × (1 + ln k)`. 10 grup karşılaştırılıyorsa eşik 0.10 → 0.33 olur.
3. Hüküm vermeyen durumları **ayrı adlandırır**: `n < minN`, tek sınıf (yalnız
   pozitif ya da yalnız negatif), `null` metrik, referans yok → `kanit-yok`.
   Bunlar «iyi» sayılmaz; 0 sayılmaz; sessizce geçilmez.

**Kararlar ne anlama gelir:**
- `fark-yok` — eşiğin altında fark. **«Yanlılık yok» değil.**
- `uyari` — fark `minDelta`'yı aşıyor ama düzeltilmiş eşiğin altında; tek
  başına inceleme nedeni değil.
- `incelenmeli` — düzeltilmiş eşiği aşan fark; **insan incelemesi** gerekir.
- `kanit-yok` — hüküm verilmedi (veri yetersiz).

**Nerede görürüm:** Yönetim → AI performans → **«Alt grup yanlılık denetimi»**.
`/api/ai/evaluate` yanıtındaki `subgroups` JSON'unu yapıştırın (ya da «Örnekle
dene»). Aynı denetim API yanıtında `bias` alanı olarak da döner; denetim kaydına
yalnız **sayılar** yazılır (referans etiketi, kaç grup işaretlendi).

**Dürüst sınır:** **hüküm** büyüklük kuralınadır (`minDelta × (1 + ln k)`,
keyfî ama **sabit ve açık**); %95 güven aralığı ve Bonferroni düzeltilmiş p
değeri destekleyici istatistiktir — duyarlılıkta Wilson/Newcombe + Fisher exact
(etiket permütasyonunun sabit marjlı karşılığı), AUC'ta Hanley–McNeil normal
yaklaşımı (AUC=1'de bile sıfır genişlikli aralık üretilmez). Ham skor yokken
bootstrap yapılamaz; `kanit-yok` grupta istatistik de verilmez. Klinik veya
regülasyon kanıtı değil, kurumun doğrulama sürecine **girdi**dir. Etiketler
sizin verdiğiniz gruplardır; etiketin doğruluğu bu modülün dışındadır.

Test: `npm run test:model-bias` (115 doğrulama).

## 48. TID 1500 belgesi gerçekten izleyicide açılır mı? Yapı doğrulaması ne yapar?

**Kısa yanıt:** Yapı **doğrulanıyor**; ama «izleyicide açılır» kanıtı değil. Bu
denetim yazılırken **gerçek bir yapı kusuru** yakalandı ve düzeltildi.

**Bulunan kusur:** TID 1500 üreticisi (`sr1500.ts`) tüm içerik öğelerini **tek
bir item'a düzleştiriyordu**. Bir ölçüm grubunda **5 adet `(0040,A010)` ve 5
adet `(0040,A040)` yinelenen attribute** yazılıyordu; ConceptName de sonda
kalıyordu. DICOM PS3.3 C.17.3.2'ye göre `ContentSequence (0040,A730)` **item'lardan**
oluşur, her item bir içerik öğesidir, **ConceptName `(0040,A043)` ilk attribute'tur**
ve aynı item'da aynı etiket **iki kez olamaz**. Düzleştirilmiş yapı izleyicide
ölçüm grubu olarak açılamaz.

**Neden görünmedi:** `tests/sr1500.test.ts` belgeyi `dicom-parser` ile açıyordu
ama **içerik ağacını ayrıştırmıyordu** — kodların (`125007`, `112039`…) ve
izleme kimliklerinin baytlarda geçip geçmediğine düz metin olarak bakıyordu.
Baytlar yerindeydi; **yapı** bozuktu. «Metinde var» ≠ «ağaçta doğru yerde».

**Ne yapıldı:** `src/lib/srTree.ts` belgeyi yapısal olarak yürür ve üç kuralı
denetler: (1) her içerik öğesi **ayrı item**, (2) her item'ın **ilk attribute'u
ConceptName**, (3) aynı item'da **yinelenen attribute yok**. Boş item'lar da
bildirilir. Kusur bulunursa **ofsetiyle** raporlanır.

**Nerede çalışır:** Dışa aktarma menüsünden TID 1500 indirilirken **önce**
doğrulama koşar. Kusur varsa indirme engellenmez (kullanıcı işini durduramayız)
ama toast **açıkça uyarır**: «Yapı doğrulaması N sorun bildirdi». Sessizce bozuk
belge indirilmez.

**Doğrulayıcının kendisi de denetleniyor:** Test, **kusurlu bir belge** üretip
denetimin onu yakaladığını kanıtlar (`tests/sr-tree.test.ts`). Ayrıca
okuyucunun uzun-VR listesi **yazıcıyla** (`dicomWrite.ts`) tutarlı olmalıdır —
tutarsız olduğunda okuyucu belgeyi yanlış ofsette bırakıp sessizce «0 sorun»
diyordu (bu ikinci kusur da yakalandı ve düzeltildi).

**Dürüst sınır:** Bu bir **tam DICOM doğrulayıcı değildir**. IOP/Module
zorunlulukları, VR uzunluk kuralları, karakter setleri denetlenmez ve belgenin
gerçek bir izleyicide (dcm4che/Weasis) açıldığı **kanıtlanmaz** — bunun için
kurumun izleyicisinde açılması gerekir. Yapı kuralı ihlali **yakalanır**;
«yapı kuralı yok» ise «açılır» garantisi değildir.

Test: `npm run test:sr-tree` (22 doğrulama) + `npm run test:sr1500`.

## 49. PACS'e gönderim başarısız olursa nesne kaybolur mu? Hangi hata yeniden denenir?

**Kısa yanıt:** Artık **kaybolmuyor** — ama bu böyle değildi; iki gerçek boşluk
ölçülerek kapatıldı.

**Boşluk 1 — kuyruk kapsamı.** Yeniden deneme kuyruğu yalnız **SEG/RTSTRUCT**
için vardı. KO (anahtar kesitler), PR (pencere ayarı), rapor SR'ı ve TID 1500
ölçüm SR'ı geçici bir PACS hatasında **kayboluyordu**; kullanıcı nesneyi yeniden
üretmek zorundaydı. Artık bu dört tür de kuyruğa girer ve uçtaki her gönderim
yolu geçici hatada kuyruğa başvurur. **Anonim seri bilinçli olarak kuyruk
dışıdır**: kaynak görüntü kullanıcının elinde, kuyrukta kimliksiz çöp
biriktirmek istemiyoruz.

**Boşluk 2 — yanlış sınıflandırma.** «Yeniden denenmeli mi?» kararı metinde
`reddetti` kelimesini ya da **parantezli** `(4xx)` kodunu arıyordu. Gerçek
metinlerle ölçüldüğünde **7 kalıcı hata «yeniden denenebilir»** sayılıyordu:

| Gerçek metin | Eski karar | Doğru |
|---|---|---|
| `PACS adresi yapılandırılmamış.` | denenir | **denenmez** |
| `DICOM SOP Instance UID okunamadı; gönderim yapılmadı.` | denenir | **denenmez** |
| `Geçersiz adres: …` | denenir | **denenmez** |
| `PACS gönderim sonucu doğrulanamadı (…)` | denenir | **denenmez** |
| `PACS yanıtı: 409` | denenir | **denenmez** |
| `PACS yanıtı: 422` | denenir | **denenmez** |
| `FailedSOPSequence 0008,1198` | denenir | **denenmez** |

Sonuç: düzelmeyecek bir hata 8 kez deneniyor ve kuyrukta birikiyordu. Yeni kural
(`src/lib/stowRetry.ts`) **önce kalıcı** koşullara bakar, sonra yalnız **bilinen
geçici** koşulları (5xx, 429, ağ hatası) yeniden dener. **Bilinmeyen → durur.**
Bu bilinçli bir asimetridir: bilinmeyeni «muhtemelen geçici» saymak sonsuz
döngüye sokar; durdurmak en fazla bir kez fazla denenmemesine yol açar.

**Boşluk 3 — tür tahmini.** Kuyruk göndericisi türü koşulsuz `seg` kabul
ediyordu. Yeni türler eklendiğinde bu, doğru nesneyi yanlış SOP sınıfıyla
doğrulayıp **her zaman** başarısız ederdi. Artık türe göre doğrulayıcı seçilir;
bilinmeyen tür açık hatayla reddedilir.

**Testte eski kusur düzeltildi:** `tests/stow-queue.test.ts` içinde
«yapılandırma eksikliği yeniden denenir» diye bir assertion vardı — kusuru
kilitliyordu. Doğru davranışa çevrildi ve gerekçesi yorumda yazılı.

**Dürüst sınır:** sınıflandırma **metin tabanlıdır**. Kurumsal PACS'in
tanımadığımız yeni bir hata metni `stop` olur (güvenli taraf, kullanıcı yeniden
dener). HTTP durum kodunun sayısal olarak taşınması ayrı bir iştir. Bu testler
gerçek bir PACS'e gönderim yapmaz.

Test: `npm run test:stow-retry` (53 doğrulama) + `npm run test:stow-queue`.

## 50. İki seriyi yan yana karşılaştırırken kesitler doğru eşleşiyor mu?

**Artık evet — ama iki gerçek kusur vardı; ölçülerek bulundu ve düzeltildi.**

**Kusur 1 — ters yönlü serilerde eşleme yığının ucuna kilitleniyordu.**
Kesit konumu, her serinin **kendi** kesit normali üzerindeki işaretli
izdüşümüdür (ImagePositionPatient · normal). İki seri zıt yönlü normal taşıyorsa
— biri kraniyokaudal, diğeri kaudiokraniyal; ya da düzlem 90° çevrilmiş — **aynı
fiziksel konum zıt işaretli** sayı üretir. Eşleme bu sayıları doğrudan
karşılaştırdığı için hep aynı ucu seçiyordu: ölçümde **20 kesitin 19'u yanlış**.
Üstelik «bu iki seri paralel mi?» denetimi zıt normali **paralel** saydığı için
senkron kapanmıyor, sessizce yanlış kesit gösteriliyordu. Artık izdüşümler normal
yönelimine göre işaretleniyor; aynı ölçüm **0/20**.

**Kusur 2 — karşılaştırma panelinden bir tekerlek adımı ana paneli ±1 kesit
oynatıyordu.** Oran 1:1 değilse bu anatomik olarak yanlış: 5 mm ↔ 1 mm
karşılaştırmasında bir ref adımı ana panelde **4 kesitlik** atlama demek.
Ölçüm: 194 durumun **105'inde** ana panel yanlış anatomik kesite gidiyordu.
Yeni davranış hedef fiziksel konumu ana seride arar; **ana seri o konumu
kapsamıyorsa ana kesit kıpırdamaz** (yanlış yere gitmekten iyidir). Aynı ölçüm:
194 durumun **124'ünde daha iyi, 0'ında daha kötü**.

**Bozmadığım şey:** kesitlerin **dosya sırası** ters geldiğinde eşleme zaten
doğruydu (20/20) — «düzeltmeye» kalkışmadım.

**Dürüst sınır:** eşleme **en yakın kesit komşusunu** kullanır, interpolasyon
yapmaz. İki kesit arasına düşen ince ref konumu kapsam dışıysa ana panel
kıpırdamaz. Hizalama **katıdır** (öteleme + ölçek + küçük dönüşme); deformabl
hizalama yok.

Test: `npm run test:v-compare` (16 doğrulama).

## 51. PACS kare yanıtı eksik veya bozuk gelirse ne olur?

Çok parçalı WADO yanıtında sınır işaretine benzeyen piksel baytları artık
kesilmez. Eksik kapanış, bozuk başlık veya boş parça varsa tüm yanıt
reddedilir; instance yanıtında tam bir parça gerekir. Bu, her pikselin
doğruluğunun ya da sunucunun kare sırasının doğrulandığı anlamına gelmez.
Yerel sahte HTTP sunucusuyla sınanır: `npm run test:wado-multipart-integrity`.
Gerçek PACS ve sıkıştırılmış çok kareli codec doğrulaması ayrıca gerekir.

## 52. AI güven kalibrasyonu neyi gösteriyor?

Yönetim panosu onaylı raporlardaki farklı AI kaynaklarının hekim kararlarını
havuzlayarak örneklem-içi bir ısotonik eşleme hesaplar. Bu, **model veya bulgu
özelinde bağımsız doğrulama ya da klinik doğruluk değildir**. Gösterilen geçmiş
adaylar bekleyen bir iş kuyruğu değildir.

Birleştirilmiş PAV bloğunun içindeki skorlar artık aynı onay oranını kullanır.
Eşit oranlı bloklar tek plato sayılır; ayrım yoksa eşleme reddedilir.
64 blok sınırını aşan eşleme sessizce kesilmez: eşleme ve kalibre eşik önerisi
reddedilir. Eşleme yoksa ham skor değiştirilmez. Test:
`npm run test:calibration-integrity` (sentetik veri, gerçek hasta kohortu değil).
