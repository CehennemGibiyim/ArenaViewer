import { DATA_DIR } from "./crypto";
import { FsStorage, S3Storage, s3FromEnv, type StorageAdapter } from "@/lib/storageAdapter";

/**
 * Etkin depolama adaptörü (g-backup-dr).
 *
 * Seçim yalnız ortamdan yapılır: `S3_ENDPOINT`/`S3_BUCKET`/`S3_ACCESS_KEY_ID`/
 * `S3_SECRET_ACCESS_KEY` tanımlıysa S3, değilse yerel disk (`.data/`). Uygulama,
 * worker'lar ve zamanlanmış yedek aynı seçimi kullanır — yedek başka bir depoya
 * bakarsa manifest gerçek dosyaları doğrulamaz.
 *
 * Adaptör her istekte yeniden kurulmaz: süreç ömrü boyunca önbelleklenir.
 */
let cached: StorageAdapter | null = null;

export function setStorage(a: StorageAdapter | null): void {
  cached = a;
}

/** Testler için önbelleği temizler. */
export function resetStorage(): void {
  cached = null;
}

export function fileStorage(): StorageAdapter {
  if (cached) return cached;
  const env = s3FromEnv();
  cached = env ? new S3Storage(env) : new FsStorage(DATA_DIR);
  return cached;
}
