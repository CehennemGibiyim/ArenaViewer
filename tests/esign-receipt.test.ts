/**
 * NES imza makbuzu doğrulama + uzun dönem delil (LTV) — r-esign.
 *
 * Kapsam: gerçek RSA/EC anahtarlarıyla üretilmiş JWS makbuzların doğrulanması,
 * içerik özeti bağı, `alg: none`/HS* reddi, süre/verici/alıcı denetimleri,
 * sertifika zinciri ve güvenilir kök doğrulaması, iptal bilgisinin dürüst
 * yorumu, delil özetinin kararlılığı ve uç/arayüz değişmezleri.
 *
 * Sertifika zinciri depoda tutulmaz: `tests/esignChain.ts` her koşuda `openssl`
 * ile geçici bir dizinde kök CA + "Test NES Signer" yaprağı üretir; `openssl`
 * yoksa zincir/iptal bölümü açıkça ATLANDI olarak raporlanır.
 */
import { generateKeyPairSync, sign as cryptoSign } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  MAX_CERTS, RECEIPT_ALGS, acceptableForQualified, canonicalJson, certValidAt, certificateFingerprint,
  chainProfileReasons, digestFromPayload, ekuAllowsDocumentSigning, keyFingerprint, normalizeEvidence,
  receiptKeyConfig, shortFingerprint, splitJws,
  verificationConfigured, verificationSummary, verifyReceipt, verifyStoredEvidence,
  type NesReceipt, type ReceiptKeyConfig,
} from "../src/lib/esignReceipt";
import { X509Certificate } from "node:crypto";
import { readdirSync } from "node:fs";
import { createTestChain } from "./esignChain";

let failed = 0;
const ok = (cond: boolean, msg: string) => {
  if (cond) console.log(`PASS ${msg}`);
  else { failed++; console.error(`FAIL ${msg}`); }
};
const eq = (a: unknown, b: unknown, msg: string) =>
  ok(JSON.stringify(a) === JSON.stringify(b), `${msg} (beklenen ${JSON.stringify(b)}, gelen ${JSON.stringify(a)})`);

const root = join(__dirname, "..");
const read = (p: string) => readFileSync(join(root, p), "utf8");

const NOW = Date.parse("2027-06-01T12:00:00Z"); // test sertifikaları 2026-11 → 2046-11 arası geçerli
const CONTENT = "a".repeat(64);

// ── anahtar malzemesi ──────────────────────────────────────────────────────
const rsa = generateKeyPairSync("rsa", { modulusLength: 2048 });
const rsaPubPem = rsa.publicKey.export({ type: "spki", format: "pem" }).toString();
const rsaPrivPem = rsa.privateKey.export({ type: "pkcs8", format: "pem" }).toString();
const otherRsa = generateKeyPairSync("rsa", { modulusLength: 2048 });
const otherPubPem = otherRsa.publicKey.export({ type: "spki", format: "pem" }).toString();
const ec = generateKeyPairSync("ec", { namedCurve: "P-256" });
const ecPubPem = ec.publicKey.export({ type: "spki", format: "pem" }).toString();
const ecPrivPem = ec.privateKey.export({ type: "pkcs8", format: "pem" }).toString();

// Sertifika zinciri depoda tutulmaz: her koşuda openssl ile üretilir.
const chain = createTestChain();
if (!chain) console.log("ATLANDI sertifika zinciri, iptal ve sertifika yardımcı testleri (openssl yok)");
const leafPem = chain?.leafPem ?? "";
const leafKeyPem = chain?.leafKeyPem ?? "";
const rootPem = chain?.rootPem ?? "";

const b64u = (b: Buffer | string) => Buffer.from(b).toString("base64url");

/** Test JWS üretir (RS* → PKCS#1 v1.5, ES* → IEEE P1363). */
function makeJws(payload: Record<string, unknown>, keyPem = rsaPrivPem, alg = "RS256", header: Record<string, unknown> = {}): string {
  const head = b64u(JSON.stringify({ alg, typ: "JWT", ...header }));
  const body = b64u(JSON.stringify(payload));
  const input = `${head}.${body}`;
  const sig = alg.startsWith("ES")
    ? cryptoSign("sha256", Buffer.from(input), { key: keyPem, dsaEncoding: "ieee-p1363" })
    : cryptoSign(alg === "RS384" ? "sha384" : "sha256", Buffer.from(input), keyPem);
  return `${input}.${b64u(sig)}`;
}

