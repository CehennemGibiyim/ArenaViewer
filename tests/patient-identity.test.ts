/**
 * Hasta kimlik eşleştirmesi — saf kural testleri (r-dose).
 *   npm run test:patient-identity
 *
 * Kapsam: normalleştirme, gövde doğrulama (gerekçe zorunlu), zincir çözümü,
 * döngü reddi (A→B→A, zincir döngüsü), aile üyeleri, sınır ve özet.
 */
import assert from "node:assert/strict";
import {
  ALIAS_REASON_MAX,
  ALIAS_REASON_MIN,
  PATIENT_ALIAS_MAX,
  PATIENT_ID_MAX,
  PATIENT_ID_SUGGEST_MAX,
  aliasSummary,
  cleanPatientId,
  parseAliasInput,
  patientFamily,
  patientIdVariantKey,
  resolveCanonical,
  suggestPatientAliases,
  validateAliasChange,
  type PatientAlias,
} from "../src/lib/patientIdentity";

let n = 0;
const ok = (cond: unknown, msg: string) => { assert.ok(cond, msg); n++; };
const eq = (a: unknown, b: unknown, msg: string) => { assert.deepEqual(a, b, msg); n++; };

const A: PatientAlias = { alias: "P-2", canonical: "P-1" };

// ── cleanPatientId ───────────────────────────────────────────────────────
eq(cleanPatientId("  P-1  "), "P-1", "boşluklar kırpılır");
eq(cleanPatientId(""), null, "boş numara reddedilir");
eq(cleanPatientId("   "), null, "yalnız boşluk reddedilir");
eq(cleanPatientId("P\n1"), null, "kontrol karakteri reddedilir");
eq(cleanPatientId("x".repeat(PATIENT_ID_MAX + 1)), null, "aşırı uzun numara reddedilir");
eq(cleanPatientId(42), null, "sayı değil metin beklenir");
eq(cleanPatientId("P 1"), "P 1", "iç boşluk korunur (kimlik olduğu gibi)");

// ── parseAliasInput ──────────────────────────────────────────────────────
const good = parseAliasInput({ alias: " P-2 ", canonical: "P-1", reason: "  Aynı   hasta " });
ok(good.ok, "geçerli gövde kabul edilir");
if (good.ok) {
  eq(good.alias, "P-2", "alias kırpılır");
  eq(good.canonical, "P-1", "canonical kırpılır");
  eq(good.reason, "Aynı hasta", "gerekçe boşlukları sadeleşir");
}
ok(!parseAliasInput(null).ok, "null gövde reddedilir");
ok(!parseAliasInput([]).ok, "dizi gövde reddedilir");
ok(!parseAliasInput({ canonical: "P-1", reason: "x y" }).ok, "alias zorunlu");
ok(!parseAliasInput({ alias: "P-2", reason: "x y" }).ok, "canonical zorunlu");
const same = parseAliasInput({ alias: "P-1", canonical: " P-1 ", reason: "aynı hasta" });
ok(!same.ok && /kendisiyle/.test((same as { error: string }).error), "kendisiyle eşleştirme reddedilir");
const shortReason = parseAliasInput({ alias: "P-2", canonical: "P-1", reason: "ab" });
ok(!shortReason.ok && /Gerekçe/.test((shortReason as { error: string }).error), "kısa gerekçe reddedilir");
ok(!parseAliasInput({ alias: "P-2", canonical: "P-1", reason: "x".repeat(ALIAS_REASON_MAX + 1) }).ok, "uzun gerekçe reddedilir");
ok(parseAliasInput({ alias: "P-2", canonical: "P-1", reason: "abc" }).ok, "en kısa gerekçe geçer");
ok(!parseAliasInput({ alias: "P\u00002", canonical: "P-1", reason: "aynı hasta" }).ok, "alias'ta kontrol karakteri reddedilir");

