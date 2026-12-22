import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

/**
 * Alan düzeyi AES-256-GCM şifreleme.
 * Anahtar önceliği: DATA_ENCRYPTION_KEY (base64, 32 bayt) → yoksa .data/enc.key dosyası (otomatik üretilir, 0600).
 * Üretimde anahtarı veritabanından ayrı bir KMS/ortam değişkeninde tutun.
 */
export const ENC_PREFIX = "enc:v1:";
/**
 * Anahtar kimliği taşıyan biçim (g-kms): `enc:v2:<kid>:<base64>`.
 * Rotasyon sonrası eski kayıtlar hangi anahtarla şifrelendiğini kendileri
 * söyler; böylece "eski anahtarla çöz, yeniyle şifrele" yeniden şifreleme
 * sırasında veri kaybı olmaz.
 */
export const ENC_PREFIX_V2 = "enc:v2:";
/** Çözülemeyen (anahtarı halkada olmayan ya da bozuk) değerin yerine dönen metin. */
export const UNREADABLE_TEXT = "[çözülemedi]";
const KID_RE = /^[0-9a-f]{8}$/;
export const DATA_DIR = path.join(/* turbopackIgnore: true */ process.cwd(), ".data");

/** Sarmalanmış (KMS) halkanın dosya yolu; `DATA_ENCRYPTION_KEYS_WRAPPED` yoksa okunur. */
export const WRAPPED_KEYS_FILE = path.join(DATA_DIR, "enc.keys.wrapped");

/**
 * Anahtar halkası (keyring): kimlik → anahtar. `currentKeyId` yazma için
 * kullanılan anahtardır; eski kimlikler yalnız okuma (çözme) içindir.
 * Süreç içi: yönetim paneli rotasyon başlattığında halka yeniden yüklenir.
 */
export interface KeyringEntry {
  kid: string;
  key: Buffer;
  /** Bu anahtarın üretildiği/aktive edildiği zaman (ISO). */
  since: string;
  current: boolean;
}
export interface Keyring {
  current: string;
  keys: Map<string, KeyringEntry>;
}

/**
 * Halka durumu süreç genelinde tektir. Next.js açılış kancasını, API uçlarını ve
 * sayfaları ayrı paketler; modül değişkeni olsaydı KMS'ten kurulan halka öbür
 * paketlerde görünmez, onlar yerel anahtara düşerdi.
 */
interface KeyState {
  base: Buffer | null;
  baseSource: "env" | "file";
  ring: Keyring | null;
  /** `installKeyring` ile kurulan halkanın kaynağı ("kms" iken ana anahtar uygulamada değildir). */
  ringSource: "env" | "file" | "kms" | null;
}
const g = globalThis as unknown as { __avKeyState?: KeyState };
const state: KeyState = (g.__avKeyState ??= { base: null, baseSource: "file", ring: null, ringSource: null });

/** Harici KMS yapılandırılmış mı? (sarmalanmış kayıt ortamda ya da dosyada) */
export function kmsConfigured(): boolean {
  return !!(process.env.DATA_ENCRYPTION_KEYS_WRAPPED ?? "").trim() || !!fs.statSync(WRAPPED_KEYS_FILE, { throwIfNoEntry: false })?.size;
}

/** KMS bekleniyor ama halka kurulamadı: şifreli kayıt okunamaz ve yazılamaz. */
export class KeyringUnavailableError extends Error {
  constructor() {
    super("Şifreleme anahtarları harici KMS'ten alınamadı; kayıt okunamaz ve yazılamaz. Yönetim → Güvenlik → «Halkayı KMS üzerinden kur» ile yeniden deneyin.");
    this.name = "KeyringUnavailableError";
  }
}

/** Okunamayan alanın yer tutucusu geri kaydedilmek istendi; asıl şifreli değer korunur. */
export class UnreadableFieldError extends Error {
  constructor() {
    super("Çözülemeyen bir alan yeniden kaydedilemez; asıl kayıt korunuyor. Şifreleme anahtarı için yöneticinize başvurun.");
    this.name = "UnreadableFieldError";
  }
}

