# Kurum izolasyonu — ne korunuyor, ne korunmuyor

Bu belge `TENANT_ISOLATION=org` açıkken verinin kurumlar arasında nasıl
ayrıldığını **abartmadan** anlatır. Üç ayrı katman vardır; hiçbiri tek başına
"izolasyon tamam" demek değildir.

## 1) Uygulama filtresi (okuma yolu)

`src/lib/tenant.ts` kapsamı (etkin kurum + `TENANT_FALLBACK`) çözer,
`src/lib/server/tenantRepo.ts` bunu SQL koşuluna çevirir. Kapsanan uçların
listesi README'de («Kurum (tenant) izolasyonu»). **Kapsanmayan bir uç eklerseniz
o uçta izolasyon yoktur** — kod bunu sizin için hatırlatmaz.

## 2) Şema düzeyi bütünlük (yazma yolu) — `src/lib/server/tenantIntegrity.ts`

| Nesne | Ne yapar |
|---|---|
| `reports.org` | Raporun kurumu; **çalışmasından türetilir**, istemciden yazılmaz |
| `reports_org_sync_trg` | INSERT/UPDATE'te `org`'u çalışmadan okur (yanlış etiket sessizce düzeltilir) |
| `reports_org_study_fk` | `(org, study_id) → studies(org, id)` bileşik FK + `ON UPDATE CASCADE` |
| `studies_org_id_uq` | Bileşik FK'nın hedefi olan benzersiz indeks |
| `backfillReportOrgs()` | Geçiş öncesi `org`'u boş satırları doldurur (idempotent) |

Sonuç: trigger atlatılsa bile **başka kurumun çalışmasına bağlı rapor satırı
yazılamaz** (Postgres `23503`). Test: `tests/tenant-integrity.test.ts`
(gerçek veritabanı; DB yoksa bölüm **ATLANDI** der).

**Kurulum notu:** `drizzle-kit push` şemada tanımlı olmayan kısıtları (bu FK ve
trigger dahil) düşürür. Bu yüzden kurulum süreç açılışında
(`src/instrumentation.ts` → `ensureTenantSchema`) yeniden yapılır. Yani doğru
sıra: **push/deploy → uygulamayı başlat → kontrol et**. Durum Yönetim → Sistem
sağlığı «Kurum bütünlüğü (şema)» satırında görünür; eksik ya da tutarsız satır
varsa **kritik** olarak işaretlenir, "okunamadı" ise uydurma değer yazılmaz.

## 3) Satır düzeyi güvenlik (RLS) — **yok**

Postgres RLS bilinçli olarak **uygulanmadı**. Sebep: RLS, her sorgunun
`SET LOCAL app.org` ile kapsamda çalışmasını gerektirir; bağlantı havuzu (pg
`Pool`) ve Next.js istek bağlamı bunu bugün taşımıyor, ayrıca tüm depolama
katmanı (onlarca modül, arka plan işleri) kapsam içine alınmadan açılırsa uygulama
**sessizce boş veri** döndürmeye başlar. Yarısı yapılmış RLS, RLS'sizlikten daha
tehlikelidir; bu yüzden açıkça yapılmadı.

RLS'ye geçiş için gereken iş (tahmini sıra):
1. `pool.on("acquire")` + `AsyncLocalStorage` ile her bağlantıda kapsam GUC'u,
2. tüm `studies`/`reports` sorgularının kapsam içinde çalıştığını doğrulayan test,
3. `FORCE ROW LEVEL SECURITY` + `USING/WITH CHECK` politikaları,
4. açılışta "kapsamsız sorgu" sayacı (fail-closed doğrulama).

## Bilinen diğer sınırlar

- `studies.studyUid` **global** benzersizdir: aynı StudyInstanceUID iki kurumda
  ayrı satır olamaz (`409`). Kurum bazlı benzersizlik, tüm `studyUid` aramalarının
  kurumla sınırlanmasını gerektirir (ayrı iş).
- Zamanlanmış sistem defteri/e-posta işleri sistem geneli çalışır (yönetici işi).
- Yedekler ve dosya deposu tek kurum alanı içindedir; yedekten tek kurum geri
  yükleme prosedürü kurumun işidir.
