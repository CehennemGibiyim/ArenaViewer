/**
 * RADPEER **konferans/toplantı** deposu (d-peer kalanı).
 *
 * Desen `peerAssignRepo`/`membershipRepo` ile aynı: **önce ölç**, sonra
 * gerekirse `canRunDdl()` yetkisiyle kur. Kurulu sistemde DDL hiç denenmez;
 * tablo sahibi olmayan rolde `CREATE TABLE IF NOT EXISTS` yine yetki hatası
 * verdiği için "önce ölç" şart.
 *
 * Sınır: bu modül kural kararı vermez — doğrulama/özet/tutanak metni
 * `src/lib/peerConference.ts`. Buradaki tek iş kayıt + **sunucu tarafı vaka
 * çözümü**: toplantıya eklenen vaka gerçek bir rapora (ve varsa son ikinci
 * okuma kaydına) bağlanır; istemcinin gönderdiği puan/uyuşmazlık alanına
 * güvenilmez.
 */
import { and, desc, eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { peerConferences, peerReviews, reports } from "@/db/schema";
import {
  addCase,
  buildCase,
  canEditCases,
  decideTransition,
  removeCase,
  validateConference,
  validateConferenceCase,
  type ConferenceCase,
  type ConferenceCaseInput,
  type ConferenceInput,
  type ConferenceResult,
  type ConferenceStatus,
  type PeerConference,
} from "@/lib/peerConference";
import { canRunDdl } from "./schemaDdl";
import { dbDownRecently } from "./dbGuard";

let schemaState: boolean | null = null;

/**
 * Tabloyu garanti eder. `true` = konferans kaydı kullanılabilir.
 * Yalnız **başarı** önbelleklenir: geçici DB kesintisinden sonra özellik
 * kendiliğinden geri gelir.
 */
export async function ensurePeerConferenceSchema(): Promise<boolean> {
  if (schemaState === true) return true;
  if (dbDownRecently()) return false;
  try {
    const probe = await db.execute(sql`
      select to_regclass('public.peer_conferences') is not null as ok,
             exists (select 1 from information_schema.columns
                      where table_name = 'peer_conferences' and column_name = 'cancel_reason') as cols_ok`);
    const row = ((probe as unknown as { rows?: { ok?: boolean; cols_ok?: boolean }[] }).rows ?? [])[0] ?? {};
    if (row.ok === true && row.cols_ok === true) {
      schemaState = true;
      return true;
    }
  } catch {
    return false; // ölçemiyorsak DDL denemeyiz
  }
  if (!(await canRunDdl())) return false;
  try {
    await db.execute(sql.raw(`
      CREATE TABLE IF NOT EXISTS peer_conferences (
        id serial PRIMARY KEY,
        org text NOT NULL DEFAULT '',
        title text NOT NULL,
        held_at text NOT NULL DEFAULT '',
        chair text NOT NULL DEFAULT '',
        participants jsonb NOT NULL DEFAULT '[]'::jsonb,
        minutes text NOT NULL DEFAULT '',
        status text NOT NULL DEFAULT 'planlandi',
        cases jsonb NOT NULL DEFAULT '[]'::jsonb,
        cancel_reason text NOT NULL DEFAULT '',
        created_by integer REFERENCES users(id) ON DELETE SET NULL,
        created_by_name text NOT NULL DEFAULT '',
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now()
      )`));
    await db.execute(sql.raw(`CREATE INDEX IF NOT EXISTS peer_conferences_org_idx ON peer_conferences (org, held_at)`));
    schemaState = true;
    return true;
  } catch {
    return false;
  }
}

/**
 * Kurum kapsamı koşulu: `org` boşsa (tek kurumlu kurulum) filtre uygulanmaz.
 * `doseDrlRepo`/`studyRepo` ile aynı desen — boş etkin kurum kimseyi kilitlemez.
 */
function orgScope(org: string) {
  return org ? eq(peerConferences.org, org) : undefined;
}

const str = (v: unknown, max = 4000): string =>
  typeof v === "string" ? v.replace(/[\u0000-\u001f\u007f]/g, " ").slice(0, max) : "";

const day = (v: unknown): string => (/^\d{4}-\d{2}-\d{2}$/.test(String(v ?? "")) ? String(v) : "");

/** DB satırındaki JSONB gündemi savunmalı olarak `ConferenceCase[]`e çevirir. */
function parseCases(raw: unknown): ConferenceCase[] {
  if (!Array.isArray(raw)) return [];
  const out: ConferenceCase[] = [];
  for (const item of raw) {
    const c = (item ?? {}) as Record<string, unknown>;
    const reportId = Number(c.reportId);
    if (!Number.isInteger(reportId) || reportId <= 0) continue;
    const score = c.score === 1 || c.score === 2 || c.score === 3 ? c.score : null;
    out.push({
      reportId,
      reviewId: Number.isInteger(Number(c.reviewId)) && Number(c.reviewId) > 0 ? Number(c.reviewId) : null,
      score,
      discrepancyType: str(c.discrepancyType, 80),
      decision: c.decision === "eylem" || c.decision === "egitim" || c.decision === "kapatildi" ? c.decision : "tartisildi",
      owner: str(c.owner, 80),
      dueDate: day(c.dueDate),
      note: str(c.note, 300),
    });
  }
  return out;
}

function parseParticipants(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return raw.map((x) => str(x, 80)).filter(Boolean).slice(0, 20);
}

const map = (r: typeof peerConferences.$inferSelect): PeerConference => ({
  id: r.id,
  org: r.org,
  title: r.title,
  heldAt: day(r.heldAt),
  chair: r.chair,
  participants: parseParticipants(r.participants),
  minutes: r.minutes,
  status: (r.status === "yapildi" || r.status === "iptal" ? r.status : "planlandi") as ConferenceStatus,
  cases: parseCases(r.cases),
  cancelReason: r.cancelReason,
  createdBy: r.createdBy,
  createdByName: r.createdByName,
  createdAt: (r.createdAt ?? new Date()).toISOString(),
  updatedAt: (r.updatedAt ?? new Date()).toISOString(),
});

/** Toplantıları listeler (yeniden eskiye). `status` verilirse ona göre süzer. */
export async function listConferences(opts: { org: string; status?: string; limit?: number }): Promise<PeerConference[]> {
  if (!(await ensurePeerConferenceSchema())) return [];
  const where = [orgScope(opts.org)];
  if (opts.status === "planlandi" || opts.status === "yapildi" || opts.status === "iptal") {
    where.push(eq(peerConferences.status, opts.status));
  }
  const cond = where.filter(Boolean).length ? and(...where.filter(Boolean)) : undefined;
  const rows = await db
    .select()
    .from(peerConferences)
    .where(cond)
    .orderBy(desc(peerConferences.heldAt), desc(peerConferences.id))
    .limit(Math.min(Math.max(opts.limit ?? 100, 1), 500));
  return rows.map(map);
}

/** Tek toplantı — kurum kapsamı zorunlu (başka kurumun kaydı `null`). */
export async function getConference(id: number, org: string): Promise<PeerConference | null> {
  if (!(await ensurePeerConferenceSchema())) return null;
  const cond = org ? and(eq(peerConferences.id, id), eq(peerConferences.org, org)) : eq(peerConferences.id, id);
  const rows = await db.select().from(peerConferences).where(cond).limit(1);
  return rows[0] ? map(rows[0]) : null;
}

/**
 * Vakanın bağlanacağı **gerçek** kaynağı çözer.
 *
 * Rapor yoksa ya da başka kuruma aitse `null` → vaka eklenmez (hayali vaka
 * açılamaz). İkinci okuma kaydı henüz yoksa `reviewId: null` döner: vaka
 * gündeme **planlanmış** olarak girer, puanı `conferenceSummary.unscored`
 * sayacında görünür.
 */
export async function resolveCaseSource(
  reportId: number,
  org: string,
): Promise<{ reviewId: number | null; result: string | null; discrepancyType: string } | null> {
  const repCond = org ? and(eq(reports.id, reportId), eq(reports.org, org)) : eq(reports.id, reportId);
  const rep = await db.select({ id: reports.id }).from(reports).where(repCond).limit(1);
  if (!rep[0]) return null;
  const rev = await db
    .select({ id: peerReviews.id, result: peerReviews.result, discrepancyType: peerReviews.discrepancyType })
    .from(peerReviews)
    .where(eq(peerReviews.reportId, reportId))
    .orderBy(desc(peerReviews.createdAt), desc(peerReviews.id))
    .limit(1);
  const r = rev[0];
  return {
    reviewId: r?.id ?? null,
    result: r?.result ?? null,
    discrepancyType: r?.discrepancyType ?? "",
  };
}

export async function createConference(
  raw: unknown,
  meta: { org: string; createdBy: number | null; createdByName: string },
): Promise<ConferenceResult<PeerConference>> {
  if (!(await ensurePeerConferenceSchema())) return { ok: false, error: "Konferans kaydı bu kurulumda kullanılamıyor (şema kurulamadı)." };
  const v = validateConference(raw);
  if (!v.ok) return v;
  const rows = await db
    .insert(peerConferences)
    .values({
      org: meta.org,
      title: v.value.title,
      heldAt: v.value.heldAt,
      chair: v.value.chair,
      participants: v.value.participants,
      minutes: v.value.minutes,
      status: "planlandi",
      cases: [],
      createdBy: meta.createdBy,
      createdByName: meta.createdByName,
    })
    .returning();
  return rows[0] ? { ok: true, value: map(rows[0]) } : { ok: false, error: "Toplantı oluşturulamadı." };
}

/**
 * Başlık alanlarını günceller. Yalnız **planlanmış** toplantıda: yapılmış/iptal
 * toplantının başlığı sonradan değişirse tutanak geçmişi bozulur.
 */
export async function patchConference(
  id: number,
  org: string,
  raw: unknown,
): Promise<ConferenceResult<PeerConference>> {
  const cur = await getConference(id, org);
  if (!cur) return { ok: false, error: "Toplantı bulunamadı." };
  const r = (raw ?? {}) as Record<string, unknown>;
  const headerTouched = ["title", "heldAt", "chair", "participants"].some((k) => k in r);
  const minutesTouched = "minutes" in r;
  if (!headerTouched && !minutesTouched) return { ok: false, error: "Güncellenecek alan yok." };
  if (headerTouched && !canEditCases(cur.status)) {
    return { ok: false, error: "Başlık/katılımcı bilgisi yalnız planlanmış toplantıda değiştirilebilir." };
  }

  const set: Record<string, unknown> = { updatedAt: new Date() };
  if (headerTouched) {
    const v = validateConference({
      title: "title" in r ? r.title : cur.title,
      heldAt: "heldAt" in r ? r.heldAt : cur.heldAt,
      chair: "chair" in r ? r.chair : cur.chair,
      participants: "participants" in r ? r.participants : cur.participants,
      minutes: cur.minutes,
    });
    if (!v.ok) return v;
    set.title = v.value.title;
    set.heldAt = v.value.heldAt;
    set.chair = v.value.chair;
    set.participants = v.value.participants;
  }
  if (minutesTouched) {
    // Tutanak metni toplantı yapıldıktan **sonra** yazılır; bu yüzden durum
    // kapalıyken de düzenlenebilir. İptal toplantıya tutanak yazılmaz.
    if (cur.status === "iptal") return { ok: false, error: "İptal edilmiş toplantıya tutanak yazılmaz." };
    const text = String(r.minutes ?? "").replace(/\r\n/g, "\n").trim();
    if (text.length > 4000) return { ok: false, error: "Tutanak en fazla 4000 karakter olabilir." };
    set.minutes = text;
  }
  const upd = await db
    .update(peerConferences)
    .set(set)
    .where(org ? and(eq(peerConferences.id, id), eq(peerConferences.org, org)) : eq(peerConferences.id, id))
    .returning();
  return upd[0] ? { ok: true, value: map(upd[0]) } : { ok: false, error: "Toplantı güncellenemedi." };
}

/** Durum geçişi: kural `decideTransition` (monoton; terminalden çıkış yok). */
export async function transitionConference(
  id: number,
  org: string,
  target: unknown,
  cancelReason: unknown,
): Promise<ConferenceResult<PeerConference>> {
  const cur = await getConference(id, org);
  if (!cur) return { ok: false, error: "Toplantı bulunamadı." };
  if (target !== "planlandi" && target !== "yapildi" && target !== "iptal") {
    return { ok: false, error: "Geçersiz toplantı durumu." };
  }
  const gate = decideTransition(cur.status, target, {
    caseCount: cur.cases.length,
    cancelReason: String(cancelReason ?? ""),
  });
  if (!gate.ok) return gate;
  if (gate.value.status === cur.status) return { ok: true, value: cur }; // aynı durum: yazma yok
  const upd = await db
    .update(peerConferences)
    .set({ status: gate.value.status, cancelReason: gate.value.cancelReason, updatedAt: new Date() })
    .where(org ? and(eq(peerConferences.id, id), eq(peerConferences.org, org)) : eq(peerConferences.id, id))
    .returning();
  return upd[0] ? { ok: true, value: map(upd[0]) } : { ok: false, error: "Durum güncellenemedi." };
}

/**
 * Gündeme vaka ekler. Puan/uyuşmazlık türü **sunucuda** çözülür
 * (`resolveCaseSource`); istemci yalnız rapor kimliği + karar + sorumlu/termin
 * + not gönderir.
 */
export async function addConferenceCase(
  id: number,
  org: string,
  input: unknown,
): Promise<ConferenceResult<PeerConference>> {
  const cur = await getConference(id, org);
  if (!cur) return { ok: false, error: "Toplantı bulunamadı." };
  if (!canEditCases(cur.status)) {
    return { ok: false, error: "Gündem yalnız planlanmış toplantıda düzenlenebilir; yapılmış/iptal toplantı değişmez." };
  }
  const v = validateConferenceCase(input);
  if (!v.ok) return v;
  const src = await resolveCaseSource(v.value.reportId, cur.org);
  if (!src) return { ok: false, error: `Rapor #${v.value.reportId} bu kurumda bulunamadı.` };
  const next = addCase(cur.cases, buildCase(v.value as ConferenceCaseInput, src));
  if (!next.ok) return next;
  const upd = await db
    .update(peerConferences)
    .set({ cases: next.value, updatedAt: new Date() })
    .where(eq(peerConferences.id, cur.id))
    .returning();
  return upd[0] ? { ok: true, value: map(upd[0]) } : { ok: false, error: "Vaka eklenemedi." };
}

export async function removeConferenceCase(
  id: number,
  org: string,
  reportId: number,
): Promise<ConferenceResult<PeerConference>> {
  const cur = await getConference(id, org);
  if (!cur) return { ok: false, error: "Toplantı bulunamadı." };
  if (!canEditCases(cur.status)) {
    return { ok: false, error: "Gündem yalnız planlanmış toplantıda düzenlenebilir." };
  }
  const next = removeCase(cur.cases, reportId);
  if (!next.ok) return next;
  const upd = await db
    .update(peerConferences)
    .set({ cases: next.value, updatedAt: new Date() })
    .where(eq(peerConferences.id, cur.id))
    .returning();
  return upd[0] ? { ok: true, value: map(upd[0]) } : { ok: false, error: "Vaka çıkarılamadı." };
}

/**
 * Gündem kuyruğu: son ikinci okuma kayıtlarından **henüz hiçbir toplantıya
 * girmemiş** vakalar (panelde «gündeme ekle» listesi).
 *
 * Uyuşmazlık (uyumsuz/kısmen uyumlu) önce gelir; skor 1 olanlar sona düşer —
 * toplantı gündemi sınırlı sürede en tartışmalı vakalara bakmalı.
 */
export async function conferenceCaseQueue(
  org: string,
  limit = 30,
): Promise<{ reportId: number; reviewId: number; result: string; discrepancyType: string; reviewedByName: string; createdAt: string }[]> {
  if (!(await ensurePeerConferenceSchema())) return [];
  const used = new Set<number>();
  const rows = await db
    .select({ cases: peerConferences.cases })
    .from(peerConferences)
    .where(orgScope(org));
  for (const r of rows) for (const c of parseCases(r.cases)) used.add(c.reportId);

  const reviewWhere = org ? eq(reports.org, org) : undefined;
  const q = db
    .select({
      reportId: peerReviews.reportId,
      reviewId: peerReviews.id,
      result: peerReviews.result,
      discrepancyType: peerReviews.discrepancyType,
      reviewedByName: peerReviews.reviewedByName,
      createdAt: peerReviews.createdAt,
    })
    .from(peerReviews)
    .innerJoin(reports, eq(reports.id, peerReviews.reportId))
    .$dynamic();
  const list = await (reviewWhere ? q.where(reviewWhere) : q)
    .orderBy(desc(peerReviews.createdAt), desc(peerReviews.id))
    .limit(500);

  const seen = new Set<number>();
  const out: { reportId: number; reviewId: number; result: string; discrepancyType: string; reviewedByName: string; createdAt: string }[] = [];
  for (const r of list) {
    if (used.has(r.reportId) || seen.has(r.reportId)) continue;
    seen.add(r.reportId);
    out.push({
      reportId: r.reportId,
      reviewId: r.reviewId,
      result: r.result,
      discrepancyType: r.discrepancyType,
      reviewedByName: r.reviewedByName,
      createdAt: (r.createdAt ?? new Date()).toISOString(),
    });
    if (out.length >= Math.min(Math.max(limit, 1), 100)) break;
  }
  // Uyumsuz → kısmen uyumlu → uyumlu sırası (puan 3 önce).
  const rank = (r: string) => (r === "uyumsuz" ? 0 : r === "kismen-uyumlu" ? 1 : 2);
  return out.sort((a, b) => rank(a.result) - rank(b.result));
}

/** Kurumun tüm toplantılarındaki açık eylemler (termini geçenler önce). */
export async function openConferenceActions(
  org: string,
  today = new Date().toISOString().slice(0, 10),
): Promise<{ conferenceId: number; title: string; heldAt: string; reportId: number; owner: string; dueDate: string; overdue: boolean }[]> {
  const list = await listConferences({ org, limit: 500 });
  const out: { conferenceId: number; title: string; heldAt: string; reportId: number; owner: string; dueDate: string; overdue: boolean }[] = [];
  for (const c of list) {
    if (c.status !== "yapildi") continue;
    for (const x of c.cases) {
      if (x.decision !== "eylem") continue;
      out.push({
        conferenceId: c.id,
        title: c.title,
        heldAt: c.heldAt,
        reportId: x.reportId,
        owner: x.owner,
        dueDate: x.dueDate,
        overdue: !!x.dueDate && x.dueDate < today,
      });
    }
  }
  return out.sort((a, b) => (a.dueDate || "9999").localeCompare(b.dueDate || "9999"));
}
