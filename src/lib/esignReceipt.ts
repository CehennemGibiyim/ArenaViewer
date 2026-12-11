/**
 * NES imza makbuzu doğrulama ve uzun dönem delil (LTV) — r-esign.
 *
 * ## Neden bu modül var
 * Önceki durum: `nes-nitelikli` yönteminde sağlayıcı yalnız bir **referans
 * metni** döndürüyordu ve kayıt "nitelikli imza" sayılıyordu. Bu, doğrulanabilir
 * bir kanıt olmadan hukuki sonuç iddia etmek demekti. Artık nitelikli imza kaydı
 * için sağlayıcıdan gelen makbuzun **çevrimdışı doğrulanabilir** olması şart:
 *
 *  1. makbuz, desteklenen bir algoritmayla (RS256/PS256/ES256/ES384) imzalanmış
 *     bir JWS olmalı (`alg: none`, `HS*` reddedilir),
 *  2. makbuz içindeki içerik özeti (`digest`) raporun SHA-256 özetiyle birebir
 *     eşleşmeli,
 *  3. imzalayan anahtar, verilen sertifika zincirinin yaprak sertifikasıyla aynı
 *     olmalı ve zincir güvenilir köke (`NES_TRUST_ANCHOR_PEM`) bağlanmalı,
 *  4. sertifika imza anında geçerli olmalı **ve sertifika profili tutmalı**:
 *     imzalayan yaprak **CA sertifikası olamaz** (`basicConstraints CA:TRUE`),
 *     zincirdeki CA halkaları CA **olmalı** (yoksa kendinden imzalı bir yaprak
 *     "kök" gibi gösterilebilirdi) ve yaprakta genişletilmiş anahtar kullanımı
 *     (EKU) tanımlıysa belge imzalamayla bağdaşan bir amaç taşımalı — yalnız
 *     `serverAuth` taşıyan sertifika belge imzalamak için üretilmemiştir;
 *  5. iptal (revocation) bilgisi verildiyse `iptal` durumu kaydı düşürmeli.
 *
 * ## Dürüst sınırlar (kayıtta ve arayüzde aynen yazar)
 * - İptal kontrolü **çevrimiçi OCSP/CRL sorgusu yapmaz**; sağlayıcının verdiği
 *   `revocation` alanı yoksa "kontrol edilemedi" uyarısı yazılır — "geçerli"
 *   denmez.
 * - Kök sertifika verilmezse zincir parmak izleri saklanır ama çapa doğrulanmaz
 *   (`zincir-çapa-yok` uyarısı).
 * - Zaman damgası (TST) sunucuda **doğrulanmaz**; yalnız delil olarak saklanır.
 * - `keyUsage` **bitleri** (ör. `digitalSignature`) Node sertifika API'sinde
 *   okunamaz; yalnız EKU amaçları denetlenir.
 * - Bu modül nitelikli imza **üretmez**; yalnız sağlayıcı makbuzunu doğrular.
 */
import { X509Certificate, createHash, createPublicKey, verify as cryptoVerify, constants } from "node:crypto";

export type ReceiptStatus = "dogrulandi" | "iptal" | "dogrulanmadi" | "dogrulanamadi";

/** Sağlayıcının döndürdüğü ham delil (denetim kaydında saklanır). */
export interface NesReceipt {
  /** Sağlayıcı makbuz kimliği (görünür referans). */
  reference?: string;
  /** Kompakt JWS: `header.payload.signature`. */
  receipt?: string;
  /** Yaprak→kök sırasında PEM sertifika zinciri. */
  certificates?: string[];
  /** Sağlayıcıdan gelen iptal bilgisi (varsa). */
  revocation?: { status?: string; checkedAt?: string; source?: string };
  /** Zaman damgası delili (doğrulanmaz, saklanır). */
  timestamp?: { time?: string; token?: string };
}

export interface ReceiptKeyConfig {
  /** Makbuzu imzalayan anahtar (PEM, SPKI). Zincir yoksa tek doğrulama yolu. */
  publicKeyPem?: string;
  /** JWKS JSON (`{"keys":[…]}`, RSA/EC). `kid` ile seçilir. */
  jwksJson?: string;
  /** Zincirin bağlanması gereken güvenilir kök (PEM). */
  trustAnchorPem?: string;
  /** Verilirse makbuz `iss` değeri birebir eşleşmeli. */
  issuer?: string;
  /** Verilirse makbuz `aud` değeri bunu içermeli. */
  audience?: string;
}

