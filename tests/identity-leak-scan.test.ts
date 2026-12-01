/**
 * Kimlik sızıntısı taraması testleri (t-privacy).
 *
 * Ağ/DB gerekmez: Türkçe katlama, iğne üretimi, kelime sınırı, rakam/erişim no
 * eşleşmesi, maskeleme (çıktıda açık kimlik yok), risk düzeyi ve rapor
 * toplaması saf fonksiyonlarla sınanır. "Tarama hiçbir şeyi değiştirmez"
 * kuralı kaynak metinlerinden denetlenir.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  MAX_FLAGGED_REPORTS, MAX_HITS_PER_REPORT,
  buildIdentityNeedles, foldTurkish, hasAnyNeedle, leakAuditSummary, maskLeak, scanReports, scanText,
  textFingerprint, type ReportTextInput,
} from "../src/lib/identityLeakScan";

let failed = 0;
const ok = (cond: boolean, msg: string) => {
  if (cond) console.log(`PASS ${msg}`);
  else { failed++; console.error(`FAIL ${msg}`); }
};
const eq = (a: unknown, b: unknown, msg: string) =>
  ok(JSON.stringify(a) === JSON.stringify(b), `${msg} (beklenen ${JSON.stringify(b)}, gelen ${JSON.stringify(a)})`);

const root = join(__dirname, "..");
const read = (p: string) => readFileSync(join(root, p), "utf8");

const identity = { patientName: "Ayşe Kaya", patientId: "TR-000123", accession: "ACC-2026-0001" };

// ── Türkçe katlama ─────────────────────────────────────────────────────────
eq(foldTurkish("İSTANBUL IŞIK"), "istanbul isik", "büyük harf Türkçe katlanır");
eq(foldTurkish("ığdır ÇÖŞÜ"), "igdir cosu", "Türkçe harfler ASCII'ye iner");
eq(foldTurkish(undefined as unknown as string), "", "tanımsız metin boş döner");
eq(foldTurkish("Ayşe Kaya").length, "Ayşe Kaya".length, "katlama uzunluğu korur (indeks eşlemesi)");

// ── iğne üretimi ───────────────────────────────────────────────────────────
const n = buildIdentityNeedles(identity);
ok(n.nameVariants.includes("ayse kaya"), "ad soyad varyantı üretilir");
ok(n.nameVariants.includes("kaya ayse"), "soyad ad varyantı üretilir");
eq(n.patientIdDigits, "123", "hasta no rakama indirgenir, baştaki sıfır atılır");
eq(n.accessionCompact, "acc20260001", "erişim no noktalamasız akışa indirgenir");
ok(hasAnyNeedle(n), "iğne var");
const shortNeedles = buildIdentityNeedles({ patientName: "Al", patientId: "12", accession: "A1" });
ok(!hasAnyNeedle(shortNeedles), "çok kısa kimlik iğne üretmez");
const initials = buildIdentityNeedles({ patientName: "A. K.", patientId: "TR-123" });
ok(!initials.nameVariants.length, "baş harfler ad iğnesi olmaz");
const singleLong = buildIdentityNeedles({ patientName: "Abdurrahman" });
eq(singleLong.nameVariants, ["abdurrahman"], "tek uzun ad iğne olur");
const withTitles = buildIdentityNeedles({ patientName: "Uzm. Dr. Ayşe Kaya" });
ok(withTitles.nameVariants.includes("uzm ayse kaya") && withTitles.nameVariants.includes("kaya ayse uzm"), "unvan da varyanta girer (kısa unvan atılır)");

// ── maskeleme ──────────────────────────────────────────────────────────────
eq(maskLeak("ad", "Ayşe Kaya"), "A*** K***", "ad maskelenir");
eq(maskLeak("hasta-no", "TR-000123"), "***23", "hasta no son iki hane kalır");
eq(maskLeak("erisim-no", "ACC-2026-0001"), "AC***", "erişim no ilk iki karakter kalır");

// ── metin taraması ─────────────────────────────────────────────────────────
const text = "Hastanın adı Ayşe Kaya, dosya no TR-000123, erişim ACC-2026-0001. Karaciğer normal.";
const hits = scanText(text, n, "bulgular");
ok(hits.some((h) => h.kind === "ad"), "ad eşleşmesi bulunur");
ok(hits.some((h) => h.kind === "hasta-no"), "hasta no eşleşmesi bulunur");
ok(hits.some((h) => h.kind === "erisim-no"), "erişim no eşleşmesi bulunur");
eq(hits.filter((h) => h.kind === "ad").length, 1, "ad bir kez sayılır");
for (const h of hits) {
  ok(!h.context.includes("Ayşe Kaya"), `bağlamda açık ad yok (${h.kind})`);
  ok(!h.context.includes("TR-000123"), `bağlamda açık hasta no yok (${h.kind})`);
  ok(!h.context.includes("ACC-2026-0001"), `bağlamda açık erişim no yok (${h.kind})`);
  ok(h.context.includes("["), "eşleşme bağlamda maskeyle işaretlenir");
}
ok(JSON.stringify(hits).indexOf("Ayşe Kaya") === -1, "çıktıda açık ad geçmez");
ok(JSON.stringify(hits).indexOf("TR-000123") === -1, "çıktıda açık hasta no geçmez");

const upper = scanText("HASTANIN ADI AYŞE KAYA.", n, "izlenim");
ok(upper.length > 0, "büyük harf eşleşmesi yakalanır");
const reversed = scanText("Kaya Ayşe 45 yaşında.", n, "izlenim");
ok(reversed.some((h) => h.kind === "ad"), "soyad ad sırası yakalanır");
const noSpace = scanText("Ayşekaya benzer bir ad yok.", n, "izlenim");
eq(noSpace.filter((h) => h.kind === "ad").length, 0, "boşluksuz birleşim yanlış pozitif üretmez");
const suffix = scanText("Ayşehan Hanım geldi.", n, "izlenim");
eq(suffix.filter((h) => h.kind === "ad").length, 0, "kelime sınırı korunur (Ayşehan ≠ Ayşe Kaya)");
const digitsFormatted = scanText("Hasta no: 000.123 / 45", n, "bulgular");
ok(digitsFormatted.some((h) => h.kind === "hasta-no"), "noktalı hasta no sayısal olarak eşleşir");
// Bağlam ±40 karakter: komşu kimlik parçaları da maskelenmeli.
const mixed = scanText("Ayşe Kaya, dosya TR-000123, ACC-2026-0001.", n, "bulgular");
ok(mixed.length >= 3, "karışık metinde üç tür de bulunur");
for (const h of mixed) {
  ok(!/\d{4,}/.test(h.context), `bağlamda maskesiz 4+ haneli dizi yok (${h.kind})`);
  ok(!/Ayşe|Kaya/i.test(h.context), `bağlamda maske dışı ad yok (${h.kind})`);
}
const notId = scanText("Kontrast 120 ml, nabız 12345678 değil.", n, "bulgular");
eq(notId.filter((h) => h.kind === "hasta-no").length, 0, "farklı rakam dizisi eşleşmez");
const accSpaced = scanText("Erişim: ACC 2026 0001", n, "teknik");
ok(accSpaced.some((h) => h.kind === "erisim-no"), "boşluklu erişim no eşleşir");
eq(scanText("", n).length, 0, "boş metin tarama üretmez");
eq(scanText("Metin", { nameVariants: [], patientIdDigits: "", accessionCompact: "" }).length, 0, "iğnesiz tarama boş döner");

const many = scanText(Array.from({ length: 60 }, () => "Ayşe Kaya").join(" "), n, "bulgular");
ok(many.length <= MAX_HITS_PER_REPORT, "eşleşme sayısı sınırlanır");
eq(MAX_HITS_PER_REPORT, 40, "eşleşme tavanı 40");

// ── rapor toplama ──────────────────────────────────────────────────────────
const reportSet: ReportTextInput[] = [
  { reportId: 11, studyId: 1, fields: { bulgular: "Ayşe Kaya, 45 yaş. Karaciğer normal.", izlenim: "Normal." } },
  { reportId: 12, studyId: 2, fields: { bulgular: "Abdomen BT. Hasta no TR-000123.", izlenim: "Kitle yok." } },
  { reportId: 13, studyId: 3, fields: { bulgular: "Karaciğer normal.", izlenim: "Normal." } },
  { reportId: 14, studyId: 4, fields: {} },
];
const res = scanReports(reportSet, identity);
eq(res.scannedReports, 3, "alanı olan raporlar taranır");
eq(res.skippedReports, 1, "metinsiz rapor atlanır");
eq(res.totalHits, 2, "eşleşmeler toplanır (ad + hasta no)");
eq(res.flagged.length, 2, "yalnız eşleşen raporlar işaretlenir");
eq(res.risk, "yuksek", "ad eşleşmesi riski yükseltir");
eq(res.manualReviewRequired, true, "elle inceleme her durumda istenir");
ok(res.summary.includes("Kimlik") || res.summary.includes("kimlik"), "özet kimlikten söz eder");
ok(!JSON.stringify(res).includes("078e"), "özet parmak izi sızdırmaz");
ok(JSON.stringify(res).indexOf("Ayşe Kaya") === -1, "rapor sonucu açık ad taşımaz");
ok(res.flagged.every((f) => f.hits.length > 0 && f.hits.length <= 12), "rapor başına ilk 12 bağlam");

const singleId = scanReports([{ reportId: 22, studyId: 9, fields: { bulgular: "Dosya TR-000123." } }], identity);
eq(singleId.risk, "dusuk", "tek kimlik eşleşmesi düşük risk");
const fiveIds = scanReports([{
  reportId: 21, studyId: 9,
  fields: { bulgular: "TR-000123 / TR-000123 / TR-000123", izlenim: "TR-000123 ve TR-000123" },
}], identity);
eq(fiveIds.totalHits, 5, "beş hasta no eşleşmesi sayılır");
eq(fiveIds.risk, "orta", "beş eşiğinde (ad yok) risk orta");
const threeReports = scanReports([21, 22, 23].map((id) => ({
  reportId: id, studyId: id, fields: { bulgular: "Dosya TR-000123." },
})), identity);
eq(threeReports.flagged.length, 3, "üç rapor işaretlenir");
eq(threeReports.risk, "orta", "üç işaretli rapor riski orta yapar");
const clean = scanReports([{ reportId: 23, studyId: 9, fields: { bulgular: "Karaciğer normal." } }], identity);
eq(clean.risk, "yok", "eşleşme yoksa risk yok");
ok(clean.summary.includes("garanti"), "temiz sonuç garanti sayılmaz");
const blind = scanReports(reportSet, { patientName: "A", patientId: "", accession: "" });
eq(blind.risk, "yuksek", "taranamayan kimlik 'temiz' sayılmaz");
eq(blind.note, "tarama-yapilamadi", "tarama yapılamadığı yazılır");
ok(blind.summary.includes("elle"), "elle inceleme önerilir");
const crowded = scanReports(Array.from({ length: MAX_FLAGGED_REPORTS + 5 }, (_, i) => ({
  reportId: 100 + i, studyId: i, fields: { bulgular: `Hasta no TR-000123-${i}` },
})), identity);
ok(crowded.flagged.length <= MAX_FLAGGED_REPORTS, "işaretli rapor listesi sınırlanır");
eq(MAX_FLAGGED_REPORTS, 100, "işaretli rapor tavanı 100");

const audit = leakAuditSummary(res);
eq(Object.keys(audit).sort(), ["counts", "flaggedReports", "note", "risk", "scannedReports", "skippedReports", "totalHits"].sort(), "denetim özeti yalnız sayılar taşır");
ok(!JSON.stringify(audit).includes("Ayşe"), "denetim özeti kimlik taşımaz");
eq(textFingerprint("abc"), textFingerprint("abc"), "parmak izi deterministik");
eq(textFingerprint("abc").length, 16, "parmak izi 16 karakter");
ok(textFingerprint("abc") !== textFingerprint("abd"), "farklı metin farklı parmak izi");

// ── kaynak değişmezleri ────────────────────────────────────────────────────
const scanRepo = read("src/lib/server/privacyScanRepo.ts");
ok(!/\.update\(|\.insert\(|\.delete\(/.test(scanRepo), "tarama katmanı yalnız okur (update/insert/delete yok)");
ok(scanRepo.includes("decryptText") && scanRepo.includes("clinicalInfo"), "şifreli klinik bilgi okurken çözülür");
ok(scanRepo.includes("MAX_SCAN_REPORTS"), "rapor taraması sınırlanır");
ok(scanRepo.includes("inArray"), "raporlar çalışma kimlikleriyle çekilir");

const route = read("src/app/api/privacy/erasure/scan/route.ts");
ok(route.includes('authorize(req, ["yonetici"])'), "tarama ucu yalnız yönetici");
ok(route.includes("privacy.erasure_scan"), "tarama denetime yazılır");
ok(route.includes("leakAuditSummary"), "denetime yalnız sayılar gider");
ok(route.includes("hiçbir") && route.includes("değiştirilmedi"), "yanıt metni değiştirmediğini yazar");

const erasure = read("src/lib/server/erasureRepo.ts");
const scanAt = erasure.indexOf("scanIdentityLeaksForErasure");
const anonAt = erasure.indexOf("db.update(studies).set(anon)");
ok(scanAt > 0 && anonAt > scanAt, "tarama anonimleştirmeden ÖNCE çalışır");
ok(erasure.includes("leakAuditSummary"), "karar denetimine tarama sayıları eklenir");
ok(erasure.includes("leakText"), "karar yanıtı maskeli tarama metnini taşır");

const panel = read("src/components/ErasurePanel.tsx");
ok(panel.includes("/api/privacy/erasure/scan"), "panel tarama ucunu çağırır");
ok(panel.includes("değiştirmez"), "panel taramanın değiştirmediğini yazar");
ok(panel.includes("maskeli") || panel.includes("risk:"), "panel maskeli/riskli sonucu gösterir");

const lib = read("src/lib/identityLeakScan.ts");
ok(lib.includes("Hiçbir şeyi değiştirmez"), "kütüphane sınırı yazar");
ok(lib.includes("maskelenir") || lib.includes("Maskeli"), "kütüphane maske kuralını yazar");
ok(!/fetch\(|axios|db\./.test(lib), "tarama çekirdeği ağ/DB çağrısı yapmaz");

const readme = read("README.md");
ok(readme.includes("Kimlik taraması") || readme.includes("kimlik taraması"), "README taramayı belgeler");
const pkg = read("package.json");
ok(pkg.includes("test:identity-leak"), "test betiği tanımlı");
ok(pkg.includes("npm run test:identity-leak"), "test zincirine eklenmiş");

if (failed > 0) { console.error(`\n${failed} test başarısız`); process.exit(1); }
console.log("\nTüm kimlik sızıntısı taraması testleri geçti");
