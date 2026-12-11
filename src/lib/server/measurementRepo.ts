/**
 * Ölçüm geçmişi — kurum kapsamlı PostgreSQL deposu (t-privacy / c-measure-history).
 *
 * ## Neden bu dosya var
 *
 * `measurement_history` yalnız `patient_id` ile bağlıydı ve **kurum sütunu
 * yoktu**. Sonuç (ölçüldü, `tests/privacy-tenant-measure.test.ts`): B
 * kurumunun bir kullanıcısı, A kurumunun hasta numarasını bilerek
 * `GET /api/measurements?patientId=…` çağırınca **başka kurumun hasta adını,
 * lezyon etiketlerini ve mm/HU/SUV ölçümlerini** okuyabiliyordu. Yazım tarafı
 * daha ağırdı: aynı üçlü (hasta+tarih+etiket) tekil olduğu için B'nin yazımı
 * `onConflictDoUpdate` ile A'nın satırını **eziyordu** (veri bozulması, geri
 * dönüşü yok).
 *
 * ## Kural
 *
 *  - Her satırın `org` sütunu vardır; okuma **her zaman** kapsam koşuluyla
 *    yapılır (`measurementOrgCondition`). Kapsam `yok` ise **hiçbir satır**
 *    dönmez (fail-closed); koşul unutulursa `undefined` dönüp tüm kurumları
 *    okumak yerine hata verilir.
 *  - Tekillik kurum **içinde**: `(org, patient_id, study_date, label)`.
 *  - Eski satırlar (`org = ''`) geçiş döneminde görünür kalır
 *    (`TENANT_FALLBACK=atanmamis`), ama **yeni yazım** kullanıcının kurumuna
 *    düşer; böylece eski satırı sessizce ezmez.
 *
 * ## Dürüst sınır
 *
 * Şema geçişi (`org` sütunu + yeni tekil dizin) çalışma anında, **yalnız DDL
 * yetkisi varsa** yapılır. Uygulama rolü tablo sahibi değilse geçiş
 * migration'ın işidir: bu durumda modül şemayı **kurulu varsaymaz**, kapsam
 * koşulunu yine de uygular (sütun yoksa sorgu açık hatayla düşer, sessizce
 * kapsamsız okumaya dönmez). Kurum kapsamı **uygulama katmanındadır**; RLS
 * politikası `measurement_history` için bilinçli olarak kurulmaz (satır
 * sahibi hasta numarasıyla belirsizdi) — bu iş kaydı `tenantRlsSql.ts`
 * içindeki muafiyet gerekçesinde yazılıdır.
 */
import { and, asc, eq, sql, type SQL } from "drizzle-orm";
import { db } from "@/db";
import { measurementHistory } from "@/db/schema";
import { canRunDdl } from "./schemaDdl";
import { dbDownRecently } from "./dbGuard";
import { enterTenantScope } from "./tenantContext";
import { canWriteMeasurements, measurementWriteOrg as measurementWriteOrgOf } from "@/lib/measurementTenant";
import type { TenantScope } from "@/lib/tenant";

export { sameOrgForWrite } from "@/lib/measurementTenant";

export interface MeasurementInput {
  patientId: string;
  patientName: string;
  studyDate: string;
  label: string;
  anatomy: string;
  kind: string;
  longMm: number;
  hu: number | null;
  suv: number | null;
}

export interface MeasurementRow {
  patientId: string;
  patientName: string;
  studyDate: string;
  label: string;
  anatomy: string;
  kind: string;
  longMm: number;
  hu: number | null;
  suv: number | null;
}

/** Yazılacak satırın kurumu: izolasyon açıksa etkin kurum, kapalıysa boş. */
export function measurementWriteOrg(scope: TenantScope): string {
  return measurementWriteOrgOf(scope);
}

/**
 * Kapsam → SQL koşulu.
 *
 * `undefined` (koşul yok) **yalnız** izolasyon kapalıyken döner. Kapsam `yok`
 * ise `false` döner: etkin kurumu olmayan oturum ölçüm **okumaz**.
 */
export function measurementOrgCondition(scope: TenantScope): SQL | undefined {
  if (scope.mode === "tum") return undefined;
  if (scope.mode === "yok") return sql`false`;
  return scope.includeUnassigned
    ? sql`(${measurementHistory.org} = ${scope.org} or ${measurementHistory.org} = '')`
    : eq(measurementHistory.org, scope.org);
}

let schemaState: boolean | null = null;

/**
 * `measurement_history.org` sütunu + kurum içi tekil dizin.
 *
 * - Zaten kuruluysa DDL hiç denenmez (sahip olmayan rol `42501` alırdı).
 * - DDL yetkisi yoksa `false` döner; çağıran **kapsamı yine uygular** (sütun
 *   yoksa sorgu hata verir — kapsamsız okumaya düşmez).
 */
