"use client";

/**
 * Parola sıfırlama formu.
 *
 * Jeton durumu sunucudan sorulur (`/api/auth/password-reset/check`); geçersizse
 * form gösterilmez. Parola politikası sunucuda uygulanır, istemci yalnız ipucu
 * verir. Başarıda oturumlar iptal edildiği için kullanıcı yeniden giriş yapar.
 */
import { useEffect, useState } from "react";
import Link from "next/link";
import { apiFetch } from "@/lib/csrfClient";
import ResetRequestForm from "@/components/ResetRequestForm";

export default function PasswordResetForm({ token }: { token: string }) {
  // Başlangıç durumu jetonun varlığından **senkron** türetilir; effect içinde
  // senkron setState çağrısı yapılmaz (react-hooks/set-state-in-effect).
  const [state, setState] = useState<"kontrol" | "gecerli" | "gecersiz">(() => (token ? "kontrol" : "gecersiz"));
  const [reason, setReason] = useState(() => (token ? "" : "Bağlantıda jeton yok. Yöneticinizden tek kullanımlık sıfırlama bağlantısı isteyin."));
  const [password, setPassword] = useState("");
  const [again, setAgain] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [done, setDone] = useState(false);

  useEffect(() => {
    if (!token) return;
    let live = true;
    void (async () => {
      try {
        const r = await fetch(`/api/auth/password-reset/check?token=${encodeURIComponent(token)}`, { credentials: "same-origin" });
        const d = (await r.json().catch(() => ({}))) as { valid?: boolean; reason?: string };
        if (!live) return;
        setState(d.valid ? "gecerli" : "gecersiz");
        setReason(d.valid ? "" : d.reason ?? "Bağlantı geçersiz.");
      } catch {
        if (live) { setState("gecersiz"); setReason("Sunucuya ulaşılamadı."); }
      }
    })();
    return () => { live = false; };
  }, [token]);

  const submit = async () => {
    if (busy) return;
    setError("");
    if (password !== again) { setError("Parolalar eşleşmiyor."); return; }
    setBusy(true);
    try {
      const r = await apiFetch("/api/auth/password-reset/confirm", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token, password }),
      });
      const d = (await r.json().catch(() => ({}))) as { ok?: boolean; error?: string };
      if (!r.ok || !d.ok) throw new Error(d.error ?? `Sunucu hatası (${r.status})`);
      setDone(true);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Parola değiştirilemedi");
    } finally {
      setBusy(false);
    }
  };

  // Jeton yoksa: kendi kendine e-posta talebi (SMTP varsa), yoksa dürüst yönlendirme.
  if (!token) return <ResetRequestForm />;

  if (state === "kontrol") return <p className="mt-4 text-xs text-[var(--sl400)]">Bağlantı denetleniyor…</p>;

  if (done) {
    return (
      <div className="mt-4 space-y-3">
        <p role="status" className="rounded-lg border border-emerald-400/40 bg-emerald-400/10 px-3 py-2 text-[11.5px] text-[var(--ac-emerald300)]">
          ✓ Parola değiştirildi. Güvenlik için tüm açık oturumlar kapatıldı.
        </p>
        <Link href="/giris" className="block w-full rounded-lg bg-cyan-500 px-3 py-2 text-center text-sm font-black text-[var(--sl950)] hover:bg-cyan-400">Girişe dön</Link>
      </div>
    );
  }

  if (state === "gecersiz") {
    return (
      <div className="mt-4 space-y-3">
        <p role="alert" className="rounded-lg border border-rose-400/40 bg-rose-400/10 px-3 py-2 text-[11.5px] text-[var(--ac-rose300)]">{reason}</p>
        <p className="text-[11px] leading-relaxed text-[var(--sl500)]">
          Kurumsal SSO etkinse parolanızı sağlayıcıdan yönetebilirsiniz; aksi halde yöneticiden yeni bağlantı isteyin.
        </p>
        <Link href="/giris" className="block text-center text-[11px] text-[var(--ac-cyan300)] hover:underline">← Girişe dön</Link>
      </div>
    );
  }

  return (
    <div className="mt-4 space-y-3">
      <p className="text-[11px] leading-relaxed text-[var(--sl400)]">
        En az 12 karakter, üç karakter sınıfı; kullanıcı adınızı içeremez. Bağlantı tek kullanımlık ve 30 dakika geçerlidir.
      </p>
      <label className="block text-xs font-bold uppercase tracking-widest text-[var(--sl400)]" htmlFor="new-password">Yeni parola</label>
      <input
        id="new-password" type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="new-password"
        className="w-full rounded-lg border border-[var(--t39)] bg-[var(--t45)] px-3 py-2 text-sm text-[var(--sl100)] outline-none focus:border-cyan-400"
      />
      <label className="block text-xs font-bold uppercase tracking-widest text-[var(--sl400)]" htmlFor="new-password2">Yeni parola (tekrar)</label>
      <input
        id="new-password2" type="password" value={again} onChange={(e) => setAgain(e.target.value)} autoComplete="new-password"
        className="w-full rounded-lg border border-[var(--t39)] bg-[var(--t45)] px-3 py-2 text-sm text-[var(--sl100)] outline-none focus:border-cyan-400"
      />
      {error && <p role="alert" className="text-xs text-[var(--ac-rose300)]">{error}</p>}
      <button
        type="button" onClick={() => void submit()} disabled={busy || !password || !again}
        className="w-full rounded-lg bg-cyan-500 px-3 py-2 text-sm font-black text-[var(--sl950)] hover:bg-cyan-400 disabled:cursor-not-allowed disabled:opacity-40"
      >{busy ? "Kaydediliyor…" : "Parolayı değiştir"}</button>
      <Link href="/giris" className="block text-center text-[11px] text-[var(--ac-cyan500)] hover:underline">← Girişe dön</Link>
    </div>
  );
}
