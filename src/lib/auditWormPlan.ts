/**
 * g-audit-export — denetim arşivini **WORM** (Object Lock) deposuna aktarma planı.
 *
 * Neden saf modül: "hangi dosya, hangi anahtarla, ne kadar süre kilitli" kararı
 * tek yerde ve dosya sistemi/ağ olmadan test edilebilir olmalı. Sunucu yürütücüsü
 * (`server/auditWorm.ts`) yalnız bağlar.
 *
 * Tasarım kararları:
 *  1. **Varsayılan kapalı:** `AUDIT_WORM_BUCKET` tanımlı değilse hiçbir yükleme
 *     yapılmaz. Kurum Object Lock'lı kova hazırlamadan "WORM var" denemez.
 *  2. **İçerik adresli anahtar:** anahtar arşiv adını ve **şifreli içeriğin
 *     SHA-256**'sını taşır (`<prefix>/<yıl>/<ay>/<ad>-<sha12>.enc`). Aynı içerik
 *     aynı anahtara düşer; böylece tekrar koşular idempotent olur ve farklı
 *     içerik aynı anahtarı ezemez (Object Lock zaten ezmeye izin vermez, ama
 *     anahtar da bunu mimari olarak garanti eder).
 *  3. **Manifesto da kilitlenir:** yalnız şifreli gövde değil, HMAC imzalı
 *     manifesto da aynı saklama süresiyle yüklenir; aksi hâlde gövde doğrulanamaz.
 *  4. **Retention zorunlu ve sınırlı:** 1–3650 gün. Geçersiz değer sessizce
 *     0'a düşmez; varsayılana çekilirken **uyarı** üretilir (denetimde görünür).
 *  5. `AUDIT_WORM_MODE=required`: kova tanımlı değilken sağlık ekranı **hata**
 *     verir (sessiz "koruma var" yanılsaması olmaz).
 */
import { createHash } from "node:crypto";

export type WormLockMode = "COMPLIANCE" | "GOVERNANCE";

export type WormIssueSeverity = "hata" | "uyarı";

export interface WormIssue {
  severity: WormIssueSeverity;
  code: string;
  message: string;
}

export interface WormConfig {
  /** Kova tanımlı ve kullanılabilir mi? */
  enabled: boolean;
  bucket: string;
  endpoint: string;
  region: string;
  prefix: string;
  /** Kilidin süresi (gün) — Object Lock retain-until buradan hesaplanır. */
  days: number;
  mode: WormLockMode;
  /** Bir koşuda en çok yüklenecek arşiv (çift: gövde + manifesto). */
  maxPerRun: number;
  forcePathStyle: boolean;
}

export interface WormConfigResult {
  /** Yapılandırma eksik/geçersizse `null` — yükleme yapılmaz. */
  config: WormConfig | null;
  issues: WormIssue[];
  /** `AUDIT_WORM_REQUIRED=1` mi? */
  required: boolean;
}

export const DEFAULT_WORM_DAYS = 365;
export const MAX_WORM_DAYS = 3650;
export const DEFAULT_WORM_PREFIX = "audit-worm";
export const DEFAULT_WORM_MAX_PER_RUN = 10;
export const WORM_ARCHIVE_SUFFIX = ".enc";
export const WORM_MANIFEST_SUFFIX = ".manifest.json";

/** Arşiv adı güvenli mi? (yol kaçışı, ayırıcı, kontrol karakteri yok) */
export function isSafeArchiveName(name: string): boolean {
  if (!name || name.length > 200) return false;
  if (name.includes("/") || name.includes("\\") || name.includes("..")) return false;
  if (/[\u0000-\u001f]/.test(name)) return false;
  return /^[A-Za-z0-9._-]+$/.test(name);
}

/** Ön eki güvenli biçime getirir (baş/son eğik çizgi temizlenir). */
export function normalizeWormPrefix(raw: string): string {
  const p = (raw || "").trim().replace(/^\/+|\/+$/g, "");
  if (!p) return DEFAULT_WORM_PREFIX;
  if (p.includes("..") || p.includes("\\")) return DEFAULT_WORM_PREFIX;
  return /^[A-Za-z0-9._/-]+$/.test(p) ? p : DEFAULT_WORM_PREFIX;
}

