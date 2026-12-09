/**
 * Kümülatif hasta dozu deposu.
 *
 * Desen `peerAssignRepo` ile aynı: önce **ölç**, yalnız gerekiyorsa ve
 * `canRunDdl()` yetkisi varsa kur. Üretimde (RLS, tablo sahibi olmayan rol)
 * DDL hiç denenmez; tablo yoksa özellik sessizce çalışıyor görünmez —
 * `saveDoseRecord` `null` döner, uç 503 verir.
 *
 * Sınır: karar vermez — kurallar `src/lib/doseCumulative.ts`.
 */
import { and, eq, inArray, sql } from "drizzle-orm";
import { db } from "@/db";
import { doseRecords, studies } from "@/db/schema";
import { audit } from "./audit";
import { canRunDdl } from "./schemaDdl";
import { dbDownRecently } from "./dbGuard";
import { getSetting } from "./settings";
import { CUM_THRESHOLD_KEY, parseCumThresholds, type CumStudy, type CumThresholds, type DoseRecordInput } from "@/lib/doseCumulative";
import { patientFamily } from "@/lib/patientIdentity";
import { listPatientAliases, type PatientAlias } from "./patientAliasRepo";

let schemaState: boolean | null = null;

export async function ensureDoseRecordSchema(): Promise<boolean> {
  if (schemaState === true) return true;
  if (dbDownRecently()) return false;
  try {
    const probe = await db.execute(sql`
      select to_regclass('public.dose_records') is not null as ok`);
    const row = ((probe as unknown as { rows?: { ok?: boolean }[] }).rows ?? [])[0] ?? {};
    if (row.ok === true) {
      // Eski kurulum: tablo var ama cihaz/protokol kolonları olmayabilir.
      const cols = await db.execute(sql`
        select count(*)::int as n from information_schema.columns
        where table_name = 'dose_records' and column_name in ('station_name','protocol_name')`);
      const c = ((cols as unknown as { rows?: { n?: number }[] }).rows ?? [])[0] ?? {};
      if (Number(c.n ?? 0) >= 2) {
        schemaState = true;
        return true;
      }
      if (!(await canRunDdl())) return false;
      await db.execute(sql.raw(`ALTER TABLE dose_records ADD COLUMN IF NOT EXISTS station_name text NOT NULL DEFAULT ''`));
      await db.execute(sql.raw(`ALTER TABLE dose_records ADD COLUMN IF NOT EXISTS protocol_name text NOT NULL DEFAULT ''`));
      schemaState = true;
      return true;
    }
  } catch {
    return false;
  }
  if (!(await canRunDdl())) return false;
  try {
    await db.execute(sql.raw(`
      CREATE TABLE IF NOT EXISTS dose_records (
        id serial PRIMARY KEY,
        study_uid text NOT NULL,
        org text NOT NULL DEFAULT '',
        patient_id text NOT NULL DEFAULT '',
        total_dlp real NOT NULL DEFAULT 0,
        mean_ctdi_vol real NOT NULL DEFAULT 0,
        max_ctdi_vol real NOT NULL DEFAULT 0,
        event_count integer NOT NULL DEFAULT 0,
        source text NOT NULL DEFAULT 'dosya',
        station_name text NOT NULL DEFAULT '',
        protocol_name text NOT NULL DEFAULT '',
        captured_at timestamptz NOT NULL DEFAULT now(),
        captured_by integer,
        captured_by_name text NOT NULL DEFAULT ''
      )`));
    await db.execute(sql.raw(`CREATE UNIQUE INDEX IF NOT EXISTS dose_records_org_study_uq ON dose_records (org, study_uid)`));
    await db.execute(sql.raw(`CREATE INDEX IF NOT EXISTS dose_records_patient_idx ON dose_records (org, patient_id)`));
    schemaState = true;
    return true;
  } catch {
    return false;
  }
}

/** Hasta kimliği özeti — yalnız numaralar (ad/doğum tarihi yok). */
export interface DoseIdentity {
  /** Çalışmanın kendi hasta numarası (ham). */
  patientId: string;
  /** Kümülatif toplamın kanonik numarası (eşleştirme çözüldükten sonra). */
  canonical: string;
  /** Köke bağlanmış diğer numaralar (kendi numarası hariç). */
  aliases: string[];
  merged: boolean;
  /** Depoda bozuk bir eşleştirme döngüsü varsa true — birleştirme yapılmadı. */
  cycle: boolean;
}

export interface StoredDose extends CumStudy {
  patientId: string;
  source: string;
  meanCtdiVol: number;
  maxCtdiVol: number;
  eventCount: number;
}

/** Çalışmayı kurum kapsamında bulur (yoksa hasta bağı kurulamaz). */
async function studyRow(studyUid: string, org: string) {
  const rows = await db
    .select({ patientId: studies.patientId, org: studies.org, stationName: studies.stationName, protocolName: studies.protocolName })
    .from(studies)
    .where(org ? and(eq(studies.studyUid, studyUid), eq(studies.org, org)) : eq(studies.studyUid, studyUid))
    .limit(1);
  return rows[0] ?? null;
}

/**
 * Çalışma doz özetini **upsert** eder (yeniden çekilen RDSR eskisini düzeltir).
 *
 * Hasta bağı: çalışma kaydı varsa `patient_id` kopyalanır; yoksa boş kalır —
 * o zaman kümülatif toplam yalnız bu çalışmayı gösterir (uydurma eşleştirme yok).
 */