export interface VerifyOptions {
  /** Doğrulama zamanı (ms). Testlerde sabitlenir. */
  now?: number;
  /** İmza anı (ISO). Sertifika geçerliliği bu ana göre denenir. */
  atSigningTime?: string;
}

export interface ReceiptVerification {
  status: ReceiptStatus;
  /** Başarısızlık nedenleri (kod biçiminde, kararlı). */
  reasons: string[];
  /** Başarıyı engellemeyen uyarılar (iptal kontrolü yapılamadı vb.). */
  warnings: string[];
  alg: string;
  keyFingerprint: string;
  signerSubject: string;
  chainFingerprints: string[];
  /** İçerik özeti makbuza bağlandı mı? (status'tan bağımsız gözlem) */
  digestMatches: boolean;
  /** Delilin bütünlük özeti — yeniden doğrulamada aynı kalmalı. */
  evidenceHash: string;
  issuer: string;
  reference: string;
}

export const RECEIPT_ALGS: Record<string, { hash: string; pss?: boolean; p1363?: boolean }> = {
  RS256: { hash: "sha256" },
  RS384: { hash: "sha384" },
  RS512: { hash: "sha512" },
  PS256: { hash: "sha256", pss: true },
  ES256: { hash: "sha256", p1363: true },
  ES384: { hash: "sha384", p1363: true },
};

/** Makbuz token'ı için üst sınır (denetim satırı şişmesin). */
export const MAX_RECEIPT_BYTES = 16 * 1024;
export const MAX_CERT_BYTES = 8 * 1024;
export const MAX_CERTS = 4;

export const STATUS_LABELS: Record<ReceiptStatus, string> = {
  dogrulandi: "Doğrulandı",
  iptal: "Sertifika iptal edilmiş",
  dogrulanmadi: "Doğrulanmadı",
  dogrulanamadi: "Doğrulanamadı (yapılandırma/veri eksik)",
};

const b64uDecode = (s: string): Buffer | null => {
  if (!/^[A-Za-z0-9_-]+={0,2}$/.test(s)) return null;
  try {
    return Buffer.from(s, "base64url");
  } catch {
    return null;
  }
};

const sha256Hex = (s: string | Buffer): string => createHash("sha256").update(s).digest("hex");

/** PEM/anahtar parmak izi (SPKI SHA-256, hex). */
export function keyFingerprint(publicKeyPem: string): string {
  try {
    const key = createPublicKey(publicKeyPem);
    const der = key.export({ type: "spki", format: "der" }) as Buffer;
    return sha256Hex(der);
  } catch {
    return "";
  }
}

/** İnsan okunur kısa parmak izi: `AB12 CD34 EF56 7890`. */
export function shortFingerprint(fp: string): string {
  const h = String(fp ?? "").replace(/[^0-9a-f]/gi, "").toUpperCase().slice(0, 16);
  if (!h) return "—";
  return h.match(/.{1,4}/g)!.join(" ");
}

type Json = null | boolean | number | string | Json[] | { [k: string]: Json };

/** Kararlı (sıralı) JSON — delil özetinin tekrarlanabilir olması için. */
export function canonicalJson(v: unknown): string {
  const walk = (x: unknown): Json => {
    if (x === null || typeof x === "boolean" || typeof x === "string") return x;
    if (typeof x === "number") return Number.isFinite(x) ? x : null;
    if (Array.isArray(x)) return x.map(walk);
    if (typeof x === "object") {
      const o = x as Record<string, unknown>;
      const out: { [k: string]: Json } = {};
      for (const k of Object.keys(o).sort()) out[k] = walk(o[k]);
      return out;
    }
    return null;
  };
  return JSON.stringify(walk(v));
}

export interface ReceiptEvidence {
  /** Sağlayıcı makbuz kimliği (görünür; özet hesabına girmez). */
  reference?: string;
  receipt?: string;
  certificates?: string[];
  revocation?: { status?: string; checkedAt?: string; source?: string };
  timestamp?: { time?: string; token?: string };
}

