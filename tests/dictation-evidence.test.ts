/**
 * r-dictate — dikte delili ve gözden geçirme kapısı testi.
 *
 * Kilitlenen davranışlar:
 *  - Dikte hiç kullanılmadıysa delil **üretilmez** (boş alan şişmez).
 *  - Delil **metin taşımaz**: yalnız alan/karakter/düzeltme/sha256 özeti.
 *  - Gözden geçirme sorusu cevapsızken onay yolu **ilerlemez**; "hayır"
 *    demek engellemez ama delile yazılır.
 *  - Sunucu şema dışı gövdeyi düşürür (uydurma alan/hash kabul edilmez).
 *  - Denetime yalnız sayılar + reviewed yazılır (hash/metin yok).
 *  - Alan etiketleri rapor alanlarıyla birebir; bilinmeyen alan yok sayılır.
 */
import {
  DICTATED_FIELDS, FIELD_LABELS, addDictationUse, buildDictationEvidence, dictatedFields,
  evidenceAuditDetails, evidenceSummary, isDictatedField, reviewGate, sanitizeEvidence,
  textHashHex, totalDictatedChars, type DictationLog,
} from "../src/lib/dictationEvidence";

let failed = 0;
const ok = (cond: boolean, msg: string) => {
  if (cond) console.log(`PASS ${msg}`);
  else { failed++; console.error(`FAIL ${msg}`); }
};
const H = "a".repeat(64);

// ── alan sözleşmesi ──
ok(DICTATED_FIELDS.length === 4, "dört dikte alanı");
ok(DICTATED_FIELDS.every(isDictatedField), "her alan isDictatedField ile doğrulanır");
ok(!isDictatedField("clinicalInfo"), "klinik bilgi dikte alanı değil");
ok(FIELD_LABELS.impression === "Sonuç/İzlenim", "etiket raporla birebir");

// ── kullanım kaydı ──
let log: DictationLog = {};
log = addDictationUse(log, "findingsText", 120, { corrections: 3, now: new Date("2026-12-10T10:00:00Z") });
ok(log.findingsText?.chars === 120, "karakter sayısı toplanır");
ok(log.findingsText?.corrections === 3, "düzeltme sayısı toplanır");
ok(log.findingsText?.at === "2026-12-10T10:00:00.000Z", "zaman damgası enjekte edilir");
log = addDictationUse(log, "findingsText", 80, { corrections: 1 });
ok(log.findingsText?.chars === 200 && log.findingsText?.corrections === 4, "aynı alan birikimli sayılır");
ok(addDictationUse(log, "impression", 0) === log, "0 karakter kayıt açmaz");
ok(dictatedFields(log).join(",") === "findingsText", "yalnız kullanılan alan listelenir");
ok(totalDictatedChars(log) === 200, "toplam karakter");

// sıra sabit (arayüzde tutarlı gösterim)
let multi: DictationLog = {};
multi = addDictationUse(multi, "recommendation", 10);
multi = addDictationUse(multi, "technique", 20);
ok(dictatedFields(multi).join(",") === "technique,recommendation", "alan sırası DICTATED_FIELDS ile");

// ── delil üretimi ──
ok(buildDictationEvidence({ log: {}, hashes: {}, reviewed: "evet" }) === null, "dikte yoksa delil üretilmez");

const ev = buildDictationEvidence({
  log,
  hashes: { findingsText: H },
  reviewed: "evet",
  reviewedAt: new Date("2026-12-10T11:00:00Z"),
  now: new Date("2026-12-10T11:00:00Z"),
});
ok(ev !== null, "dikte varsa delil üretilir");
ok(ev!.v === 1 && ev!.engine === "browser-webspeech" && ev!.lang === "tr-TR", "delil sürümü/motor/dil sabit");
ok(ev!.fields.length === 1 && ev!.fields[0].label === "Kesit bazlı bulgular", "alan etiketiyle kaydedilir");
ok(ev!.fields[0].chars === 200 && ev!.totalChars === 200, "karakter toplamı");
ok(ev!.totalCorrections === 4, "düzeltme toplamı");
ok(ev!.fields[0].sha256 === H, "metin özeti delile girer");
ok(ev!.reviewed === "evet" && ev!.reviewedAt === "2026-12-10T11:00:00.000Z", "gözden geçirme zamanı");
const evJson = JSON.stringify(ev);
ok(!evJson.includes("yapay zekâ metni"), "delil serbest metin taşımaz (yalnız özet)");
// hash yoksa boş yazılır, uydurulmaz
const evNoHash = buildDictationEvidence({ log, hashes: {}, reviewed: "bos" })!;
ok(evNoHash.fields[0].sha256 === "", "hash verilmezse boş (uydurma yok)");
ok(evNoHash.reviewed === "bos" && evNoHash.reviewedAt === null, "cevapsızsa reviewedAt null");
const evBadHash = buildDictationEvidence({ log, hashes: { findingsText: "kısa" as string }, reviewed: "evet" })!;
ok(evBadHash.fields[0].sha256 === "", "64 hex olmayan hash kabul edilmez");

