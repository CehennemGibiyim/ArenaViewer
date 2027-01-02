/**
 * Dikte sözlüğü içe/dışa aktarma — saf testler (r-dictate).
 *
 *   npx tsx tests/dictate-dictionary-file.test.ts
 *
 * Kapsam: JSON/CSV/TSV sezimi, başlık adları, tırnak/kaçış, BOM, satır
 * numaralı hata listesi, sınır, gidiş-dönüş (export → import) ve dosya adı.
 * Doğrulamanın kendisi `dictateDictionary` içinde; burada onun **yeniden
 * yazılmadığı** da doğrulanır (aynı hata metinleri).
 */
import {
  exportDictionaryCsv,
  exportDictionaryFilename,
  importDictionaryFile,
  mergeDictionary,
  splitCsvRows,
} from "../src/lib/dictateDictionaryFile";
import { DICT_LIMITS, normalizeEntry, type DictEntry } from "../src/lib/dictateDictionary";

let passed = 0;
const ok = (name: string, cond: boolean) => {
  if (!cond) throw new Error(`FAIL: ${name}`);
  passed++;
};

// ── 1. CSV ayrıştırıcı
const rows = splitCsvRows('a,b\n"x,y",z\n"tırnak ""içi""",w\n', ",");
ok("satırlar ayrılır", rows.length === 3);
ok("tırnak içi ayırıcı korunur", rows[1][0] === "x,y" && rows[1][1] === "z");
ok("çift tırnak kaçışı", rows[2][0] === 'tırnak "içi"');
ok("boş satır atlanır", splitCsvRows("a,b\n\n\nc,d", ",").length === 2);

// ── 2. JSON biçimi
const j1 = importDictionaryFile('[{ "from": "kranial BT", "to": "Kraniyal BT" }]');
ok("JSON dizi okunur", j1.ok && j1.format === "json" && j1.entries.length === 1);
ok("JSON girişi aynen korunur", j1.entries[0].to === "Kraniyal BT");
const j2 = importDictionaryFile('{"entries":[{"from":"mr","to":"MR görüntüleme"}]}');
ok("{entries:[]} sarmalı okunur", j2.ok && j2.entries.length === 1);
const j3 = importDictionaryFile('{"x":1}');
ok("sarmalda dizi yoksa reddedilir", !j3.ok && j3.format === "json");
const j4 = importDictionaryFile("[{");
ok("bozuk JSON reddedilir", !j4.ok && /JSON okunamadı/.test(j4.errors[0]));
const j5 = importDictionaryFile('[{"yanlis":"a"}]');
ok("from/to olmayan satır satır numarasıyla reddedilir", !j5.ok && /satır 1/.test(j5.errors[0]));
const j6 = importDictionaryFile('[{"from":"BT","to":"bt"}]');
ok("JSON'da aynı metin sözlük kuralıyla reddedilir", !j6.ok);
const dupEntry = normalizeEntry({ from: "BT", to: "bt" });
ok(
  "JSON hata metni çekirdekten gelir (yeniden yazılmaz)",
  !dupEntry.ok && j6.errors[0] === dupEntry.error,
);

// ── 3. CSV biçimi: başlık adları ve ayırıcı sezimi
const c1 = importDictionaryFile("from,to\nkranial bt,Kraniyal BT");
ok("from,to başlığı okunur", c1.ok && c1.format === "csv" && c1.entries.length === 1);
const c2 = importDictionaryFile("yanlis;dogru\nsag akciger;sağ akciğer");
ok("Türkçe başlık + ; ayırıcı", c2.ok && c2.entries[0].to === "sağ akciğer");
const c3 = importDictionaryFile("yanlış\tdogru\npa grafisi\tPA akciğer grafisi");
ok("aksanlı başlık + sekme", c3.ok && c3.entries[0].from === "pa grafisi");
const c4 = importDictionaryFile("from;to\n\"a,b\";\"x,y\"");
ok("noktalı virgüllü dosyada tırnak", c4.ok && c4.entries[0].from === "a,b");
const c5 = importDictionaryFile("kod,aciklama\nA,B");
ok("tanınmayan başlık reddedilir", !c5.ok && /Başlık satırı/.test(c5.errors[0]));
const c6 = importDictionaryFile("from,to");
ok("yalnız başlık reddedilir", !c6.ok && /Geçerli satır yok/.test(c6.errors[0]));

// ── 4. Satır düzeyi hata listesi (sessiz kırpma yok)
const bad = importDictionaryFile("from,to\nkranial bt,Kraniyal BT\na,X\nabc,\nabcdef,ABCDEF\n");
ok("hatalı dosya reddedilir", !bad.ok);
ok("kısa anahtar satır 3'te bildirilir", bad.errors.some((e) => /^satır 3:/.test(e)));
ok("boş karşılık satır 4'te bildirilir", bad.errors.some((e) => /^satır 4:/.test(e)));
ok("aynı metin (büyük/küçük harf katlanmış) satır 5'te bildirilir", bad.errors.some((e) => /^satır 5:/.test(e)));
ok("üç hata birlikte döner", bad.errors.length === 3);
const dup = importDictionaryFile("from,to\nkranial bt,Kraniyal BT\nKRANİAL BT,Kafa BT");
ok("yinelenen satır bildirilir", !dup.ok && /daha önce tanımlanmış/.test(dup.errors[0]));
const short1 = importDictionaryFile("from,to\nkranial bt");
ok("eksik sütun satır numarasıyla reddedilir", !short1.ok && /eksik sütun/.test(short1.errors[0]));

