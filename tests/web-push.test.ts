/**
 * a-notify — Web Push çekirdeği testi (VAPID + RFC 8291 `aes128gcm`).
 *
 * En önemli assert: **RFC 8291 §5 test vektörü birebir üretilmelidir.** Kendi
 * şifrelemesini "çalışıyor" diye test eden bir uygulama, hatalı bir HKDF/başlık
 * düzeniyle sessizce çalışmayan push gönderebilir; standart vektörü yakalar.
 *
 * Diğer kilitler:
 *  - Eğri dışı abone anahtarı **reddedilir** (RFC 8291 §7 küçük-altgrup saldırısı).
 *  - http uç / eksik auth / kısa auth reddedilir (fail-closed).
 *  - VAPID JWT ES256 imzalıdır, `aud` push kökeni, açık/özel anahtar uyuşmazlığı yakalanır.
 *  - 404/410 → abonelik ölü (silinir), 429/5xx → yeniden dene, 413 → yük küçültülmeli.
 *  - `Retry-After` hem saniye hem tarih biçiminde okunur, 24 saatle sınırlanır.
 */
import { createDecipheriv, createECDH } from "node:crypto";
import {
  PUSH_MAX_PLAINTEXT, analyzePushResponse, applicationServerKey, b64url, encryptPushPayload,
  fromB64url, generateVapidKeys, isP256Point, keyFingerprint, normalizeSubscription, parseRetryAfter,
  planPushRequest, publicKeyFromPrivate, subscriptionTag, validateSubscription, validateVapid,
  vapidAuthorization, type PushSubscriptionInput, type VapidConfig,
} from "../src/lib/webPush";

let failed = 0;
const ok = (cond: boolean, msg: string) => {
  if (cond) console.log(`PASS ${msg}`);
  else { failed++; console.error(`FAIL ${msg}`); }
};

// ── 1. RFC 8291 §5 test vektörü (birebir) ──
const VEC = {
  uaPrivate: "q1dXpw3UpT5VOmu_cf_v6ih07Aems3njxI-JWgLcM94",
  uaPublic: "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4",
  asPrivate: "yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw",
  asPublic: "BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8",
  salt: "DGv6ra1nlYgDCS1FRnbzlw",
  auth: "BTBZMqHH6r4Tts7J_aSIgg",
  plaintext: "When I grow up, I want to be a watermelon",
  body: "DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27ml" +
        "mlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPT" +
        "pK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN",
};
const enc = encryptPushPayload({
  plaintext: VEC.plaintext,
  uaPublic: fromB64url(VEC.uaPublic),
  authSecret: fromB64url(VEC.auth),
  salt: fromB64url(VEC.salt),
  asPrivate: fromB64url(VEC.asPrivate),
});
ok(enc.asPublic === VEC.asPublic, "RFC 8291: geçici anahtar vektördeki açık anahtarla aynı");
ok(enc.salt === VEC.salt, "RFC 8291: salt korunur");
ok(enc.body.toString("base64url") === VEC.body, "RFC 8291: ŞİFRELİ GÖVDE birebir aynı (header + AES-128-GCM)");
ok(enc.plaintextBytes === Buffer.byteLength(VEC.plaintext), "RFC 8291: düz metin uzunluğu raporlanır");
ok(enc.bodyBytes === enc.body.length, "RFC 8291: gövde ölçüsü tutarlı");
// Header düzeni: salt(16) | rs(4) | idlen(1=65) | keyid(65)
ok(enc.body.length > 86 && enc.body.readUInt32BE(16) === 4096, "header `rs` = 4096");
ok(enc.body[20] === 65, "header `idlen` = 65 (sıkıştırılmamış P-256)");
ok(enc.body.subarray(21, 86).equals(fromB64url(VEC.asPublic)), "header `keyid` = uygulama sunucusu anahtarı");
ok(enc.body.subarray(0, 16).equals(fromB64url(VEC.salt)), "header `salt` = 16 bayt");

