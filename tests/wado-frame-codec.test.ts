/**
 * e-wado-frame — sıkıştırılmış çok kareli örneklerin **kare düzeyinde**
 * codec ile çözülmesi:
 *
 *  - `decodeSingleFrame`: tek kapsüllenmiş karenin RLE/JPEG/J2K çözümü ve
 *    eksik-piksel koruması (uzunluk tutmazsa hata, sessiz kısa dizi yok);
 *  - `frameDecodePlan`: sıkıştırılmış + çok kareli örneklerde plan (monokrom
 *    + renkli RGB/YBR_FULL); eksik bilgi (TS/bitler/fotometri) → plan yok →
 *    tam indirme yolu; renkli dönüşümün gri+RGBA çifti ve iskelet slotları;
 *  - `parseQidoInstances`: TransferSyntaxUID/bit alanları;
 *  - `fetchFramesDecoded`: sahte `/api/pacs/frames` ile parça sayısı
 *    güvenliği, bozuk karede kısmi başarı (diğer kareler değil, bozuk olan
 *    başarısız), desteklenmeyen aktarımda erken hata.
 *
 * Gerçek PACS uçtan uca doğrulaması bu testin DIŞINDADIR (kurumda, runbook);
 * buradaki J2K codestream'i herkese açık fixture'dandır (codecs.test.ts ile aynı).
 */
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";
import { parseDicom, readEncapsulatedPixelDataFromFragments } from "dicom-parser";
import * as jpegJs from "jpeg-js";
import {
  decodeEncapsulatedFrames,
  decodeSingleFrame,
  setWasmLoader,
  type FrameInfo,
} from "../src/lib/codecs";
import { buildSeriesSkeleton, frameDecodePlan, skeletonToSeriesData, type LazyPacsInstance } from "../src/lib/lazySeries";
import { fillSkeletonRgbaSlice } from "../src/lib/lazyFill";
import { colorFrameToGrayRgba } from "../src/lib/photometric";
import { fetchFramesDecoded } from "../src/lib/wadoClient";
import { parseQidoInstances } from "../src/lib/server/pacs";

let failed = 0;
const ok = (cond: boolean, msg: string) => {
  if (cond) console.log(`PASS ${msg}`);
  else { failed++; console.error(`FAIL ${msg}`); }
};

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PUB_CODECS = path.join(process.cwd(), "public", "codecs");
const PUB_WASM = path.join(process.cwd(), "public", "wasm");

// ───────────── Node için WASM yükleyici (codecs.test.ts ile aynı kalıp) ─────────────
type WasmName = "openjpeg" | "charls";
const ASSETS: Record<WasmName, { js: string; wasm: string; global: string }> = {
  openjpeg: { js: path.join(PUB_CODECS, "openjpegwasm_decode.js"), wasm: path.join(PUB_WASM, "openjpegwasm_decode.wasm"), global: "OpenJPEGWASM" },
  charls: { js: path.join(PUB_CODECS, "charlswasm_decode.js"), wasm: path.join(PUB_WASM, "charlswasm_decode.wasm"), global: "CharLSWASM" },
};
async function nodeLoader(name: WasmName): Promise<unknown> {
  const a = ASSETS[name];
  if (!fs.existsSync(a.js) || !fs.existsSync(a.wasm)) throw new Error(`WASM varlığı eksik: ${a.js} / ${a.wasm}`);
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

const TS_RLE = "1.2.840.10008.1.2.5";
const TS_J2K = "1.2.840.10008.1.2.4.91";
const TS_JPEG = "1.2.840.10008.1.2.4.50";
const TS_MPEG = "1.2.840.10008.1.2.4.100";

/** 8-bit monokrom tek segmentlik literal RLE kare (PackBits literal run). */
function rleLiteralFrame(values: number[]): Uint8Array {
  const out = new Uint8Array(8 + 1 + values.length);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, 1, true); // segment sayısı
  dv.setUint32(4, 8, true); // 1. segmentin ofseti
  out[8] = values.length - 1; // literal koşu: n+1 değer
  out.set(values, 9);
  return out;
}

