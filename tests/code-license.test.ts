/**
 * c-sr-tid1500 — lisans kapısı testi.
 *
 * Kilitlenen davranış: **beyansız SCT/RID yüklenmez**, beyan dosyayla çelişemez,
 * metin sürümü eskimiş beyan geçerli sayılmaz, rapor dipnotu her tür için üretilir.
 * Ayrıca tarayıcı istemcisinin (codeTableClient) kayıtlı tabloyu beyansız
 * kullanmadığını kaynak denetimiyle doğrular.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import {
  licenseGate, requiresLicense, claimNote, claimSummary, LICENSE_KINDS,
  LICENSE_CLAIM_VERSION, type LicenseClaim,
} from "../src/lib/codeLicense";

let failed = 0;
const ok = (cond: boolean, msg: string) => {
  if (cond) console.log(`PASS ${msg}`);
  else { failed++; console.error(`FAIL ${msg}`); }
};

const claim = (kind: LicenseClaim["kind"], version = LICENSE_CLAIM_VERSION): LicenseClaim =>
  ({ kind, by: "dr.test", at: "2026-12-10T09:00:00.000Z", version });

// ── 1. Beyan şartı ──
ok(requiresLicense(["SCT", "DCM"]), "SCT içeren dosya lisans şartı doğurur");
ok(requiresLicense(["RID"]), "RID içeren dosya lisans şartı doğurur");
ok(!requiresLicense(["99ATIKVIEWER", "DCM", "LN", "UCUM"]), "özel/kamu şemaları lisans şartı doğurmaz");

// ── 2. Beyansız yükleme reddedilir ──
const noClaim = licenseGate(["SCT"], null);
ok(noClaim.ok === false, "beyansız SCT dosyası reddedilir");
if (!noClaim.ok) {
  ok(noClaim.reason.includes("kurum lisansı"), "red gerekçesi lisansı söyler");
  ok(noClaim.needs.length === 3 && !noClaim.needs.includes("lisans-gerekmez"), "«lisans gerekmez» seçeneği sunulmaz");
}
const freeNoClaim = licenseGate(["99ATIKVIEWER"], null);
ok(freeNoClaim.ok === true, "SCT/RID yoksa beyansız yükleme serbest");
if (freeNoClaim.ok) ok(freeNoClaim.kind === "lisans-gerekmez", "beyansız serbest dosyanın türü `lisans-gerekmez`");

// ── 3. Beyan dosyayla çelişemez ──
const conflict = licenseGate(["SCT"], claim("lisans-gerekmez"));
ok(conflict.ok === false, "«lisans gerekmez» beyanı SCT dosyasında reddedilir");
if (!conflict.ok) ok(conflict.reason.includes("çelişemez"), "çelişki gerekçesi yazılı");
const reverse = licenseGate(["DCM"], claim("snomed-uyelik"));
ok(reverse.ok === true, "SCT/RID yokken seçilmiş lisans türü kabul edilir (kayıt amaçlı)");

// ── 4. Sürüm eskimesi ──
const stale = licenseGate(["RID"], claim("radlex-rsna", LICENSE_CLAIM_VERSION - 1));
ok(stale.ok === false, "eski metin sürümüne ait beyan reddedilir");
if (!stale.ok) ok(stale.reason.includes("yeniden"), "yeniden onay istenir");

// ── 5. Kabul edilen türler ──
for (const kind of ["snomed-uyelik", "radlex-rsna", "her-ikisi"] as const) {
  const g = licenseGate(["SCT", "RID"], claim(kind));
  ok(g.ok === true, `${kind} beyanı SCT/RID dosyasında kabul edilir`);
}

// ── 6. Dipnot ve özet ──
ok(claimNote("snomed-uyelik").includes("SNOMED International"), "SNOMED dipnotu atıf taşır");
ok(claimNote("radlex-rsna").includes("Radiological Society of North America"), "RadLex dipnotu RSNA atfı taşır");
ok(claimNote("her-ikisi").includes("SNOMED") && claimNote("her-ikisi").includes("RSNA"), "bileşik dipnot iki atfı taşır");
ok(claimNote("lisans-gerekmez").includes("99ATIKVIEWER"), "özel kod dipnotu şemayı söyler");
for (const k of LICENSE_KINDS) ok(claimNote(k.id).length > 40, `dipnot metni var: ${k.id}`);
const sum = claimSummary(claim("radlex-rsna"));
ok(sum.includes("2026-12-10") && sum.includes("dr.test"), "beyan özeti kim + tarih taşır");
ok(!/lisansım yok|uydurma/i.test(sum), "özet yanıltıcı ifade içermez");

// ── 7. Beyan metinleri birbirinden ayrışır ──
const texts = LICENSE_KINDS.map((k) => k.text);
ok(new Set(texts).size === texts.length, "beyan metinleri benzersiz");
ok(texts.every((t) => t.length >= 40), "her beyan metni anlamlı uzunlukta");

// ── 8. Tarayıcı istemcisi beyansız tabloyu kullanmaz (kaynak denetimi) ──
const root = path.resolve(__dirname, "..");
const client = readFileSync(path.join(root, "src/lib/codeTableClient.ts"), "utf8");
ok(/licenseGate\(/.test(client), "codeTableClient lisans kapısını çağırıyor");
ok(/claim/.test(client) && /codemap:v2/.test(client), "beyan saklanıyor; anahtar sürümlendi (v2)");
const menu = readFileSync(path.join(root, "src/components/ExportMenu.tsx"), "utf8");
ok(/pendingCode/.test(menu) && /code-license-dialog/.test(menu), "yükleme akışı beyan penceresini açıyor");
ok(/commitCodeMap\(.*claim/.test(menu), "beyan onaylanınca tablo yazılıyor");
ok(/claimNote\(codeClaim/.test(menu), "SR çıktısı lisans dipnotunu taşıyor");

console.log(failed === 0 ? "\ncodeLicense: tüm assert geçti" : `\ncodeLicense: ${failed} FAIL`);
if (failed) process.exit(1);
