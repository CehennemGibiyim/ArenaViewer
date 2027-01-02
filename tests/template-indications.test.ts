/**
 * Şablon endikasyon sözlüğü — saf testler (r-template).
 *
 *   npx tsx tests/template-indications.test.ts
 */
import { readFileSync } from "node:fs";
import { SEED } from "../src/lib/templates";
import {
  INDICATION_MAX,
  NO_INDICATION_LABEL,
  filterTemplates,
  groupByIndication,
  indicationKey,
  indicationPicks,
  indicationSummary,
  normalizeIndication,
  type TemplateLike,
} from "../src/lib/templateIndications";

let passed = 0;
const ok = (name: string, cond: boolean) => { if (!cond) throw new Error(`FAIL: ${name}`); passed++; };

const rows: TemplateLike[] = [
  { id: 1, name: "BT Beyin Normal", modality: "CT", bodyPart: "BEYİN", indication: "Genel/değerlendirme", protocol: "Aksiyel" },
  { id: 2, name: "BT Beyin Kanama", modality: "CT", bodyPart: "BEYİN", indication: "Akut nörolojik defisit / kanama şüphesi", protocol: "Kontrastsız" },
  { id: 3, name: "BT Toraks Nodül", modality: "CT", bodyPart: "TORAKS", indication: "Nodül takibi / tarama" },
  { id: 4, name: "Özel şablon", modality: "CT", bodyPart: "BEYİN", indication: "  özel   endikasyon  " },
  { id: 5, name: "Adsız", modality: "MR", bodyPart: "BEYİN" },
];

// ── anahtar
ok("büyük/küçük harf eşit", indicationKey("Akut İNME") === indicationKey("akut inme"));
ok("ASCII I Türkçe i ile eşleşir", indicationKey("ENDIKASYON") === indicationKey("endikasyon"));
ok("noktasız ı katlanır", indicationKey("ENDIKASYONU") === "endikasyonu");
ok("boşluk toparlanır", indicationKey("  akut   inme ") === "akut inme");
ok("kontrol karakteri atılır", indicationKey("a\u0000b") === "a b");
ok("boş → boş anahtar", indicationKey(undefined) === "");

// ── normalizasyon
const n = normalizeIndication("  Akut   inme ");
ok("normalize eder", n.ok === true && n.value === "Akut inme");
ok("boş metin kabul", normalizeIndication("   ").ok === true);
const long = normalizeIndication("x".repeat(INDICATION_MAX + 1));
ok("sınır aşımı reddedilir", long.ok === false && long.code === "cok-uzun");
ok("sınır kırpılmaz", long.ok === false && long.error.includes(String(INDICATION_MAX)));
ok("tam sınır kabul", normalizeIndication("x".repeat(INDICATION_MAX)).ok === true);

// ── öneri listesi
const ctBrain = indicationPicks(rows, "CT", "BEYİN");
ok("bölgeye özel öneri ilk sırada", ctBrain[0] === "Genel/değerlendirme");
ok("bölge önerisi var", ctBrain.includes("Akut inme"));
ok("özel metin listeye eklenir", ctBrain.some((v) => indicationKey(v) === "özel endikasyon"));
ok("modalite dışı öneri yok", !ctBrain.includes("Yükselen PSA / prostat kanseri taraması"));
const ctNoPart = indicationPicks([], "CT", "");
ok("bölge yoksa modalite geneli gelir", ctNoPart.includes("Tümör evreleme / takip"));
ok("bölge yoksa bölgeye özel gelmez", !ctNoPart.includes("Nodül takibi / tarama"));
const us = indicationPicks([], "US", "BOYUN");
ok("sözlük veri olmadan da çalışır", us.includes("Tiroid nodülü / takip"));
ok("yinelenen öneri yok", new Set(ctBrain.map(indicationKey)).size === ctBrain.length);
ok("bilinmeyen modalite boş", indicationPicks(rows, "ZZ", "BEYİN").length === 0);

