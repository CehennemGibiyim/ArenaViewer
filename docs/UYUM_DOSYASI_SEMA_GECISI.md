# Uyum dosyası ve izlenebilirlik şeması: sürüm 2

`/api/admin/compliance/dossier?format=json` yanıtındaki `schema` artık
`atikviewer.compliance-dossier/2`, içindeki izlenebilirlik şeması ise
`atikviewer/iec62304-trace/2` değerindedir. Bu, tüketicileri etkileyen bir
**şema değişikliğidir**; sabit şema veya alan bekleyen dış entegrasyonlar
sürüm 2'ye geçmeden önce uyarlanmalıdır. Eski dosyalar geriye dönük değiştirilmez.

- Önceki `evidence[].status: "kanitli"` yerine `"test_atifli"` kullanılır;
  `summary.proven` yerine `summary.testReferenced` vardır. Bu sayı, kayıtlı
  test atfı kategorisindeki satır sayısıdır; testlerin geçtiği anlamına gelmez.
- `traceability.coverage.verified` yerine `testReferenced` kullanılır.
  Bu da gereksinim kayıt kategorisinin sayısıdır; eksik betik gibi bir denetim
  sorunu varsa bile kategori sayısı başarıya dönüşmez. `problems` ve `ok`
  yalnız atıf denetiminin durumunu bildirir.
- Hem dosyanın hem izlenebilirlik bölümünün `testExecution` alanı `"not_run"`
  değerindedir. Üretici test çalıştırmaz ve CI sonucunu okumaz. Çalıştırma
  kanıtı gerekiyorsa sorumlu kişi sürüm, ortam ve sonuçlarla ayrıca kaydetmelidir.
- Markdown ve yönetim kartındaki etiketler de bu sınırı açıklar. `partial` ve
  `institutional` (kanıt satırında `kismi`/`kurumsal`) süreç kategorileridir;
  bunlar da doğrulama veya kurum onayı değildir.

Dizin veya betik adının varlığı, içeriğin işe uygunluğunu, test başarısını,
klinik performansı, düzenleyici uygunluğu ya da sertifikasyonu kanıtlamaz.
