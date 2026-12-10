"use client";

/**
 * i-mobile: kaydırmalı ızgara düzeni seçici.
 *
 * Eski `<select>` dar ekranda 8 seçeneği gizli bir açılır listede tutuyordu;
 * dokunmatik cihazda panel düzenini değiştirmek iki dokunuş + sistem menüsü
 * gerektiriyordu. Bu seçici seçenekleri **görünür** düğmeler olarak yatay
 * kaydırır (scroll-snap), her düğme en az 36 px dokunma hedefidir ve
 * `role="radiogroup"` + ok tuşlarıyla klavyeden de kullanılabilir.
 * `prefers-reduced-motion` globals.css'te kaydırma animasyonunu kapatır.
 */
import { useRef } from "react";
import type { LayoutPref } from "@/lib/prefs";
import { LAYOUT_PICKER_LABEL, layoutOptions, nextLayout, type LayoutOption } from "@/lib/layoutPicker";

interface Props {
  value: LayoutPref;
  onChange: (value: LayoutPref) => void;
  /** Ek sınıflar (üst çubukta daraltmak için). */
  className?: string;
  /** Yalnız simge göster (üst çubuk); panelde etiket de görünür. */
  iconOnly?: boolean;
  /** Bağlamsal yardım çapası (`data-help-id`) — "Ekranda göster" bu öğeyi bulur. */
  helpId?: string;
}

/** Düğme içindeki minik ızgara simgesi (satır × sütun kareleri). */
function Glyph({ option }: { option: LayoutOption }) {
  return (
    <span
      aria-hidden="true"
      className="grid gap-[2px]"
      style={{ gridTemplateColumns: `repeat(${option.cols}, 5px)`, gridTemplateRows: `repeat(${option.rows}, 5px)` }}
    >
      {Array.from({ length: option.cells }, (_, i) => (
        <span key={i} className="block rounded-[1px] border border-current" />
      ))}
    </span>
  );
}

export default function LayoutPicker({ value, onChange, className = "", iconOnly = false, helpId }: Props) {
  const ref = useRef<HTMLDivElement>(null);
  const options = layoutOptions();

  /** Ok tuşları: seçimi kaydırır ve odağı yeni düğmeye taşır. */
  const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const map: Record<string, number> = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 };
    let delta = map[e.key];
    if (e.key === "Home") delta = -999;
    else if (e.key === "End") delta = 999;
    if (delta === undefined) return;
    e.preventDefault();
    const target = nextLayout(value, Math.sign(delta) * Math.min(Math.abs(delta), options.length));
    onChange(target);
    const idx = options.findIndex((o) => o.value === target);
    const btn = ref.current?.querySelectorAll<HTMLButtonElement>("[role=radio]")[idx];
    btn?.focus();
  };

  return (
    <div
      ref={ref}
      role="radiogroup"
      aria-label={LAYOUT_PICKER_LABEL}
      data-layout-picker=""
      data-help-id={helpId}
      onKeyDown={onKeyDown}
      className={`flex snap-x snap-mandatory items-center gap-1 overflow-x-auto overscroll-x-contain pb-0.5 ${className}`}
    >
      {options.map((o) => {
        const on = o.value === value;
        return (
          <button
            key={o.value}
            type="button"
            role="radio"
            aria-checked={on}
            aria-label={o.title}
            title={o.title}
            tabIndex={on ? 0 : -1}
            onClick={() => onChange(o.value)}
            className={`flex min-h-9 min-w-11 shrink-0 snap-start cursor-pointer items-center justify-center gap-1 rounded-md border px-1.5 py-1 text-[10px] font-bold transition-colors ${
              on
                ? "border-[var(--ac-cyan300)] bg-[var(--ac-cyan300)]/15 text-[var(--ac-cyan300)]"
                : "border-[var(--t30)] bg-[var(--t10)] text-[var(--sl400)] hover:bg-[var(--t17)] hover:text-[var(--sl200)]"
            }`}
          >
            <Glyph option={o} />
            {!iconOnly && <span className="tabular-nums">{o.label}</span>}
          </button>
        );
      })}
    </div>
  );
}