// Bağımsız çözme (alıcı tarafı): kendi şifreleme çıktımızı RFC sırasıyla geri açıyoruz.
(function roundTrip() {
  const ua = createECDH("prime256v1");
  ua.setPrivateKey(fromB64url(VEC.uaPrivate));
  const body = enc.body;
  const salt = body.subarray(0, 16);
  const keyidLen = body[20];
  const asPub = body.subarray(21, 21 + keyidLen);
  const ecdhSecret = ua.computeSecret(asPub);
  const { createHmac } = require("node:crypto") as typeof import("node:crypto");
  const hkdf = (ikm: Buffer, s: Buffer, info: Buffer, len: number) => {
    const prk = createHmac("sha256", s).update(ikm).digest();
    return createHmac("sha256", prk).update(Buffer.concat([info, Buffer.from([1])])).digest().subarray(0, len);
  };
  const keyInfo = Buffer.concat([Buffer.from("WebPush: info\0", "ascii"), fromB64url(VEC.uaPublic), asPub]);
  const ikm = hkdf(ecdhSecret, fromB64url(VEC.auth), keyInfo, 32);
  const cek = hkdf(ikm, salt, Buffer.from("Content-Encoding: aes128gcm\0", "ascii"), 16);
  const nonce = hkdf(ikm, salt, Buffer.from("Content-Encoding: nonce\0", "ascii"), 12);
  // AAD boş (RFC 8188 §2); etiket gövdenin son 16 baytı.
  const d = createDecipheriv("aes-128-gcm", cek, nonce);
  d.setAuthTag(body.subarray(body.length - 16));
  const plain = Buffer.concat([d.update(body.subarray(21 + keyidLen, body.length - 16)), d.final()]);
  ok(plain[plain.length - 1] === 0x02, "çözülen son kayıt 0x02 dolgu sınırlayıcısıyla biter");
  ok(plain.subarray(0, plain.length - 1).toString("utf8") === VEC.plaintext, "çözülen düz metin gönderilenle aynı");
})();

// ── 2. Eğri dışı anahtar reddi ──
const goodPt = fromB64url(VEC.uaPublic);
ok(isP256Point(goodPt), "vektördeki anahtar P-256 noktası olarak doğrulanır");
const badPoint = Buffer.from(goodPt);
badPoint[64] = badPoint[64] ^ 0x01; // y'yi boz → eğri denklemi tutmaz
ok(!isP256Point(badPoint), "eğri dışı nokta reddedilir");
ok(!isP256Point(Buffer.concat([Buffer.from([0x04]), Buffer.alloc(64)])), "sıfır noktası reddedilir");
ok(!isP256Point(Buffer.concat([Buffer.from([0x03]), Buffer.alloc(64)])), "sıkıştırılmış biçim reddedilir (65 bayt beklenir)");
ok(!isP256Point(Buffer.alloc(64)), "kısa anahtar reddedilir");
let threw = false;
try { encryptPushPayload({ plaintext: "x", uaPublic: badPoint, authSecret: fromB64url(VEC.auth) }); } catch { threw = true; }
ok(threw, "eğri dışı anahtarla şifreleme THROW eder (sessiz gönderim yok)");

// ── 3. Abonelik doğrulama ──
const goodSub: PushSubscriptionInput = { endpoint: "https://fcm.googleapis.com/fcm/send/abc123", p256dh: VEC.uaPublic, auth: VEC.auth };
ok(validateSubscription(goodSub).ok, "geçerli abonelik kabul");
ok(!validateSubscription({ ...goodSub, endpoint: "http://push.example/x" }).ok, "http uç reddedilir (https zorunlu)");
ok(!validateSubscription({ ...goodSub, endpoint: "sadece-metin" }).ok, "URL olmayan uç reddedilir");
ok(!validateSubscription({ ...goodSub, auth: b64url(Buffer.alloc(8)) }).ok, "8 baytlık auth reddedilir");
ok(!validateSubscription({ ...goodSub, p256dh: "" }).ok, "boş p256dh reddedilir");
ok(validateSubscription(null).ok === false, "abonelik yoksa reddedilir");
const norm = normalizeSubscription({ endpoint: goodSub.endpoint, keys: { p256dh: VEC.uaPublic, auth: VEC.auth } });
ok(norm.ok === true, "tarayıcı toJSON biçimi normalize edilir");
const normBad = normalizeSubscription({ endpoint: goodSub.endpoint, keys: { p256dh: "x", auth: VEC.auth } });
ok(normBad.ok === false && normBad.errors.length > 0, "bozuk toJSON nedeniyle döner");

