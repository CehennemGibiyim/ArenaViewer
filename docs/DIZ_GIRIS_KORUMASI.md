# Diz yüklemesi: giriş sınırı hazırlığı

**Durum: yapılacak kurum/dağıtım işi.** Uygulama deposunda etkin bir ingress,
WAF veya ağ politikası kurulmuş değildir. Next diz rotasındaki 15 dakikalık
sayaç yalnız rotanın gövde okumasını kapsar. Yerel Next üretim testinde kısmi
HTTP gövdesi rota çalışmadan önce beklemiştir. Bu nedenle bu sayaç, dışarıdan
yükleme için toplam süre veya bellek sınırı olarak kullanılamaz. Test bir
ters vekili, başka sürümü ya da gerçek dağıtımı doğrulamaz.

## Dağıtım sahibi için tasarım kontrol listesi

1. İstemciden uygulamaya **tüm** yolları çıkarın: CDN/WAF, yük dengeleyici,
   ingress/ters vekil ve Next. Uygulama portuna bu korumaları atlayan doğrudan
   erişimi ağ politikasıyla engelleyin; sağlık ve yönetim erişimi için ayrı,
   yetkili yolları belirleyin. Varsayılan Compose uygulama portunu yayımlar;
   salt bir vekil eklemek tek başına bu portu gizlemez.

   Aynı hostta çalışan bir vekil için isteğe bağlı Compose ayarı:
   `.env` dosyasında `APP_BIND_ADDRESS=127.0.0.1:`, ardından
   `docker compose up -d app` (sondaki `:` gereklidir). Boş varsayılan önceki
   Docker yayın davranışını korur; bu ayar host portunu loopback'e bağlar,
   portu kaldırmaz. Vekil ayrı
   konteyner/host üzerindeyse `127.0.0.1` onun loopback'idir; gerekli ağ yolu
   ayrı tasarlanmalıdır. `docker compose config` ile birleşik yapılandırmayı,
   `docker compose port app 3000` ve harici istemciden bağlantı denemesiyle
   gerçekten uygulanan yayını kontrol edin. Docker sürümü ve host ağ/güvenlik
   duvarı davranışını doğrulayın: Docker Engine 28 öncesinde aynı L2 ağındaki
   makineler localhost'a yayımlanmış portlara erişebilir. Host üzerindeki diğer
   süreçler ve yetkili Docker ağı/konteynerleri de uygulamaya erişebilir;
   IPv6, Docker direct routing, başka port yayınları ve ağ politikaları ayrıca
   değerlendirilmelidir. Bu seçenek tek başına bypass engeli veya TLS, yetki,
   toplam yükleme süresi/boyut koruması değildir.
   CI'daki sentetik Docker ağ denemesi, genel yayınla pozitif kontrol ardından
   loopback yayının hosttan erişimini ve ayrı bridge'den host gateway'e erişim
   reddini sınar. Aynı zamanda aynı Compose ağına bağlı ayrı bir konteynerin
   uygulamaya servis adıyla doğrudan erişebildiğini gösterir
   (`scripts/ci/compose-loopback-probe.sh`). Host portu bağlaması konteynerler
   arası erişim denetimi değildir. Test yalnız CI hostu, Docker sürümü ve bu
   ağ yollarıdır; gerçek kurum topolojisi veya başka yollar için kanıt değildir.
2. Kullanılan her ürün/sürüm için belgelenmiş **gövde başından tamamlanmasına
   toplam süre** ve kodlanmış gövde boyutu sınırlarını belirleyin. Salt
   okuma-arası/boşta kalma zaman aşımı toplam süre değildir: saldırgan aralıklarla
   küçük parça göndererek bağlantıyı açık tutabilir. Ürün toplam süreyi
   desteklemiyorsa destekleyen bir giriş katmanı seçin; boşta kalma ayarını bu
   gereksinim karşılandı diye raporlamayın.
