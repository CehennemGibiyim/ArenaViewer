/**
 * Çalışma dosyası depolama — **tek** yol (f-batch birleştirmesi).
 *
 * Tarayıcı yüklemesi (`POST /api/storage/upload`) ve toplu içe aktarma
 * worker'ı (`scripts/batch-worker.ts`) aynı depolama düzenini kullanır:
 * `dicom/<studyId>/<uuid>.bin` (şifreli) + `stored_files` satırı + çalışmada
 * `has_files`. Böylece iki yolun ürettiği veri birbirinden farklı olmaz ve
 * aynı sha256 ikinci kez depolanmaz.
 *
 * Sınır: bu katman **DICOM doğrulaması yapmaz** (çağıran doğrular); baytları
 * olduğu gibi saklar.
 */
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { storedFiles, studies } from "@/db/schema";
import { encryptBuffer } from "./crypto";
import { fileStorage } from "./storage";

export interface StoreStudyFileResult {
  stored: boolean;
  duplicate: boolean;
  sha256: string;
}

/** Çalışmaya dosya baytlarını yazar; aynı sha256 varsa tekrar yazmaz. */
export async function storeStudyFileBytes(p: {
  studyId: number;
  name: string;
  bytes: Uint8Array | Buffer;
}): Promise<StoreStudyFileResult> {
  const buf = Buffer.isBuffer(p.bytes) ? p.bytes : Buffer.from(p.bytes);
  const sha256 = createHash("sha256").update(buf).digest("hex");
  const dup = await db
    .select({ id: storedFiles.id })
    .from(storedFiles)
    .where(and(eq(storedFiles.studyId, p.studyId), eq(storedFiles.sha256, sha256)))
    .limit(1);
  if (dup[0]) return { stored: false, duplicate: true, sha256 };

  // Depolama adaptörü: yerel disk (.data) veya S3/MinIO (g-backup-dr).
  const rel = path.join("dicom", String(p.studyId), `${randomUUID()}.bin`);
  await fileStorage().put(rel, encryptBuffer(buf));
  await db.insert(storedFiles).values({ studyId: p.studyId, name: p.name.slice(0, 200), size: buf.length, path: rel, sha256 });
  await db.update(studies).set({ hasFiles: true, updatedAt: new Date() }).where(eq(studies.id, p.studyId));
  return { stored: true, duplicate: false, sha256 };
}