// ── 5. BOM ve boşluk
const bom = importDictionaryFile("\uFEFFfrom,to\r\nkranial bt,Kraniyal BT\r\n");
ok("BOM'lu CSV (Excel) okunur", bom.ok && bom.entries.length === 1);
ok("boş dosya reddedilir", !importDictionaryFile("   \n\t ").ok);
ok("boş dosyada biçim sezilmez", importDictionaryFile("").format === null);

// ── 6. Sınır
const many = "from,to\n" + Array.from({ length: DICT_LIMITS.entries + 1 }, (_, i) => `anahtar${i},deger${i}`).join("\n");
const over = importDictionaryFile(many);
ok("sınır aşımı reddedilir", !over.ok && /sınır/.test(over.errors[0]));
const exact = importDictionaryFile(many.split("\n").slice(0, -1).join("\n") + "\n");
ok("tam sınır kabul", exact.ok && exact.entries.length === DICT_LIMITS.entries);

// ── 7. Dışa aktarma + gidiş-dönüş
const src: DictEntry[] = [
  { from: "kranial bt", to: "Kraniyal BT" },
  { from: "a,b", to: 'tırnak "içi"' },
];
const csv = exportDictionaryCsv(src);
ok("BOM eklenir", csv.charCodeAt(0) === 0xfeff);
ok("başlık from,to", csv.slice(1).startsWith("from,to\r\n"));
ok("CRLF satır sonu", csv.includes("\r\n") && !/[^\r]\n/.test(csv));
ok("ayırıcı içeren hücre tırnaklanır", csv.includes('"a,b"'));
ok("tırnak kaçışı yazılır", csv.includes('"tırnak ""içi"""'));
const back = importDictionaryFile(csv);
ok("gidiş-dönüş kayıpsız", back.ok && back.entries.length === 2);
ok("gidiş-dönüş metni aynı", back.entries[0].from === src[0].from && back.entries[1].to === src[1].to);
ok("boş sözlük dışa aktarılır", exportDictionaryCsv([]).trim() === "from,to");

// ── 8. Dosya adı
ok(
  "dosya adı tarihli ve .csv",
  exportDictionaryFilename(new Date(2026, 0, 5)) === "dikte-sozlugu-2026-01-05.csv",
);
ok(
  "ay iki haneli",
  exportDictionaryFilename(new Date(2026, 10, 9)) === "dikte-sozlugu-2026-11-09.csv",
);

// ── 9. Birleştirme (mergeDictionary)
const MEVCUT: DictEntry[] = [
  { from: "kranial", to: "Kraniyal" },
  { from: "grafisi", to: "Grafisi PA" },
];
const GELEN: DictEntry[] = [
  { from: "grafisi", to: "PA grafisi" },
  { from: "torax", to: "Toraks" },
];
{
  const m = mergeDictionary(MEVCUT, GELEN, "gelen-kazanir");
  ok("gelen-kazanir başarılı", m.ok);
  ok("gelen-kazanir sayaçları", m.added === 1 && m.updated === 1 && m.kept === 1);
  ok("gelen-kazanir çakışması listeler", m.conflicts.length === 1 && m.conflicts[0] === "grafisi");
  ok("gelen-kazanir sırası korur", m.entries.map((e) => e.from).join(",") === "kranial,grafisi,torax");
  ok("gelen-kazanir değeri günceller", m.entries[1].to === "PA grafisi");
}
{
  const m = mergeDictionary(MEVCUT, GELEN, "mevcut-kazanir");
  ok("mevcut-kazanir başarılı", m.ok);
  ok("mevcut-kazanir sayaçları", m.added === 1 && m.updated === 0 && m.kept === 2);
  ok("mevcut-kazanir değeri korur", m.entries[1].to === "Grafisi PA");
  ok("mevcut-kazanir çakışmayı yine listeler", m.conflicts.length === 1);
}
{
  const m = mergeDictionary(MEVCUT, GELEN, "catisma-reddet");
  ok("catisma-reddet çakışmada reddeder", !m.ok && m.entries.length === 0);
  ok("catisma-reddet çakışanı listeler", m.conflicts.length === 1 && m.conflicts[0] === "grafisi");
  ok("catisma-reddet gerekçesi değişmedi der", (m.error ?? "").includes("değişmedi"));
}
{
  const same = mergeDictionary(MEVCUT, [{ from: "grafisi", to: "Grafisi PA" }], "catisma-reddet");
  ok("birebir aynı çakışma sayılmaz", same.ok && same.conflicts.length === 0 && same.updated === 0);
  const folded = mergeDictionary(
    [{ from: "Kranial", to: "Kraniyal" }],
    [{ from: "KRANIAL", to: "Kraniyal BT" }],
    "catisma-reddet",
  );
  ok("TR katlamalı anahtar çakışma yakalar", !folded.ok && folded.conflicts.length === 1);
}
{
  const full: DictEntry[] = [];
  for (let i = 0; i < DICT_LIMITS.entries; i++) full.push({ from: `kelime${i}`, to: `deger${i}` });
  const over = mergeDictionary(full, [{ from: "yeniterim", to: "Yeni Terim" }], "gelen-kazanir");
  ok("üst sınır aşımı kırpılmadan reddedilir", !over.ok && over.entries.length === 0);
}

console.log(`\n${passed} doğrulama geçti`);
