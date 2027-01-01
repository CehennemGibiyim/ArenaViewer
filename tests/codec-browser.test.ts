/**
 * v-perf — **gerçek Chromium** koşusu (Playwright, headless):
 *
 *  1) Codec worker: committed `public/codecs/codecWorker.bundle.js` gerçek bir
 *     Worker'da kapsüllenmiş kareleri çözer (renkli RLE fixture + monokrom
 *     J2K/JPEG/RLE fixture'ları + sentez renkli JPEG/RLE DICOM'ları); sonuç
 *     Node'daki eşzamanlı `decodeEncapsulatedFrames` ile bayt bayt aynı olmalı.
 *     Worker devreye girmezse (null) test düşer — sessiz senkron yedek gizlenmez.
 *  2) GPU pencereleme + doku atlası: gerçek WebGL2 bağlamında `GpuWindower`
 *     tek doku (Int16/Uint16/Float32) ve atlas yollarında CPU `windowToRGBA`
 *     ile aynı gri seviyeyi üretiyor mu (≤1 fark) ve atlas geri dönüşte
 *     yeniden yükleme yapmıyor mu (`atlasInfo.uploads` sabit).
 *
 * Süreler (worker/senkron, GPU/CPU) yalnız RAPORLANIR — zamanlama iddiası
 * kilitlenmez. Headless GL SwiftShader olabilir; sonuç "gerçek GL
 * uygulamasında doğruluk" düzeyindedir, donanım GPU ölçümü değildir.
 *
 * Çalıştırma: `npx tsx tests/codec-browser.test.ts` (CI ui-tests işi).
 * Tarayıcı ikilisi yoksa: `PLAYWRIGHT_CHROMIUM_PATH=/path/to/chrome`.
 */
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import vm from "node:vm";
import type { AddressInfo } from "node:net";
import { parseDicom } from "dicom-parser";
import * as jpegJs from "jpeg-js";
import { chromium } from "playwright";
import { decodeEncapsulatedFrames, setWasmLoader, type FrameInfo } from "../src/lib/codecs";
import { buildEncapsulatedDicom } from "./helpers/encapsulatedDicom";
import type { CodecBrowserPayload, CodecJobPayload } from "./codec-browser-harness";

let failed = 0;
const ok = (cond: boolean, msg: string) => {
  if (cond) console.log(`PASS ${msg}`);
  else { failed++; console.error(`FAIL ${msg}`); }
};

const HERE = path.dirname(new URL(import.meta.url).pathname);
const FIX = path.join(HERE, "fixtures", "codecs");
const PUB = path.join(process.cwd(), "public");

// ───────────── Node tarafı WASM yükleyici (codec-worker.test.ts ile aynı kalıp) ─────────────
type WasmName = "openjpeg" | "charls";
const ASSETS: Record<WasmName, { js: string; wasm: string; global: string }> = {
  openjpeg: { js: path.join(PUB, "codecs", "openjpegwasm_decode.js"), wasm: path.join(PUB, "wasm", "openjpegwasm_decode.wasm"), global: "OpenJPEGWASM" },
  charls: { js: path.join(PUB, "codecs", "charlswasm_decode.js"), wasm: path.join(PUB, "wasm", "charlswasm_decode.wasm"), global: "CharLSWASM" },
};
async function nodeLoader(name: WasmName): Promise<unknown> {
  const a = ASSETS[name];
  const code = fs.readFileSync(a.js, "utf8");
  const sandbox: Record<string, unknown> = {
    module: { exports: {} }, exports: {}, require, process, console,
    __dirname: path.dirname(a.js), __filename: a.js,
    window: undefined, document: undefined,
  };
  sandbox.global = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(code, sandbox, { filename: a.js });
  const factory = sandbox[a.global] as ((o: { locateFile: (f: string) => string }) => Promise<unknown>) | undefined;
  if (!factory) throw new Error(`${a.global} üretilmedi`);
  return factory({ locateFile: (f) => (f.endsWith(".wasm") ? a.wasm : f) });
}
setWasmLoader(nodeLoader);

interface JobSpec extends CodecJobPayload {
  syncFrames: Uint8Array[];
}

function fixtureJob(label: string, name: string, timed = false): JobSpec {
  const bytes = new Uint8Array(fs.readFileSync(path.join(FIX, name)));
  const ds = parseDicom(bytes);
  const info: FrameInfo = {
    rows: ds.uint16("x00280010")!, cols: ds.uint16("x00280011")!,
    bitsAllocated: ds.uint16("x00280100") ?? 16, bitsStored: ds.uint16("x00280101") ?? 16,
    pixelRep: ds.uint16("x00280103") ?? 0, samples: ds.uint16("x00280002") ?? 1,
    frames: Math.max(1, ds.intString("x00280008") ?? 1),
  };
  return { label, bytesB64: Buffer.from(bytes).toString("base64"), ts: (ds.string("x00020010") ?? "").trim(), info, timed, syncFrames: [] };
}