const payloadOk = (extra: Record<string, unknown> = {}) => ({
  iss: "nes.test", aud: "atikviewer", jti: "NES-REF-1",
  digest: CONTENT, iat: Math.floor(NOW / 1000) - 60, exp: Math.floor(NOW / 1000) + 600,
  signer: "Test NES Signer", ...extra,
});

const cfgKey: ReceiptKeyConfig = { publicKeyPem: rsaPubPem };
const verify = (receipt: NesReceipt | null, content = CONTENT, cfg: ReceiptKeyConfig = cfgKey, at?: string) =>
  verifyReceipt(receipt, content, cfg, { now: NOW, ...(at ? { atSigningTime: at } : {}) });

// ── mutlu yol ──────────────────────────────────────────────────────────────
const good: NesReceipt = { reference: "NES-REF-1", receipt: makeJws(payloadOk()) };
const v = verify(good);
eq(v.status, "dogrulandi", "geçerli RS256 makbuz doğrulanır");
eq(v.reasons, [], "geçerli makbuzda başarısızlık nedeni yok");
eq(v.digestMatches, true, "içerik özeti makbuza bağlı");
eq(v.alg, "RS256", "algoritma kayda geçer");
eq(v.issuer, "nes.test", "verici raporlanır");
eq(v.warnings, ["sertifika-zinciri-yok", "iptal-kontrolu-yapilmadi"], "kanıt sınırları uyarı olarak yazılır (zincir/iptal yok)");
ok(/^[a-f0-9]{64}$/.test(v.keyFingerprint), "anahtar parmak izi SHA-256");
eq(shortFingerprint(v.keyFingerprint).length, 19, "kısa parmak izi 4'lü gruplar hâlinde");
ok(/^[a-f0-9]{64}$/.test(v.evidenceHash), "delil özeti SHA-256");
eq(verify(good).evidenceHash, v.evidenceHash, "aynı delil → aynı özet (kararlı)");
eq(verify(good, CONTENT).evidenceHash, v.evidenceHash, "özet zamanla değişmez");

// ── içerik bağı ────────────────────────────────────────────────────────────
eq(verify(good, "b".repeat(64)).status, "dogrulanmadi", "başka içerikle doğrulanmaz");
ok(verify(good, "b".repeat(64)).reasons.includes("içerik-özeti-eşleşmiyor"), "özet uyuşmazlığı nedeni yazılır");
eq(verify({ receipt: makeJws(payloadOk({ digest: undefined })) }).reasons.includes("makbuzda-içerik-özeti-yok"), true, "özet alanı yoksa reddedilir");
eq(digestFromPayload({ hash: "SHA256:ABCD" }), "abcd", "alternatif özet alanı normalize edilir");
eq(digestFromPayload({}), "", "özet yoksa boş");

// ── imza bütünlüğü ─────────────────────────────────────────────────────────
const parts = good.receipt!.split(".");
const badSig = `${parts[0]}.${parts[1]}.${b64u(Buffer.from("bozuk-imza"))}`;
ok(verify({ receipt: badSig }).reasons.includes("imza-geçersiz"), "bozuk imza reddedilir");
// Payload'ı değiştirip imzayı yeniden üretmemek: imza geçersiz olur.
const tamperedPayload = payloadOk({ digest: "c".repeat(64) });
const tampered = `${parts[0]}.${b64u(JSON.stringify(tamperedPayload))}.${parts[2]}`;
eq(verify({ receipt: tampered }).status, "dogrulanmadi", "payload değiştirilirse doğrulanmaz");
ok(verify({ receipt: tampered }).reasons.includes("imza-geçersiz"), "payload kurcalaması imza hatası verir");
eq(verify({ receipt: makeJws(payloadOk(), rsaPrivPem, "RS256", { alg: "none" }) }).reasons.includes("algoritma-desteklenmiyor"), true, "alg:none reddedilir");
// HS256: imza hiç üretilmez — doğrulama algoritma beyaz listesinde reddetmeli.
const hsToken = `${b64u(JSON.stringify({ alg: "HS256" }))}.${b64u(JSON.stringify(payloadOk()))}.${b64u("sahte")}`;
eq(verify({ receipt: hsToken }).reasons.includes("algoritma-desteklenmiyor"), true, "HS256 reddedilir (simetrik karışıklığı)");
ok(!("HS256" in RECEIPT_ALGS) && !!RECEIPT_ALGS.RS256, "algoritma beyaz listesi asimetrik");

