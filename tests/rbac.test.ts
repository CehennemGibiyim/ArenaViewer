/**
 * Rol → izin matrisi ve uç koruması testleri (f-kimlik-rbac).
 *
 * İki katman sınanır:
 *  1. `src/lib/rbac.ts` matrisi: teknisyen klinik kayda yazamaz/imzalamaz,
 *     radyolog yönetim izni taşımaz, bilinmeyen rol kapalı varsayılan alır.
 *  2. **Gerçek uç dosyaları**: her `route.ts` ya kimlik doğrulaması taşır ya da
 *     belgelenmiş public/machine listesindedir; yönetim önekleri yalnız
 *     `["yonetici"]` ile korunur; rapor alt kaynakları satır düzeyi matrisi
 *     (`reportAccessFor`) uygular; teknisyen yalnız iş listesi ucunda görünür.
 *
 * Amaç: yeni bir uç eklendiğinde yetki genişliğinin sessizce artmaması.
 */
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import {
  ADMIN_ONLY_EXCEPTIONS, ADMIN_ONLY_PERMISSIONS, ADMIN_ONLY_PREFIXES, ALL_PERMISSIONS, MACHINE_ROUTES, PUBLIC_ROUTES,
  READ_ONLY_ROLES, REPORT_ROW_LEVEL_EXCEPTIONS, REPORT_ROW_LEVEL_ROUTES, ROLES, ROLE_LABEL, ROLE_PERMISSIONS,
  TECH_ALLOWED_ROUTES, can, canAll, isRole, permissionsFor, rolesWith, type Permission,
} from "../src/lib/rbac";

let failed = 0;
const ok = (cond: boolean, msg: string) => {
  if (cond) console.log(`PASS ${msg}`);
  else { failed++; console.error(`FAIL ${msg}`); }
};
const eq = (a: unknown, b: unknown, msg: string) =>
  ok(JSON.stringify(a) === JSON.stringify(b), `${msg} (beklenen ${JSON.stringify(b)}, gelen ${JSON.stringify(a)})`);

const root = join(__dirname, "..");
const read = (p: string) => readFileSync(join(root, p), "utf8");

// ── matris ────────────────────────────────────────────────────────────────
eq([...ROLES], ["yonetici", "radyolog", "teknisyen", "arator"], "dört rol tanımlı");
eq([...READ_ONLY_ROLES], ["arator"], "salt okunur roller: yalnız arator");
eq([...permissionsFor("arator")], ["study.read", "report.read"], "arator yalnız okuma izinlerine sahip");
ok(!can("arator", "study.write") && !can("arator", "report.write") && !can("arator", "report.sign"), "arator yazamaz/imzalayamaz");
ok(!can("arator", "study.assign") && !can("arator", "measurement.write") && !can("arator", "pacs.send"), "arator atama/ölçüm/PACS yapamaz");
eq(permissionsFor("arator").filter((p) => p.startsWith("admin.")), [], "arator yönetim izni taşımaz");
eq(rolesWith("study.read"), ["yonetici", "radyolog", "teknisyen", "arator"], "okuma izni dört rolde");
eq(rolesWith("report.read"), ["yonetici", "radyolog", "arator"], "rapor okuma teknisyende yok");
eq(permissionsFor("yonetici").length, ALL_PERMISSIONS.length, "yönetici tüm izinlere sahip");
ok(ALL_PERMISSIONS.every((p) => can("yonetici", p)), "yönetici her izni kapsar");
eq(permissionsFor("teknisyen").filter((p) => p.startsWith("report.")), [], "teknisyen hiçbir rapor izni taşımaz");
eq(permissionsFor("teknisyen").filter((p) => p.startsWith("admin.")), [], "teknisyen hiçbir yönetim izni taşımaz");
ok(!can("teknisyen", "report.sign") && !can("teknisyen", "report.write"), "teknisyen imzalayamaz/yazamaz");
ok(can("radyolog", "report.sign") && can("radyolog", "report.write"), "radyolog rapor yazar/imzalar");
eq(permissionsFor("radyolog").filter((p) => p.startsWith("admin.")), [], "radyolog yönetim izni taşımaz");
ok(!can("radyolog", "study.delete"), "radyolog çalışma silemez (yönetici işi)");
ok(can("teknisyen", "worklist.write") && can("teknisyen", "pacs.send"), "teknisyen iş listesi/aktarım yapabilir");
ok(can("teknisyen", "study.write") && !can("teknisyen", "study.assign"), "teknisyen durum yazar, atama yapamaz");
ok(ADMIN_ONLY_PERMISSIONS.length >= 6 && ADMIN_ONLY_PERMISSIONS.every((p) => rolesWith(p).join() === "yonetici"),
  "yönetim izinleri yalnız yöneticide");
