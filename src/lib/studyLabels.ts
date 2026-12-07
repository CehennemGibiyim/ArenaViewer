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
export type StudyLabelTone = (typeof STUDY_LABEL_DEFS)[number]["tone"];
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
  id: StudyLabelId;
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
export function foldStudyLabelEvents(events: readonly StudyLabelEvent[]): StudyLabelState {
  const bySeq = new Map<number, StudyLabelEvent>();
  for (const e of events) {
    if (!Number.isInteger(e.seq) || e.seq <= 0) continue;
    if (!bySeq.has(e.seq)) bySeq.set(e.seq, e);
  }
  const ordered = [...bySeq.values()].sort((a, b) => a.seq - b.seq);
  const active = new Map<StudyLabelId, ActiveStudyLabel>();
  let version = 0;
  let lastChangedAt: string | null = null;
  let lastChangedBy = "";
  for (const e of ordered) {
    version = Math.max(version, e.seq);
    lastChangedAt = e.createdAt;
    lastChangedBy = e.authorName;
    if (!isStudyLabelId(e.labelId)) continue;
    const def = studyLabelDef(e.labelId);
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
  const labels = STUDY_LABEL_DEFS.flatMap((d) => {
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
