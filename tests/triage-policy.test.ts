/**
 * Triyaj eşikleri (kurum politikası) — saf kurallar.
 *
 * Kanıtlanan: varsayılan eşikler korunur, eşikler nesne/metin/JSON'dan
 * doğrulanarak okunur (0–1, kritik > yüksek, en az 0,05 ayrım), bozuk kayıt
 * «kurum politikası» sayılmaz, gruplama **> ** kuralıyla çalışır (tam eşikte
 * sessizce kritik olmaz) ve politika değişince sınırdaki çalışma grup değiştirir.
 */
import assert from "node:assert/strict";
import {
  DEFAULT_TRIAGE_POLICY, TRIAGE_MIN_GAP, isDefaultPolicy, parseTriagePolicy, serializeTriagePolicy,
  triageCountsWithPolicy, triageGroupWithPolicy, triagePolicyKey, triagePolicyNote,
} from "../src/lib/triagePolicy";
import { triageCounts, triageGroup } from "../src/lib/triageQueue";
import type { StudyRow } from "../src/lib/types";

let n = 0;
const ok = (c: boolean, m: string) => { assert.ok(c, m); n++; };

// ── 1) Varsayılan ve anahtar kapsamı ──
ok(DEFAULT_TRIAGE_POLICY.kritik === 0.8 && DEFAULT_TRIAGE_POLICY.yuksek === 0.6, "varsayılan 0,8 / 0,6 (eski davranış)");
ok(triagePolicyKey() === "ai.triagePolicy", "kurumsuz anahtar");
ok(triagePolicyKey("Radyoloji A.Ş.") === "ai.triagePolicy.radyoloji_a", "kurum anahtarı normalize edilir");

// ── 2) Geçerli politikalar ──
const p1 = parseTriagePolicy({ kritik: 0.9, yuksek: 0.7 });
ok(p1.ok && p1.policy.kritik === 0.9 && p1.policy.yuksek === 0.7, "nesneden okunur");
const p2 = parseTriagePolicy("0.85/0.65");
ok(p2.ok && p2.policy.kritik === 0.85, "metin çiftinden okunur");
const p3 = parseTriagePolicy('{"kritik":0.75,"yuksek":0.55}');
ok(p3.ok && p3.policy.yuksek === 0.55, "JSON metninden okunur");
const p4 = parseTriagePolicy({ kritik: "0.9", yuksek: "0.6" });
ok(p4.ok && p4.policy.kritik === 0.9, "sayısal metin kabul edilir");
const p5 = parseTriagePolicy({ kritik: 0.912, yuksek: 0.601 });
ok(p5.ok && p5.policy.kritik === 0.91 && p5.policy.yuksek === 0.6, "iki haneye yuvarlanır");

// ── 3) Geçersiz politikalar (sessiz varsayılan yok) ──
ok(!parseTriagePolicy("").ok, "boş politika reddedilir");
ok(!parseTriagePolicy("{bozuk").ok, "bozuk JSON reddedilir");
ok(!parseTriagePolicy({ kritik: 0.8 }).ok, "tek eşik reddedilir");
ok(!parseTriagePolicy({ kritik: "abc", yuksek: 0.6 }).ok, "sayı olmayan eşik reddedilir");
ok(!parseTriagePolicy({ kritik: 0, yuksek: 0 }).ok, "0 eşik reddedilir");
ok(!parseTriagePolicy({ kritik: 1.2, yuksek: 0.6 }).ok, "1 üstü eşik reddedilir");
ok(!parseTriagePolicy({ kritik: 0.6, yuksek: 0.8 }).ok, "kritik yüksekten büyük olmalı");
ok(!parseTriagePolicy({ kritik: 0.8, yuksek: 0.8 }).ok, "eşitlik reddedilir");
const yakin = parseTriagePolicy({ kritik: 0.62, yuksek: 0.6 });
ok(!yakin.ok && yakin.error.includes(String(TRIAGE_MIN_GAP)), "en az 0,05 ayrım ister");
ok(parseTriagePolicy({ kritik: 0.65, yuksek: 0.6 }).ok, "tam 0,05 ayrım kabul edilir");

