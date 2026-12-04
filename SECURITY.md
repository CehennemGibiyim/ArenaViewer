# Güvenlik Politikası

> **Kapsam:** Bu yazılım **araştırma/demo** ürünüdür; klinik karar için kullanılamaz
> ve tıbbi cihaz değildir. Aşağıdaki kurallar demo/araştırma kullanımı içindir;
> gerçek hasta verisiyle kullanım için ek kurumsal süreçler (KVKK, MDR/TİTCK,
> ağ erişim kontrolü) şarttır.

## Sürümler

Yalnız `main` dalı desteklenir. Güvenlik düzeltmeleri `main`'e gider; sürümlü
etiket (`v*`) yalnız release akışıyla oluşur.

## Güvenlik Açığı Bildirimi

Lütfen herkese açık issue **açmayın**. Açıklanmadan önce şu adresten iletişime geçin:
depo sahibinin GitHub profilindeki iletişim kanalı / kurum içi güvenlik e-postası.
Bildirimde şunlar olsun: etkilenen dosya/yol, yeniden üretme adımları, olası etki.
Yanıt süresi olarak 7 gün hedeflenir.

## Sır Yönetemi

- `.env`, `.data/`, şifreleme anahtarları ve hasta verisi **asla** Git'e girmez.
- `DATA_ENCRYPTION_KEY` üretimi: `node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"`
- Eğer bir anahtar hiç commitlendiyse (bu depoda `v0.1.0` öncesi durum gibi),
  o anahtar **iptal edilmiş** sayılır: yeni anahtar üretin. Şifreli hasta kaydı yoksa
  `.env`’deki değeri değiştirip yeniden başlatın; kayıt varsa önce yedek alın —
  anahtarı doğrudan değiştirmek eski verinin çözülmesini engeller
  (`[çözülemedi]`). “Mevcut kayıtları şifle” aynı anahtarla yeniden şifreler;
  gerçek rotasyon için çift anahtarlı çözüm veya yeni kurulum + içe aktarma gerekir.
- Anahtarı veritabanında/ortam değişkeninde tutun; üretimde KMS gibi ayrı bir
  sır yöneticisi önerilir. Anahtar yedeği olmadan şifreli veri kurtarılamaz.

## Varsayılan Güvenlik Durumu (bilinçli tasarım)

- Varsayılan `AUTH_MODE=demo` iken **oturum/kimlik doğrulama yoktur**: adresi bilen
  herkes verileri görür ve değiştirebilir; sağlık paneli bunu `auth-mode: kritik`
  olarak yazar. Üretimde `AUTH_MODE=hesap` (+ `REQUIRE_ACCOUNT_AUTH=1`) verin; demo
  modunda bile uygulamayı yalnızca güvenli ağda/VPN arkasında açın ya da önüne
  kimlik doğrulamalı ters vekil koyun.
- Hasta adı/kimliği, klinik bilgi, anahtar kesitler ve DICOM dosyaları diskte
  AES-256-GCM ile şifrelidir; denetim kaydı hash zincirlidir.
- Harici LLM isteği yalnızca isteğe bağlıdır ve hasta adı/kimliği gönderilmez;
  ancak klinik not serbest metin olduğu için PHI taşıma riski kullanıcıdadır.

## Raporum ve İzlenebilirlik

- Tüm yetkili eylemler denetim kaydına yazılır ve hash zinciriyle doğrulanabilir
  (Yönetim → Denetim → “Hash zincirini doğrula”).
- Üretim dağıtımlarında TLS, yedekleme, saklama/silme politikası ve erişim logları
  kurum sorumluluğundadır; yazılım bunları zorunlu kılmaz.

## Bağımlılık ve zafiyet durumu (2026-12)

`npm audit --omit=dev` → **0 zafiyet**. Üretim bağımlılıklarında bilinen açık yoktur.

`npm audit` (geliştirme bağımlılıkları dahil) → **4 moderate**, hepsi **tek bir
geliştirme-zincirinden** gelir ve hiçbiri çalışan uygulamaya girmez:

