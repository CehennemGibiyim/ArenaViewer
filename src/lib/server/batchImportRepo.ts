/**
 * Toplu içe aktarma kuyruğunun DB katmanı (f-batch).
 *
 * Tablo çalışma anında `CREATE TABLE IF NOT EXISTS` ile hazırlanır
 * (`auditDelivery`/`stowQueueRepo` deseni): kurulumda ek geçiş adımı gerekmez;
 * `batch_import_queue` tablosu drizzle şemasında da tanımlıdır.
 *
 * Dosya **baytları** DB'ye şifreli (`encryptText`) olarak yazılır; listeleme
 * ucu payload'ı asla döndürmez (sızıntı önleme). Kuyruk ögeleri dosya meta
 * verilerini (isim/boyut/sha/studyUid/modality) taşır. DB import'u dinamik
 * (testler DB olmadan saf karar katmanını sınar).
 */
import { decryptText, encryptText } from "@/lib/server/crypto";
import { canRunDdl } from "./schemaDdl";
import {
  DEFAULT_BATCH_LEASE_MS,
  applyBatchItemOutcome,
  batchProgressSummary,
  buildBatchErrorReport,
  planBatchImport,
  planBatchRoundDetailed,
  planNextBatchRound,
  type BatchItemInput,
  type BatchItemView,
} from "@/lib/batchImport";

let tableReady = false;
let dbRef: typeof import("@/db")["db"] | null = null;
let schemaRef: typeof import("@/db/schema") | null = null;

async function db() {
  if (!dbRef) dbRef = (await import("@/db")).db;
  return dbRef;
}
async function schema() {
  if (!schemaRef) schemaRef = await import("@/db/schema");
  return schemaRef;
}
async function audit() {
  return (await import("@/lib/server/audit")).audit;
}

export async function ensureBatchQueueTable(): Promise<void> {
  if (tableReady) return;
  // DDL **sahip rolün** işidir (migration). Uygulama rolü şema kuramıyorsa
  // denemeyiz: `42501` istek yolunu kilitliyordu (RLS yazma ölçümünde görüldü).
  if (!(await canRunDdl())) {
    tableReady = true;
    return;
  }
  const { asc, eq, sql } = await import("drizzle-orm");
  const d = await db();
  void asc; void eq;
  await d.execute(sql.raw(`CREATE TABLE IF NOT EXISTS batch_import_queue (\n    id serial PRIMARY KEY,\n    batch_id text NOT NULL,\n    name text NOT NULL,\n    size integer NOT NULL,\n    sha256 text NOT NULL DEFAULT '',\n    study_uid text NOT NULL DEFAULT '',\n    modality text NOT NULL DEFAULT '',\n    status text NOT NULL DEFAULT 'pending',\n    attempts integer NOT NULL DEFAULT 0,\n    last_error text NOT NULL DEFAULT '',\n    payload_cipher text,\n    owner text NOT NULL DEFAULT '',\n    claimed_by text NOT NULL DEFAULT '',\n    lease_until timestamptz,\n    last_attempt_at timestamp,\n    created_at timestamp NOT NULL DEFAULT now()\n  )`));
  await d.execute(sql.raw(`CREATE INDEX IF NOT EXISTS batch_queue_batch_idx ON batch_import_queue (batch_id, status)`));
  // Çoklu worker (pod) kilidi: eski kurulumda kolonlar yoksa eklenir.
  await d.execute(sql.raw(`ALTER TABLE batch_import_queue ADD COLUMN IF NOT EXISTS claimed_by text NOT NULL DEFAULT ''`));
  await d.execute(sql.raw(`ALTER TABLE batch_import_queue ADD COLUMN IF NOT EXISTS lease_until timestamptz`));
  tableReady = true;
}

/** Yeni bir kuyruk (batch) tanır; tablo çalışma anında hazırlanır, header satırı gerekmez. */
export async function createBatch(batchId: string): Promise<void> {
  await ensureBatchQueueTable();
  void batchId;
}

/** Kuyruk payload üst sınırı (tek dosya) — depolama sınırıyla aynı. */
export const MAX_QUEUE_PAYLOAD_BYTES = 300 * 1024 * 1024;

/**
 * Kuyruğa ögeleri ekler; aynı sha+isim dedupe edilir (saf karar planBatchImport).
 *
 * `payloads` verilirse dosya baytları **şifreli** olarak kuyruk satırına yazılır;
 * payload'ı olmayan öge worker'da açık hatayla `failed` olur (sessiz "done" yok).
 * Sınırı aşan payload yazılmaz, adı `skippedOversize` ile döner.
 */