// ── süzgeç
ok("modalite süzgeci", filterTemplates(rows, { modality: "CT" }).length === 4);
ok("modalite küçük harf", filterTemplates(rows, { modality: "ct" }).length === 4);
ok("bölge süzgeci", filterTemplates(rows, { modality: "CT", bodyPart: "BEYİN" }).length === 3);
ok("endikasyon süzgeci büyük/küçük harf duyarsız", filterTemplates(rows, { indication: "AKUT NÖROLOJİK DEFİSİT / KANAMA ŞÜPHESİ" }).map((r) => r.id).join(",") === "2");
ok("endikasyon süzgeci boşluk duyarsız", filterTemplates(rows, { indication: "özel endikasyon" }).map((r) => r.id).join(",") === "4");
ok("arama protokolde", filterTemplates(rows, { q: "kontrastsız" }).map((r) => r.id).join(",") === "2");
ok("arama endikasyonda", filterTemplates(rows, { q: "nodül" }).map((r) => r.id).join(",") === "3");
ok("süzgeçler birleşir", filterTemplates(rows, { modality: "CT", bodyPart: "TORAKS", q: "nodül" }).length === 1);
ok("uyumsuz birleşim boş", filterTemplates(rows, { modality: "MR", indication: "nodül" }).length === 0);
ok("boş süzgeç tümü", filterTemplates(rows, {}).length === rows.length);

// ── gruplama
const groups = groupByIndication(rows, ["Genel/değerlendirme", "Akut nörolojik defisit / kanama şüphesi"]);
ok("önerilen sıra korunur", groups[0].indication === "Genel/değerlendirme" && groups[1].indication.startsWith("Akut nörolojik"));
ok("özel metinler alfabetik", groups[2].indication === "Nodül takibi / tarama" && groups[3].indication === "özel endikasyon");
ok("adsızlar en sonda", groups[groups.length - 1].indication === NO_INDICATION_LABEL);
ok("sayaçlar doğru", groups.reduce((a, g) => a + g.count, 0) === rows.length);
ok("kimlikler taşınır", groups[0].ids.join(",") === "1");
ok("boş giriş", groupByIndication([]).length === 0);
const onlyCustom = groupByIndication([{ id: 9, indication: "Zeta" }, { id: 8, indication: "alfa" }]);
ok("öneri yoksa alfabetik", onlyCustom[0].indication === "alfa");

// ── özet
ok("özet toplam ve endikasyon sayısı", indicationSummary(groups) === "5 şablon · 4 endikasyon · 1 endikasyonsuz");
ok("boş özet", indicationSummary([]) === "Şablon yok.");

// ── tohum kapsaması
ok("tohumda endikasyonsuz şablon yok", SEED.every((t) => (t.indication ?? "").trim().length > 0));
ok("tohum endikasyonları sınırda", SEED.every((t) => (t.indication ?? "").length <= INDICATION_MAX));
const mods = [...new Set(SEED.map((t) => t.modality))];
ok("her tohum modalitesi için öneri var", mods.every((m) => indicationPicks([], m).length > 0));

// ── favoriler: başa alma + yalnız favoriler ──
{
  const favFirst = filterTemplates(rows, { favorites: ["3", "1"] });
  ok("favoriler başa, göreli sıra korunur", JSON.stringify(favFirst.map((t) => String(t.id))) === JSON.stringify(["1", "3", "2", "4", "5"]));
  const only = filterTemplates(rows, { favorites: ["2"], favoritesOnly: true });
  ok("yalnız favoriler", only.length === 1 && String(only[0].id) === "2");
  const none = filterTemplates(rows, { favoritesOnly: true });
  ok("favori listesi yokken yalnız-favoriler boş döner", none.length === 0);
  const plain = filterTemplates(rows, {});
  ok("favorisiz çağrı sırayı değiştirmez", JSON.stringify(plain.map((t) => String(t.id))) === JSON.stringify(["1", "2", "3", "4", "5"]));
  const mixed = filterTemplates(rows, { modality: "MR", favorites: ["1"] });
  ok("favori sıralaması süzgeci aşmaz (MR'da yalnız id 5)", mixed.length === 1 && String(mixed[0].id) === "5");
}

// ── arayüz sözleşmesi: favori düğmesi + yalnız-favoriler süzgeci modalde ──
{
  const ui = readFileSync("src/components/ReportPrintModal.tsx", "utf8");
  ok("modal favori düğmesi taşır", ui.includes('data-testid="tpl-favorite-toggle"'));
  ok("modal yalnız-favoriler kutusu taşır", ui.includes('data-testid="tpl-favorites-only"'));
  ok("modal favorileri tercihlere yazar", ui.includes("/api/profile/preferences") && ui.includes("toggleTemplateFavorite"));
  ok("modal süzgeci favorilerle besler", ui.includes("favorites: tplFavs"));
}

console.log(`template-indications: ${passed} assert OK`);
