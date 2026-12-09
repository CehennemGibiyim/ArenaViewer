/**
 * Kuruma özel etiket sözlüğü (h-label kalanı).
 *
 * Desen `studyLabelRepo`/`peerConferenceRepo` ile aynı: **önce ölç**, tablo
 * yoksa ve `canRunDdl()` varsa kur. Kurulu üretimde DDL denenmez.
 *
 * Neden ayrı tablo: yerleşik etiketler kodda sabittir (sürümle gelir), kurumun
 * kendi etiketleri kuruma özeldir ve **silinmez** — emekliye ayrılır. Silme
 * olay geçmişindeki kimlikleri tanımsız bırakıp etiketleri görünmez kılardı;
 * bu yüzden `retired` bayrağı kullanılır (geçmiş append-only kalır).
 *
 * Kurallar (slug, tekillik, sınırlar) `src/lib/studyLabels.ts`.
 */
import { and, asc, eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { studyLabelVocabulary } from "@/db/schema";
import { canRunDdl } from "./schemaDdl";
import { dbDownRecently } from "./dbGuard";
import {
  addCustomLabel,
  mergeLabelVocabulary,
  type CustomLabelResult,
  type CustomLabelRow,
  type StudyLabelDefView,
} from "@/lib/studyLabels";

let schemaState: boolean | null = null;

export async function ensureStudyLabelVocabularySchema(): Promise<boolean> {
  if (schemaState === true) return true;
  if (dbDownRecently()) return false;
  try {
    const probe = await db.execute(sql`select to_regclass('public.study_label_vocabulary') is not null as ok`);
    const row = ((probe as unknown as { rows?: { ok?: boolean }[] }).rows ?? [])[0] ?? {};
    if (row.ok === true) { schemaState = true; return true; }
  } catch {
    return false; // ölçemiyorsak DDL denemeyiz
  }
  if (!(await canRunDdl())) return false;
  try {
    await db.execute(sql.raw(`
      CREATE TABLE IF NOT EXISTS study_label_vocabulary (
        id serial PRIMARY KEY,
        org text NOT NULL DEFAULT '',
        label_id text NOT NULL,
        label text NOT NULL,
        tone text NOT NULL DEFAULT 'slate',
        retired boolean NOT NULL DEFAULT false,
        created_by integer REFERENCES users(id) ON DELETE SET NULL,
        created_by_name text NOT NULL DEFAULT '',
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now()
      )`));
    await db.execute(sql.raw(`CREATE UNIQUE INDEX IF NOT EXISTS study_label_vocabulary_org_label_uq ON study_label_vocabulary (org, label_id)`));
    await db.execute(sql.raw(`CREATE INDEX IF NOT EXISTS study_label_vocabulary_org_idx ON study_label_vocabulary (org)`));
    schemaState = true;
    return true;
  } catch {
    return false;
  }
}

const map = (r: typeof studyLabelVocabulary.$inferSelect): CustomLabelRow & { createdByName: string; createdAt: string } => ({
  id: r.labelId,
  label: r.label,
  tone: (r.tone as CustomLabelRow["tone"]) ?? "slate",
  retired: r.retired,
  createdByName: r.createdByName,
  createdAt: (r.createdAt ?? new Date()).toISOString(),
});

/** Kurumun kendi etiketleri (emekliler dahil — geçmiş görünür kalsın). */
export async function listCustomLabels(org: string): Promise<(CustomLabelRow & { createdByName: string; createdAt: string })[]> {
  if (!(await ensureStudyLabelVocabularySchema())) return [];
  const cond = org ? eq(studyLabelVocabulary.org, org) : eq(studyLabelVocabulary.org, "");
  const rows = await db.select().from(studyLabelVocabulary).where(cond).orderBy(asc(studyLabelVocabulary.label));
  return rows.map(map);
}

/** Yerleşik + kurum sözlüğü (arayüz ve katlama için tek kaynak). */
export async function vocabularyForOrg(org: string): Promise<StudyLabelDefView[]> {
  const custom = await listCustomLabels(org);
  return mergeLabelVocabulary(custom);
}

/**
 * Yeni kurum etiketi. Tekillik DB'de `(org, label_id)` ile de kilitlidir;
 * yarışta unique ihlali `{ok:false}` döner (409 → 400 eşlemesi çağıranda).
 */
export async function createCustomLabel(
  org: string,
  raw: unknown,
  actor: { id: number | null; name: string },
): Promise<CustomLabelResult & { rows?: CustomLabelRow[] }> {
  if (!(await ensureStudyLabelVocabularySchema())) {
    return { ok: false, error: "Etiket sözlüğü bu kurulumda kullanılamıyor (şema kurulamadı)." };
  }
  const existing = await listCustomLabels(org);
  const v = addCustomLabel(existing, raw);
  if (!v.ok) return v;
  try {
    await db.insert(studyLabelVocabulary).values({
      org: org || "",
      labelId: v.value.id,
      label: v.value.label,
      tone: v.value.tone,
      createdBy: actor.id,
      createdByName: (actor.name ?? "").slice(0, 120),
    });
  } catch {
    return { ok: false, error: "Etiket kaydedilemedi (kimlik bu kurumda zaten olabilir)." };
  }
  return { ok: true, value: v.value, rows: await listCustomLabels(org) };
}

/**
 * Emekliye ayır / geri aç. **Silme yoktur**: geçmiş olaylar kimliğe bağlı kalır,
 * emekli etiket yalnız yeni işaretlemede önerilmez.
 */
export async function setCustomLabelRetired(
  org: string,
  labelId: string,
  retired: boolean,
): Promise<{ ok: true; rows: CustomLabelRow[] } | { ok: false; error: string }> {
  if (!(await ensureStudyLabelVocabularySchema())) return { ok: false, error: "Etiket sözlüğü kullanılamıyor." };
  const cond = org
    ? and(eq(studyLabelVocabulary.org, org), eq(studyLabelVocabulary.labelId, labelId))
    : and(eq(studyLabelVocabulary.org, ""), eq(studyLabelVocabulary.labelId, labelId));
  const upd = await db
    .update(studyLabelVocabulary)
    .set({ retired, updatedAt: new Date() })
    .where(cond)
    .returning({ id: studyLabelVocabulary.id });
  if (!upd.length) return { ok: false, error: "Etiket bulunamadı." };
  return { ok: true, rows: await listCustomLabels(org) };
}

/** Kurum etiketini yeniden adlandırma yok — kimlik sabit, ad düzeltilebilir. */
export async function renameCustomLabel(
  org: string,
  labelId: string,
  label: string,
): Promise<{ ok: true; rows: CustomLabelRow[] } | { ok: false; error: string }> {
  if (!(await ensureStudyLabelVocabularySchema())) return { ok: false, error: "Etiket sözlüğü kullanılamıyor." };
  const text = String(label ?? "").replace(/\s+/g, " ").trim();
  if (text.length < 2 || text.length > 40) return { ok: false, error: "Etiket adı 2–40 karakter olmalı." };
  const cond = org
    ? and(eq(studyLabelVocabulary.org, org), eq(studyLabelVocabulary.labelId, labelId))
    : and(eq(studyLabelVocabulary.org, ""), eq(studyLabelVocabulary.labelId, labelId));
  try {
    const upd = await db
      .update(studyLabelVocabulary)
      .set({ label: text, updatedAt: new Date() })
      .where(cond)
      .returning({ id: studyLabelVocabulary.id });
    if (!upd.length) return { ok: false, error: "Etiket bulunamadı." };
  } catch {
    return { ok: false, error: "Ad güncellenemedi (aynı ad zaten olabilir)." };
  }
  return { ok: true, rows: await listCustomLabels(org) };
}
