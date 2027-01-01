import { NextRequest, NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { aiModelRegistry, notifications, studies } from "@/db/schema";
import { authorize } from "@/lib/server/auth";
import { audit } from "@/lib/server/audit";
import { loadNotifyChannels, sendToChannels, summarizeSend } from "@/lib/server/notifyDispatch";
import { buildAnalysis, taskKeyFor, type AnalyzeBody } from "@/lib/analyze";
import { resolveServing, servingAuditDetails, type ServingRecord } from "@/lib/modelServing";
import { recordModelRun } from "@/lib/server/modelServingRepo";
import { visibleEntries, type ModelStage, type RegistryEntry } from "@/lib/modelRegistry";
import { canAccessStudyUid, scopeForUser, studyUidCondition } from "@/lib/server/tenantRepo";
import { enterTenantScope } from "@/lib/server/tenantContext";
import { tenantDeniedMessage } from "@/lib/tenant";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  const auth = await authorize(req);
  if ("error" in auth) return auth.error;
  const { user } = auth;

  let body: AnalyzeBody;
  try {
    body = (await req.json()) as AnalyzeBody;
  } catch {
    return NextResponse.json({ error: "Geçersiz istek" }, { status: 400 });
  }
  // Kurum izolasyonu: başka kurumun çalışmasına triyaj/uyarı yazılamaz.
  // (studyUid yoksa yalnız istemci verisi analiz edilir — DB'ye dokunulmaz.)
  const scope = scopeForUser(user);
  enterTenantScope(scope); // istek boyunca kapsam bağlantıya bildirilir (RLS hazırlığı)
  if (body.studyUid && !(await canAccessStudyUid(body.studyUid, scope))) {
    return NextResponse.json({ error: tenantDeniedMessage(scope) }, { status: 404 });
  }
  const out = buildAnalysis(body);
  if (!out.ok) return NextResponse.json({ error: out.error }, { status: 400 });
  const { result } = out;

  // a-modelops: kayıt defterindeki A/B ataması **bu isteğe** bağlanır. Tohum
  // çalışma UID'sidir (anonim istekte görev+motor); aynı çalışma yeniden analiz
  // edilirse aynı sürüme düşer. Kayıt defteri okunamazsa yanıt bozulmaz:
  // `serving: null` + neden döner (sahte atama yazılmaz).
  const { meta, engine } = body;
  let serving: ServingRecord | null = null;
  let servingNote = "";
  try {
    const registryRows = await db
      .select()
      .from(aiModelRegistry)
      .limit(200);
    const allEntries: RegistryEntry[] = registryRows.map((r) => ({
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
    }));
    // Atama çağıranın kurumu bağlamındadır: platform kayıtları + kendi
    // kopyaları (kopya platformu gölgeler); başka kurumun kopyası görünmez.
    const entries = visibleEntries(allEntries, user.org ?? "");
    const task = taskKeyFor(body);
    if (!task) {
      servingNote = "Bu motor model çalıştırmıyor (görüntü incelemesi / model yok); atama yapılmadı.";
    } else {
      const resolved = resolveServing(entries, { studyUid: body.studyUid, task, engine: body.engine });
      serving = resolved.serving;
      servingNote = resolved.note;
    }
    if (serving && body.studyUid && task) {
      await recordModelRun({
        studyUid: body.studyUid,
        task: serving.task || task,
        modelName: serving.name,
        modelVersion: serving.version,
        bucket: serving.bucket,
        engine: body.engine,
        org: user.org ?? "",
      });
    }
  } catch (e) {
    console.error("model ataması yapılamadı:", e);
    servingNote = "Model kayıt defteri okunamadı; atama yapılmadı.";
  }
  const { findings, triage } = result;
  const abn = findings.filter((f) => f.severity !== "normal");
  const worst = abn[0]?.severity ?? "normal";
  const top = abn[0];

  // Triyaj bilgisini çalışma listesine yansıt + kritik bildirim
  try {
    if (body.studyUid) {
      const st = await db.select({ id: studies.id, workStatus: studies.workStatus }).from(studies).where(studyUidCondition(body.studyUid, scope)).limit(1);
      if (st[0]) {
        await db.update(studies).set({
          triageLevel: triage.level, triageScore: triage.score, aiEngine: engine,
          workStatus: st[0].workStatus === "bekliyor" ? "okunuyor" : st[0].workStatus, updatedAt: new Date(),
        }).where(eq(studies.id, st[0].id));
      }
    }
    if (engine === "cv-heuristic" && top && (worst === "kritik" || worst === "yuksek")) {
      const message = `${meta.modality} · ${meta.seriesDescription}: ${top.label} (Kesit ${top.keySliceNumber}) — aday bulgu, radyolog teyidi gerekir`;
      await db.insert(notifications).values({ kind: "finding", severity: worst, studyUid: body.studyUid ?? "", message });
      // Kanallar: e-posta / SMS / çağrı cihazı / webhook (tek legacy webhook dahil).
      const { channels } = await loadNotifyChannels();
      const sent = channels.length
        ? await sendToChannels(channels, {
            severity: worst === "kritik" ? "kritik" : "yuksek",
            studyUid: body.studyUid ?? "",
            message,
            modality: meta.modality,
          })
        : [];
      await audit(user, "notify.critical", "study", body.studyUid ?? "", {
        severity: worst,
        ...summarizeSend(sent),
        ...(sent.length ? { statuses: sent.map((r) => `${r.id}:${r.ok ? "ok" : "hata"}:${r.status ?? "-"}`) } : { channels: 0 }),
      });
    }
    await audit(user, "ai.analyze", "study", body.studyUid ?? "", {
      engine, findings: findings.length, worst, slices: meta.sliceCount,
      ...servingAuditDetails(serving),
    });
  } catch (e) {
    console.error("analyze yan etkileri başarısız:", e);
  }

  return NextResponse.json({ ...result, serving, servingNote }, { headers: { "Cache-Control": "no-store" } });
}
