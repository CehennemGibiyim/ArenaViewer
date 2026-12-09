/**
 * Harici KMS/Vault ile **imzalı anahtar sarmalama** (g-kms kalanı).
 *
 * Amaç: ana veri anahtarı (DEK) yapılandırmada/disk üzerinde **açık** durmaz.
 * DEK, KMS'teki ana şifreleme anahtarı (KEK) ile sarmalanır; uygulama yalnız
 * sarmalanmış metni saklar ve ihtiyaç anında çözer. KEK hiçbir zaman uygulamaya
 * gelmez (KMS/Vault içinde kalır).
 *
 * Neden imza: dış servisten gelen sarmalanmış anahtar/zarf yanıtı ağ üzerinde
 * değiştirilebilir. İstek gövdesi HMAC-SHA256 ile imzalanır, yanıtın
 * `x-kms-signature` başlığı (yoksa `signature` alanı) aynı anahtarla doğrulanır.
 * İmza tutmazsa **çözme/şifreleme yapılmaz** — sessiz kabul yok.
 *
 * Sınır (dürüst): bu modül istemcidir; KMS/Vault kurulumu, anahtar politikası,
 * HSM arkasında tutma ve denetim kaydı kurumun sorumluluğundadır. `local`
 * sağlayıcı yalnız geliştirme/test içindir (KEK uygulama sürecinde türetilir).
 */
import { createCipheriv, createDecipheriv, createHmac, hkdfSync, randomBytes, timingSafeEqual } from "node:crypto";

/** Sarmalanmış anahtar metninin öneki; yapılandırmada bununla taşınır. */
export const WRAPPED_PREFIX = "kms:v1:";

export interface WrappedKeyRecord {
  /** Sağlayıcı adı (`http`, `local`). */
  provider: string;
  /** KMS'teki KEK kimliği. */
  keyId: string;
  /** DEK kimliği (anahtarın kendisinden türetilir, sır sızdırmaz). */
  kid: string;
  createdAt: string;
  /** Sağlayıcının ürettiği sarmalanmış metin (base64 / kendi biçimi). */
  wrapped: string;
}

const TOKEN_RE = /^[A-Za-z0-9._-]{1,64}$/;
/** Ayırıcı çakışmasını önlemek için zaman ve sarmalanmış metin base64url taşınır. */
const b64u = (s: string) => Buffer.from(s, "utf8").toString("base64url");
const unb64u = (s: string) => {
  try { return Buffer.from(s, "base64url").toString("utf8"); } catch { return ""; }
};

/** Sarmalanmış kaydı tek satırlık yapılandırma metnine çevirir. */
export function packWrappedKey(r: WrappedKeyRecord): string {
  for (const t of [r.provider, r.keyId]) {
    if (!TOKEN_RE.test(t)) throw new Error(`KMS kaydı geçersiz alan: ${t}`);
  }
  if (!/^[0-9a-f]{8}$/.test(r.kid)) throw new Error(`KMS kaydı geçersiz anahtar kimliği: ${r.kid}`);
  if (!/^[0-9T:.\-Z]{10,40}$/.test(r.createdAt)) throw new Error("KMS kaydı geçersiz zaman");
  if (!r.wrapped || r.wrapped.length > 4096) throw new Error("KMS kaydı geçersiz sarmalanmış metin");
  return `${WRAPPED_PREFIX}${r.provider}:${r.keyId}:${r.kid}:${b64u(r.createdAt)}:${b64u(r.wrapped)}`;
}

/** Yapılandırma satırını çözer; biçim bozuksa `null` (sessiz kabul yok). */
export function parseWrappedKey(s: string): WrappedKeyRecord | null {
  const t = (s ?? "").trim();
  if (!t.startsWith(WRAPPED_PREFIX)) return null;
  const parts = t.slice(WRAPPED_PREFIX.length).split(":");
  if (parts.length !== 5) return null;
  const [provider, keyId, kid, tsPart, wrappedPart] = parts;
  if (!TOKEN_RE.test(provider) || !TOKEN_RE.test(keyId) || !/^[0-9a-f]{8}$/.test(kid)) return null;
  const createdAt = unb64u(tsPart);
  const wrapped = unb64u(wrappedPart);
  if (!/^[0-9T:.\-Z]{10,40}$/.test(createdAt) || !wrapped || wrapped.length > 4096) return null;
  return { provider, keyId, kid, createdAt, wrapped };
}

