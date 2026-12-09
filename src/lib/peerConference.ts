/**
 * RADPEER **konferans / toplantı kaydı** (d-peer kalanı) — saf kurallar.
 *
 * Neden: ikinci okuma sonucu (`peer_reviews`) ve atama (`peer_assignments`)
 * bireysel kayıtlardır; kurumun kalite toplantısında (RADPEER konferansı, vaka
 * toplantısı) **hangi vakaların tartışıldığı, hangi kararın çıktığı ve eylem
 * sorumluları** izlenemiyordu. Bu modül toplantı kaydının doğrulama, karar
 * geçişi, özet ve **kimliksiz tutanak** üretimini taşır; DB/API ayrıdır
 * (`server/peerConferenceRepo.ts`).
 *
 * Dürüst sınırlar:
 *  - Kayıt **video/toplantı entegrasyonu değildir**; tutanak metni kurumun
 *    kendi notudur ve **hasta kimliği içerebilir** → dışa aktarım/kanallara
 *    hasta bilgisi koymuyoruz, vaka numarası kullanıyoruz (kullanıcı uyarılır).
 *  - Vaka, **gerçek bir ikinci okuma kaydına** bağlanmak zorundadır (sunucu
 *    çözer); serbest metinle «hayali vaka» açılamaz.
 *  - Vaka başına not yalnız uygulamada kalır; tutanak metnine **girmez**
 *    (hasta bilgisi riski). Tutanağa karar/sorumlu/termin girer.
 *  - Karar geçişleri monotondur: `planlandi → yapildi | iptal`, `yapildi` ve
 *    `iptal` terminaldir (yanlış kapanan toplantı **yeni toplantı** açar; kayıt
 *    sessizce geri alınmaz).
 */
import { RADPEER_LABELS, radpeerScore, type PeerResult } from "./peerReview";

export const PEER_CONFERENCE_STATUSES = ["planlandi", "yapildi", "iptal"] as const;
export type ConferenceStatus = (typeof PEER_CONFERENCE_STATUSES)[number];

export const CONFERENCE_STATUS_LABELS: Record<ConferenceStatus, string> = {
  planlandi: "Planlandı",
  yapildi: "Yapıldı",
  iptal: "İptal",
};

/** Vaka kararı: tartışma sonucu ne yapılacağı. */
export const PEER_DECISIONS = ["tartisildi", "eylem", "egitim", "kapatildi"] as const;
export type ConferenceDecision = (typeof PEER_DECISIONS)[number];

export const DECISION_LABELS: Record<ConferenceDecision, string> = {
  tartisildi: "Tartışıldı (ek işlem yok)",
  eylem: "Eylem gerekli (sorumlu + termin)",
  egitim: "Eğitim/bilgilendirme konusu",
  kapatildi: "Klinik etki yok — kapatıldı",
};

export const MAX_CASES = 40;
export const CONF_TITLE_MAX = 120;
export const CONF_CHAIR_MAX = 80;
export const CONF_MINUTES_MAX = 4000;
export const CONF_NOTE_MAX = 300;
export const CONF_OWNER_MAX = 80;
export const CONF_PARTICIPANTS_MAX = 20;
export const CONF_PARTICIPANT_MAX = 80;
export const CONF_CANCEL_REASON_MAX = 200;

export interface ConferenceCase {
  /** Vakanın bağlandığı rapor (iç kimlik; tutanağa yazılmaz). */
  reportId: number;
  /** Sunucunun çözdüğü son ikinci okuma kaydı (yoksa null). */
  reviewId: number | null;
  /** RADPEER puanı (1–3); sonuç bilinmiyorsa null. */
  score: 1 | 2 | 3 | null;
  /** Uyuşmazlık türü (biliniyorsa). */
  discrepancyType: string;
  decision: ConferenceDecision;
  /** Eylem sorumlusu (yalnız `eylem` kararında zorunlu). */
  owner: string;
  /** Eylem termini YYYY-MM-DD (yalnız `eylem` kararında zorunlu). */
  dueDate: string;
  /** Vaka notu — **yalnız uygulamada** kalır, tutanağa girmez. */
  note: string;
}

export interface PeerConference {
  id: number;
  org: string;
  title: string;
  /** Toplantı tarihi YYYY-MM-DD. */
  heldAt: string;
  chair: string;
  participants: string[];
  /** Toplantı tutanağı (kurum metni; hasta bilgisi içerebilir). */
  minutes: string;
  status: ConferenceStatus;
  cases: ConferenceCase[];
  cancelReason: string;
  createdBy: number | null;
  createdByName: string;
  createdAt: string;
  updatedAt: string;
}

