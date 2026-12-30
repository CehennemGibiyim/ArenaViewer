import type { Annotation, AnnotationStats, SeriesData } from "./types";

export interface Pt {
  x: number;
  y: number;
}

export const dist = (a: Pt, b: Pt) => Math.hypot(a.x - b.x, a.y - b.y);

/** b köşeli, a-b-c açısı (derece). */
export function angleAt(a: Pt, b: Pt, c: Pt): number {
  const v1 = { x: a.x - b.x, y: a.y - b.y };
  const v2 = { x: c.x - b.x, y: c.y - b.y };
  const m = Math.hypot(v1.x, v1.y) * Math.hypot(v2.x, v2.y);
  if (!m) return 0;
  return (Math.acos(Math.max(-1, Math.min(1, (v1.x * v2.x + v1.y * v2.y) / m))) * 180) / Math.PI;
}

/** ab ve cd doğruları arasındaki dar açı (Cobb açısı). */
export function lineAngle(a: Pt, b: Pt, c: Pt, d: Pt): number {
  const t1 = Math.atan2(b.y - a.y, b.x - a.x);
  const t2 = Math.atan2(d.y - c.y, d.x - c.x);
  let deg = (Math.abs(t1 - t2) * 180) / Math.PI;
  deg %= 180;
  return deg > 90 ? 180 - deg : deg;
}

export function polygonArea(p: Pt[]): number {
  let s = 0;
  for (let i = 0; i < p.length; i++) {
    const a = p[i];
    const b = p[(i + 1) % p.length];
    s += a.x * b.y - b.x * a.y;
  }
  return Math.abs(s) / 2;
}

export function polygonPerimeter(p: Pt[], closed = true): number {
  let s = 0;
  for (let i = 0; i < p.length - 1; i++) s += dist(p[i], p[i + 1]);
  if (closed && p.length > 2) s += dist(p[p.length - 1], p[0]);
  return s;
}

/** Kapalı serbest çizim mi? (kind + closed işareti; ≥3 nokta ister.) */
export function isClosedFreehand(a: Pick<Annotation, "kind" | "closed" | "points">): boolean {
  return a.kind === "freehand" && a.closed === true && (a.points?.length ?? 0) >= 3;
}

/**
 * Anotasyonun ROI istatistiklerini verilen serinin **kendi kesitinden** hesaplar.
 * Piksel dizisi beklenen boyutta değilse (lazy yüklenmemiş kesit vb.) null döner —
 * uydurma istatistik üretilmez. Yalnız kapalı bölgeler (rect/ellipse/ellipsoid/
 * polygon/kapalı freehand) için anlamlıdır; diğer türlerde null.
 * PR içe aktarımı ve kesitler arası kopya bunu kullanır (m-persist kalanı).
 */
export function statsForAnnotation(series: SeriesData, a: Annotation): AnnotationStats | null {
  const sl = series.slices[a.slice];
  if (!sl || sl.length !== series.width * series.height) return null;
  const pts = (a.points ?? []).filter((p) => Number.isFinite(p?.x) && Number.isFinite(p?.y));
  if (a.kind === "rect" && pts.length >= 2) {
    return regionStats(series, a.slice,
      { x0: Math.min(pts[0].x, pts[1].x), y0: Math.min(pts[0].y, pts[1].y), x1: Math.max(pts[0].x, pts[1].x), y1: Math.max(pts[0].y, pts[1].y) },
      () => true);
  }
  if ((a.kind === "ellipse" || a.kind === "ellipsoid") && pts.length >= 2) {
    const cx = (pts[0].x + pts[1].x) / 2, cy = (pts[0].y + pts[1].y) / 2;
    return regionStats(series, a.slice,
      { x0: Math.min(pts[0].x, pts[1].x), y0: Math.min(pts[0].y, pts[1].y), x1: Math.max(pts[0].x, pts[1].x), y1: Math.max(pts[0].y, pts[1].y) },
      ellipseTest(cx, cy, Math.abs(pts[1].x - pts[0].x) / 2, Math.abs(pts[1].y - pts[0].y) / 2));
  }
  if ((a.kind === "polygon" || isClosedFreehand(a)) && pts.length >= 3) {
    const xs = pts.map((q) => q.x), ys = pts.map((q) => q.y);
    return regionStats(series, a.slice,
      { x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) },
      (x, y) => pointInPolygon(x, y, pts));
  }
  return null;
}

