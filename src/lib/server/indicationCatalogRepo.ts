/**
 * Kuruma özel endikasyon kataloğu — PostgreSQL ayar deposu (r-template).
 *
 * Kural tamamen `src/lib/indicationCatalog.ts` içinde (saf, testli). Ayar
 * anahtarı `template.indications[.<org>]`; değer JSON dizi. Bozuk satırlar
 * okuma sırasında **atlanır** ve sayılır (sessizce silinmez ama skora da
 * girmez). Yazımda denetime yalnız **giriş sayısı ve modalite dağılımı**
 * yazılır — endikasyon metinleri kurum içi olabilir, denetim kaydına
 * kopyalanmaz.
 */
import { audit } from "./audit";
import { getSetting, setSetting } from "./settings";
import {
  catalogSummary,
  normalizeCatalog,
  type InstitutionIndication,
} from "@/lib/indicationCatalog";
import {
  catalogHash, parseHistory, planRestore, pushVersion,
  type CatalogVersion,
} from "@/lib/catalogHistory";
import {
  REASON_MAX, approvalTtlHours, canApply, catalogDiff, decide, expiresAt, findDuplicate,
  validateRequest,
  type CatalogApprovalPolicy, type CatalogChangeRequest,
} from "@/lib/catalogApproval";

const BASE_KEY = "template.indications";

export function indicationCatalogSettingKey(org?: string | null): string {
  const o = String(org ?? "").trim();
  return o ? `${BASE_KEY}.${o}` : BASE_KEY;
}

/**
 * Sürüm geçmişi anahtarı. Katalogla **aynı org kapsamı**; geçmiş ayrı anahtarda
 * durur ki katalog yazımı geçmişi ezmesin.
 */
export function indicationHistorySettingKey(org?: string | null): string {
  const o = String(org ?? "").trim();
  return o ? `${BASE_KEY}.history.${o}` : `${BASE_KEY}.history`;
}

export interface LoadedCatalog {
  entries: InstitutionIndication[];
  dropped: number;
  duplicates: number;
  summary: string;
}

export async function loadCatalog(org?: string | null): Promise<LoadedCatalog> {
  let raw = "";
  try {
    raw = await getSetting(indicationCatalogSettingKey(org));
  } catch {
    return { entries: [], dropped: 0, duplicates: 0, summary: catalogSummary([]) };
  }
  if (!raw) return { entries: [], dropped: 0, duplicates: 0, summary: catalogSummary([]) };
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    // Bozuk JSON: boş katalog + 1 atlanan (uydurma girdi üretilmez).
    return { entries: [], dropped: 1, duplicates: 0, summary: catalogSummary([]) };
  }
  const norm = normalizeCatalog(parsed);
  return { ...norm, summary: catalogSummary(norm.entries) };
}

/** Sürüm yığınını okur (bozuk kayıtlar atlanır ve sayılır). */
export async function loadHistory(org?: string | null): Promise<{ versions: CatalogVersion[]; dropped: number }> {
  let raw = "";
  try {
    raw = await getSetting(indicationHistorySettingKey(org));
  } catch {
    return { versions: [], dropped: 0 };
  }
  if (!raw) return { versions: [], dropped: 0 };
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { versions: [], dropped: 1 };
  }
  return parseHistory(parsed);
}

async function writeHistory(versions: CatalogVersion[], org?: string | null): Promise<boolean> {
  try {
    await setSetting(indicationHistorySettingKey(org), JSON.stringify(versions));
    return true;
  } catch {
    return false;
  }
}

/**
 * Yeni değeri yazar; **yazmadan önce** mevcut kataloğu sürüm yığınına iter.
 *
 * Sıra önemlidir: geçmiş yazılamazsa katalog da yazılmaz — aksi hâlde "geri
 * dönülebilir" denip geri dönülemeyen bir değişiklik oluşurdu (sessiz kayıp).
 * Aynı içerik art arda yazılırsa yığın büyümez (bkz. `pushVersion`).
 */
