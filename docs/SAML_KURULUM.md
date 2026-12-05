# Kurumsal IdP ile SAML kaydı — uygulamalı rehber

Bu belge **kurumun gerçek kimlik sağlayıcısını** (ADFS, Microsoft Entra ID, Keycloak)
ATIKVIEWER'a bağlamak için izlenecek yolu anlatır. Protokol ayrıntıları ve doğrulama
zinciri `docs/SAML.md`'de; burada **kayıt adımları, talep eşlemesi, sertifika
rotasyonu ve doğrulama kontrol listesi** var.

> Kapsam sınırı (baştan bilinmeli): akış **SP-initiated**'dır, yanıt **HTTP-POST**
> ile döner, **şifreli assertion** ve **SLO** desteklenmez, AuthnRequest
> **imzalanmaz**. IdP bu maddelerden birini zorunlu tutuyorsa kurulum bu haliyle
> çalışmaz — `docs/SAML.md` «Bilinen sınırlar» bölümüne bakın.

## 1. Kayıt öncesi kararlar

| Karar | Bu uygulamanın beklediği | Nasıl doğrulanır |
|---|---|---|
| Akış | SP-initiated, dönüş **HTTP-POST** | `/api/auth/saml/start` → IdP → `POST /api/auth/saml/callback` |
| İmza | Yanıt veya assertion **imzalı olmalı** (`WantAssertionsSigned="true"`) | imzasız yanıt `saml_error=dogrulama` ile reddedilir |
| İmza algoritması | RSA-SHA256/384/512 | SHA-1 **varsayılan reddedilir** (`SAML_ALLOW_SHA1=1` ile açılabilir; önerilmez) |
| Şifreleme | **Kapalı** olmalı (`EncryptedAssertion` okunmaz) | IdP'de «Encrypt assertions» kapatılır |
| NameID | `emailAddress` (varsayılan) | `SAML_NAME_ID_FORMAT` ile değiştirilebilir |
| Saat | NTP ile senkron; tolerans 120 sn (`SAML_CLOCK_SKEW_SEC`, en çok 600) | yanıt «koşul/süre» hatası veriyorsa saat kayması |
| Kullanıcı adı | NameID/e-postanın **yerel kısmı** (`ayse.kaya@hastane.local` → `ayse.kaya`) | ilk girişte `users.username` |

## 2. Uygulama tarafında hazırlık

### 2.1 Adresler

Ters vekil (nginx/IIS/HAProxy) arkasında **mutlaka** `SAML_ACS_URL` verin; aksi
hâlde ACS istek kökeninden üretilir ve iç ağ adresi (`http://10.x`) IdP'ye yazılır.

| Ne | Değer |
|---|---|
| ACS (dönüş) | `https://atikviewer.kurum.local/api/auth/saml/callback` |
| SP metadata | `https://atikviewer.kurum.local/api/auth/saml/metadata` |
| Giriş ekranı | `https://atikviewer.kurum.local/giris` |
| Entity ID (SP) | `SAML_ENTITY_ID` — varsayılan `atikviewer-sp`; kurumsal alışkanlık için `https://atikviewer.kurum.local/saml` de olabilir |

> Entity ID **serbest metin** değil, IdP ile uygulamanın aynı dizeyi kullandığı
> kimliktir. Sonradan değiştirmek tüm kullanıcı eşlemelerini bozar (`Audience`
> kontrolü düşer) — bir kez seçin.

### 2.2 Ortam değişkenleri (asgari + önerilen)

```bash
# Zorunlu üçlü — biri eksikse SAML kapalı sayılır (giriş ekranında uyarı çıkar)
SAML_IDP_SSO_URL=https://adfs.hastane.local/adfs/ls/
SAML_IDP_ENTITY_ID=http://adfs.hastane.local/adfs/services/trust
SAML_IDP_CERT=MIIC...            # IdP imza sertifikası: PEM ya da yalın base64 DER

# SP kimliği ve dönüş adresi
SAML_ENTITY_ID=https://atikviewer.kurum.local/saml
SAML_ACS_URL=https://atikviewer.kurum.local/api/auth/saml/callback
SAML_LABEL=Hastane kimliğiyle giriş (SAML)

# Talep adları — IdP'de kullandığınız adlarla BİREBİR aynı olmalı
SAML_ATTR_NAME=displayName
SAML_ATTR_MAIL=mail
SAML_ATTR_GROUPS=memberOf

# Yetkilendirme
SAML_ADMIN_GROUP=ATIK-Yonetici          # tam CN ya da grup DN'i
SAML_DEFAULT_ROLE=radyolog              # radyolog | teknisyen | yonetici
SAML_AUTO_PROVISION=1                   # 0 → yalnız önceden bağlanmış hesaplar
SAML_LINK_BY_EMAIL=0                    # 1 → aynı kullanıcı adlı hesabı devral (varsayılan kapalı)
SSO_MEMBERSHIP_PREFIX=atik              # çoklu üyelik: atik:<kurum>:<rol>

# Sertleştirme
# 1 (varsayılan) = IdP'nin MFA'sına güvenilir; 0 = TOTP gerektiren hesap SAML ile GİREMEZ
SAML_SKIP_TOTP=1
SAML_ALLOW_SHA1=0
SAML_CLOCK_SKEW_SEC=120
```

