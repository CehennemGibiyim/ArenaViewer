"use client";

/**
 * Sonuç çekimi zamanlaması kartı (d-followup kalanı).
 *
 * Yönetim → Entegrasyon sekmesinde görünür: aralığı açar/kapatır, son turun
 * sayaçlarını ve bir sonraki vadeyi gösterir, «Şimdi çek» (force) ve
 * «Önizleme» (dryRun) düğmelerini sunar. Sunucu tarafı tek kapı:
 * `GET/POST /api/his/results/sweep`; FHIR adresi/anahtarı **ortamda** kalır,
 * buradan girilmez. Hasta kimliği gösterilmez — yalnız sayaçlar.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { apiFetch } from "@/lib/csrfClient";

interface Schedule { enabled: boolean; intervalMin: number }
interface LastRun {
  at: string; ok: boolean; dryRun: boolean; accepted: number; skipped: number;
  matched: number; unmatched: number; durationMs: number; error: string;
}
interface State {
  schedule?: Schedule;
  scheduleInvalid?: string;
  last?: LastRun | null;
  lastSummary?: string;
  status?: { enabled: boolean; due: boolean; nextDueAt: string | null; blocked: string | null };
  missingEnv?: string[];
  configured?: boolean;
  cronConfigured?: boolean;
  error?: string;
}

const fmt = (iso: string | null | undefined): string => {
  if (!iso) return "hemen";
  const d = new Date(iso);
  return Number.isFinite(d.getTime()) ? d.toLocaleString("tr-TR") : iso;
};

export default function ResultPullSchedulePanel() {
  const [state, setState] = useState<State | null>(null);
  const [enabled, setEnabled] = useState(false);
  const [intervalMin, setIntervalMin] = useState(15);
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState(false);
  const loaded = useRef(false);

  const apply = useCallback((s: State) => {
    setState(s);
    if (s.schedule) {
      setEnabled(s.schedule.enabled);
      setIntervalMin(s.schedule.intervalMin);
    }
  }, []);

  const load = useCallback(async () => {
    try {
      const r = await apiFetch("/api/his/results/sweep");
      if (!r.ok) {
        const d = (await r.json().catch(() => ({}))) as State;
        setMsg(d.error ?? `Durum okunamadı (HTTP ${r.status}).`);
        return;
      }
      apply((await r.json()) as State);
    } catch {
      setMsg("Durum okunamadı (çevrimdışı).");
    }
  }, [apply]);

  useEffect(() => {
    if (loaded.current) return;
    loaded.current = true;
    void load();
  }, [load]);

  const post = async (body: Record<string, unknown>, okText: (d: Record<string, unknown>) => string) => {
    setBusy(true); setMsg("");
    try {
      const r = await apiFetch("/api/his/results/sweep", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
      });
      const d = (await r.json().catch(() => ({}))) as Record<string, unknown>;
      if (!r.ok) {
        setMsg(String(d.error ?? `İstek başarısız (HTTP ${r.status}).`));
        apply(d as State);
        return;
      }
      apply(d as State);
      setMsg(okText(d));
    } catch {
      setMsg("Sunucuya ulaşılamadı.");
    } finally {
      setBusy(false);
    }
  };

  const save = () =>
    post({ schedule: { enabled, intervalMin } }, () =>
      `Zamanlama kaydedildi: ${enabled ? `açık, ${intervalMin} dk` : "kapalı"}. Zamanlayıcı bu uca POST etmelidir.`);

  const run = (dryRun: boolean) =>
    post({ force: true, dryRun }, (d) => {
      if (d.dryRun === true) {
        return `Önizleme: ${Number(d.accepted ?? 0)} sonuç çekilirdi (kuyruğa yazılmadı, görev kapatılmadı).`;
      }
      return `Çekim tamam: ${Number(d.accepted ?? 0)} sonuç · ${Number(d.matched ?? 0)} görev kapandı · ${Number(d.unmatched ?? 0)} eşleşmedi.`;
    });

  const s = state;
  const last = s?.last ?? null;
  const dueText = s?.status
    ? !s.status.enabled
      ? "kapalı"
      : s.status.due
        ? "vadesi geldi"
        : `bekliyor → ${fmt(s.status.nextDueAt)}`
    : "—";

  return (
    <div className="rounded-xl border border-[var(--t34)] bg-[var(--t07)] p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-sm font-bold text-[var(--sl100)]">Sonuç çekimi (HBYS/RIS → takip görevleri)</h2>
        <span className="text-[11px] text-[var(--sl400)]">Durum: <b>{dueText}</b></span>
      </div>
      <p className="mt-1 text-[11px] leading-snug text-[var(--sl500)]">
        FHIR <code>DiagnosticReport</code> sonuçlarını çeker, kuyruğa yazar ve açık takip görevlerini
        <b> yalnız belirsiz değilse </b> kapatır. Zamanlayıcı bu uca <code>POST /api/his/results/sweep</code> çağırır
        (Bearer <code>CRON_SECRET</code> ya da radyolog/yönetici oturumu). FHIR adresi ve anahtarı{" "}
        <b>sunucu ortamında</b> (<code>FHIR_URL</code>, <code>FHIR_TOKEN</code> / <code>FHIR_USER</code>+
        <code>FHIR_PASSWORD</code>) tanımlanır; buradan girilmez.
      </p>

      <div className="mt-3 flex flex-wrap items-end gap-3">
        <label className="flex items-center gap-2 text-xs text-[var(--sl200)]">
          <input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} />
          Zamanlama açık
        </label>
        <label className="text-xs text-[var(--sl200)]">
          Aralık (dk, 5–1440)
          <input
            type="number" min={5} max={1440} value={intervalMin}
            onChange={(e) => setIntervalMin(Number(e.target.value))}
            className="ml-2 w-20 rounded border border-[var(--t34)] bg-[var(--t17)] px-2 py-1 text-xs text-[var(--sl200)]"
          />
        </label>
        <button onClick={() => void save()} disabled={busy}
          className="cursor-pointer rounded bg-cyan-500 px-3 py-1.5 text-xs font-bold text-[var(--sl950)] hover:bg-cyan-400 disabled:opacity-50">
          Zamanlamayı kaydet
        </button>
        <button onClick={() => void run(true)} disabled={busy}
          className="cursor-pointer rounded border border-[var(--sl500)]/40 px-3 py-1.5 text-xs font-bold text-[var(--ac-cyan200)] hover:bg-[var(--sl500)]/10 disabled:opacity-50">
          Önizleme
        </button>
        <button onClick={() => void run(false)} disabled={busy}
          className="cursor-pointer rounded border border-emerald-400/40 px-3 py-1.5 text-xs font-bold text-[var(--ac-emerald300)] hover:bg-emerald-400/10 disabled:opacity-50">
          Şimdi çek
        </button>
      </div>

      {s && (
        <div className="mt-3 grid gap-1 text-[11px] text-[var(--sl400)]">
          <span>
            FHIR yapılandırması:{" "}
            <b className={s.configured ? "text-[var(--ac-emerald300)]" : "text-[var(--ac-amber200)]"}>
              {s.configured ? "tanımlı" : `eksik → ${(s.missingEnv ?? []).join(", ") || "bilinmiyor"}`}
            </b>
            {" · "}CRON_SECRET: <b>{s.cronConfigured ? "tanımlı" : "tanımlı değil (yalnız oturum yolu)"}</b>
          </span>
          <span>Son tur: <b>{s.lastSummary ?? (last ? "" : "Henüz çalışmadı.")}</b></span>
          {last && !last.ok && last.error && <span className="text-[var(--ac-rose200)]">Hata: {last.error}</span>}
          {s.scheduleInvalid && (
            <span className="text-[var(--ac-amber200)]">
              Kayıtlı zamanlama okunamadı ({s.scheduleInvalid}); varsayılan 15 dk gösteriliyor.
            </span>
          )}
          {!s.status?.enabled && <span>Zamanlama kapalıyken otomatik çekim yapılmaz; «Şimdi çek» elle çalıştırır.</span>}
        </div>
      )}

      {msg && <div className="mt-2 text-[11px] text-[var(--sl300)]">{msg}</div>}

      <p className="mt-2 text-[10px] leading-snug text-[var(--sl500)]">
        Dürüst sınırlar: zamanlama **kurulum düzeyindedir** (kurum başına ayrı aralık yok); önizleme turu
        son tur zamanını ilerletmez ve kuyruğa yazmaz; başarısız tur da kaydedilir ve bir sonraki deneme
        aralık kadar bekler (aynı hatayı saniyede bir tekrarlamamak için). Sonuç metni ve hasta kimliği
        bu kartta ve tur kaydında tutulmaz.
      </p>
    </div>
  );
}
