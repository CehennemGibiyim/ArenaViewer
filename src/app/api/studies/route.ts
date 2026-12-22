import { NextRequest, NextResponse } from "next/server";
import { desc, eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { studies, users } from "@/db/schema";
import { authorize } from "@/lib/server/auth";
import { audit } from "@/lib/server/audit";
import { ensureStudyIndicationColumn, mapStudyRow, StudyUidTakenError, upsertStudy, type StudyMeta } from "@/lib/server/studyRepo";
import { encryptionRefusal } from "@/lib/server/crypto";
import { studyLabelMap } from "@/lib/server/studyLabelRepo";
import { fieldVisible, maskIdentifiers } from "@/lib/fieldAccess";
import { adoptStudyOrg, scopeForUser, studyOrgCondition, studyOrgLookupByUid } from "@/lib/server/tenantRepo";
import { enterTenantScope } from "@/lib/server/tenantContext";
import { ingestOrg, tenantConfig } from "@/lib/tenant";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const a = await authorize(req);
  if ("error" in a) return a.error;
  const sp = req.nextUrl.searchParams;
  const status = sp.get("status") ?? "";
  const q = (sp.get("q") ?? "").toLowerCase();
  /**
   * Etiket filtresi (h-label kalanı): `?label=acil` yalnız o etiketi **etkin**
   * taşıyan çalışmaları döndürür. Süzgeç uygulanmış liste 500 satırla sınırlıdır;
   * etiketsiz durumda davranış değişmez.
   */
  const labelFilter = (sp.get("label") ?? "").trim();

  // Kurum izolasyonu (f-kimlik-rbac): kapsam kapalıysa koşul yok (tek kurumlu
  // kurulumda davranış aynı). Açıksa yalnız etkin kurumun satırları döner.
  const scope = scopeForUser(a.user);
  enterTenantScope(scope); // istek boyunca kapsam bağlantıya bildirilir (RLS hazırlığı)
  if (scope.mode === "yok") return NextResponse.json([], { headers: { "Cache-Control": "no-store" } });
  // Eski kurulum: `indication` kolonu yoksa satır seçimi patlamadan önce eklenir
  // (yetki yoksa sessiz geçer; sorgu kolonsuz şemada da çalışmaya devam eder).
  await ensureStudyIndicationColumn().catch(() => false);
  const orgCond = studyOrgCondition(scope);
  const base = db
    .select({ s: studies, assignedName: users.fullName })
    .from(studies)
    .leftJoin(users, eq(users.id, studies.assignedTo));
  const rows = await (orgCond ? base.where(orgCond) : base)
    .orderBy(desc(studies.triageScore), desc(studies.updatedAt))
    .limit(500);
  const latest = await db.execute(sql`select distinct on (study_id) study_id, status from reports order by study_id, id desc`);
  const rs = new Map((latest.rows as { study_id: number; status: string }[]).map((r) => [r.study_id, r.status]));

  let out = rows.map((r) => mapStudyRow(r.s, r.assignedName, rs.get(r.s.id) ?? null));
  if (status) out = out.filter((s) => s.workStatus === status);
  // Etiketler tek sorguda katlanır (aktif kimlikler); filtre de buradan süzülür.
  const labelMap = await studyLabelMap(out.map((s) => s.id));
  out = out.map((s) => ({ ...s, labels: labelMap.get(s.id) ?? [] }));
  if (labelFilter) out = out.filter((s) => (s.labels ?? []).includes(labelFilter));
  if (q) {
    // Arama, role göre görünür alanlar üzerinden yapılır: tam adla arama,
    // maskelenmiş kimliği olan rolde kimlik doğrulama kanalına dönüşmesin.
    const canName = fieldVisible(a.user.role, "patientName");
    const canId = fieldVisible(a.user.role, "patientId");
    out = out.filter((s) => {
      const hay = [s.seriesDescription, s.modality, s.bodyPart, canName ? s.patientName : "", canId ? s.patientId : ""]
        .join(" ").toLowerCase();
      return hay.includes(q);
    });
  }
  // Alan düzeyi maskeleme SUNUCUDA yapılır (istemciye tam değer gitmez).
  out = out.map((s) => maskIdentifiers(a.user.role, s));
  return NextResponse.json(out);
}

export async function POST(req: NextRequest) {
  const a = await authorize(req);
  if ("error" in a) return a.error;
  const b = (await req.json().catch(() => null)) as (StudyMeta & { source?: string }) | null;
  if (!b?.studyUid || !b.modality) return NextResponse.json({ error: "Eksik veri" }, { status: 400 });
  // Kurum: izolasyon açıksa etkin üyelikten (yoksa INGEST_ORG) yazılır.
  const scope = scopeForUser(a.user);
  enterTenantScope(scope); // istek boyunca kapsam bağlantıya bildirilir (RLS hazırlığı)
  const org = ingestOrg({ userOrg: a.user.org, envOrg: process.env.INGEST_ORG, cfg: tenantConfig() });
  if (org) {
    // Aynı UID iki kurumda meşrudur (`(org, study_uid)` benzersiz): `upsertStudy` yalnız
    // kendi kurumunda arar/yazar, diğerinin satırına dokunmaz. Kurum okunamazsa yazılmaz.
    const look = await studyOrgLookupByUid(b.studyUid);
    if (look.status === "hata") return NextResponse.json({ error: "Kurum bilgisi okunamadı (geçici hata)" }, { status: 503 });
  }
  // Kurum **doğrudan** yazılır: RLS açıkken "boş yaz + sonra sahiplen" akışı
  // `WITH CHECK`e takılır (ölçüldü, tenant-rls-write-e2e).
  let r: { id: number; created: boolean };
  try {
    r = await upsertStudy(b, b.source === "pacs" ? "pacs" : "yerel", org);
  } catch (e) {
    const refusal = encryptionRefusal(e);
    if (refusal) return NextResponse.json({ error: refusal.error }, { status: refusal.status });
    // Kurum içi yarış: satırı bu sırada başka istek açmış olabilir (unique ihlali).
    if (e instanceof StudyUidTakenError) return NextResponse.json({ error: "Bu StudyInstanceUID bu kurumda zaten kayıtlı" }, { status: 409 });
    throw e;
  }
  // Mevcut kurum asla sessizce değiştirilmez (yalnız boş kurum sahiplenilir).
  if (org) await adoptStudyOrg(r.id, org);
  if (r.created) await audit(a.user, "study.register", "study", r.id, { modality: b.modality, slices: b.sliceCount ?? 1, ...(org ? { org } : {}) });
  return NextResponse.json(r);
}
