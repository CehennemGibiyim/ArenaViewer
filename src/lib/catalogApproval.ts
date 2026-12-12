/**
 * Endikasyon kataloğu için **dört göz (çift onay) akışı** — r-template.
 *
 * Neden: katalog değişikliği rapor ekranındaki öneri listesini doğrudan
 * etkiliyor; tek kişinin tek istekle değiştirmesi hâlinde "kimin onayıyla
 * değişti" sorusu cevapsız kalıyordu. Sürüm geçmişi (`catalogHistory`) geri
 * dönmeyi sağlıyor ama **önleyici** değil: yanlış değişiklik kısa süre canlı
 * kalır. Bu modül değişikliği canlıya almadan ikinci bir kişinin kararına
 * bağlar.
 *
 * Akış:
 *  1. Birinci kişi **talep** açar: hedef liste (`entries`) + gerekçe + süre.
 *     Talep açıldığında katalog **değişmez**; yalnız `history`ye `reason:
 *     "talep"` notu düşülür ki "ne zaman ne istendi" görünsün.
 *  2. İkinci kişi **onaylar** ya da **reddeder**. Talep sahibi kendi talebini
 *     onaylayamaz (dört göz kuralı).
 *  3. Onaylanan talep **uygulanır**: `applyApprovedCatalog()` katalogu yazar ve
 *     önceki hâli sürüm olarak iter (geri dönülebilir kalır).
 *
 * Dürüst sınırlar:
 *  - Dört göz kuralı **aynı rol içindeki iki ayrı hesabı** ayırır; kimlik
 *    doğrulamasının gücü kurumun `AUTH_MODE`/SSO kurulumuna bağlıdır (iki
 *    tarayıcı sekmesi iki kişi değildir, ama yazılım bunu ayırt etmez).
 *  - Kurum politikası `CATALOG_APPROVAL=serbest` ile akış kapatılabilir; bu
 *    durumda yazma doğrudan yapılır ve denetime **politikanın serbest olduğu**
 *    yazılır (sessizce "onaylandı" denmez).
 *  - Talep süresi dolan kayıt **otomatik onaylanmaz**; "suresi-doldu" görünür ve
 *    yeniden talep gerekir.
 *  - Bu bir iş akışı motoru değildir: e-posta/bildirim gönderilmez, talep
 *    sırası/atanmış onaylayıcı yoktur.
 */
import { catalogHash } from "./catalogHistory";
import { catalogKey, type InstitutionIndication } from "./indicationCatalog";

export type CatalogApprovalPolicy = "zorunlu" | "serbest";
export type CatalogRequestStatus = "bekliyor" | "onaylandi" | "reddedildi" | "uygulandi" | "suresi-doldu";

export interface CatalogDecision {
  byId: number;
  byName: string;
  at: string;
  decision: "onay" | "ret";
  note: string;
}

export interface CatalogChangeRequest {
  id: number;
  /** Kurum kapsamı (ayar anahtarıyla aynı). */
  org: string;
  status: CatalogRequestStatus;
  /** Talep edilen hedef liste. */
  entries: InstitutionIndication[];
  /** Katalog o anki hâlinin özeti — "neyden neye" sorusunun cevabı. */
  fromHash: string;
  toHash: string;
  /** Eklenen / çıkarılan satır sayısı (panelde tek satır özet için). */
  added: number;
  removed: number;
  reason: string;
  requestedById: number;
  requestedByName: string;
  decisions: CatalogDecision[];
  createdAt: string;
  expiresAt: string;
  decidedAt: string | null;
  appliedAt: string | null;
}

/** Gerekçe sınırları: boş gerekçeyle onay akışı anlamsızlaşır. */
export const REASON_MIN = 10;
export const REASON_MAX = 500;
/** Talep ömrü (saat) — varsayılan 72, 1–720 arası. */
export const DEFAULT_TTL_HOURS = 72;

export function approvalTtlHours(env: Record<string, string | undefined> = process.env): number {
  const raw = Number((env.CATALOG_APPROVAL_TTL_HOURS ?? "").trim());
  if (!Number.isFinite(raw) || raw <= 0) return DEFAULT_TTL_HOURS;
  return Math.min(Math.max(Math.round(raw), 1), 720);
}

/** Politika yalnız **açıkça** `serbest` yazıldığında gevşer. */
export function approvalPolicy(env: Record<string, string | undefined> = process.env): CatalogApprovalPolicy {
  return (env.CATALOG_APPROVAL ?? "").trim().toLowerCase() === "serbest" ? "serbest" : "zorunlu";
}

export function expiresAt(createdAt: string | Date, ttlHours: number): string {
  const t = createdAt instanceof Date ? createdAt.getTime() : Date.parse(createdAt);
  return new Date(t + ttlHours * 3_600_000).toISOString();
}

/** Etkin durum: süresi geçmiş "bekliyor" → "suresi-doldu" (satır değişmez). */
export function effectiveStatus(
  req: Pick<CatalogChangeRequest, "status" | "expiresAt">,
  now: string | Date = new Date(),
): CatalogRequestStatus {
  if (req.status !== "bekliyor") return req.status;
  const n = now instanceof Date ? now.getTime() : Date.parse(now);
  return Number.isFinite(n) && n > Date.parse(req.expiresAt) ? "suresi-doldu" : "bekliyor";
}

