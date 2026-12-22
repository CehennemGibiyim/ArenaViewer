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
trigger dahil) düşürür. Bu yüzden her `drizzle-kit push` sonrası **`npm run db:check`**
ile şema doğrulanır ve kurulum süreç açılışında
(`src/instrumentation.ts` → `ensureTenantSchema`) yeniden yapılır. Yani doğru
sıra: **push/deploy → `npm run db:check` → uygulamayı başlat → kontrol et**. Durum Yönetim → Sistem
sağlığı «Kurum bütünlüğü (şema)» satırında görünür; eksik ya da tutarsız satır
varsa **kritik** olarak işaretlenir, "okunamadı" ise uydurma değer yazılmaz.

## 3) Satır düzeyi güvenlik (RLS) — kuruldu, canlı dumanda kanıtlandı

> **Durum (2026-12):** politika artık **18 tabloda** kurulur — `org` sütunu taşıyan
> 12 tablo (`studies`, `reports`, `study_state`, `cohorts`, `dose_records`,
> `dose_drl_history`, `patient_aliases`, `lesion_registry`, `peer_conferences`,
> `study_label_vocabulary`, `org_preference_policies`) ve ebeveyn kimliğiyle
> bağlı 6 tablo (`report_versions`, `report_addenda`, `peer_reviews`,
> `peer_assignments`, `stored_files`, `study_label_events`). Kapsam dışı
> tablolar **gerekçeleriyle** listelenir (aşağıda §3.1). `FORCE` ile **sahip
> olmayan rolde** uçtan uca denendi (§6). Üretimde açmak için kalan tek koşul:
> `DATABASE_URL` rolünün tablo sahibi/süper kullanıcı **olmaması** (aşağıdaki tarif).

Postgres RLS, her sorgunun kapsamı bildiği bir bağlantıda çalışmayı gerektirir;
tüm depolama katmanı (onlarca modül, arka plan işleri) kapsam içine alınmadan
açılırsa uygulama **sessizce boş veri** döndürmeye başlar. Yarısı açılmış RLS,
RLS'sizlikten daha tehlikelidir. Bu yüzden sıra korundu: önce kapsam, sonra
politika, en son `FORCE`.

**Yapıldı (1. adım) — `src/lib/server/tenantContext.ts`:**
- Kapsam `AsyncLocalStorage` ile taşınır (`withTenantScope`).
- Havuzdan alınan her bağlantıya `app.org`, `app.mode`, `app.include_unassigned`
  yazılır; kapsam bir önceki sorguyla aynıysa tekrar yazılmaz, kapsam bitince
  **boş** yazılır → havuza dönen bağlantı bayat kurum taşımaz.
