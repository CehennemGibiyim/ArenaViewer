/**
 * c-seg-rtstruct — AI tohumlama (model tabanlı ön segmentasyon) çekirdeği.
 *
 * Neden gerekli: hekimin sıfırdan boyaması yerine modelin ürettiği maskeyi/kutuyu
 * tohum olarak almak zaman kazandırır; ama **sessiz** birleştirme klinik hataya
 * dönüşür. Bu test üç güvencenin gerçekten çalıştığını doğrular:
 *   1. boyut/RLE doğrulaması (yanlış boyutlu maske kırpılmaz, reddedilir),
 *   2. RLE kayıpsızlığı (paketle → aç → bayt bayt eşit),
 *   3. köken kaydı + **hekim onayı kapısı** (onaysız tohum dışa aktarılamaz).
 */
import assert from "node:assert/strict";
import { emptyMask, type SegMask } from "../src/lib/segmentation";
import {
  AI_SEED_FORMAT, aiSeedExportGate, aiSeedNote, confirmAiSeed, isAiSeedConfirmed,
  packRle, seedFromBox, seedFromModelMask, unpackRle,
} from "../src/lib/segAiSeed";

let pass = 0, fail = 0;
const ok = (c: boolean, m: string) => { if (c) { pass++; console.log(`PASS ${m}`); } else { fail++; console.log(`FAIL ${m}`); } };

const W = 16, H = 16;
const NOW = "2026-05-01T10:00:00.000Z";

