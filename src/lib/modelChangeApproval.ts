/**
 * Model değişikliğinde **dört göz** (dual control) politikası — a-modelops.
 *
 * Neden: kayıt defterinde aşama (`aday → aktif`) veya trafik payı değiştirmek,
 * klinik kullanıma giren modeli değiştirmektir. Tek yöneticinin tek istekle
 * yapabildiği bir değişiklikte "kimin onayıyla üretime girdi" sorusu cevapsız
 * kalır. Bu modül:
 *   1. hangi değişikliğin onay gerektirdiğini belirler (not/açıklama hariç),
 *   2. talebi durum makinesiyle yönetir (bekliyor → onaylandı/reddedildi/süresi doldu),
 *   3. **talep sahibinin kendi talebini onaylamasını** reddeder,
 *   4. süre sonunu (TTL) hesaplar ve onay sonrası uygulanacak kayıt yamasını üretir,
 *   5. talebi kurum **kalite dosyası** referansına bağlar: referanssız talep
 *      açılmaz; referanssız (eski) talep onayla uygulanamaz.
 *
 * DÜRÜST SINIR: dört göz kuralı **aynı rol** (yönetici) içindeki iki ayrı
 * kişiyi ayırır; kimlik doğrulamasının gücü kurumun `AUTH_MODE`/SSO
 * kurulumuna bağlıdır. Acil geri alma (`/api/ai/registry/rollback`) bu kuraldan
 * muaftır (olay müdahalesi geciktirilmez) — ama kim/ne zaman/neden denetime
 * yazılır. Kurum politikası `MODEL_CHANGE_APPROVAL=serbest` ile kuralı kapatabilir.
 */
import type { ModelStage } from "./modelRegistry";

export type ChangeStatus = "bekliyor" | "onaylandi" | "reddedildi" | "uygulandi" | "suresi-doldu";

export interface ChangeDiff {
  name: string;
  version: string;
  task: string;
  fromStage: ModelStage;
  toStage: ModelStage;
  fromTraffic: number;
  toTraffic: number;
  reason: string;
}

export interface ApprovalRecord {
  byId: number;
  byName: string;
  at: string;
  decision: "onay" | "ret";
  note: string;
}

export interface ChangeRequest extends ChangeDiff {
  id: number;
  org: string;
  status: ChangeStatus;
  requestedById: number;
  requestedByName: string;
  /**
   * Kurum **kalite dosyası** belge referansı (örn. "QF-2026-014 Rev C").
   * Klinik süreç değişikliği bu referansla açılır; onay zinciri (talep →
   * karar → uygulama) denetime aynı referansla yazılır. "" yalnızca bu
   * alan eklenmeden **önce** açılmış eski taleplerde görülür — uydurulmaz.
   */
  qualityRef: string;
  approvals: ApprovalRecord[];
  createdAt: string;
  expiresAt: string;
  decidedAt: string | null;
  appliedAt: string | null;
}

export const STAGES: ModelStage[] = ["aday", "aktif", "emekli"];
export const DEFAULT_TTL_HOURS = 72;
const MAX_REASON = 500;
const MIN_REASON = 10;
export const QUALITY_REF_MIN = 3;
export const QUALITY_REF_MAX = 120;

/** Kalite dosyası referansını saklama biçimine indirger (doğrulama sonrası). */
export function cleanQualityRef(v: unknown): string {
  if (typeof v !== "string") return "";
  return v.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, QUALITY_REF_MAX);
}

/** Kalite dosyası referansını doğrular; sorun listesi boşsa geçerlidir. */
export function qualityRefIssues(v: unknown): string[] {
  if (typeof v !== "string" || !v.trim()) {
    return ["Kurum kalite dosyası referansı gerekli (örn. QF-2026-014 Rev C)."];
  }
  if (/[\u0000-\u001f\u007f]/.test(v)) {
    return ["Kalite dosyası referansı kontrol karakteri (satır sonu vb.) içeremez."];
  }
  const t = v.trim();
  if (t.length < QUALITY_REF_MIN) return [`Kalite dosyası referansı en az ${QUALITY_REF_MIN} karakter olmalı.`];
  if (t.length > QUALITY_REF_MAX) return [`Kalite dosyası referansı ${QUALITY_REF_MAX} karakteri aşamaz.`];
  return [];
}