const monoInfo = (rows: number, cols: number, bits: number, over: Partial<FrameInfo> = {}): FrameInfo => ({
  rows, cols, bitsAllocated: bits, bitsStored: bits, pixelRep: 0, samples: 1, frames: 1, ...over,
});
const eqArr = (a: ArrayLike<number>, b: ArrayLike<number>) => {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
};

async function main() {
  // ── 1. decodeSingleFrame: RLE literal kare ──
  const vals = [10, 20, 30, 40, 50, 60, 70, 80];
  const rleOut = await decodeSingleFrame(rleLiteralFrame(vals), TS_RLE, monoInfo(2, 4, 8));
  ok(eqArr(rleOut, vals), "RLE tek kare: literal değerler birebir çözülür");
  let threw = false;
  try { await decodeSingleFrame(new Uint8Array([9, 9, 9, 9]), TS_RLE, monoInfo(2, 4, 8)); } catch { threw = true; }
  ok(threw, "RLE bozuk başlık: hata fırlatır (sessiz kısa dizi yok)");
  threw = false;
  try { await decodeSingleFrame(rleLiteralFrame(vals), TS_MPEG, monoInfo(2, 4, 8)); } catch (e) { threw = /desteklenmiyor/.test(String(e)); }
  ok(threw, "desteklenmeyen aktarım: açık hata");

  // ── 2. decodeSingleFrame: JPEG baseline (jpeg-js ile üretilen kare) ──
  const rgbaPx = new Uint8Array(4 * 2 * 4);
  for (let i = 0; i < 8; i++) { rgbaPx.set([200, 200, 200, 255], i * 4); }
  const jpgBytes = jpegJs.encode({ data: rgbaPx, width: 4, height: 2 }, 100).data;
  const jpgOut = await decodeSingleFrame(jpgBytes, TS_JPEG, monoInfo(2, 4, 8));
  ok(jpgOut.length === 8 && Array.from(jpgOut).every((v) => Math.abs(v - 200) <= 8),
    "JPEG baseline tek kare: boyut doğru, gri ~200 (kayıplı tolerans)");

  // ── 3. decodeSingleFrame ≡ decodeEncapsulatedFrames (gerçek J2K fixture) ──
  const fixPath = path.join(HERE, "fixtures", "codecs", "JPEG2000.dcm");
  const ds = parseDicom(new Uint8Array(fs.readFileSync(fixPath)));
  const el = ds.elements["x7fe00010"]!;
  const ts = (ds.string("x00020010") ?? "").trim();
  const info: FrameInfo = {
    rows: ds.uint16("x00280010")!, cols: ds.uint16("x00280011")!,
    bitsAllocated: ds.uint16("x00280100")!, bitsStored: ds.uint16("x00280101")!,
    pixelRep: ds.uint16("x00280103")!, samples: ds.uint16("x00280002")!,
    frames: Math.max(1, ds.intString("x00280008") ?? 1),
  };
  const whole = await decodeEncapsulatedFrames(ds, el, ts, info);
  const frags = el.fragments ?? [];
  const codestream = readEncapsulatedPixelDataFromFragments(ds, el, 0, frags.length);
  const single = await decodeSingleFrame(codestream, ts, info);
  ok(ts === TS_J2K && single.length === whole[0].length && eqArr(single, whole[0]),
    "J2K: tek kare çözümü çok kareli çözümle birebir");
  threw = false;
  try { await decodeSingleFrame(codestream, ts, { ...info, rows: info.rows * 2, cols: info.cols * 2 }); }
  catch (e) { threw = /beklenenden az piksel/.test(String(e)); }
  ok(threw, "J2K: bilgi boyutu abartılırsa eksik-piksel koruması devreye girer");

  // ── 4. frameDecodePlan matrisi ──
  const base: LazyPacsInstance = {
    seriesUid: "1.2.3", sopUid: "1.2.3.4", rows: 64, cols: 48, numberOfFrames: 12,
    transferSyntaxUid: TS_J2K, samplesPerPixel: 1, bitsAllocated: 16, bitsStored: 12, pixelRep: 1,
  };
  const plan = frameDecodePlan(base);
  ok(!!plan && plan.ts === TS_J2K && plan.info.rows === 64 && plan.info.cols === 48 &&
    plan.info.bitsStored === 12 && plan.info.pixelRep === 1 && plan.info.frames === 12 && plan.info.samples === 1,
    "plan: sıkıştırılmış çok kareli monokrom kabul edilir");
  const planDefault = frameDecodePlan({ ...base, bitsStored: undefined, pixelRep: undefined, samplesPerPixel: undefined });
  ok(!!planDefault && planDefault.info.bitsStored === 16 && planDefault.info.pixelRep === 0 && planDefault.info.samples === 1,
    "plan: bitsStored/pixelRep/samples DICOM varsayılanlarına düşer");
  ok(frameDecodePlan({ ...base, numberOfFrames: 1 }) === null, "plan: tek kare → tam indirme yolu");
  ok(frameDecodePlan({ ...base, numberOfFrames: undefined }) === null, "plan: kare sayısı yok → tam indirme yolu");
  ok(frameDecodePlan({ ...base, transferSyntaxUid: undefined }) === null, "plan: TS yok → tam indirme yolu");
  ok(frameDecodePlan({ ...base, transferSyntaxUid: TS_MPEG }) === null, "plan: desteklenmeyen codec → tam indirme yolu");
  ok(frameDecodePlan({ ...base, samplesPerPixel: 3 }) === null, "plan: renkli + fotometri yok → tam indirme yolu");
  // Renkli plan matrisi: yalnız RGB/YBR_FULL; dönüşüm kararı için fotometri şart.
  const colorBase: LazyPacsInstance = {
    ...base, samplesPerPixel: 3, photometricInterpretation: "RGB",
    bitsAllocated: 8, bitsStored: 8, pixelRep: 0,
  };
  const colorPlan = frameDecodePlan(colorBase);
  ok(!!colorPlan && colorPlan.info.samples === 3 && colorPlan.photometric === "RGB" && colorPlan.info.frames === 12,
    "plan: renkli RGB çok kareli kabul edilir (samples=3 taşınır)");
  ok(!!frameDecodePlan({ ...colorBase, photometricInterpretation: "YBR_FULL" }), "plan: YBR_FULL kabul edilir");
  ok(frameDecodePlan({ ...colorBase, photometricInterpretation: "rgb" })?.photometric === "RGB", "plan: fotometri küçük harf normalize edilir");
  ok(frameDecodePlan({ ...colorBase, photometricInterpretation: undefined }) === null, "plan: renkli + fotometri yok → tam indirme yolu");
  ok(frameDecodePlan({ ...colorBase, photometricInterpretation: "YBR_PARTIAL_420" }) === null, "plan: YBR_PARTIAL_420 (alt örneklemeli) → tam indirme yolu");
  ok(frameDecodePlan({ ...colorBase, photometricInterpretation: "YBR_RCT" }) === null, "plan: YBR_RCT türevi → tam indirme yolu");
  ok(frameDecodePlan({ ...colorBase, photometricInterpretation: "PALETTE COLOR" }) === null, "plan: PALETTE COLOR → tam indirme yolu");
  ok(frameDecodePlan({ ...base, photometricInterpretation: "PALETTE COLOR" }) === null, "plan: tek örnekli palet → tam indirme yolu (LUT gerekli)");
  ok(frameDecodePlan({ ...colorBase, samplesPerPixel: 4 }) === null, "plan: 4 örnekli → tam indirme yolu");
  ok(frameDecodePlan({ ...base, rows: undefined }) === null, "plan: Rows yok → tam indirme yolu");
  ok(frameDecodePlan({ ...base, bitsAllocated: undefined }) === null, "plan: BitsAllocated yok → tam indirme yolu");

  // ── 5. parseQidoInstances: yeni alanlar ──
  const withFields = parseQidoInstances([{
    "0020000E": { Value: ["1.2.3"] }, "00080018": { Value: ["1.2.3.4"] },
    "00020010": { Value: [TS_J2K] }, "00280002": { Value: [1] },
    "00280100": { Value: [16] }, "00280101": { Value: [12] }, "00280103": { Value: [1] },
    "00280008": { Value: [12] }, "00280004": { Value: ["RGB"] },
  } as never])[0];
  ok(withFields?.transferSyntaxUid === TS_J2K && withFields?.samplesPerPixel === 1 &&
    withFields?.bitsAllocated === 16 && withFields?.bitsStored === 12 && withFields?.pixelRep === 1 &&
    withFields?.photometricInterpretation === "RGB",
    "QIDO: TS + piksel öznitelikleri + fotometri ayrıştırılır");
  const bare = parseQidoInstances([{ "0020000E": { Value: ["1.2.3"] }, "00080018": { Value: ["1.2.3.4"] } } as never])[0];
  ok(!!bare && bare.transferSyntaxUid === undefined && bare.bitsAllocated === undefined,
    "QIDO: alanlar yoksa tanımsız (strict PACS geriye uyumu)");

  // ── 6. fetchFramesDecoded (sahte /api/pacs/frames) ──
  const b64 = (b: Uint8Array) => Buffer.from(b).toString("base64");
  const frameA = rleLiteralFrame([1, 2, 3, 4, 5, 6, 7, 8]);
  const frameB = rleLiteralFrame([9, 10, 11, 12, 13, 14, 15, 16]);
  let fetchCalls = 0;
  let handler: (url: string) => { ok: boolean; body: unknown } = () => ({ ok: true, body: { frames: [] } });
  (globalThis as { fetch: unknown }).fetch = async (url: unknown) => {
    fetchCalls++;
    const r = handler(String(url));
    return { ok: r.ok, status: r.ok ? 200 : 500, json: async () => r.body } as Response;
  };
  const req = { studyUid: "1.2", seriesUid: "1.3", sopUid: "1.4", frames: [1, 2] };
  const info84 = monoInfo(2, 4, 8, { frames: 2 });

  handler = () => ({ ok: true, body: { frames: [{ data: b64(frameA) }, { data: b64(frameB) }] } });
  const good = await fetchFramesDecoded(req, { ts: TS_RLE, info: info84 });
  ok(good.frames.size === 2 && good.failed.length === 0 &&
    eqArr(good.frames.get(1) ?? [], [1, 2, 3, 4, 5, 6, 7, 8]) && eqArr(good.frames.get(2) ?? [], [9, 10, 11, 12, 13, 14, 15, 16]),
    "fetchFramesDecoded: iki RLE kare çözülür, kare no eşlemesi doğru");

  handler = () => ({ ok: true, body: { frames: [{ data: b64(frameA) }] } });
  const short = await fetchFramesDecoded(req, { ts: TS_RLE, info: info84 });
  ok(short.frames.size === 0 && short.failed.join(",") === "1,2",
    "parça sayısı tutmazsa grup tümden başarısız (sıra kayması yok)");

  handler = () => ({ ok: true, body: { frames: [{ data: b64(frameA) }, { data: b64(new Uint8Array([0xff, 0xff, 0xff])) }] } });
  const partial = await fetchFramesDecoded(req, { ts: TS_RLE, info: info84 });
  ok(partial.frames.size === 1 && partial.frames.has(1) && partial.failed.join(",") === "2",
    "bozuk kare yalnız kendini başarısız sayar, diğeri çözülür");

  handler = () => ({ ok: false, body: { error: "x" } });
  const httpFail = await fetchFramesDecoded(req, { ts: TS_RLE, info: info84 });
  ok(httpFail.frames.size === 0 && httpFail.failed.join(",") === "1,2", "HTTP hatası: grup başarısız");

  const beforeCalls = fetchCalls;
  threw = false;
  try { await fetchFramesDecoded(req, { ts: TS_MPEG, info: info84 }); } catch { threw = true; }
  ok(threw && fetchCalls === beforeCalls, "desteklenmeyen TS: istek yapmadan erken hata");

  // ── 7. Renkli kareler: RLE/JPEG çözümü + gri/RGBA dönüşümü + iskelet ──
  // 2x2 RGB: kırmızı, yeşil, mavi, (255,128,64) — segmentler örnek (R/G/B) sırasıyla.
  const segOf = (vals: number[]) => [vals.length - 1, ...vals]; // PackBits literal koşu
  const crleFrame = (() => {
    const parts = [segOf([255, 0, 0, 255]), segOf([0, 255, 0, 128]), segOf([0, 0, 255, 64])];
    const out = new Uint8Array(16 + parts.reduce((a, p) => a + p.length, 0));
    const dv = new DataView(out.buffer);
    dv.setUint32(0, 3, true);
    let off = 16;
    parts.forEach((p, i) => { dv.setUint32(4 + i * 4, off, true); out.set(p, off); off += p.length; });
    return out;
  })();
  const interleaved = [255, 0, 0, 0, 255, 0, 0, 0, 255, 255, 128, 64];
  const colorInfo22 = monoInfo(2, 2, 8, { samples: 3, frames: 1 });
  const rleColorOut = await decodeSingleFrame(crleFrame, TS_RLE, colorInfo22);
  ok(eqArr(rleColorOut, interleaved), "RLE renkli: 3 segment interleaved örnek olarak çözülür");

  const cPx = new Uint8Array(2 * 2 * 4);
  [[255, 0, 0], [0, 255, 0], [0, 0, 255], [255, 255, 255]].forEach((rgb, i) => cPx.set([...rgb, 255], i * 4));
  const jpgColor = jpegJs.encode({ data: cPx, width: 2, height: 2 }, 100).data;
  const jpgColorOut = await decodeSingleFrame(jpgColor, TS_JPEG, colorInfo22);
  const approx = (a: number, b: number, tol: number) => Math.abs(a - b) <= tol;
  ok(jpgColorOut.length === 12 && approx(jpgColorOut[0], 255, 16) && approx(jpgColorOut[1], 0, 16) && approx(jpgColorOut[4], 255, 16) && approx(jpgColorOut[8], 255, 16),
    "JPEG baseline renkli: interleaved RGB boyutu + dominant kanallar korunur");

  // Dönüşüm: RGB parlaklık + paketleme (tam yoldaki toPixels aynası)
  const convRgb = colorFrameToGrayRgba(new Uint8Array([255, 0, 0, 0, 255, 0]), 2, { photometric: "RGB", bitsStored: 8, ybrRaw: false });
  ok(!!convRgb && Math.abs(convRgb.gray[0] - 0.299 * 255) < 1e-4 && Math.abs(convRgb.gray[1] - 0.587 * 255) < 1e-4 &&
    convRgb.rgba[0] === 0xff0000ff && convRgb.rgba[1] === 0xff00ff00,
    "dönüşüm RGB: gri BT.601 parlaklık, RGBA paketlemesi birebir");
  // Dönüşüm: ham YBR (RLE yolu) — gri Y kanalı, RGBA BT.601 dönüşümüyle
  const convYbr = colorFrameToGrayRgba(new Uint8Array([100, 90, 240]), 1, { photometric: "YBR_FULL", bitsStored: 8, ybrRaw: true });
  ok(!!convYbr && convYbr.gray[0] === 100 && (convYbr.rgba[0] & 0xff) === 255,
    "dönüşüm YBR ham: gri Y kanalı, RGBA dönüşümü (R 255'e kırpılır)");
  // Dönüşüm: codec RGB ürettiyse (ybrRaw=false) YBR_FULL da dönüşümsüz parlaklık/RGBA
  const convNoYbr = colorFrameToGrayRgba(new Uint8Array([100, 90, 240]), 1, { photometric: "YBR_FULL", bitsStored: 8, ybrRaw: false });
  ok(!!convNoYbr && Math.abs(convNoYbr.gray[0] - (0.299 * 100 + 0.587 * 90 + 0.114 * 240)) < 1e-4 &&
    convNoYbr.rgba[0] === 0xff000000 + (240 << 16) + (90 << 8) + 100,
    "dönüşüm codec-RGB: parlaklık + dönüşümsüz RGBA");
  ok(colorFrameToGrayRgba(new Uint8Array(5), 2, { photometric: "RGB", ybrRaw: false }) === null,
    "dönüşüm: kısa kare → null (sessiz kısa dizi yok)");

  const colorInfo22x2 = monoInfo(2, 2, 8, { samples: 3, frames: 2 });
  handler = () => ({ ok: true, body: { frames: [{ data: b64(crleFrame) }, { data: b64(crleFrame) }] } });
  const goodColor = await fetchFramesDecoded(req, { ts: TS_RLE, info: colorInfo22x2 });
  ok(goodColor.frames.size === 2 && goodColor.failed.length === 0 && eqArr(goodColor.frames.get(1) ?? [], interleaved),
    "fetchFramesDecoded renkli: iki RLE karesi interleaved çözülür");

  // İskelet: renkli slotlar + bellek muhasebesi + SeriesData aynası
  const skColor = buildSeriesSkeleton({ studyUid: "1.2", instances: [{ ...colorBase, sopUid: "1.2.3.9" }] });
  const pxC = 48 * 64; // base: cols=48, rows=64
  ok(skColor.isColor && skColor.photometric === "RGB" && skColor.rgbaSlices?.length === 12 &&
    skColor.rgbaSlices[0] === skColor.rgbaSlices[11] && skColor.rgbaSlices[0].length === pxC,
    "iskelet renkli: paylaşılan RGBA slotları (12 kare)");
  ok(skColor.potentialBytes === 12 * pxC * 8 && skColor.allocatedBytes === pxC * 2 + pxC * 4,
    "iskelet renkli: bellek muhasebesi (potansiyel 8 bayt/px)");
  const sdColor = skeletonToSeriesData(skColor, {});
  ok(sdColor.isColor === true && sdColor.unit === "RGB" && sdColor.photometric === "RGB" &&
    sdColor.rgbaSlices?.length === 12 && sdColor.defaultWL === 128 && sdColor.defaultWW === 256,
    "iskelet→SeriesData renkli: isColor/unit/RGBA/pencere aynası");
  const skMono = buildSeriesSkeleton({ studyUid: "1.2", instances: [{ ...base, sopUid: "1.2.3.10" }] });
  ok(!skMono.isColor && skMono.rgbaSlices === undefined && skMono.potentialBytes === 12 * pxC * 2,
    "iskelet monokrom: mevcut muhasebe değişmez (2 bayt/px)");

  // RGBA dolumu: slot kopyayla değişir, paylaşılan dizi yazılmaz
  const rgbaDst: Uint32Array[] = [new Uint32Array(4), new Uint32Array(4)];
  const sharedRgba = rgbaDst[0];
  ok(fillSkeletonRgbaSlice(rgbaDst, 0, new Uint32Array([1, 2, 3, 4])) === "filled" &&
    rgbaDst[0] !== sharedRgba && sharedRgba.every((v) => v === 0) && rgbaDst[0][2] === 3,
    "RGBA dolumu: slot kopyayla değişir, paylaşılan sıfır yazılmaz");
  ok(fillSkeletonRgbaSlice(rgbaDst, 1, new Uint32Array(3)) === "incompatible" && rgbaDst[1].every((v) => v === 0) &&
    fillSkeletonRgbaSlice(rgbaDst, 5, new Uint32Array(4)) === "incompatible",
    "RGBA dolumu: boyut/aralık uyumsuzsa dokunulmaz");

  if (failed) { console.error(`${failed} kare-codec testi başarısız`); process.exit(1); }
  console.log("Tüm e-wado-frame kare codec testleri geçti.");
}

void main();
