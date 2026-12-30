/**
 * Seyrek lazy iskelet (v-perf devamı): dolmamış slotlar tek paylaşılan sıfır
 * Int16Array'i gösterir; önden tahsis kesit sayısından bağımsızdır, tavan
 * potansiyel boyuta uygulanır, dolum slot değiştirir (paylaşılan dizi asla
 * yazılmaz). Saf birim testleri.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildSeriesSkeleton, planLazySkeletons, skeletonToSeriesData } from "../src/lib/lazySeries";
import { fillSkeletonFrames, fillSkeletonSlice } from "../src/lib/lazyFill";
import { seriesSliceBytes } from "../src/lib/byteLru";

let failed = 0;
const ok = (cond: boolean, msg: string) => {
  if (cond) console.log(`PASS ${msg}`);
  else { failed++; console.error(`FAIL ${msg}`); }
};

// ── 1. Seyrek tahsis: kesit sayısından bağımsız tek dizi ──
const N = 300, W = 512, H = 512, PX = W * H;
const instances = Array.from({ length: N }, (_, i) => ({
  seriesUid: "S", sopUid: `S-${i}`, instanceNumber: i + 1, sliceLocation: i * 1.25, rows: H, cols: W,
}));
const sk = buildSeriesSkeleton({ instances, studyUid: "ST" });
ok(sk.slices.length === N, "iskelet kesit sayısı (300) korunur");
ok(sk.slices.every((s) => s === sk.slices[0]), "dolmamış slotların TAMAMI tek paylaşılan diziyi gösterir");
ok(sk.allocatedBytes === PX * 2, `önden tahsis tek dizi (${PX * 2} bayt; kesit sayısından bağımsız)`);
ok(sk.potentialBytes === N * PX * 2, "potansiyel tam dolum boyutu kare üzerinden hesaplanır");
ok(sk.slices[0] instanceof Int16Array && sk.slices[0].every((v) => v === 0), "paylaşılan dizi sıfır Int16Array");

// ── 2. Tavan potansiyel boyuta uygulanır ──
try {
  buildSeriesSkeleton({ instances, studyUid: "ST", maxBytes: PX * 10 }); // önden küçük, potansiyel büyük
  ok(false, "potansiyel tavanı aşan iskelet reddedilmeli");
} catch (e) {
  ok(String((e as Error).message).includes("çok büyük"), "tavan aşıldığında açık hata (yarıda bellek tükenmesi yok)");
}

// ── 3. Dolum slot değiştirir; paylaşılan dizi ve komşular bozulmaz ──
const shared = sk.slices[0];
const r = fillSkeletonSlice(sk.slices as never, 5, new Int16Array(PX).fill(7));
ok(r === "filled" && sk.slices[5][0] === 7 && sk.slices[5] !== shared, "kesit 5 doldurulur (kopya slotta)");
ok(sk.slices[4] === shared && sk.slices[6] === shared, "komşu slotlar hâlâ paylaşılan diziyi gösterir");
ok(shared.every((v) => v === 0), "paylaşılan boş dizi sıfır kalır (asla yazılmaz)");

// ── 4. Diğer tipler de slot değiştirir ──
ok(fillSkeletonSlice(sk.slices as never, 6, new Uint16Array(PX).fill(9)) === "filled" && sk.slices[6] instanceof Uint16Array, "Uint16 slotu değiştirir");
ok(fillSkeletonSlice(sk.slices as never, 7, new Float32Array(PX).fill(1.5)) === "filled" && sk.slices[7] instanceof Float32Array, "Float32 slotu değiştirir");

// ── 5. Boyut uyuşmazlığı slotu paylaşılan dizide bırakır ──
const before = sk.slices[8];
ok(fillSkeletonSlice(sk.slices as never, 8, new Int16Array(16)) === "incompatible" && sk.slices[8] === before && before === shared, "uyumsuz kare dokunmaz (slot paylaşılan dizide kalır)");

// ── 6. Çok kareli dolum seyrek iskelete ──
const out = fillSkeletonFrames(sk.slices as never, 10, [new Int16Array(PX).fill(3), new Int16Array(PX).fill(4)]);
ok(out.filled === 2 && out.complete && sk.slices[10][0] === 3 && sk.slices[11][0] === 4 && sk.slices[12] === shared, "çok kareli dolum aralığı doldurur, sonrası paylaşılan kalır");

// ── 7. skeletonToSeriesData sözleşmesi korunur ──
const sd = skeletonToSeriesData(sk, {});
ok(sd.lazyPending === N && sd.slices.length === N && sd.slices[9] === shared, "SeriesData: lazyPending ve paylaşılan slotlar taşınır");

// ── 8. Plan: tavan potansiyel toplamda, muhasebe ayrı ──
const mk = (seriesUid: string, n: number) => Array.from({ length: n }, (_, i) => ({
  seriesUid, sopUid: `${seriesUid}-${i}`, instanceNumber: i + 1, sliceLocation: i, rows: 4, cols: 4,
}));
const plan = planLazySkeletons({ instances: [...mk("A", 4), ...mk("B", 2)], studyUid: "ST" });
ok(plan.allocatedBytes === 2 * 16 * 2 && plan.potentialBytes === (4 + 2) * 16 * 2, "plan muhasebesi: önden iki paylaşılan dizi, potansiyel kare toplamı");
const planCap = planLazySkeletons({ instances: [...mk("A", 4), ...mk("B", 4)], studyUid: "ST", maxBytes: 200 });
ok(planCap.entries.length === 1 && planCap.skipped.length === 1 && planCap.potentialBytes === 4 * 16 * 2, "plan tavanı potansiyel üzerinden ikinci seriyi atlar");

// ── 9. seriesSliceBytes paylaşılan diziyi tek sayar ──
const sk2 = buildSeriesSkeleton({ instances: mk("C", 50).map((i) => ({ ...i, rows: 8, cols: 8 })), studyUid: "ST" });
ok(seriesSliceBytes(sk2.slices) === 64 * 2, "50 kesitlik seyrek iskelet tek dizi sayılır (64 px × 2)");
fillSkeletonSlice(sk2.slices as never, 0, new Int16Array(64).fill(1));
ok(seriesSliceBytes(sk2.slices) === 2 * 64 * 2, "bir dolum sonrası toplam iki dizi olur");

// ── 10. Kaynak sözleşmesi: dolum içerik yazmaz ──
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const fillSrc = readFileSync(path.join(root, "src/lib/lazyFill.ts"), "utf8");
ok(!/target\.set\(/.test(fillSrc) && !/dst\[index\]\.set\(/.test(fillSrc), "lazyFill slota içerik yazmaz (paylaşılan dizi güvende)");
const lazySrc = readFileSync(path.join(root, "src/lib/lazySeries.ts"), "utf8");
ok(/Array\.from\(\{ length: sliceCount \}, \(\) => emptySlice\)/.test(lazySrc), "iskelet slotları tek boş diziyi paylaşır");

if (failed) { console.error(`${failed} lazy-sparse testi başarısız`); process.exit(1); }
console.log("Tüm lazy-sparse (seyrek iskelet) testleri geçti.");
