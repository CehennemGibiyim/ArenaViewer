/**
 * f-share — ölçüm imlecini paylaşım karelerine yakma testleri.
 *
 * Kapsam:
 *  1) palet: Viewport ile aynı renkler (tek kaynak iddiası değil, birebir değerler)
 *  2) kesit süzgeci: yalnız seçili karelerdeki anotasyonlar (0 tabanlı kesit)
 *  3) plan: ölçekleme, geometri, etiket çapaları/metinleri, bozuk anotasyon atlama
 *  4) yürütücü: sahte bağlam üzerinden çizim çağrıları + etiket kenar kıstırma
 *  5) kaynak sözleşmesi: diyalog yakmayı risk anahtarına bağlar, menü anotasyonları geçirir
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import type { Annotation } from "../src/lib/types";
import {
  annotationsVisibleOn, drawSliceOverlay, overlayColor, planSliceOverlay,
  type OverlayCtx, type SliceOverlayPlan,
} from "../src/lib/shareOverlay";
import { HELP_ENTRIES } from "../src/lib/helpEntries";

let pass = 0, fail = 0;
const ok = (c: boolean, m: string) => { if (c) { pass++; console.log(`PASS ${m}`); } else { fail++; console.log(`FAIL ${m}`); } };
const root = path.resolve(__dirname, "..");
const read = (p: string) => readFileSync(path.join(root, p), "utf8");

const ann = (extra: Partial<Annotation> & Pick<Annotation, "kind" | "points">): Annotation => ({
  id: "a1", slice: 2, ...extra,
});
const VIEW = { sx: 0.5, sy: 0.5, pxMm: 0.5, unit: "" };

// ── 1. palet ──
ok(overlayColor("length") === "#ffd60a" && overlayColor("calib") === "#ffd60a", "uzunluk/kalibrasyon sarısı");
ok(overlayColor("angle") === "#ff66c4" && overlayColor("cobb") === "#ff66c4", "açı/Cobb pembesi");
ok(overlayColor("arrow") === "#7dd3fc" && overlayColor("deviation") === "#fb923c" && overlayColor("ellipsoid") === "#34d399", "ok/sapma/elipsoid renkleri");
ok(overlayColor("msk" as Annotation["kind"]) === "#a78bfa" && overlayColor("polygon") === "#b388ff", "msk/mor varsayılan");

// ── 2. kesit süzgeci ──
{
  const all = [
    ann({ kind: "length", slice: 1, points: [{ x: 0, y: 0 }, { x: 10, y: 0 }] }),
    ann({ kind: "length", slice: 2, points: [{ x: 0, y: 0 }, { x: 10, y: 0 }] }),
    ann({ kind: "angle", slice: 5, points: [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }] }),
  ];
  const vis = annotationsVisibleOn(all, [2, 5]);
  ok(vis.length === 2 && vis[0].slice === 2 && vis[1].slice === 5, "yalnız seçili kesitler (sıra korunur)");
  ok(annotationsVisibleOn(all, []).length === 0 && annotationsVisibleOn([], [1]).length === 0, "boş girdi boş döner");
}

// ── 3. plan ──
{
  const a = ann({ kind: "length", points: [{ x: 100, y: 100 }, { x: 200, y: 100 }] });
  const plan = planSliceOverlay([a], 2, VIEW);
  ok(plan.polylines.length === 1 && plan.polylines[0].points[0].x === 50 && plan.polylines[0].points[1].x === 100, "uzunluk çizgisi ölçeklenir");
  ok(plan.labels.length === 1 && plan.labels[0].text === "50.0 mm", `etiket mm metni üretir (${plan.labels[0]?.text})`);
  ok(plan.labels[0].x === 81 && plan.labels[0].y === 44, "etiket uzunluk ortasına +6/−6 çapalanır");
  ok(plan.dots.length === 2, "uzunluk uç noktaları işaretlenir");
  ok(planSliceOverlay([a], 3, VIEW).polylines.length === 0, "başka kesitteki ölçüm plana girmez");
}
{
  const a = ann({ kind: "angle", points: [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }] });
  const plan = planSliceOverlay([a], 2, VIEW);
  ok(plan.labels[0]?.x === 56 && plan.labels[0]?.y === -6, "açı etiketi köşe noktasına çapalanır (P1)");
  const cobb = ann({ kind: "cobb", points: [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 0, y: 50 }, { x: 100, y: 50 }] });
  const cp = planSliceOverlay([cobb], 2, VIEW);
  ok(cp.polylines.length === 2, "Cobb iki ayrı doğru olarak çizilir");
}
{
  const rect = ann({ kind: "rect", points: [{ x: 10, y: 20 }, { x: 110, y: 220 }] });
  const plan = planSliceOverlay([rect], 2, { sx: 2, sy: 1, pxMm: 1, unit: "" });
  const line = plan.polylines[0];
  ok(line?.closed === true && line.points.length === 4 && line.points[1].x === 220 && line.points[1].y === 20, "ROI dört köşe, sx≠sy ölçeği doğru");
  ok(plan.dots.length === 0 && plan.labels.length === 1, "ROI'de nokta yok, özet etiketi var");
}
{
  const el = ann({ kind: "ellipse", points: [{ x: 0, y: 0 }, { x: 100, y: 60 }] });
  const plan = planSliceOverlay([el], 2, VIEW);
  ok(plan.polylines.length === 1 && plan.polylines[0].points.length === 49 && plan.polylines[0].closed, "elips parametrik poliline (48 adım, kapalı)");
  const flat = ann({ kind: "ellipse", points: [{ x: 10, y: 0 }, { x: 10, y: 60 }] });
  ok(planSliceOverlay([flat], 2, VIEW).polylines.length === 0, "sıfır yarı-eksenli elips çizilmez");
}
{
  const dev = ann({ kind: "deviation", points: [{ x: 0, y: 0 }, { x: 200, y: 0 }, { x: 100, y: 60 }] });
  const plan = planSliceOverlay([dev], 2, VIEW);
  ok(plan.polylines.length === 2 && plan.polylines[1].dashed === true, "sapmada dik ayak kesikli çizilir");
  const foot = plan.polylines[1].points[1];
  ok(foot.x === 50 && foot.y === 0, "dik ayak noktası doğru ölçeklenir");
  const arrow = ann({ kind: "arrow", points: [{ x: 0, y: 0 }, { x: 100, y: 0 }], text: "ana kitle" });
  const ap = planSliceOverlay([arrow], 2, VIEW);
  ok(ap.triangles.length === 1 && ap.labels[0]?.text === "ana kitle", "ok başlığı üçgeni + not etiketi");
}
{
  const poly = ann({ kind: "polygon", points: [{ x: 0, y: 0 }, { x: 20, y: 0 }, { x: 10, y: 20 }] });
  const plan = planSliceOverlay([poly], 2, VIEW);
  ok(plan.polylines[0]?.closed === true && plan.dots.length === 3, "çokgen kapalı + köşe noktaları");
  const broken = ann({ kind: "length", points: [{ x: 5, y: 5 }] });
  const bp = planSliceOverlay([broken], 2, VIEW);
  ok(bp.polylines.length === 0 && bp.labels.length === 0 && bp.dots.length === 0, "eksik noktalı ölçüm plana girmez (uydurma yok)");
  const msk = ann({ kind: "msk", points: [{ x: 0, y: 0 }, { x: 40, y: 0 }, { x: 40, y: 40 }] });
  const mp = planSliceOverlay([msk], 2, VIEW);
  ok(mp.dots.length === 3 && mp.labels.map((l) => l.text).join(",") === "1,2,3", "MSK noktaları numaralı etiketlenir");
  const calib = ann({ kind: "calib", points: [{ x: 0, y: 0 }, { x: 100, y: 0 }] });
  ok(planSliceOverlay([calib], 2, VIEW).polylines[0]?.dashed === true, "kalibrasyon çizgisi kesikli");
  ok(planSliceOverlay([ann({ kind: "length", points: [{ x: 0, y: 0 }, { x: 10, y: 0 }] })], 2, { sx: 0, sy: -1, pxMm: 1, unit: "" }).polylines[0].points[1].x === 10, "geçersiz ölçek 1'e düşer (çizim kaybolmaz)");
}

// ── 4. yürütücü (sahte bağlam) ──
class FakeCtx implements OverlayCtx {
  strokeStyle = ""; fillStyle = ""; lineWidth = 0; font = "";
  strokes = 0; fills = 0; texts: string[] = []; dashes: number[][] = []; arcs = 0;
  textX: number[] = [];
  setLineDash(d: number[]) { this.dashes.push([...d]); }
  beginPath() { /* noop */ }
  moveTo() { /* noop */ }
  lineTo() { /* noop */ }
  closePath() { /* noop */ }
  stroke() { this.strokes++; }
  fill() { this.fills++; }
  arc() { this.arcs++; }
  fillText(t: string, x: number) { this.texts.push(t); this.textX.push(x); }
  measureText(t: string) { return { width: t.length * 10 }; }
}
{
  const plan: SliceOverlayPlan = {
    polylines: [
      { points: [{ x: 0, y: 0 }, { x: 10, y: 10 }], closed: false, dashed: true, color: "#fff" },
      { points: [{ x: 0, y: 0 }, { x: 5, y: 0 }, { x: 5, y: 5 }], closed: true, dashed: false, color: "#0f0" },
    ],
    triangles: [],
    dots: [{ x: 1, y: 1, color: "#fff" }],
    labels: [{ text: "1234567890", x: 900, y: 20, color: "#fff" }],
  };
  const ctx = new FakeCtx();
  drawSliceOverlay(ctx, plan, 512, 512);
  ok(ctx.strokes === 2, "her poliline bir kez çizilir");
  ok(ctx.dashes.some((d) => d.join() === "5,3") && ctx.dashes[ctx.dashes.length - 1].length === 0, "kesikli çizgi kurulur ve sıfırlanır");
  ok(ctx.arcs === 1 && ctx.fills >= 1, "nokta doldurulur");
  ok(ctx.texts[0] === "1234567890" && ctx.textX[0] === 512 - 4 - 100, "sağ kenara taşan etiket sola kıstırılır");
  const empty = new FakeCtx();
  drawSliceOverlay(empty, { polylines: [], triangles: [], dots: [], labels: [] }, 512, 512);
  ok(empty.strokes === 0 && empty.texts.length === 0 && empty.fills === 0, "boş plan hiçbir şey çizmez");
}

