/**
 * Nodül ölçüm ve büyüme özeti. Otomatik Lung-RADS kategorisi güvenlik
 * incelemesi nedeniyle devre dışıdır; bu klinik doğrulama değildir.
 */
export type NoduleKind = "solid" | "partsolid" | "ggn";
export type NoduleStatus = "baseline" | "new" | "growing" | "stable" | "unknown";

export interface NodulePoint { date: string; diameterMm: number; solidMm?: number; note?: string; slice?: number }
export interface NoduleTrack { id: string; label: string; location: string; kind: NoduleKind; points: NodulePoint[] }

export const KIND_LABEL: Record<NoduleKind, string> = { solid: "Solid", partsolid: "Kısmen solid", ggn: "Buzlu cam" };

/** Eski çağrılar sessizce kategori üretmesin; klinik bağlam doğrulanmadı. */
export function lungRadsCategory(_kind: NoduleKind, _status: NoduleStatus, _diameterMm: number, _solidMm?: number): null {
  return null;
}

const DAY = 86400000;
export const daysBetween = (a: string, b: string) => (new Date(b).getTime() - new Date(a).getTime()) / DAY;

export interface TrackSummary {
  status: NoduleStatus;
  latest: NodulePoint;
  first: NodulePoint;
  growthMm: number;
  growth12mMm: number | null;   // son 12 ay içindeki en eski ölçüme göre değişim
  vdtDays: number | null;       // hacim ikilenme süresi (küre varsayımı); büyüme yoksa null
  category: null;
}

/** Zaman sıralı ölçüm farkı özeti; karşılaştırma yoksa durum bilinmez. Klinik stabilite/ilerleme kararı değildir. */
export function summarize(t: NoduleTrack, newlyAppeared = false): TrackSummary | null {
  const pts = [...t.points].sort((a, b) => a.date.localeCompare(b.date));
  if (pts.length === 0) return null;
  const first = pts[0], latest = pts[pts.length - 1];
  const validDiameter = (x: number) => Number.isFinite(x) && x > 0;
  const within = pts.filter((p) => {
    const days = daysBetween(p.date, latest.date);
    return p !== latest && Number.isFinite(days) && days > 0 && days <= 366 && validDiameter(p.diameterMm);
  });
  const ref = within.length ? within[0] : null;
  const growth12 = ref && validDiameter(latest.diameterMm) ? latest.diameterMm - ref.diameterMm : null;
  const status: NoduleStatus = pts.length === 1 ? (newlyAppeared ? "new" : "baseline") : growth12 === null ? "unknown" : growth12 > 1.5 ? "growing" : "stable";
  const prev = pts.length > 1 ? pts[pts.length - 2] : null;
  let vdt: number | null = null;
  if (prev && validDiameter(prev.diameterMm) && validDiameter(latest.diameterMm)) {
    const dt = daysBetween(prev.date, latest.date);
    const r = latest.diameterMm / prev.diameterMm;
    if (Number.isFinite(dt) && dt > 0 && r > 1.0001) {
      const estimate = (dt * Math.LN2) / (3 * Math.log(r));
      if (Number.isFinite(estimate)) vdt = estimate;
    }
  }
  return { status, latest, first, growthMm: latest.diameterMm - first.diameterMm, growth12mMm: growth12, vdtDays: vdt, category: lungRadsCategory(t.kind, status, latest.diameterMm, latest.solidMm ?? 0) };
}

export const csvOf = (tracks: NoduleTrack[]) =>
  ["nodul;konum;tur;tarih;cap_mm;solid_mm;not", ...tracks.flatMap((t) => [...t.points].sort((a, b) => a.date.localeCompare(b.date)).map((p) => [t.label, t.location, KIND_LABEL[t.kind], p.date, p.diameterMm, p.solidMm ?? "", (p.note ?? "").replace(/[;\n]/g, " ")].join(";")))].join("\n");