// ── zaman / verici / alıcı ─────────────────────────────────────────────────
ok(verify({ receipt: makeJws(payloadOk({ exp: Math.floor(NOW / 1000) - 1 })) }).reasons.includes("makbuz-süresi-dolmuş"), "süresi dolmuş makbuz reddedilir");
ok(verify({ receipt: makeJws(payloadOk({ iat: Math.floor(NOW / 1000) + 3600 })) }).reasons.includes("makbuz-zamanı-gelecekte"), "gelecek tarihli makbuz reddedilir");
ok(verify({ receipt: makeJws(payloadOk({ nbf: Math.floor(NOW / 1000) + 3600 })) }).reasons.includes("makbuz-henüz-geçerli-değil"), "nbf gelecekteyse reddedilir");
ok(verify(good, CONTENT, { ...cfgKey, issuer: "baska-nes" }).reasons.includes("verici-eşleşmiyor"), "verici eşleşmezse reddedilir");
eq(verify(good, CONTENT, { ...cfgKey, issuer: "nes.test" }).status, "dogrulandi", "verici eşleşirse geçer");
ok(verify(good, CONTENT, { ...cfgKey, audience: "baska-uygulama" }).reasons.includes("alıcı-eşleşmiyor"), "alıcı eşleşmezse reddedilir");
eq(verify(good, CONTENT, { ...cfgKey, audience: "atikviewer" }).status, "dogrulandi", "alıcı eşleşirse geçer");
eq(verify({ receipt: makeJws(payloadOk({ aud: ["x", "atikviewer"] })) }, CONTENT, { ...cfgKey, audience: "atikviewer" }).status, "dogrulandi", "aud dizisinde eşleşme kabul");

// ── yapılandırma / bozuk girdi ─────────────────────────────────────────────
eq(verify(good, CONTENT, {}).reasons, ["anahtar-yok"], "anahtar/sertifika yoksa doğrulanamaz");
eq(verify(good, CONTENT, {}).status, "dogrulanamadi", "anahtar yoksa durum 'doğrulanamadı'");
eq(verify(null).status, "dogrulanamadi", "makbuz yoksa 'doğrulanamadı'");
eq(verify({ receipt: "tek-parca" }).reasons.includes("makbuz-çözümlenemedi"), true, "bozuk JWS reddedilir");
eq(verify({ receipt: "tek-parca" }).status, "dogrulanamadi", "çözümlenemeyen makbuz 'doğrulanamadı' olur");
eq(splitJws("a.b"), null, "iki parçalı token çözümlenmez");
eq(splitJws("!!.??.$$"), null, "geçersiz base64url çözümlenmez");
ok(verificationConfigured({ jwksJson: "{}" }) === true, "JWKS tanımlıysa doğrulama yapılandırılmış sayılır");
eq(verificationConfigured({ issuer: "x" }), false, "yalnız verici bilgisi doğrulama için yetmez");
ok(keyFingerprint("bozuk-pem") === "", "bozuk PEM parmak izi üretmez");
ok(certificateFingerprint("bozuk") === "", "bozuk sertifika parmak izi üretmez");

