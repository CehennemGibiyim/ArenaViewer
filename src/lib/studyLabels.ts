/**
 * Ekip çalışma etiketleri (h-label) — **saf** çekirdek.
 *
 * Neden sabit sözlük: etiketler ekip içinde ortak dil olmalı ve serbest metin
 * hasta kimliği taşıyabilir. Bu yüzden kullanıcı yalnız aşağıdaki kimliklerden
 * seçer; not/açıklama alanı YOKTUR.
 *
 * Kayıt **append-only**'dir: ekleme/kaldırma olayları silinmez. Görünen etiket
 * kümesi olayların sırayla katlanmasıyla türetilir; sürüm numarası son olayın
 * sırasıdır. Böylece "kim, ne zaman ekledi/kaldırdı" kaydı korunur ve eşzamanlı
 * iki kullanıcı birbirinin değişikliğini sessizce ezmez (sunucu satır kilidi
 * altında yeni sıra numarası üretir).
 *
 * **Kuruma özel etiketler (h-label kalanı):** yerleşik yedi etiketin yanında
 * kurum kendi etiketlerini tanımlayabilir (`validateCustomLabel`). Kimlik
 * kullanıcı metninden **slug** olarak türetilir (Türkçe harfler çevrilir),
 * yerleşik kimliklerle çakışamaz, etiket metni 2–40 karakterdir ve serbest
 * metin/not yine YOKTUR. Sözlük `mergeLabelVocabulary` ile birleştirilir;
 * emekliye ayrılan etiket yeni işaretlemede önerilmez ama **geçmişteki
 * kayıtlar görünür kalır** (tanım silinmez — olaylar append-only).
 *
 * Sınır: etiketler klinik karar değildir; iş akışı/paylaşım işaretidir.
 */

export const STUDY_LABEL_DEFS = [
  { id: "tumor-konseyi", label: "Tümör konseyi", tone: "violet" },
  { id: "ikinci-okuma", label: "İkinci okuma", tone: "amber" },
  { id: "acil", label: "Acil", tone: "rose" },
  { id: "takip", label: "Takip", tone: "sky" },
  { id: "egitim", label: "Eğitim", tone: "cyan" },
  { id: "arastirma", label: "Araştırma", tone: "emerald" },
  { id: "kalite", label: "Kalite", tone: "slate" },
] as const;

export type StudyLabelId = (typeof STUDY_LABEL_DEFS)[number]["id"];
/** Etiket rengi: yalnız arayüz sınıfı seçer, klinik anlam taşımaz. */
export const STUDY_LABEL_TONES = ["violet", "amber", "rose", "sky", "cyan", "emerald", "slate"] as const;
export type StudyLabelTone = (typeof STUDY_LABEL_TONES)[number];
export const STUDY_LABEL_IDS: readonly StudyLabelId[] = STUDY_LABEL_DEFS.map((d) => d.id);
/** Bir çalışmada tutulabilecek en fazla olay: sınırsız büyümeyi engeller. */
export const STUDY_LABEL_EVENT_LIMIT = 500;

export function studyLabelDef(id: string): (typeof STUDY_LABEL_DEFS)[number] | null {
  return STUDY_LABEL_DEFS.find((d) => d.id === id) ?? null;
}

export function isStudyLabelId(v: unknown): v is StudyLabelId {
  return typeof v === "string" && STUDY_LABEL_IDS.includes(v as StudyLabelId);
}

export type StudyLabelAction = "ekle" | "kaldir";

export interface StudyLabelEvent {
  seq: number;
  labelId: string;
  action: StudyLabelAction;
  authorId: number | null;
  authorName: string;
  createdAt: string;
}

export interface ActiveStudyLabel {
  /** Yerleşik ya da kuruma özel etiket kimliği. */
  id: string;
  label: string;
  tone: StudyLabelTone;
  addedAt: string;
  addedBy: string;
}

