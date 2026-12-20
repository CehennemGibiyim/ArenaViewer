import { NextRequest, NextResponse } from "next/server";
import { authorize } from "@/lib/server/auth";
import { audit } from "@/lib/server/audit";
import { aspectsAssessment } from "@/lib/stroke";
import { parseAspectsInput } from "@/lib/aspectsInput";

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
  const input = parseAspectsInput(await req.json().catch(() => null));
  if (!input) return NextResponse.json({ error: "Geçerli abnormal ve assessed bölge listeleri gerekli" }, { status: 400 });
  const result = aspectsAssessment(input.abnormal, input.assessed);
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