export async function saveCatalog(p: {
  entries: InstitutionIndication[];
  actor: { id: number; username: string; org?: string | null };
  org?: string | null;
  reason?: CatalogVersion["reason"];
}): Promise<boolean> {
  const key = indicationCatalogSettingKey(p.org);
  const before = await loadCatalog(p.org);
  const history = await loadHistory(p.org);
  const pushed = pushVersion(history.versions, before.entries, {
    at: new Date().toISOString(),
    by: p.actor.username || "—",
    reason: p.reason ?? "kaydet",
  });
  // Geçmiş **önce** yazılır: yazılamazsa katalog da değişmez. Aksi hâlde
  // "geri dönülebilir" denip geri dönülemeyen bir değişiklik oluşurdu.
  if (!(await writeHistory(pushed.versions, p.org))) return false;
  try {
    await setSetting(key, JSON.stringify(p.entries));
  } catch {
    return false;
  }
  const byModality: Record<string, number> = {};
  for (const e of p.entries) byModality[e.modality] = (byModality[e.modality] ?? 0) + 1;
  await audit(p.actor, "template.indications_save", "setting", key, {
    scope: (p.org ?? "") ? "kurum" : "genel",
    entries: p.entries.length,
    modalities: Object.keys(byModality).sort(),
    versions: pushed.versions.length,
  });
  return true;
}

export type RestoreResult =
  | { ok: true; entries: InstitutionIndication[]; summary: string; versions: number }
  | { ok: false; code: "sürüm-yok" | "aynı-içerik" | "yazılamadı"; error: string };

/**
 * Sürüm geçmişinden geri yükler.
 *
 * `planRestore` katalog **değişmeden** karar verir: aralık dışı indeks ve
 * "zaten bu içerik" durumu 400'e döner (sessiz no-op yok). Geri yükleme yeni bir
 * sürüm olarak yığına **yazılmaz** — mevcut hâl zaten yığında; yığın yalnız
 * `reason: "geri-yukle"` notuyla başına eklenir ki "ne zaman kim geri döndü"
 * görünsün.
 */
export async function restoreCatalogVersion(p: {
  index: number;
  actor: { id: number; username: string; org?: string | null };
  org?: string | null;
}): Promise<RestoreResult> {
  const current = await loadCatalog(p.org);
  const history = await loadHistory(p.org);
  const plan = planRestore(history.versions, current.entries, p.index);
  if (!plan.ok) {
    const same = /aynı/.test(plan.error);
    return { ok: false, code: same ? "aynı-içerik" : "sürüm-yok", error: plan.error };
  }
  const key = indicationCatalogSettingKey(p.org);
  const next = pushVersion(history.versions, current.entries, {
    at: new Date().toISOString(),
    by: p.actor.username || "—",
    reason: "geri-yukle",
  });
  if (!(await writeHistory(next.versions, p.org))) {
    return { ok: false, code: "yazılamadı", error: "Sürüm geçmişi yazılamadı; katalog değişmedi." };
  }
  try {
    await setSetting(key, JSON.stringify(plan.entries));
  } catch {
    return { ok: false, code: "yazılamadı", error: "Katalog yazılamadı." };
  }
  await audit(p.actor, "template.indications_restore", "setting", key, {
    scope: (p.org ?? "") ? "kurum" : "genel",
    entries: plan.entries.length,
    fromVersion: p.index,
    versions: next.versions.length,
  });
  return {
    ok: true,
    entries: plan.entries,
    summary: catalogSummary(plan.entries),
    versions: next.versions.length,
  };
}

// ── onay akışı deposu (r-template) ─────────────────────────────────────────
/**
 * Talepler ve kurum politikası `app_settings` altında tutulur:
 *  - `template.indications.approval[.<org>]` → kurum politikası (`zorunlu|serbest`)
 *  - `template.indications.requests[.<org>]` → talep listesi (en yeni başta, en çok 50)
 *
 * Endikasyon metinleri talebin içinde durur (onaylayanın görmesi gerekir) ama
 * **denetime yazılmaz**: denetime talep no, fark sayısı ve karar düşer.
 * Bozuk talep kayıtları okuma sırasında atlanır ve sayılır.
 */
export const MAX_REQUESTS = 50;

export function indicationApprovalSettingKey(org?: string | null): string {
  const o = String(org ?? "").trim();
  return o ? `${BASE_KEY}.approval.${o}` : `${BASE_KEY}.approval`;
}

export function indicationRequestsSettingKey(org?: string | null): string {
  const o = String(org ?? "").trim();
  return o ? `${BASE_KEY}.requests.${o}` : `${BASE_KEY}.requests`;
}

export async function loadApprovalPolicy(org?: string | null): Promise<CatalogApprovalPolicy> {
  try {
    const raw = await getSetting(indicationApprovalSettingKey(org));
    const v = String(raw ?? "").trim().toLowerCase();
    return v === "serbest" ? "serbest" : "zorunlu";
  } catch {
    // Okunamazsa **güvenli taraf**: zorunlu (sessizce serbest davranma yok).
    return "zorunlu";
  }
}

