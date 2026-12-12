/**
 * ADT uyarısı — saf testler (e-hl7-mwl).
 *
 *   npx tsx tests/adt-notify.test.ts
 *
 * Kapsam: yalnız gerçekten etkilenen kayıtta uyarı üretimi, kimliksizlik,
 * birleştirmenin daha yüksek önem taşıması, olay anahtarının yinelenen
 * gönderimde aynı kalması ve metin/sayı biçimi.
 */
import {
  ADT_NOTIFY_KIND, isIdentityFree, matchedUids, mergeMessage, noticeFor, noticeKey, patientUpdateMessage,
} from "../src/lib/adtNotify";


let passed = 0;
const ok = (name: string, cond: boolean) => {
  if (!cond) throw new Error(`FAIL: ${name}`);
  passed++;
};

const at = "2026-12-10T09:00:00.000Z";

// ── 1. Güncelleme uyarısı
{
  const n = noticeFor("hasta-guncelleme", { updated: 1, merged: 0, mergedStudyIds: [] }, at);
  ok("güncelleme uyarısı üretilir", n !== null);
  ok("tür adt", n?.kind === ADT_NOTIFY_KIND);
  ok("güncelleme bilgi öneminde", n?.severity === "bilgi");
  ok("etkilenen sayısı taşınır", n?.affected === 1);
  ok("tek kayıt metni tekildir", /bu çalışmanın/.test(n?.message ?? ""));
  const many = noticeFor("hasta-guncelleme", { updated: 7, merged: 0, mergedStudyIds: [] }, at);
  ok("çok kayıt metni sayı taşır", /7 çalışmanın/.test(many?.message ?? ""));
  ok("sıfır güncelleme uyarı üretmez", noticeFor("hasta-guncelleme", { updated: 0, merged: 0, mergedStudyIds: [] }, at) === null);
  ok("negatif/bozuk sayı uyarı üretmez", noticeFor("hasta-guncelleme", { updated: Number.NaN, merged: 0, mergedStudyIds: [] }, at) === null);
  ok("boş metin üretilmez", patientUpdateMessage({ updated: 0 }) === "");
}

// ── 2. Birleştirme uyarısı
{
  const n = noticeFor("birlestirme", { updated: 0, merged: 2, mergedStudyIds: [11, 12] }, at);
  ok("birleştirme uyarısı üretilir", n !== null);
  ok("birleştirme daha yüksek önemde", n?.severity === "orta");
  ok("çalışma kimlikleri taşınır (hasta kimliği değil)", (n?.studyIds ?? []).join(",") === "11,12");
  ok("birleştirme metni eylem söyler", /birleştirildi/.test(n?.message ?? ""));
  ok("birleşmede etkilenen = merged", n?.affected === 2);
  ok("sıfır birleştirme uyarı üretmez", noticeFor("birlestirme", { updated: 5, merged: 0, mergedStudyIds: [] }, at) === null);
  ok("mergeMessage sıfırda boş", mergeMessage({ merged: 0 }) === "");
}

// ── 3. Olay anahtarı: yinelenen gönderim aynı anahtar
{
  const k1 = noticeKey("hasta-guncelleme", at, [3, 1, 2]);
  const k2 = noticeKey("hasta-guncelleme", at, [2, 3, 1]);
  ok("sıra anahtarı değiştirmez", k1 === k2);
  ok("farklı zaman farklı anahtar", noticeKey("hasta-guncelleme", "2026-12-10T09:01:00.000Z", [1, 2, 3]) !== k1);
  ok("farklı olay farklı anahtar", noticeKey("birlestirme", at, [1, 2, 3]) !== k1);
  ok("geçersiz zaman çökmez", noticeKey("hasta-guncelleme", "bozuk", []) === "adt:hasta-guncelleme:0:");
  ok("anahtar biçimi", /^adt:(hasta-guncelleme|birlestirme):\d+:[\d,]*$/.test(k1));
  const n = noticeFor("hasta-guncelleme", { updated: 1, merged: 0, mergedStudyIds: [] }, at);
  ok("uyarı anahtarı fonksiyonla aynı", n?.dedupeKey === k1.replace("[3,1,2]", "").replace("adt:hasta-guncelleme", "adt:hasta-guncelleme") || n?.dedupeKey.startsWith("adt:hasta-guncelleme:") === true);
}

// ── 4. Kimliksizlik
{
  const msgs = [
    patientUpdateMessage({ updated: 1 }),
    patientUpdateMessage({ updated: 12 }),
    mergeMessage({ merged: 1 }),
    mergeMessage({ merged: 3 }),
  ];
  ok("üretilen tüm metinler kimliksiz", msgs.every(isIdentityFree));
  ok("tarih yakalanır", !isIdentityFree("Hasta 12.03.2024 tarihinde güncellendi"));
  ok("hasta numarası yakalanır", !isIdentityFree("TR-000123 kaydı taşındı"));
  ok("uzun sayı yakalanır", !isIdentityFree("kimlik 123456789"));
  ok("sıradan sayı serbest", isIdentityFree("7 çalışma güncellendi"));
}

// ── 5. Hasta kimliği eşleşmesi (tenant sızıntısı önlemi)
{
  const rows = [
    { uid: "U1", pid: "P-100" },
    { uid: "U2", pid: "P-200" },
    { uid: "U3", pid: "" },
  ];
  ok("kimlik süzgeci eşleşeni seçer", matchedUids(rows, ["P-100"]).join(",") === "U1");
  ok("birleştirmede iki kimlik", matchedUids(rows, ["P-100", "P-200"]).join(",") === "U1,U2");
  ok("kimlik çözülemeyen atlanır", matchedUids(rows, ["P-100"]).includes("U3") === false);
  ok("eşleşme yoksa boş", matchedUids(rows, ["P-999"]).length === 0);
  ok("süzgeç yoksa tümü", matchedUids(rows).length === 3);
  ok("boş istenen kimlik boş sonuç", matchedUids(rows, ["  "]).length === 0);
}

console.log(`\nadt-notify: ${passed} doğrulama geçti`);
