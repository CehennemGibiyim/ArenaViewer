/**
 * Erasure (veri sahibi başvurusu) için kimlik sızıntısı taraması — t-privacy.
 *
 * Onay **kimlik kolonlarını** anonimleştirir; rapor serbest metni ve DICOM
 * pikselleri temizlenmez. Bu katman, onaydan önce/sonra hangi raporlarda hasta
 * adı/numarası/erişim numarası geçtiğini **maskeli** olarak çıkarır. Hiçbir
 * metni değiştirmez; yalnız okur (otomatik redaksiyon tıbbi kaydı bozar).
 *
 * Taranan kaynaklar (hepsi kimlik taşıyabilir):
 *  - rapor alanları: bulgular, izlenim, öneri, teknik, klinik bilgi (şifreli → çözülür)
 *  - **imza meta verisi** (`reports.signature_meta`)
 *  - **rapor ekleri** (`report_addenda.text`)
 *  - **sürüm geçmişi** (`report_versions.snapshot`)
 *  - **ikinci okuma notu** (`peer_reviews.note`)
 *
 * Çalışmalar `studyIdentityForErasure` ile bulunur: hasta adı ve numarası
 * şifreli saklandığından eşleştirme çözülerek ve kurum kapsamında yapılır.
 *
 * Tarama sınırlıdır: en çok 500 çalışma, 500 rapor ve 2000 ek satır; her metin
 * 200k karaktere kırpılır. `clinical_info` şifreli olduğu için okurken çözülür,
 * sonuç yalnız bellekte tutulur.
 */
import { inArray } from "drizzle-orm";
import { db } from "@/db";
import { peerReviews, reportAddenda, reportVersions, reports } from "@/db/schema";
import { decryptText, isEncrypted, UNREADABLE_TEXT } from "@/lib/server/crypto";
import { scanReports, type LeakScanResult, type ReportTextInput } from "@/lib/identityLeakScan";
import type { TenantScope } from "@/lib/tenant";
import { scanPatientStudies, type PatientStudyMatch } from "./patientLookup";

export const MAX_SCAN_STUDIES = 500;
export const MAX_SCAN_REPORTS = 500;
export const MAX_SCAN_EXTRAS = 2000;

export interface ErasureScanOutcome {
  scan: LeakScanResult;
  studyCount: number;
  reportCount: number;
}

const safeDecrypt = (v: string): string => {
  if (!v) return "";
  if (!isEncrypted(v)) return v;
  try {
    return decryptText(v);
  } catch {
    return "";
  }
};

/** Rapor id → ek metin alanları (ekler, sürüm anlık görüntüleri, ikinci okuma notu). */
async function extraFieldsByReport(repIds: number[]): Promise<{ map: Map<number, Record<string, string>>; rows: number }> {
  const map = new Map<number, Record<string, string>>();
  if (!repIds.length) return { map, rows: 0 };
  const push = (reportId: number, field: string, text: string | null | undefined) => {
    if (!text || !text.trim()) return;
    const cur = map.get(reportId) ?? {};
    cur[field] = cur[field] ? `${cur[field]}\n${text}` : text;
    map.set(reportId, cur);
  };

  const addenda = await db
    .select({ reportId: reportAddenda.reportId, text: reportAddenda.text })
    .from(reportAddenda)
    .where(inArray(reportAddenda.reportId, repIds))
    .limit(MAX_SCAN_EXTRAS);
  for (const a of addenda) push(a.reportId, "ek-metin", a.text);

  const versions = await db
    .select({ reportId: reportVersions.reportId, snapshot: reportVersions.snapshot })
    .from(reportVersions)
    .where(inArray(reportVersions.reportId, repIds))
    .limit(MAX_SCAN_EXTRAS);
  for (const v of versions) push(v.reportId, "sürüm-geçmişi", v.snapshot);

  const peers = await db
    .select({ reportId: peerReviews.reportId, note: peerReviews.note })
    .from(peerReviews)
    .where(inArray(peerReviews.reportId, repIds))
    .limit(MAX_SCAN_EXTRAS);
  for (const p of peers) push(p.reportId, "ikinci-okuma-notu", p.note);

  return { map, rows: addenda.length + versions.length + peers.length };
}

export interface ErasureIdentity {
  /** Başvuruyla eşleşen çalışmalar (erişim numarası verildiyse yalnız onlar). */
  studies: PatientStudyMatch[];
  /** Eşleşme hastanın kapsamdaki bütün çalışmalarını içeriyor mu? */
  wholePatient: boolean;
  /** Çalışmalarda geçen farklı ad yazımları (çözülmüş). */
  patientNames: string[];
  /** Hasta numarası okunamayan çalışma sayısı: "eşleşme yok" bunlar için söylenemez. */
  unreadable: number;
}

