/**
 * Paylaşım karelerine ölçüm imlecini yakma (f-share, burn-in) — saf çekirdek.
 *
 * Neden: Süreli görüntü paylaşımı kareleri yalnız gri tonlamalı JPEG olarak
 * taşıyordu; ekrandaki ölçüm çizgileri ve etiketler alıcıya ulaşmıyordu
 * ("ölçüm imleci paylaşımında yok"). Bu modül, `Viewport` çizim kurallarını
 * (renkler, geometri, etiket çapaları, `annotationSummary` metinleri) paylaşım
 * tuvaline taşır: önce **plan** (ölçeklenmiş poliline/nokta/etiket listesi)
 * üretilir, sonra küçük bir yürütücü bu planı herhangi bir Canvas 2D bağlamına
 * çizer. Plan saf veridir; testler sahte bağlamla çizim çağrılarını doğrular.
 *
 * Dürüst sınırlar:
 *  - Yakma yalnız oluşturan istemci tarafında olur; sunucu piksel değiştirmez,
 *    eski bağlantılar geriye dönük değişmez.
 *  - Etiket metni ok notundaki serbest metni de içerebilir; diyalog bunu söyler
 *    ve yakma kapatılabilir (kapatınca risk kabulü de sıfırlanır).
 *  - AI bulgu kutuları yakılmaz; yalnız hekimin ölçüm anotasyonları.
 *  - SUV çarpanı paylaşım bağlamında yoktur; etiketler mm/HU özetleriyle kalır.
 */
import type { Annotation } from "./types";
import { annotationSummary, isClosedFreehand, perpendicular, type Pt } from "./geometry";

/** Ölçüm türüne göre çizim rengi — `Viewport.drawAnn` ile aynı palet. */
export function overlayColor(kind: Annotation["kind"]): string {
  return (kind as string) === "msk" ? "#a78bfa"
    : kind === "length" || kind === "calib" ? "#ffd60a"
    : kind === "angle" || kind === "cobb" ? "#ff66c4"
    : kind === "arrow" ? "#7dd3fc"
    : kind === "deviation" ? "#fb923c"
    : kind === "ellipsoid" ? "#34d399"
    : "#b388ff";
}

/** Verilen kesitlerde (0 tabanlı) görünen anotasyonlar; sıra korunur. */
export function annotationsVisibleOn(annotations: readonly Annotation[], slices: readonly number[]): Annotation[] {
  if (!annotations.length || !slices.length) return [];
  const set = new Set(slices);
  return annotations.filter((a) => set.has(a.slice));
}

/** Plandaki bir çizgi: ölçeklenmiş noktalar, kapalı/düz ya da kesikli. */
export interface OverlayPolyline {
  points: Pt[];
  closed: boolean;
  dashed: boolean;
  color: string;
}

export interface OverlayDot { x: number; y: number; color: string }
export interface OverlayTriangle { points: [Pt, Pt, Pt]; color: string }
export interface OverlayLabel { text: string; x: number; y: number; color: string }

export interface SliceOverlayPlan {
  polylines: OverlayPolyline[];
  triangles: OverlayTriangle[];
  dots: OverlayDot[];
  labels: OverlayLabel[];
}

export interface SliceOverlayView {
  /** Görüntü pikseli → kare tuvali ölçeği (x ve y ayrı; tuval kenarları çift sayıya yuvarlanır). */
  sx: number;
  sy: number;
  /** Piksel→mm ölçeği (etiket metinleri için). */
  pxMm: number;
  /** Birim etiketi (örn. "HU") annotationSummary'a olduğu gibi geçer. */
  unit: string;
  suvFactor?: number | null;
}

/** Tür başına çizilebilir en az nokta sayısı (bozuk/eksik anotasyon sessizce atlanır; uydurma geometri yok). */
const MIN_POINTS: Record<Annotation["kind"], number> = {
  length: 2, calib: 2, arrow: 2, angle: 3, deviation: 3, cobb: 4,
  rect: 2, ellipse: 2, ellipsoid: 2, polygon: 2, freehand: 2, msk: 1,
};

