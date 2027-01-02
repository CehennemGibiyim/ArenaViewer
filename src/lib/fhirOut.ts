/**
 * FHIR R4 çıkış kurucusu — DiagnosticReport (e-fhir-in çıkış yolu).
 *
 * Saf fonksiyondur; ağ yok (gönderim `src/lib/server/fhirSend.ts`, uç
 * `POST /api/his/fhir/report`). Alanlar, gelen DiagnosticReport'u okuyan
 * `diagnosticReportToResult` (`resultPull.ts`) ile aynı sözleşmeyi izler;
 * round-trip testi bunu sabitler.
 *
 * Dürüstlük sınırları:
 *  - Hasta numarası, erişim numarası ve sonuç metni olmadan kaynak KURULMAZ.
 *  - Durum yalnız final/amended/corrected/appended olabilir (okuyucunun
 *    kabul kümesi); bilinmeyen durum reddedilir, uydurulmaz.
 *  - `conclusion` CodeableConcept yerine `conclusionText` yazılır: okuyucumuz
 *    metni yalnız dizgi olarak okur; nesne göndermek geri okumayı bozar.
 *  - Kaynak `id` erişim numarasından türetilir (FHIR kimlik kümesiyle sınırlı);
 *    aynı raporun tekrar gönderimi aynı kimliği taşır.
 */
import type { FhirResource } from "./fhirIn";

export interface DiagnosticReportInput {
  /** subject.identifier[].value — zorunlu. */
  patientId: string;
  /** identifier[accession sistemi].value — zorunlu. */
  accessionNumber: string;
  /** code.coding[].code (DICM). Tanınmazsa okuyucu metinden tahmin eder. */
  modality?: string;
  /** code.text (okuyucuda bodyPart/description olur). */
  description?: string;
  bodyPart?: string;
  /** Sonuç metni — zorunlu (conclusionText). */
  text: string;
  /** final | amended | corrected | appended (varsayılan final). */
  status?: string;
  /** ISO zaman → effectiveDateTime (+ issued varsayılanı olarak). */
  effectiveAt?: string;
  /** Çalışma UID'i → imagingStudy referansı. */
  studyUid?: string;
  /** Kaynak kimliği; verilmezse erişimden türetilir. */
  id?: string;
}

const VALID_STATUS = new Set(["final", "amended", "corrected", "appended"]);

/** Erişim numarasından FHIR `id` türetir ([A-Za-z0-9-.]{1,64}). */
export function fhirReportId(accession: string, explicit?: string): string {
  const clean = (explicit ?? "").trim().replace(/[^A-Za-z0-9.-]/g, "-").replace(/^-+|-+$/g, "").slice(0, 64);
  if (clean) return clean;
  const fromAcc = accession.trim().replace(/[^A-Za-z0-9.-]/g, "-").replace(/^-+|-+$/g, "").slice(0, 58);
  return fromAcc ? `atik-${fromAcc}` : "atik-report";
}

export function buildDiagnosticReport(
  input: DiagnosticReportInput,
  now: Date = new Date(),
): FhirResource | { error: string } {
  const patientId = (input.patientId ?? "").trim();
  const accession = (input.accessionNumber ?? "").trim();
  const text = (input.text ?? "").trim();
  if (!patientId) return { error: "patientId gerekli" };
  if (!accession) return { error: "accessionNumber gerekli" };
  if (!text) return { error: "sonuç metni (text) gerekli" };

  const status = (input.status ?? "final").trim().toLowerCase();
  if (!VALID_STATUS.has(status)) {
    return { error: "status final, amended, corrected veya appended olmalı" };
  }

  const modality = (input.modality ?? "").trim().toUpperCase();
  const codeText = (input.description ?? "").trim() || (input.bodyPart ?? "").trim();
  const effective = (input.effectiveAt ?? "").trim() || now.toISOString();

  const resource: FhirResource = {
    resourceType: "DiagnosticReport",
    id: fhirReportId(accession, input.id),
    status,
    category: modality ? [{ coding: [{ system: "http://dicom.org/resources/ontology/DICM", code: modality }] }] : [],
    code: {
      coding: modality ? [{ system: "http://dicom.org/resources/ontology/DICM", code: modality, display: codeText || modality }] : [],
      ...(codeText ? { text: codeText } : {}),
    },
    subject: { identifier: [{ system: "urn:atikviewer:patient-id", value: patientId }] },
    identifier: [{ system: "urn:atikviewer:accession", value: accession }],
    effectiveDateTime: effective,
    issued: effective,
    conclusionText: text,
    ...(input.studyUid?.trim()
      ? { imagingStudy: [{ reference: `ImagingStudy/${input.studyUid.trim()}` }] }
      : {}),
  };
  return resource;
}
