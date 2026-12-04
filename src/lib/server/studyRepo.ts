import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { studies, type Report, type Study } from "@/db/schema";
import { decryptText, encryptText } from "./crypto";
import type { Finding, FindingApprovalStatus, SavedReport, StudyRow } from "@/lib/types";

export interface StudyMeta {
  studyUid: string;
  patientName?: string;
  patientId?: string;
  patientAge?: string;
  patientSex?: string;
  studyDate?: string;
  institution?: string;
  modality: string;
  bodyPart: string;
  seriesDescription: string;
  sliceCount?: number;
  accession?: string;
}

/**
 * Çalışmayı ekler/günceller — **kurum kapsamlı**.
 *
 * Benzersizlik `(org, study_uid)` bileşiğidir: aynı StudyInstanceUID iki farklı
 * kurumda meşru olarak bulunabilir (ortak PACS, aynı incelemenin iki kurumda
 * ayrı okunması). Bu yüzden arama **kurumla süzülür**; kurum verilmezse (tek
 * kurumlu kurulum) UID tekildir.
 *
 * `org` verilirse satır **doğrudan o kurumla** yazılır. Neden önemli: RLS
 * açıkken (`WITH CHECK`) ve `TENANT_FALLBACK=hicbiri` iken `org=''` satır
 * yazmak yasaktır; "önce boş yaz, sonra sahiplen" akışı bu yüzden kırılıyordu
 * (ölçüldü: `tenant-rls-write-e2e`). Var olan satırın kurumu **değiştirilmez**;
 * yalnız eski/atanmamış (`org=''`) satır sahiplenilir.
 */
export async function upsertStudy(m: StudyMeta, source: string, org = ""): Promise<{ id: number; created: boolean }> {
  // 1) Kurum içinde var mı?
  const scope = org ? and(eq(studies.studyUid, m.studyUid), eq(studies.org, org)) : eq(studies.studyUid, m.studyUid);
  const ex = await db.select({ id: studies.id, org: studies.org }).from(studies).where(scope).limit(1);
  if (ex[0]) {
    await db
      .update(studies)
      .set({
        modality: m.modality,
        bodyPart: m.bodyPart,
        seriesDescription: m.seriesDescription,
        ...(m.sliceCount ? { sliceCount: m.sliceCount } : {}),
        ...(m.institution ? { institution: m.institution } : {}),
        updatedAt: new Date(),
      })
      .where(eq(studies.id, ex[0].id));
    return { id: ex[0].id, created: false };
  }

  // 2) Eski (atanmamış) satır aynı UID'i taşıyorsa sahiplenilir — kurum
  //    yalnız boşken dolar, dolu satır sessizce taşınmaz.
  if (org) {
    const legacy = await db
      .select({ id: studies.id })
      .from(studies)
      .where(and(eq(studies.studyUid, m.studyUid), eq(studies.org, "")))
      .limit(1);
    if (legacy[0]) {
      const adopted = await db
        .update(studies)
        .set({ org, updatedAt: new Date() })
        .where(eq(studies.id, legacy[0].id))
        .returning({ id: studies.id });
      if (adopted[0]) return { id: adopted[0].id, created: false };
    }
  }

  // 3) Yeni satır: kurum baştan yazılır.
  try {
    const ins = await db
      .insert(studies)
      .values({
        studyUid: m.studyUid,
        patientName: encryptText(m.patientName || "ANONİM"),
        patientId: encryptText(m.patientId || "-"),
        patientAge: m.patientAge || "-",
        patientSex: m.patientSex || "-",
        studyDate: m.studyDate || "",
        institution: m.institution || "",
        modality: m.modality,
        bodyPart: m.bodyPart,
        seriesDescription: m.seriesDescription,
        sliceCount: m.sliceCount ?? 1,
        accession: m.accession ?? "",
        source,
        org,
      })
      .returning({ id: studies.id });
    return { id: ins[0]!.id, created: true };
  } catch (e) {
    // `(org, study_uid)` benzersizliği: aynı UID **aynı kurumda** ikinci kez
    // yazılamaz. RLS açıkken çakışan satır görünmeyebilir; tek sinyal unique
    // ihlalidir → ham 500 yerine anlaşılır hata (rota 409).
    const code = (e as { cause?: { code?: string }; code?: string }).cause?.code ?? (e as { code?: string }).code;
    if (code === "23505") throw new StudyUidTakenError(m.studyUid, org);
    throw e;
  }
}

/**
 * Aynı `studyUid` **aynı kurumda** zaten kayıtlı (yarış durumu ya da eski
 * global-benzersiz şema). Farklı kurumda aynı UID artık meşrudur.
 */
export class StudyUidTakenError extends Error {
  constructor(readonly studyUid: string, readonly org = "") {
    super(org ? `StudyInstanceUID bu kurumda zaten kayıtlı: ${studyUid}` : `StudyInstanceUID zaten kayıtlı: ${studyUid}`);
    this.name = "StudyUidTakenError";
  }
}

export function mapStudyRow(s: Study, assignedName: string | null, reportStatus: string | null): StudyRow {
  return {
    id: s.id,
    studyUid: s.studyUid,
    patientName: decryptText(s.patientName),
    patientId: decryptText(s.patientId),
    patientAge: s.patientAge,
    patientSex: s.patientSex,
    modality: s.modality,
    bodyPart: s.bodyPart,
    studyDate: s.studyDate,
    seriesDescription: s.seriesDescription,
    institution: s.institution,
    sliceCount: s.sliceCount,
    workStatus: s.workStatus,
    assignedTo: s.assignedTo,
    assignedToName: assignedName ?? "",
    triageLevel: s.triageLevel,
    triageScore: s.triageScore,
    aiEngine: s.aiEngine,
    source: s.source,
    hasFiles: s.hasFiles,
    reportStatus: reportStatus === "taslak" || reportStatus === "onaylandi" ? reportStatus : null,
    updatedAt: s.updatedAt.toISOString(),
  };
}

export function mapReport(r: Report, s: Study): SavedReport {
  return {
    id: r.id,
    studyId: r.studyId,
    status: r.status === "onaylandi" ? "onaylandi" : "taslak",
    version: r.version,
    mode: r.mode,
    clinicalInfo: decryptText(r.clinicalInfo),
    technique: r.technique,
    findingsText: r.findingsText,
    impression: r.impression,
    recommendation: r.recommendation,
    findingsJson: (r.findingsJson as Finding[]) ?? [],
    findingsApproval: (r.findingsApproval as Record<string, FindingApprovalStatus>) ?? {},
    findingsReason: (r.findingsReason as Record<string, string>) ?? {},
    triageLevel: r.triageLevel,
    triageScore: r.triageScore,
    aiModel: r.aiModel,
    engine: r.engine,
    modelCard: r.modelCard,
    approvedBy: r.approvedBy,
    doctorTitle: r.doctorTitle,
    doctorRegNo: r.doctorRegNo,
    institution: r.institution || s.institution,
    approvedAt: r.approvedAt ? r.approvedAt.toISOString() : null,
    contentHash: r.contentHash,
    signatureMeta: r.signatureMeta,
    keyImageDataUrl: decryptText(r.keyImageDataUrl),
    createdAt: r.createdAt.toISOString(),
    updatedAt: r.updatedAt.toISOString(),
    patientName: decryptText(s.patientName),
    patientId: decryptText(s.patientId),
    patientAge: s.patientAge,
    patientSex: s.patientSex,
    studyDate: s.studyDate,
    studyUid: s.studyUid,
    modality: s.modality,
    bodyPart: s.bodyPart,
    seriesDescription: s.seriesDescription,
  };
}
