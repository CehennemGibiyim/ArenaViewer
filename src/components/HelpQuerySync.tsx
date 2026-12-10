"use client";

/**
 * `HelpQuerySync` — kılavuzdan gelen "bu adımı ekranda bul" isteğini okur.
 *
 * Akış: `/resimlianlatim` sayfasındaki bir adım, arayüzdeki karşılığını
 * `/?yardim=<çapa>` bağlantısıyla gösterir. Görüntüleyici açıldığında bu bileşen
 * parametreyi **bir kez** okur, üst bileşene iletir (panel açılır) ve adresten
 * temizler. Böylece:
 *  - sayfa yenilenince istek yeniden tetiklenmez (beklenmedik vurgu olmaz),
 *  - geri/ileri tuşu eski isteği diriltmez,
 *  - parametre okunamazsa hiçbir şey olmaz (uydurma vurgu yok).
 *
 * Neden ayrı bileşen: `Workstation` zaten büyük; `useSearchParams` çağrısı
 * Suspense sınırı gerektirdiği için onu buraya hapsetmek güvenli.
 */
import { useEffect } from "react";
import { useSearchParams } from "next/navigation";

/** Adresteki parametre adı (`/?yardim=<çapa>`). Tek yerde yazılıdır. */
export const HELP_QUERY_PARAM = "yardim";

export default function HelpQuerySync({ onRequest }: { onRequest: (anchor: string) => void }) {
  const params = useSearchParams();

  useEffect(() => {
    const anchor = params.get(HELP_QUERY_PARAM);
    if (!anchor) return;
    // Çapa biçimi `helpHighlight`teki güvenli kalıpla aynı: küçük harf, tire.
    if (!/^[a-z0-9-]{3,40}$/.test(anchor)) return;
    onRequest(anchor);
    // Adresi temizle: istek uygulandı, tekrar tetiklenmesin.
    try {
      const url = new URL(window.location.href);
      url.searchParams.delete(HELP_QUERY_PARAM);
      window.history.replaceState(null, "", url.toString());
    } catch {
      /* replaceState engellenirse istek yine uygulandı; sessiz geç. */
    }
  }, [params, onRequest]);

  return null;
}
