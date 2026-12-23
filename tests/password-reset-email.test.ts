/**
 * Kendi kendine parola sıfırlama (e-posta + SMTP) testleri — w-auth.
 *
 * Ağ gerekmez: e-posta doğrulama/maskeleme/özet, talep kararı, SMTP protokol
 * konuşması (sahte taşıma), yapılandırma doğrulaması ve IP hız sınırı saf
 * fonksiyonlarla sınanır. Uç/köprü dosyalarının değişmezleri kaynak metninden
 * denetlenir (numaralandırma koruması, maskeleme, "gönderildi" yalanı yok).
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  EMAIL_MAX_LENGTH, GENERIC_RESET_MESSAGE, RESET_MAX_PER_HOUR_IP, RESET_MAX_PER_HOUR_USER,
  buildResetMail, decideResetRequest, emailHash, emailHashStrength, isValidEmail, maskEmail,
  normalizeEmail, withinHour,
} from "../src/lib/emailIdentity";
import {
  parseSmtpConfig, runSmtpSession, smtpData, validateMail,
  type SmtpConfig, type SmtpMail, type SmtpTransport,
} from "../src/lib/server/smtp";
import { getRecentByIp, hitIp, resetIpLimiter, IP_HOURLY_LIMIT } from "../src/lib/server/resetRateRepo";

let failed = 0;
const ok = (cond: boolean, msg: string) => {
  if (cond) console.log(`PASS ${msg}`);
  else { failed++; console.error(`FAIL ${msg}`); }
};
const eq = (a: unknown, b: unknown, msg: string) =>
  ok(JSON.stringify(a) === JSON.stringify(b), `${msg} (beklenen ${JSON.stringify(b)}, gelen ${JSON.stringify(a)})`);

const root = join(__dirname, "..");
const read = (p: string) => readFileSync(join(root, p), "utf8");

// ── e-posta biçimi ─────────────────────────────────────────────────────────
ok(isValidEmail("ayse.kaya@hastane.gov.tr"), "kurumsal adres geçerli");
ok(isValidEmail("a@b.co"), "en kısa adres geçerli");
ok(isValidEmail("ad+etiket@alt.ornek.com"), "artı etiketi ve alt alan adı geçerli");
ok(isValidEmail("  ad@ornek.com  "), "kırpılmış adres geçerli");
ok(!isValidEmail(""), "boş adres reddedilir");
ok(!isValidEmail("adsoyad"), "at işareti yok");
ok(!isValidEmail("a@b@c.com"), "iki at işareti");
ok(!isValidEmail("ad soyad@ornek.com"), "boşluk reddedilir");
ok(!isValidEmail("ad@ornek"), "TLD yok");
ok(!isValidEmail("ad@ornek.c"), "tek harfli TLD reddedilir");
ok(!isValidEmail("ad@-ornek.com"), "etiket tireyle başlayamaz");
ok(!isValidEmail("ad@ornek-.com"), "etiket tireyle bitemez");
ok(!isValidEmail(".ad@ornek.com"), "yerel kısım noktayla başlayamaz");
ok(!isValidEmail("ad.@ornek.com"), "yerel kısım noktayla bitemez");
ok(!isValidEmail("ad..soyad@ornek.com"), "çift nokta reddedilir");
ok(!isValidEmail("ad@ornek..com"), "boş etiket reddedilir");
ok(!isValidEmail("ad@ornek.com\r\nBcc: x@y.z"), "CRLF enjeksiyonu reddedilir");
ok(!isValidEmail("ad@ornek.com,Bcc:x@y.z"), "virgülle liste enjeksiyonu reddedilir");
ok(!isValidEmail("Ayşe <ad@ornek.com>"), "görünen ad biçimi reddedilir");
ok(!isValidEmail("ad@örn example.com"), "ASCII dışı/boşluklu alan adı reddedilir");
ok(!isValidEmail(`${"a".repeat(65)}@ornek.com`), "64 karakterden uzun yerel kısım reddedilir");
ok(!isValidEmail(`ad@${"a".repeat(EmailDomainLimit())}.com`), "aşırı uzun alan adı reddedilir");
ok(!isValidEmail(`ad@${"a".repeat(64)}.com`), "63 karakterden uzun etiket reddedilir");
ok(!isValidEmail(`${"a".repeat(EMAIL_MAX_LENGTH)}@ornek.com`), "254 karakter sınırı uygulanır");
function EmailDomainLimit() { return 250; }

eq(normalizeEmail("  Ayse.Kaya@Hastane.GOV.tr "), "ayse.kaya@hastane.gov.tr", "normalizasyon küçük harfe indirir");
eq(maskEmail("ayse.yilmaz@hastane.gov.tr"), "a***z@hastane.gov.tr", "e-posta maskelenir");
eq(maskEmail("ab@x.com"), "***@x.com", "kısa yerel kısım tamamen maskelenir");
eq(maskEmail("bozuk"), "***", "atarsız değer maskelenir");

// ── hash ───────────────────────────────────────────────────────────────────
const h1 = emailHash("Ayse.Kaya@Hastane.gov.tr", "pepper-1234567890");
eq(h1, emailHash("  ayse.kaya@hastane.gov.tr ", "pepper-1234567890"), "hash normalizasyona duyarlı değil");
ok(h1 !== emailHash("ayse.kaya@hastane.gov.tr", "baska-pepper-123456"), "pepper hash'i değiştirir");
eq(h1.length, 64, "hash SHA-256 hex");
eq(emailHashStrength("kisa"), "zayif", "kısa pepper zayıf");
eq(emailHashStrength("0123456789abcdef"), "guclu", "16+ karakter pepper güçlü");

// ── e-posta içeriği ────────────────────────────────────────────────────────
const mail = buildResetMail({ username: "ayse.kaya", link: "https://pacs.local/sifre-sifirla?token=abc", expiresMinutes: 30 });
eq(mail.subject, "ATIKVIEWER — parola sıfırlama", "konu sabit");
ok(mail.text.includes("https://pacs.local/sifre-sifirla?token=abc"), "bağlantı gövdede");
ok(mail.text.includes("ayse.kaya"), "kullanıcı adı gövdede");
ok(mail.text.includes("30 dakika"), "süre yazılır");
ok(mail.text.includes("tek kullanımlıktır"), "tek kullanım uyarısı");
ok(mail.text.includes("oturumların tümü kapatılır"), "oturum iptali bildirilir");
ok(!/Hasta adı|Hasta no|PatientName|StudyInstanceUID|protokol adı/i.test(mail.text), "ileti PHI taşımaz");
const mail2 = buildResetMail({ username: "", link: "https://x/y", appName: "Kurum RIS" });
ok(mail2.text.includes("Kurum RIS"), "uygulama adı özelleştirilebilir");
ok(mail2.text.includes("30 dakika"), "varsayılan süre 30 dakika");
ok(!buildResetMail({ username: "a", link: "" }).text.includes("null"), "boş bağlantı null yazmaz");

// ── talep kararı ───────────────────────────────────────────────────────────
const base = { smtpReady: true, userFound: true, emailOnFile: true, recentUserRequests: 0, recentIpRequests: 0 };
const send = decideResetRequest(base);
eq(send.action, "send", "hazır kurulumda gönderim");
eq(send.httpStatus, 200, "gönderim 200");
eq(send.message, GENERIC_RESET_MESSAGE, "kullanıcı mesajı genel");
const noSmtp = decideResetRequest({ ...base, smtpReady: false });
eq(noSmtp.action, "unavailable", "SMTP yoksa gönderim yok");
eq(noSmtp.httpStatus, 503, "SMTP yoksa 503");
ok(noSmtp.message.includes("yapılandırılmadı"), "SMTP yokluğu dürüstçe yazılır");
ok(!noSmtp.message.includes("gönderildi"), "'gönderildi' denmez");
const noLink = decideResetRequest({ ...base, linkReady: false });
eq([noLink.httpStatus, noLink.reason], [503, "app-url-yok"], "dış adres bilinmiyorsa e-posta gönderilmez");
ok(noLink.message.includes("APP_URL"), "eksik ayar adıyla söylenir");
const noUser = decideResetRequest({ ...base, userFound: false });
eq(noUser.action, "silent", "kullanıcı yoksa sessiz");
eq(noUser.message, GENERIC_RESET_MESSAGE, "kullanıcı yoksa da aynı mesaj");
eq(noUser.httpStatus, 200, "kullanıcı yoksa 200 (numaralandırma yok)");
const noEmail = decideResetRequest({ ...base, emailOnFile: false });
eq(noEmail.action, "silent", "adres yoksa sessiz");
eq(noEmail.message, noUser.message, "adres yok ile kullanıcı yok aynı yanıt");
const ipLimit = decideResetRequest({ ...base, recentIpRequests: RESET_MAX_PER_HOUR_IP });
eq(ipLimit.action, "rate-limited", "IP sınırı uygulanır");
eq(ipLimit.httpStatus, 429, "IP sınırı 429");
eq(ipLimit.retryAfterSec, 900, "yeniden deneme süresi bildirilir");
const userLimit = decideResetRequest({ ...base, recentUserRequests: RESET_MAX_PER_HOUR_USER });
eq([userLimit.action, userLimit.reason], ["silent", "kullanici-siniri"], "kullanıcı sınırı uygulanır");
eq([userLimit.httpStatus, userLimit.message, userLimit.retryAfterSec], [noUser.httpStatus, noUser.message, undefined], "sınır dolu yanıtı hesap yok yanıtıyla aynıdır");
eq(decideResetRequest({ ...base, userFound: false, recentUserRequests: 99 }).action, "silent", "kullanıcı yoksa kullanıcı sayacı bakılmaz");
eq(decideResetRequest({ ...base, recentIpRequests: RESET_MAX_PER_HOUR_IP - 1 }).action, "send", "sınırın altı gönderir");
eq(RESET_MAX_PER_HOUR_USER, 3, "kullanıcı saatlik sınırı 3");
eq(RESET_MAX_PER_HOUR_IP, 10, "IP saatlik sınırı 10");
const now = Date.parse("2026-01-01T12:00:00Z");
eq(withinHour([new Date(now - 1000), new Date(now - 3_500_000), new Date(now - 4_000_000)], now), 2, "yalnız son saat sayılır");
eq(withinHour(["bozuk", new Date(now + 10_000)], now), 1, "bozuk tarih yok sayılır, gelecek toleranslı");

// ── SMTP yapılandırması ────────────────────────────────────────────────────
const empty = parseSmtpConfig({});
eq(empty.ok, false, "host yoksa yapılandırılmadı");
if (!empty.ok) eq(empty.kind, "yapilandirilmadi", "yapılandırılmadı türü");
const happy = parseSmtpConfig({ SMTP_HOST: "mail.kurum.local", SMTP_FROM: "noreply@kurum.local" });
ok(happy.ok, "host + from yeterli");
if (happy.ok) {
  eq(happy.config.port, 587, "varsayılan port 587");
  eq(happy.config.starttls, true, "587'de varsayılan STARTTLS");
  eq(happy.config.secure, false, "587'de doğrudan TLS kapalı");
}
const s465 = parseSmtpConfig({ SMTP_HOST: "mail.kurum.local", SMTP_FROM: "noreply@kurum.local", SMTP_PORT: "465" });
if (s465.ok) {
  eq(s465.config.secure, true, "465'te varsayılan doğrudan TLS");
  eq(s465.config.starttls, false, "465'te STARTTLS kapalı");
}
const errOf = (r: ReturnType<typeof parseSmtpConfig>): string => (r.ok ? "" : "error" in r ? r.error : r.missing.join(","));
const both = parseSmtpConfig({ SMTP_HOST: "m.local", SMTP_FROM: "a@b.co", SMTP_SECURE: "1", SMTP_STARTTLS: "1" });
ok(!both.ok && both.kind === "gecersiz" && errOf(both).includes("birlikte"), "secure + starttls çelişkisi reddedilir");
const halfAuth = parseSmtpConfig({ SMTP_HOST: "m.local", SMTP_FROM: "a@b.co", SMTP_USER: "u" });
ok(!halfAuth.ok && halfAuth.kind === "gecersiz" && errOf(halfAuth).includes("SMTP_PASS"), "yarım kimlik reddedilir");
const halfAuth2 = parseSmtpConfig({ SMTP_HOST: "m.local", SMTP_FROM: "a@b.co", SMTP_PASS: "p" });
ok(!halfAuth2.ok && errOf(halfAuth2).includes("SMTP_USER"), "parolasız kullanıcı adı reddedilir");
const badFrom = parseSmtpConfig({ SMTP_HOST: "m.local", SMTP_FROM: "noreply" });
ok(!badFrom.ok && errOf(badFrom).includes("SMTP_FROM"), "geçersiz gönderen reddedilir");
const noFrom = parseSmtpConfig({ SMTP_HOST: "m.local" });
ok(!noFrom.ok && errOf(noFrom).includes("SMTP_FROM"), "gönderen zorunlu");
const badPort = parseSmtpConfig({ SMTP_HOST: "m.local", SMTP_FROM: "a@b.co", SMTP_PORT: "70000" });
ok(!badPort.ok && errOf(badPort).includes("PORT"), "geçersiz port reddedilir");
const badTimeout = parseSmtpConfig({ SMTP_HOST: "m.local", SMTP_FROM: "a@b.co", SMTP_TIMEOUT_MS: "10" });
ok(!badTimeout.ok, "aşırı kısa zaman aşımı reddedilir");
const badHost = parseSmtpConfig({ SMTP_HOST: "evil; rm -rf /", SMTP_FROM: "a@b.co" });
ok(!badHost.ok, "host enjeksiyonu reddedilir");

// ── SMTP ileti/veri ────────────────────────────────────────────────────────
ok(validateMail({ to: "a@b.co", subject: "s", text: "g" }) === null, "geçerli ileti kabul");
ok(!!validateMail({ to: "bozuk", subject: "s", text: "g" }), "geçersiz alıcı reddedilir");
ok(!!validateMail({ to: "a@b.co", subject: "s\r\nBcc: x@y.z", text: "g" }), "konu enjeksiyonu reddedilir");
ok(!!validateMail({ to: "a@b.co", subject: "", text: "g" }), "boş konu reddedilir");
ok(!!validateMail({ to: "a@b.co", subject: "s", text: "   " }), "boş gövde reddedilir");
ok(!!validateMail({ to: "a@b.co", subject: "s", text: "x".repeat(100_001) }), "aşırı gövde reddedilir");
eq(smtpData("merhaba"), "merhaba\r\n.", "DATA sonlandırıcı eklenir");
eq(smtpData(".gizli\nsatir"), "..gizli\r\nsatir\r\n.", "satır başı nokta kaçırılır");
eq(smtpData("a\r\nb\rc"), "a\r\nb\r\nc\r\n.", "CRLF normalize edilir");

// ── SMTP oturumu (sahte taşıma) ────────────────────────────────────────────
interface FakeOptions { replies: string[]; failUpgrade?: boolean; noUpgrade?: boolean; throwAt?: number }
function fakeTransport(opts: FakeOptions): { transport: SmtpTransport; commands: string[]; upgrades: number } {
  let i = 0;
  let writes = 0;
  const state = { commands: [] as string[], upgrades: 0 };
  const transport: SmtpTransport = {
    readLine: async () => {
      const r = opts.replies[i++];
      if (r === undefined) throw new Error("yanıt tükendi");
      return r;
    },
    writeLine: async (line: string) => {
      state.commands.push(line);
      writes++;
      if (opts.throwAt !== undefined && writes === opts.throwAt) throw new Error("soket hatası");
    },
    close: () => {},
  };
  if (!opts.noUpgrade) {
    transport.upgradeTls = async () => {
      if (opts.failUpgrade) throw new Error("TLS el sıkışması başarısız");
      state.upgrades++;
    };
  }
  return { transport, get commands() { return state.commands; }, get upgrades() { return state.upgrades; } };
}

const cfgBase: SmtpConfig = {
  host: "mail.local", port: 587, secure: false, starttls: false, user: "", pass: "", from: "noreply@kurum.local", timeoutMs: 5000,
};
const simpleMail: SmtpMail = { to: "ayse.kaya@kurum.local", subject: "s", text: "merhaba" };

// tsx CJS modunda top-level await yok: SMTP oturumları async fonksiyonda.
async function main(): Promise<void> {

const plain = fakeTransport({ replies: ["220 mail.local ESMTP", "250 ok", "250 2.1.0", "250 2.1.5", "354 go", "250 queued", "221 bye"] });
const resPlain = await runSmtpSession({ ...cfgBase }, simpleMail, plain.transport);
eq(resPlain.ok, true, "kimliksiz düz SMTP akışı başarılı");
eq(plain.commands[0], "EHLO atikviewer.local", "EHLO ile başlar");
eq(plain.commands[1], "MAIL FROM:<noreply@kurum.local>", "MAIL FROM gönderen adresi");
eq(plain.commands[2], "RCPT TO:<ayse.kaya@kurum.local>", "RCPT TO alıcı");
eq(plain.commands[3], "DATA", "DATA komutu");
ok(plain.commands[4].includes("Subject: s"), "başlıklar gövdeyle birlikte gider");
ok(plain.commands[4].includes("Auto-Submitted: auto-generated"), "otomatik ileti işaretlenir");
eq(plain.commands[5], "QUIT", "QUIT ile kapanır");

const withAuth = fakeTransport({
  replies: ["220 ok", "250 ok", "334 VXNlcm5hbWU6", "334 UGFzc3dvcmQ6", "235 ok", "250 ok", "250 ok", "354 go", "250 queued", "221 bye"],
  noUpgrade: true,
});
const resAuth = await runSmtpSession({ ...cfgBase, user: "u", pass: "p" }, simpleMail, withAuth.transport);
eq(resAuth.ok, true, "AUTH LOGIN akışı başarılı");
eq(withAuth.commands[1], "AUTH LOGIN", "AUTH LOGIN istenir");
eq(withAuth.commands[2], Buffer.from("u").toString("base64"), "kullanıcı base64 kodlanır");
eq(withAuth.commands[3], Buffer.from("p").toString("base64"), "parola base64 kodlanır");

const tls = fakeTransport({
  replies: ["220 ok", "250 ok", "220 go", "250 ok", "250 ok", "250 ok", "354 go", "250 queued", "221 bye"],
});
const resTls = await runSmtpSession({ ...cfgBase, starttls: true }, simpleMail, tls.transport);
eq(resTls.ok, true, "STARTTLS akışı başarılı");
eq(tls.upgrades, 1, "TLS yükseltmesi bir kez yapılır");
eq(tls.commands[1], "STARTTLS", "STARTTLS komutu gönderilir");
eq(tls.commands[2], "EHLO atikviewer.local", "yükseltmeden sonra EHLO tekrarlanır");

const badGreet = fakeTransport({ replies: ["554 reddedildi"], noUpgrade: true });
const resBadGreet = await runSmtpSession(cfgBase, simpleMail, badGreet.transport);
ok(!resBadGreet.ok && resBadGreet.stage === "selamlasma", "bozuk karşılama selamlaşma aşamasında raporlanır");
eq(!resBadGreet.ok ? resBadGreet.code : null, 554, "durum kodu korunur");

const badRcpt = fakeTransport({ replies: ["220 ok", "250 ok", "250 ok", "550 mailbox unavailable"], noUpgrade: true });
const resBadRcpt = await runSmtpSession(cfgBase, simpleMail, badRcpt.transport);
ok(!resBadRcpt.ok && resBadRcpt.stage === "rcpt", "alıcı reddi rcpt aşamasında");
eq(!resBadRcpt.ok ? resBadRcpt.code : null, 550, "RCPT kodu korunur");
ok(!resBadRcpt.ok ? resBadRcpt.error.includes("550") : false, "hata metni kodu taşır");

const noUpgrade = fakeTransport({ replies: ["220 ok", "250 ok", "220 go"], noUpgrade: true });
const resNoUpgrade = await runSmtpSession({ ...cfgBase, starttls: true }, simpleMail, noUpgrade.transport);
ok(!resNoUpgrade.ok && resNoUpgrade.stage === "starttls", "TLS desteklenmiyorsa STARTTLS aşamasında durur");

const authFail = fakeTransport({ replies: ["220 ok", "250 ok", "334 x", "334 y", "535 bad credentials"], noUpgrade: true });
const resAuthFail = await runSmtpSession({ ...cfgBase, user: "u", pass: "p" }, simpleMail, authFail.transport);
ok(!resAuthFail.ok && resAuthFail.stage === "auth", "kimlik reddi auth aşamasında");
eq(!resAuthFail.ok ? resAuthFail.code : null, 535, "AUTH kodu korunur");

const badMail = fakeTransport({ replies: ["220 ok"], noUpgrade: true });
const resBadMail = await runSmtpSession(cfgBase, { to: "bozuk", subject: "s", text: "g" }, badMail.transport);
ok(!resBadMail.ok && resBadMail.stage === "mail", "geçersiz alıcı oturum açmadan reddedilir");
eq(badMail.commands.length, 0, "geçersiz ileti için hiç komut yazılmaz");

const socketError = fakeTransport({ replies: ["220 ok", "250 ok", "250 ok", "250 ok", "354 go"], noUpgrade: true, throwAt: 5 });
const resSocket = await runSmtpSession(cfgBase, simpleMail, socketError.transport);
ok(!resSocket.ok && resSocket.stage === "baglanti", "soket hatası bağlantı aşamasında raporlanır");

const conflict = fakeTransport({ replies: ["220 ok"], noUpgrade: true });
const resConflict = await runSmtpSession({ ...cfgBase, secure: true, starttls: true }, simpleMail, conflict.transport);
ok(!resConflict.ok && resConflict.stage === "starttls", "çelişkili TLS yapılandırması oturum açmaz");
eq(conflict.commands.length, 0, "çelişkide komut yazılmaz");

// ── IP hız sınırı ──────────────────────────────────────────────────────────
resetIpLimiter();
const t0 = Date.parse("2026-01-01T00:00:00Z");
eq(hitIp("10.0.0.1", t0), 1, "ilk istek sayılır");
eq(hitIp("10.0.0.1", t0 + 1000), 2, "ikinci istek sayılır");
eq(getRecentByIp("10.0.0.1", t0 + 2000), 2, "okuma sayacı artırmaz");
eq(getRecentByIp("10.0.0.1", t0 + 3_600_001), 1, "pencere dışına çıkan kayıt düşer (t0 kaydı)");
eq(hitIp("10.0.0.1", t0 + 3_600_002), 2, "pencere kayan pencere olarak daralır");
eq([hitIp("", t0), hitIp("", t0)], [0, 0], "IP bilinmiyorsa ortak sayaç yoktur (biri herkesi kilitleyemez)");
eq(IP_HOURLY_LIMIT, RESET_MAX_PER_HOUR_IP, "sınır sabiti karar modülüyle aynı");
resetIpLimiter();
eq(getRecentByIp("10.0.0.1", t0), 0, "limiter sıfırlanabilir");

// ── kaynak değişmezleri ────────────────────────────────────────────────────
const route = read("src/app/api/auth/password-reset/request/route.ts");
ok(!route.includes("authorize("), "talep ucu oturum istemez (jetonsuz kullanıcı)");
ok(route.includes("requestPasswordReset"), "uç orkestrasyona delege eder");
ok(route.includes("Retry-After"), "hız sınırında Retry-After yazılır");
ok(route.includes("no-store"), "yanıt önbelleğe alınmaz");
ok(!route.includes("delivered") && route.includes("after(out.deliver)"), "uç gönderim durumunu sızdırmaz; ileti yanıttan sonra gider");
ok(route.includes("clientIp(req)") && !route.includes("x-forwarded-for"), "IP yalnız güvenilir vekil başlığından okunur");
ok(route.includes("maskeli") || route.includes("Hasta/çalışma bilgisi alınmaz"), "uç veri sınırını yazar");

const orch = read("src/lib/server/resetByEmail.ts");
ok(orch.includes("decideResetRequest"), "karar saf modülden gelir");
ok(orch.includes("maskEmail") && orch.includes("email: masked"), "denetim adresi maskeli yazar");
ok(!orch.includes("console.log"), "jeton/adres konsola yazılmaz");
ok(orch.includes("auth.password_reset_requested") && orch.includes("auth.password_reset_delivery_failed"), "talep ve gönderim hatası denetime yazılır");
ok(orch.includes("smtpConfigFromEnv"), "SMTP yapılandırması ortamdan okunur");
ok(orch.includes("süreç içi"), "IP sınırının süreç içi olduğu yazılır");

const repo = read("src/lib/server/emailIdentityRepo.ts");
ok(repo.includes("encryptText") && repo.includes("emailCipher"), "adres şifreli saklanır");
ok(repo.includes("ADD COLUMN IF NOT EXISTS email_hash"), "kolonlar çalışma anında eklenir");
ok(repo.includes("emailHashWithPepper"), "arama pepper'lı hash üzerinden");
ok(!/console\.(log|error)\(.*email/i.test(repo), "adres loglanmaz");

const schema = read("src/db/schema.ts");
ok(schema.includes('emailCipher: text("email_cipher")') && schema.includes('emailHash: text("email_hash")'), "şemada e-posta kolonları var");

const proxy = read("src/proxy.ts");
ok(proxy.includes('"/api/auth/password-reset/request"'), "talep yolu erişim kapısından muaf");

const api = read("src/app/api/users/route.ts");
ok(api.includes("setUserEmail") && api.includes("getUserEmail"), "yönetici e-posta atar/okur");
ok(api.includes("maskEmail"), "liste maskeli adres döndürür");
ok(!api.includes("emailCipher"), "uç şifreli alanı dışarı vermez");
// Yalnız e-posta/üyelik gönderen istekte `set` boş kalır; boş update 500 üretirdi.
ok(api.includes("Object.keys(set).length > 0"), "boş güncelleme sorgusu atlanır (500 yerine başarı)");
ok(/if \(Object\.keys\(set\)\.length > 0\) \{\s*\n\s*await db\.update\(users\)\.set\(set\)/.test(api), "update yalnız alan varsa çalışır");

const panel = read("src/components/AdminPanel.tsx");
ok(panel.includes("emailMasked"), "yönetim listesi maskeli e-postayı gösterir");
ok(panel.includes("E-posta (isteğe bağlı, kendi kendine sıfırlama)"), "kullanıcı oluşturma formunda e-posta alanı");

const form = read("src/components/ResetRequestForm.tsx");
ok(form.includes("/api/auth/password-reset/request"), "form talebi gönderir");
ok(form.includes("kayıtlı olup olmadığını söylemez"), "form numaralandırma korumasını yazar");
ok(form.includes("yalan söylemez"), "form 'gönderildi' yalanı reddeder");
const pwForm = read("src/components/PasswordResetForm.tsx");
ok(pwForm.includes("ResetRequestForm") && pwForm.includes("if (!token)"), "jetonsuz ziyarette talep formu açılır");
const login = read("src/components/LoginForm.tsx");
ok(login.includes('href="/sifre-sifirla"'), "giriş ekranında 'Parolamı unuttum' bağlantısı");

const pkg = read("package.json");
ok(pkg.includes("test:password-reset-email"), "test betiği tanımlı");
ok(pkg.includes("npm run test:password-reset-email"), "test zincirine eklenmiş");

const docs = read("docs/PIYASA_EKSILERI_2026.md");
ok(docs.includes("SMTP") && docs.includes("sıfırlama"), "piyasa dokümanı SMTP akışını belgeler");

  if (failed > 0) { console.error(`\n${failed} test başarısız`); process.exitCode = 1; return; }
  console.log("\nTüm e-posta parola sıfırlama testleri geçti");
}

void main();
