/**
 * h-model-eval — alt grup analizi, eşik kapısı ve CLI argümanları (saf).
 *
 * Dürüstlük: bu testler hesabın determinizmini kanıtlar; klinik performansı
 * KANITLAMAZ. CI fixture'ı sentetiktir, dış kohort doğrulaması değildir.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import assert from "node:assert/strict";
import {
  EVAL_GROUP_MAX, EVAL_MAX_GROUPS, EVAL_MIN_CASES,
  checkEvalThresholds, evaluateBatch, evaluateSubgroups, parseEvalCases, parseEvalCliArgs,
  type EvalCase,
} from "../src/lib/modelEvaluate";

let passed = 0;
const ok = (name: string, fn: () => void) => { fn(); passed++; };
const eq = (name: string, a: unknown, b: unknown) => {
  const x = JSON.stringify(a), y = JSON.stringify(b);
  if (x !== y) throw new Error(`${name}: ${x} !== ${y}`);
  passed++;
};

const C = (score: number, label: 0 | 1, group?: string): EvalCase => ({ score, label, ...(group ? { group } : {}) });

// ── group alanı doğrulama ──────────────────────────────────────────────────
const parsedGroup = parseEvalCases([{ score: 0.5, label: 1, group: "  modalite:CT  " }]);
assert.ok(parsedGroup.ok);
eq("grup kırpılır", parsedGroup.cases[0].group, "modalite:CT");
const parsedNoGroup = parseEvalCases([{ score: 0.5, label: 1, group: "   " }]);
assert.ok(parsedNoGroup.ok);
eq("boş grup yok sayılır", parsedNoGroup.cases[0].group, undefined);
const parsedLong = parseEvalCases([{ score: 0.5, label: 1, group: "g".repeat(60) }]);
assert.ok(parsedLong.ok);
eq("grup üst sınırı", parsedLong.cases[0].group?.length, EVAL_GROUP_MAX);
eq("grup metin değilse reddedilir", parseEvalCases([{ score: 0.5, label: 1, group: 7 }]).ok, false);
const ctrl = parseEvalCases([{ score: 0.5, label: 1, group: "a\u0000b" }]);
assert.ok(ctrl.ok);
eq("kontrol karakteri temizlenir", ctrl.cases[0].group, "a b");

// ── alt grup analizi ──────────────────────────────────────────────────────
const cases: EvalCase[] = [
  ...Array.from({ length: 10 }, (_, i) => C(0.8 + i * 0.01, 1, "CT")),
  ...Array.from({ length: 10 }, (_, i) => C(0.1 + i * 0.01, 0, "CT")),
  ...Array.from({ length: 5 }, (_, i) => C(0.7 + i * 0.02, 1, "MR")),
  ...Array.from({ length: 5 }, (_, i) => C(0.2 + i * 0.02, 0, "MR")),
  C(0.9, 1), C(0.1, 0),
];
const sub = evaluateSubgroups(cases);
eq("iki grup", sub.groups.map((g) => g.group), ["CT", "MR"]);
eq("CT n", sub.groups[0].n, 20);
eq("CT güvenilir", sub.groups[0].reliable, true);
eq("MR güvenilir değil", sub.groups[1].reliable, false);
assert.ok(sub.groups[1].warning?.includes("küçük"));
eq("gruplanmamış", sub.ungrouped, 2);
eq("minN", sub.minN, EVAL_MIN_CASES);
eq("kırpma yok", sub.truncatedGroups, 0);

// Alt grup metriği ana hesaptan bağımsız değil: aynı örneklerde eşit.
const ct = evaluateBatch(cases.filter((c) => c.group === "CT"));
eq("CT AUC aynı", sub.groups[0].auc, ct.auc);
eq("CT @0.5 duyarlılık aynı", sub.groups[0].at05.sensitivity, ct.at[1].sensitivity);

// Tek sınıflı grup: AUC null, güvenilir değil, uyarı "Tek sınıf".
const single = evaluateSubgroups([C(0.9, 1, "tek"), C(0.8, 1, "tek")]);
eq("tek sınıf AUC", single.groups[0].auc, null);
eq("tek sınıf güvenilmez", single.groups[0].reliable, false);
assert.ok(single.groups[0].warning?.includes("Tek sınıf"));

// Sıralama: güvenilir önce, sonra n büyük.
eq("sıralama", evaluateSubgroups([
  C(0.9, 1, "kucuk"), C(0.1, 0, "kucuk"),
  ...Array.from({ length: 20 }, (_, i) => C(i % 2 ? 0.9 : 0.1, (i % 2) as 0 | 1, "buyuk")),
]).groups.map((g) => g.group), ["buyuk", "kucuk"]);

// Grup üst sınırı: 25 grup → 20 rapor, 5 kırpılır.
const manyGroups: EvalCase[] = [];
for (let i = 0; i < EVAL_MAX_GROUPS + 5; i++) { manyGroups.push(C(0.9, 1, `g${String(i).padStart(2, "0")}`)); manyGroups.push(C(0.1, 0, `g${String(i).padStart(2, "0")}`)); }
const capped = evaluateSubgroups(manyGroups);
eq("grup üst sınırı uygulanır", capped.groups.length, EVAL_MAX_GROUPS);
eq("kırpılan grup sayısı", capped.truncatedGroups, 5);
eq("grup yoksa boş", evaluateSubgroups([C(0.5, 1)]).groups.length, 0);

// ── eşik kapısı ───────────────────────────────────────────────────────────
const perfect = evaluateBatch([
  ...Array.from({ length: 10 }, (_, i) => C(0.8 + i * 0.01, 1)),
  ...Array.from({ length: 10 }, (_, i) => C(0.1 + i * 0.01, 0)),
]);
eq("eşik yoksa geçer", checkEvalThresholds(perfect, {}).ok, true);
eq("AUC eşiği geçer", checkEvalThresholds(perfect, { minAuc: 0.9 }).ok, true);
const failAuc = checkEvalThresholds(perfect, { minAuc: 1.01 });
eq("AUC eşiği kalır", failAuc.ok, false);
assert.ok(failAuc.failures[0].startsWith("AUC"));
eq("duyarlılık eşiği kalır", checkEvalThresholds(perfect, { minSensitivity: 1.01 }).ok, false);
eq("özgüllük eşiği kalır", checkEvalThresholds(perfect, { minSpecificity: 1.01 }).ok, false);
eq("ECE eşiği kalır", checkEvalThresholds(perfect, { maxEce: 0 }).ok, false);
const bad = evaluateBatch([
  ...Array.from({ length: 10 }, (_, i) => C(0.1 + i * 0.01, 1)),
  ...Array.from({ length: 10 }, (_, i) => C(0.8 + i * 0.01, 0)),
]);
eq("ters model AUC düşük", checkEvalThresholds(bad, { minAuc: 0.8 }).ok, false);
eq("birden çok ihlal", checkEvalThresholds(bad, { minAuc: 0.8, minSensitivity: 0.8, minSpecificity: 0.8 }).failures.length, 3);
const oneClass = evaluateBatch([C(0.9, 1), C(0.8, 1)]);
eq("AUC tanımsızsa eşik başarısız", checkEvalThresholds(oneClass, { minAuc: 0.5 }).ok, false);
assert.ok(checkEvalThresholds(oneClass, { minAuc: 0.5 }).failures[0].includes("tanımsız"));

// ── CLI argümanları ───────────────────────────────────────────────────────
const args = parseEvalCliArgs(["--cases", "x.json", "--min-auc", "0.8", "--min-sensitivity", "0.7", "--max-ece", "0.2", "--json"]);
assert.ok(args.ok);
eq("dosya", args.args.file, "x.json");
eq("eşikler", args.args.thresholds, { minAuc: 0.8, minSensitivity: 0.7, maxEce: 0.2 });
eq("json", args.args.json, true);
eq("dosya zorunlu", parseEvalCliArgs(["--min-auc", "0.8"]).ok, false);
eq("bilinmeyen argüman", parseEvalCliArgs(["--cases", "x.json", "--uydurma"]).ok, false);
eq("aralık dışı eşik", parseEvalCliArgs(["--cases", "x.json", "--min-auc", "1.5"]).ok, false);
eq("sayı olmayan eşik", parseEvalCliArgs(["--cases", "x.json", "--min-auc", "abc"]).ok, false);
eq("değer eksik", parseEvalCliArgs(["--cases", "x.json", "--min-auc"]).ok, false);
eq("dosya değeri bayrak olamaz", parseEvalCliArgs(["--cases", "--json"]).ok, false);

// ── CI fixture'ı ──────────────────────────────────────────────────────────
const fixture = JSON.parse(readFileSync(join(__dirname, "fixtures", "model-eval-cases.json"), "utf8")) as { cases: unknown };
const fx = parseEvalCases(fixture.cases);
assert.ok(fx.ok);
const fxReport = evaluateBatch(fx.cases);
const fxSub = evaluateSubgroups(fx.cases);
eq("fixture AUC", fxReport.auc, 1);
eq("fixture alt grup", fxSub.groups.length, 3);
eq("fixture gruplanmamış", fxSub.ungrouped, 2);
eq("fixture kapı geçer", checkEvalThresholds(fxReport, { minAuc: 0.8, minSensitivity: 0.8, minSpecificity: 0.8, maxEce: 0.5 }).ok, true);
eq("fixture kapı yüksek eşikte kalır", checkEvalThresholds(fxReport, { maxEce: 0.1 }).ok, false);

console.log(`model-eval subgroups: ${passed} assert OK`);
