/**
 * Yedek manifestinin **saf** çekirdeği (tarayıcı + sunucu).
 *
 * Neden ayrı dosya: `storageAdapter.ts` dosya sistemi/S3 için `node:fs` ve
 * `node:crypto` içe aktarır; yönetim paneli (istemci bileşeni) yalnız manifest
 * doğrulamasını kullanmak için onu içe aktardığında derleme `node:fs`
 * çözümlemesiyle düşüyordu. Manifest mantığı hiçbir G/Ç bilmez: burada
 * durur, `storageAdapter` bunu yeniden dışa aktarır (API değişmez).
 *
 * Sınır: SHA-256 **burada** hesaplanmaz (girdi olarak alınır). Özet üretimi
 * sunucuda (`createManifest`) yapılır; tarayıcı yalnız biçim ve alanları
 * doğrular.
 */

export interface BackupEntry {
  key: string;
  size: number;
  sha256: string;
  /** Dosya depoda AES-GCM ile şifreli mi (yani okurken çözülmeli mi)? */
  encrypted: boolean;
  /**
   * `sha256` hangi içeriğe ait:
   *  - `"plain"`: açık (şifre çözülmüş) içerik — normal durum, taşınabilir yedek,
   *  - `"cipher"`: depodaki şifreli baytlar — anahtar kaybolduğunda (çözülemez
   *    dosyalar) yalnız bütünlük denetimi yapılabilir, içerik doğrulanamaz.
   */
  shaScope: "plain" | "cipher";
}

export interface BackupManifest {
  format: "atikviewer-yedek";
  version: 1;
  createdAt: string;
  appVersion: string;
  /** Kaynak tanımı: "fs:./.data" ya da "s3:host/bucket". */
  source: string;
  entries: BackupEntry[];
  /** Toplam açık (şifre çözülmüş) bayt — kapasite planlaması için. */
  totalBytes: number;
}

/**
 * Anahtar güvenliği: yol kaçışı (`..`) ve mutlak yollar **reddedilir**.
 * Normalize eder ama temizlemez — sessizce düzeltmek, yanlış anahtarı doğru
 * sanmaya yol açar; bu yüzden `storageAdapter` sürümüyle birebir aynı davranış.
 */
export function safeKey(key: string): string {
  const k = (key || "").replace(/\\/g, "/").replace(/^\/+/, "");
  if (!k || k.split("/").some((p) => p === ".." || p === ".")) throw new Error(`Geçersiz nesne anahtarı: ${key}`);
  if (k.length > 512) throw new Error("Nesne anahtarı çok uzun");
  return k;
}

/** Manifesti JSON olarak serileştirir (sabit alan sırası). */
export function stringifyManifest(m: BackupManifest): string {
  return JSON.stringify(
    {
      format: m.format,
      version: m.version,
      createdAt: m.createdAt,
      appVersion: m.appVersion,
      source: m.source,
      totalBytes: m.totalBytes,
      entries: m.entries.map((e) => ({ key: e.key, size: e.size, sha256: e.sha256, encrypted: e.encrypted, shaScope: e.shaScope })),
    },
    null,
    2,
  );
}

/** Manifest JSON'unu doğrular (bozuk/elle düzenlenmiş yedek reddedilir). */
export function parseManifest(json: string): BackupManifest {
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch {
    throw new Error("Yedek manifesti geçerli JSON değil");
  }
  const o = (raw ?? {}) as Record<string, unknown>;
  if (o.format !== "atikviewer-yedek") throw new Error("Yedek biçimi tanınmıyor");
  if (o.version !== 1) throw new Error(`Desteklenmeyen yedek sürümü: ${String(o.version)}`);
  if (!Array.isArray(o.entries)) throw new Error("Yedek dosya listesi yok");
  const entries: BackupEntry[] = (o.entries as unknown[]).map((r, i) => {
    const e = (r ?? {}) as Record<string, unknown>;
    const key = safeKey(String(e.key ?? ""));
    if (!key) throw new Error("Yedek dosya kaydı geçersiz");
    const sha = String(e.sha256 ?? "");
    if (!/^[0-9a-f]{64}$/i.test(sha)) throw new Error("Yedek dosya kaydı geçersiz");
    const size = Number(e.size);
    if (!Number.isFinite(size) || size < 0) throw new Error("Yedek dosya kaydı geçersiz");
    const shaScope = e.shaScope === "cipher" ? "cipher" : "plain";
    return { key, size, sha256: sha.toLowerCase(), encrypted: e.encrypted === true || shaScope === "cipher", shaScope };
  });
  const totalBytes = entries.reduce((n, e) => n + e.size, 0);
  return {
    format: "atikviewer-yedek",
    version: 1,
    createdAt: String(o.createdAt ?? ""),
    appVersion: String(o.appVersion ?? ""),
    source: String(o.source ?? ""),
    entries,
    totalBytes: Number.isFinite(Number(o.totalBytes)) ? Number(o.totalBytes) : totalBytes,
  };
}
