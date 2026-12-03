# E-imza test malzemesi

Bu dizinde **PEM dosyası tutulmaz.** Testler için gereken sertifika zinciri
(`root.pem`, `leaf.pem`, yaprak özel anahtarı) her koşuda `tests/esignChain.ts`
tarafından `openssl` ile geçici bir dizinde üretilir ve koşu sonunda silinir.

Neden: depoya özel anahtar koymuyoruz — test anahtarı bile olsa sızıntı
tarayıcılarını meşgul eder ve "depoda anahtar var" alışkanlığını normalleştirir.

`openssl` kurulu değilse `tests/esign-receipt.test.ts` içindeki sertifika
zinciri/iptal bölümü **ATLANDI** olarak yazılır; sessizce geçmiş sayılmaz.

Gerçek NES anahtarları **asla** depoya konmaz;
`NES_RECEIPT_PUBLIC_KEY` / `NES_TRUST_ANCHOR_PEM` ortam değişkenleriyle verilir.
