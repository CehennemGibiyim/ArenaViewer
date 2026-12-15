/**
 * f-share: paylaşım bağlantısı alıcı doğrulaması.
 *
 * 1. Saf politika: kod normalizasyonu, deneme kilidi, kalan hak, çerez adı/ömrü.
 * 2. Kriptografi: scrypt özeti (tuzlu, sabit zamanlı doğrulama) ve HMAC'li erişim
 *    çerezi (kurcalama, farklı token, süre dolumu, anahtar yokluğu).
 *
 * Sınır: DB'ye yazılan sayaç/kilit akışı ve HTTP ucu bu testte çalıştırılmaz;
 * burada sabitlenen karar fonksiyonlarıdır (`verifyShareCode` bunları kullanır).
 */
import {
  SHARE_ACCESS_CODE_LENGTH, SHARE_ACCESS_LOCK_MS, SHARE_ACCESS_MAX_ATTEMPTS,
  accessCodeError, normalizeAccessCode, registerFailure, remainingAttempts,
  shareAccessCookieName, shareAccessPayload, shareCookieTtlMs, shareRequiresCode, unlockBlocked,
} from "../src/lib/shareAccess";
import {
  hashAccessCode, issueShareAccessCookie, verifyAccessCode, verifyShareAccessCookie,
} from "../src/lib/server/shareAccess";

let failed = 0;
const ok = (cond: boolean, msg: string) => {
  if (cond) console.log(`PASS ${msg}`);
  else { failed++; console.error(`FAIL ${msg}`); }
};
const eq = (a: unknown, b: unknown, msg: string) =>
  ok(JSON.stringify(a) === JSON.stringify(b), `${msg} (beklenen ${JSON.stringify(b)}, gelen ${JSON.stringify(a)})`);

// ── 1. kod normalizasyonu ──
eq(normalizeAccessCode("123456"), "123456", "düz 6 hane kabul");
eq(normalizeAccessCode(" 123 456 "), "123456", "boşluklar temizlenir");
eq(normalizeAccessCode("123-456"), "123456", "tire temizlenir");
eq(normalizeAccessCode("12345"), null, "eksik hane reddedilir");
eq(normalizeAccessCode("1234567"), null, "fazla hane reddedilir");
eq(normalizeAccessCode("12345a"), null, "harf reddedilir");
eq(normalizeAccessCode(123456), null, "sayı tipi kabul edilmez (string beklenir)");
eq(normalizeAccessCode(null), null, "null → null");
ok(SHARE_ACCESS_CODE_LENGTH === 6, "kod uzunluğu 6");

eq(accessCodeError(""), null, "boş kod isteğe bağlı (hata yok)");
eq(accessCodeError(undefined), null, "tanımsız kod hata değil");
ok(accessCodeError("12345") !== null, "eksik kod hata döner");
eq(accessCodeError("123456"), null, "geçerli kod hata döndürmez");

ok(shareRequiresCode({ accessHash: "scrypt$1$x$y" }), "özet varsa kod istenir");
ok(!shareRequiresCode({ accessHash: null }), "özet yoksa kod istenmez");
ok(!shareRequiresCode({}), "alan yoksa kod istenmez");

// ── 2. deneme kilidi ──
const now = new Date("2026-01-01T10:00:00Z");
eq(unlockBlocked({}, now), { blocked: false, retryAfterMs: 0 }, "kilit yoksa engel yok");
ok(unlockBlocked({ lockedUntil: new Date(now.getTime() + 60_000) }, now).blocked, "gelecekteki kilit engeller");
eq(unlockBlocked({ lockedUntil: new Date(now.getTime() - 1) }, now), { blocked: false, retryAfterMs: 0 }, "geçmiş kilit engellemez");

let gate = { failedAttempts: 0, lockedUntil: null as Date | null };
const steps: number[] = [];
for (let i = 0; i < SHARE_ACCESS_MAX_ATTEMPTS; i++) {
  const next = registerFailure({ ...gate }, now);
  steps.push(next.failedAttempts || (next.lockedUntil ? -1 : 0));
  gate = { failedAttempts: next.failedAttempts, lockedUntil: next.lockedUntil };
}
eq(steps.slice(0, -1), [1, 2, 3, 4], "ilk denemeler sayacı artırır");
ok(steps[steps.length - 1] === -1, "eşikte sayaç sıfırlanır ve kilit başlar");
ok(gate.lockedUntil !== null && gate.lockedUntil.getTime() === now.getTime() + SHARE_ACCESS_LOCK_MS, "kilit süresi 15 dk");
eq(remainingAttempts({ ...gate }, now), 0, "kilitliyken kalan hak 0");
eq(remainingAttempts({ failedAttempts: 2 }, now), SHARE_ACCESS_MAX_ATTEMPTS - 2, "kalan hak sayılır");
// Yarışın saf modeli: aynı eski snapshot ile yapılan altı hesap altı kez 1
// üretir; tek başına karar fonksiyonu eşzamanlı yazımları serileştirmez.
const sameSnapshot = Array.from({ length: 6 }, () => registerFailure({ failedAttempts: 0, lockedUntil: null }, now));
eq(sameSnapshot.map((x) => x.failedAttempts), [1, 1, 1, 1, 1, 1], "aynı eski sayaçtan hesaplanan altı sonuç birbirini ezebilir");
eq(registerFailure({ failedAttempts: 4, lockedUntil: null }, now).failedAttempts, 0, "5. yanlışta sayaç sıfırlanır");
ok(registerFailure({ failedAttempts: 0, lockedUntil: new Date(now.getTime() - 1) }, now).failedAttempts === 1, "kilit dolunca yeniden hak başlar");