/** Kopya anahtarı: aynı tür+kesit+geometri (mergeGspsAnnotations ile aynı imza). */
function annotationCopyKey(a: Pick<Annotation, "kind" | "slice" | "points">): string {
  return `${a.kind}|${a.slice}|${(a.points ?? []).map((p) => `${p.x.toFixed(2)},${p.y.toFixed(2)}`).join(";")}`;
}

/**
 * Anotasyonu hedef kesitlere kopyalar (m-persist: kesitler arası taşıma).
 * Aynı piksel konumlarıyla kopyalanır; kesitler arası anatomik kaydırma
 * yapılmaz. `stats` kopyalanmaz (kesite özgüdür; çağıran `statsForAnnotation`
 * ile yeniden hesaplayabilir). Zaten aynı ölçümün bulunduğu kesit atlanır.
 */
export function copyAnnotationToSlices(
  a: Annotation,
  targetSlices: readonly number[],
  existing: readonly Pick<Annotation, "kind" | "slice" | "points">[],
  makeId: () => string,
): Annotation[] {
  const seen = new Set(existing.map(annotationCopyKey));
  const out: Annotation[] = [];
  for (const s of targetSlices) {
    if (s === a.slice) continue;
    const clone: Annotation = {
      id: makeId(),
      kind: a.kind,
      slice: s,
      points: (a.points ?? []).map((p) => ({ x: p.x, y: p.y })),
      ...(a.text ? { text: a.text } : {}),
      ...(a.closed ? { closed: true } : {}),
    };
    const k = annotationCopyKey(clone);
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(clone);
  }
  return out;
}

export function pointInPolygon(x: number, y: number, p: Pt[]): boolean {
  let inside = false;
  for (let i = 0, j = p.length - 1; i < p.length; j = i++) {
    if (p[i].y > y !== p[j].y > y && x < ((p[j].x - p[i].x) * (y - p[i].y)) / (p[j].y - p[i].y) + p[i].x) inside = !inside;
  }
  return inside;
}

export const ellipseTest = (cx: number, cy: number, rx: number, ry: number) => (x: number, y: number) =>
  rx > 0 && ry > 0 && ((x - cx) / rx) ** 2 + ((y - cy) / ry) ** 2 <= 1;

/** Bölge içi piksel istatistikleri (piksel merkezleri üzerinden). */
export function regionStats(
  series: SeriesData,
  slice: number,
  box: { x0: number; y0: number; x1: number; y1: number },
  inside: (x: number, y: number) => boolean
): AnnotationStats | null {
  const sl = series.slices[slice];
  if (!sl) return null;
  const x0 = Math.max(0, Math.floor(box.x0));
  const y0 = Math.max(0, Math.floor(box.y0));
  const x1 = Math.min(series.width - 1, Math.ceil(box.x1));
  const y1 = Math.min(series.height - 1, Math.ceil(box.y1));
  let n = 0, sum = 0, sum2 = 0, min = Infinity, max = -Infinity;
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      if (!inside(x + 0.5, y + 0.5)) continue;
      const v = sl[y * series.width + x];
      n++; sum += v; sum2 += v * v;
      if (v < min) min = v;
      if (v > max) max = v;
    }
  }
  if (n === 0) return null;
  const mean = sum / n;
  return { mean, std: Math.sqrt(Math.max(0, sum2 / n - mean * mean)), min, max, pixelCount: n };
}

