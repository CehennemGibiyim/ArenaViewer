"use client";

import { type RefObject, useEffect } from "react";
import { installFocusTrap, type FocusTrapOptions } from "./focusTrap";

/**
 * Modal diyalog için odak tuzağı (i-a11y).
 *
 * Kullanım:
 *   const ref = useRef<HTMLDivElement>(null);
 *   useFocusTrap(ref);
 *   return <div ref={ref} role="dialog" aria-modal="true" aria-label="…">…</div>;
 *
 * Kapanışta odak, diyaloğu açan öğeye geri döner (`restoreFocus`). Escape
 * davranışı ayrı kalır (`useEscapeKey`), böylece geri alınamaz veri girişi
 * olan paneller kapatmayı kendi onayına bağlayabilir.
 */
export function useFocusTrap<T extends HTMLElement>(
  ref: RefObject<T | null>,
  active = true,
  options: FocusTrapOptions = {},
) {
  const { initial = null, restoreFocus = true } = options;

  useEffect(() => {
    if (!active) return;
    const element = ref.current;
    if (!element) return;
    return installFocusTrap(element, { initial, restoreFocus });
  }, [ref, active, initial, restoreFocus]);
}