// ── 4. Yük sınırları ──
ok(PUSH_MAX_PLAINTEXT === 3993, "RFC 8291 §4 sınırı 3993 bayt");
let big = false;
try { encryptPushPayload({ plaintext: "a".repeat(3994), uaPublic: goodPt, authSecret: fromB64url(VEC.auth) }); } catch { big = true; }
ok(big, "3993 bayttan büyük yük reddedilir");
const atLimit = encryptPushPayload({ plaintext: Buffer.alloc(3993, 0x61), uaPublic: goodPt, authSecret: fromB64url(VEC.auth) });
ok(atLimit.plaintextBytes === 3993 && atLimit.bodyBytes <= 4096 + 86, "sınırdaki yük şifrelenir");
let empty = false;
try { encryptPushPayload({ plaintext: "", uaPublic: goodPt, authSecret: fromB64url(VEC.auth) }); } catch { empty = true; }
ok(empty, "boş yük reddedilir");

// ── 5. VAPID ──
const keys = generateVapidKeys();
ok(isP256Point(fromB64url(keys.publicKey)), "üretilen VAPID açık anahtarı eğri üzerinde");
ok(fromB64url(keys.privateKey).length === 32, "üretilen VAPID özel anahtarı 32 bayt");
ok(publicKeyFromPrivate(fromB64url(keys.privateKey)).equals(fromB64url(keys.publicKey)), "özel anahtardan açık anahtar türetilir (tutarlı çift)");
const vapid: VapidConfig = { ...keys, subject: "mailto:radyoloji@example.org" };
ok(validateVapid(vapid).ok, "geçerli VAPID yapılandırması");
ok(!validateVapid({ ...vapid, subject: "example.org" }).ok, "subject mailto:/https: olmalı");
ok(!validateVapid({ ...vapid, subject: "https://localhost/x" }).ok, "subject localhost reddedilir (Apple)");
ok(!validateVapid({ ...vapid, privateKey: b64url(Buffer.alloc(31)) }).ok, "31 baytlık özel anahtar reddedilir");
ok(!validateVapid({}).ok, "boş VAPID reddedilir");

const authz = vapidAuthorization({ config: vapid, audience: "https://fcm.googleapis.com/fcm/send/x", now: 1_700_000_000 });
ok(/^vapid t=[\w-]+\.[\w-]+\.[\w-]+, k=[\w-]+$/.test(authz), "Authorization `vapid t=<jwt>, k=<anahtar>` biçiminde");
const jwt = authz.slice("vapid t=".length, authz.indexOf(", k="));
const [h, p] = jwt.split(".");
const header = JSON.parse(fromB64url(h).toString("utf8")) as { alg: string; typ: string };
const payload = JSON.parse(fromB64url(p).toString("utf8")) as { aud: string; exp: number; sub: string };
ok(header.alg === "ES256" && header.typ === "JWT", "JWT başlığı ES256/JWT");
ok(payload.aud === "https://fcm.googleapis.com", "aud = push servisi kökeni (yol atılır)");
ok(payload.sub === vapid.subject, "sub = yapılandırmadaki adres");
ok(payload.exp === 1_700_000_000 + 12 * 60 * 60, "exp = now + 12 saat (varsayılan)");
// ES256 imza IEEE-P1363 (64 bayt r‖s) — JWS uyumlu
const sig = fromB64url(jwt.split(".")[2]);
ok(sig.length === 64, "JWT imzası 64 bayt (raw r‖s, JWS ES256)");
const tooLong = vapidAuthorization({ config: vapid, audience: "https://push.example", now: 1_700_000_000, ttlSeconds: 48 * 3600 });
const expLong = JSON.parse(fromB64url(tooLong.slice("vapid t=".length, tooLong.indexOf(", k=")).split(".")[1]).toString("utf8")).exp;
ok(expLong === 1_700_000_000 + 24 * 3600, "24 saatten uzun TTL kırpılır (RFC 8292)");
let mismatch = false;
try { vapidAuthorization({ config: { ...vapid, publicKey: generateVapidKeys().publicKey }, audience: "https://push.example" }); } catch { mismatch = true; }
ok(mismatch, "açık/özel anahtar uyuşmazlığı yakalanır");

