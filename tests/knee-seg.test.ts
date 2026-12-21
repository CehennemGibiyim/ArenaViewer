/**
 * a-knee: diz MR segmentasyonu istemci mantığı — birim testler.
 *
 * Model dosyasını veya worker'ı gerektirmez; uygunluk, paketleme, etiket
 * bölme ve hacim ölçümü yolunu doğrular (model çıkarımı kullanıcının
 * makinesinde nnunetv2 ile koşar).
 */
import {
  KNEE_STRUCTURES,
  kneeSegEligible,
  kneeScan,
  kneeSegSummaryText,
  kneeVolumeStats,
  packMrVolume,
  splitKneeLabels,
} from "../src/lib/kneeSeg";
import { gzipSync, gunzipSync } from "fflate";
import type { SeriesData } from "../src/lib/types";
import { DEEP_KNEE_MODEL_CARD } from "../src/lib/modelCards";

let failed = 0;
const ok = (cond: boolean, msg: string) => {
  if (cond) console.log(`PASS ${msg}`);
  else { failed++; console.error(`FAIL ${msg}`); }
};

ok(DEEP_KNEE_MODEL_CARD.version.includes("makale–checkpoint eşleşmesi doğrulanmadı"), "model kartı makale ile checkpoint eşleşmesini doğrulanmış göstermez");
ok(DEEP_KNEE_MODEL_CARD.method.includes("önceki aşamayı sağlamaz") && DEEP_KNEE_MODEL_CARD.method.includes("dağıtım ayarlarına bağlıdır"), "model kartı cascade ve veri konumu sınırlarını belirtir");

function kneeSeries(over: Partial<SeriesData> = {}): SeriesData {
  const w = 6, h = 5, Z = 14;
  const slices: Float32Array[] = [];
  for (let z = 0; z < Z; z++) {
    const a = new Float32Array(w * h);
    for (let i = 0; i < a.length; i++) a[i] = 100 + ((i * 7 + z * 13) % 3000);
    slices.push(a);
  }
  return {
    id: "mr-knee",
    modality: "MR",
    description: "Diz Sag T2 FS",
    bodyPart: "DİZ",
    patientName: "TEST HASTA",
    patientId: "T1",
    patientAge: "45",
    patientSex: "M",
    studyDate: "20261120",
    institution: "TEST",
    studyUid: "1.2.3.4.5",
    width: w,
    height: h,
    pixelSpacing: 0.4,
    pixelSpacingX: 0.4,
    sliceThickness: 3,
    sliceSpacing: 3,
    defaultWL: 400,
    defaultWW: 800,
    unit: "SI",
    slices,
    lesions: [],
    tags: [],
    isSample: true,
    ...over,
  };
}

// ── etiket bölme yardımcıları (await'siz) ──
const splitFixture = () => {
  const Z = 3, Y = 4, X = 3;
  const labels = new Uint8Array(Z * Y * X);
  labels[0] = 5;              // z=0, y=0, x=0 → medial menisküs
  labels[1 * Y * X + 2] = 5;  // z=1 → medial menisküs
  labels[1 * Y * X + 7] = 9;  // z=1 → patella kemiği
  labels[2 * Y * X + 5] = 255; // geçersiz etiket atlanmalı
  return splitKneeLabels(labels, [Z, Y, X]);
};

const volumeStatsFixture = () => {
  const Z = 2, Y = 10, X = 10;
  const l = new Uint8Array(Z * Y * X);
  l.fill(5, 0, 100);            // z=0'da 100 voksel medial menisküs
  l.fill(7, Y * X, Y * X + 40); // z=1'de 40 voksel femur kemiği
  return kneeVolumeStats(splitKneeLabels(l, [Z, Y, X]), [3, 0.4, 0.4]);
};