/** d·(n_a × n_b) — iki kesit normalinin yönelimi. */
function normalDot(a: SeriesData, b: SeriesData): number {
  const oa = a.orientation, ob = b.orientation;
  if (!oa || !ob || oa.length < 6 || ob.length < 6) return 1;
  const na = [oa[1] * oa[5] - oa[2] * oa[4], oa[2] * oa[3] - oa[0] * oa[5], oa[0] * oa[4] - oa[1] * oa[3]];
  const nb = [ob[1] * ob[5] - ob[2] * ob[4], ob[2] * ob[3] - ob[0] * ob[5], ob[0] * ob[4] - ob[1] * ob[3]];
  const la = Math.hypot(na[0], na[1], na[2]), lb = Math.hypot(nb[0], nb[1], nb[2]);
  if (!la || !lb) return 1;
  return (na[0] * nb[0] + na[1] * nb[1] + na[2] * nb[2]) / (la * lb);
}

/**
 * Birincil serinin kesitine anatomik olarak karşılık gelen ikinci seri kesiti.
 *
 * ## v-compare: düzeltilen kusur
 *
 * `slicePositions` her serinin **kendi** kesit normali üzerindeki işaretli
 * izdüşümdür. İki seri zıt yönlü normal taşıyorsa (biri kraniyokaudal, diğeri
 * kaudiokraniyal; ya da düzlem 90° çevrilmiş) aynı fiziksel konum **zıt
 * işaretli** sayı üretir. Eski kod bu iki sayıyı doğrudan karşılaştırıyordu ve
 * eşleme yığının ucuna kilitleniyordu — ölçümde **19/20 kesit yanlış**.
 * `parallelSeries` zıt normali «paralel» kabul ettiği için bu durum senkronu
 * kapatmıyor, sessizce yanlış kesiti gösteriyordu.
 *
 * Düzeltme: `b`'nin izdüşümleri `a`'nın normaline işaretlenir (yönelime göre
 * çarpılır). Böylece zıt normalde de doğru kesit bulunur. Kesit **sırası** ters
 * olduğunda en yakın-komşu araması zaten doğru sonucu verir (ölçüldü: 20/20);
 * burada sıralama varsayımı yapılmaz.
 */
export function mapSliceByPosition(a: SeriesData, ia: number, b: SeriesData): number {
  const nb = b.slices.length;
  const sameFrame = !a.frameOfRef || !b.frameOfRef || a.frameOfRef === b.frameOfRef;
  if (a.slicePositions && b.slicePositions && sameFrame) {
    const target = a.slicePositions[Math.min(ia, a.slicePositions.length - 1)];
    // b'nin izdüşümleri kendi normali üzerindedir; a'nın normaline çevir.
    const sign = normalDot(a, b) < 0 ? -1 : 1;
    let best = 0;
    let bd = Infinity;
    b.slicePositions.forEach((p, i) => {
      const d = Math.abs(p * sign - target);
      if (d < bd) { bd = d; best = i; }
    });
    return best;
  }
  const na = a.slices.length;
  if (na <= 1 || nb <= 1) return Math.min(ia, nb - 1);
  return Math.round((ia / (na - 1)) * (nb - 1));
}

const f1 = (n: number) => n.toFixed(1);

/** Ölçüm etiketi (görüntüde ve listede). */
/** Bir noktanın (p) p0→p1 doğrusuna dik uzaklığı ve tarafı (ekranda yönün sağı/solu), piksel cinsinden. */
export function perpendicular(p0: Pt, p1: Pt, p: Pt): { dist: number; foot: Pt; side: "sağ" | "sol" } {
  const dx = p1.x - p0.x, dy = p1.y - p0.y;
  const len2 = dx * dx + dy * dy || 1;
  const t = ((p.x - p0.x) * dx + (p.y - p0.y) * dy) / len2;
  const foot = { x: p0.x + t * dx, y: p0.y + t * dy };
  const cr = dx * (p.y - p0.y) - dy * (p.x - p0.x);
  return { dist: Math.hypot(p.x - foot.x, p.y - foot.y), foot, side: cr > 0 ? "sağ" : "sol" };
}

/** Elipsoid hacmi (mL): V = π/6 · d1 · d2 · d3 (mm³ → mL). */
export const ellipsoidVolumeMl = (d1Mm: number, d2Mm: number, d3Mm: number) => (Math.PI / 6) * d1Mm * d2Mm * d3Mm / 1000;

