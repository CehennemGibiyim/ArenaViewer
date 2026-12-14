import { NextRequest, NextResponse } from "next/server";
import { authorize } from "@/lib/server/auth";
import { audit } from "@/lib/server/audit";
import { selectAif, type Curve } from "@/lib/ctp";
import { perfusionFromRegions, perfusionText, type RegionCurve } from "@/lib/perfusionSeries";

export const dynamic = "force-dynamic";

const MAX_REGIONS = 24;
const MIN_SAMPLES = 4;
const MAX_SAMPLES = 120;

interface RawRegion { label?: unknown; voxels?: unknown; curve?: { t?: unknown; v?: unknown } | null }

const parseCurve = (raw: unknown): Curve | null => {
  const c = raw as { t?: unknown; v?: unknown } | null;
  if (!Array.isArray(c?.t) || !Array.isArray(c?.v)) return null;
  const t = c.t.map(Number);
  const v = c.v.map(Number);
  if (t.length !== v.length || t.length < MIN_SAMPLES || t.length > MAX_SAMPLES) return null;
  if (t.some((x) => !Number.isFinite(x)) || v.some((x) => !Number.isFinite(x))) return null;
  for (let i = 1; i < t.length; i++) if (t[i] <= t[i - 1]) return null;
  return { t, v };
};

/**
 * Bölge eğrilerinden sunucu tarafı CTP özeti (a-stroke).
 *
 * İstemci 4D seri göndermez (boyut/gizlilik); bölge eğrileri ve **voksel
 * sayıları** gönderilir. Sunucu AIF'i otomatik seçer, kesilmiş SVD dekonvolüsyonu
 * uygular, eşikli hacimleri hesaplar ve `stroke.perfusion` denetimi yazar.
 *
 * Sınır: değerler rölatif; voksel geometrisi verilmezse hacim 0 döner ve not
 * bunu yazar. Bu uç tanı koymaz.
 */
export async function POST(req: NextRequest) {
  const a = await authorize(req, ["radyolog", "yonetici"]);
  if ("error" in a) return a.error;
  const body = (await req.json().catch(() => null)) as {
    regions?: unknown; pixelSpacingMm?: unknown; sliceThicknessMm?: unknown;
    coreRelCbf?: unknown; penumbraTmaxSec?: unknown;
  } | null;
  if (!Array.isArray(body?.regions)) return NextResponse.json({ error: "regions dizisi gerekli" }, { status: 400 });
  if (!body.regions.length || body.regions.length > MAX_REGIONS) {
    return NextResponse.json({ error: `Bölge sayısı 1–${MAX_REGIONS} olmalı` }, { status: 400 });
  }
  const regions: RegionCurve[] = [];
  for (const [i, raw] of (body.regions as RawRegion[]).entries()) {
    const curve = parseCurve(raw?.curve);
    if (!curve) return NextResponse.json({ error: `Bölge ${i + 1}: eğri geçersiz (${MIN_SAMPLES}–${MAX_SAMPLES} örnek, artan zaman).` }, { status: 400 });
    const label = typeof raw?.label === "string" && raw.label.trim() ? raw.label.trim().slice(0, 40) : `#${i + 1}`;
    const voxels = Number(raw?.voxels);
    if (!Number.isFinite(voxels) || voxels < 0 || voxels > 5_000_000) return NextResponse.json({ error: `Bölge ${i + 1}: voksel sayısı geçersiz` }, { status: 400 });
    regions.push({ label, curve, voxels: Math.round(voxels) });
  }
  if (regions.length < 2) {
    return NextResponse.json({ error: "En az iki bölge gerekir (biri AIF/referans olur)." }, { status: 400 });
  }

  const aifIndex = selectAif(regions.map((r) => r.curve));
  if (aifIndex < 0) return NextResponse.json({ error: "AIF adayı bulunamadı; eğriler kontrast gelişi içermiyor." }, { status: 409 });
  const aif = regions[aifIndex].curve;
  const tissue = regions.filter((_, i) => i !== aifIndex);

  const px = Array.isArray(body?.pixelSpacingMm) ? body.pixelSpacingMm.map(Number) : null;
  const sx = px && px.length === 2 && px.every((x) => Number.isFinite(x) && x > 0) ? px[0] : undefined;
  const sy = sx !== undefined ? px![1] : undefined;
  const slice = Number(body?.sliceThicknessMm);
  const core = Number(body?.coreRelCbf);
  const tmax = Number(body?.penumbraTmaxSec);

  const summary = perfusionFromRegions(tissue, aif, {
    ...(sx !== undefined && sy !== undefined ? { pixelSpacingMm: [sx, sy] as [number, number] } : {}),
    ...(Number.isFinite(slice) && slice > 0 ? { sliceThicknessMm: slice } : {}),
    ...(Number.isFinite(core) && core > 0 && core < 1 ? { coreRelCbf: core } : {}),
    ...(Number.isFinite(tmax) && tmax > 0 && tmax < 60 ? { penumbraTmaxSec: tmax } : {}),
  });
  if (!summary) return NextResponse.json({ error: "Özet üretilemedi: doku referansı yok veya geçersiz." }, { status: 400 });

  const text = perfusionText(summary);
  await audit(a.user, "stroke.perfusion", "report_score", "ctp", {
    regionCount: tissue.length,
    aifRegion: regions[aifIndex].label,
    coreMl: Number(summary.coreMl.toFixed(1)),
    penumbraMl: Number(summary.penumbraMl.toFixed(1)),
    mismatchRatio: summary.mismatchRatio === null ? null : Number(summary.mismatchRatio.toFixed(2)),
    thresholds: summary.thresholds,
    geometry: summary.voxelVolumeMl > 0,
  });
  return NextResponse.json({
    ok: true,
    aif: { index: aifIndex, label: regions[aifIndex].label },
    summary,
    text,
    note: "Rölatif dekonvolüsyon; hacimler yalnız voksel geometrisi verildiyse mL'dir. Tanı/tedavi kararı hekime aittir.",
  });
}