eq(permissionsFor("admin"), [], "tanınmayan rol boş izin alır");
eq(permissionsFor(null), [], "boş rol boş izin alır");
eq(permissionsFor(undefined), [], "tanımsız rol boş izin alır");
ok(!can("misafir", "study.read"), "misafir gibi bilinmeyen rol okuma bile yapamaz");
ok(isRole("radyolog") && !isRole("admin") && !isRole("") && !isRole(3), "isRole yalnız geçerli rolleri kabul eder");
ok(canAll("yonetici", ADMIN_ONLY_PERMISSIONS), "canAll yöneticide doğru");
ok(!canAll("radyolog", ADMIN_ONLY_PERMISSIONS), "canAll radyologda yanlış");
eq(rolesWith("report.sign"), ["yonetici", "radyolog"], "imza izni iki rolde");
eq(rolesWith("admin.users"), ["yonetici"], "kullanıcı yönetimi yalnız yöneticide");
for (const r of ROLES) ok(!!ROLE_LABEL[r], `${r} için Türkçe etiket var`);
for (const p of ALL_PERMISSIONS) ok(rolesWith(p).length > 0, `${p} en az bir rolde tanımlı`);
const dup = ALL_PERMISSIONS.filter((p, i) => ALL_PERMISSIONS.indexOf(p) !== i);
eq(dup, [], "izin listesinde yinelenen yok");

// ── uç dosyaları ──────────────────────────────────────────────────────────
const API_DIR = join(root, "src", "app", "api");
const routeFiles: { file: string; path: string }[] = [];
(function walk(dir: string) {
  for (const name of readdirSync(dir)) {
    const abs = join(dir, name);
    if (statSync(abs).isDirectory()) walk(abs);
    else if (name === "route.ts") {
      routeFiles.push({ file: relative(root, abs).replace(/\\/g, "/"), path: "/api/" + relative(API_DIR, dir).replace(/\\/g, "/") });
    }
  }
})(API_DIR);
ok(routeFiles.length >= 90, `uç dosyaları tarandı (${routeFiles.length})`);

const AUTH_MARKERS = ["authorize(", "currentUser(", "sessionFromRequest("];
const MACHINE_MARKERS = ["CRON_SECRET", "METRICS_TOKEN", "x-api-key", "INGEST_API_KEY", "timingSafeEqual", "logout_token"];
const authorizeCalls = (src: string): string[][] =>
  [...src.matchAll(/authorize\(req([^)]*)\)/g)].map((m) => {
    const list = /\[([^\]]*)\]/.exec(m[1] ?? "");
    if (!list) return [];
    return [...(list[1] ?? "").matchAll(/"([a-z]+)"/g)].map((x) => x[1] ?? "");
  });

const adminPrefixHit = (p: string) => ADMIN_ONLY_PREFIXES.find((x) => p === x.prefix || p.startsWith(`${x.prefix}/`));

for (const { file, path } of routeFiles) {
  const src = read(file);
  const calls = authorizeCalls(src);
  const hasAuth = AUTH_MARKERS.some((m) => src.includes(m));

  // 1) Yönetim önekleri: her authorize çağrısı yalnız yönetici.
  const admin = adminPrefixHit(path);
  const exception = ADMIN_ONLY_EXCEPTIONS.find((x) => x.path === path);
  if (admin) {
    ok(calls.length > 0, `${path}: yönetim ucu yetki çağrısı taşır (${admin.note})`);
    if (exception) {
      ok(calls.every((roles) => roles.length === exception.roles.length && exception.roles.every((r) => roles.includes(r))),
        `${path}: belgeli istisna rolleri (${exception.note})`);
    } else {
      ok(calls.every((roles) => roles.length === 1 && roles[0] === "yonetici"),
        `${path}: yalnız ["yonetici"] (bulunan: ${JSON.stringify(calls)})`);
    }
  }

  // 2) Boş rol listesi bilinçli olmalı: `authorize(req, [])` hiçbir yerde yok.
  ok(!src.includes("authorize(req, [])"), `${path}: boş rol listesi kullanılmaz`);

  // 3) Teknisyen yalnız belgelenmiş uçlarda.
  if (calls.some((roles) => roles.includes("teknisyen"))) {
    ok(TECH_ALLOWED_ROUTES.some((t) => t.path === path), `${path}: teknisyen erişimi belgeli değil`);
  }

  // 4) Kimlik doğrulaması olmayan uç, public ya da machine listesinde olmalı.
  if (!hasAuth) {
    const pub = PUBLIC_ROUTES.some((x) => x.path === path);
    const mac = MACHINE_ROUTES.some((x) => x.path === path);
    ok(pub || mac, `${path}: public/machine olarak belgelenmiş`);
    if (mac) ok(MACHINE_MARKERS.some((m) => src.includes(m)), `${path}: makine anahtarı/jetonu denetleniyor`);
  }
}

