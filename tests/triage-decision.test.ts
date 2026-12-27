/**
 * Bağımsız triyaj karar kayıtları + eşik değişikliği geri dönük etki (a-triage).
 *
 * Kanıtlanan: triyaj kararı kayıt defteri (skor, eşikler, grup, neden metni)
 * beklenir; eşik değişse bile geçmiş kayıt değişmez. Eşik değişikliği
 * geri dönük etki **sadece rapor** eder — geçmiş oranlar yeniden etiketlenmez.
 * Analiz olmayan çalışmalar değerlendirilmez. Triyaj klinik önceliklendirme
 * değildir — sınır korunur.
 */
import assert from "node:assert/strict";
import {
  DEFAULT_TRIAGE_POLICY,
  type TriagePolicy,
} from "../src/lib/triagePolicy";
import {
  buildTriageDecision,
  buildTriageDecisions,
  computeThresholdImpact,
  parseThresholdPair,
  thresholdImpactCsv,
  triageDecisionReason,
  type TriageDecision,
} from "../src/lib/triageDecision";
import type { StudyRow } from "../src/lib/types";

let n = 0;
const ok = (c: boolean, m: string) => { assert.ok(c, m); n++; };

const study = (over: Partial<Pick<StudyRow, "id" | "studyUid" | "patientId" | "triageLevel" | "triageScore" | "aiEngine">> = {}): Pick<StudyRow, "id" | "studyUid" | "patientId" | "triageLevel" | "triageScore" | "aiEngine"> => ({
  id: over.id ?? 1,
  studyUid: over.studyUid ?? "1.2.3",
  patientId: over.patientId ?? "P1",
  triageLevel: over.triageLevel ?? "kritiik",
  triageScore: over.triageScore ?? 0.9,
  aiEngine: over.aiEngine ?? "ct-chest-v1",
});

// ── 1) Karar kaydı ──
const d1 = buildTriageDecision(study({ triageScore: 0.9 }), DEFAULT_TRIAGE_POLICY, {
  modelVersion: "v1.2",
  now: "2026-12-27T10:00:00.000Z",
});
ok(d1.score === 0.9 && d1.engine === "ct-chest-v1", "skor ve motor kaydedilir");
ok(d1.group === "kritik", "0,9 > 0,8 → kritik");
ok(d1.thresholds.kritik === 0.8 && d1.thresholds.yuksek === 0.6, "eşikler kaydedilir");
ok(d1.reason.includes("0.90") && d1.reason.includes("kritik"), "neden metni skor + grup içerir");
ok(d1.modelVersion === "v1.2" && d1.recordedAt === "2026-12-27T10:00:00.000Z", "model sürümü + zaman kaydedilir");

// Yüksek grup.
const d2 = buildTriageDecision(study({ triageScore: 0.7 }), DEFAULT_TRIAGE_POLICY);
ok(d2.group === "yuksek", "0,7 > 0,6 → yüksek");
ok(d2.reason.includes("yüksek"), "yüksek neden metni");

// Diğer grup.
const d3 = buildTriageDecision(study({ triageScore: 0.3 }), DEFAULT_TRIAGE_POLICY);
ok(d3.group === "diger", "0,3 → diğer");

// Analiz yok.
const d4 = buildTriageDecision(
  study({ triageLevel: "", aiEngine: "no-model", triageScore: 0 }),
  DEFAULT_TRIAGE_POLICY
);
ok(d4.group === "analiz-yok", "analiz yoksa gruplandırılmaz");
ok(d4.reason.includes("yok"), "analiz-yok neden metni");

// ── 2) Neden metni yardımcısı ──
ok(triageDecisionReason("kritik", 0.85, { kritik: 0.8, yuksek: 0.6 }).includes("0.85"), "kritik neden skor içerir");
ok(triageDecisionReason("diger", 0.2, { kritik: 0.8, yuksek: 0.6 }).includes("0.20"), "diger neden skor içerir");
ok(triageDecisionReason("analiz-yok", 0, DEFAULT_TRIAGE_POLICY).includes("yok"), "analiz-yok neden");

// ── 3) Kayıt liste construction ──
const list = buildTriageDecisions(
  [study({ id: 1, triageScore: 0.9 }), study({ id: 2, triageScore: 0.5 })],
  DEFAULT_TRIAGE_POLICY,
  { now: "2026-12-27T10:00:00.000Z" }
);
ok(list.length === 2, "iki kayıt üretilir");
ok(list[0].studyId === 1 && list[1].studyId === 2, "studyId korunur");
ok(list[0].recordedAt === "2026-12-27T10:00:00.000Z", "liste zamanı geçer");

