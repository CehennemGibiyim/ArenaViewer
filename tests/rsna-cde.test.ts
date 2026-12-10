/**
 * r-export / c-sr-tid1500 "RSNA CDE kod paketi".
 *
 * Neden ayrı test: ortak veri öğeleri kurumlar arası karşılaştırmanın temeli,
 * ama **yanlış kod yazmak** yanlış veri demek. Bu test şunları kilitler:
 *
 *  - Çekirdek pakette yalnız doğrulanmış standart kodlar var; **uydurma RID
 *    yok** (RSNA kimliği çevrimdışı doğrulanamıyor).
 *  - Kurum CDE dosyası doğrulanır: geçersiz şema/kod **satır numarasıyla
 *    reddedilir**, yinelenen anahtar uyarı üretir, dosya sırası çekirdeği ezer.
 *  - `mapCde` standart kodları ezmez ve bulunamayan terimde yedeği aynen döner.
 *  - TID 1500 üretiminde kod sırası: kurum tablosu → CDE → 99ATIKVIEWER.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { CDE_BUNDLE, buildCdeBundle, cdeCoverage, mapCde, parseCdeBundle, applyCde } from "../src/lib/rsnaCde";
import { atikCode, buildMeasurementReportSr, measurementGroupItem, SITES, type Code } from "../src/lib/sr1500";

let pass = 0;
const ok = (c: boolean, m: string) => { if (c) { pass++; console.log(`PASS ${m}`); } else { console.error(`FAIL ${m}`); process.exitCode = 1; } };

const atik: Code = atikCode("SITE", "akciğer");

// 1) Çekirdek paket: doğrulanmış kodlar, uydurma RID yok.
ok(CDE_BUNDLE.length >= 10, `çekirdek paket dolu (${CDE_BUNDLE.length} giriş)`);
ok(CDE_BUNDLE.every((e) => /^(sct|srt|ln|dcm|ucum)-/i.test(e.id)), "çekirdek kimlikler standart kod tabanlı (uydurma RID yok)");
ok(!CDE_BUNDLE.some((e) => /^RID\d+/i.test(e.id)), "çekirdekte RID numarası gömülü değil");
ok(CDE_BUNDLE.every((e) => !!e.code.value && !!e.code.scheme && !!e.code.meaning), "her giriş kod + anlam taşır");
ok(CDE_BUNDLE.every((e) => e.source.includes("RSNA CDE eşlemesi")), "her giriş kaynak etiketi taşır (denetim izi)");

// 2) Eşleme: Türkçe/İngilizce anahtar, uydurma kod yok.
const lung = mapCde("akciğer", atik);
ok(lung.mapped && lung.code.value === "39607008" && lung.code.scheme === "SCT", "«akciğer» → SCT 39607008");
const lungEn = mapCde("LUNG", atik);
ok(lungEn.mapped && lungEn.code.value === "39607008", "büyük harf/İngilizce anahtar da eşlenir");
const vol = mapCde("hacim", atikCode("Q", "hacim"));
ok(vol.mapped && vol.code.value === "G-D705" && vol.code.scheme === "SRT", "«hacim» → SRT G-D705");
const miss = mapCde("pankreas", atikCode("SITE", "pankreas"));
ok(!miss.mapped && miss.code.scheme === "99ATIKVIEWER", "eşleşmeyen terim 99ATIKVIEWER olarak kalır (uydurma yok)");
const std = mapCde("akciğer", SITES.akciger);
ok(!std.mapped && std.code.value === SITES.akciger.value, "standart SNOMED kodu CDE tarafından ezilmez");

// 3) Kapsam raporu.
const cov = cdeCoverage(["akciğer", "beyin", "pankreas", "hacim"]);
ok(cov.total === 4 && cov.mapped === 3 && cov.missing.length === 1 && cov.missing[0] === "pankreas", `kapsam 3/4, eksik: ${cov.missing.join(",")}`);

// 4) Kurum dosyası: geçerli satırlar + satır numaralı red + yinelenen uyarısı.
const file = JSON.stringify({
  version: "2025.2",
  entries: [
    { id: "RID99999", key: "pankreas", code: "15776009", scheme: "SCT", meaning: "Pancreas" },
    { id: "RID1", key: "dalak", code: "9999", scheme: "SNOMED" },            // geçersiz kod (kısa)
    { id: "", key: "bos", code: "123456", scheme: "SCT" },                    // kimlik boş
    { id: "RID2", key: "bobrek", code: "64033007", scheme: "RadLex" },        // şema uyuşmazlığı (RID bekler)
    { id: "RID3", key: "akciger", code: "39607008", scheme: "SCT" },          // çekirdeği ezer (aynı kod)
    { id: "RID4", key: "kalp", code: "80891009", scheme: "SCT", meaning: "Heart" },
  ],
});
const parsed = parseCdeBundle(file, { source: "kurum-cde.json" });
ok(parsed.version === "2025.2", "sürüm dosyadan okunur");
ok(parsed.entries.length === 3, `3 geçerli satır (${parsed.entries.length})`);
ok(parsed.errors.length === 3 && parsed.errors[0].startsWith("satır 2:"), `3 geçersiz satır satır numaralı (${parsed.errors.join(" | ")})`);
ok(parsed.entries.every((e) => e.source === "kurum-cde.json"), "kurum satırları kaynak etiketi taşır");

const merged = buildCdeBundle(parsed);
ok(merged.version.startsWith("2024.1+"), `birleşik sürüm izlenebilir (${merged.version})`);
ok(merged.fromFile === true, "dosya katıldı olarak işaretli");
const panc = mapCde("pankreas", atikCode("SITE", "pankreas"), merged);
ok(panc.mapped && panc.code.value === "15776009", "kurum dosyası çekirdeğe yeni terim ekler");

// 5) Yinelenen anahtar: son satır geçerli + uyarı (sessiz kabul yok).
const dup = parseCdeBundle(JSON.stringify([
  { id: "A", key: "lezyon", code: "123456", scheme: "SCT" },
  { id: "B", key: "lezyon", code: "654321", scheme: "SCT" },
]));
ok(dup.entries.length === 1 && dup.entries[0].code.value === "654321", "yinelenen anahtarda son satır geçerli");
ok(dup.warnings.some((w) => w.includes("satır 2")), "yinelenen satır uyarı üretir");

// 6) Bozuk dosyalar çökmez, açık hata verir.
ok(parseCdeBundle("").errors[0] === "dosya boş", "boş dosya reddedilir");
ok(parseCdeBundle("{bozuk").errors[0].startsWith("JSON okunamadı"), "bozuk JSON reddedilir");
ok((parseCdeBundle('{"entries":"x"}').errors[0] ?? "").includes("dizi"), "yanlış yapı reddedilir");
ok(parseCdeBundle("[]").errors[0] === "geçerli CDE satırı yok", "boş liste reddedilir");

// 7) applyCde: yalnız özel kodlar değişir, sayaçlar doğru.
const res = applyCde([atikCode("SITE", "akciğer"), atikCode("Q", "hacim"), SITES.beyin, atikCode("SITE", "pankreas")], merged);
ok(res.mapped === 3, `3 kod CDE'ye çevrildi (${res.mapped})`);
ok(res.codes[0].scheme === "SCT" && res.codes[1].scheme === "SRT", "çevrilen kodlar standart şemaya geçer");
ok(res.codes[2].scheme === "SCT" && res.codes[2].value === SITES.beyin.value, "standart kod dokunulmadan kalır");
ok(res.unmapped.length === 0, "kurum dosyası pankreası çözdü (eksik kalmadı)");

// 8) TID 1500: kod sırası kurum tablosu → CDE → 99ATIKVIEWER.
const enc = (b: Uint8Array) => new TextDecoder("latin1").decode(b);
const withCde = measurementGroupItem(
  { trackingId: "NOD-1", value: 12.5, unit: "mm", quantity: atikCode("Q", "uzunluk"), finding: atikCode("F", "akciğer"), site: atikCode("SITE", "akciğer") },
  null,
  merged,
).map(enc).join("");
ok(withCde.includes("410668003"), "TID 1500 miktar kodu CDE ile SCT'ye çevrildi");
ok(withCde.includes("39607008"), "bölge kodu SCT olarak yazıldı");
ok(!withCde.includes("99ATIKVIEWER"), "eşlenen ölçümde 99ATIKVIEWER kalmadı");

const withoutCde = measurementGroupItem(
  { trackingId: "NOD-2", value: 1, unit: "mm", quantity: atikCode("Q", "uzunluk"), finding: atikCode("F", "akciğer") },
  null,
  null,
).map(enc).join("");
ok(withoutCde.includes("99ATIKVIEWER"), "CDE verilmezse davranış eskisi gibi (özel şema korunur)");

const srBinary = buildMeasurementReportSr({
  patientName: "T", patientId: "T", patientSex: "M", studyUid: "1.2.3", studyDate: "20260101", institution: "T",
  measurements: [{ trackingId: "NOD-3", value: 3, unit: "mm", quantity: atikCode("Q", "uzunluk"), finding: atikCode("F", "akciğer") }],
  cdeBundle: merged,
});
ok(srBinary.length > 0 && enc(srBinary).includes("410668003"), "tam SR belgesi CDE kodunu taşır");

// 9) Dürüstlük: modül ağdan indirmez ve uydurma RID yazmadığını belgeler.
const src = readFileSync(new URL("../src/lib/rsnaCde.ts", import.meta.url), "utf8");
ok(!/fetch\(|https?:\/\//.test(src), "modül ağ çağrısı yapmaz (çevrimdışı)");
ok(/RID numarası gömülmez/.test(src), "kaynak, RID gömülmediğini yazılı tutar");

console.log(`\nRSNA CDE testleri geçti (${pass} doğrulama).`);
