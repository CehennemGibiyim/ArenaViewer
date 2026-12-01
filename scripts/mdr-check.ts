#!/usr/bin/env tsx
/**
 * MDR risk dosyası denetimi (t-mdr) — `npm run mdr:check`.
 *
 * `docs/RISK_YONETIMI.md` tablolarını tipli kayıtla karşılaştırır:
 *  - ÖKP = O × Ş, RR ≤ ÖKP, kontroller dolu, kimlik tekil,
 *  - belge ↔ `RISK_REGISTER` aynı satırları taşır,
 *  - kalan riski kabul edilemez satırların **yazılı kabul gerekçesi** vardır.
 *
 * Çıkış kodu: 0 = tutarlı, 1 = düzeltilmesi gereken sorun var.
 * Bu araç hiçbir dosyayı değiştirmez; yalnız denetler.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { LEVEL_TR, riskReportLine, verifyRiskDoc } from "../src/lib/mdrRisk";
import { RISK_REGISTER } from "../src/lib/riskRegister";

const path = join(process.cwd(), "docs", "RISK_YONETIMI.md");
let md: string;
try {
  md = readFileSync(path, "utf8");
} catch {
  console.error(`Risk dosyası okunamadı: ${path}`);
  process.exit(1);
}

const v = verifyRiskDoc(md, RISK_REGISTER);

console.log("MDR risk dosyası denetimi — docs/RISK_YONETIMI.md");
console.log(riskReportLine(v));
console.log(
  `Kalan risk dağılımı: ${Object.entries(v.assessment.counts.residual)
    .map(([k, n]) => `${LEVEL_TR[k as keyof typeof LEVEL_TR]} ${n}`)
    .join(" · ")}`,
);
for (const r of v.assessment.rows) {
  const mark = r.needsAcceptance ? "!" : r.worsened ? "↑" : "✓";
  console.log(
    `  ${mark} ${r.id} [${r.section}] O${r.probability}×Ş${r.severity}=${r.score} → RR${r.residual} ` +
      `(${LEVEL_TR[r.residualLevel]})`,
  );
}

let failed = false;
for (const issue of v.issues) {
  console.error(`HATA ${issue.kind}: ${issue.message}`);
  failed = true;
}
for (const d of v.drift) {
  console.error(`HATA kayıt: ${d}`);
  failed = true;
}
for (const id of v.missingAcceptance) {
  console.error(`HATA kabul: ${id} kalan riski kabul edilemez ama belgede "${id}: gerekçe" satırı yok`);
  failed = true;
}
for (const id of v.weakAcceptance) {
  console.error(`HATA kabul: ${id} kabul gerekçesi çok kısa (en az 20 karakter)`);
  failed = true;
}
for (const id of v.assessment.worsenedIds) {
  console.error(`HATA kontrol: ${id} kalan riski başlangıç riskinden büyük`);
  failed = true;
}

console.log("");
console.log(`IEC 62304 sınıf önerisi: ${v.safetyClass.class} — ${v.safetyClass.rationale}`);
console.log(`Sınıfı belirleyen tehlikeler: ${v.safetyClass.drivers.join(", ") || "—"}`);
console.log(v.safetyClass.note);
console.log("");
if (failed) {
  console.error("SONUÇ: risk dosyası tutarsız (yukarıdaki hatalar giderilmeli).");
  process.exit(1);
}
console.log("SONUÇ: risk dosyası tutarlı. (Bu denetim risk kabulü veya CE beyanı DEĞİLDİR.)");
