/**
 * IEC 62304 izlenebilirlik matrisi testi (t-mdr).
 *
 *   npx tsx tests/traceability.test.ts
 *
 * Test iki şeyi ayırır:
 *  1. **Denetim mantığı** — sahte ortamla her kural ayrı ayrı kırılır
 *     (atifsız satır, olmayan betik, olmayan dosya, olmayan risk, boş kontrol,
 *     durum tutarsızlığı, kimlik biçimi).
 *  2. **Gerçek kayıt** — `REQUIREMENTS` bu depoda gerçekten tutuyor mu:
 *     her betik `package.json`'da, her kaynak yol diskte, her risk kimliği
 *     ISO 14971 kaydında. Kayıt budanırsa ya da bir dosya taşınırsa test kırılır.
 */
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import {
  REQUIREMENTS,
  TRACE_SCHEMA,
  traceabilityAudit,
  traceabilityLine,
  type AuditEnv,
  type SoftwareRequirement,
} from "../src/lib/softwareRequirements";
import { RISK_REGISTER } from "../src/lib/riskRegister";

let passed = 0;
const ok = (name: string, cond: boolean) => {
  if (!cond) throw new Error(`FAIL: ${name}`);
  passed++;
};

const root = path.resolve(__dirname, "..");
const pkg = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8")) as {
  scripts: Record<string, string>;
};
const scripts = Object.keys(pkg.scripts);

const baseReq = (over: Partial<SoftwareRequirement> = {}): SoftwareRequirement => ({
  id: "SR-AI-01",
  clause: "IEC 62304 §5.1",
  requirement: "örnek",
  risks: ["G1"],
  control: "kontrol",
  source: "src/lib/intendedUse.ts",
  commands: ["test:rbac"],
  status: "test_ref",
  note: "—",
  ...over,
});

const env = (over: Partial<AuditEnv> = {}): AuditEnv => ({
  scripts,
  exists: (p) => existsSync(path.join(root, p)),
  ...over,
});

// ── 1. Denetim mantığı: her kural ayrı kırılır ──────────────────────────────
{
  const a = traceabilityAudit(env(), [baseReq()]);
  ok("temiz satır sorun üretmez", a.ok && a.problems.length === 0);
  ok("şema sabit", a.schema === TRACE_SCHEMA && TRACE_SCHEMA.endsWith("/2"));
  ok("geçen atıf denetimi testleri çalıştırılmış göstermez", a.testExecution === "not_run");
  ok("eski yanıltıcı verified sayacı yayımlanmaz", !("verified" in a.coverage));

  const atifsiz = traceabilityAudit(env(), [baseReq({ commands: [], status: "partial" })]);
  ok("komutsuz + kısmi → atıfsız", atifsiz.problems.some((p) => p.issue === "atifsiz"));

  const kurumsal = traceabilityAudit(env(), [baseReq({ commands: [], status: "institutional", source: "docs/RISK_YONETIMI.md" })]);
  ok("komutsuz ama kurumsal kabul", kurumsal.ok);

  const eksikBetik = traceabilityAudit(env(), [baseReq({ commands: ["test:yok-boyle-bir-sey"] })]);
  ok("olmayan betik yakalanır", eksikBetik.problems.some((p) => p.issue === "komut-yok"));
  ok("test atfı sayısı sonuç değildir; eksik betik başarısız denetimde de kategoride kalır", !eksikBetik.ok && eksikBetik.coverage.testReferenced === 1);

  const eksikDosya = traceabilityAudit(env(), [baseReq({ source: "src/lib/olmayan-dosya.ts" })]);
  ok("olmayan kaynak dosya yakalanır", eksikDosya.problems.some((p) => p.issue === "dosya-yok"));

  const eksikRisk = traceabilityAudit(env(), [baseReq({ risks: ["Z9"] })]);
  ok("risk kaydında olmayan kimlik yakalanır", eksikRisk.problems.some((p) => p.issue === "risk-yok"));

  const bosKontrol = traceabilityAudit(env(), [baseReq({ control: "  " })]);
  ok("boş kontrol yakalanır", bosKontrol.problems.some((p) => p.issue === "kontrol-bos"));

  const tutarsiz = traceabilityAudit(env(), [baseReq({ commands: [], status: "test_ref" })]);
  ok("komutsuz 'test_ref' tutarsız sayılır", tutarsiz.problems.some((p) => p.issue === "durum-tutarsiz"));

  const kotuKimlik = traceabilityAudit(env(), [baseReq({ id: "SR-1" })]);
  ok("kimlik biçimi denetlenir", kotuKimlik.problems.some((p) => p.issue === "kimlik-tekil-degil"));

  const yinelenen = traceabilityAudit(env(), [baseReq(), baseReq()]);
  ok("yinelenen kimlik yakalanır", yinelenen.problems.some((p) => p.detail.includes("iki kez")));

  // Sahte dosya sistemi: kayıt gerçekten "var olan" dosyaya bağlı mı?
  const sahte = traceabilityAudit({ scripts, exists: () => false }, [baseReq()]);
  ok("dosya yokluğunda kapsam düşer", sahte.coverage.withSource === 0 && !sahte.ok);
}

