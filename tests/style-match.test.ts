/**
 * Üslup uyumu ölçümü — saf testler (r-genai).
 *
 *   npx tsx tests/style-match.test.ts
 */
import {
  evaluateStyleMatch,
  normalizeStyleText,
  styleMatchAudit,
  styleTokens,
} from "../src/lib/styleMatch";

let passed = 0;
const ok = (name: string, cond: boolean) => { if (!cond) throw new Error(`FAIL: ${name}`); passed++; };

const sample =
  "Akciğer parankiminde aktif infiltrasyon saptanmadı. Plevral effüzyon yok. " +
  "Mediastende patolojik boyutta lenf nodu izlenmedi. Klinik korelasyon önerilir.";

// ── normalizasyon
ok("İ/I/ı katlanır", normalizeStyleText("İNME") === "inme");
ok("noktalama temizlenir", normalizeStyleText("Akciğer, temiz!") === "akciğer temiz");
ok("çoklu boşluk", normalizeStyleText("a   b") === "a b");
const toks = styleTokens("Akciğer parankiminde ve bir aktif infiltrasyon yok");
ok("kısa sözcükler atılır", !toks.includes("ve") && !toks.includes("bir"));
ok("durak sözcükler atılır", !toks.includes("yok"));
ok("anlamlı sözcükler kalır", toks.includes("akciğer") && toks.includes("infiltrasyon"));

// ── ölçüm yok
ok("kısa taslak ölçülmez", evaluateStyleMatch("kısa", sample) === null);
ok("kısa örnek ölçülmez", evaluateStyleMatch(sample, "kısa") === null);
ok("boş girdi", evaluateStyleMatch("", "") === null);

// ── aynı metin
const same = evaluateStyleMatch(sample, sample);
ok("aynı metin ölçülür", same !== null);
if (!same) throw new Error("FAIL: same null");
ok("aynı metinde örtüşme 1", same.overlap === 1);
ok("aynı metinde skor 100", same.score === 100);
ok("aynı metin yakın", same.verdict === "yakin");
ok("uzunluk oranı 1", same.lengthRatio === 1);
ok("cümle farkı 0", same.sentenceDelta === 0);
ok("temkin farkı 0", same.hedgeDelta === 0);
ok("not kalite uyarısı taşır", same.note.includes("kalite") && same.note.includes("değildir"));
ok("not güven yazar", same.note.includes("güven"));

// ── farklı metin
const different = evaluateStyleMatch(
  "Karaciğer segment altıda hipodens lezyon izlenmektedir. Safra kesesi normaldir. Asit yoktur.",
  sample,
);
ok("farklı metin ölçülür", different !== null);
if (!different) throw new Error("FAIL: different null");
ok("farklı metinde örtüşme düşük", different.overlap < 0.2);
ok("farklı metin uzak", different.verdict === "uzak");

// ── uzunluk/cümle etkisi
const veryShort = evaluateStyleMatch("İnfiltrasyon yok. Klinik korelasyon önerilir. Takip planlandı.", sample);
ok("çok kısa taslak cezalı", veryShort !== null && veryShort.score < same.score);
ok("çok kısa taslakta uzunluk oranı < 1", veryShort !== null && veryShort.lengthRatio < 1);

// ── güven düzeyleri
const tinySample = "Akciğer temiz görünümde değerlendirildi.";
const low = evaluateStyleMatch(sample, tinySample);
ok("kısa örnek düşük güven", low !== null && low.confidence === "dusuk");
const longSample = Array.from({ length: 6 }, () => sample).join(" ");
const highConf = evaluateStyleMatch(longSample, longSample);
ok("uzun örnek yüksek güven", highConf !== null && highConf.confidence === "yuksek");

// ── denetim özeti
const audit = styleMatchAudit(same);
ok("denetimde skor", audit?.score === 100 && audit?.verdict === "yakin");
ok("denetimde metin yok", audit !== null && Object.keys(audit ?? {}).join(",") === "score,verdict,confidence");
ok("ölçüm yoksa denetim null", styleMatchAudit(null) === null);

console.log(`style-match: ${passed} assert OK`);