/** Ham makbuzu denetim kaydına yazılacak güvenli delile indirger (boyut sınırlı). */
export function normalizeEvidence(r: NesReceipt | null | undefined): ReceiptEvidence | null {
  if (!r || typeof r !== "object") return null;
  const receipt = typeof r.receipt === "string" ? r.receipt.trim() : "";
  if (!receipt || Buffer.byteLength(receipt, "utf8") > MAX_RECEIPT_BYTES) return null;
  const certs = Array.isArray(r.certificates)
    ? r.certificates
        .filter((c): c is string => typeof c === "string" && c.includes("BEGIN CERTIFICATE") && Buffer.byteLength(c, "utf8") <= MAX_CERT_BYTES)
        .slice(0, MAX_CERTS)
    : [];
  const rev = r.revocation && typeof r.revocation === "object"
    ? {
        status: typeof r.revocation.status === "string" ? r.revocation.status.slice(0, 32) : "",
        checkedAt: typeof r.revocation.checkedAt === "string" ? r.revocation.checkedAt.slice(0, 40) : "",
        source: typeof r.revocation.source === "string" ? r.revocation.source.slice(0, 32) : "",
      }
    : undefined;
  const ts = r.timestamp && typeof r.timestamp === "object"
    ? {
        time: typeof r.timestamp.time === "string" ? r.timestamp.time.slice(0, 40) : "",
        token: typeof r.timestamp.token === "string" ? r.timestamp.token.slice(0, 8 * 1024) : "",
      }
    : undefined;
  const reference = typeof r.reference === "string" ? r.reference.trim().slice(0, 200) : "";
  return {
    ...(reference ? { reference } : {}),
    receipt, certificates: certs,
    ...(rev ? { revocation: rev } : {}), ...(ts ? { timestamp: ts } : {}),
  };
}

/** Ortamdan doğrulama yapılandırması (değerler asla yanıta/günlüğe yazılmaz). */
export function receiptKeyConfig(env: Record<string, string | undefined> = process.env): ReceiptKeyConfig {
  return {
    publicKeyPem: (env.NES_RECEIPT_PUBLIC_KEY ?? "").trim() || undefined,
    jwksJson: (env.NES_RECEIPT_JWKS ?? "").trim() || undefined,
    trustAnchorPem: (env.NES_TRUST_ANCHOR_PEM ?? "").trim() || undefined,
    issuer: (env.NES_RECEIPT_ISSUER ?? "").trim() || undefined,
    audience: (env.NES_RECEIPT_AUDIENCE ?? "").trim() || undefined,
  };
}

/** Makbuz imzasını doğrulayacak bir anahtar tanımlı mı? */
export function verificationConfigured(cfg: ReceiptKeyConfig): boolean {
  return !!(cfg.publicKeyPem || cfg.jwksJson);
}

/**
 * Nitelikli imza kaydı için doğrulama **yeterli mi?**
 *
 * Anahtar ya da güvenilir kök gerekir: yalnız makbuzun içindeki sertifikayla
 * doğrulamak imzanın kime ait olduğunu kanıtlamaz (kendi imzaladığı sertifika
 * herkesçe üretilebilir). Bu yüzden uçlar bu koşulu arar.
 */
export function receiptVerificationReady(cfg: ReceiptKeyConfig): boolean {
  return verificationConfigured(cfg) || !!cfg.trustAnchorPem;
}

interface Jwk {
  kty?: string;
  kid?: string;
  alg?: string;
  use?: string;
  n?: string;
  e?: string;
  crv?: string;
  x?: string;
  y?: string;
}

interface ParsedKey {
  key: ReturnType<typeof createPublicKey>;
  kid: string;
  pemFingerprint: string;
}

function parseJwks(json: string | undefined): ParsedKey[] {
  if (!json) return [];
  try {
    const doc = JSON.parse(json) as { keys?: unknown };
    if (!Array.isArray(doc.keys)) return [];
    const out: ParsedKey[] = [];
    for (const raw of doc.keys) {
      const k = raw as Jwk;
      if (k.kty !== "RSA" && k.kty !== "EC") continue;
      try {
        const material = k.kty === "RSA"
          ? { kty: "RSA", n: k.n, e: k.e }
          : { kty: "EC", crv: k.crv, x: k.x, y: k.y };
        const key = createPublicKey({ key: material as never, format: "jwk" });
        const der = key.export({ type: "spki", format: "der" }) as Buffer;
        out.push({ key, kid: k.kid ?? "", pemFingerprint: sha256Hex(der) });
      } catch {
        // Bozuk anahtar sessizce atlanır; hiç anahtar kalmazsa doğrulama yapılamaz.
      }
    }
    return out;
  } catch {
    return [];
  }
}

