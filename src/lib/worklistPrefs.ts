/**
 * Çalışma listesi **filtre/sekme tercihleri** — saf kurallar (w-worklist kalanı).
 *
 * Neden: kullanıcı her açılışta durum filtresini, aramayı ve sekmeyi yeniden
 * kuruyordu; tercih cihazda bile saklanmıyordu. Artık hesapta (`user_preferences`
 * içinde ayrı `worklist` anahtarı) tutulur; kullanıcı başka cihazda aynı görünümle
 * açılır.
 *
 * Sınırlar (bilinçli):
 *  - Yalnız **görünüm** saklanır (sekme, durum filtresi, arama metni, MWL modalite/
 *    açık işler). Hasta kimliği/çalışma UID'si **yazılmaz**; arama metni kullanıcı
 *    yazdığı serbest metindir ve 80 karakterle sınırlanır.
 *  - "kohort" sekmesi de görünüm tercihi olarak saklanır (kohort tanımı ayrı
 *    depoda; hasta kimliği yine yazılmaz).
 *  - Sütun görünürlüğü henüz kullanıcıya açık değildir (liste sütunları sabit) —
 *    bu modül onu varmış gibi göstermez.
 *  - Geçersiz değer **sessizce varsayılana çevrilmez**: yama doğrulaması geçerli
 *    alanları alır, hiçbiri geçerli değilse `null` döner (uç 400 verir).
 */
export const WORKLIST_TABS = ["liste", "triaj", "mwl", "pacs", "kohort"] as const;
export type WorklistTab = (typeof WORKLIST_TABS)[number];
export const WORKLIST_STATUSES = ["", "bekliyor", "okunuyor", "taslak", "onayli"] as const;
export const WORKLIST_SEARCH_MAX = 80;
export const WORKLIST_KEY = "worklist";
/** MWL modalite filtresi: boş = tümü. */
export const WORKLIST_MODALITIES = ["", "CT", "MR", "CR", "DX", "US", "MG", "NM", "PT", "RF", "XA"] as const;

export interface WorklistPrefs {
  tab: WorklistTab;
  /** Çalışma durumu süzgeci; "" = tümü. */
  status: string;
  /** Arama metni (en çok 80 karakter). */
  q: string;
  /** MWL sekmesi: modalite süzgeci. */
  mwlModality: string;
  /** MWL sekmesi: yalnız açık işler. */
  mwlOpen: boolean;
}

export const DEFAULT_WORKLIST_PREFS: WorklistPrefs = {
  tab: "liste", status: "", q: "", mwlModality: "", mwlOpen: true,
};

const isObj = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v);

/** Kayıtlı değeri (JSON/nesne) tam tercih nesnesine çevirir; eksik alan varsayılanda. */
export function worklistPrefsFromStored(raw: unknown): WorklistPrefs {
  const out: WorklistPrefs = { ...DEFAULT_WORKLIST_PREFS };
  let obj: unknown = raw;
  if (typeof raw === "string") {
    try { obj = JSON.parse(raw) as unknown; } catch { return out; }
  }
  if (!isObj(obj)) return out;
  const patch = sanitizeWorklistPrefs(obj);
  return patch ? mergeWorklistPrefs(out, patch) : out;
}

/**
 * Kısmi yama doğrulaması. Yalnız gönderilen alanlar döner; hiçbiri geçerli
 * değilse `null`. Arama metni kırpılır ve 80 karaktere indirilir (hata değil).
 */
export function sanitizeWorklistPrefs(raw: unknown): Partial<WorklistPrefs> | null {
  if (!isObj(raw)) return null;
  const out: Partial<WorklistPrefs> = {};
  if (typeof raw.tab === "string") {
    const t = raw.tab.trim();
    if ((WORKLIST_TABS as readonly string[]).includes(t)) out.tab = t as WorklistTab;
  }
  if (typeof raw.status === "string") {
    const st = raw.status.trim();
    if ((WORKLIST_STATUSES as readonly string[]).includes(st)) out.status = st;
  }
  if (typeof raw.q === "string") {
    out.q = raw.q.trim().slice(0, WORKLIST_SEARCH_MAX);
  }
  if (typeof raw.mwlModality === "string") {
    const m = raw.mwlModality.trim().toUpperCase();
    if ((WORKLIST_MODALITIES as readonly string[]).includes(m)) out.mwlModality = m;
  }
  if (typeof raw.mwlOpen === "boolean") out.mwlOpen = raw.mwlOpen;
  return Object.keys(out).length > 0 ? out : null;
}

export function mergeWorklistPrefs(base: WorklistPrefs, patch: Partial<WorklistPrefs>): WorklistPrefs {
  return {
    tab: patch.tab ?? base.tab,
    status: patch.status ?? base.status,
    q: patch.q ?? base.q,
    mwlModality: patch.mwlModality ?? base.mwlModality,
    mwlOpen: patch.mwlOpen ?? base.mwlOpen,
  };
}

/** Varsayılan mı (panel «kişisel tercih yok» diyebilsin). */
export function isDefaultWorklistPrefs(p: WorklistPrefs): boolean {
  return p.tab === DEFAULT_WORKLIST_PREFS.tab && p.status === "" && p.q === ""
    && p.mwlModality === "" && p.mwlOpen === true;
}

/** `/api/studies` sorgu dizesi: boş alanlar **yazılmaz** (gereksiz parametre yok). */
export function worklistSearchParams(p: WorklistPrefs): string {
  const params = new URLSearchParams();
  if (p.q) params.set("q", p.q);
  if (p.status) params.set("status", p.status);
  return params.toString();
}

/** Sekme/etiket özeti (denetim ve arayüz notu için, PHI yok). */
export function worklistSummary(p: WorklistPrefs): string {
  const parts = [`sekme: ${p.tab}`];
  if (p.status) parts.push(`durum: ${p.status}`);
  if (p.q) parts.push(`arama: ${p.q.length} karakter`);
  if (p.mwlModality) parts.push(`MWL: ${p.mwlModality}`);
  if (!p.mwlOpen) parts.push("MWL: yalnız açık değil");
  return parts.join(" · ");
}
