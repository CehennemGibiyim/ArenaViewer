/**
 * Segmentli palet LUT testleri — `f-pixel`.
 *
 * Kapsam: DICOM PS3.3 C.7.9.2 segment türleri (0 kesikli, 1 doğrusal,
 * 2 dolaylı), 8/16-bit akış, kesik/bozuk veri davranışı; palet özeti
 * (`paletteLutInfo`) ve renk haritası kapsamı (`paletteCoverage`).
 *
 * NOT: Sendika verisi yoktur — tüm akışlar elle üretilir.
 */
import {
  colorMapInfo, decodeSegmentedLut, paletteCoverage, paletteLutInfo,
} from "../src/lib/photometric";
import type { PaletteColorLUT } from "../src/lib/types";

let failed = 0;
const ok = (cond: boolean, msg: string) => {
  if (cond) console.log(`PASS ${msg}`);
  else { failed++; console.error(`FAIL ${msg}`); }
};
const same = (a: number[], b: number[]) => a.length === b.length && a.every((v, i) => v === b[i]);
const lut = (o: Partial<PaletteColorLUT>): PaletteColorLUT => ({
  numEntries: 3, firstMapped: 0, bits: 8,
  r: new Uint8Array([10, 20, 30]), g: new Uint8Array([11, 21, 31]), b: new Uint8Array([12, 22, 32]),
  ...o,
});

// ── 1. Kesikli segment (opcode 0) ───────────────────────────────────────────
{
  // [0,3] 10,20,30 · [0,2] 40,50
  const r = decodeSegmentedLut(new Uint8Array([0, 3, 10, 20, 30, 0, 2, 40, 50]), 8);
  ok(same(r.values, [10, 20, 30, 40, 50]), "kesikli segmentler sırayla eklenir");
  ok(r.segments === 2 && !r.error, "iki kesikli segment sayılır, hata yok");
}

// ── 2. Doğrusal segment (opcode 1) ──────────────────────────────────────────
{
  // 0 → [0,1] 0 · sonra [1,4] hedef 100: 25,50,75,100
  const r = decodeSegmentedLut(new Uint8Array([0, 1, 0, 1, 4, 100]), 8);
  ok(same(r.values, [0, 25, 50, 75, 100]), "doğrusal segment önceki değerden hedefe eşit adımlarla gider");
  ok(!r.error, "doğrusal segment hatasız");
}
{
  // Aynı değere doğrusal: 5 tekrarı (bölme yok, taşma yok)
  const r = decodeSegmentedLut(new Uint8Array([0, 1, 7, 1, 3, 7]), 8);
  ok(same(r.values, [7, 7, 7, 7]), "aynı değere doğrusal segment tekrar gibi davranır");
}

// ── 3. İlk segment doğrusal olamaz ──────────────────────────────────────────
{
  const r = decodeSegmentedLut(new Uint8Array([1, 2, 200]), 8);
  ok(!!r.error && r.error!.includes("ilk segment doğrusal"), "ilk doğrusal segment uyarıyla raporlanır");
  ok(same(r.values, [200, 200]), "uyarıya karşın hedef değer kullanılır (sessiz boş LUT yok)");
}

// ── 4. Kesik veri ───────────────────────────────────────────────────────────
{
  const r = decodeSegmentedLut(new Uint8Array([0, 5, 1, 2]), 8);
  ok(r.error !== undefined && r.error!.includes("kesikli segment kısa"), "eksik kesikli segment verisi raporlanır");
  ok(same(r.values, [1, 2]), "elde kalan girişler korunur");
}
{
  const r = decodeSegmentedLut(new Uint8Array([0, 2, 9, 8]), 8);
  ok(same(r.values, [9, 8]) && !r.error, "sondaki tek dolgu birimi yok sayılır");
}

// ── 5. Bilinmeyen opcode ────────────────────────────────────────────────────
{
  const r = decodeSegmentedLut(new Uint8Array([0, 1, 5, 9, 1, 7]), 8);
  ok(!!r.error && r.error!.includes("bilinmeyen segment türü 9"), "bilinmeyen opcode hata olarak bildirilir");
  ok(same(r.values, [5]), "bilinmeyen opcode'dan sonrası okunmaz (uydurma renk yok)");
}

// ── 6. 16-bit akış ──────────────────────────────────────────────────────────
{
  const r = decodeSegmentedLut(new Uint16Array([0, 2, 0xffff, 0x8000, 1, 2, 0]), 16);
  ok(same(r.values, [65535, 32768, 16384, 0]), "16-bit akışta değerler kırpılmaz, geçiş doğru");
}

// ── 7. Dolaylı segment (opcode 2) ───────────────────────────────────────────
{
  // Üst düzey: [0,2] 0,10 · [2,2] konum 10 (birim) → orada [0,2] 20,30
  const data = new Uint16Array([0, 2, 0, 10, 2, 2, 10, 0, 0, 0, 0, 1, 20, 0, 1, 30]);
  const r = decodeSegmentedLut(data, 16);
  ok(same(r.values, [0, 10, 20, 30]), "dolaylı segment başka konumdaki girişleri ekler");
  ok(!r.error, "dolaylı segment hatasız çözülür");
}
{
  // Aralık dışı konum: sessizce yutulmaz
  const r = decodeSegmentedLut(new Uint16Array([0, 1, 4, 2, 3, 0xffff]), 16);
  ok(!!r.error && r.error!.includes("konumu aralık dışı"), "dolaylı segment konumu denetlenir");
  ok(same(r.values, [4]), "geçerli kısım korunur");
}

