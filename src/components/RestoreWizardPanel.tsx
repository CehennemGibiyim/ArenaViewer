"use client";

/**
 * Yedekten geri yükleme sihirbazı (admin-backup-restore-ui) — Yönetim → Yedekleme.
 *
 * `src/lib/restoreWizard.ts` saf çekirdeği kullanır: adım atlama, onay kutucuğu
 * ve plan/sonuç metinleri oradan gelir; bu bileşen yalnız ağ çağrısını yapar.
 *
 * Dürüst sınır (ekranda da yazılı): manifest **yedek değildir** — içeriği depoda
 * olmayan dosya geri yüklenemez; bu sihirbaz **veritabanını kapsamaz**
 * (`pg_dump`/`pg_restore` ayrı iş); **hiçbir dosya silinmez** ve bu ekran
 * **bayt yazmaz** — son adım planı + denetim kanıtını içeren DR raporunu üretir.
 */
import { useRef, useState } from "react";
import { apiFetch } from "@/lib/csrfClient";
import { parseManifest, stringifyManifest, type BackupManifest } from "@/lib/backupManifest";
import { useFocusTrap } from "@/lib/useFocusTrap";
import { useEscapeKey } from "@/lib/useEscapeKey";
import {
  acceptRestorePlan, beginRestoreVerification, buildRestoreReport, canAdvance, initialWizardState, restoreLimits, stepStates, summarizePlan, verdict,
  type ReportInput, type RestoreResult, type VerifySummary, type WizardState,
} from "@/lib/restoreWizard";

interface Props {
  /** Üst paneldeki bildirim satırı. */
  flash: (m: string, ms?: number) => void;
  /** İşlemi yapan kullanıcı (rapora yazılır). */
  user?: string;
}

const btn = "cursor-pointer rounded-md border border-[var(--t39)] bg-[var(--t15)] px-2.5 py-1 text-[11px] font-semibold text-[var(--sl200)] hover:bg-[var(--t26)] disabled:cursor-not-allowed disabled:opacity-40";