// ── gözden geçirme kapısı ──
ok(reviewGate({}, "bos") === null, "dikte yoksa kapı yok");
ok(reviewGate(log, "bos") !== null, "dikte varken cevapsız onay engellenir");
ok((reviewGate(log, "evet") ?? "").length === 0, "«okudum» cevabı devam eder");
ok((reviewGate(log, "hayir") ?? "").length === 0, "«okumadım» cevabı da devam eder (delile yazılır)");
ok(reviewGate(log, "bos")!.includes("okudum"), "engel mesajı ne yapılacağını söyler");

// ── özet metni ──
const sum = evidenceSummary(ev);
ok(sum.includes("200 karakter") && sum.includes("4 düzeltme"), "özet ölçüleri yazar");
ok(sum.includes("okundu"), "özet gözden geçirme durumunu yazar");
ok(evidenceSummary(null) === "", "delil yoksa özet boş");
const sumHayir = evidenceSummary(buildDictationEvidence({ log, hashes: {}, reviewed: "hayir" }));
ok(sumHayir.includes("okunmadı"), "«hayır» işareti özette açıkça görünür");

// ── sunucu temizleme ──
ok(sanitizeEvidence(null) === null, "boş gövde reddedilir");
ok(sanitizeEvidence({ v: 2, engine: "browser-webspeech", fields: [] }) === null, "farklı sürüm reddedilir");
ok(sanitizeEvidence({ v: 1, engine: "sunucu-model", fields: [] }) === null, "başka motor reddedilir");
ok(sanitizeEvidence({ v: 1, engine: "browser-webspeech", fields: [] }) === null, "boş alan listesi reddedilir");
ok(sanitizeEvidence({ v: 1, engine: "browser-webspeech", fields: [{ field: "clinicalInfo", chars: 10 }] }) === null, "bilinmeyen alan düşürülür; liste boşsa null");
const ok1 = sanitizeEvidence({
  v: 1, engine: "browser-webspeech", lang: "tr-TR",
  fields: [
    { field: "impression", chars: 50, corrections: 2, at: "2026-12-10T10:00:00Z", sha256: H },
    { field: "clinicalInfo", chars: 99999 },
    { field: "technique", chars: -5 },
  ],
  reviewed: "evet", reviewedAt: "2026-12-10T11:00:00Z", at: "2026-12-10T11:00:00Z",
})!;
ok(ok1 !== null && ok1.fields.length === 1, "geçersiz alanlar düşürülür, geçerli kalır");
ok(ok1.fields[0].label === "Sonuç/İzlenim", "etiket sunucuda da türetilir (istemciye güvenilmez)");
ok(ok1.totalChars === 50, "toplam sunucuda yeniden hesaplanır");
const clamp = sanitizeEvidence({ v: 1, engine: "browser-webspeech", fields: [{ field: "technique", chars: 9_999_999, sha256: "zz" }], reviewed: "yok" })!;
ok(clamp.fields[0].chars === 200_000, "aşırı karakter sayısı sınırlanır");
ok(clamp.fields[0].sha256 === "", "geçersiz hash boşaltılır");
ok(clamp.reviewed === "bos", "bilinmeyen gözden geçirme değeri «bos»a düşer");

// ── denetim ayrıntısı ──
const det = evidenceAuditDetails(ev);
ok(det.dictated === 1 && det.dictatedChars === 200 && det.corrections === 4, "denetim sayıları");
ok(det.reviewed === "evet", "denetime gözden geçirme cevabı");
ok(!JSON.stringify(det).includes(H), "hash denetime yazılmaz");
ok(Object.keys(evidenceAuditDetails(null)).length === 0, "delil yoksa denetim ayrıntısı boş");

// ── tarayıcı hash'i (WebCrypto) ──
(async () => {
  const h1 = await textHashHex("Kesit 12: 8 mm nodül");
  ok(/^[0-9a-f]{64}$/.test(h1), "textHashHex 64 hex üretir");
  ok(h1 === (await textHashHex("Kesit 12: 8 mm nodül")), "aynı metin aynı özet");
  ok(h1 !== (await textHashHex("Kesit 12: 9 mm nodül")), "farklı metin farklı özet");
  ok((await textHashHex("")) === "", "boş metin boş özet");
  console.log(failed === 0 ? "\ndictationEvidence: tüm assert geçti" : `\ndictationEvidence: ${failed} FAIL`);
  if (failed) process.exit(1);
})();