// ── 6. İstek planı ──
const plan = planPushRequest({
  subscription: goodSub,
  payload: JSON.stringify({ title: "Kritik bulgu", severity: "kritik", studyUid: "1.2.3" }),
  vapid,
  ttl: 600,
  urgency: "high",
  topic: "kritik-1",
  now: 1_700_000_000,
});
ok(plan.method === "POST" && plan.url === goodSub.endpoint, "plan POST + abonelik ucu");
ok(plan.headers["Content-Encoding"] === "aes128gcm", "Content-Encoding aes128gcm");
ok(plan.headers.TTL === "600" && plan.headers.Urgency === "high", "TTL/Urgency başlıkları");
ok(plan.headers.Topic === "kritik-1", "Topic başlığı");
ok(/^vapid t=/.test(plan.headers.Authorization ?? ""), "VAPID Authorization başlığı");
ok(plan.origin === "https://fcm.googleapis.com", "köken raporda");
ok(!JSON.stringify(plan.headers).includes("p256dh="), "abone anahtarı başlıkta sızmaz");
let badTopic = false;
try { planPushRequest({ subscription: goodSub, payload: "x", vapid, topic: "kötü konu!" }); } catch { badTopic = true; }
ok(badTopic, "geçersiz topic reddedilir");
const defaultTtl = planPushRequest({ subscription: goodSub, payload: "x", vapid });
ok(defaultTtl.headers.TTL === "3600", "varsayılan TTL 1 saat");

// ── 7. Yanıt yorumu ──
ok(analyzePushResponse(201).outcome === "kabul", "201 → kabul");
ok(analyzePushResponse(404).outcome === "abonelik-oldu", "404 → abonelik ölü");
ok(analyzePushResponse(410).outcome === "abonelik-oldu", "410 → abonelik ölü");
ok(analyzePushResponse(429, "120").outcome === "yeniden-dene", "429 → yeniden dene");
ok(analyzePushResponse(429, "120").retryAfterSeconds === 120, "Retry-After saniye okunur");
ok(analyzePushResponse(503).outcome === "yeniden-dene", "503 → yeniden dene");
ok(analyzePushResponse(413).outcome === "yapilandirma-hatasi", "413 → yük küçültülmeli (tekrar anlamsız)");
ok(analyzePushResponse(401).outcome === "yapilandirma-hatasi", "401 → yapılandırma hatası (VAPID)");
ok(analyzePushResponse(400).outcome === "yapilandirma-hatasi", "400 → yapılandırma hatası");
ok(parseRetryAfter("3600") === 3600, "Retry-After sayısı");
ok(parseRetryAfter("999999") === 86_400, "Retry-After 24 saatle sınırlanır");
ok(parseRetryAfter("bozuk") === null, "bozuk Retry-After null");
ok(parseRetryAfter(new Date(Date.now() + 60_000).toUTCString()) !== null, "tarih biçimi Retry-After okunur");

// ── 8. Kimlik gizleme ──
const tag = subscriptionTag(goodSub.endpoint);
ok(tag.length === 12 && /^[0-9a-f]+$/.test(tag), "abonelik kimliği 12 hex (uç adresi saklanmaz)");
ok(subscriptionTag(goodSub.endpoint) === tag, "abonelik kimliği deterministik");
ok(!tag.includes("abc123"), "kimlik uç adresini sızdırmaz");
const fp = keyFingerprint(VEC.uaPublic, VEC.auth);
ok(fp.length === 16 && fp !== keyFingerprint(VEC.uaPublic, b64url(Buffer.alloc(16))), "anahtar parmak izi anahtara bağlı");
const appKey = applicationServerKey(keys.publicKey);
ok(appKey.length === 65 && appKey[0] === 0x04, "tarayıcı applicationServerKey 65 baytlık Uint8Array");

console.log(failed === 0 ? "\nwebPush: tüm assert geçti" : `\nwebPush: ${failed} FAIL`);
if (failed) process.exit(1);
