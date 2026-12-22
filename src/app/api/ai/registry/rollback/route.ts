import { NextRequest, NextResponse } from "next/server";
import { asc, eq } from "drizzle-orm";
import { db } from "@/db";
import { aiModelRegistry } from "@/db/schema";
import { audit } from "@/lib/server/audit";
import { cronAuth } from "@/lib/server/cronAuth";
import { withTenantScope } from "@/lib/server/tenantContext";
import { systemTenantScope } from "@/lib/tenant";
import { loadReportOutcomes, loadRunsForTask } from "@/lib/server/modelServingRepo";
import { evaluateCanary, type CanaryThresholds } from "@/lib/modelRollback";
import {
  aggregateRuns, armOf, autoRollbackPolicy, canaryPairing, describeEvaluation, rollbackPatch,
  taskCandidates,
} from "@/lib/modelServing";
import type { ModelStage, RegistryEntry } from "@/lib/modelRegistry";

export const dynamic = "force-dynamic";

const noStore = { "Cache-Control": "no-store" } as const;
const MAX_TASKS = 20;

const toEntry = (r: typeof aiModelRegistry.$inferSelect): RegistryEntry => ({
  id: r.id,
  name: r.name,
  version: r.version,
  modality: r.modality,
  task: r.task,
  stage: (r.stage as ModelStage) ?? "aday",
  trafficPercent: r.trafficPercent,
  fingerprint: r.fingerprint,
  notes: r.notes,
  updatedAt: r.updatedAt?.toISOString(),
});

interface Body {
  task?: string;
  dryRun?: boolean;
  thresholds?: CanaryThresholds;
}

/**
 * Otomatik geri alma değerlendirmesi (a-modelops).
 *
 * POST /api/ai/registry/rollback
 *  - Kimlik: `Bearer CRON_SECRET` **ya da** yönetici oturumu (`server/cronAuth`).
 *  - Gövde: `{ task?, dryRun?, thresholds? }`; `dryRun:true` hiçbir kaydı
 *    değiştirmez (varsayılan **kuru**; uygulamak için açıkça `dryRun:false`).
 *  - Veri: `ai_model_runs` koşuları + çalışmanın **son rapor durumu**. Onay =
 *    rapor `onaylandi`; raporu olmayan koşu onaysız sayılır.
 *  - Karar: `evaluateCanary` (Wilson/Newcombe; n<50'de karar yok). Yalnız
 *    `geri-al` **uygulanır**: kanarya sürümünün trafiği 0'a çekilir, aşaması
 *    `aday`a iner, gerekçe nota eklenir, `model.auto_rollback` denetime yazılır.
 *  - **Terfi otomatik değildir** (politika `minPromoteN` erişilemez kılar).
 *
 * DÜRÜST SINIR: onay oranı klinik doğruluk değildir; vaka karışımı düzeltmesi
 * yoktur; kayıt defteri ve bu uç **platform geneli**dir (kurum bazlı değil) —
 * bu yüzden uç yalnız yönetici/Bearer ile açılır.
 */