export type ConferenceResult<T> = { ok: true; value: T } | { ok: false; error: string };

/** YYYY-MM-DD ve gerçek takvim günü mü? (2026-02-31 reddedilir.) */
export function isValidDay(v: unknown): v is string {
  const s = String(v ?? "").trim();
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (!m) return false;
  const y = Number(m[1]), mo = Number(m[2]), d = Number(m[3]);
  const dt = new Date(Date.UTC(y, mo - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === mo - 1 && dt.getUTCDate() === d;
}

/** Bugünden sonraki gün mü? Tutanak tarihi gelecekte olamaz. */
export function isFutureDay(v: string, today = new Date()): boolean {
  if (!isValidDay(v)) return false;
  return v > today.toISOString().slice(0, 10);
}

function clean(v: unknown): string {
  return String(v ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim();
}

export function isConferenceStatus(v: unknown): v is ConferenceStatus {
  return typeof v === "string" && (PEER_CONFERENCE_STATUSES as readonly string[]).includes(v);
}

export function isConferenceDecision(v: unknown): v is ConferenceDecision {
  return typeof v === "string" && (PEER_DECISIONS as readonly string[]).includes(v);
}

/** Katılımcı listesi: dizi ya da virgül/noktalı virgül metni; tekilleşir. */
export function normalizeParticipants(raw: unknown): { ok: true; value: string[] } | { ok: false; error: string } {
  const list = Array.isArray(raw) ? raw : String(raw ?? "").split(/[,;\n]/);
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of list) {
    const name = clean(item);
    if (!name) continue;
    if (name.length > CONF_PARTICIPANT_MAX) return { ok: false, error: `Katılımcı adı en fazla ${CONF_PARTICIPANT_MAX} karakter olabilir.` };
    const key = name.toLocaleLowerCase("tr-TR");
    if (seen.has(key)) continue;
    seen.add(key);
    if (out.length >= CONF_PARTICIPANTS_MAX) return { ok: false, error: `En fazla ${CONF_PARTICIPANTS_MAX} katılımcı girilebilir.` };
    out.push(name);
  }
  return { ok: true, value: out };
}

export interface ConferenceInput {
  title: string;
  heldAt: string;
  chair: string;
  participants: string[];
  minutes: string;
}

/** Toplantı başlığı alanlarını doğrular (kırpma yok — aşan metin reddedilir). */
export function validateConference(raw: unknown): ConferenceResult<ConferenceInput> {
  const r = (raw ?? {}) as Record<string, unknown>;
  const title = clean(r.title ?? r.name ?? "");
  if (!title) return { ok: false, error: "Toplantı başlığı zorunlu." };
  if (title.length > CONF_TITLE_MAX) return { ok: false, error: `Başlık en fazla ${CONF_TITLE_MAX} karakter olabilir.` };
  const heldAt = clean(r.heldAt ?? r.date ?? "");
  if (!isValidDay(heldAt)) return { ok: false, error: "Toplantı tarihi YYYY-MM-DD ve gerçek bir gün olmalı." };
  const chair = clean(r.chair ?? "");
  if (chair.length > CONF_CHAIR_MAX) return { ok: false, error: `Başkan adı en fazla ${CONF_CHAIR_MAX} karakter olabilir.` };
  const parts = normalizeParticipants(r.participants ?? r.attendees ?? []);
  if (!parts.ok) return { ok: false, error: parts.error };
  const minutes = String(r.minutes ?? "").replace(/\r\n/g, "\n").trim();
  if (minutes.length > CONF_MINUTES_MAX) return { ok: false, error: `Tutanak en fazla ${CONF_MINUTES_MAX} karakter olabilir.` };
  return { ok: true, value: { title, heldAt, chair, participants: parts.value, minutes } };
}

export interface ConferenceCaseInput {
  reportId: number;
  decision: ConferenceDecision;
  owner: string;
  dueDate: string;
  note: string;
}

/**
 * Vaka girişini doğrular. `eylem` kararı **sorumlu + termin** ister; termin
 * geçmiş/gelecek sınırı koymaz (gecikmiş eylem kaydı da anlamlıdır) ama
 * gerçek bir gün olmalıdır.
 */
export function validateConferenceCase(raw: unknown): ConferenceResult<ConferenceCaseInput> {
  const r = (raw ?? {}) as Record<string, unknown>;
  const reportId = Number(r.reportId ?? r.report ?? 0);
  if (!Number.isInteger(reportId) || reportId <= 0) return { ok: false, error: "Vaka için geçerli bir rapor numarası gerekli." };
  const decision = r.decision ?? "tartisildi";
  if (!isConferenceDecision(decision)) return { ok: false, error: "Geçersiz vaka kararı." };
  const owner = clean(r.owner ?? "");
  if (owner.length > CONF_OWNER_MAX) return { ok: false, error: `Sorumlu adı en fazla ${CONF_OWNER_MAX} karakter olabilir.` };
  const dueRaw = clean(r.dueDate ?? r.due ?? "");
  const dueDate = dueRaw === "" ? "" : dueRaw;
  if (dueRaw && !isValidDay(dueRaw)) return { ok: false, error: "Termin YYYY-MM-DD ve gerçek bir gün olmalı (ya da boş bırakılmalı)." };
  if (decision === "eylem") {
    if (!owner) return { ok: false, error: "«Eylem» kararı sorumlu kişi ister." };
    if (!dueDate) return { ok: false, error: "«Eylem» kararı termin ister." };
  }
  const note = clean(r.note ?? "");
  if (note.length > CONF_NOTE_MAX) return { ok: false, error: `Vaka notu en fazla ${CONF_NOTE_MAX} karakter olabilir.` };
  return { ok: true, value: { reportId, decision, owner, dueDate, note } };
}

/** Sunucunun çözdüğü ikinci okuma bilgisinden vaka satırı üretir. */
export function buildCase(input: ConferenceCaseInput, resolved: {
  reviewId: number | null; result: string | null; discrepancyType?: string;
}): ConferenceCase {
  return {
    reportId: input.reportId,
    reviewId: resolved.reviewId,
    score: radpeerScore(resolved.result as PeerResult | null),
    discrepancyType: clean(resolved.discrepancyType ?? ""),
    decision: input.decision,
    owner: input.owner,
    dueDate: input.dueDate,
    note: input.note,
  };
}

/** Vaka eklenebilir mi? Yalnız planlanmış toplantıda gündem düzenlenir. */
export function canEditCases(status: ConferenceStatus): boolean {
  return status === "planlandi";
}

/** Aynı rapor toplantıya iki kez girmesin (vaka numarası şişmesin). */
export function addCase(cases: ConferenceCase[], next: ConferenceCase): ConferenceResult<ConferenceCase[]> {
  if (cases.some((c) => c.reportId === next.reportId)) {
    return { ok: false, error: `Rapor #${next.reportId} bu toplantının gündeminde zaten var.` };
  }
  if (cases.length >= MAX_CASES) return { ok: false, error: `Bir toplantıya en fazla ${MAX_CASES} vaka eklenebilir.` };
  return { ok: true, value: [...cases, next] };
}

export function removeCase(cases: ConferenceCase[], reportId: number): ConferenceResult<ConferenceCase[]> {
  const next = cases.filter((c) => c.reportId !== reportId);
  if (next.length === cases.length) return { ok: false, error: `Rapor #${reportId} gündemde yok.` };
  return { ok: true, value: next };
}

/**
 * Durum geçişi kuralı. `yapildi` en az bir vaka ister; `iptal` gerekçe ister.
 * Terminal durumdan çıkış yoktur (kayıt geri alınmaz).
 */
export function decideTransition(
  current: ConferenceStatus,
  target: ConferenceStatus,
  ctx: { caseCount: number; cancelReason?: string },
): ConferenceResult<{ status: ConferenceStatus; cancelReason: string }> {
  if (current === target) return { ok: true, value: { status: current, cancelReason: "" } };
  if (current === "yapildi") return { ok: false, error: "Yapılmış toplantı iptal edilemez; düzeltme yeni toplantıyla kayda geçer." };
  if (current === "iptal") return { ok: false, error: "İptal edilmiş toplantı yeniden açılamaz; yeni toplantı oluşturun." };
  if (target === "planlandi") return { ok: false, error: "Toplantı zaten planlanmış durumda." };
  if (target === "iptal") {
    const reason = clean(ctx.cancelReason ?? "");
    if (!reason) return { ok: false, error: "İptal için gerekçe zorunlu." };
    if (reason.length > CONF_CANCEL_REASON_MAX) return { ok: false, error: `İptal gerekçesi en fazla ${CONF_CANCEL_REASON_MAX} karakter olabilir.` };
    return { ok: true, value: { status: "iptal", cancelReason: reason } };
  }
  if (target === "yapildi") {
    if (ctx.caseCount <= 0) return { ok: false, error: "Toplantıyı kapatmak için en az bir vaka gerekli." };
    return { ok: true, value: { status: "yapildi", cancelReason: "" } };
  }
  return { ok: false, error: "Geçersiz durum geçişi." };
}

export interface ConferenceSummary {
  cases: number;
  byDecision: Record<ConferenceDecision, number>;
  /** Sorumlu + termin bekleyen eylem sayısı. */
  actions: number;
  /** Termini geçmiş eylemler (kayıt ölçümü; sistem kapatmaz). */
  overdueActions: number;
  /** İkinci okuma kaydı bulunamayan (puanı bilinmeyen) vakalar. */
  unscored: number;
}

export function conferenceSummary(c: Pick<PeerConference, "cases">, today = new Date()): ConferenceSummary {
  const byDecision: Record<ConferenceDecision, number> = { tartisildi: 0, eylem: 0, egitim: 0, kapatildi: 0 };
  let actions = 0, overdueActions = 0, unscored = 0;
  const day = today.toISOString().slice(0, 10);
  for (const x of c.cases) {
    byDecision[x.decision] = (byDecision[x.decision] ?? 0) + 1;
    if (x.score === null) unscored++;
    if (x.decision === "eylem") {
      actions++;
      if (x.dueDate && x.dueDate < day) overdueActions++;
    }
  }
  return { cases: c.cases.length, byDecision, actions, overdueActions, unscored };
}

/** Tutanak başlığı için tek satırlık özet (panelde ve dışa aktarımda). */
export function conferenceTitleLine(c: Pick<PeerConference, "heldAt" | "title" | "chair">): string {
  const parts = [c.heldAt, c.title];
  if (c.chair) parts.push(`Başkan: ${c.chair}`);
  return parts.filter(Boolean).join(" · ");
}

/**
 * **Kimliksiz tutanak metni** (dışa aktarım/panoya).
 *
 * Vaka numarası, RADPEER puanı, uyuşmazlık türü, karar, sorumlu ve termin
 * yazılır; **rapor numarası, hasta kimliği ve vaka notu yazılmaz** (notlar
 * uygulamada kalır). Tutanak metni (kurumun kendi notu) en sonda açıkça
 * «kurum notu» başlığıyla eklenir.
 */
export function conferenceMinutesText(c: Pick<PeerConference, "title" | "heldAt" | "chair" | "participants" | "cases" | "minutes" | "status">): string {
  const lines: string[] = [];
  lines.push(`RADPEER kalite toplantısı — ${c.heldAt}`);
  lines.push(c.title);
  if (c.chair) lines.push(`Başkan: ${c.chair}`);
  if (c.participants.length) lines.push(`Katılımcılar: ${c.participants.join(", ")}`);
  lines.push(`Durum: ${CONFERENCE_STATUS_LABELS[c.status] ?? c.status}`);
  lines.push("");
  if (c.cases.length === 0) {
    lines.push("Gündem boş.");
  } else {
    lines.push("Gündem (vaka numarası — RADPEER puanı — karar):");
    c.cases.forEach((x, i) => {
      const score = x.score ? RADPEER_LABELS[x.score] : "puan yok";
      const parts = [`${i + 1}. ${score}`, DECISION_LABELS[x.decision]];
      if (x.discrepancyType) parts.push(`fark: ${x.discrepancyType}`);
      if (x.decision === "eylem") parts.push(`sorumlu: ${x.owner}`, `termin: ${x.dueDate}`);
      lines.push(`  ${parts.join(" · ")}`);
    });
  }
  if (c.minutes.trim()) {
    lines.push("");
    lines.push("Kurum notu (hasta bilgisi içerebilir; paylaşmadan önce gözden geçirin):");
    lines.push(c.minutes.trim());
  }
  return lines.join("\n");
}

/** Panel uyarısı: tutanak metni dışa aktarımda yer alır, vaka notları almaz. */
export const CONFERENCE_PRIVACY_NOTE =
  "Vaka notları yalnız bu ekranda kalır; tutanak metnine ve dışa aktarıma girmez. Tutanak metni kurumun kendi notudur — hasta bilgisi içerebilir, paylaşmadan önce gözden geçirin.";
