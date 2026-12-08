import { and, desc, eq, gte, lte, or, sql } from "drizzle-orm";
import { db } from "@/db";
import { appSettings, doseDrlHistory } from "@/db/schema";
import { audit } from "./audit";
import { canRunDdl } from "./schemaDdl";
import { dbDownRecently } from "./dbGuard";
import {
  DRL_APPROVAL_DEFAULT, DRL_REVOKE_DEFAULT, approvalModeSettingKey, canApproveDrl, canRejectDrl, canRevokeDrl,
  parseApprovalMode, parseDrlHistoryRow, parseRejectReason, parseRevokeMode, revokeModeSettingKey,
  type DrlApprovalMode, type DrlHistoryRow, type DrlReviewStatus, type DrlRevokeMode,
} from "@/lib/doseDrl";
import { buildDrlQueue, type DrlQueueSummary } from "@/lib/doseDrlQueue";
import { getSetting, setSetting } from "./settings";
import {
  DRL_SETTING_KEY,
  drlChanges,
  parseDrlPayload,
  drlSettingKey,
  parseDrlSetting,
  serializeDrlSet,
  type DrlSet,
} from "@/lib/doseDrl";
import type { DrlEntry } from "@/lib/dose";

/** Kurum onay politikası: `izin` (varsayılan, hemen geçerli) | `zorunlu` (onay şart). */
export async function loadApprovalMode(org?: string | null): Promise<DrlApprovalMode> {
  try {
    const raw = await getSetting(approvalModeSettingKey(org));
    return parseApprovalMode(raw) ?? DRL_APPROVAL_DEFAULT;
  } catch {
    return DRL_APPROVAL_DEFAULT;
  }
}

/** Onay politikasını yazar; değişiklik denetime yazılır. */
export async function saveApprovalMode(p: {
  mode: DrlApprovalMode;
  actor: { id: number; username: string; org?: string };
  org?: string | null;
}): Promise<boolean> {
  try {
    await setSetting(approvalModeSettingKey(p.org), p.mode);
  } catch {
    return false;
  }
  await audit(p.actor, "dose.drl_approval_mode", "setting", approvalModeSettingKey(p.org), {
    scope: (p.org ?? "") ? "kurum" : "genel",
    mode: p.mode,
  });
  return true;
}

/**
 * Kurum **geri alma** politikası: `izin` (varsayılan) | `ayri_kisi`.
 *
 * Okunamazsa varsayılan döner — ama `ayri_kisi` yazılmışken okunamaması
 * geri almayı serbest bırakmamalı: bu yüzden çağıran `revokeDrlHistory`
 * okuma hatasında **kısıtlayıcı** davranır (aşağıda `revokeModeSafe`).
 */
export async function loadRevokeMode(org?: string | null): Promise<DrlRevokeMode> {
  try {
    const raw = await getSetting(revokeModeSettingKey(org));
    return parseRevokeMode(raw) ?? DRL_REVOKE_DEFAULT;
  } catch {
    return DRL_REVOKE_DEFAULT;
  }
}

/**
 * Geri alma **yazımı** için mod: ayar okunamazsa `ayri_kisi` varsayılır.
 * Neden: politika «onayı veren geri alamaz» ise ve ayar okunamıyorsa, sessizce
 * serbest bırakmak kuralı delmek olurdu; kilit yönünde hata yapılır ve uç
 * gerekçeyi kullanıcıya söyler.
 */
async function revokeModeStrict(org?: string | null): Promise<{ mode: DrlRevokeMode; readFailed: boolean }> {
  try {
    const raw = await getSetting(revokeModeSettingKey(org));
    const mode = parseRevokeMode(raw) ?? DRL_REVOKE_DEFAULT;
    // Ayar hiç yoksa (null) varsayılan; okuma hatası catch'te yakalanır.
    return { mode, readFailed: false };
  } catch {
    return { mode: "ayri_kisi", readFailed: true };
  }
}

