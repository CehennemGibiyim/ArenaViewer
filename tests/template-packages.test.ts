/**
 * r-template — lisans beyanlı şablon paketi içe aktarma testleri.
 *
 * Test edilen asıl iddialar:
 *  1. **Fail-closed lisans kapısı:** RSNA/ACR paketi, geçerli beyan yoksa
 *     yüklenmez; «lisans gerekmez» beyanı lisanslı pakette kabul edilmez.
 *  2. **Depoda lisanslı içerik yok:** `templates.ts` ve paket doğrulayıcı RSNA/ACR
 *     metni taşımaz; test fixture'ı **kurgusaldır** (bunu da test ederiz).
 *  3. **Sessiz kayıp yok:** fazla satır, çakışan ad, boş gövde → satır numaralı
 *     hata; kırpma/atlama yok.
 *  4. **Köken izi:** her paket `id/source/version` taşır, dipnot üretilir.
 *
 * Dürüst sınır: bu testler *doğrulayıcıyı* sınar. Kurumun lisans sözleşmesinin
 * gerçekten var olduğunu doğrulayan bir mekanizma yoktur — beyan kaydedilir.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import {
  LICENSED_SOURCES,
  MAX_PACKAGE_ROWS,
  PACKAGE_ERROR_TEXT,
  TEMPLATE_SOURCES,
  comparePackage,
  isTemplateSource,
  normalizePackage,
  packageAttribution,
  packageLicenseGate,
  packageSummary,
  requiresTemplateLicense,
} from "../src/lib/templatePackages";
import { LICENSE_CLAIM_VERSION, type LicenseClaim } from "../src/lib/codeLicense";
import { SEED } from "../src/lib/templates";

let failed = 0;
const ok = (cond: boolean, msg: string) => {
  if (cond) console.log(`PASS ${msg}`);
  else { failed++; console.error(`FAIL ${msg}`); }
};

const root = path.resolve(__dirname, "..");
const fixtureRaw = JSON.parse(readFileSync(path.join(root, "tests/fixtures/templates/kurgusal-paket.json"), "utf8"));

const claim = (kind: LicenseClaim["kind"], by = "Test Kullanıcı"): LicenseClaim => ({
  kind, by, at: "2026-01-01T00:00:00.000Z", version: LICENSE_CLAIM_VERSION,
});

// ── 1. Kaynak tanımları ──
ok(TEMPLATE_SOURCES.length === 3, "üç kaynak tanımlı (RSNA / ACR / kurum)");
ok(isTemplateSource("rsna-radreport") && !isTemplateSource("bogus"), "kaynak doğrulaması");
ok(requiresTemplateLicense("rsna-radreport") && requiresTemplateLicense("acr"), "RSNA/ACR lisans gerektirir");
ok(!requiresTemplateLicense("institution"), "kurum seti lisans gerektirmez");
ok(LICENSED_SOURCES.length === 2, "lisanslı kaynak listesi iki elemanlı");

// ── 2. Lisans kapısı: fail-closed ──
ok(packageLicenseGate("rsna-radreport", null).ok === false, "beyan yoksa RSNA paketi reddedilir");
ok(packageLicenseGate("acr", undefined).ok === false, "beyan undefined ise ACR paketi reddedilir");
const noClaim = packageLicenseGate("rsna-radreport", null);
ok(!noClaim.ok && noClaim.code === "lisans-beyani-yok", "ret kodu lisans-beyani-yok");
ok(packageLicenseGate("rsna-radreport", claim("lisans-gerekmez")).ok === false, "«lisans gerekmez» beyanı lisanslı pakette kabul edilmez");
ok(packageLicenseGate("rsna-radreport", claim("snomed-uyelik")).ok === false, "SNOMED-only beyan RSNA paketini kapsamaz");
const radlex = packageLicenseGate("rsna-radreport", claim("radlex-rsna"));
ok(radlex.ok && radlex.claimed, "RadLex-RSNA beyanı RSNA paketini açar");
const both = packageLicenseGate("acr", claim("her-ikisi"));
ok(both.ok && both.claimed, "«her ikisi» beyanı ACR paketini açar");
const inst = packageLicenseGate("institution", null);
ok(inst.ok && !inst.claimed, "kurum seti beyansız yüklenir, beyan iddiası yok");
ok(radlex.ok && radlex.note.includes("Test Kullanıcı"), "kapı notu beyan edeni taşır");

// ── 3. Doğrulama: kurgusal fixture geçerli ──
const norm = normalizePackage(fixtureRaw);
ok(norm.ok, "kurgusal fixture geçerli");
if (norm.ok) {
  ok(norm.value.rows.length === 3, "üç satır korunur");
  ok(norm.value.source === "rsna-radreport", "kaynak taşınır");
  ok(norm.value.id === "TEST-PKG-KURGUSAL-1" && norm.value.version === "0.1-test", "kimlik + sürüm taşınır");
  ok(norm.value.rows[0].modality === "CT" && norm.value.rows[0].bodyPart === "BEYİN", "modalite/bölge büyük harfe normalize");
  ok(norm.value.rows[0].findings.includes("[KONUM]"), "yer tutucular korunur (kırpılmaz)");
}

// ── 4. Hata yolları: satır numaralı, sessiz kayıp yok ──
const clone = (patch: Record<string, unknown>) => ({ ...fixtureRaw, ...patch });
type Row = Record<string, unknown>;
const withRow = (patch: Row, idx = 0) => {
  const rows = fixtureRaw.rows.map((r: Row, i: number) => (i === idx ? { ...r, ...patch } : { ...r }));
  return clone({ rows });
};

const badSource = normalizePackage(clone({ source: "bogus" }));
ok(!badSource.ok && badSource.code === "kaynak-gecersiz", "geçersiz kaynak reddedilir");
const noId = normalizePackage(clone({ id: "   " }));
ok(!noId.ok && noId.code === "kimlik-bos", "boş kimlik reddedilir (izlenebilirlik)");
const noVer = normalizePackage(clone({ version: "" }));
ok(!noVer.ok && noVer.code === "surum-bos", "boş sürüm reddedilir");
const noRows = normalizePackage(clone({ rows: [] }));
ok(!noRows.ok && noRows.code === "satir-bos", "boş paket reddedilir");

const many: Row[] = Array.from({ length: MAX_PACKAGE_ROWS + 1 }, (_, i) => ({
  ...fixtureRaw.rows[0], name: `Satır ${i + 1}`,
}));
const tooMany = normalizePackage(clone({ rows: many }));
ok(!tooMany.ok && tooMany.code === "satir-siniri", `${MAX_PACKAGE_ROWS + 1} satır reddedilir (kırpma yok)`);
const atLimit = normalizePackage(clone({ rows: many.slice(0, MAX_PACKAGE_ROWS) }));
ok(atLimit.ok, `${MAX_PACKAGE_ROWS} satır kabul edilir (sınır dahil)`);

const noName = normalizePackage(withRow({ name: "" }));
ok(!noName.ok && noName.code === "ad-bos" && noName.row === 1, "boş ad → satır 1 hatası");
const noMod = normalizePackage(withRow({ modality: "  " }, 1));
ok(!noMod.ok && noMod.code === "modalite-bos" && noMod.row === 2, "boş modalite → satır 2 hatası");
const noPart = normalizePackage(withRow({ bodyPart: "" }, 2));
ok(!noPart.ok && noPart.code === "bolge-bos" && noPart.row === 3, "boş bölge → satır 3 hatası");
const emptyBody = normalizePackage(withRow({ findings: "", impression: "" }));
ok(!emptyBody.ok && emptyBody.code === "govde-bos", "findings+impression ikisi de boşsa reddedilir (tek başına impression yeter)");
const onlyImpression = normalizePackage(withRow({ findings: "" }));
ok(onlyImpression.ok, "yalnız izlenim dolu satır kabul edilir");
const longBody = normalizePackage(withRow({ findings: "x".repeat(2001) }));
ok(!longBody.ok && longBody.code === "govde-uzun", "2001 karakterlik gövde reddedilir (kırpılmaz)");
const exactBody = normalizePackage(withRow({ findings: "x".repeat(2000) }));
ok(exactBody.ok, "2000 karakterlik gövde kabul edilir");

// Türkçe yerel tekilleştirme
const dupRows = [fixtureRaw.rows[0], { ...fixtureRaw.rows[1], name: "test paketi — bt BEYİN temel" }];
const dup = normalizePackage(clone({ rows: dupRows }));
ok(!dup.ok && dup.code === "yinelenen-ad" && dup.row === 2, "Türkçe harf duyarsız yinelenen ad → satır 2");
// Paket satırını gerçek bir tohum adıyla eşleştir: çakışma yakalanmalı.
const seedName = SEED[0].name;
const clashRows = [{ ...fixtureRaw.rows[0], name: seedName }, ...fixtureRaw.rows.slice(1)];
const clash = normalizePackage(clone({ rows: clashRows }), SEED.map((s) => s.name));
ok(!clash.ok && clash.code === "tohum-cakismasi" && clash.row === 1, `kurumdaki tohum şablonla çakışan ad reddedilir («${seedName}»)`);
// Türkçe yerel harf duyarsızlığı tohumda da geçerli.
const clashCase = normalizePackage(clone({ rows: [{ ...fixtureRaw.rows[0], name: seedName.toLowerCase() }] }), SEED.map((s) => s.name));
ok(!clashCase.ok && clashCase.code === "tohum-cakismasi", "tohum çakışması Türkçe harf duyarsız");
const noClash = normalizePackage(fixtureRaw, ["Bambaşka Bir Şablon"]);
ok(noClash.ok, "çakışmayan mevcut adlarla geçer");

// ── 5. Karşılaştırma (yeniden içe aktarma görünürlüğü) ──
if (norm.ok) {
  const cmp = comparePackage(norm.value, [{ name: "test paketi — bt beyin temel" }]);
  ok(cmp.alreadyPresent.length === 1 && cmp.fresh.length === 2, "zaten var olan 1, yeni 2 satır");
  const cmpNone = comparePackage(norm.value, []);
  ok(cmpNone.fresh.length === 3 && cmpNone.alreadyPresent.length === 0, "boş kütüphanede hepsi yeni");
}

// ── 6. Özet ve dipnot ──
if (norm.ok) {
  const sum = packageSummary(norm.value);
  ok(sum.includes("3 şablon") && sum.includes("2 modalite") && sum.includes("2 bölge"), `özet doğru: ${sum}`);
  const attr = packageAttribution(norm.value, claim("radlex-rsna"));
  ok(attr.includes("RSNA RadReport") && attr.includes("TEST-PKG-KURGUSAL-1") && attr.includes("0.1-test"), "dipnot kaynak+kimlik+sürüm taşır");
  ok(attr.includes("lisans beyanı"), "dipnot lisans beyanını taşır");
  const attrInst = packageAttribution({ ...norm.value, source: "institution" }, null);
  ok(!attrInst.includes("lisans beyanı"), "kurum setinde beyan satırı yok");
}

// ── 7. Depoda lisanslı içerik OLMAMALI ──
const seedText = JSON.stringify(SEED);
ok(!/radreport/i.test(seedText), "tohum şablonlar RSNA RadReport adını/iddiasını taşımaz");
ok(!/©\s*(RSNA|ACR)/i.test(seedText), "tohumlarda RSNA/ACR telif satırı yok");
const fixtureText = readFileSync(path.join(root, "tests/fixtures/templates/kurgusal-paket.json"), "utf8");
ok(fixtureText.includes("Kurgusal") || fixtureText.includes("kurgusal"), "fixture kurgusal olduğunu metinde söyler");
ok(!/RSNA RadReport ©|© ACR/i.test(fixtureText), "fixture telifli içerik iddiası taşımaz");

// ── 8. Kaynak sözleşmeleri ──
const src = readFileSync(path.join(root, "src/lib/templatePackages.ts"), "utf8");
ok(src.includes("fail-closed"), "modül fail-closed kararını belgeler");
ok(src.includes("Kırpma") || src.includes("kırpma"), "kırpma yapılmadığı belgeli");
ok(!src.includes("RSNA RadReport şablonu: "), "modülde gömülü RSNA şablon metni yok");
ok(Object.keys(PACKAGE_ERROR_TEXT).length === 13, "13 hata kodu tanımlı ve metinli");
const pkgJson = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8"));
ok(typeof pkgJson.scripts["test:template-packages"] === "string", "test betiği package.json'da tanımlı");

// ── 9. Uç ve kütüphane entegrasyonu (kaynak sözleşmesi) ──
const apiSrc = readFileSync(path.join(root, "src/app/api/templates/packages/route.ts"), "utf8");
ok(apiSrc.includes("importPackage") && apiSrc.includes("loadPackages"), "uç depo katmanını kullanır");
ok(apiSrc.includes("WRITE_ROLES = [\"yonetici\"]"), "yazma yalnız yönetici");
ok(apiSrc.includes("lisans-beyani-yok") && apiSrc.includes("403"), "lisans beyanı yoksa 403");
ok(apiSrc.includes("rows: p.rows.length"), "GET paket başına yalnız satır SAYISINI döndürür");
ok(!/findings|impression/.test(apiSrc.split("export async function GET")[1]?.split("export async function POST")[0] ?? ""), "GET yanıtında şablon metni (findings/impression) yok");
const repo = readFileSync(path.join(root, "src/lib/server/templatePackageRepo.ts"), "utf8");
ok(repo.includes("template.package_import") && repo.includes("template.package_remove"), "denetim olayları tanımlı");
ok(!/rows\s*:\s*row\.rows/.test(repo.split("await audit")[1] ?? ""), "denetime şablon metni yazılmaz");
ok(repo.includes("replacedFrom"), "yeniden yükleme önceki zamanı saklar");
const tplRoute = readFileSync(path.join(root, "src/app/api/templates/route.ts"), "utf8");
ok(tplRoute.includes("loadPackages") && tplRoute.includes("packageId"), "şablon kütüphanesi paket satırlarını birleştirir");
ok(tplRoute.includes("id: nextId--") && tplRoute.includes("let nextId = -1"), "paket satırları negatif id alır (seri kimliğiyle çakışmaz)");
const panel = readFileSync(path.join(root, "src/components/TemplatePackagesPanel.tsx"), "utf8");
ok(panel.includes("Lisans beyanı") && panel.includes("requiresTemplateLicense"), "panel lisans kaynağında beyan ister");
ok(panel.includes("yazılım lisans sözleşmesini") || panel.includes("doğrulamaz"), "panel dürüst sınırı ekranda yazar");
const admin = readFileSync(path.join(root, "src/components/AdminPanel.tsx"), "utf8");
ok(admin.includes("TemplatePackagesPanel") && admin.includes('tab === "packages"'), "yönetim sekmesi bağlı");
const dock = readFileSync(path.join(root, "src/lib/helpDock.ts"), "utf8");
ok(dock.includes('id: "packages"') && dock.includes("yonetim-paketler"), "yardım sekmesi kaydı var");

console.log(failed === 0 ? "\ntemplate-packags: tüm assert geçti" : `\ntemplate-packags: ${failed} FAIL`);
if (failed) process.exit(1);
