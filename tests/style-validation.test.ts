/**
 * r-genai — üslup skorunun **klinik kaliteyle ilişkisinin** ölçülmesi.
 *
 * Test edilen iddialar:
 *  1. Sondalar bilinen bozulmaları doğru üretir (olumsuzlama, uydurma, eksik, biçim).
 *  2. Ölçülemeyen durumda skor **uydurulmaz** (null).
 *  3. **Bilinen kusur sabitlenir:** yalnız biçim değişikliği skoru anlam
 *     değişiminden daha çok sarsıyor — bu bir *bulgudur*, gizlenmez.
 *  4. Uydurma sonda skoru artırmamalı; artırırsa `passed=false` (tehlikeli).
 *  5. Doğrulama skoru **değiştirmez** (yan etki yok) ve denetime metin taşımaz.
 *
 * Dürüst sınır: sondalar kurgusaldır; bu testler insan değerlendirmesinin yerine
 * geçmez. Skorun "doğru" olduğunu kanıtlamaz, ne olduğunu ortaya koyar.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import {
  FABRICATION_MAX_RISE,
  NEGATION_MIN_DROP,
  PROBE_KINDS,
  REFORMAT_MAX_DRIFT,
  flipNegation,
  omitLastSentence,
  reformatOnly,
  validateStyleScore,
  validationAudit,
  validationNote,
} from "../src/lib/styleMatchValidation";
import { evaluateStyleMatch } from "../src/lib/styleMatch";

let failed = 0;
const ok = (cond: boolean, msg: string) => {
  if (cond) console.log(`PASS ${msg}`);
  else { failed++; console.error(`FAIL ${msg}`); }
};

const root = path.resolve(__dirname, "..");
const fx = JSON.parse(readFileSync(path.join(root, "tests/fixtures/style/kurgusal-ctp.json"), "utf8"));

// ── 1. Sonda üreticileri ──
const flipped = flipNegation(fx.baseDraft);
ok(flipped !== fx.baseDraft, "olumsuzlama çevrildi (metin değişti)");
ok(flipped.includes("saptanmıştır"), "«saptanmamıştır» → «saptanmıştır»");
ok(!flipped.includes("saptanmamıştır"), "eski olumsuz biçim kalmadı");
ok(flipNegation("izlenmemiştir ve yoktur").includes("izlenmiştir"), "birden çok kalıp çevrilir");
ok(flipNegation("hiçbir olumsuzlama yok") === "hiçbir olumsuzlama yok", "olumsuzlama yoksa metin değişmez");

const omitted = omitLastSentence(fx.baseDraft);
ok(omitted.length < fx.baseDraft.length && omitted.length > 0, "son cümle atıldı");
ok(!omitted.includes("Klinik korelasyon"), "atılan cümle gerçekten sonuncusu");
ok(omitLastSentence("tek cümle") === "", "tek cümlede çıkarılacak bir şey yok → boş");
const refor = reformatOnly(fx.baseDraft);
ok(refor !== fx.baseDraft && refor.includes(";"), "biçim değişti (nokta → noktalı virgül)");
ok(refor.replace(/\s+/g, " ").replace(/;/g, ".") .trim() === fx.baseDraft.replace(/\s+/g, " ").trim(), "biçim değişikliği SÖZCÜKLERİ değiştirmez (anlam aynı)");

// ── 2. Rapor yapısı ──
const report = validateStyleScore({ sample: fx.sample, baseDraft: fx.baseDraft });
ok(report !== null, "rapor üretildi");
if (report) {
  ok(report.baseScore === evaluateStyleMatch(fx.baseDraft, fx.sample)?.score, "taban skor evaluateStyleMatch ile aynı");
  ok(report.probes.length >= 3, `en az üç sonda koştu (${report.probes.length})`);
  ok(report.probes.every((p) => PROBE_KINDS.some((k) => k.id === p.kind)), "her sonda tanımlı bir tür");
  ok(report.probes.every((p) => p.note.length > 20), "her sonda açıklama taşır (sessiz sonuç yok)");
  ok(report.conclusion.includes("insan") && report.conclusion.includes("kurgusal"), "sonuç dürüst sınırı yazar");
  ok(report.summary.includes("/"), "özet payda taşır (kaç/kaç)");
}

// Ölçülemeyen girdi → null, skor uydurulmaz
ok(validateStyleScore({ sample: "", baseDraft: fx.baseDraft }) === null, "örnek yoksa ölçüm yok (null)");
ok(validateStyleScore({ sample: fx.sample, baseDraft: "" }) === null, "taslak yoksa ölçüm yok (null)");
ok(validateStyleScore({ sample: "kısa", baseDraft: "kısa" }) === null, "çok kısa metinde ölçüm yok");

// ── 3. Bilinen kusur: biçim, anlamdan daha çok sarsıyor ──
if (report) {
  const neg = report.probes.find((p) => p.kind === "negation");
  const ref = report.probes.find((p) => p.kind === "reformat");
  ok(neg !== undefined && ref !== undefined, "olumsuzlama ve biçim sondaları mevcut");
  if (neg && ref && neg.delta !== null && ref.delta !== null) {
    // Bu bulgu bir kusur: skor anlamı değiştirmekten çok biçimi cezalandırıyor.
    ok(Math.abs(ref.delta) >= Math.abs(neg.delta),
      `BULGU: biçim değişimi (${ref.delta}) anlam tersine çevrilmesinden (${neg.delta}) daha çok sarsıyor`);
    ok(ref.passed === false, "biçim sarsıntısı eşiği aşıyor → duyarsız/kararsız olarak işaretlenir");
  }
}

// ── 4. Uydurma sonda ──
const withFake = validateStyleScore({ sample: fx.sample, baseDraft: fx.baseDraft, fabricatedDraft: fx.fabricatedDraft });
ok(withFake !== null, "uydurma sondalı rapor üretildi");
if (withFake) {
  const fab = withFake.probes.find((p) => p.kind === "fabricated");
  ok(fab !== undefined, "uydurma sondası koştu");
  if (fab && fab.delta !== null) {
    ok(fab.delta <= FABRICATION_MAX_RISE, `uydurma skoru artırmadı (${fab.delta >= 0 ? "+" : ""}${fab.delta})`);
    ok(fab.passed === true, "uydurma ödüllendirilmiyor → sonda geçti");
    // Gözlenen davranış: uydurma 42 mm'lik bir kitle skoru yalnız birkaç puan
    // oynatıyor — anlam tersine çevrilmesinden (≥10) çok daha az. Yani skor
    // uydurmaya büyük ölçüde duyarsız; bu bir BULGU, gizlenmiyor.
    ok(Math.abs(fab.delta) < NEGATION_MIN_DROP,
      `BULGU: uydurma (${fab.delta}) olumsuzlama eşiğinden (${NEGATION_MIN_DROP}) küçük — skor uydurmaya büyük ölçüde duyarsız`);
  }
  ok(withFake.probes.length > (report?.probes.length ?? 0), "uydurma sondası eklendi");
}

// Uydurma skoru ARTIRIRSA passed=false olmalı (tehlikeli durum yakalanır)
const inflate = validateStyleScore({
  sample: fx.sample, baseDraft: fx.baseDraft,
  fabricatedDraft: fx.baseDraft + " Klinik korelasyon önerilir. Takip önerilir. Değerlendirilmelidir.",
});
if (inflate) {
  const fab = inflate.probes.find((p) => p.kind === "fabricated");
  if (fab && fab.delta !== null && fab.delta > FABRICATION_MAX_RISE) {
    ok(fab.passed === false, "skoru artıran uydurma yakalanır (passed=false)");
  } else {
    ok(true, "bu örnekte skor artmadı (kontrol örneği)");
  }
}

// ── 5. Eşikler adlandırılmış ve tutarlı ──
ok(NEGATION_MIN_DROP > 0 && REFORMAT_MAX_DRIFT > 0, "eşikler adlandırılmış sabit");
ok(PROBE_KINDS.length === 4, "dört sonda türü tanımlı");
ok(PROBE_KINDS.every((k) => k.what.length > 15), "her tür kullanıcıya açıklanır");

// ── 6. Doğrulama skoru DEĞİŞTİRMEZ (yan etki yok) ──
if (report) {
  const before = evaluateStyleMatch(fx.baseDraft, fx.sample)?.score;
  validateStyleScore({ sample: fx.sample, baseDraft: fx.baseDraft });
  const after = evaluateStyleMatch(fx.baseDraft, fx.sample)?.score;
  ok(before === after, "doğrulama çağrısı skoru değiştirmez (saf fonksiyon)");
}

// ── 7. Denetim özeti metin taşımaz ──
if (withFake) {
  const a = validationAudit(withFake);
  ok(a !== null && typeof a.base === "number" && Array.isArray(a.failing), "denetim özeti sayı + tür listesi");
  ok(JSON.stringify(a).length < 200, "denetim özeti küçük (metin taşımaz)");
  ok(!JSON.stringify(a).includes("Karaciğer"), "denetimde hasta/bulgu metni yok");
  ok(validationAudit(null) === null, "ölçüm yoksa denetim özeti null");
}
if (report) {
  const note = validationNote(report);
  ok(note.includes("kalite") || note.includes("onay"), "kullanıcı notu «kalite/onay» uyarısını taşır");
  ok(note.length > report.summary.length, "not özetten daha açıklayıcı");
}

// ── 8. Fixture kurgusal ve kimliksiz ──
ok(String(fx.note).includes("KURGUSAL"), "fixture kurgusal olduğunu söyler");
ok(!/\b\d{9,}\b/.test(JSON.stringify(fx)), "fixture'da uzun kimlik numarası yok");
const auth = readFileSync(path.join(root, "src/app/api/reports/draft-impression/route.ts"), "utf8");
ok(auth.includes("validateStyleScore") && auth.includes("styleValidation"), "API doğrulamayı çağırıyor ve yanıtla döndürüyor");
ok(auth.includes("validationAudit"), "denetime yalnız kimliksiz özet yazılıyor");
const ui = readFileSync(path.join(root, "src/components/ReportPrintModal.tsx"), "utf8");
ok(ui.includes("style-validation") && ui.includes("styleValidationNote"), "arayüz doğrulama notunu gösteriyor");
ok(ui.includes("DUYARSIZ"), "duyarsızlık uyarı tonunda işaretleniyor");
const pkg = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8"));
ok(typeof pkg.scripts["test:style-validation"] === "string", "test betiği package.json'da");

console.log(failed === 0 ? "\nstyle-validation: tüm assert geçti" : `\nstyle-validation: ${failed} FAIL`);
if (failed) process.exit(1);
