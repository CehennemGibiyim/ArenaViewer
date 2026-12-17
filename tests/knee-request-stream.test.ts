/** Sentetik proxy sınır testleri; gerçek worker/klinik doğrulama değildir. */
import assert from "node:assert/strict";
import { kneeRequestLimit, readKneeRequest, readKneeWorkerError } from "../src/lib/kneeRequestStream";

function request(bytes: Uint8Array, headers: HeadersInit = {}): Request {
  return new Request("http://example.invalid/", { method: "POST", body: bytes as Uint8Array<ArrayBuffer>, headers });
}
function reply(body: string, headers: HeadersInit = {}): Response {
  return new Response(body, { status: 500, headers });
}
async function main() {
  const dims = [4, 2, 3];
  const limit = kneeRequestLimit(dims);
  assert.equal(limit, 24 * 4 + 65_536);
  assert.deepEqual(await readKneeRequest(request(new Uint8Array([1, 2, 3])), dims), new Uint8Array([1, 2, 3]));
  await assert.rejects(readKneeRequest(request(new Uint8Array(limit + 1)), dims), /sınır/);
  await assert.rejects(readKneeRequest(request(new Uint8Array(1), { "content-length": String(limit + 1) }), dims));
  for (const bad of [[0, 1, 1], [4, 1], [4, 100_000_000, 2]]) assert.throws(() => kneeRequestLimit(bad));
  assert.equal(await readKneeWorkerError(reply('{"error":"sentetik hata"}')), "sentetik hata");
  assert.equal(await readKneeWorkerError(reply("invalid")), "Diz segmentasyonu worker hatası (500)");
  assert.equal(await readKneeWorkerError(reply(JSON.stringify({ error: 42 }))), "Diz segmentasyonu worker hatası (500)");
  assert.equal((await readKneeWorkerError(reply(JSON.stringify({ error: "x".repeat(2000) })))).length, 1024);
  assert.equal(await readKneeWorkerError(reply("x".repeat(65_537))), "Diz segmentasyonu worker hatası (500)");
  assert.equal(await readKneeWorkerError(reply("x", { "content-length": "65537" })), "Diz segmentasyonu worker hatası (500)");
  console.log("Diz proxy istek ve hata akışı: PASS (sentetik)");
}
main().catch((error) => { console.error(error); process.exitCode = 1; });
