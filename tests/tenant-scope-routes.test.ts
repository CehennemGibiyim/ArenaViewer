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
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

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