// ── 2. Risk matrisi ────────────────────────────────────────────────────────
{
  const a = traceabilityAudit(env(), [
    baseReq({ id: "SR-AI-01", risks: ["G1"] }),
    baseReq({ id: "SR-SEC-01", risks: ["G5", "G1"] }),
  ]);
  ok("risk → gereksinim listesi", a.riskMatrix.G1.length === 2 && a.riskMatrix.G5.length === 1);
  ok("hiç bağlanmayan risk listelenir", a.unmitigatedRisks.includes("G2"));
  ok(
    "hiç riski olmayan gereksinim matrise yazılmaz",
    Object.values(a.riskMatrix).flat().every((id) => id !== "SR-QMS-01"),
  );
  const none = traceabilityAudit(env(), [baseReq({ risks: [] })]);
  ok("risksiz gereksinim matrisi boşaltmaz", none.riskMatrix.G1.length === 0 && none.unmitigatedRisks.includes("G1"));
}

// ── 3. GERÇEK kayıt: depoya karşı denetim ──────────────────────────────────
{
  const real = traceabilityAudit(env());
  ok(
    `gerçek kayıt denetimden geçer${real.problems.length ? `: ${real.problems.map((p) => `${p.requirement}/${p.issue}`).join(", ")}` : ""}`,
    real.ok,
  );
  ok("gereksinim kimlikleri tekil", new Set(REQUIREMENTS.map((r) => r.id)).size === REQUIREMENTS.length);
  ok(
    "her betik package.json'da gerçekten var",
    REQUIREMENTS.flatMap((r) => r.commands).every((c) => scripts.includes(c)),
  );
  ok(
    "her kaynak yol diskte var",
    REQUIREMENTS.every((r) => existsSync(path.join(root, r.source))),
  );
  ok(
    "her risk kimliği ISO 14971 kaydında",
    REQUIREMENTS.flatMap((r) => r.risks).every((id) => RISK_REGISTER.some((x) => x.id === id)),
  );
  ok("kayıtta 'test_ref' olup testi olmayan satır yok",
    REQUIREMENTS.filter((r) => r.status === "test_ref").every((r) => r.commands.length > 0));
  ok("kayıt yeterince geniş (≥ 12 gereksinim)", REQUIREMENTS.length >= 12);
  ok("test atfı kategorisinde satır var", real.coverage.testReferenced >= 8);
}

// ── 4. Kapsam satırı okunur ve uydurma yüzde içermez ───────────────────────
{
  const a = traceabilityAudit(env());
  const line = traceabilityLine(a);
  ok("kapsam satırı sayı taşır", /\d+ yazılım gereksinimi/.test(line));
  ok("kapsam satırı yüzde iddiası kurmaz", !line.includes("%"));
  ok("kapsam satırı bağları ayrı ayrı söyler", line.includes("test betiği adına") && line.includes("risk kimliği atfına"));
}

// ── 5. Uyum dosyasına bağ (gerçek tüketim) ─────────────────────────────────
{
  const dossier = readFileSync(path.join(root, "src/lib/complianceDossier.ts"), "utf8");
  ok("uyum dosyası izlenebilirliği tüketir", dossier.includes("traceabilityAudit("));
  ok("uyum dosyası kapsam satırını taşır", dossier.includes("traceabilityLine("));
  const route = readFileSync(path.join(root, "src/app/api/admin/compliance/dossier/route.ts"), "utf8");
  ok("indirme ucu yalnız yönetici", route.includes('authorize(req, ["yonetici"])'));
}

console.log(`\ntraceability: ${passed} doğrulama geçti`);