function maskWith(fn: (x: number, y: number) => boolean): Uint8Array {
  const m = new Uint8Array(W * H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (fn(x, y)) m[y * W + x] = 1;
  return m;
}

// ── 1. RLE kayıpsızlığı ──
const block = maskWith((x, y) => x >= 4 && x < 12 && y >= 4 && y < 12);
const rle = packRle(block);
const back = unpackRle(rle, W * H);
ok(!!back && back.every((v, i) => v === block[i]), "RLE paketle/aç kayıpsız (64 piksel blok)");
ok(rle.startsWith("68,"), `RLE sıfır koşusuyla başlar: ilk 68 piksel boş (${rle.slice(0, 8)}…)`);
const runs = rle.split(",").length;
ok(runs % 2 === 1 && runs > 3, `koşular sıfırla başlar ve tek sayıda biter (${runs} koşu)`);
ok(packRle(new Uint8Array(W * H)) === String(W * H), "boş maske tek sıfır koşusu olarak yazılır");
ok(packRle(maskWith(() => true)) === `0,${W * H}`, "tam dolu maske 0,uzunluk olarak yazılır");
ok(unpackRle("1,2", 4) === null, "uzunluk tutmayan RLE reddedilir (kırpma yok)");
ok(unpackRle("abc", 4) === null, "sayı olmayan RLE reddedilir");
ok(unpackRle("", 4) === null, "boş RLE reddedilir");
ok(unpackRle("16", 16)?.every((v) => v === 0) === true, "tek sıfır koşusu boş maske çözer");

// ── 2. Model maskesi → tohum ──
const target: SegMask = emptyMask(W, H);
// Hekimin elle çizdiği piksel korunmalı.
const manual = new Uint8Array(W * H);
manual[2 * W + 2] = 1;
target.slices.set(0, manual.slice());

const seeded = seedFromModelMask(target, {
  width: W, height: H,
  slices: [{ slice: 0, rle: packRle(block) }],
  modelId: "seg-ct-liver", modelVersion: "1.4.0", confidence: 0.87,
}, { now: NOW });
ok(!seeded.error, `model maskesi kabul edildi (${seeded.error ?? "hata yok"})`);
ok(seeded.added === 64, `64 piksel eklendi (${seeded.added})`);
ok(target.slices.get(0)![2 * W + 2] === 1, "hekimin elle çizdiği piksel korundu (OR birleştirme)");
ok(target.slices.get(0)![5 * W + 5] === 1, "model pikseli maskeye girdi");
ok(seeded.provenance?.source === "model-mask" && seeded.provenance.format === AI_SEED_FORMAT, "köken kaydı: model-mask + format");
ok(seeded.provenance?.modelId === "seg-ct-liver" && seeded.provenance.modelVersion === "1.4.0", "model kimliği/sürümü kaydedildi");
ok(seeded.provenance?.confidence === 0.87, "güven değeri kaydedildi");
ok(seeded.provenance?.createdAt === NOW && seeded.provenance.confirmedAt === null, "oluşturma zamanı var, onay yok");

// Boyut uyuşmazlığı: sessiz kırpma yok.
const wrong = seedFromModelMask(emptyMask(W, H), {
  width: W - 1, height: H, slices: [{ slice: 0, rle: packRle(block) }], modelId: "m",
});
ok(!wrong.provenance && Boolean(wrong.error) && wrong.added === 0, `yanlış boyut reddedilir: ${wrong.error}`);
// Bozuk RLE: hiçbir kesit yazılmaz (kısmi yazım yok).
const partial: SegMask = emptyMask(W, H);
const bad = seedFromModelMask(partial, {
  width: W, height: H,
  slices: [{ slice: 0, rle: packRle(block) }, { slice: 1, rle: "3" }],
  modelId: "m",
});
ok(Boolean(bad.error) && partial.slices.size === 0, `bozuk RLE tüm tohumu reddeder (${bad.error})`);
ok(!seedFromModelMask(emptyMask(W, H), { width: W, height: H, slices: [], modelId: "m" }).provenance, "boş kesit listesi reddedilir");
ok(!seedFromModelMask(emptyMask(W, H), { width: 0, height: H, slices: [{ slice: 0, rle: "1" }] }).provenance, "geçersiz boyut reddedilir");

// replace: yalnız gelen kesiti sıfırlar.
const replaceTarget: SegMask = emptyMask(W, H);
const keep = new Uint8Array(W * H);
keep[0] = 1;
replaceTarget.slices.set(0, keep.slice());
const rep = seedFromModelMask(replaceTarget, {
  width: W, height: H, slices: [{ slice: 0, rle: packRle(block) }], modelId: "m", modelVersion: "1",
}, { replace: true });
ok(!rep.error && replaceTarget.slices.get(0)![0] === 0, "replace modunda kesit sıfırlanır (elle piksel gider)");
ok(replaceTarget.slices.get(0)![5 * W + 5] === 1, "replace modunda model pikseli yazılır");

// ── 3. Model kutusu → tohum (HU penceresi + kutu sınırı) ──
const hu = new Int16Array(W * H).fill(-1000);
for (let y = 5; y < 9; y++) for (let x = 5; x < 9; x++) hu[y * W + x] = 60; // 4×4 karaciğer benzeri
const boxTarget: SegMask = emptyMask(W, H);
const boxed = seedFromBox(boxTarget, {
  slice: 0, box: { x: 3, y: 3, w: 8, h: 8 }, hu, lo: 20, hi: 200,
  modelId: "detector", modelVersion: "2.0", confidence: 0.6,
}, { now: NOW });
ok(!boxed.error, `kutu tohumu üretildi (${boxed.error ?? "hata yok"})`);
ok(boxed.added === 16, `kutu içindeki eşik bölgesi 16 piksel (${boxed.added})`);
ok(boxTarget.slices.get(0)![5 * W + 5] === 1 && boxTarget.slices.get(0)![6 * W + 6] === 1, "kutu merkezindeki bölge maskeye girdi");
ok(boxTarget.slices.get(0)![0] === 0, "kutu dışı boş kaldı");
ok(boxed.provenance?.source === "model-box", "köken: model-box");

// Kutu sınırı: pencere tüm görüntüyü kapsasa bile kutu dışına taşmaz.
const bigHu = new Int16Array(W * H).fill(100);
const bounded: SegMask = emptyMask(W, H);
const boundedRes = seedFromBox(bounded, { slice: 0, box: { x: 4, y: 4, w: 4, h: 4 }, hu: bigHu, lo: 0, hi: 200, modelId: "m", modelVersion: "1" });
ok(boundedRes.added === 16, `kutu dışına taşmadı: 4×4 = 16 piksel (${boundedRes.added})`);
ok(bounded.slices.get(0)![4 * W + 4] === 1 && bounded.slices.get(0)![8 * W + 8] === 0, "kutu köşeleri doğru sınırlandı");

// Kutu içinde eşik aralığında piksel yoksa açık hata.
const emptyBox = seedFromBox(emptyMask(W, H), { slice: 0, box: { x: 0, y: 0, w: 4, h: 4 }, hu, lo: 1000, hi: 2000, modelId: "m", modelVersion: "1" });
ok(Boolean(emptyBox.error) && emptyBox.added === 0, `eşik dışı kutu reddedilir: ${emptyBox.error}`);

// ── 3b. Segment etiketi kökeni ──
{
  const withLabel = seedFromModelMask(emptyMask(W, H), {
    width: W, height: H, slices: [{ slice: 0, rle: packRle(block) }],
    modelId: "m", modelVersion: "1", segmentLabel: "Karaciğer",
  }, { now: NOW });
  ok(withLabel.provenance?.segmentLabel === "Karaciğer", "etiket kökene yazılır");
  ok(aiSeedNote(withLabel.provenance).includes("Karaciğer"), "etiket köken satırında görünür");
  const badLabel = seedFromModelMask(emptyMask(W, H), {
    width: W, height: H, slices: [{ slice: 0, rle: packRle(block) }],
    modelId: "m", modelVersion: "1", segmentLabel: "   ",
  }, { now: NOW });
  ok(!!badLabel.error && badLabel.added === 0 && !badLabel.provenance, `boş etiket reddedilir: ${badLabel.error}`);
  const longLabel = seedFromModelMask(emptyMask(W, H), {
    width: W, height: H, slices: [{ slice: 0, rle: packRle(block) }],
    modelId: "m", modelVersion: "1", segmentLabel: "x".repeat(65),
  }, { now: NOW });
  ok(!!longLabel.error && longLabel.added === 0, "sınır üstü etiket reddedilir");
  ok(seeded.provenance?.segmentLabel === null, "etiketsiz tohumda kayıt null (uydurma yok)");
}

// ── 4. Köken metni + onay kapısı ──
const prov = seeded.provenance!;
ok(aiSeedNote(prov).includes("seg-ct-liver") && aiSeedNote(prov).includes("hekim onayı bekliyor"), "köken satırı modeli ve onay durumunu yazar");
ok(aiSeedNote(prov).includes("87%"), "köken satırı güveni yüzde olarak yazar");
ok(aiSeedNote(null) === "", "tohum yoksa köken satırı boş");
ok(!isAiSeedConfirmed(prov), "yeni tohum onaysız");
const gate1 = aiSeedExportGate([prov]);
ok(!gate1.allowed && gate1.reason.includes("onay"), `onaysız tohum dışa aktarımı engellenir: ${gate1.reason}`);
const confirmed = confirmAiSeed(prov, "Dr. Ayşe", NOW);
ok(isAiSeedConfirmed(confirmed) && confirmed.confirmedBy === "Dr. Ayşe" && confirmed.confirmedAt === NOW, "onay kullanıcı ve zamanla işlenir");
ok(prov.confirmedAt === null, "onay girdi nesnesini değiştirmez (saf güncelleme)");
ok(aiSeedExportGate([confirmed]).allowed, "onaylı tohum dışa aktarımı açar");
ok(aiSeedExportGate([null, undefined]).allowed, "elle çizilmiş maskede (kayıt yok) kapı açık");
ok(!aiSeedExportGate([confirmed, prov]).allowed, "karışık durumda tek onaysız tohum bile kapıyı kapatır");

console.log(`\n${pass} PASS · ${fail} FAIL`);
assert.equal(fail, 0, `${fail} test başarısız`);