async function main(): Promise<void> {
  // ── uygunluk ──
  ok(kneeSegEligible(kneeSeries()) === null, "geçerli diz MR serisi uygun");
  ok(kneeSegEligible(kneeSeries({ modality: "CT" })) !== null, "BT reddedilir");
  ok(kneeSegEligible(kneeSeries({ slices: kneeSeries().slices.slice(0, 8) })) !== null, "12'den kısa seri reddedilir");
  ok(kneeSegEligible(kneeSeries({ isColor: true })) !== null, "renkli seri reddedilir");
  ok(kneeSegEligible(kneeSeries({ specialType: "pdf" })) !== null, "görüntü dışı seri reddedilir");
  {
    const badLen = kneeSeries();
    badLen.slices = [badLen.slices[0], new Float32Array(10), ...badLen.slices.slice(2)];
    ok(kneeSegEligible(badLen) !== null, "kesit boyutu tutarsız seri reddedilir");
  }
  ok(KNEE_STRUCTURES.length === 9 && KNEE_STRUCTURES[4].id === 5 && KNEE_STRUCTURES[5].id === 6, "9 yapı, menisküsler 5/6");
  ok(KNEE_STRUCTURES.map((s) => s.id).join() === "1,2,3,4,5,6,7,8,9", "etiket id'leri 1..9 sıralı");

  // ── paketleme ──
  const packed = await packMrVolume(kneeSeries());
  if (!packed) {
    failed++;
    console.error("FAIL paketleme döndü: null");
  } else {
    ok(packed.dims[0] === 14 && packed.dims[1] === 5 && packed.dims[2] === 6, "dims Z,Y,X doğru");
    ok(Math.abs(packed.spacing[0] - 3) < 1e-6 && Math.abs(packed.spacing[1] - 0.4) < 1e-6, "spacing dz,dy doğru");
    const raw = gunzipSync(packed.bytes);
    ok(raw.length === 14 * 5 * 6 * 2, "gzip açılınca int16 bayt sayısı doğru");
    // ilk piksel: değer kaba yuvarlanmış int16 LE
    const first = raw[0] | (raw[1] << 8);
    const origFirst = Math.round(kneeSeries().slices[0][0]);
    ok(first === origFirst, "piksel değerleri int16 olarak serileştirilir");
  }
  ok((await packMrVolume(kneeSeries({ modality: "CT" }))) !== null, "paketleyici modalite denetlemez (uygunluk çağıranın işi); CT hacmi de paketlenir");
  for (const v of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, 32768, -32769]) {
    const invalid = kneeSeries(); invalid.slices[3][4] = v;
    ok((await packMrVolume(invalid)) === null, `geçersiz/int16 dışı piksel reddedilir: ${v}`);
  }
  const edge = kneeSeries(); edge.slices[0][0] = -32768; edge.slices[0][1] = 32767; edge.slices[0][2] = 12.4;
  const edgePacked = await packMrVolume(edge);
  if (!edgePacked) { failed++; console.error("FAIL int16 sınır değerleri paketlenmeli"); }
  else {
    const raw = gunzipSync(edgePacked.bytes);
    const pixels = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
    ok(pixels.getInt16(0, true) === -32768 && pixels.getInt16(2, true) === 32767 && pixels.getInt16(4, true) === 12, "sınır değerleri ve mevcut kesir yuvarlaması korunur");
  }
  for (const width of [-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
    ok((await packMrVolume(kneeSeries({ width }))) === null, `geçersiz hacim boyutu reddedilir: ${width}`);
    ok(kneeSegEligible(kneeSeries({ width })) !== null, `uygunluk geçersiz boyutu reddeder: ${width}`);
  }


  // ── işçi yanıtı sözleşmesi (sahte ağ ve sentetik maske) ──
  const oldFetch = globalThis.fetch;
  try {
    const bytes = new Uint8Array(14 * 5 * 6); bytes[4] = 5;
    let abortFetches = 0;
    globalThis.fetch = async () => { abortFetches++; throw new Error("iptalden sonra fetch"); };
    const alreadyAborted = new AbortController(); alreadyAborted.abort();
    let preAbort = false;
    try { await kneeScan(kneeSeries(), alreadyAborted.signal); } catch (e) { preAbort = e instanceof Error && e.name === "AbortError"; }
    ok(preAbort && abortFetches === 0, "önceden iptal paketleme ve isteği başlatmaz");
    const packingAbort = new AbortController();
    const packingTask = kneeScan(kneeSeries(), packingAbort.signal); packingAbort.abort();
    let packingRejected = false;
    try { await packingTask; } catch (e) { packingRejected = e instanceof Error && e.name === "AbortError"; }
    ok(packingRejected && abortFetches === 0, "paketleme sırasında iptal ağ isteğini önler");
    let started!: () => void;
    const requestStarted = new Promise<void>((resolve) => { started = resolve; });
    globalThis.fetch = async (_url, init) => {
      started();
      const requestSignal = init?.signal;
      if (!requestSignal) throw new Error("istek sinyali eksik");
      return await new Promise<Response>((_resolve, reject) => {
        if (requestSignal.aborted) reject(requestSignal.reason);
        else requestSignal.addEventListener("abort", () => reject(requestSignal.reason), { once: true });
      });
    };
    const pendingAbort = new AbortController();
    const pendingTask = kneeScan(kneeSeries(), pendingAbort.signal);
    await requestStarted;
    pendingAbort.abort();
    let pendingRejected = false;
    try { await pendingTask; } catch (e) { pendingRejected = e instanceof Error && e.name === "AbortError"; }
    ok(pendingRejected, "ağ isteğine iptal sinyali iletilir");
    const realTimeout = globalThis.setTimeout;
    try {
      globalThis.setTimeout = new Proxy(realTimeout, { apply(target, thisArg, args) {
        return Reflect.apply(target, thisArg, args[1] === 1_500_000 ? [args[0], 0, ...args.slice(2)] : args);
      } });
      let timeoutRejected = false;
      try { await kneeScan(kneeSeries(), new AbortController().signal); } catch (e) { timeoutRejected = e instanceof Error && e.name === "TimeoutError"; }
      ok(timeoutRejected, "harici iptal sinyali varsa ağ zaman aşımı da etkindir");
    } finally { globalThis.setTimeout = realTimeout; }
    const respond = (dims: string | null, labels: Uint8Array) => {
      globalThis.fetch = async () => new Response(gzipSync(labels) as Uint8Array<ArrayBuffer>, {
        status: 200, headers: dims === null ? {} : { "x-dims": dims },
      });
    };
    respond("14,5,6", bytes);
    const invalid = kneeSeries(); invalid.slices[0][0] = Number.NaN;
    let fetchInvoked = false;
    globalThis.fetch = async () => { fetchInvoked = true; throw new Error("beklenmeyen worker isteği"); };
    let inputRejected = false;
    try { await kneeScan(invalid); } catch { inputRejected = true; }
    ok(inputRejected && !fetchInvoked, "geçersiz piksel worker'a gönderilmez");
    respond("14,5,6", bytes);
    const result = await kneeScan(kneeSeries());
    ok(result.dims.join(",") === "14,5,6" && result.labels[4] === 5, "uyumlu worker yanıtı kabul edilir");
    ok(result.model.includes("kimliği doğrulanmadı") && !result.model.includes("MIT") && !result.model.includes("aagatti"), "sentetik yanıta doğrulanmamış ağırlık veya lisans atfedilmez");
    let sentSpacing = "";
    globalThis.fetch = async (_url, init) => {
      sentSpacing = new Headers(init?.headers).get("x-spacing") ?? "";
      return new Response(gzipSync(bytes), { headers: { "x-dims": "14,5,6" } });
    };
    const different = kneeSeries({ slicePositions: [10, 12.123456], sliceSpacing: 8, pixelSpacing: 0.456789, pixelSpacingX: 0.789123 });
    const matched = await kneeScan(different);
    ok(sentSpacing === "2.1235,0.4568,0.7891" && matched.spacing.join(",") === sentSpacing.split(",").map(Number).join(","), "çıktı, kesit konumundan türetilip işçiye yuvarlanarak gönderilen aralığı taşır");
    const m = splitKneeLabels(matched.labels, matched.dims);
    ok(Math.abs(kneeVolumeStats(m, matched.spacing)[4].ml - 2.1235 * 0.4568 * 0.7891 / 1000) < 1e-12, "hacim işçiye gönderilen aralıkla hesaplanır");
    let invalidSpacingSent = false;
    globalThis.fetch = async () => { invalidSpacingSent = true; throw new Error("beklenmeyen worker isteği"); };
    let invalidSpacingRejected = false;
    try { await kneeScan(kneeSeries({ pixelSpacing: 0.00001 })); } catch { invalidSpacingRejected = true; }
    ok(invalidSpacingRejected && !invalidSpacingSent, "başlıkta sıfıra yuvarlanan aralık gönderilmez");
    for (const dims of [null, "", "14x,5,6", "6,5,14", "14,5,7", "0,5,6"]) {
      respond(dims, bytes);
      let rejected = false;
      try { await kneeScan(kneeSeries()); } catch { rejected = true; }
      ok(rejected, `worker boyutları reddedilir: ${String(dims)}`);
    }
    const badLabels = bytes.slice(); badLabels[5] = 10;
    respond("14,5,6", badLabels);
    let badRejected = false;
    try { await kneeScan(kneeSeries()); } catch { badRejected = true; }
    ok(badRejected, "geçersiz worker maske etiketi reddedilir");
    respond("14,5,6", bytes.slice(1));
    let sizeRejected = false;
    try { await kneeScan(kneeSeries()); } catch { sizeRejected = true; }
    ok(sizeRejected, "eksik worker maske baytı reddedilir");
  } finally {
    globalThis.fetch = oldFetch;
  }

  // ── etiket bölme ──
  const masks = splitFixture();
  ok(masks.get(5)!.slices.get(0)![0] === 1 && masks.get(5)!.slices.get(1)![2] === 1, "menisküs vokselleri doğru kesit/pikselde");
  ok(masks.get(5)!.slices.get(2) === undefined, "voksel olmayan kesit maskede yok");
  ok(masks.get(9)!.slices.get(1)![7] === 1, "patella kemiği doğru konumda");
  ok((masks.get(1)?.slices.size ?? 0) === 0, "boş yapı boş kalır");
  ok([...masks.values()].every((m) => [...m.slices.values()].every((s) => s.every((px) => px === 0 || px === 1))), "maskeler binary");

  // ── hacim ölçümü ──
  const stats = volumeStatsFixture();
  const mm3 = 3 * 0.4 * 0.4;
  const mm = (n: number) => (n * mm3) / 1000;
  const med = stats.find((s) => s.id === 5)!;
  const fem = stats.find((s) => s.id === 7)!;
  ok(med.voxels === 100 && Math.abs(med.ml - mm(100)) < 1e-9, `menisküs 100 voksel → ${mm(100).toFixed(3)} mL`);
  ok(fem.voxels === 40 && fem.slices === 1, "femur 40 voksel / 1 kesit");
  ok(med.slices === 1 && stats.find((s) => s.id === 1)!.voxels === 0, "kıkırdağın hiç vokseli yok → 0");
  ok(stats.length === 9, "istatistik 9 yapı döner");

  for (const spacing of [[0, 1, 1], [-1, 1, 1], [NaN, 1, 1], [Infinity, 1, 1], [1e-300, 1e-300, 1], [Number.MIN_VALUE, 1, 1], [1e300, 1e300, 1]] as [number, number, number][]) {
    let rejected = false;
    try { kneeVolumeStats(masks, spacing); } catch { rejected = true; }
    ok(rejected, `geçersiz/hesaplanamayan hacim aralığı reddedilir: ${spacing}`);
  }
  let overflowRejected = false;
  try { kneeVolumeStats(masks, [1e308, 1, 1]); } catch { overflowRejected = true; }
  ok(overflowRejected, "voksel sayısı ile çarpım taşması reddedilir");

  // ── rapor satırı ──
  const reportStats = kneeVolumeStats(new Map(), [1, 1, 1]);
  let unroundedReportRejected = false;
  try { kneeSegSummaryText(reportStats, { elapsedMs: 0, model: "test", spacing: [1.23456, 1, 1] }); } catch { unroundedReportRejected = true; }
  ok(unroundedReportRejected, "gönderilmiş başlık hassasiyetinde olmayan rapor aralığı reddedilir");
  const text = kneeSegSummaryText(reportStats, { elapsedMs: 61_200, model: "nnU-Net Knee MRI (test)", spacing: [3, 0.4, 0.8] });
  ok(text.includes("araştırma amaçlı"), "rapor satırı araştırma etiketini taşır");
  ok(text.includes("yırtık"), "yırtık tanısı konmadığı yazılı");
  ok(text.includes("Model bilgisi:") && text.includes("kimliği ve performansı doğrulanmadı"), "raporda model kimliği ve performans sınırı korunur");
  ok(!text.includes("0,84") && !text.includes("0,906"), "belirli performans değerleri çıktıya atfedilmez");
  ok(text.includes("Fiziksel geometri ve maske hizalaması doğrulanmadı"), "rapora taşınan özet geometri sınırını korur");
  ok(text.includes("Gönderilen aralık (z, y, x): 3.0000, 0.4000, 0.8000 mm") && text.includes("tahmini"), "rapor gönderilen aralığı ve tahmin niteliğini taşır");
  ok(text.split("\n").length === 13, "başlık + aralık + 9 yapı + geometri uyarısı + meta = 13 satır");
}

main().then(() => {
  if (failed) { console.error(`${failed} diz segmentasyonu testi başarısız`); process.exit(1); }
  console.log("Tüm diz segmentasyonu (istemci) testleri geçti.");
}).catch((e) => { console.error(e); process.exit(1); });
