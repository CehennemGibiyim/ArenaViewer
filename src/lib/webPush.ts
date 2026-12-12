/**
 * a-notify — Web Push (VAPID + RFC 8291 `aes128gcm`) saf çekirdeği.
 *
 * Neden bu modül: "mobil push" için sağlayıcı SDK'sı (FCM/APNs) kuruma bağlanmalı,
 * ama **standart** tarayıcı/servis-işçisi push'u SDK gerektirmez: W3C Push API +
 * RFC 8030 + RFC 8291 + VAPID (RFC 8292). Bu modül yükü **uçtan uca şifreler** ve
 * VAPID başlığını üretir; ağ çağrısı yapmaz (test edilebilir).
 *
 * Güvenlik kararları:
 *  1. **Yük şifreli** — push servisi (tarayıcı üreticisi) içeriği okuyamaz; anahtar
 *     abonenin `p256dh`/`auth` sırrıdır (RFC 8291 §3).
 *  2. **Abone anahtarı eğri üzerinde doğrulanır** — eğri dışı nokta kabul edilirse
 *     özel anahtar çıkarılabilir (RFC 8291 §7, X9.62 §4.3.7).
 *  3. **Kimliksiz yük** — gövdeye hasta adı/numarası konmaz (kanal sözleşmesiyle aynı);
 *     yalnız önem, çalışma UID'si, modalite ve kısa mesaj.
 *  4. **Tek kayıt** — push başına tek `aes128gcm` kaydı; `rs` sınırı denetlenir.
 *  5. **Sabit zaman yok/öngörülebilir nonce yok** — salt ve geçici anahtar her gönderimde
 *     yeni üretilir (test için enjekte edilebilir).
 *
 * Dürüst sınır: bu modül **göndermez**, abonelik **yaşam döngüsünü** (iptal/404/410)
 * yönetmez; onları `server/webPushSender.ts` yapar. iOS Safari'de web push yalnız
 * ana ekrana eklenmiş (PWA) uygulamada çalışır — bu bir tarayıcı kısıtıdır.
 */
import { createCipheriv, createECDH, createHmac, createPrivateKey, randomBytes, sign } from "node:crypto";

export const PUSH_CONTENT_ENCODING = "aes128gcm";
/** RFC 8030 varsayılan gövde üst sınırı (4096) — başlık/etiket payı düşülmüş hâli (RFC 8291 §4). */
export const PUSH_MAX_PLAINTEXT = 3993;
/** `rs` parametresi: yük + dolgu sınırı + 16 baytlık etiketten büyük olmalı (RFC 8291 §4). */
export const PUSH_RECORD_SIZE = 4096;

export interface PushSubscriptionKeys {
  /** Abone ECDH açık anahtarı (65 bayt, sıkıştırılmamış P-256, base64url). */
  p256dh: string;
  /** Abone kimlik doğrulama sırrı (≥16 bayt, base64url). */
  auth: string;
}

export interface PushSubscriptionInput extends PushSubscriptionKeys {
  /** Push servisi adresi (https). */
  endpoint: string;
}

export function b64url(buf: Buffer | Uint8Array): string {
  return Buffer.from(buf).toString("base64url");
}

export function fromB64url(s: string): Buffer {
  return Buffer.from(String(s ?? ""), "base64url");
}

/**
 * Nokta **P-256 eğrisi üzerinde** mi? (RFC 8291 §7: doğrulanmazsa özel anahtar
 * çıkarılabilir.) Yalnız biçim/uzunluk denetimi yetmez; eğri denklemi kontrol edilir:
 * y² ≡ x³ + ax + b (mod p), a = −3.
 */
export function isP256Point(raw: Buffer): boolean {
  if (raw.length !== 65 || raw[0] !== 0x04) return false;
  // Hedef ES2017 olduğu için BigInt değişmezleri `BigInt("0x…")` ile kurulur.
  const p = BigInt("0xffffffff00000001000000000000000000000000ffffffffffffffffffffffff");
  const b = BigInt("0x5ac635d8aa3a93e7b3ebbd55769886bc651d06b0cc53b0f63bce3c3e27d2604b");
  const three = BigInt(3);
  const x = BigInt("0x" + raw.subarray(1, 33).toString("hex"));
  const y = BigInt("0x" + raw.subarray(33, 65).toString("hex"));
  if (x >= p || y >= p) return false;
  const lhs = (y * y) % p;
  const rhs = (x * x * x - three * x + b) % p; // (x³ − 3x + b) mod p
  return lhs === ((rhs % p) + p) % p;
}

