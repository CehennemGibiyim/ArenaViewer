# Kurumsal PACS uyum doğrulaması (w-pacs)

Bu belge **yapılmış bir doğrulamanın kanıtı değildir**; kurumun kendi PACS'iyle
(DCM4CHEE, Orthanc, Sectra, Agfa, GE, Fuji, …) yapılacak bağlantı testinin
**denetlenebilir kontrol listesidir**. Projede gerçek PACS bulunmadığı için bu
adımların hiçbiri burada çalıştırılmadı. Bir kurulumun "uyumlu" sayılabilmesi
için her satırda **ölçüm çıktısı** (komut, dönen sayılar, hata metni) saklanır.

> Altın kural: ölçülmeyen şey yazılmaz. "Çalışıyor" cümlesi ancak yanındaki
> komut ve çıktısıyla birlikte anlam taşır.

---

## 0. Ön koşullar

| Gereken | Nereden | Not |
|---|---|---|
| AE Title (çağıran/çağrılan) | PACS yöneticisi | C-FIND/C-MOVE için zorunlu |
| DICOMweb kök adresi | PACS yöneticisi | `…/dicom-web` |
| Kimlik doğrulama | PACS yöneticisi | Basic / Bearer / yok |
| Test hastası | PACS yöneticisi | **Anonim** bir eğitim hastası kullanın |
| Ağ erişimi | Kurum BT | 104 (DIMSE), 443/80 (DICOMweb), 11112 (dcm4chee) |

Uygulama tarafı: Yönetim → Entegrasyon → **PACS** kartı (DICOMweb) ve
`DIMSE_*` ortam değişkenleri (`scripts/dimse-bridge.ts`). C-FIND/C-MOVE
`findscu`/`movescu` **ayrı süreçte** çalışır; Node içinde DIMSE yığını yoktur.
Bu bilinçli bir sınırdır (ağır bağımlılık eklenmedi).

---

## 1. DICOMweb — QIDO-RS (studies / series / instances)

```bash
BASE="https://PACS/dicom-web"; AUTH="-u user:pass"
curl -s $AUTH -H 'Accept: application/dicom+json' \
  "$BASE/studies?PatientID=TEST001&limit=5" | head -c 400
```

- [ ] HTTP 200 ve geçerli DICOM JSON dizisi
- [ ] `0020000D` (StudyInstanceUID) dolu
- [ ] Tarih aralığı filtresi (`00080020`) çalışıyor
- [ ] `limit`/`offset` sayfalaması destekli **veya** desteklenmediği belgelendi

Uygulama eşlemesi: `GET /api/dicomweb/studies`, `GET /api/pacs/studies`.

## 2. DICOMweb — WADO-RS (instances / frames)

```bash
curl -s $AUTH -o /tmp/i.dcm "$BASE/studies/$STUDY/series/$SER/instances/$INST"
curl -s $AUTH -o /tmp/f.jpg \
  "$BASE/studies/$STUDY/series/$SER/instances/$INST/frames/1"
```

- [ ] `multipart/related; type="application/dicom"` gövde ayrıştırılabiliyor
- [ ] Çerçeve (`frames/1`) doğrudan alınabiliyor **veya** yedek yol (`frameRetrieve`) devreye giriyor
- [ ] `transcode=1.2.840.10008.1.2.4.50` (JPEG Baseline) destekli mi?

Uygulama eşlemesi: `src/lib/server/frameRetrieve.ts`, `/api/pacs/retrieve`.

## 3. DICOMweb — STOW-RS (SR / KO / PR / SEG / RTSTRUCT)

```bash
curl -s $AUTH -X POST -H 'Content-Type: multipart/related; type="application/dicom"; boundary=B' \
  --data-binary @/tmp/bundle.multipart "$BASE/studies"
```

- [ ] Yanıt `00081190` (RetrieveURL) içeriyor
- [ ] `00081198` (FailedSOPSequence) **boş**
- [ ] Gönderilen SR, PACS görüntüleyicisinde **ölçüm nesnesi** olarak açılıyor
- [ ] Aynı SOP yeniden gönderildiğinde çoğaltmıyor (idempotency)

