/** Sentetik worker akışı: gerçek model/geometri/klinik doğrulama değildir. */
import assert from "node:assert/strict";
import { gzipSync } from "fflate";
import { checkContentLength, decodeKneeMask, kneeCompressedLimit, readBytesBounded, readKneeUpstream } from "../src/lib/kneeMaskStream";

function response(bytes: Uint8Array, headers: HeadersInit = {}): Response {
  const data = bytes.slice();
  return new Response(new ReadableStream<Uint8Array>({
    start(controller) {
      for (let i = 0; i < data.length; i += 7) controller.enqueue(data.slice(i, i + 7));
      controller.close();
    },
  }), { headers });
}

async function main() {
  const original = new Uint8Array([0, 1, 9, 2]);
  const packed = gzipSync(original);
  assert.deepEqual(await readKneeUpstream(response(packed, { "x-dims": "1,2,2" }), [1, 2, 2]), packed);
  for (const header of ["", "2,2,1", "1x,2,2", "1,2,3"]) {
    await assert.rejects(readKneeUpstream(response(packed, { "x-dims": header }), [1, 2, 2]));
  }
  await assert.rejects(readKneeUpstream(response(packed, { "x-dims": "1,2,2", "content-length": "9999999" }), [1, 2, 2]));
  await assert.rejects(readKneeUpstream(response(packed, { "x-dims": "1,2,2" }), [0, 2, 2]));
  assert.deepEqual(await decodeKneeMask(response(gzipSync(original)), 4), original);
  await assert.rejects(decodeKneeMask(response(gzipSync(original)), 3), /sınır/);
  await assert.rejects(decodeKneeMask(response(gzipSync(original)), 5), /boyutu/);
  await assert.rejects(decodeKneeMask(response(gzipSync(new Uint8Array([0, 10]))), 2), /etiket/);
  await assert.rejects(decodeKneeMask(response(new Uint8Array([1, 2, 3])), 3));
  const gz = gzipSync(original);
  await assert.rejects(decodeKneeMask(response(gz.slice(0, -3)), 4));
  const corrupted = gz.slice(); corrupted[corrupted.length - 8] ^= 0xff;
  await assert.rejects(decodeKneeMask(response(corrupted), 4));
  await assert.rejects(decodeKneeMask(response(gz, { "content-length": String(kneeCompressedLimit(4) + 1) }), 4), /boyutu/);
  for (const value of ["-1", "12x", "9007199254740992"]) assert.throws(() => checkContentLength(value, 100));
  assert.throws(() => kneeCompressedLimit(0));
  assert.throws(() => kneeCompressedLimit(120_000_001));
  const noise = new Uint8Array(80_000);
  let state = 1;
  for (let i = 0; i < noise.length; i++) { state ^= state << 13; state ^= state >>> 17; state ^= state << 5; noise[i] = state & 255; }
  const big = gzipSync(noise, { level: 0 });
  assert.ok(big.length > kneeCompressedLimit(1));
  // Tüm sıkıştırılmış veri tek parçadaysa da akış sınırında reddedilir.
  await assert.rejects(decodeKneeMask(new Response(big as Uint8Array<ArrayBuffer>), 1), /sınırı/);
  const oversizedInflated = gzipSync(new Uint8Array(1_000_000));
  await assert.rejects(decodeKneeMask(response(oversizedInflated), 4), /sınırı/);
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, "DecompressionStream");
  try {
    Object.defineProperty(globalThis, "DecompressionStream", { configurable: true, value: undefined });
    await assert.rejects(decodeKneeMask(response(gz), 4), /desteklemiyor/);
  } finally {
    if (descriptor) Object.defineProperty(globalThis, "DecompressionStream", descriptor);
    else Reflect.deleteProperty(globalThis, "DecompressionStream");
  }
  await assert.rejects(readBytesBounded(response(new Uint8Array(11)).body, 10), /sınırı/);
  assert.deepEqual(await readBytesBounded(response(new Uint8Array([1, 2])).body, 2), new Uint8Array([1, 2]));
  const tinyChunks = new ReadableStream<Uint8Array>({
    start(c) { for (let i = 0; i < 20_000; i++) c.enqueue(new Uint8Array([i % 251])); c.close(); },
  });
  const tinyResult = await readBytesBounded(tinyChunks, 20_000);
  assert.equal(tinyResult.length, 20_000);
  assert.equal(tinyResult[19_999], 19_999 % 251);
  await assert.rejects(readBytesBounded(response(new Uint8Array(1)).body, -1), /sınır/);
  console.log("Diz maske akışı: PASS (sentetik; klinik/geometri doğrulaması değil)");
}
main().catch((e) => { console.error(e); process.exitCode = 1; });