export interface SubscriptionCheck {
  ok: boolean;
  errors: string[];
  /** Ayrıştırılmış anahtarlar (yalnız `ok` iken). */
  keys?: { uaPublic: Buffer; authSecret: Buffer; origin: string };
}

/** Abonelik kaydını doğrular: https uç + eğri üzerinde anahtar + yeterli auth sırrı. */
export function validateSubscription(sub: Partial<PushSubscriptionInput> | null | undefined): SubscriptionCheck {
  const errors: string[] = [];
  if (!sub || typeof sub !== "object") return { ok: false, errors: ["abonelik nesnesi gerekli"] };
  let origin = "";
  const endpoint = String(sub.endpoint ?? "").trim();
  if (!endpoint) errors.push("endpoint zorunlu");
  else {
    try {
      const u = new URL(endpoint);
      // Push servisi **https** olmalı: http uç, yükün ağda açığa çıkması demektir.
      if (u.protocol !== "https:") errors.push("endpoint https olmalı");
      else origin = u.origin;
    } catch {
      errors.push("endpoint geçerli URL değil");
    }
  }
  const uaPublic = fromB64url(sub.p256dh ?? "");
  if (!sub.p256dh) errors.push("p256dh zorunlu");
  else if (!isP256Point(uaPublic)) errors.push("p256dh P-256 eğrisinde 65 baytlık açık anahtar değil");
  const authSecret = fromB64url(sub.auth ?? "");
  if (!sub.auth) errors.push("auth zorunlu");
  else if (authSecret.length < 16) errors.push("auth en az 16 bayt olmalı");
  if (errors.length) return { ok: false, errors };
  return { ok: true, errors: [], keys: { uaPublic, authSecret, origin } };
}

export interface EncryptInput {
  /** Düz metin (UTF-8). En çok `PUSH_MAX_PLAINTEXT` bayt. */
  plaintext: string | Buffer;
  uaPublic: Buffer;
  authSecret: Buffer;
  /** Test için: geçici anahtar çifti (32 bayt özel). */
  asPrivate?: Buffer;
  /** Test için: 16 baytlık salt. */
  salt?: Buffer;
}

export interface EncryptedPush {
  /** Gövde: header (86 bayt) ‖ şifreli metin + GCM etiketi. */
  body: Buffer;
  /** Header'da taşınan uygulama sunucusu açık anahtarı (base64url). */
  asPublic: string;
  salt: string;
  /** Gövde ölçüleri (denetim/telemetri; sır değil). */
  plaintextBytes: number;
  bodyBytes: number;
}

/**
 * RFC 8291 §3.4 sırasıyla şifreler:
 *   ecdh → HKDF(auth_secret, "WebPush: info"‖0x00‖ua‖as) → IKM
 *   → HKDF(salt, "Content-Encoding: aes128gcm"‖0x00) → CEK (16)
 *   → HKDF(salt, "Content-Encoding: nonce"‖0x00) → NONCE (12)
 *   → AES-128-GCM(AAD = header)
 */
