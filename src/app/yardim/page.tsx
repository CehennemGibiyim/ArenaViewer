import type { Metadata } from "next";
import Link from "next/link";
import HelpDock from "@/components/HelpDock";

export const metadata: Metadata = { title: "ATIKVIEWER — Yardım / S.S.S." };

const QA: [string, string][] = [
  ["Yapay zekâ analizi için AI worker’ı ayrıca başlatmam gerekiyor mu?",
    "Evet. Görüntüleyici (Next.js) modelleri kendi içinde çalıştırmaz. Gerçek çıkarım ayrı yerel süreçte yapılır: python ai-worker/server.py → 127.0.0.1:8787 (yalnız bu makine). Windows: windows\\Baslat.bat ikisini birden açar. Docker: docker compose --profile ai up -d. Worker kapalıysa BT analizi kural tabanlıya düşer (ekranda “worker: kapalı” uyarısı çıkar); CXR, beyin (ICH) ve diz MR derin modelleri çalışmaz."],
  ["Peki bir görüntüyü nasıl analiz ederim — otomatik algılar mı?",
    "Hayır, kendiliğinden devreye girmez; siz başlatırsınız. 1) DICOM’i açın (klasör/dosya/ZIP sürükle-bırak). 2) Sağ panel → Vision AI sekmesi. 3) Analiz protokolünü seçin (Otomatik / Tüm karelerde görüntü ölçümü / BT Beyin / BT Toraks / İncelemeyi kapat). 4) “Analizi başlat”. 5) Sonuçlar TASLAK olarak rapora girer ve “KLİNİK KARAR İÇİN KULLANILAMAZ” bandını taşır; son söz radyoloji uzmanındadır. İsterseniz “Tüm yüklenen serileri birlikte AI ile analiz et” ile birden çok seriyi sırayla işleyebilirsiniz."],
  ["Gölge mod nedir?",
    "NEXT_PUBLIC_AI_SHADOW_MODE=true ile açılır: AI adayları rapora/ekrana girmez; yalnız shadow_findings tablosuna yazılır. Doğrulanmamış modeli üretimde sessizce ölçmek içindir."],
  ["Worker'ın gerçekten çalıştığını nasıl anlarım?",
    "Terminal satırı: “ATIKVIEWER AI worker: http://127.0.0.1:8787” + “Model yüklendi.” · curl http://127.0.0.1:8787/health → {\"ok\": true} · Tarayıcıda /paketler sayfası → AI durumu kartı. Ana şeritteki “HAZIR / ANALİZ” görüntüleyicinin kendi durumudur, worker’ın değil."],
  ["Web demosunda (GitHub Pages) AI çalışır mı?",
    "Hayır. Statik demoda /api/* yoktur; AI düğmeleri çalışmaz, /ayna demo etiketlidir. Arayüzü tanımak içindir; gerçek görüntüyle çalışmak için yerel/kurum kurulumu gerekir."],
  ["GPU şart mı? Kaç GB indirme var?",
    "GPU şart değil (CPU’da çalışır, yavaştır; diz MR’da ~80 sn/hacim). CXR 28 MB (depoda) · MONAI BT toraks ≈84 MB · ICH ≈147 MB · diz MR (opsiyonel) ≈1,6 GB (windows\\Kurulum.bat -Knee)."],
  ["PostgreSQL kurmadan çalışır mı?",
    "Görüntüleyici + ölçüm + AI için evet. DB yoksa yalnız kalıcı özellikler çalışmaz: çalışma listesi, sunucuya kaydetme, kayıtlı raporlar, denetim kaydı, STOW-RS. Kurumsal kullanımda PostgreSQL 16+ önerilir (Docker’da otomatik)."],
  ["Verilerim dışarı çıkar mı?",
    "Hayır; worker yalnız 127.0.0.1’de dinler. İsteğe bağlı LLM taslak izlenim özelliği açıkken bile yalnız hekimin onayladığı bulgu metinleri (hasta kimliği OLMADAN) servise gider."],
  ["AI raporu neden TASLAK ve kırmızı uyarıyla geliyor?",
    "ATIKVIEWER tıbbi cihaz değildir ve tanı koymaz. Tüm çıktılar araştırma taslağıdır; rapor onayının sorumluluğu radyoloji uzmanındadır. Bu etiket kaldırılamaz."],
  ["Kırmızı “ConnectionResetError / WinError 10054” traceback’i",
    "Arıza değildir. Keep-alive bağlantısını istemci aniden kapatınca worker yığın izi basardı; 2026-11-26 güncellemesiyle tek satır loga indi (“istemci bağlantıyı kapattı (istek yok, yoksayıldı)”). git pull ile alın."],
  ["Kurulum adımlarını ve menülerin ne işe yaradığını nereden öğrenirim?",
    "docs/KURULUM_VE_KULLANIM.md (tüm işletim sistemleri, görsel+videolu) ve docs/MENU_KILAVUZU.md (numaralı ekran haritasıyla her düğme). Windows ayrıntı: docs/WINDOWS_KURULUM.md."],
  ["Tema seçiyordum ama renkler değişmiyordu — düzeldi mi?",
    "Düzeldi (2026-11-26). Yapısal renkler artık globals.css değişkenlerine bağlı; Koyu (eski görünüm), Klinik Mavi, Açık Tema ve Yüksek Kontrast artık gerçekten çalışır. Seçim atik-theme anahtarında saklanır. Ayrıntı: docs/GORSEL_ANLATIM.md §7.1"],
  ["Dili nasıl değiştiririm? Kaç dil destekliyorsunuz?",
    "Üst çubuktaki 🌐 Dil seç düğmesinden seçin; çevirisi hazır 83 dili arayıp bulun (tr en es fr de it pt nl pl ru uk cs sv ro hu bg ar he hi zh ja ko id th bn ur fa ta te mr gu kn ml pa or vi ms fil ceb da fi el sk sl et lv lt sr hr bs mk sq hy ka az kk ky uz mn sw ha yo ig zu af am ne si my km lo rw so mg ht ca eu gl tuk tat uig bak crh). Ayrıca ISO 639-3 canlı dillerinin tümü (7.027) 2+ harf aramasıyla listelenir — çevirisi olmayan dil arayüz İngilizce yedeğiyle açılır ve “EN UI” rozetiyle işaretlenir. Paket yalnız seçildiğinde indirilir; belgeler ve AI rapor gövdesi Türkçe kalır. Yeni dil PR + npm run test:i18n (tek komut: npm run i18n:new) ile eklenir."],
  ["Görsel anlatım nerede?",
    "Uygulama içinde: /resimlianlatim — adım adım, gerçek ekran görüntüleriyle; her adımda “nerede / ne yapılır / ne olur” ve o adımın web demosunda mı yoksa yalnız yerel kurulumda mı yapılabildiği yazar. Aynı içeriğin belge hâli docs/GORSEL_ANLATIM.md (sıkıştırılmış JPEG + SVG şemalar, ≈653 KB; sürüm etiketinde PDF). Yardım sayfasından ve Ayarlar → /tercihler ekranından bağlantı vardır."],
  ["Yönetim panelindeki «Sistem sağlığı» neyi denetler, neyi denetlemez?",
    "12 kuralı ortam yapılandırmasına bakar (kimlik modu, TLS, anahtar kaynağı, veritabanı, depo, METRICS_TOKEN, SIEM, LLM, istem alımı, HBYS, MFA zorunluluğu, sürüm) ve /api/metrics metinlerini tabloya çevirir. Sır değerleri hiçbir zaman gösterilmez — yalnız «tanımlı / tanımsız». Denetlemedikleri: gerçek PACS/HBYS bağlantısı (Entegrasyon sekmesinde test edilir), model doğruluğu, disk doluluğu, sertifika süresi. Statik web demosunda DB/TLS olmadığı için kart kırmızı görünür ve bunu «DEMO VERİSİ» notuyla yazar."],
  ["Yedek gerçekten geri yüklenebilir mi?",
    "Yönetim → Yedekleme & DR sekmesindeki tatbikat bunu kanıtlamak için var: manifestteki her dosyanın özetini yeniden hesaplar, depoyla karşılaştırır (eksik/fazla) ve isteğe bağlı geri yükleme provası yapar. Prova bellek içidir — gerçek depoya yazmaz, dosya silmez. Anahtar yoksa açık içerik doğrulanamaz ve sonuç «çözülemedi» olur; sessiz başarı yoktur. Yedek 30 günden eskiyse hazırlık kritik sayılır. Ayrıntı: docs/YEDEK_VE_DR.md §3.1"],
  ["Görüntü açılmıyor / DICOM hatası alıyorum.",
    "Sırayla: 1) Dosyanın gerçekten DICOM olduğunu doğrulayın (ilk 128 bayt boş + “DICM” imzası); desteksiz bir sıkıştırma varsa ekranda kodek adı yazılır (JPEG-XL görüntü olarak çözülmez). 2) Klasörü ZIP yerine doğrudan sürüklemeyi deneyin; çok büyük çalışmalarda önce bir seriyi açın. 3) Sunucu/PACS yolundan açıyorsanız Yönetim → Entegrasyon → “Bağlantıyı test et”. 4) Hâlâ açılmıyorsa tarayıcı konsolundaki uç ve HTTP kodunu not edip /kiyaslama sayfasındaki ilgili satıra bakın. Hasta verisi içeren dosyayı hiçbir yere yüklemeyin."],
  ["Raporu nasıl onaylarım, PDF alırım?",
    "Rapor panelinde her bulguyu «Onayla» veya «Düzenlendi» olarak işaretleyin (gerekçe zorunlu); sunucu da bu kapıyı denetler. Ardından «Onayla» → rapor `ONAYLI` rozetini alır ve imza (ad, ünvan, sicil) yazılır. PDF: rapor ekranındaki yazdır/PDF düğmesi tarayıcının yazdırma penceresini açar — altbilgide sürüm ve «tıbbi cihaz değildir» durumu yer alır. Onaylı rapor değiştirilemez; düzeltme için addendum eklenir (sürüm geçmişi korunur)."],
  ["Bu belge ile uygulama içi `/yardim` sayfası farkı?",
    "Yok — içerik aynıdır: aynı sorular ve aynı cevaplar. Uygulama sürümü yalnız düzeni sadeleştirir; bir yüzey güncellenmeden diğeri güncellenemez (`tests/help-faq.test.ts` her soruyu iki yönde eşleştirir)."],
  ["Resimli anlatımı nerede bulurum? Statik demoda da var mı?",
    "Dört yerden açılır: 1) ana ekranın üst araç çubuğunda 🖼 Resimli anlatım (Yönetim ile Tercihler arasında), 2) bu Yardım sayfasının en üstündeki kart, 3) Tercihler sayfasının altındaki «Yardım ve resimli anlatım» kutusu, 4) giriş ekranındaki bağlantı. Ayrıca araç çubuğundaki ? düğmesi bağlamsal yardım panelini açar (kılavuzun ilgili bölümüne oradan gidilir). Doğrudan adres: /resimlianlatim — statik GitHub Pages demosunda da açılır (sayfa hiçbir API çağırmaz, görseller /kilavuz/ altındadır)."],
  ["Resimli anlatım / Yardım sayfasında aşağı kaydırma çalışmıyordu — düzeldi mi?",
    "Düzeldi. Kök neden globals.css içindeki html, body { height: 100%; overflow: hidden } kuralıydı: görüntüleyicinin tek ekran davranışı için konmuştu ama tüm doküman sayfalarını kilitliyordu; içerik ekrandan uzun olduğunda alt kısım okunamıyordu. Artık kök kaydırma açık (html { height:auto; overflow-y:auto }, body { min-height:100dvh }), doküman sayfaları .doc-page sınıfı taşıyor ve kendi h-screen kaydırma alanını kurmuyor. Görüntüleyici h-dvh kabuğunda kaldığı için tek ekran davranışı değişmedi. Kılavuza ↑ Başa dön düğmesi eklendi; davranış tests/scroll-pages.test.ts ile kilitli."],
  ["Bağlamsal yardım (?) düğmesi ne yapar?",
    "Ana araç çubuğundaki **?** düğmesi sağda **bağlamsal yardım panelini** açar (pencere değil — arkadaki görüntüleyici kullanılabilir kalır, `Esc` kapatır). Panelde her kayıt dört soruyu yanıtlar: *ne yapar*, *ne zaman kullanılır*, *hangi ekran öğesi* (menü bölgesi + düğme), *hangi belge/kod*. Açık olan ölçüm aracının ipucu eşleşen kaydı **öne alır**; arama Türkçe büyük/küçük harf ve aksan bağımsızdır, alan süzgeci vardır (Dosya · Görünüm · Ölçüm · AI · Rapor · Dışa aktarım · Ayarlar · Sistem). Kayıtlar `src/lib/helpEntries.ts` içindedir (24 kayıt) ve `src/lib/helpCenter.ts` her kaydı resimli anlatımın **var olan** bölümüne (`/resimlianlatim#bolum-<bölüm>`) ya da adımına (`#bolum-<bölüm>-adim-<sıra>`) bağlar; var olmayan bir çapa uydurulmaz. Öne çıkan konular `src/lib/guideStory.ts` → `HELP_TOPICS` aynı kayıtlardan **türetilir** (ikinci liste yok). Eşleşme yoksa panel uydurma kayıt göstermez, `/yardim` ve `MENU_KILAVUZU.md`e yönlendirir. Statik demoda da çalışır (API/DB yok). Testler: `tests/help-center.test.ts` (hedef bölüm/adım/menü bölgesi gerçekliği, kaynak dosyaların varlığı, arama determinizmi, panel erişilebilirlik sözleşmesi) + `tests/guide-story.test.ts` + `tests/guide-coverage.test.ts`. Seçili öğe panelin başında «Şu an seçili» bloğunda yazar ve kaydı listenin başına alınır; 15 ölçüm aracının ve sağ panelin 5 sekmesinin (Vision AI · Rapor · Ölçüm · DICOM · Geçmiş) her birinin kendi kaydı vardır, ikisi birden seçiliyse araç önceliklidir. Karttaki **◎ Ekranda göster** düğmesi kaydın arayüz öğesini (seçili araç için yalnız o düğmeyi) vurgular; öğe o an ekranda değilse (modal içindeki öğeler dahil) ya da bir modal açıksa panel bunu açıkça söyler. `?` paneli görüntüleyicinin yanı sıra `/yonetim`, `/tercihler`, `/yardim` ve `/resimlianlatim` sayfalarında da vardır; o sayfalarda seçim sayfa bağlamından gelir. **Dürüst sınır:** kayıtlar araç/alan düzeyindedir, her tek düğme için ayrı kayıt yoktur."],
  ["Raporu başka dile nasıl çeviririm — otomatik çeviri var mı?",
    "Rapor penceresindeki **🌐 Rapor çevirisi** hedef dili seçip gövdeyi önizlemenizi sağlar (Türkçe · English · Deutsch · Français · Español · العربية). **Otomatik/makine çeviri yoktur:** radyoloji metninde tek bir yanlış çeviri anlamı ters çevirebildiği için gövde cümleleri yalnız kurumun **hekim onaylı cümle tablosuyla** (`kaynak cümle = karşılık`) değişir. Tabloda olmayan cümle **kaynak dilde kalır** ve işaretlenir; kapsam %100 değilse ekran «KISMİ ÇEVİRİ — %75» yazar ve belge tam çeviri sayılmaz. Bölüm başlıkları, tarih ve «ek bilgi yok» gibi şablon satırları seçilen dilde hazır gelir (tıbbi yorum değildir). Yüklenen tablo doğrulanır: geçersiz satırlar satır numarasıyla reddedilir. Ayrıntı: `docs/MENU_KILAVUZU.md` → Bölge 11 · Rapor çevirisi. Test: `npm run test:report-body-i18n`."],
  ["PACS'e giden belgede kaç kodun standart olduğunu nereden görürüm?",
    "Dışa aktar menüsündeki **📊 Kod eşleme kapsamı…** belgeye girecek kodları terim bazında listeler: kaçı standart (DCM/SCT/LN/UCUM/SRT), kaçı kurumun lisanslı eşleme tablosuyla çevrildi, kaçı `99ATIKVIEWER` özel kodu olarak kaldı. Kapsam yüzdesi ve eşlenmeyen terimler adıyla yazılır; **⬇ Eksikler için şablon** indirdiğinizde kod kolonu **boş** gelir — yazılım kod tahmin etmez, kurum kendi lisanslı sözlüğünden doldurur. Kapsam yalnız “özel kod yerine standart kod yazıldı mı” sorusunu ölçer; kodun doğru kavramı gösterdiğinin kanıtı değildir ve hekim onayı gerektirir. Ayrıntı: `docs/MENU_KILAVUZU.md` → Bölge 6 · Dışa aktar. Test: `npm run test:code-coverage`."],
  ["FHIR'deki bir çalışmanın serilerini görüntüleyicide nasıl açtırırım?",
    "`GET /api/his/fhir/series?studyUid=<StudyInstanceUID>` ImagingStudy kaynağını FHIR sunucusundan çeker, serileri (UID, modalite, açıklama, örnek sayısı) ve **WADO-RS kökünü** döndürür. Kök, ImagingStudy'nin `endpoint` alanından gelir; adres güvenilmiyorsa (göreli, `ftp:`, `user:parola@`, `#fragment` içeren) **reddedilir** ve yapılandırılmış PACS kökü kullanılır. `series.uid` geçersizse seri «çekilemez» olarak işaretlenir — **UID uydurulmaz**, `numberOfInstances` yoksa 0 yazılmaz. Uç görüntüyü indirmez, yalnız nereden çekileceğini söyler; gösterilen görüntünün doğru hasta olduğunu kanıtlamaz. Ayrıntı: `docs/MENU_KILAVUZU.md` → Bölge 11 · FHIR girişi. Test: `npm run test:fhir-series`."],
  ["Giriş yaptıktan sonra «kaldığım yere dön» bağlantısı beni başka bir siteye götürebilir mi?",
    "Hayır. Giriş sonrası dönüş yolu yalnız **bu uygulamanın kendi adreslerine** izin verir; başka alan adına çıkan bir yol **sessizce** ana sayfaya çevrilir (kullanıcıya hata gösterilmez — doğru davranış girişi tamamlamaktır). Kural tek yerde durur (`src/lib/returnPath.ts`) ve yerel giriş formu, OIDC/SSO başlatma ve dönüşü, SAML başlatma ve dönüşü **aynı** kuralı kullanır; birinde düzeltilen bir açık diğerinde açık kalmaz. Daha önce `//baska-site` reddediliyordu ama `/<ters bölü>baska-site` gibi bir yol kabul ediliyordu ve tarayıcı bunu **başka bir siteye** çeviriyordu: kötü niyetli bağlantıya tıklayan kullanıcı gerçek giriş ekranında kimliğini doğruladıktan sonra saldırganın sitesine düşebilirdi (oltalama). Bu kapatıldı — adresin **çözümlenen kökeni** bu uygulamayla aynı olmak zorunda. **Dürüst sınır:** bu, tarayıcıdaki diğer sekmelerdeki bağlantılara karşı koruma değildir; adres çubuğundaki alan adını yine siz doğrulamalısınız. Test: `npm run test:return-path`."],
  ["Kuyruktaki bir dosya neden yeniden denenmiyor; vazgeçilen dosya kaybolur mu?",
    "İki kuyruk da (toplu içe aktarma ve PACS'a gönderim) **aynı** tur döngüsünü kullanır: her ögenin kaderi üç durumdan biridir — **başarılı**, **yeniden denenecek**, **vazgeçildi**. **İçerik hatası** (geçersiz DICOM, PACS'ın nesneyi reddetmesi `0008,1198`, 4xx kimlik/adres hatası) yeniden **denenmez**; **ağ/zaman aşımı/5xx/429** yeniden denenir ve bekleme her denemede ikiye katlanır (toplu içe aktarma 20 sn→10 dk, PACS gönderimi 30 sn→1 saat). **Vazgeçilen öge silinmez**: kuyrukta görünür kalır, deneme sayacı artmaz; sorunu giderdikten sonra elle silebilirsiniz. Bir dosyanın hatası turu **durdurmaz**; duraklatma yalnız öge sınırında uygulanır ve yarıda kalan dosya için «işlendi» denmez. Test: `npm run test:queue-runner`."],
  ["RSNA CDE kod paketi nedir, ne işe yarar?",
    "Dışa aktar menüsündeki **🏷 RSNA CDE paketi yükle…** ortak veri öğeleri (Common Data Elements) dosyasını okur; amaç DICOM SR (TID 1500) belgesindeki bulgu/bölge/miktar kodlarının farklı kurumlarda aynı kavramla kodlanmasıdır. Kod sırası: kurum kod eşlemesi → CDE → `99ATIKVIEWER`; standart DICOM/SNOMED CT kodu ezilmez, çevrilemeyen terim özel şemada kalır. Yüklenen dosya doğrulanır: geçersiz satır **satır numarasıyla reddedilir**, yinelenen anahtarda son satır geçerli olur ve uyarı çıkar, sürüm etiketi bildirimde görünür. Çekirdek paket yalnız doğrulanmış kodları taşır; **RID numarası gömülmez** (çevrimdışı doğrulanamadığı için yanlış atıf yazılmaz) — RID'ler kurum dosyasından gelir. Paket tarayıcıya yazılmaz, oturumluktur. Ayrıntı: `docs/RSNA_CDE.md`. Test: `npm run test:rsnacde`."],
  ["Ölçüm geçmişimde başka kurumun hastasını görebilir miyim?",
    "Hayır — ama eskiden mümkündü, bu yüzden ayrıntılı yazıyoruz. Ölçüm geçmişi (`measurement_history`) yalnız **hasta numarasıyla** bağlıydı ve satırın kurumu yoktu: B kurumunun kullanıcısı A'nın hasta numarasını bilerek **başka kurumun hasta adını, lezyon etiketlerini ve mm/HU/SUV ölçümlerini** okuyabiliyor, yazımda o satırı **eziyordu**. Artık her satırda **kurum** (`org`) var ve tekil anahtar **kurum + hasta + tarih + etiket**. Okuma her zaman kurum koşuluyla yapılır; etkin kurum yoksa **hiçbir satır** dönmez (fail-closed) ve hasta numarası olmadan tüm ölçümleri listeleyen bir yol yoktur. Yazım kullanıcının kurumuna düşer, **etkin kurum seçili değilse 409 ile reddedilir**; eski kurumsuz satırlar geçiş döneminde okunur ama ezilmez; veri sahibi başvurusunda anonimleştirme yalnız kendi kurumunun ölçüm satırlarına dokunur. **Dürüst sınır:** bu tablo için veritabanı düzeyi RLS bilinçli kurulmaz (satır sahibi hasta numarasıyla belirsizdi); kapsam **uygulama katmanında** uygulanır — aynı veritabanına doğrudan bağlanan bir yönetici bu kuralı atlar. Şema geçişi yalnız DDL yetkisi varsa çalışma anında yapılır, yoksa migration'ın işidir ve kapsam yine uygulanır. Test: `npm run test:privacy-tenant-measure`."],
  ["Kurum dikte sözlüğünü yönetim ekranından kurabilir miyim — dosyadan yükleyebilir miyim?",
    "**Evet.** Yönetim → **«Dikte sözlüğü»** sekmesinde kurumun «yanlış → doğru» çiftleri satır satır eklenir/silinir, süzülür ve dosyadan aktarılır. Bu ekran yalnız dikte çıktısını **düzeltir**; konuşmayı tanımaz. **Dışa aktarma:** «CSV indir» sözlüğün tamamını UTF-8 (BOM'lu, CRLF) CSV olarak indirir — Excel'de Türkçe karakterler bozulmaz, dosya adı tarih taşır. **İçe aktarma:** CSV/TSV (`yanlis,dogru` ya da `from,to`; ayırıcı `,`/`;`/sekme ilk satırdan sezilir, tırnak ve `\"\"` kaçışı desteklenir) ve JSON (`[{from,to}]` ya da `{entries:[…]}`); biçim uzantıdan değil **içerikten** sezilir. **Hata davranışı:** sınır ihlalinde (anahtar 2–40, karşılık ≤60, en çok 200 giriş, yinelenen anahtar yok) dosya **reddedilir**, sözlük **değişmez** ve hatalar **dosyadaki satır numarasıyla** listelenir; sessiz kırpma yoktur. Doğrulama istemcide yeniden yazılmaz — aynı çekirdek kural ekranda ve `PUT /api/dictate/dictionary` ucunda çalışır; okuma her oturuma açık, yazma **radyolog/yönetici** yetkisinde ve denetime yalnız **giriş sayısı** yazılır. **Dürüst sınır:** sözlük konuşma tanıma motoru değildir (tanıma hâlâ tarayıcı motorunda; sunucu ASR/Türkçe tıbbi akustik model yok), içe aktarma **birleştirmez** (sözlüğün tamamını değiştirir — önce CSV indirip yedekleyin), dosya serbest metindir (içine hasta adı/numarası yazılırsa yazılım bunu **tespit etmez**) ve girdiler sürüm geçmişi tutmaz. Ayrıntı: `docs/SSS.md` → 32. Test: `npm run test:dictate-dictionary-file` + `npm run test:dictate-dictionary`."],
  ["Rapordaki e-imza kaydı nitelikli elektronik imza (NES) sayılır mı?",
    "**Kurumun kendi NES/mobil imza altyapısı bağlanmadıkça hayır:** doğrulamak imza atmak değildir. Rapor onayında SHA-256 içerik mühürü, imza sahibi, kurum, zaman, sürüm ve yöntem kanonik biçimde denetim zincirine (`report.esignature`) yazılır. Sağlayıcı makbuzu (JWS) **çevrimdışı** doğrulanır: `alg:none`/HS* reddedilir, makbuzdaki özet raporun SHA-256'sıyla birebir eşleşmelidir, `iss`/`aud`/`exp`/`nbf` denetlenir, imzalayan anahtar yaprak sertifikayla aynı olmalı, zincir güvenilir köke (`NES_TRUST_ANCHOR_PEM`) bağlanmalı ve sertifika **imza anında** geçerli olmalıdır. **Sertifika profili** de denetlenir: imzalayan yaprak `CA:TRUE` olamaz, ara halkalar CA olmak zorundadır, EKU tanımlıysa belge imzalamayla bağdaşmalıdır; tutmazsa neden denetime yazılır ve nitelikli kayıt **açılmaz** (409). Saklanan makbuz «Makbuzları yeniden doğrula» ile bugünkü anahtarla yeniden doğrulanır ve sonuç `report.esignature_verify` olarak denetime yazılır; orijinal imza satırı değişmez. **Dürüst sınır:** iptal (OCSP/CRL) çevrimiçi sorgulanmaz — bilgi yoksa «kontrol edilemedi» uyarısı yazılır, «geçerli» denmez; zaman damgası (TST) saklanır ama **doğrulanmaz**; `keyUsage` bitleri denetlenmez (yalnız EKU); güvenilir kök tanımlı değilse kayda `zincir-çapa-yok` uyarısı düşer. Nitelikli imza statüsü kurumun akreditasyonlu sağlayıcısıyla sözleşmeye bağlıdır. Test: `npm run test:esign` + `npm run test:esign-receipt`."],
  ["Yeni bir AI modülü eklenecek mi? \"BT kolon polip\", \"kalça kırığı\"?",
    "Adaylar /kiyaslama sayfasındaki “Önerilen aday modüller — henüz kod yok” listesinde (BT kolongrafi polip, DX kalça kırığı, CXR RSNA pnömoni 2. skor). Açık kaynak model + yerelde çalışma + research etiketi + kurum doğrulaması çerçevesinden geçmeden eklenmez."],
];

