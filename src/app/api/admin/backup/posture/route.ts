import { NextRequest, NextResponse } from "next/server";
import { audit } from "@/lib/server/audit";
import { authorize } from "@/lib/server/auth";
import { enterTenantScope } from "@/lib/server/tenantContext";
import { fileStorage } from "@/lib/server/storage";
import { S3Storage, type ObjectLockConfig, type RetentionProbe, type VersioningState } from "@/lib/storageAdapter";
import { bucketPosture, type BucketPostureInput } from "@/lib/bucketPosture";

export const dynamic = "force-dynamic";

/**
 * Nesne deposu **duruş denetimi** (g-backup-dr) — yalnız yönetici.
 *
 * GET               → kova sürümleme + Object Lock yapılandırması (salt okuma).
 * GET `?probe=1`    → ek olarak **yazma sondası**: kilitli sonda nesnesi yazılır,
 *                     `PUT ?retention` denenir (s3:PutObjectRetention), nesne
 *                     temizlenir. Sonda depoya küçük bir nesne yazar; bu yüzden
 *                     yalnız açık istekle (düğme) çalışır ve denetime yazılır.
 *
 * "Object Lock var" demek için yapılandırmayı okumak yetmez: yedeklerin kilitli
 * yazılabildiğini kanıtlayan şey yazma sondasıdır. Sınır: bu denetim uygulamanın
 * gördüğü kovayı denetler; kurumun üretim politikası/DR defteri onayı kurumdadır.
 */
export async function GET(req: NextRequest) {
  const a = await authorize(req, ["yonetici"]);
  if ("error" in a) return a.error;
  // Sistem geneli yedek/duruş denetimi: kurum filtresi bilinçli olarak YOK.
  enterTenantScope({ mode: "tum" });

  const probe = req.nextUrl.searchParams.get("probe") === "1";
  const store = fileStorage();
  const errors: string[] = [];
  const input: BucketPostureInput = {
    storeKind: store.kind,
    storeLabel: (() => {
      try { return store.describe(); } catch { return "bilinmiyor"; }
    })(),
    probed: probe,
    backupLockDays: Number(process.env.S3_BACKUP_OBJECT_LOCK_DAYS ?? "") || null,
    backupLockMode: (process.env.S3_BACKUP_OBJECT_LOCK_MODE ?? "").trim() || null,
  };
  let versioning: VersioningState | null = null;
  let objectLock: ObjectLockConfig | null = null;
  let probeResult: RetentionProbe | null = null;

  if (store instanceof S3Storage) {
    try {
      versioning = await store.bucketVersioning();
      input.versioning = versioning;
    } catch (e) {
      errors.push(`Sürümleme okunamadı: ${e instanceof Error ? e.message : String(e)}`);
    }
    try {
      objectLock = await store.objectLockConfiguration();
      input.objectLock = objectLock;
    } catch (e) {
      errors.push(`Object Lock okunamadı: ${e instanceof Error ? e.message : String(e)}`);
    }
    if (probe) {
      try {
        probeResult = await store.probeObjectRetention();
        input.probe = probeResult;
        if (probeResult.error) errors.push(probeResult.error);
      } catch (e) {
        errors.push(`Yazma sondası başarısız: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
  } else {
    // Yerel disk: Object Lock/sürümleme yok — sonda anlamsız, açıkça söylenir.
    errors.push("Etkin depo yerel disk (S3 değil): sürümleme/Object Lock denetlenemez.");
  }

  const posture = bucketPosture(input);
  if (probe) {
    await audit(a.user, "backup.posture", "storage", "", {
      level: posture.level,
      ok: posture.ok,
      kind: store.kind,
      retentionStatus: probeResult?.retentionStatus ?? 0,
      versioning: versioning ?? "yok",
      objectLock: objectLock?.enabled ?? false,
    });
  }

  return NextResponse.json({
    ...posture,
    store: input.storeLabel,
    kind: store.kind,
    probed: probe,
    versioning,
    objectLock,
    probe: probeResult,
    errors,
    at: new Date().toISOString(),
  });
}
