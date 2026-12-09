"use client";

import { useEffect } from "react";
import { applyDisplayScale, applyTheme, readStoredDisplay } from "@/lib/prefsStore";
import { apiFetch } from "@/lib/csrfClient";
import { normalizeContrastScale, normalizeFontScale } from "@/lib/displayScale";
import { isThemeChoice } from "@/lib/displayPolicy";

/**
 * i-mobile: bölgesel yazı tipi/kontrast ölçeğini tüm sayfalarda uygular.
 *
 * Ölçek tercihi cihazda (`atik-font-scale` / `atik-contrast`, ayrıca `atik-prefs`
 * kaydı) tutulur. Kök `<html>` nitelikleri globals.css kurallarını devreye alır;
 * görüntü tuvali kendi piksel ölçüsünde kaldığı için ölçüm etkilenmez.
 * Depolama kapalıysa hiçbir şey uygulanmaz (varsayım üretilmez).
 */
export default function DisplayScaleInit() {
  useEffect(() => {
    // 1) Cihaz kopyası: ilk boyamada titreme olmasın.
    const stored = readStoredDisplay();
    applyDisplayScale(stored.fontScale, stored.contrast);
    // 2) Hesap + kurum politikası (f-prefs): küçük uç yalnız üç değer döner.
    //    Başarısız olursa cihaz kopyası geçerli kalır (sessiz varsayım üretilmez).
    let alive = true;
    apiFetch("/api/profile/display")
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { values?: { theme?: string; fontScale?: unknown; contrast?: unknown } } | null) => {
        if (!alive || !d?.values) return;
        if (isThemeChoice(d.values.theme)) applyTheme(d.values.theme);
        applyDisplayScale(normalizeFontScale(d.values.fontScale), normalizeContrastScale(d.values.contrast));
      })
      .catch(() => { /* oturum yok / çevrimdışı: cihaz kopyası geçerli */ });
    return () => { alive = false; };
  }, []);
  return null;
}