function parsePemKey(pem: string | undefined): ParsedKey | null {
  if (!pem) return null;
  try {
    const key = createPublicKey(pem);
    const der = key.export({ type: "spki", format: "der" }) as Buffer;
    return { key, kid: "", pemFingerprint: sha256Hex(der) };
  } catch {
    return null;
  }
}

/** Sertifika geçerlilik aralığı (Node'un `checkValidity` yardımcısı yok). */
export function certValidAt(cert: X509Certificate, at: Date): boolean {
  const t = at.getTime();
  if (!Number.isFinite(t)) return false;
  const from = cert.validFromDate.getTime();
  const to = cert.validToDate.getTime();
  return Number.isFinite(from) && Number.isFinite(to) && t >= from && t <= to;
}

/**
 * Genişletilmiş anahtar kullanımı (EKU) belge imzalamaya izin veriyor mu?
 *
 * Node `x509.keyUsage` alanı EKU **OID'lerini** verir (keyUsage bitlerini
 * değil — bit kümesi Node API'sinde okunamaz, bu yüzden `digitalSignature`
 * biti denetlenmez ve bu sınır README'de yazılıdır). EKU uzantısı yoksa kısıt
 * sayılmaz ve `true` döner; varsa belge imzalamayla bağdaşan bir OID aranır.
 */
const SIGNING_EKU = new Set([
  "1.3.6.1.5.5.7.3.4", // e-posta koruması (NES imzalayan sertifikalarında yaygın)
  "1.3.6.1.5.5.7.3.3", // kod imzalama
  "1.3.6.1.5.5.7.3.2", // istemci kimlik doğrulama
  "2.5.29.37.0",       // herhangi bir amaç (anyExtendedKeyUsage)
]);

export function ekuAllowsDocumentSigning(cert: X509Certificate): boolean {
  const eku = (cert as unknown as { keyUsage?: unknown }).keyUsage;
  if (!Array.isArray(eku) || eku.length === 0) return true; // uzantı yok → kısıt yok
  return eku.some((oid) => SIGNING_EKU.has(String(oid).trim()));
}

/**
 * Zincir profil denetimi — yaprak imzalayan olmalı, CA halkaları CA olmalı.
 *
 * Neden gerekli: zincir kriptografik olarak "bağlı" olsa bile **profil** yanlış
 * olabilir. İki gerçek senaryo:
 *  - Saldırgan kendi CA sertifikasını yaprak gibi sunar ve makbuzu onunla
 *    imzalar; kriptografik doğrulama geçer, ama bir CA sertifikası belge
 *    imzalamak için üretilmemiştir → nitelikli imza sayılmamalı.
 *  - Kendinden imzalı bir **yaprak** ikinci halka olarak konur; kök gibi
 *    görünür ama `CA:TRUE` taşımadığı için ondan sertifika türetilemez.
 *
 * Dönen nedenler kararlı kodlardır (denetim kaydında ve arayüzde aynen yazılır).
 */
export function chainProfileReasons(certs: readonly X509Certificate[]): string[] {
  const reasons: string[] = [];
  if (certs.length === 0) return reasons;
  const leaf = certs[0];
  if ((leaf as unknown as { ca?: boolean }).ca === true) reasons.push("imzalayan-sertifika-ca");
  if (!ekuAllowsDocumentSigning(leaf)) reasons.push("imzalayan-sertifika-amaci-uygun-değil");
  // Yalnız ilk ara halka ve üstü CA olmalı; kendinden imzalı yaprak burada yakalanır.
  if (certs.slice(1).some((c) => (c as unknown as { ca?: boolean }).ca !== true)) {
    reasons.push("zincir-arasi-ca-değil");
  }
  return reasons;
}

function pickKeys(cfg: ReceiptKeyConfig, kid: string): ParsedKey[] {
  const jwks = parseJwks(cfg.jwksJson);
  const fromPem = parsePemKey(cfg.publicKeyPem);
  const all = fromPem ? [...jwks, fromPem] : jwks;
  if (!kid) return all;
  const matched = all.filter((k) => k.kid === kid);
  return matched.length ? matched : all;
}

interface JwsParts {
  header: Record<string, unknown>;
  payload: Record<string, unknown>;
  signingInput: string;
  signature: Buffer;
}