export async function ensureMeasurementTenantSchema(): Promise<boolean> {
  if (schemaState !== null) return schemaState;
  if (dbDownRecently()) return false;
  try {
    const probe = await db.execute(sql`
      select
        exists (select 1 from information_schema.columns
                 where table_schema = 'public' and table_name = 'measurement_history'
                   and column_name = 'org') as has_org,
        exists (select 1 from pg_indexes where indexname = 'measurement_history_org_uq') as has_org_uq,
        to_regclass('public.measurement_history') is not null as has_table`);
    const row = ((probe as unknown as { rows?: Record<string, boolean>[] }).rows ?? [])[0] ?? {};
    if (row.has_table !== true) {
      // Tablo hiç yok: migration eksiği. Kapsam yine uygulanır (sorgu düşer).
      schemaState = false;
      return false;
    }
    if (row.has_org === true && row.has_org_uq === true) {
      schemaState = true;
      return true;
    }
    if (!(await canRunDdl())) {
      schemaState = false;
      return false;
    }
    // Sütun eklenirken kurum, zaten kurulu `studies.org` üzerinden
    // **türetilmez**: hasta numarası iki kurumda meşru olarak aynı olabilir ve
    // yanlış eşleme başka kurumun satırını etiketlerdi. Geçiş satırları boş
    // kalır (`includeUnassigned` ile görünür); operatör dilerse elle doldurur.
    await db.execute(sql.raw(`ALTER TABLE measurement_history ADD COLUMN IF NOT EXISTS org text NOT NULL DEFAULT ''`));
    // Eski tekil dizin kurumdan habersizdi: aynı hasta no + tarih + etiket iki
    // kurumda yazılamıyordu (ikinci kurum 23505 alıyordu).
    await db.execute(sql.raw(`DROP INDEX IF EXISTS measurement_history_uq`));
    await db.execute(sql.raw(
      `CREATE UNIQUE INDEX IF NOT EXISTS measurement_history_org_uq ON measurement_history (org, patient_id, study_date, label)`,
    ));
    await db.execute(sql.raw(
      `CREATE INDEX IF NOT EXISTS measurement_history_org_patient_idx ON measurement_history (org, patient_id, study_date)`,
    ));
    schemaState = true;
    return true;
  } catch {
    return false;
  }
}

/** Test/kurulum sonrası şema önbelleğini sıfırlar. */
export function resetMeasurementSchemaCache(): void {
  schemaState = null;
}

const MAX_ROWS = 2000;

/**
 * Kapsam içindeki ölçümleri okur. `patientId` zorunludur: tüm hastaları
 * listeleyen bir yol **yoktur** (veri minimizasyonu).
 */
export async function listMeasurements(
  patientId: string,
  label: string,
  scope: TenantScope,
): Promise<MeasurementRow[]> {
  await ensureMeasurementTenantSchema();
  enterTenantScope(scope); // bağlantı düzeyi kapsam bildirimi (RLS hazırlığı)
  const cond = measurementOrgCondition(scope);
  if (cond === undefined && scope.mode !== "tum") return []; // güvenlik ağı
  const where = cond
    ? and(eq(measurementHistory.patientId, patientId), ...(label ? [eq(measurementHistory.label, label)] : []), cond)
    : label
      ? and(eq(measurementHistory.patientId, patientId), eq(measurementHistory.label, label))
      : eq(measurementHistory.patientId, patientId);
  const rows = await db
    .select()
    .from(measurementHistory)
    .where(where)
    .orderBy(asc(measurementHistory.studyDate))
    .limit(MAX_ROWS);
  return rows.map((r) => ({
    patientId: r.patientId,
    patientName: r.patientName,
    studyDate: r.studyDate,
    label: r.label,
    anatomy: r.anatomy,
    kind: r.kind,
    longMm: r.longMm,
    hu: r.hu,
    suv: r.suv,
  }));
}

/**
 * Ölçümleri yazar (aynı kurum + hasta + tarih + etikette günceller).
 * Çakışma hedefi **kurum dahil** olduğu için başka kurumun satırı ezilmez.
 */
export async function upsertMeasurements(
  entries: MeasurementInput[],
  scope: TenantScope,
  actorId: number | null,
): Promise<number> {
  if (entries.length === 0) return 0;
  if (!canWriteMeasurements(scope)) return 0; // etkin kurum yok → yazım yok (fail-closed)
  await ensureMeasurementTenantSchema();
  enterTenantScope(scope);
  const org = measurementWriteOrg(scope);
  const values = entries.map((e) => ({
    patientId: e.patientId,
    patientName: e.patientName,
    org,
    studyDate: e.studyDate,
    label: e.label,
    anatomy: e.anatomy,
    kind: e.kind,
    longMm: e.longMm,
    hu: e.hu,
    suv: e.suv,
    createdBy: actorId,
  }));
  const excluded = (column: string): SQL => sql.raw(`excluded.${column}`);
  await db
    .insert(measurementHistory)
    .values(values)
    .onConflictDoUpdate({
      target: [measurementHistory.org, measurementHistory.patientId, measurementHistory.studyDate, measurementHistory.label],
      set: {
        longMm: excluded("long_mm"),
        hu: excluded("hu"),
        suv: excluded("suv"),
        anatomy: excluded("anatomy"),
        kind: excluded("kind"),
        patientName: excluded("patient_name"),
        createdBy: excluded("created_by"),
      },
    });
  return values.length;
}
