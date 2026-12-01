# Test amaçlı e-imza malzemesi

Bu dizin **yalnız testlerde** kullanılan, üretimde hiçbir işe yaramayan bir
sertifika zinciri içerir:

- `root.pem` — kendinden imzalı test kök sertifikası (CA).
- `leaf.pem` — test kökü tarafından imzalanmış "Test NES Signer" sertifikası.
- `leaf.key.pem` — leaf sertifikasının **özel anahtarı** (yalnız test imzası üretir).

Sır değildir: bu anahtar kurumun hiçbir sisteminde kullanılmaz, yalnız
`tests/esign-receipt.test.ts` içinde JWS makbuz imzası üretip doğrulama
yolunu sınamak için vardır. Gerçek NES anahtarları **asla** depoya konmaz;
`NES_RECEIPT_PUBLIC_KEY` / `NES_TRUST_ANCHOR_PEM` ortam değişkenleriyle verilir.
