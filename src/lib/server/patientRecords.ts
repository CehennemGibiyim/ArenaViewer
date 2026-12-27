/**
 * Hasta numarasını **çalışma dışında** taşıyan kayıtlar — tek liste.
 *
 * Numara `studies` dışında da durur: ölçüm geçmişi, lezyon defteri, doz kaydı,
 * numara eşleştirmesi, HBYS sonuç kuyruğu ve emekli kimlik defteri. HL7
 * birleştirmesi (A40) yalnız çalışmayı taşırsa hastanın eski ölçümleri kaybolmuş
 * görünür; KVKK onayı yalnız çalışmayı anonimleştirirse numara diğer tablolarda
 * açıkça kalır ve başvuru "tamamlandı" diye kapanır. İki akış da buradan geçer.
 *
 * Yeni bir tablo hasta numarası taşıyorsa buraya eklenmelidir;
 * `tests/patient-records.test.ts` şemadaki sütunları bu listeyle karşılaştırır.
 *
 * Bilinçli olarak dışarıda kalan: `erasure_requests` (başvurunun kendi kanıtı),
 * `audit_logs` (yalnız eklenir) ve DICOM dosyaları.
 */
import { and, eq, exists, inArray, not, or, sql, type SQL } from "drizzle-orm";
import { alias, type AnyPgColumn } from "drizzle-orm/pg-core";
import { db } from "@/db";
import { doseRecords, hisResults, legacyPatientIds, lesionRegistry, measurementHistory, patientAliases, triageDecisions } from "@/db/schema";
import { isPlaceholderPatientId } from "@/lib/patientIdentity";
import type { TenantScope } from "@/lib/tenant";
import { encryptText } from "./crypto";
import { doseRecordIdsOfPatient } from "./doseRecordRepo";
import { studyOrgConditionFor } from "./tenantRepo";

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/** Hasta numarası taşıyan tablolar; eski kurulumda bazıları henüz açılmamış olabilir. */
const RECORD_TABLES = ["measurement_history", "lesion_registry", "dose_records", "patient_aliases", "his_results", "legacy_patient_ids", "triage_decisions"] as const;
type RecordTable = (typeof RECORD_TABLES)[number];

async function presentTables(): Promise<Set<RecordTable>> {
  const names = sql.join(RECORD_TABLES.map((t) => sql`${t}`), sql`, `);
  const res = await db.execute(sql`select table_name as t from information_schema.tables where table_schema = 'public' and table_name in (${names})`);
  return new Set((res.rows as { t: RecordTable }[]).map((r) => r.t));
}

const scoped = (match: SQL | undefined, scope: TenantScope, org: AnyPgColumn): SQL | undefined =>
  and(match, studyOrgConditionFor(scope, sql`${org}`));

export interface PatientRecordCounts {
  measurements: number;
  lesions: number;
  doses: number;
  aliases: number;
  hisResults: number;
  retiredIds: number;
  triageDecisions: number;
}

const zero = (): PatientRecordCounts => ({ measurements: 0, lesions: 0, doses: 0, aliases: 0, hisResults: 0, retiredIds: 0, triageDecisions: 0 });

/** Değişecek satırlar yazımdan **önce** bulunur (doz numarası şifrelidir, SQL'de aranamaz). */
export interface PatientRecordPlan {
  present: Set<RecordTable>;
  doseIds: number[];
}

export async function planPatientRecords(patientId: string, scope: TenantScope): Promise<PatientRecordPlan> {
  const present = await presentTables();
  return { present, doseIds: present.has("dose_records") ? await doseRecordIdsOfPatient(new Set([patientId]), scope) : [] };
}

export interface AnonymizeInput {
  patientId: string;
  /** Kayıtlara yazılacak başvuruya özgü numara (`anonymizedRecordId`). */
  anonId: string;
  anonName: string;
  /**
   * Hastanın **bütün** çalışmaları mı kapsanıyor? Erişim numarasıyla daraltılmış
   * başvuruda ölçüm/lezyon/eşleştirme hastanın diğer çalışmalarına da aittir ve
   * değiştirilmez; yalnız çalışmaya bağlı kayıtlar anonimleşir.
   */
  wholePatient: boolean;
  studies: readonly { studyUid: string; accession: string }[];
}

