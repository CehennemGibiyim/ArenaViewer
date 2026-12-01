"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { apiFetch } from "@/lib/csrfClient";
import { SHARE_ACCESS_CODE_LENGTH } from "@/lib/shareAccess";

/**
 * Kodlu paylaşım bağlantısı için açma ekranı (f-share).
 *
 * Yük (hasta/rapor/görüntü) bu ekranda **hiç** gönderilmez; sayfa yalnız token'ı
 * bilir. Kod doğrulanınca sunucu HttpOnly çerez yazar ve sayfa yenilenir.
 *
 * Erişilebilirlik: etiketli tek alan, `inputMode=numeric`, `autoComplete=one-time-code`,
 * hata `role="alert"` ile duyurulur; odak hata sonrası alanda kalır.
 */
export default function ShareUnlock({ token }: { token: string }) {
  const router = useRouter();
  const inputRef = useRef<HTMLInputElement>(null);
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [remaining, setRemaining] = useState<number | null>(null);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setError("");
    setBusy(true);
    try {
      const r = await apiFetch(`/api/shares/${token}/unlock`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code }),
      });
      const d = (await r.json().catch(() => ({}))) as { ok?: boolean; error?: string; remaining?: number };
      if (!r.ok || !d.ok) {
        setError(d.error || `Doğrulanamadı (HTTP ${r.status})`);
        setRemaining(typeof d.remaining === "number" ? d.remaining : null);
        setCode("");
        inputRef.current?.focus();
        return;
      }
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Bağlantı hatası");
      inputRef.current?.focus();
    } finally {
      setBusy(false);
    }
  };

  return (
    <main className="flex min-h-dvh items-center justify-center bg-[var(--t05)] p-4 text-[var(--sl200)]">
      <div className="w-full max-w-sm rounded-xl border border-[var(--t34)] bg-[var(--t07)] p-5 shadow-2xl">
        <h1 className="text-sm font-bold text-[var(--sl100)]">Korumalı paylaşım</h1>
        <p className="mt-1.5 text-[11.5px] leading-relaxed text-[var(--sl400)]">
          Bu bağlantıyı açmak için gönderenin ilettiği {SHARE_ACCESS_CODE_LENGTH} haneli erişim kodunu girin.
          Kod yalnız doğrulama için kullanılır; sunucuda düz metin olarak saklanmaz.
        </p>

        <form className="mt-3 space-y-2" onSubmit={submit}>
          <label className="block text-[11px] font-semibold text-[var(--sl300)]" htmlFor="share-access-code">
            Erişim kodu
          </label>
          <input
            ref={inputRef}
            id="share-access-code"
            name="code"
            type="text"
            inputMode="numeric"
            autoComplete="one-time-code"
            pattern="[0-9]*"
            maxLength={SHARE_ACCESS_CODE_LENGTH}
            value={code}
            onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, SHARE_ACCESS_CODE_LENGTH))}
            aria-describedby={error ? "share-access-error" : undefined}
            aria-invalid={error ? true : undefined}
            required
            className="w-full rounded border border-[var(--t39)] bg-[var(--t10)] px-2 py-1.5 font-mono text-base tracking-[0.4em] text-[var(--sl100)]"
          />
          {error && (
            <p id="share-access-error" role="alert" className="text-[11px] font-semibold text-[var(--ac-rose300)]">
              {error}
              {remaining !== null && remaining > 0 && <span className="ml-1 font-normal">Kalan deneme: {remaining}.</span>}
            </p>
          )}
          <button
            type="submit"
            disabled={busy || code.length !== SHARE_ACCESS_CODE_LENGTH}
            className="w-full cursor-pointer rounded bg-cyan-500 px-3 py-1.5 text-xs font-bold text-[var(--sl950)] hover:bg-cyan-400 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {busy ? "Doğrulanıyor…" : "Bağlantıyı aç"}
          </button>
        </form>

        <p className="mt-3 border-t border-[var(--t25)] pt-2 text-[10px] leading-relaxed text-[var(--sl500)]">
          Erişim denemeleri denetim kaydına yazılır. Bu sayfa tanı amaçlı değildir; içerik paylaşan
          hekimin onayıyla ve süreli olarak sunulur.
        </p>
      </div>
    </main>
  );
}
