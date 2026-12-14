import assert from "node:assert/strict";
import http from "node:http";
import { once } from "node:events";
import { DEFAULT_PACS } from "../src/lib/pacsPresets";
import { parseAllMultipart, parseMultipartRelated, wadoFrames, wadoInstance } from "../src/lib/server/pacs";
import { retrieveFramesWithFallback } from "../src/lib/server/frameRetrieve";

const ct = 'multipart/related; type="application/octet-stream"; boundary="frame-boundary"';
const marker = "frame-boundary";
const part = (data: Buffer) => Buffer.concat([
  Buffer.from(`--${marker}\r\nContent-Type: application/octet-stream\r\n\r\n`),
  data, Buffer.from("\r\n"),
]);
const close = Buffer.from(`--${marker}--\r\n`);
const pixel = Buffer.from(`before--${marker}after\r\n--${marker}X\r\n--${marker}--X\r\nend\r\n`, "latin1");
const second = Buffer.from([0, 255, 13, 10, 42]);
const good = Buffer.concat([Buffer.from("preamble\r\n"), part(pixel), part(second), close, Buffer.from("epilogue")]);
const one = Buffer.concat([part(pixel), close]);
const broken = [
  Buffer.concat([part(pixel)]), // kapanış eksik
  Buffer.concat([part(pixel), part(second)]), // son kare eksik
  Buffer.from(`--${marker}\r\nContent-Type: a\r\n\r\n\r\n--${marker}--\r\n`), // boş parça
  Buffer.from(`--${marker}\r\nInvalid header\r\n--${marker}--\r\n`),
  Buffer.from(`--${marker}\r\nInvalid header\r\n\r\nabc\r\n--${marker}--\r\n`),
  Buffer.from(`--${marker}\r\nContent-Type: a\r\n\r\nabc\r\n--${marker}--junk`),
];

async function main() {
  assert.deepEqual(parseAllMultipart(good, ct).map(Buffer.from), [pixel, second]);
  assert.deepEqual(parseAllMultipart(one, ct).map(Buffer.from), [pixel]);
  assert.deepEqual(Buffer.from(parseMultipartRelated(one, ct)!), pixel);
  assert.equal(parseMultipartRelated(good, ct), null, "instance yanıtında fazla parça reddedilir");
  for (const body of broken) assert.deepEqual(parseAllMultipart(body, ct), [], "bozuk yanıtın tamamı reddedilir");
  assert.deepEqual(parseAllMultipart(one, "multipart/related; boundary=wrong"), []);
  assert.deepEqual(parseAllMultipart(one, "multipart/related; boundary=\"\""), []);
  assert.deepEqual(parseAllMultipart(one, `multipart/related; boundary=${"a".repeat(71)}`), []);
  assert.deepEqual(parseAllMultipart(Buffer.concat([part(pixel), Buffer.from(`--${marker}--`)]), ct).map(Buffer.from), [pixel]);

  // Gerçek HTTP: normal yanıt, sonra aynı sunucunun kesilmiş yanıtları.
  let body = good;
  const server = http.createServer((_req, res) => {
    res.writeHead(200, { "content-type": ct });
    res.end(body);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    const cfg = { ...DEFAULT_PACS, qidoRoot: `http://127.0.0.1:${address.port}`, wadoRoot: "" };
    const ref = { studyUid: "1.2", seriesUid: "1.3", sopUid: "1.4" };
    assert.deepEqual((await wadoFrames(cfg, ref, [1, 2])).map(Buffer.from), [pixel, second]);
    body = one;
    assert.deepEqual(Buffer.from(await wadoInstance(cfg, "1.2", "1.3", "1.4")), pixel);
    for (const bad of broken) {
      body = bad;
      await assert.rejects(() => wadoFrames(cfg, ref, [1]), /ayrıştırılamadı/);
      await assert.rejects(() => retrieveFramesWithFallback(cfg, ref, [1]), /ayrıştırılamadı/, "hatalı HTTP 200 fallback'e girmez");
      await assert.rejects(() => wadoInstance(cfg, "1.2", "1.3", "1.4"), /ayrıştırılamadı/);
    }
  } finally {
    server.close();
    await once(server, "close");
  }
  console.log("PASS multipart kare/instance bütünlüğü: ikili sınır benzerleri ve kesilmiş HTTP yanıtları");
}
main().catch((error) => { console.error(error); process.exitCode = 1; });
