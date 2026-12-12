/**
 * MDR risk dosyası motoru testleri (t-mdr).
 *
 * Gerçek `docs/RISK_YONETIMI.md` ayrıştırılır; ÖKP aritmetiği, kalan risk
 * kuralları, kabul gerekçeleri, belge ↔ tipli kayıt uyumu ve IEC 62304 sınıf
 * önerisi sınanır. Ağ/DB gerekmez. Amaç: belge ile kod ayrışırsa testin kırılması
 * (eskimiş/uydurma risk dosyası yok).
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  LEVEL_TR, MAX_PROBABILITY, MAX_SEVERITY, MIN_ACCEPTANCE_CHARS, UNACCEPTABLE_SCORE,
  acceptability, assessRiskRegister, parseAcceptances, parseRiskDoc, proposeSoftwareClass,
  riskDossierSummary, riskReportLine, riskScore, verifyRiskDoc,
} from "../src/lib/mdrRisk";
import { RISK_REGISTER } from "../src/lib/riskRegister";
import { buildDossier, dossierMarkdown } from "../src/lib/complianceDossier";

let failed = 0;
const ok = (cond: boolean, msg: string) => {
  if (cond) console.log(`PASS ${msg}`);
  else { failed++; console.error(`FAIL ${msg}`); }
};
const eq = (a: unknown, b: unknown, msg: string) =>
  ok(JSON.stringify(a) === JSON.stringify(b), `${msg} (beklenen ${JSON.stringify(b)}, gelen ${JSON.stringify(a)})`);

const root = join(__dirname, "..");
const read = (p: string) => readFileSync(join(root, p), "utf8");
const doc = read("docs/RISK_YONETIMI.md");

// ── puan ve kabul düzeyi ───────────────────────────────────────────────────
eq(riskScore(2, 3), 6, "ÖKP = O × Ş");
eq(MAX_PROBABILITY, 3, "olasılık üst sınırı 3");
eq(MAX_SEVERITY, 3, "şiddet üst sınırı 3");
eq(UNACCEPTABLE_SCORE, 6, "kabul edilemez eşiği 6");
eq(acceptability(1), "kabul-edilebilir", "puan 1 kabul edilebilir");
eq(acceptability(2), "kabul-edilebilir", "puan 2 kabul edilebilir");
eq(acceptability(3), "alarp", "puan 3 ALARP");
eq(acceptability(5), "alarp", "puan 5 ALARP");
eq(acceptability(6), "kabul-edilemez", "puan 6 kabul edilemez");
eq(acceptability(9), "kabul-edilemez", "puan 9 kabul edilemez");
eq(acceptability(Number.NaN), "kabul-edilemez", "bilinmeyen puan güvenli tarafa yazılır");
eq(LEVEL_TR["kabul-edilemez"], "kabul edilemez", "Türkçe etiket var");

// ── gerçek belge ───────────────────────────────────────────────────────────
const parsed = parseRiskDoc(doc);
eq(parsed.rows.length, RISK_REGISTER.length, "belgedeki risk sayısı tipli kayıtla aynı");
eq(parsed.issues, [], "gerçek risk belgesinde yapısal sorun yok");
ok(parsed.sections.length >= 5, "belge bölümleri okunur");
const regIds = RISK_REGISTER.map((r) => r.id);
eq(parsed.rows.map((r) => r.id), regIds, "risk kimlikleri ve sırası aynı");
for (const reg of RISK_REGISTER) {
  const row = parsed.rows.find((r) => r.id === reg.id);
  ok(!!row && row.probability === reg.probability && row.severity === reg.severity && row.residual === reg.residual,
    `${reg.id}: belge O/Ş/RR tipli kayıtla uyuşuyor`);
  ok(!!row && row.controls.length > 0, `${reg.id}: azaltıcı kontrol dolu`);
}

const v = verifyRiskDoc(doc, RISK_REGISTER);
ok(v.consistent, "belge ↔ kayıt denetimi tutarlı");
eq(v.issues, [], "denetimde yapısal sorun yok");
eq(v.drift, [], "denetimde belge kayması yok");
eq(v.missingAcceptance, [], "kalan riski kabul edilemez satırların gerekçesi var");
eq(v.assessment.counts.total, 15, "15 risk değerlendirilir");
eq(v.assessment.counts.initialUnacceptable, 7, "başlangıçta 7 risk kabul edilemez");
eq(v.assessment.counts.residual, { "kabul-edilebilir": 5, alarp: 9, "kabul-edilemez": 1 }, "kalan risk dağılımı");
eq(v.assessment.unacceptableIds, ["T1"], "kalan riski kabul edilemez tek satır T1");
eq(v.assessment.worsenedIds, [], "hiçbir satırda kalan risk başlangıçtan büyük değil");
ok(riskReportLine(v).includes("15 risk"), "özet satırı risk sayısını taşır");

// ── sınıf önerisi ──────────────────────────────────────────────────────────
eq(proposeSoftwareClass(RISK_REGISTER).class, "C", "şiddet 3 varken sınıf önerisi C");
ok(proposeSoftwareClass(RISK_REGISTER).drivers.includes("T1"), "sınıfı belirleyen tehlikeler listelenir");
const onlyB = proposeSoftwareClass([{ id: "X1", section: "t", hazard: "h", harm: "yaralanma", probability: 2, severity: 2, residual: 3 }]);
eq(onlyB.class, "B", "en yüksek şiddet 2 → sınıf B");
const onlyA = proposeSoftwareClass([{ id: "X1", section: "t", hazard: "h", harm: "rahatsızlık", probability: 2, severity: 1, residual: 2 }]);
eq(onlyA.class, "A", "şiddet 1 → sınıf A");
eq(proposeSoftwareClass([]).class, "bilinmiyor", "boş kayıtta sınıf uydurulmaz");
ok(proposeSoftwareClass(RISK_REGISTER).note.includes("üretici"), "sınıf önerisinin sınırı yazılır");

// ── belge tutarsızlıkları yakalanır ────────────────────────────────────────
const header = "| # | Tehlike | Olası hasar | O | Ş | ÖKP | Azaltıcı kontroller | RR |\n|---|---|---|---|---|---|---|---|\n";
const badOkp = parseRiskDoc(header + "| A1 | tehlike | hasar | 2 | 3 | 5 | kontrol var | 2 |");
ok(badOkp.issues.some((i) => i.kind === "okp-uyusmuyor"), "yanlış ÖKP yakalanır");
const badRr = parseRiskDoc(header + "| A1 | tehlike | hasar | 2 | 3 | 6 | kontrol var | 9 |");
ok(badRr.issues.some((i) => i.kind === "rr-buyuk"), "kalan risk başlangıçtan büyükse yakalanır");
const noControl = parseRiskDoc(header + "| A1 | tehlike | hasar | 2 | 3 | 6 | — | 2 |");
ok(noControl.issues.some((i) => i.kind === "kontrol-yok"), "boş azaltıcı kontrol yakalanır");
const noHarm = parseRiskDoc(header + "| A1 | tehlike |  | 2 | 3 | 6 | kontrol var | 2 |");
ok(noHarm.issues.some((i) => i.kind === "hasar-yok"), "olası hasar boşsa yakalanır");
const badNumber = parseRiskDoc(header + "| A1 | tehlike | hasar | 4 | 3 | 12 | kontrol var | 2 |");
ok(badNumber.issues.some((i) => i.kind === "sayisal"), "1–3 dışı olasılık yakalanır");
const dup = parseRiskDoc(header + "| A1 | tehlike | hasar | 2 | 3 | 6 | kontrol var | 2 |\n| A1 | tehlike | hasar | 2 | 3 | 6 | kontrol var | 2 |");
ok(dup.issues.some((i) => i.kind === "yinelenen-kimlik"), "yinelenen risk kimliği yakalanır");
const badCols = parseRiskDoc("| A1 | eksik |\n");
ok(badCols.issues.some((i) => i.kind === "sutun-sayisi"), "eksik sütun sessizce yutulmaz");
const badId = parseRiskDoc(header + "| 1 | tehlike | hasar | 2 | 3 | 6 | kontrol var | 2 |");
ok(badId.issues.some((i) => i.kind === "kimlik"), "geçersiz risk kimliği yakalanır");

// ── kabul gerekçeleri ──────────────────────────────────────────────────────
const acc = parseAcceptances("- **T1**: kısa\n- G1: bu gerekçe yeterince uzun bir metindir\n* C1: yıldızlı satır");
eq(acc.get("T1"), "kısa", "kalın kimlikli kabul gerekçesi okunur");
ok(acc.has("G1") && acc.has("C1"), "düz ve yıldızlı maddeler okunur");
const noAcceptanceDoc = doc.replace(/^- \*\*T1\*\*:.*$/m, "");
const noAcc = verifyRiskDoc(noAcceptanceDoc, RISK_REGISTER);
eq(noAcc.missingAcceptance, ["T1"], "kabul gerekçesi silinirse denetim yakalar");
ok(!noAcc.consistent, "gerekçesiz kabul edilemez risk denetimi kırar");
const shortAcceptanceDoc = doc.replace(/^- \*\*T1\*\*:.*$/m, "- **T1**: kısa");
const shortAcc = verifyRiskDoc(shortAcceptanceDoc, RISK_REGISTER);
eq(shortAcc.weakAcceptance, ["T1"], "çok kısa kabul gerekçesi yakalanır");
ok(MIN_ACCEPTANCE_CHARS >= 20, "kabul gerekçesi için asgari uzunluk var");

// ── belge kayması ──────────────────────────────────────────────────────────
const drifted = RISK_REGISTER.map((r) => (r.id === "G1" ? { ...r, residual: 2 } : r));
const drift = verifyRiskDoc(doc, drifted);
ok(drift.drift.some((d) => d.startsWith("G1:")), "tipli kayıt değişince belge kayması yakalanır");
ok(!drift.consistent, "kayan kayıt denetimi kırar");
const missingRow = RISK_REGISTER.filter((r) => r.id !== "I2");
ok(verifyRiskDoc(doc, missingRow).drift.some((d) => d.startsWith("I2:")), "kayıtta eksik satır yakalanır");

// ── uyum dosyası entegrasyonu ──────────────────────────────────────────────
const summary = riskDossierSummary(RISK_REGISTER);
eq(summary.total, 15, "özet risk sayısı");
eq(summary.safetyClass, "C", "özet sınıf önerisi");
eq(summary.residual, v.assessment.counts.residual, "özet kalan risk dağılımı");
ok(summary.note.includes("kurumsal kabul"), "kabul edilemez kalan risk için kurumsal kabul notu");

// İzlenebilirlik denetimi gerçek ortamı ister (uç da öyle okur); dosya sistemi
// erişimi burada sahte değil — bu test için "her yol var" yeterli, çünkü
// kaynak/yol denetimi `tests/traceability.test.ts` içinde ayrıntılı sınanır.
const traceEnv = { scripts: [] as string[], exists: () => true };
const d = buildDossier({ items: [], generatedAt: "2027-01-01T00:00:00.000Z", traceEnv });
eq(d.risk.total, 15, "uyum dosyası risk özetini taşır");
ok(d.classification.iec62304.includes("Sınıf C"), "sınıflandırma metni sınıf önerisini yazar");
ok(d.classification.iec62304.includes("atanmadı"), "sınıflandırmanın resmî olmadığı yazılır");
const md = dossierMarkdown(d);
ok(md.includes("## 4. Risk yönetimi özeti (ISO 14971)"), "dosyada risk bölümü var");
ok(md.includes("Sınıf C"), "dosya sınıf önerisini yazar");
ok(md.includes("T1"), "dosya kabul edilemez kalan riski adıyla listeler");
ok(md.includes("Kurumsal kabul gerekli"), "dosya kurumsal kabul gereğini yazar");
ok(md.split("\n").filter((l) => l.startsWith("## ")).length >= 7, "dosyada yedi ana bölüm var (izlenebilirlik dahil)");
ok(md.includes("## 6. Açık P0 kalemleri") && md.includes("## 7. Kurumun tamamlaması gerekenler"), "bölüm numaraları kaymaz");

// ── kaynak değişmezleri ────────────────────────────────────────────────────
const lib = read("src/lib/mdrRisk.ts");
ok(!/writeFileSync|writeFile\(|appendFile/.test(lib), "risk motoru dosya yazmaz (yalnız okur/hesaplar)");
ok(lib.includes("Öneridir") || lib.includes("öneridir"), "sınıf önerisinin sınırı kodda yazılır");
const script = read("scripts/mdr-check.ts");
ok(script.includes("process.exit(1)"), "denetim başarısızlıkta sıfırdan farklı çıkar");
ok(script.includes("verifyRiskDoc"), "CLI motoru kullanır");
const pkg = JSON.parse(read("package.json")) as { scripts: Record<string, string> };
ok(!!pkg.scripts["mdr:check"], "mdr:check betiği tanımlı");
ok(!!pkg.scripts["test:mdr"] && pkg.scripts.test.includes("test:mdr"), "test:mdr zincire bağlı");
ok(doc.includes("npm run mdr:check"), "risk belgesi denetim komutunu yazar");
ok(doc.includes("kabul edilemez") && doc.includes("Kabul"), "risk belgesi kabul kuralını yazar");
ok(!/CE sertifikası|CE belgesi alındı/i.test(doc), "belge sahte CE beyanı içermez");
const admin = read("src/components/AdminPanel.tsx");
const compTab = admin.indexOf('tab === "compliance"');
const riskCard = admin.indexOf("Risk dosyası (ISO 14971)");
ok(compTab > 0 && riskCard > compTab, "risk kartı Yönetim → Uyum sekmesinde");
ok(admin.includes("riskDossierSummary(RISK_REGISTER)"), "panel özeti sunucuyla aynı modülden üretir");
ok(admin.includes("mdr:check"), "kart denetim komutunu yazar");
ok(admin.includes("Sınıf {RISK.safetyClass}"), "kart IEC 62304 önerisini gösterir");

if (failed > 0) { console.error(`\n${failed} MDR testi başarısız`); process.exit(1); }
console.log("\nTüm MDR risk dosyası testleri geçti");
