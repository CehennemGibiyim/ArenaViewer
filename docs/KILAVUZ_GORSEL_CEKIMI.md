# Kılavuz ekran görüntüsü çekimi — adım adım

Bu belge, `/resimlianlatim` sayfasındaki görsellerin **nasıl çekildiğini** anlatır.
11 planlı karenin tamamı **2026-12-31'de CI ile çekildi** ve her biri insan gözüyle
denetlendi (aşağıdaki kontrol listesi). Görseller **uydurulmaz**: yalnız gerçek
arayüzden çekilir; betik, plandaki çapalardan hiçbiri ekranda görünür değilse ya da
otomatik hazırlık başarısızsa o kareyi yazmaz.

> **Çekim nerede koşar:** CI iş akışı `.github/workflows/guide-screenshots.yml`
> (`workflow_dispatch`, elle tetiklenir). Geliştirici makinesinde/sandbox'ta tarayıcı
> ikilisi ve sistem bağımlılıkları (`libnspr4`, `libnss3`) olmayabilir ve tarayıcı
> indirme adresleri kapalı olabilir; bu yüzden birincil yol CI'dır, yerel koşu
> ikincil (yerel kurulumda Chromium varsa) yoldur. İki yol da aynı betiği kullanır:
> `scripts/guide-screenshots.mjs` (otomatik hazırlık varsayılan, `--interactive`
> elle hazırlık).

## 0. Ön koşullar

```bash
npm ci
npx playwright install chromium     # yalnız bir kez, ~150 MB
cp .env.example .env                # DATABASE_URL doldurun (kalıcı özellikler için)
```

Hasta verisi kullanmayın. Yalnız uygulamanın **sentetik demo serileri**
(`src/lib/sampleCases.ts`) ile çalışın. Çekimden sonra her görseli **gözle**
kontrol edin: üst çubukta hasta adı/ID'si, çalışma listesinde gerçek isim
görünmemeli.

## 1. Uygulamayı açın

```bash
npm run build && npm start          # http://127.0.0.1:3000
# ya da geliştirme: npm run dev
```

## 2. Çekimi başlatın

**CI yolu (birincil):**

```bash
gh workflow run guide-screenshots.yml --ref <görsellerin gireceği dal>
```

İş iki geçiş koşar (fixtures'sız derleme → boş görüntüleyici karesi;
`NEXT_PUBLIC_E2E_FIXTURES=true NEXT_PUBLIC_GUIDE_CAPTURE=true` derlemesi → kalan
10 kare) ve çekilen `ekran-*.jpg` dosyalarını **tetik dalına bot commit'i** olarak
push eder. Görseller dalda gözden geçirildikten sonra PR ile `main`'e alınır.

**Yerel yol (Chromium kuruluysa):**

```bash
# yarı otomatik: betik hazırlık metnini yazar, kareyi çeker, çapayı doğrular
npm run guide:screenshots -- --url http://127.0.0.1:3000 --interactive

# yalnız tek bir görsel
npm run guide:screenshots -- --url http://127.0.0.1:3000 --only dil --interactive
```

Varsayılan ( `--interactive` yok) **otomatik hazırlık**tır: betik her kare için
seriyi seçer, paneli/menüyü açar, analizi koşturur (`PREP` haritası).

`--interactive` her kare öncesi durur: ekranda hazırlığı siz yaparsınız
(seriyi seçmek, paneli açmak gibi), **ENTER**'a bastığınızda betik:

1. plandaki çapalardan en az birinin DOM'da olduğunu doğrular (`[data-help-id=…]`),
2. 1600×900 JPEG'i `docs/img/` altına yazar,
3. aynı dosyayı `public/kilavuz/` altına kopyalar,
4. çapayı bulamazsa **yazmaz**, atlar ve nedenini söyler.

## 3. Çekilen kareler (11) — tamamı 2026-12-31'de çekildi ve gözle denetlendi

