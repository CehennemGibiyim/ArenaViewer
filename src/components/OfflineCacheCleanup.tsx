"use client";

import { useEffect } from "react";
import { clearLegacyOfflineCaches } from "@/lib/offlineWorklist";

/** v1 kopyalarında serbest kimlik metni bulunabilir; cihaz açılınca temizle. */
export default function OfflineCacheCleanup() {
  useEffect(() => {
    try { clearLegacyOfflineCaches(window.localStorage); } catch { /* depolama kapalıysa otomatik temizlik mümkün değil */ }
  }, []);
  return null;
}
