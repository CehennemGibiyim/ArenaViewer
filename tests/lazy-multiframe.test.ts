/**
 * Çok kareli (multi-frame) PACS örnekleri için lazy iskelet — `e-wado-frame`.
 *
 * Eskiden çok kareli örnek iskelete **sığmıyordu** (tek örnek = tek kesit
 * varsayımı) ve kareleri siyah kalıyordu. Bu sürümde örnek NumberOfFrames
 * (0028,0008) kadar kesit kaplar; tek WADO indirmesiyle kendi aralığını doldurur.
 * Saf birim testleri (ağ yok): QIDO ayrıştırma, kare aralıkları, iskelet,
 * bellek tavanı ve `fillSkeletonFrames` davranışı.
 */
import { parseQidoInstances } from "../src/lib/server/pacs";
import {
  buildSeriesSkeleton, frameCountOf, frameRanges, planLazySkeletons, skeletonToSeriesData,
  totalFrameCount,
} from "../src/lib/lazySeries";
import { fillSkeletonFrames } from "../src/lib/lazyFill";
import { minimalDicom } from "./dicomFactory";
import { loadMedicalFiles } from "../src/lib/dicom";

let failed = 0;
const ok = (cond: boolean, msg: string) => {
  if (cond) console.log(`PASS ${msg}`);
  else { failed++; console.error(`FAIL ${msg}`); }
};

// ── 1. QIDO: NumberOfFrames ayrıştırma ──────────────────────────────────────
{
  const arr = [
    { "0020000E": { Value: ["1.2.S"] }, "00080018": { Value: ["1.2.S.1"] }, "00200013": { Value: ["1"] }, "00280008": { Value: ["24"] }, "00280010": { Value: [256] }, "00280011": { Value: [256] } },
    { "0020000E": { Value: ["1.2.S"] }, "00080018": { Value: ["1.2.S.2"] }, "00200013": { Value: ["2"] }, "00280008": { Value: [12] } },
    { "0020000E": { Value: ["1.2.S"] }, "00080018": { Value: ["1.2.S.3"] }, "00200013": { Value: ["3"] }, "00280008": { Value: ["abc"] } },
    { "0020000E": { Value: ["1.2.S"] }, "00080018": { Value: ["1.2.S.4"] }, "00200013": { Value: ["4"] } },
  ];
  const p = parseQidoInstances(arr as never);
  ok(p[0].numberOfFrames === 24, "IS metni (\"24\") sayıya çevrilir");
  ok(p[1].numberOfFrames === 12, "sayısal JSON değeri (12) okunur");
  ok(p[2].numberOfFrames === undefined && p[3].numberOfFrames === undefined, "bozuk/eksik NumberOfFrames undefined (sessiz 1 değil)");
}

// ── 2. frameCountOf: güvenli kare sayısı ────────────────────────────────────
ok(frameCountOf({ numberOfFrames: 8 }) === 8, "geçerli kare sayısı");
ok(frameCountOf({}) === 1, "alan yoksa 1 (tek kare)");
ok(frameCountOf({ numberOfFrames: 0 }) === 1 && frameCountOf({ numberOfFrames: -5 }) === 1, "0/negatif → 1 (örnek kaybolmaz)");
ok(frameCountOf({ numberOfFrames: 3.7 }) === 3, "kesirli değer kırpılır");
ok(frameCountOf({ numberOfFrames: 999999 }) === 10000, "bozuk dev değer 10000 ile sınırlanır (bellek koruması)");
ok(frameCountOf({ numberOfFrames: Number.NaN }) === 1, "NaN → 1");