// ── 4) Serileştirme ve varsayılan karşılaştırması ──
const ser = serializeTriagePolicy({ kritik: 0.7, yuksek: 0.5 });
const back = parseTriagePolicy(ser);
ok(back.ok && back.policy.kritik === 0.7 && back.policy.yuksek === 0.5, "serileştirme turu kayıpsız");
ok(isDefaultPolicy({ ...DEFAULT_TRIAGE_POLICY }), "varsayılan tespit edilir");
ok(!isDefaultPolicy({ kritik: 0.9, yuksek: 0.6 }), "kurum politikası varsayılan sayılmaz");

// ── 5) Gruplama ──
const s = (score: number, extra: Partial<StudyRow> = {}): StudyRow => ({
  id: 1, patientName: "A", patientId: "P", modality: "CT", seriesDescription: "x", studyDate: "2026-01-01",
  workStatus: "bekliyor", hasFiles: true, triageLevel: "orta", triageScore: score, aiEngine: "image-review-cxr",
  ...extra,
} as StudyRow);
ok(triageGroupWithPolicy(s(0.95)) === "kritik", "kritik eşiği üstü kritik");
ok(triageGroupWithPolicy(s(0.8)) === "yuksek", "tam kritik eşiği kritik sayılmaz");
ok(triageGroupWithPolicy(s(0.7)) === "yuksek", "yüksek eşiği üstü yüksek");
ok(triageGroupWithPolicy(s(0.6)) === "diger", "tam yüksek eşiği yüksek sayılmaz");
ok(triageGroupWithPolicy(s(0.1)) === "diger", "düşük skor diğer");
ok(triageGroupWithPolicy(s(0.95), { kritik: 0.98, yuksek: 0.9 }) === "yuksek", "kurum eşiği yükselince sınır grubu düşer");
ok(triageGroupWithPolicy(s(0.65), { kritik: 0.7, yuksek: 0.5 }) === "yuksek", "kurum eşiği düşürülünce grup yükselir");
// Analiz yok / triyaj üretmeyen motor
ok(triageGroupWithPolicy(s(0.95), DEFAULT_TRIAGE_POLICY) === "kritik", "analiz varsa skor geçerli");
ok(triageGroupWithPolicy({ triageLevel: "", triageScore: 0.95, aiEngine: "image-review-cxr" } as StudyRow) === "analiz-yok", "triyaj düzeyi yoksa analiz-yok");
ok(triageGroupWithPolicy(s(0.95, { aiEngine: "no-model" })) === "analiz-yok", "model yoksa analiz-yok");
ok(triageGroupWithPolicy(s(0.95, { aiEngine: "image-review" })) === "analiz-yok", "kural motoru triyaj üretmez");
ok(triageGroupWithPolicy({ triageLevel: "orta", triageScore: Number.NaN, aiEngine: "image-review-cxr" } as StudyRow) === "analiz-yok", "skor okunamıyorsa analiz-yok");

// ── 6) Sayaçlar ve eski imza uyumu ──
const rows = [s(0.95), s(0.7), s(0.2), { ...s(0.95), triageLevel: "" } as StudyRow];
const c = triageCountsWithPolicy(rows);
ok(c.kritik === 1 && c.yuksek === 1 && c.diger === 1 && c["analiz-yok"] === 1, "sayaçlar gruba göre");
const c2 = triageCountsWithPolicy(rows, { kritik: 0.99, yuksek: 0.9 });
ok(c2.kritik === 0 && c2.diger === 2, "kurum eşiği sayaçları değiştirir");
ok(triageGroup(s(0.95)) === "kritik", "eski imza varsayılan politikayla çalışır");
ok(triageCounts(rows).kritik === 1, "eski sayaç imzası korunur");

// ── 7) Açıklama metni ──
const noteKurum = triagePolicyNote({ kritik: 0.9, yuksek: 0.65 }, "kurum");
ok(noteKurum.includes("0.9") && noteKurum.includes("0.65") && noteKurum.includes("kurum politikası"), "kurum notu eşikleri ve kaynağı yazar");
ok(noteKurum.includes("klinik önceliklendirme değildir"), "not dürüstlük sınırını yazar");
ok(triagePolicyNote(DEFAULT_TRIAGE_POLICY, "varsayilan").includes("varsayılan"), "varsayılan kaynağı yazılır");

console.log(`PASS Triyaj eşikleri: ${n} madde (doğrulama, sınırlar, gruplama, sayaç, not).`);
