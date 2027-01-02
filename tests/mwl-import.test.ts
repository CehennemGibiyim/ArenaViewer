/**
 * MWL otomatik sipariş çekme (e-hl7-mwl): saf plan çekirdeği + enjeksiyonlu tur.
 *
 * Doğrudan rota/DB koşulmaz; plan kararları ve tur sayaçları sahte bağımlılıklarla
 * doğrulanır. Rota sözleşmesi kaynak metinden kilitlenir (cronAuth + kurum kapısı
 * + denetim). Gerçek RIS/PACS bağlantısı kurumdadır.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { planMwlImport, MWL_IMPORT_MAX_PER_SWEEP, type MwlSkipReason } from "../src/lib/mwlImport";
import { runMwlImportSweep, type MwlSweepDeps } from "../src/lib/server/mwlSweep";
import type { MwlItem } from "../src/lib/mwl";

let failed = 0;
const ok = (cond: boolean, msg: string) => {
  if (cond) console.log(`PASS ${msg}`);
  else { failed++; console.error(`FAIL ${msg}`); }
};
const eq = (a: unknown, b: unknown, msg: string) =>
  ok(JSON.stringify(a) === JSON.stringify(b), `${msg} (beklenen ${JSON.stringify(b)}, gelen ${JSON.stringify(a)})`);

const mk = (over: Partial<MwlItem> = {}): MwlItem => ({
  accession: "ACC-1", patientId: "HASTA-1", patientName: "TEST HASTA", patientBirthDate: "",
  patientSex: "", modality: "CT", bodyPart: "CHEST", description: "Toraks",
  scheduledStart: "", stationAeTitle: "", scheduledAeTitle: "", status: "SCHEDULED",
  stepId: "STEP-1", studyInstanceUid: "", priority: "", indication: "",
  ...over,
});

const reasons = (plan: ReturnType<typeof planMwlImport>) => plan.skipped.map((s) => s.reason);

async function main() {

// ── Saf plan ────────────────────────────────────────────────────────────────
{
  const items = [
    mk({ accession: "A1" }),
    mk({ accession: "A2", status: "CANCELLED" }),
    mk({ accession: "A3", patientId: "" }),
    mk({ accession: "A1", patientId: "HASTA-2", stepId: "STEP-2" }), // grup içi çift
    mk({ accession: "A4", status: "COMPLETED" }),
  ];
  const plan = planMwlImport(items, new Set(["A-EXIST"]));
  eq(plan.toImport.map((o) => o.accessionNumber), ["A1", "A4"], "plan: geçerli ve tamamlanmış öğeler işlenir");
  eq(reasons(plan), ["iptal", "gecersiz-kayit", "grup-ici-cift"], "plan: atlama gerekçeleri görünür");

  const existing = planMwlImport([mk({ accession: "A-EXIST" })], new Set(["A-EXIST"]));
  eq(existing.toImport.length, 0, "plan: kayıtlı erişim tekrar işlenmez (idempotent)");
  eq(reasons(existing), ["zaten-var"], "plan: zaten-var gerekçesi");

  const capped = planMwlImport(
    [mk({ accession: "C1" }), mk({ accession: "C2", stepId: "S2" }), mk({ accession: "C3", stepId: "S3" })],
    new Set(),
    { limit: 2 },
  );
  eq(capped.toImport.length, 2, "plan: tur sınırı uygulanır");
  eq(reasons(capped), ["sinir-asimi"], "plan: sınır aşımı sessiz kırpma olmadan bildirilir");

  const zeroLimit = planMwlImport([mk()], new Set(), { limit: 0 });
  eq(zeroLimit.toImport.length, 0, "plan: sıfır sınır hiçbir şeyi işlemez");
  ok(MWL_IMPORT_MAX_PER_SWEEP > 0, "plan: varsayılan üst sınır tanımlı");
}

// ── Tur (sahte bağımlılıklar) ───────────────────────────────────────────────
{
  const items = [
    mk({ accession: "T1" }),
    mk({ accession: "T2", stepId: "STEP-2" }),
    mk({ accession: "T3", stepId: "STEP-3", status: "CANCELLED" }),
  ];
  let importCalls = 0;
  const deps: MwlSweepDeps = {
    fetchItems: async () => items,
    existingAccessions: async () => new Set<string>(),
    importOne: async (order) => {
      importCalls++;
      if (order.accessionNumber === "T2") throw new Error("sahte yazım hatası");
      return { created: order.accessionNumber === "T1" };
    },
  };

  const dry = await runMwlImportSweep(deps, { org: "KURUM-A", dryRun: true });
  eq(importCalls, 0, "tur: dryRun hiçbir kayıt yazmaz");
  eq([dry.fetched, dry.planned, dry.imported, dry.dryRun], [3, 2, 0, true], "tur: dryRun sayaçları");

  const real = await runMwlImportSweep(deps, { org: "KURUM-A" });
  eq([real.imported, real.created, real.updated], [1, 1, 0], "tur: yazım hatası turu düşürmez, diğerleri işlenir");
  eq(real.skipped["yazma-hatasi"], 1, "tur: yazım hatası sayaçta görünür");
  eq(real.skipped["iptal"], 1, "tur: iptal öğe planda elenir");
  ok(!JSON.stringify(real).includes("T1") && !JSON.stringify(real).includes("HASTA"), "tur: sonuç hasta/erişim değeri taşımaz");
}

// ── Rota sözleşmesi ─────────────────────────────────────────────────────────
{
  const root = join(__dirname, "..");
  const route = readFileSync(join(root, "src/app/api/his/mwl/sweep/route.ts"), "utf8");
  ok(route.includes("cronAuth"), "rota: zamanlanmış kapı (cronAuth) kullanılır");
  ok(route.includes("scopeForUser"), "rota: kurum kapsamı denetlenir");
  ok(route.includes("his.mwl_sweep"), "rota: tur denetime yazılır");
  ok(route.includes("runMwlImportSweep"), "rota: çekirdek turu çağırır");
  ok(route.includes("skipped: result.skipped"), "rota: yanıt/denetim yalnız sayaç taşır (erişim/hasta değeri yok)");
}

if (failed > 0) { console.error(`\n${failed} mwl-import testi başarısız`); process.exit(1); }
console.log("\nTüm mwl-import testleri geçti");
}

void main();
