/**
 * Veri sahibi silme/anonimleştirme akışı — DB katmanı (t-privacy).
 *
 * Akış: personel başvuruyu açar → yönetici karar verir. Onayda eşleşen
 * çalışmaların ve ölçüm geçmişinin **kimlik alanları** anonimleştirilir.
 * Hiçbir satır silinmez: rapor/denetim bağı korunur (KVKK m.7 istisnaları ve
 * tıbbi saklama yükümlülüğü nedeniyle geri dönüşsüz silme yerine anonimleştirme).
 */
import { and, desc, eq, inArray, or, sql } from "drizzle-orm";
import { db } from "@/db";
import { erasureRequests, measurementHistory, studies, users } from "@/db/schema";
import { audit } from "./audit";
import { leakAuditSummary } from "@/lib/identityLeakScan";
import { noRecordResidual, residualAudit, unverifiedResidual, verifyResidual, type ResidualVerification } from "@/lib/erasureVerify";
import { ensureErasureVerifyColumns } from "./erasureSchema";
import { scanIdentityLeaksForErasure, scanTextForAdmin, studyIdentityForErasure, type ErasureScanOutcome } from "./privacyScanRepo";
import { scopeForUser } from "./tenantRepo";
import type { UserInfo } from "@/lib/types";
import {
  anonymizedStudyFields, canTransition, validateErasureRequest, type ErasureStatus,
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

export async function listErasureRequests(limit = 100): Promise<Omit<ErasureRow, "requestedByName" | "decidedByName">[]> {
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
  }).from(erasureRequests).orderBy(desc(erasureRequests.createdAt)).limit(limit);
}

/** Başvuru oluşturur; aynı hasta için açık başvuru varsa onu döndürür. */
export async function createErasureRequest(actor: UserInfo, input: unknown): Promise<{ ok: true; id: number; duplicate: boolean } | { ok: false; error: string }> {
  const v = validateErasureRequest(input as never);
  if (!v.ok) return { ok: false, error: v.error };
  const open = await db.select({ id: erasureRequests.id })
    .from(erasureRequests)
    .where(and(eq(erasureRequests.patientId, v.value.patientId), eq(erasureRequests.status, "talep")))
    .limit(1);
  if (open[0]) return { ok: true, id: open[0].id, duplicate: true };
  const rows = await db.insert(erasureRequests).values({
    patientId: v.value.patientId,
    accession: v.value.accession,
    reason: v.value.reason,
    requestedBy: actor.id,
  }).returning({ id: erasureRequests.id });
  await audit(actor, "privacy.erasure_request", "erasure_request", rows[0].id, { patientId: v.value.patientId, accession: v.value.accession });
  return { ok: true, id: rows[0].id, duplicate: false };
}

