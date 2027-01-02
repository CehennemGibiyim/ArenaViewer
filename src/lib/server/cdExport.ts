/**
 * Hasta CD'si paketleyici (w-export) — DB + depolama + ZIP katmanı.
 *
 * Akış: çalışmanın `stored_files` kayıtları okunur → her dosya çözülür →
 * başlık anahtarları çıkarılır (`dicomHeader`) → CD ağacı ve `DICOMDIR` kurulur
 * (`dicomCd`) → tek ZIP: `DICOMDIR`, `INDEX.HTML`, `README.TXT`, isteğe bağlı
 * `RAPOR.TXT` ve `DICOM/…` dosyaları.
 *
 * DÜRÜST SINIRLAR:
 *  - Bozuk/DICOM olmayan/anahtarı eksik dosya **sessizce atılmaz**: README ve
 *    yanıt başlıklarındaki `excluded` sayısıyla raporlanır.
 *  - Sınırlar (`CD_MAX_FILES`, `CD_MAX_BYTES`) aşılırsa 413 döner; kırpma yok.
 *  - Görüntüleyici yazılımı paketlenmez; ticari görüntüleyici uyumluluğu test
 *    edilmedi (README'de yazılı).
 *  - DICOM dosyaları ZIP içinde **sıkıştırılmadan** (level 0) saklanır: DICOM
 *    zaten sıkıştırılmış olabilir, CPU/bellek sınırı korunur.
 */
import { zipSync } from "fflate";
import { and, desc, eq } from "drizzle-orm";
import { db } from "@/db";
import { reports, storedFiles, studies } from "@/db/schema";
import { decryptBuffer } from "@/lib/server/crypto";
import { fileStorage } from "@/lib/server/storage";
import { studyUidCondition } from "@/lib/server/tenantRepo";
import type { TenantScope } from "@/lib/tenant";
import { readDicomKeys } from "@/lib/dicomHeader";
import { createHash } from "node:crypto";
import { signCdManifest } from "./cdManifestSig";
import {
  buildCdIndexHtml, buildCdReadme, buildCdReportText, buildCdSha256Manifest, buildDicomDir, cdExportProblems, CD_FILES, groupCdTree,
  safeCdEntryName,
  type CdExcludedFile, type CdPatient, type CdSourceFile,
} from "@/lib/dicomCd";

export interface CdExportStats {
  files: number;
  bytes: number;
  excluded: number;
  excludedNames: string[];
  studies: number;
  series: number;
  reportIncluded: boolean;
  /** SHA256SUMS.TXT HMAC ile imzalandı mı? (anahtar halkası yoksa false) */
  manifestSigned: boolean;
  dicomDirBytes: number;
  zipBytes: number;
}

export type CdExportResult =
  | { ok: true; zip: Uint8Array; fileName: string; stats: CdExportStats; patients: CdPatient[] }
  | { ok: false; status: number; code: string; error: string; excluded?: CdExcludedFile[] };

const countTree = (patients: readonly CdPatient[]) => {
  const studiesCount = patients.reduce((n, p) => n + p.studies.length, 0);
  const seriesCount = patients.reduce((n, p) => n + p.studies.reduce((m, s) => m + s.series.length, 0), 0);
  const images = patients.reduce((n, p) => n + p.studies.reduce((m, s) => m + s.series.reduce((k, se) => k + se.images.length, 0), 0), 0);
  return { studiesCount, seriesCount, images };
};

/** ZIP içi güvenli ad: yol ayırıcı ve `..` temizlenir. */
const zipName = safeCdEntryName;

/**
 * Çalışmanın CD paketini üretir. Aynı UID birden çok kurumda bulunabilir; paket
 * `scope` içindeki çalışmadan üretilir (verilmezse kurum ayrımı yapılmaz).
 */
