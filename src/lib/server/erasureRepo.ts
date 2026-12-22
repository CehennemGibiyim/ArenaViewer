/**
 * Veri sahibi silme/anonimleştirme akışı — DB katmanı (t-privacy).
 *
 * Akış: personel başvuruyu açar → yönetici karar verir. Onayda eşleşen
 * çalışmaların ve hasta numarası taşıyan diğer kayıtların (`patientRecords`)
 * **kimlik alanları** anonimleştirilir. Tıbbi satır silinmez: rapor/denetim bağı
 * korunur (KVKK m.7 istisnaları ve tıbbi saklama yükümlülüğü nedeniyle geri
 * dönüşsüz silme yerine anonimleştirme).
 *
 * Başvuru da kurum kapsamındadır: aynı hasta numarası başka kurumda başka bir
 * kişiye ait olabilir, kararı o kurumun yöneticisi verir.
 */
import { and, desc, eq, inArray, sql, type SQL } from "drizzle-orm";
import { db } from "@/db";
import { erasureRequests, studies, users } from "@/db/schema";
import { audit } from "./audit";
import { leakAuditSummary } from "@/lib/identityLeakScan";
import { noRecordResidual, residualAudit, unverifiedResidual, verifyResidual, type ResidualVerification } from "@/lib/erasureVerify";
import { ensureErasureVerifyColumns } from "./erasureSchema";
import { anonymizePatientRecords, planPatientRecords, type PatientRecordCounts } from "./patientRecords";
import { scanIdentityLeaksForErasure, scanTextForAdmin, studyIdentityForErasure, type ErasureIdentity, type ErasureScanOutcome } from "./privacyScanRepo";
import { scopeForUser } from "./tenantRepo";
import type { TenantScope } from "@/lib/tenant";
import type { UserInfo } from "@/lib/types";
import {
  anonymizedRecordId, anonymizedStudyFields, canTransition, validateErasureRequest, type ErasureStatus,
} from "@/lib/erasurePolicy";

export interface ErasureRow {
  id: number;
  patientId: string;
  accession: string;
  reason: string;
  status: string;
  requestedBy: number | null;
  requestedByName: string;
  decidedBy: number | null;
  decidedByName: string;
  decidedAt: Date | null;
  decisionNote: string;
  affected: number;
  /** Onay sonrası kalan kimlik doğrulaması: -1 → koşmadı/bilinmiyor. */
  residualHits: number;
  residualRisk: string;
  verifiedAt: Date | null;
  createdAt: Date;
}

/**
 * Başvurunun görünürlüğü. Kurum sütunu sonradan eklendi: kurumu boş eski başvuru,
 * onu açan kişinin üye olduğu kurumda görünür. Üyeliği bulunamıyorsa gizlenmez —
 * yasal süresi işleyen bir başvuru sessizce kaybolmamalı.
 */
function erasureScopeCondition(scope: TenantScope): SQL | undefined {
  if (scope.mode === "tum") return undefined;
  if (scope.mode === "yok") return sql`false`;
  const uyelik = sql`select 1 from user_memberships m where m.user_id = ${erasureRequests.requestedBy}`;
  return sql`(${erasureRequests.org} = ${scope.org} or (${erasureRequests.org} = ''
    and (exists (${uyelik} and m.org = ${scope.org}) or not exists (${uyelik}))))`;
}

export async function listErasureRequests(scope: TenantScope, limit = 100): Promise<Omit<ErasureRow, "requestedByName" | "decidedByName">[]> {
  await ensureErasureVerifyColumns();
  return db.select({
    id: erasureRequests.id,
    patientId: erasureRequests.patientId,
    accession: erasureRequests.accession,
    reason: erasureRequests.reason,
    status: erasureRequests.status,
    requestedBy: erasureRequests.requestedBy,
    decidedBy: erasureRequests.decidedBy,
    decidedAt: erasureRequests.decidedAt,
    decisionNote: erasureRequests.decisionNote,
    affected: erasureRequests.affected,
    residualHits: erasureRequests.residualHits,
    residualRisk: erasureRequests.residualRisk,
    verifiedAt: erasureRequests.verifiedAt,
    createdAt: erasureRequests.createdAt,
  }).from(erasureRequests).where(erasureScopeCondition(scope)).orderBy(desc(erasureRequests.createdAt)).limit(limit);
}

/**
 * Başvuru oluşturur; aynı kurumda onu zaten kapsayan açık başvuru varsa onu
 * döndürür. Yalnız bir erişim numarasını kapsayan açık başvuru, hastanın tamamı
 * için açılan yeni başvurunun yerine **geçmez**.
 */
