"use client";

/**
 * Bağlamsal yardım paneli (`help-center-live`).
 *
 * Araç çubuğundaki `?` düğmesi bu paneli açar; kullanıcı **ekranın kendisinden**
 * bir kayıt seçer ve kılavuzun ilgili bölümüne/adımına gider. Panel sunucuya
 * bağlanmaz (statik demoda da çalışır) ve hasta verisi göstermez.
 *
 * Odağı çalan bir "tur" (tour) DEĞİLDİR: açıkken arkadaki görüntüleyici
 * kullanılabilir kalır; yalnız ilk odağı arama alanına taşır. Bu yüzden modal
 * (aria-modal) olarak işaretlenmez — yan panel gibi davranır.
 */
import Link from "next/link";
import { useEffect, useMemo, useRef, useState } from "react";
import { useEscapeKey } from "@/lib/useEscapeKey";
import {
  HELP_AREAS, HELP_AREA_LABELS, HELP_ENTRIES, HELP_PANEL_TEXT,
  helpEntryHref, helpSection, helpStepHref, searchHelp, type HelpArea,
} from "@/lib/helpCenter";

const AREA_TONE: Record<HelpArea, string> = {
  file: "border-cyan-400/40 text-[var(--ac-cyan200)]",
  view: "border-sky-400/40 text-sky-200",
  measure: "border-emerald-400/40 text-[var(--ac-emerald200)]",
  ai: "border-violet-400/40 text-[var(--ac-violet200)]",
  report: "border-amber-400/40 text-[var(--ac-amber200)]",
  export: "border-teal-400/40 text-teal-200",
  settings: "border-[var(--sl500)]/50 text-[var(--sl200)]",
  system: "border-rose-400/40 text-[var(--ac-rose200)]",
};