export default function YardimPage() {
  return (
    <div className="doc-page min-h-dvh w-full bg-[var(--t02)] text-[var(--sl200)]">
      <main className="mx-auto max-w-3xl px-5 py-10">
        <div className="flex items-center gap-2">
          <Link href="/" data-help-id="yardim" className="text-xs text-[var(--ac-cyan400)] hover:underline">← Görüntüleyiciye dön</Link>
          <span className="ml-auto"><HelpDock /></span>
        </div>
        <h1 className="mt-3 text-2xl font-black text-[var(--sl100)]">Yardım / S.S.S.</h1>
        <p className="mt-2 rounded-lg border border-amber-400/40 bg-amber-400/5 p-3 text-xs leading-relaxed text-[var(--ac-amber200)]">
          ATIKVIEWER araştırma amaçlıdır; klinik karar için kullanılamaz. Yapay zekâ çıktılarının tamamı taslaktır, son söz radyoloji uzmanınındır.
          Bu sayfa <code className="rounded bg-black/40 px-1">docs/SSS.md</code> ile bire bir eşlenik tutulur; biri güncellenmeden diğeri güncellenemez.
        </p>
        <section className="mt-6 rounded-xl border border-cyan-400/40 bg-cyan-400/5 p-4">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h2 className="text-sm font-black text-[var(--ac-cyan200)]">Resimli anlatım — adım adım, ekran görüntüleriyle</h2>
            <Link href="/resimlianlatim" className="rounded-md border border-cyan-400/50 bg-cyan-500/10 px-2.5 py-1 text-[11px] font-bold text-[var(--ac-cyan200)] hover:bg-cyan-500/20">
              Resimli anlatımı aç →
            </Link>
          </div>
          <p className="mt-1 text-[12px] leading-relaxed text-[var(--sl300)]">
            İlk açılış, çalışma açma, Vision AI, rapor onayı, tema/dil ve sorun giderme: her adımda nerede olduğu, ne yapılacağı ve
            sonucun ne olacağı yazar. Adımların hangilerinin statik web demosunda çalıştığı ayrıca işaretlidir.
          </p>
          <div className="mt-2 grid gap-2 sm:grid-cols-2">
            {[["ekran-menu-haritasi.jpg", "Numaralandırılmış menü haritası"], ["sema-ai-akisi.svg", "Vision AI analiz karar ağacı"]].map(([f, alt]) => (
              <Link key={f} href="/resimlianlatim" className="group block overflow-hidden rounded-lg border border-[var(--t32)]">
                {/* eslint-disable-next-line @next/next/no-img-element -- statik kılavuz görseli; Pages dışa aktarımında next/image optimizasyonu kapalı */}
                <img src={`${process.env.NEXT_PUBLIC_BASE_PATH ?? ""}/kilavuz/${f}`} alt={alt} loading="lazy" className="w-full opacity-90 transition-opacity group-hover:opacity-100" />
              </Link>
            ))}
          </div>
        </section>

        <div className="mt-6 space-y-4">
          {QA.map(([q, a]) => (
            <section key={q} className="rounded-xl border border-[var(--t30)] bg-[var(--t05)] p-4">
              <h2 className="text-sm font-bold text-[var(--ac-cyan300)]">{q}</h2>
              <p className="mt-1.5 text-[13px] leading-relaxed text-[var(--sl300)]">{a}</p>
            </section>
          ))}
        </div>
        <p className="mt-6 text-[11px] text-[var(--sl500)]">
          Ayrıntılar için depodaki belgeler: <code className="rounded bg-black/40 px-1">docs/KURULUM_VE_KULLANIM.md</code> · <code className="rounded bg-black/40 px-1">docs/MENU_KILAVUZU.md</code> · <code className="rounded bg-black/40 px-1">docs/GORSEL_ANLATIM.md</code> ·{" "}
          <Link href="/resimlianlatim" className="text-[var(--ac-cyan400)] hover:underline">/resimlianlatim</Link>
        </p>
      </main>
    </div>
  );
}