export async function enqueueBatchItems(
  batchId: string,
  owner: string,
  items: BatchItemInput[],
  payloads?: Map<string, Uint8Array>
): Promise<{ accepted: number; skippedDuplicates: string[]; skippedOversize: string[] }> {
  await ensureBatchQueueTable();
  const { accepted, skippedDuplicates } = planBatchImport(items);
  const skippedOversize: string[] = [];
  if (accepted.length) {
    const t = await schema();
    const d = await db();
    await d.insert(t.batchImportQueue)
      .values(
        accepted.map((it) => {
          const bytes = payloads?.get(it.name);
          let payloadCipher: string | null = null;
          if (bytes) {
            if (bytes.byteLength > MAX_QUEUE_PAYLOAD_BYTES) skippedOversize.push(it.name);
            else payloadCipher = encryptText(Buffer.from(bytes).toString("base64"));
          }
          return {
            batchId,
            name: it.name,
            size: it.size,
            sha256: it.sha256 ?? "",
            studyUid: it.studyUid ?? "",
            modality: it.modality ?? "",
            owner,
            payloadCipher,
            createdAt: new Date(),
          };
        })
      )
      .onConflictDoNothing();
  }
  return { accepted: accepted.length, skippedDuplicates, skippedOversize };
}

/** DB satırını arındırılmış görünüme çevirir (payload asla dönmez). */
function toView(r: {
  id: number; name: string; size: number; sha256: string; studyUid: string; modality: string;
  status: string; attempts: number; lastError: string; lastAttemptAt: Date | null; createdAt: Date;
  claimedBy?: string | null; leaseUntil?: Date | null;
}): BatchItemView {
  return {
    id: r.id,
    name: r.name,
    size: r.size,
    sha256: r.sha256,
    studyUid: r.studyUid,
    modality: r.modality,
    status: r.status as BatchItemView["status"],
    attempts: r.attempts,
    lastError: r.lastError,
    lastAttemptAt: r.lastAttemptAt,
    createdAt: r.createdAt,
    claimedBy: r.claimedBy ?? "",
    leaseUntil: r.leaseUntil ?? null,
  };
}

/** Kuyruk ögelerini döndürür (batch bazlı, id artan sırada). */
export async function listBatchItems(batchId: string): Promise<BatchItemView[]> {
  await ensureBatchQueueTable();
  const { asc, eq } = await import("drizzle-orm");
  const t = await schema();
  const d = await db();
  const rows = await d.select().from(t.batchImportQueue).where(eq(t.batchImportQueue.batchId, batchId)).orderBy(asc(t.batchImportQueue.id));
  return rows.map(toView);
}

/** Kuyruğun sahibi (ilk ögeyi ekleyen); kuyruk yoksa `null`. */
export async function batchOwner(batchId: string): Promise<string | null> {
  await ensureBatchQueueTable();
  const { asc, eq } = await import("drizzle-orm");
  const t = await schema();
  const d = await db();
  const row = (await d.select({ owner: t.batchImportQueue.owner }).from(t.batchImportQueue)
    .where(eq(t.batchImportQueue.batchId, batchId)).orderBy(asc(t.batchImportQueue.id)).limit(1))[0];
  return row ? row.owner : null;
}

/** Bir ögenin baytlarını (şifreli kayıt) çözer; payload eksikse hata fırlatır. */
export function readBatchPayload(cipher: string): Uint8Array {
  if (!cipher) throw new Error("kuyruk ögesinde payload yok");
  return Buffer.from(decryptText(cipher), "base64");
}

/** Kuyruk ögelerini arındırılmış görünümde listeler (payload sızmaz). */
export async function publicBatchItems(batchId: string) {
  const items = await listBatchItems(batchId);
  return items.map((it) => ({
    id: it.id,
    name: it.name,
    size: it.size,
    studyUid: it.studyUid,
    modality: it.modality,
    status: it.status,
    attempts: it.attempts,
    lastError: it.lastError,
    exhausted: it.attempts >= 6,
    createdAt: it.createdAt.toISOString(),
  }));
}