Uygulama eşlemesi: `POST /api/pacs/stow` (`kind=sr|ko|pr|sr1500|seg|rtstruct`),
`/api/pacs/cstore`. **TID 1500** yolu: `kind=sr1500` → `stowMeasurementSr`.

## 4. DIMSE — C-ECHO / C-FIND / C-MOVE

```bash
# C-ECHO
findscu -v -S -k QueryRetrieveLevel=PATIENT \
  --call PACS_AE -aet ARENAVIEW --host PACS --port 104
# C-FIND (hasta)
findscu -S -k QueryRetrieveLevel=STUDY -k PatientID=TEST001 \
  --call PACS_AE -aet ARENAVIEW -k 00080020= \
  --host PACS --port 104
# C-MOVE (çekme)
movescu -S -k QueryRetrieveLevel=STUDY -k StudyInstanceUID=$STUDY \
  -k 00080052=STUDY --call PACS_AE -aet ARENAVIEW -k 00080018= \
  --host PACS --port 104 --dest ARENAVIEW
```

- [ ] C-ECHO başarılı (bağlantı + AE yetkilendirme)
- [ ] C-FIND boş olmayan sonuç dönüyor; **yanlış AE title** ile **reddedildiği** de doğrulandı
- [ ] C-MOVE istenen AE'ye (ARENAVIEW) iletiliyor; hedefte çalışan `storescp` dosyayı alıyor
- [ ] Zaman aşımı ve bağlantı reddi senaryoları denendi → uygulamada kullanıcıya **anlamlı hata** çıkıyor

Uygulama eşlemesi: `src/lib/dimse.ts`, `GET/POST /api/pacs/[action]`,
`scripts/dimse-bridge.ts`, `tests/dimse.test.ts`.

## 5. TID 1500 (ölçüm SR) + rapor gönderimi

- [ ] Ölçüm sayfasından üretilen TID 1500 SR **PACS görüntüleyicide** ölçüm nesnesi olarak görünüyor
- [ ] Rapor ekranındaki **"SR'yi PACS'e gönder"** kutusu işaretlenip onaylandığında SR gidiyor
- [ ] Kutu işaretsizken hiçbir SR gönderilmiyor (varsayılan **opt-in**)
- [ ] Gönderim başarısız olursa **rapor onayı bozulmuyor** (kritik: yapılandırılmamış PACS onay akışını kilitlemez)

> TID 1500 gönderiminin varsayılan yapılıp yapılmaması bilinçli bir ürün kararıdır;
> gerekçe: PACS yapılandırılmamış bir kurulumda onayın SR gönderimine bağımlı
> olması rapor iş akışını kilitler. Varsayılan açmak isteyen kurum, yapılandırma
> ekranından açabilir (aşağıya bakın).

## 6. IHE SWF kapsamı

Uygulamanın SWF işlemleriyle eşleşmesi `GET /api/pacs/swf` ile canlı okunur
(matris `src/lib/iheSwf.ts`). Denetim **kaynak dosya ve test betiği varlığını**
sınar; **IHE uyumunu kanıtlamaz**. Connectathon yerine geçmez.

- [ ] `npm run test:ihe-swf` geçiyor (matris iç tutarlı)
- [ ] `GET /api/pacs/swf` çıktısı kurumun kapsam beklentisiyle karşılaştırıldı
- [ ] Kapsam dışı işlemler (ör. RAD-4 XDS-I, RAD-45) için **kurum onayı** alındı

## 7. Kayıt ve kapanış

Her madde için saklanacak: **komut**, **tam çıktı**, **tarih**, **PACS sürümü**,
**uygulama sürümü (git SHA)**. Sonuçlar `docs/pacs-dogrulama-<kurum>.md`
olarak yeni bir dosyaya yazılır — bu şablonun üzerine değil.

Kurulum "w-pacs doğrulandı" **ancak** şu üçü birlikte varsa denebilir:
1. yukarıdaki satırların tamamı ölçülmüş,
2. başarısız satırlar **açıkça** yazılmış (gizlenmemiş),
3. sınırlar (kapsam dışı işlemler, sürüm farkları) belgede.

Aksi halde doğru cümle şudur: *"DICOMweb/DIMSE yolları bizde çalışıyor; kurumsal
PACS doğrulaması bu kurulumda yapılmadı."*