export function splitJws(token: string): JwsParts | null {
  const parts = String(token ?? "").trim().split(".");
  if (parts.length !== 3) return null;
  const h = b64uDecode(parts[0]);
  const p = b64uDecode(parts[1]);
  const s = b64uDecode(parts[2]);
  if (!h || !p || !s) return null;
  try {
    const header = JSON.parse(h.toString("utf8")) as Record<string, unknown>;
    const payload = JSON.parse(p.toString("utf8")) as Record<string, unknown>;
    if (!header || typeof header !== "object" || !payload || typeof payload !== "object") return null;
    return { header, payload, signingInput: `${parts[0]}.${parts[1]}`, signature: s };
  } catch {
    return null;
  }
}

function verifyWithKey(alg: string, signingInput: string, signature: Buffer, key: ParsedKey["key"]): boolean {
  const spec = RECEIPT_ALGS[alg];
  if (!spec) return false;
  try {
    if (spec.pss) {
      return cryptoVerify(spec.hash, Buffer.from(signingInput, "utf8"), {
        key,
        padding: constants.RSA_PKCS1_PSS_PADDING,
        saltLength: constants.RSA_PSS_SALTLEN_DIGEST,
      }, signature);
    }
    if (spec.p1363) {
      return cryptoVerify(spec.hash, Buffer.from(signingInput, "utf8"), { key, dsaEncoding: "ieee-p1363" }, signature);
    }
    return cryptoVerify(spec.hash, Buffer.from(signingInput, "utf8"), key, signature);
  } catch {
    return false;
  }
}

/** Makbuz içeriğindeki özet alanını (varsa) normalize eder. */
export function digestFromPayload(payload: Record<string, unknown>): string {
  for (const k of ["digest", "contentHash", "content_hash", "hash", "reportHash"]) {
    const v = payload[k];
    if (typeof v === "string" && v.trim()) return v.trim().toLowerCase().replace(/^sha256:/, "");
  }
  return "";
}

const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

const REVOKED = new Set(["iptal", "revoked", "revoked_certificate", "invalid"]);
const GOOD = new Set(["gecerli", "geçerli", "valid", "good", "ok"]);

/**
 * Makbuzu doğrular. Hiçbir ağ çağrısı yapmaz (çevrimdışı doğrulama).
 *
 * Durum mantığı: kriptografik imza + içerik bağı + (varsa) zincir/çapa geçmezse
 * `dogrulanmadi`; anahtar/makbuz yoksa `dogrulanamadi`; iptal bildirilmişse
 * `iptal`. `dogrulandi` yalnız imza, özet, zincir ve tarih kontrolleri geçtiğinde
 * döner — iptal kontrolünün yapılamaması **uyarı** olur, sahte "geçerli" değil.
 */