// ── 8. Palet özeti ──────────────────────────────────────────────────────────
{
  // İlk giriş siyah, son giriş renkli: siyah **geçerli** palet rengidir, «boş» sayılmaz.
  const dark = paletteLutInfo(lut({ numEntries: 3, r: new Uint8Array([0, 20, 30]), g: new Uint8Array([0, 21, 31]), b: new Uint8Array([0, 22, 32]) }));
  ok(dark.empty === 0 && !dark.note.includes("boş giriş"), "ortadaki/baştaki siyah giriş boş sayılmaz (geçerli renk)");
}
{
  const info = paletteLutInfo(lut({ numEntries: 3 }));
  ok(info.entries === 3 && info.bits === 8 && info.firstMapped === 0, "özet: giriş/bit/ilk eşlenen");
  ok(info.swatches.length === 3 && info.swatches[1].r === 20 && info.swatches[1].g === 21 && info.swatches[1].b === 22, "örnek renkler LUT'tan gelir");
  ok(info.empty === 0 && info.note.includes("8-bit") && info.note.includes("3 giriş"), "not bit ve giriş sayısını yazar");
}
{
  const info = paletteLutInfo(lut({
    numEntries: 4, firstMapped: 10, bits: 16, segmented: true, decodedSegments: 3,
    r: new Uint16Array([0xffff, 0x8000, 0, 0]), g: new Uint16Array([0, 0xffff, 0, 0]), b: new Uint16Array([0, 0, 0, 0]),
  }));
  ok(info.segmented && info.decodedSegments === 3 && info.note.includes("segmentli (3 segment)"), "segmentli palet özette işaretlenir");
  ok(info.swatches[0].r === 255 && info.swatches[1].r === 128, "16-bit örnek renkler 8 bite indirgenir");
  ok(info.empty === 2 && info.note.includes("2 boş giriş"), "tanımsız kuyruk (sondan siyah) boş giriş sayılır");
}
{
  const info = paletteLutInfo(lut({ problem: "LUT eksik: 2/3 giriş" }));
  ok(info.note.includes("LUT eksik"), "çözümleme sorunu özete taşınır");
}
{
  const many = paletteLutInfo(lut({
    numEntries: 256, r: new Uint8Array(256).fill(7), g: new Uint8Array(256).fill(7), b: new Uint8Array(256).fill(7),
  }));
  ok(many.swatches.length === 16, "örnek renk sayısı 16 ile sınırlanır (256 girişte bile)");
}

// ── 9. Renk haritası kapsamı ───────────────────────────────────────────────
{
  const l = lut({ numEntries: 3, firstMapped: 0 });
  const cov = paletteCoverage(new Uint8Array([0, 1, 1, 2]), l);
  ok(cov.min === 0 && cov.max === 2 && cov.used === 3, "kullanılan indeks aralığı ve eşlenen giriş sayısı");
  ok(cov.outOfRange === 0 && cov.unmapped === 0, "aralık içi ve tam eşlenmiş veri temiz");
}
{
  // Tanımsız kuyruk: son 2 giriş (0,0,0) — oraya düşen kullanım «eşlenmemiş» sayılır.
  const l = lut({ numEntries: 4, firstMapped: 10, r: new Uint8Array([1, 2, 0, 0]), g: new Uint8Array([0, 1, 0, 0]), b: new Uint8Array(4) });
  const cov = paletteCoverage(new Uint16Array([9, 10, 12, 99]), l);
  ok(cov.outOfRange === 2, "LUT aralığı dışındaki pikseller sayılır");
  ok(cov.used === 2 && cov.unmapped === 1, "kullanılan ve tanımsız (boş) girişler ayrılır");
  ok(cov.min === 9 && cov.max === 99, "ham indeks aralığı raporlanır");
}
{
  // Baştaki siyah giriş kullanılıyorsa uyarı üretilmez (arka plan rengi).
  const l = lut({ numEntries: 3, r: new Uint8Array([0, 20, 30]), g: new Uint8Array([0, 21, 31]), b: new Uint8Array([0, 22, 32]) });
  const cov = paletteCoverage(new Uint8Array([0, 1, 2]), l);
  ok(cov.used === 3 && cov.unmapped === 0, "siyah arka plan girişi eşlenmiş sayılır (yanlış uyarı yok)");
}
{
  const cov = paletteCoverage(new Uint8Array(0), lut({ numEntries: 3 }));
  ok(cov.min === 0 && cov.max === 0 && cov.used === 0, "boş seride kapsam nötr döner");
}

// ── 10. colorMapInfo palet notu ────────────────────────────────────────────
{
  const cm = colorMapInfo("PALETTE COLOR", 1);
  ok(cm.path === "palette-lut" && cm.family === "PALETTE" && cm.windowApplied === false, "palet renk haritası yolu bildirilir");
  ok(cm.note.includes("LUT"), "palet notu LUT'a işaret eder");
}

if (failed) { console.error(`${failed} segmentli palet testi başarısız`); process.exit(1); }
console.log("Tüm segmentli palet (f-pixel) testleri geçti.");
