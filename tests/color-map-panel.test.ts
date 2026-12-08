/**
 * Renk haritası denetimi kartı (ColorMapPanel) — `f-pixel` UI sözleşmesi.
 *
 * Kart statik olarak render edilir (react-dom/server) ve şunları garanti eder:
 *  - gri seride hiç görünmez (gereksiz gürültü yok),
 *  - renkli seride yol + «pencere uygulanmaz» metni vardır,
 *  - palet serisinde LUT özeti, örnek renk kareleri ve kullanım denetimi basılır,
 *  - eksik LUT / aralık dışı indeks uyarıları görünür (sessiz kabul yok).
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ColorMapPanel from "../src/components/ColorMapPanel";
import { buildSampleCase } from "../src/lib/sampleCases";
import type { PaletteColorLUT, SeriesData } from "../src/lib/types";

let failed = 0;
const ok = (cond: boolean, msg: string) => {
  if (cond) console.log(`PASS ${msg}`);
  else { failed++; console.error(`FAIL ${msg}`); }
};
const render = (series: SeriesData | null) => renderToStaticMarkup(createElement(ColorMapPanel, { series }));

// ── 1. Gri seri: kart yok ───────────────────────────────────────────────────
ok(render(buildSampleCase("ct-brain")) === "", "gri seride renk haritası kartı basılmaz");
ok(render(null) === "", "seri yokken kart basılmaz");

// ── 2. Segmentli palet demosu ───────────────────────────────────────────────
{
  const pal = buildSampleCase("us-power-palette")!;
  const html = render(pal);
  ok(html.includes("Renk haritası denetimi"), "palet serisinde kart basılır");
  ok(html.includes("Palet LUT indeksi → RGB"), "palet yolu yazılır");
  ok(html.includes("segmentli (2 segment)"), "segmentli LUT özeti yazılır");
  ok((html.match(/background:rgb\(/g) ?? []).length === 16, "16 örnek renk karesi basılır");
  ok(html.includes("kullanılan indeks"), "kullanılan indeks aralığı raporlanır");
  ok(html.includes("eşlenmiş") && !html.includes("LUT aralığı dışında"), "eksiksiz LUT'ta uyarı yok");
  ok(html.includes("uygulanmaz") && html.includes("WL 128"), "pencerenin neden uygulanmadığı + dosya penceresi yazılır");
}

// ── 3. RGB (true color) serisi ──────────────────────────────────────────────
{
  const rgb = buildSampleCase("us-color-doppler")!;
  const html = render(rgb);
  ok(html.includes("RGB doğrudan"), "RGB yolu yazılır");
  ok(html.includes("12 kare"), "çok kareli renkli seride kare sayısı yazılır");
  ok(!html.includes("Palet LUT"), "palet olmayan seride LUT bloğu yok");
}

// ── 4. Eksik LUT + aralık dışı indeks uyarıları ─────────────────────────────
{
  const lut: PaletteColorLUT = {
    numEntries: 4, firstMapped: 10, bits: 8,
    r: new Uint8Array([255, 128, 0, 0]), g: new Uint8Array([0, 64, 0, 0]), b: new Uint8Array([0, 32, 0, 0]),
    problem: "LUT eksik: 2/4 giriş",
  };
  const s: SeriesData = {
    ...buildSampleCase("us-color-doppler")!,
    photometric: "PALETTE COLOR",
    paletteLut: lut,
    unit: "RGB",
    slices: [new Int16Array([10, 11, 12, 99])],
  };
  const html = render(s);
  ok(html.includes("LUT eksik: 2/4 giriş"), "eksik LUT uyarısı karta taşınır");
  ok(html.includes("LUT aralığı dışında"), "aralık dışı piksel uyarısı görünür");
  ok(html.includes("karşılığı boş"), "tanımsız kuyruğa düşen indeks uyarısı görünür");
  ok(!html.includes("tüm kullanılan indeksler"), "sorun varken ✓ satırı basılmaz");
}

if (failed) { console.error(`${failed} renk haritası kartı testi başarısız`); process.exit(1); }
console.log("Tüm renk haritası kartı (f-pixel) testleri geçti.");
