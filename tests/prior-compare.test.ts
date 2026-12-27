/**
 * Önceki tetkikle karşılaştırma (a-prior) testleri.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { PRIOR_COMPARE_NOTE, priorDelta, priorFinding, summarizePriorCompare, pairDeltaText, normalizeStudyDate } from "../src/lib/priorCompare";
import type { NoduleLike } from "../src/lib/lesionTracking";
import type { Finding, SavedReport } from "../src/lib/types";

let failed = 0;
const ok = (cond: boolean, msg: string) => {
  if (cond) console.log(`PASS ${msg}`);
  else { failed++; console.error(`FAIL ${msg}`); }
};

function finding(over: Partial<Finding> = {}): Finding {
  return {
    id: "f1", sliceIndex: 3, sliceStart: 3, sliceEnd: 3, keySliceNumber: 4,
    sliceRangeStr: "K4", anatomicalLocation: "Sağ alt lob", densityOrSignal: "nodül",
    sizeMmStr: "8 mm", bbox: null, label: "Nodül adayı", detail: "", category: "AI Nodül",
    severity: "orta", confidence: 0.7, confidenceKind: "heuristic", source: "ai-model",
    metrics: { maxDiameterMm: 8 },
    ...over,
  };
}

const BASE_REPORT = {
  id: 1, studyId: 1, status: "onaylandi", version: 1, mode: "kapsamli",
  clinicalInfo: "", technique: "", findingsText: "", impression: "", recommendation: "",
  findingsJson: [], findingsApproval: {}, triageLevel: "dusuk", triageScore: 1,
  createdAt: "2026-03-12T10:00:00Z", updatedAt: "2026-03-12T10:00:00Z",
  contentHash: "", signatureMeta: "", institution: "",
  aiModel: "", engine: "", modelCard: "", approvedBy: "", doctorTitle: "", doctorRegNo: "",
  keyImageDataUrl: "", patientName: "TEST", patientId: "TR-1", patientAge: "50", patientSex: "E",
  studyDate: "20260312", approvedAt: null, studyUid: "1.2.3.4", modality: "BT", bodyPart: "TORAKS", seriesDescription: "Toraks BT",
} as const;

function report(over: Partial<SavedReport> = {}): SavedReport {
  return Object.assign({ ...BASE_REPORT }, over);
}

// ── eşleşme ──
ok(priorFinding(finding(), [report({ findingsJson: [finding({ metrics: { maxDiameterMm: 5 } })] })]) !== null, "aynı kategoriden nicelli bulgu eşleşir");
ok(priorFinding(finding(), [report({ findingsJson: [finding({ category: "Farklı", metrics: { maxDiameterMm: 5 } })] })]) === null, "kategori farklıysa eşleşmez");
ok(priorFinding(finding({ category: "Sistem" }), [report()]) === null, "Sistem bulgusu karşılaştırılmaz");
ok(priorFinding(finding({ metrics: undefined }), [report()]) === null, "ölçümsüz bulgu karşılaştırılmaz");
ok(priorFinding(finding(), [report({ findingsJson: [finding({ metrics: { maxDiameterMm: 5 }, source: "manual" as Finding["source"] })] })]) === null, "manuel kaynaklı ölçüm karşılaştırılmaz");

// ── delta metni ──
const d = priorDelta(finding({ metrics: { maxDiameterMm: 8 } }), [report({
  findingsJson: [finding({ metrics: { maxDiameterMm: 5 } })], createdAt: "2026-03-12T10:00:00Z",
})]);
ok(d !== null && d.includes("çap 5 → 8 mm (+3.0)"), `çap farkı doğru (${d})`);
ok(d!.includes(PRIOR_COMPARE_NOTE), "registration sınırı notu taşınıyor");
ok(d!.includes("Önceki (") && d!.length > 20, "tarih etiketi var");

const dv = priorDelta(finding({ metrics: { volumeMl: 12, maxDiameterMm: undefined } }), [report({
  findingsJson: [finding({ metrics: { volumeMl: 8, maxDiameterMm: undefined } })],
})]);
ok(dv !== null && dv.includes("hacim 8 → 12 mL (+50%)"), `hacim yüzdesi doğru (${dv})`);

const neg = priorDelta(finding({ metrics: { maxDiameterMm: 3 } }), [report({
  findingsJson: [finding({ metrics: { maxDiameterMm: 5 } })],
})]);
ok(neg !== null && neg.includes("(−2.0)") || (neg ?? "").includes("(-2.0)"), "azalma işaretli gösterilir");

ok(priorDelta(finding(), []) === null, "önceki rapor yoksa null");
ok(priorDelta(finding({ metrics: { meanHu: 3 } }), [report({ findingsJson: [finding({ metrics: { meanHu: 4 } })] })]) === null, "karşılaştırılan alan yoksa null");
// Sağ panel priors'ı yeniden eskiye sıralar; liste sıralı geldiğinde ilk eşleşme en yenidir.
const two = priorDelta(finding({ metrics: { maxDiameterMm: 9 } }), [
  report({ id: 3, createdAt: "2026-09-01T00:00:00Z", findingsJson: [finding({ metrics: { maxDiameterMm: 8 } })] }),
  report({ id: 2, createdAt: "2026-01-01T00:00:00Z", findingsJson: [finding({ metrics: { maxDiameterMm: 7 } })] }),
]);
ok(two !== null && two.includes("çap 8 → 9 mm (+1.0)"), "sıralı listede en YENİ kayıt seçilir");

// ── UI bağlantısı ──
const root = path.resolve(__dirname, "..");
const rp = readFileSync(path.join(root, "src/components/RightPanel.tsx"), "utf8");
ok(rp.includes('from "@/lib/priorCompare"'), "sağ panel paylaşılan modülü kullanıyor");
ok(!rp.includes("function priorDelta"), "panelde yerel kopya kalmadı");

// ── Interval değişim özeti ──
const track = (over: Partial<NoduleLike> = {}): NoduleLike => ({
  id: over.id ?? "t1",
  label: over.label ?? "Nodul 1",
  location: over.location ?? "sağ üst lob",
  points: over.points ?? [],
});

// Boş kohortu.
const s0 = summarizePriorCompare({ priorDate: "2026-01-10", currentDate: "2026-03-15", tracks: [] });
ok(s0.counts.matched === 0 && s0.pairs.length === 0, "boş kohortta eşleşme yok");
ok(s0.intervalDays === 64, `aralık gün sayısı doğru (${s0.intervalDays})`);
ok(s0.note.includes("ölçüm kayıtları yok"), "boş kohortta not yazılır");

// Eşleşen lezyon çiftleri.
const tracks1: NoduleLike[] = [
  track({ id: "a", label: "Nodul 1", location: "sağ üst lob", points: [{ date: "2026-01-10", diameterMm: 5 }, { date: "2026-03-15", diameterMm: 8 }] }),
  track({ id: "b", label: "Nodul 2", location: "sol alt lob", points: [{ date: "2026-01-10", diameterMm: 3 }, { date: "2026-03-15", diameterMm: 4 }] }),
];
const s1 = summarizePriorCompare({ priorDate: "2026-01-10", currentDate: "2026-03-15", tracks: tracks1 });
ok(s1.counts.matched === 2, "iki lezyon eşleşti");
ok(s1.pairs[0].fromMm === 5 && s1.pairs[0].toMm === 8, "bazal ve izlem ölçümleri doğru");
ok(s1.pairs[0].deltaMm === 3, "Δ mm doğru");
ok(s1.pairs[0].pctChange === 60, "Δ % doğru (60)");
ok(s1.intervalDays === 64, "aralık 64 gün");

// Yeni lezyon.
const tracks2: NoduleLike[] = [
  track({ id: "a", label: "Nodul 1", location: "sağ üst lob", points: [{ date: "2026-01-10", diameterMm: 5 }, { date: "2026-03-15", diameterMm: 5 }] }),
  track({ id: "c", label: "Nodul 3", location: "öteki lob", points: [{ date: "2026-03-15", diameterMm: 6 }] }),
];
const s2 = summarizePriorCompare({ priorDate: "2026-01-10", currentDate: "2026-03-15", tracks: tracks2 });
ok(s2.counts.matched === 1, "tek lezyon eşleşti");
ok(s2.counts.new === 1, "bir yeni lezyon");
ok(s2.note.includes("1 yeni"), "özet yeni lezyonu bildirir");

// Kaybolan lezyon.
const tracks3: NoduleLike[] = [
  track({ id: "a", label: "Nodul 1", location: "sağ üst lob", points: [{ date: "2026-01-10", diameterMm: 5 }] }),
];
const s3 = summarizePriorCompare({ priorDate: "2026-01-10", currentDate: "2026-03-15", tracks: tracks3 });
ok(s3.counts.disappeared === 1, "bazal lezyon izlemde yok");
ok(s3.note.includes("görüntülenmiyor"), "özet kaybolan lezyonu bildirir");

// Aynı tarih — karşılaştırma gereksiz.
const s4 = summarizePriorCompare({ priorDate: "2026-01-10", currentDate: "2026-01-10", tracks: tracks1 });
ok(s4.intervalDays === 0, "Aynı tarihte aralık 0");
ok(s4.note.includes("aynı"), "aynı tarih notu yazılır");

// Geçersiz tarih.
const s5 = summarizePriorCompare({ priorDate: "2026-13-01", currentDate: "2026-03-15", tracks: tracks1 });
ok(s5.baselineDate === null, "geçersiz tarih null döndürür");

// DICOM YYYYMMDD format normalizasyonu.
const s5b = summarizePriorCompare({ priorDate: "20260110", currentDate: "20260315", tracks: tracks1 });
ok(s5b.baselineDate === "2026-01-10", "DICOM YYYYMMDD → YYYY-MM-DD normalizasyonu (bazal)");
ok(s5b.intervalDays === 64, "DICOM formatlı tarihlerle aralık doğru");
ok(s5b.counts.matched === 2, "DICOM formatlı tarihlerle eşleşme hesaplandı");

// normalizeStudyDate yardımcısı.
ok(normalizeStudyDate("20260110") === "2026-01-10", "normalizeStudyDate YYYYMMDD dönüştürür");
ok(normalizeStudyDate("2026-01-10") === "2026-01-10", "normalizeStudyDate zaten doğru formatta dokunmaz");
ok(normalizeStudyDate("") === "", "normalizeStudyDate boş string dokunmaz");

// Lenf nodu tablosu.
const tracks4: NoduleLike[] = [
  track({ id: "n1", label: "Nodul", location: "mediastinal lenf nodu", points: [{ date: "2026-03-15", diameterMm: 16 }] }),
];
const s6 = summarizePriorCompare({ priorDate: "2026-01-10", currentDate: "2026-03-15", tracks: tracks4 });
ok(s6.nodes.length === 1, "lenf nodu tablosuna alındı");
ok(s6.nodes[0].category === "patolojik", "16 mm → patolojik kategori");

// pairDeltaText yardımcısı.
ok(pairDeltaText({ label: "x", anatomy: "y", fromMm: 5, toMm: 8, deltaMm: 3, pctChange: 60 }) === "+3.0 mm (+60%)", "pairDeltaText artan değeri biçimlendirir");
ok(pairDeltaText({ label: "x", anatomy: "y", fromMm: 8, toMm: 5, deltaMm: -3, pctChange: -38 }) === "-3.0 mm (-38%)", "pairDeltaText azalan değeri biçimlendirir");
ok(pairDeltaText({ label: "x", anatomy: "y", fromMm: null, toMm: null, deltaMm: null, pctChange: null }) === "ölçüm yok", "pairDeltaText ölçüm yoksa bildirir");

if (failed) { console.error(`${failed} önceki tetkik testi başarısız`); process.exit(1); }
console.log("Tüm önceki tetkik karşılaştırma testleri geçti.");