3. Eşzamanlı bağlantı/istek, istemci başına hız ve tampon disk/bellek kotalarını
   ayrıca tasarlayın. Kimlik doğrulaması uygulamada olduğundan giriş katmanı
   yetkisiz gövdeleri de alabilir. HTTP/1.1 chunked ve Content-Length yanında,
   etkinse HTTP/2/HTTP/3 ve her ara katmanın tamponlama davranışını değerlendirin.
   Başlıklara güvenerek tek başına gerçek bayt sayısını doğrulamayın.
4. Limitleri kurumun yetkili kişilerince, desteklenen en büyük sentetik çalışma
   ve en yavaş kabul edilen ağ üzerinden ölçerek seçin. Büyük/yavaş meşru diz
   veya diğer API yüklemeleri reddedilebilir; rota bazlı kapsam, birimler,
   sıkıştırılmış/açılmış boyutlar ve diğer protokoller ayrıca değerlendirilmelidir.
   Herhangi bir varsayılan değer bu belgeyle önerilmez.
5. HTTPS sonlandırma, güvenilir vekil zinciri ve `TRUST_PROXY` ayarını ayrı
   güvenlik incelemesinden geçirin. Zaman ve boyut sınırı kimlik doğrulaması,
   TLS, yetkilendirme veya klinik doğrulamanın yerine geçmez.

## Yetkili, yalıtılmış kabul testi

Yalnız kurumun izin verdiği atılabilir ortamda, sentetik veri ve test hesabıyla
uygulayın; gerçek hasta verisi, üretim yük testi veya üçüncü taraf hedefi
kullanmayın. Test yazılı olarak onaylanmadan canlı ortama uygulanmamalıdır.
Kayıtlara oturum çerezi, erişim anahtarı veya görüntü içeriği yazmayın.

- Normal ve sınır altı en büyük yükleme başarılı mı? Uçtan uca sonucu ve gecikmeyi
  kaydedin. Birçok eşzamanlı meşru yüklemenin kapasiteye etkisini de ölçün.
- Gövdeyi yarıda durdurma ve boşta kalma sınırından **daha sık** ufak parça
  gönderme: her iki durumda toplam süre sınırında giriş katmanı isteği kapatıyor
  veya reddediyor mu? İstemci yanıtı **ve** giriş/Next/worker gözlemleri ile
  bunun nerede gerçekleştiğini doğrulayın; yalnız 401/403 yanıtı süre koruması
  kanıtı değildir. Test aracının kendi zaman aşımını sunucu başarısı saymayın.
- Content-Length ve chunked biçimlerinde sınır üstü baytı gönderin; erken ve
  bitişte doğrulanan retleri, çalışan her HTTP sürümünü ve doğrudan erişim
  bypass'ının kapalı olduğunu ayrı ayrı sınayın. Sınır geçildiğinde worker'a
  erişim ve bağlantı temizliğini izleyin.
- Giriş/uygulama/worker ve geçici tamponlama diskindeki kaynak kullanımını,
  bağlantı sayısını ve temizlenmeyi gözleyin. Hata kodu veya bağlantı kapanması
  ürüne göre değişebilir; ret ve kaynakların geri kazanımı doğrulanmalıdır.
- Kanıt olarak ürün/sürüm, yapılandırma, ağ yolu, tarih, operatör, yük/süre,
  gözlenen yanıt ve ilgili **gizli bilgi içermeyen** kayıtları saklayın.
  Başarısız veya yapılmamış durumları açık bırakın; değişiklikten sonra yineleyin.

Bu kontroller bir taslak kabul planıdır; uygulanmış bir ayar, kurum tatbikatı,
klinik doğrulama veya kesin süreç bellek/süre garantisi değildir.

## Sonuçta model kimliği ve performans sınırı

Diz worker yanıtı çalışan ağırlığın kaynağını, lisansını veya yayınla eşleşmesini
kanıtlamaz. Sonuç ekranı ve yeni oluşturulan rapor özetleri belirli bir checkpoint
veya kaynağın Dice değerlerini bu çıktıya atfetmez. Model kartındaki lisans
hedef kaynağın beyanıdır; haklar ayrıca incelenmelidir. Bu değişiklik daha önce
kaydedilmiş raporları değiştirmez. Gerçek model ve hasta geometrisi doğrulaması
ve klinik değerlendirme hâlâ bekliyor.