// ── 5. kaynak sözleşmesi ──
const dialog = read("src/components/ShareImageDialog.tsx");
ok(dialog.includes("planSliceOverlay(") && dialog.includes("drawSliceOverlay("), "diyalog kareyi plan+yürütücü ile yakar");
ok(dialog.includes("data-help-id=\"paylas-olcum-yak\""), "yakma kutusu yardım çapası taşır");
ok(/overlayOn\]\)/.test(dialog) || dialog.includes("invert, overlayOn]"), "yakma durumu risk anahtarına bağlı (değişince kabul sıfırlanır)");
ok(!/patient/i.test(dialog), "diyalog hâlâ hasta alanı göndermez");
const menu = read("src/components/ExportMenu.tsx");
ok(menu.includes("annotations={annotations}") && menu.includes("pxMm={pxMm}"), "dışa aktarım menüsü anotasyon+ölçeği diyaloğa geçirir");
const lib = read("src/lib/shareOverlay.ts");
ok(lib.includes("annotationSummary("), "etiket metinleri görüntüleyiciyle aynı kaynaktan");
const entry = HELP_ENTRIES.find((e) => e.id === "goruntu-paylasim");
ok(!!entry?.anchors?.includes("paylas-olcum-yak"), "yakma kutusu kayıt defterinde karşılık bulur");

if (fail) { console.error(`${fail} paylaşım ölçüm-yakma testi başarısız`); process.exit(1); }
console.log(`Paylaşım ölçüm-yakma testleri geçti (${pass} assert).`);