/** Geri alma politikasını yazar; değişiklik denetime yazılır. */
export async function saveRevokeMode(p: {
  mode: DrlRevokeMode;
  actor: { id: number; username: string; org?: string };
  org?: string | null;
}): Promise<boolean> {
  try {
    await setSetting(revokeModeSettingKey(p.org), p.mode);
  } catch {
    return false;
  }
  await audit(p.actor, "dose.drl_revoke_mode", "setting", revokeModeSettingKey(p.org), {
    scope: (p.org ?? "") ? "kurum" : "genel",
    mode: p.mode,
  });
  return true;
}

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
    if (row.ok === true) {
      // Eski kurulum: tablo var, onay kolonları olmayabilir.
      const cols = await db.execute(sql`
        select count(*)::int as n from information_schema.columns
        where table_name = 'dose_drl_history' and column_name in
          ('status','approved_by','approved_by_name','approved_at','reject_reason','rejected_by','rejected_by_name','rejected_at',
           'revoke_reason','revoked_by','revoked_by_name','revoked_at')`);
      const c = ((cols as unknown as { rows?: { n?: number }[] }).rows ?? [])[0] ?? {};
      // 12 kolonun hepsi yoksa DDL denenir: eksik kolonla çalışmak «sessizce
      // iz kaybetmek» demektir (geri alma gerekçesi yazılamaz).
      if (Number(c.n ?? 0) >= 12) { historySchema = true; return true; }
      if (!(await canRunDdl())) return false;
      await db.execute(sql.raw(`ALTER TABLE dose_drl_history ADD COLUMN IF NOT EXISTS status text NOT NULL DEFAULT 'bekliyor'`));
      await db.execute(sql.raw(`ALTER TABLE dose_drl_history ADD COLUMN IF NOT EXISTS approved_by integer`));
      await db.execute(sql.raw(`ALTER TABLE dose_drl_history ADD COLUMN IF NOT EXISTS approved_by_name text NOT NULL DEFAULT ''`));
      await db.execute(sql.raw(`ALTER TABLE dose_drl_history ADD COLUMN IF NOT EXISTS approved_at timestamptz`));
      await db.execute(sql.raw(`ALTER TABLE dose_drl_history ADD COLUMN IF NOT EXISTS reject_reason text NOT NULL DEFAULT ''`));
      await db.execute(sql.raw(`ALTER TABLE dose_drl_history ADD COLUMN IF NOT EXISTS rejected_by integer`));
      await db.execute(sql.raw(`ALTER TABLE dose_drl_history ADD COLUMN IF NOT EXISTS rejected_by_name text NOT NULL DEFAULT ''`));
      await db.execute(sql.raw(`ALTER TABLE dose_drl_history ADD COLUMN IF NOT EXISTS rejected_at timestamptz`));
      await db.execute(sql.raw(`ALTER TABLE dose_drl_history ADD COLUMN IF NOT EXISTS revoke_reason text NOT NULL DEFAULT ''`));
      await db.execute(sql.raw(`ALTER TABLE dose_drl_history ADD COLUMN IF NOT EXISTS revoked_by integer`));
      await db.execute(sql.raw(`ALTER TABLE dose_drl_history ADD COLUMN IF NOT EXISTS revoked_by_name text NOT NULL DEFAULT ''`));
      await db.execute(sql.raw(`ALTER TABLE dose_drl_history ADD COLUMN IF NOT EXISTS revoked_at timestamptz`));
      historySchema = true;
      return true;
    }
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
        saved_at timestamptz NOT NULL DEFAULT now(),
        status text NOT NULL DEFAULT 'bekliyor',
        approved_by integer,
        approved_by_name text NOT NULL DEFAULT '',
        approved_at timestamptz,
        reject_reason text NOT NULL DEFAULT '',
        rejected_by integer,
        rejected_by_name text NOT NULL DEFAULT '',
        rejected_at timestamptz,
        revoke_reason text NOT NULL DEFAULT '',
        revoked_by integer,
        revoked_by_name text NOT NULL DEFAULT '',
        revoked_at timestamptz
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
}): Promise<LoadedDrl & { applied: boolean; approvalMode: DrlApprovalMode; pendingId?: number }> {
  const org = p.org ?? p.actor.org ?? "";
  const prev = await loadDrl(org);
  const updatedAt = new Date().toISOString();
  const updatedBy = p.actor.username;
  const approvalMode = await loadApprovalMode(org);

  // Onay **zorunlu** ise canlı DRL yazılmaz: kayıt onaya gider, kalite oranı
  // onaylanana kadar mevcut (onaylı) değerlerle hesaplanır.
  const applied = approvalMode !== "zorunlu";
  if (applied) {
    await setSetting(drlSettingKey(org), serializeDrlSet({ entries: p.entries, updatedAt, updatedBy }));
  }

  const changes = drlChanges(prev.scope === "yok" ? null : prev, p.entries);
  const scope = drlSettingKey(org) === DRL_SETTING_KEY ? "genel" : "kurum";
  let pendingId: number | undefined;
  // Geçmiş kaydı **engellemez**: yazılamazsa DRL yine kaydedilmiş sayılır.
  if (await ensureDrlHistorySchema()) {
    try {
      const ins = await db.insert(doseDrlHistory).values({
        org: org || "",
        scope,
        entries: p.entries,
        changes: changes.slice(0, 64),
        changeCount: changes.length,
        savedBy: p.actor.id,
        savedByName: p.actor.username.slice(0, 80),
        savedAt: new Date(),
        status: "bekliyor",
      }).returning({ id: doseDrlHistory.id });
      pendingId = ins[0]?.id;
    } catch {
      /* geçmiş yazılamadı — sessizce devam, kayıt başarılı */
    }
  }
  await audit(p.actor, "dose.drl_save", "setting", 0, {
    org: org || "",
    scope,
    applied,
    approvalMode,
    regions: p.entries.map((e) => e.region),
    changes: changes.slice(0, 24),
    changeCount: changes.length,
  });
  return { entries: p.entries, updatedAt, updatedBy, scope, applied, approvalMode, ...(pendingId ? { pendingId } : {}) };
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
        status: doseDrlHistory.status,
        savedById: doseDrlHistory.savedBy,
        approvedById: doseDrlHistory.approvedBy,
        approvedByName: doseDrlHistory.approvedByName,
        approvedAt: doseDrlHistory.approvedAt,
        rejectReason: doseDrlHistory.rejectReason,
        rejectedByName: doseDrlHistory.rejectedByName,
        rejectedAt: doseDrlHistory.rejectedAt,
        revokeReason: doseDrlHistory.revokeReason,
        revokedByName: doseDrlHistory.revokedByName,
        revokedAt: doseDrlHistory.revokedAt,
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
        status: r.status,
        savedById: r.savedById ?? 0,
        approvedById: r.approvedById ?? 0,
        approvedByName: r.approvedByName,
        approvedAt: r.approvedAt ? r.approvedAt.toISOString() : "",
        rejectReason: r.rejectReason,
        rejectedByName: r.rejectedByName,
        rejectedAt: r.rejectedAt ? r.rejectedAt.toISOString() : "",
        revokeReason: r.revokeReason,
        revokedByName: r.revokedByName,
        revokedAt: r.revokedAt ? r.revokedAt.toISOString() : "",
      });
      if (row) parsed.push(row);
      else skipped++;
    }
    return { rows: parsed, skipped, ready: true };
  } catch {
    return { rows: [], skipped: 0, ready: false };
  }
}

