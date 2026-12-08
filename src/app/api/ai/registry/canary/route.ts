import { NextRequest, NextResponse } from "next/server";
import { authorize } from "@/lib/server/auth";
import { audit } from "@/lib/server/audit";
import { evaluateCanary, type CanaryArm } from "@/lib/modelRollback";

export const dynamic = "force-dynamic";

interface Body {
  baseline?: CanaryArm;
  canary?: CanaryArm;
  thresholds?: { minCanaryN?: number; minPromoteN?: number; margin?: number; maxEceIncrease?: number };
}

/**
 * Kanarya değerlendirmesi (a-modelops).
 *
 * POST /api/ai/registry/canary — iki sürümün hekim onay oranlarını (ve varsa ECE)
 * karşılaştırır, `terfi | bekle | geri-al` kararını gerekçesiyle döndürür.
 * **Trafiği değiştirmez**; karar denetime yazılır, uygulama insan onayındadır.
 */
export async function POST(req: NextRequest) {
  const a = await authorize(req, ["yonetici"]);
  if ("error" in a) return a.error;
  const b = (await req.json().catch(() => null)) as Body | null;
  if (!b?.baseline || !b?.canary) {
    return NextResponse.json({ error: "baseline ve canary sayıları gerekli (n, approved)." }, { status: 400 });
  }
  const result = evaluateCanary(b.baseline, b.canary, b.thresholds ?? {});
  if (!result.valid) return NextResponse.json({ ...result, error: result.reasons[0] }, { status: 400 });

  await audit(a.user, "model.canary_check", "model", "", {
    decision: result.decision,
    baseline: { n: b.baseline.n, approved: b.baseline.approved },
    canary: { n: b.canary.n, approved: b.canary.approved },
    delta: result.delta === null ? null : Number(result.delta.toFixed(4)),
    ci: result.ci95 ? [Number(result.ci95.lo.toFixed(4)), Number(result.ci95.hi.toFixed(4))] : null,
  });

  return NextResponse.json(result, { headers: { "Cache-Control": "no-store" } });
}
