"use client";

import { useEffect, useRef, useState } from "react";
import { apiFetch } from "@/lib/csrfClient";
import { useFocusTrap } from "@/lib/useFocusTrap";

export interface ImageExport {
  dataUrl: string;
  filename: string;
  sliceLabel: string;
}

/** Önizleme, indirme engellense bile görünür kalır; indirme doğrudan kullanıcı tıklamasındadır. */
export default function ExportImageDialog({ image, onClose }: { image: ImageExport; onClose: () => void }) {
  const dialogRef = useRef<HTMLElement>(null);
  useFocusTrap(dialogRef);

  const [url, setUrl] = useState("");
  const [requested, setRequested] = useState(false);
  const closeRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    let cancelled = false;
    let objectUrl = "";
    apiFetch(image.dataUrl).then((r) => r.blob()).then((blob) => {
      objectUrl = URL.createObjectURL(blob);
      if (!cancelled) setUrl(objectUrl);
      else URL.revokeObjectURL(objectUrl);
    }).catch(() => { if (!cancelled) setUrl(image.dataUrl); });
    closeRef.current?.focus();
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => { cancelled = true; if (objectUrl) URL.revokeObjectURL(objectUrl); window.removeEventListener("keydown", onKey); };
  }, [image.dataUrl, onClose]);

  return (
    <div role="presentation" className="fixed inset-0 z-[70] flex items-center justify-center bg-black/80 p-4 backdrop-blur-sm" onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <section data-help-id="png-onizleme" ref={dialogRef} tabIndex={-1} role="dialog" aria-modal="true" aria-labelledby="png-export-title" className="flex max-h-[90dvh] w-full max-w-xl flex-col overflow-hidden rounded-xl border border-[var(--t36)] bg-[var(--t06)] shadow-2xl">
        <header className="flex items-center justify-between border-b border-[var(--t30)] p-4">
          <div><h2 id="png-export-title" className="text-sm font-bold text-[var(--ac-cyan200)]">PNG görüntü önizlemesi</h2><p className="mt-1 text-xs text-[var(--sl400)]">{image.sliceLabel} · {image.filename}</p></div>
          <button ref={closeRef} type="button" aria-label="PNG önizlemesini kapat" onClick={onClose} className="rounded p-2 text-[var(--sl300)] hover:bg-white/10">✕</button>
        </header>
        <div className="min-h-0 flex-1 overflow-auto bg-black p-4">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={image.dataUrl} alt={image.sliceLabel} className="mx-auto max-h-[55dvh] max-w-full object-contain" />
        </div>
        <div className="space-y-3 border-t border-[var(--t30)] p-4">
          <div className="flex flex-wrap gap-2">
            <a data-help-id="png-indir" href={url || image.dataUrl} download={image.filename} onClick={() => setRequested(true)} className="rounded-lg bg-cyan-500 px-4 py-2 text-xs font-bold text-[var(--sl950)] hover:bg-cyan-400">PNG dosyasını indir</a>
            <a data-help-id="png-yeni-sekme" href={url || image.dataUrl} target="_blank" rel="noopener noreferrer" className="rounded-lg border border-[var(--sl600)] px-3 py-2 text-xs font-semibold text-[var(--sl200)] hover:bg-white/5">Görüntüyü yeni sekmede aç ↗</a>
          </div>
          <p role="status" className="text-[11px] leading-relaxed text-[var(--sl400)]">
            {requested ? "İndirme istendi. Dosya gelmediyse önizleme ortamı indirmeleri engelliyor olabilir: görüntüyü yeni sekmede açıp kaydedebilirsiniz." : "Görüntü hazır. Kaydetmek için indirme düğmesine tıklayın. Gömülü önizlemelerde tarayıcı izinleri indirmeyi kısıtlayabilir."}
          </p>
        </div>
      </section>
    </div>
  );
}
