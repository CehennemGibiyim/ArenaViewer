"use client";

/**
 * Yönetim → Sağlayıcılar: dış servis adaptörleri (NES, OIDC/SAML, SMTP/SMS,
 * C-STORE köprüsü).
 *
 * Her kart **modu** gösterir: sahte servis (demo), gerçek servis veya
 * yapılandırılmamış (fail-closed). Sınama düğmesi sunucudaki adaptörü çağırır;
 * sahte servis ağa çıkmaz ve makbuzunda ne YAPMADIĞINI yazar.
 *
 * Gizlilik: yanıt yalnız ortam değişkeni ADLARINI taşır; değer/sır gösterilmez.
 */
import { useCallback, useEffect, useState } from "react";
import { apiFetch } from "@/lib/csrfClient";

type Mode = "mock" | "live" | "disabled";

interface Provider {
  kind: string;
  label: string;
  purpose: string;
  mode: Mode;
  required: string[];
  present: string[];
  missing: string[];
  reason: string;
  mockLimit: string;
}

interface Snapshot {
  providers: Provider[];
  summary: Record<Mode, number>;
}

interface Probe {
  kind: string;
  mode: Mode;
  ok: boolean;
  ms: number;
  reference: string;
  detail: string;
  target: string;
}

const MODE_LABEL: Record<Mode, string> = {
  mock: "Sahte servis",
  live: "Gerçek servis",
  disabled: "Yapılandırılmamış",
};

const MODE_TONE: Record<Mode, string> = {
  mock: "border-amber-400/50 bg-amber-400/10 text-[var(--ac-amber200)]",
  live: "border-emerald-400/50 bg-emerald-400/10 text-[var(--ac-emerald300)]",
  disabled: "border-rose-400/50 bg-rose-400/10 text-[var(--ac-rose300)]",
};

