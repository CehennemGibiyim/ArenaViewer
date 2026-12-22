"use client";

import { useState, type FormEvent } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { apiFetch } from "@/lib/csrfClient";
import { returnPathOr } from "@/lib/returnPath";

export interface LoginMode {
  accessEnabled: boolean;
  authRequired: boolean;
  /** Kurumsal dizin (LDAP/AD) tanımlı mı? Yalnız ipucu metnini etkiler. */
  ldapEnabled?: boolean;
  /** Kurumsal SSO (OIDC) durumu. Sahte sağlayıcı oturum AÇMAZ; buton gizlenir. */
  sso?: { available: boolean; reason: string; misconfigured?: boolean };
  /** Kurumsal SAML 2.0 kimlik sağlayıcısı durumu (OIDC'den bağımsız). */
  saml?: { available: boolean; reason: string; label?: string };
}

/**
 * Giriş formu.
 *
 * - authRequired (AUTH_MODE=hesap): kullanıcı adı + parola zorunlu; hesapta MFA açıksa
 *   ikinci adımda kod istenir. ACCESS_TOKEN tanımlıysa kapı anahtarı da istenir.
 * - Demo modunda: yalnız ACCESS_TOKEN alanı (tanımlıysa); hiçbiri yoksa “Devam”.
 */
