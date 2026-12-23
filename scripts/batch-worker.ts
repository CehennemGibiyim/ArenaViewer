/**
 * Toplu içe aktarma kuyruğu worker'ı — f-batch.
 *
 * Klasör/seri toplu içe aktarmada ögeleri arka planda sıraya alır:
 * 1. manifest (dosya meta verileri) → kuyruka enqueue (dedupe + sınır),
 * 2. tur: pending → due failed ögeleri birer alır, DICOM'u gerçek
 *    `dicom-parser` ile doğrular (Study UID/modalite/hasta),
 * 3. başarılı → done; **geçersiz DICOM** → failed (yeniden denemEZ),
 *    **ağ/5xx** → failed ( yeniden denebilir, backoff ile),
 * 4. ilerleme + hata raporu kuyruk durumları üzerinden üretilir (tahmin yok).
 *
 * DB okuma/yazma `batchImportRepo.ts`; bu scriptقرارman satın alır:
 *   BATCH_MANIFEST=manifest.json npm run batch:worker -- --once
 *   (tek tur: --once; kalıcı worker'da döngü)
 *
 * Çıkış kodu: 0 = tur tamam, 1 = hata, 2 = yapılandırma hatası.
 */
import { createHash, randomUUID } from "node:crypto";
import * as dicomParser from "dicom-parser";
import {
  batchProgressSummary,
  batchRetryDelayMs,
  buildBatchErrorReport,
  isRetryableBatchError,
  MAX_BATCH_ATTEMPTS,
  planBatchRoundDetailed,
  publicBatchItem,
  type BatchItemView,
} from "../src/lib/batchImport";
import { batchImportPolicy, runQueueRound } from "../src/lib/queueRunner";
import {
  claimBatchRound,
  createBatch,
  enqueueBatchItems,
  finishBatchClaim,
  listBatchItems,
  readBatchPayloadById,
} from "../src/lib/server/batchImportRepo";
import { readFileSync, existsSync } from "node:fs";
import os from "node:os";

const BASE = (process.env.HIS_BASE_URL || "http://127.0.0.1:3000").replace(/\/$/, "");

/** Manifest biçimi: { items: [{ name, size?, path?, sha256? }] } */
export interface BatchManifest {
  batchId?: string;
  /** `studyUid`/`modality` opsiyonel: verilmezse DICOM'dan okunur. */
  items: { name: string; size?: number; path?: string; sha256?: string; studyUid?: string; modality?: string }[];
}

/** Manifest dosyasını oku + normalleştir; hata fırlatır. */
export function loadManifest(p: string): BatchManifest {
  const raw = readFileSync(p, "utf8");
  const parsed = JSON.parse(raw) as unknown;
  if (!parsed || typeof parsed !== "object" || !Array.isArray((parsed as BatchManifest).items)) {
    throw new Error("manifest: items dizisi yok");
  }
  return parsed as BatchManifest;
}

