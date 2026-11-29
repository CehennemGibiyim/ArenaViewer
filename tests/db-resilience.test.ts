/**
 * Veritabanı erişilemezken hızlı düşüş (asılı yükleme regresyonu).
 *
 * Gözlenen hata: PostgreSQL kapalıyken `/`, `/ayna`, `/giris`, `/tercihler`,
 * `/yonetim` **404 değil**, 40 sn – 2 dk süren sonsuz «yükleniyor» veriyordu
 * (istek ancak istemci zaman aşımıyla düşüyordu). Neden: her istek yeniden
 * bağlantı deniyor, `ensureOperator()` hatası `getCurrentUser` içinde
 * yakalanmıyor ve hata Next.js hata katmanında uzun süre bekliyordu.
 *
 * Bu test iki şeyi kilitler:
 *   A) Bekçi mantığı (saf katman) — hata sonrası pencere içinde tekrar denenmez,
 *      pencere bitince kendiliğinden normale döner.
 *   B) Kaynak sözleşmesi — kimlik/oturum katmanı sorgudan ÖNCE bekçiye bakar ve
 *      hatada `markDbDown` çağırır; `ensureOperator` hatayı yutmaz (catch'li),
 *      sayfa patlamaz; `getCurrentUser` demo profilini döndürür.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { dbDownRecently, lastDbError, markDbDown, resetDbGuard } from "../src/lib/server/dbGuard";

const root = path.resolve(__dirname, "..");
const read = (p: string) => readFileSync(path.join(root, p), "utf8");

// ── A) Bekçi davranışı ────────────────────────────────────────────────────
resetDbGuard();
assert.equal(dbDownRecently(), false, "başlangıçta veritabanı erişilebilir sayılır");

markDbDown(new Error("connect ECONNREFUSED 127.0.0.1:5432"), 1_000);
assert.equal(dbDownRecently(), true, "hata sonrası pencere içinde erişilemez");
assert.match(lastDbError() ?? "", /ECONNREFUSED/, "son hata tanılama için tutulur (sır değil)");

// Pencere geçince kendiliğinden normale döner (yeniden başlatma gerekmez).
assert.equal(dbDownRecently(Date.now() + 1_001), false, "geri çekilme süresi dolunca yeniden denenir");

// `DB_BACKOFF_MS` ile ayarlanabilir; 0 = kapalı (her istek dener).
process.env.DB_BACKOFF_MS = "0";
markDbDown(new Error("x"));
assert.equal(dbDownRecently(Date.now() + 1), false, "DB_BACKOFF_MS=0 → geri çekilme yok");
delete process.env.DB_BACKOFF_MS;

// Hata mesajı kırpılır (log/ekrana taşmasın), bağlantı dizesi sızmaz.
resetDbGuard();
markDbDown(new Error("x".repeat(5000)), 1_000);
assert.ok((lastDbError() ?? "").length <= 300, "son hata 300 karakterle sınırlanır");
assert.equal(lastDbError()?.includes("postgresql://"), false, "bağlantı dizesi tutulmaz");
resetDbGuard();

// ── B) Kaynak sözleşmesi ─────────────────────────────────────────────────
const auth = read("src/lib/server/auth.ts");
const accounts = read("src/lib/server/accounts.ts");
const session = read("src/lib/server/sessionStore.ts");
const db = read("src/db/index.ts");

// ensureOperator artık hata fırlatmıyor: try/catch + bekçi.
const ensure = auth.slice(auth.indexOf("async function ensureOperator"), auth.indexOf("function toUserInfo"));
assert.match(ensure, /try \{/, "ensureOperator hata yakalıyor (sayfa patlamaz)");
assert.match(ensure, /markDbDown/, "ensureOperator hatada bekçiyi işaretliyor");
assert.match(ensure, /ensured = true/, "ensured yalnız başarılı yazmada işaretlenir");
assert.equal(/if \(ensured\) return;[\s\S]{0,80}await db/.test(ensure), false, "korumasız db çağrısı yok");

// getCurrentUser demo modunda beklemeden profil döndürür.
const gcu = auth.slice(auth.indexOf("export async function getCurrentUser"), auth.indexOf("export async function updateOperator"));
assert.match(gcu, /dbDownRecently\(\)/, "getCurrentUser sorgudan önce bekçiye bakıyor");
assert.match(gcu, /FALLBACK/, "veritabanı yokken demo profiline düşüyor");

// Sorgu yapan her yol bekçiyi kontrol eder.
for (const [name, src, marker] of [
  ["getUserById", auth, "dbDownRecently"],
  ["hasAnyActiveUser", accounts, "dbDownRecently"],
  ["sessionsSupported", session, "dbDownRecently"],
] as const) {
  assert.ok(src.includes(marker), `${name} bekçiyi kullanıyor`);
}
assert.match(accounts, /catch \(e\) \{\s*markDbDown/, "accounts hatada bekçiyi işaretliyor");
assert.match(session, /catch \(e\) \{\s*markDbDown/, "sessionStore hatada bekçiyi işaretliyor");
assert.match(session, /checkSession[\s\S]{0,900}?try \{/, "checkSession sorgu hatasını yakalıyor (DB kesintisinde herkes dışarıda kalmaz)");

// Bağlantı zaman aşımı: kapalı veritabanında süresiz beklemeyi önler.
assert.match(db, /connectionTimeoutMillis/, "havuzda bağlantı zaman aşımı var");
assert.match(db, /query_timeout/, "sorgu zaman aşımı var");
assert.match(db, /DB_CONNECT_TIMEOUT_SECONDS/, "zaman aşımı ortamdan ayarlanabilir");
console.log("PASS veritabanı erişilemezken sayfalar asılı kalmıyor (bekçi + kaynak sözleşmesi).");
