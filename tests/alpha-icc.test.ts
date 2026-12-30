/**
 * f-pixel — alfa paleti (0028,1104/1204/1224) + gömülü ICC profili (0028,2000):
 * sentetik DICOM → `loadMedicalFiles` → RGBA opaklığı ve seri `icc` bilgisi.
 *
 * Kurallar: alfa LUT'u yoksa piksel tam opak (255) — eski davranış birebir
 * korunur (color-worker kilidi). Alfa varsa opaklık alfa ızgarasından gelir
 * ve her iki yol (worker + eşzamanlı) aynı sonucu verir. ICC yalnızca
 * başlıktan tanımlanır; dönüşüm uygulanmaz.
 */
import vm from "node:vm";
import { loadMedicalFiles } from "../src/lib/dicom";
import { el, pad, uidEl, us } from "../src/lib/dicomWrite";
import { colorWorkerEligible, decodeColorFrame, type ColorFrameParams } from "../src/lib/colorDecode";
import { COLOR_WORKER_SOURCE } from "../src/lib/colorWorker";
import type { SeriesData } from "../src/lib/types";

let failed = 0;
const ok = (cond: boolean, msg: string) => {
  if (cond) console.log(`PASS ${msg}`);
  else { failed++; console.error(`FAIL ${msg}`); }
};

const enc = new TextEncoder();
const cs = (g: number, e: number, v: string) => el(g, e, "CS", pad(enc.encode(v), 0x20));
const concatAll = (parts: Uint8Array[]) => {
  const out = new Uint8Array(parts.reduce((a, p) => a + p.length, 0));
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
};

interface BuildOpts {
  rows: number;
  cols: number;
  photo: string;
  pixels: Uint8Array;
  extra?: Uint8Array[];
}

/** Explicit VR Little Endian, palet serisi; SamplesPerPixel/planar parametrelenebilir. */
function buildDicom(o: BuildOpts): Uint8Array {
  const meta = [
    el(0x0002, 0x0001, "OB", new Uint8Array([0, 1])),
    uidEl(0x0002, 0x0002, "1.2.840.10008.5.1.4.1.1.7"),
    uidEl(0x0002, 0x0003, `2.25.${Math.floor(Math.random() * 1e12)}`),
    uidEl(0x0002, 0x0010, "1.2.840.10008.1.2.1"),
    uidEl(0x0002, 0x0012, "1.2.826.0.1.3680043.8.498.1"),
  ];
  const glen = new Uint8Array(4);
  new DataView(glen.buffer).setUint32(0, meta.reduce((a, p) => a + p.length, 0), true);
  const dataset = [
    uidEl(0x0008, 0x0016, "1.2.840.10008.5.1.4.1.1.7"),
    uidEl(0x0008, 0x0018, `2.25.${Math.floor(Math.random() * 1e12)}`),
    cs(0x0008, 0x0060, "OT"),
    uidEl(0x0020, 0x000d, "2.25.777"),
    uidEl(0x0020, 0x000e, "2.25.888"),
    us(0x0020, 0x0011, 1),
    us(0x0020, 0x0013, 1),
    us(0x0028, 0x0002, 1),
    cs(0x0028, 0x0004, o.photo),
    us(0x0028, 0x0010, o.rows),
    us(0x0028, 0x0011, o.cols),
    us(0x0028, 0x0100, 8),
    us(0x0028, 0x0101, 8),
    us(0x0028, 0x0103, 0),
    ...(o.extra ?? []),
    el(0x7fe0, 0x0010, "OB", pad(o.pixels, 0)),
  ];
  return concatAll([new Uint8Array(128), enc.encode("DICM"), el(0x0002, 0x0000, "UL", glen), ...meta, ...dataset]);
}

async function importOne(name: string, bytes: Uint8Array): Promise<SeriesData | null> {
  const file = new File([bytes as BlobPart], name, { type: "application/dicom" });
  const series = await loadMedicalFiles([file]);
  return series[0] ?? null;
}

