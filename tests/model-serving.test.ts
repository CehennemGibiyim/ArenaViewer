/**
 * Hizmet veren model ataması + otomatik geri alma planı (a-modelops).
 * Çalıştırma: npm run test:model-serving
 *
 * Dürüstlük notu: bu test **saf katmanı** sınar (veritabanı/HTTP yok). Gerçek
 * PG + gerçek `/api/analyze` + `/api/ai/registry/rollback` akışı
 * `tests/model-serving.integration.ts` içindedir.
 */
import { taskKeyFor } from "../src/lib/analyze";
import type { RegistryEntry } from "../src/lib/modelRegistry";
import {
  aggregateRuns, armOf, autoRollbackPolicy, canaryPairing, describeEvaluation, isDuplicateRun,
  MAX_RUNS, modelKey, resolveServing, rollbackApplyAllowed, rollbackNote, rollbackPatch, servingAuditDetails,
  servingModelLabel, servingSeed, shouldAutoApply, taskCandidates,
} from "../src/lib/modelServing";
import { evaluateCanary } from "../src/lib/modelRollback";

let ok = 0;
function assert(name: string, cond: boolean) {
  if (!cond) throw new Error(`FAIL: ${name}`);
  ok += 1;
}

const entry = (p: Partial<RegistryEntry> & { name: string; version: string }): RegistryEntry => ({
  modality: "CT",
  task: "cv-heuristic",
  stage: "aktif",
  trafficPercent: 100,
  fingerprint: "sha256:x",
  notes: "",
  ...p,
});

// ── Tohum ────────────────────────────────────────────────────────────────
assert("tohum çalışma UID'sine bağlanır", servingSeed({ studyUid: " 1.2.3 ", task: "x" }) === "study:1.2.3");
assert("anonim tohum görev+motor", servingSeed({ task: "cv-heuristic", engine: "cv-heuristic" }) === "anonim:cv-heuristic|cv-heuristic");
assert("anonim tohum UID'siz sabit", servingSeed({}) === "anonim:|");
assert("tohumda zaman yok (deterministik)", servingSeed({ studyUid: "a" }) === servingSeed({ studyUid: "a" }));

// ── Görev anahtarı ───────────────────────────────────────────────────────
assert("aiTask açıkça verilirse o kullanılır", taskKeyFor({ engine: "cxr-model", aiTask: "akciger" }) === "akciger");
assert("aiTask varsayılanı motor adı", taskKeyFor({ engine: "cv-heuristic" }) === "cv-heuristic");
assert("no-model görev üretmez", taskKeyFor({ engine: "no-model" }) === "");
assert("image-review görev üretmez", taskKeyFor({ engine: "image-review" }) === "");
assert("aiTask 60 karaktere kırpılır", taskKeyFor({ engine: "cv-heuristic", aiTask: "a".repeat(80) }).length === 60);
assert("boşluklu aiTask kırpılır", taskKeyFor({ engine: "cv-heuristic", aiTask: "  nodule  " }) === "nodule");

// ── Atama ────────────────────────────────────────────────────────────────
const two = [
  entry({ name: "atik-ct", version: "1", trafficPercent: 80 }),
  entry({ name: "atik-ct", version: "2", trafficPercent: 20 }),
];
const a1 = resolveServing(two, { studyUid: "S1", task: "cv-heuristic" });
const a2 = resolveServing(two, { studyUid: "S1", task: "cv-heuristic" });
assert("atama deterministik", a1.serving?.version === a2.serving?.version && a1.serving?.name === "atik-ct");
assert("atama kova taşır (0–99)", a1.serving !== null && a1.serving.bucket >= 0 && a1.serving.bucket < 100);
assert("atama gerekçe taşır", (a1.serving?.reason ?? "").length > 0);
assert("atama tohumu yanıtta", a1.seed === "study:S1");

const none = resolveServing([], { studyUid: "S1", task: "cv-heuristic" });
assert("aktif model yoksa null", none.serving === null);
assert("nedensiz boş atama yok", none.note.includes("aktif model yok"));

const wrongTask = resolveServing(two, { studyUid: "S1", task: "baska-gorev" });
assert("görev süzgeci çalışır", wrongTask.serving === null && wrongTask.note.includes("baska-gorev"));

const anon = resolveServing(two, { task: "cv-heuristic" });
assert("anonim atamada UID uyarısı", anon.serving !== null && anon.note.length > 0);
const emekli = resolveServing([entry({ name: "eski", version: "0", stage: "emekli" })], { studyUid: "S" });
assert("emekli model atanmaz", emekli.serving === null);

const zero = resolveServing([
  entry({ name: "a", version: "1", trafficPercent: 0 }),
  entry({ name: "b", version: "1", trafficPercent: 0 }),
], { studyUid: "S" });
assert("iki aktif model ve trafik 0 → atama yok", zero.serving === null);

