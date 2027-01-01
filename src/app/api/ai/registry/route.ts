import { NextRequest, NextResponse } from "next/server";
import { and, asc, eq } from "drizzle-orm";
import { db } from "@/db";
import { aiModelRegistry } from "@/db/schema";
import { authorize } from "@/lib/server/auth";
import { audit } from "@/lib/server/audit";
import { enterTenantScope } from "@/lib/server/tenantContext";
import { scopeForUser } from "@/lib/server/tenantRepo";
import {
  assignModel, registryIssues, stageChangeNote, stageSummary, validateEntry, visibleEntries,
  type ModelStage, type RegistryEntry,
} from "@/lib/modelRegistry";
import {
  approvalPolicy, approvalTtlHours, cleanQualityRef, describeChange, findDuplicate, requiresApproval, validateRequest,
  type ChangeDiff,
} from "@/lib/modelChangeApproval";
import { insertChangeRequest, listPendingChangeRequests } from "@/lib/server/modelApprovalRepo";
import { listRecentRuns } from "@/lib/server/modelServingRepo";
import { ensureModelRegistryOrg, insertRegistryEntry, resolveRegistryRow } from "@/lib/server/modelRegistryRepo";

export const dynamic = "force-dynamic";

const MAX_ROWS = 200;

const toEntry = (r: typeof aiModelRegistry.$inferSelect): RegistryEntry => ({
  id: r.id,
  org: r.org ?? "",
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

/**
 * Model kayıt defteri (a-modelops).
 *
 * GET  /api/ai/registry            → çağıranın **görünür** kayıtları (platform +
 *                                    kendi kurum kopyaları; kopya platformu gölgeler)
 * GET  /api/ai/registry?task=…&seed=… → deterministik A/B ataması (hangi model)
 * GET  /api/ai/registry?runs=1      → son çıkarım koşuları (yalnız yönetici; UID kısaltılır)
 * POST /api/ai/registry            → kayıt ekle/güncelle (yalnız yönetici, denetim izli);
 *                                    kurum bağlamı platform satırını değiştirmez, kopya yazar
 */
export async function GET(req: NextRequest) {
  const a = await authorize(req);
  if ("error" in a) return a.error;
  await ensureModelRegistryOrg();
  const rows = await db
    .select()
    .from(aiModelRegistry)
    .orderBy(asc(aiModelRegistry.task), asc(aiModelRegistry.name), asc(aiModelRegistry.version))
    .limit(MAX_ROWS);
  const entries = visibleEntries(rows.map(toEntry), a.user.org ?? "");
  const sp = req.nextUrl.searchParams;
  const seed = sp.get("seed");
  const task = sp.get("task") ?? "";
  const assignment = seed
    ? assignModel(entries, { seed, task: task || undefined })
    : null;
  // Koşu izleri yalnız yöneticiye; çalışma UID'si **kısaltılarak** döner.
  const wantRuns = sp.get("runs") === "1";
  const runs = wantRuns && a.user.role === "yonetici"
    ? (await listRecentRuns(Number(sp.get("limit")) || 10, a.user.org ?? "")).map((r) => ({
        id: r.id,
        task: r.task,
        model: `${r.modelName}@${r.modelVersion}`,
        bucket: r.bucket,
        engine: r.engine,
        org: r.org ?? "",
        studyUidShort: r.studyUid ? `${r.studyUid.slice(0, 8)}…` : "",
        at: new Date(r.createdAt).toISOString(),
      }))
    : null;
  return NextResponse.json({
    runs,
    entries,
    summary: stageSummary(entries),
    issues: registryIssues(entries),
    assignment: assignment
      ? { name: assignment.model?.name ?? null, version: assignment.model?.version ?? null, bucket: assignment.bucket, reason: assignment.reason }
      : null,
  });
}

interface Body {
  name?: string; version?: string; modality?: string; task?: string;
  stage?: string; trafficPercent?: number | string; fingerprint?: string; notes?: string;
  /** Yayına etki eden değişiklikte zorunlu gerekçe (dört göz talebi için). */
  reason?: string;
  /** Yayına etki eden değişiklikte zorunlu kalite dosyası referansı. */
  qualityRef?: string;
}

const num = (v: unknown) => (typeof v === "number" ? v : typeof v === "string" && v.trim() ? Number(v.replace(",", ".")) : NaN);

export async function POST(req: NextRequest) {
  const a = await authorize(req, ["yonetici"]);
  if ("error" in a) return a.error;
  enterTenantScope(scopeForUser(a.user)); // onay talepleri kurum satırıdır (RLS)
  const b = (await req.json().catch(() => null)) as Body | null;
  if (!b) return NextResponse.json({ error: "Eksik veri" }, { status: 400 });
  const stage = (b.stage ?? "aday") as ModelStage;
  const candidate: Partial<RegistryEntry> = {
    name: (b.name ?? "").trim().slice(0, 80),
    version: (b.version ?? "").trim().slice(0, 40),
    modality: (b.modality ?? "").trim().slice(0, 20),
    task: (b.task ?? "").trim().slice(0, 60),
    stage,
    trafficPercent: num(b.trafficPercent),
    fingerprint: (b.fingerprint ?? "").trim().slice(0, 200),
    notes: (b.notes ?? "").trim().slice(0, 500),
  };
  const issues = validateEntry(candidate);
  if (issues.length > 0) return NextResponse.json({ error: issues[0], issues }, { status: 400 });

  // Kurum kopyası çözümü: önce çağıranın kendi kopyası, yoksa platform kaydı.
  // Kurum bağlamı platform satırını doğrudan değiştirmez (aşağıda kopya yazılır).
  const org = (a.user.org ?? "").trim();
  const existing = await resolveRegistryRow(candidate.name!, candidate.version!, org);
  const mine = existing && (existing.org ?? "") === org ? existing : null;

  // Dört göz kuralı (a-modelops): aşama veya trafik payını değiştirmek tek
  // yöneticinin doğrudan yazabileceği bir alan değildir. `MODEL_CHANGE_APPROVAL=serbest`
  // ile eski davranışa dönülebilir. Not/modality/görev düzeltmeleri serbesttir.
  const currentState = existing
    ? { stage: ((existing.stage as ModelStage) ?? "aday") as ModelStage, trafficPercent: existing.trafficPercent }
    : { stage: "aday" as ModelStage, trafficPercent: 0 };
  if (approvalPolicy() === "zorunlu" && requiresApproval(currentState, { stage, trafficPercent: candidate.trafficPercent as number })) {
    const diff: ChangeDiff = {
      name: candidate.name!, version: candidate.version!, task: candidate.task ?? "",
      fromStage: currentState.stage, toStage: stage,
      fromTraffic: currentState.trafficPercent, toTraffic: candidate.trafficPercent as number,
      reason: (b.reason ?? "").trim(),
    };
    const issues = validateRequest({ ...diff, qualityRef: b.qualityRef });
    if (issues.length > 0) {
      return NextResponse.json({
        error: "Bu değişiklik ikinci yönetici onayı gerektirir; onay talebi için en az 10 karakterlik gerekçe ve kurum kalite dosyası referansı verin.",
        code: "onay-gerekli", issues, change: describeChange(diff),
      }, { status: 409 });
    }
    const pending = await listPendingChangeRequests(a.user.org ?? "");
    const duplicate = findDuplicate(pending, diff);
    if (duplicate) {
      return NextResponse.json({
        error: "Aynı değişiklik için bekleyen onay talebi var; ikinci yönetici onayı bekleniyor.",
        code: "onay-gerekli", request: duplicate, duplicate: true,
      }, { status: 409 });
    }
    const request = await insertChangeRequest(a.user.org ?? "", diff, { id: a.user.id, name: a.user.fullName || a.user.username }, approvalTtlHours(), cleanQualityRef(b.qualityRef));
    await audit(a.user, "model.change_request", "ai_model", `${diff.name}@${diff.version}`, {
      requestId: request.id, change: describeChange(diff), via: "registry-post", qualityRef: request.qualityRef,
      org: org || "(platform)",
    }).catch(() => undefined);
    return NextResponse.json({
      error: "Değişiklik doğrudan uygulanmadı: onay talebi açıldı, ikinci yönetici onayı bekleniyor.",
      code: "onay-gerekli", request, applied: false,
    }, { status: 409 });
  }

  const values = {
    name: candidate.name!,
    version: candidate.version!,
    modality: candidate.modality ?? "",
    task: candidate.task ?? "",
    stage,
    trafficPercent: candidate.trafficPercent as number,
    fingerprint: candidate.fingerprint ?? "",
    notes: candidate.notes ?? "",
    updatedBy: a.user.id,
    updatedAt: new Date(),
  };
  let forked = false;
  if (mine) {
    await db.update(aiModelRegistry).set(values).where(eq(aiModelRegistry.id, mine.id));
  } else {
    // Kendi kopyası yok: platform kaydı varsa kuruma kopya (fork) yazılır,
    // platform satırı değişmez; hiç kayıt yoksa yeni kayıt çağıranın kapsamında açılır.
    forked = !!existing;
    await insertRegistryEntry({
      org,
      name: values.name, version: values.version, modality: values.modality, task: values.task,
      stage: values.stage, trafficPercent: values.trafficPercent,
      fingerprint: values.fingerprint, notes: values.notes,
      createdBy: a.user.id, updatedBy: a.user.id,
    });
  }
  const prevStage = (existing?.stage as ModelStage | undefined) ?? null;
  await audit(a.user, stage === "aktif" && prevStage !== "aktif" ? "model.activate" : "model.register", "ai_model", `${values.name}@${values.version}`, {
    stage,
    trafficPercent: values.trafficPercent,
    change: stageChangeNote(prevStage, stage),
    org: org || "(platform)",
    ...(forked ? { forkedFrom: "platform" } : {}),
  }).catch(() => undefined);

  const rows = await db.select().from(aiModelRegistry).orderBy(asc(aiModelRegistry.task), asc(aiModelRegistry.name)).limit(MAX_ROWS);
  const entries = visibleEntries(rows.map(toEntry), org);
  return NextResponse.json({ ok: true, entries, summary: stageSummary(entries), issues: registryIssues(entries) });
}