// ── JWKS ───────────────────────────────────────────────────────────────────
const jwk = rsa.publicKey.export({ format: "jwk" }) as { kty: string; n: string; e: string };
const jwks = JSON.stringify({ keys: [{ ...jwk, kid: "k1", alg: "RS256" }] });
eq(verify(good, CONTENT, { jwksJson: jwks }).status, "dogrulandi", "JWKS ile doğrulanır");
eq(verify({ receipt: makeJws(payloadOk(), rsaPrivPem, "RS256", { kid: "k1" }) }, CONTENT, { jwksJson: jwks }).status, "dogrulandi", "kid eşleşen JWKS anahtarı kullanılır");
eq(verify(good, CONTENT, { jwksJson: JSON.stringify({ keys: [{ ...jwk, kid: "baska" }] }) }).status, "dogrulandi", "bilinmeyen kid'de anahtar kümesi taranır (imza yine doğrulanır)");
eq(verify(good, CONTENT, { jwksJson: "{bozuk" }).reasons, ["anahtar-yok"], "bozuk JWKS anahtar yok sayılır");

// ── ES256 ──────────────────────────────────────────────────────────────────
const es = verify({ receipt: makeJws(payloadOk(), ecPrivPem, "ES256") }, CONTENT, { publicKeyPem: ecPubPem });
eq(es.status, "dogrulandi", "ES256 (P-1363) makbuz doğrulanır");
eq(es.alg, "ES256", "ES256 algoritması kayda geçer");
const derSig = cryptoSign("sha256", Buffer.from("x"), ecPrivPem).toString("base64url");
ok(verify({ receipt: `${b64u(JSON.stringify({ alg: "ES256" }))}.${b64u(JSON.stringify(payloadOk()))}.${derSig}` }, CONTENT, { publicKeyPem: ecPubPem }).reasons.includes("imza-geçersiz"), "DER kodlu ES256 imzası reddedilir (beklenen P-1363)");

