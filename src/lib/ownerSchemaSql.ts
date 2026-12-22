/**
 * `drizzle-kit push`'un **taşımadığı** ve yalnız tablo sahibinin kurabildiği
 * nesnelerin saf SQL tanımı (veritabanı importu yok).
 *
 * İki aile:
 *  - **Kurum bütünlüğü** (`tenantIntegrityDdl`): `reports.org` tetikleyicisi ve
 *    `(org, study_id) → studies(org, id)` bileşik yabancı anahtarı.
 *  - **Denetim koruması** (`auditGuardDdl`): `audit_logs` üzerinde UPDATE/DELETE
 *    engeli (yalnız ekleme).
 *
 * Neden ayrı dosya: bunları önce yalnız uygulama kuruyordu. Önerilen kurulumda
 * uygulama **sahip olmayan** rolle bağlanır ve DDL yapamaz; sonuçta ikisi de
 * hiç kurulmuyordu (`docker compose` kurulumunda ölçüldü). Artık sahip rolle
 * koşan `scripts/rls-setup.ts` ile uygulama **aynı** metni kullanır; ayrışma
 * olmaz. Betik imajda tek başına çalıştığı için bu dosya hiçbir şey içe aktarmaz.
 */

/** `reports.org` her yazımda çalışmasından türetilir (istemciden yazılmaz). */
const REPORTS_ORG_TRIGGER_FN = `
CREATE OR REPLACE FUNCTION arena_reports_org_sync() RETURNS trigger AS $fn$
BEGIN
  SELECT s.org INTO NEW.org FROM studies s WHERE s.id = NEW.study_id;
  IF NEW.org IS NULL THEN
    RAISE EXCEPTION 'reports.study_id % bulunamadi (kurum turetilemiyor)', NEW.study_id;
  END IF;
  RETURN NEW;
END
$fn$ LANGUAGE plpgsql`;

const REPORTS_ORG_FK = `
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
 * Eski satırların `org` değerini çalışmasından doldurur; kaç satırın gerçekten
 * değiştiğini döndürür (idempotent: ikinci koşuda 0).
 */
export const REPORTS_ORG_BACKFILL_SQL = `
    WITH guncellenen AS (
      UPDATE reports r SET org = s.org
      FROM studies s
      WHERE s.id = r.study_id AND r.org IS DISTINCT FROM s.org
      RETURNING 1
    )
    SELECT count(*)::int AS n FROM guncellenen`;

/** Kurum bütünlüğü DDL'i, uygulanma sırasıyla (her ifade idempotenttir). */
export function tenantIntegrityDdl(): string[] {
  return [
    `ALTER TABLE reports ADD COLUMN IF NOT EXISTS org text NOT NULL DEFAULT ''`,
    REPORTS_ORG_BACKFILL_SQL,
    `CREATE UNIQUE INDEX IF NOT EXISTS studies_org_id_uq ON studies (org, id)`,
    `CREATE INDEX IF NOT EXISTS reports_org_idx ON reports (org)`,
    REPORTS_ORG_TRIGGER_FN,
    `DROP TRIGGER IF EXISTS reports_org_sync_trg ON reports`,
    `CREATE TRIGGER reports_org_sync_trg BEFORE INSERT OR UPDATE OF study_id, org ON reports
       FOR EACH ROW EXECUTE FUNCTION arena_reports_org_sync()`,
    REPORTS_ORG_FK,
  ];
}

/** `audit_logs` yalnız eklemeye açıktır: UPDATE/DELETE veritabanında reddedilir. */
export function auditGuardDdl(): string[] {
  return [
    `CREATE OR REPLACE FUNCTION audit_logs_immutable() RETURNS trigger AS $$ BEGIN RAISE EXCEPTION 'audit_logs yalnızca eklemeye açıktır'; END; $$ LANGUAGE plpgsql`,
    `DROP TRIGGER IF EXISTS audit_logs_guard ON audit_logs`,
    `CREATE TRIGGER audit_logs_guard BEFORE UPDATE OR DELETE ON audit_logs FOR EACH ROW EXECUTE FUNCTION audit_logs_immutable()`,
  ];
}

/** Sahip rolle kurulan nesnelerin varlığı — tek katalog sorgusu. */
export const OWNER_OBJECTS_SQL = `
  SELECT
    EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'reports_org_study_fk') AS reports_fk,
    EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'reports_org_sync_trg' AND NOT tgisinternal) AS reports_trigger,
    EXISTS (SELECT 1 FROM pg_indexes WHERE schemaname = 'public' AND indexname = 'studies_org_id_uq') AS studies_unique,
    EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'audit_logs_guard' AND NOT tgisinternal) AS audit_guard`;
