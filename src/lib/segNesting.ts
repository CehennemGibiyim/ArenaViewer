/**
 * Kontur iç içeliği (nesting) — c-seg-rtstruct'ın "delik içinde ada" kısmı.
 *
 * Neden ayrı modül: RTSTRUCT'ta bir ROI'nin kesiti birden çok CLOSED_PLANAR
 * konturla temsil edilir ve iç içelik **sıra/derinlik** ile anlam kazanır
 * (even-odd kuralı). Dış sınır (derinlik 0) → delik (1) → delik içinde ada (2)
 * → o adanın deliği (3)… Bu modül her konturun derinliğini ve ebeveynini
 * hesaplar; yazıcı **ebeveyni çocuktan önce** yazar.
 *
 * Sınır: derinlik, bir konturun köşesinin diğer konturların içinde olup
 * olmadığına (even-odd ışın izleme) göre bulunur. Kendi kendini kesen
 * (self-intersecting) konturlar için sonuç tanımsızdır — maske izlemesi
 * (Moore komşuluk) kendi kendini kesmeyen sınır üretir.
 */

export interface ContourPoint {
  x: number;
  y: number;
}

export interface ContourNode {
  /** Giriş dizisindeki sıra. */
  index: number;
  /** 0 = dış sınır, 1 = delik, 2 = delik içinde ada, … */
  depth: number;
  /** Hemen kapsayan konturun `index`'i (en dışta `null`). */
  parent: number | null;
  /** Poligon alanı (piksel²). */
  area: number;
  /** Delik konturu mu (tek derinlik = delik, çift = katı/ada). */
  hole: boolean;
  points: ContourPoint[];
}

/** Kapalı poligon alanı (mutlak değer). */
export function polygonArea(points: readonly ContourPoint[]): number {
  if (points.length < 3) return 0;
  let a = 0;
  for (let i = 0; i < points.length; i++) {
    const p = points[i];
    const q = points[(i + 1) % points.length];
    a += p.x * q.y - q.x * p.y;
  }
  return Math.abs(a) / 2;
}

/**
 * Nokta poligonun **içinde** mi? (even-odd ışın izleme; sınır üzerindeki
 * noktalar "içeride" sayılmaz — maske izlemesi köşeleri sınıra koymaz).
 */
export function pointInPolygon(p: ContourPoint, poly: readonly ContourPoint[]): boolean {
  if (poly.length < 3) return false;
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i];
    const b = poly[j];
    const intersects = a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x;
    if (intersects) inside = !inside;
  }
  return inside;
}

/**
 * Konturları derinlik/ebeveyn bilgisiyle sarmalar.
 *
 * Derinlik = noktayı **kapsayan** diğer konturların sayısı. Bu, dış sınır →
 * delik → ada → delik zincirini doğal olarak verir.
 */
export function contourHierarchy(polys: readonly ContourPoint[][]): ContourNode[] {
  return polys.map((points, index) => {
    const probe = points[0] ?? { x: -1, y: -1 };
    const enclosing: { index: number; area: number }[] = [];
    polys.forEach((other, oi) => {
      if (oi === index || other.length < 3) return;
      if (pointInPolygon(probe, other)) enclosing.push({ index: oi, area: polygonArea(other) });
    });
    // En küçük kapsayan = doğrudan ebeveyn (en dar çerçeve).
    enclosing.sort((a, b) => a.area - b.area);
    const depth = enclosing.length;
    return {
      index,
      depth,
      parent: enclosing[0]?.index ?? null,
      area: polygonArea(points),
      hole: depth % 2 === 1,
      points: [...points],
    };
  });
}

/**
 * Konturları yazım sırasına dizer: **ebeveyn önce**, aynı derinlikte büyük
 * alan önce. RTSTRUCT okuyucuları iç içeliği bu sırayla daha güvenilir çözer.
 */
export function orderContoursByDepth(nodes: readonly ContourNode[]): ContourNode[] {
  return [...nodes].sort((a, b) => (a.depth !== b.depth ? a.depth - b.depth : b.area - a.area || a.index - b.index));
}

/**
 * Bir kesitteki en derin iç içelik seviyesi (1 = düz maske, 2 = delikli,
 * 3 = delik içinde ada…). Editörde "iç içe düzey" göstergesi için.
 */
export function nestingLevels(polys: readonly ContourPoint[][]): number {
  if (!polys.length) return 0;
  return Math.max(...contourHierarchy(polys).map((n) => n.depth)) + 1;
}

/** Editör yardımcısı: kontur listesi → `{ depth, hole }` özeti. */
export function contourSummary(nodes: readonly ContourNode[]): { total: number; holes: number; levels: number } {
  return {
    total: nodes.length,
    holes: nodes.filter((n) => n.hole).length,
    levels: nodes.length ? Math.max(...nodes.map((n) => n.depth)) + 1 : 0,
  };
}