const rgba = (s: SeriesData | null, frame = 0) => s?.rgbaSlices?.[frame] ?? new Uint32Array(0);
const pxA = (u: number) => u >>> 24;
const pxRGB = (u: number) => [u & 0xff, (u >>> 8) & 0xff, (u >>> 16) & 0xff];

function workerRgba(bytes: Uint8Array, p: ColorFrameParams): Uint32Array | null {
  const msgs: { id: number; rgba?: ArrayBuffer; rejected?: boolean }[] = [];
  const ctx = { self: { postMessage: (m: unknown) => msgs.push(m as never) }, Math, DataView, Uint8Array, Uint16Array, Uint32Array, Float32Array };
  vm.createContext(ctx);
  vm.runInContext(COLOR_WORKER_SOURCE, ctx);
  const fn = (ctx.self as unknown as { onmessage: (e: { data: unknown }) => void }).onmessage;
  fn({ data: { id: 1, bytes, offset: 0, params: p } });
  return msgs[0]?.rgba ? new Uint32Array(msgs[0].rgba) : null;
}

/** 8-bit LUT değerleri OW içinde alt bayta yazılır (çift bayt hizalama kuralı). */
const lutBytes = (vals: number[]) => {
  const b = new Uint8Array(vals.length * 2);
  vals.forEach((v, i) => { b[i * 2] = v & 0xff; b[i * 2 + 1] = (v >> 8) & 0xff; });
  return b;
};
const descriptors = (n: number, first: number, bits: number) =>
  [0x1101, 0x1102, 0x1103].map((tag) =>
    el(0x0028, tag, "US", new Uint8Array([n & 0xff, n >> 8, first & 0xff, first >> 8, bits & 0xff, bits >> 8])));

