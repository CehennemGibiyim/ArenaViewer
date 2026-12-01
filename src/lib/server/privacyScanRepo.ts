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
 * Tarama sınırlıdır: en çok 500 çalışma, 500 rapor ve 2000 ek satır; her metin
 * 200k karaktere kırpılır. `clinical_info` şifreli olduğu için okurken çözülür,
 * sonuç yalnız bellekte tutulur.
 */
import { eq, inArray, or } from "drizzle-orm";
import { db } from "@/db";
import { peerReviews, reportAddenda, reportVersions, reports, studies } from "@/db/schema";
import { decryptText, isEncrypted } from "@/lib/server/crypto";
import { scanReports, type LeakScanResult, type ReportTextInput } from "@/lib/identityLeakScan";

export const MAX_SCAN_STUDIES = 500;
export const MAX_SCAN_REPORTS = 500;
export const MAX_SCAN_EXTRAS = 2000;

export interface ErasureScanOutcome {
  scan: LeakScanResult;
  studyCount: number;
  reportCount: number;
  /** Taranan çalışma kimlikleri — onay sonrası yeniden tarama için (bellekte). */
  studyIds: number[];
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

/**
 * Hasta kimliğiyle eşleşen çalışmaların rapor metinlerini tarar (yalnız okuma).
 *
 * `studyIds` verilirse çalışma araması yapılmaz: onaydan **sonra** kimlik
 * kolonları anonimleştiği için çalışmalar ada/numaraya göre bulunamaz; çağıran
 * onay öncesi kimlikleri ve id listesini elinde tutar.
 */
export async function scanIdentityLeaksForErasure(input: {
  patientId: string;
  accession?: string;
  patientName?: string;
  studyIds?: number[];
}): Promise<ErasureScanOutcome> {
  const provided = Array.isArray(input.studyIds) ? input.studyIds.filter((n) => Number.isInteger(n)) : null;
  const where = input.accession
    ? or(eq(studies.accession, input.accession), eq(studies.patientId, input.patientId))
    : eq(studies.patientId, input.patientId);
  const studyRows = provided
    ? provided.length
      ? await db.select({ id: studies.id, patientName: studies.patientName }).from(studies).where(inArray(studies.id, provided))
      : []
    : await db
        .select({ id: studies.id, patientName: studies.patientName })
        .from(studies)
        .where(where)
        .limit(MAX_SCAN_STUDIES);
  const ids = provided ?? studyRows.map((r) => r.id);
  const patientName = (input.patientName ?? "").trim() || studyRows.find((r) => r.patientName)?.patientName || "";
  if (!ids.length) {
    return {
      studyCount: 0,
      reportCount: 0,
      studyIds: [],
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

  const scan = scanReports(inputs, { patientName, patientId: input.patientId, accession: input.accession });
  // Sınıra takıldıysa bunu saklamayız: "hepsi tarandı" sanılmasın.
  const capped =
    ids.length >= MAX_SCAN_STUDIES || repRows.length >= MAX_SCAN_REPORTS || extras.rows >= MAX_SCAN_EXTRAS;
  if (!capped) return { studyCount: ids.length, reportCount: repRows.length, studyIds: ids, scan };
  return {
    studyCount: ids.length,
    reportCount: repRows.length,
    studyIds: ids,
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

/** Eşleşen çalışmaların kimlik alanları (anonimleştirme öncesi tarama için). */
export async function studyIdentityForErasure(
  patientId: string,
  accession = ""
): Promise<{ patientName: string; count: number; ids: number[] }> {
  const where = accession ? or(eq(studies.accession, accession), eq(studies.patientId, patientId)) : eq(studies.patientId, patientId);
  const rows = await db
    .select({ id: studies.id, patientName: studies.patientName })
    .from(studies)
    .where(where)
    .limit(MAX_SCAN_STUDIES);
  return { patientName: rows.find((r) => r.patientName)?.patientName ?? "", count: rows.length, ids: rows.map((r) => r.id) };
}
