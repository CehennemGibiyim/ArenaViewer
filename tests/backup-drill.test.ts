/**
 * Yedek tatbikatı (DR drill) — `/api/admin/backup/drill` arkasındaki saf mantık.
 *
 * Sözleşmeler:
 *  1. Özet tutmayan dosya "sağlam" SAYILMAZ; tatbikat `ok=false` döner.
 *  2. Çözücü yokken açık içerik özeti doğrulanamaz → `cozulemedi` (sessiz başarı yok).
 *  3. Manifestte olmayan depo dosyaları raporlanır, SİLİNMEZ.
 *  4. Geri yükleme provası yazılan baytları geri okuyup özeti doğrular; bozulursa BAŞARISIZ.
 *  5. Yerel denetim bağımsız yedek/DR hazır kanıtı olarak sunulmaz.
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { drReadiness, runDrill, type DrillManifest, type DrillReport } from "../src/lib/backupDrill";

let failed = 0;
const ok = (cond: boolean, msg: string) => {
  if (cond) console.log(`PASS ${msg}`);
  else { failed++; console.error(`FAIL ${msg}`); }
};
const sha256 = (b: Buffer) => createHash("sha256").update(b).digest("hex");
const H = (s: string) => sha256(Buffer.from(s));

/** Depo taklidi: şifreleme yerine içeriğe "enc:" öneki ekler (çözücü bunu kaldırır). */
const enc = (s: string) => Buffer.from(`enc:${s}`);
const dec = (b: Buffer) => {
  const t = b.toString();
  if (!t.startsWith("enc:")) throw new Error("çözülemez");
  return Buffer.from(t.slice(4));
};

const manifest = (entries: { key: string; content: string; scope?: "plain" | "cipher" }[]): DrillManifest => {
  const bytes = entries.reduce((n, e) => n + Buffer.byteLength(e.content), 0);
  return {
    createdAt: "2026-11-27T00:00:00.000Z",
    source: "fs:./.data",
    totalBytes: bytes,
    entries: entries.map((e) => ({ key: e.key, sha256: H(e.content), size: Buffer.byteLength(e.content), shaScope: e.scope ?? "plain" })),
  };
};

const store = (map: Record<string, Buffer>) => async (k: string) => map[k] ?? null;

