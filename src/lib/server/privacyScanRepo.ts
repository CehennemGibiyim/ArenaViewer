/**
 * Erasure (veri sahibi başvurusu) için kimlik sızıntısı taraması — t-privacy.
 *
 * Onay **kimlik kolonlarını** anonimleştirir; rapor serbest metni ve DICOM
 * pikselleri temizlenmez. Bu katman, onaydan önce/sonra hangi raporlarda hasta
 * adı/numarası/erişim numarası geçtiğini **maskeli** olarak çıkarır. Hiçbir
 * metni değiştirmez; yalnız okur (otomatik redaksiyon tıbbi kaydı bozar).
 *
 * Tarama sınırlıdır: en çok 500 çalışma ve 500 rapor; her metin 200k karaktere
 * kırpılır. `clinical_info` şifreli olduğu için okurken çözülür, sonuç yalnız
 * bellekte tutulur.
 */
import { and, eq, inArray, or } from "drizzle-orm";
import { db } from "@/db";
import { reports, studies } from "@/db/schema";
import { decryptText, isEncrypted } from "@/lib/server/crypto";
import { scanReports, type LeakScanResult, type ReportTextInput } from "@/lib/identityLeakScan";

export const MAX_SCAN_STUDIES = 500;
export const MAX_SCAN_REPORTS = 500;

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

/** Hasta kimliğiyle eşleşen çalışmaların rapor metinlerini tarar (yalnız okuma). */
export async function scanIdentityLeaksForErasure(input: {
  patientId: string;
  accession?: string;
  patientName?: string;
}): Promise<ErasureScanOutcome> {
  const where = input.accession
    ? or(eq(studies.accession, input.accession), eq(studies.patientId, input.patientId))
    : eq(studies.patientId, input.patientId);
  const studyRows = await db
    .select({ id: studies.id, patientName: studies.patientName })
    .from(studies)
    .where(where)
    .limit(MAX_SCAN_STUDIES);
  const ids = studyRows.map((r) => r.id);
  const patientName = (input.patientName ?? "").trim() || studyRows.find((r) => r.patientName)?.patientName || "";
  if (!ids.length) {
    return {
      studyCount: 0,
      reportCount: 0,
      scan: scanReports([], { patientName, patientId: input.patientId, accession: input.accession }),
    };
  }
  const repRows = await db
    .select({
      id: reports.id,
      studyId: reports.studyId,
      findingsText: reports.findingsText,
      impression: reports.impression,
      recommendation: reports.recommendation,
      technique: reports.technique,
      clinicalInfo: reports.clinicalInfo,
    })
    .from(reports)
    .where(inArray(reports.studyId, ids))
    .limit(MAX_SCAN_REPORTS);

  const inputs: ReportTextInput[] = repRows.map((r) => ({
    reportId: r.id,
    studyId: r.studyId,
    fields: {
      bulgular: r.findingsText ?? "",
      izlenim: r.impression ?? "",
      öneri: r.recommendation ?? "",
      teknik: r.technique ?? "",
      "klinik-bilgi": safeDecrypt(r.clinicalInfo ?? ""),
    },
  }));

  const scan = scanReports(inputs, { patientName, patientId: input.patientId, accession: input.accession });
  // Sınıra takıldıysa bunu saklamayız: "hepsi tarandı" sanılmasın.
  const capped = ids.length >= MAX_SCAN_STUDIES || repRows.length >= MAX_SCAN_REPORTS;
  if (!capped) return { studyCount: ids.length, reportCount: repRows.length, scan };
  return {
    studyCount: ids.length,
    reportCount: repRows.length,
    scan: {
      ...scan,
      note: scan.note ?? "tarama-sinirli",
      summary: `${scan.summary} Tarama sınırı (en çok ${MAX_SCAN_STUDIES} çalışma / ${MAX_SCAN_REPORTS} rapor) doldu; kalan kayıtlar elle incelenmelidir.`,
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

/** Eşleşen çalışmaların kimlik alanları (anonimleştirme öncesi tarama için). */
export async function studyIdentityForErasure(patientId: string, accession = ""): Promise<{ patientName: string; count: number }> {
  const where = accession ? or(eq(studies.accession, accession), eq(studies.patientId, patientId)) : eq(studies.patientId, patientId);
  const rows = await db
    .select({ id: studies.id, patientName: studies.patientName })
    .from(studies)
    .where(where)
    .limit(MAX_SCAN_STUDIES);
  return { patientName: rows.find((r) => r.patientName)?.patientName ?? "", count: rows.length };
}