export async function POST(req: NextRequest) {
  const gate = await cronAuth(req, ["yonetici"]);
  if (!gate.ok) return NextResponse.json({ error: gate.error }, { status: gate.status });

  const body = (await req.json().catch(() => ({}))) as Body;
  const dryRun = body.dryRun !== false; // varsayılan kuru
  const policy = autoRollbackPolicy(body.thresholds ?? {});
  const requested = (body.task ?? "").trim();

  const rows = await db.select().from(aiModelRegistry).orderBy(asc(aiModelRegistry.name)).limit(500);
  const entries = rows.map(toEntry);
  const tasks = requested ? [requested] : taskCandidates(entries).slice(0, MAX_TASKS);

  const results: Array<Record<string, unknown>> = [];
  for (const task of tasks) {
    const pairing = canaryPairing(entries, task);
    if (!pairing) {
      results.push({ task, applied: false, decision: null, note: "Aynı görevde iki aktif kol yok; değerlendirme yapılmadı." });
      continue;
    }
    const runs = await loadRunsForTask(task);
    const outcomes = await withTenantScope(systemTenantScope(), () => loadReportOutcomes(runs.map((r) => r.studyUid))); // platform geneli değerlendirme
    const stats = aggregateRuns(runs, (uid) => outcomes[uid]);
    const baseArm = armOf(stats, pairing.baseline);
    const canaryArm = armOf(stats, pairing.canary);
    const canaryResult = evaluateCanary(baseArm, canaryArm, policy);
    const patch = canaryResult.valid ? rollbackPatch(pairing.canary, canaryResult.decision, canaryResult.reasons, new Date().toISOString()) : null;

    let applied = false;
    if (patch && !dryRun) {
      // Trafik değişikliği ve aşama inişi tek güncellemede; denetim ayrı yazılır.
      const now = new Date();
      const updated = await db
        .update(aiModelRegistry)
        .set({ stage: patch.stage, trafficPercent: patch.trafficPercent, notes: patch.notes, updatedAt: now, updatedBy: gate.actor?.id ?? null })
        .where(eq(aiModelRegistry.id, pairing.canary.id ?? -1))
        .returning({ id: aiModelRegistry.id });
      applied = updated.length > 0;
      if (applied) {
        await audit(gate.actor, "model.auto_rollback", "ai_model", `${pairing.canary.name}@${pairing.canary.version}`, {
          task,
          from: { stage: pairing.canary.stage, trafficPercent: pairing.canary.trafficPercent },
          to: { stage: patch.stage, trafficPercent: patch.trafficPercent },
          baseline: { name: pairing.baseline.name, version: pairing.baseline.version, n: baseArm.n, approved: baseArm.approved },
          canary: { n: canaryArm.n, approved: canaryArm.approved },
          delta: canaryResult.delta === null ? null : Number(canaryResult.delta.toFixed(4)),
          ci: canaryResult.ci95 ? [Number(canaryResult.ci95.lo.toFixed(4)), Number(canaryResult.ci95.hi.toFixed(4))] : null,
          reasons: canaryResult.reasons.slice(0, 3),
        }).catch((e) => console.error("geri alma denetimi yazılamadı:", e));
      }
    }

    results.push({
      task,
      applied,
      dryRun,
      decision: canaryResult.valid ? canaryResult.decision : "bekle",
      valid: canaryResult.valid,
      baseline: { name: pairing.baseline.name, version: pairing.baseline.version, n: baseArm.n, approved: baseArm.approved, trafficPercent: pairing.baseline.trafficPercent },
      canary: { name: pairing.canary.name, version: pairing.canary.version, n: canaryArm.n, approved: canaryArm.approved, trafficPercent: pairing.canary.trafficPercent },
      delta: canaryResult.delta,
      ci95: canaryResult.ci95,
      reasons: canaryResult.reasons,
      note: canaryResult.note,
      summary: describeEvaluation({ task, baseline: pairing.baseline, canary: pairing.canary, base: baseArm, canaryArm, decision: canaryResult.valid ? canaryResult.decision : "bekle" }),
      plannedChange: patch ? { stage: patch.stage, trafficPercent: patch.trafficPercent } : null,
    });
  }

  const appliedCount = results.filter((r) => r.applied === true).length;
  return NextResponse.json({
    ok: true,
    dryRun,
    policy,
    evaluated: tasks.length,
    appliedCount,
    results,
    note: dryRun
      ? "Kuru çalıştırma: hiçbir kayıt değiştirilmedi. Uygulamak için {\"dryRun\": false} gönderin."
      : "Yalnız `geri-al` kararı uygulandı; terfi insan kararıdır. Onay oranı klinik doğruluk değildir ve vaka karışımı düzeltmesi yoktur.",
  }, { headers: noStore });
}