const ELLIPSE_STEPS = 48;

/** Bir kesitteki anotasyonların çizim planı (tuval koordinatlarında). */
export function planSliceOverlay(
  annotations: readonly Annotation[],
  slice: number,
  view: SliceOverlayView,
): SliceOverlayPlan {
  const plan: SliceOverlayPlan = { polylines: [], triangles: [], dots: [], labels: [] };
  const sx = view.sx > 0 && Number.isFinite(view.sx) ? view.sx : 1;
  const sy = view.sy > 0 && Number.isFinite(view.sy) ? view.sy : 1;
  const toC = (p: Pt): Pt => ({ x: p.x * sx, y: p.y * sy });

  for (const a of annotations) {
    if (a.slice !== slice) continue;
    if (!Array.isArray(a.points) || a.points.length < (MIN_POINTS[a.kind] ?? 1)) continue;
    const color = overlayColor(a.kind);
    const P = a.points.map(toC);

    if ((a.kind as string) === "msk") {
      plan.polylines.push({ points: P, closed: false, dashed: false, color });
      P.forEach((q, i) => {
        plan.dots.push({ x: q.x, y: q.y, color });
        plan.labels.push({ text: String(i + 1), x: q.x + 6, y: q.y - 6, color });
      });
      continue;
    }
    if (a.kind === "length" || a.kind === "calib" || a.kind === "arrow") {
      plan.polylines.push({ points: [P[0], P[1]], closed: false, dashed: a.kind === "calib", color });
    } else if (a.kind === "deviation") {
      plan.polylines.push({ points: [P[0], P[1]], closed: false, dashed: false, color });
      const foot = toC(perpendicular(a.points[0], a.points[1], a.points[2]).foot);
      plan.polylines.push({ points: [P[2], foot], closed: false, dashed: true, color });
    } else if (a.kind === "angle") {
      plan.polylines.push({ points: [P[0], P[1], P[2]], closed: false, dashed: false, color });
    } else if (a.kind === "cobb") {
      plan.polylines.push({ points: [P[0], P[1]], closed: false, dashed: false, color });
      plan.polylines.push({ points: [P[2], P[3]], closed: false, dashed: false, color });
    } else if (a.kind === "rect") {
      const q = [P[0], { x: P[1].x, y: P[0].y }, P[1], { x: P[0].x, y: P[1].y }];
      plan.polylines.push({ points: q, closed: true, dashed: false, color });
    } else if (a.kind === "ellipse" || a.kind === "ellipsoid") {
      const cx = (P[0].x + P[1].x) / 2, cy = (P[0].y + P[1].y) / 2;
      const rx = Math.abs(P[1].x - P[0].x) / 2, ry = Math.abs(P[1].y - P[0].y) / 2;
      if (rx > 0 && ry > 0) {
        const pts: Pt[] = [];
        for (let t = 0; t <= ELLIPSE_STEPS; t++) {
          const ang = (t / ELLIPSE_STEPS) * Math.PI * 2;
          pts.push({ x: cx + rx * Math.cos(ang), y: cy + ry * Math.sin(ang) });
        }
        plan.polylines.push({ points: pts, closed: true, dashed: false, color });
      }
    } else if (a.kind === "polygon") {
      plan.polylines.push({ points: P, closed: true, dashed: false, color });
    } else if (a.kind === "freehand") {
      plan.polylines.push({ points: P, closed: isClosedFreehand(a), dashed: false, color });
    }

    if (a.kind !== "rect" && a.kind !== "ellipse" && a.kind !== "ellipsoid" && a.kind !== "freehand") {
      for (const q of P) plan.dots.push({ x: q.x, y: q.y, color });
    }
    if (a.kind === "arrow" && P[1] && P[0]) {
      const ang = Math.atan2(P[1].y - P[0].y, P[1].x - P[0].x);
      const head = (dAng: number): Pt => ({
        x: P[1].x - 10 * Math.cos(ang + dAng),
        y: P[1].y - 10 * Math.sin(ang + dAng),
      });
      plan.triangles.push({ points: [P[1], head(-Math.PI / 6), head(Math.PI / 6)], color });
    }

    const summary = annotationSummary(a, view.pxMm, view.unit, view.suvFactor ?? null);
    const anchor = a.kind === "angle" ? P[1]
      : a.kind === "deviation" ? P[2]
      : a.kind === "arrow" ? P[1]
      : a.kind === "length" ? { x: (P[0].x + P[1].x) / 2, y: (P[0].y + P[1].y) / 2 }
      : P[P.length - 1];
    if (summary && anchor) {
      plan.labels.push({ text: summary, x: anchor.x + 6, y: anchor.y - 6, color });
    }
  }
  return plan;
}

