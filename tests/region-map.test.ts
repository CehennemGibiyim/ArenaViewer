/**
 * Bölge eşlemesi (`src/lib/regionMap.ts`) — saf kurallar.
 *
 * Kanıtlanan: normalization (Türkçe/İngilizce yazım farkları), sözlük sırası
 * (birleşik metinlerde geniş alan), kurum eşlemesinin sözlükten **önce**
 * gelmesi ve sıra anlamı, yalnız CT/BT, uydurma atama yapılmaması, gövde
 * doğrulama (bölge/çift/uzunluk/sınır) ve eşlenemeyen bölüm sayımı.
 */
import assert from "node:assert/strict";
import {
  isIonizingModality, normalizeRegionText, parseRegionMapPayload, parseRegionMapSetting,
  regionForStudy, resolveRegion, serializeRegionMap, unmatchedBodyParts, type RegionMapEntry,
} from "../src/lib/regionMap";

let n = 0;
const ok = (c: boolean, m: string) => { assert.ok(c, m); n++; };

// ── 1) Normalization ──
ok(normalizeRegionText("BT TORAKS") === "bt toraks", "büyük harf küçülür");
ok(normalizeRegionText("  Kraniyal—BT  ") === "kraniyal bt", "noktalama boşluğa döner");
ok(normalizeRegionText("KRANİYAL") === "kraniyal", "noktalı İ sadeleşir");
ok(normalizeRegionText("KARIN") === "karin" && normalizeRegionText("KARİN?") === "karin", "Türkçe diakritik");
ok(normalizeRegionText("Göğüs") === "gogus", "şapkalı harfler");
ok(normalizeRegionText("") === "" && normalizeRegionText(undefined) === "", "boş güvenli");

// ── 2) Modalite ──
ok(isIonizingModality("CT") && isIonizingModality("BT") && isIonizingModality("cta"), "CT/BT iyonlaştırıcı");
ok(!isIonizingModality("MR") && !isIonizingModality("US") && !isIonizingModality(""), "MR/US değil");

// ── 3) Sözlük ──
const r = (part: string, mod = "CT") => regionForStudy(mod, part);
ok(r("CHEST") === "chest" && r("TORAKS") === "chest" && r("Göğüs BT") === "chest", "toraks eşanlamları");
ok(r("KRANİYAL") === "head" && r("BEYİN") === "head" && r("SINUS") === "head", "kafa eşanlamları");
ok(r("LOMBER") === "spine" && r("SERVİKAL") === "spine", "omurga");
ok(r("KARIN") === "abdomen" && r("ABDOMEN") === "abdomen", "abdomen");
ok(r("KALÇA") === "pelvis", "pelvis");
ok(r("TORAKS+ABDOMEN") === "abdomen", "birleşik metinde abdomen kazanır");
ok(r("BOYUN") === "neck", "boyun");
ok(r("EL") === null && r("", "CT") === null, "tanınmayan bölge null");
ok(r("CHEST", "MR") === null, "MR eşlenmez");
ok(regionForStudy("CT", "BILINMEYEN", { seriesDescription: "BT TORAKS" }) === "chest", "seri açıklaması ipucu olarak kullanılır");
ok(regionForStudy("CT", "BILINMEYEN", { protocolName: "TORAKS DUSUK DOZ" }) === "chest", "protokol adı ipucu");

