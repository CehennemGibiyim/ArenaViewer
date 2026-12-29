/**
 * "Ekranda göster" — yardım kaydını arayüzdeki gerçek öğeye bağlama.
 *
 * Neden: kayıt defteri (`helpEntries.ts`) hangi öğenin ne yaptığını anlatıyor
 * ama kullanıcı yine de "hangi düğme?" diye arıyordu. Her kayıt artık
 * `anchors` alanında o kayda karşılık gelen öğelerin `data-help-id`
 * değerlerini taşır; panel bu değerleri sayfada arar, bulunanı vurgular ve
 * görünür alana kaydırır.
 *
 * Tasarım kararları:
 *  - **DOM'a dar bağımlılık:** yalnız `querySelectorAll` + `setAttribute`
 *    beklenir. Bu sayede `tests/help-highlight.test.ts` jsdom olmadan sahte bir
 *    kökle çalışır; tarayıcıda `document` geçirilir.
 *  - **Uydurma yok:** öğe bulunamazsa `found: 0` döner ve panel "şu an ekranda
 *    yok" der. Panel hiçbir zaman "işaretlendi" yalanı söylemez.
 *  - **Erişilebilirlik:** vurgu yalnız görsel bir çerçevedir (`outline`), odağı
 *    çalmaz ve `prefers-reduced-motion` açıkken animasyon yapmaz (bkz.
 *    `globals.css` `.help-hit`).
 *  - **Temizlik:** vurgu süreliği sınırlıdır (`HELP_HIGHLIGHT_MS`) ve panel
 *    kapanınca/başka kayıt seçilince önceki vurgu kaldırılır — ekranda kalıcı
 *    bir "yanlış işaret" bırakılmaz.
 */

/** Arayüz öğelerinin taşıdığı çapa özniteliği (kayıt = kaynak, öğe = hedef). */
export const HELP_UI_ATTR = "data-help-id";
/** Vurgulanan öğeye eklenen sınıf (stil `globals.css` içinde). */
export const HELP_HIT_CLASS = "help-hit";
/** Vurgunun kendiliğinden kalkma süresi (ms). */
export const HELP_HIGHLIGHT_MS = 6000;

export const HELP_UI_TEXT = {
  action: "Ekranda göster",
  found: "ekranda vurgulandı",
  inModal: "açık pencerede vurgulandı",
  blockedByDialog: "Şu an bir pencere (modal) açık ve öğe o pencerenin içinde değil — pencereyi kapatıp yeniden deneyin. Arkadaki öğe görünmez, tıklanamaz.",
  missing: "Bu öğe şu an ekranda yok — ilgili seri/panel açılmamış olabilir. Kılavuz bağlantısı yine geçerli.",
  multiple: "öğe vurgulandı",
} as const;

/** Vurgu için gereken en küçük DOM yüzeyi (tarayıcıda `Element` bunu karşılar). */
export interface HelpHighlightEl {
  setAttribute(name: string, value: string): void;
  removeAttribute(name: string): void;
  hasAttribute(name: string): boolean;
  getAttribute?: (name: string) => string | null;
  querySelectorAll?: (selector: string) => ArrayLike<HelpHighlightEl>;
  scrollIntoView?: (options?: { block?: "start" | "center" | "end" | "nearest"; behavior?: "auto" | "smooth" }) => void;
}

export interface HelpHighlightRoot {
  querySelectorAll(selector: string): ArrayLike<HelpHighlightEl>;
}

export interface HelpHighlightResult {
  /** Vurgulanan öğe sayısı (0 = bu kayıt ekranda yok). */
  found: number;
  /** Gerçekten bulunan çapalar (kayıt sırasıyla, tekrarsız). */
  ids: string[];
  /** İlk öğe görünür alana kaydırıldı mı. */
  scrolled: boolean;
}

const SAFE_ID = /^[a-z0-9-]+$/;

/**
 * Çapa kimliğini CSS seçicisine çevirir.
 *
 * Kimlik beklenen biçimde değilse (`SAFE_ID` dışı) **hiçbir şeyle eşleşmeyen**
 * bir seçici döner: kullanıcı girdisi ya da bozuk bir kayıt, seçici enjeksiyonu
 * veya sessiz yanlış eşleşme üretmez.
 */
export function helpAnchorSelector(helpId: string): string {
  const id = (helpId ?? "").trim();
  if (!SAFE_ID.test(id)) return `[${HELP_UI_ATTR}="__gecersiz__"]`;
  return `[${HELP_UI_ATTR}="${id}"]`;
}

/**
 * Verilen çapaları kökte arar ve vurgular.
 *
 * `scroll: true` (varsayılan) ise **ilk bulunan** öğe görünür alanın ortasına
 * kaydırılır; diğerleri yalnız işaretlenir. Aynı öğe iki çapaya da uyuyorsa
 * ikinci kez sayılmaz.
 */
function markEl(el: HelpHighlightEl, id: string): void {
  el.setAttribute(HELP_UI_ATTR + "-target", id);
  el.setAttribute("class", appendClass(el, HELP_HIT_CLASS));
}

export function highlightHelp(
  anchors: readonly string[],
  root: HelpHighlightRoot,
  options: { scroll?: boolean } = {},
): HelpHighlightResult {
  const scroll = options.scroll ?? true;
  const ids: string[] = [];
  let first: HelpHighlightEl | null = null;
  let count = 0;
  for (const anchor of anchors ?? []) {
    const id = (anchor ?? "").trim();
    if (!SAFE_ID.test(id) || ids.includes(id)) continue;
    let match: HelpHighlightEl | null = null;
    const nodes = root.querySelectorAll(helpAnchorSelector(id));
    for (let i = 0; i < nodes.length; i += 1) {
      const el = nodes[i];
      if (!el) continue;
      match = match ?? el;
      markEl(el, id);
      count += 1;
    }
    if (!match) continue;
    ids.push(id);
    first = first ?? match;
  }
  let scrolled = false;
  if (scroll && first?.scrollIntoView) {
    first.scrollIntoView({ block: "center", behavior: "smooth" });
    scrolled = true;
  }
  return { found: count, ids, scrolled };
}