/**
 * Bir DRL sürümünü **onaylar** (ikinci kişi).
 *
 * Kurallar saf modülde (`canApproveDrl`): yalnız `bekliyor` sürüm, kaydeden
 * onaylayamaz. Kurum kapsamı: satır kullanıcının kurumuna ya da `genel`
 * kapsama ait olmalı. Onay **denetime** yazılır (`dose.drl_approve`, sayılar
 * ve kimlikler — hasta verisi yok).
 */
export async function approveDrlHistory(p: {
  id: number;
  actor: { id: number; username: string; org?: string };
  org?: string | null;
}): Promise<{ ok: true; row: DrlHistoryRow } | { ok: false; error: string; status: number }> {
  if (!(await ensureDrlHistorySchema())) {
    return { ok: false, error: "DRL geçmişi deposu hazır değil", status: 503 };
  }
  const org = (p.org ?? p.actor.org ?? "").trim();
  const scopeCond = org ? or(eq(doseDrlHistory.org, org), eq(doseDrlHistory.scope, "genel")) : undefined;
  let found: typeof doseDrlHistory.$inferSelect | undefined;
  try {
    const rows = await db
      .select()
      .from(doseDrlHistory)
      .where(and(eq(doseDrlHistory.id, p.id), ...(scopeCond ? [scopeCond] : [])))
      .limit(1);
    found = rows[0];
  } catch {
    return { ok: false, error: "DRL geçmişi okunamadı", status: 503 };
  }
  // Bulunamayan satır için 404: başka kurumun sürümü **varlığını sızdırmaz**.
  if (!found) return { ok: false, error: "Sürüm bulunamadı", status: 404 };

  const check = canApproveDrl(p.actor.id, { status: found.status as DrlReviewStatus, savedById: found.savedBy ?? 0 });
  if (!check.ok) return { ok: false, error: check.error, status: 409 };

  // Geri alma koruması: bu sürümden **daha yeni** bir onaylı sürüm varsa
  // eskiyi onaylamak canlı DRL'i sessizce geriye alır → 409.
  try {
    const newer = await db
      .select({ id: doseDrlHistory.id, savedAt: doseDrlHistory.savedAt })
      .from(doseDrlHistory)
      .where(and(
        eq(doseDrlHistory.status, "onaylandi"),
        eq(doseDrlHistory.org, found.org),
        gte(doseDrlHistory.savedAt, found.savedAt),
        sql`${doseDrlHistory.id} <> ${p.id}`,
      ))
      .limit(1);
    if (newer.length) {
      return { ok: false, error: "Bu sürümden daha yeni bir onaylı sürüm var; eskisini onaylamak canlı DRL'i geri alır", status: 409 };
    }
  } catch {
    /* kontrol yapılamazsa onaya devam — kilitlenme yaratmayız, riski azaltır */
  }

  const now = new Date();
  try {
    await db
      .update(doseDrlHistory)
      .set({ status: "onaylandi", approvedBy: p.actor.id, approvedByName: p.actor.username.slice(0, 80), approvedAt: now })
      .where(eq(doseDrlHistory.id, p.id));
  } catch {
    return { ok: false, error: "Onay yazılamadı", status: 503 };
  }

  // Onay **canlıya yazar**: onay zorunlu modda kalite oranı ancak buradan sonra
  // yeni eşiklerle hesaplanır. Yazılamazsa onay geri alınır (yanlış iz kalmasın).
  try {
    const entries = (found.entries as DrlEntry[]) ?? [];
    const key = found.scope === "genel" ? DRL_SETTING_KEY : drlSettingKey(found.org);
    await setSetting(key, serializeDrlSet({ entries, updatedAt: now.toISOString(), updatedBy: p.actor.username }));
  } catch {
    await db.update(doseDrlHistory).set({ status: "bekliyor", approvedBy: null, approvedByName: "", approvedAt: null })
      .where(eq(doseDrlHistory.id, p.id)).catch(() => {});
    return { ok: false, error: "Onay canlı DRL'e yazılamadı; onay geri alındı", status: 503 };
  }

  await audit(p.actor, "dose.drl_approve", "setting", String(p.id), {
    org: found.org,
    scope: found.scope,
    savedByName: found.savedByName,
    changeCount: found.changeCount,
    approvedByName: p.actor.username,
  });

  const row = parseDrlHistoryRow({
    id: found.id,
    scope: found.scope,
    entries: found.entries,
    changes: found.changes,
    changeCount: found.changeCount,
    savedByName: found.savedByName,
    savedAt: found.savedAt.toISOString(),
    status: "onaylandi",
    savedById: found.savedBy ?? 0,
    approvedByName: p.actor.username,
    approvedAt: now.toISOString(),
  });
  if (!row) return { ok: false, error: "Sürüm okunamadı", status: 503 };
  return { ok: true, row };
}

