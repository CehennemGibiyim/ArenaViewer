/**
 * Çalışma listesi görünüm tercihleri — saf kurallar (w-worklist).
 *
 * Kanıtlanan: varsayılan görünüm (liste/tümü/boş arama/MWL açık); kayıtlı değer
 * eksik alanlarda varsayılana düşer; yama yalnız geçerli alanları alır (sekme ve
 * durum beyaz listesi), arama metni kırpılıp 80 karaktere indirilir, modalite
 * büyük harfe normalize edilir; hiç geçerli alan yoksa `null` (sessiz yazma yok);
 * birleştirme diğer alanları korur; sorgu dizesi boş alanları yazmaz; özet hasta
 * kimliği taşımaz.
 */
import assert from "node:assert/strict";
import {
  DEFAULT_WORKLIST_PREFS, WORKLIST_SEARCH_MAX, isDefaultWorklistPrefs, mergeWorklistPrefs,
  sanitizeWorklistPrefs, worklistPrefsFromStored, worklistSearchParams, worklistSummary,
} from "../src/lib/worklistPrefs";

let n = 0;
const ok = (c: boolean, m: string) => { assert.ok(c, m); n++; };

// ── 1) Varsayılan + kayıttan okuma ──
ok(DEFAULT_WORKLIST_PREFS.tab === "liste" && DEFAULT_WORKLIST_PREFS.status === "" && DEFAULT_WORKLIST_PREFS.mwlOpen === true, "varsayılan görünüm");
const fromNone = worklistPrefsFromStored(undefined);
ok(isDefaultWorklistPrefs(fromNone), "kayıt yoksa varsayılan");
ok(isDefaultWorklistPrefs(worklistPrefsFromStored("bozuk{")), "bozuk JSON varsayılana düşer");
ok(isDefaultWorklistPrefs(worklistPrefsFromStored(42)), "nesne olmayan girdi varsayılana düşer");
const stored = worklistPrefsFromStored({ tab: "pacs", status: "onayli", q: "  kemik  ", mwlModality: "ct", mwlOpen: false });
ok(stored.tab === "pacs" && stored.status === "onayli" && stored.q === "kemik" && stored.mwlModality === "CT" && stored.mwlOpen === false, "kayıt normalize edilerek okunur");
const partialStored = worklistPrefsFromStored({ status: "taslak" });
ok(partialStored.status === "taslak" && partialStored.tab === "liste" && partialStored.mwlOpen === true, "eksik alanlar varsayılanda kalır");
ok(worklistPrefsFromStored({ tab: "uydurma" }).tab === "liste", "bilinmeyen sekme yok sayılır");

// ── 2) Yama doğrulaması ──
ok(sanitizeWorklistPrefs(null) === null, "null yama reddedilir");
ok(sanitizeWorklistPrefs([]) === null, "dizi yama reddedilir");
ok(sanitizeWorklistPrefs({}) === null, "boş nesne yama reddedilir");
ok(sanitizeWorklistPrefs({ tab: "uydurma" }) === null, "yalnız geçersiz sekme → null (400)");
ok(sanitizeWorklistPrefs({ status: "yok" }) === null, "yalnız geçersiz durum → null");
ok(sanitizeWorklistPrefs({ mwlOpen: "evet" }) === null, "boolean olmayan mwlOpen → null");
ok(sanitizeWorklistPrefs({ tab: "triaj", status: "yok" })?.tab === "triaj", "geçerli alan alınır, geçersiz alan atılır");
const qLong = sanitizeWorklistPrefs({ q: "a".repeat(WORKLIST_SEARCH_MAX + 40) });
ok(qLong?.q?.length === WORKLIST_SEARCH_MAX, "arama metni 80 karakterle sınırlanır");
ok(sanitizeWorklistPrefs({ q: "  nodül  " })?.q === "nodül", "arama metni kırpılır");
ok(sanitizeWorklistPrefs({ mwlModality: " mr " })?.mwlModality === "MR", "modalite büyük harfe çevrilir");
ok(sanitizeWorklistPrefs({ mwlModality: "XYZ" }) === null, "bilinmeyen modalite yok sayılır");

// ── 3) Birleştirme ──
const base = { ...DEFAULT_WORKLIST_PREFS, tab: "triaj" as const, status: "bekliyor" };
const merged = mergeWorklistPrefs(base, { q: "toraks" });
ok(merged.tab === "triaj" && merged.status === "bekliyor" && merged.q === "toraks", "yama diğer alanları korur");
ok(base.q === "", "girdi değişmez (saf fonksiyon)");
const cleared = mergeWorklistPrefs(merged, { status: "", q: "" });
ok(cleared.status === "" && cleared.q === "" && cleared.tab === "triaj", "filtre temizlenebilir");
ok(!isDefaultWorklistPrefs(cleared), "sekme farklıyken varsayılan sayılmaz");

// ── 4) Sorgu dizesi + özet ──
ok(worklistSearchParams(DEFAULT_WORKLIST_PREFS) === "", "varsayılanda boş sorgu dizesi");
ok(worklistSearchParams({ ...DEFAULT_WORKLIST_PREFS, q: "kemik", status: "taslak" }).includes("q=kemik"), "arama eklenir");
ok(!worklistSearchParams({ ...DEFAULT_WORKLIST_PREFS, status: "" }).includes("status="), "boş durum yazılmaz");
const sum = worklistSummary({ ...DEFAULT_WORKLIST_PREFS, q: "AHMET YILMAZ", status: "onayli", mwlModality: "CT" });
ok(sum.includes("sekme: liste") && sum.includes("durum: onayli"), "özet sekmeyi ve durumu yazar");
ok(!sum.includes("AHMET"), "özet arama metnini değil uzunluğunu taşır");
ok(sum.includes("arama: 12 karakter"), "arama uzunluğu yazılır");
ok(worklistSummary({ ...DEFAULT_WORKLIST_PREFS, mwlOpen: false }).includes("yalnız açık değil"), "kapalı «yalnız açık» işaretlenir");

if (n < 28) { console.error(`Beklenen en az 28 doğrulama, ${n} çalıştı`); process.exit(1); }
console.log(`Tüm çalışma listesi tercih testleri geçti (${n} doğrulama).`);
