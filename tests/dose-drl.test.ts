/**
 * Kurumsal DRL (doz referans düzeyi) kuralları — saf testler (ağ/DB yok).
 *
 * Kanıtlanan: anahtar kapsamı, gövde doğrulama (bilinmeyen bölge/çift kayıt/
 * aralık dışı/boş), ayar JSON'u okuma-yazma, **öncelik sırası** (kurum > kişisel
 * > örnek) ve denetim için değişiklik özeti.
 */
import {
  DRL_MAX,
  DRL_ORIGIN_LABEL,
  DRL_SETTING_KEY,
  drlChanges,
  drlSettingKey,
  parseDrlPayload,
  parseDrlSetting,
  resolveDrl,
  serializeDrlSet,
} from "../src/lib/doseDrl";
import { ORNEK_DRL } from "../src/lib/dose";

let failed = 0;
const ok = (cond: boolean, msg: string) => {
  if (cond) console.log(`PASS ${msg}`);
  else { failed++; console.error(`FAIL ${msg}`); }
};

// ── 1) Anahtar kapsamı ──
ok(DRL_SETTING_KEY === "dose.drl", "temel anahtar dose.drl");
ok(drlSettingKey() === "dose.drl", "kurum yoksa genel anahtar");
ok(drlSettingKey(null) === "dose.drl" && drlSettingKey("  ") === "dose.drl", "boş kurum genel anahtara düşer");
ok(drlSettingKey("rad2") === "dose.drl.rad2", "kurum kimliği anahtara eklenir");
ok(drlSettingKey("RAD-2") === "dose.drl.rad-2", "büyük harf küçültülür");
ok(drlSettingKey("a.b c") === "dose.drl.a_b_c", "ayırıcı/boşluk alt çizgiye çevrilir (önek taklidi olmaz)");
ok(drlSettingKey("...") === "dose.drl", "yalnız ayırıcıdan oluşan kurum düşer");

// ── 2) Gövde doğrulama ──
const good = parseDrlPayload({
  entries: [
    { region: "chest", ctdiVol: 15, dlp: 450 },
    { region: "head", ctdiVol: 60 },
  ],
});
ok(good.ok && good.entries.length === 2, "geçerli gövde kabul edilir");
ok(good.ok && good.entries[0].region === "head", "bölgeler sabit sıraya göre dizilir (panel/denetim aynı)");

const asString = parseDrlPayload({ entries: [{ region: "chest", ctdiVol: "12,5", dlp: "450" }] });
ok(asString.ok && asString.entries[0].ctdiVol === 12.5, "ondalık virgüllü metin sayıya çevrilir");

const unknown = parseDrlPayload({ entries: [{ region: "kuyruk", dlp: 100 }] });
ok(!unknown.ok && unknown.error.includes("Bilinmeyen bölge"), "bilinmeyen bölge reddedilir (sessizce yutulmaz)");

const dup = parseDrlPayload({ entries: [{ region: "chest", dlp: 100 }, { region: "chest", dlp: 200 }] });
ok(!dup.ok && dup.error.includes("iki kez"), "aynı bölge iki kez reddedilir");

const neg = parseDrlPayload({ entries: [{ region: "chest", ctdiVol: -1 }] });
ok(!neg.ok && neg.error.includes("0–"), "negatif/ sıfır değer reddedilir");
const over = parseDrlPayload({ entries: [{ region: "chest", ctdiVol: DRL_MAX.ctdiVol + 1 }] });
ok(!over.ok && over.error.includes("aralığında"), `üst sınır (${DRL_MAX.ctdiVol} mGy) aşılırsa reddedilir`);
const overDlp = parseDrlPayload({ entries: [{ region: "chest", dlp: DRL_MAX.dlp + 1 }] });
ok(!overDlp.ok, "DLP üst sınırı da denetlenir");
const nan = parseDrlPayload({ entries: [{ region: "chest", dlp: "abc" }] });
ok(!nan.ok && nan.error.includes("sayı değil"), "sayı olmayan değer reddedilir");

const emptyRows = parseDrlPayload({ entries: [{ region: "chest" }, { region: "head", dlp: 900 }] });
ok(emptyRows.ok && emptyRows.entries.length === 1 && emptyRows.entries[0].region === "head",
  "değeri olmayan satır atlanır, kalan kaydedilir");
