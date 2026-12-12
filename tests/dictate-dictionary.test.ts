/**
 * Dikte kurum sözlüğü — saf testler (r-dictate).
 *
 *   npx tsx tests/dictate-dictionary.test.ts
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import {
  DICT_LIMITS,
  applyDictionary,
  dictKey,
  dictionarySummary,
  normalizeDictionary,
  normalizeEntry,
  type DictEntry,
} from "../src/lib/dictateDictionary";

let passed = 0;
const ok = (name: string, cond: boolean) => { if (!cond) throw new Error(`FAIL: ${name}`); passed++; };
const rejects = (name: string, r: { ok: boolean; code?: string }, code: string) => {
  ok(name, r.ok === false && r.code === code);
};

// ── anahtar
ok("İ/I/ı katlanır", dictKey("İNME") === dictKey("inme"));
ok("boşluk toparlanır", dictKey("  kranial   BT ") === "kranial bt");
ok("kontrol karakteri atılır", dictKey("a\u0000b") === "a b");

// ── tek giriş
const e = normalizeEntry({ from: "  kranial BT ", to: "  Kraniyal BT " });
ok("giriş temizlenir", e.ok === true && e.value.from === "kranial BT" && e.value.to === "Kraniyal BT");
rejects("boş giriş", normalizeEntry({ from: " ", to: "x" }), "bos");
rejects("boş karşılık", normalizeEntry({ from: "abc", to: "" }), "bos");
rejects("kısa anahtar", normalizeEntry({ from: "a", to: "x" }), "kisa");
rejects("uzun anahtar", normalizeEntry({ from: "x".repeat(DICT_LIMITS.from + 1), to: "y" }), "uzun");
rejects("uzun karşılık", normalizeEntry({ from: "abc", to: "y".repeat(DICT_LIMITS.to + 1) }), "uzun");
rejects("aynı metin", normalizeEntry({ from: "BT", to: "bt" }), "ayni");
rejects("özel karakter", normalizeEntry({ from: "a<b", to: "x" }), "gecersiz-karakter");
ok("tıbbi noktalama kabul", normalizeEntry({ from: "mm.", to: "mm" }).ok === true);

// ── sözlük bütünü
ok("boş sözlük kabul", normalizeDictionary([]).ok === true);
ok("tanımsız sözlük boş", normalizeDictionary(undefined).ok === true);
rejects("dizi değil", normalizeDictionary({ from: "a" }), "dizi-degil");
rejects("çok giriş", normalizeDictionary(Array.from({ length: DICT_LIMITS.entries + 1 }, (_, i) => ({ from: `x${i}`, to: "y" }))), "cok-fazla");
rejects("yinelenen anahtar", normalizeDictionary([{ from: "BT", to: "A" }, { from: "bt", to: "B" }]), "yinelenen");
const two = normalizeDictionary([{ from: "BT", to: "bilgisayarlı tomografi" }, { from: "US", to: "ultrason" }]);
ok("iki giriş korunur", two.ok === true && two.value.length === 2);

// ── uygulama
const dict: DictEntry[] = [
  { from: "BT", to: "bilgisayarlı tomografi" },
  { from: "kranial BT", to: "kraniyal bilgisayarlı tomografi" },
  { from: "akciger", to: "akciğer" },
];
ok("boş sözlük metni değiştirmez", applyDictionary("BT normal.", []) === "BT normal.");
ok("uzun anahtar önce uygulanır", applyDictionary("kranial BT normal.", dict) === "kraniyal bilgisayarlı tomografi normal.");
ok("büyük/küçük harf duyarsız", applyDictionary("bt normal.", dict) === "bilgisayarlı tomografi normal.");
ok("Türkçe sınır: kelime içinde değişmez", applyDictionary("BTX normal.", dict) === "BTX normal.");
ok("Türkçe harf sınırı", applyDictionary("akcigerler değil", dict) === "akcigerler değil");
ok("tam kelime değişir", applyDictionary("akciger normal", dict) === "akciğer normal");
ok("regex özel karakteri kaçırılır", applyDictionary("mm. ölçüldü", [{ from: "mm.", to: "mm" }]) === "mm ölçüldü");
ok("boş metin", applyDictionary("", dict) === "");
ok("bozuk giriş atlanır", applyDictionary("BT", [{ from: "", to: "x" }]) === "BT");

// ── özet
ok("boş özet", dictionarySummary([]).includes("boş"));
ok("özet sayı ve uzunluk", dictionarySummary(dict) === "3 giriş · en uzun anahtar 10 karakter");


// ── yönetim ekranı bağı (r-dictate kalanı) ─────────────────────────────────
// Sözlük artık API ile değil, Yönetim → «Dikte sözlüğü» sekmesinden
// yönetilir. Bu bölüm ekranın ve API'nin **gerçekten** var olduğunu kilitler;
// arayüz metninin tamamı burada doğrulanmaz (DOM testi ayrı iş), yalnız
// bağlar: sekme tek kaynakta, panel monte edilmiş, uç aynı sınırları uygular.
{
  const root = path.resolve(__dirname, "..");
  const read = (p: string) => readFileSync(path.join(root, p), "utf8");

  const dock = read("src/lib/helpDock.ts");
  ok("yönetim sekmesi tanımlı", /id: "dictate",\s*\n\s*label: "Dikte sözlüğü",\s*\n\s*entry: "yonetim-dikte"/.test(dock));
  const admin = read("src/components/AdminPanel.tsx");
  ok("sekme kimliği Tip birleşiminde", /\| "dictate";/.test(admin));
  ok("panel monte edilmiş", admin.includes('{tab === "dictate" && ('));
  ok("panel bileşeni içe aktarılmış", admin.includes('from "@/components/DictateDictionaryPanel"'));

  const panel = read("src/components/DictateDictionaryPanel.tsx");
  ok("panel gerçek ucu okur", panel.includes('apiFetch("/api/dictate/dictionary")'));
  ok("panel gerçek ucu yazar", panel.includes("method: \"PUT\""));
  ok("içe aktarma çekirdeği paylaşır", panel.includes("importDictionaryFile(") && panel.includes("exportDictionaryCsv("));
  ok("dürüst sınır ekranda", panel.includes("konuşma tanıma motoru değildir"));
  ok("birleştirmediği yazılı", panel.includes("birleştirmez"));
  ok("satır numaralı hata listesi gösterilir", panel.includes('data-testid="dict-import-errors"'));

  const route = read("src/app/api/dictate/dictionary/route.ts");
  ok("uç oturum ister", route.includes("await authorize(req)"));
  ok("yazma yetkisi kısıtlı", route.includes('["yonetici", "radyolog"]'));
  ok("uç çekirdek doğrulamasını kullanır", route.includes("normalizeDictionary(body.entries)"));
  ok("hata kodu istemciye döner", route.includes("code: norm.code"));
}

console.log(`dictate-dictionary: ${passed} assert OK`);