// ── sertifika zinciri ──────────────────────────────────────────────────────
let revoked: ReturnType<typeof verify> | null = null;
if (chain) {
  const leafSigned = makeJws(payloadOk(), leafKeyPem);
  const withChain: NesReceipt = { reference: "NES-REF-1", receipt: leafSigned, certificates: [leafPem, rootPem] };
  const chained = verify(withChain, CONTENT, { trustAnchorPem: rootPem });
  eq(chained.status, "dogrulandi", "zincir güvenilir köke bağlanınca doğrulanır");
  ok(chained.signerSubject.includes("Test NES Signer"), "imzalayan sertifika konusu raporlanır");
  eq(chained.chainFingerprints.length, 2, "zincir parmak izleri saklanır");
  ok(chained.chainFingerprints[0] === certificateFingerprint(leafPem), "yaprak parmak izi eşleşir");
  ok(!chained.warnings.includes("zincir-çapa-yok"), "çapa varsa uyarı yok");
  const noAnchor = verify(withChain, CONTENT, { publicKeyPem: leafKeyPem });
  eq(noAnchor.status, "dogrulandi", "çapa verilmese de kriptografik doğrulama yapılır (uyarıyla)");
  ok(noAnchor.warnings.includes("zincir-çapa-yok"), "çapa yoksa uyarı yazılır");
  ok(verify(withChain, CONTENT, { trustAnchorPem: leafPem }).reasons.includes("zincir-güvenilir-köke-bağlanmıyor"), "yanlış kökle zincir reddedilir");
  const otherSigned = makeJws(payloadOk(), otherRsa.privateKey.export({ type: "pkcs8", format: "pem" }).toString());
  ok(verify({ receipt: otherSigned, certificates: [leafPem, rootPem] }, CONTENT, { trustAnchorPem: rootPem, publicKeyPem: otherPubPem }).reasons.includes("sertifika-imza-anahtarı-uyuşmuyor"), "sertifika ile imza anahtarı uyuşmazsa reddedilir");
  ok(verify(withChain, CONTENT, { trustAnchorPem: rootPem }, "2000-01-01T00:00:00Z").reasons.includes("sertifika-tarihi-geçersiz"), "imza anında geçersiz sertifika reddedilir");
  eq(verify(withChain, CONTENT, { trustAnchorPem: rootPem, publicKeyPem: leafKeyPem, issuer: "nes.test" }).status, "dogrulandi", "zincir + verici denetimi birlikte geçer");
  const brokenCert = "-----BEGIN CERTIFICATE-----\nbozuk\n-----END CERTIFICATE-----";
  ok(verify({ receipt: leafSigned, certificates: [brokenCert, leafPem, rootPem] }, CONTENT, { trustAnchorPem: rootPem }).reasons.includes("sertifika-çözümlenemedi"), "çözümlenemeyen sertifika raporlanır");
  eq(normalizeEvidence({ receipt: leafSigned, certificates: ["bozuk-sertifika", leafPem] })?.certificates?.length, 1, "sertifika olmayan metin normalizasyonda atılır");
  eq(verify({ receipt: leafSigned, certificates: [leafPem, rootPem, leafPem] }, CONTENT, { trustAnchorPem: rootPem }).status, "dogrulanmadi", "kopuk zincir doğrulanmaz");
  ok(verify({ receipt: leafSigned, certificates: [leafPem, rootPem, leafPem] }, CONTENT, { trustAnchorPem: rootPem }).reasons.includes("sertifika-zinciri-kopuk"), "kopuk zincir nedeni yazılır");

  // ── sertifika profili (CA bayrağı + EKU) ────────────────────────────────
  // Saldırgan senaryosu: kendi CA sertifikasıyla makbuz imzalar. Kriptografi
  // geçer (kendi imzası, kendi çapası), ama profil yanlış → nitelik yok.
  const caSigned = makeJws(payloadOk(), chain.caKeyPem);
  const caAsLeaf: NesReceipt = { receipt: caSigned, certificates: [chain.caPem] };
  const caRes = verify(caAsLeaf, CONTENT, { trustAnchorPem: chain.caPem });
  eq(caRes.status, "dogrulanmadi", "CA sertifikası imzalayan olarak kabul edilmez");
  ok(caRes.reasons.includes("imzalayan-sertifika-ca"), "CA imzalayan nedeni yazılır");
  eq(acceptableForQualified(caRes), false, "CA sertifikasıyla imzalanan makbuz nitelik iddia edemez");
  eq(verify({ ...withChain }, CONTENT, { trustAnchorPem: rootPem }).reasons.includes("imzalayan-sertifika-ca"), false, "normal yaprakta CA nedeni yok");

  // Kendinden imzalı yaprak ikinci halka gibi sunulursa: halka CA değil.
  const fakeRoot = verify({ receipt: leafSigned, certificates: [leafPem, chain.yanlisAmacPem] }, CONTENT, {});
  ok(fakeRoot.reasons.includes("zincir-arasi-ca-değil"), "CA olmayan ara halka reddedilir");

  // Yanlış amaç: yalnız serverAuth EKU'lu sertifika belge imzalamaz.
  const wrongPurpose = verify({ receipt: makeJws(payloadOk(), chain.yanlisAmacKeyPem), certificates: [chain.yanlisAmacPem] }, CONTENT, { trustAnchorPem: chain.caPem });
  ok(wrongPurpose.reasons.includes("imzalayan-sertifika-amaci-uygun-değil"), "yanlış EKU'lu imzalayan reddedilir");
  eq(ekuAllowsDocumentSigning(new X509Certificate(chain.yanlisAmacPem)), false, "serverAuth EKU belge imzalamaya yetmez");
  eq(ekuAllowsDocumentSigning(new X509Certificate(leafPem)), true, "emailProtection EKU belge imzalamaya yeter");
  eq(chainProfileReasons([new X509Certificate(rootPem), new X509Certificate(rootPem)]).includes("imzalayan-sertifika-ca"), true, "profil yardımcısı kökü imzalayan olarak reddeder");

  // ── iptal bilgisi ────────────────────────────────────────────────────────
  revoked = verify({ ...withChain, revocation: { status: "iptal", checkedAt: "2026-06-01T00:00:00Z", source: "ocsp" } }, CONTENT, { trustAnchorPem: rootPem });
  eq(revoked.status, "iptal", "iptal edilmiş sertifika nitelikli imza sayılmaz");
  ok(revoked.reasons.includes("sertifika-iptal-edilmiş"), "iptal nedeni yazılır");
  eq(acceptableForQualified(revoked), false, "iptal kaydı nitelik iddiasına izin vermez");
  const goodRev = verify({ ...withChain, revocation: { status: "gecerli", source: "ocsp" } }, CONTENT, { trustAnchorPem: rootPem });
  eq(goodRev.status, "dogrulandi", "iptal kontrolü 'geçerli' ise doğrulanır");
  ok(!goodRev.warnings.includes("iptal-kontrolu-yapilmadi"), "geçerli iptal bilgisi uyarı üretmez");
  ok(verify(withChain, CONTENT, { trustAnchorPem: rootPem }).warnings.includes("iptal-kontrolu-yapilmadi"), "iptal bilgisi yoksa dürüst uyarı");
}