// ── 3. çerez adı/ömrü ──
const token = "a".repeat(40) + "12345678";
eq(shareAccessCookieName(token), "av_share_" + "a".repeat(8), "çerez adı token önekine bağlı");
eq(shareAccessCookieName("abcdefghij"), "av_share_abcdefgh", "kısa token'da ilk 8 karakter");
eq(shareAccessPayload("tok", 1234), "tok.1234", "imza yükü token + sona erme");
eq(shareCookieTtlMs(new Date(now.getTime() + 3600_000), now), 3600_000, "çerez ömrü kalan süre");
eq(shareCookieTtlMs(new Date(now.getTime() - 1), now), 0, "süresi dolmuş bağlantıda negatif ömür 0");

// ── 4. scrypt ──
const hash = hashAccessCode("123456");
ok(hash.startsWith("scrypt$1$"), "özet biçimi scrypt$1$");
ok(hash !== hashAccessCode("123456"), "aynı kod farklı tuzla farklı özet");
ok(verifyAccessCode("123456", hash), "doğru kod doğrulanır");
ok(!verifyAccessCode("123457", hash), "yanlış kod reddedilir");
ok(!verifyAccessCode("123456", null), "özet yoksa reddedilir");
ok(!verifyAccessCode("123456", "scrypt$1$bozuk"), "bozuk özet reddedilir");
ok(!verifyAccessCode("123456", "bcrypt$x$y"), "bilinmeyen biçim reddedilir");
let threw = false;
try { hashAccessCode("12345"); } catch { threw = true; }
ok(threw, "geçersiz koda özet üretilmez");

// ── 5. erişim çerezi ──
const prevSecret = process.env.SESSION_SECRET;
const prevKey = process.env.DATA_ENCRYPTION_KEY;
process.env.SESSION_SECRET = "test-secret-1";
const exp = new Date(now.getTime() + 3600_000);
const cookie = issueShareAccessCookie(token, exp);
ok(!!cookie && cookie.includes("."), "çerez üretilir");
ok(verifyShareAccessCookie(cookie, token, exp, now), "geçerli çerez doğrulanır");
ok(!verifyShareAccessCookie(cookie, token + "x", exp, now), "farklı token reddedilir");
ok(!verifyShareAccessCookie(cookie, token, new Date(exp.getTime() + 1), now), "farklı sona erme reddedilir");
ok(!verifyShareAccessCookie(cookie && cookie.slice(0, -2) + "xx", token, exp, now), "kurcalanmış imza reddedilir");
ok(!verifyShareAccessCookie(cookie, token, exp, new Date(exp.getTime() + 1)), "süresi dolmuş bağlantıda çerez geçersiz");
ok(!verifyShareAccessCookie("", token, exp, now) && !verifyShareAccessCookie(null, token, exp, now), "boş çerez reddedilir");

process.env.SESSION_SECRET = "test-secret-2";
ok(!verifyShareAccessCookie(cookie, token, exp, now), "farklı gizli anahtarla imza geçersiz");
process.env.SESSION_SECRET = "";

if (prevSecret === undefined) delete process.env.SESSION_SECRET; else process.env.SESSION_SECRET = prevSecret;
if (prevKey === undefined) delete process.env.DATA_ENCRYPTION_KEY; else process.env.DATA_ENCRYPTION_KEY = prevKey;

// ── 6. uçların kapıyı gerçekten kullandığı (kaynak değişmezi) ──
import { readFileSync } from "node:fs";
import { join } from "node:path";
const src = (p: string) => readFileSync(join(process.cwd(), p), "utf8");
const page = src("src/app/paylas/[token]/page.tsx");
ok(page.includes("shareGate(") && page.includes("ShareUnlock"), "paylaşım sayfası kapıyı ve açma ekranını kullanır");
const imageRoute = src("src/app/api/share/[token]/image/[n]/route.ts");
ok(imageRoute.includes("shareGate(") && imageRoute.includes("shareAccessCookieName"), "kare ucu kodlu bağlantıda çerez ister");
const jsonRoute = src("src/app/api/share/[token]/route.ts");
ok(jsonRoute.includes("shareGate("), "JSON paylaşım ucu kapıyı kullanır");
const unlock = src("src/app/api/shares/[token]/unlock/route.ts");
ok(unlock.includes("verifyShareCode(") && unlock.includes("issueShareAccessCookie(") && unlock.includes("httpOnly: true"),
  "açma ucu kodu doğrular ve HttpOnly çerez yazar");
const createRoute = src("src/app/api/shares/route.ts");
ok(createRoute.includes("hashAccessCode(") && createRoute.includes("accessCodeError("), "oluşturma ucu kodu özetler, düz metni saklamaz");

if (failed) {
  console.error(`\n${failed} paylaşım erişimi testi başarısız.`);
  process.exit(1);
}
console.log("\nTüm paylaşım erişimi testleri geçti.");