const frameToBytes = (f: { buffer: ArrayBufferLike; byteOffset: number; byteLength: number }): Uint8Array =>
  new Uint8Array(f.buffer as ArrayBuffer, f.byteOffset, f.byteLength);

async function attachSyncReference(job: JobSpec): Promise<void> {
  const bytes = new Uint8Array(Buffer.from(job.bytesB64, "base64"));
  const ds = parseDicom(bytes);
  const elx = ds.elements["x7fe00010"]!;
  const frames = await decodeEncapsulatedFrames(ds, elx, job.ts, job.info);
  job.syncFrames = frames.map(frameToBytes);
}

function syntheticJobs(): JobSpec[] {
  const rgbaPx = new Uint8Array(2 * 2 * 4);
  [[255, 0, 0], [0, 255, 0], [0, 0, 255], [255, 255, 255]].forEach((rgb, i) => rgbaPx.set([...rgb, 255], i * 4));
  const jpgFrame = new Uint8Array(jpegJs.encode({ data: rgbaPx, width: 2, height: 2 }, 100).data);
  const rleSeg = (vals: number[]) => [vals.length - 1, ...vals];
  const rleFrame = (r: number[], g: number[], b: number[]) => {
    const parts = [rleSeg(r), rleSeg(g), rleSeg(b)];
    const out = new Uint8Array(16 + parts.reduce((a, p) => a + p.length, 0));
    const dv = new DataView(out.buffer);
    dv.setUint32(0, 3, true);
    let off = 16;
    parts.forEach((p, i) => { dv.setUint32(4 + i * 4, off, true); out.set(p, off); off += p.length; });
    return out;
  };
  const jpgBytes = buildEncapsulatedDicom({
    ts: "1.2.840.10008.1.2.4.50", rows: 2, cols: 2, samples: 3, photo: "RGB", bits: 8,
    frames: [jpgFrame, jpgFrame],
  });
  const rleBytes = buildEncapsulatedDicom({
    ts: "1.2.840.10008.1.2.5", rows: 2, cols: 2, samples: 3, photo: "RGB", bits: 8,
    frames: [rleFrame([255, 0, 0, 255], [0, 255, 0, 128], [0, 0, 255, 64])],
  });
  const jpgInfo: FrameInfo = { rows: 2, cols: 2, bitsAllocated: 8, bitsStored: 8, pixelRep: 0, samples: 3, frames: 2 };
  const rleInfo: FrameInfo = { ...jpgInfo, frames: 1 };
  return [
    { label: "sentez renkli JPEG çok kareli", bytesB64: Buffer.from(jpgBytes).toString("base64"), ts: "1.2.840.10008.1.2.4.50", info: jpgInfo, syncFrames: [] },
    { label: "sentez renkli RLE", bytesB64: Buffer.from(rleBytes).toString("base64"), ts: "1.2.840.10008.1.2.5", info: rleInfo, syncFrames: [] },
  ];
}

