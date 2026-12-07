/**
 * Ekip çalışma etiketi deposu (h-label).
 *
 * Desen `peerAssignRepo`/`doseDrlRepo` ile aynı: önce **ölç**, tablo yoksa ve
 * DDL yetkisi varsa kur. Kurulu üretimde DDL denenmez.
 *
 * Append-only: ekleme/kaldırma yeni satır yazar; geçmiş silinmez. Eşzamanlı iki
 * kullanıcı için çalışma satırı `select … for update` ile kilitlenir, yeni `seq`
 * kilit altında üretilir; `(study_id, seq)` benzersiz indeksi yarışı DB'de de
 * reddeder. Kurallar (sözlük, katlama, sürüm) `src/lib/studyLabels.ts` içinde.
 */
import { asc, eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { studyLabelEvents } from "@/db/schema";
import { canRunDdl } from "./schemaDdl";
import { dbDownRecently } from "./dbGuard";
import {
  STUDY_LABEL_EVENT_LIMIT, foldStudyLabelEvents, isStudyLabelId, nextStudyLabelSeq, recentLabelEvents,
  type StudyLabelAction, type StudyLabelEvent, type StudyLabelState,
} from "@/lib/studyLabels";

let schemaState: boolean | null = null;

export async function ensureStudyLabelSchema(): Promise<boolean> {
  if (schemaState === true) return true;
  if (dbDownRecently()) return false;
  try {
    const probe = await db.execute(sql`select to_regclass('public.study_label_events') is not null as ok`);
    const row = ((probe as unknown as { rows?: { ok?: boolean }[] }).rows ?? [])[0] ?? {};
    if (row.ok === true) { schemaState = true; return true; }
  } catch {
    return false; // ölçemiyorsak DDL denemeyiz
  }
  if (!(await canRunDdl())) return false;
  try {
    await db.execute(sql.raw(`
      CREATE TABLE IF NOT EXISTS study_label_events (
        id serial PRIMARY KEY,
        study_id integer NOT NULL REFERENCES studies(id) ON DELETE CASCADE,
        seq integer NOT NULL,
        label_id text NOT NULL,
        action text NOT NULL,
        author_id integer REFERENCES users(id) ON DELETE SET NULL,
        author_name text NOT NULL DEFAULT '',
        created_at timestamptz NOT NULL DEFAULT now()
      )`));
    await db.execute(sql.raw(`CREATE UNIQUE INDEX IF NOT EXISTS study_label_events_study_seq_uq ON study_label_events (study_id, seq)`));
    await db.execute(sql.raw(`CREATE INDEX IF NOT EXISTS study_label_events_study_idx ON study_label_events (study_id)`));
    schemaState = true;
    return true;
  } catch {
    return false;
  }
}

const map = (r: typeof studyLabelEvents.$inferSelect): StudyLabelEvent => ({
  seq: r.seq,
  labelId: r.labelId,
  action: r.action === "kaldir" ? "kaldir" : "ekle",
  authorId: r.authorId,
  authorName: r.authorName,
  createdAt: r.createdAt.toISOString(),
});

export interface StudyLabelSnapshot {
  state: StudyLabelState;
  /** Son 20 olay, yeniden eskiye. */
  history: StudyLabelEvent[];
}

const snapshotOf = (events: StudyLabelEvent[]): StudyLabelSnapshot => ({
  state: foldStudyLabelEvents(events),
  history: recentLabelEvents(events, 20),
});

export async function readStudyLabels(studyId: number): Promise<StudyLabelSnapshot | null> {
  if (!(await ensureStudyLabelSchema())) return null;
  const rows = await db.select().from(studyLabelEvents).where(eq(studyLabelEvents.studyId, studyId)).orderBy(asc(studyLabelEvents.seq));
  return snapshotOf(rows.map(map));
}

export type StudyLabelMutationReason = "zaten" | "yok" | "limit";

/**
 * Etiket ekler/kaldırır. Değişiklik yoksa olay YAZILMAZ (idempotent) ve
 * `changed:false` + neden döner; böylece çift tıklama geçmişi şişirmez.
 */
export async function mutateStudyLabel(p: {
  studyId: number;
  labelId: string;
  action: StudyLabelAction;
  authorId: number | null;
  authorName: string;
}): Promise<{ changed: boolean; reason?: StudyLabelMutationReason; snapshot: StudyLabelSnapshot } | null> {
  if (!isStudyLabelId(p.labelId)) return null;
  if (!(await ensureStudyLabelSchema())) return null;
  return db.transaction(async (tx) => {
    // Çalışma satırı kilidi: aynı çalışmaya eşzamanlı yazım serileşir.
    await tx.execute(sql`select id from studies where id = ${p.studyId} for update`);
    const rows = await tx
      .select()
      .from(studyLabelEvents)
      .where(eq(studyLabelEvents.studyId, p.studyId))
      .orderBy(asc(studyLabelEvents.seq));
    const events = rows.map(map);
    const state = foldStudyLabelEvents(events);
    const active = state.labels.some((l) => l.id === p.labelId);
    if (p.action === "ekle" && active) return { changed: false, reason: "zaten" as const, snapshot: snapshotOf(events) };
    if (p.action === "kaldir" && !active) return { changed: false, reason: "yok" as const, snapshot: snapshotOf(events) };
    if (events.length >= STUDY_LABEL_EVENT_LIMIT) {
      return { changed: false, reason: "limit" as const, snapshot: snapshotOf(events) };
    }
    const seq = nextStudyLabelSeq(state.version);
    await tx.insert(studyLabelEvents).values({
      studyId: p.studyId,
      seq,
      labelId: p.labelId,
      action: p.action,
      authorId: p.authorId,
      authorName: p.authorName.slice(0, 120),
    });
    return {
      changed: true,
      snapshot: snapshotOf([...events, {
        seq, labelId: p.labelId, action: p.action, authorId: p.authorId,
        authorName: p.authorName.slice(0, 120), createdAt: new Date().toISOString(),
      }]),
    };
  });
}
