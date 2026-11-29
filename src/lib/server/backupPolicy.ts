import type { PutOptions } from "@/lib/storageAdapter";

/** Fail-closed S3 WORM policy for scheduled backup objects. */
export function backupObjectLockOptions(
  storeKind: "fs" | "s3",
  env: Record<string, string | undefined> = process.env,
  now = new Date(),
): PutOptions["objectLock"] | undefined {
  if (storeKind === "fs") {
    if (env.BACKUP_REQUIRE_OBJECT_LOCK === "1") {
      throw new Error("BACKUP_REQUIRE_OBJECT_LOCK=1 iken FsStorage kullanılamaz; Object Lock destekli S3/MinIO ayarlayın.");
    }
    return undefined;
  }

  const rawDays = (env.S3_BACKUP_OBJECT_LOCK_DAYS ?? "").trim();
  const days = Number(rawDays);
  const mode = (env.S3_BACKUP_OBJECT_LOCK_MODE ?? "").trim().toUpperCase();
  if (!rawDays || !Number.isSafeInteger(days) || days < 1 || days > 36_500 || (mode !== "GOVERNANCE" && mode !== "COMPLIANCE")) {
    throw new Error("S3 yedekleri için S3_BACKUP_OBJECT_LOCK_DAYS (1..36500) ve S3_BACKUP_OBJECT_LOCK_MODE (GOVERNANCE|COMPLIANCE) zorunlu.");
  }
  const retainUntil = new Date(now.getTime() + days * 86_400_000);
  if (!Number.isFinite(retainUntil.getTime())) throw new Error("S3 Object Lock saklama tarihi geçersiz.");
  return { mode, retainUntil };
}