async function main() {
  // ── 1. Sağlıklı yedek ──
  const m1 = manifest([{ key: "a.dcm", content: "AAA" }, { key: "b.dcm", content: "BBBB" }]);
  let r = await runDrill({
    manifest: m1,
    storedKeys: ["a.dcm", "b.dcm"],
    read: store({ "a.dcm": enc("AAA"), "b.dcm": enc("BBBB") }),
    decrypt: dec,
    sha256,
  });
  ok(r.ok && r.healthy === 2 && r.results.every((x) => x.state === "saglam"), "üç dosya sağlıklı → ok");
  ok(r.extra.length === 0, "fazla dosya yok");
  ok(r.restoreTrial === null, "prova istenmediyse çalışmaz");
  ok(r.summary.includes("2 dosya") && r.summary.includes("prova yapılmadı"), `özet metni: ${r.summary}`);

  // ── 2. Bozulmuş dosya ──
  r = await runDrill({
    manifest: m1,
    storedKeys: ["a.dcm", "b.dcm"],
    read: store({ "a.dcm": enc("AAA"), "b.dcm": enc("BOZUK") }),
    decrypt: dec,
    sha256,
  });
  ok(!r.ok && r.results.find((x) => x.key === "b.dcm")?.state === "ozet-uyusmuyor", "özeti bozuk dosya yakalanır");
  ok(r.notes.some((n) => n.includes("doğrulanamadı")), "neden açıkça yazılır");
  ok(r.healthy === 1, "sağlam sayısı doğru");

  // ── 3. Eksik dosya ──
  r = await runDrill({ manifest: m1, storedKeys: ["a.dcm"], read: store({ "a.dcm": enc("AAA") }), decrypt: dec, sha256 });
  ok(!r.ok && r.results.find((x) => x.key === "b.dcm")?.state === "eksik", "depoda olmayan dosya 'eksik'");

  // ── 4. Çözücü yok: sessiz başarı YOK ──
  r = await runDrill({ manifest: m1, storedKeys: ["a.dcm", "b.dcm"], read: store({ "a.dcm": enc("AAA"), "b.dcm": enc("BBBB") }), sha256 });
  ok(!r.ok && r.results.every((x) => x.state === "cozulemedi"), "çözücü yokken doğrulanamaz → ok=false");
  ok(r.notes.some((n) => n.includes("anahtar")), "anahtar uyarısı verilir");

  // ── 5. Şifreli özet (shaScope=cipher) çözücü olmadan doğrulanabilir ──
  const cipherBytes = Buffer.from("şifreli-baytlar");
  const m2: DrillManifest = {
    createdAt: "2026-11-27T00:00:00.000Z", source: "s3:x/y", totalBytes: cipherBytes.length,
    entries: [{ key: "c.dcm", sha256: sha256(cipherBytes), size: cipherBytes.length, shaScope: "cipher" }],
  };
  r = await runDrill({ manifest: m2, storedKeys: ["c.dcm"], read: store({ "c.dcm": cipherBytes }), sha256 });
  ok(!r.ok && r.results[0].state === "yalniz-sifreli", "yalnız şifreli özet sağlıklı kurtarma sayılmaz");

  // ── 6. Fazla dosyalar raporlanır, silinmez ──
  r = await runDrill({
    manifest: m1, storedKeys: ["a.dcm", "b.dcm", "yeni.dcm"],
    read: store({ "a.dcm": enc("AAA"), "b.dcm": enc("BBBB") }), decrypt: dec, sha256,
  });
  ok(r.ok && r.extra.length === 1 && r.extra[0] === "yeni.dcm", "manifest dışı dosya raporlanır (ok bozulmaz)");
  ok(r.notes.some((n) => n.includes("silinmedi")), "rapor 'silinmedi' notu taşır");

  // ── 7. Geri yükleme provası başarılı ──
  const mem = new Map<string, Buffer>();
  r = await runDrill({
    manifest: m1, storedKeys: ["a.dcm", "b.dcm"],
    read: store({ "a.dcm": enc("AAA"), "b.dcm": enc("BBBB") }), decrypt: dec, sha256,
    restore: async (k, b) => { mem.set(k, b); return mem.get(k) ?? null; },
  });
  ok(r.restoreTrial?.ran === true && r.restoreTrial.ok && r.restoreTrial.written === 2, "geri yükleme provası 2 dosyayı doğrular");
  ok(r.summary.includes("prova başarılı"), "özet provayı anar");

  // ── 8. Prova sırasında bozulma → BAŞARISIZ ──
  r = await runDrill({
    manifest: m1, storedKeys: ["a.dcm", "b.dcm"],
    read: store({ "a.dcm": enc("AAA"), "b.dcm": enc("BBBB") }), decrypt: dec, sha256,
    // Yazıcı ilk baytı bozuyor: geri okunan içerik özeti tutmaz.
    restore: async (k, b) => Buffer.concat([Buffer.from("X"), b.subarray(1)]),
  });
  ok(r.restoreTrial?.ok === false && r.restoreTrial.failed === 2, "bozulan geri yükleme provası yakalanır");
  ok(!r.ok, "prova başarısızsa tatbikat ok=false");
  ok(r.notes.some((n) => n.includes("prova")), "prova hatası nota yazılır");

  // ── 9. Boş manifest ──
  r = await runDrill({ manifest: { createdAt: "2026-11-27T00:00:00.000Z", source: "fs:", totalBytes: 0, entries: [] }, storedKeys: [], read: async () => null, sha256 });
  ok(!r.ok && r.checked === 0, "boş manifest başarı değildir");
  ok(r.notes.some((n) => n.includes("boş")), "boş manifest açıkça belirtilir");
  const emptyTrial = await runDrill({ manifest: manifest([]), storedKeys: [], read: async () => null, sha256, restore: async (_k, b) => b });
  ok(!emptyTrial.ok && emptyTrial.restoreTrial?.ok === false && emptyTrial.restoreTrial.written === 0, "sıfır dosyalı prova başarı değildir");
  const unavailable = await runDrill({ manifest: m1, storedKeys: [], read: store({ "a.dcm": enc("AAA"), "b.dcm": enc("BBBB") }), decrypt: dec, sha256,
    unavailable: [{ key: "missing", state: "eksik" }, { key: "error", state: "okunamadi" }], restore: async (_k, b) => b });
  ok(!unavailable.ok && unavailable.checked === 4 && unavailable.restoreTrial?.failed === 2, "ilk okumada eksik/okunamayan dosyalar atlanmaz");
  ok(unavailable.results.find(x => x.key === "missing")?.expected === "" && unavailable.results.find(x => x.key === "error")?.state === "okunamadi", "bilinmeyen özet uydurulmaz");
  const noList = await runDrill({ manifest: m1, storedKeys: [], read: store({ "a.dcm": enc("AAA"), "b.dcm": enc("BBBB") }), decrypt: dec, sha256, listingFailed: true });
  ok(!noList.ok && noList.notes.some(n => n.includes("listesi alınamadı")), "depo listeleme hatası sessiz başarıya dönüşmez");

  // ── 10. Okuma istisnası çökertmez ──
  const risky: DrillReport | null = await runDrill({
    manifest: m1, storedKeys: ["a.dcm", "b.dcm"],
    read: async (k) => { if (k === "b.dcm") throw new Error("ağ"); return enc("AAA"); },
    decrypt: dec, sha256,
  }).catch(() => null);
  ok(risky !== null && !risky.ok && risky.results.some(x => x.state === "okunamadi"), "okuma hatası raporlanır ve başarısızdır");

  // ── Bilinen sınırlar belgede ve panelde açık kalmalı ──
  // Bu test davranışı düzeltmez ve mevcut yanıltıcı ok sonucunu onaylamaz.
  const panel = readFileSync("src/components/AdminPanel.tsx", "utf8");
  const guide = readFileSync("docs/YEDEK_VE_DR.md", "utf8");
  ok(panel.includes("Eksik veya boş kayıt başarılı sayılmaz") && panel.includes("kanıtı değildir"), "panelde eksik/boş manifest ve gerçek kurtarma sınırı yazılı");
  ok(guide.includes("S3'ten kopyalama veya geri yükleme yapmaz") && guide.includes("boş sonuç başarı sayılmaz"), "kılavuz plan ile gerçek kurtarmayı ayırır ve boş manifesti uyarır");

  // ── 11. DR hazırlık eşikleri ──
  const now = new Date("2026-11-27T00:00:00.000Z");
  ok(drReadiness({ lastBackupAt: null, lastVerifiedOk: null, now }).level === "bilgi", "kayıt yok → bilinmiyor");
  ok(drReadiness({ lastBackupAt: "2026-11-20T00:00:00.000Z", lastVerifiedOk: true, now }).level === "uyari", "geçen yerel denetim yeşil DR değildir");
  ok(drReadiness({ lastBackupAt: "2026-11-20T00:00:00.000Z", lastVerifiedOk: true, now, legacy: true }).text.includes("Eski"), "eski sonuç güvenilir sayılmaz");
  ok(drReadiness({ lastBackupAt: "bozuk", lastVerifiedOk: true, now }).level === "uyari", "geçersiz tarih yeşil değildir");
  ok(drReadiness({ lastBackupAt: "2027-11-20T00:00:00.000Z", lastVerifiedOk: true, now }).level === "uyari", "gelecek tarih yeşil değildir");
  ok(drReadiness({ lastBackupAt: "2026-11-26T00:00:00.000Z", lastVerifiedOk: false, now }).level === "kritik", "son denetim başarısız → kritik");

  if (failed) { console.error(`${failed} yedek tatbikatı testi başarısız`); process.exit(1); }
  console.log("Yedek tatbikatı (DR drill) testleri geçti.");
}

void main();
