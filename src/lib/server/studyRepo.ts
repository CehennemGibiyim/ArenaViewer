import { and, eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { studies, type Report, type Study } from "@/db/schema";
import { decryptText, encryptText } from "./crypto";
import { canRunDdl } from "./schemaDdl";
import type { Finding, FindingApprovalStatus, SavedReport, StudyRow } from "@/lib/types";
import { sanitizeReportLinks } from "@/lib/reportLinks";
import { sanitizeReviewReasonClasses } from "@/lib/findingReview";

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
  /** DICOM StationName (0008,1010) — cihaz kırılımı; kimlik değildir. */
  stationName?: string;
  /** DICOM ProtocolName (0018,1030) — protokol kırılımı. */
  protocolName?: string;
  /** İstem formu endikasyonu (MWL 0040,1002 vb.) — klinik bilgi, kimlik değildir. */
  indication?: string;
  sliceCount?: number;
  accession?: string;
}

let metaColumnsReady: boolean | null = null;
let indicationColumnReady: boolean | null = null;

/**
 * `studies.indication` kolonunu **gerekiyorsa** ekler (d-icd).
 *
 * Aynı disiplin: önce `information_schema` ile ölç, sonra `canRunDdl()` izni
 * varsa `ADD COLUMN IF NOT EXISTS` çalıştır. Yetki yoksa sessiz geçilir —
 * kolon eklenemezse istem endikasyonu **yazılmaz ve iddia edilmez** (rota
 * endikasyonu yalnız alan varsa gönderir, ekran kaynağı boş gösterir).
 */
export async function ensureStudyIndicationColumn(): Promise<boolean> {
  if (indicationColumnReady === true) return true;
  try {
    const probe = await db.execute(sql`
      select count(*)::int as n from information_schema.columns
      where table_name = 'studies' and column_name = 'indication'`);
    const row = ((probe as unknown as { rows?: { n?: number }[] }).rows ?? [])[0] ?? {};
    if (Number(row.n ?? 0) >= 1) { indicationColumnReady = true; return true; }
  } catch {
    return false;
  }
  if (!(await canRunDdl())) return false;
  try {
    await db.execute(sql.raw(`ALTER TABLE studies ADD COLUMN IF NOT EXISTS indication text NOT NULL DEFAULT ''`));
    indicationColumnReady = true;
    return true;
  } catch {
    return false;
  }
}

/**
 * `studies.station_name` / `protocol_name` kolonlarını **gerekiyorsa** ekler.
 *
 * Üretimde tablo sahibi olmayan rol DDL çalıştıramaz; o zaman sessizce
 * devam edilir — cihaz kırılımı boş kalır ama çalışma kaydı bozulmaz.
 */
export async function ensureStudyMetaColumns(): Promise<boolean> {
  if (metaColumnsReady === true) return true;
  try {
    const probe = await db.execute(sql`
      select count(*)::int as n from information_schema.columns
      where table_name = 'studies' and column_name in ('station_name','protocol_name')`);
    const row = ((probe as unknown as { rows?: { n?: number }[] }).rows ?? [])[0] ?? {};
    if (Number(row.n ?? 0) >= 2) { metaColumnsReady = true; return true; }
  } catch {
    return false;
  }
  if (!(await canRunDdl())) return false;
  try {
    await db.execute(sql.raw(`ALTER TABLE studies ADD COLUMN IF NOT EXISTS station_name text NOT NULL DEFAULT ''`));
    await db.execute(sql.raw(`ALTER TABLE studies ADD COLUMN IF NOT EXISTS protocol_name text NOT NULL DEFAULT ''`));
    metaColumnsReady = true;
    return true;
  } catch {
    return false;
  }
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
  // Cihaz/protokol kolonları yoksa ekle (üretimde DDL yetkisi yoksa sessiz geç).
  const metaOk = await ensureStudyMetaColumns();
  const meta = metaOk
    ? {
        ...((m.stationName ?? "").trim() ? { stationName: (m.stationName ?? "").trim().slice(0, 64) } : {}),
        ...((m.protocolName ?? "").trim() ? { protocolName: (m.protocolName ?? "").trim().slice(0, 64) } : {}),
      }
    : {};
  // İstem endikasyonu yalnız kolon hazırsa yazılır; boş gönderim bilinen
  // değeri **silmez** (klinik bilgi kaybı olmasın).
  const indicationOk = (m.indication ?? "").trim() ? await ensureStudyIndicationColumn() : false;
  const indicationMeta = indicationOk
    ? { indication: (m.indication ?? "").trim().slice(0, 500) }
    : {};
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
        // Yalnız değer geldiğinde yazılır: eski kayıt boşken bilinen değer ezilmez,
        // bilinen değer de boş gönderimle silinmez.
        ...meta,
        ...indicationMeta,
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
        // Zorunlu sütunlar: alanı göndermeyen istek 500 almasın.
        bodyPart: m.bodyPart ?? "",
        seriesDescription: m.seriesDescription ?? "",
        ...meta,
        ...indicationMeta,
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
    indication: (s as { indication?: string }).indication ?? "",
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
    findingsReasonClass: sanitizeReviewReasonClasses(r.findingsReasonClass as Record<string, unknown> | undefined, (r.findingsApproval as Record<string, FindingApprovalStatus>) ?? {}, (r.findingsReason as Record<string, string>) ?? {}),
    findingLinks: sanitizeReportLinks(r.findingLinks),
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