async function main() {
  // ── 1. Düz alfa paleti: (0028,1104)+(0028,1204) opaklığı uygular ──
  const withAlpha = await importOne("pal-alpha.dcm", buildDicom({
    rows: 1, cols: 3, photo: "PALETTE COLOR",
    pixels: new Uint8Array([0, 1, 2]),
    extra: [
      ...descriptors(3, 0, 8),
      el(0x0028, 0x1104, "US", new Uint8Array([3, 0, 0, 0, 8, 0])),
      el(0x0028, 0x1201, "OW", lutBytes([255, 0, 0])),
      el(0x0028, 0x1202, "OW", lutBytes([0, 255, 0])),
      el(0x0028, 0x1203, "OW", lutBytes([0, 0, 255])),
      el(0x0028, 0x1204, "OW", lutBytes([0, 128, 255])),
    ],
  }));
  const ar = rgba(withAlpha);
  ok(!!withAlpha && pxA(ar[0] ?? 0) === 0 && pxA(ar[1] ?? 0) === 128 && pxA(ar[2] ?? 0) === 255,
    "düz alfa LUT: opaklık 0/128/255 uygulanır");
  ok(!!withAlpha && pxRGB(ar[0] ?? 0)[0] === 255 && pxRGB(ar[1] ?? 0)[1] === 255, "renk kanalları alfa ile bozulmaz");
  ok(withAlpha?.paletteLut?.a?.length === 3 && withAlpha.paletteLut.a[1] === 128, "seri paletteLut.a alfa ızgarasını taşır");

  // ── 2. Alfa yoksa opak varsayımı: eski davranış kilidi ──
  const noAlpha = await importOne("pal-noalpha.dcm", buildDicom({
    rows: 1, cols: 2, photo: "PALETTE COLOR",
    pixels: new Uint8Array([0, 1]),
    extra: [
      ...descriptors(2, 0, 8),
      el(0x0028, 0x1201, "OW", lutBytes([9, 8])),
      el(0x0028, 0x1202, "OW", lutBytes([7, 6])),
      el(0x0028, 0x1203, "OW", lutBytes([5, 4])),
    ],
  }));
  ok(!!noAlpha && pxA(rgba(noAlpha)[0] ?? 0) === 255 && pxA(rgba(noAlpha)[1] ?? 0) === 255,
    "alfa LUT yokken opaklık 255 (geriye uyum)");
  ok(noAlpha?.paletteLut?.a === undefined, "alfa yoksa paletteLut.a tanımsız");

  // ── 3. Alfa firstMapped kayması: indeksi kendi ızgarasına kırpar ──
  const shifted = await importOne("pal-alpha-shift.dcm", buildDicom({
    rows: 1, cols: 4, photo: "PALETTE COLOR",
    pixels: new Uint8Array([0, 1, 2, 3]),
    extra: [
      ...descriptors(2, 1, 8),
      el(0x0028, 0x1104, "US", new Uint8Array([2, 0, 1, 0, 8, 0])),
      el(0x0028, 0x1201, "OW", lutBytes([10, 20])),
      el(0x0028, 0x1202, "OW", lutBytes([30, 40])),
      el(0x0028, 0x1203, "OW", lutBytes([50, 60])),
      el(0x0028, 0x1204, "OW", lutBytes([100, 200])),
    ],
  }));
  const sr = rgba(shifted);
  ok(!!shifted && pxA(sr[0] ?? 0) === 100 && pxA(sr[1] ?? 0) === 100 && pxA(sr[2] ?? 0) === 200 && pxA(sr[3] ?? 0) === 200,
    "alfa firstMapped=1: sınır indeksleri alfa uçlarına kırpılır");

  // ── 4. Segmentli alfa: (0028,1224) opcode akışı, 8-bit bayt değeri ──
  // Opcode 0 = kesikli (literal) segment. Akış (bayt birimleri):
  //   [0, 4, 10, 20, 30, 40] → opaklık [10, 20, 30, 40].
  // RGB 8-bit segmentli için opcode 0; akış (0028,1221..1223).
  // 8-bit segmentli akış bayt birimleriyle çözülür: [opcode=0, n, ...değerler].
  const byteStream = (vals: number[]) => new Uint8Array([0, vals.length, ...vals]);
  const segDescriptors = (n: number, first: number) =>
    [0x1101, 0x1102, 0x1103].map((tag) =>
      el(0x0028, tag, "US", new Uint8Array([n & 0xff, n >> 8, first & 0xff, first >> 8, 8, 0])));
  const seg = await importOne("pal-alpha-seg.dcm", buildDicom({
    rows: 1, cols: 4, photo: "PALETTE COLOR",
    pixels: new Uint8Array([0, 1, 2, 3]),
    extra: [
      ...segDescriptors(4, 0),
      el(0x0028, 0x1104, "US", new Uint8Array([4, 0, 0, 0, 8, 0])),
      el(0x0028, 0x1221, "OW", byteStream([255, 0, 0, 0])),
      el(0x0028, 0x1222, "OW", byteStream([0, 255, 0, 0])),
      el(0x0028, 0x1223, "OW", byteStream([0, 0, 255, 0])),
      el(0x0028, 0x1224, "OW", byteStream([10, 20, 30, 40])),
    ],
  }));
  const sgr = rgba(seg);
  ok(!!seg && seg.paletteLut?.segmented === true, "segmentli alfa: palet segmentli algılanır");
  ok(!!seg && pxA(sgr[0] ?? 0) === 10 && pxA(sgr[1] ?? 0) === 20 && pxA(sgr[2] ?? 0) === 30 && pxA(sgr[3] ?? 0) === 40,
    "segmentli alfa akışı opaklığa uygulanır");

  // ── 5. Worker ↔ eşzamanlı: alfa parametresi birebir ──
  const palParams: ColorFrameParams = {
    rows: 1, cols: 3, samples: 1, bitsAllocated: 8, bitsStored: 8, planar: false,
    photometric: "PALETTE COLOR", convertYbr: false, slope: 1, intercept: 0,
    palette: {
      numEntries: 3, firstMapped: 0, bits: 8,
      r: [255, 0, 0], g: [0, 255, 0], b: [0, 0, 255],
      a: [0, 128, 255],
    },
    pixelRep: 0,
  };
  const palBytes = new Uint8Array([0, 1, 2]);
  ok(colorWorkerEligible(palParams), "alfalı palet parametreleri worker'a uygun");
  const w = workerRgba(palBytes, palParams);
  ok(!!w && w[1] === decodeColorFrame(palBytes, 0, palParams)!.rgba[1] && (w[0] >>> 24) === 0,
    "worker: alfa akışı eşzamanlı çekirdekle birebir");

  // ── 6. ICC profili: başlık tanımlaması, imza ve kesik profil ──
  const iccBytes = (declared: number, sig: string, input: string, pcs: string, intent: number, total = 128) => {
    const b = new Uint8Array(total);
    const dv = new DataView(b.buffer);
    dv.setUint32(0, declared, false);
    const put = (off: number, s: string) => { for (let i = 0; i < 4; i++) b[off + i] = s.charCodeAt(i); };
    if (total >= 24) { put(16, input); put(20, pcs); }
    if (total >= 40) put(36, sig);
    if (total >= 68) dv.setUint32(64, intent, false);
    return b;
  };
  const withIcc = await importOne("pal-icc.dcm", buildDicom({
    rows: 1, cols: 1, photo: "PALETTE COLOR",
    pixels: new Uint8Array([0]),
    extra: [
      ...descriptors(1, 0, 8),
      el(0x0028, 0x1201, "OW", lutBytes([200])),
      el(0x0028, 0x1202, "OW", lutBytes([100])),
      el(0x0028, 0x1203, "OW", lutBytes([50])),
      el(0x0028, 0x2000, "OB", iccBytes(132, "acsp", "RGB ", "XYZ ", 1)),
    ],
  }));
  ok(!!withIcc && withIcc.icc?.signatureOk === true, "ICC imzası (acsp) doğrulanır");
  ok(withIcc?.icc?.declaredSize === 132 && withIcc.icc?.byteLength === 128, "ICC beyan boyutu ve gerçek bayt uzunluğu okunur");
  ok(withIcc?.icc?.inputSpace.trim() === "RGB" && withIcc.icc?.pcs.trim() === "XYZ" && withIcc.icc?.intent === 1,
    "ICC girdi uzayı / PCS / amaç okunur");

  const badIcc = await importOne("pal-icc-bad.dcm", buildDicom({
    rows: 1, cols: 1, photo: "PALETTE COLOR",
    pixels: new Uint8Array([0]),
    extra: [
      ...descriptors(1, 0, 8),
      el(0x0028, 0x1201, "OW", lutBytes([200])),
      el(0x0028, 0x1202, "OW", lutBytes([100])),
      el(0x0028, 0x1203, "OW", lutBytes([50])),
      el(0x0028, 0x2000, "OB", iccBytes(128, "xxxx", "RGB ", "Lab ", 0)),
    ],
  }));
  ok(!!badIcc && badIcc.icc?.signatureOk === false, "geçersiz ICC imzası açıkça işaretlenir");

  const shortIcc = await importOne("pal-icc-short.dcm", buildDicom({
    rows: 1, cols: 1, photo: "PALETTE COLOR",
    pixels: new Uint8Array([0]),
    extra: [
      ...descriptors(1, 0, 8),
      el(0x0028, 0x1201, "OW", lutBytes([200])),
      el(0x0028, 0x1202, "OW", lutBytes([100])),
      el(0x0028, 0x1203, "OW", lutBytes([50])),
      el(0x0028, 0x2000, "OB", iccBytes(40, "acsp", "RGB ", "XYZ ", 1, 40)),
    ],
  }));
  ok(!!shortIcc && shortIcc.icc === undefined, "128 bayttan kısa profil yok sayılır (başlık okunamaz)");

  if (failed) { console.error(`${failed} alfa/ICC testi başarısız`); process.exit(1); }
  console.log("Tüm f-pixel alfa/ICC testleri geçti.");
}

void main();
