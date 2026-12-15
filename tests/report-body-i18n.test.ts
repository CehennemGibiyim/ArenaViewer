/**
 * i18n-report-body — rapor gövdesinin çok dilli üretimi.
 *
 * Neden test: bu modülün **yanlış** çalışması klinik anlamı bozabilir. Test
 * şunları kilitler:
 *
 *  - **Makine çevirisi yok**: tabloda olmayan cümle hiç değişmez; yarı çeviri
 *    yapılmaz (cümle bütün olarak çevrilir ya da olduğu gibi kalır).
 *  - Kapsam dürüst raporlanır: %100 değilse belge `kismi`/`yok` işaretlenir ve
 *    uyarı metni "tam çeviri değil" der — sessiz kısmi çeviri yok.
 *  - Tablo doğrulanır: kısa anahtar, boş taraf, yinelenen satır, biçim hatası
 *    **satır numarasıyla** reddedilir; kaynak=hedef satırı "çeviri" sayılmaz.
 *  - Bölüm başlıkları hedef dilde; `ar` sağdan sola (`dir: rtl`).
 *  - Çıktı metin çeviri durumunu **başında** yazar.
 *  - Modül ağ çağrısı yapmaz (ağdan/çeviri servisinden metin gelmez).
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  BODY_LANGS, BODY_LANG_DIR, BODY_LANG_LABELS, BODY_SECTIONS,
  applyBodyOverrides, bodyStrings, localizedReportToText, localizeReport, normalizePhrase,
  parsePhraseTable, splitSentences,
} from "../src/lib/reportBodyI18n";

let pass = 0;
const ok = (c: boolean, m: string) => { if (c) { pass++; console.log(`PASS ${m}`); } else { console.error(`FAIL ${m}`); process.exitCode = 1; } };

const REPORT = {
  clinicalInfo: "Göğüs ağrısı ve nefes darlığı.",
  technique: "Kontrastsız toraks BT, 1 mm kesit.",
  findingsText: "Sağ akciğer üst lobda 8 mm nodül saptandı. Plevral efüzyon yok. Lenfadenopati izlenmedi.",
  impression: "Sağ akciğer üst lobda 8 mm nodül; kontrol önerilir.",
  recommendation: "3 ay sonra kontrol BT.",
};

// 1) Dil kümesi ve yön.
ok(BODY_LANGS.length === 6, `altı hedef dil (${BODY_LANGS.length})`);
ok(BODY_LANGS.every((l) => BODY_LANG_LABELS[l]), "her dilin kendi dilinde etiketi var");
ok(BODY_LANG_DIR.ar === "rtl" && BODY_LANG_DIR.tr === "ltr", "Arapça rtl, Türkçe ltr");
ok(BODY_SECTIONS.length === 5, "beş gövde bölümü (klinik bilgi, teknik, bulgular, izlenim, öneri)");

// 2) Bölüm başlıkları hedef dilde, gövde metni DEĞİŞMEZ (tablo yok).
const noTable = localizeReport(REPORT, { lang: "en" });
ok(noTable.sections[1].heading === "Technique", `İngilizce başlık: ${noTable.sections[1].heading}`);
ok(noTable.sections[1].text === REPORT.technique, "tablo yoksa gövde metni harfiyen korunur (makine çevirisi yok)");
ok(noTable.state === "yok" && noTable.coverage === 0, `tablo yoksa kapsam 0 ve «yok» (${noTable.state}, ${noTable.coverage})`);
ok(noTable.notice.includes("ÇEVRİLMEDİ") && noTable.notice.includes("Otomatik çeviri yapılmaz"), `uyarı makine çevirisinin yapılmadığını yazar (${noTable.notice})`);
ok(noTable.dir === "ltr", "İngilizce ltr");

// 3) Cümle tablosu: birebir eşleşme, kısmi eşleşme YOK.
const table = parsePhraseTable(
  [
    "# kurum onaylı çeviri tablosu",
    "Sağ akciğer üst lobda 8 mm nodül saptandı. = An 8 mm nodule was found in the upper lobe of the right lung.",
    "Plevral efüzyon yok. = There is no pleural effusion.",
    "3 ay sonra kontrol BT. = Follow-up CT in 3 months.",
  ].join("\n"),
  { source: "kurum-en.txt", lang: "en" },
);
ok(table.accepted === 3 && table.errors.length === 0, `üç satır kabul (${table.accepted}, hata ${table.errors.length})`);
const en = localizeReport(REPORT, { lang: "en", table });
const findings = en.sections.find((s) => s.id === "findingsText")!;
ok(findings.text.startsWith("An 8 mm nodule was found"), "eşleşen cümle çevrildi");
ok(findings.text.includes("Lenfadenopati izlenmedi."), "eşleşmeyen cümle KAYNAK DİLDE kalır (harfiyen)");
ok(findings.untranslated.length === 1 && findings.untranslated[0].includes("Lenfadenopati"), "çevrilmeyen cümle ayrıca listelenir");
ok(en.state === "kismi" || en.state === "tam", `durum hesaplanır (${en.state}, %${en.coverage})`);
ok(en.notice.includes("KISMİ") && en.notice.includes("tam çeviri değildir"), `kısmi çeviri açıkça yazılır (${en.notice})`);

// 3b) Yarı çeviri yapılmadığını kanıtla: cümle içi ifade değişimi yok.
const partialMatch = localizeReport(
  { ...REPORT, technique: "Kontrastsız toraks BT, 1 mm kesit. Ek bilgi yok." },
  { lang: "en", table: parsePhraseTable("Kontrastsız toraks BT, 1 mm kesit. = Non-contrast chest CT, 1 mm slices.") },
);
const techText = partialMatch.sections[1].text;
ok(techText.startsWith("Non-contrast chest CT") && techText.includes("Ek bilgi yok."), `ikinci cümle kaynak dilde kalır (${techText})`);

// 4) Tam kapsam: tüm cümleler eşleşince «tam».
const full = parsePhraseTable(
  [
    "Sağ akciğer üst lobda 8 mm nodül saptandı. = An 8 mm nodule was found in the upper lobe of the right lung.",
    "Plevral efüzyon yok. = There is no pleural effusion.",
    "Lenfadenopati izlenmedi. = No lymphadenopathy was observed.",
    "Kontrastsız toraks BT, 1 mm kesit. = Non-contrast chest CT, 1 mm slices.",
    "Göğüs ağrısı ve nefes darlığı. = Chest pain and shortness of breath.",
    "Sağ akciğer üst lobda 8 mm nodül; kontrol önerilir. = 8 mm nodule in the upper lobe of the right lung; follow-up is recommended.",
    "3 ay sonra kontrol BT. = Follow-up CT in 3 months.",
  ].join("\n"),
  { source: "kurum-en-tam.txt", lang: "en" },
);
const fullEn = localizeReport(REPORT, { lang: "en", table: full });
ok(fullEn.coverage === 100 && fullEn.state === "tam", `tam kapsam (${fullEn.coverage}%, ${fullEn.state})`);
ok(fullEn.sections.every((s) => s.untranslated.length === 0), "tam çeviride çevrilmemiş cümle yok");
ok(fullEn.notice.includes("eşleşme kapsamı tam") && fullEn.notice.includes("onayı doğrulanmadı"), `tam çeviri uyarısı (${fullEn.notice})`);

// Güvenlik: yuvarlanan yüzde, aynı metin ve yanlış dil tam çeviri değildir.
const many = Array.from({ length: 201 }, (_, i) => `Deneme cümlesi ${i}.`);
const almost = parsePhraseTable(many.slice(0, 200).map((v, i) => `${v} = Sample sentence ${i}.`).join("\n"), { lang: "en" });
const rounded = localizeReport({ findingsText: many.join(" ") }, { lang: "en", table: almost });
ok(rounded.coverage === 99 && rounded.state === "kismi", "yuvarlanan yüzde eksik eşleşmeyi tam göstermez");
const same = localizeReport({ findingsText: "Aynı metin burada kalıyor." }, { lang: "en", table: parsePhraseTable("Aynı metin burada kalıyor. = Aynı metin burada kalıyor.") });
ok(same.state === "yok", "aynı kaynak ve hedef eşleşmesi çeviri sayılmaz");
const wrongLang = localizeReport({ findingsText: "Plevral efüzyon yok." }, { lang: "de", table });
ok(wrongLang.state === "yok" && wrongLang.tableWarnings.some((w) => w.includes("uyuşmuyor")), "farklı hedef dil tablosu uygulanmaz");
ok(localizedReportToText(fullEn, { approved: true }).includes("çeviri ve tablo onayı doğrulanmadı"), "kaynak onayı çeviri onayı değildir");

// 5) Tablo doğrulaması: her hata satır numaralı.
const bad = parsePhraseTable(
  [
    "Kısa = Shrt",                                  // 1: kaynak çok kısa
    "Bu cümle yeterince uzun. =",                    // 2: hedef boş
    "Biçimsiz satır buraya",                        // 3: biçim hatası
    "Bu cümle yeterince uzun. = This sentence is long enough.",
    "Bu cümle yeterince uzun. = This sentence is long enough!", // 5: yinelenen
    "Aynı metin burada kalıyor. = Aynı metin burada kalıyor.",  // 6: kaynak=hedef
  ].join("\n"),
);
ok(bad.errors.length === 3, `üç hata (${bad.errors.length})`);
ok(bad.errors[0].startsWith("satır 1:") && bad.errors[1].startsWith("satır 2:") && bad.errors[2].startsWith("satır 3:"), "hatalar satır numarasıyla");
ok(bad.accepted === 3, `üç satır kabul; yinelenen iki kez sayılır, son satır geçerli (${bad.accepted})`);
ok(bad.entries.get(normalizePhrase("Bu cümle yeterince uzun.")) === "This sentence is long enough!", "yinelenen satırda son satır geçerli");
ok(bad.warnings.some((w) => w.includes("satır 5")) && bad.warnings.some((w) => w.includes("aynı")), "yinelenen ve kaynak=hedef uyarı üretir");
ok(parsePhraseTable("").errors.length === 1, "boş tablo reddedilir");

// 6) Kaynak dil = hedef dil: çeviri gerekmez, kapsam %100.
const tr = localizeReport(REPORT, { lang: "tr", sourceLang: "tr", table });
ok(tr.state === "tam" && tr.coverage === 100 && tr.notice === "", "kaynak dille aynı dilde uyarı yok");
ok(tr.sections[0].heading === "Klinik bilgi", "Türkçe başlık korunur");

// 7) Arapça: rtl + kendi başlıkları.
const ar = localizeReport({ ...REPORT }, { lang: "ar" });
ok(ar.dir === "rtl" && ar.lang === "ar", "Arapça rtl");
ok(ar.strings.reportTitle.length > 0 && !/[A-Za-z]/.test(ar.strings.reportTitle), `Arapça başlık Latin harfi içermez (${ar.strings.reportTitle})`);
ok(ar.sections[2].heading !== noTable.sections[2].heading, "başlıklar dile göre değişir");

// 8) Boş bölüm: hedef dilde "ek bilgi yok", kapsam hesabını bozmaz.
const empty = localizeReport({ ...REPORT, recommendation: "" }, { lang: "de" });
const rec = empty.sections.find((s) => s.id === "recommendation")!;
ok(rec.state === "bos" && rec.text === bodyStrings("de").empty, `boş bölüm Almanca yazılır (${rec.text})`);
ok(rec.pieces === 0, "boş bölüm kapsam paydasına girmez");

// 9) Bölüm başlığı kurum standardına çekilebilir (gövde metni değişmez).
const custom = applyBodyOverrides(bodyStrings("en"), { impression: "Conclusion", findings: "Findings" });
ok(custom.impression === "Conclusion" && custom.reportTitle === bodyStrings("en").reportTitle, "yalnız verilen başlık değişir");
ok(applyBodyOverrides(bodyStrings("en"), { impression: "  " }).impression === "Impression", "boş geçersiz kılma yok sayılır");

// 10) Metin çıktısı: çeviri durumu belgenin BAŞINDA.
const out = localizedReportToText(en, { patientName: "A. Yılmaz", studyDate: "2026-12-10", modality: "CT", approved: false });
const lines = out.split("\n");
ok(lines[0] === bodyStrings("en").reportTitle, "ilk satır rapor başlığı");
ok(out.indexOf("KISMİ") < out.indexOf("Technique:"), "çeviri durumu bölümlerden ÖNCE yazılır");
ok(out.includes(bodyStrings("en").notApproved), "onaysız uyarısı metinde");
ok(localizedReportToText(fullEn, { approved: true }).includes(bodyStrings("en").approved), "onaylı metin onay satırı taşır");

// 11) Cümle bölme: noktalama ve boşluk duyarlı.
assert.deepEqual(splitSentences("Bir. İki! Üç?"), ["Bir.", "İki!", "Üç?"]);
assert.deepEqual(splitSentences("   "), []);
ok(splitSentences("a.b c.").length === 1, "noktadan sonra boşluk yoksa bölünmez (ör. 1.5 mm)");
ok(normalizePhrase("  «Merhaba   dünya» ") === "Merhaba dünya", "normalizasyon boşluk ve tırnakları temizler");

// 12) Dürüstlük: modül ağ çağrısı yapmaz, çeviri servisi kullanmaz.
const src = readFileSync(new URL("../src/lib/reportBodyI18n.ts", import.meta.url), "utf8");
ok(!/fetch\(|https?:\/\//.test(src), "modül ağ çağrısı yapmaz");
ok(/makine çevirisi yok/i.test(src), "kaynak, makine çevirisi yapılmadığını yazar");
ok(/hekim onayı/i.test(src), "kaynak, hekim onayı gerektiğini yazar");

console.log(`\nRapor gövdesi çok dillilik testleri geçti (${pass} doğrulama).`);