export function verifyReceipt(
  receipt: ReceiptEvidence | NesReceipt | null | undefined,
  contentHash: string,
  cfg: ReceiptKeyConfig,
  opts: VerifyOptions = {},
): ReceiptVerification {
  const now = opts.now ?? Date.now();
  const expected = String(contentHash ?? "").trim().toLowerCase();
  const reasons: string[] = [];
  const warnings: string[] = [];
  const base: ReceiptVerification = {
    status: "dogrulanamadi", reasons, warnings, alg: "", keyFingerprint: "", signerSubject: "",
    chainFingerprints: [], digestMatches: false, evidenceHash: "", issuer: "", reference: "",
  };

  const ev = normalizeEvidence(receipt as NesReceipt);
  if (!ev) {
    reasons.push("makbuz-yok");
    return { ...base, evidenceHash: sha256Hex(canonicalJson({ receipt: null })) };
  }
  const jws = splitJws(ev.receipt ?? "");
  if (!jws) {
    // Bozuk/eksik makbuz "doğrulanamadı"dır: doğrulama denemesi yapılamadı.
    reasons.push("makbuz-çözümlenemedi");
    return { ...base, evidenceHash: sha256Hex(canonicalJson(ev)) };
  }

  const alg = typeof jws.header.alg === "string" ? jws.header.alg : "";
  const kid = typeof jws.header.kid === "string" ? jws.header.kid : "";
  const payload = jws.payload;
  const issuer = typeof payload.iss === "string" ? payload.iss : "";
  const reference = typeof payload.jti === "string" ? payload.jti : (ev as NesReceipt).reference ?? "";

  const evidence = {
    receipt: ev.receipt,
    certificates: ev.certificates ?? [],
    revocation: ev.revocation ?? null,
    timestamp: ev.timestamp ?? null,
    alg,
    kid,
    issuer,
    digest: digestFromPayload(payload),
  };
  const evidenceHash = sha256Hex(canonicalJson(evidence));
  const result: ReceiptVerification = { ...base, alg, issuer, reference, evidenceHash };

  // Sertifika zinciri imza doğrulamasından önce çözülür: yapılandırmada anahtar
  // yoksa imzalayan anahtar **yaprak sertifikadan** alınır (makbuz kendi kanıtını taşır).
  const certs: X509Certificate[] = [];
  for (const pem of ev.certificates ?? []) {
    try { certs.push(new X509Certificate(pem)); } catch { reasons.push("sertifika-çözümlenemedi"); }
  }
  if (certs.length > 0) {
    result.chainFingerprints = certs.map((c) => String(c.fingerprint256 ?? "").replace(/:/g, "").toLowerCase());
    result.signerSubject = String(certs[0].subject ?? "");
  }

  // 1) Algoritma beyaz listesi: `none` ve simetrik (HS*) reddedilir.
  if (!RECEIPT_ALGS[alg]) {
    reasons.push(alg ? "algoritma-desteklenmiyor" : "algoritma-yok");
    result.status = "dogrulanmadi";
    return result;
  }

  // 2) İçerik özeti bağı.
  const digest = digestFromPayload(payload);
  result.digestMatches = !!digest && digest === expected;
  if (!digest) reasons.push("makbuzda-içerik-özeti-yok");
  else if (!result.digestMatches) reasons.push("içerik-özeti-eşleşmiyor");

  // 3) Zaman iddiaları.
  const exp = num(payload.exp);
  const nbf = num(payload.nbf);
  const iat = num(payload.iat);
  if (exp !== null && exp * 1000 <= now) reasons.push("makbuz-süresi-dolmuş");
  if (nbf !== null && nbf * 1000 > now + 5 * 60_000) reasons.push("makbuz-henüz-geçerli-değil");
  if (iat !== null && iat * 1000 > now + 5 * 60_000) reasons.push("makbuz-zamanı-gelecekte");

  // 4) Verici/alıcı bağı.
  if (cfg.issuer && issuer !== cfg.issuer) reasons.push("verici-eşleşmiyor");
  if (cfg.audience) {
    const aud = payload.aud;
    const audOk = typeof aud === "string" ? aud === cfg.audience : Array.isArray(aud) && aud.includes(cfg.audience);
    if (!audOk) reasons.push("alıcı-eşleşmiyor");
  }

  // 5) İmza doğrulaması. Anahtar verilmemişse makbuzun kendi yaprak sertifikası
  // kullanılır; o da yoksa doğrulama yapılamaz ("anahtar-yok").
  const candidates = pickKeys(cfg, kid);
  if (candidates.length === 0 && certs.length > 0) {
    try {
      const leafPem = certs[0].publicKey.export({ type: "spki", format: "pem" }).toString();
      const leafKey = createPublicKey(leafPem);
      const der = leafKey.export({ type: "spki", format: "der" }) as Buffer;
      candidates.push({ key: leafKey, kid: "", pemFingerprint: sha256Hex(der) });
    } catch { /* aşağıda anahtar-yok olarak raporlanır */ }
  }
  if (candidates.length === 0) {
    reasons.push(kid ? "anahtar-bulunamadı" : "anahtar-yok");
    result.status = "dogrulanamadi";
    return result;
  }
  const signingOk = candidates.filter((k) => verifyWithKey(alg, jws.signingInput, jws.signature, k.key));
  if (signingOk.length === 0) {
    reasons.push("imza-geçersiz");
    result.keyFingerprint = candidates[0].pemFingerprint;
    result.status = "dogrulanmadi";
    return result;
  }
  const used = signingOk[0];
  result.keyFingerprint = used.pemFingerprint;

  // 6) Sertifika zinciri: imzalayan anahtar yaprakla aynı olmalı, zincir köke bağlanmalı.
  if (certs.length > 0) {
    const leafKey = certs[0].publicKey.export({ type: "spki", format: "der" }) as Buffer;
    if (sha256Hex(leafKey) !== used.pemFingerprint) reasons.push("sertifika-imza-anahtarı-uyuşmuyor");

    const at = opts.atSigningTime ? new Date(opts.atSigningTime) : iat !== null ? new Date(iat * 1000) : new Date(now);
    const atValid = !Number.isNaN(at.getTime()) ? at : new Date(now);
    for (const [i, c] of certs.entries()) {
      if (!certValidAt(c, atValid)) reasons.push(i === 0 ? "sertifika-tarihi-geçersiz" : "zincir-sertifikası-tarihi-geçersiz");
    }
    // Profil denetimi: yaprak imzalayan (CA değil), ara halkalar CA.
    for (const r of chainProfileReasons(certs)) reasons.push(r);
    // Zincir bağlantıları: leaf ← ara ← kök.
    for (let i = 0; i < certs.length - 1; i++) {
      if (!certs[i].verify(certs[i + 1].publicKey)) reasons.push("sertifika-zinciri-kopuk");
    }
    if (cfg.trustAnchorPem) {
      let anchor: X509Certificate;
      try { anchor = new X509Certificate(cfg.trustAnchorPem); } catch {
        reasons.push("güvenilir-kök-çözümlenemedi");
        anchor = certs[certs.length - 1];
      }
      const top = certs[certs.length - 1];
      // Kök, zincirin son halkası ya da doğrudan onu imzalayan çapa olabilir.
      const selfAnchor = String(top.fingerprint256 ?? "").replace(/:/g, "").toLowerCase()
        === String(anchor.fingerprint256 ?? "").replace(/:/g, "").toLowerCase();
      if (!selfAnchor && !top.verify(anchor.publicKey)) reasons.push("zincir-güvenilir-köke-bağlanmıyor");
    } else {
      warnings.push("zincir-çapa-yok");
    }
    // Kökün süresi yukarıdaki döngüde denetlendi. CA bayrağı (basicConstraints)
    // ve EKU profili `chainProfileReasons` ile zorlanır; keyUsage **bitleri**
    // Node API'sinde okunamaz — bu sınır README'de yazılı.
  } else {
    warnings.push("sertifika-zinciri-yok");
    if (typeof payload.signer === "string") result.signerSubject = payload.signer.slice(0, 200);
  }

  // 7) İptal bilgisi: yoksa "geçerli" denmez.
  const revStatus = String(ev.revocation?.status ?? "").trim().toLocaleLowerCase("tr-TR");
  if (REVOKED.has(revStatus)) {
    reasons.push("sertifika-iptal-edilmiş");
    result.status = "iptal";
    return result;
  }
  if (!GOOD.has(revStatus)) warnings.push("iptal-kontrolu-yapilmadi");

  result.status = reasons.length === 0 ? "dogrulandi" : "dogrulanmadi";
  return result;
}

