/**
 * Kurum kapsamı — rota disiplini testi (RLS hazırlığı, 2. adım).
 *
 * Amaç: kurum kapsamına bakan bir uç (scope/erişim yardımcısı kullanıyor)
 * kapsamı **bağlantı bağlamına** da bildirmek zorunda. Bildirmezse o uç RLS
 * açıldığında kapsamsız sorgularla boş veri döndürür; sayaç (panel) bunu
 * gösterir ama bu test **kodu yazarken** yakalar.
 *
 * Kural: `scopeForUser(`, `reportAccessFor(`, `canAccessStudyUid(`,
 * `canAccessStudyId(`, `studyOrgCondition(`, `notificationScopeCondition(`
 * geçen her `route.ts`, `enterTenantScope(` veya `withTenantScope(` da içermeli.
 * İstisnalar gerekçesiyle listelenir (sessiz muafiyet yok).
 *
 * Bu metin kuralları sıraya bakmaz ve hiç kapsam yardımcısı kullanmayan ucu görmez;
 * onları aşağıdaki çağrı grafiği denetimi (`tests/lib/scopeFlow.ts`) yakalar.
 */
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { RLS_TABLES } from "../src/lib/tenantRlsSql";
import { ScopeFlow, schemaTables } from "./lib/scopeFlow";

let failed = 0;
const ok = (cond: boolean, msg: string) => {
  if (cond) console.log(`PASS ${msg}`);
  else { failed++; console.error(`FAIL ${msg}`); }
};

const root = join(__dirname, "..");
const apiDir = join(root, "src/app/api");

const SCOPE_HINTS = [
  "scopeForUser(",
  "reportAccessFor(",
  "canAccessStudyUid(",
  "canAccessStudyId(",
  "studyOrgCondition(",
  "notificationScopeCondition(",
  "reportsScopeCondition(",
];

/** Kapsamı kendi içinde (depo katmanında) saran dosyalar — gerekçeli liste. */
const ALLOW: Record<string, string> = {
  "src/app/api/admin/[action]/route.ts":
    "kapsam kararı maintenanceDecision'da; DDL/sorgular adminMaintenance içinde withTenantScope ile sarılı",
  "src/app/api/reports/peer-assignments/sweep/route.ts":
    "zamanlayıcı tüm kurumları, kişi kendi kurumunu tarar; kapsam sweepPeerAssignments içinde withTenantScope ile kurulur",
};

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    const st = statSync(full);
    if (st.isDirectory()) walk(full, out);
    else if (name === "route.ts") out.push(full);
  }
  return out;
}

const files = walk(apiDir).sort();
ok(files.length > 80, `rota dosyaları bulundu (${files.length})`);

/**
 * RLS kapsamındaki tablolara yazan/okuyan depolar. Bunları içe aktaran uç,
 * kapsamı bağlama bildirmek zorunda: RLS açıldığında kapsamsız sorgu **boş**
 * döner (sessiz veri kaybı görüntüsü).
 */
const RLS_REPO_HINTS = [
  "doseDrlRepo",
  "doseRecordRepo",
  "patientAliasRepo",
  "lesionRepo",
  "peerConferenceRepo",
  "studyLabelVocabularyRepo",
  "cohortRepo",
  "orgPolicyRepo",
  "studyLabelRepo",
];

const usingScope: string[] = [];
const missing: string[] = [];
for (const f of files) {
  const rel = relative(root, f).split("\\").join("/");
  const src = readFileSync(f, "utf8");
  const usesScope = SCOPE_HINTS.some((h) => src.includes(h));
  if (!usesScope) continue;
  usingScope.push(rel);
  if (ALLOW[rel]) continue;
  if (!src.includes("enterTenantScope(") && !src.includes("withTenantScope(")) missing.push(rel);
}

ok(usingScope.length > 10, `kapsama bakan uç sayısı ${usingScope.length}`);
ok(missing.length === 0, `kapsamı bağlama bildirmeyen uç yok${missing.length ? ` — eksik: ${missing.join(", ")}` : ""}`);

// İkinci kural: RLS kapsamındaki depoları kullanan uç kapsamı bildirmeli.
const repoMissing: string[] = [];
let repoRoutes = 0;
for (const f of files) {
  const rel = relative(root, f).split("\\").join("/");
  const src = readFileSync(f, "utf8");
  const hits = RLS_REPO_HINTS.filter((h) => src.includes(`"@/lib/server/${h}"`));
  if (!hits.length) continue;
  repoRoutes++;
  if (ALLOW[rel]) continue;
  if (!src.includes("enterTenantScope(") && !src.includes("withTenantScope(")) repoMissing.push(`${rel} (${hits.join(",")})`);
}
ok(repoRoutes > 10, `RLS depolarını kullanan uç sayısı ${repoRoutes}`);
ok(repoMissing.length === 0,
  `RLS depolarını kullanan her uç kapsamı bağlama bildiriyor${repoMissing.length ? ` — eksik: ${repoMissing.join(", ")}` : ""}`);

