/**
 * r-template: kuruma özel endikasyon kataloğu testleri (saf).
 *
 * Doğrulananlar: giriş doğrulama (modalite/bölge/uzunluk), kırpma yapılmaması,
 * tekilleştirme, sıralama, sınır, silme, öneri listesine birleştirme sırası,
 * özet metni ve yönetim ekranının gruplaması.
 */
import assert from "node:assert/strict";
import {
  CATALOG_MODALITIES, MAX_BODY_PART, MAX_CATALOG_ENTRIES,
  addCatalogEntry, catalogKey, catalogSummary, compareEntries, groupCatalog,
  isCatalogModality, mergeIndications, normalizeCatalog, normalizeCatalogEntry, removeCatalogEntry,
  type InstitutionIndication,
} from "../src/lib/indicationCatalog";
import { INDICATION_MAX, indicationPicks } from "../src/lib/templateIndications";

let n = 0;
const ok = (cond: boolean, msg: string) => { assert.ok(cond, msg); n++; };

const entry = (modality: string, bodyPart: string, label: string): InstitutionIndication =>
  ({ modality: modality as InstitutionIndication["modality"], bodyPart, label });

// 1) Normalizasyon: modalite büyük harf, bölge büyük harf, boşluklar tek.
{
  const r = normalizeCatalogEntry({ modality: " ct ", bodyPart: " toraks ", label: "  Preoperatif   değerlendirme " });
  ok(r.ok, "geçerli giriş kabul edilir");
  if (r.ok) {
    ok(r.value.modality === "CT", "modalite büyük harfe çevrilir");
    ok(r.value.bodyPart === "TORAKS", "gövde bölgesi büyük harfe çevrilir");
    ok(r.value.label === "Preoperatif değerlendirme", "etiket boşlukları tekleştirilir");
  }
  const mods = CATALOG_MODALITIES.join(",");
  ok(mods.includes("CT") && mods.includes("PT") && mods.includes("OT"), "modalite kümesi şablon motorunu kapsar");
  ok(isCatalogModality("mr") && !isCatalogModality("XX"), "modalite beyaz listesi harf duyarsız");
}

// 2) Reddedilen girişler: geçersiz modalite, boş etiket, aşırı uzun etiket/bölge.
{
  const badMod = normalizeCatalogEntry({ modality: "XX", label: "Endikasyon" });
  ok(!badMod.ok && badMod.code === "modalite-gecersiz", "geçersiz modalite reddedilir");
  const empty = normalizeCatalogEntry({ modality: "CT", label: "   " });
  ok(!empty.ok && empty.code === "etiket-bos", "boş etiket reddedilir");
  const longLabel = normalizeCatalogEntry({ modality: "CT", label: "a".repeat(INDICATION_MAX + 1) });
  ok(!longLabel.ok && longLabel.code === "etiket-uzun", "121 karakterlik etiket reddedilir (kırpılmaz)");
  const okLabel = normalizeCatalogEntry({ modality: "CT", label: "a".repeat(INDICATION_MAX) });
  ok(okLabel.ok, "tam 120 karakter kabul edilir");
  const longPart = normalizeCatalogEntry({ modality: "CT", bodyPart: "B".repeat(MAX_BODY_PART + 1), label: "x" });
  ok(!longPart.ok && longPart.code === "bolge-uzun", "aşırı uzun gövde bölgesi reddedilir");
  const control = normalizeCatalogEntry({ modality: "CT", label: "a\u0000b\u001fc" });
  ok(control.ok && control.value.label === "a b c", "kontrol karakterleri boşluğa çevrilir");
}

// 3) Kapsam anahtarı: yazım/boşluk farkı aynı anahtarı üretir.
{
  const a = catalogKey(entry("CT", "toraks", "Akut inme"));
  const b = catalogKey(entry("ct", " TORAKS ", "akut   İNME"));
  ok(a === b, "anahtar yazım/büyük-küçük harf ve boşluk farkını yutar");
  ok(catalogKey(entry("CT", "", "Akut inme")) !== a, "bölge farkı anahtarı değiştirir");
  ok(catalogKey(entry("MR", "TORAKS", "Akut inme")) !== a, "modalite farkı anahtarı değiştirir");
}

// 4) normalizeCatalog: bozuk satırlar atlanır ve sayılır, yinelenenler tekilleşir.
{
  const raw = [
    { modality: "CT", bodyPart: "TORAKS", label: "Preoperatif" },
    { modality: "CT", bodyPart: "toraks", label: "preoperatif" }, // yinelenen
    { modality: "XX", label: "Geçersiz modalite" },              // atlanır
    { modality: "MR", label: "" },                                 // atlanır
    { modality: "MR", label: "Onkoloji konseyi" },
  ];
  const norm = normalizeCatalog(raw);
  ok(norm.entries.length === 2, "iki geçerli tekil giriş kalır");
  ok(norm.dropped === 2, "iki bozuk satır atlandı");
  ok(norm.duplicates === 1, "bir yinelenen tekilleştirildi");
  ok(norm.entries[0].label === "Preoperatif", "yinelenende ilk yazım korunur");
  const notArray = normalizeCatalog({ entries: [] });
  ok(notArray.entries.length === 0 && notArray.dropped === 0, "dizi olmayan girdi boş katalog verir");
}