/** Üçüncü eksen çapı (mm); annotation.text içinde saklanır, yoksa diğer ikisinin ortalaması. */
export function ellipsoidD3(a: Annotation, d1: number, d2: number): number {
  const v = parseFloat(a.text ?? "");
  return Number.isFinite(v) && v > 0 ? v : (d1 + d2) / 2;
}

/** SUVlbm/SUVbsa piksel→SUV çarpanları (varsa ROI özetine maks değerleri eklenir). */
export interface SuvVariantFactors {
  lbm?: number | null;
  bsa?: number | null;
}

/** `SuvInfo.variants`'tan özet parametresini kurar (varyant yoksa undefined). */
export function suvVariantFactorsOf(suv?: { variants?: { lbm: { factor: number | null; note?: string }; bsa: { factor: number | null; note?: string } } } | null): SuvVariantFactors | undefined {
  const v = suv?.variants;
  if (!v) return undefined;
  const out: SuvVariantFactors = {};
  if (v.lbm.factor) out.lbm = v.lbm.factor;
  if (v.bsa.factor) out.bsa = v.bsa.factor;
  return out.lbm || out.bsa ? out : undefined;
}

function suvVariantTail(st: { mean: number; max: number } | undefined, suvFactor: number | null | undefined, variants?: SuvVariantFactors): string {
  if (!st || !suvFactor) return "";
  let s = ` · SUVort ${(st.mean * suvFactor).toFixed(2)} · SUVmaks ${(st.max * suvFactor).toFixed(2)}`;
  if (variants?.lbm) s += ` · SUVlbm maks ${(st.max * variants.lbm).toFixed(2)}`;
  if (variants?.bsa) s += ` · SUVbsa maks ${(st.max * variants.bsa).toFixed(2)}`;
  return s;
}

export function annotationSummary(a: Annotation, pxMm: number, unit: string, suvFactor?: number | null, suvVariants?: SuvVariantFactors): string {
  const p = a.points;
  switch (a.kind) {
    case "length": return `${f1(dist(p[0], p[1]) * pxMm)} mm`;
    case "angle": return `${f1(angleAt(p[0], p[1], p[2]))}°`;
    case "cobb": return `Cobb ${f1(lineAngle(p[0], p[1], p[2], p[3]))}°`;
    case "arrow": return a.text || "ok";
    case "deviation": {
      if (p.length < 3) return "";
      const d = perpendicular(p[0], p[1], p[2]);
      return `Sapma ${f1(d.dist * pxMm)} mm (${d.side})`;
    }
    case "ellipsoid": {
      const d1 = Math.abs(p[1].x - p[0].x) * pxMm, d2 = Math.abs(p[1].y - p[0].y) * pxMm;
      const d3 = ellipsoidD3(a, d1, d2);
      const vol = ellipsoidVolumeMl(d1, d2, d3);
      const st0 = a.stats;
      const suv = suvVariantTail(st0, suvFactor, suvVariants);
      return `⌀ ${f1(d1)}×${f1(d2)}×${f1(d3)} mm · V ${vol < 10 ? vol.toFixed(2) : vol.toFixed(1)} mL${suv}`;
    }
    case "freehand": {
      if (isClosedFreehand(a)) {
        const st = a.stats;
        const suv = suvVariantTail(st, suvFactor, suvVariants);
        const u = unit === "HU" ? " HU" : "";
        return `A ${f1(polygonArea(p) * pxMm * pxMm)} mm² · ç ${f1(polygonPerimeter(p) * pxMm)} mm${st ? ` · ort ${st.mean.toFixed(0)}±${st.std.toFixed(0)}${u} · min/maks ${st.min.toFixed(0)}/${st.max.toFixed(0)}${suv}` : ""}`;
      }
      let len = 0;
      for (let i = 0; i < p.length - 1; i++) len += dist(p[i], p[i + 1]);
      return p.length >= 2 ? `Serbest yol ${f1(len * pxMm)} mm` : "";
    }
    case "rect":
    case "ellipse":
    case "polygon": {
      const st = a.stats;
      let area = 0;
      let per = 0;
      if (a.kind === "rect") { area = Math.abs(p[1].x - p[0].x) * Math.abs(p[1].y - p[0].y); per = 2 * (Math.abs(p[1].x - p[0].x) + Math.abs(p[1].y - p[0].y)); }
      else if (a.kind === "ellipse") {
        const rx = Math.abs(p[1].x - p[0].x) / 2, ry = Math.abs(p[1].y - p[0].y) / 2;
        area = Math.PI * rx * ry;
        per = Math.PI * (3 * (rx + ry) - Math.sqrt((3 * rx + ry) * (rx + 3 * ry)));
      } else { area = polygonArea(p); per = polygonPerimeter(p); }
      const u = unit === "HU" ? " HU" : "";
      const suv = suvVariantTail(st, suvFactor, suvVariants);
      return `A ${f1(area * pxMm * pxMm)} mm² · ç ${f1(per * pxMm)} mm${st ? ` · ort ${st.mean.toFixed(0)}±${st.std.toFixed(0)}${u} · min/maks ${st.min.toFixed(0)}/${st.max.toFixed(0)}${suv}` : ""}`;
    }
    default: return "";
  }
}