const clamp = (n: number, lo: number, hi: number) => Math.min(Math.max(n, lo), hi);

/** Saklama/talep süresi (saat): 1–720, varsayılan 72. */
export function approvalTtlHours(env: Record<string, string | undefined> = process.env): number {
  const raw = Number((env.MODEL_CHANGE_TTL_HOURS ?? "").trim());
  if (!Number.isFinite(raw) || raw <= 0) return DEFAULT_TTL_HOURS;
  return clamp(Math.round(raw), 1, 720);
}

/** Politika: `serbest` yalnızca **açıkça** yazıldığında eski davranışı verir. */
export function approvalPolicy(env: Record<string, string | undefined> = process.env): "zorunlu" | "serbest" {
  return (env.MODEL_CHANGE_APPROVAL ?? "").trim().toLowerCase() === "serbest" ? "serbest" : "zorunlu";
}

/**
 * Onay gerekiyor mu? Yalnızca **yayına etki eden** alanlar (aşama, trafik payı)
 * sayılır; açıklama/modality/görev/fingerprint düzeltmeleri serbesttir.
 */
export function requiresApproval(from: { stage: ModelStage; trafficPercent: number }, to: { stage: ModelStage; trafficPercent: number }): boolean {
  return from.stage !== to.stage || Math.abs(from.trafficPercent - to.trafficPercent) > 0.001;
}

/** Talep girdisi: değişikliğin kendisi + kalite dosyası bağı. */
export interface RequestInput extends Partial<ChangeDiff> {
  qualityRef?: unknown;
}

/** Talep özeti (panel/log): "model@version: aday/%0 → aktif/%100". */
export function describeChange(d: ChangeDiff): string {
  return `${d.name}@${d.version}: ${d.fromStage}/%${round1(d.fromTraffic)} → ${d.toStage}/%${round1(d.toTraffic)}`;
}

const round1 = (n: number) => Math.round(n * 10) / 10;

/**
 * Talep girdisini doğrular; hata listesi boşsa geçerlidir. Kalite dosyası
 * referansı **zorunludur**: klinik süreç değişikliği, kurumun kalite
 * dosyasındaki belgeye bağlanmadan onay kuyruğuna giremez.
 */
export function validateRequest(input: RequestInput): string[] {
  const issues: string[] = [];
  const name = (input.name ?? "").trim();
  const version = (input.version ?? "").trim();
  const reason = (input.reason ?? "").trim();
  if (!name) issues.push("Model adı gerekli.");
  if (name.length > 80) issues.push("Model adı 80 karakteri aşamaz.");
  if (!version) issues.push("Sürüm gerekli.");
  if (version.length > 40) issues.push("Sürüm 40 karakteri aşamaz.");
  if (!STAGES.includes(input.toStage as ModelStage)) issues.push("Hedef aşama geçersiz (aday/aktif/emekli).");
  if (!STAGES.includes(input.fromStage as ModelStage)) issues.push("Kaynak aşama geçersiz.");
  const tf = Number(input.toTraffic);
  if (!Number.isFinite(tf) || tf < 0 || tf > 100) issues.push("Trafik payı 0–100 arasında olmalı.");
  if (input.toStage === "aktif" && Number.isFinite(tf) && tf <= 0) issues.push("Aktif model trafik payı 0 olamaz.");
  if (reason.length < MIN_REASON) issues.push(`Gerekçe en az ${MIN_REASON} karakter olmalı.`);
  if (reason.length > MAX_REASON) issues.push(`Gerekçe ${MAX_REASON} karakteri aşamaz.`);
  issues.push(...qualityRefIssues(input.qualityRef));
  if (issues.length === 0 && !requiresApproval(
    { stage: input.fromStage as ModelStage, trafficPercent: Number(input.fromTraffic) || 0 },
    { stage: input.toStage as ModelStage, trafficPercent: tf },
  )) {
    issues.push("Talep edilen değişiklik yok (aşama ve trafik payı aynı) — doğrudan kaydedilebilir.");
  }
  return issues;
}

/** Yeni talebin son kullanma zamanı. */
export function expiresAt(createdAt: string | Date, ttlHours: number): string {
  const t = createdAt instanceof Date ? createdAt.getTime() : Date.parse(createdAt);
  return new Date(t + ttlHours * 3_600_000).toISOString();
}