// ── resolveCanonical / zincir ────────────────────────────────────────────
eq(resolveCanonical("P-9", [A]).root, "P-9", "eşleştirme yoksa kök kendisidir");
eq(resolveCanonical("P-2", [A]).root, "P-1", "tek adım çözülür");
const chain: PatientAlias[] = [
  { alias: "P-2", canonical: "P-1" },
  { alias: "P-1", canonical: "P-0" },
];
const chained = resolveCanonical("P-2", chain);
eq(chained.root, "P-0", "zincir köke kadar izlenir");
eq(chained.chain, ["P-2", "P-1"], "izlenen adımlar raporlanır");
ok(!chained.cycle, "sağlıklı zincirde döngü yok");

const cycle: PatientAlias[] = [
  { alias: "P-2", canonical: "P-1" },
  { alias: "P-1", canonical: "P-2" },
];
const cyc = resolveCanonical("P-2", cycle);
ok(cyc.cycle, "A→B→A döngüsü tespit edilir (sonsuz döngü yok)");
eq(resolveCanonical("P-2", cycle).chain.length, 2, "döngüde iz en çok iki adım");

// ── patientFamily ────────────────────────────────────────────────────────
const fam = patientFamily("P-1", [A]);
eq(fam.root, "P-1", "aile kökü kanonik numaradır");
eq([...fam.members].sort(), ["P-1", "P-2"], "aile tüm eşleştirilmiş numaraları taşır");
ok(!fam.cycle, "sağlıklı ailede döngü yok");
const famFromAlias = patientFamily("P-2", [A]);
eq(famFromAlias.root, "P-1", "alias'tan da kök bulunur");
eq([...famFromAlias.members].sort(), ["P-1", "P-2"], "alias aynı aileyi verir");
const famChain = patientFamily("P-2", chain);
eq([...famChain.members].sort(), ["P-0", "P-1", "P-2"], "zincirdeki tüm numaralar aileye girer");
const famCycle = patientFamily("P-2", cycle);
ok(famCycle.cycle, "döngüde aile döngü işaretler");
eq(famCycle.members, ["P-2"], "döngüde yalnız kendi numarası döner (yanlış birleştirme yok)");
eq(patientFamily("", [A]).members, [], "boş numarada aile boş");

// ── validateAliasChange ──────────────────────────────────────────────────
ok(validateAliasChange([], { alias: "P-2", canonical: "P-1" }).ok, "boş kümede eşleştirme geçer");
ok(validateAliasChange([A], { alias: "P-3", canonical: "P-1" }).ok, "ikinci numara aynı köke bağlanabilir");
ok(validateAliasChange([A], { alias: "P-2", canonical: "P-5" }).ok, "aynı alias yeniden hedeflenebilir (güncelleme)");
const direct = validateAliasChange([A], { alias: "P-1", canonical: "P-2" });
ok(!direct.ok, "doğrudan döngü (A→B sonra B→A) reddedilir");
eq(!direct.ok && direct.code, "cycle", "döngü kodu döner");
const indirect = validateAliasChange(chain, { alias: "P-0", canonical: "P-2" });
ok(!indirect.ok && indirect.code === "cycle", "zincir döngüsü (C→A) reddedilir");
const selfLoop = validateAliasChange([A], { alias: "P-1", canonical: "P-1" });
ok(!selfLoop.ok && selfLoop.code === "cycle", "kendine eşleştirme ikinci savunma olarak döngü sayılır");
const many: PatientAlias[] = Array.from({ length: PATIENT_ALIAS_MAX }, (_, i) => ({ alias: `X-${i}`, canonical: "P-1" }));
const limit = validateAliasChange(many, { alias: "YENI", canonical: "P-1" });
ok(!limit.ok && limit.code === "limit", `sınır (${PATIENT_ALIAS_MAX}) aşılamaz`);
ok(validateAliasChange(many, { alias: "X-0", canonical: "P-2" }).ok, "sınırdayken güncelleme serbest");