// Salt-okunur rol yazma ucunda görünmemeli: rol listesi "arator" içeren bir
// dosyada POST/PATCH/PUT/DELETE ihraç edilmişse bu bir hatadır (kapı yalnız
// okuma içindir). Merkezî kapı `server/auth.ts` ayrıca denetlenir.
const WRITE_EXPORT = /export async function (POST|PATCH|PUT|DELETE)\b/;
for (const r of routeFiles) {
  const src = read(r.file);
  const lists = authorizeCalls(src);
  if (!lists.some((l) => l.some((x) => (READ_ONLY_ROLES as readonly string[]).includes(x)))) continue;
  for (const ro of READ_ONLY_ROLES) {
    if (!lists.some((l) => l.includes(ro))) continue;
    ok(!WRITE_EXPORT.test(src), `${r.path}: salt-okunur rol (${ro}) yalnız okuma ucunda`);
  }
}
const authSrc = read("src/lib/server/auth.ts");
ok(authSrc.includes("Salt okunur rol") && authSrc.includes('can(user.role, "study.write")'),
  "merkezî salt-okunur kapısı: rol listesiz yazma uçlarında study.write aranır");
ok(authSrc.includes("SELF_SERVICE_PREFIXES"), "kendi hesap işlemleri (parola/TOTP/tercih) istisna tutulur");

// Belgelenmiş listelerde bayat kayıt olmamalı.
const allPaths = new Set(routeFiles.map((r) => r.path));
for (const p of PUBLIC_ROUTES) ok(allPaths.has(p.path), `public listesindeki ${p.path} gerçekten var`);
for (const p of MACHINE_ROUTES) ok(allPaths.has(p.path), `machine listesindeki ${p.path} gerçekten var`);
for (const p of TECH_ALLOWED_ROUTES) ok(allPaths.has(p.path), `teknisyen listesindeki ${p.path} gerçekten var`);
for (const p of REPORT_ROW_LEVEL_EXCEPTIONS) ok(allPaths.has(p.path), `istisna ${p.path} gerçekten var`);
for (const p of ADMIN_ONLY_EXCEPTIONS) {
  ok(allPaths.has(p.path), `yönetim istisnası ${p.path} gerçekten var`);
  ok(p.roles.includes("yonetici"), `${p.path}: istisnada yönetici de var`);
}

// Public uçlar PHI döndürmez: rapor/çalışma/depolama yolu public olamaz.
for (const p of PUBLIC_ROUTES) {
  ok(!/reports|studies|storage|measurements|patients/i.test(p.path), `public uç PHI döndürmez: ${p.path}`);
}

// Rapor alt kaynakları satır düzeyi matrisi uygular.
for (const p of REPORT_ROW_LEVEL_ROUTES) {
  const r = routeFiles.find((x) => x.path === p);
  ok(!!r, `${p} mevcut`);
  if (r) {
    const src = read(r.file);
    ok(src.includes("reportAccessFor"), `${p}: reportAccessFor uygulanır`);
    ok(src.includes("status: 404"), `${p}: yetkisiz istekte varlık sızdırılmaz (404)`);
  }
}

// Teknisyenin hiçbir raporda imza/ek/geri yükleme ucu yok.
for (const suffix of ["/signature", "/signature/verify", "/addenda", "/restore", "/fhir"]) {
  const r = routeFiles.find((x) => x.path === `/api/reports/[id]${suffix}`);
  ok(!!r && !read(r.file).includes('"teknisyen"'), `/api/reports/[id]${suffix}: teknisyen yok`);
}

// ── oturum ve rol kaynağı ─────────────────────────────────────────────────
const session = read("src/lib/server/session.ts");
ok(/interface SessionPayload[\s\S]*?uid: number[\s\S]*?exp: number/.test(session), "oturum yükü uid/exp taşır");
ok(!/role/.test(session.slice(session.indexOf("interface SessionPayload"), session.indexOf("interface SessionPayload") + 200)),
  "oturum çerezinde rol yok (rol her istekte DB'den okunur)");
const auth = read("src/lib/server/auth.ts");
ok(auth.includes("r && r.active ? toUserInfo(r)"), "pasif hesap kimlik doğrulamasından geçemez");
ok(auth.includes('user.role !== "yonetici" && !roles.includes(user.role)'), "authorize yönetici dışındaki rolü listeyle karşılaştırır");
ok(!/payload\.role|session\.role/.test(read("src/app/api/reports/route.ts")), "uçlar çerezdeki role güvenmez");

// ── paneller / tsconfig ───────────────────────────────────────────────────
const erasure = read("src/app/api/privacy/erasure/route.ts");
ok(/authorize\(req, \["radyolog", "yonetici"\]\)/.test(erasure), "KVKK başvurusu teknisyene kapalı");
ok(erasure.includes("r.requestedBy === a.user.id"), "yönetici olmayan yalnız kendi başvurusunu görür");

if (failed > 0) { console.error(`\n${failed} RBAC testi başarısız`); process.exit(1); }
console.log("\nTüm RBAC testleri geçti");