// trafik dağılımı kaba oranı tutar (1000 tohum)
const counts = { "1": 0, "2": 0 };
for (let i = 0; i < 1000; i++) {
  const r = resolveServing(two, { studyUid: `seed-${i}`, task: "cv-heuristic" });
  if (r.serving) counts[r.serving.version as "1" | "2"] += 1;
}
assert("trafik %80/%20 kabaca dağılır", counts["1"] > 700 && counts["1"] < 900 && counts["2"] > 100 && counts["2"] < 300);
assert("tüm tohumlar atanır", counts["1"] + counts["2"] === 1000);

// eksik toplamda kalan pay ilk modele düşer
const partial = resolveServing([entry({ name: "tek", version: "1", trafficPercent: 30 })], { studyUid: "S" });
assert("eksik trafikte tek model atanır", partial.serving?.name === "tek");

// ── Etiket + denetim ─────────────────────────────────────────────────────
assert("etiket model+sürüm", servingModelLabel(a1.serving).includes("atik-ct"));
assert("etiket kova", /kova \d+/.test(servingModelLabel(a1.serving)));
assert("modelsiz etiket dürüst", servingModelLabel(null).includes("aktif model yok"));
const aud = servingAuditDetails(a1.serving);
assert("denetim model@version", String(aud.model).includes("@"));
assert("denetimde UID yok", !JSON.stringify(aud).includes("S1"));
assert("modelsiz denetim 'yok'", servingAuditDetails(null).model === "yok");

// ── Koşu tekilleştirme ───────────────────────────────────────────────────
const now = Date.UTC(2026, 0, 10, 12);
const runs = [{ studyUid: "S1", task: "cv-heuristic", modelName: "atik-ct", modelVersion: "2", createdAt: new Date(now - 60_000).toISOString() }];
assert("24 saat içinde aynı koşu yinelenir", isDuplicateRun(runs, { studyUid: "S1", task: "cv-heuristic", modelVersion: "2" }, now));
assert("başka çalışma yinelenmez", !isDuplicateRun(runs, { studyUid: "S2", task: "cv-heuristic", modelVersion: "2" }, now));
assert("başka sürüm yinelenmez", !isDuplicateRun(runs, { studyUid: "S1", task: "cv-heuristic", modelVersion: "1" }, now));
assert("24 saat sonra yeni satır", !isDuplicateRun(runs, { studyUid: "S1", task: "cv-heuristic", modelVersion: "2" }, now + 25 * 3600_000));
assert("boş geçmiş yinelenmez", !isDuplicateRun([], { studyUid: "S1", task: "t", modelVersion: "1" }, now));
assert("sorgu üst sınırı sabit", MAX_RUNS === 5000);
assert("model anahtarı küçük harfe indirger", modelKey("MODEL-A", "2") === modelKey("model-a", "2"));
assert("model anahtarı sürümü korur", modelKey("m", "1") !== modelKey("m", "2"));

// ── Toplama ──────────────────────────────────────────────────────────────
const rows = [
  { studyUid: "A", task: "t", modelName: "m", modelVersion: "1", createdAt: new Date(0) },
  { studyUid: "B", task: "t", modelName: "m", modelVersion: "1", createdAt: new Date(0) },
  { studyUid: "C", task: "t", modelName: "m", modelVersion: "1", createdAt: new Date(0) },
  { studyUid: "D", task: "t", modelName: "m", modelVersion: "2", createdAt: new Date(0) },
];
const stats = aggregateRuns(rows, (uid) => (uid === "A" || uid === "B" ? "onaylandi" : uid === "C" ? "taslak" : null));
assert("toplama n sayar", stats[modelKey("m", "1")].n === 3);
assert("toplama onaylı sayar", stats[modelKey("m", "1")].approved === 2);
assert("taslak onaysızdır", stats[modelKey("m", "1")].approved < stats[modelKey("m", "1")].n);
assert("bilinmeyen çalışma onaysız", stats[modelKey("m", "2")].approved === 0);
assert("koşusuz sürüm 0/0", armOf(stats, entry({ name: "yok", version: "9" })).n === 0);
assert("çalışma durumu `onayli` onay sayılmaz", aggregateRuns(rows, () => "onayli")[modelKey("m", "1")].approved === 0);
assert("koşulu sürüm sayıları okunur", armOf(stats, entry({ name: "m", version: "1" })).approved === 2);