/**
 * Virgülle ayrılmış sarmalanmış anahtar listesini çözer.
 * Herhangi bir satır bozuksa **tamamı reddedilir** (yarım halka ile şifreleme
 * yapmak veri kaybı riskidir).
 */
export function parseWrappedKeyring(value: string): WrappedKeyRecord[] {
  const items = (value ?? "").split(",").map((x) => x.trim()).filter(Boolean);
  if (!items.length) return [];
  return items.map((it, i) => {
    const r = parseWrappedKey(it);
    if (!r) throw new Error(`Sarmalanmış anahtar ${i + 1} çözülemedi (biçim bozuk)`);
    return r;
  });
}

export interface WrapProvider {
  readonly name: string;
  /** DEK'i sağlayıcının KEK'i ile sarmalar; sarmalanmış metni döndürür. */
  wrap(dek: Buffer, keyId: string): Promise<string>;
  /** Sarmalanmış metni çözer; **32 bayt** DEK döndürmelidir. */
  unwrap(wrapped: string, keyId: string): Promise<Buffer>;
}

const isHex = (s: string) => /^[a-f0-9]{64}$/i.test(s);

/** Sabit zamanlı hex karşılaştırma (imza doğrulaması için). */
export function hexEqual(a: string, b: string): boolean {
  if (!isHex(a) || !isHex(b)) return false;
  const x = Buffer.from(a, "hex");
  const y = Buffer.from(b, "hex");
  return x.length === y.length && timingSafeEqual(x, y);
}

const hmacHex = (key: string, data: string) => createHmac("sha256", key).update(data).digest("hex");

export interface HttpKmsOptions {
  endpoint: string;
  token: string;
  /** İstek/yanıt imzası için paylaşılan sır. */
  hmacKey: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  now?: () => number;
}

/**
 * Genel HTTP KMS istemcisi (Vault Transit benzeri sözleşme):
 *   POST {endpoint}/wrap   { keyId, plaintext(base64), ts, nonce } → { ciphertext, keyId }
 *   POST {endpoint}/unwrap { keyId, ciphertext, ts, nonce }       → { plaintext(base64) }
 * İstek gövdesi `x-kms-signature` ile imzalanır; yanıt imzası
 * `HMAC(hmacKey, "<yol>\n<keyId>\n<değer>")` olarak doğrulanır.
 */
export class HttpKmsProvider implements WrapProvider {
  readonly name = "http";
  constructor(private readonly o: HttpKmsOptions) {}

