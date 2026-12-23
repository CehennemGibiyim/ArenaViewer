/**
 * Harici KMS ile **anahtar halkası kurulumu** (g-kms kalanı).
 *
 * Akış: yapılandırmada (env `DATA_ENCRYPTION_KEYS_WRAPPED` ya da
 * `.data/enc.keys.wrapped`) yalnız **sarmalanmış** DEK'ler durur. Açılışta her
 * kayıt KMS/Vault'tan çözülür, anahtar kimliği (kid) kayıttakiyle karşılaştırılır
 * ve halka **yalnız bellekte** kurulur. Sarmalanmış metin değiştirilmişse ya da
 * KMS imzası tutmazsa halka kurulmaz — sessizce yanlış anahtarla şifreleme
 * yapılmaz (veri kaybı riski).
 *
 * Dürüst sınır: KEK'in HSM arkasında tutulması, KMS politikası, erişim denetimi
 * ve KMS denetim kaydı kurumun sorumluluğundadır. Uygulama yalnız istemci
 * tarafını ve doğrulamayı sağlar. `local` sağlayıcı geliştirme/test içindir.
 */
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import { installKeyring, keyId, keyringProblem, localReadKeys, kmsConfigured, WRAPPED_KEYS_FILE } from "./crypto";
import {
  deriveLocalKek, HttpKmsProvider, LocalWrapProvider, packWrappedKey, parseWrappedKeyring,
  type WrapProvider, type WrappedKeyRecord,
} from "@/lib/kmsWrap";

export { WRAPPED_KEYS_FILE };

/** KMS bağlantısı (`KMS_*`); sarmalanmış kayıt olmadan da okunur. */
export interface KmsSettings {
  provider: "http" | "local";
  endpoint: string | null;
  token: string | null;
  hmacKey: string;
  /** KMS'teki KEK kimliği (http sağlayıcı). */
  keyId: string;
}

export interface KmsConfig extends KmsSettings {
  /** Ham yapılandırma: virgülle ayrılmış sarmalanmış kayıtlar. */
  wrapped: string;
  source: "env" | "file";
}

export function kmsSettings(env: Record<string, string | undefined> = process.env): KmsSettings {
  return {
    provider: ((env.KMS_PROVIDER ?? "").trim() || (env.KMS_ENDPOINT ? "http" : "local")) as "http" | "local",
    endpoint: (env.KMS_ENDPOINT ?? "").trim() || null,
    token: (env.KMS_TOKEN ?? "").trim() || null,
    hmacKey: (env.KMS_HMAC_KEY ?? "").trim(),
    keyId: (env.KMS_KEY_ID ?? "").trim(),
  };
}

/**
 * KMS yapılandırmasını okur; yoksa `null`. Eksik alan **açık hataya** dönüşür
 * (`error` alanı) — yarım yapılandırmayla şifreleme başlamaz.
 */
export function kmsConfig(env: Record<string, string | undefined> = process.env): KmsConfig | null {
  const rawEnv = (env.DATA_ENCRYPTION_KEYS_WRAPPED ?? "").trim();
  let wrapped = rawEnv;
  let source: "env" | "file" = "env";
  if (!wrapped) {
    try {
      if (fs.existsSync(WRAPPED_KEYS_FILE)) {
        wrapped = fs.readFileSync(WRAPPED_KEYS_FILE, "utf8").trim();
        source = "file";
      }
    } catch {
      wrapped = "";
    }
  }
  if (!wrapped) return null;
  return { ...kmsSettings(env), wrapped, source };
}

/**
 * Yeni bir veri anahtarı sarmalanabilir mi? **İlk** anahtar üretilirken henüz
 * sarmalanmış kayıt yoktur, bu yüzden yalnız bağlantı ayarlarına bakılır.
 */
export function canWrap(env: Record<string, string | undefined> = process.env): boolean {
  if (!(env.KMS_PROVIDER ?? "").trim() && !(env.KMS_ENDPOINT ?? "").trim()) return false;
  try {
    const s = kmsSettings(env);
    providerFromConfig(s, env);
    return !!s.keyId;
  } catch {
    return false;
  }
}

/** Yapılandırmadan sağlayıcı üretir; eksik alanlarda açık hata. */
export function providerFromConfig(
  cfg: KmsSettings,
  env: Record<string, string | undefined> = process.env,
  fetchImpl?: typeof fetch,
): WrapProvider {
  if (cfg.provider === "http") {
    if (!cfg.endpoint) throw new Error("KMS_ENDPOINT tanımlı değil (http sağlayıcı)");
    if (!cfg.token) throw new Error("KMS_TOKEN tanımlı değil (http sağlayıcı)");
    if (!cfg.hmacKey || cfg.hmacKey.length < 16) throw new Error("KMS_HMAC_KEY tanımlı değil ya da çok kısa (≥16)");
    if (!cfg.keyId) throw new Error("KMS_KEY_ID tanımlı değil (http sağlayıcı)");
    return new HttpKmsProvider({ endpoint: cfg.endpoint, token: cfg.token, hmacKey: cfg.hmacKey, fetchImpl });
  }
  const secret = (env.KMS_LOCAL_KEK ?? "").trim();
  if (!secret) throw new Error("KMS_LOCAL_KEK tanımlı değil (local sağlayıcı)");
  return new LocalWrapProvider(deriveLocalKek(secret));
}

export interface KmsStatus {
  configured: boolean;
  /** Bağlantı ayarları yeni anahtar sarmalamaya yetiyor (ilk anahtar da böyle üretilir). */
  canWrap: boolean;
  /** Halkanın kaynağı: env dosyası mı, sunucu dosyası mı. */
  source: "env" | "file" | null;
  provider: string | null;
  endpointHost: string | null;
  /** Yapılandırmadaki sarmalanmış kayıtlar (yalnız kimlik/zaman; sarmalanmış metin gösterilmez). */
  keys: { kid: string; keyId: string; createdAt: string }[];
  /** Yapılandırma/biçim hatası (varsa) — panelde kırmızı. */
  error: string | null;
}