async function main() {
  const jobs: JobSpec[] = [
    fixtureJob("JPEG2000 fixture (süreli)", "JPEG2000.dcm", true),
    fixtureJob("SC_rgb_rle fixture (renkli)", "SC_rgb_rle.dcm"),
    fixtureJob("MR_small_RLE fixture", "MR_small_RLE.dcm"),
    fixtureJob("JPEG-lossy fixture", "JPEG-lossy.dcm"),
    ...syntheticJobs(),
  ];
  for (const j of jobs) await attachSyncReference(j);

  // Harness demetini üret (esbuild; committed worker bundle ayrıca public/'den sunulur)
  const { build } = await import("esbuild");
  const built = await build({
    entryPoints: [path.join(HERE, "codec-browser-harness.ts")],
    bundle: true, format: "esm", platform: "browser", target: "es2020",
    write: false, logLevel: "silent",
    define: { "process.env.NEXT_PUBLIC_BASE_PATH": JSON.stringify("") },
  });
  const harnessText = built.outputFiles[0].text;

  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    if (url.pathname === "/harness.js") {
      res.writeHead(200, { "content-type": "text/javascript" });
      res.end(harnessText);
      return;
    }
    if (url.pathname.startsWith("/codecs/") || url.pathname.startsWith("/wasm/")) {
      const file = path.join(PUB, url.pathname);
      if (!file.startsWith(PUB) || !fs.existsSync(file)) { res.writeHead(404); res.end(); return; }
      res.writeHead(200, { "content-type": url.pathname.endsWith(".wasm") ? "application/wasm" : "text/javascript" });
      res.end(fs.readFileSync(file));
      return;
    }
    res.writeHead(200, { "content-type": "text/html" });
    res.end("<!doctype html><title>codec-browser</title><body>harness</body>");
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as AddressInfo).port;

  const exe = process.env.PLAYWRIGHT_CHROMIUM_PATH;
  const browser = await chromium.launch({
    ...(exe ? { executablePath: exe } : {}),
    args: ["--no-sandbox", "--disable-dev-shm-usage", "--enable-unsafe-swiftshader"],
  });
  try {
    const page = await browser.newPage();
    page.on("pageerror", (e) => console.error("[pageerror]", e.message));
    page.on("console", (m) => { if (m.type() === "error") console.error("[console]", m.text()); });
    await page.goto(`http://127.0.0.1:${port}/`);
    const payload: CodecBrowserPayload = {
      jobs: jobs.map(({ label, bytesB64, ts, info, timed }) => ({ label, bytesB64, ts, info, timed })),
    };
    const result = await page.evaluate(async (p: CodecBrowserPayload) => {
      const harnessUrl: string = "/harness.js";
      const m = (await import(harnessUrl)) as typeof import("./codec-browser-harness");
      return m.runCodecBrowserChecks(p);
    }, payload);

    // ── Codec worker: gerçek Worker ≡ Node senkron (bayt bayt) ──
    for (const job of jobs) {
      const r = result.codec.find((c) => c.label === job.label);
      ok(!!r && r.ok, `${job.label}: worker yolu devreye girdi ve çözdü${r?.error ? " (" + r.error + ")" : ""}`);
      if (!r || !r.ok) continue;
      const got = r.framesB64.map((b) => new Uint8Array(Buffer.from(b, "base64")));
      const same = got.length === job.syncFrames.length && got.every((g, i) => g.length === job.syncFrames[i].length && g.every((v, k) => v === job.syncFrames[i][k]));
      ok(same, `${job.label}: worker çıktıları senkron referansla bayt bayt aynı (${got.length} kare)`);
      console.log(`  süre ${job.label}: worker ~${r.workerMs.toFixed(2)} ms, senkron ~${r.syncMs.toFixed(2)} ms`);
    }

    // ── GPU: tek doku + atlas (gerçek GL) ──
    const g = result.gpu;
    console.log(`  GL renderer: ${g.renderer} (MAX_ARRAY_TEXTURE_LAYERS=${g.maxLayers})`);
    ok(g.available, "GpuWindower gerçek WebGL2 bağlamı kurdu");
    ok(g.singleInt16MaxDiff >= 0 && g.singleInt16MaxDiff <= 1, `GPU tek doku Int16: CPU ile fark ≤1 (ölçülen ${g.singleInt16MaxDiff})`);
    ok(g.singleUint16MaxDiff >= 0 && g.singleUint16MaxDiff <= 1, `GPU tek doku Uint16: CPU ile fark ≤1 (ölçülen ${g.singleUint16MaxDiff})`);
    ok(g.singleFloatMaxDiff >= 0 && g.singleFloatMaxDiff <= 1, `GPU tek doku Float32: CPU ile fark ≤1 (ölçülen ${g.singleFloatMaxDiff})`);
    ok(g.atlasLayers >= 8, `atlas katman planı ≥8 kesit (ölçülen ${g.atlasLayers})`);
    ok(g.atlasUploadsAfter8 === 8, `atlas 8 kesitte tam 8 yükleme (ölçülen ${g.atlasUploadsAfter8})`);
    ok(g.atlasUploadsAfterRevisit === g.atlasUploadsAfter8, `atlas geri dönüşte yeniden yükleme yok (ölçülen ${g.atlasUploadsAfterRevisit})`);
    ok(g.atlasMaxDiff >= 0 && g.atlasMaxDiff <= 1, `atlas pikseli CPU ile fark ≤1 (ölçülen ${g.atlasMaxDiff})`);
    console.log(`  süre 512²: GPU render ~${g.gpuRenderMs.toFixed(2)} ms, CPU windowToRGBA ~${g.cpuWindowMs.toFixed(2)} ms`);
  } finally {
    await browser.close().catch(() => {});
    server.close();
  }

  if (failed) { console.error(`${failed} tarayıcı testi başarısız`); process.exit(1); }
  console.log("Tüm codec tarayıcı (gerçek Chromium) testleri geçti.");
}

main().catch((e) => { console.error(e); process.exit(1); });