export async function createErasureRequest(actor: UserInfo, input: unknown): Promise<{ ok: true; id: number; duplicate: boolean } | { ok: false; error: string }> {
  const v = validateErasureRequest(input as never);
  if (!v.ok) return { ok: false, error: v.error };
  const scope = scopeForUser(actor);
  if (scope.mode === "yok") return { ok: false, error: scope.reason };
  await ensureErasureVerifyColumns();
  const open = await db.select({ id: erasureRequests.id })
    .from(erasureRequests)
    .where(and(
      eq(erasureRequests.patientId, v.value.patientId),
      inArray(erasureRequests.accession, [v.value.accession, ""]),
      eq(erasureRequests.status, "talep"),
      erasureScopeCondition(scope),
    ))
    .limit(1);
  if (open[0]) return { ok: true, id: open[0].id, duplicate: true };
  const rows = await db.insert(erasureRequests).values({
    patientId: v.value.patientId,
    accession: v.value.accession,
    reason: v.value.reason,
    requestedBy: actor.id,
    org: scope.mode === "org" ? scope.org : "",
  }).returning({ id: erasureRequests.id });
  await audit(actor, "privacy.erasure_request", "erasure_request", rows[0].id, { patientId: v.value.patientId, accession: v.value.accession });
  return { ok: true, id: rows[0].id, duplicate: false };
}

const ALREADY_DECIDED = "Başvuru zaten sonuçlanmış; karar değiştirilemez.";

/**
 * Karar verir. Onayda kimlik alanları anonimleştirilir; etkilenen çalışma sayısı
 * kaydedilir. Karar geri alınamaz (yeni başvuru gerekir).
 *
 * Kararın işlenmesi ile anonimleştirme **tek işlemdir**: yarıda kalan bir onay ne
 * "onaylandı ama değişmedi" ne de "değişti ama açık" durumu bırakır. Hata olursa
 * istisna çağırana gider ve başvuru açık kalır.
 */
export async function decideErasure(
  actor: UserInfo,
  id: number,
  decision: unknown,
  note: unknown
): Promise<
  | {
      ok: true;
      affected: number;
      status: ErasureStatus;
      records?: PatientRecordCounts;
      leak?: ReturnType<typeof leakAuditSummary>;
      leakText?: string;
      residual?: ResidualVerification;
    }
  | { ok: false; error: string }