/** Sır içermeyen durum özeti (panel/sağlık denetimi). */
export function kmsStatus(env: Record<string, string | undefined> = process.env): KmsStatus {
  const cfg = kmsConfig(env);
  if (!cfg) {
    return { configured: false, canWrap: canWrap(env), source: null, provider: null, endpointHost: null, keys: [], error: null };
  }
  let endpointHost: string | null = null;
  if (cfg.endpoint) {
    try { endpointHost = new URL(cfg.endpoint).host; } catch { endpointHost = "geçersiz-adres"; }
  }
  let records: WrappedKeyRecord[] = [];
  let error: string | null = null;
  try {
    records = parseWrappedKeyring(cfg.wrapped);
  } catch (e) {
    error = e instanceof Error ? e.message : String(e);
  }
  return {
    configured: true,
    canWrap: canWrap(env),
    source: cfg.source,
    provider: cfg.provider,
    endpointHost,
    keys: records.map((r) => ({ kid: r.kid, keyId: r.keyId, createdAt: r.createdAt })),
    error,
  };
}

export interface KmsInitResult {
  ok: boolean;
  configured: boolean;
  provider: string | null;
  kids: string[];
  error?: string;
}

/**
 * Sarmalanmış halkayı çözer ve `crypto.installKeyring` ile kurar.
 * `provider` enjeksiyonu testler içindir. Hiçbir sır günlüğe/yanıta yazılmaz.
 */
export async function initKeyringFromKms(opts: {
  env?: Record<string, string | undefined>;
  provider?: WrapProvider;
  now?: string;
} = {}): Promise<KmsInitResult> {
  const env = opts.env ?? process.env;
  const cfg = kmsConfig(env);
  if (!cfg) return { ok: false, configured: false, provider: null, kids: [] };
  let records: WrappedKeyRecord[];
  let provider: WrapProvider;
  try {
    records = parseWrappedKeyring(cfg.wrapped);
    if (!records.length) return { ok: false, configured: true, provider: cfg.provider, kids: [], error: "Sarmalanmış anahtar listesi boş" };
    provider = opts.provider ?? providerFromConfig(cfg, env);
  } catch (e) {
    return { ok: false, configured: true, provider: cfg.provider, kids: [], error: e instanceof Error ? e.message : String(e) };
  }
  const keys: Buffer[] = [];
  for (const r of records) {
    try {
      const dek = await provider.unwrap(r.wrapped, r.keyId);
      if (keyId(dek) !== r.kid) {
        return {
          ok: false, configured: true, provider: provider.name, kids: [],
          error: `Anahtar kimliği uyuşmuyor (kayıt ${r.kid}); sarmalanmış metin değiştirilmiş olabilir`,
        };
      }
      keys.push(dek);
    } catch (e) {
      return {
        ok: false, configured: true, provider: provider.name, kids: [],
        error: `KMS çözme başarısız (${r.kid}): ${e instanceof Error ? e.message : String(e)}`,
      };
    }
  }
  // Yazan anahtar KMS'tendir; yerel anahtarlar yalnız eski kayıtları okumak için kalır.
  installKeyring([...localReadKeys(env), ...keys], { source: "kms" });
  return { ok: true, configured: true, provider: provider.name, kids: keys.map(keyId) };
}

/**
 * Next.js dışında çalışan betikler (yedek, toplu içe aktarma, `--direct` rotasyon)
 * için: KMS yapılandırılmışsa halkayı kurar. Kurulamazsa hata fırlatır — betik
 * yanlış anahtarla yazmaz.
 */
export async function ensureKeyring(): Promise<void> {
  if (!kmsConfigured() || keyringProblem() === null) return;
  const r = await initKeyringFromKms();
  if (!r.ok) throw new Error(`Şifreleme anahtarları KMS'ten alınamadı: ${r.error ?? "bilinmeyen hata"}`);
}

/** Yapılandırmanın yalnız verilen anahtarı taşıyan hâli (eski anahtarlar çıkarılırken). */
export function wrappedConfigFor(kid: string, env: Record<string, string | undefined> = process.env): string {
  return parseWrappedKeyring(kmsConfig(env)?.wrapped ?? "").filter((r) => r.kid === kid).map(packWrappedKey).join(",");
}

/**
 * Yeni DEK üretir ve KMS ile sarmalar. Dönen `wrapped` satırı yapılandırmaya
 * (env `DATA_ENCRYPTION_KEYS_WRAPPED=eski,yeni`) eklenir; **DEK açık verilmez**
 * (operatörün buna ihtiyacı yoktur, sızma yüzeyi küçülür).
 */
export async function wrapNewDek(opts: {
  provider: WrapProvider;
  keyId: string;
  existing?: string;
  now?: string;
  dek?: Buffer;
}): Promise<{ record: WrappedKeyRecord; packed: string; fullConfig: string }> {
  const dek = opts.dek ?? randomBytes(32);
  if (dek.length !== 32) throw new Error("DEK 32 bayt olmalıdır");
  const wrapped = await opts.provider.wrap(dek, opts.keyId);
  const record: WrappedKeyRecord = {
    provider: opts.provider.name,
    keyId: opts.keyId,
    kid: keyId(dek),
    createdAt: opts.now ?? new Date().toISOString(),
    wrapped,
  };
  const packed = packWrappedKey(record);
  const existing = (opts.existing ?? "").trim();
  return { record, packed, fullConfig: existing ? `${existing},${packed}` : packed };
}
