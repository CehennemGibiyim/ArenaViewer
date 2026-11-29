# Kurumsal dizin (LDAP / Active Directory) ile giriş

ATIKVIEWER kullanıcı hesaplarını kendi veritabanında tutar. Kurumda zaten bir
dizin (Microsoft AD, OpenLDAP, FreeIPA…) varsa, hekim/teknisyen parolalarını
ikinci kez yönetmemek için giriş doğrudan dizine devredilebilir.

- **Parola uygulamada saklanmaz.** Dizin kullanıcısının `password_hash` alanı
  `-` olur; her girişte parola dizinde doğrulanır.
- **Yerel giriş çalışmaya devam eder.** Akış önce yerel hesabı dener; yalnız
  başarısız olursa dizine sorar. Yerel yönetici hesabı, dizin çökse bile
  sisteme girebilir (kurtarma yolu).
- **Güvenlik zinciri ortaktır.** Kaba kuvvet kilidi (başarısız deneme sayacı),
  TOTP/MFA zorunluluğu, sunucu taraflı oturum kaydı ve denetim kaydı dizin
  girişlerinde de aynen uygulanır. Denetim kaydına `source: "ldap"` düşer.

## 1. Hızlı kurulum (Active Directory)

`.env` içine:

```dotenv
AUTH_MODE=hesap
LDAP_URL=ldaps://dc1.hastane.local:636
LDAP_BASE_DN=dc=hastane,dc=local
LDAP_BIND_DN=cn=svc-atikviewer,ou=servis,dc=hastane,dc=local
LDAP_BIND_PASSWORD=<servis hesabı parolası>
LDAP_ADMIN_GROUP=CN=RAD-Yonetici,OU=Gruplar,DC=hastane,DC=local
LDAP_AUTO_PROVISION=1
```

Servis hesabına yalnız **okuma** yetkisi verin (kullanıcı araması için). Parola
doğrulaması kullanıcının kendi kimliğiyle yapılır; servis hesabının parolası
yalnız aramada kullanılır.

### İlk kurulum

Veritabanında hiç etkin kullanıcı yoksa `/giris` **kurulum formunu** gösterir ve
bu ekran dizin girişini kullanmaz: ilk yönetici yerel olarak oluşturulur. Bu
bilinçli bir karardır — dizin boş dönerse sistemi ilk açan kişi kimlik
doğrulaması olmadan yönetici olmasın. Kurulumdan sonra LDAP ayarlarını açın.

## 2. İki çalışma biçimi

| Biçim | Ayar | Ne zaman |
|---|---|---|
| **Arama** | `LDAP_BIND_DN` + `LDAP_BASE_DN` | AD; kullanıcı adı ile DN bilinmiyor |
| **Şablon** | `LDAP_USER_DN_TEMPLATE` | OpenLDAP; DN kuralı sabit (`uid={username},ou=people,…`) |

Arama modunda sıra: servis hesabıyla bind → `LDAP_USER_FILTER` ile tek kayıt
bul → **kullanıcının kendi DN'i ve parolasıyla** yeniden bind. Aynı kullanıcı
adına **birden çok** kayıt dönerse giriş reddedilir (belirsiz kimlik = hesap
karışması riski).

## 3. Hesap eşleme

1. `users.ldap_dn` **birebir** eşleşen hesap kullanılır.
2. Yoksa, aynı kullanıcı adına sahip ve **henüz bir dizin kimliğine bağlı
   olmayan** hesap devralınır (mevcut roller/kayıtlar korunur).
   Başka bir DN'e bağlıysa **reddedilir** — bir dizin kimliği iki hesaba
   bağlanamaz.
3. Hiçbiri yoksa: `LDAP_AUTO_PROVISION=1` ise yeni hesap açılır, `0` ise
   "tanımlı hesap yok" hatası verilir.
4. `LDAP_ADMIN_GROUP` üyeliği rolü `yonetici` yapar; **düşürme yapılmaz**
   (yerel olarak verilmiş yöneticilik dizin grubundan çıkışla sessizce
   kaybolmaz; elle değiştirilir).
5. **Pasif hesap her durumda reddedilir** (dizin parolası doğru olsa bile).

Kullanıcı adı normalizasyonu tek noktadadır (`src/lib/server/usernames.ts`):
yerel ayardan bağımsız küçük harfe çevirme (Türkçe `I/İ` dahil), `[a-z0-9._-]`,
en çok 40 karakter. Aynı ada sahip yerel hesap varsa dizin hesabı
`.ldap`, `.ldap2`… ekiyle açılır — yerel hesabın üzerine yazılmaz.

## 4. Şema

`users.ldap_dn` sütunu ilk dizin girişinde otomatik eklenir:

```sql
ALTER TABLE users ADD COLUMN IF NOT EXISTS ldap_dn text NOT NULL DEFAULT '';
CREATE INDEX IF NOT EXISTS users_ldap_dn_idx ON users (ldap_dn);
```

İdempotenttir; elle çalıştırmak da güvenlidir. Sütun eklenemezse dizin girişi
**kapalı** kalır (fail-closed), yerel giriş çalışır.

## 5. Yönetim ekranı

**Yönetim → Kullanıcılar** tablosunda "Kimlik" sütunu her hesabın `yerel` mi
`🏥 dizin` mi olduğunu gösterir. Dizin hesabında "Parola sıfırla" yerine
**"Dizini çöz"** düğmesi vardır: bağlantıyı kaldırır (kayıtlar silinmez), hesap
yeniden yerel parolayla girer.

**Yönetim → Sistem sağlığı** panelinde "Kurumsal dizin" satırı modu ve TLS
durumunu gösterir. `ldap://` üretimde **kritik** olarak işaretlenir: parola
ağda açık gider.

## 6. Sorun giderme

| Belirti | Neden / çözüm |
|---|---|
| "Kurumsal dizin erişilemiyor" (HTTP 503) | `LDAP_URL`/güvenlik duvarı/servis hesabı parolası. Kullanıcı parolası suçlu değildir. |
| "Kullanıcı adı veya parola hatalı" ama parola doğru | `LDAP_USER_FILTER` kullanıcıyı bulmuyor; `(&(objectClass=user)(sAMAccountName={username}))` deneyin. |
| Giriş "tanımlı hesap yok" | `LDAP_AUTO_PROVISION=0`; hesabı Yönetim ekranından açın veya 1 yapın. |
| TLS sertifika hatası | Kurum içi CA sertifikasını `NODE_EXTRA_CA_CERTS` ile verin. Sertifika doğrulaması **kapatılmaz**. |
| Türkçe karakterli kullanıcı adı eşleşmiyor | Dizin tarafında `sAMAccountName` (ASCII) kullanın; filtre değeri RFC 4515 ile kaçırılır. |

## 7. Testler

```bash
npx tsx tests/ldap.test.ts        # protokol çekirdeği: BER, kaçış, filtre ayrıştırma
npx tsx tests/ldap-login.test.ts  # gerçek soket + sahte dizin: bind/arama/parola akışı
```

`ldap-login` testi bir sahte LDAP sunucusu açar ve şunları kanıtlar: boş parola
**ağa hiç çıkmaz** (anonim bind riski), TCP parçalanmış yanıtlar birleştirilir,
yanlış parola/dizinde olmayan kullanıcı aynı "kimlik" sınıfına düşer (kullanıcı
numaralandırması yok), sunucu hatası ayrı raporlanır, şablon modu servis hesabı
olmadan çalışır, DN enjeksiyonu kaçırılır.
