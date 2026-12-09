"use client";

import { useEffect } from "react";
import { applyDisplayScale, readStoredDisplay } from "@/lib/prefsStore";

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
    const { fontScale, contrast } = readStoredDisplay();
    applyDisplayScale(fontScale, contrast);
  }, []);
  return null;
}