function intInRange(raw: string | undefined, fallback: number, min: number, max: number): { value: number; invalid: boolean } {
  const t = (raw ?? "").trim();
  if (!t) return { value: fallback, invalid: false };
  const n = Number(t);
  if (!Number.isInteger(n) || n < min || n > max) return { value: fallback, invalid: true };
  return { value: n, invalid: false };
}

/** Ortam değişkenlerinden WORM yapılandırmasını okur (sır **döndürmez**, yalnız kimlik/uzunluk). */
export function wormConfig(env: Record<string, string | undefined> = process.env): WormConfigResult {
  const issues: WormIssue[] = [];
  const bucket = (env.AUDIT_WORM_BUCKET ?? "").trim();
  const endpoint = (env.AUDIT_WORM_ENDPOINT ?? "").trim();
  const accessKey = (env.AUDIT_WORM_ACCESS_KEY_ID ?? "").trim();
  const secretKey = (env.AUDIT_WORM_SECRET_ACCESS_KEY ?? "").trim();
  const required = (env.AUDIT_WORM_REQUIRED ?? "") === "1";

  const days = intInRange(env.AUDIT_WORM_DAYS, DEFAULT_WORM_DAYS, 1, MAX_WORM_DAYS);
  if (days.invalid) {
    issues.push({
      severity: "uyarı",
      code: "gun-gecersiz",
      message: `AUDIT_WORM_DAYS geçersiz (1–${MAX_WORM_DAYS} aralığında tamsayı olmalı); ${DEFAULT_WORM_DAYS} güne çekildi.`,
    });
  }
  const maxPerRun = intInRange(env.AUDIT_WORM_MAX_PER_RUN, DEFAULT_WORM_MAX_PER_RUN, 1, 500);
  if (maxPerRun.invalid) {
    issues.push({
      severity: "uyarı",
      code: "adet-gecersiz",
      message: `AUDIT_WORM_MAX_PER_RUN geçersiz (1–500); ${DEFAULT_WORM_MAX_PER_RUN} kullanılıyor.`,
    });
  }
  const modeRaw = (env.AUDIT_WORM_MODE ?? "").trim().toLowerCase();
  let mode: WormLockMode = "COMPLIANCE";
  if (modeRaw === "governance") mode = "GOVERNANCE";
  else if (modeRaw && modeRaw !== "compliance") {
    issues.push({
      severity: "uyarı",
      code: "mod-gecersiz",
      message: `AUDIT_WORM_MODE=«${modeRaw}» tanınmadı (compliance|governance); COMPLIANCE kullanılıyor.`,
    });
  }

  const missing: string[] = [];
  if (!bucket) missing.push("AUDIT_WORM_BUCKET");
  if (!endpoint) missing.push("AUDIT_WORM_ENDPOINT");
  if (!accessKey) missing.push("AUDIT_WORM_ACCESS_KEY_ID");
  if (!secretKey) missing.push("AUDIT_WORM_SECRET_ACCESS_KEY");

  if (missing.length > 0) {
    issues.push({
      severity: required ? "hata" : "uyarı",
      code: required ? "eksik-zorunlu" : "kapali",
      message:
        `WORM hedefi yapılandırılmadı (eksik: ${missing.join(", ")}). ` +
        (required
          ? "AUDIT_WORM_REQUIRED=1: denetim arşivi kilitli depoya aktarılamıyor — kurulum tamamlanmalı."
          : "Yükleme kapalı; Object Lock'lı kova hazırlanınca bu değişkenleri tanımlayın."),
    });
    return { config: null, issues, required };
  }

  let forcePathStyle = true;
  try {
    const u = new URL(endpoint);
    if (u.protocol !== "https:" && u.protocol !== "http:") throw new Error("şema");
    // Bulut S3 (amazonaws.com) sanal-host stili ister; MinIO/Ceph path-style.
    forcePathStyle = !/(^|\.)amazonaws\.com$/i.test(u.hostname);
    if (u.protocol === "http:" && !/^(127\.0\.0\.1|localhost)$/i.test(u.hostname)) {
      issues.push({
        severity: "uyarı",
        code: "tls-yok",
        message: "WORM uç noktası http:// — arşiv yüklemeleri şifresiz taşınır; üretimde https kullanın.",
      });
    }
  } catch {
    // Geçersiz adresle yükleme denemek yanıltıcı olur: hata seviyesinde raporla.
    issues.push({
      severity: "hata",
      code: "uc-gecersiz",
      message: `AUDIT_WORM_ENDPOINT geçersiz URL: «${endpoint}»`,
    });
    return { config: null, issues, required };
  }

  return {
    config: {
      enabled: true,
      bucket,
      endpoint,
      region: (env.AUDIT_WORM_REGION ?? "").trim() || "us-east-1",
      prefix: normalizeWormPrefix(env.AUDIT_WORM_PREFIX ?? ""),
      days: days.value,
      mode,
      maxPerRun: maxPerRun.value,
      forcePathStyle,
    },
    issues,
    required,
  };
}