export default function LoginForm({ mode }: { mode: LoginMode }) {
  const router = useRouter();
  const sp = useSearchParams();
  // Dönüş yolu **tek kuraldan** geçer (`src/lib/returnPath.ts`): `/\evil.example`
  // gibi tek eğik çizgiyle başlayıp başka kökene çözümlenen yollar reddedilir
  // (açık yönlendirme). Eski `startsWith("/")` kontrolü bunu kaçırıyordu.
  const next = returnPathOr(sp.get("next"));

  const [token, setToken] = useState("");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [needsTotp, setNeedsTotp] = useState(false);
  const [totpMissing, setTotpMissing] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  // SSO callback dönüşleri: hata kodu → kullanıcıya açık mesaj (sır yok).
  const samlCode = sp.get("saml_error");
  const samlMsg =
    samlCode === "yapilandirma" ? "SAML yapılandırılmadı. Yerel hesabınızla giriş yapın."
      : samlCode === "dogrulama" ? "SAML yanıtı doğrulanamadı (imza/koşul/audience). Yeniden deneyin; sürerse yöneticiye bildirin."
        : samlCode === "durum" ? "SAML oturum durumu geçersiz veya süresi doldu (10 dk). Girişi yeniden başlatın."
          : samlCode === "yeniden" ? "Bu yanıt daha önce kullanılmış (tekrar oynatma engellendi). Yeni giriş başlatın."
            : samlCode === "hesap" ? "SAML kimliği yerel bir hesapla eşleşmedi. Hesabın yönetici tarafından açılmış olması gerekir."
              : samlCode === "mfa_gerekli" ? "Bu hesap iki adımlı doğrulama istiyor; SAML akışında kod sorulamaz. Yerel hesapla girin."
                : samlCode === "oturum" ? "Oturum kurulamadı (imzalama anahtarı tanımsız olabilir). Yöneticiye bildirin."
                  : samlCode ? "SAML girişi tamamlanamadı. Yeniden deneyin veya yerel hesapla girin." : "";
  const ssoCode = sp.get("sso");
  const ssoMsg =
    ssoCode === "yapilandirilmadi" ? "Kurumsal SSO yapılandırılmadı. Yerel hesabınızla giriş yapın; sahte sağlayıcı oturum açmaz."
      : ssoCode === "hesap" ? "SSO kimliği yerel bir hesapla eşleşmedi. Hesabın yönetici tarafından açılmış olması gerekir."
        : ssoCode === "hata" ? "SSO girişi tamamlanamadı (state/ID token doğrulaması). Yeniden deneyin veya yerel hesapla girin."
          : "";

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const r = await apiFetch("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          token,
          username: username || undefined,
          password: password || undefined,
          code: needsTotp ? code : undefined,
        }),
      });
      const d = (await r.json().catch(() => null)) as {
        error?: string;
        requiresTotp?: boolean;
        totpMissing?: boolean;
      } | null;
      if (!r.ok) {
        if (d?.requiresTotp) {
          setNeedsTotp(true);
          setTotpMissing(!!d.totpMissing);
        }
        setError(d?.error ?? `Giriş reddedildi (${r.status})`);
        return;
      }
      // Çerez üretimde yalnız HTTPS'te (ya da localhost'ta) saklanır. Tarayıcı onu
      // reddettiyse yönlendirme kullanıcıyı sessizce bu forma geri döndürürdü.
      const s = (await fetch("/api/auth/logout", { cache: "no-store" }).then((x) => x.json()).catch(() => null)) as { uid?: number | null; access?: boolean } | null;
      if (s && ((mode.authRequired && !s.uid) || (mode.accessEnabled && !s.access))) {
        setError(window.isSecureContext
          ? "Giriş doğrulandı ama tarayıcı oturum çerezini saklamadı. Bu site için çerezlere izin verip yeniden deneyin."
          : "Giriş doğrulandı ama tarayıcı oturum çerezini saklamadı: bu adres HTTPS değil. Uygulamayı HTTPS adresinden ya da sunucunun kendisinde http://localhost üzerinden açın.");
        return;
      }
      router.replace(next);
    } catch {
      setError("Sunucuya ulaşılamadı.");
    } finally {
      setBusy(false);
    }
  }

  const accountRequired = mode.authRequired;
  const tokenRequired = mode.accessEnabled;

  return (
    <form onSubmit={submit} className="mt-6 space-y-3">
      {accountRequired && (
        <>
          <label htmlFor="username" className="block text-xs font-bold uppercase tracking-widest text-[var(--sl400)]">
            Kullanıcı adı
          </label>
          <input
            id="username"
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            autoComplete="username"
            autoFocus
            className="w-full rounded-lg border border-[var(--t39)] bg-[var(--t45)] px-3 py-2 text-sm text-[var(--sl100)] outline-none focus:border-cyan-400"
            placeholder="kullanici adi"
          />
          <label htmlFor="password" className="block text-xs font-bold uppercase tracking-widest text-[var(--sl400)]">
            Parola
          </label>
          <input
            id="password"
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            autoComplete="current-password"
            className="w-full rounded-lg border border-[var(--t39)] bg-[var(--t45)] px-3 py-2 text-sm text-[var(--sl100)] outline-none focus:border-cyan-400"
            placeholder="••••••••"
          />
          {needsTotp && !totpMissing && (
            <>
              <label htmlFor="code" className="block text-xs font-bold uppercase tracking-widest text-[var(--ac-emerald400)]">
                İki faktörlü kod
              </label>
              <input
                id="code"
                inputMode="numeric"
                autoComplete="one-time-code"
                value={code}
                onChange={(e) => setCode(e.target.value)}
                autoFocus
                className="w-full rounded-lg border border-emerald-500/50 bg-[var(--t45)] px-3 py-2 text-center font-mono text-lg tracking-[0.4em] text-[var(--sl100)] outline-none focus:border-emerald-400"
                placeholder="000000"
              />
            </>
          )}
        </>
      )}

      {tokenRequired && (
        <>
          <label htmlFor="token" className="block text-xs font-bold uppercase tracking-widest text-[var(--sl400)]">
            Erişim anahtarı
          </label>
          <input
            id="token"
            type="password"
            value={token}
            onChange={(e) => setToken(e.target.value)}
            autoComplete="off"
            className="w-full rounded-lg border border-[var(--t39)] bg-[var(--t45)] px-3 py-2 text-sm text-[var(--sl100)] outline-none focus:border-cyan-400"
            placeholder="ACCESS_TOKEN"
          />
        </>
      )}

      {ssoMsg && <p role="alert" className="rounded-lg border border-amber-400/30 bg-amber-400/5 px-3 py-2 text-[11px] leading-relaxed text-[var(--ac-amber200)]">{ssoMsg}</p>}
      {error && <p role="alert" className="text-xs text-[var(--ac-rose300)]">{error}</p>}
      <button
        type="submit"
        disabled={
          busy ||
          (accountRequired && (!username.trim() || !password)) ||
          (!accountRequired && tokenRequired && !token.trim())
        }
        className="w-full rounded-lg bg-cyan-500 px-3 py-2 text-sm font-black text-[var(--sl950)] transition hover:bg-cyan-400 disabled:cursor-not-allowed disabled:opacity-40"
      >
        {busy ? "Doğrulanıyor…" : "Giriş"}
      </button>
      {mode.sso?.available && (
        <a
          href={`/api/auth/oidc/start?next=${encodeURIComponent(next)}`}
          className="block w-full rounded-lg border border-cyan-400/50 bg-cyan-500/10 px-3 py-2 text-center text-sm font-bold text-[var(--ac-cyan200)] transition hover:bg-cyan-500/20"
        >
          🏛 Kurumsal SSO ile giriş (OIDC)
        </a>
      )}
      {mode.saml?.available && (
        <a
          href={`/api/auth/saml/start?next=${encodeURIComponent(next)}`}
          className="block w-full rounded-lg border border-emerald-400/50 bg-emerald-500/10 px-3 py-2 text-center text-sm font-bold text-[var(--ac-emerald300)] transition hover:bg-emerald-500/20"
        >
          {mode.saml.label || "🏛 Kurumsal kimlikle giriş (SAML)"}
        </a>
      )}
      {samlMsg && (
        <p className="rounded-lg border border-rose-400/30 bg-rose-400/5 px-3 py-2 text-[11px] leading-relaxed text-[var(--ac-rose300)]">
          {samlMsg}
        </p>
      )}
      {mode.saml?.reason && (
        <p className="rounded-lg border border-amber-400/30 bg-amber-400/5 px-3 py-2 text-[11px] leading-relaxed text-[var(--ac-amber300)]">
          {mode.saml.reason}
        </p>
      )}
      {mode.sso?.misconfigured && (
        <p className="rounded-lg border border-rose-400/30 bg-rose-400/5 px-3 py-2 text-[11px] leading-relaxed text-[var(--ac-rose300)]">
          {mode.sso.reason}
        </p>
      )}
      {mode.ldapEnabled && (
        <p className="rounded-lg border border-cyan-400/25 bg-cyan-500/5 px-3 py-2 text-center text-[11px] leading-relaxed text-[var(--ac-cyan300)]">
          🏥 Kurumsal dizin (LDAP/AD) etkin: aynı alanlara <b>dizin kullanıcı adınızı ve parolanızı</b> girin.
        </p>
      )}
      {accountRequired && (
        <a href="/sifre-sifirla" className="block text-center text-[11px] text-[var(--ac-cyan300)] hover:underline">
          Parolamı unuttum
        </a>
      )}
      <p className="text-center text-[11px] leading-relaxed text-[var(--sl500)]">
        Bu uygulama araştırma/demo amaçlıdır; klinik karar için kullanılamaz.
        <br />
        Erişim anahtarı ortam değişkeni <code className="text-[var(--sl400)]">ACCESS_TOKEN</code> içindedir.
      </p>
    </form>
  );
}