/** Bir öge için tur sonucunu kaydet (done/failed + denetim). */
export async function recordBatchOutcome(
  item: BatchItemView,
  outcome: "done" | "failed",
  error = "",
  owner = ""
): Promise<BatchItemView> {
  const next = applyBatchItemOutcome(item, outcome, new Date(), error);
  const { eq } = await import("drizzle-orm");
  const t = await schema();
  const d = await db();
  await d.update(t.batchImportQueue)
    .set({
      status: next.status,
      attempts: next.attempts,
      lastError: next.lastError,
      lastAttemptAt: next.lastAttemptAt,
    })
    .where(eq(t.batchImportQueue.id, next.id));
  const a = await audit();
  await a(null, "batch.item_outcome", "batch_queue", next.id, {
    batch: item.name,
    outcome: next.status,
    attempts: next.attempts,
    error: next.lastError.slice(0, 300),
    owner,
  });
  return next;
}

/** Bir turun tasarlanan ögelerini (pending → due failed) döndürür. */
export async function planBatchRound(batchId: string, limit = 50): Promise<BatchItemView[]> {
  const items = await listBatchItems(batchId);
  return planNextBatchRound(items, { limit });
}

/** Kuyruk özeti (ilerleme + hata raporu) — listeleme ucu bu görünümü kullanır. */
export async function batchProgress(batchId: string) {
  const items = await listBatchItems(batchId);
  return {
    summary: batchProgressSummary(items),
    errors: buildBatchErrorReport(items),
  };
}

/** Ögenin şifreli payload'ını çözer (yoksa `null`). Listeleme ucu bunu çağırmaz. */
export async function readBatchPayloadById(id: number): Promise<Uint8Array | null> {
  await ensureBatchQueueTable();
  const { eq } = await import("drizzle-orm");
  const t = await schema();
  const d = await db();
  const row = (await d.select({ cipher: t.batchImportQueue.payloadCipher }).from(t.batchImportQueue).where(eq(t.batchImportQueue.id, id)).limit(1))[0];
  if (!row?.cipher) return null;
  return Buffer.from(decryptText(row.cipher), "base64");
}

export interface ClaimedRound {
  /** Gerçekten sahiplenilen ögeler (kilit alanları dolu). */
  round: BatchItemView[];
  bytes: number;
  deferred: number;
  truncatedBy: "adet" | "bayt" | null;
  nextCursor: number | null;
  oversized: string | null;
  staleReclaimed: number;
  activeLeases: number;
  /** Planlanmış ama yarışta başkasına kaptırılan öge sayısı. */
  lost: number;
}

/**
 * Çoklu worker (pod) için **atomik** sahiplenme (f-batch).
 *
 * Neden: birden çok worker aynı kuyruğa bakarsa aynı öge iki kez işlenebilir;
 * dosya iki kez depolanır/denetime iki kez yazılır. Burada öge, planın ardından
 * **koşullu UPDATE** ile sahiplenilir:
 * - `pending` → hâlâ pending ise,
 * - `failed` → hâlâ failed **ve** attempts değişmemişse (backoff bozulmaz),
 * - `processing` (süresi dolmuş) → kilidi hâlâ dolmuşsa.
 *
 * Kaybeden worker satırı almaz (`lost`); kilit süresi dolunca öge yeniden
 * sahiplenilebilir — çöken worker kalıcı kilit bırakmaz.
 */
export async function claimBatchRound(
  batchId: string,
  opts: { workerId: string; limit?: number; maxBytes?: number; cursorId?: number | null; now?: number; leaseMs?: number } = { workerId: "" },
): Promise<ClaimedRound> {
  await ensureBatchQueueTable();
  const workerId = (opts.workerId ?? "").trim();
  const now = opts.now ?? Date.now();
  const leaseMs = Math.max(1, opts.leaseMs ?? DEFAULT_BATCH_LEASE_MS);
  const items = await listBatchItems(batchId);
  const plan = planBatchRoundDetailed(items, {
    limit: opts.limit,
    maxBytes: opts.maxBytes,
    cursorId: opts.cursorId ?? null,
    now,
    workerId: workerId || "plan",
    leaseMs,
  });
  const t = await schema();
  const d = await db();
  const { and, eq, or, isNull, lt } = await import("drizzle-orm");
  const claimed: BatchItemView[] = [];
  let lost = 0;
  for (const planned of plan.round) {
    const src = items.find((i) => i.id === planned.id);
    if (!src) { lost++; continue; }
    const leaseExpired = or(isNull(t.batchImportQueue.leaseUntil), lt(t.batchImportQueue.leaseUntil, new Date(now)));
    const guard =
      src.status === "pending"
        ? eq(t.batchImportQueue.status, "pending")
        : src.status === "failed"
          ? and(eq(t.batchImportQueue.status, "failed"), eq(t.batchImportQueue.attempts, src.attempts))
          : and(eq(t.batchImportQueue.status, "processing"), leaseExpired);
    if (!workerId) { lost++; continue; }
    const rows = await d
      .update(t.batchImportQueue)
      .set({ status: "processing", claimedBy: workerId, leaseUntil: new Date(now + leaseMs) })
      .where(and(eq(t.batchImportQueue.id, src.id), guard))
      .returning();
    if (rows[0]) claimed.push(toView(rows[0]));
    else lost++;
  }
  return {
    round: claimed,
    bytes: claimed.reduce((n, i) => n + (Number.isFinite(i.size) && i.size > 0 ? i.size : 0), 0),
    deferred: plan.deferred,
    truncatedBy: plan.truncatedBy,
    nextCursor: plan.nextCursor,
    oversized: plan.oversized,
    staleReclaimed: plan.staleReclaimed,
    activeLeases: plan.activeLeases,
    lost,
  };
}