/** Etkin durum: süresi geçmiş bekleyen talep "suresi-doldu" görünür (satır değişmez). */
export function effectiveStatus(req: Pick<ChangeRequest, "status" | "expiresAt">, now: string | Date = new Date()): ChangeStatus {
  if (req.status !== "bekliyor") return req.status;
  const n = now instanceof Date ? now.getTime() : Date.parse(now);
  return n > Date.parse(req.expiresAt) ? "suresi-doldu" : "bekliyor";
}

/**
 * İkinci kişinin kararı.
 *  - Talep **sahibi kendi talebini** onaylayamaz/reddedemez.
 *  - Yalnızca bekleyen (süresi dolmamış) talep karara açıktır.
 *  - İmza kaydı: kim, ne zaman, hangi karar, not.
 *  - Kalite dosyası referansı eksik (eski) talepte, kararı veren geçerli bir
 *    referansla **bağı tamamlayabilir**; talepte referans varsa açılıştaki
 *    değer geçerlidir (sonradan gelen farklı değer ezmez).
 */
export function decide(
  req: ChangeRequest,
  actor: { id: number; name: string },
  decision: "onay" | "ret",
  now: string | Date = new Date(),
  note = "",
  qualityRef = "",
): { ok: true; request: ChangeRequest; applied: boolean } | { ok: false; reason: string } {
  if (decision !== "onay" && decision !== "ret") return { ok: false, reason: "Karar onay|ret olmalı." };
  const state = effectiveStatus(req, now);
  if (state === "suresi-doldu") return { ok: false, reason: "Talebin onay süresi doldu; yeniden talep açın." };
  if (state !== "bekliyor") return { ok: false, reason: `Talep zaten sonuçlanmış (${state}).` };
  if (actor.id === req.requestedById) return { ok: false, reason: "Dört göz kuralı: talep sahibi kendi talebini onaylayamaz." };
  if (!actor.id) return { ok: false, reason: "Onaylayan kimliği yok." };
  if (req.approvals.some((a) => a.byId === actor.id && a.decision === decision)) {
    return { ok: false, reason: "Bu kullanıcı bu talebe aynı kararı zaten verdi." };
  }
  const at = (now instanceof Date ? now : new Date(now)).toISOString();
  const approvals = [...req.approvals, {
    byId: actor.id, byName: actor.name.slice(0, 80), at, decision,
    note: note.trim().slice(0, 300),
  }];
  const boundRef = req.qualityRef
    ? req.qualityRef
    : qualityRefIssues(qualityRef).length === 0 ? cleanQualityRef(qualityRef) : "";
  const request: ChangeRequest = {
    ...req,
    qualityRef: boundRef,
    approvals,
    status: decision === "onay" ? "onaylandi" : "reddedildi",
    decidedAt: at,
  };
  return { ok: true, request, applied: false };
}

/**
 * Onaylanmış talebin kayıt defterine uygulanacak yaması. Kalite dosyası
 * referansı olmayan talep **uygulanamaz** — onay, bağı olmayan bir klinik
 * süreç değişikliğini üretime taşıyamaz.
 */
export function applyPatch(req: ChangeRequest): { stage: ModelStage; trafficPercent: number } | null {
  if (effectiveStatus(req) !== "onaylandi") return null;
  if (!req.qualityRef?.trim()) return null;
  return { stage: req.toStage, trafficPercent: round1(req.toTraffic) };
}

/**
 * Aynı değişikliği isteyen **bekleyen** talep varsa onu döndürür (yinelenen
 * talep açılmaz; iki yönetici aynı işi iki kez onaylamasın).
 */
export function findDuplicate(rows: ChangeRequest[], diff: ChangeDiff, now: string | Date = new Date()): ChangeRequest | null {
  return rows.find((r) =>
    effectiveStatus(r, now) === "bekliyor" &&
    r.name === diff.name && r.version === diff.version &&
    r.fromStage === diff.fromStage && r.toStage === diff.toStage &&
    Math.abs(r.fromTraffic - diff.fromTraffic) < 0.001 && Math.abs(r.toTraffic - diff.toTraffic) < 0.001) ?? null;
}