- Kapsam içinde/dışında çalışan sorgular **sayılır**; sayı Yönetim → Sistem
  sağlığı «Kurum kapsamı (bağlantı GUC'u)» satırında görünür. Kapsamsız sorgu
  varsa satır **uyarı**dır: RLS açılmadan önce bu sayı sıfıra inmeli.
- Kapsam içinde çalışan yollar: `studies`, `reports` (+ alt uçları), `analyze`,
  `multi-analyze`, `ingest/feed`, `shadow`, `pacs/stow`, `storage/*`, `state`,
  `notifications`, `triage-queue`, `ai/feedback`, `ai/performance`, `shares`
  (paylaşım öncesi satır düzeyi erişim), bakım uçları (`purge-drafts` /
  `encrypt-legacy`, `privacy/retention`).
- Ölçüm testi: `tests/tenant-guc.test.ts` (gerçek PostgreSQL; GUC değeri,
  temizlik, eşzamanlı isteklerde sızma olmaması, sayaçlar).
- Disiplin testi: `tests/tenant-scope-routes.test.ts` — kurum koşulu kullanan
  **her** `route.ts` kapsamı bağlama bildirmek zorunda (tek istisna
  `api/admin/[action]`, gerekçeli).

**Yapıldı (2. adım) — kapsamı bağlantıya bildirme:**
- Her uçta `authorize()` sonrası `enterTenantScope(scopeForUser(user))` çağrılır;
  `withTenantScope` yalnız **daraltmak** (ör. sistem metriği `mode: "tum"`) için.
- `authorize()` içine konmadı: oturum/üyelik sorguları da kapsam içine girip
  ölçümü şişiriyordu; kapsam iş sorgularından hemen önce bildirilir.
- **Sayacın ölçütü `unscopedTenant`:** yalnız `studies`/`reports` tablolarına
  kapsamsız dokunan sorgular. Genel `unscoped` sayısı yanıltıcıydı (oturum
  açılışı `users`/`user_sessions`/`user_memberships` kapsam dışıdır).
- **Bulunan gerçek hata (canlı ölçüm):** `withTenantScope(scope, () => db.execute(…))`
  biçimi sessizce **kapsamsız** koşuyordu — drizzle'ın sorgu nesnesi tembeldir,
  gerçek `pool.query` çağrısı `await`in kaydettiği `.then` içinde, yani kapsamın
  dışında başlıyordu. `withTenantScope` artık `await`i kapsamın **içinde** yapar;
  regresyon testi `tests/tenant-guc.test.ts` içinde.
- **Bulunan gerçek sızıntı:** `GET /api/ai/feedback` ve `GET /api/ai/performance`
  tüm kurumların raporlarını okuyordu (radyolog/yönetici rolüyle) → ikisi de
  `reportsScopeCondition(scope)` ile süzülür. `POST /api/shares` ise **herhangi**
  bir rapor kimliği için bağlantı üretebiliyordu → paylaşım öncesi
  `reportAccessFor` (satır düzeyi + kurum) denetimi; erişilemeyen rapor 404.
- Sistem geneli okumalar (metrik sayımları, şema bütünlüğü) kapsamsız değil,
  **açıkça** `mode: "tum"` ile çalışır.
- Canlı ölçüm (`next dev`, 5 uç × 5 tur + `metrics` + `ai/*`): sonuç
  `unscopedTenant: 0`, panel satırı **ok**: "kurum tablolarında kapsamsız yok".
  Teşhis için `TENANT_GUC_DEBUG=1` kapsamsız kalan sorgunun metnini günlüğe yazar.

**Bulunan tuzak (canlı sunucuda ölçüldü):** Next.js/Turbopack modülleri rota
demeti başına ayrı örnekleyebiliyor. `AsyncLocalStorage`, havuz kancası ve
sayaçlar modül kapsamında tutulduğunda kapsam **bir demette yazılıp başka
demette okunamıyor** (birim testleri bunu görmez: tek modül örneği vardır).
Canlı `next dev` sunucusunda `current_setting('app.org')` boş dönüyordu.
Çözüm: paylaşılan durum `globalThis.__avTenantCtx` üzerinde (havuzun
`globalForDb` deseniyle aynı) ve panelde **canlı sonda** var — sistem sağlığı
her istekte kapsamı yazıp `current_setting('app.org')` ile geri okuyor;
okunamazsa satır "sonda başarısız" der, "kurulu" demez.

**Yapıldı (3. adım) — RLS politikası (`src/lib/server/tenantRls.ts`):**
- Politika (`arena_tenant_scope`, `studies` + `reports`):
  `app.mode='tum'` → tüm satırlar; `app.mode='org'` → `org = app.org`
  (veya `include_unassigned='on'` ise `org = ''`); **kapsam yazılmadıysa hiçbir
  satır görünmez**. `WITH CHECK` aynı koşuldur → başka kurum adına yazma da
  reddedilir (`42501`).
- Bayrak: `TENANT_RLS` — boş/kapalı (varsayılan) · `on` (politika) · `force`
  (politika + `FORCE ROW LEVEL SECURITY`). Kapalıyken **hiçbir şey yapılmaz**;
  var olan politika da silinmez (yarı yolda geri almak veriyi görünmez kılar).
- Açılışta kurulur (`src/instrumentation.ts`), panelde «Satır düzeyi güvenlik
  (RLS)» satırı olarak görünür. Satır **politika yokken "ok" demez**: "kapalı —
  garanti uygulama katmanında" der. Politika var ama bağlantı rolü atlıyorsa
  (süper kullanıcı / FORCE'suz tablo sahibi) bunu da açıkça **uyarı** yazar.
- Kanıt: `tests/tenant-rls.test.ts` — gerçek PostgreSQL, **sahip olmayan** bir
  rolle, tek işlemde (sonunda `ROLLBACK`): kapsamsız sorgu boş, `org=A` yalnız
  A, atanmamış bayrağı çalışıyor, `mode=tum` sistem geneli, A kapsamında B'ye
  yazma `42501`. Test politikayı kalıcı açmaz.

**Canlı kanıt (aynı veritabanı, iki bağlantı):**

| Bağlantı | `/api/studies` | Panel «RLS» satırı |
|---|---|---|
| `postgres` (süper kullanıcı) | 2 satır (RLS-A + RLS-B) | **uyarı**: "politika var ama bağlantı rolü atlıyor (postgres, süper kullanıcı)" |
| `arena_app_rls` (sahip değil) + FORCE | **`[]`** — A/B satırları görünmedi | **ok**: "etkin (FORCE, rol: arena_app_rls)" |

Aynı koşuda kapsam sayacı `unscopedTenant: 0` kaldı: yani uygulama yolları
kapsamı bildirmeye devam ediyor, politika da bunu veritabanında zorluyor.

**Uçtan uca kanıt — `tests/tenant-rls-e2e.test.ts`:** gerçek rota işleyicisi
(`GET /api/studies`) + gerçek oturum çerezi + **sahip olmayan** uygulama rolü +
`TENANT_RLS=force`. Kurulum sahip rolle yapılır; sonunda politika/rol/satırlar
temizlenir. Sonuç:
- A hekiminin yanıtı yalnız **kendi** kurumunun çalışmasını içerir, B'nin ki
  yalnız kendininkini (uygulama filtresi **ve** RLS birlikte),
- hiç istek yapılmadan önceki kapsamsız doğrudan sorgu **boş** (fail-closed),
- politika o an kapatılınca aynı bağlantı 3 satır görür → farkı **gerçekten RLS**
  yaratıyor (ölçüm yanılsaması değil),
- `unscopedTenant: 0` — uçlar kapsamı bildirmeye devam ediyor.

**Yazma yolu — `tests/tenant-rls-write-e2e.test.ts`:** `TENANT_RLS=force` +
`TENANT_FALLBACK=hicbiri` (en zor durum: `org=''` satır yazmak bile serbest
değil), sahip olmayan uygulama rolu, gerçek `POST /api/studies` ve
`POST /api/reports` işleyicileri:
- A hekimi çalışma oluşturur → satır **doğrudan A kurumuyla** doğar,
- A hekimi o rapor taslağını yazar → raporun kurumu tetikleyiciyle A,
- B hekimi A'nın çalışmasına yazamaz (**409**, satır oluşmaz),
- A kapsamında başka kurum adına `INSERT` → **42501**,
- yazma sonrası okuma hâlâ yalnız kendi kurumunu gösterir.

Bu test üç gerçek hata ortaya çıkardı (hepsi düzeltildi):
1. **"Boş yaz, sonra sahiplen" akışı RLS'e takılıyordu.** `upsertStudy` artık
   kurumu **doğrudan** yazar (`upsertStudy(meta, source, org)`); var olan satırın
   kurumu değişmez, yalnız boşsa doldurulur.
2. **İstek yolunda DDL.** `ensureTenantSchema`, `ensureMembershipSchema`,
   `audit` trigger'ı ve gizlilik indeksleri her istekte `CREATE ... IF NOT
   EXISTS` deniyordu; sahip olmayan rolde bu **yine** `42501` veriyor ve modüller
   "şema yok" sanıyordu (çalışma yazımı 409 → sonraki istek 401; etkin kurum
   boşalması). Artık önce ölçülür (`information_schema` / `to_regclass`) ya da
   yetki sorulur (`canRunDdl()`, `src/lib/server/schemaDdl.ts`). **DDL migration/
   sahip rolün işidir**, istek yolunun değil.
3. **Global `study_uid` benzersizliği RLS altında 500'e dönüşüyordu.** RLS
   başka kurumun satırını gizlediği için çakışma okumayla saptanamaz; tek sinyal
   unique ihlalidir → `StudyUidTakenError` → rota **409** döner (ham 500 değil).

**İstek yolundaki DDL borcu KAPANDI (11 modül):** `auditDeliveryRepo`,
`batchImportRepo`, `cstoreRepo`, `dimseRepo`, `resultRepo`, `stowQueueRepo`,
`ssoSchema`, `erasureSchema`, `emailIdentityRepo`, `ldapSchema`, `adtRepo` ve
ayrıca `privacyRepo` — hepsi artık DDL'den **önce** `canRunDdl()` soruyor
(`src/lib/server/schemaDdl.ts`). Uygulama rolu tablo sahibi değilse DDL
denenmez, şema kurulu varsayılır; istek yolu kilitlenmez.

İki test bunu iki yandan korur:
- `tests/schema-ddl-guard.test.ts` — statik disiplin: istek yolunda DDL
  çalıştıran her modül guard içermek zorunda. `BILINEN_BORC` listesi **boş**;
  yeni bir modül sessizce eklenemez (test kırmızı olur).
- `tests/schema-ddl-nonowner.test.ts` — davranış: gerçek bir **sahip olmayan**
  rolle tüm `ensure*` fonksiyonları çağrılır; hiçbiri istisna atmaz,
  `canRunDdl()` `false` der, `audit()` yazabilir, `ensureLdapColumn()` `true`
  döner.

**Dürüst sonuç (yeni sınır):** DDL atlandığında tablonun **migration ile
kurulu** olması gerekir. `drizzle-kit push` bu tabloların çoğunu kapsar
(`audit_delivery`, `stow_queue`, `cstore_queue`, `pacs_retrieval_jobs`,
`batch_import_queue`, `his_results`, `erasure_requests`, `user_memberships`);
`legacy_patient_ids` ise yalnız ADT birleştirmede isteğe bağlı açılır — sahip
olmayan rolde açılamaz, bu durumda birleştirme **yine uygulanır** ve yanıt
"legacy_patient_ids yazılamadı" diye açıkça söyler (sessiz kayıp yok).

**Bu ölçümde bulunan gerçek hata:** `ensureMembershipSchema()` her çağrıda
`CREATE TABLE IF NOT EXISTS` / `ALTER TABLE ... IF NOT EXISTS` deniyordu; tablo
sahibi olmayan rolde bunlar **yine de** `42501` veriyor ve üyelik şeması "yok"
sayılıyordu. Sonuç: etkin kurum boşalıyor, sıkı modda **herkes hiçbir şey
göremiyordu** (fail-closed ama yanlış nedenle). Düzeltme: önce `to_regclass`
+ `information_schema` ile ölçülür, şema zaten kuruluysa DDL hiç denenmez.

**Dürüst sınır (canlı ölçümde görüldü):** uygulama rolu tablo sahibi olmadığı
için açılışta şema/RLS DDL'i çalışmaz — günlük `yetersiz yetki (42501)` yazar.
Kurulum (DDL) **sahip rolle bir kez** yapılmalı, uygulama sonra ayrı rolle
bağlanmalı. Bu iki rol ayrımı belgelenmeden `TENANT_RLS=force` açılmamalı.

**Otomatikleştirildi — `npm run db:rls` (`scripts/rls-setup.ts`):**
- Politikayı **sahip/süper kullanıcı** bağlantısıyla kurar (`DATABASE_URL_OWNER`),
  ardından **uygulama rolünü** (`TENANT_APP_ROLE` ya da `DATABASE_URL`den) denetler.
- `db:rls:check` yalnız denetler, `db:rls:drop` politikayı kaldırır.
- Çıkış kodu dürüst: `0` etkin, `1` **etkin değil** (politika eksik ya da uygulama
  rolü süper/sahip olduğu için atlıyor), `2` yetki/yapılandırma hatası.
  "Kurdum" demek için süper kullanıcıyla çalıştırmak yetmez; betik bunu söyler.
- SQL tek kaynaktan gelir: `src/lib/tenantRlsSql.ts` (saf; sunucu modülü, betik ve
  testler **aynı** metni kullanır — ayrışma sessizce olmaz).

**Üretimde açma tarifi:**
```sql
-- 1) Sahip rolle bir kez: TENANT_RLS=force ile uygulamayı başlatın (DDL yazılır).
-- 2) Uygulama rolü (sahip DEĞİL):
CREATE ROLE arena_app LOGIN PASSWORD '...';
GRANT USAGE ON SCHEMA public TO arena_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO arena_app;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO arena_app;
-- 3) DATABASE_URL=postgresql://arena_app:... ve TENANT_RLS=force
-- 4) Panelde «Satır düzeyi güvenlik (RLS)» satırı "ok" olmalı.
```

**Yapıldı (4. adım) — kapsam genişletme: tüm kurum tabloları.**

RLS önceden yalnız üç tabloyu koruyordu; depolama katmanının geri kalanı
(`dose_records`, `cohorts`, `lesion_registry`, `share`-dışı rapor alt tabloları,
dosya deposu…) uygulama filtresine bağlıydı. Bu adımda:

| Aile | Tablolar | Politika |
|---|---|---|
| `org` sütunlu | `cohorts`, `dose_drl_history`, `dose_records`, `lesion_registry`, `org_preference_policies`, `patient_aliases`, `peer_conferences`, `reports`, `studies`, `study_label_vocabulary`, `study_state` | `org = current_setting('app.org')` |
| Ebeveyn kimliğiyle | `peer_assignments`, `peer_reviews`, `report_addenda`, `report_versions` (→ `reports.id`), `stored_files`, `study_label_events` (→ `studies.id`) | `EXISTS (SELECT 1 FROM <ebeveyn> p WHERE p.id = <tablo>.<fk> AND p.org = …)` |
| Kapsam dışı (gerekçeli) | `user_memberships` (auth çıkmaz sokağı), `share_links` (jetonla kapsamsız erişim), `notifications`/`shadow_findings`/`ai_model_runs`/`his_results` (`study_uid` kurumlar arası benzersiz değil), kuyruklar/`audit_*` (sistem geneli iş) | — |

- **Neden ebeveyn kimliği:** `studies.id`/`reports.id` benzersizdir; `study_uid`
  ise iki kurumda meşru olarak aynı olabilir, bu yüzden satır sahipliği için
  kullanılamaz.
- **Şema bekçisi:** `tests/tenant-rls.test.ts` `src/db/schema.ts`'i tarar; `org`
  sütunu taşıyan **her** tablo ya kapsamda ya da gerekçeli muafiyet listesinde
  olmalı. Yeni bir kurum tablosu sessizce RLS dışında kalamaz.
- **Kapsamı bildirmeyen uç kalmadı:** kapsam girişi eklenen uçlar — tüm `dose/*`
  (12), `reports/peer-conferences*` (3), `reports/[id]/peer-reviews`,
  `reports/peer-stats`, `admin/study-labels`, `profile/preferences`,
  `storage/file/[id]`, `studies/[id]`. Sistem geneli iki yedek ucu
  (`admin/backup`, `admin/backup/drill`) kapsamı **açıkça `tum`** bildirir —
  yoksa RLS altında sessizce **boş yedek** üretirlerdi.
- **Disiplin testi genişledi:** `tests/tenant-scope-routes.test.ts` artık RLS
  kapsamındaki depolardan birini (`doseRecordRepo`, `cohortRepo`, `lesionRepo`…)
  içe aktaran her ucun kapsam bildirmesini de zorlar (27 uç).
- **Çalışma anında açılan tablolar:** `CREATE TABLE IF NOT EXISTS` ile sonradan
  oluşan tablo politikasız kalabilir; `ensureTenantRls` var olmayanları
  **atlar ve bildirir** (`missing`), panel açıldığında ve `npm run db:rls` ile
  yeniden kurulur. Panel satırı kapsamı `etkin (18/18 tablo, FORCE, rol: …)` ya
  da `… tablo henüz yok` diye yazar.
- **Kanıt:** `tests/tenant-rls.test.ts` gerçek PostgreSQL'de yalnız `studies`/
  `reports` değil **`cohorts` (org sütunlu)** ve **`stored_files` (çocuk tablo)**
  için de ölçer: kapsamsız sorgu boş, `org=A` yalnız A, `mode=tum` tümü, B'nin
  çalışmasına dosya yazma **42501**.

**Kalan adım (üretimde açmak için):**
1. ✅ bağlantı başına kapsam GUC'u + kapsamsız sorgu sayacı,
2. ✅ kalan uçların kapsamı bağlama bildirmesi (`unscopedTenant` sıfır),
3. ✅ politika + `WITH CHECK` + FORCE seçeneği (yukarıda),
4. ✅ uygulamayı **tablo sahibi olmayan** rolle bağlama + uçtan uca kanıt
   (`db:rls` betiği, `tenant-rls-e2e` testi). Üretimde son adım: `DATABASE_URL`
   ayrı rol, `TENANT_RLS=force`, panelde «Satır düzeyi güvenlik (RLS)» = **ok**.
   `postgres` süper kullanıcısıyla bu **yapılamaz** (RLS'i atlar) — panel bunu
   uyarı olarak yazar, gizlemez.

## 4) Kurum bazlı UID benzersizliği — `(org, study_uid)`

Aynı **StudyInstanceUID** iki kurumda **meşru olarak** bulunabilir: ortak PACS,
ikinci görüş için aynı incelemenin iki kurumda ayrı okunması, HBYS köprüleri.
Eskiden `studies.study_uid` **global** benzersizdi; ikinci kurumun kaydı
`23505` ile düşüyor, rota bunu `409`a çeviriyordu (RLS açıkken çakışan satır
görünmediği için okumayla da saptanamıyordu).

Bugünkü kural:

| Katman | Davranış |
|---|---|
| Şema | `UNIQUE (org, study_uid)` — `studies_org_uid_uq`; global `%study_uid%` benzersizliği **yok** |
| `upsertStudy(m, source, org)` | Önce **kendi kurumunda** arar; varsa günceller, yoksa kurumu **baştan** yazar. Eski (`org=''`) satır aynı UID'i taşıyorsa **yerinde** sahiplenilir. Dolu kurum sessizce değişmez |
| Çakışma | Yalnız **aynı kurumda** ikinci satır → `23505` → `StudyUidTakenError` → rota `409` ("bu kurumda zaten kayıtlı") |
| Erişim kararı | `studyOrgLookupByUid` artık **tüm** kurumları getirir (`orgs`); `canAccessStudyLookup` "kapsamımdaki **herhangi biri**" ise izin verir |
| Alım uçları (DICOMweb, HBYS) | Satır **doğrudan** `INGEST_ORG` ile yazılır; başka kurumun meta verisi ezilmez. Kurum okunamazsa **yazılmaz** (fail-closed, `503`) |
| Rapor ucu | Başka kurumda aynı UID olması artık ret nedeni değil; rapor **kendi kurumunun** çalışma satırına bağlanır |

**Geçiş (var olan kurulum).** Sahip rolle bir kez:

```bash
npm run db:migrate:org-uid     # idempotent; (org, study_uid) çakışması varsa HİÇBİR ŞEY değiştirmez, çakışanları listeler
```

Betik global benzersizliği kaldırır ve `studies_org_uid_uq` indeksini kurar.
Mevcut veride kurum içi yinelenen UID varsa durur ve satırları yazar (sessizce
veri silmez). Yeni kurulumda şema zaten `drizzle-kit push` ile bu hâlde gelir.

**Kanıt.** `tests/tenant-org-uid.test.ts` (14 kontrol: iki kurumda aynı UID,
aynı kurumda red, `orgs` ile erişim kararı, eski satırın yerinde sahiplenilmesi)
ve `tests/tenant-rls-write-e2e.test.ts` (gerçek rota + sahip olmayan rol:
A ve B aynı UID ile **ayrı** satır açar, A'nın satırına B raporu yazılmaz).

## 5) `study_state` (ek açıklama / anahtar kesit) de kurum kapsamlı

`studies` kurum bazlı olunca ek açıklama tablosu da olmak zorundaydı: aynı
UID + seri iki kurumda **ayrı** ölçüm/anahtar kesit kümesi taşır.

| Katman | Davranış |
|---|---|
| Şema | `study_state.org` + `UNIQUE (org, study_uid, series_key)` (`study_state_org_uq`) |
| Yazma (`PUT /api/state`) | Kurum **baştan** yazılır (`ingestOrg`), çakışma hedefi `(org, uid, series)`; başka kurumun çalışmasına yazma zaten 404 |
| Okuma (`GET /api/state`) | Kapsam `org` ise satır **kurumla süzülür** (`includeUnassigned` açıksa `org=''` eski satırlar da). RLS kapalıyken de geçerli |
| Seriden KO/PR (`pacs/stow`) | Aynı süzgeç: yalnız etkin kurumun anahtar kesitleri/pencere ayarları gönderilir |
| RLS | `study_state` da `arena_tenant_scope` politikasına dahil (`RLS_TABLES`: studies, reports, study_state) — `FORCE` ile |

**Geçiş.** `npm run db:migrate:org-uid` artık iki işi yapar: `studies` anahtarı
ve `study_state` sütunu/anahtarı. Eski `study_state` satırları **yalnız tek
anlamlı eşleşmede** çalışmadan türetilir (`count(distinct org) = 1`); aynı UID
birden çok kurumdaysa satır `org=''` (atanmamış) kalır ve betik kaç satır
kaldığını söyler — sessizce yanlış kuruma bağlanmaz. `db:rls` bu göç
çalıştırılmadan `org` sütunu eksikse **açık hatayla durur**.

**Kanıt.** `tests/tenant-rls-write-e2e.test.ts` (gerçek rota, gerçek oturum,
sahip olmayan rol, `FORCE`): A ve B aynı UID + seri için ayrı `study_state`
satırı yazar (200/200), her biri **kendi** ek açıklamasını okur.

## 6) Üretim tarifi ve canlı duman (FORCE + sahip olmayan rol)

Ölçülen tarif — uygulama rolü **tablo sahibi değil**, politikalar `FORCE`:

```sql
-- sahip rolle bir kez (ör. postgres)
CREATE ROLE arena_app LOGIN PASSWORD '…';
GRANT USAGE ON SCHEMA public TO arena_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO arena_app;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO arena_app;
```

Tek komutlu kurulum bunu **hazır** getirir: `docker compose` → `db-init` (rol) →
`migrate` (`drizzle-kit push` + `npm run db:check` + `db:rls` + denetim) → `app` (`AUTH_MODE=hesap`, `TENANT_RLS=force`,
`RLS_STRICT_START=1`); denetim kırılırsa uygulama başlamaz (`docker-compose.yml`,
`docs/KURULUM_VE_KULLANIM.md` §3.4). Elle kurulumda:

```bash
DATABASE_URL=postgresql://postgres:…  npm run db:migrate:org-uid   # şema (org anahtarları)
DATABASE_URL=postgresql://postgres:…  TENANT_RLS=force npm run db:rls
DATABASE_URL=postgresql://arena_app:… TENANT_RLS=force npm run db:rls:check   # 0 = etkin
# uygulama:
DATABASE_URL=postgresql://arena_app:… TENANT_RLS=force TENANT_ISOLATION=org TENANT_FALLBACK=hicbiri npm start
```

**Canlı duman (2026-12, gerçek sunucu, iki kurum):**

| Adım | Sonuç |
|---|---|
| `db:rls:check` (arena_app) | üç tabloda `politika=var force=evet` → **RLS etkin** |
| sağlık paneli | `tenant-rls: ok — etkin (FORCE, rol: arena_app)` |
| hekim (org A) çalışma oluştur | `POST /api/studies` → 200, `{id, created:true}` |
| çalışma listesi | `GET /api/studies` → 200, satır görünür |
| seri durumu yaz/oku | `PUT`/`GET /api/state` → 200, ek açıklama + anahtar kesit döndü |
| rapor taslağı | `POST /api/reports` → 200, `status: taslak` |
| **onay (imza)** | `POST /api/reports` (`action: approve`) → 200, SHA-256 `contentHash` + imza meta |
| kapsamsız bağlantı (arena_app) | `studies`/`reports`/`study_state` → **0 satır** |
| kapsam A | `studies` 1, `study_state` 1 |
| kapsam A iken başka kurum adına `INSERT` | **42501** |
| kapsam B | `studies` **0** (A'nın satırı görünmez) |

> **Dikkat (operasyon):** `tests/tenant-rls*.test.ts` sonunda politikaları
> **kaldırır** (`NO FORCE`, politika düşürme). Testleri kurum veritabanına karşı
> çalıştırdıysanız `TENANT_RLS=force npm run db:rls` ile politikayı yeniden
> kurun; `db:rls:check` çıkış kodu bunu yakalar.

## 7) Açılış rol denetimi ve sistem işlerinin kapsamı

RLS'in sessizce kaybolduğu iki yol vardır; ikisi de kod tarafında kapatıldı.

**(a) Yanlış rolle bağlanmak.** `TENANT_RLS=force` tek başına yetmez: bağlantı
rolü süper kullanıcı ya da `BYPASSRLS` ise Postgres politikayı **her zaman
atlar** — uygulama çalışır, izolasyon yoktur. Açılışta `startupGuard` rolü ölçer
(`current_user`, `rolsuper`, `rolbypassrls`, tablo sahipliği, `relforcerowsecurity`)
ve karar verir:

| Durum | Önem | Not |
|---|---|---|
| `force` + sahip olmayan, ayrıcalıksız rol | **ok** | üretim hedefi |
| `force` + süper kullanıcı | **kritik** | "RLS her zaman atlanır" |
| `force` + `BYPASSRLS` | **kritik** | aynı sonuç |
| `force` + FORCE yok + **tablo sahibi** rol | **kritik** | sahip politikayı atlar |
| `force` + FORCE yok + sahip **olmayan** rol | ok (uyarı metni) | Postgres'te FORCE yalnız sahibi bağlar; rol yine politikaya tabidir |
| `TENANT_RLS` kapalı | bilgi | `bypassed:true` ile bildirilir |
| `on` + sahip rol | uyarı | sahip FORCE'suz satırları görür |
| rol okunamaz | uyarı | denetim yapılamadı |

Karar `/api/admin/health` içinde `tenant-rls` satırına yansır. **`RLS_STRICT_START=1`**
verilirse `ok` dışındaki her durum sürecin açılışını reddeder (rol okunamazsa da):
koru korumasız çalışmak yerine açık hata tercih edilir.

**(b) Zamanlanmış işlerin körleşmesi.** `closeLoopSweep` (kapanış döngüsü),
`closureLedger` (kapanış defteri), `keyRotationRun` (anahtar rotasyonu taraması ve
yazması) ve `auditArchive` gibi istek dışı işler `studies`/`reports`/`study_state`
okur. Kapsam bildirmezlerse FORCE altında **0 satır** görürler: hata yok, iş de yok
(sessiz kayıp). Bu işler açıkça `systemTenantScope()` (`{mode:"tum"}`) ile
`withTenantScope` içinde çalışır — kapsam **istekten türetilmez**, HTTP rotaları
kapsamı yalnız oturumdan alır. `tests/tenant-system-jobs.test.ts` bunu gerçek
Postgres + sahip olmayan rolde doğrular:

| Kontrol | Beklenen |
|---|---|
| kapsamsız ham `select count(*) from studies` | **0** (RLS etkin) |
| kapanış defteri (sistem işi) | iki kurumun bildirimi de görünür |
| aynı defter, kullanıcı kapsamı A | yalnız A'nın bildirimi |
| anahtar rotasyonu taraması (sistem işi) | iki kurumun çalışmaları da taranır |

**Canlı duman (2026-12, `next start`, arena_app + `TENANT_RLS=force`, iki kurum `fs-a`/`fs-b`,
her kurumda 1 çalışma + 1 rapor + 1 üç günlük açık bildirim):**

| Cron ucu (Bearer `CRON_SECRET`) | Yanıt | Anlamı |
|---|---|---|
| `POST /api/notifications/sweep` | `scanned: 2, overdue: 2, escalated: 2` | iki kurumun bildirimi de görüldü ve eskale edildi (kapsamsız olsa `scanned: 0`) |
| `POST /api/audit/archive/sweep` | `enabled: true, archived: 6`, manifest + HMAC imza, `purge: "istendi-ama-engellendi"` | 30 günden eski denetim satırları şifreli arşive yazıldı, canlı tablodan silme reddedildi |
| `POST /api/admin/keyring/rotate-sweep` | `written: 8, remaining: 0, percent: 100, currentKid: 1690bca2` | iki kurumun 4'er şifreli alanı yeni anahtara taşındı; DB'de her iki kurumun `patient_name` değeri `enc:v2:1690bca2:` ile başlıyor |
| açılış günlüğü | `[db-role] arena_app: RLS zorlanıyor (FORCE, atlayan yetki yok)` | rol denetimi canlıda çalıştı |
| sağlık paneli | `tenant-scope: ok (kapsamsız yok)`, `tenant-rls: ok — etkin (FORCE, rol: arena_app)` | sistem işleri kapsamsız sorgu bırakmadı |

**Yedek betiği** de aynı tuzağa karşı korumalıdır: `scripts/backup-run.mjs`
`assertBackupRole()` ile rolü ölçer; RLS açıkken süper kullanıcı/BYPASSRLS olmayan
rolle döküm alırsa **durur** (döküm eksik olurdu). Bilinçli istisna:
`BACKUP_ALLOW_RLS_DUMP=1`. Ayrıntı: `docs/YEDEK_VE_DR.md`.

## Bilinen diğer sınırlar

- Zamanlanmış sistem defteri/e-posta işleri sistem geneli çalışır (yönetici işi);
  RLS altında bu işler `systemTenantScope()` ile açıkça kapsam açtığından körleşmez
  (§7b). Kapsam açmayı unutan yeni bir arka plan işi eklenirse FORCE altında sessizce
  0 satır görür — bu yüzden yeni işler `tests/tenant-system-jobs.test.ts` desenine göre
  test edilmelidir.
- Yedekler ve dosya deposu tek kurum alanı içindedir; yedekten tek kurum geri
  yükleme prosedürü kurumun işidir.
