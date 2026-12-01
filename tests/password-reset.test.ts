/**
 * Parola sıfırlama ve parola değiştirme — w-auth.
 *
 * Kapsam: jeton üretimi/özeti, sabit zamanlı karşılaştırma, tek kullanımlık +
 * 30 dk ömür, parola politikası, bağlantı üretimi; ayrıca **sunucu
 * değişmezleri** (düz metin jeton saklanmaz, tüm oturumlar iptal edilir,
 * sıfırlama ucu yöneticiyle sınırlı, onay ucu oturumsuz erişilebilir).
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  MAX_PASSWORD, MIN_PASSWORD, RESET_TTL_MINUTES, TOKEN_BYTES, WEAK_PASSWORDS, hashToken, maskUsername,
  newResetToken, passwordPolicyError, resetLink, resetState, resetStateMessage, tokenHashMatches,
} from "../src/lib/passwordReset";

let failed = 0;
const ok = (cond: boolean, msg: string) => {
  if (cond) console.log(`PASS ${msg}`);
  else { failed++; console.error(`FAIL ${msg}`); }
};
const eq = (a: unknown, b: unknown, msg: string) =>
  ok(JSON.stringify(a) === JSON.stringify(b), `${msg} (beklenen ${JSON.stringify(b)}, gelen ${JSON.stringify(a)})`);

const root = join(__dirname, "..");
const read = (p: string) => readFileSync(join(root, p), "utf8");

// ── Jeton ──────────────────────────────────────────────────────────────────
const t = newResetToken();
ok(/^[A-Za-z0-9_-]+$/.test(t.token), "jeton base64url");
ok(t.token.length >= 40, "jeton en az 40 karakter (256 bit)");
ok(/^[0-9a-f]{64}$/.test(t.hash), "özet SHA-256 hex");
eq(t.hash, hashToken(t.token), "özet jetondan türetilir");
ok(!t.hash.includes(t.token), "özet düz metni içermez");
eq(TOKEN_BYTES, 32, "jeton 32 bayt");
eq(RESET_TTL_MINUTES, 30, "ömür 30 dakika");
ok(newResetToken().token !== t.token, "jetonlar tekrar etmez");

eq(tokenHashMatches(t.token, t.hash), true, "doğru jeton eşleşir");
eq(tokenHashMatches(t.token + "x", t.hash), false, "bozuk jeton eşleşmez");
eq(tokenHashMatches("", ""), false, "boş değerler eşleşmez");
eq(tokenHashMatches(t.token, ""), false, "boş özet eşleşmez");

// ── Durum ──────────────────────────────────────────────────────────────────
const now = Date.parse("2026-05-05T12:00:00Z");
eq(resetState({ expiresAt: new Date(now + 60_000) }, now), "gecerli", "gelecekteki jeton geçerli");
eq(resetState({ expiresAt: new Date(now - 1) }, now), "suresi-dolmus", "geçmiş jeton süresi dolmuş");
eq(resetState({ expiresAt: new Date(now + 60_000), usedAt: new Date(now - 1) }, now), "kullanilmis", "kullanılmış jeton reddedilir");
eq(resetState({ expiresAt: "bozuk" }, now), "suresi-dolmus", "bozuk tarih güvenli tarafa düşer");
ok(resetStateMessage("kullanilmis").includes("daha önce kullanılmış"), "kullanılmış jeton mesajı");
ok(resetStateMessage("suresi-dolmus").includes("30 dakika"), "süre mesajı 30 dakikayı yazar");
eq(resetStateMessage("gecerli"), "", "geçerli jeton için mesaj yok");

// ── Parola politikası ──────────────────────────────────────────────────────
eq(MIN_PASSWORD, 12, "asgari uzunluk 12");
ok(passwordPolicyError("Kisa1!") !== null, "kısa parola reddedilir");
ok(passwordPolicyError("aysekaya1234") !== null, "yalnız küçük harf + rakam reddedilir (2 sınıf)");
ok(passwordPolicyError("AyseKaya1234!") === null, "12+ karakter üç sınıf kabul");
ok(passwordPolicyError("AyseKaya1234!", "ayse.kaya")?.includes("kullanıcı adını") === true, "kullanıcı adını içeren parola reddedilir");
ok(passwordPolicyError("parola123456") !== null, "yaygın parola listesi uygulanır");
ok(WEAK_PASSWORDS.includes("atikviewer"), "zayıf parola listesi ürün adını içerir");
ok(passwordPolicyError("A".repeat(MAX_PASSWORD + 1))?.includes("en fazla") === true, "aşırı uzun parola reddedilir");
ok(passwordPolicyError("aaaaaaaaaaaaaaaa")?.includes("tekrarı") === true, "tek karakter tekrarı reddedilir");
ok(passwordPolicyError("AyseKaya1234!", "AYSEKAYA")?.includes("kullanıcı adını") === true, "kullanıcı adı büyük/küçük duyarsız");

// ── Bağlantı ve maske ──────────────────────────────────────────────────────
eq(resetLink("https://atik.example/", "abc+/="), "https://atik.example/sifre-sifirla?token=abc%2B%2F%3D", "bağlantı tekilleştirilir ve kodlanır");
eq(resetLink("https://atik.example", "t"), "https://atik.example/sifre-sifirla?token=t", "sondaki / yoksa da çalışır");
eq(maskUsername("ayse.yilmaz"), "a***z", "kullanıcı adı denetim için maskelenir");
eq(maskUsername("ab"), "***", "kısa ad tamamen maskelenir");
eq(maskUsername(""), "***", "boş ad maskelenir");

// ── Şema / DB katmanı ──────────────────────────────────────────────────────
const schema = read("src/db/schema.ts");
ok(schema.includes('pgTable("password_reset_tokens"'), "jeton tablosu tanımlı");
ok(schema.includes('tokenHash: text("token_hash")'), "yalnız jeton özeti saklanır");
const resetSchemaBlock = schema.slice(schema.indexOf("password_reset_tokens"), schema.indexOf("password_reset_tokens") + 900);
ok(!/\btoken:\s*text/.test(resetSchemaBlock), "düz metin jeton sütunu YOK");
ok(schema.includes("expires_at") && schema.includes("used_at"), "ömür ve kullanım zamanı tutulur");
ok(schema.includes('onDelete: "cascade"'), "kullanıcı silinince jetonlar da gider");

const repo = read("src/lib/server/passwordResetRepo.ts");
ok(repo.includes("tokenHashMatches"), "jeton sabit zamanlı karşılaştırılır");
ok(repo.includes("isNull(passwordResetTokens.usedAt)"), "tüketim tek kullanımlık (used_at IS NULL)");
ok(repo.includes("revokeAllForUser(acc.id)"), "sıfırlamada tüm oturumlar iptal edilir");
ok(repo.includes("auth.password_reset_issued") && repo.includes("auth.password_reset"), "üretim ve kullanım denetime yazılır");
ok(repo.includes("passwordPolicyError"), "sıfırlama parola politikasından geçer");
ok(repo.includes("token") && !repo.includes("console.log"), "jeton loglanmaz");

// ── Uçlar ──────────────────────────────────────────────────────────────────
const adminRoute = read("src/app/api/admin/users/[id]/reset-link/route.ts");
ok(adminRoute.includes('authorize(req, ["yonetici"])'), "bağlantı üretimi yalnız yöneticiye açık");
ok(adminRoute.includes("resetLink("), "bağlantı yardımcıdan üretilir");
const confirmRoute = read("src/app/api/auth/password-reset/confirm/route.ts");
ok(confirmRoute.includes("completeReset(token, password)"), "onay ucu jetonu DB katmanına verir");
ok(confirmRoute.includes("passwordPolicyError"), "onay ucu politikayı önceden denetler");
ok(!confirmRoute.includes("rows") && !confirmRoute.includes("patientId"), "yanıt kullanıcı/hasta listesi sızdırmaz");
const checkRoute = read("src/app/api/auth/password-reset/check/route.ts");
ok(checkRoute.includes("checkResetToken"), "durum ucu yalnız jeton durumunu döndürür");
const profileRoute = read("src/app/api/profile/password/route.ts");
ok(profileRoute.includes("authenticate(acc.username, current)"), "kendi parolası için mevcut parola doğrulanır");
ok(profileRoute.includes("revokeAllForUser(acc.id, sid)"), "kendi parolasında diğer oturumlar iptal, mevcut oturum korunur");
ok(profileRoute.includes("auth.password_change"), "parola değişimi denetime yazılır");
ok(profileRoute.includes("ldapDn"), "dizin hesabında yerel parola reddedilir");

const proxy = read("src/proxy.ts");
for (const p of ["/api/auth/password-reset/check", "/api/auth/password-reset/confirm", "/sifre-sifirla"]) {
  ok(proxy.includes(`"${p}"`), `${p} oturumsuz erişilebilir (jetonla gelen kullanıcı)`);
}
ok(!proxy.includes('"/api/admin/users"'), "yönetici uçları public değil");

const page = read("src/app/sifre-sifirla/page.tsx");
ok(page.includes("PasswordResetForm"), "sıfırlama sayfası formu çizer");
const form = read("src/components/PasswordResetForm.tsx");
ok(form.includes("password-reset/check"), "form jetonu önce doğrular");
ok(form.includes("Yöneticinizden"), "jeton yoksa e-postayla gönderildi YALANI yerine yöneticiye yönlendirir");
ok(!form.includes("e-posta gönderildi"), "uydurma gönderim mesajı yok");

if (failed > 0) { console.error(`\n${failed} test başarısız`); process.exit(1); }
console.log("\nTüm parola testleri geçti");
