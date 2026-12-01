/**
 * Diyalog odak tuzağı (i-a11y).
 *
 * WCAG 2.1 / WAI-ARIA Dialog beklentisi: modal diyalog açıkken klavye odağı
 * diyalog içinde kalmalı, Tab son öğeden ilk öğeye (Shift+Tab ilk öğeden son
 * öğeye) dönmeli ve diyalog kapanınca odak, açan öğeye geri gelmelidir.
 *
 * Tasarım: hesaplama **saf** fonksiyonlarda (`isTabbable`, `tabbableOrder`,
 * `nextTabIndex`), DOM bağlantısı ise `installFocusTrap` içinde. Böylece
 * sıralama/döngü kuralları tarayıcı olmadan test edilebilir.
 *
 * Sınır: gölge DOM (shadow root), iframe ve sanal liste içindeki öğeler
 * taranmaz; iç içe diyaloglarda en üstteki diyalog kendi tuzağını kurmalıdır.
 */

/** Sekme sırasına girebilecek öğe seçicisi (görünürlük ayrıca denetlenir). */
export const FOCUSABLE_SELECTOR = [
  "a[href]",
  "area[href]",
  "button:not([disabled])",
  "input:not([disabled]):not([type=hidden])",
  "select:not([disabled])",
  "textarea:not([disabled])",
  "summary",
  "audio[controls]",
  "video[controls]",
  "[contenteditable=true]",
  "[tabindex]",
].join(",");

/**
 * Bir öğenin sekme sırasına girip giremeyeceğini belirleyen saf girdi.
 * `tabIndex`: öğenin etkin tabindex değeri (öznitelik yoksa 0).
 */
export interface FocusableDescriptor {
  /** Küçük harfli etiket adı (button, input, a…). */
  tagName: string;
  /** `input` için tür (hidden dışlanır). */
  type?: string;
  /** Etkin tabindex; negatif değer sekme sırasına girmez. */
  tabIndex: number;
  disabled?: boolean;
  /** display:none / visibility:hidden / inert / kapalı ayrıntı (details). */
  hidden?: boolean;
  /** `aria-hidden="true"` veya ata zincirinde gizli. */
  ariaHidden?: boolean;
}

/** Öğe sekme sırasına girebilir mi? */
export function isTabbable(d: FocusableDescriptor): boolean {
  if (d.disabled) return false;
  if (d.hidden || d.ariaHidden) return false;
  if (d.tagName === "input" && (d.type ?? "").toLowerCase() === "hidden") return false;
  return Number.isFinite(d.tabIndex) && d.tabIndex >= 0;
}

/** Girdi listesinden sekme sırasındaki konumları (DOM sırasıyla) döndürür. */
export function tabbableOrder(items: readonly FocusableDescriptor[]): number[] {
  const order: number[] = [];
  items.forEach((item, index) => {
    if (isTabbable(item)) order.push(index);
  });
  return order;
}

/**
 * Tab / Shift+Tab sonrası hedef konum.
 *
 * - `order` boşsa `next = -1` (odak diyalog kabuğunda kalır).
 * - `current` sırada değilse (odak dışarıda kalmış) ileri yönde ilk, geri
 *   yönde son öğe seçilir.
 * - Sona gelince başa, baştan geri gelince sona döner: `wrapped = true`.
 */
export function nextTabIndex(
  order: readonly number[],
  current: number,
  shift: boolean,
): { next: number; wrapped: boolean } {
  if (order.length === 0) return { next: -1, wrapped: false };
  const pos = order.indexOf(current);
  if (pos === -1) return { next: shift ? order[order.length - 1] : order[0], wrapped: false };
  if (shift) {
    if (pos === 0) return { next: order[order.length - 1], wrapped: true };
    return { next: order[pos - 1], wrapped: false };
  }
  if (pos === order.length - 1) return { next: order[0], wrapped: true };
  return { next: order[pos + 1], wrapped: false };
}

