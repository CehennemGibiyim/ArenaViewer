# Görünüm politikası: kayıt ve öncelik

Tema, yazı ölçeği ve kontrast için kurum kilidi etkin görünümde kazanır. Kilit yoksa açıkça seçilmiş hesap değeri, ardından kurum varsayılanı, ardından uygulama varsayılanı kullanılır. `displaySet`, hesapta hangi alanların gerçekten seçildiğini belirtir; eski, bu işareti taşımayan kayıtlarda mevcut alanlar geriye uyumluluk için kişisel kabul edilir.

Tercihler paneli görünüm için yalnız oturumda değiştirilen alanları PATCH eder. Diğer tercihlerin kaydı kurum varsayılanlarını kişisel seçim haline getirmez. Kilitli alana PATCH kişisel değeri veya `displaySet` işaretini değiştirmez; farklı değer girişimi `displayLockedIgnored` ile bildirilir. Yanıttaki `prefs` kişisel kaydı, `display.values` ise uygulanacak etkin görünümü taşır. Kilit kalktığında önceki kişisel seçim tekrar geçerli olur. Daha önce üzerine yazılmış bir kişisel değer bu değişiklikle geri getirilemez.

Politika deposu okunamıyorsa görünüm alanı içeren PATCH 503 ile bütünüyle reddedilir; diğer tercihlerin yazımı devam edebilir. GET kullanılabilirlik bilgisini bildirir. Tarayıcıdaki cihaz kopyası çevrimdışında kullanılabilir ama güncel kurum politikasını doğrulayamaz veya zorlayamaz; bu nedenle cihazdaki kayıt sunucu onayıyla eşdeğer değildir. Eşzamanlı yönetici politikası değişikliği ile kullanıcı yazımı arasında işlemsel kilitleme sağlanmaz.

`test:display-policy` saf öncelik/yazma davranışını ve bazı kaynak sözleşmelerini sınar. `test:display-policy-integration` gerçek PostgreSQL ve rota çağrıları ister; tarayıcı veya gerçek kullanıcı etkileşimi testi değildir. Depo hatası ve çevrimdışı tarayıcı koşulları bu entegrasyon testinde simüle edilmez.
