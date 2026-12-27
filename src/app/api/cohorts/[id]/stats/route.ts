import { NextRequest, NextResponse } from "next/server";
import { authorize } from "@/lib/server/auth";
import { enterTenantScope } from "@/lib/server/tenantContext";
import { scopeForUser } from "@/lib/server/tenantRepo";
import { getCohort, queryCohort } from "@/lib/server/cohortRepo";
import { computeCohortStats } from "@/lib/cohortStats";
import { audit } from "@/lib/server/audit";

export const dynamic = "force-dynamic";
const noStore = { "Cache-Control": "no-store" } as const;

/**
 * Kayıtlı kohort istatistikleri (h-cohort kademesi).
 *
 * Kohort süzgeciyle eşleşen çalışmaların anlık özeti — modalite, bölge,
 * durum, rapor durumu dağılımları, kesit ve triyaj özeti, tarih aralığı.
 * Yalnızca de-identified manifest satırları üzerinden üretilir; hasta adı/
 * numarası dönmez. Sınırlı koleksiyonda (COHORT_MAX_ROWS) hesaplanır; üst
 * sınır aşıldıysa `truncated` bildirilir.
 */
export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const a = await authorize(req);
  if ("error" in a) return a.error;
  const id = Number((await params).id);
  if (!Number.isInteger(id) || id <= 0) return NextResponse.json({ error: "Geçersiz kohort" }, { status: 400, headers: noStore });
  const scope = scopeForUser(a.user);
  enterTenantScope(scope);
  const cohort = await getCohort(id, scope);
  if (!cohort) return NextResponse.json({ error: "Kohort bulunamadı" }, { status: 404, headers: noStore });
  const r = await queryCohort(cohort.definition, scope);
  const stats = computeCohortStats(r.rows, r.truncated);
  await audit(a.user, "cohort.stats", "cohort", id, {
    name: cohort.name, count: stats.total, truncated: stats.truncated,
  });
  return NextResponse.json({ ok: true, stats }, { headers: noStore });
}