/** Saklanan delili yeniden doğrular (anahtarlar bugünkü yapılandırmadan gelir). */
export function verifyStoredEvidence(
  evidence: ReceiptEvidence | null | undefined,
  contentHash: string,
  cfg: ReceiptKeyConfig,
  opts: VerifyOptions = {},
): ReceiptVerification {
  return verifyReceipt(evidence ?? null, contentHash, cfg, opts);
}

/** Kullanıcıya gösterilecek tek satır durum metni. */
/** Yaprak sertifika parmak izi (SHA-256 DER, hex) — görüntüleme için. */
export function certificateFingerprint(pem: string): string {
  try {
    return String(new X509Certificate(pem).fingerprint256 ?? "").replace(/:/g, "").toLowerCase();
  } catch {
    return "";
  }
}

export function verificationSummary(v: ReceiptVerification): string {
  switch (v.status) {
    case "dogrulandi": {
      const w = v.warnings.length ? ` · uyarı: ${v.warnings.join(", ")}` : "";
      return `Makbuz doğrulandı${v.signerSubject ? ` — ${v.signerSubject}` : ""}${w}`;
    }
    case "iptal": return "Makbuzdaki sertifika iptal edilmiş — nitelikli imza sayılmaz.";
    case "dogrulanmadi": return `Makbuz doğrulanmadı: ${v.reasons.join(", ") || "bilinmeyen neden"}.`;
    default: return `Makbuz doğrulanamadı: ${v.reasons.join(", ") || "doğrulama yapılandırılmamış"}.`;
  }
}

/** `dogrulandi` dışındaki durumlar nitelikli imza kaydına izin vermez. */
export function acceptableForQualified(v: ReceiptVerification): boolean {
  return v.status === "dogrulandi" && v.digestMatches;
}