/**
 * Bir DRL sürümünü **reddeder** (gerekçe zorunlu).
 *
 * Kurallar `canRejectDrl` ile aynı (kaydeden kendi sürümünü reddedemez,
 * yalnız `bekliyor` sürüm). Canlı DRL **değişmez**: red, kaydı geri almaz;
 * zorunlu modda zaten yazılmamıştı, izin modunda yazılmış sürüm yerinde kalır
 * (bu yüzden panel red sonrası «canlı değer değişmedi» notunu gösterir).
 */
export async function rejectDrlHistory(p: {
  id: number;
  reason: string;
  actor: { id: number; username: string; org?: string };
  org?: string | null;
}): Promise<{ ok: true; row: DrlHistoryRow } | { ok: false; error: string; status: number }> {
  if (!(await ensureDrlHistorySchema())) return { ok: false, error: "DRL geçmişi deposu hazır değil", status: 503 };
  const reason = parseRejectReason(p.reason);
  if (!reason.ok) return { ok: false, error: reason.error, status: 400 };

  const org = (p.org ?? p.actor.org ?? "").trim();
  const scopeCond = org ? or(eq(doseDrlHistory.org, org), eq(doseDrlHistory.scope, "genel")) : undefined;
  let found: typeof doseDrlHistory.$inferSelect | undefined;
  try {
    const rows = await db.select().from(doseDrlHistory)
      .where(and(eq(doseDrlHistory.id, p.id), ...(scopeCond ? [scopeCond] : []))).limit(1);
    found = rows[0];
  } catch {
    return { ok: false, error: "DRL geçmişi okunamadı", status: 503 };
  }
  if (!found) return { ok: false, error: "Sürüm bulunamadı", status: 404 };

  const check = canRejectDrl(p.actor.id, { status: found.status as DrlReviewStatus, savedById: found.savedBy ?? 0 });
  if (!check.ok) return { ok: false, error: check.error, status: 409 };

  const now = new Date();
  try {
    await db.update(doseDrlHistory)
      .set({ status: "reddedildi", rejectReason: reason.reason, rejectedBy: p.actor.id, rejectedByName: p.actor.username.slice(0, 80), rejectedAt: now })
      .where(eq(doseDrlHistory.id, p.id));
  } catch {
    return { ok: false, error: "Ret yazılamadı", status: 503 };
  }

  await audit(p.actor, "dose.drl_reject", "setting", String(p.id), {
    org: found.org,
    scope: found.scope,
    savedByName: found.savedByName,
    changeCount: found.changeCount,
    reason: reason.reason,
  });

  const row = parseDrlHistoryRow({
    id: found.id, scope: found.scope, entries: found.entries, changes: found.changes,
    changeCount: found.changeCount, savedByName: found.savedByName, savedAt: found.savedAt.toISOString(),
    status: "reddedildi", savedById: found.savedBy ?? 0,
    rejectReason: reason.reason, rejectedByName: p.actor.username, rejectedAt: now.toISOString(),
  });
  if (!row) return { ok: false, error: "Sürüm okunamadı", status: 503 };
  return { ok: true, row };
}