  private async call(path: "/wrap" | "/unwrap", payload: Record<string, string>, keyId: string): Promise<{ value: string; keyId: string }> {
    const body = JSON.stringify({
      ...payload,
      ts: new Date(this.o.now?.() ?? Date.now()).toISOString(),
      nonce: randomBytes(8).toString("hex"),
    });
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.o.timeoutMs ?? 5000);
    let res: Response;
    try {
      const f = this.o.fetchImpl ?? fetch;
      res = await f(`${this.o.endpoint.replace(/\/+$/, "")}${path}`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${this.o.token}`,
          "x-kms-signature": hmacHex(this.o.hmacKey, body),
        },
        body,
        signal: controller.signal,
      });
    } finally {
      clearTimeout(timer);
    }
    const text = await res.text().catch(() => "");
    if (!res.ok) throw new Error(`KMS ${path} ${res.status}${text ? `: ${text.slice(0, 120)}` : ""}`);
    let json: { ciphertext?: string; plaintext?: string; keyId?: string; signature?: string };
    try {
      json = JSON.parse(text) as typeof json;
    } catch {
      throw new Error("KMS yanıtı JSON değil");
    }
    const value = (path === "/wrap" ? json.ciphertext : json.plaintext) ?? "";
    const respKeyId = json.keyId ?? keyId;
    if (!value) throw new Error(`KMS ${path} yanıtı boş`);
    const sig = res.headers.get("x-kms-signature") ?? json.signature ?? "";
    const expected = hmacHex(this.o.hmacKey, `${path}\n${respKeyId}\n${value}`);
    if (!hexEqual(sig, expected)) throw new Error(`KMS ${path} yanıt imzası doğrulanamadı`);
    return { value, keyId: respKeyId };
  }

  async wrap(dek: Buffer, keyId: string): Promise<string> {
    if (dek.length !== 32) throw new Error("Sarmalanacak DEK 32 bayt olmalıdır");
    const { value } = await this.call("/wrap", { keyId, plaintext: dek.toString("base64") }, keyId);
    return value;
  }

  async unwrap(wrapped: string, keyId: string): Promise<Buffer> {
    const { value } = await this.call("/unwrap", { keyId, ciphertext: wrapped }, keyId);
    const key = Buffer.from(value, "base64");
    if (key.length !== 32) throw new Error(`KMS çözdüğü anahtar 32 bayt değil (${key.length})`);
    return key;
  }
}

/** Yerel KEK türetimi (HKDF-SHA256) — **yalnız** geliştirme/test. */
export function deriveLocalKek(secret: string): Buffer {
  if (!secret || secret.length < 16) throw new Error("Yerel KEK için en az 16 karakterlik sır gerekir");
  return Buffer.from(hkdfSync("sha256", Buffer.from(secret, "utf8"), Buffer.from("atikviewer-kms-local", "utf8"), Buffer.from("kek", "utf8"), 32));
}

/**
 * Yerel (süreç içi) sarmalayıcı: KEK uygulamada olduğu için **harici KMS
 * yerine geçmez**; testler ve hava boşluklu ortamlar içindir. Biçim:
 * `v1.<iv>.<tag>.<ct>` (her parça base64).
 */
export class LocalWrapProvider implements WrapProvider {
  readonly name = "local";
  constructor(private readonly kek: Buffer) {
    if (kek.length !== 32) throw new Error("Yerel KEK 32 bayt olmalıdır");
  }

  async wrap(dek: Buffer, keyId: string): Promise<string> {
    if (dek.length !== 32) throw new Error("Sarmalanacak DEK 32 bayt olmalıdır");
    const iv = randomBytes(12);
    const c = createCipheriv("aes-256-gcm", this.kek, iv);
    c.setAAD(Buffer.from(keyId, "utf8"));
    const ct = Buffer.concat([c.update(dek), c.final()]);
    return ["v1", iv.toString("base64"), c.getAuthTag().toString("base64"), ct.toString("base64")].join(".");
  }

  async unwrap(wrapped: string, keyId: string): Promise<Buffer> {
    const parts = wrapped.split(".");
    if (parts.length !== 4 || parts[0] !== "v1") throw new Error("Sarmalanmış anahtar biçimi geçersiz");
    const iv = Buffer.from(parts[1], "base64");
    const tag = Buffer.from(parts[2], "base64");
    const ct = Buffer.from(parts[3], "base64");
    if (iv.length !== 12 || tag.length !== 16) throw new Error("Sarmalanmış anahtar bileşenleri geçersiz");
    const d = createDecipheriv("aes-256-gcm", this.kek, iv);
    d.setAAD(Buffer.from(keyId, "utf8"));
    d.setAuthTag(tag);
    const key = Buffer.concat([d.update(ct), d.final()]);
    if (key.length !== 32) throw new Error("Çözülen anahtar 32 bayt değil");
    return key;
  }
}

/** Sağlayıcı adı → örnek (yapılandırmadan). Testlerde enjeksiyon için açık. */
export function providerByName(name: string, cfg: { hmacKey: string; localSecret?: string }): WrapProvider {
  if (name === "local") return new LocalWrapProvider(deriveLocalKek(cfg.localSecret ?? ""));
  throw new Error(`Bilinmeyen KMS sağlayıcısı: ${name}`);
}