export function encryptPushPayload(input: EncryptInput): EncryptedPush {
  const plaintext = Buffer.isBuffer(input.plaintext) ? input.plaintext : Buffer.from(String(input.plaintext), "utf8");
  if (plaintext.length === 0) throw new Error("boş yük gönderilmez");
  if (plaintext.length > PUSH_MAX_PLAINTEXT) {
    throw new Error(`yük çok büyük (${plaintext.length} > ${PUSH_MAX_PLAINTEXT} bayt) — push servisi reddeder`);
  }
  if (!isP256Point(input.uaPublic)) throw new Error("abone açık anahtarı P-256 eğrisinde değil");
  if (input.authSecret.length < 16) throw new Error("kimlik doğrulama sırrı en az 16 bayt olmalı");

  const ecdh = createECDH("prime256v1");
  if (input.asPrivate) {
    if (input.asPrivate.length !== 32) throw new Error("geçici özel anahtar 32 bayt olmalı");
    ecdh.setPrivateKey(input.asPrivate);
  } else {
    ecdh.generateKeys();
  }
  const asPublic = ecdh.getPublicKey(); // 65 bayt, sıkıştırılmamış
  const ecdhSecret = ecdh.computeSecret(input.uaPublic);
  const salt = input.salt ?? randomBytes(16);
  if (salt.length !== 16) throw new Error("salt 16 bayt olmalı");

  // HKDF-Extract(salt=auth, IKM=ecdh) + Expand → IKM (32)
  const keyInfo = Buffer.concat([Buffer.from("WebPush: info\0", "ascii"), input.uaPublic, asPublic]);
  const hkdfExpand = (ikm: Buffer, s: Buffer, info: Buffer, len: number): Buffer => {
    // RFC 5869: PRK = HMAC(salt, IKM); T(1) = HMAC(PRK, info‖0x01)
    const prk = createHmac("sha256", s).update(ikm).digest();
    return createHmac("sha256", prk).update(Buffer.concat([info, Buffer.from([0x01])])).digest().subarray(0, len);
  };
  const ikm = hkdfExpand(ecdhSecret, input.authSecret, keyInfo, 32);
  const cek = hkdfExpand(ikm, salt, Buffer.from(`Content-Encoding: ${PUSH_CONTENT_ENCODING}\0`, "ascii"), 16);
  const nonce = hkdfExpand(ikm, salt, Buffer.from("Content-Encoding: nonce\0", "ascii"), 12);

  // Header: salt(16) ‖ rs(4, big-endian) ‖ idlen(1) ‖ keyid(as_public 65)
  const header = Buffer.alloc(16 + 4 + 1 + asPublic.length);
  salt.copy(header, 0);
  header.writeUInt32BE(PUSH_RECORD_SIZE, 16);
  header.writeUInt8(asPublic.length, 20);
  asPublic.copy(header, 21);

  // AES-128-GCM'ye geçilen ek veri (AAD) **sıfır uzunluktadır** (RFC 8188 §2:
  // "additional data ... is a zero-length octet sequence"). Başlık gövdeye
  // eklenir ama AAD olarak verilmez; başlık kurcalanırsa anahtar türetimi
  // değiştiği için etiket zaten doğrulanmaz.
  const cipher = createCipheriv("aes-128-gcm", cek, nonce);
  // Kayıt dolgusu: tek kayıt olduğu için dolgu yok, yalnız son-kayıt sınırlayıcısı 0x02.
  const padded = Buffer.concat([plaintext, Buffer.from([0x02])]);
  const body = Buffer.concat([cipher.update(padded), cipher.final(), cipher.getAuthTag()]);
  return {
    body: Buffer.concat([header, body]),
    asPublic: b64url(asPublic),
    salt: b64url(salt),
    plaintextBytes: plaintext.length,
    bodyBytes: header.length + body.length,
  };
}

/* ───────────────────────── VAPID (RFC 8292) ───────────────────────── */

export interface VapidConfig {
  /** Aboneye verilen açık anahtar (base64url, 65 bayt). */
  publicKey: string;
  /** Sunucuda saklanan özel anahtar (base64url, 32 bayt). */
  privateKey: string;
  /** `mailto:` ya da `https:` — push servisinin sorunlu gönderimi bildireceği adres. */
  subject: string;
}

const VAPID_URL = /^(mailto:|https:\/\/)\S+$/i;

export function validateVapid(cfg: Partial<VapidConfig> | null | undefined): { ok: boolean; errors: string[] } {
  const errors: string[] = [];
  const pub = fromB64url(cfg?.publicKey ?? "");
  const priv = fromB64url(cfg?.privateKey ?? "");
  if (!cfg?.publicKey) errors.push("VAPID açık anahtarı yok");
  else if (!isP256Point(pub)) errors.push("VAPID açık anahtarı P-256 açık anahtar değil");
  if (!cfg?.privateKey) errors.push("VAPID özel anahtarı yok");
  else if (priv.length !== 32) errors.push("VAPID özel anahtarı 32 bayt olmalı");
  const subject = (cfg?.subject ?? "").trim();
  if (!subject) errors.push("VAPID subject yok (mailto: ya da https: adresi)");
  else if (!VAPID_URL.test(subject)) errors.push("VAPID subject mailto: ya da https: ile başlamalı");
  else if (/^https:\/\/localhost([:/]|$)/i.test(subject)) errors.push("VAPID subject localhost olamaz (Apple push reddeder)");
  return { ok: errors.length === 0, errors };
}

