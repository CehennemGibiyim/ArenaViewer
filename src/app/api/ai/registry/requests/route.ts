import { NextRequest, NextResponse } from "next/server";
import { authorize } from "@/lib/server/auth";
import { audit } from "@/lib/server/audit";
import { enterTenantScope } from "@/lib/server/tenantContext";
import { scopeForUser } from "@/lib/server/tenantRepo";
import {
  approvalPolicy, approvalTtlHours, cleanQualityRef, describeChange, effectiveStatus, findDuplicate,
  validateRequest, type ChangeDiff,
} from "@/lib/modelChangeApproval";
import type { ModelStage } from "@/lib/modelRegistry";
import { insertChangeRequest, listChangeRequests, listPendingChangeRequests } from "@/lib/server/modelApprovalRepo";
import { resolveRegistryRow } from "@/lib/server/modelRegistryRepo";

export const dynamic = "force-dynamic";

const noStore = { "Cache-Control": "no-store" } as const;

/**
 * Model değişikliği **onay talepleri** (a-modelops — dört göz).
 *
 * GET  /api/ai/registry/requests → kurumun talepleri + politika + `canDecide`
 * POST /api/ai/registry/requests → yayına etki eden değişiklik için talep açar
 *
 * Kural: aynı yönetici hem talep eden hem onaylayan olamaz; onay
 * `/api/ai/registry/requests/<id>` üzerinden ikinci bir yönetici tarafından
 * verilir ve onayla birlikte kayıt defterine uygulanır. Talep, kurum
 * **kalite dosyası** referansı (`qualityRef`) olmadan açılamaz — klinik
 * süreç değişikliği kalite dosyasına bağlanmadan kuyruğa girmez.
 *
 * DÜRÜST SINIR: kayıt defteri platform genelidir; talep satırı etkin kurumu
 * taşır (kurum ayrımı uygulama katmanındadır). Acil geri alma bu kuraldan
 * muaftır (denetime kim/ne zaman/neden yazılır).
 */
export async function GET(req: NextRequest) {
  const a = await authorize(req, ["yonetici"]);
  if ("error" in a) return a.error;
  enterTenantScope(scopeForUser(a.user)); // onay talepleri kurum satırıdır (RLS)
  const org = a.user.org ?? "";
  const rows = await listChangeRequests(org, Number(req.nextUrl.searchParams.get("limit")) || 50);
  const now = new Date();
  const withState = rows.map((r) => {
    const status = effectiveStatus(r, now);
    return {
      ...r,
      status,
      canDecide: status === "bekliyor" && r.requestedById !== a.user.id,
      expiringSoon: status === "bekliyor" && Date.parse(r.expiresAt) - now.getTime() < 12 * 3_600_000,
    };
  });
  return NextResponse.json({
    policy: approvalPolicy(),
    ttlHours: approvalTtlHours(),
    pending: withState.filter((r) => r.status === "bekliyor").length,
    // Kalite dosyası referansı olmayan bekleyen (eski) talepler ayrıca sayılır:
    // panel bunları «bağlanmadan uygulanamaz» uyarısıyla gösterir.
    missingQualityRef: withState.filter((r) => r.status === "bekliyor" && !r.qualityRef).length,
    requests: withState,
    me: { id: a.user.id, name: a.user.fullName || a.user.username },
  }, { headers: noStore });
}

interface Body {
  name?: string; version?: string; task?: string;
  fromStage?: ModelStage; toStage?: ModelStage;
  fromTraffic?: number | string; toTraffic?: number | string;
  reason?: string;
  /** Kurum kalite dosyası belge referansı — zorunlu (a-modelops bağı). */
  qualityRef?: string;
}

const num = (v: unknown) => (typeof v === "number" ? v : typeof v === "string" && v.trim() ? Number(v.replace(",", ".")) : NaN);

export async function POST(req: NextRequest) {
  const a = await authorize(req, ["yonetici"]);
  if ("error" in a) return a.error;
  enterTenantScope(scopeForUser(a.user)); // onay talepleri kurum satırıdır (RLS)
  const org = a.user.org ?? "";
  const b = (await req.json().catch(() => null)) as Body | null;
  if (!b) return NextResponse.json({ error: "Eksik veri" }, { status: 400 });

  const name = (b.name ?? "").trim().slice(0, 80);
  const version = (b.version ?? "").trim().slice(0, 40);
  // Etkin kayıt: kurumun kendi kopyası varsa o, yoksa platform kaydı.
  // Talep kurum kapsamlıdır; fark etkin durumdan hesaplanır.
  const current = await resolveRegistryRow(name, version, org);
  if (!current) return NextResponse.json({ error: "Model kayıt defterinde yok; önce kaydı oluşturun." }, { status: 404 });

  const fromStage = ((current.stage as ModelStage) ?? "aday");
  const fromTraffic = current.trafficPercent;
  const toStage = (b.toStage ?? fromStage) as ModelStage;
  const toTraffic = num(b.toTraffic);
  const diff: ChangeDiff = {
    name, version, task: current.task,
    fromStage, toStage,
    fromTraffic, toTraffic: Number.isFinite(toTraffic) ? toTraffic : fromTraffic,
    reason: (b.reason ?? "").trim(),
  };

  // İstemci "kaynak durum" gönderdiyse güncel değerle uyuşmalı: bayat formdan
  // gelen talep, kimsenin görmediği bir değişikliği onaylatmasın.
  if (b.fromStage && b.fromStage !== fromStage) {
    return NextResponse.json({ error: "Kayıt defteri talep açılırken değişmiş (aşama). Formu yenileyin." }, { status: 409 });
  }
  const claimedFromTraffic = num(b.fromTraffic);
  if (Number.isFinite(claimedFromTraffic) && Math.abs(claimedFromTraffic - fromTraffic) > 0.001) {
    return NextResponse.json({ error: "Kayıt defteri talep açılırken değişmiş (trafik payı). Formu yenileyin." }, { status: 409 });
  }

  const issues = validateRequest({ ...diff, qualityRef: b.qualityRef });
  if (issues.length > 0) return NextResponse.json({ error: issues[0], issues }, { status: 400 });

  const pending = await listPendingChangeRequests(org);
  const duplicate = findDuplicate(pending, diff);
  if (duplicate) {
    return NextResponse.json({ error: "Bu değişiklik için zaten bekleyen bir onay talebi var.", request: duplicate, duplicate: true }, { status: 200 });
  }

  const request = await insertChangeRequest(org, diff, { id: a.user.id, name: a.user.fullName || a.user.username }, approvalTtlHours(), cleanQualityRef(b.qualityRef));
  await audit(a.user, "model.change_request", "ai_model", `${name}@${version}`, {
    requestId: request.id, change: describeChange(diff), from: `${fromStage}/${fromTraffic}`, to: `${toStage}/${diff.toTraffic}`, policy: approvalPolicy(),
    qualityRef: request.qualityRef, org: org || "(platform)",
  }).catch(() => undefined);
  return NextResponse.json({ ok: true, request, policy: approvalPolicy() }, { status: 201 });
}

