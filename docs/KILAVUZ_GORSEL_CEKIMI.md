# Kılavuz ekran görüntüsü çekimi — adım adım

Bu belge, `/resimlianlatim` sayfasındaki **planlı ama henüz çekilmemiş** görselleri
üretmek içindir. Görseller **uydurulmaz**: yalnız gerçek arayüzden çekilir; betik,
plandaki çapalardan hiçbiri ekranda yoksa o kareyi yazmaz.

> **Neden burada (CI'da/sandbox'ta) çekilmiyor:** yakalama için çalışan bir Chromium
> gerekir; bu ortamda tarayıcı ikilisinin sistem bağımlılıkları (`libnspr4`,
> `libnss3`) yok ve işletim sistemi paket aynaları erişilemez.
> Chromium'u npm'den alıp denedim: `libnspr4.so: cannot open shared object file`.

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

```bash
# yarı otomatik: betik hazırlık metnini yazar, kareyi çeker, çapayı doğrular
npm run guide:screenshots -- --url http://127.0.0.1:3000 --interactive

# yalnız tek bir görsel
npm run guide:screenshots -- --url http://127.0.0.1:3000 --only dil --interactive
```

`--interactive` her kare öncesi durur: ekranda hazırlığı siz yaparsınız
(seriyi seçmek, paneli açmak gibi), **ENTER**'a bastığınızda betik:

1. plandaki çapalardan en az birinin DOM'da olduğunu doğrular (`[data-help-id=…]`),
2. 1600×900 JPEG'i `docs/img/` altına yazar,
3. aynı dosyayı `public/kilavuz/` altına kopyalar,
4. çapayı bulamazsa **yazmaz**, atlar ve nedenini söyler.

## 3. Çekilecek kareler (11)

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

**Çekim yapılmayacak adımlar** (arayüz ekran görüntüsüyle temsil edilemez, şema
gerekir — `UNPLANNED_STEPS` listesi):

| Adım | Neden çekilmiyor |
|---|---|
| AI worker (Python) | Terminal çıktısı; arayüzde bir bölge değil |
| AI düğmeleri yanıt vermiyor | Hata durumu; gerçek arıza taklit edilmeden çekilemez |
| DICOM açılmıyor | Bozuk dosya/hata mesajı ekranı; temsil için bozuk dosya üretmek gerekir |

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
- Betik hazırlığı **yapmaz**: hangi serinin açılacağını, hangi panelin açılacağını
  bilmez; `--interactive` modunda hazırlığı siz yaparsınız. Otomatik hazırlık
  ayrı bir iştir (demo serisi yükleme + panel durumu betiklemesi).
- Görseller 1600×900 sabittir; `GUIDE_IMAGE_WIDTHS` ile genişlik kaydı eklenmeli
  (`ekran-*.jpg` için 1600).
