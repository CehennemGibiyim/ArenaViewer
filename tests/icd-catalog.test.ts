/**
 * d-icd: kurum kodlama veritabanı testleri (saf + sözleşme).
 *
 * Doğrulananlar: kod/terim/puan doğrulaması (kırpma yok), yinelenen ve sınır
 * reddi, depo normalizasyonu (bozuk satır sayılır), öneri birleştirme sırası
 * (kurum önce, kaynak işaretli), kurum uygunluk kuralının yerleşik kurala göre
 * önceliği, eşleşme yoksa **uydurma puan üretilmemesi** ve dürüstlük/lisans
 * etiketleri. Ayrıca rotanın yetki + no-store + denetim sözleşmesi metin
 * düzeyinde sınanır (denetime kod/etiket metni yazılmamalı).
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { appropriatenessFor, isValidIcd10, termMatches } from "../src/lib/icd10";
import {
  ICD_APPROX_LABEL, ICD_LICENCE_NOTE, MAX_ICD_ENTRIES, MAX_ICD_TERMS, MAX_SCORE,
  addIcdEntry, addRule, compareIcdEntries, emptyIcdCatalog, groupIcdEntries, groupRules,
  icdCatalogSummary, icdDisplayLine, icdKey, normalizeAppropriatenessRule, normalizeIcdCatalog,
  normalizeIcdEntry, normalizeTerms, removeIcdEntry, removeRule, rulesForScoring,
  suggestIcdWithInstitution, type InstitutionIcdCatalog,
} from "../src/lib/icdCatalog";

let n = 0;
const ok = (cond: boolean, msg: string) => { assert.ok(cond, msg); n++; };

const cat = (over: Partial<InstitutionIcdCatalog> = {}): InstitutionIcdCatalog => ({
  ...emptyIcdCatalog(), ...over,
});

// 1) Kod girişi: normalizasyon + reddetme (kırpma yok).
{
  const r = normalizeIcdEntry({ code: " s52.5 ", label: "  Radius distali   kırığı ", terms: "Distal radius, radius kırığı, Distal  Radius" });
  ok(r.ok, "geçerli kod girişi kabul edilir");
  if (r.ok) {
    ok(r.value.code === "S52.5", "kod büyük harfe çevrilir");
    ok(r.value.label === "Radius distali kırığı", "etiket boşlukları tekleştirilir");
    ok(r.value.terms[0] === "distal radius", "terim küçük harfe çevrilir");
    ok(r.value.terms.length === 2, "yinelenen terim tekilleştirilir");
  }
  ok(!normalizeIcdEntry({ code: "XX1", label: "a", terms: "b c" }).ok, "geçersiz ICD kodu reddedilir");
  ok(!normalizeIcdEntry({ code: "S52.5", label: "", terms: "kırık" }).ok, "boş etiket reddedilir");
  ok(!normalizeIcdEntry({ code: "S52.5", label: "x".repeat(121), terms: "kırık" }).ok, "uzun etiket reddedilir");
  ok(!normalizeIcdEntry({ code: "S52.5", label: "Kırık", terms: "" }).ok, "terimsiz kod reddedilir");
  const short = normalizeIcdEntry({ code: "S52.5", label: "Kırık", terms: "x" });
  ok(!short.ok && short.code === "terim-kisa", "tek harfli terim reddedilir");
  const many = normalizeIcdEntry({ code: "S52.5", label: "Kırık", terms: Array.from({ length: MAX_ICD_TERMS + 1 }, (_, i) => `terim${i}`).join(",") });
  ok(!many.ok && many.code === "terim-cok", "terim sayısı sınırı uygulanır");
  const t = normalizeTerms(["Ağrı", "ağrı", " "]);
  ok(t.ok && t.value.length === 1, "terim listesi tekilleşir, boşlar atılır");
  ok(isValidIcd10("J18.9") && !isValidIcd10("S"), "ICD biçim denetimi korunur");
}

// 2) Uygunluk kuralı: modalite/puan/terim doğrulaması.
{
  const r = normalizeAppropriatenessRule({ modality: "ct", bodyPart: "toraks", score: "9", terms: "pnömotoraks, travma", note: "  Travma şüphesi " });
  ok(r.ok, "geçerli kural kabul edilir");
  if (r.ok) {
    ok(r.value.modality === "CT" && r.value.bodyPart === "TORAKS", "modalite/bölge büyük harf");
    ok(r.value.score === 9, "puan sayıya çevrilir");
    ok(r.value.note === "Travma şüphesi", "gerekçe temizlenir");
  }
  const badScore = normalizeAppropriatenessRule({ modality: "CT", score: 0, terms: "travma" });
  ok(!badScore.ok && badScore.code === "puan-gecersiz", "0 puan reddedilir (1–9)");
  ok(!normalizeAppropriatenessRule({ modality: "CT", score: MAX_SCORE + 1, terms: "travma" }).ok, "9 üstü puan reddedilir");
  ok(!normalizeAppropriatenessRule({ modality: "CT", score: 2.5, terms: "travma" }).ok, "kesirli puan reddedilir");
  ok(!normalizeAppropriatenessRule({ modality: "ZZ", score: 5, terms: "travma" }).ok, "geçersiz modalite reddedilir");
  const auto = normalizeAppropriatenessRule({ modality: "MR", score: 7, terms: "nöbet" });
  ok(auto.ok && auto.value.note.includes("7/9"), "gerekçe boşsa üretilen metin puanı söyler");
}

// 3) Depo normalizasyonu: bozuk satır atlanır/sayılır, yinelenen tekilleşir.
{
  const norm = normalizeIcdCatalog({
    entries: [
      { code: "S52.5", label: "Radius kırığı", terms: "distal radius" },
      { code: "S52.5", label: "Radius kırığı", terms: "radius" }, // yinelenen
      { code: "BAD", label: "Geçersiz", terms: "x y" }, // bozuk
      { code: "M54.5", label: "Bel ağrısı", terms: "bel ağrısı" },
    ],
    rules: [
      { modality: "CT", bodyPart: "TORAKS", score: 9, terms: "pnömotoraks", note: "Yüksek" },
      { modality: "CT", bodyPart: "TORAKS", score: 9, terms: "pnömotoraks", note: "Yüksek" }, // yinelenen
      { modality: "XX", score: 3, terms: "x y" }, // bozuk
    ],
  });
  ok(norm.entries.length === 2, "geçerli kodlar korunur");
  ok(norm.rules.length === 1, "geçerli kural korunur");
  ok(norm.dropped === 2, "bozuk satırlar sayılır (sessiz kayıp yok)");
  ok(norm.duplicates === 2, "yinelenen satırlar sayılır");
  ok(norm.entries[0].code === "M54.5" && norm.entries[1].code === "S52.5", "kodlar sıralı");
  const legacy = normalizeIcdCatalog([{ code: "J18.9", label: "Pnömoni", terms: "pnömoni" }]);
  ok(legacy.entries.length === 1 && legacy.rules.length === 0, "eski düz dizi biçimi okunur");
  ok(normalizeIcdCatalog(null).entries.length === 0, "boş girdi çökmez");
}

// 4) Ekle/sil + sınır + yinelenen.
{
  const c1 = addIcdEntry(cat(), { code: "S52.5", label: "Radius kırığı", terms: "distal radius" });
  ok(c1.ok, "kod eklenir");
  const dup = c1.ok ? addIcdEntry(c1.value, { code: "s52.5", label: "radius kırığı", terms: "radius" }) : null;
  ok(dup != null && !dup.ok && dup.code === "yinelenen", "aynı kod+etiket 409 koduna düşer");
  const inCatalog = c1.ok ? c1.value : cat();
  const removed = removeIcdEntry(inCatalog, { code: "S52.5" });
  ok(removed.ok && removed.value.entries.length === 0, "kod koduyla silinir");
  ok(!removeIcdEntry(inCatalog, { code: "Z99.9" }).ok, "olmayan kod silinemez");

  const full: InstitutionIcdCatalog = cat({
    entries: Array.from({ length: MAX_ICD_ENTRIES }, (_, i) => ({ code: `M${10 + i}.9`, label: `Tanı ${i}`, terms: [`terim${i}`] })),
  });
  const over = addIcdEntry(full, { code: "S52.5", label: "Radius", terms: "radius" });
  ok(!over.ok && over.code === "sinir", "kod sınırında ekleme reddedilir");

  const r1 = addRule(cat(), { modality: "CT", bodyPart: "TORAKS", score: 9, terms: "pnömotoraks", note: "Yüksek" });
  ok(r1.ok, "kural eklenir");
  const rDup = r1.ok ? addRule(r1.value, { modality: "CT", bodyPart: "TORAKS", score: 9, terms: "pnömotoraks", note: "yüksek" }) : null;
  ok(rDup != null && !rDup.ok && rDup.code === "yinelenen", "aynı kural 409 koduna düşer");
  const rRemoved = r1.ok ? removeRule(r1.value, r1.value.rules[0]) : null;
  ok(rRemoved != null && rRemoved.ok && rRemoved.value.rules.length === 0, "kural silinir");
}

// 5) Öneri birleştirme: kurum önce, kaynak işaretli, yinelenen kod tek kez.
{
  const entries = [
    { code: "S52.5", label: "Radius distali kırığı", terms: ["distal radius"] },
    { code: "M25.5", label: "Eklem ağrısı", terms: ["eklem ağrısı"] },
  ];
  const s = suggestIcdWithInstitution("Distal radius kırığı ve eklem ağrısı", entries, 6);
  ok(s.length > 0 && s[0].source === "kurum", "kurum önerisi başta");
  ok(s.some((x) => x.code === "S52.5" && x.source === "kurum"), "kurum kodu listelenir");
  ok(s.filter((x) => x.code === "S52.5").length === 1, "aynı kod iki kez yazılmaz (kurum yazımı korunur)");
  ok(s.every((x) => x.source === "kurum" || x.source === "yerlesik"), "her satır kaynaklı");
  const limited = suggestIcdWithInstitution("distal radius kırığı eklem ağrısı bel ağrısı pnömoni", entries, 2);
  ok(limited.length === 2, "limit uygulanır");
  const none = suggestIcdWithInstitution("tamamen ilgisiz metin", [], 6);
  ok(none.every((x) => x.source === "yerlesik"), "kurum kataloğu yoksa davranış eskisi gibi");
  const hitOrder = suggestIcdWithInstitution("distal radius eklem ağrısı", [
    { code: "A00.0", label: "Tek terim", terms: ["eklem ağrısı"] },
    { code: "B00.0", label: "İki terim", terms: ["distal radius", "eklem ağrısı"] },
  ], 3);
  ok(hitOrder[0].code === "B00.0", "daha çok terim eşleşen kural önce gelir");
}

// 6) Uygunluk: kurum kuralı önceliği, eşleşme yoksa null (uydurma puan yok).
{
  const rules = rulesForScoring([
    { modality: "CT", bodyPart: "TORAKS", score: 9, terms: ["pnömotoraks"], note: "Kurum: yüksek" },
    { modality: "CT", bodyPart: "TORAKS", score: 3, terms: ["rutin"], note: "Kurum: düşük" },
  ]);
  const inst = appropriatenessFor("CT", "TORAKS", "Pnömotoraks şüphesi", { institutionRules: rules });
  ok(inst.score === 9 && inst.source === "kurum", "kurum kuralı puanı uygulanır");
  ok(inst.note.includes("kurum kuralı") && inst.note.includes("9/9"), "kaynak ve puan gerekçede görünür");
  const tieInst = appropriatenessFor("CT", "TORAKS", "Pnömotoraks", { institutionRules: [] });
  ok(tieInst.score === 9 && tieInst.source === "yerlesik", "kurum kuralı yoksa yerleşik kural");
  const lowInst = appropriatenessFor("CT", "TORAKS", "Rutin kontrol", { institutionRules: rulesForScoring([{ modality: "CT", bodyPart: "TORAKS", score: 1, terms: ["rutin"], note: "Kurum: gereksiz" }]) });
  ok(lowInst.score === 2 && lowInst.source === "yerlesik", "daha yüksek puan kazanır (kurum 1 < yerleşik 2)");
  const tie = appropriatenessFor("MR", "BEYIN", "Yeni nöbet", { institutionRules: rulesForScoring([{ modality: "MR", bodyPart: "BEYIN", score: 8, terms: ["nöbet"], note: "Kurum eşit" }]) });
  ok(tie.source === "kurum", "eşit puanda kurum kuralı seçilir");
  const none = appropriatenessFor("CT", "TORAKS", "Bilinmeyen endikasyon", { institutionRules: rules });
  ok(none.score === null && none.source === null, "eşleşme yoksa puan null (uydurulmaz)");
  ok(none.note.includes("klinisyen"), "eşleşmeme gerekçesi yazılır");
  const empty = appropriatenessFor("CT", "TORAKS", "   ");
  ok(empty.score === null && empty.note.includes("boş"), "boş endikasyonda gerekçeli null");
  const otherPart = appropriatenessFor("CT", "ABDOMEN", "Pnömotoraks", { institutionRules: rules });
  ok(otherPart.score === null, "bölge uyuşmazsa kural uygulanmaz");
}

// 7) Metin biçimleri, gruplama, özet, dürüstlük etiketleri.
{
  ok(termMatches("distal radius", "Distal radius kırığı"), "terim eşleşmesi Türkçe küçültmeyle");
  ok(!termMatches("kırık", "kırıklar"), "kelime sınırı: çekim eki eşleşmez");
  ok(termMatches("ağrı", "AĞRI ve şişlik"), "büyük harf eşleşir");
  ok(!termMatches("a", "ağrı"), "tek harfli terim eşleşmez");
  ok(!termMatches("a.b", "axb"), "terim regex gibi yorumlanmaz (nokta kaçırılır)");
  const entries = [
    { code: "S52.5", label: "Radius", terms: ["radius"] },
    { code: "M25.5", label: "Eklem", terms: ["eklem"] },
    { code: "S82.1", label: "Tibia", terms: ["tibia"] },
  ];
  const groups = groupIcdEntries(entries);
  ok(groups.map((g) => g.chapter).join(",") === "M,S", "kodlar ilk harfe göre gruplanır");
  ok(groups[1].items.map((e) => e.code).join(",") === "S52.5,S82.1", "grup içi sıra kod sırası");
  ok(compareIcdEntries(entries[0], entries[2]) < 0, "kod karşılaştırması kararlı");
  const rg = groupRules([
    { modality: "CT", bodyPart: "", score: 5, terms: ["a b"], note: "Bir" },
    { modality: "MR", bodyPart: "BEYIN", score: 7, terms: ["c d"], note: "İki" },
  ]);
  ok(rg.length === 2 && rg[0].modality === "CT", "kurallar modaliteye göre gruplanır");
  ok(icdKey({ code: "s52.5", label: "Radius" }) === icdKey({ code: "S52.5", label: "radius" }), "anahtar harf duyarsız");
  ok(icdCatalogSummary(emptyIcdCatalog()).includes("boş"), "boş katalog özeti dürüst");
  const s = icdCatalogSummary({
    entries: [{ code: "S52.5", label: "Radius", terms: ["radius"] }],
    rules: [{ modality: "CT", bodyPart: "TORAKS", score: 8, terms: ["travma"], note: "Yüksek" }],
  });
  ok(s.includes("1 kurum kodu") && s.includes("1 uygunluk kuralı"), `özet sayıları doğru (${s})`);
  ok(s.includes("yüksek uygunluk"), "yüksek uygunluk sayısı özette");
  ok(icdDisplayLine({ code: "S52.5", label: "Radius", source: "kurum" }).includes("kurum kodu"), "bası satırı kaynağı yazar");
  ok(icdDisplayLine({ code: "S52.5", label: "Radius", source: "yerlesik" }).includes("yaklaşık eşleme"), "bası satırı yaklaşık eşleme der");
  ok(ICD_APPROX_LABEL.includes("hekim onayı"), "dürüstlük etiketi hekim onayını söyler");
  ok(ICD_LICENCE_NOTE.includes("lisans"), "lisans sınırı yazılı");
}

// 8) Sözleşme: rota yetki + no-store, denetim yalnız sayı (metin kopyalanmaz).
{
  const route = readFileSync(join(process.cwd(), "src/app/api/templates/icd/route.ts"), "utf8");
  const repo = readFileSync(join(process.cwd(), "src/lib/server/icdRepo.ts"), "utf8");
  ok(route.includes("authorize(req)") && route.includes('authorize(req, [...WRITE_ROLES])'), "GET oturumlu, yazma rollü");
  ok(route.includes('WRITE_ROLES = ["yonetici", "radyolog"]'), "yazma rolleri radyolog/yönetici");
  ok(route.includes('"Cache-Control": "no-store"'), "yanıtlar önbelleklenmez");
  ok(route.includes("normalizeIcdCatalog") && route.includes("dropped > 0"), "geçersiz satır sessizce kırpılmaz");
  ok(repo.includes("template.icd_save"), "denetim eylemi tanımlı");
  ok(!/entries:\s*p\.catalog\.entries(?!\.length)/.test(repo.split("await audit")[1] ?? ""), "denetime kod listesi yazılmaz");
  ok(repo.includes("entries: p.catalog.entries.length") && repo.includes("rules: p.catalog.rules.length"), "denetime yalnız sayılar");
  ok(repo.includes("template.icd"), "ayar anahtarı kurum kapsamlı");
}

if (n === 0) { console.error("Hiç test çalışmadı"); process.exit(1); }
console.log(`Tüm d-icd kurum kodlama testleri geçti (${n} doğrulama).`);