> {
  await ensureErasureVerifyColumns();
  const scope = scopeForUser(actor);
  const to = typeof decision === "string" ? decision : "";
  const rows = await db.select().from(erasureRequests).where(and(eq(erasureRequests.id, id), erasureScopeCondition(scope))).limit(1);
  const req = rows[0];
  if (!req) return { ok: false, error: "Başvuru bulunamadı." };
  const tr = canTransition(req.status as ErasureStatus, to as ErasureStatus, actor.role);
  if (!tr.ok) return { ok: false, error: tr.error ?? "Geçiş geçersiz." };
  const noteText = typeof note === "string" ? note.trim().slice(0, 500) : "";
  const decided = { status: to, decidedBy: actor.id, decidedAt: new Date(), decisionNote: noteText };
  // Koşula "hâlâ açık" da girer: iki yönetici aynı anda karar verirse ikincisi yazamaz.
  const stillOpen = and(eq(erasureRequests.id, id), eq(erasureRequests.status, "talep"));

  if (to === "reddedildi") {
    const done = await db.update(erasureRequests).set(decided).where(stillOpen).returning({ id: erasureRequests.id });
    if (!done[0]) return { ok: false, error: ALREADY_DECIDED };
    await audit(actor, "privacy.erasure_rejected", "erasure_request", id, { patientId: req.patientId, affected: 0, note: noteText, manualReviewRequired: false });
    return { ok: true, affected: 0, status: "reddedildi" };
  }

  // Onaydan ÖNCE kimlik taraması: rapor serbest metni otomatik temizlenmez ama
  // nerede kimlik geçtiği görünür olmalı. Tarama yalnız okur; karar hekimin.
  // Çalışma araması hata verirse onay **durur**: "eşleşme yok" sayılmaz.
  const ident = await studyIdentityForErasure(req.patientId, req.accession, scope);
  const studyIds = ident.studies.map((r) => r.id);
  const scan = () => scanIdentityLeaksForErasure({
    patientId: req.patientId, accession: req.accession, patientNames: ident.patientNames, studyIds,
  }).catch(() => null);
  const leakOutcome = await scan();

  const anon = anonymizedStudyFields();
  const plan = await planPatientRecords(req.patientId, scope);
  const result = await db.transaction(async (tx) => {
    const claimed = await tx.update(erasureRequests).set({ ...decided, affected: studyIds.length }).where(stillOpen).returning({ id: erasureRequests.id });
    if (!claimed[0]) return null;
    // Kimlikler kurum kapsamıyla bulundu; güncelleme yalnız o satırlara yapılır.
    if (studyIds.length) await tx.update(studies).set(anon).where(inArray(studies.id, studyIds));
    return anonymizePatientRecords(tx, plan, {
      patientId: req.patientId, anonId: anonymizedRecordId(id), anonName: anon.patientName,
      wholePatient: ident.wholePatient, studies: ident.studies,
    }, scope);
  });
  if (!result) return { ok: false, error: ALREADY_DECIDED };

  const residual = await residualAfterApproval(ident, scan);
  await db.update(erasureRequests).set({
    residualHits: residual.hits,
    residualRisk: residual.state === "tarama-yapilamadi" ? "tarama-yapilamadi" : residual.risk,
    verifiedAt: new Date(),
  }).where(eq(erasureRequests.id, id));

  await audit(actor, "privacy.erasure_approved", "erasure_request", id, {
    patientId: req.patientId,
    affected: studyIds.length,
    records: result,
    wholePatient: ident.wholePatient,
    note: noteText,
    // Rapor serbest metni ve DICOM pikselleri otomatik temizlenmez — elle inceleme gerekir.
    manualReviewRequired: true,
    ...(leakOutcome ? { leak: leakAuditSummary(leakOutcome.scan) } : {}),
    residual: residualAudit(residual),
  });
  // Doğrulama ayrı denetim olayı: sayılar denetimde kalır, kimlik metni saklanmaz.
  await audit(actor, "privacy.erasure_verify", "erasure_request", id, {
    affected: studyIds.length,
    ...residualAudit(residual),
    manualReviewRequired: residual.state !== "kalan-yok",
  });
  return {
    ok: true,
    affected: studyIds.length,
    status: "onaylandi",
    records: result,
    ...(leakOutcome ? { leak: leakAuditSummary(leakOutcome.scan), leakText: scanTextForAdmin(leakOutcome) } : {}),
    residual,
  };
}

/**
 * Onay SONRASI doğrulama: kimlik kolonları artık anonim, ama serbest metin (rapor,
 * ek, sürüm geçmişi, imza meta, ikinci okuma notu) duruyor. Tarama **orijinal**
 * iğnelerle ve onay öncesi çalışma kimlikleriyle koşar; aksi hâlde anonimleşmiş
 * alanlar hiçbir şeyle eşleşmez ve sonuç yanıltıcı olur.
 */
async function residualAfterApproval(ident: ErasureIdentity, scan: () => Promise<ErasureScanOutcome | null>): Promise<ResidualVerification> {
  let residual = noRecordResidual();
  if (ident.studies.length) {
    const post = await scan();
    residual = post ? verifyResidual(post.scan) : unverifiedResidual("tarama hatası");
  }
  // Numarası çözülemeyen çalışma bu hastaya ait olabilir: "kalan yok" denemez.
  if (ident.unreadable > 0 && residual.state === "kalan-yok") {
    return unverifiedResidual(`${ident.unreadable} çalışmanın hasta numarası okunamadı; şifreleme anahtarı eksik olabilir`);
  }
  return residual;
}

/** Yönetici paneli için kullanıcı adlarını çözer (silinmiş kullanıcı → "—"). */
export async function erasureRowsWithNames(scope: TenantScope, limit = 100): Promise<ErasureRow[]> {
  const base = await listErasureRequests(scope, limit);
  const ids = [...new Set(base.flatMap((r) => [r.requestedBy, r.decidedBy]).filter((x): x is number => typeof x === "number"))];
  const names = ids.length
    ? await db.select({ id: users.id, username: users.username }).from(users).where(inArray(users.id, ids))
    : [];
  const byId = new Map(names.map((n) => [n.id, n.username]));
  return base.map((r) => ({
    ...r,
    requestedByName: r.requestedBy ? byId.get(r.requestedBy) ?? "—" : "—",
    decidedByName: r.decidedBy ? byId.get(r.decidedBy) ?? "—" : "—",
  }));
}
