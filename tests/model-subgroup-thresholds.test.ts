/**
 * h-model-eval — alt grup eşik politikası (saf çekirdek `modelThresholds`).
 *
 * Politika: gruba özel eşik → saklı genel eşik → eşiksiz. Güvenilir olmayan
 * grup (küçük n / tek sınıf) marjı ne olursa olsun `belirsiz` alır.
 *
 * Dürüstlük: bu testler hesabın determinizmini ve kapıların kapanışını
 * kanıtlar; klinik performansı KANITLAMAZ. Fixture sentetiktir.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import assert from "node:assert/strict";
import {
  MIN_N_FOR_THRESHOLD,
  SUBGROUP_NAME_MAX,
  SUBGROUP_THRESHOLDS_MAX_GROUPS,
  assessSubgroups,
  parseSubgroupThresholds,
  type SubgroupAssessmentInput,
  type Thresholds,
} from "../src/lib/modelThresholds";

let passed = 0;
const ok = (name: string, fn: () => void) => { fn(); passed++; };
const eq = (name: string, a: unknown, b: unknown) => {
  const x = JSON.stringify(a), y = JSON.stringify(b);
  if (x !== y) throw new Error(`${name}: ${x} !== ${y}`);
  passed++;
};

const G = (over: Partial<SubgroupAssessmentInput> = {}): SubgroupAssessmentInput => ({
  group: "cihaz-A", n: 100, reliable: true, auc: 0.9, brier: 0.1, ece: 0.05,
  at05: { sensitivity: 0.8, specificity: 0.85 },
  ...over,
});
const GLOBAL: Thresholds = { auc: 0.85, sensitivity: 0.75, specificity: 0.8, ece: 0.1, brier: 0.15 };

// ── politika sırası ────────────────────────────────────────────────────────
ok("gruba özel eşik genelden önce gelir", () => {
  const [a] = assessSubgroups([G()], GLOBAL, { "cihaz-A": { auc: 0.95 } });
  eq("source=group", a.source, "group");
  eq("auc 0.9 < özel eşik 0.95 → altinda", a.verdict, "altinda");
});
ok("genel eşik yedeği uygulanır", () => {
  const [a] = assessSubgroups([G()], GLOBAL);
  eq("source=global", a.source, "global");
  eq("hepsi eşik üstünde → gecerli", a.verdict, "gecerli");
});
ok("eşik yoksa hüküm de yok (uydurma geçer yok)", () => {
  const [a] = assessSubgroups([G()], null);
  eq("source=none", a.source, "none");
  eq("verdict=esik-yok", a.verdict, "esik-yok");
  eq("metrics=null", a.metrics, null);
});
ok("boş genel eşik nesnesi = eşiksiz", () => {
  const [a] = assessSubgroups([G()], {});
  eq("verdict=esik-yok", a.verdict, "esik-yok");
});
ok("boş gruba özel eşik globale düşer", () => {
  const [a] = assessSubgroups([G()], GLOBAL, { "cihaz-A": {} });
  eq("source=global", a.source, "global");
});
ok("başka grubun özel eşiği bu grubu etkilemez", () => {
  const [a] = assessSubgroups([G()], null, { "cihaz-B": { auc: 0.99 } });
  eq("source=none", a.source, "none");
});

// ── güvenilirlik kapısı ────────────────────────────────────────────────────
ok("küçük grup (n<30) hüküm almaz", () => {
  const [a] = assessSubgroups([G({ n: MIN_N_FOR_THRESHOLD - 1, reliable: false, auc: 0.99 })], GLOBAL);
  eq("verdict=belirsiz", a.verdict, "belirsiz");
});
ok("sınırda n=30 güvenilir grup yargılanır", () => {
  const [a] = assessSubgroups([G({ n: MIN_N_FOR_THRESHOLD, auc: 0.7 })], GLOBAL);
  eq("auc 0.7 < 0.85 → altinda", a.verdict, "altinda");
});
ok("tek sınıf grup (n≥30, reliable=false) altında alarmı üretmez", () => {
  const [a] = assessSubgroups(
    [G({ n: 60, reliable: false, auc: 0.2, at05: { sensitivity: null, specificity: 0.5 } })],
    GLOBAL,
  );
  eq("verdict=belirsiz", a.verdict, "belirsiz");
});
ok("güvenilir ve eşik altı metrik → altinda", () => {
  const [a] = assessSubgroups([G({ auc: 0.7 })], GLOBAL);
  eq("verdict=altinda", a.verdict, "altinda");
});
ok("hesaplanamayan metrik geçer hükmünü engellemez", () => {
  const [a] = assessSubgroups([G({ auc: null })], GLOBAL);
  eq("verdict=gecerli", a.verdict, "gecerli");
  eq("auc=hesaplanamadi", a.metrics?.find((m) => m.key === "auc")?.status, "hesaplanamadi");
});
ok("yalnız tanımlı eşiklerin metrikleri yargılanır", () => {
  const [a] = assessSubgroups([G({ auc: 0.1 })], { sensitivity: 0.75 });
  eq("auc eşiği yok → altinda olamaz", a.verdict, "gecerli");
  eq("auc=esik-yok", a.metrics?.find((m) => m.key === "auc")?.status, "esik-yok");
});
ok("grup sırası ve kimliği korunur", () => {
  const rows = assessSubgroups([G({ group: "b-grubu" }), G({ group: "a-grubu" })], GLOBAL);
  eq("sıra girdi sırası", rows.map((r) => r.group), ["b-grubu", "a-grubu"]);
});

// ── parseSubgroupThresholds ────────────────────────────────────────────────
ok("parse: null/undefined → boş politika", () => {
  for (const v of [null, undefined]) {
    const r = parseSubgroupThresholds(v);
    assert.ok(r.ok);
    eq("boş nesne", r.value, {});
  }
});
ok("parse: grup adı kırpılır, eşikler doğrulanır", () => {
  const r = parseSubgroupThresholds({ "  cihaz-A  ": { auc: 0.8, brier: 0.2 } });
  assert.ok(r.ok);
  eq("kırpılmış anahtar", Object.keys(r.value), ["cihaz-A"]);
  eq("değerler", r.value["cihaz-A"], { auc: 0.8, brier: 0.2 });
});
ok("parse: grup sayısı üst sınırı", () => {
  const many: Record<string, Thresholds> = {};
  for (let i = 0; i <= SUBGROUP_THRESHOLDS_MAX_GROUPS; i++) many[`grup-${i}`] = { auc: 0.8 };
  const r = parseSubgroupThresholds(many);
  assert.ok(!r.ok);
  assert.ok(r.error.includes(String(SUBGROUP_THRESHOLDS_MAX_GROUPS)));
  passed++;
});
ok("parse: uzun/boş grup adı reddedilir", () => {
  const long = parseSubgroupThresholds({ ["g".repeat(SUBGROUP_NAME_MAX + 1)]: { auc: 0.8 } });
  assert.ok(!long.ok); passed++;
  const blank = parseSubgroupThresholds({ "   ": { auc: 0.8 } });
  assert.ok(!blank.ok); passed++;
});
ok("parse: geçersiz eşik değeri grup adıyla reddedilir", () => {
  const r = parseSubgroupThresholds({ "cihaz-A": { auc: 42 } });
  assert.ok(!r.ok);
  assert.ok(r.error.includes("cihaz-A"));
  passed++;
});
ok("parse: nesne olmayan gövde reddedilir", () => {
  for (const v of [42, "x", []] as unknown[]) {
    assert.ok(!parseSubgroupThresholds(v).ok);
    passed++;
  }
});

// ── rota sözleşmeleri ──────────────────────────────────────────────────────
const read = (rel: string) => readFileSync(join(process.cwd(), rel), "utf8");
ok("değerlendirme rotası politikayı uygular", () => {
  const src = read("src/app/api/ai/evaluate/route.ts");
  assert.ok(src.includes("assessSubgroups(subgroups.groups"));
  assert.ok(src.includes("parseSubgroupThresholds(b.subgroupThresholds)"));
  assert.ok(src.includes("subgroupAssessment"));
  assert.ok(src.includes("loadThresholds(name, version)"));
  passed += 4;
});
ok("eşikler rotası dökümden alt grup hükmü üretir", () => {
  const src = read("src/app/api/ai/thresholds/route.ts");
  assert.ok(src.includes("subgroupsByVersion"));
  assert.ok(src.includes("assessSubgroups("));
  assert.ok(src.includes("sensitivity05"));
  passed += 3;
});

console.log(`model-subgroup-thresholds: ${passed} assert geçti`);
