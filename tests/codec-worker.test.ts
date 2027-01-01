/**
 * v-perf: sıkıştırılmış DICOM codec'lerinin Web Worker'a taşınması — testler.
 *
 * Üç katman:
 *  1) `runCodecJob` (codecWorker.ts) fixture dosyaları üzerinde, eşzamanlı yol
 *     `decodeEncapsulatedFrames` ile karşılaştırılır (aynı kod — kayma olamaz).
 *  2) WASM yükleyici Worker kapsamındayken importScripts yolunu kullanır
 *     (kaynak denetimi) ve normal sayfada <script> yolunu kullanır (kaynak denetimi).
 *  3) dicom.ts artık `decodeEncapsulated` (codecClient) üzerinden gider;
 *     client başarısızlıkta eşzamanlı yola düşer (kaynak denetimi).
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { parseDicom } from "dicom-parser";
import * as jpegJs from "jpeg-js";
import {
  decodeEncapsulatedFrames,
  setWasmLoader,
  type FrameInfo,
} from "../src/lib/codecs";
import { runCodecJob, deserializeFrame } from "../src/lib/codecWorker";
import * as dicomWrite from "../src/lib/dicomWrite";

const HERE = path.dirname(new URL(import.meta.url).pathname);
const FIX = path.join(HERE, "fixtures", "codecs");
const PUB_CODECS = path.join(process.cwd(), "public", "codecs");
const PUB_WASM = path.join(process.cwd(), "public", "wasm");

type WasmName = "openjpeg" | "charls";
const ASSETS: Record<WasmName, { js: string; wasm: string; global: string }> = {
  openjpeg: { js: path.join(PUB_CODECS, "openjpegwasm_decode.js"), wasm: path.join(PUB_WASM, "openjpegwasm_decode.wasm"), global: "OpenJPEGWASM" },
  charls: { js: path.join(PUB_CODECS, "charlswasm_decode.js"), wasm: path.join(PUB_WASM, "charlswasm_decode.wasm"), global: "CharLSWASM" },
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

let failed = 0;
const ok = (cond: boolean, msg: string) => {
  if (cond) console.log(`PASS ${msg}`);
  else { failed++; console.error(`FAIL ${msg}`); }
};

function loadDcm(name: string) {
  const buf = fs.readFileSync(path.join(FIX, name));
  const ds = parseDicom(new Uint8Array(buf));
  const ts = (ds.string("x00020010") ?? "").trim();
  const el = ds.elements["x7fe00010"];
  if (!el) throw new Error(`${name}: x7fe00010 yok`);
  const info: FrameInfo = {
    rows: ds.uint16("x00280010")!,
    cols: ds.uint16("x00280011")!,
    bitsAllocated: ds.uint16("x00280100") ?? 16,
    bitsStored: ds.uint16("x00280101") ?? 16,
    pixelRep: ds.uint16("x00280103") ?? 0,
    samples: ds.uint16("x00280002") ?? 1,
    frames: Math.max(1, ds.intString("x00280008") ?? 1),
  };
  return { ds, el, ts, info };
}

const equalFrames = (a: ArrayLike<number>, b: ArrayLike<number>) =>
  a.length === b.length && Array.from(a).every((v, i) => v === b[i]);

async function main() {
  // ── 1) runCodecJob ≡ decodeEncapsulatedFrames (fixture'lar) ──
  for (const name of ["MR_small_RLE.dcm", "SC_rgb_rle.dcm", "JPEG2000.dcm", "693_J2KI.dcm", "JPEG-lossy.dcm"]) {
    const { ds, el, ts, info } = loadDcm(name);
    const expected = await decodeEncapsulatedFrames(ds, el, ts, info);
    const result = await runCodecJob({
      id: 1,
      byteArray: ds.byteArray.slice(),
      encapsulatedPixelData: !!el.encapsulatedPixelData,
      hadUndefinedLength: !!el.hadUndefinedLength,
      dataOffset: el.dataOffset,
      fragments: el.fragments?.map((f) => ({ offset: f.offset, position: f.position, length: f.length })),
      basicOffsetTable: el.basicOffsetTable ? Array.from(el.basicOffsetTable as ArrayLike<number>) : [],
      ts,
      info,
    });
    if ("error" in result) { ok(false, `${name}: codec işi hata verdi: ${result.error}`); continue; }
    const got = result.frames.map(deserializeFrame);
    ok(got.length === expected.length, `${name}: kare sayısı eşit (${expected.length})`);
    let same = true;
    for (let i = 0; i < expected.length; i++) {
      if (expected[i].length !== got[i].length || !equalFrames(expected[i], got[i])) { same = false; break; }
    }
    ok(same, `${name}: worker yolu pikselleri birebir üretiyor`);
  }

  // bozuk iş bekleyen isteği kilitlemez, hata alan sertifika döner
  const bad = await runCodecJob({
    id: 7, byteArray: new Uint8Array(0), encapsulatedPixelData: true, hadUndefinedLength: true, dataOffset: 132,
    fragments: [], basicOffsetTable: [], ts: "1.2.840.10008.1.2.4.91",
    info: { rows: 8, cols: 8, bitsAllocated: 8, bitsStored: 8, pixelRep: 0, samples: 1, frames: 1 },
  });
  ok("error" in bad && bad.id === 7, "geçersiz iş hata ile döner (asılı kalmaz)");

  // ── 2) WASM yükleyici ortam ayrımı (kaynak) ──
  const codecs = fs.readFileSync(path.join(process.cwd(), "src/lib/codecs.ts"), "utf8");
  ok(codecs.includes("importScripts") && codecs.includes("isWorkerScope"),
    "codecs.ts worker kapsamında importScripts yolu kullanır");
  ok(codecs.includes("document.createElement(\"script\")"),
    "codecs.ts normal sayfada <script> yolu korunur");

  // ── 3) entegrasyon kabloları (kaynak) ──
  const dicom = fs.readFileSync(path.join(process.cwd(), "src/lib/dicom.ts"), "utf8");
  ok(dicom.includes("decodeEncapsulated"), "dicom.ts kapsüllenmiş çözümü codecClient üzerinden yapar");
  ok(!dicom.includes("decodeEncapsulatedFrames("), "dicom.ts codecs'i doğrudan çağırmaz");
  const client = fs.readFileSync(path.join(process.cwd(), "src/lib/codecClient.ts"), "utf8");
  ok(client.includes("codecWorker.bundle.js"), "client public/codecs/codecWorker.bundle.js worker'ını kurar");
  ok(!client.includes("import.meta.url"), "client Turbopack'in derlemediği new URL(import.meta.url) desenini kullanmaz");
  ok(client.includes("decodeEncapsulatedFrames(ds, el, ts, info)"), "client başarısızsa eşzamanlı yola düşer");

  // ── 2b) gömülü worker: bundle'ı sanal tarayıcıda (vm) çalıştır ──
  const bundlePath = path.join(process.cwd(), "public/codecs", "codecWorker.bundle.js");
  ok(fs.existsSync(bundlePath), "public/codecs/codecWorker.bundle.js depoda mevcut");
  const bundle = fs.readFileSync(bundlePath, "utf8");
  const messages: { message: { id?: number; frames?: { kind: string; length: number; buffer: ArrayBuffer }[]; error?: string }; transfer: unknown[] }[] = [];
  const vm2 = await import("node:vm");
  const sandbox: Record<string, unknown> = {
    console,
    importScripts: () => { throw new Error("RLE için importScripts çağrılmamalı"); },
    setTimeout, clearTimeout, queueMicrotask,
  };
  sandbox.self = sandbox;
  sandbox.globalThis = sandbox;
  sandbox.window = undefined;
  sandbox.document = undefined;
  sandbox.postMessage = (message: unknown, transfer: unknown[]) => { messages.push({ message: message as (typeof messages)[number]["message"], transfer: transfer ?? [] }); };
  vm2.createContext(sandbox);
  vm2.runInContext(bundle, sandbox, { filename: "codecWorker.bundle.js" });
  ok(typeof (sandbox as { onmessage?: unknown }).onmessage === "function", "bundle worker kapsamında installCodecWorker'ı çalıştırır");
  {
    const { ds, el, ts, info } = loadDcm("MR_small_RLE.dcm");
    const expected = await decodeEncapsulatedFrames(ds, el, ts, info);
    // vm kapsamı kendi realm'inin Uint8Array'ini ister (dicom-parser instanceof denetimi);
    // gerçek tarayıcıda tek realm olduğu için sorun yok — burada kopyalayıp aktarıyoruz.
    const vmUint8 = vm2.runInContext("Uint8Array", sandbox) as new (n: number | ArrayLike<number>) => Uint8Array;
    const vmBytes = new vmUint8(ds.byteArray.slice());
    (sandbox as { onmessage: (e: { data: unknown }) => void }).onmessage({
      data: {
        id: 99,
        byteArray: vmBytes,
        encapsulatedPixelData: !!el.encapsulatedPixelData,
        hadUndefinedLength: !!el.hadUndefinedLength,
        dataOffset: el.dataOffset,
        fragments: el.fragments?.map((f) => ({ offset: f.offset, position: f.position, length: f.length })),
        basicOffsetTable: el.basicOffsetTable ? Array.from(el.basicOffsetTable as ArrayLike<number>) : [],
        ts,
        info,
      },
    });
    // runCodecJob async çalışır — mesajı bekle
    for (let i = 0; i < 200 && messages.length === 0; i++) await new Promise((r) => setImmediate(r));
    const got = messages.find((m) => m.message?.id === 99)?.message;
    ok(!!got && !got.error, `bundle worker MR_small_RLE'yi çözebiliyor${got?.error ? " (hata: " + got.error + ")" : ""}`);
    if (got && !got.error && got.frames) {
      ok(got.frames.length === expected.length, "bundle worker kare sayısı doğru");
      const g = got.frames[0];
      const e = expected[0];
      const gu = new Uint8Array(g.buffer, 0, g.buffer.byteLength);
      const eu = new Uint8Array(e.buffer, e.byteOffset, e.byteLength);
      ok(gu.length === eu.length && gu.every((v, i) => v === eu[i]), "bundle worker pikselleri birebir üretiyor");
    }
  }
  const workerSrc = fs.readFileSync(path.join(process.cwd(), "src/lib/codecWorker.ts"), "utf8");
  for (const marker of ["runCodecJob", "decodeEncapsulatedFrames", "installCodecWorker"]) {
    ok(workerSrc.includes(marker), `codecWorker "${marker}" içerir`);
  }

  // ── 2c) bundle tazeliği: kaynaktan birebir yeniden üretilebilmeli ──
  try {
    const { build } = await import("esbuild");
    const result = await build({
      entryPoints: [path.join(process.cwd(), "src/lib/codecWorker.ts")],
      bundle: true, format: "iife", platform: "browser", target: "es2020",
      minify: true, write: false, logLevel: "silent",
      define: { "process.env.NEXT_PUBLIC_BASE_PATH": JSON.stringify("") },
    });
    ok(result.outputFiles[0].text === bundle, "codecWorker.bundle.js src/lib/codecWorker.ts ile güncel (yoksa: node scripts/build-codec-worker.mjs)");
  } catch (e) {
    console.error("esbuild ile tazelik denetimi yapılamadı:", e);
    failed++;
  }

  // ── 4) Kapsüllenmiş RENKLİ kareler: worker ≡ senkron (sentez DICOM) ──
  // Fixture'lar monokrom JPEG/J2K + renkli RLE içeriyor; renkli JPEG (baseline)
  // ve çok kareli kapsüllenmiş düzen burada sentezle sabitleniyor.
  {
    const TS_JPEG = "1.2.840.10008.1.2.4.50";
    const TS_RLE = "1.2.840.10008.1.2.5";
    const buildEncapsulated = (o: {
      ts: string; rows: number; cols: number; samples: number; photo: string;
      bits: number; frames: Uint8Array[];
    }): Uint8Array => {
      const meta = [
        dicomWrite.el(0x0002, 0x0001, "OB", new Uint8Array([0, 1])),
        dicomWrite.uidEl(0x0002, 0x0002, "1.2.840.10008.5.1.4.1.1.7"),
        dicomWrite.uidEl(0x0002, 0x0003, "2.25.555001"),
        dicomWrite.uidEl(0x0002, 0x0010, o.ts),
        dicomWrite.uidEl(0x0002, 0x0012, "1.2.826.0.1.3680043.8.498.1"),
      ];
      const glen = new Uint8Array(4);
      new DataView(glen.buffer).setUint32(0, meta.reduce((a, p) => a + p.length, 0), true);
      const dataset = [
        dicomWrite.uidEl(0x0008, 0x0016, "1.2.840.10008.5.1.4.1.1.7"),
        dicomWrite.uidEl(0x0008, 0x0018, "2.25.555002"),
        dicomWrite.str(0x0008, 0x0060, "CS", "OT"),
        dicomWrite.uidEl(0x0020, 0x000d, "2.25.777"),
        dicomWrite.uidEl(0x0020, 0x000e, "2.25.888"),
        dicomWrite.us(0x0020, 0x0011, 1),
        dicomWrite.us(0x0020, 0x0013, 1),
        dicomWrite.us(0x0028, 0x0002, o.samples),
        dicomWrite.str(0x0028, 0x0004, "CS", o.photo),
        ...(o.frames.length > 1
          ? [dicomWrite.el(0x0028, 0x0008, "IS", dicomWrite.pad(dicomWrite.enc.encode(String(o.frames.length)), 0x20))]
          : []),
        dicomWrite.us(0x0028, 0x0010, o.rows),
        dicomWrite.us(0x0028, 0x0011, o.cols),
        dicomWrite.us(0x0028, 0x0100, o.bits),
        dicomWrite.us(0x0028, 0x0101, o.bits),
        dicomWrite.us(0x0028, 0x0103, 0),
        dicomWrite.encapsulatedPixelData(o.frames),
      ];
      return dicomWrite.concat([new Uint8Array(128), dicomWrite.enc.encode("DICM"), dicomWrite.el(0x0002, 0x0000, "UL", glen), ...meta, ...dataset]);
    };
    const jobEq = async (bytes: Uint8Array, ts: string, info: FrameInfo) => {
      const ds = parseDicom(bytes);
      const elx = ds.elements["x7fe00010"]!;
      const expected = await decodeEncapsulatedFrames(ds, elx, ts, info);
      const result = await runCodecJob({
        id: 5,
        byteArray: bytes.slice(),
        encapsulatedPixelData: !!elx.encapsulatedPixelData,
        hadUndefinedLength: !!elx.hadUndefinedLength,
        dataOffset: elx.dataOffset,
        fragments: elx.fragments?.map((f) => ({ offset: f.offset, position: f.position, length: f.length })),
        basicOffsetTable: elx.basicOffsetTable ? Array.from(elx.basicOffsetTable as ArrayLike<number>) : [],
        ts, info,
      });
      return { expected, result };
    };
    const checkEquiv = async (label: string, bytes: Uint8Array, ts: string, info: FrameInfo) => {
      const { expected, result } = await jobEq(bytes, ts, info);
      if ("error" in result) { ok(false, `${label}: codec işi hata verdi: ${result.error}`); return; }
      const got = result.frames.map(deserializeFrame);
      const same = got.length === expected.length && expected.every((e, i) => equalFrames(e, got[i]));
      ok(same, `${label}: worker yolu senkron ile birebir (${expected.length} kare)`);
      return expected;
    };

    const rgbaPx = new Uint8Array(2 * 2 * 4);
    [[255, 0, 0], [0, 255, 0], [0, 0, 255], [255, 255, 255]].forEach((rgb, i) => rgbaPx.set([...rgb, 255], i * 4));
    const jpgFrame = new Uint8Array(jpegJs.encode({ data: rgbaPx, width: 2, height: 2 }, 100).data);
    const jpgInfo: FrameInfo = { rows: 2, cols: 2, bitsAllocated: 8, bitsStored: 8, pixelRep: 0, samples: 3, frames: 1 };
    const jpg1 = await checkEquiv("renkli JPEG tek kare", buildEncapsulated({
      ts: TS_JPEG, rows: 2, cols: 2, samples: 3, photo: "RGB", bits: 8, frames: [jpgFrame],
    }), TS_JPEG, jpgInfo);
    ok(!!jpg1 && jpg1[0].length === 12, "renkli JPEG: senkron çözüm interleaved 3 örnek üretir");

    const jpg2 = await checkEquiv("renkli JPEG çok kareli (BOT)", buildEncapsulated({
      ts: TS_JPEG, rows: 2, cols: 2, samples: 3, photo: "RGB", bits: 8, frames: [jpgFrame, jpgFrame],
    }), TS_JPEG, { ...jpgInfo, frames: 2 });
    ok(!!jpg2 && jpg2.length === 2, "renkli JPEG çok kareli: BOT ile iki kare çözülür");

    // 2 karelik renkli RLE (segmentler R/G/B sırasıyla, PackBits literal)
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
    const rleA = rleFrame([255, 0, 0, 255], [0, 255, 0, 128], [0, 0, 255, 64]);
    const rleB = rleFrame([10, 20, 30, 40], [50, 60, 70, 80], [90, 100, 110, 120]);
    const rleInfo: FrameInfo = { rows: 2, cols: 2, bitsAllocated: 8, bitsStored: 8, pixelRep: 0, samples: 3, frames: 2 };
    const rleOut = await checkEquiv("renkli RLE çok kareli (BOT)", buildEncapsulated({
      ts: TS_RLE, rows: 2, cols: 2, samples: 3, photo: "RGB", bits: 8, frames: [rleA, rleB],
    }), TS_RLE, rleInfo);
    ok(!!rleOut && equalFrames(rleOut[0], [255, 0, 0, 0, 255, 0, 0, 0, 255, 255, 128, 64]) && equalFrames(rleOut[1], [10, 50, 90, 20, 60, 100, 30, 70, 110, 40, 80, 120]),
      "renkli RLE: interleaved örnekler kare sırasıyla birebir");
  }

  if (failed) { console.error(`${failed} codec-worker testi başarısız`); process.exit(1); }
  console.log("Tüm codec-worker testleri geçti.");
}

main().catch((e) => { console.error(e); process.exit(1); });