| # | Dosya | Adım | Ekranda ne olmalı |
|---|---|---|---|
| 1 | `ekran-dosya-yukle.jpg` | Dosya / klasör / ZIP yükle | Boş görüntüleyici; `Dosya aç` / `Klasör aç` görünür |
| 2 | `ekran-seri-pencere.jpg` | Seriyi seç ve pencerele | SERİLER panelinde seçili seri + pencere ön ayarı |
| 3 | `ekran-olcum-anahtar-kesit.jpg` | Ölçüm al ve anahtar kesit ekle | `Uzunluk` aracı seçili, tek ölçüm çizgisi, `★ Anahtar kesit` |
| 4 | `ekran-sunucuya-kaydet.jpg` | Sunucuya kaydet | Seri yüklü, `☁ Sunucuya kaydet` etkin (PostgreSQL açık) |
| 5 | `ekran-analiz-baslat.jpg` | Analizi başlat | Vision AI sekmesi; **analiz başlatılmadan** |
| 6 | `ekran-aday-bulgular.jpg` | Adayları incele | Analiz sonrası aday listesi + güven skoru + TASLAK |
| 7 | `ekran-rapor-ac.jpg` | Raporu aç | Rapor sekmesi; rapor penceresi **kapalı** |
| 8 | `ekran-rapor-onay.jpg` | Onayla (kilitlenir) | Rapor penceresi; imza dolu, **onay verilmeden** |
| 9 | `ekran-disa-aktar-paylas.jpg` | Dışa aktar / paylaş | Dışa aktar menüsü açık |
| 10 | `ekran-dil-sec.jpg` | Dil seç | Dil menüsü açık; arama + paketler |
| 11 | `ekran-baglaamsal-yardim.jpg` | Bağlamsal yardım (?) paneli | Panel açık, bir kayıt seçili, `◎ Ekranda göster` vurgusu görünür (6 sn) |

**Çekim yapılmayacak adımlar — artık yok.** Terminal/hata adımları ekran
görüntüsüyle **uydurulmaz**; üçü de özgün SVG şemayla temsil ediliyor
(`UNPLANNED_STEPS` boşaldı, `test:guide-screenshots` doğrular):

| Adım | Şema |
|---|---|
| AI worker (Python) | `sema-ai-worker.svg` — tarayıcı ↔ Python worker (127.0.0.1:8787) akışı, kural tabanlı yedek |
| AI düğmeleri yanıt vermiyor | `sema-ai-dugmeler.svg` — `curl /health` denetiminden başlayan sorun giderme akışı |
| DICOM açılmıyor | `sema-dicom-acilmiyor.svg` — dosya denetimi → şifreli bölüm → JPEG-XL karar akışı |

## 4. Doğrulama (otomatik)

```bash
npm run test:guide-images      # dosya iki klasörde, bayt bayt aynı, bölge belgede
npm run test:guide-screenshots # plan ↔ kılavuz ↔ çapa bağı
```

Test geçiyorsa görsel **kendiliğinden** kılavuzda görünür: adımda dosya adı zaten
yer tutucu olarak duruyor (`GUIDE_SECTIONS_PLANNED`). Ek bir `image` alanı
düzenlemesi gerekmez.

## 5. Gözle son kontrol

- [ ] Hiçbir görselde hasta adı/ID/tarih yok
- [ ] Düğme etiketleri okunabilir (metin kesilmemiş)
- [ ] Karanlık tema tutarlı (kılavuzun diğer görselleriyle aynı tema)
- [ ] `docs/img/` ve `public/kilavuz/` **aynı** dosyalar (`test:guide-images` denetler)
- [ ] Görselde gösterilen öğe, adımın `anchors` listesiyle uyuşuyor

## Sınırlar (dürüstçe)

- Betik **hasta verisini denetlemez** — bu insan kontrolüdür (yukarıdaki liste).
- Otomatik hazırlık (`PREP`) her kare için ekran durumunu kurar; hazırlık hata
  verirse kare **yazılmaz** (boş ekran kanıt diye geçmez). `--interactive` modunda
  hazırlığı yine insan yapar ve betik yalnız çapayı doğrular.
- Görseller 1600×900 sabittir; `GUIDE_IMAGE_WIDTHS` içinde 11 `ekran-*.jpg` için
  1600 kaydı vardır.
