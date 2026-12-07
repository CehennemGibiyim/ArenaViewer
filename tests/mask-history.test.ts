/**
 * m-seg geri al / yinele: yalnız değişen kesitlerin önceki baytları saklanır.
 * Amaç, fırça darbelerinin tüm hacmi kopyalamadan geri alınabilmesi ve yeni
 * değişikliğin eski yinelemeyi geçersiz kılması.
 */
import assert from "node:assert/strict";
import { emptyMask, getPixel, maskPixelCount, paint, type SegMask } from "../src/lib/segmentation";
import { allSlices, canRedo, canUndo, capturePatch, commitHistory, emptyHistory, MASK_HISTORY_LIMIT, redoMask, undoMask } from "../src/lib/maskHistory";

let pass = 0;
const ok = (c: boolean, m: string) => { assert.ok(c, m); pass++; console.log(`PASS ${m}`); };
const W = 8, H = 8;
const mask = () => emptyMask(W, H);

/** SegEditor'daki `mutate` ile aynı sıra: yakala → değiştir → geçmişe ekle. */
function mutate(m: SegMask, history: ReturnType<typeof emptyHistory>, fn: (x: SegMask) => void, touched: number[]) {
  const next: SegMask = { ...m, slices: new Map(m.slices) };
  const before = capturePatch(next, touched);
  fn(next);
  return { mask: next, history: commitHistory(history, before) };
}

{
  let m = mask(), h = emptyHistory();
  ({ mask: m, history: h } = mutate(m, h, (x) => paint(x, 0, 4, 4, 2), [0]));
  ok(canUndo(h) && !canRedo(h), "çizim sonrası geri al var, yinele yok");
  ok(maskPixelCount(m) > 0, "çizim maskeye yazıldı");
  let out = undoMask(m, h);
  ok(!!out && maskPixelCount(m) === 0, "geri al çizimi kaldırdı (piksel yok)");
  h = out!.history;
  ok(!m.slices.has(0) && canRedo(h), "kesit tamamen silindi ve yinele mümkün");
  out = redoMask(m, h);
  m = { ...m, slices: new Map(m.slices) };
  ok(!!out && getPixel(m, 0, 4, 4) === 1, "yinele çizimi geri getirdi");
}

{
  let m = mask(), h = emptyHistory();
  ({ mask: m, history: h } = mutate(m, h, (x) => paint(x, 0, 1, 1, 1), [0]));
  ({ mask: m, history: h } = mutate(m, h, (x) => paint(x, 2, 6, 6, 1), [2]));
  ok(m.slices.has(0) && m.slices.has(2), "iki kesit boyalı");
  // Geri al her adımda yalnız ilgili kesiti etkiler.
  ({ mask: m, history: h } = (() => {
    const out = undoMask(m, h)!;
    const nm: SegMask = { ...m, slices: new Map(m.slices) };
    return { mask: nm, history: out.history };
  })());
  ok(!m.slices.has(2) && m.slices.has(0), "geri al yalnız son kesiti kaldırdı");
  ({ mask: m, history: h } = (() => {
    const out = undoMask(m, h)!;
    const nm: SegMask = { ...m, slices: new Map(m.slices) };
    return { mask: nm, history: out.history };
  })());
  ok(!m.slices.has(0) && !canUndo(h), "ikinci geri al tümünü kaldırdı");
}

{
  let m = mask(), h = emptyHistory();
  ({ mask: m, history: h } = mutate(m, h, (x) => paint(x, 0, 2, 2, 1), [0]));
  ({ mask: m, history: h } = mutate(m, h, (x) => paint(x, 0, 2, 2, 3), [0]));
  ok(canRedo(h) === false, "yeni çizim yinelemeyi temizler");
  const u = undoMask(m, h)!;
  ok(u.applied.slices.length === 1 && u.applied.slices[0].before !== null, "ikinci çizim öncesi durum saklandı");
}

{
  let m = mask(), h = emptyHistory();
  for (let i = 0; i < MASK_HISTORY_LIMIT + 5; i++) {
    ({ mask: m, history: h } = mutate(m, h, (x) => paint(x, 0, i % W, 0, 1), [0]));
  }
  ok(h.undo.length === MASK_HISTORY_LIMIT, `geçmiş ${MASK_HISTORY_LIMIT} adımla sınırlı (${h.undo.length})`);
}

{
  const m = mask();
  const p = capturePatch(m, [3, 3, -1, 1.5]);
  ok(p.slices.length === 1 && p.slices[0].slice === 3 && p.slices[0].before === null, "geçersiz/tekrarlı kesit indeksleri temizlenir");
  ok(allSlices(m, [5]).join() === "5", "tüm boyalı kesitler + ek kesitler");
  const h = commitHistory(emptyHistory(), capturePatch(m, []));
  ok(h.undo.length === 0, "boş yama geçmişe yazılmaz");
}

console.log(`\nmask-history: PASS (${pass} geçti)`);
