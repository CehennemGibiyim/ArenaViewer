/**
 * Nesne deposu **duruşu** (g-backup-dr kalanı) — "Object Lock var" demek için
 * yapılandırmayı okumak yetmez: yedeklerin gerçekten kilitli yazıldığını ve
 * uygulamanın `s3:PutObjectRetention` yetkisi olduğunu göstermek gerekir.
 *
 * Bu modül saf karar katmanıdır: adaptörün topladığı verileri (sürümleme,
 * Object Lock yapılandırması, yazma sondası) tek bir ok/uyarı/kritik kararına
 * ve **tek tek kanıt satırlarına** çevirir. Panel bu satırları gösterir; hiçbir
 * eksik "yeşil" sayılmaz.
 *
 * Dürüst sınır: buradaki denetim **uygulamanın gördüğü** kovayı denetler.
 * Kurumun DR defterine işlenmesi ve üretim bucket'ının politika onayı kurumun
 * sorumluluğundadır; panel yalnız kanıt üretir.
 */
import type { ObjectLockConfig, RetentionProbe, VersioningState } from "./storageAdapter";

export type PostureLevel = "ok" | "uyari" | "kritik" | "bilgi";

export interface PostureCheck {
  id: string;
  label: string;
  state: PostureLevel;
  detail: string;
}

export interface BucketPostureInput {
  storeKind: "fs" | "s3";
  storeLabel: string;
  versioning?: VersioningState;
  objectLock?: ObjectLockConfig;
  probe?: RetentionProbe;
  /** Sonda (yazma yetkisi denemesi) yapıldı mı — `?probe=1`. */
  probed: boolean;
  /** `S3_BACKUP_OBJECT_LOCK_DAYS` (yedekler için zorunlu kilit süresi). */
  backupLockDays?: number | null;
  /** `S3_BACKUP_OBJECT_LOCK_MODE`. */
  backupLockMode?: string | null;
}

export interface BucketPostureResult {
  ok: boolean;
  level: PostureLevel;
  text: string;
  checks: PostureCheck[];
}

const RANK: Record<PostureLevel, number> = { ok: 0, bilgi: 1, uyari: 2, kritik: 3 };

export function worstLevel(levels: readonly PostureLevel[]): PostureLevel {
  return levels.reduce<PostureLevel>((worst, l) => (RANK[l] > RANK[worst] ? l : worst), "ok");
}

/**
 * Duruş kararı. `ok` yalnız **hiç uyarı/kritik yoksa** true olur; "bilgi"
 * satırı (ör. sonda denenmedi) başarı sayılmaz ama engel de değildir — panelde
 * ayrıca "yazma yetkisi denenmedi" olarak görünür.
 */