/**
 * Karar verir. Onayda kimlik alanları anonimleştirilir; etkilenen çalışma ve
 * ölçüm sayısı kaydedilir. Karar geri alınamaz (yeni başvuru gerekir).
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
      leak?: ReturnType<typeof leakAuditSummary>;
      leakText?: string;
      residual?: ResidualVerification;
    }
  | { ok: false; error: string }
> {
  await ensureErasureVerifyColumns();
  const to = typeof decision === "string" ? decision : "";
  const rows = await db.select().from(erasureRequests).where(eq(erasureRequests.id, id)).limit(1);
  const req = rows[0];
  if (!req) return { ok: false, error: "Başvuru bulunamadı." };
  const tr = canTransition(req.status as ErasureStatus, to as ErasureStatus, actor.role);
  if (!tr.ok) return { ok: false, error: tr.error ?? "Geçiş geçersiz." };
  const noteText = typeof note === "string" ? note.trim().slice(0, 500) : "";

  let affected = 0;
  let residual: ResidualVerification | null = null;
  // Onaydan ÖNCE kimlik taraması: rapor serbest metni otomatik temizlenmez ama
  // nerede kimlik geçtiği görünür olmalı. Tarama yalnız okur; karar hekimin.
  let leakOutcome: ErasureScanOutcome | null = null;
  if (to === "onaylandi") {
    const ident = await studyIdentityForErasure(req.patientId, req.accession).catch(() => ({ patientName: "", count: 0, ids: [] as number[] }));
    leakOutcome = await scanIdentityLeaksForErasure({
      patientId: req.patientId,
      accession: req.accession,
      patientName: ident.patientName,
    }).catch(() => null);
    const anon = anonymizedStudyFields();
    const where = req.accession
      ? or(eq(studies.accession, req.accession), eq(studies.patientId, req.patientId))
      : eq(studies.patientId, req.patientId);
    const updated = await db.update(studies).set(anon).where(where).returning({ id: studies.id });
    affected = updated.length;
    // Ölçüm geçmişi de hasta kimliği taşır; ad temizlenir, hasta no anonimleşir.
    // Eşleşme YALNIZ hasta numarasıyladır: ada göre eşleşme aynı adlı başka
    // hastanın satırlarını da temizleyebilirdi (ad tek başına kimlik değildir).
    // **Kurum kapsamı (t-privacy):** aynı hasta numarası iki kurumda meşru
    // olabilir; anonimleştirme başka kurumun kaydına dokunmaz. Kapsam `yok` ise
    // hiçbir satır güncellenmez (fail-closed).
    const scope = scopeForUser(actor);
    const erasureOrg = scope.mode === "org" ? scope.org : "";
    const mhWhere = scope.mode === "yok"
      ? sql`false`
      : scope.mode === "org"
        ? and(eq(measurementHistory.patientId, req.patientId), eq(measurementHistory.org, erasureOrg))
        : eq(measurementHistory.patientId, req.patientId);
    const anonMh = (pid: string) =>
      db.update(measurementHistory).set({ patientName: anon.patientName, patientId: pid }).where(mhWhere);
    try {
      await anonMh(anon.patientId);
    } catch {
      // `measurement_history_uq` (hasta no + tarih + etiket) çakışması: aynı gün
      // aynı etiketli ölçüm başka bir hastada da varsa `TR-000000` tekil değildir.
      // Başvuruya özgü ekle çakışmayı kır; satır silinmez, yalnız kimlik maskelenir.
      await anonMh(`${anon.patientId}-${id}`);
    }

    // Onay SONRASI doğrulama: kimlik kolonları artık anonim, ama serbest metin
    // (rapor, ek, sürüm geçmişi, imza meta, ikinci okuma notu) duruyor. Tarama
    // **orijinal** iğnelerle ve onay öncesi çalışma kimlikleriyle koşar; aksi
    // hâlde anonimleşmiş alanlar hiçbir şeyle eşleşmez ve sonuç yanıltıcı olur.
    if (ident.ids.length) {
      const post = await scanIdentityLeaksForErasure({
        patientId: req.patientId,
        accession: req.accession,
        patientName: ident.patientName,
        studyIds: ident.ids,
      }).catch(() => null);
      residual = post ? verifyResidual(post.scan) : unverifiedResidual("tarama hatası");
    } else {
      residual = noRecordResidual();
    }
  }

  await db.update(erasureRequests).set({
    status: to,
    decidedBy: actor.id,
    decidedAt: new Date(),
    decisionNote: noteText,
    affected,
    ...(residual
      ? {
          residualHits: residual.hits,
          residualRisk: residual.state === "tarama-yapilamadi" ? "tarama-yapilamadi" : residual.risk,
          verifiedAt: new Date(),
        }
      : {}),
  }).where(eq(erasureRequests.id, id));

  await audit(actor, to === "onaylandi" ? "privacy.erasure_approved" : "privacy.erasure_rejected", "erasure_request", id, {
    patientId: req.patientId,
    affected,
    note: noteText,
    // Rapor serbest metni ve DICOM pikselleri otomatik temizlenmez — elle inceleme gerekir.
    manualReviewRequired: to === "onaylandi",
    ...(leakOutcome ? { leak: leakAuditSummary(leakOutcome.scan) } : {}),
    ...(residual ? { residual: residualAudit(residual) } : {}),
  });
  // Doğrulama ayrı denetim olayı: sayılar denetimde kalır, kimlik metni saklanmaz.
  if (residual) {
    await audit(actor, "privacy.erasure_verify", "erasure_request", id, {
      affected,
      ...residualAudit(residual),
      manualReviewRequired: residual.state !== "kalan-yok",
    });
  }
  return {
    ok: true,
    affected,
    status: to as ErasureStatus,
    ...(leakOutcome ? { leak: leakAuditSummary(leakOutcome.scan), leakText: scanTextForAdmin(leakOutcome) } : {}),
    ...(residual ? { residual } : {}),
  };
}

/** Yönetici paneli için kullanıcı adlarını çözer (silinmiş kullanıcı → "—"). */
export async function erasureRowsWithNames(limit = 100): Promise<ErasureRow[]> {
  const base = await listErasureRequests(limit);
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
