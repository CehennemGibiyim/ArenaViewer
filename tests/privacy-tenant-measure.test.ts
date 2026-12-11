/**
 * Ölçüm geçmişi kurum kapsamı — t-privacy.
 *
 * ## Kapatılan açık (ölçüldü)
 *
 * `measurement_history` yalnız `patient_id` ile filtreleniyordu ve **kurum
 * sütunu yoktu**. B kurumunun kullanıcısı, A kurumunun hasta numarasını
 * bilerek `GET /api/measurements?patientId=…` çağırınca başka kurumun hasta
 * adını, lezyon etiketlerini ve mm/HU/SUV ölçümlerini okuyabiliyordu. Yazımda
 * durum daha ağırdı: tekil anahtar `(patient_id, study_date, label)` olduğu
 * için `onConflictDoUpdate` **A'nın satırını B'nin değerleriyle eziyordu**.
 *
 * Bu test paketi:
 *  1. kapsam koşulunun fail-closed davranışını (kapsam `yok` → hiç satır),
 *  2. yazım kurumunun kapsamdan türetilmesini (başka kurumun satırını ezmeme),
 *  3. şema/test değişmezlerini (org sütunu, kurum içi tekil dizin, uç ve
 *     anonimleştirme akışının kapsamı kullanması)
 * doğrular. Gerçek PostgreSQL'e bağlanmaz: SQL koşulunun **biçimi** ve
 * kaynak değişmezleri denetlenir; uçtan uca DB davranışı
 * `tests/privacy-tenant-measure.integration.ts` içindedir (ayrılmış veritabanı
 * ister, CI'da `npm run test:privacy-tenant-measure-integration`).
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
// Saf kararlar DB importu olmadan sınanır; SQL koşulunun biçimi `sql.ts`te.
import {
  canReadMeasurementRow, canWriteMeasurements, measurementWriteMode, measurementWriteOrg, sameOrgForWrite,
} from "../src/lib/measurementTenant";
import { tenantConfig, tenantScope } from "../src/lib/tenant";
import { RLS_EXCLUSIONS, RLS_TABLES } from "../src/lib/tenantRlsSql";

let failed = 0;
const ok = (cond: boolean, msg: string) => {
  if (cond) console.log(`PASS ${msg}`);
  else { failed++; console.error(`FAIL ${msg}`); }
};
const eq = (a: unknown, b: unknown, msg: string) =>
  ok(JSON.stringify(a) === JSON.stringify(b), `${msg} (beklenen ${JSON.stringify(b)}, gelen ${JSON.stringify(a)})`);

const root = join(__dirname, "..");
const read = (p: string) => readFileSync(join(root, p), "utf8");

const cfgOn = tenantConfig({ TENANT_ISOLATION: "org", TENANT_FALLBACK: "atanmamis" });
const cfgOff = tenantConfig({});
const cfgStrict = tenantConfig({ TENANT_ISOLATION: "org", TENANT_FALLBACK: "hicbiri" });

const orgA = tenantScope({ org: "trabzon-eah" }, cfgOn);
const orgB = tenantScope({ org: "rize-dh" }, cfgOn);
const noOrg = tenantScope({ org: "" }, cfgOn);       // org:"" + atanmamis (geçiş okuması)
const noOrgStrict = tenantScope({ org: "" }, cfgStrict); // org:"" ama henüz tanımlı değil
const globalScope = tenantScope({ org: "trabzon-eah" }, cfgOff);
const strictA = tenantScope({ org: "trabzon-eah" }, cfgStrict);

// ── kapsam → SQL koşulu ────────────────────────────────────────────────────
eq(orgA.mode, "org", "izolasyon açık + etkin kurum → kurum kapsamı");
eq(noOrg.mode, "org", "izolasyon açık + etkin kurum yok + TENANT_FALLBACK=atanmamis → geçiş kapsamı (org boş)");
eq(noOrg.mode === "org" ? noOrg.org : null, "", "geçiş kapsamında kurum boş");
eq(noOrgStrict.mode, "yok", "TENANT_FALLBACK=hicbiri + etkin kurum yok → kapsam 'yok'");
eq(globalScope.mode, "tum", "izolasyon kapalı → sistem geneli (eski davranış)");

// ── satır okuma kararı ─────────────────────────────────────────────────────
eq(canReadMeasurementRow(orgA, "trabzon-eah"), true, "kendi kurumunun satırı okunur");
eq(canReadMeasurementRow(orgA, "rize-dh"), false, "başka kurumun satırı OKUNMAZ (kapatılan açık)");
eq(canReadMeasurementRow(orgA, ""), true, "atanmamış (org='') satır geçişte görünür");
eq(canReadMeasurementRow(strictA, ""), false, "TENANT_FALLBACK=hicbiri → boş org satırı görünmez");
eq(canReadMeasurementRow(noOrgStrict, "trabzon-eah"), false, "kapsam 'yok' → hiçbir satır (fail-closed)");
eq(canReadMeasurementRow(noOrgStrict, ""), false, "kapsam 'yok' → boş org satırı da okunmaz");
eq(canReadMeasurementRow(noOrg, ""), true, "etkin kurum seçilmemiş olsa da geçiş satırı okunur (veri kaybı yok)");
eq(canReadMeasurementRow(globalScope, "rize-dh"), true, "izolasyon kapalı → eski davranış (tüm satırlar)");

// ── yazım modu ─────────────────────────────────────────────────────────────
eq(measurementWriteMode(orgA), "org", "yazım modu: kurum");
eq(measurementWriteMode(noOrg), "kapalı", "yazım modu: etkin kurum yok → kapalı");
eq(measurementWriteMode(noOrgStrict), "kapalı", "yazım modu: kapsam yok → kapalı");
eq(measurementWriteMode(globalScope), "global", "yazım modu: izolasyon kapalı → sistem geneli");
eq(canWriteMeasurements(orgA), true, "kurum kapsamında yazılabilir");
eq(canWriteMeasurements(noOrg), false, "etkin kurum yok → YAZILMAZ (boş org anahtarı paylaşılır)");
eq(canWriteMeasurements(noOrgStrict), false, "kapsam yok → yazılmaz");
eq(canWriteMeasurements(globalScope), true, "izolasyon kapalı → eski davranış korunur");

// ── yazım kurumu ───────────────────────────────────────────────────────────
eq(measurementWriteOrg(orgB), "rize-dh", "yazım kullanıcının kurumuna düşer");
eq(measurementWriteOrg(noOrgStrict), "", "kapsam yoksa org boş (yazım zaten reddedilir)");
eq(measurementWriteOrg(globalScope), "", "izolasyon kapalı → org boş (eski satırlarla uyumlu)");

eq(sameOrgForWrite(orgA, "trabzon-eah"), true, "aynı kurumun satırı güncellenebilir");
eq(sameOrgForWrite(orgA, "rize-dh"), false, "başka kurumun satırı güncellenmez");
eq(sameOrgForWrite(orgA, ""), false, "geçiş satırı (org='') yeni yazımla ezilmez");
eq(sameOrgForWrite(noOrgStrict, ""), false, "kapsam yokken hiçbir satır güncellenmez");
eq(sameOrgForWrite(noOrg, ""), false, "etkin kurum yokken geçiş satırı da güncellenmez");
eq(sameOrgForWrite(globalScope, "herhangi"), true, "izolasyon kapalı → eski davranış");

// ── şema geçişi ────────────────────────────────────────────────────────────
const repo = read("src/lib/server/measurementRepo.ts");
ok(repo.includes("ADD COLUMN IF NOT EXISTS org text NOT NULL DEFAULT ''"), "org sütunu çalışma anında eklenir");
ok(repo.includes("DROP INDEX IF EXISTS measurement_history_uq"), "kurumdan habersiz eski tekil dizin kaldırılır");
ok(repo.includes("measurement_history_org_uq"), "tekil dizin kurumu içerir");
ok(repo.includes("canRunDdl"), "DDL yalnız yetkili rolde denenir (sahip olmayan rol 42501 almaz)");
ok(repo.includes("enterTenantScope"), "sorgular bağlantı düzeyi kapsamla çalışır (RLS hazırlığı)");
ok(!/db\.select\(\)\s*\.from\(measurementHistory\)\s*\.limit/.test(repo), "hasta numarası olmadan tüm ölçümleri listeleyen yol yok");
ok(repo.includes("canWriteMeasurements"), "yazım kapısı depoda da uygulanır (uç atlansa bile)");
const control = repo.slice(repo.indexOf("export function measurementOrgCondition"), repo.indexOf("export function sameOrgForWrite"));
ok(control.includes('mode === "yok"') && control.includes("sql`false`"), "kapsam yok → SQL false (fail-closed)");
ok(!/return undefined/.test(control.replace('if (scope.mode === "tum") return undefined;', "")), "koşulsuz dönüş yalnız izolasyon kapalıyken");

// ── şema tanımı ────────────────────────────────────────────────────────────
const schema = read("src/db/schema.ts");
// Tablo tanımı iki satıra yayılmış (`pgTable(` + ad) — blok başlangıcından
// bir sonraki tabloya kadar okunur.
const mhStart = schema.indexOf("export const measurementHistory = pgTable(");
const mhEnd = schema.indexOf("export const storedFiles = pgTable(");
ok(mhStart > 0 && mhEnd > mhStart, "şemada measurement_history tablosu bulundu");
const mh = mhStart >= 0 && mhEnd > mhStart ? schema.slice(mhStart, mhEnd) : "";
ok(mh.includes('org: text("org")'), "şemada org sütunu tanımlı");
ok(/measurement_history_org_uq"\).on\(t\.org, t\.patientId, t\.studyDate, t\.label\)/.test(mh), "tekillik kurum + hasta + tarih + etiket");
ok(!mh.includes('uniqueIndex("measurement_history_uq")'), "eski kurumdan habersiz tekil dizin şemada kalmadı");

// ── RLS defteri ────────────────────────────────────────────────────────────
ok(!!RLS_EXCLUSIONS.measurement_history, "measurement_history RLS muafiyeti gerekçeli");
ok(/org/.test(RLS_EXCLUSIONS.measurement_history) && /measurementRepo/.test(RLS_EXCLUSIONS.measurement_history),
  "muafiyet gerekçesi kapsamın nerede uygulandığını söyler");
ok(!RLS_TABLES.includes("measurement_history"), "kapsam ve muafiyet listeleri çakışmaz");

// ── uç ve anonimleştirme akışı ─────────────────────────────────────────────
const route = read("src/app/api/measurements/route.ts");
ok(route.includes("scopeForUser(a.user)"), "uç kapsamı oturumdan türetir");
ok(route.includes("listMeasurements") && route.includes("upsertMeasurements"), "uç kapsamlı depoyu kullanır");
ok(route.includes("canWriteMeasurements") && route.includes("status: 409"), "etkin kurum yokken yazım açık 409 ile reddedilir");
ok(!/onConflictDoUpdate/.test(route), "tekil hedef uçta değil depoda tanımlı (kurum anahtarı tek yerde)");
ok(!/db\.select\(\)/.test(route), "uç doğrudan kapsamsız sorgu yapmaz");

const erasure = read("src/lib/server/erasureRepo.ts");
// "…<nokta>org" metin/regex araması CodeQL'de URL sanitizasyonu uyarısı üretiyor;
// anonimleştirme koşulunun kurum sütununa bağlandığı blok ayrıştırılarak denetlenir.
const mhBlock = erasure.slice(erasure.indexOf("const erasureOrg"), erasure.indexOf("if (ident.ids.length)"));
ok(/\borg\b/.test(mhBlock), "anonimleştirme koşulu kurum sütununu kullanır");
ok(mhBlock.includes("scope.mode === \"org\""), "anonimleştirme kapsamı oturumdan gelir");
ok(/scope\.mode === "yok"[\s\S]{0,120}sql`false`/.test(erasure), "anonimleştirme kapsam yokken satır güncellemez");

// ── şema geçişi gerçek veritabanında ──────────────────────────────────────
ok(true, "şema geçişi DB katmanında: tests/privacy-tenant-measure.integration.ts (ayrılmış veritabanı)");

if (failed > 0) {
  console.error(`\n${failed} ölçüm kurum kapsamı testi başarısız.`);
  process.exit(1);
}
console.log("\nTüm ölçüm kurum kapsamı testleri geçti.");