// 5) Sınır: MAX_CATALOG_ENTRIES üzeri kırpılmaz, atlanır ve sayılır.
{
  const many = Array.from({ length: MAX_CATALOG_ENTRIES + 3 }, (_, i) => ({ modality: "CT", label: `Endikasyon ${i}` }));
  const norm = normalizeCatalog(many);
  ok(norm.entries.length === MAX_CATALOG_ENTRIES, "katalog sınırda durur");
  ok(norm.dropped === 3, "sınır üstü girişler atlandı olarak sayılır");
}

// 6) addCatalogEntry: ekleme, yinelenen, sınır.
{
  const start = [entry("CT", "TORAKS", "Preoperatif")];
  const added = addCatalogEntry(start, { modality: "CT", bodyPart: "TORAKS", label: "preoperatif " });
  ok(!added.ok && added.code === "yinelenen", "aynı kapsamda yinelenen ekleme reddedilir");
  const okAdd = addCatalogEntry(start, { modality: "CT", bodyPart: "", label: "Onkoloji konseyi" });
  ok(okAdd.ok && okAdd.value.length === 2, "yeni giriş eklenir");
  if (okAdd.ok) {
    ok(okAdd.value[0].bodyPart === "", "sıralamada modalite geneli önce gelir");
    ok(okAdd.value[1].bodyPart === "TORAKS", "bölgeye özel giriş sonra gelir");
    ok(start.length === 1, "girdi dizisi değiştirilmez (saf)");
  }
  const full = Array.from({ length: MAX_CATALOG_ENTRIES }, (_, i) => entry("CT", "", `x${i}`));
  const overflow = addCatalogEntry(full, { modality: "CT", label: "yeni" });
  ok(!overflow.ok && overflow.code === "sinir", "sınırda ek yazma reddedilir");
}

// 7) compareEntries: modalite → bölge (genel önce) → etiket (Türkçe sıralama).
{
  const list = [
    entry("MR", "", "b"),
    entry("CT", "TORAKS", "Çelik"),
    entry("CT", "", "Zemin"),
    entry("CT", "", "Akut"),
    entry("CT", "KAR", "Karaciğer"),
  ].sort(compareEntries);
  ok(list[0].modality === "CT" && list[list.length - 1].modality === "MR", "modaliteye göre sıralanır");
  const ct = list.filter((e) => e.modality === "CT");
  ok(ct[0].bodyPart === "" && ct[1].bodyPart === "", "genel girişler bölgeye özelden önce");
  ok(ct.filter((e) => e.bodyPart === "").map((e) => e.label).join(",") === "Akut,Zemin", "etiketler alfabetik");
  ok(ct.map((e) => e.bodyPart).filter((b) => b).join(",") === "KAR,TORAKS", "bölgeler alfabetik");
}

// 8) removeCatalogEntry: var olanı siler, olmayanı 404 nedeniyle reddeder.
{
  const list = [entry("CT", "", "A"), entry("MR", "", "B")];
  const rem = removeCatalogEntry(list, { modality: "ct", label: "a" });
  ok(rem.ok && rem.value.length === 1 && rem.value[0].label === "B", "eşleşen giriş silinir");
  const missing = removeCatalogEntry(list, { modality: "CT", label: "yok" });
  ok(!missing.ok && missing.code === "yinelenen", "bulunmayan giriş silinemez");
}

// 9) mergeIndications: taban önce, kurum girişleri bölgeye özel → genel → alfabetik.
{
  const base = ["Genel/değerlendirme", "Akut inme"];
  const inst = [
    entry("CT", "TORAKS", "Preoperatif"),
    entry("CT", "", "Kurum taraması"),
    entry("CT", "TORAKS", "Akut inme"),   // tabanda var
    entry("MR", "TORAKS", "MR girişi"),   // başka modalite
  ];
  const merged = mergeIndications(base, inst, "CT", "TORAKS");
  ok(merged[0] === "Genel/değerlendirme" && merged[1] === "Akut inme", "taban sırası korunur");
  ok(merged.join("|") === "Genel/değerlendirme|Akut inme|Preoperatif|Kurum taraması", "kurum girişleri doğru sırada, yinelenen yok");
  ok(!merged.includes("MR girişi"), "başka modalitenin girişi listeye girmez");
  const noPart = mergeIndications(base, inst, "CT", "KAR");
  ok(noPart.includes("Kurum taraması") && !noPart.includes("Preoperatif"), "bölge uyuşmazsa yalnız modalite geneli eklenir");
}