// ── 4) Kurum eşlemesi ──
const map: RegionMapEntry[] = [
  { match: "toraks dusuk doz", region: "chest" },
  { match: "akciger", region: "chest" },
];
ok(resolveRegion({ modality: "CT", bodyPart: "AKCIGER" }, map).source === "kurum", "kurum eşlemesi sözlükten önce");
ok(resolveRegion({ modality: "CT", bodyPart: "AKCIGER" }, []).source === "sozluk", "eşleme yoksa sözlük");
ok(resolveRegion({ modality: "CT", bodyPart: "EL" }, map).region === null, "eşleme kapsamı dışı null");
const override: RegionMapEntry[] = [{ match: "toraks", region: "abdomen" }];
ok(resolveRegion({ modality: "CT", bodyPart: "TORAKS" }, override).region === "abdomen", "kurum eşlemesi sözlüğü ezer");
ok(resolveRegion({ modality: "CT", bodyPart: "TORAKS" }, override).match === "toraks", "eşleşen metin bildirilir");
const ordered: RegionMapEntry[] = [{ match: "toraks dusuk", region: "chest" }, { match: "toraks", region: "abdomen" }];
ok(resolveRegion({ modality: "CT", bodyPart: "TORAKS DUSUK DOZ" }, ordered).region === "chest", "liste sırası anlamlı: özel kural önce");
ok(resolveRegion({ modality: "MR", bodyPart: "TORAKS" }, override).region === null, "eşleme MR'ı CT yapmaz");
// Kelime sınırı: kısa eşleme başka kelimenin içinde yakalanmaz.
ok(resolveRegion({ modality: "CT", bodyPart: "PELVIS" }, [{ match: "el", region: "chest" }]).region === "pelvis", "kısa eşleme «pelvis» içinde yakalanmaz");

// ── 5) Gövde doğrulama ──
const good = parseRegionMapPayload({ entries: [{ match: "  Toraks Düşük  ", region: "chest" }] });
ok(good.ok && good.entries[0].match === "toraks dusuk" && good.entries[0].region === "chest", "gövde normalize edilerek saklanır");
ok(parseRegionMapPayload([{ match: "toraks", region: "chest" }]).ok, "dizi de kabul");
for (const [body, why] of [
  [{ entries: [{ match: "toraks", region: "kalp" }] }, "bilinmeyen bölge"],
  [{ entries: [{ match: "toraks", region: "chest" }, { match: "TORAKS", region: "head" }] }, "çift metin (normalize sonrası)"],
  [{ entries: [{ match: "a", region: "chest" }] }, "çok kısa metin"],
  [{ entries: [{ match: "x".repeat(200), region: "chest" }] }, "çok uzun metin"],
  [{ entries: Array.from({ length: 51 }, (_, i) => ({ match: `p${i}`, region: "chest" })) }, "sınır aşımı"],
  [{}, "eksik entries"],
  [null, "boş gövde"],
] as [unknown, string][]) {
  const res = parseRegionMapPayload(body);
  ok(!res.ok, `reddedilir: ${why}`);
}
ok(parseRegionMapPayload({ entries: [] }).ok, "boş liste geçerli (eşlemeleri temizleme)");

const set = parseRegionMapSetting(serializeRegionMap({ entries: map, updatedBy: "dr" }));
ok(!!set && set.entries.length === 2 && set.updatedBy === "dr", "ayar JSON'u gidiş-dönüş");
ok(parseRegionMapSetting("{bozuk") === null && parseRegionMapSetting("") === null, "bozuk/boş ayar null");

// ── 6) Eşlenemeyen bölümler ──
const bare = unmatchedBodyParts([
  { modality: "CT", bodyPart: "EL" },
  { modality: "CT", bodyPart: "el" },
  { modality: "CT", bodyPart: "Ayak" },
  { modality: "CT", bodyPart: "" },
  { modality: "CT", bodyPart: "TORAKS" },
  { modality: "MR", bodyPart: "EL" },
], map);
ok(bare.length === 3, "yazım farkları tek satırda gruplanır (EL+el)");
ok(bare[0].studies === 2 && bare[0].label.toLowerCase() === "el", "en çok görülen önce");
ok(!bare.some((x) => x.label === "TORAKS"), "eşlenen bölüm listede yok");
ok(!bare.some((x) => x.label === "EL" && x.studies > 2), "MR çalışması sayılmaz");
ok(unmatchedBodyParts([{ modality: "CT", bodyPart: "" }])[0].label === "(gövde bölümü boş)", "boş bölüm etiketlenir");

console.log(`Bölge eşlemesi kuralları geçti (${n} madde).`);