/** Şifreleme reddinin HTTP karşılığı; başka bir hataysa `null` (çağıran yeniden fırlatır). */
export function encryptionRefusal(e: unknown): { error: string; status: 409 | 503 } | null {
  if (e instanceof KeyringUnavailableError) return { error: e.message, status: 503 };
  if (e instanceof UnreadableFieldError) return { error: e.message, status: 409 };
  return null;
}

/** Anahtar kimliği: anahtarın kendisinden türetilir (sır sızdırmaz, 8 hex). */
export function keyId(key: Buffer): string {
  return createHash("sha256").update(key).digest("hex").slice(0, 8);
}

function baseKey(): Buffer {
  if (state.base) return state.base;
  const env = process.env.DATA_ENCRYPTION_KEY;
  if (env) {
    const b = Buffer.from(env, "base64");
    if (b.length !== 32) throw new Error("DATA_ENCRYPTION_KEY base64 olarak 32 bayt olmalıdır");
    state.baseSource = "env";
    state.base = b;
    return b;
  }
  const file = path.join(DATA_DIR, "enc.key");
  fs.mkdirSync(DATA_DIR, { recursive: true });
  try {
    state.base = Buffer.from(fs.readFileSync(file, "utf8").trim(), "base64");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
    const created = randomBytes(32);
    try {
      fs.writeFileSync(file, created.toString("base64"), { mode: 0o600, flag: "wx" });
      state.base = created;
    } catch (w) {
      if ((w as NodeJS.ErrnoException).code !== "EEXIST") throw w;
      state.base = Buffer.from(fs.readFileSync(file, "utf8").trim(), "base64");
    }
  }
  state.baseSource = "file";
  return state.base;
}

/**
 * Ortamda ya da sunucu dosyasında duran anahtarlar (yeni anahtar üretmez). KMS'e
 * geçişte halkaya **yalnız okumak için** eklenir: eski kayıtlar rotasyonla KMS
 * anahtarına taşınana kadar açılabilir kalır.
 */
export function localReadKeys(env: Record<string, string | undefined> = process.env): Buffer[] {
  const raw = [...(env.DATA_ENCRYPTION_KEYS ?? "").split(","), env.DATA_ENCRYPTION_KEY ?? ""];
  try {
    raw.push(fs.readFileSync(path.join(DATA_DIR, "enc.key"), "utf8"));
  } catch {
    /* dosya yok */
  }
  return raw.map((x) => Buffer.from(x.trim(), "base64")).filter((b) => b.length === 32);
}

/**
 * Anahtar halkasını kurar.
 *  - `DATA_ENCRYPTION_KEYS` (virgülle ayrılmış base64 anahtarlar; EN SAĞDAKİ yazar),
 *  - `DATA_ENCRYPTION_KEY` (tek anahtar, geriye dönük uyumlu),
 *  - `.data/enc.key` (otomatik üretilen).
 * Eski anahtarlar yalnız çözme için tutulur; rotasyon tamamlanınca kaldırılır.
 *
 * KMS yapılandırılmışsa bu yedeklere **düşülmez** (`KeyringUnavailableError`):
 * eski kayıtlar açılmaz, yeni kayıtlar da KMS'in bilmediği anahtarla yazılırdı.
 */
export function getKeyring(): Keyring {
  if (state.ring) return state.ring;
  if (kmsConfigured()) throw new KeyringUnavailableError();
  const keys = new Map<string, KeyringEntry>();
  const multi = (process.env.DATA_ENCRYPTION_KEYS ?? "")
    .split(",")
    .map((x) => x.trim())
    .filter(Boolean);
  const list: Buffer[] = multi.length
    ? multi.map((b64) => {
        const b = Buffer.from(b64, "base64");
        if (b.length !== 32) throw new Error("DATA_ENCRYPTION_KEYS: her anahtar base64 olarak 32 bayt olmalıdır");
        return b;
      })
    : [baseKey()];
  const now = new Date().toISOString();
  list.forEach((key, i) => {
    const kid = keyId(key);
    keys.set(kid, { kid, key, since: now, current: i === list.length - 1 });
  });
  if (multi.length) state.baseSource = "env";
  state.ring = { current: keyId(list[list.length - 1]), keys };
  return state.ring;
}

