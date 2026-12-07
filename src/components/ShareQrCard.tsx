"use client";

import Image from "next/image";
import { useEffect, useState } from "react";
import { absoluteShareUrl, shareCodeLabel, shareQrPayload } from "@/lib/shareLink";

/**
 * Paylaşım bağlantısı için QR kartı (f-share). QR **yalnız bağlantıyı** taşır;
 * erişim kodu kareye gömülmez ve burada ayrı, uyarılı gösterilir. Kodla
 * bağlantıyı aynı kareye koymak iki faktörü tek faktöre indirirdi.
 *
 * `qrcode` yalnız gerektiğinde (dinamik import) yüklenir; URL dış servise
 * gönderilmez, görüntü tarayıcıda üretilir.
 */
export default function ShareQrCard({
  url, code, basePath, compact = false,
}: {
  url: string;
  code?: string | null;
  basePath?: string;
  compact?: boolean;
}) {
  const [qr, setQr] = useState("");
  const [error, setError] = useState("");
  const kod = shareCodeLabel(code);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const QR = (await import("qrcode")).default;
        const abs = absoluteShareUrl(window.location.origin, url, basePath ?? process.env.NEXT_PUBLIC_BASE_PATH ?? "");
        const png = await QR.toDataURL(shareQrPayload({ url: abs, code }), {
          margin: 1, width: compact ? 150 : 190, errorCorrectionLevel: "M",
        });
        if (!cancelled) setQr(png);
      } catch {
        if (!cancelled) setError("QR üretilemedi; bağlantı metni kullanılabilir.");
      }
    })();
    return () => { cancelled = true; };
  }, [url, code, basePath, compact]);

  return (
    <div className="flex items-start gap-3 rounded border border-[var(--t25)] p-2" data-testid="share-qr">
      {qr ? (
        <Image
          src={qr}
          alt="Paylaşım bağlantısı QR kodu"
          width={compact ? 100 : 110}
          height={compact ? 100 : 110}
          unoptimized
          className="shrink-0 rounded bg-white p-1"
        />
      ) : (
        <div className="flex h-[100px] w-[100px] shrink-0 items-center justify-center rounded bg-[var(--t10)] p-1 text-center text-[9.5px] text-[var(--sl500)]">
          {error || "QR hazırlanıyor…"}
        </div>
      )}
      <div className="min-w-0 space-y-1 text-[10.5px] leading-relaxed text-[var(--sl400)]">
        <div className="font-bold text-[var(--sl200)]">Telefonda açmak için QR</div>
        <div>QR yalnız bağlantıyı taşır; erişim kodu kareye <b>gömülmez</b>.</div>
        {kod && (
          <div className="rounded border border-amber-400/40 bg-amber-400/10 px-2 py-1">
            <div className="font-bold text-[var(--ac-amber200)]">Erişim kodu: <span className="font-mono text-sm">{kod}</span></div>
            <div className="text-[10px] text-[var(--ac-amber200)]/90">Kodu bağlantıdan <b>ayrı</b> kanaldan iletin; ikisini birlikte göndermek korumayı kaldırır.</div>
          </div>
        )}
        {!kod && <div>Kod verilmedi: bağlantıyı bilen herkes açar.</div>}
      </div>
    </div>
  );
}
