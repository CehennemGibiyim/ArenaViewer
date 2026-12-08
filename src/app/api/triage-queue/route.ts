import { NextRequest, NextResponse } from "next/server";
import { and, desc, eq, ne } from "drizzle-orm";
import { db } from "@/db";
import { studies, users } from "@/db/schema";
import { authorize } from "@/lib/server/auth";
import { ensureStudyIndicationColumn, mapStudyRow } from "@/lib/server/studyRepo";
import { sql } from "drizzle-orm";
import { scopeForUser, studyOrgCondition } from "@/lib/server/tenantRepo";
import { enterTenantScope } from "@/lib/server/tenantContext";
import { loadTriagePolicy } from "@/lib/server/triagePolicyRepo";
import { triagePolicyNote } from "@/lib/triagePolicy";

export const dynamic = "force-dynamic";
const LIMIT = 500;

/** Araştırma amaçlı sıra: mevcut çalışma skoru, iş durumu ve son rapor durumu. */
export async function GET(req: NextRequest) {
  const auth = await authorize(req);
  if ("error" in auth) return auth.error;
  // Kurum izolasyonu: kuyruk da etkin kurumla sınırlı (liste ile tutarlı).
  const scope = scopeForUser(auth.user);
  enterTenantScope(scope); // istek boyunca kapsam bağlantıya bildirilir (RLS hazırlığı)
  // Eşikler **kurum politikasından** gelir; istemci aynı politika ile gruplar.
  const { policy, source, invalid } = await loadTriagePolicy(auth.user.org);
  const policyBlock = {
    policy, source, canEdit: ["yonetici", "radyolog"].includes(auth.user.role),
    note: triagePolicyNote(policy, source),
    ...(invalid ? { invalid } : {}),
  };
  if (scope.mode === "yok") {
    return NextResponse.json({ items: [], truncated: false, policy: policyBlock }, { headers: { "Cache-Control": "no-store" } });
  }
  // Eski kurulumda `indication` kolonu yoksa seçimden önce eklenir (yetki yoksa geçilir).
  await ensureStudyIndicationColumn().catch(() => false);
  const orgCond = studyOrgCondition(scope);
  // Filtre ve sıralama limitten önce uygulanır; onaylı iş durumu kuyruk dışıdır.
  const notApproved = ne(studies.workStatus, "onayli");
  const rows = await db.select({ s: studies, assignedName: users.fullName })
    .from(studies).leftJoin(users, eq(users.id, studies.assignedTo))
    .where(orgCond ? and(notApproved, orgCond) : notApproved)
    .orderBy(desc(studies.triageScore), desc(studies.updatedAt), desc(studies.id))
    .limit(LIMIT + 1);
  const latest = await db.execute(sql`select distinct on (study_id) study_id, status from reports order by study_id, id desc`);
  const statuses = new Map((latest.rows as { study_id: number; status: string }[]).map(r => [r.study_id, r.status]));
  return NextResponse.json({
    items: rows.slice(0, LIMIT).map(r => mapStudyRow(r.s, r.assignedName, statuses.get(r.s.id) ?? null)),
    truncated: rows.length > LIMIT,
    // Sıralama sunucuda skora göre; gruplama eşikleri istemciye **aynı** politikayla verilir.
    policy: policyBlock,
  }, { headers: { "Cache-Control": "no-store" } });
}