export default function IntegrationProviders() {
  const [snap, setSnap] = useState<Snapshot | null>(null);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState<string>("");
  const [results, setResults] = useState<Record<string, Probe>>({});

  const load = useCallback(async () => {
    setErr("");
    try {
      const r = await apiFetch("/api/integrations");
      const d = (await r.json().catch(() => ({}))) as Snapshot & { ok?: boolean; error?: string };
      if (!r.ok || !d.ok) throw new Error(d.error ?? `Sunucu hatası (${r.status})`);
      setSnap({ providers: d.providers ?? [], summary: d.summary });
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Sağlayıcı durumu okunamadı");
    }
  }, []);

  // İlk yükleme: durum yalnız bağlandıktan sonra yazılır (kaldırılmış bileşende setState yok).
  useEffect(() => {
    let live = true;
    void (async () => {
      try {
        const r = await apiFetch("/api/integrations");
        const d = (await r.json().catch(() => ({}))) as Snapshot & { ok?: boolean; error?: string };
        if (!live) return;
        if (!r.ok || !d.ok) throw new Error(d.error ?? `Sunucu hatası (${r.status})`);
        setSnap({ providers: d.providers ?? [], summary: d.summary });
      } catch (e) {
        if (live) setErr(e instanceof Error ? e.message : "Sağlayıcı durumu okunamadı");
      }
    })();
    return () => { live = false; };
  }, []);

  const probe = async (kind: string) => {
    if (busy) return;
    setBusy(kind);
    try {
      const r = await apiFetch("/api/integrations", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ kind }),
      });
      const d = (await r.json().catch(() => ({}))) as { ok?: boolean; probe?: Probe; error?: string };
      if (d.probe) setResults((prev) => ({ ...prev, [kind]: d.probe as Probe }));
      if (!r.ok && d.error) setErr(d.error);
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Sınama başarısız");
    } finally {
      setBusy("");
    }
  };

  return (
    <div className="mt-4 space-y-3" data-testid="integration-providers">
      <div className="flex flex-wrap items-center gap-2 rounded-lg border border-[var(--t25)] bg-[var(--t05)] px-3 py-2">
        <div>
          <b className="text-sm text-[var(--sl100)]">Dış servis adaptörleri</b>
          <div className="text-[11px] text-[var(--sl400)]">
            NES imza, SSO (OIDC/SAML), SMTP/SMS ağ geçidi ve C-STORE köprüsü tek sözleşmeyle bağlanır; gerçek servis gelince yalnız ortam değişkenleri tanımlanır.
          </div>
        </div>
        {snap && (
          <span className="ml-auto font-mono text-[10.5px] text-[var(--sl400)]" data-testid="integration-summary">
            {snap.summary.mock} sahte · {snap.summary.live} gerçek · {snap.summary.disabled} eksik
          </span>
        )}
        <button type="button" onClick={() => void load()} className="cursor-pointer rounded border border-[var(--t39)] px-2 py-1 text-[11px] text-[var(--sl300)] hover:bg-[var(--t26)]">↻ Yenile</button>
      </div>

      {err && <div role="alert" className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-[var(--ac-rose200)]">{err}</div>}

      {snap && (
        <div className="grid gap-3 md:grid-cols-2">
          {snap.providers.map((p) => {
            const res = results[p.kind];
            return (
              <div key={p.kind} className="rounded-lg border border-[var(--t25)] bg-[var(--t05)] p-3" data-testid={`provider-${p.kind}`}>
                <div className="flex flex-wrap items-center gap-2">
                  <b className="text-[12.5px] text-[var(--sl100)]">{p.label}</b>
                  <span className={`rounded border px-1.5 py-0.5 text-[10px] font-bold ${MODE_TONE[p.mode]}`} data-testid={`provider-mode-${p.kind}`}>{MODE_LABEL[p.mode]}</span>
                  <button
                    type="button"
                    onClick={() => void probe(p.kind)}
                    disabled={busy !== "" || p.mode === "disabled"}
                    title={p.mode === "disabled" ? "Yarım yapılandırmada sınama yapılmaz (fail-closed)" : "Bağlantıyı sına"}
                    className="ml-auto cursor-pointer rounded border border-cyan-400/50 px-2 py-0.5 text-[10.5px] text-[var(--ac-cyan200)] hover:bg-cyan-400/10 disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    {busy === p.kind ? "Sınanıyor…" : "Bağlantıyı sına"}
                  </button>
                </div>
                <p className="mt-1 text-[10.5px] leading-relaxed text-[var(--sl400)]">{p.purpose}</p>
                <p className={`mt-1 text-[10.5px] leading-relaxed ${p.mode === "disabled" ? "text-[var(--ac-rose300)]" : "text-[var(--sl400)]"}`}>{p.reason}</p>
                <div className="mt-1 flex flex-wrap gap-1">
                  {p.required.map((name) => (
                    <code
                      key={name}
                      title={p.missing.includes(name) ? "tanımlı değil" : "tanımlı"}
                      className={`rounded border px-1 py-px font-mono text-[9.5px] ${p.missing.includes(name) ? "border-rose-400/40 text-[var(--ac-rose300)]" : "border-emerald-400/40 text-[var(--ac-emerald300)]"}`}
                    >{name}</code>
                  ))}
                </div>
                <p className="mt-1 text-[10px] leading-relaxed text-[var(--sl500)]">{p.mockLimit}</p>
                {res && (
                  <p className={`mt-1.5 rounded border px-2 py-1 text-[10.5px] ${res.ok ? "border-emerald-400/40 bg-emerald-400/10 text-[var(--ac-emerald300)]" : "border-rose-400/40 bg-rose-400/10 text-[var(--ac-rose300)]"}`} role="status" data-testid={`probe-${p.kind}`}>
                    {res.ok ? "✓" : "✕"} {res.mode} · {res.target} · {res.ms} ms{res.reference ? ` · ${res.reference}` : ""} — {res.detail}
                  </p>
                )}
              </div>
            );
          })}
        </div>
      )}

      <p className="text-[10.5px] leading-relaxed text-[var(--sl500)]">
        Sahte servisler demo içindir: hiçbiri gerçek imza üretmez, mesaj göndermez veya PACS&apos;e nesne yazmaz. Sınama sonuçları
        <code className="mx-1">integration.probe</code> olarak denetim zincirine yazılır. Yarım yapılandırma (bazı değişkenler tanımlı)
        sessizce sahte servise düşmez; kart «Yapılandırılmamış» olarak kalır.
      </p>
    </div>
  );
}