/** Bağlamlı vurgu sonucu: öğe sayfada mı, açık pencerede mi, engelli mi, yok mu? */
export type HelpHighlightWhere = "page" | "modal" | "blocked" | "missing";

export interface HelpHighlightContextResult {
  result: HelpHighlightResult;
  where: HelpHighlightWhere;
}

/**
 * Modal-duyarlı vurgu (w-help-live).
 *
 * Modal açıkken sayfa inert'tir: arkadaki öğe görünmez/tıklanamaz, onu
 * vurgulamak "burada" demek yanıltıcı olur. Bu yüzden modal varken **yalnız
 * modal köklerinin içi** aranır:
 *  - öğe açık pencerenin içindeyse → `where: "modal"` (görünür ve tıklanabilir),
 *  - öğe yalnız sayfadaysa → `where: "blocked"` (hiçbir şey işaretlenmez),
 *  - modal yoksa sayfa aranır; bulunamazsa `where: "missing"`.
 * Modal kökünün **kendisi** de çapa taşıyabilir (panel kökü gibi) — kökün kendi
 * `data-help-id`si de bakılır, yalnız torunlar değil.
 */
export function highlightHelpInContext(
  anchors: readonly string[],
  root: HelpHighlightRoot,
): HelpHighlightContextResult {
  let modalRoots: HelpHighlightEl[] = [];
  try {
    const nodes = root.querySelectorAll('[aria-modal="true"]');
    for (let i = 0; i < nodes.length; i += 1) {
      const el = nodes[i];
      if (el) modalRoots.push(el);
    }
  } catch {
    modalRoots = [];
  }
  if (modalRoots.length === 0) {
    const result = highlightHelp(anchors, root);
    return { result, where: result.found > 0 ? "page" : "missing" };
  }

  const ids: string[] = [];
  let first: HelpHighlightEl | null = null;
  let count = 0;
  for (const anchor of anchors ?? []) {
    const id = (anchor ?? "").trim();
    if (!SAFE_ID.test(id) || ids.includes(id)) continue;
    let matched = false;
    for (const mroot of modalRoots) {
      // Kökün kendisi çapa ise (panel kökü) torun aramadan önce işaretle.
      if (mroot.getAttribute?.(HELP_UI_ATTR) === id) {
        markEl(mroot, id);
        count += 1;
        matched = true;
        first = first ?? mroot;
      }
      const nodes = mroot.querySelectorAll?.(helpAnchorSelector(id));
      if (!nodes) continue;
      for (let i = 0; i < nodes.length; i += 1) {
        const el = nodes[i];
        if (!el) continue;
        markEl(el, id);
        count += 1;
        matched = true;
        first = first ?? el;
      }
    }
    if (matched) ids.push(id);
  }
  let scrolled = false;
  if (first?.scrollIntoView) {
    first.scrollIntoView({ block: "center", behavior: "smooth" });
    scrolled = true;
  }
  const result: HelpHighlightResult = { found: count, ids, scrolled };
  return { result, where: count > 0 ? "modal" : "blocked" };
}

/**
 * Ekranda modal (kapatılamayan pencere) var mı?
 *
 * `aria-modal="true"` işaretli öğe varsa modal kabul edilir — asgari ve
 * yanlış-pozitifi düşük bir ölçüt. Bağlamlı vurgu (`highlightHelpInContext`)
 * modal köklerini bununla bulur; bu işlev tek başına "modal var mı" sorusu
 * için ve testlerde kullanılır.
 */
export function modalOpen(root: { querySelectorAll(selector: string): ArrayLike<unknown> }): boolean {
  try {
    return root.querySelectorAll('[aria-modal="true"]').length > 0;
  } catch {
    return false;
  }
}

/** Ekrandaki tüm yardım vurgusunu kaldırır; kaç öğenin temizlendiğini döner. */
export function clearHelpHighlight(root: HelpHighlightRoot): number {
  const nodes = root.querySelectorAll(`[${HELP_UI_ATTR}-target]`);
  let cleared = 0;
  for (let i = 0; i < nodes.length; i += 1) {
    const el = nodes[i];
    if (!el) continue;
    el.removeAttribute(HELP_UI_ATTR + "-target");
    el.setAttribute("class", stripClass(el, HELP_HIT_CLASS));
    cleared += 1;
  }
  return cleared;
}

// ── sınıf listesi yardımcıları ───────────────────────────────────────────────
// `classList` yerine `class` özniteliği kullanılır: vurgu yalnız görseldir ve
// `class` özniteliği her tarayıcıda/SSR kabuğunda vardır. Okuma için
// `getAttribute` gerekir; test kökü bunu sağlar.

function readClass(el: HelpHighlightEl): string {
  const withGetter = el as HelpHighlightEl & { getAttribute?: (name: string) => string | null };
  return withGetter.getAttribute?.("class") ?? "";
}

function appendClass(el: HelpHighlightEl, name: string): string {
  const current = readClass(el).split(/\s+/).filter(Boolean);
  if (!current.includes(name)) current.push(name);
  return current.join(" ");
}

function stripClass(el: HelpHighlightEl, name: string): string {
  return readClass(el).split(/\s+/).filter((c) => c && c !== name).join(" ");
}
