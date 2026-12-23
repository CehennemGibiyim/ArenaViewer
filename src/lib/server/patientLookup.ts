/**
 * Hasta kimliğiyle çalışma arama — **tek** yol.
 *
 * `studies.patient_id` ve `patient_name` AES-GCM ile, her yazımda **farklı**
 * şifreli metinle saklanır. Bu yüzden SQL'de `patient_id = '…'` hiçbir satırla
 * eşleşmez ve hata da vermez: sorgu sessizce 0 satır döner. KVKK silme akışı
 * tam bu nedenle başvuruyu "onaylandı, kalan kimlik yok" diye kapatıp hiçbir
 * çalışmayı anonimleştirmiyordu. Eşleştirme şifre **çözülerek** yapılır.
 *
 * Tarama kimlik sırasıyla sayfalanır; üst sınır yoktur (önceki sürüm yalnız ilk
 * 2000 çalışmaya bakıyordu, yeni hastalar hiç bulunmuyordu). Kurum kapsamı hem
 * sorguya yazılır hem de bağlantıya çağıran tarafından bildirilir: aynı hasta
 * numarası iki kurumda farklı kişilere ait olabilir.
 */
import { and, asc, gt, type SQL } from "drizzle-orm";
import { db } from "@/db";
import { studies } from "@/db/schema";
import { isPlaceholderPatientId } from "@/lib/patientIdentity";
import type { TenantScope } from "@/lib/tenant";
import { decryptText, UNREADABLE_TEXT } from "./crypto";
import { studyOrgCondition } from "./tenantRepo";

/** Bir sayfada okunan çalışma sayısı (bellek sabit kalır). */
export const PATIENT_SCAN_PAGE = 1000;

export interface PatientStudyMatch {
  id: number;
  studyUid: string;
  accession: string;
  patientId: string;
  patientName: string;
}

export interface PatientStudyScan {
  matches: PatientStudyMatch[];
  /** Anahtarı halkada olmadığı için okunamayan satır sayısı ("yok" sayılmaz). */
  unreadable: number;
}

/**
 * Kapsamdaki çalışmalardan ölçüte uyanları döndürür. `accept` çözülmüş hasta
 * numarasını (kırpılmış) ve erişim numarasını alır.
 */
export async function scanPatientStudies(
  scope: TenantScope,
  accept: (row: { patientId: string; accession: string }) => boolean,
): Promise<PatientStudyScan> {
  const out: PatientStudyScan = { matches: [], unreadable: 0 };
  if (scope.mode === "yok") return out;
  const org = studyOrgCondition(scope);
  let last = 0;
  for (;;) {
    const after: SQL = gt(studies.id, last);
    const rows = await db
      .select({
        id: studies.id, studyUid: studies.studyUid, accession: studies.accession,
        patientId: studies.patientId, patientName: studies.patientName,
      })
      .from(studies)
      .where(org ? and(after, org) : after)
      .orderBy(asc(studies.id))
      .limit(PATIENT_SCAN_PAGE);
    for (const r of rows) {
      const patientId = decryptText(r.patientId).trim();
      if (patientId === UNREADABLE_TEXT) out.unreadable++;
      if (!accept({ patientId, accession: r.accession })) continue;
      out.matches.push({ id: r.id, studyUid: r.studyUid, accession: r.accession, patientId, patientName: decryptText(r.patientName) });
    }
    if (rows.length < PATIENT_SCAN_PAGE) return out;
    last = rows[rows.length - 1]!.id;
  }
}

/**
 * Hasta numarası **birebir** eşleşen çalışmalar. Hastayı ayırt etmeyen değer
 * (boş, `-`, anonim) hiçbir şeyle eşleşmez: tek bir HL7 mesajı numarasız tüm
 * çalışmaların adını değiştirememeli.
 */
export async function findStudiesByPatientId(patientId: string, scope: TenantScope): Promise<PatientStudyMatch[]> {
  const target = patientId.trim();
  if (isPlaceholderPatientId(target)) return [];
  return (await scanPatientStudies(scope, (r) => r.patientId === target)).matches;
}