// ── Eşleştirme ───────────────────────────────────────────────────────────
assert("tek aktifte eşleştirme yok", canaryPairing([entry({ name: "a", version: "1" })], "cv-heuristic") === null);
const pair = canaryPairing(two, "cv-heuristic");
assert("bazal en yüksek trafikli", pair?.baseline.version === "1");
assert("kanarya ikinci aktif", pair?.canary.version === "2");
assert("görev dışı eşleşmez", canaryPairing(two, "baska") === null);
const tie = canaryPairing([
  entry({ name: "b", version: "1", trafficPercent: 50 }),
  entry({ name: "a", version: "1", trafficPercent: 50 }),
], "cv-heuristic");
assert("eşitlikte ad sırası belirleyici", tie?.baseline.name === "a" && tie?.canary.name === "b");
assert("trafiği 0 kanarya sayılmaz", canaryPairing([
  entry({ name: "a", version: "1", trafficPercent: 100 }),
  entry({ name: "b", version: "1", trafficPercent: 0 }),
], "cv-heuristic") === null);
assert("aday aşaması eşleşmez", canaryPairing([
  entry({ name: "a", version: "1" }),
  entry({ name: "b", version: "1", stage: "aday" }),
], "cv-heuristic") === null);
assert("görev adayları listesi", taskCandidates([...two, entry({ name: "c", version: "1", task: "baska" })]).join(",") === "cv-heuristic");

// ── Politika ─────────────────────────────────────────────────────────────
const policy = autoRollbackPolicy();
assert("politika min n 50", policy.minCanaryN === 50);
assert("politika terfi üretmez", policy.minPromoteN > 1_000_000);
assert("politika marj 0,05", policy.margin === 0.05);
assert("politika ECE artışı 0,05", policy.maxEceIncrease === 0.05);
assert("politika geçersiz kılınabilir", autoRollbackPolicy({ minCanaryN: 80 }).minCanaryN === 80);
assert("yalnız geri-al uygulanır", shouldAutoApply("geri-al") && !shouldAutoApply("terfi") && !shouldAutoApply("bekle"));

// ── Gerçek karar + yama ──────────────────────────────────────────────────
const bad = evaluateCanary({ n: 300, approved: 240 }, { n: 300, approved: 180 }, policy);
assert("kötü kanarya geri-al", bad.decision === "geri-al");
const patch = rollbackPatch(pair!.canary, bad.decision, bad.reasons, "2026-01-10T09:00:00Z");
assert("yama aşamayı adaya indirir", patch?.stage === "aday");
assert("yama trafiği sıfırlar", patch?.trafficPercent === 0);
assert("yama nota gerekçe ekler", (patch?.notes ?? "").includes("Otomatik geri alma 2026-01-10"));
assert("terfi için yama yok", rollbackPatch(pair!.canary, "terfi", ["x"], "2026-01-10T09:00:00Z") === null);
assert("bekle için yama yok", rollbackPatch(pair!.canary, "bekle", ["x"], "2026-01-10T09:00:00Z") === null);
const withNotes = rollbackPatch(entry({ name: "m", version: "2", notes: "elle not" }), "geri-al", ["neden"], "2026-01-10T09:00:00Z");
assert("mevcut not korunur", (withNotes?.notes ?? "").startsWith("elle not"));
const long = rollbackNote("n".repeat(480), "2026-01-10T09:00:00Z", ["uzun gerekçe"]);
assert("not 500 karakter sınırında", long.length === 500);
assert("not güncel gerekçeyi korur (kırpma baştan)", long.includes("Otomatik geri alma 2026-01-10"));

const early = evaluateCanary({ n: 100, approved: 90 }, { n: 10, approved: 1 }, policy);
assert("n<50 karar verilmez", early.decision !== "geri-al" && early.reasons.some((r) => r.includes("yetersiz") || r.includes("50") || r.includes("kanarya")));
assert("erken örnekte yama yok", rollbackPatch(pair!.canary, early.decision, early.reasons, "2026-01-10T09:00:00Z") === null);

const better = evaluateCanary({ n: 300, approved: 180 }, { n: 300, approved: 240 }, policy);
assert("iyi kanarya terfi etmez (otomatik terfi yok)", better.decision === "bekle");

const summary = describeEvaluation({ task: "cv-heuristic", baseline: pair!.baseline, canary: pair!.canary, base: { n: 300, approved: 240 }, canaryArm: { n: 300, approved: 180 }, decision: "geri-al" });
assert("özet kararı taşır", summary.includes("geri-al") && summary.includes("kanarya"));
assert("özet n sayılarını taşır", /n=300/.test(summary));

// ── Geri alma kapsam kuralı: yalnız kendi satırı değiştirilir ──
assert("kurum oturumu kendi kopyasını geri alabilir", rollbackApplyAllowed({ org: "ORG-A" }, "ORG-A"));
assert("kurum oturumu platform kaydını geri alamaz", !rollbackApplyAllowed({ org: "" }, "ORG-A"));
assert("tanımsız org platform sayılır", !rollbackApplyAllowed({}, "ORG-A"));
assert("platform kapsamı platform satırını geri alır", rollbackApplyAllowed({ org: "" }, ""));
assert("platform kapsamı kurum kopyasını geri alamaz", !rollbackApplyAllowed({ org: "ORG-A" }, ""));

console.log(`model-serving: ${ok} assert OK`);
