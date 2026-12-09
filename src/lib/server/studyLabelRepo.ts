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
import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";
import { db } from "@/db";
import { notifications, studies, studyLabelEvents } from "@/db/schema";
import { canRunDdl } from "./schemaDdl";
import { dbDownRecently } from "./dbGuard";
import {
  STUDY_LABEL_DEFS, STUDY_LABEL_EVENT_LIMIT, foldStudyLabelEvents, isKnownLabelId, labelDefIn,
  labelEventMessage, labelNotifySeverity, nextStudyLabelSeq, recentLabelEvents, shouldNotifyLabel,
  type StudyLabelAction, type StudyLabelDefLike, type StudyLabelEvent, type StudyLabelState,
} from "@/lib/studyLabels";
import { loadNotifyChannels, sendToChannels, summarizeSend } from "./notifyDispatch";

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

const snapshotOf = (
  events: StudyLabelEvent[],
  defs: readonly StudyLabelDefLike[] = STUDY_LABEL_DEFS,
): StudyLabelSnapshot => ({
  state: foldStudyLabelEvents(events, defs),
  history: recentLabelEvents(events, 20),
});

export async function readStudyLabels(
  studyId: number,
  defs: readonly StudyLabelDefLike[] = STUDY_LABEL_DEFS,
): Promise<StudyLabelSnapshot | null> {
  if (!(await ensureStudyLabelSchema())) return null;
  const rows = await db.select().from(studyLabelEvents).where(eq(studyLabelEvents.studyId, studyId)).orderBy(asc(studyLabelEvents.seq));
  return snapshotOf(rows.map(map), defs);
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
  /** Kurum sözlüğü (yerleşik + kuruma özel); verilmezse yalnız yerleşikler geçerli. */
  defs?: readonly StudyLabelDefLike[];
}): Promise<{ changed: boolean; reason?: StudyLabelMutationReason; snapshot: StudyLabelSnapshot } | null> {
  const defs = p.defs ?? STUDY_LABEL_DEFS;
  if (!isKnownLabelId(p.labelId, defs)) return null;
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
    const state = foldStudyLabelEvents(events, defs);
    const active = state.labels.some((l) => l.id === p.labelId);
    if (p.action === "ekle" && active) return { changed: false, reason: "zaten" as const, snapshot: snapshotOf(events, defs) };
    if (p.action === "kaldir" && !active) return { changed: false, reason: "yok" as const, snapshot: snapshotOf(events, defs) };
    if (events.length >= STUDY_LABEL_EVENT_LIMIT) {
      return { changed: false, reason: "limit" as const, snapshot: snapshotOf(events, defs) };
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
      }], defs),
    };
  });
}

/* ── İş listesi: etiket eşlemesi, sayaç ve bildirim (h-label kalanı) ──────── */

/**
 * Çalışma başına **etkin** etiket kimlikleri (tek sorgu).
 *
 * SQL katlaması olay tablosunu JS'e taşımaz: her `(study_id, label_id)` için
 * son olay alınır (`distinct on`), yalnız son olayı `ekle` olanlar döner —
 * yani `foldStudyLabelEvents` ile aynı sonuç, satır başına sabit maliyet.
 */
export async function studyLabelMap(studyIds: readonly number[]): Promise<Map<number, string[]>> {
  const out = new Map<number, string[]>();
  if (!studyIds.length) return out;
  if (!(await ensureStudyLabelSchema())) return out;
  const rows = await db.execute(sql`
    select study_id, label_id from (
      select distinct on (study_id, label_id) study_id, label_id, action
      from study_label_events
      where study_id in (${sql.join(studyIds.map((id) => sql`${id}`), sql`, `)})
      order by study_id, label_id, seq desc
    ) t where action = 'ekle'
    order by study_id, label_id`);
  for (const r of (rows.rows as { study_id: number; label_id: string }[])) {
    const list = out.get(r.study_id) ?? [];
    list.push(r.label_id);
    out.set(r.study_id, list);
  }
  return out;
}

/**
 * Etiket sayaçları (iş listesi rozeti). `org` verilirse yalnız o kurumun
 * çalışmaları sayılır; sayaç **etkin** etiketler üzerindendir (kaldırılan sayılmaz).
 */
