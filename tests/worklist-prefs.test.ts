/**
 * Çalışma listesi görünüm tercihleri — saf kurallar (w-worklist).
 *
 * Kanıtlanan: varsayılan görünüm (liste/tümü/boş arama/MWL açık, tüm sütunlar
 * görünür); kayıtlı değer eksik alanlarda varsayılana düşer; yama yalnız geçerli
 * alanları alır (sekme, durum ve sütun beyaz listesi), arama metni kırpılıp 80
 * karaktere indirilir, modalite büyük harfe normalize edilir; hiç geçerli alan
 * yoksa `null` (sessiz yazma yok); birleştirme diğer alanları ve görünür olmayan
 * sütun tercihlerini korur; sorgu dizesi boş alanları yazmaz; özet hasta kimliği
 * taşımaz.
 */
import assert from "node:assert/strict";
import {
  DEFAULT_WORKLIST_PREFS, WORKLIST_COLUMNS, WORKLIST_SEARCH_MAX, hiddenWorklistColumns,
  isDefaultWorklistPrefs, mergeWorklistPrefs, sanitizeWorklistPrefs, toggleWorklistColumn,
  worklistPrefsFromStored, worklistSearchParams, worklistSummary,
} from "../src/lib/worklistPrefs";

let n = 0;
const ok = (c: boolean, m: string) => { assert.ok(c, m); n++; };

// ── 1) Varsayılan + kayıttan okuma ──
ok(DEFAULT_WORKLIST_PREFS.tab === "liste" && DEFAULT_WORKLIST_PREFS.status === "" && DEFAULT_WORKLIST_PREFS.mwlOpen === true, "varsayılan görünüm");
ok(WORKLIST_COLUMNS.length === 9 && WORKLIST_COLUMNS.every((c) => DEFAULT_WORKLIST_PREFS.columns[c] === true), "varsayılan sütunların tümü görünür");
const fromNone = worklistPrefsFromStored(undefined);
ok(isDefaultWorklistPrefs(fromNone), "kayıt yoksa varsayılan");
ok(isDefaultWorklistPrefs(worklistPrefsFromStored("bozuk{")), "bozuk JSON varsayılana düşer");
ok(isDefaultWorklistPrefs(worklistPrefsFromStored(42)), "nesne olmayan girdi varsayılana düşer");
const stored = worklistPrefsFromStored({ tab: "pacs", status: "onayli", q: "  kemik  ", mwlModality: "ct", mwlOpen: false });
ok(stored.tab === "pacs" && stored.status === "onayli" && stored.q === "kemik" && stored.mwlModality === "CT" && stored.mwlOpen === false, "kayıt normalize edilerek okunur");
const partialStored = worklistPrefsFromStored({ status: "taslak" });
ok(partialStored.status === "taslak" && partialStored.tab === "liste" && partialStored.mwlOpen === true, "eksik alanlar varsayılanda kalır");
ok(worklistPrefsFromStored({ tab: "uydurma" }).tab === "liste", "bilinmeyen sekme yok sayılır");
const storedCols = worklistPrefsFromStored({ columns: { tarih: false, durum: "evet", uydurma: false } });
ok(storedCols.columns.tarih === false && storedCols.columns.durum === true, "kayıtlı sütun görünürlüğü okunur, geçersiz değer varsayılana döner");
ok(!("uydurma" in storedCols.columns), "bilinmeyen sütun kimliği kayda girmez");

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
const colPatch = sanitizeWorklistPrefs({ columns: { atanan: false, rapor: true, uydurma: true, tarih: "hayır" } });
ok(colPatch?.columns?.atanan === false && colPatch?.columns?.rapor === true, "geçerli sütun görünürlükleri alınır");
ok((colPatch?.columns ? Object.keys(colPatch.columns).length : -1) === 2, "bilinmeyen/geçersiz sütunlar yamaya girmez");
ok(sanitizeWorklistPrefs({ columns: { uydurma: true } }) === null, "yalnız bilinmeyen sütun → null (400)");
ok(sanitizeWorklistPrefs({ columns: { tarih: "false" } }) === null, "boolean olmayan sütun değeri → null");
ok(sanitizeWorklistPrefs({ columns: [] }) === null, "dizi sütun yaması reddedilir");

// ── 3) Birleştirme ──
const base = { ...DEFAULT_WORKLIST_PREFS, tab: "triaj" as const, status: "bekliyor" };
const merged = mergeWorklistPrefs(base, { q: "toraks" });
ok(merged.tab === "triaj" && merged.status === "bekliyor" && merged.q === "toraks", "yama diğer alanları korur");
ok(base.q === "", "girdi değişmez (saf fonksiyon)");
const cleared = mergeWorklistPrefs(merged, { status: "", q: "" });
ok(cleared.status === "" && cleared.q === "" && cleared.tab === "triaj", "filtre temizlenebilir");
ok(!isDefaultWorklistPrefs(cleared), "sekme farklıyken varsayılan sayılmaz");
const baseCols = { ...DEFAULT_WORKLIST_PREFS, columns: { ...DEFAULT_WORKLIST_PREFS.columns, tarih: false } };
const mergedCols = mergeWorklistPrefs(baseCols, { columns: { rapor: false } });
ok(mergedCols.columns.tarih === false && mergedCols.columns.rapor === false && mergedCols.columns.hasta === true, "sütun yaması diğer sütun tercihlerini korur");
ok(baseCols.columns.rapor === true, "sütun birleştirme girdiyi değiştirmez (saf fonksiyon)");
const toggledBack = toggleWorklistColumn(baseCols, "tarih", true);
ok(toggledBack.columns.tarih === true && baseCols.columns.tarih === false, "toggle yeni nesne döner, girdi bozulmaz");
ok(hiddenWorklistColumns(mergedCols).join(",") === "tarih,rapor", "gizli sütunlar sabit sırada listelenir");
ok(!isDefaultWorklistPrefs(mergedCols), "yalnız sütun farkı varsayılan sayılmaz");

// ── 4) Sorgu dizesi + özet ──
ok(worklistSearchParams(DEFAULT_WORKLIST_PREFS) === "", "varsayılanda boş sorgu dizesi");
ok(worklistSearchParams({ ...DEFAULT_WORKLIST_PREFS, q: "kemik", status: "taslak" }).includes("q=kemik"), "arama eklenir");
ok(!worklistSearchParams({ ...DEFAULT_WORKLIST_PREFS, status: "" }).includes("status="), "boş durum yazılmaz");
const sum = worklistSummary({ ...DEFAULT_WORKLIST_PREFS, q: "AHMET YILMAZ", status: "onayli", mwlModality: "CT" });
ok(sum.includes("sekme: liste") && sum.includes("durum: onayli"), "özet sekmeyi ve durumu yazar");
ok(!sum.includes("AHMET"), "özet arama metnini değil uzunluğunu taşır");
ok(sum.includes("arama: 12 karakter"), "arama uzunluğu yazılır");
ok(worklistSummary({ ...DEFAULT_WORKLIST_PREFS, mwlOpen: false }).includes("yalnız açık değil"), "kapalı «yalnız açık» işaretlenir");
ok(worklistSummary(mergedCols).includes("sütun gizlendi: tarih, rapor"), "özet gizlenen sütunları PHI olmadan yazar");

if (n < 43) { console.error(`Beklenen en az 43 doğrulama, ${n} çalıştı`); process.exit(1); }
console.log(`Tüm çalışma listesi tercih testleri geçti (${n} doğrulama).`);