/** Halka kullanılamıyorsa nedeni (KMS yanıt vermedi, ortam anahtarı bozuk); hazırsa `null`. */
export function keyringProblem(): string | null {
  try {
    getKeyring();
    return null;
  } catch (e) {
    return e instanceof Error ? e.message : String(e);
  }
}

/** Halkayı unutur; sonraki kullanımda ortam/dosya yeniden okunur (testler). */
export function resetKeyring(): void {
  state.ring = null;
  state.base = null;
  state.ringSource = null;
}

/**
 * Halkayı **doğrudan** kurar (g-kms: harici KMS'ten çözülen anahtarlar).
 * Anahtarlar yalnız süreç belleğindedir; diske yazılmaz. En sağdaki yazar.
 */
export function installKeyring(keys: Buffer[], opts: { source?: "env" | "file" | "kms" } = {}): string[] {
  if (!keys.length) throw new Error("Anahtar halkası boş olamaz");
  const now = new Date().toISOString();
  const map = new Map<string, KeyringEntry>();
  keys.forEach((key, i) => {
    if (key.length !== 32) throw new Error("Halka anahtarı 32 bayt olmalıdır");
    const kid = keyId(key);
    map.set(kid, { kid, key, since: now, current: i === keys.length - 1 });
  });
  state.ring = { current: keyId(keys[keys.length - 1]), keys: map };
  state.ringSource = opts.source ?? "env";
  return [...map.keys()];
}

/** Halkadaki anahtarların kimlikleri (sır içermez) — yönetim paneli için. */
export function keyringInfo(): { current: string; keys: { kid: string; since: string; current: boolean }[]; source: "env" | "file" | "kms" } {
  const r = getKeyring();
  return {
    current: r.current,
    keys: [...r.keys.values()].map(({ kid, since, current }) => ({ kid, since, current })),
    source: keySource(),
  };
}

export function keySource(): "env" | "file" | "kms" {
  if (state.ringSource) return state.ringSource;
  if (kmsConfigured()) return "kms";
  getKeyring();
  return state.baseSource;
}

/** Şifreli metin mi? (v1: tek anahtar, v2: anahtar kimlikli) */
export function isEncrypted(s: string): boolean {
  return s.startsWith(ENC_PREFIX) || s.startsWith(ENC_PREFIX_V2);
}

/**
 * Metni **aktif** anahtarla şifreler.
 *
 * Yeni kayıtlar `enc:v2:<kid>:…` biçimindedir: hangi anahtarla şifrelendiği
 * yazının kendisinde durur. Rotasyon tamamlanana kadar v1 (eski) kayıtlar da
 * okunmaya devam eder; `rexEncryptText` bunları v2'ye taşır.
 */
export function encryptText(plain: string): string {
  if (!plain || isEncrypted(plain)) return plain;
  if (plain === UNREADABLE_TEXT) throw new UnreadableFieldError();
  const ring = getKeyring();
  const key = ring.keys.get(ring.current)!.key;
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", key, iv);
  const ct = Buffer.concat([c.update(plain, "utf8"), c.final()]);
  return `${ENC_PREFIX_V2}${ring.current}:${Buffer.concat([iv, c.getAuthTag(), ct]).toString("base64")}`;
}