// ── 3. Kare aralıkları ve toplam ────────────────────────────────────────────
{
  const inst = [
    { sopUid: "A", numberOfFrames: 3 },
    { sopUid: "B" },
    { sopUid: "C", numberOfFrames: 2 },
  ];
  const r = frameRanges(inst);
  ok(r.map((x) => `${x.sopUid}:${x.start}+${x.count}`).join() === "A:0+3,B:3+1,C:4+2", "kare aralıkları ardışık ve doğru");
  ok(r.filter((x) => x.multiFrame).length === 2, "çok kareli örnekler işaretlenir");
  ok(totalFrameCount(inst) === 6, "toplam kare sayısı");

  const sk = buildSeriesSkeleton({
    instances: [
      { seriesUid: "S", sopUid: "A", instanceNumber: 1, sliceLocation: 0, rows: 2, cols: 2, numberOfFrames: 3 },
      { seriesUid: "S", sopUid: "B", instanceNumber: 2, sliceLocation: 5, rows: 2, cols: 2 },
    ],
    studyUid: "ST",
  });
  ok(sk.slices.length === 4, "iskelet kesit sayısı = kare toplamı (çok kare değil örnek değil)");
  ok(sk.sopUids.join() === "A,A,A,B", "sopUids her kare için tekrarlanır (kesit → örnek eşlemesi)");
  ok(sk.instanceCount === 2 && sk.multiFrameInstances === 1, "örnek sayısı ve çok kareli sayısı ayrı raporlanır");
  ok(sk.frameRanges.map((x) => x.start).join() === "0,3", "iskelet kare aralıklarını taşır");
  ok(sk.allocatedBytes === 4 * 2 && sk.potentialBytes === 4 * 4 * 2, "bellek kare üzerinden hesaplanır (seyrek: önden tek dizi, potansiyel kare toplamı)");
  ok(sk.slicePositions.join() === "0,0,0,5", "kareler örneğin z'sini paylaşır");
  ok(buildSeriesSkeleton({
    instances: [{ seriesUid: "S", sopUid: "A", rows: 2, cols: 2, numberOfFrames: 2 }], studyUid: "ST",
  }).slicePositions.length === 0, "z yoksa konum dizisi boş kalır");

  const sd = skeletonToSeriesData(sk, {});
  ok(sd.lazyPending === 4, "lazyPending kare sayısını izler");
  ok(sd.sopUids?.join() === "A,A,A,B", "SeriesData sopUids kare sırasıyla hizalı");
}

// ── 4. Bellek tavanı kare üzerinden uygulanır ───────────────────────────────
{
  // 4×4 = 32 bayt/kesit; 10 kare = 320 bayt
  try {
    buildSeriesSkeleton({
      instances: [{ seriesUid: "S", sopUid: "A", rows: 4, cols: 4, numberOfFrames: 10 }],
      studyUid: "ST", maxBytes: 200,
    });
    ok(false, "kare sayısı tavana takılmalı");
  } catch (e) {
    ok(/çok büyük/.test(String((e as Error).message)), "çok kareli seri bellek tavanında açık hata verir");
  }

  // Plan: 1 örnek × 40 kare — örnek sayısı tavanı aldatmasın
  const plan = planLazySkeletons({
    instances: [
      { seriesUid: "US", sopUid: "us1", rows: 4, cols: 4, numberOfFrames: 40 },
      { seriesUid: "CT", sopUid: "ct1", rows: 4, cols: 4 },
    ],
    studyUid: "ST", maxBytes: 800,
  });
  ok(plan.entries.length === 1 && plan.entries[0].skeleton.seriesUid === "CT", "önbellek tavanı kare hesabıyla uygulanır (CT kaldı)");
  ok(plan.skipped.length === 1 && /kare/.test(plan.skipped[0].reason), "atlanan serinin gerekçesi kare bilgisini taşır");
  ok(plan.skipped[0].instanceCount === 1, "gerekçede örnek sayısı ayrı kalır");
}

// ── 5. fillSkeletonFrames: N kare → N kesit ────────────────────────────────
{
  const dst = Array.from({ length: 5 }, () => new Int16Array(4));
  const frames = [new Int16Array([1, 1, 1, 1]), new Int16Array([2, 2, 2, 2]), new Int16Array([3, 3, 3, 3])];
  const r = fillSkeletonFrames(dst as never, 1, frames);
  ok(r.filled === 3 && r.incompatible === 0 && r.complete, "3 kare 1..3 aralığına yazılır");
  ok(dst[0][0] === 0 && dst[1][0] === 1 && dst[3][0] === 3 && dst[4][0] === 0, "yalnız hedef aralık dolar");
  ok(dst[1] instanceof Int16Array && dst[1] !== frames[0], "Int16 kare slot değiştirerek yazılır (kopya; kaynak kimliği korunmaz)");

  // Aralık taşarsa yalnız sığan kısım yazılır
  const dst2 = Array.from({ length: 2 }, () => new Int16Array(4));
  const r2 = fillSkeletonFrames(dst2 as never, 1, [new Int16Array([7, 7, 7, 7]), new Int16Array([8, 8, 8, 8])]);
  ok(r2.filled === 1 && r2.incompatible === 1 && !r2.complete, "aralık dışına taşan kare yazılmaz ve raporlanır");
  ok(dst2[1][0] === 7 && dst2[0][0] === 0, "taşma diğer kesitleri bozmaz");

  // Boyut uyuşmazlığı
  const dst3 = [new Int16Array(4), new Int16Array(4)];
  const r3 = fillSkeletonFrames(dst3 as never, 0, [new Int16Array(8), new Int16Array([5, 5, 5, 5])]);
  ok(r3.filled === 1 && r3.incompatible === 1, "boyut uyuşmayan kare atlanır, diğeri yazılır");
  ok(dst3[0].length === 4 && dst3[1][0] === 5, "uyuşmayan kare diziyi değiştirmez");

  // Uint16/Float32 kare: slot değişir
  const dst4 = [new Int16Array(4)];
  fillSkeletonFrames(dst4 as never, 0, [new Uint16Array([9, 9, 9, 9])]);
  ok(dst4[0] instanceof Uint16Array && dst4[0][0] === 9, "Uint16 kare slotu değiştirilir");

  ok(fillSkeletonFrames(dst as never, 0, []).filled === 0, "boş kare listesi güvenli");
  ok(fillSkeletonFrames(dst as never, -1, frames).filled === 0, "negatif başlangıç güvenli");
  ok(fillSkeletonFrames(dst as never, 99, frames).incompatible === 3, "aralık dışı başlangıç uyumsuz sayılır");
}

