/**
 * v-perf tarayıcı koşusu — SAYFA İÇİ harness.
 *
 * `tests/codec-browser.test.ts` bu dosyayı esbuild ile demetleyip headless
 * Chromium'da çalıştırır. Burada gerçek Web Worker (`codecClient` üzerinden,
 * committed bundle) ve gerçek WebGL2 (`GpuWindower` + doku atlası) yolları
 * sınanır; sonuçlar Node tarafına karşılaştırma için döner.
 *
 * Not: GPU burada SwiftShader (yazılım GL) olabilir — doğruluk iddiası
 * "gerçek GL uygulamasında derlenip doğru piksel üretiyor" düzeyindedir;
 * donanım GPU zamanlaması ölçülmüş sayılmaz (süreler yalnız raporlanır).
 */
import { parseDicom } from "dicom-parser";
import { decodeEncapsulatedFramesAsync } from "../src/lib/codecClient";
import { decodeEncapsulatedFrames, type FrameInfo } from "../src/lib/codecs";
import { GpuWindower } from "../src/lib/gpuWindow";
import { buildWindowLUT, windowToRGBA } from "../src/lib/window";

export interface CodecJobPayload {
  label: string;
  bytesB64: string;
  ts: string;
  info: FrameInfo;
  /** true ise ayrıca worker/senkron süreleri ortalanır (ilk yükleme sonrası). */
  timed?: boolean;
}

export interface CodecBrowserPayload {
  jobs: CodecJobPayload[];
}

export interface CodecJobResult {
  label: string;
  ok: boolean;
  error?: string;
  framesB64: string[];
  workerMs: number;
  syncMs: number;
}

export interface CodecBrowserResult {
  codec: CodecJobResult[];
  gpu: {
    available: boolean;
    renderer: string;
    maxLayers: number;
    singleInt16MaxDiff: number;
    singleUint16MaxDiff: number;
    singleFloatMaxDiff: number;
    atlasLayers: number;
    atlasUploadsAfter8: number;
    atlasUploadsAfterRevisit: number;
    atlasMaxDiff: number;
    gpuRenderMs: number;
    cpuWindowMs: number;
  };
}

const b64ToBytes = (s: string): Uint8Array => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const bytesToB64 = (b: Uint8Array): string => {
  let s = "";
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000));
  return btoa(s);
};
const frameBytes = (f: ArrayLike<number> & { buffer: ArrayBufferLike; byteOffset: number; byteLength: number }): Uint8Array =>
  new Uint8Array(f.buffer as ArrayBuffer, f.byteOffset, f.byteLength);

async function runCodecJobs(jobs: CodecJobPayload[]): Promise<CodecJobResult[]> {
  const out: CodecJobResult[] = [];
  for (const job of jobs) {
    const bytes = b64ToBytes(job.bytesB64);
    const ds = parseDicom(bytes);
    const elx = ds.elements["x7fe00010"]!;
    // Gerçek worker yolu: codecClient yalnız worker gerçekten yanıt verirse
    // döner; null = worker devreye girmedi (sessiz senkron yedeğe düşülmedi).
    const t0 = performance.now();
    const frames = job.timed
      ? await (async () => {
          let last: Awaited<ReturnType<typeof decodeEncapsulatedFramesAsync>> = null;
          for (let i = 0; i < 5; i++) last = await decodeEncapsulatedFramesAsync(ds, elx, job.ts, job.info);
          return last;
        })()
      : await decodeEncapsulatedFramesAsync(ds, elx, job.ts, job.info);
    const workerMs = (performance.now() - t0) / (job.timed ? 5 : 1);
    if (!frames) {
      out.push({ label: job.label, ok: false, error: "worker yolu null döndü (devreye girmedi)", framesB64: [], workerMs, syncMs: 0 });
      continue;
    }
    const t1 = performance.now();
    const syncFrames = job.timed
      ? await (async () => {
          let last = await decodeEncapsulatedFrames(ds, elx, job.ts, job.info);
          for (let i = 1; i < 5; i++) last = await decodeEncapsulatedFrames(ds, elx, job.ts, job.info);
          return last;
        })()
      : await decodeEncapsulatedFrames(ds, elx, job.ts, job.info);
    const syncMs = (performance.now() - t1) / (job.timed ? 5 : 1);
    out.push({
      label: job.label,
      ok: true,
      framesB64: frames.map((f) => bytesToB64(frameBytes(f))),
      workerMs,
      syncMs,
    });
  }
  return out;
}

/** GL geri okuması: readPixels satırları alttan yukarı — üstten aşağıya çevirir. */
function readGrayTopDown(gl: WebGL2RenderingContext, w: number, h: number): Uint8Array {
  const buf = new Uint8Array(w * h * 4);
  gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, buf);
  const out = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    const srcRow = (h - 1 - y) * w * 4;
    for (let x = 0; x < w; x++) out[y * w + x] = buf[srcRow + x * 4];
  }
  return out;
}

function cpuGray(pixels: ArrayLike<number>, wl: number, ww: number, invert: boolean): Uint8Array {
  const { lut, lo } = buildWindowLUT(wl, ww, invert);
  const u32 = windowToRGBA(pixels, lut, lo);
  const out = new Uint8Array(u32.length);
  for (let i = 0; i < u32.length; i++) out[i] = (u32[i] >>> 16) & 0xff;
  return out;
}

function maxDiff(a: Uint8Array, b: Uint8Array): number {
  let m = 0;
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) { const d = Math.abs(a[i] - b[i]); if (d > m) m = d; }
  return m;
}

