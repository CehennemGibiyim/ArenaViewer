import { NextRequest, NextResponse } from "next/server";
import { authorize } from "@/lib/server/auth";
import { enterTenantScope } from "@/lib/server/tenantContext";
import { scopeForUser } from "@/lib/server/tenantRepo";
import { cohortSummary, normalizeCohortDefinition } from "@/lib/cohort";
import { computeCohortStats } from "@/lib/cohortStats";
import { queryCohort } from "@/lib/server/cohortRepo";

export const dynamic = "force-dynamic";
const noStore = { "Cache-Control": "no-store" } as const;

/**
 * Kohort önizlemesi (kaydetmeden). Kurum kapsamı zorunludur; hasta adı/numarası
 * dönmez, yalnız de-identified manifest satırları.
 */
export async function POST(req: NextRequest) {
  const a = await authorize(req);
  if ("error" in a) return a.error;
  const b = (await req.json().catch(() => ({}))) as { definition?: unknown };
  const def = normalizeCohortDefinition(b.definition);
  if (!def.ok) return NextResponse.json({ error: def.error }, { status: 400, headers: noStore });
  const scope = scopeForUser(a.user);
  enterTenantScope(scope);
  if (scope.mode === "yok") return NextResponse.json({ ok: true, count: 0, truncated: false, rows: [], summary: cohortSummary(def.definition) }, { headers: noStore });
  const r = await queryCohort(def.definition, scope);
  // İstatistikler tam koleksiyonda (kırpma öncesi) hesaplanır; satır örneği yalnız ilk 50.
  const stats = computeCohortStats(r.rows, r.truncated);
  // Önizleme yükü sınırlıdır: sayaç tam, satır örneği ilk 50. Dışa aktarım ayrı uçtan akışlıdır.
  return NextResponse.json(
    { ok: true, ...r, rows: r.rows.slice(0, 50), summary: cohortSummary(def.definition), stats },
    { headers: noStore },
  );
}
