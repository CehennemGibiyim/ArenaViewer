import { NextRequest, NextResponse } from "next/server";
import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { aiModelRegistry } from "@/db/schema";
import { authorize } from "@/lib/server/auth";
import { audit } from "@/lib/server/audit";
import { enterTenantScope } from "@/lib/server/tenantContext";
import { scopeForUser } from "@/lib/server/tenantRepo";
import { cleanQualityRef, decide, describeChange, effectiveStatus } from "@/lib/modelChangeApproval";
import { stageChangeNote, type ModelStage } from "@/lib/modelRegistry";
import { getChangeRequest, markApplied, saveDecision } from "@/lib/server/modelApprovalRepo";
import { insertRegistryEntry, resolveRegistryRow } from "@/lib/server/modelRegistryRepo";

export const dynamic = "force-dynamic";

/**
 * **İkinci yönetici kararı** (a-modelops — dört göz).
 *
 * POST /api/ai/registry/requests/<id>  gövde: `{ decision: "onay"|"ret", note?, qualityRef? }`
 *
 * - Talep sahibi kendi talebine karar veremez (**403**).
 * - Süresi dolmuş/sonuçlanmış talep karara kapalıdır (**409**).
 * - Kalite dosyası referansı olmayan (eski) talepte karar veren referansı
 *   gönderebilir; referanssız onay **uygulanmaz** (409) — klinik süreç
 *   değişikliği kalite dosyasına bağlanmadan üretime giremez.
 * - `onay` → karar yazılır, kayıt defteri **hâlâ talep anındaki** durumdaysa
 *   değişiklik uygulanır ve talep `uygulandi` olur; değişmişse uygulanmaz
 *   (**409**) — onaysız bir değişikliğin üzerine yazılmasın. Hedef yalnız
 *   platform kaydıysa değişiklik kuruma **kopya** olarak yazılır; platform
 *   satırı kurum kararıyla değişmez.
 * - Her iki karar da denetim zincirine yazılır (`model.change_approve|reject`),
 *   uygulama ayrıca `model.activate|register` olarak iz bırakır.
 */
export async function POST(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const a = await authorize(req, ["yonetici"]);
  if ("error" in a) return a.error;
  enterTenantScope(scopeForUser(a.user)); // onay talepleri kurum satırıdır (RLS)
  const org = a.user.org ?? "";
  const { id: rawId } = await ctx.params;
  const id = Number(rawId);
  if (!Number.isInteger(id) || id <= 0) return NextResponse.json({ error: "Geçersiz talep kimliği" }, { status: 400 });

  const body = (await req.json().catch(() => null)) as { decision?: string; note?: string; qualityRef?: string } | null;
  const decision = body?.decision === "onay" ? "onay" : body?.decision === "ret" ? "ret" : null;
  if (!decision) return NextResponse.json({ error: "decision: onay|ret olmalı" }, { status: 400 });

  const request = await getChangeRequest(org, id);
  if (!request) return NextResponse.json({ error: "Talep bulunamadı" }, { status: 404 });
  if (effectiveStatus(request) !== "bekliyor") {
    return NextResponse.json({ error: `Talep karara kapalı (${effectiveStatus(request)}).` }, { status: 409 });
  }

  const verdict = decide(request, { id: a.user.id, name: a.user.fullName || a.user.username }, decision, new Date(), body?.note ?? "", cleanQualityRef(body?.qualityRef));
  if (!verdict.ok) {
    const status = /kendi talebini/.test(verdict.reason) ? 403 : 409;
    return NextResponse.json({ error: verdict.reason }, { status });
  }
  let decided = await saveDecision(verdict.request);

  await audit(a.user, decision === "onay" ? "model.change_approve" : "model.change_reject", "ai_model", `${request.name}@${request.version}`, {
    requestId: request.id, change: describeChange(request), note: (body?.note ?? "").slice(0, 200),
    qualityRef: decided.qualityRef || "(yok)",
    org: org || "(platform)",
  }).catch(() => undefined);

  if (decision === "ret") {
    return NextResponse.json({ ok: true, applied: false, request: { ...decided, status: "reddedildi" } });
  }

  // Kalite dosyası bağı yoksa onay uygulanmaz: bağ, talep açılışında ya da
  // karar anında (body.qualityRef) kurulmalıydı. Dürüst sonuç: kayıt
  // kaydedildi, değer verilmez; referanslı yeni talep açılır.
  if (!decided.qualityRef) {
    return NextResponse.json({
      ok: true, applied: false, request: { ...decided, status: effectiveStatus(decided) },
      warning: "Onay kaydedildi ancak talepte kurum kalite dosyası referansı yok; değişiklik bağlanmadan uygulanmaz. Referans içeren yeni talep açın.",
    }, { status: 409 });
  }

  // Uygulama: kayıt defteri talep anındaki durumda mı?
  // Etkin kayıt kurum kopyası ya da platform kaydıdır; kurum bağlamı
  // platform satırını değiştirmez — onay kuruma kopya (fork) olarak yazılır.
  const current = await resolveRegistryRow(request.name, request.version, org);
  if (!current) {
    return NextResponse.json({
      ok: true, applied: false, request: { ...decided, status: effectiveStatus(decided) },
      warning: "Model kayıt defterinden silinmiş; onay kaydedildi, uygulanacak kayıt yok.",
    }, { status: 409 });
  }
  const curStage = (current.stage as ModelStage) ?? "aday";
  if (curStage !== request.fromStage || Math.abs(current.trafficPercent - request.fromTraffic) > 0.001) {
    return NextResponse.json({
      error: `Kayıt defteri talep açıldıktan sonra değişti (${curStage}/%${current.trafficPercent}). Onay kaydedildi ama uygulanmadı; güncel duruma göre yeni talep açın.`,
      request: { ...decided, status: effectiveStatus(decided) },
      applied: false,
    }, { status: 409 });
  }

  const at = new Date();
  let forked = false;
  if ((current.org ?? "") === org) {
    await db
      .update(aiModelRegistry)
      .set({
        stage: request.toStage,
        trafficPercent: request.toTraffic,
        updatedBy: a.user.id,
        updatedAt: at,
      })
      .where(eq(aiModelRegistry.id, current.id));
  } else {
    forked = true;
    await insertRegistryEntry({
      org,
      name: current.name, version: current.version, modality: current.modality, task: current.task,
      stage: request.toStage, trafficPercent: request.toTraffic,
      fingerprint: current.fingerprint, notes: current.notes,
      createdBy: a.user.id, updatedBy: a.user.id,
    });
  }
  await markApplied(request.id, at);
  decided = { ...decided, status: "uygulandi", appliedAt: at.toISOString() };

  await audit(a.user, request.toStage === "aktif" ? "model.activate" : "model.register", "ai_model", `${request.name}@${request.version}`, {
    stage: request.toStage,
    trafficPercent: request.toTraffic,
    change: stageChangeNote(request.fromStage, request.toStage),
    requestId: request.id,
    approvedBy: a.user.fullName || a.user.username,
    requestedBy: request.requestedByName,
    qualityRef: decided.qualityRef,
    org: org || "(platform)",
    ...(forked ? { forkedFrom: "platform" } : {}),
  }).catch(() => undefined);

  return NextResponse.json({ ok: true, applied: true, request: decided });
}