/** DOM öğesini saf girdiye çevirir (görünürlük ve ata zinciri denetimiyle). */
function describeElement(el: HTMLElement): FocusableDescriptor {
  const tabAttr = el.getAttribute("tabindex");
  const parsed = tabAttr === null ? Number.NaN : Number.parseInt(tabAttr, 10);
  // tabindex özniteliği yoksa: doğal olarak odaklanabilir öğeler 0, diğerleri 0
  // kabul edilir; sıralamayı tarayıcı yapar (querySelectorAll DOM sırası verir).
  const tabIndex = Number.isFinite(parsed) ? parsed : 0;
  const tag = el.tagName.toLowerCase();
  const type = tag === "input" ? (el as HTMLInputElement).type : undefined;
  const styleHidden =
    (el as HTMLElement).offsetParent === null &&
    getComputedStyle(el).position !== "fixed" &&
    getComputedStyle(el).position !== "sticky";
  const closedDetails = el.closest("details:not([open])") !== null && tag !== "summary";
  return {
    tagName: tag,
    type,
    tabIndex,
    disabled: (el as HTMLButtonElement).disabled === true || el.getAttribute("aria-disabled") === "true",
    hidden: styleHidden || el.hidden || el.closest("[inert]") !== null || closedDetails,
    ariaHidden: el.closest('[aria-hidden="true"]') !== null,
  };
}

/** Kök içindeki sekme sırasına girebilen öğeler (DOM sırası). */
export function getTabbables(root: HTMLElement): HTMLElement[] {
  const all = Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR));
  // Tabindex'e göre pozitif değerler önce gelir (HTML kuralı), eşitlikte DOM sırası.
  const described = all.map((el, domIndex) => ({ el, domIndex, d: describeElement(el) }));
  const tabbable = described.filter((x) => isTabbable(x.d));
  tabbable.sort((a, b) => {
    const ta = a.d.tabIndex > 0 ? a.d.tabIndex : Number.MAX_SAFE_INTEGER;
    const tb = b.d.tabIndex > 0 ? b.d.tabIndex : Number.MAX_SAFE_INTEGER;
    return ta === tb ? a.domIndex - b.domIndex : ta - tb;
  });
  return tabbable.map((x) => x.el);
}

export interface FocusTrapOptions {
  /** Açılışta odaklanacak öğe; verilmezse ilk sekme hedefi, o da yoksa kök. */
  initial?: HTMLElement | null;
  /** Kapanışta odağı geri yüklemeyi kapat (ör. sayfa değişiyorsa). */
  restoreFocus?: boolean;
}

/**
 * Kök öğe için odak tuzağı kurar; dönen fonksiyon tuzağı kaldırır.
 * Etkinlik/temizlik React tarafında `useFocusTrap` ile yönetilir.
 */
export function installFocusTrap(root: HTMLElement, options: FocusTrapOptions = {}): () => void {
  const { initial = null, restoreFocus = true } = options;
  const previous = (typeof document !== "undefined" ? document.activeElement : null) as HTMLElement | null;

  const focusables = () => getTabbables(root);
  const focusInitial = () => {
    const target = initial ?? focusables()[0] ?? root;
    // Kabuk odaklanabilir değilse (tabindex yok) yine de odaklanabilsin diye -1 verilir.
    if (target === root && !root.hasAttribute("tabindex")) root.setAttribute("tabindex", "-1");
    target.focus({ preventScroll: true });
  };
  focusInitial();

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== "Tab") return;
    const list = focusables();
    const active = document.activeElement as HTMLElement | null;
    if (list.length === 0) {
      // Sekme hedefi yok: odak kabukta kalır, sayfa arkasına kaçmaz.
      event.stopPropagation();
      event.preventDefault();
      if (!root.hasAttribute("tabindex")) root.setAttribute("tabindex", "-1");
      root.focus({ preventScroll: true });
      return;
    }
    const currentIndex = active ? list.indexOf(active) : -1;
    if (currentIndex === -1) {
      // Odak diyalog dışında: geri getir.
      event.stopPropagation();
      event.preventDefault();
      (event.shiftKey ? list[list.length - 1] : list[0]).focus({ preventScroll: true });
      return;
    }
    const { next } = nextTabIndex(list.map((_, i) => i), currentIndex, event.shiftKey);
    if (next === -1) return;
    // İç içe diyaloglarda dış tuzağın da aynı Tab'ı işlemesini engelle.
    event.stopPropagation();
    event.preventDefault();
    list[next].focus({ preventScroll: true });
  };

  root.addEventListener("keydown", onKeyDown);
  return () => {
    root.removeEventListener("keydown", onKeyDown);
    if (restoreFocus && previous && previous.isConnected && typeof previous.focus === "function") {
      previous.focus({ preventScroll: true });
    }
  };
}