/** 32 baytlık özel anahtar + 65 baytlık açık anahtardan imzalanabilir EC anahtarı üretir (JWK). */
function ecPrivateKeyFromRaw(privateKey: Buffer, publicKey: Buffer): ReturnType<typeof createPrivateKey> {
  if (privateKey.length !== 32) throw new Error("VAPID özel anahtarı 32 bayt olmalı");
  if (!isP256Point(publicKey)) throw new Error("VAPID açık anahtarı P-256 eğrisinde değil");
  return createPrivateKey({
    key: {
      kty: "EC",
      crv: "P-256",
      d: b64url(privateKey),
      x: b64url(publicKey.subarray(1, 33)),
      y: b64url(publicKey.subarray(33, 65)),
    },
    format: "jwk",
  });
}

/** Açık anahtarı JWK özel anahtarından geri türetir (özel anahtar girdiyken tutarlılık denetimi). */
export function publicKeyFromPrivate(privateKey: Buffer): Buffer {
  const ecdh = createECDH("prime256v1");
  ecdh.setPrivateKey(privateKey);
  return ecdh.getPublicKey();
}

export interface VapidOptions {
  config: VapidConfig;
  /** Push servisi kökeni (`https://fcm.googleapis.com`). */
  audience: string;
  /** Test için sabit zaman (saniye). */
  now?: number;
  /** JWT geçerliliği (saniye); varsayılan 12 saat, en çok 24 saat (RFC 8292). */
  ttlSeconds?: number;
}

export const VAPID_MAX_TTL = 24 * 60 * 60;
export const VAPID_DEFAULT_TTL = 12 * 60 * 60;

/**
 * `Authorization: vapid t=<JWT>, k=<açık anahtar>` üretir.
 * JWT: ES256, `aud` = push kökeni, `exp` = now+ttl, `sub` = yapılandırmadaki adres.
 */