/** Object Lock saklama bitişi (UTC). */
export function wormRetainUntil(now: Date, days: number): Date {
  const d = Math.max(1, Math.min(MAX_WORM_DAYS, Math.floor(days)));
  return new Date(now.getTime() + d * 24 * 60 * 60 * 1000);
}

/** S3 Object Lock başlığının beklediği biçim (saniye hassasiyet, Z). */
export function retainUntilHeader(d: Date): string {
  return `${d.toISOString().slice(0, 19)}Z`;
}

export interface WormObjectKeys {
  cipherKey: string;
  manifestKey: string;
}

/** Arşivin yanındaki manifestonun anahtarı (`runArchive` böyle yazar). */
export function archiveManifestKey(archiveKey: string): string {
  return `${archiveKey}${WORM_MANIFEST_SUFFIX}`;
}

/**
 * İçerik adresli nesne anahtarları. `cipherSha256` boş/geçersizse `null`:
 * kilitsiz bir "kimliksiz" anahtar üretmek yerine yükleme durdurulur.
 */
export function wormObjectKeys(archiveName: string, cipherSha256: string, cfg: Pick<WormConfig, "prefix">, now: Date): WormObjectKeys | null {
  if (!isSafeArchiveName(archiveName)) return null;
  const sha = (cipherSha256 ?? "").trim().toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(sha)) return null;
  // Klasör arşivin kendi tarihinden gelir. Koşu tarihi kullanılsaydı anahtar her ay
  // değişir, aynı arşivler her ay yeniden yüklenip yeniden kilitlenirdi.
  const [, yyyy = String(now.getUTCFullYear()), mm = String(now.getUTCMonth() + 1).padStart(2, "0")] = /(\d{4})-(0[1-9]|1[0-2])/.exec(archiveName) ?? [];
  const base = archiveName.replace(/\.enc$/, "");
  return {
    cipherKey: `${cfg.prefix}/${yyyy}/${mm}/${base}-${sha.slice(0, 12)}${WORM_ARCHIVE_SUFFIX}`,
    manifestKey: `${cfg.prefix}/${yyyy}/${mm}/${base}-${sha.slice(0, 12)}${WORM_MANIFEST_SUFFIX}`,
  };
}

export interface WormUploadItem {
  /** Kaynak (arşiv deposundaki) nesne anahtarı. */
  sourceKey: string;
  /** WORM kovasındaki hedef anahtar. */
  key: string;
  kind: "cipher" | "manifest";
  mode: WormLockMode;
  retainUntil: Date;
  retentionUntilHeader: string;
}

export interface WormSkip {
  sourceKey: string;
  reason: "zaten-yuklu" | "guvensiz-ad" | "sha-yok" | "arsiv-degil" | "sinir";
}