/**
 * Sahiplenilen ögenin sonucunu yazar. **Yalnız kilit sahibi** yazabilir
 * (`claimed_by = workerId`); kilit kaybedilmişse satır değişmez ve `ok:false`
 * döner — böylece geç biten bir worker başkasının sonucunu ezmez.
 */
export async function finishBatchClaim(p: {
  id: number;
  workerId: string;
  outcome: "done" | "failed";
  error?: string;
  filename?: string;
}): Promise<{ ok: boolean; item: BatchItemView | null; reason?: string }> {
  await ensureBatchQueueTable();
  const t = await schema();
  const d = await db();
  const { and, eq, sql } = await import("drizzle-orm");
  const rows = await d
    .update(t.batchImportQueue)
    .set({
      status: p.outcome,
      claimedBy: "",
      leaseUntil: null,
      attempts: sql`${t.batchImportQueue.attempts} + 1`,
      lastError: p.outcome === "done" ? "" : (p.error ?? "").slice(0, 1000),
      lastAttemptAt: new Date(),
    })
    .where(
      and(
        eq(t.batchImportQueue.id, p.id),
        eq(t.batchImportQueue.claimedBy, p.workerId),
        eq(t.batchImportQueue.status, "processing"),
      ),
    )
    .returning();
  if (!rows[0]) return { ok: false, item: null, reason: "kilit kaybedildi (başka worker sahiplendi)" };
  const item = toView(rows[0]);
  const a = await audit();
  await a(null, "batch.item_outcome", "batch_queue", item.id, {
    batch: p.filename ?? item.name,
    outcome: item.status,
    attempts: item.attempts,
    error: item.lastError.slice(0, 300),
    owner: p.workerId,
  }).catch(() => {});
  return { ok: true, item };
}

/** Uzun işlerde kilidi uzatır; kilit sahibi değilse `false`. */
export async function renewBatchLease(id: number, workerId: string, leaseMs = DEFAULT_BATCH_LEASE_MS): Promise<boolean> {
  await ensureBatchQueueTable();
  const t = await schema();
  const d = await db();
  const { and, eq } = await import("drizzle-orm");
  const rows = await d
    .update(t.batchImportQueue)
    .set({ leaseUntil: new Date(Date.now() + Math.max(1, leaseMs)) })
    .where(and(eq(t.batchImportQueue.id, id), eq(t.batchImportQueue.claimedBy, workerId), eq(t.batchImportQueue.status, "processing")))
    .returning({ id: t.batchImportQueue.id });
  return rows.length > 0;
}

/** İşi bırakır: öge yeniden `pending` olur (deneme sayılmaz, kilit serbest). */
export async function releaseBatchClaim(id: number, workerId: string): Promise<boolean> {
  await ensureBatchQueueTable();
  const t = await schema();
  const d = await db();
  const { and, eq } = await import("drizzle-orm");
  const rows = await d
    .update(t.batchImportQueue)
    .set({ status: "pending", claimedBy: "", leaseUntil: null })
    .where(and(eq(t.batchImportQueue.id, id), eq(t.batchImportQueue.claimedBy, workerId), eq(t.batchImportQueue.status, "processing")))
    .returning({ id: t.batchImportQueue.id });
  return rows.length > 0;
}