/** Kimlik kolonlarını anonimleştirir; yalnız iki numarayı bağlayan satırlar silinir. */
export async function anonymizePatientRecords(tx: Tx, plan: PatientRecordPlan, p: AnonymizeInput, scope: TenantScope): Promise<PatientRecordCounts> {
  const n = zero();
  const uids = p.studies.map((s) => s.studyUid).filter(Boolean);
  const accessions = p.studies.map((s) => s.accession).filter(Boolean);

  if (p.wholePatient && plan.present.has("measurement_history")) {
    n.measurements = (await tx.update(measurementHistory).set({ patientName: p.anonName, patientId: p.anonId })
      .where(scoped(eq(measurementHistory.patientId, p.patientId), scope, measurementHistory.org))
      .returning({ id: measurementHistory.id })).length;
  }
  if (p.wholePatient && plan.present.has("lesion_registry")) {
    n.lesions = (await tx.update(lesionRegistry).set({ patientKey: p.anonId })
      .where(scoped(eq(lesionRegistry.patientKey, p.patientId), scope, lesionRegistry.org))
      .returning({ id: lesionRegistry.id })).length;
  }
  if (plan.present.has("dose_records")) {
    const match = or(
      uids.length ? inArray(doseRecords.studyUid, uids) : undefined,
      p.wholePatient && plan.doseIds.length ? inArray(doseRecords.id, plan.doseIds) : undefined,
    );
    if (match) {
      n.doses = (await tx.update(doseRecords).set({ patientId: encryptText(p.anonId) })
        .where(scoped(match, scope, doseRecords.org))
        .returning({ id: doseRecords.id })).length;
    }
  }
  // Eşleştirme ve emekli kimlik satırı iki numaradan ibarettir; anonimleşmiş hâli
  // anlam taşımaz, bu yüzden silinir (tıbbi kayıt değildir).
  if (p.wholePatient && plan.present.has("patient_aliases")) {
    n.aliases = (await tx.delete(patientAliases)
      .where(scoped(or(eq(patientAliases.alias, p.patientId), eq(patientAliases.canonical, p.patientId)), scope, patientAliases.org))
      .returning({ id: patientAliases.id })).length;
  }
  if (p.wholePatient && plan.present.has("legacy_patient_ids")) {
    n.retiredIds = (await tx.delete(legacyPatientIds)
      .where(scoped(or(eq(legacyPatientIds.oldId, p.patientId), eq(legacyPatientIds.newId, p.patientId)), scope, legacyPatientIds.org))
      .returning({ id: legacyPatientIds.id })).length;
  }
  if (plan.present.has("his_results")) {
    // Kuyruk satırında kurum yok: izolasyon açıkken ya da başvuru daraltılmışken
    // yalnız bu çalışmalara bağlı satırlar değişir.
    const tied = or(
      uids.length ? inArray(hisResults.studyUid, uids) : undefined,
      accessions.length ? inArray(hisResults.accessionNumber, accessions) : undefined,
    );
    const all = scope.mode === "tum" && p.wholePatient;
    if (all || tied) {
      n.hisResults = (await tx.update(hisResults).set({ patientId: p.anonId })
        .where(and(eq(hisResults.patientId, p.patientId), all ? undefined : tied))
        .returning({ id: hisResults.id })).length;
    }
  }
  if (plan.present.has("triage_decisions")) {
    // Triyaj karar kayıtları çalışmaya bağlı: tüm hasta için tüm kararlar,
    // çalışmaya daraltılmış başvuruda ise yalnız bu çalışmaların kararları.
    const tied = uids.length ? inArray(triageDecisions.studyUid, uids) : undefined;
    const all = scope.mode === "tum" && p.wholePatient;
    if (all || tied) {
      n.triageDecisions = (await tx.update(triageDecisions).set({ patientId: p.anonId })
        .where(and(eq(triageDecisions.patientId, p.patientId), all ? undefined : tied))
        .returning({ id: triageDecisions.id })).length;
    }
  }
  return n;
}