// ── aliasSummary ─────────────────────────────────────────────────────────
const s1 = aliasSummary("P-1", [A]);
eq(s1.root, "P-1", "özet kökü verir");
eq(s1.aliasCount, 1, "özet birleşmiş numara sayısını verir");
ok(s1.merged, "özet birleşmiş işaretler");
const s2 = aliasSummary("P-7", [A]);
ok(!s2.merged && s2.aliasCount === 0, "eşleşmemiş numarada birleşme yok");
ok(aliasSummary("P-2", cycle).cycle, "döngü özete taşınır");

// Gerekçe sınırı sabiti tutarlı
ok(ALIAS_REASON_MIN >= 3 && ALIAS_REASON_MAX > ALIAS_REASON_MIN, "gerekçe sınırları tutarlı");

// ── Biçim-varyantı önerileri (r-dose) ────────────────────────────────────
eq(patientIdVariantKey("TR-0012"), "tr12", "anahtar: harf katlama + ayırıcı + baştaki sıfır");
eq(patientIdVariantKey(" tr 12 "), "tr12", "anahtar boşluk kırpar");
eq(patientIdVariantKey("İST-01"), "ist1", "anahtar Türkçe İ'yi i yapar");
eq(patientIdVariantKey("P1-0A"), "p10a", "ortadaki sıfır (rakam öncesi değil) korunur");

const pool = ["P1-0012", "p1-0012", "P1_12", "P2-9999", "P1-0012 ", "-"];
const sugg = suggestPatientAliases("P1-12", pool);
eq(sugg.map((s) => s.patientId), ["P1-0012", "P1_12", "p1-0012"], "varyantlar önerilir (aynisı/farklı numara/yer tutucu yok)");
ok(sugg.find((s) => s.patientId === "P1-0012")?.reasons.includes("leading-zeros"), "sıfır farkı nedeni");
ok(sugg.find((s) => s.patientId === "P1_12")?.reasons.includes("separators"), "ayırıcı farkı nedeni");
ok(sugg.find((s) => s.patientId === "p1-0012")?.reasons.includes("case"), "harf farkı nedeni (birleşik varyant)");
eq(suggestPatientAliases("P1-12", ["P10012"]), [], "sayının ortasındaki sıfır varyant sayılmaz (P10012 ≠ P1-12)");
ok(!sugg.some((s) => s.patientId === "P1-12"), "numaranın kendisi önerilmez");
eq(suggestPatientAliases("P1-12", pool, { exclude: ["P1_12", "p1-0012"] }).map((s) => s.patientId), ["P1-0012"], "aile üyeleri elenir");
eq(suggestPatientAliases("12", ["0012", "00012"]), [], "çok kısa anahtar öneri üretmez (yanlış eşleşme sınırı)");
eq(suggestPatientAliases("", pool), [], "boş hedef öneri üretmez");
eq(suggestPatientAliases("TR-000000", ["TR000000"]), [], "yer tutucu hedef öneri üretmez");
eq(suggestPatientAliases("P1-12", ["ANONIM", "anon"]), [], "yer tutucu adaylar elenir");
eq(suggestPatientAliases("P1-12", ["P1-0012", "P1-0012", " P1-0012 "]).length, 1, "yinelenen aday tek kez");
const manyPool = Array.from({ length: 30 }, (_, i) => `P1-${String(i).padStart(4, "0")}`.replace("P1-00", "P1-0"));
ok(suggestPatientAliases("P1-0", manyPool).length <= PATIENT_ID_SUGGEST_MAX, "öneri sayısı tavanlı");
// Öneri **birleştirmez**: havuz dışında kayıt değişikliği yok — yalnız liste döner.
ok(suggestPatientAliases("P1.İS", ["p1is"]).length === 1, "nokta ayırıcısı + harf birlikte varyant sayılır (İ→i katlaması)");
eq(suggestPatientAliases("P1.IS", ["p1is"]), [], "I→ı katlanır: IS ile is aynı sayılmaz (Türkçe doğru)");

console.log(`patient-identity: ${n} assert OK`);
