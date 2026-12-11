/**
 * c-sr-tid1500 — kod eşleme kapsam raporu ve doldurulabilir şablon.
 *
 * Neden test: kapsam sayısı **yanlış hesaplanırsa** hekim "tüm kodlar standart"
 * sanıp özel şemalı (99ATIKVIEWER) bir belgeyi PACS'e gönderebilir. Test şunları
 * kilitler: payda yalnız **özel** terimler; standart kodlar kapsama girmez;
 * eşlenmeyen terim adıyla listelenir; şablon kod **tahmin etmez**; özet metni
 * %100 değilse %100 demez.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parseCodeTable } from "../src/lib/codeMapping";
import {
  COVERAGE_NOTE, buildCoverageReport, coverageCsv, coverageTemplate, isStandardScheme,
} from "../src/lib/codeCoverage";
import { QUANTITY, SITES, atikCode } from "../src/lib/sr1500";

let pass = 0;
const ok = (c: boolean, m: string) => { if (c) { pass++; console.log(`PASS ${m}`); } else { console.error(`FAIL ${m}`); process.exitCode = 1; } };

const nodul = atikCode("FINDING", "Nodül");
const konsolidasyon = atikCode("FINDING", "Konsolidasyon");
const lenf = atikCode("FINDING", "Lenf nodu");

const M = (finding: ReturnType<typeof atikCode>, site?: ReturnType<typeof atikCode>) => ({
  finding, site, quantity: QUANTITY.length, unit: "mm",
});

// 1) Tablo yok: tüm özel kodlar açık, kapsam %0.
const r0 = buildCoverageReport([M(nodul, SITES.akciger), M(konsolidasyon)]);
ok(r0.customTerms === 2, `tablo yok — iki özel terim (bölge SCT, standart) (${r0.customTerms})`);
ok(r0.mappedTerms === 0 && r0.coverage === 0, `kapsam %0 (${r0.coverage})`);
ok(r0.partial === true && r0.tableLoaded === false, "tablo yüklenmemiş ve kapsam kısmi");
ok(r0.missing.includes("Nodül") && r0.missing.includes("Konsolidasyon"), `eksikler adıyla (${r0.missing.join(", ")})`);
ok(r0.summary.includes("%0") && !r0.summary.includes("%100"), `özet dürüst (${r0.summary})`);

// 2) Standart kodlar kapsam paydasına GİRMEZ (yanıltıcı yüzde olmasın).
ok(isStandardScheme("SCT") && isStandardScheme("DCM") && isStandardScheme("UCUM") && isStandardScheme("SRT"), "standart şemalar tanınır");
ok(!isStandardScheme("99ATIKVIEWER"), "99ATIKVIEWER özel şema");
const onlyStandard = buildCoverageReport([M({ value: "39607008", scheme: "SCT", meaning: "Lung" } as never, SITES.beyin)]);
ok(onlyStandard.customTerms === 0 && onlyStandard.coverage === 100, `yalnız standart kod → tablo gerekmez, %100 (${onlyStandard.coverage})`);
ok(onlyStandard.summary.includes("kurum tablosu gerekmiyor"), `özet tablonun gerekmediğini yazar (${onlyStandard.summary})`);
ok(onlyStandard.rows.every((r) => r.state === "standart"), "tüm satırlar standart");

// 3) Kısmi eşleme: tablo iki terimi kapsıyor, biri açıkta.
const table = parseCodeTable(
  [
    "anahtar;şema;kod;anlam",
    "Nodül;SCT;1234567890;Pulmonary nodule",
    "Lenf nodu;RID;RID4321;Lymph node",
  ].join("\n"),
  { source: "kurum-radlex.csv" },
);
ok(table.accepted === 2, `başlık atlanır, iki satır kabul (${table.accepted})`);
const r1 = buildCoverageReport([M(nodul, SITES.akciger), M(lenf), M(konsolidasyon)], table);
ok(r1.customTerms === 3, `payda yalnız özel terimler: 3 bulgu (${r1.customTerms})`);
ok(r1.mappedTerms === 2 && r1.coverage === 67, `kapsam 2/3 = %67 (${r1.mappedTerms}/${r1.customTerms} = %${r1.coverage})`);
ok(r1.partial && r1.missing.length === 1 && r1.missing[0] === "Konsolidasyon", `tek eksik adıyla (${r1.missing.join(", ")})`);
ok(r1.summary.includes("%67") && r1.summary.includes("1 terim"), `özet sayı ve kalanı yazar (${r1.summary})`);
const mappedRow = r1.rows.find((r) => r.meaning === "Nodül")!;
ok(mappedRow.state === "eslendi" && mappedRow.mappedTo === "SCT:1234567890", `eşlenen satır hedef kodu taşır (${mappedRow.mappedTo})`);
ok(r1.rows[0].state === "ozel-kaldi", "eşlenmeyen satır en üstte (eyleme geçilecek olan)");

// 4) Tam eşleme: %100 ve «tam» der; eksik listesi boş.
const fullTable = parseCodeTable(
  [
    "anahtar;şema;kod;anlam",
    "Nodül;SCT;1234567890;Pulmonary nodule",
    "Konsolidasyon;SCT;19270008;Consolidation",
    "Lenf nodu;RID;RID4321;Lymph node",
    "akciger;SCT;39607008;Lung",
  ].join("\n"),
  { source: "kurum-tam.csv" },
);
const r2 = buildCoverageReport([M(nodul, SITES.akciger), M(lenf), M(konsolidasyon)], fullTable);
ok(r2.coverage === 100 && r2.partial === false, `tam kapsam (${r2.coverage}, partial=${r2.partial})`);
ok(r2.missing.length === 0 && r2.summary.includes("%100"), `tam özet (${r2.summary})`);

// 5) Standart kod tabloyla EZİLMEZ: eşleme kuralı belgedekiyle aynı.
const override = parseCodeTable("Lung;SCT;999999;Hatalı\n39607008;SCT;999999;Hatalı", { source: "kötü.csv" });
const r3 = buildCoverageReport([M(nodul, SITES.akciger)], override);
const lungRow = r3.rows.find((r) => r.value === "39607008")!;
ok(lungRow.state === "standart" && lungRow.value === "39607008", "standart bölge kodu korunur (tablo ezmez)");

// 6) Aynı terim birden çok ölçümde: tek satır, kullanım sayısı toplanır.
const r4 = buildCoverageReport([M(nodul), M(nodul), M(nodul)], table);
const nodulRow = r4.rows.find((r) => r.meaning === "Nodül")!;
ok(r4.rows.filter((r) => r.meaning === "Nodül").length === 1, "yinelenen terim tek satır");
ok(nodulRow.occurrences === 3, `kullanım sayısı toplanır (${nodulRow.occurrences})`);
ok(r4.customTerms === 1, `payda tekil terim sayar (3 ölçüm, 1 terim → ${r4.customTerms})`);
ok(buildCoverageReport([M(nodul)], table).rows.find((r) => r.meaning === "Nodül")!.occurrences === 1, "tek kullanım 1");

// 7) Taslak şablon: kod kolonu BOŞ — tahmin/uydurma yok.
const tpl = coverageTemplate(r1);
ok(tpl.includes("Konsolidasyon"), "şablon eşlenmeyen terimi taşır");
ok(!/RID\d|SCT|%/.test(tpl.split("\n").filter((l) => !l.startsWith("#")).join("\n")), "şablonda kod/şema tahmini yok");
ok(tpl.split("\n").filter((l) => !l.startsWith("#") && l.trim()).length === 1, "yalnız eşlenmeyen satır yazılır");
const tplFull = coverageTemplate(r2);
ok(!tplFull.split("\n").some((l) => l.trim() && !l.startsWith("#")), "tam kapsamda doldurulacak satır yok");
const reparsed = parseCodeTable(tpl.replace(/;$/gm, ";"), { source: "şablon" });
ok(reparsed.accepted === 0 && reparsed.errors.length > 0, "boş şablon doğrudan yüklenirse geçerli satır sayılmaz (sessiz kabul yok)");

// 8) CSV çıktısı: başlık + kapsam satırı, tırnak kaçışı.
const csv = coverageCsv(r1);
ok(csv.startsWith('"terim";"yer";"durum"'), `CSV başlığı (${csv.slice(0, 30)}…)`);
ok(csv.split("\n").includes('"kapsam"') && csv.includes('"%67"'), "CSV kapsamı taşır");
ok(csv.split("\n").filter((l) => l.startsWith('"Konsolidasyon"')).length === 1, "her terim CSV'de bir satır");
const quoted = buildCoverageReport([M(atikCode("FINDING", 'a;b"c'))]);
ok(coverageCsv(quoted).includes('"a;b""c"'), "CSV tırnak/ayırıcı kaçışı doğru");

// 9) Boş girdi: kapsam uydurulmaz.
const empty = buildCoverageReport([]);
ok(empty.coverage === 100 && empty.rows.length === 0, `boş belge %100 (kod gerekmiyor) — ${empty.summary}`);
ok(empty.summary.includes("kodlanacak terim yok"), "boş belge özeti açık");

// 10) Dürüstlük notu ve modül sınırları.
ok(COVERAGE_NOTE.includes("kanıtı değildir") && COVERAGE_NOTE.includes("hekim onayına"), "sınır notu kapsamı abartmaz");
const src = readFileSync(new URL("../src/lib/codeCoverage.ts", import.meta.url), "utf8");
ok(!/fetch\(|https?:\/\//.test(src), "kapsam modülü ağ çağrısı yapmaz");
ok(/kod uydurulmaz|tahmin edilmez/i.test(src), "kaynak, kod tahmini yapılmadığını yazar");

assert.deepEqual(r1.missing, ["Konsolidasyon"]);
console.log(`\nKod eşleme kapsam testleri geçti (${pass} doğrulama).`);