export interface StudyLabelState {
  labels: ActiveStudyLabel[];
  /** Son olayın sırası; hiç olay yoksa 0. */
  version: number;
  lastChangedAt: string | null;
  lastChangedBy: string;
}

/**
 * Olayları sırayla katlar. Girdi sırasının önemi yoktur: `seq` tekildir ve
 * artan sırada uygulanır. Aynı `seq` iki kez gelirse yalnız ilki sayılır
 * (savunmacı; DB'de `(study_id, seq)` benzersizdir).
 * Bilinmeyen etiket kimliği **yok sayılır** (eski istemci/yazım hatası tüm
 * listeyi bozmasın) ama sürüm numarası yine ilerler.
 */
export function foldStudyLabelEvents(
  events: readonly StudyLabelEvent[],
  defs: readonly StudyLabelDefLike[] = STUDY_LABEL_DEFS,
): StudyLabelState {
  const bySeq = new Map<number, StudyLabelEvent>();
  for (const e of events) {
    if (!Number.isInteger(e.seq) || e.seq <= 0) continue;
    if (!bySeq.has(e.seq)) bySeq.set(e.seq, e);
  }
  const ordered = [...bySeq.values()].sort((a, b) => a.seq - b.seq);
  const active = new Map<string, ActiveStudyLabel>();
  let version = 0;
  let lastChangedAt: string | null = null;
  let lastChangedBy = "";
  for (const e of ordered) {
    version = Math.max(version, e.seq);
    lastChangedAt = e.createdAt;
    lastChangedBy = e.authorName;
    const def = defs.find((d) => d.id === e.labelId);
    if (!def) continue;
    if (e.action === "ekle") {
      // Yineleme (retry) ilk ekleyeni ezmez.
      if (!active.has(def.id)) {
        active.set(def.id, { id: def.id, label: def.label, tone: def.tone, addedAt: e.createdAt, addedBy: e.authorName });
      }
    } else {
      active.delete(def.id);
    }
  }
  // Sözlük sırası korunur: arayüzde kararlı görünüm.
  const labels = defs.flatMap((d) => {
    const a = active.get(d.id);
    return a ? [a] : [];
  });
  return { labels, version, lastChangedAt, lastChangedBy };
}

/** Yeni olay için sıradaki numara (kilitleme çağıranın sorumluluğunda). */
export function nextStudyLabelSeq(version: number): number {
  return Math.max(0, Math.trunc(version)) + 1;
}

/** Olay geçmişini son `limit` kayıtla sınırlar (en yeniden eskiye). */
export function recentLabelEvents(events: readonly StudyLabelEvent[], limit = 20): StudyLabelEvent[] {
  return [...events].sort((a, b) => b.seq - a.seq).slice(0, Math.max(0, limit));
}

/** Listede gösterilecek kısa özet: "Acil, İkinci okuma". */
export function labelSummary(labels: readonly ActiveStudyLabel[]): string {
  return labels.map((l) => l.label).join(", ");
}

/* ── Kuruma özel etiket sözlüğü (h-label kalanı) ─────────────────────────── */

/** Katlama için gereken en küçük tanım alanları (yerleşik + kurum). */
export interface StudyLabelDefLike {
  id: string;
  label: string;
  tone: StudyLabelTone;
}

/** Arayüze dönen tanım: yerleşik mi, emekli mi? */
export interface StudyLabelDefView extends StudyLabelDefLike {
  custom: boolean;
  /** Emekli etiket yeni işaretlemede önerilmez; geçmiş kayıtlar görünür kalır. */
  retired: boolean;
}

export const CUSTOM_LABEL_LIMIT = 20;
export const CUSTOM_LABEL_TEXT_MAX = 40;
const CUSTOM_LABEL_ID_RE = /^[a-z][a-z0-9-]{1,39}$/;

/** Türkçe harfleri ASCII'ye çevirir (kimlik slug'ı için). */
const TR_ASCII: Record<string, string> = {
  ç: "c", ğ: "g", ı: "i", ö: "o", ş: "s", ü: "u", â: "a", î: "i", û: "u",
};