Sertifika üç biçimde kabul edilir: **PEM** (`-----BEGIN CERTIFICATE-----`),
metadata'dan kopyalanan **yalın base64 DER**, ya da **açık anahtar PEM**.
Ayrıştırılamayan sertifika özelliği **kapatır** (yarı çalışır durum bırakılmaz).

### 2.3 SP metadata'sını IdP'ye verin

```bash
curl -s https://atikviewer.kurum.local/api/auth/saml/metadata | tee sp-metadata.xml
```

Metadata artık **istenen talepleri** de yayınlar (`AttributeConsumingService`):
`SAML_ATTR_NAME` (zorunlu), `SAML_ATTR_MAIL`, `SAML_ATTR_GROUPS`. Entra ID ve
Keycloak bu bölümü okuyup talep eşlemesini hazırlar; ADFS'te talep kurallarını
yine elle yazarsınız (aşağıda).

## 3. IdP bazında kayıt

### 3.1 ADFS (Windows Server 2016+)

```powershell
# 1) Metadata'dan bağlı taraf güveni (SP metadata'sı erişilebilir olmalı)
Add-AdfsRelyingPartyTrust -Name "ATIKVIEWER" `
  -MetadataUrl "https://atikviewer.kurum.local/api/auth/saml/metadata" `
  -IssuanceTransformRulesFile "C:\atik\rules.txt" `
  -SignatureAlgorithm http://www.w3.org/2001/04/xmldsig-more#rsa-sha256 `
  -SamlResponseSignature MessageAndAssertion

# 2) Şifreleme KAPALI, yalnız POST binding
Set-AdfsRelyingPartyTrust -TargetName "ATIKVIEWER" `
  -EncryptClaims $false -SamlEndpointType POST -Enabled $true

Update-AdfsRelyingPartyTrust -TargetName "ATIKVIEWER"
```

`rules.txt` (talep kuralları — adlar `SAML_ATTR_*` ile aynı olmalı):

```
@RuleName = "displayName"
c:[Type == "http://schemas.microsoft.com/ws/2008/06/identity/claims/windowsaccountname"]
 => issue(Type = "displayName", Value = c.Value, Issuer = c.Issuer, OriginalIssuer = c.OriginalIssuer);

@RuleName = "mail"
c:[Type == "http://schemas.xmlsoap.org/ws/2005/05/identity/claims/emailaddress"]
 => issue(Type = "mail", Value = c.Value, Issuer = c.Issuer, OriginalIssuer = c.OriginalIssuer);

@RuleName = "memberOf"
c:[Type == "http://schemas.microsoft.com/ws/2008/06/identity/claims/groupsid", Value =~ "^S-1-5-21-"]
 => issue(Type = "memberOf", Value = c.Value, Issuer = c.Issuer, OriginalIssuer = c.OriginalIssuer);
```

- NameID: **e-posta** verin (`Set-AdfsRelyingPartyTrust -NameIDPolicy` ya da
  kurumsal kural), yoksa kullanıcı adı SID'den türetilir ve okunaksız olur.
- Grup talebini **grup DN'i/CN'i** olarak vermek istiyorsanız AD'den CN çözen bir
  kural yazın; `SAML_ADMIN_GROUP` bu değerle **birebir** eşleşmeli.
- Sertifika: `Get-AdfsCertificate -CertificateType Token-Signing` →
  `Export-Certificate` ile `.cer` alın, base64 gövdesini `SAML_IDP_CERT`'e yazın.

### 3.2 Microsoft Entra ID (Azure AD)