/** v1 (anahtar kimliksiz) metni herhangi bir halka anahtarıyla çözmeyi dener. */
function decryptV1(tag: string, body: string): string {
  const ring = getKeyring();
  const b = Buffer.from(body, "base64");
  const candidates = [...ring.keys.values()].sort((a, b2) => Number(b2.current) - Number(a.current));
  for (const { key } of candidates) {
    try {
      const d = createDecipheriv("aes-256-gcm", key, b.subarray(0, 12));
      d.setAuthTag(b.subarray(12, 28));
      void tag;
      return Buffer.concat([d.update(b.subarray(28)), d.final()]).toString("utf8");
    } catch {
      /* sıradaki anahtar */
    }
  }
  return UNREADABLE_TEXT;
}

export function decryptText(s: string): string {
  if (!s || !isEncrypted(s)) return s;
  try {
    if (s.startsWith(ENC_PREFIX_V2)) {
      const rest = s.slice(ENC_PREFIX_V2.length);
      const sep = rest.indexOf(":");
      const kid = rest.slice(0, sep);
      if (sep < 0 || !KID_RE.test(kid)) return UNREADABLE_TEXT;
      const key = getKeyring().keys.get(kid)?.key;
      if (!key) return UNREADABLE_TEXT; // anahtar artık halkada yok
      const b = Buffer.from(rest.slice(sep + 1), "base64");
      const d = createDecipheriv("aes-256-gcm", key, b.subarray(0, 12));
      d.setAuthTag(b.subarray(12, 28));
      return Buffer.concat([d.update(b.subarray(28)), d.final()]).toString("utf8");
    }
    return decryptV1(ENC_PREFIX, s.slice(ENC_PREFIX.length));
  } catch {
    return UNREADABLE_TEXT;
  }
}

/** Kaydın hangi anahtar kimliğiyle şifrelendiğini söyler (v1 → "v1"). */
export function encryptionKeyId(s: string): string {
  if (!isEncrypted(s)) return "";
  if (s.startsWith(ENC_PREFIX_V2)) {
    const rest = s.slice(ENC_PREFIX_V2.length);
    const kid = rest.slice(0, rest.indexOf(":"));
    return KID_RE.test(kid) ? kid : "";
  }
  return "v1";
}

/** Kayıt aktif anahtarla şifrelenmiş mi? Rotasyon ilerlemesi için. */
export function isCurrentKey(s: string): boolean {
  return isEncrypted(s) && encryptionKeyId(s) === getKeyring().current;
}

export function encryptBuffer(buf: Buffer): Buffer {
  const ring = getKeyring();
  const key = ring.keys.get(ring.current)!.key;
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", key, iv);
  const ct = Buffer.concat([c.update(buf), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), ct]);
}

/** İkili veriyi tek bir anahtarla açar; anahtar uymuyorsa `null`. */
function openBuffer(buf: Buffer, key: Buffer): Buffer | null {
  try {
    const d = createDecipheriv("aes-256-gcm", key, buf.subarray(0, 12));
    d.setAuthTag(buf.subarray(12, 28));
    return Buffer.concat([d.update(buf.subarray(28)), d.final()]);
  } catch {
    return null;
  }
}

/** İkili veri aktif anahtarla mı şifreli? (dosya biçimi anahtar kimliği taşımaz → denenir) */
export function isBufferOnCurrentKey(buf: Buffer): boolean {
  const ring = getKeyring();
  return openBuffer(buf, ring.keys.get(ring.current)!.key) !== null;
}

/**
 * İkili veri çözümü. Anahtar kimliği olmadan (v1 biçim) halkadaki tüm
 * anahtarlar denenir — rotasyon sırasında eski dosyalar okunabilir kalır.
 */
export function decryptBuffer(buf: Buffer): Buffer {
  const ring = getKeyring();
  const keys = [...ring.keys.values()].sort((a, b) => Number(b.current) - Number(a.current));
  for (const { key } of keys) {
    const plain = openBuffer(buf, key);
    if (plain) return plain;
  }
  throw new Error("Şifre çözülemedi (anahtar halkada yok)");
}