| Paket | Sürüm | Kaynağı | Neden kapatılamıyor |
|---|---|---|---|
| `esbuild` | 0.18.20 (`≤0.24.2` etkilenen) | `drizzle-kit → @esbuild-kit/esm-loader → @esbuild-kit/core-utils` | `drizzle-kit` hâlâ `@esbuild-kit` (arşivlenmiş paket) üzerinden eski esbuild'i çekiyor; upstream düzeltmesi bekleniyor. `drizzle-kit` yalnız `db:*` betiklerinde çalışır. |
| `@esbuild-kit/core-utils`, `@esbuild-kit/esm-loader` | 3.3.2 / 2.6.5 | aynı zincir | Aynı nedenle; sarmalayıcı paketlerin kendisi de arşivde. |
| `drizzle-kit` | 0.31.11 | yukarıdaki zincirin kökü | En güncel sürüm; düzeltme sürümü yok. |

Etki değerlendirmesi: GHSA-67mh-4wv8-2f99, esbuild'ın **geliştirme sunucusu**
CORS yapılandırmasıyla ilgilidir; üretim derlemesinde esbuild çalışmaz, uygulama
`next build` çıktısıyla servis edilir ve `drizzle-kit` istek yolunda yer almaz.
`npm audit fix --force` **kullanılmaz** — drizzle-kit'i kırık bir sürüme düşürür.

Yeniden değerlendirme tetikleyicisi: `drizzle-kit` `@esbuild-kit` bağımlılığını
bıraktığında (veya `esbuild ≥0.25` zinciri tümüyle yerleştiğinde) bu bölüm silinir
ve `npm audit` üretim + geliştirme birlikte **0** olmalıdır. Kontrol: `npm audit`
ve `npm audit --omit=dev` çıktıları.

**TypeScript 7'ye yükseltme bilinçli olarak yapılmadı** (5.9.3'te sabit, Dependabot
major yükseltmeleri susturulmuş): TS 7 hattı bu projede derlenmiyor — PR #87'de
`build`, `ui-tests`, `pacs-e2e`, `pages-build` işlerinin dördü de kırmızıydı.
Ekosistem (Next.js tip denetimi, `drizzle-orm` tipleri) desteklediğinde yapılır.

CI bunu kalıcı kılar: `build` işinde **`npm audit --omit=dev --audit-level=high`**
adımı vardır; üretim bağımlılıklarında yüksek/kritik bir açık çıkarsa iş kırılır.
Geliştirme zincirindeki moderate kayıtlar bu eşiğin altında kaldığı için CI'ı
gereksiz yere kırmaz, ama yukarıdaki tabloyla izlenir.

## Üretim öncesi kırmızı çizgiler (sağlık paneli `kritik` satırları)

Panelde `kritik` görünen her satır bir **dağıtım eksiği**dir, kod hatası değil.
2026-12 canlı ölçümünde demo kurulumunda görülenler ve karşılıkları:

| Panel satırı | Üretimde çözüm | Doğrulama |
|---|---|---|
| `auth-mode: demo` | `AUTH_MODE=hesap` (+ `REQUIRE_ACCOUNT_AUTH=1`) | `POST /api/auth/login` çerezi olmadan `/api/studies` → 401 |
| `tls: kapalı` | TLS sonlandıran ters vekil + `REQUIRE_TLS=1` | TLS'siz istek → 426; `Strict-Transport-Security` başlığı |
| `key-source: sunucu dosyası` | `DATA_ENCRYPTION_KEYS` (32 bayt base64, KMS/sır yöneticisinden) | panelde `ortam değişkeni (N anahtar)`; `npm run test:kms` |
| `tenant-rls: atlanıyor / yok` | `TENANT_RLS=force` + sahip olmayan `arena_app` rolu (+ `RLS_STRICT_START=1`) | `npm run db:rls:check` exit 0; açılışta `[db-role] arena_app: RLS zorlanıyor` |
| `ldap: düz metin` | `LDAP_URL=ldaps://…` | `npm run test:ldap` |

`RLS_STRICT_START=1` bu satırlardan RLS ile ilgili olanı **açılış kapısına**
çevirir: yanlış rolle başlamak yerine süreç hata verir (`docs/KURUM_IZOLASYONU.md` §7).
