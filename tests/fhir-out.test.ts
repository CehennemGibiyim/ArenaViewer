/**
 * e-fhir-in çıkış yolu: DiagnosticReport kurucusu + gönderici + uç sözleşmesi.
 * Kaynak, gelen DiagnosticReport'u okuyan `diagnosticReportToResult` ile
 * round-trip edilir.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { buildDiagnosticReport, fhirReportId } from "../src/lib/fhirOut";
import { diagnosticReportToResult } from "../src/lib/resultPull";
import { postDiagnosticReport } from "../src/lib/server/fhirSend";

let failed = 0;
const ok = (cond: boolean, msg: string) => {
  if (cond) console.log(`PASS ${msg}`);
  else { failed++; console.error(`FAIL ${msg}`); }
};

const base = {
  patientId: "P-778899",
  accessionNumber: "ACC-2026-77",
  modality: "CT",
  description: "Toraks BT",
  text: "Sağ üst lobda 12 mm nodül. Takip önerilir.",
  studyUid: "1.2.3.study.9",
  effectiveAt: "2026-01-27T10:30:00Z",
};

// ── zorunlu alanlar ──
ok("error" in buildDiagnosticReport({ ...base, patientId: " " }), "hasta numarası yoksa kurulmaz");
ok("error" in buildDiagnosticReport({ ...base, accessionNumber: "" }), "erişim numarası yoksa kurulmaz");
ok("error" in buildDiagnosticReport({ ...base, text: "" }), "sonuç metni yoksa kurulmaz");
ok("error" in buildDiagnosticReport({ ...base, status: "registered" }), "kabul kümesi dışı durum reddedilir");

// ── temel kaynak + round-trip ──
const built = buildDiagnosticReport(base);
ok(!("error" in built), "geçerli girdi kaynak kurar");
if (!("error" in built)) {
  ok(built.resourceType === "DiagnosticReport", "resourceType DiagnosticReport");
  ok(built.id === "atik-ACC-2026-77", "id erişimden türetilir");
  ok(built.status === "final", "varsayılan durum final");
  const round = diagnosticReportToResult(built as never);
  ok(round?.patientId === "P-778899", "round-trip: hasta numarası");
  ok(round?.accessionNumber === "ACC-2026-77", "round-trip: erişim numarası");
  ok(round?.text === base.text, "round-trip: sonuç metni");
  ok(round?.modality === "CT", "round-trip: modalite (DICM kodu)");
  ok(round?.studyUid === "1.2.3.study.9", "round-trip: imagingStudy referansından çalışma UID");
  ok(!("conclusion" in built), "conclusion nesnesi yazılmaz (okuyucu dizgi okur)");
}

// ── id türetimi ──
ok(fhirReportId("ACC/2026:77") === "atik-ACC-2026-77", "FHIR id kümesine uydurulur");
ok(fhirReportId("") === "atik-report", "boş erişimde yedek kimlik");
ok(fhirReportId("x", "  client.Id-1  ") === "client.Id-1", "açık id korunur (kırpılır)");

async function senderTests() {
  // Başarı: 201 + Location
  let seenUrl = "", seenAuth = "", seenType = "";
  const okFetch = (async (url: string, init: { headers: Record<string, string> }) => {
    seenUrl = String(url); seenAuth = init.headers.Authorization ?? ""; seenType = init.headers["Content-Type"] ?? "";
    return { ok: true, status: 201, headers: new Headers({ location: "DiagnosticReport/atik-1" }) } as Response;
  }) as typeof fetch;
  const r = await postDiagnosticReport("https://fhir.example.org/r4/", "tok-1", { resourceType: "DiagnosticReport" }, { fetchFn: okFetch });
  ok(r.status === 201 && r.location === "DiagnosticReport/atik-1", "gönderici 201 + Location okur");
  ok(seenUrl === "https://fhir.example.org/r4/DiagnosticReport", "kök sonundaki eğik çizgi tekilleşir");
  ok(seenAuth === "Bearer tok-1" && seenType === "application/fhir+json", "kimlik + içerik türü başlıkları");

  // HTTP hatası: gövde yankılanmadan durumla hata
  const badFetch = (async () => ({ ok: false, status: 500, headers: new Headers() } as Response)) as typeof fetch;
  let err = "";
  try { await postDiagnosticReport("https://fhir.example.org/r4", "", {}, { fetchFn: badFetch }); }
  catch (e) { err = e instanceof Error ? e.message : String(e); }
  ok(err.includes("HTTP 500"), "5xx açık hataya dönüşür");

  // Ağ hatası: hata yükselir (sessiz başarı yok)
  const netFetch = (async () => { throw new Error("ECONNREFUSED"); }) as typeof fetch;
  err = "";
  try { await postDiagnosticReport("https://fhir.example.org/r4", "", {}, { fetchFn: netFetch }); }
  catch (e) { err = e instanceof Error ? e.message : String(e); }
  ok(err.includes("başarısız"), "ağ hatası yükselir");
}

// ── uç + kayıt sözleşmesi ──
const root = path.resolve(__dirname, "..");
const route = readFileSync(path.join(root, "src/app/api/his/fhir/report/route.ts"), "utf8");
ok(route.includes("x-api-key") && route.includes("HIS_API_KEY"), "uç makine anahtarıyla korunur");
ok(route.includes("enterMachineScope()"), "uç kurum kapsamı kurar");
ok(route.includes("loadFhirConfig") && route.includes("resultPullConfigFromEnv"), "uç çekimle aynı yapılandırma kaynaklarını kullanır");
ok(route.includes("sent: false") && route.includes("gönderilmedi"), "kök yoksa gönderim uydurulmaz");
ok(route.includes("fhir.report_send") && route.includes("fhir.report_built"), "iki yol da denetime yazılır");
ok(!/audit\([^)]*fhir\.report[^)]*patientId/.test(route), "denetime hasta numarası yazılmaz");
const rbac = readFileSync(path.join(root, "src/lib/rbac.ts"), "utf8");
const access = readFileSync(path.join(root, "src/lib/server/access.ts"), "utf8");
ok(rbac.includes('"/api/his/fhir/report"'), "uç RBAC makine listesine kayıtlı");
ok(access.includes('"/api/his/fhir/report"'), "uç makine uçları listesine kayıtlı");

senderTests().then(() => {
  if (failed) { console.error(`${failed} FHIR çıkış testi başarısız`); process.exit(1); }
  console.log("Tüm FHIR çıkış (DiagnosticReport) testleri geçti.");
}).catch((e) => { console.error(e); process.exit(1); });
