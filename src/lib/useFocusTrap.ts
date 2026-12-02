"use client";

import { type RefObject, useEffect } from "react";
import { installFocusTrap, type FocusTrapOptions } from "./focusTrap";

/**
 * Arka planı `inert` yapma (i-a11y).
 *
 * Neden: odak tuzağı Tab'ı diyalog içinde tutar, ama ekran okuyucu sanal
 * imleci (NVDA/VoiceOver) tuzaktan etkilenmez — kullanıcı kapalı panelin
 * arkasındaki içeriği okuyup düğmelerine ulaşabilirdi. `inert` (desteklemeyen
 * tarayıcılarda `aria-hidden="true"`) arka planı gerçekten etkisizleştirir.
 *
 * Kurallar:
 *  - diyaloğun **kendisi ve içeriği** dokunulmaz kalır;
 *  - ata zinciri korunur (yalnız kardeş dallar etkisizleşir);
 *  - iç içe diyaloglar: dış diyalog açıkken iç diyalog açılırsa yeniden
 *    hesaplanır, kapanınca dış diyalog yeniden korunur (sayaç/derinlik yok,
 *    küme tabanlı — sıra önemli değil);
 *  - `script/style/link/meta` etiketlerine dokunulmaz (sayfa kaynakları);
 *  - kapanışta önceki değerler **aynen** geri yazılır (başka bir katmanın
 *    `inert`/`aria-hidden` değerini ezmeyiz).
 */
const openDialogs = new Set<HTMLElement>();
const touched = new Map<HTMLElement, { inert: boolean; ariaHidden: string | null }>();

/** Etkisizleştirilmeyecek etiketler (sayfa kaynakları ve zaten görünmez düğümler). */
export const INERT_SKIP_TAGS: readonly string[] = ["SCRIPT", "STYLE", "LINK", "META", "NOSCRIPT", "TITLE", "TEMPLATE"];

function restoreBackground(): void {
  for (const [el, prev] of touched) {
    el.inert = prev.inert;
    if (prev.ariaHidden === null) el.removeAttribute("aria-hidden");
    else el.setAttribute("aria-hidden", prev.ariaHidden);
  }
  touched.clear();
}

/** Açık diyaloglara göre arka planı yeniden hesaplar (idempotent). */
function recomputeBackground(): void {
  restoreBackground();
  if (typeof document === "undefined" || !document.body || openDialogs.size === 0) return;

  const protectedChain = new Set<HTMLElement>();
  for (const dlg of openDialogs) {
    let node: HTMLElement | null = dlg;
    while (node) {
      protectedChain.add(node);
      node = node.parentElement;
    }
  }

  const walk = (parent: HTMLElement) => {
    for (const child of Array.from(parent.children)) {
      if (!(child instanceof HTMLElement) || INERT_SKIP_TAGS.includes(child.tagName)) continue;
      // Diyalog alt ağacı erişilebilir kalır (iç içe diyaloglar dahil).
      if (openDialogs.has(child)) continue;
      if (protectedChain.has(child)) {
        walk(child);
        continue;
      }
      touched.set(child, { inert: child.inert, ariaHidden: child.getAttribute("aria-hidden") });
      child.inert = true;
      child.setAttribute("aria-hidden", "true");
    }
  };
  walk(document.body);
}

/** Diyaloğu "açık" olarak işaretler; dönen fonksiyon kapanışta temizler. */
export function registerDialog(element: HTMLElement): () => void {
  openDialogs.add(element);
  recomputeBackground();
  return () => {
    openDialogs.delete(element);
    recomputeBackground();
  };
}

/** Test/telemetri: açık diyalog sayısı (arayüzde gösterilmez). */
export function openDialogCount(): number {
  return openDialogs.size;
}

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
    const releaseTrap = installFocusTrap(element, { initial, restoreFocus });
    // Arka plan etkisizleştirme, tuzağın kendisinden bağımsız yaşam döngüsüne sahip.
    const releaseInert = registerDialog(element);
    return () => {
      releaseInert();
      releaseTrap();
    };
  }, [ref, active, initial, restoreFocus]);
}
