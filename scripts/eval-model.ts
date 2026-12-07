#!/usr/bin/env tsx
/**
 * Model değerlendirme CLI'ı (h-model-eval) — CI kapısı.
 *
 *   npx tsx scripts/eval-model.ts --cases tests/fixtures/model-eval-cases.json \
 *     --min-auc 0.8 --min-sensitivity 0.8 --min-specificity 0.8 --max-ece 0.5 [--json]
 *
 * Girdi: `{ "model"?: {name,version}, "cases": [{score, label, group?}] }`.
 * Skorlar **çağıranın ürettiği** skorlardır; bu betik çıkarım çalıştırmaz, DB'ye
 * yazmaz, ağa çıkmaz. Eşikler sağlanmazsa **çıkış kodu 1** (CI'da iş kırmızı).
 *
 * Dürüst sınır: CI'daki fixture **sentetiktir**; gerçek klinik performansı veya
 * dış kohort doğrulamasını kanıtlamaz. Yalnız değerlendirme hattının regresyon
 * kapısıdır. Alt gruplar bilgi amaçlı yazdırılır, eşik kapısına GİRMEZ.
 */
import { readFileSync } from "node:fs";
import {
  checkEvalThresholds, evaluateBatch, evaluateSubgroups, formatMetricSummary,
  parseEvalCases, parseEvalCliArgs,
} from "../src/lib/modelEvaluate";

const USAGE = `Kullanım:
  tsx scripts/eval-model.ts --cases <json> [--min-auc 0-1] [--min-sensitivity 0-1]
                            [--min-specificity 0-1] [--max-ece 0-1] [--json]`;

function main(): number {
  const argv = process.argv.slice(2);
  if (argv.includes("--help") || argv.includes("-h")) { console.log(USAGE); return 0; }
  const parsed = parseEvalCliArgs(argv);
  if (!parsed.ok) { console.error(`HATA: ${parsed.error}\n${USAGE}`); return 2; }

  let payload: unknown;
  try {
    payload = JSON.parse(readFileSync(parsed.args.file, "utf8"));
  } catch (e) {
    console.error(`HATA: ${parsed.args.file} okunamadı/ayrıştırılamadı — ${(e as Error).message}`);
    return 2;
  }
  const rawCases = payload && typeof payload === "object" && !Array.isArray(payload)
    ? (payload as { cases?: unknown }).cases
    : payload;
  const cases = parseEvalCases(rawCases);
  if (!cases.ok) { console.error(`HATA: ${cases.error}`); return 2; }
  const model = payload && typeof payload === "object" && !Array.isArray(payload)
    ? (payload as { model?: { name?: string; version?: string } }).model
    : undefined;

  const report = evaluateBatch(cases.cases);
  const subgroups = evaluateSubgroups(cases.cases);
  const gate = checkEvalThresholds(report, parsed.args.thresholds);
  const summary = formatMetricSummary(report);

  if (parsed.args.json) {
    console.log(JSON.stringify({
      ok: gate.ok, model: model ?? null, summary, thresholds: parsed.args.thresholds,
      failures: gate.failures, report, subgroups,
    }, null, 2));
  } else {
    console.log(`Model: ${model?.name ?? "?"}@${model?.version ?? "?"} · dosya: ${parsed.args.file}`);
    console.log(summary);
    console.log(`\nAlt gruplar (bilgi amaçlı, eşik kapısına girmez; çoklu karşılaştırma düzeltmesi yok):`);
    if (subgroups.groups.length === 0) console.log("  (grup etiketi yok)");
    for (const g of subgroups.groups) {
      const f = (v: number | null) => (v === null ? "yok" : v.toFixed(3));
      console.log(`  ${g.group}: n=${g.n} (P=${g.positives}/N=${g.negatives}) AUC=${f(g.auc)} ` +
        `duy=${f(g.at05.sensitivity)} özg=${f(g.at05.specificity)} ECE=${f(g.ece)}` +
        `${g.reliable ? "" : " [GÜVENİLİR DEĞİL]"}${g.warning ? ` — ${g.warning}` : ""}`);
    }
    if (subgroups.ungrouped > 0) console.log(`  (gruplanmamış: ${subgroups.ungrouped})`);
    if (subgroups.truncatedGroups > 0) console.log(`  (${subgroups.truncatedGroups} grup rapora alınmadı — üst sınır)`);
    console.log(`\nSONUÇ: ${gate.ok ? "PASS" : "FAIL"}`);
    for (const f of gate.failures) console.log(`  ✗ ${f}`);
  }
  return gate.ok ? 0 : 1;
}

process.exit(main());
