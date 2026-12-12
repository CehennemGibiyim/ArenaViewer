/**
 * Endikasyon kataloğu sürüm geçmişi — saf testler (r-template).
 *
 *   npx tsx tests/catalog-history.test.ts
 *
 * Kapsam: içerik özeti (sıra bağımsız), yığına itme (tekrar/trim), bozuk kayıt
 * atlama, geri yükleme planı (aralık, aynı içerik reddi, bozuk kaydı diriltmeme)
 * ve panel özeti.
 */
import {
  MAX_HISTORY, catalogHash, historySummary, parseHistory, planRestore, pushVersion,
  type CatalogVersion,
} from "../src/lib/catalogHistory";
import type { CatalogModality, InstitutionIndication } from "../src/lib/indicationCatalog";

let passed = 0;
const ok = (name: string, cond: boolean) => {
  if (!cond) throw new Error(`FAIL: ${name}`);
  passed++;
};

const e = (modality: CatalogModality, label: string, bodyPart = ""): InstitutionIndication => ({ modality, bodyPart, label });
const A: InstitutionIndication[] = [e("CT", "Travma", "TORAKS"), e("MR", "Baş ağrısı")];
const B: InstitutionIndication[] = [e("CT", "Travma", "TORAKS")];

// ── 1. İçerik özeti
ok("özet 8 hex hane", /^[0-9a-f]{8}$/.test(catalogHash(A)));
ok("sıra bağımsız", catalogHash(A) === catalogHash([A[1], A[0]]));
ok("içerik değişince özet değişir", catalogHash(A) !== catalogHash(B));
ok("boş liste sabit özet", catalogHash([]) === catalogHash([]));
ok(
  "bölge/label ayrımı karışmaz",
  catalogHash([e("CT", "a", "b")]) !== catalogHash([e("CT", "b", "a")]),
);

// ── 2. Yığına itme
const at = "2026-12-10T10:00:00.000Z";
const first = pushVersion([], A, { at, by: "ayse", reason: "kaydet" });
ok("ilk sürüm eklenir", first.added && first.versions.length === 1);
ok("sürüm sayısı yazılır", first.versions[0].count === 2);
ok("karma sürümde", first.versions[0].hash === catalogHash(A));
ok("gerekçe saklanır", first.versions[0].reason === "kaydet");

const again = pushVersion(first.versions, A, { at: "2026-12-10T10:01:00.000Z", by: "ayse", reason: "kaydet" });
ok("aynı içerik tekrar eklenmez", !again.added && again.versions.length === 1);

const second = pushVersion(again.versions, B, { at: "2026-12-10T10:02:00.000Z", by: "mehmet", reason: "sil" });
ok("değişiklik yeni sürüm açar", second.added && second.versions.length === 2);
ok("en yeni başta", second.versions[0].hash === catalogHash(B) && second.versions[1].hash === catalogHash(A));

// ── 3. Sınır ve sessiz olmayan kırpma
let hist: CatalogVersion[] = [];
let lastTrim = 0;
for (let i = 0; i < MAX_HISTORY + 3; i++) {
  const r = pushVersion(hist, [e("CT", `etiket ${i}`)], { at, by: "ayse", reason: "ekle" });
  hist = r.versions;
  lastTrim = r.trimmed;
}
ok("yığın sınırda kalır", hist.length === MAX_HISTORY);
ok("kırpma sayısı bildirilir", lastTrim === 1);
ok("kırpma en eskiden olur", hist[hist.length - 1].entries[0].label === `etiket ${MAX_HISTORY + 3 - MAX_HISTORY}`);

// ── 4. Okuma: bozuk kayıt atlanır ve sayılır
{
  const good: CatalogVersion = { at, by: "ayse", reason: "kaydet", count: 1, hash: catalogHash(B), entries: B };
  const r = parseHistory([
    good,
    { at: "", entries: B },                       // zaman yok
    { at, entries: "dizi değil" },                // entries bozuk
    { at, entries: [{ modality: "XX", label: "yok" }] }, // geçersiz satır
    "metin",
  ]);
  ok("geçerli sürüm okunur", r.versions.length === 1 && r.versions[0].hash === catalogHash(B));
  ok("bozuk kayıtlar sayılır", r.dropped === 4);
  ok("dizi olmayan değer 1 sayılır", parseHistory("x").dropped === 1);
  ok("null geçmiş boş", parseHistory(null).versions.length === 0 && parseHistory(null).dropped === 0);
  const badHash = parseHistory([{ ...good, hash: "ZZZ" }]);
  ok("bozuk karma yeniden hesaplanır", badHash.versions[0].hash === catalogHash(B));
  const noReason = parseHistory([{ ...good, reason: "uydurma" }]);
  ok("bilinmeyen gerekçe 'kaydet'e düşer", noReason.versions[0].reason === "kaydet");
  const count = parseHistory([{ ...good, count: Number.NaN }]);
  ok("geçersiz sayı gerçek uzunluktan alınır", count.versions[0].count === 1);
  const over = parseHistory(Array.from({ length: MAX_HISTORY + 5 }, () => good));
  ok("fazla sürüm okumada da kesilir", over.versions.length === MAX_HISTORY);
}

// ── 5. Geri yükleme planı
{
  const h = pushVersion(pushVersion([], A, { at, by: "ayse", reason: "kaydet" }).versions, B, { at, by: "ayse", reason: "sil" }).versions;
  const plan = planRestore(h, B, 1);
  ok("eski sürüm planlanır", plan.ok === true && plan.entries.length === 2);
  ok("plan kopya döner (kaynak değişmez)", plan.ok && plan.entries !== h[1].entries);
  ok("sürüm bilgisi taşınır", plan.ok && plan.version.by === "ayse");

  const same = planRestore(h, B, 0);
  ok("aynı içerik reddedilir", same.ok === false && /aynı/.test(same.error));

  ok("aralık dışı reddedilir", planRestore(h, B, 5).ok === false);
  ok("negatif indeks reddedilir", planRestore(h, B, -1).ok === false);
  ok("ondalık indeks reddedilir", planRestore(h, B, 0.5).ok === false);
  ok("boş geçmişte plan yok", planRestore([], [], 0).ok === false);
}

// ── 6. Panel özeti
ok("boş geçmiş açıkça yazılır", /boş/.test(historySummary([])));
{
  const h = pushVersion([], A, { at, by: "ayse", reason: "ekle" }).versions;
  const s = historySummary(h);
  ok("özet sürüm sayısı taşır", s.startsWith("1 sürüm"));
  ok("özet kim ve neden yazar", s.includes("ayse") && s.includes("ekle"));
}

console.log(`\ncatalog-history: ${passed} doğrulama geçti`);