export interface WormPlan {
  uploads: WormUploadItem[];
  skips: WormSkip[];
  /** Yükleme planlanan arşiv sayısı (gövde + manifesto aynı arşive aittir). */
  archives: number;
  truncated: boolean;
}

export interface WormArchiveInput {
  /** Depodaki dosya adı/anahtarı (`audit/…/xxx.enc`). */
  key: string;
  /** Manifestodan gelen şifreli içerik SHA-256'sı (yoksa arşiv atlanır). */
  cipherSha256?: string;
}

/**
 * Hangi arşivlerin hangi anahtara, hangi kilit modu/süresiyle yükleneceğini
 * planlar. `existing` WORM kovasında **zaten bulunan** anahtarlardır (idempotent
 * koşu; Object Lock nesneyi ezer, gereksiz sürüm üretmeyiz).
 */
export function planWormUpload(
  archives: readonly WormArchiveInput[],
  cfg: WormConfig,
  now: Date,
  existing: ReadonlySet<string> = new Set(),
): WormPlan {
  const uploads: WormUploadItem[] = [];
  const skips: WormSkip[] = [];
  const retainUntil = wormRetainUntil(now, cfg.days);
  const header = retainUntilHeader(retainUntil);
  let plannedArchives = 0;
  let truncated = false;

  // Deterministik sıra: en yeni arşiv önce (ad ters sıralı) yüklensin.
  const sorted = [...archives].sort((a, b) => (a.key < b.key ? 1 : a.key > b.key ? -1 : 0));
  for (const a of sorted) {
    if (plannedArchives >= cfg.maxPerRun) {
      truncated = true;
      skips.push({ sourceKey: a.key, reason: "sinir" });
      continue;
    }
    const name = a.key.split("/").pop() ?? "";
    if (!name.endsWith(WORM_ARCHIVE_SUFFIX)) {
      skips.push({ sourceKey: a.key, reason: "arsiv-degil" });
      continue;
    }
    if (!isSafeArchiveName(name)) {
      skips.push({ sourceKey: a.key, reason: "guvensiz-ad" });
      continue;
    }
    const keys = wormObjectKeys(name, a.cipherSha256 ?? "", cfg, now);
    if (!keys) {
      skips.push({ sourceKey: a.key, reason: "sha-yok" });
      continue;
    }
    if (existing.has(keys.cipherKey) && existing.has(keys.manifestKey)) {
      skips.push({ sourceKey: a.key, reason: "zaten-yuklu" });
      continue;
    }
    plannedArchives += 1;
    const manifestSource = archiveManifestKey(a.key);
    if (!existing.has(keys.cipherKey)) {
      uploads.push({ sourceKey: a.key, key: keys.cipherKey, kind: "cipher", mode: cfg.mode, retainUntil, retentionUntilHeader: header });
    }
    if (!existing.has(keys.manifestKey)) {
      uploads.push({ sourceKey: manifestSource, key: keys.manifestKey, kind: "manifest", mode: cfg.mode, retainUntil, retentionUntilHeader: header });
    }
  }
  return { uploads, skips, archives: plannedArchives, truncated };
}

/** İnsan okunur özet (sağlık ekranı ve denetim ayrıntısı). */
export function formatWormSummary(plan: WormPlan): string {
  const parts = [`${plan.archives} arşiv`, `${plan.uploads.length} nesne`];
  if (plan.skips.length) {
    const byReason = new Map<string, number>();
    for (const s of plan.skips) byReason.set(s.reason, (byReason.get(s.reason) ?? 0) + 1);
    parts.push([...byReason.entries()].sort((a, b) => a[0].localeCompare(b[0], "tr")).map(([r, n]) => `${r}=${n}`).join(", "));
  }
  if (plan.truncated) parts.push("SINIR: kalan arşivler sonraki koşuda");
  return parts.join(" · ");
}

/** Sağlık/denetim için kısa içerik parmak izi (anahtar doğrulaması). */
export function wormKeyFingerprint(key: string): string {
  return createHash("sha256").update(key).digest("hex").slice(0, 12);
}