export function vapidAuthorization(opts: VapidOptions): string {
  const check = validateVapid(opts.config);
  if (!check.ok) throw new Error(`VAPID yapılandırması geçersiz: ${check.errors.join("; ")}`);
  let aud: string;
  try {
    aud = new URL(opts.audience).origin;
  } catch {
    throw new Error("VAPID audience geçerli URL değil");
  }
  if (!/^https:\/\//i.test(aud)) throw new Error("VAPID audience https olmalı");
  const now = Math.floor(opts.now ?? Date.now() / 1000);
  const ttl = Math.min(Math.max(60, Math.floor(opts.ttlSeconds ?? VAPID_DEFAULT_TTL)), VAPID_MAX_TTL);
  const header = { typ: "JWT", alg: "ES256" };
  const payload = { aud, exp: now + ttl, sub: opts.config.subject.trim() };
  const signingInput = `${b64url(Buffer.from(JSON.stringify(header)))}.${b64url(Buffer.from(JSON.stringify(payload)))}`;
  const priv = fromB64url(opts.config.privateKey);
  const pub = fromB64url(opts.config.publicKey);
  // Tutarlılık: verilen açık anahtar özel anahtardan türetilenle aynı olmalı.
  if (!publicKeyFromPrivate(priv).equals(pub)) throw new Error("VAPID açık/özel anahtar çifti uyuşmuyor");
  const key = ecPrivateKeyFromRaw(priv, pub);
  const signature = sign("sha256", Buffer.from(signingInput, "ascii"), { key, dsaEncoding: "ieee-p1363" });
  const jwt = `${signingInput}.${b64url(signature)}`;
  return `vapid t=${jwt}, k=${opts.config.publicKey}`;
}

/* ───────────────────────── istek planı ───────────────────────── */

export type PushUrgency = "very-low" | "low" | "normal" | "high";

export interface PushRequestInput {
  subscription: PushSubscriptionInput;
  /** Düz metin yük (JSON metni). */
  payload: string;
  vapid: VapidConfig;
  /** Push servisinin saklayacağı süre (saniye). 0 → hemen teslim ya da düşür. */
  ttl?: number;
  urgency?: PushUrgency;
  /** Aynı konu için eski mesajı değiştirir (en çok 32 karakter, base64url-güvenli). */
  topic?: string;
  now?: number;
  /** Test enjeksiyonu. */
  salt?: Buffer;
  asPrivate?: Buffer;
  /**
   * Önceden şifrelenmiş gövde (aynı yük birden çok aboneye giderken tekrar
   * şifrelemeyi önler). Verilirse `salt`/`asPrivate` yok sayılır ve `payload`
   * yalnız yük ölçüsü denetimi için kullanılır.
   */
  precomputedBody?: Buffer;
}

export interface PushRequestPlan {
  url: string;
  method: "POST";
  headers: Record<string, string>;
  body: Buffer;
  /** Gönderim sonrası yorumlama için abonelik kökeni. */
  origin: string;
}

const TOPIC_RE = /^[A-Za-z0-9_-]{1,32}$/;

/**
 * Tek push isteği planı: şifreli gövde + RFC 8030 başlıkları + VAPID imzası.
 *
 * `TTL` **kritik**: klinik uyarı saatler sonra anlamsız olabilir; varsayılan 1 saat.
 * `Urgency: high` cihazı uyandırabilir; önem eşiği kanal tarafında zaten uygulanır.
 */
export function planPushRequest(input: PushRequestInput): PushRequestPlan {
  const check = validateSubscription(input.subscription);
  if (!check.ok || !check.keys) throw new Error(`abonelik geçersiz: ${check.errors.join("; ")}`);
  const ttl = Number.isFinite(input.ttl) ? Math.max(0, Math.min(Math.floor(input.ttl as number), 24 * 60 * 60)) : 3600;
  const urgency: PushUrgency = input.urgency ?? "high";
  const topic = input.topic;
  if (topic !== undefined && !TOPIC_RE.test(topic)) throw new Error("topic 1–32 karakter, [A-Za-z0-9_-] olmalı");
  const body = input.precomputedBody ?? encryptPushPayload({
    plaintext: input.payload,
    uaPublic: check.keys.uaPublic,
    authSecret: check.keys.authSecret,
    salt: input.salt,
    asPrivate: input.asPrivate,
  }).body;
  if (body.length < 86 || body.length > PUSH_RECORD_SIZE + 86) {
    throw new Error("şifreli gövde ölçüsü geçersiz (86..4182 bayt)");
  }
  const headers: Record<string, string> = {
    "Content-Type": "application/octet-stream",
    "Content-Encoding": PUSH_CONTENT_ENCODING,
    TTL: String(ttl),
    Urgency: urgency,
    Authorization: vapidAuthorization({
      config: input.vapid,
      audience: check.keys.origin,
      now: input.now,
    }),
  };
  if (topic) headers.Topic = topic;
  return { url: String(input.subscription.endpoint).trim(), method: "POST", headers, body, origin: check.keys.origin };
}

/* ───────────────────────── yanıt yorumu ───────────────────────── */

export type PushOutcome =
  /** 201: push servisi kabul etti (cihaza teslim garantisi değil). */
  | "kabul"
  /** 404/410: abonelik ölü — kayıt silinmeli. */
  | "abonelik-oldu"
  /** 429/5xx: geçici; geri çekilmeyle yeniden denenir. */
  | "yeniden-dene"
  /** 400/401/403/413: yapılandırma/anahtar/sınır hatası — körlemesine tekrar anlamsız. */
  | "yapilandirma-hatasi";

export interface PushResponseAnalysis {
  outcome: PushOutcome;
  /** `Retry-After` saniye cinsinden (varsa). */
  retryAfterSeconds: number | null;
  /** Kullanıcıya/denetim kaydına yazılacak kısa gerekçe. */
  reason: string;
}

/**
 * Push servisi yanıtını yorumlar. **404/410'da abonelik silinir**; 413 (yük büyük)
 * tekrar denemekle düzelmez, yük küçültülmelidir.
 */
export function analyzePushResponse(status: number, retryAfter?: string | null): PushResponseAnalysis {
  const ra = parseRetryAfter(retryAfter);
  if (status === 201 || status === 200 || status === 204) {
    return { outcome: "kabul", retryAfterSeconds: null, reason: `HTTP ${status}: push servisi kabul etti` };
  }
  if (status === 404 || status === 410) {
    return { outcome: "abonelik-oldu", retryAfterSeconds: null, reason: `HTTP ${status}: abonelik artık geçerli değil — kayıt silinir` };
  }
  if (status === 413) {
    return { outcome: "yapilandirma-hatasi", retryAfterSeconds: null, reason: "HTTP 413: yük push servisi sınırını aşıyor — küçültülmeli" };
  }
  if (status === 429 || (status >= 500 && status <= 599)) {
    return {
      outcome: "yeniden-dene",
      retryAfterSeconds: ra,
      reason: `HTTP ${status}: geçici hata${ra ? ` (Retry-After ${ra} sn)` : ""}`,
    };
  }
  if (status >= 400) {
    return { outcome: "yapilandirma-hatasi", retryAfterSeconds: null, reason: `HTTP ${status}: istek/anahtar reddedildi — yapılandırmayı denetleyin` };
  }
  return { outcome: "yapilandirma-hatasi", retryAfterSeconds: null, reason: `Beklenmeyen HTTP ${status}` };
}

export function parseRetryAfter(raw?: string | null): number | null {
  const s = (raw ?? "").trim();
  if (!s) return null;
  if (/^\d+$/.test(s)) return Math.min(Number(s), 86_400);
  const t = Date.parse(s);
  if (!Number.isFinite(t)) return null;
  return Math.max(0, Math.min(Math.round((t - Date.now()) / 1000), 86_400));
}

/** VAPID anahtar çifti üretir (kurulum betiği/panel için). */
export function generateVapidKeys(): Pick<VapidConfig, "publicKey" | "privateKey"> {
  const ecdh = createECDH("prime256v1");
  ecdh.generateKeys();
  return { publicKey: b64url(ecdh.getPublicKey()), privateKey: b64url(ecdh.getPrivateKey()) };
}

/** Abonelikten **kimlik** üretir: denetimde uç URL'si yazılmasın diye kısa özet. */
export function subscriptionTag(endpoint: string): string {
  return createHmac("sha256", "atikviewer-push-tag").update(String(endpoint)).digest("hex").slice(0, 12);
}

/** Açık anahtarın tarayıcıya verilecek biçimi (base64url, dolgusuz). */
export function applicationServerKey(publicKeyB64url: string): Uint8Array {
  const buf = fromB64url(publicKeyB64url);
  if (!isP256Point(buf)) throw new Error("uygulama sunucusu anahtarı P-256 açık anahtar değil");
  return new Uint8Array(buf);
}

/** Abonelik anahtarının parmak izi (abonelik değişti mi?) — uç adresi saklanmaz. */
export function keyFingerprint(p256dh: string, auth: string): string {
  return createHmac("sha256", "atikviewer-push-fp").update(`${p256dh}|${auth}`).digest("hex").slice(0, 16);
}

/** Tarayıcı `PushSubscription.toJSON()` biçimini doğrular ve sadeleştirir. */
export function normalizeSubscription(raw: unknown): { ok: true; sub: PushSubscriptionInput } | { ok: false; errors: string[] } {
  if (!raw || typeof raw !== "object") return { ok: false, errors: ["gövde nesne olmalı"] };
  const o = raw as Record<string, unknown>;
  const keys = (o.keys ?? {}) as Record<string, unknown>;
  const sub: PushSubscriptionInput = {
    endpoint: String(o.endpoint ?? "").trim(),
    p256dh: String(keys.p256dh ?? "").trim(),
    auth: String(keys.auth ?? "").trim(),
  };
  const check = validateSubscription(sub);
  return check.ok ? { ok: true, sub } : { ok: false, errors: check.errors };
}