// ── delil normalizasyonu ───────────────────────────────────────────────────
const big = normalizeEvidence({ receipt: "x".repeat(17 * 1024) });
eq(big, null, "aşırı büyük makbuz reddedilir");
const normalized = normalizeEvidence({ reference: "R1", receipt: good.receipt, certificates: ["metin", leafPem, leafPem, leafPem, leafPem, leafPem], revocation: { status: "gecerli", bilinmeyen: 1 } as never, timestamp: { time: "t" } });
if (chain) {
  ok(!!normalized && normalized.certificates!.length === MAX_CERTS, "sertifika sayısı üst sınırla kırpılır");
  ok(!!normalized && normalized.certificates!.every((c) => c.includes("BEGIN CERTIFICATE")), "sertifika olmayan metin atılır");
}
eq(normalized?.reference, "R1", "referans korunur");
eq(normalized?.revocation?.status, "gecerli", "iptal durumu korunur");
eq(normalizeEvidence(null), null, "boş delil null");
eq(normalizeEvidence({ receipt: "" }), null, "boş makbuz null");

// ── yardımcılar ────────────────────────────────────────────────────────────
eq(canonicalJson({ b: 1, a: [2, { d: 3, c: 4 }] }), "{\"a\":[2,{\"c\":4,\"d\":3}],\"b\":1}", "kanonik JSON anahtarları sıralar");
eq(acceptableForQualified({ ...v, digestMatches: false }), false, "özet bağı yoksa nitelik iddia edilemez");
eq(acceptableForQualified(v), true, "doğrulanmış makbuz nitelik iddiasına izin verir");
ok(verificationSummary(v).includes("Makbuz doğrulandı"), "özet metni doğrulamayı yazar");
if (revoked) ok(verificationSummary(revoked).includes("iptal"), "özet metni iptali yazar");
else console.log("ATLANDI özet metni iptali yazar (openssl yok)");
ok(verificationSummary({ ...v, status: "dogrulanamadi", reasons: ["makbuz-yok"] }).includes("doğrulanamadı"), "özet metni yapılandırma eksiğini yazar");
if (chain) {
  const cert = new X509Certificate(leafPem);
  eq(certValidAt(cert, new Date("2030-01-01T00:00:00Z")), true, "sertifika geçerlilik aralığı içinde");
  eq(certValidAt(cert, new Date("1990-01-01T00:00:00Z")), false, "sertifika geçerlilik dışında");
}
eq(verifyStoredEvidence(good, CONTENT, cfgKey, { now: NOW }).evidenceHash, v.evidenceHash, "saklanan delil yeniden doğrulanabilir");

// ── ortam yapılandırması ───────────────────────────────────────────────────
const envCfg = receiptKeyConfig({ NES_RECEIPT_PUBLIC_KEY: "pem", NES_RECEIPT_JWKS: "jwks", NES_TRUST_ANCHOR_PEM: "root", NES_RECEIPT_ISSUER: "iss", NES_RECEIPT_AUDIENCE: "aud" });
eq(envCfg, { publicKeyPem: "pem", jwksJson: "jwks", trustAnchorPem: "root", issuer: "iss", audience: "aud" }, "ortam değişkenleri okunur");
eq(receiptKeyConfig({}), { publicKeyPem: undefined, jwksJson: undefined, trustAnchorPem: undefined, issuer: undefined, audience: undefined }, "boş ortam güvenli varsayılan");

