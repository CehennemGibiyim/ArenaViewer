"use client";

/**
 * `HelpDock` — bağlamsal yardım panelinin **görüntüleyici dışındaki** sayfalardaki
 * taşıyıcısı.
 *
 * Neden ayrı bileşen: `HelpCenter` panelin kendisidir ve görüntüleyiciye sıkı
 * bağlı bir seçim (`primarySelection(araç, sekme)`) bekler. `/yonetim`,
 * `/tercihler`, `/yardim`, `/resimlianlatim` sayfalarında ölçüm aracı yoktur;
 * orada seçim **sayfa bağlamından** gelir (`helpDock.dockSelection`). Bu bileşen
 * yalnız açma/kapama durumunu ve düğmeyi yönetir — panelin kendisi tektir, iki
 * kopya yoktur.
 *
 * Dürüst sınırlar:
 *  - Panel **modal değildir** (`aria-modal` yok): sayfa kullanılabilir kalır.
 *  - `open` olmadan hiçbir şey basılmaz (sayfaların yerleşimini itmez).
 *  - Seçim yoksa panel "seçim yok" der; sahte bir "şu an seçili" bağı kurulmaz.
 */
import { useState } from "react";
import HelpCenter from "./HelpCenter";
import { usePathname } from "next/navigation";
import { DOCK_HINT, DOCK_TOGGLE_TESTID, dockSelection } from "@/lib/helpDock";

export default function HelpDock({ tabId = null }: { tabId?: string | null }) {
  const [open, setOpen] = useState(false);
  // `usePathname` alt yolu (basePath) içermez; yine de tek yerden normalize edilir.
  const pathname = usePathname();
  const selection = dockSelection(pathname, { tabId });

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-pressed={open}
        aria-controls="help-center"
        aria-label="Bağlamsal yardım panelini aç"
        title="Bağlamsal yardım: bu sayfadaki öğe ne yapar, kılavuzun hangi bölümüne bakmalı"
        data-testid={DOCK_TOGGLE_TESTID}
        data-help-id="yardim-dock"
        className={`rounded-md border px-2.5 py-1 text-[11px] font-bold ${open ? "border-cyan-400/70 bg-cyan-400/20 text-[var(--ac-cyan200)]" : "border-[var(--sl500)]/50 text-[var(--sl300)] hover:bg-[var(--sl500)]/10"}`}
      >?</button>
      <HelpCenter
        open={open}
        onClose={() => setOpen(false)}
        hint={DOCK_HINT}
        selection={selection}
      />
    </>
  );
}