export default function RestoreWizardPanel({ flash, user = "" }: Props) {
  const [state, setState] = useState<WizardState>(initialWizardState);
  const [manifest, setManifest] = useState<BackupManifest | null>(null);
  const [busy, setBusy] = useState<"" | "read" | "verify" | "plan">("");
  const [err, setErr] = useState("");
  const [open, setOpen] = useState(false);
  const fileRef = useRef<HTMLInputElement | null>(null);
  const dlgRef = useRef<HTMLDivElement | null>(null);
  useFocusTrap(dlgRef, open);
  useEscapeKey(() => setOpen(false), open);

  const go = (target: WizardState["step"]) => {
    const r = canAdvance(state, target);
    if (!r.ok) { setErr(r.reason); setState((s) => ({ ...s, blocked: r.reason })); return; }
    setErr("");
    setState((s) => ({ ...s, step: target, blocked: "" }));
  };

  /** 1. adım: manifest biçimini oku; köken veya özgünlük doğrulanmaz. */
  const pickFile = async (file: File | null | undefined) => {
    setErr("");
    if (!file || busy) return;
    setBusy("read"); setManifest(null); setState(initialWizardState);
    try {
      const text = await file.text();
      const m = parseManifest(text);
      setManifest(m);
      setState({ ...initialWizardState, fileName: file.name, step: "secim" });
      flash(`Manifest okundu: ${m.entries.length} dosya, ${m.source}, sürüm ${m.appVersion}.`);
    } catch (e) {
      setManifest(null);
      const msg = e instanceof Error ? e.message : "Manifest okunamadı";
      setErr(msg);
      setState({ ...initialWizardState, blocked: msg });
    } finally { setBusy(""); }
  };

  /** 2. adım: sunucuda bütünlük denetimi. */
  const verify = async () => {
    if (!manifest) return;
    const pre = canAdvance(state, "denetim");
    if (!pre.ok) { setErr(pre.reason); return; }
    setBusy("verify"); setErr("");
    setState((s) => beginRestoreVerification(s));
    try {
      const r = await apiFetch("/api/admin/backup", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ verify: stringifyManifest(manifest) }),
      });
      const d = (await r.json().catch(() => ({}))) as VerifySummary & { error?: string };
      if (!r.ok) { setErr(d.error ?? "Bütünlük denetimi yapılamadı"); return; }
      const v: VerifySummary = { ok: !!d.ok, checked: d.checked ?? 0, errors: d.errors ?? [], warnings: d.warnings ?? [] };
      setState((s) => ({ ...s, verified: v, step: "denetim" }));
      flash(v.ok ? `Denetim temiz: ${v.checked} dosya, özetler tutuyor.` : `Denetim başarısız (${v.errors.length} hata) — plan üretilmedi.`, 8000);
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Denetim başarısız");
    } finally { setBusy(""); }
  };

  /** 3. adım: plan (yalnız liste; hiçbir şey yazılmaz). */
  const makePlan = async () => {
    if (!manifest) return;
    const pre = canAdvance(state, "plan");
    if (!pre.ok) { setErr(pre.reason); return; }
    setBusy("plan"); setErr("");
    setState((s) => ({ ...s, step: "denetim", planned: null, result: null, acknowledged: false }));
    try {
      const r = await apiFetch("/api/admin/backup", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ restore: stringifyManifest(manifest) }),
      });
      const d = (await r.json().catch(() => ({}))) as RestoreResult & { error?: string };
      if (!r.ok || d.ok !== true || !d.plan || !Array.isArray(d.plan.write) || !Array.isArray(d.plan.skip) || !Array.isArray(d.plan.extra) || !Array.isArray(d.missing)) {
        setErr(d.error ?? "Plan üretilemedi veya yanıt geçersiz"); return;
      }
      setState((s) => acceptRestorePlan(s, d));
      flash(summarizePlan(d.plan, d.missing), 10000);
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Plan üretilemedi");
    } finally { setBusy(""); }
  };

  /**
   * 4. adım: onaydan sonra **DR raporu** üretilir ve indirilir.
   * Bayt yazma yok — plan zaten sunucudan alındı; burada kanıt metni hazırlanır.
   */
  const makeReport = () => {
    if (!manifest || !state.planned || !state.result) return;
    const pre = canAdvance(state, "bitti");
    if (!pre.ok) { setErr(pre.reason); return; }
    const res = state.result;
    const at = new Date().toISOString();
    const input: ReportInput = {
      at,
      by: user,
      fileName: state.fileName,
      manifest: {
        appVersion: manifest.appVersion, source: manifest.source, createdAt: manifest.createdAt,
        entries: manifest.entries.length, totalBytes: manifest.totalBytes,
      },
      verified: state.verified,
      plan: res.plan,
      missing: res.missing,
      unverified: restoreLimits(manifest.entries, res.missing).unverified,
    };
    const text = buildRestoreReport(input);
    const blob = new Blob([text], { type: "text/plain; charset=utf-8" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `DR-raporu-${at.slice(0, 19).replace(/[:T]/g, "")}.txt`;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 4000);
    setState((s) => ({ ...s, result: res, step: "bitti" }));
    flash("DR raporu indirildi: plan, denetim sonucu ve sınırlar belgede yazılı.", 10000);
  };

  const steps = stepStates(state);
  const limits = manifest ? restoreLimits(manifest.entries, state.result?.missing ?? []) : null;
  const v = state.result ? verdict(state.result.plan, state.result.missing, state.result.ok) : null;
  const levelStyle = (l: "ok" | "uyari" | "hata") =>
    l === "ok" ? "border-emerald-400/40 bg-emerald-400/10 text-[var(--ac-emerald200)]"
      : l === "uyari" ? "border-amber-400/40 bg-amber-400/10 text-[var(--ac-amber200)]"
      : "border-rose-500/40 bg-rose-500/10 text-[var(--ac-rose200)]";

  return (
    <div className="rounded-xl border border-[var(--t30)] bg-[var(--t06)] p-4" data-testid="restore-wizard" data-help-id="kart-yedek-geri-yukle">
      <div className="flex flex-wrap items-center gap-2">
        <b className="text-sm text-[var(--sl100)]">Yedekten geri yükleme planı (manifest → denetim → plan → onay)</b>
        <div className="ml-auto flex flex-wrap gap-2">
          <input
            aria-label="Yedek manifest dosyası (JSON)"
            ref={fileRef} type="file" accept=".json,application/json" disabled={busy !== ""} className="hidden" data-restore-input="1"
            onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; void pickFile(f); }}
          />
          <button className={btn} disabled={busy !== ""} data-help-id="yedek-dosya-sec" onClick={() => fileRef.current?.click()} title="Daha önce indirilmiş yedek manifestini seçer; biçim ve sürüm doğrulanır">
            📂 Manifest seç…
          </button>
          <button className={btn} disabled={!manifest || busy !== ""} data-help-id="yedek-dogrula" onClick={() => void verify()} title="Sunucu depodaki dosyaları manifeste karşı doğrular; hiçbir şey yazmaz">
            {busy === "verify" ? "Denetleniyor…" : "🔍 Bütünlüğü denetle"}
          </button>
          <button className={btn} disabled={!manifest || busy !== ""} data-help-id="yedek-plan" onClick={() => void makePlan()} title="Manifest girdilerini karşılaştırır; manifest dışı nesneleri taramaz ve yazma yapmaz">
            {busy === "plan" ? "Planlanıyor…" : "🗂 Plan çıkar"}
          </button>
          <button
            className={btn} disabled={!state.planned || !state.acknowledged || busy !== ""} data-help-id="yedek-rapor-indir" onClick={makeReport}
            title="Planı ve denetim kanıtını içeren DR raporunu (metin) indirir; sunucuya yazmaz"
          >
            ⤓ DR raporunu indir
          </button>
          {manifest && <button className={btn} data-help-id="yedek-manifest-ac" onClick={() => setOpen(true)} title="Manifest içeriğini (dosya listesi, özetler) gösterir">Ayrıntı</button>}
        </div>
      </div>

      {/* Adım göstergesi: her adım tamam/açık/kilitli. */}
      <ol className="mt-2 flex flex-wrap gap-2 text-[11px]" data-testid="restore-steps">
        {steps.map((s) => (
          <li
            key={s.id} data-state={s.state}
            className={`rounded-full border px-2 py-0.5 ${s.state === "tamam" ? "border-emerald-400/40 text-[var(--ac-emerald300)]" : s.state === "acik" ? "border-cyan-400/50 text-[var(--ac-cyan200)]" : "border-[var(--t30)] text-[var(--sl500)]"}`}
          >
            {s.label}{s.state === "kilitli" ? " 🔒" : s.state === "tamam" ? " ✓" : ""}
          </li>
        ))}
      </ol>

      {state.fileName && (
        <p className="mt-2 text-[11px] text-[var(--sl400)]">
          Dosya: <b>{state.fileName}</b>
          {manifest && <> · {manifest.entries.length} girdi · kaynak: {manifest.source} · uygulama sürümü: {manifest.appVersion} · oluşturma: {manifest.createdAt}</>}
        </p>
      )}
      {err && <div role="alert" className="mt-2 rounded border border-rose-500/40 bg-rose-500/10 px-2 py-1 text-[11px] text-[var(--ac-rose200)]">{err}</div>}
      {state.verified && (
        <div className={`mt-2 rounded border px-2 py-1 text-[11px] ${state.verified.ok ? "border-emerald-400/40 bg-emerald-400/10 text-[var(--ac-emerald200)]" : "border-rose-500/40 bg-rose-500/10 text-[var(--ac-rose200)]"}`} data-testid="restore-verify">
          Denetim: {state.verified.checked} dosya · {state.verified.ok ? "özetler tutuyor" : `başarısız (${state.verified.errors.length} hata)`}
          {state.verified.warnings.length ? ` · ${state.verified.warnings.length} uyarı` : ""}
          {state.verified.errors.length > 0 && <div className="mt-1">{state.verified.errors.slice(0, 5).join("; ")}</div>}
        </div>
      )}
      {state.planned && (
        <div className="mt-2 rounded border border-[var(--t30)] bg-[var(--t05)] px-2 py-1 text-[11px] text-[var(--sl300)]" data-testid="restore-plan">
          <b>Plan:</b> {summarizePlan(state.planned, state.result?.missing ?? [])}
          {limits && limits.unverified.length > 0 && (
            <span className="ml-1 text-[var(--ac-amber300)]">· {limits.unverified.length} girdi için yalnız depodaki bayt özeti denetlendi (açık içerik doğrulanmadı)</span>
          )}
        </div>
      )}
      {state.planned && (
        <label className="mt-2 flex items-start gap-2 text-[11px] text-[var(--sl300)]">
          <input type="checkbox" className="mt-0.5" checked={state.acknowledged} onChange={(e) => setState((s) => ({ ...s, acknowledged: e.target.checked }))} />
          <span>
            Planı okudum: rapor yalnız manifestteki dosyaları listeler, <b>hiçbir dosya silinmez</b>.
            Manifest içeriği taşımaz — depoda olmayan dosya geri yüklenemez. Bu ekran <b>bayt yazmaz</b>;
            veritabanı bu işin <b>kapsamı dışındadır</b> (pg_dump/pg_restore). Rapor kişisel veya hassas bilgi içerebilir.
          </span>
        </label>
      )}
      {v && (
        <div className={`mt-2 rounded border px-2 py-1 text-[11px] ${levelStyle(v.level)}`} data-testid="restore-verdict" role="status">
          {v.text}
          {state.result && state.result.missing.length > 0 && (
            <div className="mt-1">Depoda bulunamayan: {state.result.missing.slice(0, 5).join(", ")}{state.result.missing.length > 5 ? ` … (+${state.result.missing.length - 5})` : ""}</div>
          )}
        </div>
      )}

      {open && manifest && (
        <div ref={dlgRef} role="dialog" aria-modal="true" aria-label="Yedek manifest ayrıntısı" className="fixed inset-0 z-50 flex items-center justify-center bg-black/60">
          <div className="max-h-[70vh] w-[32rem] overflow-auto rounded-xl border border-[var(--t39)] bg-[var(--t05)] p-4 text-xs text-[var(--sl200)] shadow-2xl">
            <div className="mb-2 text-sm font-bold text-[var(--ac-cyan300)]">Yedek manifest ayrıntısı</div>
            <p className="mb-2 text-[11px] text-[var(--sl400)]">
              {manifest.entries.length} dosya · {manifest.totalBytes.toLocaleString("tr-TR")} bayt · kaynak {manifest.source}.
              Bu liste <b>yedek değildir</b>: dosya içerikleri depoda tutulur; manifest yalnız “hangi dosya, hangi özet” sorusunu yanıtlar.
            </p>
            <table className="w-full text-[11px]">
              <thead><tr className="text-[var(--sl500)]"><th className="text-left">Anahtar</th><th className="text-right">Bayt</th><th className="text-left">Kapsam</th></tr></thead>
              <tbody>
                {manifest.entries.slice(0, 100).map((e) => (
                  <tr key={e.key} className="border-t border-[var(--t25)]">
                    <td className="truncate py-0.5" title={e.key}>{e.key}</td>
                    <td className="text-right">{e.size.toLocaleString("tr-TR")}</td>
                    <td>{e.shaScope === "plain" ? "açık içerik" : "şifreli (içerik doğrulanamaz)"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {manifest.entries.length > 100 && <p className="mt-1 text-[10px] text-[var(--sl500)]">İlk 100 girdi gösteriliyor.</p>}
            <button className={`${btn} mt-3`} onClick={() => setOpen(false)}>Kapat</button>
          </div>
        </div>
      )}
    </div>
  );
}