1. **Enterprise applications → New application → Create your own application**
   (integrating any other application you don't find in the gallery) → ad: `ATIKVIEWER`.
2. **Single sign-on → SAML**:
   - *Identifier (Entity ID)*: `SAML_ENTITY_ID` (`https://atikviewer.kurum.local/saml`)
   - *Reply URL (ACS)*: `SAML_ACS_URL`
   - *Sign on URL*: boş bırakılabilir (SP-initiated akış kullanılıyor)
3. **Attributes & Claims**:
   - `displayName` → `user.displayname`
   - `mail` → `user.mail`
   - `memberOf` → *Groups assigned to the application* (yalnız kullanıcının üyesi
     olduğu gruplar; **grup ID** olarak gelir — `SAML_ADMIN_GROUP`'a grup nesne
     ID'sini yazın ya da talep biçimini *sAMAccountName/CN* yapın)
4. **SAML Certificates**:
   - *Signing Option*: **Sign SAML assertion**
   - *Signing Algorithm*: **SHA-256**
   - *Token encryption*: **Off** (şifreli assertion desteklenmez)
   - *SAML Signing Certificate* → **Certificate (Base64)** indir → gövdesini
     `SAML_IDP_CERT`'e yazın (PEM'e çevirmek gerekmez).
5. **Properties → User assignment required**: kapalıysa kiracıdaki herkes
   girebilir; `SAML_AUTO_PROVISION=0` ile yalnız bağlanmış hesapları kabul edin.
6. `SAML_IDP_ENTITY_ID` = **Identifier** alanına yazdığınız değer değil, uygulamanın
   *Issuer* olarak gördüğü kimliktir: Entra ID yanıtlarında
   `https://sts.windows.net/<tenant-id>/` (SAML 2.0) gelir — **bu değeri** kullanın.

### 3.3 Keycloak

1. **Clients → Create client → SAML**:
   - *Client ID*: `SAML_ENTITY_ID`
   - *Valid redirect URIs*: `SAML_ACS_URL`
   - *Name ID format*: `email`, *Force POST binding*: açık
   - *Sign documents*: kapalı, *Sign assertions*: **açık**
   - *Encrypt assertions*: kapalı
2. **Client scopes → mappers** (`displayName`, `email`, `memberOf`):
   - `displayName` → *User Property*, property: `firstName lastName` (veya
     `username`), SAML attribute name: `displayName`
   - `email` → *User Property*, property: `email`, SAML attribute name: `mail`
   - `memberOf` → *Role list*, attribute name: `memberOf`, *Single Role Attribute*: kapalı
3. **Realm settings → Keys → RS256** → *Certificate* (base64 DER) → `SAML_IDP_CERT`.
4. `SAML_IDP_ENTITY_ID`: realm SAML descriptor'daki `entityID`
   (`https://keycloak.kurum.local/realms/<realm>`) — istemci adı **değil**.

### 3.4 Okta (kısa)

*Applications → Create App Integration → SAML 2.0*: **Single sign-on URL** = ACS,
**Audience URI (SP Entity ID)** = `SAML_ENTITY_ID`, *Name ID format* = EmailAddress,
*Application username* = Email; **Attribute Statements**: `displayName`, `mail`,
`memberOf` (Group Attribute Statements, filtresiz). Şifreleme bölümünü **boş**
bırakın.

## 4. Talep eşleme tablosu

| Uygulama değişkeni | Varsayılan | ADFS | Entra ID | Keycloak |
|---|---|---|---|---|
| `SAML_ATTR_NAME` | `displayName` | özel kural (yukarıda) | `user.displayname` | User Property |
| `SAML_ATTR_MAIL` | `mail` | `.../emailaddress` | `user.mail` | `email` |
| `SAML_ATTR_GROUPS` | `memberOf` | `.../groupsid` (SID) | *Groups* talebi (nesne ID) | Role list |
| NameID | `emailAddress` | e-posta | `user.userprincipalname` (önerilir) | `email` |

Talep **adları büyük/küçük harf duyarlıdır**; IdP'de `DisplayName` yazıp uygulamada
`displayName` bırakmak sessiz hataya yol açar: giriş başarılı olur ama kullanıcının
görünen adı boş kalır. E-posta talebi gelmezse kullanıcı adı NameID'den türetilir ve
`users.email` boş kalır (parola sıfırlama e-postası gönderilemez).

## 5. Grup → rol ve çoklu üyelik

- `SAML_ADMIN_GROUP` doluysa **tam eşleşen** gruptaki kullanıcı `yonetici` olur.
  Rol **yalnız yükseltilir, düşürülmez** (IdP'de gruptan çıkmak yöneticiliği almaz;
  bunu Yönetim → Kullanıcılar'dan yapın).
- Çoklu üyelik: talep değeri `<SSO_MEMBERSHIP_PREFIX>:<kurum>:<rol>` biçimindeyse
  üyelik eklenir/güncellenir, örn. `atik:rad2:radyolog`.
  - İddiada görünmeyen **yerel üyelik silinmez**.
  - Eşleşmeyen gruplar girişi **engellemez**; sayı denetime yazılır.
  - Birden çok üyelik varsa kullanıcı giriş sonrası etkin kurumu Profil'den seçer.

## 6. Sertifika rotasyonu

Uygulama **tek** IdP imza sertifikası kabul eder (`SAML_IDP_CERT`). Bu yüzden
rotasyon bir **bakım penceresi** işidir, kesintisiz değildir:

1. IdP'de yeni imza sertifikasını üretin; **eski sertifikayla imzalamaya devam edin**.
2. Yeni sertifikayı önce *staging* kuruluma yazın, girişi doğrulayın.
3. Bakım penceresinde: IdP'de yeni sertifikayı **aktif imzalama** yapın ve aynı anda
   uygulamada `SAML_IDP_CERT`'i güncelleyip servisi yeniden başlatın
   (`docker compose up -d` / `systemctl restart atikviewer`).
4. Eski sertifikayı bir süre IdP'de *pasif* tutun (geri dönüş için).

Sertifika süresini izleyin — süresi dolan sertifika **tüm girişleri** durdurur:

```bash
openssl x509 -in idp.pem -noout -enddate          # yerel kopya
curl -s https://adfs.hastane.local/FederationMetadata/2007-06/FederationMetadata.xml | grep -o 'X509Certificate>[^<]*' | head -1 | cut -d'>' -f2 | base64 -d | openssl x509 -inform DER -noout -enddate
```

## 7. Kurulum sonrası doğrulama (kontrol listesi)

Sırayla; her adım **kanıt** üretir.

1. `GET /api/auth/saml/metadata` → 200, `entityID` beklenen değer, ACS https.
2. `/giris` sayfasında SAML düğmesi görünür, **uyarı metni yok** (yarım
   yapılandırmada uyarı çıkar ve düğme çalışmaz).
3. Tarayıcıda `/api/auth/saml/start?next=/raporlar` → IdP'ye yönlenir,
   `RelayState` ve `SAMLRequest` dolu.
4. IdP'de kimlik doğrulayın → geri dönüş **303** ve oturum çerezi; `next` korunur.
5. Denetim kaydında `auth.login.saml` satırı (kim, IdP entityID, NameID).
6. Aynı yanıtı tekrar göndermeyi deneyin (tarayıcı geçmişi/Geliştirici Araçları →
   *Resend*) → **reddedilmeli** (`saml_replay`, tek kullanım).
7. Yönetici grubundaki kullanıcı ile girin → rol `yonetici`; `auth.login.saml`
   kaydında `roleUpgraded: true` ve `created`/`linked` alanları görünür.
8. `SAML_AUTO_PROVISION=0` iken bağlanmamış kullanıcı → giriş **reddedilir**
   (`auth.login.saml_rejected` + neden), hesap açılmaz.
9. MFA politikası: bu akışta uygulama TOTP'si **sorulamaz**. `SAML_SKIP_TOTP=0`
   bırakıldıysa TOTP'si açık bir hesapla giriş deneyin → **reddedilmeli**
   (`saml_error=mfa_gerekli`); kullanıcı yerel parola + TOTP ile girer. IdP'de MFA
   zorunluysa `SAML_SKIP_TOTP=1` (varsayılan) bırakılır.
10. Sunucu saati: `timedatectl` / `w32tm /query /status` — NTP senkron.

Otomatik testler (ağ/DB gereksinimine göre):

```bash
npm run test:saml                        # imza, c14n, koşullar, metadata (ağ/DB yok)
DATABASE_URL=postgresql://atik@127.0.0.1:5432/atik AUTH_INTEGRATION_TEST=1 \
  npm run test:saml-integration          # sahte IdP + gerçek PostgreSQL
```

Gerçek IdP ile **tek seferlik** doğrulama için staging'de yukarıdaki 10 adımı
uygulayın; test ortamında hata ayıklarken yanıtın ayrıntısı günlüğe, kullanıcıya
ise yalnız genel kod (`/giris?saml_error=dogrulama`) gider.

## 8. Sorun giderme

| Belirti / hata kodu | Tipik neden | Çözüm |
|---|---|---|
| Giriş ekranında «yapılandırma eksik» | üç zorunlu değişkenden biri boş, `SAML_IDP_CERT` ayrıştırılamıyor | `SAML_IDP_SSO_URL`, `SAML_IDP_ENTITY_ID`, sertifika üçlüsünü tamamlayın; `openssl x509 -in idp.pem -noout -subject` ile doğrulayın |
| `veren` (Issuer) | `SAML_IDP_ENTITY_ID` yanlış (Entra'da kiracı adresi, Keycloak'ta realm adresi) | yanıttaki `<Issuer>` ile **birebir** eşitleyin |
| `imza` / `özet` | yanlış sertifika, SHA-1 imza, IdP'de «sign assertion» kapalı | IdP'de imzalama açık + SHA-256; sertifikayı metadata'dan yeniden indirin |
| `hedef` / `alici` | ACS adresi uyuşmuyor (ters vekil arkasında iç adres) | `SAML_ACS_URL`'i dış adres olarak verin; IdP'deki Reply URL ile birebir aynı olsun |
| `kosul` / süre hatası | sunucu saati kaymış, IdP saati kaymış | NTP; `SAML_CLOCK_SKEW_SEC` (en çok 600 — kalıcı çözüm değildir) |
| `durum` / `durum_baglaci` | 10 dakikadan uzun bekleme, çerez engeli, farklı tarayıcı sekmesi | akışı baştan başlatın; `av_saml` çerezi için SameSite/vekil ayarlarını kontrol edin |
| `bicim` / `xml` | IdP şifreli assertion gönderiyor ya da POST yerine Redirect kullanıyor | şifrelemeyi kapatın, POST binding seçin |
| `sha1` | IdP eski imza algoritmasında | IdP'de SHA-256'ya geçin (`SAML_ALLOW_SHA1=1` son çare) |
| Giriş oluyor ama ad/e-posta boş | talep adı uyuşmuyor (`DisplayName` ≠ `displayName`) | `SAML_ATTR_NAME`/`SAML_ATTR_MAIL`'i IdP'deki adlarla eşitleyin |
| Giriş oluyor ama rol yanlış | `SAML_ADMIN_GROUP` CN/DN ya da grup nesne ID'si biçiminde değil | IdP'nin gönderdiği **tam** değeri kullanın (denetimde `groups` sayısı görünür) |
| `hesap` | kullanıcı adı çakışması / otomatik açma kapalı / bağlanmamış hesap | `SAML_AUTO_PROVISION` ve `SAML_LINK_BY_EMAIL` politikasını gözden geçirin; kullanıcıyı elle bağlayın |
| `mfa_gerekli` | `SAML_SKIP_TOTP=0` ve hesapta TOTP zorunlu | IdP MFA'sı yeterliyse `SAML_SKIP_TOTP=1`; değilse kullanıcı yerel parola + TOTP kullanır |
| `yeniden` | aynı assertion ikinci kez gönderildi (replay) veya süresi doldu | akışı baştan başlatın (`/api/auth/saml/start`) |

## 9. Geri alma / kapatma

- **Özellik kapanır**: üç zorunlu değişkenden birini kaldırın, servisi yeniden
  başlatın. SAML düğmesi kaybolur, yerel hesapla giriş çalışmaya devam eder
  (kilitlenme olmaz).
- **IdP tarafı**: bağlı taraf güvenini (ADFS) / kurumsal uygulamayı (Entra) devre
  dışı bırakın; sertifikayı döndürmeyin.
- Kapatmadan önce yönetici hesaplarının **yerel parolası** olduğundan emin olun;
  yalnız SAML ile giren bir yönetici, IdP kesintisinde uygulamaya giremez.

## 10. Güvenlik notları

- Uygulama belgeye gömülü `KeyInfo`'ya **güvenmez**; anahtar yalnız
  `SAML_IDP_CERT`'tir. Sertifikayı IdP'nin resmi metadata'sından alın.
- `SAML_LINK_BY_EMAIL` varsayılan **kapalıdır**: SAML'de «doğrulanmış e-posta»
  kavramı yoktur, otomatik devralma hesap ele geçirme yüzeyi açar.
- `SAML_AUTO_PROVISION=1` bile IdP'de kimlik doğrulamış kullanıcıyı **varsayılan
  rolle** açar (`SAML_DEFAULT_ROLE`); yönetici rolü yalnız açık gruptan gelir.
- SAML akışında uygulama TOTP'si **sorulamaz** (SP-initiated POST'ta ek adım yok).
  `SAML_SKIP_TOTP=0` politikası "TOTP'li hesap SSO kullanamaz" demektir; IdP'de MFA
  zorunlu değilse yönetici hesapları ya yerel parola + TOTP ile girer ya da bu
  anahtar açık bırakılır — hangisini seçtiğinizi yazılı hâle getirin.
- Ters vekilde TLS zorunlu; ACS yalnız https olmalı (http verilirse IdP'de uyarı
  çıkar ve bazı ürünler kaydı reddeder).
