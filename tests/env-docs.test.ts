/**
 * Ortam değişkeni belge kayması (drift) testi.
 *
 * Neden: kod yeni bir `process.env.X` okumaya başladığında `.env.example`
 * güncellenmezse kurulumda "bu neden çalışmıyor?" sorusunun cevabı kodda
 * kalır; tersi de yanıltıcıdır (belgede olup kodda olmayan değişken). Bu test
 * **kullanılan** değişkenleri kaynaktan çıkarıp `.env.example` ile karşılaştırır.
 * Liste bilinçli olarak küçük tutulur: yeni bir istisna eklemek `KAPSAM_DISI`
 * bölümüne gerekçeyle yazılır (istisna sessizce büyümez).
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

let failed = 0;
const ok = (cond: boolean, msg: string) => {
  if (cond) console.log(`PASS ${msg}`);
  else { failed++; console.error(`FAIL ${msg}`); }
};

/**
 * Belge dışı bırakılanlar — her biri **gerekçeli**:
 *  - LOCAL_PG_*     → yalnız `scripts/local-postgres.mjs` geliştirme kopyası.
 *  - NEXT_PUBLIC_*  → derleme zamanı damgaları (sürüm/derleme kimliği/E2E).
 *  - NEXT_RUNTIME / NODE_ENV → çatı (Next.js) değişkenleri; kullanıcı ayarlamaz.
 *  - WL / WW        → yalnız `scripts/window-bench.ts` kıyaslama parametresi.
 */
const KAPSAM_DISI = new Set([
  "LOCAL_PG_DB", "LOCAL_PG_DIR", "LOCAL_PG_PORT",
  "NEXT_PUBLIC_APP_VERSION", "NEXT_PUBLIC_BASE_PATH", "NEXT_PUBLIC_BUILD_ID", "NEXT_PUBLIC_E2E_FIXTURES", "NEXT_PUBLIC_GUIDE_CAPTURE",
  "NEXT_RUNTIME", "NODE_ENV", "WL", "WW",
]);

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    const st = statSync(p);
    if (st.isDirectory()) {
      if (name === "node_modules" || name.startsWith(".")) continue;
      walk(p, out);
    } else if (/\.(ts|tsx|mjs|cjs|js)$/.test(name)) out.push(p);
  }
  return out;
}

const files = [...walk(join(process.cwd(), "src")), ...walk(join(process.cwd(), "scripts"))];
const used = new Set<string>();
for (const f of files) {
  const text = readFileSync(f, "utf8");
  for (const m of text.matchAll(/process\.env\.([A-Z][A-Z0-9_]+)/g)) used.add(m[1]!);
  for (const m of text.matchAll(/process\.env\["([A-Z][A-Z0-9_]+)"\]/g)) used.add(m[1]!);
}

const envText = readFileSync(join(process.cwd(), ".env.example"), "utf8");
const documented = new Set([...envText.matchAll(/^#?\s*([A-Z][A-Z0-9_]+)=/gm)].map((m) => m[1]!).concat(
  [...envText.matchAll(/^\s*#\s*([A-Z][A-Z0-9_]{2,})=/gm)].map((m) => m[1]!)
));

ok(used.size > 40, `kaynaktan ortam değişkenleri okundu (${used.size})`);
const missing = [...used].filter((v) => !documented.has(v) && !KAPSAM_DISI.has(v)).sort();
ok(missing.length === 0, `her kullanılan değişken .env.example'da belgeli${missing.length ? `: eksik ${missing.join(", ")}` : ""}`);

// Ters yön: belgedeki her değişken kodda **en az bir kez** anılmalı (yazım
// hatası/kopyala-yapıştır artığı). Doğrudan `process.env.X` aramak yanıltıcı
// olurdu: LDAP/OIDC ayarları `env` nesnesi üzerinden okunuyor, bu yüzden metin
// araması yapılır.
const allText = files.map((f) => readFileSync(f, "utf8")).join("\n");
// Yalnız belgede olması **doğru** olanlar:
//  - NEXT_PUBLIC_E2E_FIXTURES: yalnız CI ui-tests derlemesinde tanımlanır.
//  - NEXT_PUBLIC_GUIDE_CAPTURE: yalnız CI guide-screenshots derlemesinde (kimlik temizleme).
//  - KEY_ROTATE_SCHEDULE: kullanıcının zamanlayıcısına (systemd/k8s CronJob)
//    yapıştırdığı cron ifadesi; kod okumaz, örnektir.
//  - APP_BIND_ADDRESS, POSTGRES_PASSWORD: Compose interpolasyonu, uygulama kaynak
//    kodunda okunmaz.
const allowDocumentedOnly = new Set(["NEXT_PUBLIC_E2E_FIXTURES", "KEY_ROTATE_SCHEDULE", "APP_BIND_ADDRESS", "POSTGRES_PASSWORD"]);
const stale = [...documented].filter((v) => !allText.includes(v) && !allowDocumentedOnly.has(v)).sort();
ok(stale.length === 0, `belgede bayat (kodda hiç anılmayan) değişken yok${stale.length ? `: ${stale.join(", ")}` : ""}`);

// Komut dosyalarında sır **gömülü** olmamalı: uzun sabit anahtar benzeri dizeler.
const secretLike = files.filter((f) => !f.includes("fixtures")).filter((f) => {
  const t = readFileSync(f, "utf8");
  return /(?:SECRET|TOKEN|PASSWORD|API_KEY)\s*[:=]\s*"[A-Za-z0-9+/=_-]{24,}"/.test(t);
});
ok(secretLike.length === 0, `kaynakta gömülü sır benzeri sabit yok${secretLike.length ? `: ${secretLike.join(", ")}` : ""}`);

if (failed > 0) { console.error(`\n${failed} ortam değişkeni belge testi başarısız`); process.exit(1); }
console.log("\nOrtam değişkeni belgeleri kodla tutarlı");