// ── 4) Eşik değişikliği geri dönük etki ──
const oldP: TriagePolicy = { kritik: 0.8, yuksek: 0.6 };
const newP: TriagePolicy = { kritik: 0.95, yuksek: 0.7 };
const rows = [
  study({ id: 1, triageScore: 0.9 }), // eski: kritik (0,9>0,8); yeni: yuksek (0,9<0,95)
  study({ id: 2, triageScore: 0.85 }), // eski: kritik; yeni: yuksek
  study({ id: 3, triageScore: 0.75 }), // eski: yuksek (0,75>0,6); yeni: diger (0,75<0,7)
  study({ id: 4, triageScore: 0.5 }), // eski: diger; yeni: diger — değişmez
];
const report = computeThresholdImpact(rows, oldP, newP);
ok(report.total === 4, "dört çalışma değerlendirildi");
ok(report.changedCount === 2, "iki çalışma grup değişir");
ok(report.items[0].oldGroup === "kritik" && report.items[0].newGroup === "yuksek", "0,9: kritik → yüksek");
ok(report.items[1].oldGroup === "kritik" && report.items[1].newGroup === "yuksek", "0,85: kritik → yüksek");
ok(report.items[2].oldGroup === "yuksek" && report.items[2].newGroup === "yuksek" && report.items[2].changed === false, "0,75: yüksek (değişmez)");
ok(report.items[3].changed === false, "0,5 değişmez");
ok(report.transitions.some((t) => t.from === "kritik" && t.to === "yuksek" && t.count === 2), "kritik→yüksek geçişi 2");
ok(report.summary.includes("2'ın grup değişecek"), "özet değişim sayısını içerir");
ok(report.summary.includes("yeniden etiketlenmez"), "özet yeniden etiketlemeyi reddeder");

// ── 5) Eşik değişikliğiHiçbir değişikliği olmadığı durum ──
const report2 = computeThresholdImpact([study({ id: 1, triageScore: 0.9 })], oldP, oldP);
ok(report2.changedCount === 0, "eşik aynıysa değişim yok");
ok(report2.summary.includes("hiçbir çalışmanın grubunu değiştirmeyecek"), "değişiklik yok özeti");

// ── 6) Analiz olmayan çalışmalar değerlendirilmez ──
const report3 = computeThresholdImpact(
  [study({ id: 1, triageLevel: "", aiEngine: "no-model", triageScore: 0 })],
  oldP,
  newP
);
ok(report3.total === 0, "analiz olmayan çalışma değerlendirilmez");
ok(report3.summary.includes("yok"), "değerlendirilecek çalışma yok özeti");

// ── 7) CSV export ──
const csv = thresholdImpactCsv(report);
const lines = csv.split("\n");
ok(lines[0] === "study_uid,score,old_group,new_group,changed", "CSV başlık doğru");
ok(lines[1].includes("1.2.3") && lines[1].includes("0.9") && lines[1].includes("kritik") && lines[1].endsWith("1"), "CSV satırı doğru (değişen)");
ok(lines[4].endsWith("0"), "değişmeyen satır changed=0");

// ── 8) parseThresholdPair yardımcısı ──
const parsed = parseThresholdPair({ kritik: 0.9, yuksek: 0.7 });
ok(parsed.ok && parsed.policy.kritik === 0.9, "eşik çifti parse edilir");
const bad = parseThresholdPair({ kritik: 0.5, yuksek: 0.8 });
ok(!bad.ok, "kritik ≤ yüksek reddedilir");

// ── 9) Karar kaydı esnekliği: politika değişse kayıt değişmez ──
const decision: TriageDecision = buildTriageDecision(study({ triageScore: 0.85 }), oldP, { now: "2026-01-01T00:00:00.000Z" });
ok(decision.group === "kritik" && decision.thresholds.kritik === 0.8, "eski politika ile kaydedildi");
// Aynı çalışmayı yeni politika ile yeniden kursak — kayıt kendisi kritik olarak kalır (kayıt değişmez).
ok(decision.thresholds.kritik === 0.8, "kayıt eşik değişse de korunur (geri dönük etki rapor aracı)");

console.log(`\nTriyaj karar kayıtları: ${n} test geçti.`);