/**
 * Başvurunun çalışmalarını bulur. Hasta numarası **birebir** eşleşmelidir;
 * erişim numarası eşleşmeyi **daraltır**. Başka hastanın aynı erişim numaralı
 * çalışması kapsama girmez: onay geri alınamaz.
 */
export async function studyIdentityForErasure(patientId: string, accession: string, scope: TenantScope): Promise<ErasureIdentity> {
  const target = patientId.trim();
  const { matches, unreadable } = await scanPatientStudies(scope, (r) => r.patientId === target);
  const studies = accession ? matches.filter((r) => r.accession.trim() === accession) : matches;
  return {
    studies,
    wholePatient: !accession || (studies.length > 0 && studies.length === matches.length),
    patientNames: [...new Set(studies.map((r) => r.patientName.trim()))].filter((n) => n && n !== UNREADABLE_TEXT),
    unreadable,
  };
}

/**
 * Verilen çalışmaların rapor metinlerinde hasta kimliğini arar (yalnız okuma).
 *
 * Kimlik ve çalışma listesi çağırandan gelir: onaydan **sonra** kimlik kolonları
 * anonimleştiği için çalışmalar ada/numaraya göre bulunamaz; çağıran onay öncesi
 * kimlikleri elinde tutar.
 */
export async function scanIdentityLeaksForErasure(input: {
  patientId: string;
  accession?: string;
  patientNames: readonly string[];
  studyIds: readonly number[];
}): Promise<ErasureScanOutcome> {
  const ids = input.studyIds.slice(0, MAX_SCAN_STUDIES);
  const identity = { patientName: input.patientNames, patientId: input.patientId, accession: input.accession };
  if (!ids.length) return { studyCount: 0, reportCount: 0, scan: scanReports([], identity) };
  const repRows = await db
    .select({
      id: reports.id,
      studyId: reports.studyId,
      findingsText: reports.findingsText,
      impression: reports.impression,
      recommendation: reports.recommendation,
      technique: reports.technique,
      clinicalInfo: reports.clinicalInfo,
      signatureMeta: reports.signatureMeta,
    })
    .from(reports)
    .where(inArray(reports.studyId, ids))
    .limit(MAX_SCAN_REPORTS);

  const extras = await extraFieldsByReport(repRows.map((r) => r.id));

  const inputs: ReportTextInput[] = repRows.map((r) => ({
    reportId: r.id,
    studyId: r.studyId,
    fields: {
      bulgular: r.findingsText ?? "",
      izlenim: r.impression ?? "",
      öneri: r.recommendation ?? "",
      teknik: r.technique ?? "",
      "klinik-bilgi": safeDecrypt(r.clinicalInfo ?? ""),
      "imza-meta": r.signatureMeta ?? "",
      ...(extras.map.get(r.id) ?? {}),
    },
  }));

  const scan = scanReports(inputs, identity);
  // Sınıra takıldıysa bunu saklamayız: "hepsi tarandı" sanılmasın.
  const capped =
    input.studyIds.length > MAX_SCAN_STUDIES || repRows.length >= MAX_SCAN_REPORTS || extras.rows >= MAX_SCAN_EXTRAS;
  if (!capped) return { studyCount: ids.length, reportCount: repRows.length, scan };
  return {
    studyCount: ids.length,
    reportCount: repRows.length,
    scan: {
      ...scan,
      note: scan.note ?? "tarama-sinirli",
      summary: `${scan.summary} Tarama sınırı (en çok ${MAX_SCAN_STUDIES} çalışma / ${MAX_SCAN_REPORTS} rapor / ${MAX_SCAN_EXTRAS} ek satır) doldu; kalan kayıtlar elle incelenmelidir.`,
    },
  };
}

/** Karar/denetim için kısa metin (açık kimlik yok). */
export function scanTextForAdmin(outcome: ErasureScanOutcome): string {
  const s = outcome.scan;
  return (
    `${outcome.studyCount} çalışma, ${outcome.reportCount} rapor tarandı. ` +
    `${s.totalHits} eşleşme (${s.counts.ad} ad, ${s.counts["hasta-no"]} hasta no, ${s.counts["erisim-no"]} erişim no) — risk: ${s.risk}. ` +
    "Metinler değiştirilmedi; kayıtlar maskeli listelenir."
  );
}