export async function saveApprovalPolicy(p: {
  policy: CatalogApprovalPolicy;
  actor: { id: number; username: string; org?: string | null };
  org?: string | null;
}): Promise<boolean> {
  const key = indicationApprovalSettingKey(p.org);
  try {
    await setSetting(key, p.policy);
  } catch {
    return false;
  }
  await audit(p.actor, "template.indications_approval_policy", "setting", key, {
    scope: (p.org ?? "") ? "kurum" : "genel",
    policy: p.policy,
  });
  return true;
}

/** Talep listesini okur; bozuk kayıtlar atlanır ve sayılır. */
export async function loadRequests(org?: string | null): Promise<{ rows: CatalogChangeRequest[]; dropped: number }> {
  let raw = "";
  try {
    raw = await getSetting(indicationRequestsSettingKey(org));
  } catch {
    return { rows: [], dropped: 0 };
  }
  if (!raw) return { rows: [], dropped: 0 };
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { rows: [], dropped: 1 };
  }
  if (!Array.isArray(parsed)) return { rows: [], dropped: 1 };
  const rows: CatalogChangeRequest[] = [];
  let dropped = 0;
  let maxId = 0;
  for (const r of parsed) {
    const o = (r ?? {}) as Partial<CatalogChangeRequest>;
    const norm = Array.isArray(o.entries) ? normalizeCatalog(o.entries) : null;
    if (!norm || norm.dropped > 0 || typeof o.id !== "number" || typeof o.createdAt !== "string" || !o.createdAt) {
      dropped++;
      continue;
    }
    maxId = Math.max(maxId, o.id);
    rows.push({ ...(o as CatalogChangeRequest), entries: norm.entries });
  }
  void maxId;
  return { rows: rows.slice(0, MAX_REQUESTS), dropped };
}

export async function saveRequests(rows: CatalogChangeRequest[], org?: string | null): Promise<boolean> {
  try {
    await setSetting(indicationRequestsSettingKey(org), JSON.stringify(rows.slice(0, MAX_REQUESTS)));
    return true;
  } catch {
    return false;
  }
}

export type RequestOutcome =
  | { ok: true; request: CatalogChangeRequest; duplicate?: CatalogChangeRequest }
  | { ok: false; code: "gecersiz" | "yinelenen" | "yazilamadi"; error: string; duplicate?: CatalogChangeRequest };

/**
 * Onay akışına talep açar. Katalog **değişmez**; yalnız geçmişe `talep` notu
 * düşülür (bkz. `catalogHistory`) ki "ne zaman ne istendi" görünsün.
 *
 * Yeni talep no'su listenin en büyük `id`'sinden türetilir (0'dan başlar); bu
 * bir veritabanı dizisi değildir — eşzamanlı iki talep aynı no'yu alabilir ve
 * bu yüzden panel no'yu **tek başına kimlik saymaz** (zaman+özet ile birlikte
 * gösterilir).
 */
export async function createChangeRequest(p: {
  entries: InstitutionIndication[];
  reason: string;
  actor: { id: number; username: string; org?: string | null };
  org?: string | null;
  now?: Date;
  ttlHours?: number;
}): Promise<RequestOutcome> {
  const current = await loadCatalog(p.org);
  const issues = validateRequest({ entries: p.entries, reason: p.reason, current: current.entries });
  if (issues.length > 0) return { ok: false, code: "gecersiz", error: issues.join(" ") };
  const toHash = catalogHash(p.entries);
  const { rows } = await loadRequests(p.org);
  const dup = findDuplicate(rows, toHash, p.now ?? new Date());
  if (dup) {
    return { ok: false, code: "yinelenen", error: `Aynı hedef liste için bekleyen talep var (#${dup.id}).`, duplicate: dup };
  }
  const now = p.now ?? new Date();
  const createdAt = now.toISOString();
  const diff = catalogDiff(current.entries, p.entries);
  const request: CatalogChangeRequest = {
    id: rows.reduce((m, r) => Math.max(m, r.id), 0) + 1,
    org: String(p.org ?? ""),
    status: "bekliyor",
    entries: p.entries,
    fromHash: catalogHash(current.entries),
    toHash,
    added: diff.added.length,
    removed: diff.removed.length,
    reason: p.reason.trim().slice(0, REASON_MAX),
    requestedById: p.actor.id,
    requestedByName: p.actor.username || "—",
    decisions: [],
    createdAt,
    expiresAt: expiresAt(now, p.ttlHours ?? approvalTtlHours()),
    decidedAt: null,
    appliedAt: null,
  };
  if (!(await saveRequests([request, ...rows], p.org))) {
    return { ok: false, code: "yazilamadi", error: "Talep yazılamadı; katalog da değişmedi." };
  }
  // Geçmişe "talep düştü" notu: liste aynı, yalnız iz kalır.
  const history = await loadHistory(p.org);
  const noted = pushVersion(history.versions, current.entries, {
    at: createdAt, by: p.actor.username || "—", reason: "talep",
  });
  void noted; // Liste değişmediği için yığın aynı içerikle büyümez (planlı davranış).
  await audit(p.actor, "template.indications_request", "setting", indicationRequestsSettingKey(p.org), {
    scope: (p.org ?? "") ? "kurum" : "genel",
    requestId: request.id, added: request.added, removed: request.removed,
  });
  return { ok: true, request };
}

