import { and, desc, eq, gte, lte, or, sql } from "drizzle-orm";
import { db } from "@/db";
import { doseDrlHistory } from "@/db/schema";
import { audit } from "./audit";
import { canRunDdl } from "./schemaDdl";
import { dbDownRecently } from "./dbGuard";
import { parseDrlHistoryRow, type DrlHistoryRow } from "@/lib/doseDrl";
import { getSetting, setSetting } from "./settings";
import {
  DRL_SETTING_KEY,
  drlChanges,
  drlSettingKey,
  parseDrlSetting,
  serializeDrlSet,
  type DrlSet,
} from "@/lib/doseDrl";
import type { DrlEntry } from "@/lib/dose";

let historySchema: boolean | null = null;

/**
 * `dose_drl_history` tablosunu **gerekiyorsa** kurar (ölç → kur deseni).
 *
 * Üretimde DDL yetkisi yoksa geçmiş tutulmaz; kaydetme yine başarılıdır —
 * geçmiş, DRL kaydını **engellemez** (kalite referansı yazılamaz olmasın).
 */
export async function ensureDrlHistorySchema(): Promise<boolean> {
  if (historySchema === true) return true;
  if (dbDownRecently()) return false;
  try {
    const probe = await db.execute(sql`select to_regclass('public.dose_drl_history') is not null as ok`);
    const row = ((probe as unknown as { rows?: { ok?: boolean }[] }).rows ?? [])[0] ?? {};
    if (row.ok === true) { historySchema = true; return true; }
  } catch {
    return false;
  }
  if (!(await canRunDdl())) return false;
  try {
    await db.execute(sql.raw(`
      CREATE TABLE IF NOT EXISTS dose_drl_history (
        id serial PRIMARY KEY,
        org text NOT NULL DEFAULT '',
        scope text NOT NULL DEFAULT 'kurum',
        entries jsonb NOT NULL DEFAULT '[]'::jsonb,
        changes jsonb NOT NULL DEFAULT '[]'::jsonb,
        change_count integer NOT NULL DEFAULT 0,
        saved_by integer,
        saved_by_name text NOT NULL DEFAULT '',
        saved_at timestamptz NOT NULL DEFAULT now()
      )`));
    await db.execute(sql.raw(`CREATE INDEX IF NOT EXISTS dose_drl_history_org_idx ON dose_drl_history (org, saved_at)`));
    historySchema = true;
    return true;
  } catch {
    return false;
  }
}

export type DrlScope = "kurum" | "genel" | "yok";
export interface LoadedDrl extends DrlSet {
  scope: DrlScope;
  updatedAt?: string;
  updatedBy?: string;
}

/**
 * Kurumun DRL setini okur.
 *
 * Sıra: **kurum anahtarı** → genel anahtar (`dose.drl`) → yok. Böylece çok
 * kurumlu kurulumda her kurum kendi setini tutar; tek kurumlu kurulumda eski
 * (genel) kayıt aynen çalışmaya devam eder ve panel bunu «genel» diye işaretler.
 *
 * Bozuk JSON sessizce «yok» sayılmaz: `yok` döner ve panel örnek değerlere
 * düşerken kaynağı yazar (kullanıcı kaydettiği değeri görmezse nedeni bellidir).
 */
export async function loadDrl(org?: string | null): Promise<LoadedDrl> {
  const key = drlSettingKey(org);
  const own = parseDrlSetting(await getSetting(key));
  if (own) return { ...own, entries: own.entries, scope: key === DRL_SETTING_KEY ? "genel" : "kurum" };
  if (key !== DRL_SETTING_KEY) {
    const global = parseDrlSetting(await getSetting(DRL_SETTING_KEY));
    if (global) return { ...global, scope: "genel" };
  }
  return { entries: [], scope: "yok" };
}

/**
 * DRL setini yazar ve denetime **yalnız sayısal** değişiklikleri yazar.
 *
 * Kayıt anahtarı kurum kapsamlıdır (`dose.drl.<org>`); hasta verisi yoktur,
 * bu yüzden denetimde bölge + eski/yeni değer tutulabilir (kalite denetimi
 * için gerekli: "eşiği kim ne zaman değiştirdi").
 */