export default function HelpCenter({
  open, onClose, hint = "", initialQuery = "",
}: {
  open: boolean;
  onClose: () => void;
  /** Açık olan öğenin ipucu metni — eşleşen kayıt öne alınır. */
  hint?: string;
  initialQuery?: string;
}) {
  const [query, setQuery] = useState(initialQuery);
  const [area, setArea] = useState<HelpArea | "all">("all");
  const inputRef = useRef<HTMLInputElement>(null);
  const base = process.env.NEXT_PUBLIC_BASE_PATH ?? "";

  useEscapeKey(onClose, open);

  useEffect(() => {
    if (open) inputRef.current?.focus({ preventScroll: true });
  }, [open]);

  const hits = useMemo(() => searchHelp({ query, area, hint }), [query, area, hint]);
  // Kaydın bağlandığı kılavuz bölümü gerçekten yoksa panel bunu **söyler**;
  // sessizce kılavuz köküne düşüp "hedef var" izlenimi vermez.
  const missingSections = useMemo(() => HELP_ENTRIES.filter((e) => !helpSection(e.target.section)).length, []);

  if (!open) return null;

  return (
    <aside
      role="complementary"
      aria-label={HELP_PANEL_TEXT.title}
      data-testid="help-center"
      className="fixed bottom-2 right-2 z-40 flex max-h-[72vh] w-[min(26rem,92vw)] flex-col overflow-hidden rounded-xl border border-cyan-400/40 bg-[var(--t05)]/97 text-xs text-[var(--sl200)] shadow-2xl backdrop-blur print:hidden"
    >
      <div className="flex items-start justify-between gap-2 border-b border-[var(--t25)] px-3 py-2">
        <div>
          <div className="text-[12.5px] font-black text-[var(--sl100)]">{HELP_PANEL_TEXT.title}</div>
          <div className="mt-0.5 text-[10.5px] leading-snug text-[var(--sl500)]">
            {HELP_ENTRIES.length} kayıt · kılavuzla aynı kaynak
          </div>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Bağlamsal yardımı kapat"
          className="cursor-pointer rounded border border-[var(--t39)] px-2 py-0.5 text-[11px] font-bold text-[var(--sl300)] hover:bg-[var(--t26)]"
        >✕</button>
      </div>

      <div className="border-b border-[var(--t25)] px-3 py-2">
        <input
          ref={inputRef}
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={HELP_PANEL_TEXT.search}
          aria-label={HELP_PANEL_TEXT.search}
          className="w-full rounded-md border border-[var(--t30)] bg-[var(--t10)] px-2 py-1.5 text-[11.5px] text-[var(--sl200)] placeholder:text-[var(--sl600)] focus:border-cyan-400/60 focus:outline-none"
        />
        <div className="mt-1.5 flex flex-wrap gap-1" role="group" aria-label="Yardım alanı süzgeci">
          <button
            type="button"
            onClick={() => setArea("all")}
            aria-pressed={area === "all"}
            className={`cursor-pointer rounded-full border px-2 py-0.5 text-[10px] font-bold ${area === "all" ? "border-cyan-400/60 bg-cyan-400/15 text-[var(--ac-cyan200)]" : "border-[var(--t30)] text-[var(--sl400)] hover:bg-[var(--t15)]"}`}
          >Tümü ({HELP_ENTRIES.length})</button>
          {HELP_AREAS.map((a) => {
            const n = HELP_ENTRIES.filter((e) => e.area === a).length;
            return (
              <button
                key={a}
                type="button"
                onClick={() => setArea(a)}
                aria-pressed={area === a}
                className={`cursor-pointer rounded-full border px-2 py-0.5 text-[10px] font-bold ${area === a ? "border-cyan-400/60 bg-cyan-400/15 text-[var(--ac-cyan200)]" : "border-[var(--t30)] text-[var(--sl400)] hover:bg-[var(--t15)]"}`}
              >{HELP_AREA_LABELS[a]} ({n})</button>
            );
          })}
        </div>
        {hint && (
          <p className="mt-1.5 rounded border border-[var(--t30)] bg-[var(--t08)] px-2 py-1 text-[10.5px] text-[var(--sl400)]">
            Ekrandaki öğeye göre: <span className="text-[var(--sl200)]">eşleşen kayıt öne alındı</span> — tüm kayıtlar listelenir.
          </p>
        )}
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-2 py-2">
        {hits.length === 0 && (
          <p className="rounded border border-amber-400/40 bg-amber-400/10 px-2 py-2 text-[11px] leading-relaxed text-[var(--ac-amber200)]" role="status">
            {HELP_PANEL_TEXT.empty}{" "}
            <Link href={`${base}/yardim`} className="font-bold text-[var(--ac-cyan300)] underline">Yardım / S.S.S. →</Link>
          </p>
        )}
        <ul className="flex flex-col gap-1.5">
          {hits.map(({ entry, hintMatch }) => (
            <li key={entry.id}>
              <article
                id={`help-kayit-${entry.id}`}
                aria-labelledby={`help-baslik-${entry.id}`}
                className={`rounded-lg border bg-[var(--t08)] p-2 ${hintMatch ? "border-cyan-400/60 ring-1 ring-cyan-400/30" : "border-[var(--t30)]"}`}
              >
                <div className="flex items-start justify-between gap-2">
                  <h3 id={`help-baslik-${entry.id}`} className="text-[11.5px] font-bold text-[var(--sl100)]">{entry.title}</h3>
                  <span className={`shrink-0 rounded-full border px-1.5 py-0.5 text-[9px] font-bold ${AREA_TONE[entry.area]}`}>
                    {HELP_AREA_LABELS[entry.area]}
                  </span>
                </div>
                <p className="mt-1 text-[10.8px] leading-relaxed text-[var(--sl300)]">{entry.summary}</p>
                <p className="mt-1 text-[10.3px] leading-relaxed text-[var(--sl500)]">
                  <span className="font-semibold text-[var(--sl400)]">Ne zaman: </span>{entry.when}
                </p>
                <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                  <Link
                    href={helpStepHref(entry.id, base)}
                    prefetch={false}
                    className="rounded border border-cyan-400/50 bg-cyan-500/10 px-2 py-0.5 text-[10px] font-bold text-[var(--ac-cyan200)] hover:bg-cyan-500/20"
                  >{HELP_PANEL_TEXT.openGuide} →</Link>
                  {entry.target.menu && (
                    <span className="rounded border border-[var(--sl500)]/40 px-2 py-0.5 text-[10px] text-[var(--sl400)]" title="docs/MENU_KILAVUZU.md içindeki bölge">
                      {entry.target.menu}
                    </span>
                  )}
                  {entry.source && (
                    <code className="rounded bg-[var(--t12)] px-1 py-0.5 font-mono text-[9.5px] text-[var(--sl400)]">{entry.source}</code>
                  )}
                </div>
              </article>
            </li>
          ))}
        </ul>
      </div>

      <div className="border-t border-[var(--t25)] px-3 py-1.5 text-[10px] text-[var(--sl500)]">
        <Link href={`${base}/yardim`} prefetch={false} className="font-bold text-[var(--ac-cyan400)] hover:underline">{HELP_PANEL_TEXT.openMenu === "Menü kılavuzu" ? "Yardım / S.S.S." : "Yardım"} →</Link>
        <span className="mx-1">·</span>
        <Link href={`${base}/resimlianlatim`} prefetch={false} className="text-[var(--ac-cyan400)] hover:underline">Resimli anlatım</Link>
        {missingSections > 0 && <span className="ml-1 text-[var(--ac-amber300)]">({missingSections} kayıt hedefsiz)</span>}
      </div>
    </aside>
  );
}
