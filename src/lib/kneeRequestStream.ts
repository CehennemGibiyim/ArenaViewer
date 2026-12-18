/** Diz proxy gövdesi sınırları; süreç belleği ve klinik doğrulama garantisi değildir. */
import { checkContentLength, kneeCompressedLimit, readBytesBounded } from "./kneeMaskStream";

const MAX_WORKER_ERROR_BYTES = 65_536;
/** Yalnız rotanın gövde okuma süresi; Next veya ters vekildeki önceki tamponlamayı sınırlamaz. */
export const KNEE_BODY_TIMEOUT_MS = 15 * 60_000;

export class KneeBodyTimeoutError extends Error {
  constructor() { super("Diz istek gövdesi okuma süresi doldu"); this.name = "KneeBodyTimeoutError"; }
}

function cancelUnused(body: ReadableStream<Uint8Array> | null): void {
  if (body && !body.locked) void body.cancel().catch(() => {});
}

/** int16 gzip/ham gövde için diz işçisiyle aynı geniş kodlanmış boyut sınırı. */
export function kneeRequestLimit(dims: readonly number[]): number {
  if (dims.length !== 3 || dims.some((n) => !Number.isSafeInteger(n) || n < 1)) throw new Error("Geçersiz diz boyutu");
  const voxels = dims[0] * dims[1] * dims[2];
  kneeCompressedLimit(voxels); // pozitif ve en çok 120 milyon voksel
  return voxels * 4 + 65_536;
}

export async function readKneeRequest(request: Request, dims: readonly number[], timeoutMs = KNEE_BODY_TIMEOUT_MS): Promise<Uint8Array> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 2_147_483_647) throw new Error("Geçersiz gövde zaman aşımı");
    const limit = kneeRequestLimit(dims);
    checkContentLength(request.headers.get("content-length"), limit);
    const timeout = new AbortController();
    timer = setTimeout(() => timeout.abort(new KneeBodyTimeoutError()), timeoutMs);
    const signal = AbortSignal.any([request.signal, timeout.signal]);
    return await readBytesBounded(request.body, limit, signal);
  } catch (error) {
    cancelUnused(request.body);
    throw error;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** Worker hatasını sınırla; bozuk/aşırı büyük hata gövdesinde genel mesaj döndür. */
export async function readKneeWorkerError(response: Response): Promise<string> {
  const fallback = `Diz segmentasyonu worker hatası (${response.status})`;
  try {
    checkContentLength(response.headers.get("content-length"), MAX_WORKER_ERROR_BYTES);
    const bytes = await readBytesBounded(response.body, MAX_WORKER_ERROR_BYTES);
    const parsed: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    if (typeof parsed !== "object" || parsed === null || !("error" in parsed) || typeof parsed.error !== "string" || !parsed.error.trim()) return fallback;
    return parsed.error.slice(0, 1024);
  } catch {
    cancelUnused(response.body);
    return fallback;
  }
}