function runGpuChecks(): CodecBrowserResult["gpu"] {
  const canvas = document.createElement("canvas");
  const gw = new GpuWindower(canvas);
  const res: CodecBrowserResult["gpu"] = {
    available: gw.available,
    renderer: "",
    maxLayers: 0,
    singleInt16MaxDiff: -1,
    singleUint16MaxDiff: -1,
    singleFloatMaxDiff: -1,
    atlasLayers: 0,
    atlasUploadsAfter8: -1,
    atlasUploadsAfterRevisit: -1,
    atlasMaxDiff: -1,
    gpuRenderMs: -1,
    cpuWindowMs: -1,
  };
  if (!gw.available) return res;
  const gl = canvas.getContext("webgl2")!;
  const dbg = gl.getExtension("WEBGL_debug_renderer_info");
  res.renderer = dbg ? String(gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL)) : "unknown";
  res.maxLayers = gl.getParameter(gl.MAX_ARRAY_TEXTURE_LAYERS) as number;

  const W = 64, H = 64;
  const mkPattern = (kind: "i16" | "u16" | "f32", off = 0): Float32Array => {
    const a = new Float32Array(W * H);
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const i = y * W + x;
        if (kind === "u16") a[i] = (x * 613 + y * 197 + off) % 65536;
        else if (kind === "f32") a[i] = (((x * 37 + y * 91) % 4000) - 2000) / 7.5 + off / 10;
        else a[i] = ((x * 37 + y * 91) % 4000) - 2000 + off;
      }
    }
    a[0] = kind === "u16" ? 0 : kind === "f32" ? -32768.25 : -32768;
    a[a.length - 1] = kind === "u16" ? 65535 : kind === "f32" ? 32767.75 : 32767;
    return a;
  };
  const combos = [
    { wl: 0, ww: 400, invert: false },
    { wl: 40, ww: 400, invert: true },
    { wl: -100, ww: 2000, invert: false },
  ];
  const checkSingle = (kind: "i16" | "u16" | "f32"): number => {
    const src = mkPattern(kind);
    const pixels = kind === "i16" ? Int16Array.from(src) : kind === "u16" ? Uint16Array.from(src) : src;
    let m = 0;
    for (const c of combos) {
      const drawn = gw.render({
        key: `single-${kind}-${c.wl}-${c.ww}-${c.invert ? 1 : 0}`,
        pixels, width: W, height: H, wl: c.wl, ww: c.ww, invert: c.invert,
        isInt16: kind === "i16", isUint16: kind === "u16",
      });
      if (!drawn) return -1;
      m = Math.max(m, maxDiff(readGrayTopDown(gl, W, H), cpuGray(src, c.wl, c.ww, c.invert)));
    }
    return m;
  };
  res.singleInt16MaxDiff = checkSingle("i16");
  res.singleUint16MaxDiff = checkSingle("u16");
  res.singleFloatMaxDiff = checkSingle("f32");

  // Doku atlası: 8 kesit yükle, geri dönüşte yeniden yükleme olmamalı.
  const slices = Array.from({ length: 8 }, (_, i) => mkPattern("i16", i * 500));
  for (let i = 0; i < 8; i++) {
    const drawn = gw.render({
      key: `atlas/${i}`, pixels: Int16Array.from(slices[i]), width: W, height: H,
      wl: 0, ww: 400, invert: false, isInt16: true, isUint16: false,
      seriesKey: "atlas-test", sliceIndex: i, sliceCount: 8,
    });
    if (!drawn && i === 0) { res.atlasMaxDiff = -1; break; }
  }
  res.atlasLayers = gw.atlasInfo.plan?.layers ?? 0;
  res.atlasUploadsAfter8 = gw.atlasInfo.uploads;
  const revisit = gw.render({
    key: "atlas/3", pixels: Int16Array.from(slices[3]), width: W, height: H,
    wl: 0, ww: 400, invert: false, isInt16: true, isUint16: false,
    seriesKey: "atlas-test", sliceIndex: 3, sliceCount: 8,
  });
  res.atlasUploadsAfterRevisit = gw.atlasInfo.uploads;
  if (revisit) res.atlasMaxDiff = maxDiff(readGrayTopDown(gl, W, H), cpuGray(slices[3], 0, 400, false));

  // Zamanlama (yalnız rapor): 512² tek doku, yalnız uniform değişimi ×20.
  const BW = 512, BH = 512;
  const big = new Int16Array(BW * BH);
  for (let i = 0; i < big.length; i++) big[i] = ((i * 2654435761) >>> 16) % 4096 - 2048;
  gw.render({ key: "bench", pixels: big, width: BW, height: BH, wl: 0, ww: 800, invert: false, isInt16: true, isUint16: false });
  const t0 = performance.now();
  for (let i = 0; i < 20; i++) {
    gw.render({ key: "bench", pixels: big, width: BW, height: BH, wl: i, ww: 800, invert: false, isInt16: true, isUint16: false });
  }
  res.gpuRenderMs = (performance.now() - t0) / 20;
  const { lut, lo } = buildWindowLUT(0, 800, false);
  const t1 = performance.now();
  for (let i = 0; i < 20; i++) windowToRGBA(big, lut, lo);
  res.cpuWindowMs = (performance.now() - t1) / 20;
  return res;
}

export async function runCodecBrowserChecks(payload: CodecBrowserPayload): Promise<CodecBrowserResult> {
  const codec = await runCodecJobs(payload.jobs);
  const gpu = runGpuChecks();
  return { codec, gpu };
}
