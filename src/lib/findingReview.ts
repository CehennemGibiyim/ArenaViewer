/**
 * Bulgu gözden geçirme gerekçeleri (r-review).
 *
 * Neden: hekim bir AI aday bulgusunu reddettiğinde veya düzenlediğinde, "neden"
 * bilgisi hiçbir yerde tutulmuyordu; denetim kaydında yalnız "reddedildi"
 * durumu kalıyordu. Bu modül gerekçenin zorunluluğunu, normalleştirmesini ve
 * rapora basılacak özetini tek yerde toplar (sunucu ve tarayıcı aynı kuralı
 * kullanır).
 *
 * Sınıflandırma (r-review kalanı): gerekçe metni kural tabanlı önersiyle kaba
 * sınıfa ayrılır; hekim öneriyi onaylar ya da değiştirir ve seçim ayrıca
 * saklanır (`findingsReasonClass`). LLM/NLP yoktur; sınıf uydurulmaz —
 * hiçbir kural eşleşmezse öneri "diger" olur ve hekim yine de seçebilir.
 */
import type { Finding, FindingApprovalStatus, ReasonClass } from "./types";

/** Gerekçe alanının üst sınırı (karakter). */
export const REVIEW_REASON_MAX = 200;

/** Gözden geçirme gerekçesi zorunlu durumlar: reddedilen ve düzenlenen bulgular. */
export function needsReviewReason(status: FindingApprovalStatus): boolean {
  return status === "reddedildi" || status === "duzenlendi";
}

export const REASON_CLASSES: ReasonClass[] = ["artefakt", "kalibrasyon", "yanlis-pozitif", "anatomi-varyant", "teknik", "diger"];

export const REASON_CLASS_LABEL: Record<ReasonClass, string> = {
  "artefakt": "Artefakt/hareket",
  "kalibrasyon": "Kalibrasyon/HU/SUV",
  "yanlis-pozitif": "Yanlış pozitif",
  "anatomi-varyant": "Anatomik varyant",
  "teknik": "Teknik/protokol",
  "diger": "Diğer",
};

export function isReasonClass(v: unknown): v is ReasonClass {
  return typeof v === "string" && (REASON_CLASSES as string[]).includes(v);
}

const REASON_CLASS_RULES: Array<[ReasonClass, RegExp]> = [
  ["artefakt", /artefakt|artifact|hareket|motion|metal|implant|gürültü|noise|çizgi|streak|beam.?harden|seviye kayd/i],
  ["kalibrasyon", /kalibr|calibrat|\bhu\b|dansite|yoğunluk|suv\b|window|pencere|ölçek|scale|standardiz/i],
  ["yanlis-pozitif", /yanlış pozitif|yanlis pozitif|false positive|normal|fizyolojik|patolojik değil|temiz|bulgu yok|hastalık yok/i],
  ["anatomi-varyant", /varyant|varyasyon|anatomik|anatomic|aksesuar|anomal|konjenital|variant/i],
  ["teknik", /teknik|protocol|protokol|kesit|çekim|kontrast|enjeksiyon|pozisyon|doz|mAs|kVp|kalite|blur/i],
];

/** Serbest metni kaba sınıfa ayırır (kural tabanlı; eşleşmezse "diger"). Bu bir **öneridir** — nihai seçim hekimindir. */
export function classifyReason(reason: string): ReasonClass {
  const t = (reason ?? "").trim();
  if (!t) return "diger";
  for (const [cls, re] of REASON_CLASS_RULES) if (re.test(t)) return cls;
  return "diger";
}

/**
 * Saklanacak sınıf haritasını temizler: yalnız gerekçesi dolu, reddedilen/
 * düzenlenen bulguların **geçerli** seçimleri kalır. Seçim yoksa kayıt
 * üretilmez (okuma anında öneri yeniden hesaplanır; uydurma seçim yazılmaz).
 */
export function sanitizeReviewReasonClasses(
  classes: Record<string, unknown> | null | undefined,
  approvals: Record<string, FindingApprovalStatus>,
  reasons: Record<string, string> | null | undefined,
): Record<string, ReasonClass> {
  const out: Record<string, ReasonClass> = {};
  if (!classes) return out;
  for (const [id, raw] of Object.entries(classes)) {
    if (!needsReviewReason(approvals[id] ?? "bekliyor")) continue;
    if (!normalizeReviewReason(reasons?.[id])) continue;
    if (isReasonClass(raw)) out[id] = raw;
  }
  return out;
}