// Üçüncü kural: hiçbir giriş noktası kurum tablosuna kapsam bildirmeden sorgu göndermez.
{
  const report = (qs: { table: string; via: string[] }[]) => qs.map((q) => `${q.table}: ${q.via.join(" → ")}`);
  const under = (dir: string): string[] => readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? under(p) : [p];
  });
  const flow = new ScopeFlow(root, new Map([...schemaTables(root)].filter(([, t]) => RLS_TABLES.includes(t))));
  const found: string[] = [];
  let entries = 0;
  for (const f of under(join(root, "src/app"))) {
    const names = /\/route\.ts$/.test(f) ? ["GET", "POST", "PUT", "PATCH", "DELETE"] : /\/(page|layout)\.tsx$/.test(f) ? ["default"] : [];
    for (const name of names) if (flow.module(f)?.fns.has(name)) { entries++; found.push(...report(flow.from(f, name))); }
  }
  for (const f of under(join(root, "scripts")).filter((p) => p.endsWith(".ts"))) { entries++; found.push(...report(flow.fromTopLevel(f))); }
  found.push(...report(flow.from(join(root, "src/instrumentation.ts"), "register")));
  ok(entries > 200, `giriş noktası sayısı ${entries}`);
  ok(found.length === 0, `kapsam bildirilmeden kurum tablosuna giden sorgu yok${found.length ? `:\n  ${found.join("\n  ")}` : ""}`);

  // Denetleyicinin kendisi: bilinen kalıpları yakalar, doğru yazılmışı işaretlemez.
  const tmp = mkdtempSync(join(tmpdir(), "scope-flow-"));
  try {
    const put = (rel: string, src: string) => { mkdirSync(dirname(join(tmp, rel)), { recursive: true }); writeFileSync(join(tmp, rel), src); };
    put("src/db/schema.ts", `export const studies = pgTable("studies", {}); export const users = pgTable("users", {});`);
    put("src/lib/repo.ts", `export async function read() { return db.select().from(studies); }
      export async function safe(scope) { return withTenantScope(scope, () => read()); }`);
    put("src/app/r.ts", `import { read, safe } from "@/lib/repo";
      async function helper() { enterTenantScope(s); return 1; }
      export async function late() { await db.select().from(studies); enterTenantScope(s); }
      export async function viaHelper() { await helper(); await read(); }
      export async function viaImport() { const { read: r } = await import("@/lib/repo"); await r(); }
      export async function branch() { if (x) { enterTenantScope(s); } await read(); }
      export async function subquery() { return sql\`exists (select 1 from studies s)\`; }
      export async function good() { if (!x) return 0; enterTenantScope(s); await read(); await safe(s); }
      export async function other() { await db.select().from(users); await safe(s); }`);
    const t = new ScopeFlow(tmp, new Map([["studies", "studies"]]));
    const count = (name: string) => t.from(join(tmp, "src/app/r.ts"), name).length;
    for (const name of ["late", "viaHelper", "viaImport", "branch", "subquery"]) ok(count(name) === 1, `denetleyici yakalar: ${name}`);
    for (const name of ["good", "other"]) ok(count(name) === 0, `denetleyici işaretlemez: ${name}`);
  } finally { rmSync(tmp, { recursive: true, force: true }); }
}

// İstisna listesi gerçekten muaf mı (dosya silinmişse bayat giriş kalmasın)?
for (const rel of Object.keys(ALLOW)) {
  const src = readFileSync(join(root, rel), "utf8");
  ok(SCOPE_HINTS.some((h) => src.includes(h)) || src.includes("withTenantScope("), `istisna hâlâ geçerli: ${rel}`);
}

// AI istatistik uçları kurum kapsamına bağlı olmalı (ölçüm sırasında bulundu:
// bu iki uç tüm kurumların raporlarını okuyordu).
for (const rel of ["src/app/api/ai/feedback/route.ts", "src/app/api/ai/performance/route.ts"]) {
  const src = readFileSync(join(root, rel), "utf8");
  ok(src.includes("reportsScopeCondition("), `${rel}: rapor sorgusu kurum kapsamına bağlı`);
}

// Paylaşım bağlantısı satır düzeyi erişim istemeli (kimlik bilinse bile).
{
  const src = readFileSync(join(root, "src/app/api/shares/route.ts"), "utf8");
  ok(src.includes("reportAccessFor("), "shares: paylaşım öncesi satır düzeyi erişim denetimi var");
}

// Sistem metriği **bilerek** global: kapsamsız değil, açıkça `mode: "tum"`.
{
  const src = readFileSync(join(root, "src/app/api/metrics/route.ts"), "utf8");
  ok(src.includes('withTenantScope({ mode: "tum" }'), "metrics: sistem sayımı açıkça global kapsamda");
}

// Kanca kurulumu: havuz kancası olmadan GUC yazılmaz.
const dbIndex = readFileSync(join(root, "src/db/index.ts"), "utf8");
ok(dbIndex.includes("installTenantGucHooks(pool)"), "havuz kancası db/index.ts içinde kurulur");

// Bağlamı yazan her dosya doğru kaynaktan import etmeli (kopya ALS riski).
for (const f of files) {
  const rel = relative(root, f).split("\\").join("/");
  const src = readFileSync(f, "utf8");
  if (src.includes("enterTenantScope(") && !src.includes('from "@/lib/server/tenantContext"')) {
    failed++; console.error(`FAIL ${rel}: enterTenantScope yanlış/eksik import`);
  }
}
ok(true, "enterTenantScope kullanan tüm uçlar doğru modülden import ediyor");

// Global paylaşım: modül kapsamlı ALS rota demetleri arasında paylaşılmaz (canlı sunucuda ölçüldü).
const ctx = readFileSync(join(root, "src/lib/server/tenantContext.ts"), "utf8");
ok(ctx.includes("globalThis") && ctx.includes("__avTenantCtx"), "kapsam bağlamı globalThis üzerinde paylaşılır");

if (failed > 0) { console.error(`\n${failed} test başarısız`); process.exit(1); }
console.log("\nKurum kapsamı rota disiplini testleri geçti");