/** Yürütücünün kullandığı en küçük 2B bağlam yüzeyi (gerçek tuval de bu yapıyı sağlar). */
export interface OverlayCtx {
  strokeStyle: string | CanvasGradient | CanvasPattern;
  fillStyle: string | CanvasGradient | CanvasPattern;
  lineWidth: number;
  font: string;
  setLineDash(dash: number[]): void;
  beginPath(): void;
  moveTo(x: number, y: number): void;
  lineTo(x: number, y: number): void;
  closePath(): void;
  stroke(): void;
  fill(): void;
  arc(x: number, y: number, radius: number, startAngle: number, endAngle: number): void;
  fillText(text: string, x: number, y: number): void;
  measureText?(text: string): { width: number };
}

/**
 * Planı bağlama çizer. Etiketler tuval kenarlarına kıstırılır (sağ kenarda
 * kırpılma yerine sola kayar). Boş plan hiçbir çağrı yapmaz.
 */
export function drawSliceOverlay(ctx: OverlayCtx, plan: SliceOverlayPlan, width: number, height: number): void {
  if (!plan.polylines.length && !plan.triangles.length && !plan.dots.length && !plan.labels.length) return;
  ctx.lineWidth = Math.max(1.5, height / 384);
  ctx.font = `${Math.max(11, Math.round(height * 0.022))}px sans-serif`;

  for (const line of plan.polylines) {
    if (line.points.length < 2) continue;
    ctx.strokeStyle = line.color;
    ctx.setLineDash(line.dashed ? [5, 3] : []);
    ctx.beginPath();
    ctx.moveTo(line.points[0].x, line.points[0].y);
    for (let i = 1; i < line.points.length; i++) ctx.lineTo(line.points[i].x, line.points[i].y);
    if (line.closed) ctx.closePath();
    ctx.stroke();
  }
  ctx.setLineDash([]);

  for (const tri of plan.triangles) {
    ctx.fillStyle = tri.color;
    ctx.beginPath();
    ctx.moveTo(tri.points[0].x, tri.points[0].y);
    ctx.lineTo(tri.points[1].x, tri.points[1].y);
    ctx.lineTo(tri.points[2].x, tri.points[2].y);
    ctx.closePath();
    ctx.fill();
  }

  for (const dot of plan.dots) {
    ctx.fillStyle = dot.color;
    ctx.beginPath();
    ctx.arc(dot.x, dot.y, 2.5, 0, Math.PI * 2);
    ctx.fill();
  }

  for (const label of plan.labels) {
    let x = label.x;
    const y = Math.min(Math.max(label.y, 10), Math.max(10, height - 4));
    if (ctx.measureText) {
      const tw = ctx.measureText(label.text).width;
      if (x + tw > width - 4) x = Math.max(2, width - 4 - tw);
    }
    ctx.fillStyle = label.color;
    ctx.fillText(label.text, x, y);
  }
}
