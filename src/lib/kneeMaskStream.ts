/** Diz worker yanıtları için sınırlandırılmış akış; klinik/geometri doğrulaması değil. */
export const KNEE_MAX_VOXELS = 120_000_000;

/** Gzip başlık ve farklı sıkıştırıcılar için geniş pay; bellek tavanı değildir. */
export function kneeCompressedLimit(voxels: number): number {
  if (!Number.isSafeInteger(voxels) || voxels < 1 || voxels > KNEE_MAX_VOXELS) {
    throw new Error("Geçersiz diz maske boyutu");
  }
  return voxels * 2 + 65_536;
}

export function checkContentLength(value: string | null, limit: number): void {
  if (value === null) return;
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value)) || Number(value) > limit) {
    throw new Error("Worker yanıt boyutu sınırı aşıyor veya geçersiz");
  }
}

/** Sınırı okuma sırasında denetler; tek bir gelen chunk/taşıma tamponu yine bellekte olabilir. */
export async function readBytesBounded(stream: ReadableStream<Uint8Array> | null, limit: number, signal?: AbortSignal): Promise<Uint8Array> {
  if (!stream) throw new Error("Worker yanıt gövdesi yok");
  if (!Number.isSafeInteger(limit) || limit < 0) throw new Error("Geçersiz akış sınırı");
  const reader = stream.getReader();
  const cancelOnAbort = () => { void reader.cancel(signal?.reason).catch(() => {}); };
  signal?.addEventListener("abort", cancelOnAbort, { once: true });
  let buffer = new Uint8Array(0);
  let total = 0;
  try {
    signal?.throwIfAborted();
    for (;;) {
      const { value, done } = await reader.read();
      signal?.throwIfAborted();
      if (done) break;
      if (value.byteLength === 0) continue;
      const next = total + value.byteLength;
      if (next > limit) throw new Error("Worker yanıt boyutu sınırı aşıyor");
      // Her küçük parça için ayrı dizi nesnesi biriktirmek yerine sınırla
      // büyüyen tampon kullan; tek baytlı parçalar referansları şişiremez.
      if (next > buffer.length) {
        const capacity = Math.min(limit, Math.max(next, buffer.length * 2, 16_384));
        const expanded = new Uint8Array(capacity);
        expanded.set(buffer.subarray(0, total));
        buffer = expanded;
      }
      buffer.set(value, total);
      total = next;
    }
    return buffer.slice(0, total);
  } catch (error) {
    void reader.cancel().catch(() => {});
    throw error;
  } finally {
    signal?.removeEventListener("abort", cancelOnAbort);
    reader.releaseLock();
  }
}

/** Sıkıştırılmış ve açılmış baytları ayrı ayrı sınırlar; fazla veride hata verir. */
export async function decodeKneeMask(response: Response, voxels: number): Promise<Uint8Array> {
  const limit = kneeCompressedLimit(voxels);
  try {
    checkContentLength(response.headers.get("content-length"), limit);
    if (!response.body) throw new Error("Worker yanıt gövdesi yok");
    if (typeof DecompressionStream === "undefined") throw new Error("Bu tarayıcı güvenli gzip akışını desteklemiyor");
  } catch (error) {
    void response.body?.cancel().catch(() => {});
    throw error;
  }
  // Yukarıdaki korumadan sonra akış mevcuttur.
  if (!response.body) throw new Error("Worker yanıt gövdesi yok");
  let received = 0;
  const boundedInput = response.body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      received += chunk.byteLength;
      if (received > limit) throw new Error("Sıkıştırılmış worker yanıtı sınırı aşıyor");
      controller.enqueue(chunk);
    },
  }));
  // DOM lib sürümlerinde BufferSource varyansı ReadableStream tipiyle uyuşmayabilir;
  // gzip stream'i çalışma zamanında Uint8Array parçaları üretir.
  const gzip = new DecompressionStream("gzip") as unknown as ReadableWritablePair<Uint8Array, Uint8Array>;
  const decoded = boundedInput.pipeThrough(gzip);
  const bytes = await readBytesBounded(decoded, voxels);
  if (bytes.length !== voxels) throw new Error("Worker etiket hacmi boyutu tutmuyor");
  if (bytes.some((label) => label > 9)) throw new Error("Worker maskesi desteklenmeyen etiket içeriyor (0–9 bekleniyor)");
  return bytes;
}

/** Proxy'nin upstream yanıtını boyut doğrulamasıyla sıkıştırılmış olarak okur. */
export async function readKneeUpstream(response: Response, dims: readonly number[]): Promise<Uint8Array> {
  try {
    if (dims.length !== 3 || dims.some((n) => !Number.isSafeInteger(n) || n < 1)) throw new Error("Geçersiz girdi boyutu");
    const max = kneeCompressedLimit(dims[0] * dims[1] * dims[2]);
    const header = response.headers.get("x-dims") ?? "";
    if (!/^\d+,\d+,\d+$/.test(header)) throw new Error("Geçersiz worker boyutları");
    const outputDims = header.split(",").map(Number);
    if (outputDims.some((n, i) => !Number.isSafeInteger(n) || n < 1 || n !== dims[i])) throw new Error("Worker boyutları uyuşmuyor");
    checkContentLength(response.headers.get("content-length"), max);
    return await readBytesBounded(response.body, max);
  } catch (error) {
    // Okuyucu zaten akışı iptal etmiş olabilir; ikinci iptal güvenle yok sayılır.
    if (response.body && !response.body.locked) void response.body.cancel().catch(() => {});
    throw error;
  }
}
