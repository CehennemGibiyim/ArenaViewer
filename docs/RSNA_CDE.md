# RSNA CDE kod paketi (ortak veri öğeleri)

**Kapsam:** Dışa aktar menüsü → DICOM SR (TID 1500) belgesindeki bulgu/bölge/miktar
kodları. **Amaç:** aynı ölçümün farklı kurumlarda aynı kavramla kodlanması
(karşılaştırma, istatistik, ortak veri modeli).

> Bu belge bir **kod köprüsü**dür. Klinik yorum, evreleme veya tanı iddiası taşımaz.

## 1. Kod sırası (uydurma kod yok)

Bir ölçümün her kodu şu sırayla çözülür; hiçbiri tutmazsa kod **olduğu gibi**
özel şemada (`99ATIKVIEWER`) kalır:

1. **Kurum kod eşlemesi** — lisanslı RadLex/SNOMED CT dosyası (Dışa aktar → `🔖 Kurum kod eşlemesi yükle…`).
2. **RSNA CDE paketi** — çekirdek paket + kurumun CDE dosyası (Dışa aktar → `🏷 RSNA CDE paketi yükle…`).
3. **`99ATIKVIEWER`** — yerel terim (uydurma standart kod yazılmaz).

Standart kodlar (DICOM `DCM`, `SCT`, `LN`, `SRT`, `UCUM`) **hiçbir aşamada ezilmez**.

## 2. Çekirdek paket

`src/lib/rsnaCde.ts::CDE_BUNDLE` — yalnız anlamı kesin ve yazılımda zaten
kullanılan kodlar:

| Terim | Kod | Şema |
|---|---|---|
| uzunluk / length | 410668003 | SCT |
| hacim / volume | G-D705 | SRT |
| alan / area | 42798000 | SCT |
| akciğer / lung | 39607008 | SCT |
| beyin / brain | 12738006 | SCT |
| karaciğer / liver | 10200004 | SCT |

**RID numarası gömülmez.** RSNA CDE kimlikleri (`RID####`) bu depoda çevrimdışı
doğrulanamadığı için yazılmadı; yanlış RID yazmak yanlış atıf olurdu. RID'ler
kurumun yüklediği dosyadan gelir ve yalnız **denetim izi/arama** için kullanılır —
belgeye yazılan **koddur**.

## 3. Kurum CDE dosyası biçimi

```json
{
  "version": "2025.2",
  "entries": [
    { "id": "RID99999", "key": "pankreas", "code": "15776009", "scheme": "SCT", "meaning": "Pancreas" },
    { "id": "RID13044", "key": "lenf nodu", "code": "59441001", "scheme": "SCT", "meaning": "Lymph node" }
  ]
}
```

Kurallar:

- `id` (CDE kimliği), `key` (terim) ve `code` + `scheme` zorunlu; `meaning` isteğe bağlı.
- Geçerli şemalar: `SCT` (6–18 hane), `LN` (`NNNN-N`), `RID` (`RID` + rakam),
  `DCM` (sayı), `UCUM` (boşluksuz ≤ 20), `SRT` (`X-NNNNN`).
- Geçersiz satır **reddedilir** ve **satır numarasıyla** bildirilir; sessizce atlanmaz.
- Aynı `key` iki kez gelirse **son satır geçerli** olur ve uyarı üretilir.
- Dosya **çekirdek paketi geçersiz kılar** (aynı anahtar dosyadan gelir); sürüm
  etiketi `2024.1+2025.2` gibi birleşik gösterilir.

## 4. Arayüz

| Düğme | İş |
|---|---|
| 🏷 RSNA CDE paketi yükle… | JSON dosyasını okur, doğrular; kabul edilen eşleme sayısı menüde görünür |
| 🏷 CDE paketi ayrıntısı… | Sürüm, kaynak, eşleme tablosu ve reddedilen satırlar |
| 🗑 CDE paketini kaldır | Paketi **bu oturumdan** siler (tarayıcıya yazılmaz) |

SR indirildiğinde bildirim CDE kapsamını da yazar: `CDE: 3/5 terim`.

## 5. Doğrulama

```bash
npm run test:rsnacde        # 35 doğrulama: çekirdek paket, eşleme, dosya doğrulama, TID 1500 sırası
npm run test:sr1500         # TID 1500 belge üretimi (regresyon)
npm run test:code-mapping   # kurum kod eşlemesi (regresyon)
```

## 6. Sınırlar (dürüst)

- Bu depoda **örnek kurum CDE dosyası yok**; paket gerçek bir RSNA CDE dosyasıyla
  saha doğrulamasından geçmedi.
- CDE ile kodlanan belgenin harici izleyicide (dcm4che, Weasis) okunması bu
  ortamda test edilmedi.
- Çekirdek paket küçüktür; genişletmek için kurum dosyası beklenir. Doğrulanmamış
  kod **eklenmez**.
- CDE kodlaması klinik doğrulama değildir; SR bir elektronik imza değildir.
