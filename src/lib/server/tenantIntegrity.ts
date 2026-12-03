/**
 * Kurum bütünlüğü — şema düzeyi (f-kimlik-rbac devamı).
 *
 * `studies.org` uygulama filtresiyle korunuyordu; `reports` satırının hangi
 * kuruma ait olduğu ise **yalnız** `study_id` bağından çıkarılıyordu. Bu
 * modül bunu veritabanında da sabitler:
 *
 *  - `reports.org` sütunu (migration ile eklenir, eski satırlar doldurulur),
 *  - `reports_org_study_fk`: `(org, study_id) → studies(org, id)` bileşik
 *    yabancı anahtar — **başka kurumun çalışmasına bağlı rapor satırı
 *    yazılamaz** (uygulama kodu filtreyi unutsa bile),
 *  - `reports_org_sync_trg`: `org` her zaman çalışmanın kurumundan gelir
 *    (istemci/çağıran ne yazarsa yazsın sessizce düzeltilir),
 *  - `studies(org, id)` benzersiz indeksi (bileşik anahtarın hedefi) ve
 *    `reports(org)` indeksi.
 *
 * Dürüst sınır: bu, **yapısal** bütünlüktür — satır düzeyi RLS değildir.
 * SELECT'ler hâlâ uygulama filtresine (`studyOrgCondition` vb.) bağlıdır;
 * okuma yolunda kurum sütunu filtrelenmezse başka kurumun satırları
 * görülebilir. RLS (her sorguda `SET LOCAL app.org`) ayrı ve daha büyük bir
 * iştir (tüm depolama katmanının kapsam içinde çalıştırılması gerekir).
 */
import { sql, type SQL } from "drizzle-orm";
import { db } from "@/db";
import { withTenantScope } from "./tenantContext";

let ready = false;

/** Aynı süreçte tekrar denemeyi önleyen önbellek (testler sıfırlayabilir). */
export function resetTenantIntegrityCache(): void {
  ready = false;
}

const TRIGGER_FN = `
CREATE OR REPLACE FUNCTION arena_reports_org_sync() RETURNS trigger AS $fn$
BEGIN
  SELECT s.org INTO NEW.org FROM studies s WHERE s.id = NEW.study_id;
  IF NEW.org IS NULL THEN
    RAISE EXCEPTION 'reports.study_id % bulunamadi (kurum turetilemiyor)', NEW.study_id;
  END IF;
  RETURN NEW;
END
$fn$ LANGUAGE plpgsql`;

const ADD_FK = `
DO $do$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'reports_org_study_fk') THEN
    ALTER TABLE reports
      ADD CONSTRAINT reports_org_study_fk
      FOREIGN KEY (org, study_id) REFERENCES studies (org, id)
      ON UPDATE CASCADE ON DELETE CASCADE;
  END IF;
END
$do$`;

/**
 * Eski satırların `org` değerini çalışmasından doldurur. Dönen sayı gerçekten
 * güncellenen satır sayısıdır (idempotent: ikinci koşuda 0).
 */
export async function backfillReportOrgs(exec?: { execute: (q: SQL) => Promise<unknown> }): Promise<number> {
  const res = await (exec ?? db).execute(sql.raw(`
    WITH guncellenen AS (
      UPDATE reports r SET org = s.org
      FROM studies s
      WHERE s.id = r.study_id AND r.org IS DISTINCT FROM s.org
      RETURNING 1
    )
    SELECT count(*)::int AS n FROM guncellenen`));
  const rows = (res as unknown as { rows?: { n: number }[] }).rows ?? [];
  return Number(rows[0]?.n ?? 0);
}

/**
 * Sütun + kısıt + trigger'ı kurar (idempotent; `studies.org` zaten var sayılır —
 * çağıran `ensureTenantSchema` sırasını korur).
 */
export async function ensureReportsTenantIntegrity(): Promise<boolean> {
  if (ready) return true;
  // Şema bakımı sistem geneli bir iştir: bağlantıya **açıkça** global kapsam
  // yazılır (kapsamsız değil). Aksi hâlde RLS açıldığında backfill boş dönerdi.
  return withTenantScope({ mode: "tum" }, () => ensureReportsTenantIntegrityInner());
}

async function ensureReportsTenantIntegrityInner(): Promise<boolean> {
  await db.execute(sql.raw(`ALTER TABLE reports ADD COLUMN IF NOT EXISTS org text NOT NULL DEFAULT ''`));
  await backfillReportOrgs();
  await db.execute(sql.raw(`CREATE UNIQUE INDEX IF NOT EXISTS studies_org_id_uq ON studies (org, id)`));
  await db.execute(sql.raw(`CREATE INDEX IF NOT EXISTS reports_org_idx ON reports (org)`));
  await db.execute(sql.raw(TRIGGER_FN));
  await db.execute(sql.raw(`DROP TRIGGER IF EXISTS reports_org_sync_trg ON reports`));
  await db.execute(sql.raw(
    `CREATE TRIGGER reports_org_sync_trg BEFORE INSERT OR UPDATE OF study_id, org ON reports
       FOR EACH ROW EXECUTE FUNCTION arena_reports_org_sync()`,
  ));
  await db.execute(sql.raw(ADD_FK));
  ready = true;
  return true;
}

export interface TenantIntegrityState {
  column: boolean;
  foreignKey: boolean;
  trigger: boolean;
  uniqueStudyIdx: boolean;
  /** `org` çalışmasıyla uyuşmayan rapor satırı sayısı (0 olmalı). */
  mismatched: number;
}

/** Teşhis: kurulumda bütünlük gerçekten var mı (doküman değil, katalog sorgusu). */
export async function tenantIntegrityState(): Promise<TenantIntegrityState> {
  // Katalog/teşhis sorgusu sistem geneli: açıkça global kapsam.
  return withTenantScope({ mode: "tum" }, () => tenantIntegrityStateInner());
}

async function tenantIntegrityStateInner(): Promise<TenantIntegrityState> {
  const res = await db.execute(sql.raw(`
    SELECT
      (SELECT count(*) FROM information_schema.columns WHERE table_name = 'reports' AND column_name = 'org') > 0 AS column_ok,
      EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'reports_org_study_fk') AS fk_ok,
      EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'reports_org_sync_trg' AND NOT tgisinternal) AS trg_ok,
      EXISTS (SELECT 1 FROM pg_indexes WHERE indexname = 'studies_org_id_uq') AS idx_ok,
      (SELECT count(*)::int FROM reports r JOIN studies s ON s.id = r.study_id WHERE r.org IS DISTINCT FROM s.org) AS mismatched`));
  const row = ((res as unknown as { rows?: Record<string, unknown>[] }).rows ?? [])[0] ?? {};
  return {
    column: row.column_ok === true,
    foreignKey: row.fk_ok === true,
    trigger: row.trg_ok === true,
    uniqueStudyIdx: row.idx_ok === true,
    mismatched: Number(row.mismatched ?? -1),
  };
}