/**
 * HL7 birleştirmesi: kayıtları eski numaradan yenisine taşır.
 *
 * Aynı gün ve aynı etiketle iki numarada da ölçüm varsa hangisinin doğru olduğu
 * bilinemez: satır ezilmez, eski numarada kalır ve `conflicts` ile bildirilir.
 */
export async function movePatientRecords(from: string, to: string, scope: TenantScope): Promise<PatientRecordCounts & { conflicts: number }> {
  const n = { ...zero(), conflicts: 0 };
  if (isPlaceholderPatientId(from) || isPlaceholderPatientId(to)) return n;
  const plan = await planPatientRecords(from, scope);
  await db.transaction(async (tx) => {
    if (plan.present.has("measurement_history")) {
      const other = alias(measurementHistory, "diger");
      const taken = tx.select({ x: sql`1` }).from(other).where(and(
        eq(other.org, measurementHistory.org), eq(other.patientId, to),
        eq(other.studyDate, measurementHistory.studyDate), eq(other.label, measurementHistory.label),
      ));
      const mine = scoped(eq(measurementHistory.patientId, from), scope, measurementHistory.org);
      n.measurements = (await tx.update(measurementHistory).set({ patientId: to })
        .where(and(mine, not(exists(taken)))).returning({ id: measurementHistory.id })).length;
      n.conflicts += (await tx.select({ id: measurementHistory.id }).from(measurementHistory).where(mine)).length;
    }
    if (plan.present.has("lesion_registry")) {
      const other = alias(lesionRegistry, "diger");
      const taken = tx.select({ x: sql`1` }).from(other).where(and(
        eq(other.org, lesionRegistry.org), eq(other.patientKey, to), eq(other.clientId, lesionRegistry.clientId),
      ));
      const mine = scoped(eq(lesionRegistry.patientKey, from), scope, lesionRegistry.org);
      n.lesions = (await tx.update(lesionRegistry).set({ patientKey: to })
        .where(and(mine, not(exists(taken)))).returning({ id: lesionRegistry.id })).length;
      n.conflicts += (await tx.select({ id: lesionRegistry.id }).from(lesionRegistry).where(mine)).length;
    }
    if (plan.doseIds.length) {
      n.doses = (await tx.update(doseRecords).set({ patientId: encryptText(to) })
        .where(inArray(doseRecords.id, plan.doseIds)).returning({ id: doseRecords.id })).length;
    }
    if (plan.present.has("patient_aliases")) {
      // Eski numaraya bağlanmış numaralar yeni numaraya bağlanır; "yeni → eski"
      // satırı birleştirmeden sonra kendine döneceği için kaldırılır.
      await tx.delete(patientAliases)
        .where(scoped(and(eq(patientAliases.alias, to), eq(patientAliases.canonical, from)), scope, patientAliases.org));
      n.aliases = (await tx.update(patientAliases).set({ canonical: to })
        .where(scoped(eq(patientAliases.canonical, from), scope, patientAliases.org)).returning({ id: patientAliases.id })).length;
    }
    if (plan.present.has("triage_decisions")) {
      // Triyaj karar satırı (org, study_id) üzerinde tektir: hedef numarada
      // aynı çalışmaya ait karar varsa birleşme çakışması — satır ezilmez,
      // eski numarada kalır ve conflicts ile bildirilir.
      const other = alias(triageDecisions, "diger");
      const taken = tx.select({ x: sql`1` }).from(other).where(and(
        eq(other.org, triageDecisions.org), eq(other.studyId, triageDecisions.studyId),
      ));
      const mine = scoped(eq(triageDecisions.patientId, from), scope, triageDecisions.org);
      n.triageDecisions = (await tx.update(triageDecisions).set({ patientId: to })
        .where(and(mine, not(exists(taken)))).returning({ id: triageDecisions.id })).length;
      n.conflicts += (await tx.select({ id: triageDecisions.id }).from(triageDecisions).where(mine)).length;
    }
  });
  return n;
}