// ── 6. Karışık seri: tek kareli + çok kareli aynı iskelette ────────────────
{
  const plan = planLazySkeletons({
    instances: [
      { seriesUid: "US", sopUid: "us1", instanceNumber: 1, rows: 8, cols: 8, numberOfFrames: 6 },
      { seriesUid: "US", sopUid: "us2", instanceNumber: 2, rows: 8, cols: 8, numberOfFrames: 4 },
    ],
    studyUid: "ST",
  });
  const sk = plan.entries[0].skeleton;
  ok(sk.slices.length === 10 && sk.instanceCount === 2, "iki çok kareli örnek 10 kesit kaplar");
  ok(sk.frameRanges.map((r) => `${r.start}+${r.count}`).join() === "0+6,6+4", "ikinci örnek 6. kesitten başlar");

  const framesA = Array.from({ length: 6 }, (_, k) => new Int16Array(64).fill(k + 1));
  const framesB = Array.from({ length: 4 }, (_, k) => new Int16Array(64).fill(100 + k));
  const rA = fillSkeletonFrames(sk.slices, sk.frameRanges[0].start, framesA);
  const rB = fillSkeletonFrames(sk.slices, sk.frameRanges[1].start, framesB);
  ok(rA.filled === 6 && rB.filled === 4, "her örnek kendi aralığını doldurur");
  ok(sk.slices.map((s) => s[0]).join() === "1,2,3,4,5,6,100,101,102,103", "kesit sırası örnek+kare sırasıyla doğru");
  ok(sk.slices.every((s) => s.every((v) => v !== 0)), "hiçbir kesit siyah kalmaz");
}

// ── 7. Gerçek dosya: çok kareli DICOM → decode → iskelet aralığı ────────────
async function multiFrameRoundTrip() {
  const bytes = minimalDicom(
    { patientId: "LAZY-MF", patientName: "Lazy^Multi", studyUid: "1.2.3.9", seriesUid: "1.2.3.9.1", sopUid: "1.2.3.9.1.1" },
    { frames: 3, pixelSeed: 500, instanceNumber: 1, sliceLocation: 0 },
  );
  const file = new File([bytes as BlobPart], "mf.dcm", { type: "application/dicom" });
  const parsed = (await loadMedicalFiles([file]))[0];
  ok(!!parsed && parsed.slices.length === 3, "çok kareli dosya 3 kesit olarak açılır");
  ok(parsed?.slices[0][0] === 500 && parsed?.slices[0][15] === 515, "1. kare örnekleri 500..515");
  ok(parsed?.slices[2][0] === 532 && parsed?.slices[2][15] === 547, "3. kare örnekleri 532..547 (kare sırası korunur)");

  const sk = buildSeriesSkeleton({
    instances: [
      { seriesUid: "1.2.3.9.1", sopUid: "1.2.3.9.1.1", rows: 4, cols: 4, numberOfFrames: 3, sliceLocation: 0 },
      { seriesUid: "1.2.3.9.1", sopUid: "1.2.3.9.1.2", rows: 4, cols: 4, sliceLocation: 6 },
    ],
    studyUid: "1.2.3.9",
  });
  ok(sk.slices.length === 4 && sk.frameRanges[0].count === 3, "QIDO kare sayısı iskelete yansır (3+1 kesit)");
  const r = fillSkeletonFrames(sk.slices, sk.frameRanges[0].start, parsed!.slices);
  ok(r.filled === 3 && r.complete, "tek indirme 3 kesiti doldurur");
  ok(sk.slices.map((s) => s[0]).join() === "500,516,532,0", "kare verisi doğru kesitlere oturur; indirilmemiş kesit siyah kalır");
}

multiFrameRoundTrip()
  .then(() => {
    if (failed) { console.error(`${failed} çok kareli lazy testi başarısız`); process.exit(1); }
    console.log("Tüm çok kareli lazy (e-wado-frame) testleri geçti.");
  })
  .catch((e) => { console.error("çok kareli lazy testi çöktü:", e); process.exit(1); });
