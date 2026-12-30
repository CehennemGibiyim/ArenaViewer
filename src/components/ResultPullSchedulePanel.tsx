"use client";

/**
 * Sonuç çekimi zamanlaması kartı (d-followup kalanı).
 *
 * Yönetim → Entegrasyon sekmesinde görünür: aralığı açar/kapatır, son turun
 * sayaçlarını ve bir sonraki vadeyi gösterir, «Şimdi çek» (force) ve
 * «Önizleme» (dryRun) düğmelerini sunar. Sunucu tarafı tek kapı:
 * `GET/POST /api/his/results/sweep`; FHIR adresi/anahtarı **ortamda** kalır,
 * buradan girilmez. Hasta kimliği gösterilmez — yalnız sayaçlar.
 *
 * **Kapsam (d-followup kalanı):** kaydetme, oturumun **etkin kurumuna** yama
 * yazar (`his.resultPullSchedule.<org>`); yama yoksa kurulum değeri geçerli
 * olur ve kart hangi katmanın geçerli olduğunu yazar. «Kurulum varsayılanına
 * dön» yamayı siler (kayıt yoksa sunucu 404 döner — sessiz başarı yok).
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { apiFetch } from "@/lib/csrfClient";

interface Schedule { enabled: boolean; intervalMin: number }
interface LastRun {
  at: string; ok: boolean; dryRun: boolean; accepted: number; skipped: number;
  matched: number; unmatched: number; durationMs: number; error: string;
}
type Source = "kurum" | "kurulum" | "varsayilan";
interface State {
  schedule?: Schedule;
  /** Geçerli katman: kurum kaydı > kurulum kaydı > varsayılan. */
  scheduleSource?: Source;
  /** Kurum kaydı yokken geçerli kurulum değeri (bilgi). */
  installSchedule?: Schedule;
  /** Kapsam (kurum kodu ya da "" = kurulum geneli). */
  org?: string;
  orgOverride?: boolean;
  /** Kurulum görünümünde yaması olan kurumlar. */
  scheduledOrgs?: string[];
  installInvalid?: string;
  scheduleInvalid?: string;
  last?: LastRun | null;
  lastSummary?: string;
  status?: { enabled: boolean; due: boolean; nextDueAt: string | null; blocked: string | null };
  missingEnv?: string[];
  configured?: boolean;
  /** FHIR yapılandırma kaynağı: "org" (kurum değişkenleri) ya da "install". */
  fhirSource?: string;
  /** Kullanılan değişken öneki (`FHIR` ya da `FHIR_<EK>`; değer taşımaz). */
  fhirPrefix?: string;
  cronConfigured?: boolean;
  cleared?: boolean;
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

  const clearOverride = () =>
    post({ clearSchedule: true }, (d) => {
      const src = d.scheduleSource as Source | undefined;
      return `Kurum yaması kaldırıldı; geçerli katman: ${sourceLabel(src)}.`;
    });

  const run = (dryRun: boolean) =>
    post({ force: true, dryRun }, (d) => {
      if (d.dryRun === true) {
        return `Önizleme: ${Number(d.accepted ?? 0)} sonuç çekilirdi (kuyruğa yazılmadı, görev kapatılmadı).`;
      }
      return `Çekim tamam: ${Number(d.accepted ?? 0)} sonuç · ${Number(d.matched ?? 0)} görev kapandı · ${Number(d.unmatched ?? 0)} eşleşmedi.`;
    });

  const s = state;
  const last = s?.last ?? null;
  const sourceLabel = (v: Source | undefined): string =>
    v === "kurum" ? "kurum kaydı" : v === "kurulum" ? "kurulum kaydı" : "varsayılan (kapalı / 15 dk)";
  const scopeText = s?.org ? `Kurum: ${s.org}` : "Kurulum geneli";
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
        <span className="text-[11px] text-[var(--sl400)]">
          {scopeText} · <b>{sourceLabel(s?.scheduleSource)}</b> · Durum: <b>{dueText}</b>
        </span>
      </div>
      <p className="mt-1 text-[11px] leading-snug text-[var(--sl500)]">
        FHIR <code>DiagnosticReport</code> sonuçlarını çeker, kuyruğa yazar ve açık takip görevlerini
        <b> yalnız belirsiz değilse </b> kapatır. Zamanlayıcı bu uca <code>POST /api/his/results/sweep</code> çağırır
        (Bearer <code>CRON_SECRET</code> ya da radyolog/yönetici oturumu). FHIR adresi ve anahtarı{" "}
        <b>sunucu ortamında</b> (<code>FHIR_URL</code>, <code>FHIR_TOKEN</code> / <code>FHIR_USER</code>+
        <code>FHIR_PASSWORD</code>) tanımlanır; buradan girilmez. Aralık ise <b>kurum kapsamlıdır</b>:
        kaydetme etkin kuruma yama yazar, yama yoksa kurulum değeri geçerli olur.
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
        {s?.orgOverride && (
          <button onClick={() => void clearOverride()} disabled={busy}
            className="cursor-pointer rounded border border-[var(--sl500)]/40 px-3 py-1.5 text-xs font-bold text-[var(--sl300)] hover:bg-[var(--sl500)]/10 disabled:opacity-50">
            Kurulum varsayılanına dön
          </button>
        )}
      </div>

      {s && (
        <div className="mt-3 grid gap-1 text-[11px] text-[var(--sl400)]">
          <span>
            FHIR yapılandırması:{" "}
            <b className={s.configured ? "text-[var(--ac-emerald300)]" : "text-[var(--ac-amber200)]"}>
              {s.configured ? "tanımlı" : `eksik → ${(s.missingEnv ?? []).join(", ") || "bilinmiyor"}`}
            </b>
            {s.fhirSource === "org" && (<>{" · "}kaynak: <b>kurum ({s.fhirPrefix})</b></>)}
            {" · "}CRON_SECRET: <b>{s.cronConfigured ? "tanımlı" : "tanımlı değil (yalnız oturum yolu)"}</b>
          </span>
          <span>Son tur: <b>{s.lastSummary ?? (last ? "" : "Henüz çalışmadı.")}</b></span>
          {last && !last.ok && last.error && <span className="text-[var(--ac-rose200)]">Hata: {last.error}</span>}
          {s.scheduleSource !== "kurum" && s.installSchedule && (
            <span>
              Kurulum kaydı: <b>{s.installSchedule.enabled ? `açık, ${s.installSchedule.intervalMin} dk` : "kapalı"}</b>
              {" · "}kurum yaması yoksa bu değer geçerli olur.
            </span>
          )}
          {s.scheduleSource !== "kurum" && !s.installSchedule && (
            <span>Kurulum kaydı yok: varsayılan (kapalı, 15 dk) geçerli.</span>
          )}
          {(s.scheduledOrgs?.length ?? 0) > 0 && (
            <span>
              Kurum yaması olanlar: <b>{s.scheduledOrgs!.slice(0, 6).join(", ")}</b>
              {s.scheduledOrgs!.length > 6 ? ` (+${s.scheduledOrgs!.length - 6})` : ""}
              {" · "}cron tümünü dolaşmak için <code>{`POST { allOrgs: true }`}</code> (Bearer) kullanır.
            </span>
          )}
          {s.scheduleInvalid && (
            <span className="text-[var(--ac-amber200)]">
              Kurum kaydı okunamadı ({s.scheduleInvalid}); bir üst katman kullanılıyor. Kaydetmek kaydı düzeltir.
            </span>
          )}
          {s.installInvalid && (
            <span className="text-[var(--ac-amber200)]">
              Kurulum kaydı okunamadı ({s.installInvalid}); varsayılan geçerli.
            </span>
          )}
          {!s.status?.enabled && <span>Zamanlama kapalıyken otomatik çekim yapılmaz; «Şimdi çek» elle çalıştırır.</span>}
        </div>
      )}

      {msg && <div className="mt-2 text-[11px] text-[var(--sl300)]">{msg}</div>}

      <p className="mt-2 text-[10px] leading-snug text-[var(--sl500)]">
        Dürüst sınırlar: aralık **kurum kapsamlıdır**, ancak FHIR adresi/anahtarı **kurulum ortamındadır**
        (sır veritabanına yazılmaz) — yani tüm kurumlar aynı HBYS köprüsünü kullanır. Önizleme turu son tur
        zamanını ilerletmez ve kuyruğa yazmaz; başarısız tur da kaydedilir ve bir sonraki deneme aralık
        kadar bekler (aynı hatayı saniyede bir tekrarlamamak için). Sonuç metni ve hasta kimliği bu kartta
        ve tur kaydında tutulmaz.
      </p>
    </div>
  );
}
