"use client";

/**
 * E-posta ile parola sıfırlama talebi (w-auth).
 *
 * Sunucu numaralandırmayı engellemek için her durumda **aynı** mesajı döner;
 * SMTP yapılandırılmadıysa "gönderildi" denmez, yönetici bağlantısı önerilir.
 * Bu form hasta/çalışma bilgisi göndermez — yalnız e-posta adresi.
 */
import { useState } from "react";
import Link from "next/link";
import { apiFetch } from "@/lib/csrfClient";

export default function ResetRequestForm() {
  const [email, setEmail] = useState("");
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState(false);
  const [level, setLevel] = useState<"bilgi" | "hata">("bilgi");

  const submit = async () => {
    if (busy) return;
    setBusy(true);
    setMsg("");
    try {
      const r = await apiFetch("/api/auth/password-reset/request", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email }),
      });
      const d = (await r.json().catch(() => ({}))) as { message?: string; error?: string };
      setLevel(r.ok || r.status === 429 || r.status === 503 || r.status === 502 ? "bilgi" : "hata");
      setMsg(d.message ?? d.error ?? `Sunucu yanıtı (${r.status})`);
    } catch {
      setLevel("hata");
      setMsg("Sunucuya ulaşılamadı; daha sonra tekrar deneyin.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mt-4 space-y-3">
      <p className="text-[11px] leading-relaxed text-[var(--sl400)]">
        Kurumsal e-posta adresinizi girin. Adres bir hesaba kayıtlıysa tek kullanımlık bağlantı gönderilir
        (30 dakika, yalnız bir kez). Hesap güvenliği için yanıt, adresin kayıtlı olup olmadığını söylemez.
      </p>
      <label className="block text-xs font-bold uppercase tracking-widest text-[var(--sl400)]" htmlFor="reset-email">E-posta</label>
      <input
        id="reset-email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="email"
        placeholder="ad.soyad@kurum.gov.tr"
        className="w-full rounded-lg border border-[var(--t39)] bg-[var(--t45)] px-3 py-2 text-sm text-[var(--sl100)] outline-none focus:border-cyan-400"
      />
      <button
        type="button" onClick={() => void submit()} disabled={busy || !email.trim()}
        className="w-full rounded-lg bg-cyan-500 px-3 py-2 text-sm font-black text-[var(--sl950)] hover:bg-cyan-400 disabled:cursor-not-allowed disabled:opacity-40"
      >{busy ? "Gönderiliyor…" : "Sıfırlama bağlantısı gönder"}</button>
      {msg && (
        <p role={level === "hata" ? "alert" : "status"} className={`rounded-lg border px-3 py-2 text-[11.5px] ${level === "hata" ? "border-rose-400/40 bg-rose-400/10 text-[var(--ac-rose300)]" : "border-cyan-400/40 bg-cyan-400/10 text-[var(--ac-cyan200)]"}`}>
          {msg}
        </p>
      )}
      <p className="text-[10.5px] leading-relaxed text-[var(--sl500)]">
        E-posta gönderimi kapalıysa (SMTP tanımlı değil) yöneticiniz Yönetim → Kullanıcılar&apos;dan tek kullanımlık
        bağlantı üretebilir. Bu sayfa hiçbir koşulda &quot;gönderildi&quot; diye yalan söylemez.
      </p>
      <Link href="/giris" className="block text-center text-[11px] text-[var(--ac-cyan500)] hover:underline">← Girişe dön</Link>
    </div>
  );
}