export async function buildCdExport(studyUid: string, opts: { includeReport?: boolean; orgLabel?: string; scope?: TenantScope } = {}): Promise<CdExportResult> {
  const uid = (studyUid ?? "").trim();
  if (!uid) return { ok: false, status: 400, code: "uid-yok", error: "Çalışma UID'si gerekli." };

  const study = (await db.select().from(studies).where(studyUidCondition(uid, opts.scope ?? { mode: "tum" })).limit(1))[0];
  if (!study) return { ok: false, status: 404, code: "calisma-yok", error: "Çalışma bulunamadı." };

  const files = await db
    .select({ id: storedFiles.id, name: storedFiles.name, size: storedFiles.size, path: storedFiles.path })
    .from(storedFiles)
    .where(eq(storedFiles.studyId, study.id))
    .orderBy(storedFiles.id);
  if (files.length === 0) {
    return {
      ok: false, status: 409, code: "dosya-yok",
      error: "Bu çalışmaya yüklenmiş DICOM dosyası yok. CD yalnız sunucuya yüklenmiş dosyalardan üretilir.",
    };
  }

  const sources: CdSourceFile[] = [];
  const preExcluded: CdExcludedFile[] = [];
  const bytesById = new Map<string, Uint8Array>();
  let totalBytes = 0;
  for (const f of files) {
    const id = String(f.id);
    let bytes: Uint8Array;
    try {
      const raw = await fileStorage().get(f.path);
      if (!raw) {
        preExcluded.push({ id, name: f.name, reasons: ["depoda bulunamadı"] });
        continue;
      }
      bytes = new Uint8Array(decryptBuffer(raw));
    } catch (e) {
      console.error("CD dosyası okunamadı:", f.id, e);
      preExcluded.push({ id, name: f.name, reasons: ["okunamadı (depolama/şifre çözme hatası)"] });
      continue;
    }
    const keys = readDicomKeys(bytes);
    // CD **yalnız bu çalışmaya** aittir: DICOM'daki StudyInstanceUID hedefle
    // uyuşmuyorsa dosya pakete girmez (başka çalışmanın verisi sızmasın).
    if (keys.studyInstanceUid && keys.studyInstanceUid !== study.studyUid) {
      preExcluded.push({ id, name: f.name, reasons: ["farklı çalışma (StudyInstanceUID uyuşmuyor)"] });
      continue;
    }
    sources.push({ id, name: f.name, keys });
    bytesById.set(id, bytes);
    totalBytes += bytes.length;
  }

  const grouping = groupCdTree(sources);
  const excluded = [...preExcluded, ...grouping.excluded];
  const problems = cdExportProblems({ fileCount: grouping.included, byteCount: totalBytes });
  if (problems.length > 0) {
    // Dosya yokluğu ayrı bir durumdur; sınır ihlali 413.
    const empty = grouping.included === 0;
    return {
      ok: false,
      status: empty ? 422 : 413,
      code: empty ? "dicom-yok" : "sinir-asildi",
      error: empty
        ? "CD'ye konabilecek geçerli DICOM dosyası yok (bozuk/DICOM olmayan/anahtar eksik)."
        : problems.join(" "),
      excluded,
    };
  }

  const { studiesCount, seriesCount, images } = countTree(grouping.patients);
  const generatedAt = new Date().toISOString();
  const firstPatient = grouping.patients[0];

  // Onaylı rapor (isteğe bağlı): yalnız `onaylandi` durumundaki **son** revizyon.
  let reportText: string | null = null;
  if (opts.includeReport !== false) {
    const r = (await db
      .select({
        findingsText: reports.findingsText, impression: reports.impression, recommendation: reports.recommendation,
        approvedBy: reports.approvedBy, approvedAt: reports.approvedAt,
      })
      .from(reports)
      .where(and(eq(reports.studyId, study.id), eq(reports.status, "onaylandi")))
      .orderBy(desc(reports.id))
      .limit(1))[0];
    if (r) {
      reportText = buildCdReportText({
        patientName: firstPatient?.name ?? "",
        patientId: firstPatient?.patientId ?? "",
        studyDate: firstPatient?.studies[0]?.studyDate ?? "",
        modality: firstPatient?.studies[0]?.series[0]?.modality ?? "",
        findings: r.findingsText,
        impression: r.impression,
        recommendation: r.recommendation,
        approvedBy: r.approvedBy,
        approvedAt: r.approvedAt ? new Date(r.approvedAt).toLocaleString("tr-TR") : "",
      });
    }
  }

  const firstStudyUid = grouping.patients[0]?.studies[0]?.studyUid ?? study.studyUid;
  const dicomDir = buildDicomDir(grouping.patients, { fileSetUid: fileSetUidFor(firstStudyUid), fileSetId: "ATIKVIEWER" });
  const indexHtml = buildCdIndexHtml(grouping.patients, {
    generatedAt: new Date(generatedAt).toLocaleString("tr-TR"),
    org: opts.orgLabel,
    reportIncluded: reportText !== null,
    excludedCount: excluded.length,
  });
  const readme = buildCdReadme({
    generatedAt: new Date(generatedAt).toLocaleString("tr-TR"),
    org: opts.orgLabel,
    studies: studiesCount,
    series: seriesCount,
    images,
    excluded,
    reportIncluded: reportText !== null,
    source: `ATIKVIEWER · çalışma ${study.studyUid}`,
  });

  const enc = new TextEncoder();
  const entries: Record<string, Uint8Array> = {
    [CD_FILES.dicomDir]: dicomDir,
    [CD_FILES.index]: enc.encode(indexHtml),
    [CD_FILES.readme]: enc.encode(readme),
  };
  if (reportText) entries[CD_FILES.report] = enc.encode(reportText);
  for (const p of grouping.patients) {
    for (const st of p.studies) {
      for (const se of st.series) {
        for (const im of se.images) {
          const bytes = bytesById.get(im.sourceId);
          if (bytes) entries[zipName(im.fileId)] = bytes;
        }
      }
    }
  }

  // CD içerik bütünlüğü için SHA256SUMS.TXT manifesti (tüm girişler, kendisi hariç).
  const manifestRows = Object.entries(entries).map(([filePath, bytes]) => ({
    path: filePath,
    sha256: createHash("sha256").update(bytes).digest("hex"),
  }));
  const manifestText = buildCdSha256Manifest(manifestRows);
  entries[CD_FILES.sha256] = enc.encode(manifestText);
  // Manifestin kendisi hariç tüm girdiler manifestte; imza manifest metnini kapsar.
  const manifestSig = signCdManifest(manifestText);
  if (manifestSig) entries[CD_FILES.sha256Sig] = enc.encode(manifestSig);

  // DICOM baytları sıkıştırılmaz (level 0); metin dosyaları da aynı ayarla
  // saklanır — böylece CD içeriği görüntüleyici için bayt-bayt aynıdır.
  const zip = zipSync(entries, { level: 0 });
  const excludedNames = excluded.slice(0, 20).map((e) => `${e.name} (${e.reasons.join(", ")})`);
  return {
    ok: true,
    zip,
    fileName: `hasta-cd-${slug(study.studyUid)}.zip`,
    stats: {
      files: images,
      bytes: totalBytes,
      excluded: excluded.length,
      excludedNames,
      studies: studiesCount,
      series: seriesCount,
      reportIncluded: reportText !== null,
      manifestSigned: manifestSig !== null,
      dicomDirBytes: dicomDir.length,
      zipBytes: zip.length,
    },
    patients: grouping.patients,
  };
}

function slug(s: string): string {
  return s.replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60) || "calisma";
}

/** Çalışma UID'sinden `2.25.` tabanlı dosya kümesi UID'i (hash). */
export function fileSetUidFor(studyUid: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < studyUid.length; i++) {
    h ^= studyUid.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  const tail = String(h) + String(studyUid.length).padStart(3, "0");
  return `2.25.${tail}`;
}