/**
 * Bir DRL sürümünün **onayını geri alır**.
 *
 * Semantik: geri alma, o sürümün canlıya yazdığı eşiği geri çeker. Canlı DRL
 * **önceki onaylı sürüme** döner; önceki onaylı sürüm yoksa kurum anahtarı
 * silinir (genel/kişisel/örnek değerlere düşülür) ve yanıt `liveCleared: true`
 * der — panel bunu açıkça gösterir. Eski değerde bırakıp «onaylı sürüm yok»
 * demek yalan olurdu.
 *
 * Kurallar: yalnız `onaylandi` sürüm; bu sürümden **daha yeni onaylı** sürüm
 * varsa 409 (canlı DRL başka bir sürümden geliyor — yanlış şeyi geri alma).
 * Gerekçe zorunlu (3–300), iz geçmişte saklanır, `dose.drl_revoke` denetimine
 * yazılır. Geri alınan sürüm yeniden onaylanabilir.
 */
export async function revokeDrlHistory(p: {
  id: number;
  reason: string;
  actor: { id: number; username: string; org?: string };
  org?: string | null;
}): Promise<
  | { ok: true; row: DrlHistoryRow; restoredFromId: number | null; liveCleared: boolean }
  | { ok: false; error: string; status: number }
> {
  if (!(await ensureDrlHistorySchema())) return { ok: false, error: "DRL geçmişi deposu hazır değil", status: 503 };
  const reason = parseRejectReason(p.reason);
  if (!reason.ok) return { ok: false, error: reason.error, status: 400 };

  const org = (p.org ?? p.actor.org ?? "").trim();
  const scopeCond = org ? or(eq(doseDrlHistory.org, org), eq(doseDrlHistory.scope, "genel")) : undefined;
  let found: typeof doseDrlHistory.$inferSelect | undefined;
  try {
    const rows = await db.select().from(doseDrlHistory)
      .where(and(eq(doseDrlHistory.id, p.id), ...(scopeCond ? [scopeCond] : []))).limit(1);
    found = rows[0];
  } catch {
    return { ok: false, error: "DRL geçmişi okunamadı", status: 503 };
  }
  if (!found) return { ok: false, error: "Sürüm bulunamadı", status: 404 };

  const policy = await revokeModeStrict(org);
  const check = canRevokeDrl(
    p.actor.id,
    { status: found.status as DrlReviewStatus, ...(found.approvedBy ? { approvedById: found.approvedBy } : {}) },
    policy.mode,
  );
  if (!check.ok) {
    return {
      ok: false,
      error: policy.readFailed ? `${check.error} (geri alma politikası okunamadı; kural kısıtlayıcı uygulandı)` : check.error,
      status: 409,
    };
  }

  // Daha yeni onaylı sürüm varsa canlı DRL bu satırdan gelmiyor → yanlış geri alma.
  try {
    const newer = await db
      .select({ id: doseDrlHistory.id })
      .from(doseDrlHistory)
      .where(and(
        eq(doseDrlHistory.status, "onaylandi"),
        eq(doseDrlHistory.org, found.org),
        gte(doseDrlHistory.savedAt, found.savedAt),
        sql`${doseDrlHistory.id} <> ${p.id}`,
      ))
      .limit(1);
    if (newer.length) {
      return { ok: false, error: "Bu sürümden daha yeni bir onaylı sürüm var; canlı DRL ondan geliyor", status: 409 };
    }
  } catch {
    /* kontrol yapılamazsa devam: geri alma zaten geçmişte iz bırakır */
  }

  // Geri yazılacak sürüm: bu satırdan **eski**, en yeni onaylı sürüm.
  let prev: { id: number; entries: unknown } | undefined;
  try {
    const rows = await db
      .select({ id: doseDrlHistory.id, entries: doseDrlHistory.entries })
      .from(doseDrlHistory)
      .where(and(
        eq(doseDrlHistory.status, "onaylandi"),
        eq(doseDrlHistory.org, found.org),
        sql`${doseDrlHistory.savedAt} < ${found.savedAt}`,
      ))
      .orderBy(desc(doseDrlHistory.savedAt), desc(doseDrlHistory.id))
      .limit(1);
    prev = rows[0];
  } catch {
    return { ok: false, error: "Önceki sürüm okunamadı", status: 503 };
  }

  const now = new Date();
  try {
    await db.update(doseDrlHistory)
      .set({
        status: "geri_alindi",
        revokeReason: reason.reason,
        revokedBy: p.actor.id,
        revokedByName: p.actor.username.slice(0, 80),
        revokedAt: now,
      })
      .where(eq(doseDrlHistory.id, p.id));
  } catch {
    return { ok: false, error: "Geri alma yazılamadı", status: 503 };
  }

  // Canlı DRL: önceki onaylı sürüm varsa onun eşikleri, yoksa anahtar silinir.
  const key = found.scope === "genel" ? DRL_SETTING_KEY : drlSettingKey(found.org);
  let liveCleared = false;
  try {
    if (prev) {
      const parsedPrev = parseDrlPayload(Array.isArray(prev.entries) ? prev.entries : { entries: prev.entries });
      const entries = parsedPrev.ok ? parsedPrev.entries : [];
      await setSetting(key, serializeDrlSet({
        entries,
        updatedAt: now.toISOString(),
        updatedBy: `onay geri alma: #${p.id}`,
      }));
    } else {
      // Ayar satırını sil (boş string bırakmak «kaydedilmiş boş DRL» gibi görünür).
      await db.delete(appSettings).where(eq(appSettings.key, key));
      liveCleared = true;
    }
  } catch {
    await db.update(doseDrlHistory)
      .set({ status: "onaylandi", revokeReason: "", revokedBy: null, revokedByName: "", revokedAt: null })
      .where(eq(doseDrlHistory.id, p.id)).catch(() => {});
    return { ok: false, error: "Canlı DRL geri yazılamadı; geri alma iptal edildi", status: 503 };
  }

  await audit(p.actor, "dose.drl_revoke", "setting", String(p.id), {
    org: found.org,
    scope: found.scope,
    reason: reason.reason,
    approvedByName: found.approvedByName,
    approvedById: found.approvedBy ?? null,
    revokeMode: policy.mode,
    restoredFromId: prev?.id ?? null,
    liveCleared,
  });

  const row = parseDrlHistoryRow({
    id: found.id, scope: found.scope, entries: found.entries, changes: found.changes,
    changeCount: found.changeCount, savedByName: found.savedByName, savedAt: found.savedAt.toISOString(),
    status: "geri_alindi", savedById: found.savedBy ?? 0,
    approvedByName: found.approvedByName, approvedAt: found.approvedAt ? found.approvedAt.toISOString() : "",
    revokeReason: reason.reason, revokedByName: p.actor.username, revokedAt: now.toISOString(),
  });
  if (!row) return { ok: false, error: "Sürüm okunamadı", status: 503 };
  return { ok: true, row, restoredFromId: prev?.id ?? null, liveCleared };
}

/**
 * Onay kuyruğu: son 50 DRL sürümü içindeki `bekliyor` satırlar, yaşlarıyla.
 *
 * Neden son 50: geçmiş okuması zaten 50 ile sınırlı ve kuyruk bir *dikkat*
 * yüzeyi — 50'den eski bekleyen sürüm zaten ayrı bir sorundur (pano sayaçları
 * tam sayıyı verir). Sorgu hatasında `ready:false` döner, uydurma sıfır değil.
 */
export async function loadDrlQueue(p: { org?: string | null; actorId: number }): Promise<{
  queue: DrlQueueSummary;
  ready: boolean;
}> {
  const mode = await loadApprovalMode(p.org);
  const hist = await loadDrlHistory({ org: p.org, limit: 50 });
  return { queue: buildDrlQueue(hist.rows, { actorId: p.actorId, mode }), ready: hist.ready };
}