/** İkinci kişinin kararı; talep listesi güncellenir (katalog değişmez). */
export async function decideChangeRequest(p: {
  id: number;
  decision: "onay" | "ret";
  note?: string;
  actor: { id: number; username: string; org?: string | null };
  org?: string | null;
  now?: Date;
}): Promise<{ ok: true; request: CatalogChangeRequest } | { ok: false; code: "yok" | "red" | "yazilamadi"; error: string }> {
  const { rows } = await loadRequests(p.org);
  const idx = rows.findIndex((r) => r.id === p.id);
  if (idx < 0) return { ok: false, code: "yok", error: `Talep #${p.id} bulunamadı.` };
  const res = decide(rows[idx], { id: p.actor.id, name: p.actor.username }, p.decision, p.now ?? new Date(), p.note ?? "");
  if (!res.ok) return { ok: false, code: "red", error: res.reason };
  const next = rows.map((r, i) => (i === idx ? res.request : r));
  if (!(await saveRequests(next, p.org))) {
    return { ok: false, code: "yazilamadi", error: "Karar yazılamadı; talep değişmedi." };
  }
  await audit(p.actor, "template.indications_decide", "setting", indicationRequestsSettingKey(p.org), {
    scope: (p.org ?? "") ? "kurum" : "genel",
    requestId: p.id, decision: p.decision,
  });
  return { ok: true, request: res.request };
}

/**
 * Onaylanmış talebi katalogu yazarak uygular. Ön koşullar `canApply` içinde:
 * durum + **taban kayması** (katalog talep açıldıktan sonra değiştiyse
 * uygulanmaz — başkasının değişikliğini silmek olurdu).
 */
export async function applyChangeRequest(p: {
  id: number;
  actor: { id: number; username: string; org?: string | null };
  org?: string | null;
  now?: Date;
}): Promise<
  | { ok: true; entries: InstitutionIndication[]; summary: string; request: CatalogChangeRequest }
  | { ok: false; code: "yok" | "red" | "yazilamadi"; error: string }
> {
  const { rows } = await loadRequests(p.org);
  const idx = rows.findIndex((r) => r.id === p.id);
  if (idx < 0) return { ok: false, code: "yok", error: `Talep #${p.id} bulunamadı.` };
  const req = rows[idx];
  const current = await loadCatalog(p.org);
  const can = canApply(req, current.entries, p.now ?? new Date());
  if (!can.ok) return { ok: false, code: "red", error: can.reason };
  const saved = await saveCatalog({
    entries: req.entries,
    actor: { id: p.actor.id, username: p.actor.username, org: p.actor.org },
    org: p.org,
    reason: "kaydet",
  });
  if (!saved) return { ok: false, code: "yazilamadi", error: "Katalog yazılamadı." };
  const appliedAt = (p.now ?? new Date()).toISOString();
  const updated: CatalogChangeRequest = { ...req, status: "uygulandi", appliedAt };
  if (!(await saveRequests(rows.map((r, i) => (i === idx ? updated : r)), p.org))) {
    // Katalog yazıldı ama talep işaretlenemedi: bunu gizleme, açıkça söyle.
    return { ok: false, code: "yazilamadi", error: "Katalog yazıldı ancak talep 'uygulandı' olarak işaretlenemedi." };
  }
  await audit(p.actor, "template.indications_apply", "setting", indicationRequestsSettingKey(p.org), {
    scope: (p.org ?? "") ? "kurum" : "genel",
    requestId: p.id, entries: req.entries.length,
  });
  return { ok: true, entries: req.entries, summary: catalogSummary(req.entries), request: updated };
}
