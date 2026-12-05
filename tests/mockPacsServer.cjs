/**
 * DICOMweb (QIDO-RS / WADO-RS) MOCK sunucusu — test ve yerel doğrulama için.
 *
 * Kullanım:
 *   node tests/mockPacsServer.cjs [port]     # varsayılan 8899
 *
 * Davranış:
 *  - Tüm uçlar HTTP Basic ister: kullanıcı `atik`, parola `atik123` → 401 döner.
 *  - GET /dicom-web/studies      → dicom+json liste; `limit` yoksa 400 (QIDO zorunluluğu)
 *  - PatientName=*yok*           → 204 No Content (boş sonuç)
 *  - OPTIONS /dicom-web          → 204 (yetenek sorgusu)
 *  - GET .../instances           → 2 örnek instance
 *  - GET .../instances/{sop}     → multipart/related (DICM imzalı gövde)
 *  - GET .../instances/{sop}/frames/1,2 → multipart/related, her kare ayrı parça
 *  - Diğer yollar                 → 404
 */
const http = require("node:http");

// Port 0 verilirse işletim sistemi boş bir port seçer; hazır satırında gerçek yazılır
// (paralel koşan testlerde 8899 çakışmasını önlemek için).
const PORT = Number(process.argv[2] ?? 8899);
const AUTH = "Basic " + Buffer.from("atik:atik123").toString("base64");

const STUDY = {
  "00080020": { Value: ["20261030"] },
  "00080061": { Value: ["CT", "SR"] },
  "00081030": { Value: ["BT BEYIN KONTRASTSUZ"] },
  "00100010": { Value: [{ Alphabetic: "YILMAZ^AHMET" }] },
  "00100020": { Value: ["P123456"] },
  "0020000D": { Value: ["1.2.840.113619.2.55.3.604688119.868.1699000000.1"] },
  "00201208": { Value: [2] },
};
// 00080016 = SOP Class UID: biri görüntü (CT), biri RDSR (X-Ray Radiation Dose SR).
// Bu mock `SOPClassUID` filtresini BİLİNÇLİ olarak yok sayar: gerçek PACS'lerin bir
// kısmı filtreyi uygulamaz, istemcinin yerelde süzmesi gerekir.
const SOP_CT_IMAGE = "1.2.840.10008.5.1.4.1.1.2";
const SOP_RDSR = "1.2.840.10008.5.1.4.1.1.88.67";
const INSTANCES = [
  { "00080018": { Value: ["1.2.840.113619.2.55.3.604688119.868.1699000000.11"] }, "0020000E": { Value: ["1.2.3.4.5.6.7.1"] }, "00080016": { Value: [SOP_CT_IMAGE] } },
  { "00080018": { Value: ["1.2.840.113619.2.55.3.604688119.868.1699000000.12"] }, "0020000E": { Value: ["1.2.3.4.5.6.7.1"] }, "00080016": { Value: [SOP_RDSR] } },
];

/** DICM imzalı sahte Part-10 gövdesi (wado yanıtının gerçekten ayrıştığını doğrular). */
function dicomPart() {
  const head = Buffer.alloc(128, 0);
  const dicm = Buffer.from("DICM", "latin1");
  const rest = Buffer.from("MOCK-DICOM-PAYLOAD-FOR-TESTS", "latin1");
  return Buffer.concat([head, dicm, rest]);
}

const server = http.createServer((req, res) => {
  const u = new URL(req.url, `http://127.0.0.1:${PORT}`);
  const path = u.pathname;
  console.log(`${req.method} ${req.url}`);

  if (req.method === "OPTIONS") {
    res.writeHead(204, { Allow: "GET, OPTIONS", "Access-Control-Allow-Methods": "GET, OPTIONS" });
    res.end();
    return;
  }
  if (req.headers.authorization !== AUTH) {
    res.writeHead(401, { "Content-Type": "application/json", "WWW-Authenticate": 'Basic realm="pacs"' });
    res.end(JSON.stringify({ error: "unauthorized" }));
    return;
  }

  if (path === "/dicom-web/studies") {
    if (!u.searchParams.has("limit")) {
      res.writeHead(400, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "limit gerekli" }));
      return;
    }
    const name = u.searchParams.get("PatientName") || "";
    if (name.includes("yok")) {
      res.writeHead(204);
      res.end();
      return;
    }
    res.writeHead(200, { "Content-Type": "application/dicom+json" });
    res.end(JSON.stringify([STUDY]));
    return;
  }

  let m = /^\/dicom-web\/studies\/([^/]+)\/instances$/.exec(path);
  if (m) {
    res.writeHead(200, { "Content-Type": "application/dicom+json" });
    res.end(JSON.stringify(INSTANCES));
    return;
  }

  m = /^\/dicom-web\/studies\/([^/]+)\/series\/([^/]+)\/instances\/([^/]+)$/.exec(path);
  if (m) {
    const boundary = "atikmockboundary";
    const part = dicomPart();
    const payload = Buffer.concat([
      Buffer.from(`--${boundary}\r\nContent-Type: application/dicom\r\n\r\n`, "latin1"),
      part,
      Buffer.from(`\r\n--${boundary}--\r\n`, "latin1"),
    ]);
    res.writeHead(200, { "Content-Type": `multipart/related; type="application/dicom"; boundary=${boundary}` });
    res.end(payload);
    return;
  }

  // Kare düzeyinde getirme (WADO-RS frames): her istenen kare ayrı multipart parçası
  m = /^\/dicom-web\/studies\/([^/]+)\/series\/([^/]+)\/instances\/([^/]+)\/frames\/([\d,]+)$/.exec(path);
  if (m) {
    const frames = m[4].split(",").map((x) => Number(x));
    const boundary = "atikframeboundary";
    const parts = frames.map((f) => Buffer.from(`FRAME-${f}-PAYLOAD`, "latin1"));
    const payload = Buffer.concat(
      parts.flatMap((p) => [
        Buffer.from(`--${boundary}\r\nContent-Type: application/octet-stream\r\n\r\n`, "latin1"),
        p,
        Buffer.from("\r\n", "latin1"),
      ]).concat([Buffer.from(`--${boundary}--\r\n`, "latin1")]),
    );
    res.writeHead(200, { "Content-Type": `multipart/related; type="application/octet-stream"; boundary=${boundary}` });
    res.end(payload);
    return;
  }

  res.writeHead(404, { "Content-Type": "application/json" });
  res.end(JSON.stringify({ error: "not found" }));
});

server.listen(PORT, "127.0.0.1", () => {
  const actual = server.address().port;
  console.log(`mock-pacs-ready ${actual}`);
});
server.on("error", (e) => {
  console.error(`mock-pacs-error ${e.message}`);
  process.exit(1);
});