/** İki liste arasındaki fark (kapsam anahtarıyla; sıra önemsiz). */
export function catalogDiff(
  from: readonly InstitutionIndication[],
  to: readonly InstitutionIndication[],
): { added: InstitutionIndication[]; removed: InstitutionIndication[]; same: boolean } {
  const fromKeys = new Set(from.map(catalogKey));
  const toKeys = new Set(to.map(catalogKey));
  const added = to.filter((e) => !fromKeys.has(catalogKey(e)));
  const removed = from.filter((e) => !toKeys.has(catalogKey(e)));
  return { added, removed, same: added.length === 0 && removed.length === 0 };
}

/** Talep girdisini doğrular; dönen liste boşsa geçerlidir (sessiz kırpma yok). */
export function validateRequest(input: {
  entries?: unknown;
  reason?: unknown;
  current?: readonly InstitutionIndication[];
}): string[] {
  const issues: string[] = [];
  const reason = typeof input.reason === "string" ? input.reason.trim() : "";
  if (reason.length < REASON_MIN) issues.push(`Gerekçe en az ${REASON_MIN} karakter olmalı.`);
  if (reason.length > REASON_MAX) issues.push(`Gerekçe ${REASON_MAX} karakteri aşamaz.`);
  if (!Array.isArray(input.entries)) {
    issues.push("Hedef liste (entries) dizi olmalı.");
    return issues;
  }
  if (input.current) {
    const diff = catalogDiff(input.current, input.entries as InstitutionIndication[]);
    if (diff.same) issues.push("Talep edilen değişiklik yok — liste şu anki katalogla aynı.");
  }
  return issues;
}

/** Aynı hedef listeyi isteyen **bekleyen** talep varsa onu döndürür. */
export function findDuplicate(
  rows: readonly CatalogChangeRequest[],
  toHash: string,
  now: string | Date = new Date(),
): CatalogChangeRequest | null {
  return rows.find((r) => effectiveStatus(r, now) === "bekliyor" && r.toHash === toHash) ?? null;
}

/**
 * İkinci kişinin kararı. Talebi **değiştirmez**, yeni nesne döndürür.
 * Kurallar: yalnız bekleyen (süresi dolmamış) talep karara açıktır; talep sahibi
 * kendi talebine karar veremez; aynı kişi aynı kararı iki kez veremez.
 */
export function decide(
  req: CatalogChangeRequest,
  actor: { id: number; name: string },
  decision: "onay" | "ret",
  now: string | Date = new Date(),
  note = "",
): { ok: true; request: CatalogChangeRequest } | { ok: false; reason: string } {
  if (decision !== "onay" && decision !== "ret") return { ok: false, reason: "Karar onay|ret olmalı." };
  const state = effectiveStatus(req, now);
  if (state === "suresi-doldu") return { ok: false, reason: "Talebin süresi doldu; yeniden talep açın." };
  if (state !== "bekliyor") return { ok: false, reason: `Talep zaten sonuçlanmış (${state}).` };
  if (!actor.id) return { ok: false, reason: "Karar veren kimliği okunamadı." };
  if (actor.id === req.requestedById) {
    return { ok: false, reason: "Dört göz kuralı: talep sahibi kendi talebini onaylayamaz (ikinci kişi gerekir)." };
  }
  if (req.decisions.some((d) => d.byId === actor.id && d.decision === decision)) {
    return { ok: false, reason: "Bu kullanıcı bu talebe aynı kararı zaten verdi." };
  }
  const at = (now instanceof Date ? now : new Date(now)).toISOString();
  return {
    ok: true,
    request: {
      ...req,
      decisions: [...req.decisions, {
        byId: actor.id,
        byName: String(actor.name ?? "").trim().slice(0, 80) || "—",
        at,
        decision,
        note: note.trim().slice(0, 300),
      }],
      status: decision === "onay" ? "onaylandi" : "reddedildi",
      decidedAt: at,
    },
  };
}

/**
 * Onaylanmış talebin **uygulanabilir** olup olmadığı. Katalog bu arada
 * değiştiyse uygulanmaz: onaylanan liste eski bir taban üzerine kuruluydu,
 * körü körüne yazmak başka birinin değişikliğini silmek olurdu.
 */
export function canApply(
  req: CatalogChangeRequest,
  current: readonly InstitutionIndication[],
  now: string | Date = new Date(),
): { ok: true } | { ok: false; reason: string } {
  const state = effectiveStatus(req, now);
  if (state === "uygulandi") return { ok: false, reason: "Talep zaten uygulandı." };
  if (state !== "onaylandi") return { ok: false, reason: `Talep uygulanabilir durumda değil (${state}).` };
  if (catalogHash(current) !== req.fromHash) {
    return { ok: false, reason: "Katalog talep açıldıktan sonra değişti; talep eski taban üzerine kurulu — yeni talep açın." };
  }
  return { ok: true };
}

/** Panoda gösterilen tek satır özet. */
export function requestSummary(req: CatalogChangeRequest, now: string | Date = new Date()): string {
  const state = effectiveStatus(req, now);
  const diff = `+${req.added}/−${req.removed}`;
  return `#${req.id} · ${state} · ${diff} · ${req.requestedByName}`;
}

/** Kurum politikası değişikliği denetime yazılırken kullanılan gerekçe metni. */
export function policyNote(policy: CatalogApprovalPolicy): string {
  return policy === "serbest"
    ? "Politika serbest: değişiklik ikinci kişi onayı olmadan uygulandı."
    : "Politika zorunlu: değişiklik ikinci kişi onayıyla uygulandı.";
}