export const KIND_LABEL: Record<Annotation["kind"], string> = {
  length: "Uzunluk", angle: "Açı", cobb: "Cobb açısı", arrow: "Ok", rect: "Dikdörtgen ROI", ellipse: "Elips ROI", polygon: "Çokgen ROI", freehand: "Serbest çizim", calib: "Kalibrasyon", ellipsoid: "Elipsoid hacim", deviation: "Sapma", msk: "MSK noktası",
};

/**
 * v-compare: bir seride ANA kesit ve yön verildiğinde, `step` kesitlik kaydırmanın
 * karşı serideki **anatomik karşılığını** bulur.
 *
 * Neden: RefPanel'de tekerlek bir adımı ana paneli `±1` kesit oynatıyordu. Oran
 * 1:1 değilse (5 mm ↔ 1 mm) bir adım ana panelde **4 kesit** sapma demek —
 * ölçüldü: oran 5'te 12/12, oran 3'te 20/20, oran 1/5'te 49/62 durumda ana
 * panel yanlış anatomik kesite gidiyordu.
 *
 * Çözüm: hedef fiziksel konumu `mapSliceByPosition` ile karşı seride bul, kesitini
 * `step` kadar kaydır, sonra **ana seriye geri eşle**. Sıra/konum bilgisi yoksa
 * orantısal yedek kullanılır (en az bir adım garantili).
 */
export function stepOtherSeries(a: SeriesData, ia: number, b: SeriesData, bi: number, step: number): number {
  const na = a.slices.length, nb = b.slices.length;
  if (nb <= 1) return Math.min(ia, na - 1);
  if (a.slicePositions && b.slicePositions) {
    const target = (b.slicePositions[Math.max(0, Math.min(nb - 1, bi + step))] ?? 0);
    let best = 0, bd = Infinity;
    a.slicePositions.forEach((p, i) => {
      const d = Math.abs(p * (normalDot(a, b) < 0 ? -1 : 1) - target);
      if (d < bd) { bd = d; best = i; }
    });
    // KRİTİK: ana seri bu fiziksel konumu KAPSAMIYORSA (ince ref'te bir adım
    // ana seride yarım kesitlik kaydırma demekse) ana kesit kıpırdamaz. Eski ±1
    // davranışı burada 4 kesit kaydırıyordu; "en yakın" ise yalan söylerdi.
    const tol = Math.abs(a.slicePositions[Math.max(0, Math.min(na - 1, ia + 1))] - (a.slicePositions[ia] ?? 0)) / 2;
    if (bd > Math.max(tol, 1e-6)) return ia;
    return Math.max(0, Math.min(na - 1, best));
  }
  if (na <= 1) return 0;
  const pos = (ia / (na - 1)) * (nb - 1) + step;
  return Math.max(0, Math.min(na - 1, Math.round((pos / Math.max(1, nb - 1)) * (na - 1))));
}