/**
 * Etiket metninden kimlik üretir: küçük harf, ASCII, harf/rakam dışı → `-`,
 * uçlardaki `-` atılır, 40 karakterle sınırlanır. Boş kalırsa "" döner.
 */
export function slugifyLabelId(raw: unknown): string {
  const text = String(raw ?? "").toLocaleLowerCase("tr-TR").replace(/ı/g, "i");
  const ascii = [...text].map((ch) => TR_ASCII[ch] ?? ch).join("");
  return ascii
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40)
    .replace(/-+$/g, "");
}

export function isLabelTone(v: unknown): v is StudyLabelTone {
  return typeof v === "string" && (STUDY_LABEL_TONES as readonly string[]).includes(v);
}

export function isBuiltinLabelId(v: unknown): v is StudyLabelId {
  return typeof v === "string" && STUDY_LABEL_IDS.includes(v as StudyLabelId);
}

/** Verilen sözlükte etiket kimliği var mı (yerleşik + kurum)? */
export function isKnownLabelId(v: unknown, defs: readonly StudyLabelDefLike[] = STUDY_LABEL_DEFS): boolean {
  return typeof v === "string" && defs.some((d) => d.id === v);
}

export function labelDefIn(id: string, defs: readonly StudyLabelDefLike[] = STUDY_LABEL_DEFS): StudyLabelDefLike | null {
  return defs.find((d) => d.id === id) ?? null;
}

export type CustomLabelResult =
  | { ok: true; value: { id: string; label: string; tone: StudyLabelTone } }
  | { ok: false; error: string };