export async function saveDoseRecord(p: {
  record: DoseRecordInput;
  actor: { id: number; username: string; org?: string };
  org?: string | null;
}): Promise<StoredDose | null> {
  if (!(await ensureDoseRecordSchema())) return null;
  const org = (p.org ?? p.actor.org ?? "").trim();
  const study = await studyRow(p.record.studyUid, org);
  const patientId = study?.patientId ?? "";
  // Cihaz/protokol çalışma satırından kopyalanır; çalışma yoksa boş (uydurma yok).
  const stationName = study?.stationName ?? "";
  const protocolName = study?.protocolName ?? "";
  const now = new Date();

  await db
    .insert(doseRecords)
    .values({
      studyUid: p.record.studyUid,
      org,
      patientId,
      totalDlp: p.record.totalDlp,
      meanCtdiVol: p.record.meanCtdiVol ?? 0,
      maxCtdiVol: p.record.maxCtdiVol ?? 0,
      eventCount: p.record.eventCount,
      source: p.record.source,
      stationName,
      protocolName,
      capturedAt: now,
      capturedBy: p.actor.id,
      capturedByName: p.actor.username,
    })
    .onConflictDoUpdate({
      target: [doseRecords.org, doseRecords.studyUid],
      set: {
        patientId,
        totalDlp: p.record.totalDlp,
        meanCtdiVol: p.record.meanCtdiVol ?? 0,
        maxCtdiVol: p.record.maxCtdiVol ?? 0,
        eventCount: p.record.eventCount,
        source: p.record.source,
        stationName,
        protocolName,
        capturedAt: now,
        capturedBy: p.actor.id,
        capturedByName: p.actor.username,
      },
    });

  await audit(p.actor, "dose.record_save", "study", p.record.studyUid, {
    org,
    dlp: p.record.totalDlp,
    events: p.record.eventCount,
    source: p.record.source,
    patientLinked: Boolean(patientId),
  }).catch(() => {});

  return {
    studyUid: p.record.studyUid,
    totalDlp: p.record.totalDlp,
    capturedAt: now.toISOString(),
    source: p.record.source,
    patientId,
    meanCtdiVol: p.record.meanCtdiVol ?? 0,
    maxCtdiVol: p.record.maxCtdiVol ?? 0,
    eventCount: p.record.eventCount,
  };
}

/**
 * Çalışmanın hastası için kaydedilmiş dozlar.
 *
 * `patientKnown=false` → çalışma uygulamada yok; toplam yalnız bu çalışmanın
 * kendi kaydıyla sınırlıdır ve panel bunu yazar (sessiz "0 mGy" yok).
 */
export async function patientDoseForStudy(p: {
  studyUid: string;
  org?: string | null;
}): Promise<{ patientKnown: boolean; studies: StoredDose[]; thresholds: CumThresholds; identity: DoseIdentity | null }> {
  const thresholds = parseCumThresholds(await getSetting(CUM_THRESHOLD_KEY, ""));
  const org = (p.org ?? "").trim();
  const empty = { patientKnown: false, studies: [] as StoredDose[], thresholds, identity: null };
  if (!(await ensureDoseRecordSchema())) return empty;
  const study = await studyRow(p.studyUid, org);
  const mapRow = (r: typeof doseRecords.$inferSelect): StoredDose => ({
    studyUid: r.studyUid,
    totalDlp: r.totalDlp,
    capturedAt: r.capturedAt instanceof Date ? r.capturedAt.toISOString() : String(r.capturedAt ?? ""),
    source: r.source,
    patientId: r.patientId,
    meanCtdiVol: r.meanCtdiVol,
    maxCtdiVol: r.maxCtdiVol,
    eventCount: r.eventCount,
  });

  if (!study || !study.patientId) {
    const own = await db.select().from(doseRecords)
      .where(and(eq(doseRecords.studyUid, p.studyUid), eq(doseRecords.org, study?.org ?? org)))
      .limit(1);
    const identity: DoseIdentity = {
      patientId: study?.patientId ?? "",
      canonical: study?.patientId ?? "",
      aliases: [],
      merged: false,
      cycle: false,
    };
    return { patientKnown: Boolean(study), studies: own.map(mapRow), thresholds, identity };
  }

  // Kimlik ailesi: kök + köke çıkan tüm eşleştirilmiş numaralar. Tablo yoksa
  // (migration öncesi) yalnız kendi numarasıyla toplanır — davranış eskisiyle aynı.
  const aliasRows: PatientAlias[] = (await listPatientAliases(study.org)) ?? [];
  const fam = patientFamily(study.patientId, aliasRows);
  const members = fam.cycle ? [study.patientId] : [...new Set([study.patientId, ...fam.members])];
  const rows = await db.select().from(doseRecords)
    .where(and(eq(doseRecords.org, study.org), inArray(doseRecords.patientId, members)))
    .limit(500);
  const aliases = fam.cycle ? [] : members.filter((m) => m !== fam.root);
  return {
    patientKnown: true,
    studies: rows.map(mapRow),
    thresholds,
    identity: {
      patientId: study.patientId,
      canonical: fam.root,
      aliases,
      merged: !fam.cycle && aliases.length > 0,
      cycle: fam.cycle,
    },
  };
}