// 10) indicationPicks entegrasyonu: kurum girişleri yerleşik önerilerden SONRA,
//     şablon verisinden türeyen metinlerden ÖNCE gelir.
{
  const rows = [
    { id: 1, modality: "CT", indication: "Şablondan gelen" },
    { id: 2, modality: "CT", indication: "Akut inme" }, // yerleşikte var
  ];
  const picks = indicationPicks(rows, "CT", "TORAKS", [entry("CT", "TORAKS", "Kurum özel")]);
  ok(picks.includes("Kurum özel"), "kurum girişi öneri listesine girer");
  ok(picks.indexOf("Kurum özel") > picks.indexOf("Genel/değerlendirme"), "kurum girişi yerleşiklerden sonra");
  ok(picks.indexOf("Kurum özel") < picks.indexOf("Şablondan gelen"), "kurum girişi veri kaynaklı metinden önce");
  ok(picks.filter((p) => p === "Akut inme").length === 1, "yinelenen endikasyon tek kez yazılır");
  const none = indicationPicks(rows, "CT", "TORAKS");
  ok(!none.includes("Kurum özel"), "katalog verilmezse davranış eskisi gibi");
}

// 11) Özet ve gruplama.
{
  ok(catalogSummary([]) === "Kurum endikasyonu yok (yalnız yerleşik öneriler).", "boş katalog özeti");
  const s = catalogSummary([entry("CT", "", "A"), entry("CT", "TORAKS", "B"), entry("MR", "DİZ", "C")]);
  ok(s === "3 kurum endikasyonu · 2 modalite · 2 bölge · 1 modalite geneli", `özet metni doğru (${s})`);
  const groups = groupCatalog([entry("MR", "", "B"), entry("CT", "TORAKS", "A"), entry("CT", "", "C")]);
  ok(groups.length === 2 && groups[0].modality === "CT" && groups[1].modality === "MR", "gruplama modaliteye göre");
  ok(groups[0].items.map((e) => e.label).join(",") === "C,A", "grup içi sıra korunur (genel önce)");
}

// 12) Sürüm geçmişi bağı (r-template kalanı).
{
  const { readFileSync } = require("node:fs") as typeof import("node:fs");
  const path = require("node:path") as typeof import("node:path");
  const root = path.resolve(__dirname, "..");
  const read = (f: string) => readFileSync(path.join(root, f), "utf8");
  const route = read("src/app/api/templates/indications/route.ts");
  ok(route.includes("loadHistory"), "GET sürüm geçmişini de döndürür");
  ok(route.includes("restoreCatalogVersion"), "geri yükleme ucu var");
  ok(route.includes("export async function PATCH"), "PATCH geri yükleme dışa açık");
  ok(route.includes("WRITE_ROLES"), "geri yükleme yazma rolleriyle sınırlı");
  const repo = read("src/lib/server/indicationCatalogRepo.ts");
  ok(repo.includes("template.indications_restore"), "geri yükleme denetime yazılır");
  ok(repo.includes("pushVersion"), "yazmadan önce sürüm itilir");
  ok(/writeHistory\(pushed\.versions/.test(repo), "geçmiş önce yazılır (aksi hâlde geri dönüş yok)");
  const panel = read("src/components/IndicationCatalogPanel.tsx");
  ok(panel.includes('data-testid="indication-history"'), "panelde sürüm geçmişi bölümü var");
  ok(panel.includes("↩ Geri dön"), "geri dönme düğmesi var");
}

// 13) Onay akışı bağı (r-template kalanı: dört göz).
{
  const { readFileSync } = require("node:fs") as typeof import("node:fs");
  const path = require("node:path") as typeof import("node:path");
  const read = (f: string) => readFileSync(path.join(path.resolve(__dirname, ".."), f), "utf8");
  const route = read("src/app/api/templates/indications/route.ts");
  ok(route.includes('view') && route.includes('"onay"'), "GET onay görünümü var");
  ok(route.includes("createChangeRequest"), "talep açma uca bağlı");
  ok(route.includes("decideChangeRequest"), "karar uca bağlı");
  ok(route.includes("applyChangeRequest"), "uygulama uca bağlı");
  ok(route.includes("saveApprovalPolicy"), "kurum politikası yazılabilir");
  const repo = read("src/lib/server/indicationCatalogRepo.ts");
  ok(repo.includes("template.indications_approval_policy"), "politika değişikliği denetime yazılır");
  ok(repo.includes("template.indications_decide") && repo.includes("template.indications_apply"), "karar ve uygulama denetime yazılır");
  ok(repo.includes("güvenli taraf") || repo.includes('return "zorunlu";'), "politika okunamazsa zorunlu (fail-closed)");
  const panel = read("src/components/IndicationCatalogPanel.tsx");
  ok(panel.includes('data-testid="indication-approval"'), "panelde onay bölümü var");
  ok(panel.includes("Talep sahibi kendi talebini") || panel.includes("kendi talebini"), "dört göz kuralı arayüzde yazılı");
}

console.log(`indication-catalog: ${n} assert OK`);
