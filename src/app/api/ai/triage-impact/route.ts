import { NextRequest, NextResponse } from "next/server";
import { and, desc, ne, sql, type SQL } from "drizzle-orm";
import { db } from "@/db";
import { studies } from "@/db/schema";
import { authorize } from "@/lib/server/auth";
import { scopeForUser, studyOrgCondition } from "@/lib/server/tenantRepo";
import { enterTenantScope } from "@/lib/server/tenantContext";
import { loadTriagePolicy } from "@/lib/server/triagePolicyRepo";
import { parseTriagePolicy, type TriagePolicy } from "@/lib/triagePolicy";
import { computeThresholdImpact, type ThresholdImpactReport } from "@/lib/triageDecision";

export const dynamic = "force-dynamic";

/**
 * Eşik değişikliği geri dönük etki raporu (a-triage).
 *
 *  GET /api/ai/triage-impact?oldKritik=&oldYuksek=&newKritik=&newYuksek=
 *
 * Eşikleri doğrudan query parametresinden alır (kurum politikası reading
 * gerekli değil — kullanıcı farklı eşik kombinasyonu denemek ister).
 * Geçmiş oranlar **yeniden etiketlenmez**: yalnızca rapor üretilir,
 * kayıt değişmez. Denetim yazılmazlar (önizleme aracı).
 *
 * Geçersiz eşik → 400 hata metni. `old*` verilmezse mevcut kurum politikası
 * kullanılır (o zaman `source` bildirilir).
 */
export async function GET(req: NextRequest) {
  const a = await authorize(req);
  if ("error" in a) return a.error;
  const scope = scopeForUser(a.user);
  enterTenantScope(scope);

  const s = req.nextUrl.searchParams;
  const numParam = (key: string): number | null => {
    const v = s.get(key);
    if (v === null || v === "") return null;
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  };

  // Eski eşikler: yoksa mevcut kurum politikası.
  const oldKritik = numParam("oldKritik");
  const oldYuksek = numParam("oldYuksek");
  let oldPolicy: TriagePolicy;
  let oldSource: "kurum" | "parametrik" = "kurum";
  if (oldKritik !== null && oldYuksek !== null) {
    const oldParsed = parseTriagePolicy({ kritik: oldKritik, yuksek: oldYuksek });
    if (!oldParsed.ok) {
      return NextResponse.json({ error: oldParsed.error }, { status: 400 });
    }
    oldPolicy = oldParsed.policy;
    oldSource = "parametrik";
  } else {
    oldPolicy = (await loadTriagePolicy(a.user.org)).policy;
  }

  // Yeni eşikler zorunlu.
  const newKritik = numParam("newKritik");
  const newYuksek = numParam("newYuksek");
  const newParsed = parseTriagePolicy(
    newKritik !== null && newYuksek !== null ? { kritik: newKritik, yuksek: newYuksek } : undefined
  );
  if (!newParsed || !newParsed.ok) {
    return NextResponse.json(
      { error: newParsed && !newParsed.ok ? newParsed.error : "Yeni eşikler gerekli (newKritik, newYuksek)" },
      { status: 400 }
    );
  }

  // Triyaj skorlu çalışmaları çek (kuyruk dışı — onaylı çalışmalar değerlendirilmez).
  const orgCond = studyOrgCondition(scope);
  const cond: SQL | undefined = orgCond ? and(ne(studies.workStatus, "onayli"), orgCond) : ne(studies.workStatus, "onayli");
  const rows = await db
    .select({
      id: studies.id,
      studyUid: studies.studyUid,
      triageLevel: studies.triageLevel,
      triageScore: studies.triageScore,
      aiEngine: studies.aiEngine,
    })
    .from(studies)
    .where(cond)
    .orderBy(desc(studies.triageScore))
    .limit(2000);

  const report: ThresholdImpactReport = computeThresholdImpact(rows, oldPolicy, newParsed.policy);
  return NextResponse.json(
    { ...report, oldPolicySource: oldSource },
    { headers: { "Cache-Control": "no-store" } }
  );
}