export async function labelCounts(org: string): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  if (!(await ensureStudyLabelSchema())) return out;
  const rows = org
    ? await db.execute(sql`
        select l.label_id, count(*)::int as n from (
          select distinct on (study_id, label_id) study_id, label_id, action
          from study_label_events order by study_id, label_id, seq desc
        ) l join studies s on s.id = l.study_id
        where l.action = 'ekle' and s.org = ${org}
        group by l.label_id`)
    : await db.execute(sql`
        select l.label_id, count(*)::int as n from (
          select distinct on (study_id, label_id) study_id, label_id, action
          from study_label_events order by study_id, label_id, seq desc
        ) l where l.action = 'ekle'
        group by l.label_id`);
  for (const r of (rows.rows as { label_id: string; n: number }[])) out.set(r.label_id, Number(r.n) || 0);
  return out;
}

/** Etiketin eklendiği çalışmanın bildirim için gereken alanları. */
export async function studyForLabelNotify(studyId: number): Promise<{ studyUid: string; modality: string; assignedTo: number | null } | null> {
  try {
    const rows = await db
      .select({ studyUid: studies.studyUid, modality: studies.modality, assignedTo: studies.assignedTo })
      .from(studies)
      .where(eq(studies.id, studyId))
      .limit(1);
    return rows[0] ?? null;
  } catch {
    return null;
  }
}

/**
 * Etiket bildirimi (zil): yalnız `acil` / `ikinci-okuma` gibi önemi `orta` ve
 * üstü etiketlerde yazılır (gürültü değil). Çalışma UID'si yoksa **yazılmaz**
 * (kurumlar arası görünürlük olmasın). Mesaj kimliksizdir: hasta adı/numarası
 * ve serbest metin taşımaz.
 */
export async function notifyLabelAdded(p: {
  studyUid: string;
  modality: string;
  labelId: string;
  label: string;
  byName: string;
}): Promise<boolean> {
  const uid = (p.studyUid ?? "").trim();
  if (!uid) return false;
  if (!shouldNotifyLabel(p.labelId)) return false;
  try {
    await db.insert(notifications).values({
      kind: "label",
      severity: labelNotifySeverity(p.labelId),
      studyUid: uid.slice(0, 64),
      message: labelEventMessage({ label: p.label, modality: p.modality, studyUid: uid, byName: p.byName }),
      status: "acik",
    });
    return true;
  } catch {
    return false;
  }
}

/**
 * Etiketi **dış kanallara** (e-posta/SMS/çağrı/webhook) iletir. Kanal yoksa
 * `channels: 0` (hata değil); fonksiyon istisna fırlatmaz — iletişim hatası
 * etiket kaydını düşürmez. Gövde kimliksizdir.
 */
export async function dispatchLabelNotice(p: {
  studyUid: string;
  modality: string;
  labelId: string;
  label: string;
  byName: string;
}): Promise<Record<string, unknown>> {
  if (!shouldNotifyLabel(p.labelId)) return { channels: 0, ok: 0, skipped: "dusuk-onem" };
  const uid = (p.studyUid ?? "").trim();
  if (!uid) return { channels: 0, ok: 0, skipped: "uid-yok" };
  try {
    const { channels, errors } = await loadNotifyChannels();
    if (channels.length === 0) return { channels: 0, ok: 0, configErrors: errors.length };
    const results = await sendToChannels(channels, {
      kind: "study_label",
      severity: labelNotifySeverity(p.labelId),
      studyUid: uid.slice(0, 64),
      modality: p.modality,
      message: labelEventMessage({ label: p.label, modality: p.modality, studyUid: uid, byName: p.byName }),
    });
    return summarizeSend(results);
  } catch {
    return { channels: 0, ok: 0, error: true };
  }
}

/** Son etiket olayları (panel/rozet görünümü için kurum kapsamlı sayaç dışı özet). */
export async function latestLabelEvents(limit = 10): Promise<{ studyId: number; labelId: string; action: string; authorName: string; createdAt: string }[]> {
  if (!(await ensureStudyLabelSchema())) return [];
  const rows = await db
    .select({
      studyId: studyLabelEvents.studyId,
      labelId: studyLabelEvents.labelId,
      action: studyLabelEvents.action,
      authorName: studyLabelEvents.authorName,
      createdAt: studyLabelEvents.createdAt,
    })
    .from(studyLabelEvents)
    .orderBy(desc(studyLabelEvents.id))
    .limit(Math.min(Math.max(limit, 1), 50));
  return rows.map((r) => ({ ...r, createdAt: (r.createdAt ?? new Date()).toISOString() }));
}