/** Dosyanın sha256'ını hesaplar (baytlar readFileSync ile). */
export function sha256Of(path: string): string {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

/**
 * Bir öge için DICOM doğrulama: `dicom-parser` ile gerçek parse.
 * Study UID/modalite/hasta adı çıkarılır; parse hatası → { ok:false, error }.
 * Önce StudyInstanceUID (0020,000D) aranır, yoksa SOP InstanceUID fallback.
 */
export function inspectDicom(bytes: Uint8Array): { ok: true; studyUid: string; modality: string; patientName: string } | { ok: false; error: string } {
  try {
    const ds = dicomParser.parseDicom(bytes);
    const studyUid = (ds.string("x0020000d") ?? "").trim();
    const modality = (ds.string("x00080060") ?? "").trim();
    const patientName = (ds.string("x00100010") ?? "").trim();
    if (!studyUid) return { ok: false, error: "DICOM dosyasında Study InstanceUID (0020,000D) yok — geçersiz/desteklenmeyen" };
    return { ok: true, studyUid, modality, patientName };
  } catch (e) {
    return { ok: false, error: `DICOM parse hatası: ${e instanceof Error ? e.message : String(e)}` };
  }
}

/** Bir öge için tek bir ingest adımı: gerçek bayt → inspectDicom → outcome. */
/**
 * Ögeyi ayrıntılı doğrular: geçersizse **neden** döner (hata raporu bu metinle
 * gruplanır; "DICOM ..." içeren mesajlar yeniden denenmez).
 */
export function inspectBatchItem(item: BatchItemView, bytes: Uint8Array): { ok: true; studyUid: string; modality: string } | { ok: false; error: string } {
  const v = inspectDicom(bytes);
  if (!v.ok) return { ok: false, error: v.error };
  if (item.size > 0 && bytes.byteLength !== item.size) {
    return { ok: false, error: `DICOM dosyası bozuk: boyut uyuşmuyor (beklenen ${item.size}, gelen ${bytes.byteLength})` };
  }
  if (!/^[1-9][0-9.]*$/.test(v.studyUid)) {
    return { ok: false, error: "DICOM dosyası geçersiz: StudyInstanceUID biçimi desteklenmiyor" };
  }
  return { ok: true, studyUid: v.studyUid, modality: v.modality };
}

export async function processBatchItem(item: BatchItemView, bytes: Uint8Array): Promise<"done" | "failed" | "processing"> {
  return inspectBatchItem(item, bytes).ok ? "done" : "failed";
}

/** Varsayılan tur bayt bütçesi (BATCH_MAX_BYTES ile değiştirilir). */
export const DEFAULT_BATCH_MAX_BYTES = 200 * 1024 * 1024;

/**
 * Bir tur çalıştır: ögeleri **kilitli** sahiplen → gerçek DICOM doğrula →
 * (istenirse) depoya yaz → sonucu yalnız kilit sahibi olarak kaydet.
 *
 * Çoklu worker: `workerId` verilirse her öge atomik sahiplenilir; etkin kilidi
 * olan öge başka turda alınmaz, süresi dolmuş kilit yeniden sahiplenilir.
 * `ingest` verilmezse yalnız doğrulama yapılır (test/dry-run); CLI gerçek
 * depolamayı (`ingestBatchBytes`) geçirir — böylece `done` gerçekten yazılmış
 * dosya anlamına gelir.
 */
export async function runBatchRound(
  batchId: string,
  opts: {
    limit?: number;
    maxBytes?: number;
    cursorId?: number | null;
    workerId?: string;
    leaseMs?: number;
    readPayload?: (item: BatchItemView) => Uint8Array | Promise<Uint8Array>;
    ingest?: (item: BatchItemView, bytes: Uint8Array) => Promise<{ ok: true } | { ok: false; error: string }>;
  },
): Promise<{
  processed: number; done: number; failed: number; bytes: number; deferred: number;
  truncatedBy: "adet" | "bayt" | null; nextCursor: number | null; oversized: string | null;
  lost: number; staleReclaimed: number; activeLeases: number;
}> {
  const workerId = opts.workerId ?? defaultWorkerId();
  const claimed = await claimBatchRound(batchId, {
    workerId,
    limit: opts.limit ?? 50,
    maxBytes: opts.maxBytes ?? DEFAULT_BATCH_MAX_BYTES,
    cursorId: opts.cursorId ?? null,
    leaseMs: opts.leaseMs,
  });

  // Tur döngüsü ortak yürütücüde (`src/lib/queueRunner.ts`); politika bu
  // kuyruğun KENDİ sınıflandırma/backoff kurallarından gelir, davranış değişmez.
  const policy = batchImportPolicy({
    isRetryable: isRetryableBatchError,
    maxAttempts: MAX_BATCH_ATTEMPTS,
    delayMs: batchRetryDelayMs,
  });
  // Kilit yarışını kaybeden öge (fin.ok === false) başarı sayılmaz; bunu
  // "yeniden denenebilir ağ hatası" gibi göstermek yanıltıcı olurdu, bu yüzden
  // ayrı bir sınıflandırma metniyle raporlanır ve vazgeçme yoluna düşmez.
  const LOST_LEASE = "Kilit yarışı kaybedildi: sonuç yazılmadı (başka worker işledi)";
  const rep = await runQueueRound(claimed.round, policy, {
    run: async (it) => {
      const bytes = opts.readPayload
        ? await opts.readPayload(it)
        : ((await readBatchPayloadById(it.id)) ?? Buffer.alloc(0));
      const inspected = inspectBatchItem(it, bytes);
      if (!inspected.ok) return inspected.error;
      if (opts.ingest) {
        // Manifest çalışma UID'si taşımıyorsa DICOM'un kendi StudyInstanceUID'si
        // kullanılır (uydurma eşleştirme yok; kayıt yoksa ingest açık hata verir).
        const target = it.studyUid ? it : { ...it, studyUid: inspected.studyUid };
        const ingested = await opts.ingest(target, bytes);
        if (!ingested.ok) return ingested.error;
      }
      // Sonuç **yalnız kilit sahibi** olarak yazılır; yarışta kaybedilirse bu
      // öge `done` sayılmaz (hata metni sınıflandırmaya girer, tur durmaz).
      const fin = await finishBatchClaim({ id: it.id, workerId, outcome: "done", filename: it.name });
      return fin.ok ? null : LOST_LEASE;
    },
    onRetry: async (it, msg) => {
      await finishBatchClaim({ id: it.id, workerId, outcome: "failed", error: msg, filename: it.name });
    },
    onGiveUp: async (it, msg) => {
      await finishBatchClaim({ id: it.id, workerId, outcome: "failed", error: msg, filename: it.name });
    },
  });
  const processed = rep.tried;
  const done = rep.ok.length;
  const failed = rep.retried.length + rep.gaveUp.length + rep.crashed.length;
  return {
    processed, done, failed,
    bytes: claimed.bytes,
    deferred: claimed.deferred,
    truncatedBy: claimed.truncatedBy,
    nextCursor: claimed.nextCursor,
    oversized: claimed.oversized,
    lost: claimed.lost,
    staleReclaimed: claimed.staleReclaimed,
    activeLeases: claimed.activeLeases,
  };
}

/** Varsayılan worker kimliği: host + süreç (pod'lar birbirinden ayrılır). */
function defaultWorkerId(): string {
  const env = (process.env.BATCH_WORKER_ID ?? "").trim();
  if (env) return env.slice(0, 80);
  return `${os.hostname()}:${process.pid}`.slice(0, 80);
}

/** Kuyruk özetini döndürür (ilerleme + hata raporu, payload sızmaz). */
export async function batchStatus(batchId: string) {
  const items = await listBatchItems(batchId);
  return {
    batchId,
    summary: batchProgressSummary(items),
    errors: buildBatchErrorReport(items),
    items: items.map(publicBatchItem),
  };
}

/** Manifest → kuyruka yerleştir + bir tur çalıştır (köprü/CLI için tek çağrı). */
export async function runManifestOnce(
  manifestPath: string,
  opts: { owner?: string; once?: boolean; workerId?: string; leaseMs?: number; persist?: boolean; readPayload?: (item: BatchItemView) => Uint8Array | Promise<Uint8Array> } = {},
): Promise<{ batchId: string; accepted: number; skippedOversize: string[]; round: Awaited<ReturnType<typeof runBatchRound>>; summary: ReturnType<typeof batchProgressSummary> }> {
  const manifest = loadManifest(manifestPath);
  const batchId = manifest.batchId ?? `batch.${randomUUID()}`;
  await createBatch(batchId);
  const payloads = new Map<string, Uint8Array>();
  const items = manifest.items.map((it) => {
    const hasFile = Boolean(it.path && existsSync(it.path));
    const bytes = hasFile && it.path ? readFileSync(it.path) : undefined;
    if (bytes) payloads.set(it.name, bytes);
    return {
      name: it.name,
      size: it.size ?? bytes?.length ?? 0,
      sha256: it.sha256 ?? (it.path && hasFile ? sha256Of(it.path) : ""),
      ...(it.studyUid ? { studyUid: it.studyUid } : {}),
      ...(it.modality ? { modality: it.modality } : {}),
    };
  });
  const enq = await enqueueBatchItems(batchId, opts.owner ?? "batch-worker", items, payloads);
  // Depolama modülü DB'ye bağlı: yalnız gerçek yazma istendiğinde yüklenir
  // (saf doğrulama testleri DATABASE_URL olmadan da çalışsın).
  const persistIngest = opts.persist === false
    ? undefined
    : async (item: BatchItemView, bytes: Uint8Array) => {
        const { ingestBatchBytes } = await import("../src/lib/server/batchIngest");
        return ingestBatchBytes({ studyUid: item.studyUid, name: item.name, bytes });
      };
  const maxBytes = Number(process.env.BATCH_MAX_BYTES) > 0 ? Number(process.env.BATCH_MAX_BYTES) : DEFAULT_BATCH_MAX_BYTES;
  const round = await runBatchRound(batchId, {
    maxBytes,
    workerId: opts.workerId ?? defaultWorkerId(),
    leaseMs: opts.leaseMs,
    readPayload: opts.readPayload,
    // Gerçek depolama varsayılan: `done` = dosya depoya yazıldı.
    ingest: persistIngest,
  });
  const items2 = await listBatchItems(batchId);
  return { batchId, accepted: enq.accepted, skippedOversize: enq.skippedOversize, round, summary: batchProgressSummary(items2) };
}

async function main(): Promise<number> {
  const once = process.argv.includes("--once");
  const maxBytesArg = process.argv.find((a) => a.startsWith("--max-bytes="));
  if (maxBytesArg) {
    const v = Number(maxBytesArg.split("=")[1]);
    if (Number.isFinite(v) && v > 0) process.env.BATCH_MAX_BYTES = String(Math.floor(v));
  }
  const workerArg = process.argv.find((a) => a.startsWith("--worker-id="));
  if (workerArg) process.env.BATCH_WORKER_ID = workerArg.split("=")[1] ?? "";
  const leaseArg = process.argv.find((a) => a.startsWith("--lease-ms="));
  const leaseMs = leaseArg ? Number(leaseArg.split("=")[1]) : Number(process.env.BATCH_LEASE_MS);
  const persist = !process.argv.includes("--no-persist");
  const manifestArg = process.argv.find((a, i) => a.startsWith("--manifest=") ? true : false) ?? "";
  const manifestPath = manifestArg ? manifestArg.split("=")[1] : process.env.BATCH_MANIFEST || "";
  if (!manifestPath) {
    console.error("[batch] --manifest=<yol> veya BATCH_MANIFEST gerekli.");
    return 2;
  }
  try {
    // Kuyruk yükü ve dosyalar şifreli yazılır; halka KMS'teyse önce kurulur.
    const { ensureKeyring } = await import("../src/lib/server/kmsKeyring");
    await ensureKeyring();
    const r = await runManifestOnce(manifestPath, {
      once,
      workerId: defaultWorkerId(),
      leaseMs: Number.isFinite(leaseMs) && leaseMs > 0 ? leaseMs : undefined,
      persist,
    });
    console.log(`[batch] ${r.batchId}: ${r.accepted} öge kuyruğa, tur ${r.round.processed} (${r.round.done} tamam, ${r.round.failed} hata), %${r.summary.percent}`);
    console.log(`[batch] tur: ${(r.round.bytes / 1024 / 1024).toFixed(1)} MB · ertelenen ${r.round.deferred}${r.round.truncatedBy ? ` · kesen sınır: ${r.round.truncatedBy}` : ""}${r.round.oversized ? ` · bütçeyi aşan tek dosya: ${r.round.oversized}` : ""}`);
    console.log(`[batch] worker=${defaultWorkerId()} · ${persist ? "gerçek depolama" : "yalnız doğrulama (--no-persist)"} · kilit: ${r.round.staleReclaimed} devralındı, ${r.round.activeLeases} başka worker'da, ${r.round.lost} yarışta kaybedildi`);
    if (r.skippedOversize.length) console.log(`[batch] payload sınırı aşıldı, kuyruğa yazılmadı: ${r.skippedOversize.length} dosya`);
    if (r.round.deferred > 0) console.log("[batch] kuyrukta iş kaldı; worker'ı yeniden çalıştırın (backoff dolan hatalar dahil).");
    if (r.summary.failed) console.log(`[batch] hata raporu: ${r.summary.errorGroups} grup`);
    return once ? 0 : 0;
  } catch (e) {
    console.error(`[batch] hata: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

if (process.argv[1] && /batch-worker/.test(process.argv[1])) {
  void main().then((c) => process.exit(c));
}