function cleanText(v: unknown): string {
  return String(v ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim();
}

/**
 * Kurum etiketi doğrulaması. Kimlik verilmezse etiket metninden türetilir.
 * Yerleşik kimlik/etiket adı **kullanılamaz** (aynı etiket iki kez görünmesin).
 */
export function validateCustomLabel(raw: unknown): CustomLabelResult {
  const r = (raw ?? {}) as Record<string, unknown>;
  const label = cleanText(r.label ?? r.name ?? "");
  if (label.length < 2) return { ok: false, error: "Etiket adı en az 2 karakter olmalı." };
  if (label.length > CUSTOM_LABEL_TEXT_MAX) return { ok: false, error: `Etiket adı en fazla ${CUSTOM_LABEL_TEXT_MAX} karakter olabilir.` };
  const idRaw = cleanText(r.id ?? r.labelId ?? "");
  const id = idRaw ? slugifyLabelId(idRaw) : slugifyLabelId(label);
  if (!id) return { ok: false, error: "Etiket adından geçerli bir kimlik üretilemedi." };
  if (!CUSTOM_LABEL_ID_RE.test(id)) {
    return { ok: false, error: "Kimlik küçük harf/rakam ve tire olmalı, harfle başlamalı (2–40 karakter)." };
  }
  if (isBuiltinLabelId(id)) return { ok: false, error: "Bu kimlik yerleşik bir etikete ait; başka kimlik seçin." };
  const tone = r.tone ?? "slate";
  if (!isLabelTone(tone)) return { ok: false, error: "Geçersiz etiket rengi." };
  return { ok: true, value: { id, label, tone } };
}

export interface CustomLabelRow {
  id: string;
  label: string;
  tone: StudyLabelTone;
  retired: boolean;
}

/**
 * Yeni kurum etiketi ekleme kuralı: kimlik **ve** ad tekildir (Türkçe küçük/büyük
 * harf duyarsız), yerleşik etiketlerle çakışamaz, kurum başına 20 etiket.
 */
export function addCustomLabel(
  existing: readonly CustomLabelRow[],
  raw: unknown,
): CustomLabelResult {
  const v = validateCustomLabel(raw);
  if (!v.ok) return v;
  const key = v.value.label.toLocaleLowerCase("tr-TR");
  if (existing.some((x) => x.id === v.value.id)) return { ok: false, error: `«${v.value.id}» kimliği bu kurumda zaten var.` };
  if (existing.some((x) => x.label.toLocaleLowerCase("tr-TR") === key)) {
    return { ok: false, error: `«${v.value.label}» adlı etiket bu kurumda zaten var.` };
  }
  // Yerleşik etiket adları da tekildir: «Acil (2)» gibi ikinci bir çip olmasın.
  if (STUDY_LABEL_DEFS.some((d) => d.label.toLocaleLowerCase("tr-TR") === key)) {
    return { ok: false, error: "Bu ad yerleşik bir etikete ait; farklı bir ad seçin." };
  }
  if (existing.length >= CUSTOM_LABEL_LIMIT) {
    return { ok: false, error: `Kurum başına en fazla ${CUSTOM_LABEL_LIMIT} özel etiket tanımlanabilir.` };
  }
  return v;
}

/**
 * Yerleşik + kurum sözlüğünü birleştirir. Yerleşikler **önce** ve sabit sırada
 * gelir; kurum etiketleri ada göre sıralanır. Yerleşik kimlikle çakışan kurum
 * satırı savunmalı olarak **atılır** (DB'de engellenir, yine de süzülür).
 */
export function mergeLabelVocabulary(custom: readonly CustomLabelRow[] = []): StudyLabelDefView[] {
  const builtins: StudyLabelDefView[] = STUDY_LABEL_DEFS.map((d) => ({ id: d.id, label: d.label, tone: d.tone, custom: false, retired: false }));
  const seen = new Set(builtins.map((b) => b.id));
  const extras: StudyLabelDefView[] = [];
  for (const c of [...custom].sort((a, b) => a.label.localeCompare(b.label, "tr"))) {
    if (seen.has(c.id)) continue;
    seen.add(c.id);
    extras.push({ id: c.id, label: c.label, tone: c.tone, custom: true, retired: c.retired });
  }
  return [...builtins, ...extras];
}

/** Yeni işaretlemede önerilecek etiketler (emekliler hariç). */
export function offeredLabels(defs: readonly StudyLabelDefView[]): StudyLabelDefView[] {
  return defs.filter((d) => !d.retired);
}

/* ── Etiket bildirimi (zil + dış kanal) ──────────────────────────────────── */

export type LabelNotifySeverity = "yuksek" | "orta" | "bilgi";

/**
 * Etiket başına varsayılan bildirim önemi. Yalnız **acil** ve **ikinci okuma**
 * zil/kanal üretir; diğer etiketler geçmişe yazılır ve sessiz kalır (gürültü
 * değil). Kurum kanal eşikleri `notifyChannels` ile yönetilir.
 */
const LABEL_SEVERITY: Record<string, LabelNotifySeverity> = { acil: "yuksek", "ikinci-okuma": "orta" };
export const LABEL_NOTIFY_MIN: LabelNotifySeverity = "orta";

export function labelNotifySeverity(id: string): LabelNotifySeverity {
  return LABEL_SEVERITY[id] ?? "bilgi";
}

/** Bildirim üretilmeli mi? (bilgi düzeyi yalnız geçmişe yazılır) */
export function shouldNotifyLabel(id: string): boolean {
  return labelNotifySeverity(id) !== "bilgi";
}

/**
 * Kimliksiz bildirim cümlesi: etiket adı + modalite + çalışma UID'si.
 * Hasta adı/numarası ve serbest metin **yazılmaz**.
 */
export function labelEventMessage(p: { label: string; modality?: string; studyUid?: string; byName?: string }): string {
  const mod = (p.modality ?? "").trim();
  const uid = (p.studyUid ?? "").trim().slice(0, 32);
  return `Çalışma etiketi eklendi: ${p.label}${mod ? ` · ${mod}` : ""}${uid ? ` · ${uid}` : ""}${p.byName ? ` (${p.byName})` : ""}`;
}