export function bucketPosture(input: BucketPostureInput): BucketPostureResult {
  const checks: PostureCheck[] = [];

  if (input.storeKind === "fs") {
    checks.push({
      id: "store", label: "Depo arka ucu", state: "kritik",
      detail: `${input.storeLabel} — yerel disk nesne kilidi (WORM) ve sürümleme sağlamaz; üretimde S3/MinIO Object Lock önerilir.`,
    });
  } else {
    checks.push({
      id: "store", label: "Depo arka ucu", state: "ok",
      detail: `${input.storeLabel} — S3 uyumlu nesne deposu.`,
    });
  }

  if (input.storeKind === "s3") {
    const v = input.versioning ?? "bilinmiyor";
    if (v === "Enabled") {
      checks.push({ id: "versioning", label: "Sürümleme", state: "ok", detail: "Kovada sürümleme açık (üzerine yazma eski sürümü silmez)." });
    } else if (v === "Suspended") {
      checks.push({ id: "versioning", label: "Sürümleme", state: "kritik", detail: "Sürümleme askıya alınmış — Object Lock çalışmaz, yedek üzerine yazılabilir." });
    } else {
      checks.push({ id: "versioning", label: "Sürümleme", state: "uyari", detail: "Sürümleme durumu okunamadı (yetki/yanıt biçimi); doğrulanmadan 'açık' sayılmaz." });
    }

    const lock = input.objectLock;
    if (lock?.enabled) {
      const kural = lock.mode ? `${lock.mode}${lock.days ? ` · ${lock.days} gün varsayılan` : ""}` : "varsayılan kural yok";
      checks.push({ id: "object-lock", label: "Object Lock", state: "ok", detail: `Kovada Object Lock açık (${kural}).` });
    } else if (lock?.notConfigured) {
      checks.push({
        id: "object-lock", label: "Object Lock",
        state: input.backupLockDays ? "kritik" : "uyari",
        detail: input.backupLockDays
          ? "Kova Object Lock'suz oluşturulmuş ama yedekler kilit zorunlu — `backup:run` S3'te duracak."
          : "Kovada Object Lock yok; yedekler değiştirilemez (WORM) değil.",
      });
    } else {
      checks.push({ id: "object-lock", label: "Object Lock", state: "uyari", detail: "Object Lock yapılandırması okunamadı." });
    }

    if (input.backupLockDays == null) {
      checks.push({
        id: "lock-policy", label: "Yedek kilit politikası", state: "uyari",
        detail: "`S3_BACKUP_OBJECT_LOCK_DAYS` tanımlı değil — yedekler kilit süresi olmadan yazılır.",
      });
    } else {
      checks.push({
        id: "lock-policy", label: "Yedek kilit politikası", state: "ok",
        detail: `Yedekler ${input.backupLockMode ?? "COMPLIANCE"} · ${input.backupLockDays} gün Object Lock ile yazılır (env).`,
      });
    }

    if (!input.probed) {
      checks.push({
        id: "retention", label: "Yazma/saklama yetkisi", state: "bilgi",
        detail: "`s3:PutObjectRetention` yetkisi denenmedi — 'Duruşu denetle (yazma sondası)' ile kanıtlanır.",
      });
    } else if (!input.probe) {
      checks.push({ id: "retention", label: "Yazma/saklama yetkisi", state: "uyari", detail: "Sonda sonucu yok (istek tamamlanmadı)." });
    } else if (input.probe.ok) {
      checks.push({
        id: "retention", label: "Yazma/saklama yetkisi", state: "ok",
        detail: `Sonda nesnesi kilitli yazıldı ve saklama ayarlandı (PUT ?retention ${input.probe.retentionStatus}); temizlik ${input.probe.cleanupStatus || "denenmedi"}.`,
      });
    } else if (input.probe.retentionStatus === 403) {
      checks.push({
        id: "retention", label: "Yazma/saklama yetkisi", state: "kritik",
        detail: "`s3:PutObjectRetention` yetkisi YOK (403) — yedekler kilitli yazılamaz.",
      });
    } else {
      checks.push({
        id: "retention", label: "Yazma/saklama yetkisi", state: "uyari",
        detail: input.probe.error ?? "Sonda başarısız (ayrıntı yok).",
      });
    }
  }

  const level = worstLevel(checks.map((c) => c.state));
  const kritik = checks.filter((c) => c.state === "kritik").length;
  const uyari = checks.filter((c) => c.state === "uyari").length;
  const text = level === "ok"
    ? "Nesne deposu duruşu doğrulandı (sürümleme + Object Lock + yazma yetkisi)."
    : level === "kritik"
      ? `Nesne deposu duruşu DR için YETERSİZ — ${kritik} kritik${uyari ? `, ${uyari} uyarı` : ""}.`
      : level === "uyari"
        ? `Nesne deposu duruşunda ${uyari} uyarı var — yedek WORM garantisi doğrulanmadı.`
        : "Duruş kısmen doğrulandı; yazma yetkisi henüz denenmedi.";

  return { ok: level === "ok" || level === "bilgi", level, text, checks };
}

/** Panel/CSV için kısa metin: her kontrol tek satır (`✔/!/✗/·`). */
export function postureLines(result: BucketPostureResult): string[] {
  const mark: Record<PostureLevel, string> = { ok: "✔", uyari: "!", kritik: "✗", bilgi: "·" };
  return result.checks.map((c) => `${mark[c.state]} ${c.label}: ${c.detail}`);
}
