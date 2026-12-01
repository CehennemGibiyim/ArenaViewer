import { NextRequest, NextResponse } from "next/server";
import { authorize } from "@/lib/server/auth";
import { audit } from "@/lib/server/audit";
import { aspectsAssessment, ASPECTS_REGIONS } from "@/lib/stroke";

export const dynamic = "force-dynamic";

/**
 * ASPECTS değerlendirmesini sunucuda hesaplar ve denetime yazar (a-stroke).
 *
 * İstemci yalnız **işaretlenen bölgeleri** gönderir; skor kuraldan üretilir.
 * Değerlendirilmemiş bölge normal sayılmaz: tamamlanmamış işaretlemede skor
 * `null` döner ("kesinleşmedi"). Denetim kaydına skor, tamamlanma durumu ve
 * anormal bölgeler yazılır — hasta kimliği yazılmaz.
 */
export async function POST(req: NextRequest) {
  const a = await authorize(req, ["radyolog", "yonetici"]);
  if ("error" in a) return a.error;
  const body = (await req.json().catch(() => null)) as { abnormal?: unknown; assessed?: unknown } | null;
  const abnormal = Array.isArray(body?.abnormal) ? body.abnormal.filter((x): x is string => typeof x === "string").slice(0, 20) : null;
  if (!abnormal) return NextResponse.json({ error: "abnormal bölge listesi gerekli" }, { status: 400 });
  const assessed = Array.isArray(body?.assessed)
    ? body.assessed.filter((x): x is string => typeof x === "string").slice(0, 20)
    : ASPECTS_REGIONS;
  if (abnormal.some((x) => x.length > 32) || assessed.some((x) => x.length > 32)) {
    return NextResponse.json({ error: "Bölge adı çok uzun" }, { status: 400 });
  }

  const result = aspectsAssessment(abnormal, assessed);
  await audit(a.user, "stroke.aspects", "report_score", "aspects", {
    score: result.score,
    assessedScore: result.assessedScore,
    complete: result.complete,
    abnormalCount: result.abnormal.length,
    abnormal: result.abnormal,
    invalidCount: result.invalid.length,
  });
  return NextResponse.json({
    ok: true,
    assessment: result,
    note: "Skor kural tabanlıdır ve yalnızca işaretlenen bölgelerden hesaplanır; nihai yorum radyologa aittir.",
  });
}