const allEmpty = parseDrlPayload({ entries: [{ region: "chest" }, { region: "head" }] });
ok(!allEmpty.ok && allEmpty.error.includes("En az bir"), "tümü boşsa hata (boş kayıt yazılmaz)");
ok(!parseDrlPayload(null).ok && !parseDrlPayload("x").ok, "nesne olmayan gövde reddedilir");
ok(!parseDrlPayload([]).ok, "boş dizi reddedilir");

// ── 3) Ayar JSON'u ──
const written = serializeDrlSet({ entries: [{ region: "chest", ctdiVol: 15, dlp: 450 }], updatedAt: "2026-11-30T10:00:00.000Z", updatedBy: "dr.ayse" });
ok(written.includes('"version":1') && written.includes('"updatedBy":"dr.ayse"'), "yazılan kayıt sürüm + kim bilgisi taşır");
ok(!written.includes("source"), "örnek 'örnek' etiketi sunucuya yazılmaz (kaynak kurum)");
const back = parseDrlSetting(written);
ok(back?.entries.length === 1 && back.entries[0].dlp === 450 && back.updatedBy === "dr.ayse", "yazılan kayıt geri okunur");
ok(parseDrlSetting(JSON.stringify([{ region: "head", dlp: 900 }]))?.entries.length === 1, "eski (düz dizi) kayıt da okunur");
ok(parseDrlSetting("") === null && parseDrlSetting("bozuk{") === null, "boş/bozuk kayıt null döner");
ok(parseDrlSetting(JSON.stringify({ entries: [{ region: "kuyruk", dlp: 1 }] })) === null, "geçersiz bölgeli kayıt yok sayılır (fail-closed)");

// ── 4) Öncelik sırası ──
const sampleChest = ORNEK_DRL.find((d) => d.region === "chest");
const server = { entries: [{ region: "chest" as const, ctdiVol: 11, dlp: 380 }] };
const resolved = resolveDrl(server, { chest: { ctdiVol: 999, dlp: 999 }, head: { dlp: 1200 } });
ok(resolved.chest.origin === "kurum" && resolved.chest.ctdiVol === 11 && resolved.chest.dlp === 380,
  "kurum değeri kişisel değeri EZER");
ok(resolved.head.origin === "yerel" && resolved.head.dlp === 1200, "kurumda olmayan bölgede kişisel değer geçerli");
ok(resolved.abdomen.origin === "örnek" && resolved.abdomen.dlp === ORNEK_DRL.find((d) => d.region === "abdomen")?.dlp,
  "hiçbiri yoksa örnek değer kullanılır");
ok(resolveDrl(null, null).chest.dlp === sampleChest?.dlp, "sunucu/kişisel yoksa örnek");
ok(Object.keys(resolved).length === 6, "tüm bölgeler için sonuç döner");
ok(DRL_ORIGIN_LABEL.kurum.includes("Kurum") && DRL_ORIGIN_LABEL["örnek"].includes("Örnek"), "kaynak etiketleri okunur");

// ── 5) Denetim değişiklikleri ──
const changes = drlChanges({ entries: [{ region: "chest", ctdiVol: 15, dlp: 450 }, { region: "head", dlp: 900 }] }, [
  { region: "chest", ctdiVol: 15, dlp: 400 },
  { region: "abdomen", dlp: 600 },
]);
ok(changes.some((c) => c.region === "chest" && c.field === "dlp" && c.from === 450 && c.to === 400), "değişen değer eski/yeni ile yazılır");
ok(!changes.some((c) => c.region === "chest" && c.field === "ctdiVol"), "değişmeyen alan denetime yazılmaz");
ok(changes.some((c) => c.region === "abdomen" && c.field === "dlp" && c.from === undefined), "yeni bölge 'from' olmadan yazılır");
ok(changes.some((c) => c.region === "head" && c.to === undefined), "kaldırılan değer 'to' olmadan yazılır");
ok(drlChanges(null, [{ region: "head", dlp: 900 }]).length === 1, "önceki kayıt yoksa tüm alanlar yeni sayılır");
ok(drlChanges({ entries: [{ region: "head", dlp: 900 }] }, [{ region: "head", dlp: 900 }]).length === 0, "aynı set değişiklik üretmez");

if (failed) { console.error(`\n${failed} DRL kuralı başarısız.`); process.exit(1); }
console.log("\nKurumsal DRL kuralları geçti.");