/** Boşlukları sadeleştirir, kırpar ve uzunluğu sınırlar; metin değilse "". */
export function normalizeReviewReason(text: unknown): string {
  if (typeof text !== "string") return "";
  return text.replace(/\s+/g, " ").trim().slice(0, REVIEW_REASON_MAX);
}

/**
 * Yalnız gerekçe gerektiren durumlar için temizlenmiş gerekçe haritası üretir
 * (veritabanına/şablona yazılacak biçim). Boş gerekçeler haritada yer almaz.
 */
export function sanitizeReviewReasons(
  reasons: Record<string, string> | null | undefined,
  approvals: Record<string, FindingApprovalStatus>,
): Record<string, string> {
  const out: Record<string, string> = {};
  if (!reasons) return out;
  for (const [id, raw] of Object.entries(reasons)) {
    if (!needsReviewReason(approvals[id] ?? "bekliyor")) continue;
    const clean = normalizeReviewReason(raw);
    if (clean) out[id] = clean;
  }
  return out;
}

/** Gerekçesi zorunlu olduğu hâlde boş bırakılan bulguların kimlikleri (bulgu sırasıyla). */
export function missingReviewReasons(
  findings: Finding[],
  approvals: Record<string, FindingApprovalStatus>,
  reasons: Record<string, string> | null | undefined,
): string[] {
  const missing: string[] = [];
  for (const f of findings) {
    const status = approvals[f.id] ?? "bekliyor";
    if (!needsReviewReason(status)) continue;
    if (!normalizeReviewReason(reasons?.[f.id])) missing.push(f.id);
  }
  return missing;
}

export interface ReviewReasonLine {
  id: string;
  label: string;
  status: FindingApprovalStatus;
  reason: string;
  /** Çözümlenmiş sınıf: hekimin kayda geçen seçimi ya da kural önerisi. */
  cls: ReasonClass;
  clsLabel: string;
  /** "hekim": kayıtlı seçim · "oneri": kuralin ürettiği öneri (hekim seçmemiş). */
  clsSource: "hekim" | "oneri";
}

/**
 * Rapora/yazdırma çıktısına basılacak gerekçe satırları. Yalnız gerekçesi
 * dolu olan reddedilen/düzenlenen bulgular döner; sıra bulgu sırasıdır.
 * Sınıf: kayıtlı seçim varsa o ("hekim"), yoksa kural önerisi ("oneri") —
 * ikisi çıktıda birbirinden ayırt edilebilir yazılır.
 */
export function reviewReasonLines(
  findings: Finding[],
  approvals: Record<string, FindingApprovalStatus>,
  reasons: Record<string, string> | null | undefined,
  classes?: Record<string, ReasonClass> | null,
): ReviewReasonLine[] {
  const out: ReviewReasonLine[] = [];
  for (const f of findings) {
    const status = approvals[f.id] ?? "bekliyor";
    if (!needsReviewReason(status)) continue;
    const reason = normalizeReviewReason(reasons?.[f.id]);
    if (!reason) continue;
    const stored = classes?.[f.id];
    const hekim = isReasonClass(stored);
    const cls: ReasonClass = hekim ? stored : classifyReason(reason);
    out.push({ id: f.id, label: f.label, status, reason, cls, clsLabel: REASON_CLASS_LABEL[cls], clsSource: hekim ? "hekim" : "oneri" });
  }
  return out;
}

/** Panodaki özet: kaç bulgu onaylandı/reddedildi/düzenlendi ve kaç gerekçe yazıldı. */
export function reviewTally(
  findings: Finding[],
  approvals: Record<string, FindingApprovalStatus>,
  reasons: Record<string, string> | null | undefined,
): { approved: number; rejected: number; edited: number; pending: number; withReason: number } {
  const t = { approved: 0, rejected: 0, edited: 0, pending: 0, withReason: 0 };
  for (const f of findings) {
    const status = approvals[f.id] ?? "bekliyor";
    if (status === "onaylandi") t.approved++;
    else if (status === "reddedildi") t.rejected++;
    else if (status === "duzenlendi") t.edited++;
    else t.pending++;
    if (needsReviewReason(status) && normalizeReviewReason(reasons?.[f.id])) t.withReason++;
  }
  return t;
}