export async function saveDrl(p: {
  entries: DrlEntry[];
  actor: { id: number; username: string; org?: string };
  org?: string | null;
}): Promise<LoadedDrl> {
  const org = p.org ?? p.actor.org ?? "";
  const prev = await loadDrl(org);
  const updatedAt = new Date().toISOString();
  const updatedBy = p.actor.username;
  await setSetting(drlSettingKey(org), serializeDrlSet({ entries: p.entries, updatedAt, updatedBy }));

  const changes = drlChanges(prev.scope === "yok" ? null : prev, p.entries);
  const scope = drlSettingKey(org) === DRL_SETTING_KEY ? "genel" : "kurum";
  // Geçmiş kaydı **engellemez**: yazılamazsa DRL yine kaydedilmiş sayılır.
  if (await ensureDrlHistorySchema()) {
    try {
      await db.insert(doseDrlHistory).values({
        org: org || "",
        scope,
        entries: p.entries,
        changes: changes.slice(0, 64),
        changeCount: changes.length,
        savedBy: p.actor.id,
        savedByName: p.actor.username.slice(0, 80),
        savedAt: new Date(),
      });
    } catch {
      /* geçmiş yazılamadı — sessizce devam, kayıt başarılı */
    }
  }
  await audit(p.actor, "dose.drl_save", "setting", 0, {
    org: org || "",
    scope,
    regions: p.entries.map((e) => e.region),
    changes: changes.slice(0, 24),
    changeCount: changes.length,
  });
  return { entries: p.entries, updatedAt, updatedBy, scope };
}

/** Panelin kaydetme yetkisi: DRL kalite referansıdır (radyolog/yönetici). */
export const DRL_EDIT_ROLES = ["yonetici", "radyolog"] as const;

/**
 * Kurumun DRL sürüm geçmişi (en yeniden eskiye).
 *
 * Kapsam: kullanıcının kurumu **ve** `genel` kayıtlar (tek kurumlu kurulumda
 * eski global kayıtların geçmişi kaybolmasın). Kurum kodu olmayan satırlar
 * genel sayılır.
 */
export async function loadDrlHistory(p: { org?: string | null; limit?: number; at?: string }): Promise<{
  rows: DrlHistoryRow[];
  skipped: number;
  ready: boolean;
}> {
  if (!(await ensureDrlHistorySchema())) return { rows: [], skipped: 0, ready: false };
  const org = (p.org ?? "").trim();
  const limit = Math.max(1, Math.min(50, Math.floor(p.limit ?? 20)));
  const scopeCond = org ? or(eq(doseDrlHistory.org, org), eq(doseDrlHistory.scope, "genel")) : undefined;
  const atMs = p.at ? Date.parse(p.at) : NaN;
  const atCond = Number.isFinite(atMs) ? lte(doseDrlHistory.savedAt, new Date(atMs)) : undefined;
  try {
    const base = db
      .select({
        id: doseDrlHistory.id,
        scope: doseDrlHistory.scope,
        entries: doseDrlHistory.entries,
        changes: doseDrlHistory.changes,
        changeCount: doseDrlHistory.changeCount,
        savedByName: doseDrlHistory.savedByName,
        savedAt: doseDrlHistory.savedAt,
      })
      .from(doseDrlHistory);
    const where = and(...[scopeCond, atCond].filter(Boolean));
    const rows = await (where ? base.where(where) : base).orderBy(desc(doseDrlHistory.savedAt), desc(doseDrlHistory.id)).limit(limit);
    let skipped = 0;
    const parsed: DrlHistoryRow[] = [];
    for (const r of rows) {
      const row = parseDrlHistoryRow({
        id: r.id,
        scope: r.scope,
        entries: r.entries,
        changes: r.changes,
        changeCount: r.changeCount,
        savedByName: r.savedByName,
        savedAt: r.savedAt ? r.savedAt.toISOString() : "",
      });
      if (row) parsed.push(row);
      else skipped++;
    }
    return { rows: parsed, skipped, ready: true };
  } catch {
    return { rows: [], skipped: 0, ready: false };
  }
}
