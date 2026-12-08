/**
 * r-dose: DRL **geri alma politikası** (iki kişi kuralı) testleri — saf.
 *
 * Doğrulananlar: mod ayrıştırma/etiketler, kurum kapsamlı anahtar üretimi,
 * `canRevokeDrl` davranışı (izin vs ayri_kisi, durum kapısı, kimlik), onayı
 * veren dışındaki kişinin geri alabilmesi, `approvedById` alanının geçmiş
 * satırına çözülmesi ve dışa aktarımın bu alandan etkilenmemesi.
 */
import assert from "node:assert/strict";
import {
  DRL_REVOKE_DEFAULT, DRL_REVOKE_KEY, DRL_REVOKE_LABEL, DRL_REVOKE_MODES,
  canRevokeDrl, parseDrlHistoryRow, parseRevokeMode, revokeModeSettingKey,
} from "../src/lib/doseDrl";
import { drlExportRow } from "../src/lib/doseExport";

let n = 0;
const ok = (cond: boolean, msg: string) => { assert.ok(cond, msg); n++; };

// 1) Mod kümesi ve varsayılan
{
  ok(DRL_REVOKE_MODES.length === 2, "iki mod var");
  ok(DRL_REVOKE_MODES.includes("izin") && DRL_REVOKE_MODES.includes("ayri_kisi"), "modlar izin + ayri_kisi");
  ok(DRL_REVOKE_DEFAULT === "izin", "varsayılan serbest");
  ok(DRL_REVOKE_KEY === "dose.drlRevoke", "ayar anahtarı sabit");
  ok(DRL_REVOKE_LABEL.izin.length > 0 && DRL_REVOKE_LABEL.ayri_kisi.includes("iki kişi"), "etiketler yazılı");
}

// 2) Ayrıştırma: büyük/küçük harf, boşluk, bilinmeyen
{
  ok(parseRevokeMode("AYRI_KISI") === "ayri_kisi", "büyük harf kabul");
  ok(parseRevokeMode("  izin ") === "izin", "boşluk kırpılır");
  ok(parseRevokeMode("serbest") === null, "bilinmeyen mod null");
  ok(parseRevokeMode(null) === null, "null girdi null");
  ok(parseRevokeMode(42) === null, "sayı girdi null");
  ok(parseRevokeMode("") === null, "boş metin null");
}

// 3) Anahtar: kurum kapsamı ve temizleme
{
  ok(revokeModeSettingKey() === "dose.drlRevoke", "kurum yoksa genel anahtar");
  ok(revokeModeSettingKey(null) === "dose.drlRevoke", "null genel anahtar");
  ok(revokeModeSettingKey("Kurum-A") === "dose.drlRevoke.kurum-a", "kurum kodu küçük harfe çevrilir, tire korunur");
  ok(revokeModeSettingKey("  ") === "dose.drlRevoke", "boşluk kurum sayılmaz");
  ok(revokeModeSettingKey("a.b/c") === "dose.drlRevoke.a_b_c", "özel karakterler alt çizgiye");
}

// 4) Durum kapısı: yalnız onaylanmış sürüm geri alınabilir (her modda)
{
  ok(canRevokeDrl(5, { status: "bekliyor" }).ok === false, "bekleyen geri alınamaz");
  ok(canRevokeDrl(5, { status: "reddedildi" }).ok === false, "reddedilen geri alınamaz");
  ok(canRevokeDrl(5, { status: "geri_alindi" }).ok === false, "geri alınmış tekrar geri alınamaz");
  ok(canRevokeDrl(5, { status: "onaylandi" }).ok === true, "onaylı geri alınabilir (varsayılan izin)");
  ok(canRevokeDrl(0, { status: "onaylandi" }).ok === false, "kimliksiz geri alamaz");
}

// 5) `ayri_kisi`: onayı veren kendi onayını geri alamaz, başkası alabilir
{
  const row = { status: "onaylandi" as const, approvedById: 7 };
  const self = canRevokeDrl(7, row, "ayri_kisi");
  ok(self.ok === false, "onayı veren geri alamaz");
  if (!self.ok) ok(self.error.includes("iki kişi"), "gerekçe iki kişi kuralını söyler");
  ok(canRevokeDrl(8, row, "ayri_kisi").ok === true, "ikinci kişi geri alabilir");
  ok(canRevokeDrl(7, row, "izin").ok === true, "izin modunda onayı veren geri alabilir");
  // Onayı veren bilinmiyorsa (eski satır) kural uygulanamaz: engellemek yanlış olurdu.
  ok(canRevokeDrl(7, { status: "onaylandi" }, "ayri_kisi").ok === true, "onaylayan bilinmiyorsa engellenmez");
  ok(canRevokeDrl(7, { status: "onaylandi", approvedById: 0 }, "ayri_kisi").ok === true, "0 kimlik «bilinmiyor» sayılır");
}

// 6) Geçmiş satırı `approvedById` alanını taşır (iki kişi kuralının dayanağı)
{
  const base = {
    id: 3, scope: "kurum", entries: [{ region: "chest", dlp: 900 }], changes: [], changeCount: 0,
    savedByName: "dr-a", savedAt: "2026-11-01T10:00:00.000Z", status: "onaylandi",
  };
  const withApprover = parseDrlHistoryRow({ ...base, approvedById: 12, approvedByName: "dr-b" });
  ok(withApprover?.approvedById === 12, "approvedById çözülür");
  ok(withApprover?.approvedByName === "dr-b", "onaylayan adı korunur");
  const legacy = parseDrlHistoryRow(base);
  ok(legacy?.approvedById === undefined, "eski satırda approvedById yok");
  const zero = parseDrlHistoryRow({ ...base, approvedById: 0 });
  ok(zero?.approvedById === undefined, "0 kimlik alan olarak yazılmaz");
  const str = parseDrlHistoryRow({ ...base, approvedById: "15" });
  ok(str?.approvedById === 15, "sayı metni kabul edilir");
}

// 7) Dışa aktarım politikadan etkilenmez: yeni alan CSV sütunlarını bozmaz
{
  const base = {
    id: 3, scope: "kurum" as const, status: "onaylandi" as const, savedById: 4, savedByName: "dr-a",
    savedAt: "2026-11-01T10:00:00.000Z", changeCount: 0, changes: [], entries: [{ region: "chest" as const, dlp: 900 }],
    approvedById: 12, approvedByName: "dr-b", approvedAt: "2026-11-02T10:00:00.000Z",
  };
  const cells = drlExportRow(base).split(",");
  ok(cells.length === 13, "CSV sütun sayısı değişmedi");
  ok(cells[5] === "dr-b", "onaylayan sütunu yerinde");
}

console.log(`dose-drl-revoke-policy: ${n} assert OK`);