// ── sunucu/arayüz değişmezleri ─────────────────────────────────────────────
const sigRoute = read("src/app/api/reports/[id]/signature/route.ts");
ok(sigRoute.includes("normalizeEvidence"), "imza ucu makbuz delilini normalize eder");
ok(sigRoute.includes("verifyReceipt("), "imza ucu makbuzu doğrular");
ok(sigRoute.includes("acceptableForQualified"), "nitelik iddiası doğrulama sonucuna bağlı");
ok(sigRoute.includes("if (!evidence)") && sigRoute.includes("status: 409"), "delilsiz canlı yanıt nitelikli kayda dönüşmez (409)");
ok(sigRoute.includes("evidence") && sigRoute.includes("verification"), "delil ve doğrulama sonucu denetim satırına yazılır");
ok(!/"LIVE-NES"/.test(sigRoute), "referans metni nitelik kanıtı sayılmaz (LIVE-NES fallback kaldırıldı)");
ok(!sigRoute.includes("qualified: isQualifiedMethod(method),\n"), "yöntem adı tek başına nitelik iddiası üretmez");

const verifyRoute = read("src/app/api/reports/[id]/signature/verify/route.ts");
ok(verifyRoute.includes('authorize(req, ["radyolog", "yonetici"])'), "yeniden doğrulama yetkili kullanıcıya açık");
ok(verifyRoute.includes("report.esignature_verify"), "yeniden doğrulama denetime yazılır");
ok(!verifyRoute.includes("db.update") && !verifyRoute.includes("db.delete"), "orijinal imza kaydı değiştirilmez");
ok(verifyRoute.includes("receiptVerificationReady"), "anahtar/kök yoksa yeniden doğrulama açık hata verir");

const ui = read("src/components/ReportPrintModal.tsx");
ok(ui.includes("Makbuzları yeniden doğrula"), "arayüzde yeniden doğrulama düğmesi var");
ok(ui.includes("receiptVerificationConfigured"), "arayüz NES makbuz doğrulama durumunu gösterir");
ok(ui.includes("makbuz delili yok"), "delilsiz kayıt dürüstçe etiketlenir");
ok(ui.includes("disabled={disabled}") && ui.includes("nesStatus?.mode === \"live\""), "NES yalnız canlı sağlayıcıda seçilebilir");
ok(ui.includes("İptal (OCSP/CRL) çevrimiçi sorgulanmaz"), "iptal sınırı arayüzde yazılı");

const receiptLib = read("src/lib/esignReceipt.ts");
ok(!/fetch\(|axios|https?:\/\//.test(receiptLib), "makbuz doğrulaması ağ çağrısı yapmaz (çevrimdışı)");
ok(!/Math\.random/.test(receiptLib), "doğrulamada rastgelelik yok");
ok(receiptLib.includes("timingSafeEqual") === false, "hash karşılaştırması sabit zaman gerektirmez (genel özet)");
ok(read("src/app/api/reports/[id]/signature/route.ts").includes("receiptVerificationReady"), "nitelikli kayıt anahtar ya da güvenilir kök ister");

// ── depoda özel anahtar yok ────────────────────────────────────────────────
// Test malzemesi çalışma anında üretilir; depoda PEM özel anahtar bulunmamalı.
function scanForPrivateKeys(dir: string, hits: string[]): void {
  // `statSync` + `readFileSync` sırası TOCTOU sayılır (CodeQL); yalnız
  // `withFileTypes` bilgisiyle gezinilir, okuma tek denemede yapılır.
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (["node_modules", ".git", ".next", ".pgdata"].includes(entry.name)) continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) { scanForPrivateKeys(full, hits); continue; }
    if (!entry.isFile()) continue; // sembolik bağlar atlanır
    let text = "";
    try { text = readFileSync(full, "utf8"); } catch { continue; }
    if (/-----BEGIN (?:RSA |EC |ENCRYPTED )?PRIVATE KEY-----/.test(text)) hits.push(full.slice(root.length + 1));
  }
}
const keyHits: string[] = [];
scanForPrivateKeys(root, keyHits);
ok(keyHits.length === 0, `depoda PEM özel anahtar yok (bulunan: ${keyHits.join(", ") || "yok"})`);
ok(!readFileSync(join(__dirname, "esignChain.ts"), "utf8").includes("BEGIN PRIVATE KEY"), "test zinciri gömülü anahtar taşımaz");

if (failed > 0) { console.error(`\n${failed} test başarısız`); process.exit(1); }
console.log("\nTüm e-imza makbuz testleri geçti");
