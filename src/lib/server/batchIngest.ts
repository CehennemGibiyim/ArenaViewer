/**
 * Toplu içe aktarma — **gerçek** depolama adımı (f-batch).
 *
 * Önceki sürümde worker yalnız "boyut + UID biçimi" doğrulayıp ögeyi `done`
 * işaretliyordu; dosya hiçbir yere yazılmıyordu (sahte içe aktarma). Artık
 * başarılı öge **upload ile aynı depolama yolundan** (`studyFileRepo`) yazılır.
 *
 * Dürüst sınırlar:
 * - Çalışma kaydı yoksa dosya **uydurma bir çalışmaya** yazılmaz; öge
 *   `failed` olur ve neden açıkça yazılır (yeniden denenebilir — çalışma
 *   sonradan açılabilir).
 * - Baytlar diskte/S3'te şifreli tutulur; kuyruk payload'ı da şifrelidir.
 * - Oturumsuz iştir: kurum, diğer makine alımları gibi `INGEST_ORG`'dan gelir.
 */
import { db } from "@/db";
import { studies } from "@/db/schema";
import type { TenantScope } from "@/lib/tenant";
import { machineTenantScope } from "./machineScope";
import { storeStudyFileBytes } from "./studyFileRepo";
import { withTenantScope } from "./tenantContext";
import { studyUidCondition } from "./tenantRepo";

export const BATCH_MAX_FILE_BYTES = 300 * 1024 * 1024;

export type BatchIngestResult =
  | { ok: true; studyId: number; duplicate: boolean }
  | { ok: false; error: string };

/** Kuyruk ögesinin baytlarını çalışmanın dosya deposuna yazar. */
export async function ingestBatchBytes(p: {
  studyUid: string;
  name: string;
  bytes: Uint8Array;
}): Promise<BatchIngestResult> {
  const studyUid = (p.studyUid ?? "").trim();
  if (!studyUid) return { ok: false, error: "kuyruk ögesinde StudyInstanceUID yok" };
  if (p.bytes.byteLength === 0) return { ok: false, error: "kuyruk ögesinde payload yok" };
  if (p.bytes.byteLength > BATCH_MAX_FILE_BYTES) {
    return { ok: false, error: `dosya çok büyük (${p.bytes.byteLength} bayt > ${BATCH_MAX_FILE_BYTES})` };
  }
  const m = machineTenantScope();
  if (!m.ok) return { ok: false, error: m.error };
  return withTenantScope(m.scope, () => storeInScope(studyUid, p, m.scope));
}

async function storeInScope(studyUid: string, p: { name: string; bytes: Uint8Array }, scope: TenantScope): Promise<BatchIngestResult> {
  const row = (await db.select({ id: studies.id }).from(studies).where(studyUidCondition(studyUid, scope)).limit(1))[0];
  if (!row) {
    return {
      ok: false,
      error: `çalışma kaydı yok (StudyInstanceUID ${studyUid}) — dosya uydurma çalışmaya yazılmaz; çalışma açıldıktan sonra yeniden denenecek`,
    };
  }
  const stored = await storeStudyFileBytes({ studyId: row.id, name: p.name, bytes: p.bytes });
  return { ok: true, studyId: row.id, duplicate: stored.duplicate };
}
