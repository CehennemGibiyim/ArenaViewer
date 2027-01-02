"use client";

import { useCallback, useEffect, useState } from "react";
import { apiFetch } from "@/lib/csrfClient";
import {
  COHORT_MODALITIES, EMPTY_COHORT, cohortSummary, type CohortDefinition, type CohortManifestRow, type CohortModality,
} from "@/lib/cohort";
import { cohortStatsSummary, type CohortStats } from "@/lib/cohortStats";
import {
  COHORT_INTERVAL_BOUNDS, nextDueAt, type CohortSchedule,
} from "@/lib/cohortSchedule";

interface Saved {
  id: number; name: string; definition: CohortDefinition; createdByName: string; createdAt: string;
}
interface Preview {
  count: number; truncated: boolean; rows: CohortManifestRow[]; summary: string;
  stats: CohortStats;
}

interface CohortExportMeta {
  id: number; format: string; fileName: string; size: number; sha256: string;
  rowCount: number; truncated: boolean; createdAt: string;
}

const STATUS_LABEL: Record<string, string> = { "": "Tüm durumlar", bekliyor: "Bekliyor", okunuyor: "Okunuyor", taslak: "Taslak", onayli: "Onaylı" };
const REPORT_LABEL: Record<string, string> = { "": "Rapor: tümü", yok: "Rapor: yok", taslak: "Rapor: taslak", onaylandi: "Rapor: onaylı" };
const when = (iso: string) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleDateString("tr-TR");
};

/**
 * Kohort oluşturucu (h-cohort).
 *
 * Kohort = çalışma listesi üzerinde kaydedilmiş süzgeç. Önizleme ve dışa aktarım
 * **de-identified manifest** üretir: hasta adı/numarası yoktur; yalnız çalışma
 * UID'si, modalite, bölge, tarih, kesit, durum, triyaj ve rapor durumu. UID
 * PACS'te yeniden kimliklendirilebilir → dışa aktarım yetki + denetim altındadır.
 */
export default function CohortPanel({ canEdit }: { canEdit: boolean }) {
  const [def, setDef] = useState<CohortDefinition>(EMPTY_COHORT);
  const [name, setName] = useState("");
  const [preview, setPreview] = useState<Preview | null>(null);
  const [saved, setSaved] = useState<Saved[]>([]);
  const [savedStats, setSavedStats] = useState<{ id: number; name: string; stats: CohortStats } | null>(null);
  const [busy, setBusy] = useState<"" | "preview" | "save" | "list" | "delete" | "stats">("");
  const [err, setErr] = useState("");
  const [msg, setMsg] = useState("");

  const load = useCallback(async () => {
    setBusy("list");
    try {
      const r = await apiFetch("/api/cohorts");
      const d = (await r.json().catch(() => ({}))) as { items?: Saved[]; error?: string };
      if (!r.ok) throw new Error(d.error ?? `HTTP ${r.status}`);
      setSaved(d.items ?? []);
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Kohortlar yüklenemedi");
    } finally {
      setBusy("");
    }
  }, []);
  useEffect(() => { void Promise.resolve().then(load); }, [load]);

  const patch = (p: Partial<CohortDefinition>) => { setDef((d) => ({ ...d, ...p })); setPreview(null); setMsg(""); };
  const toggleModality = (m: CohortModality) => patch({
    modalities: def.modalities.includes(m)
      ? def.modalities.filter((x) => x !== m)
      : [...def.modalities, m],
  });

  const doPreview = async () => {
    setBusy("preview"); setErr(""); setMsg("");
    try {
      const r = await apiFetch("/api/cohorts/preview", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ definition: def }),
      });
      const d = (await r.json().catch(() => ({}))) as Preview & { error?: string };
      if (!r.ok) throw new Error(d.error ?? `HTTP ${r.status}`);
      setPreview(d);
    } catch (e) {
      setPreview(null);
      setErr(e instanceof Error ? e.message : "Önizleme başarısız");
    } finally { setBusy(""); }
  };

  const save = async () => {
    if (!canEdit) return;
    setBusy("save"); setErr(""); setMsg("");
    try {
      const r = await apiFetch("/api/cohorts", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name, definition: def }),
      });
      const d = (await r.json().catch(() => ({}))) as { cohort?: Saved; error?: string };
      if (!r.ok) throw new Error(d.error ?? `HTTP ${r.status}`);
      setMsg(`Kohort kaydedildi (#${d.cohort?.id}); dışa aktarım manifesttir, hasta kimliği içermez.`);
      setName("");
      await load();
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Kohort kaydedilemedi");
    } finally { setBusy(""); }
  };

  const remove = async (c: Saved) => {
    if (!canEdit) return;
    if (typeof window !== "undefined" && !window.confirm(`«${c.name}» kohortu silinsin mi? Çalışmalar/raporlar silinmez.`)) return;
    setBusy("delete"); setErr(""); setMsg("");
    try {
      const r = await apiFetch(`/api/cohorts/${c.id}`, { method: "DELETE" });
      const d = (await r.json().catch(() => ({}))) as { error?: string };
      if (!r.ok) throw new Error(d.error ?? `HTTP ${r.status}`);
      setMsg("Kohort silindi (çalışma ve raporlara dokunulmadı).");
      await load();
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Kohort silinemedi");
    } finally { setBusy(""); }
  };

  // ── Zamanlanmış dışa aktarım (h-cohort) ──
  const [sched, setSched] = useState<{ cohortId: number; name: string; schedule: CohortSchedule | null; nextDueAt: string | null } | null>(null);
  const [schedEnabled, setSchedEnabled] = useState(true);
  const [schedFormat, setSchedFormat] = useState<"csv" | "json">("csv");
  const [schedHours, setSchedHours] = useState("24");
  const [exports, setExports] = useState<CohortExportMeta[]>([]);
  const [schedBusy, setSchedBusy] = useState<"" | "load" | "save" | "clear" | "exports">("");

  const loadSchedule = async (c: Saved) => {
    setSchedBusy("load"); setErr(""); setMsg("");
    try {
      const r = await apiFetch(`/api/cohorts/${c.id}/schedule`);
      const d = (await r.json().catch(() => ({}))) as { schedule?: CohortSchedule | null; nextDueAt?: string | null; error?: string };
      if (!r.ok) throw new Error(d.error ?? `HTTP ${r.status}`);
      const s = d.schedule ?? null;
      setSched({ cohortId: c.id, name: c.name, schedule: s, nextDueAt: d.nextDueAt ?? null });
      setSchedEnabled(s?.enabled ?? true);
      setSchedFormat(s?.format ?? "csv");
      setSchedHours(String(s?.intervalHours ?? 24));
      setExports([]);
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Zamanlama yüklenemedi");
    } finally {
      setSchedBusy("");
    }
  };

  const saveSchedule = async () => {
    if (!sched || !canEdit || schedBusy !== "") return;
    setSchedBusy("save"); setErr(""); setMsg("");
    try {
      const r = await apiFetch(`/api/cohorts/${sched.cohortId}/schedule`, {
        method: "PUT", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ enabled: schedEnabled, format: schedFormat, intervalHours: Number(schedHours) }),
      });
      const d = (await r.json().catch(() => ({}))) as { schedule?: CohortSchedule; nextDueAt?: string | null; error?: string };
      if (!r.ok) throw new Error(d.error ?? `HTTP ${r.status}`);
      if (d.schedule) setSched({ ...sched, schedule: d.schedule, nextDueAt: d.nextDueAt ?? nextDueAt(d.schedule) });
      setMsg("Zamanlama kaydedildi. Vadesi gelen turda sweep çalıştırır; kayıtlar «Dışa aktarım geçmişi» listededir.");
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Zamanlama kaydedilemedi");
    } finally {
      setSchedBusy("");
    }
  };

  const clearSchedule = async () => {
    if (!sched || !canEdit || schedBusy !== "") return;
    setSchedBusy("clear"); setErr(""); setMsg("");
    try {
      const r = await apiFetch(`/api/cohorts/${sched.cohortId}/schedule`, { method: "DELETE" });
      const d = (await r.json().catch(() => ({}))) as { error?: string };
      if (!r.ok) throw new Error(d.error ?? `HTTP ${r.status}`);
      setSched({ ...sched, schedule: null, nextDueAt: null });
      setMsg("Zamanlama kaydı kaldırıldı. Geçmiş dışa aktarımlar korunur.");
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Zamanlama kaldırılamadı");
    } finally {
      setSchedBusy("");
    }
  };

  const loadExports = async () => {
    if (!sched || schedBusy !== "") return;
    setSchedBusy("exports"); setErr("");
    try {
      const r = await apiFetch(`/api/cohorts/${sched.cohortId}/schedule/exports`);
      const d = (await r.json().catch(() => ({}))) as { exports?: CohortExportMeta[]; error?: string };
      if (!r.ok) throw new Error(d.error ?? `HTTP ${r.status}`);
      setExports(d.exports ?? []);
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Geçmiş yüklenemedi");
    } finally {
      setSchedBusy("");
    }
  };

  const loadStats = async (c: Saved) => {
    setBusy("stats"); setErr("");
    try {
      const r = await apiFetch(`/api/cohorts/${c.id}/stats`);
      const d = (await r.json().catch(() => ({}))) as { stats?: CohortStats; error?: string };
      if (!r.ok) throw new Error(d.error ?? `HTTP ${r.status}`);
      if (d.stats) setSavedStats({ id: c.id, name: c.name, stats: d.stats });
    } catch (e) {
      setErr(e instanceof Error ? e.message : "İstatistik yüklenemedi");
    } finally { setBusy(""); }
  };

  const field = "min-h-9 rounded border border-[var(--t30)] bg-[var(--t10)] px-2 py-1.5 text-[var(--sl200)]";
  return (
    <div className="min-h-0 flex-1 overflow-auto px-4 py-3 text-xs">
      <div className="mb-3 rounded border border-[var(--t25)] bg-[var(--t08)] px-3 py-2 text-[11px] text-[var(--sl400)]">
        Kohort <b className="text-[var(--sl200)]">kaydedilmiş bir süzgeçtir</b>; hasta seçmez. Önizleme ve CSV/JSON manifesti
        <b className="text-[var(--sl200)]"> hasta adı/numarası içermez</b> (UID, modalite, bölge, tarih, kesit, durum, triyaj, rapor durumu).
        UID PACS&apos;te yeniden kimliklendirilebilir; dışa aktarım denetime yazılır.
      </div>

      {err && <div role="alert" className="mb-2 rounded border border-rose-400/40 bg-rose-500/10 px-2 py-1.5 font-semibold text-[var(--ac-rose200)]">{err}</div>}
      {msg && <div role="status" aria-live="polite" className="mb-2 rounded border border-emerald-400/30 bg-emerald-500/10 px-2 py-1.5 text-[var(--ac-emerald200)]">{msg}</div>}

      <div className="mb-3 flex flex-wrap items-end gap-2">
        <label className="flex flex-col gap-1"><span className="text-[10px] text-[var(--sl500)]">Modaliteler</span>
          <span className="flex flex-wrap gap-1">
            {COHORT_MODALITIES.map((m) => (
              <button key={m} type="button" aria-pressed={def.modalities.includes(m)} onClick={() => toggleModality(m)}
                className={`min-h-9 cursor-pointer rounded border px-2 font-mono text-[11px] font-bold ${def.modalities.includes(m) ? "border-cyan-400/60 bg-cyan-500/20 text-[var(--ac-cyan200)]" : "border-[var(--t30)] text-[var(--sl400)]"}`}>{m}</button>
            ))}
          </span>
        </label>
        <label className="flex flex-col gap-1"><span className="text-[10px] text-[var(--sl500)]">Bölge içerir</span>
          <input value={def.bodyPart} onChange={(e) => patch({ bodyPart: e.target.value })} placeholder="Toraks, Beyin…" className={`${field} w-36`} />
        </label>
        <label className="flex flex-col gap-1"><span className="text-[10px] text-[var(--sl500)]">Başlangıç</span>
          <input type="date" value={def.from} onChange={(e) => patch({ from: e.target.value })} className={field} />
        </label>
        <label className="flex flex-col gap-1"><span className="text-[10px] text-[var(--sl500)]">Bitiş</span>
          <input type="date" value={def.to} onChange={(e) => patch({ to: e.target.value })} className={field} />
        </label>
        <label className="flex flex-col gap-1"><span className="text-[10px] text-[var(--sl500)]">Durum</span>
          <select value={def.workStatus} onChange={(e) => patch({ workStatus: e.target.value as CohortDefinition["workStatus"] })} className={field}>
            {Object.entries(STATUS_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </select>
        </label>
        <label className="flex flex-col gap-1"><span className="text-[10px] text-[var(--sl500)]">Rapor</span>
          <select value={def.reportStatus} onChange={(e) => patch({ reportStatus: e.target.value as CohortDefinition["reportStatus"] })} className={field}>
            {Object.entries(REPORT_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </select>
        </label>
        <label className="flex flex-col gap-1"><span className="text-[10px] text-[var(--sl500)]">Triyaj ≥ {def.triageMin.toFixed(2)}</span>
          <input type="range" min={0} max={1} step={0.05} value={def.triageMin} onChange={(e) => patch({ triageMin: Number(e.target.value) })} className="w-32" />
        </label>
        <label className="flex flex-col gap-1"><span className="text-[10px] text-[var(--sl500)]">Kesit ≥</span>
          <input type="number" min={0} max={100000} value={def.minSlices} onChange={(e) => patch({ minSlices: Math.max(0, Math.trunc(Number(e.target.value) || 0)) })} className={`${field} w-24`} />
        </label>
        <button type="button" onClick={() => void doPreview()} disabled={busy !== ""}
          className="min-h-9 cursor-pointer rounded bg-cyan-500 px-3 font-bold text-[var(--sl950)] hover:bg-cyan-400 disabled:opacity-50">{busy === "preview" ? "Süzülüyor…" : "Önizle"}</button>
      </div>

      <div className="mb-3 flex flex-wrap items-center gap-2 border-y border-[var(--t18)] py-2">
        <span className="text-[11px] text-[var(--sl500)]">{cohortSummary(def)}</span>
        {preview && (
          <span className="rounded border border-cyan-400/40 bg-cyan-500/10 px-2 py-0.5 font-mono text-[11px] font-bold text-[var(--ac-cyan200)]">
            {preview.count}{preview.truncated ? "+" : ""} çalışma{preview.truncated ? " (üst sınır)" : ""}
          </span>
        )}
        <span className="ml-auto flex items-center gap-2">
          <input value={name} onChange={(e) => setName(e.target.value)} maxLength={80} placeholder="Kohort adı…" aria-label="Kohort adı" className={`${field} w-52`} />
          <button type="button" onClick={() => void save()} disabled={!canEdit || busy !== "" || !name.trim()}
            title={canEdit ? "Kohortu kaydet" : "Kaydetme yalnız radyolog/yöneticide"}
            className="min-h-9 cursor-pointer rounded border border-emerald-400/50 bg-emerald-500/15 px-3 font-bold text-[var(--ac-emerald200)] disabled:opacity-40">Kaydet</button>
        </span>
      </div>

      {preview && (
        <div className="mb-4">
          <h3 className="mb-1 text-[11px] font-bold uppercase tracking-wide text-[var(--sl500)]">Önizleme istatistikleri</h3>
          <div className="mb-2 rounded border border-cyan-400/30 bg-cyan-500/[0.06] px-3 py-2 text-[11px] text-[var(--sl300)]">
            {cohortStatsSummary(preview.stats)}
            {preview.stats.byModality && Object.keys(preview.stats.byModality).length > 0 && (
              <div className="mt-1 flex flex-wrap gap-1">
                {Object.entries(preview.stats.byModality).sort((a, b) => b[1] - a[1]).map(([m, n]) => (
                  <span key={m} className="rounded bg-[var(--t20)] px-1.5 py-0.5 font-mono text-[10px]">{m}: {n}</span>
                ))}
              </div>
            )}
            {preview.stats.byBodyPart.length > 0 && (
              <div className="mt-1 flex flex-wrap gap-1">
                {preview.stats.byBodyPart.map((b) => (
                  <span key={b.label} className="rounded bg-[var(--t20)] px-1.5 py-0.5 text-[10px]">{b.label}: {b.count}</span>
                ))}
              </div>
            )}
          </div>
          <h3 className="mb-1 text-[11px] font-bold uppercase tracking-wide text-[var(--sl500)]">Önizleme (ilk {preview.rows.length} satır — manifest alanları)</h3>
          <div className="overflow-auto rounded border border-[var(--t18)]">
            <table className="w-full border-collapse text-[11px]">
              <thead className="bg-[var(--t10)] text-left text-[var(--sl500)]"><tr>{["Çalışma UID", "Modalite", "Bölge", "Tarih", "Kesit", "Durum", "Triyaj", "Rapor"].map((h) => <th key={h} className="px-2 py-1.5 font-semibold">{h}</th>)}</tr></thead>
              <tbody>
                {preview.rows.length === 0 && <tr><td colSpan={8} className="px-2 py-4 text-center text-[var(--sl500)]">Eşleşen çalışma yok.</td></tr>}
                {preview.rows.map((r) => (
                  <tr key={r.studyUid} className="hover:bg-[var(--t14)]">
                    <td className="max-w-[190px] truncate px-2 py-1 font-mono text-[10px] text-[var(--sl400)]" title={r.studyUid}>{r.studyUid}</td>
                    <td className="px-2 py-1 font-bold text-[var(--ac-cyan300)]">{r.modality}</td>
                    <td className="max-w-[140px] truncate px-2 py-1 text-[var(--sl300)]">{r.bodyPart}</td>
                    <td className="px-2 py-1 text-[var(--sl400)]">{r.studyDate}</td>
                    <td className="px-2 py-1 text-[var(--sl400)]">{r.sliceCount}</td>
                    <td className="px-2 py-1 text-[var(--sl300)]">{STATUS_LABEL[r.workStatus] ?? r.workStatus}</td>
                    <td className="px-2 py-1 font-mono text-[var(--sl400)]">{r.triageScore.toFixed(2)}</td>
                    <td className="px-2 py-1 text-[var(--sl400)]">{r.reportStatus || "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      <h3 className="mb-1 text-[11px] font-bold uppercase tracking-wide text-[var(--sl500)]">Kayıtlı kohortlar {busy === "list" ? "…" : `(${saved.length})`}</h3>
      {saved.length === 0 ? <p className="text-[11px] text-[var(--sl600)]">Henüz kayıtlı kohort yok.</p> : (
        <ul className="space-y-1">
          {saved.map((c) => (
            <li key={c.id} className="flex flex-wrap items-center gap-2 rounded border border-[var(--t18)] px-2 py-1.5">
              <span className="font-semibold text-[var(--sl100)]">{c.name}</span>
              <span className="text-[10px] text-[var(--sl500)]">{cohortSummary(c.definition)}</span>
              <span className="text-[10px] text-[var(--sl600)]">{c.createdByName || "—"} · {when(c.createdAt)}</span>
              <span className="ml-auto flex items-center gap-1">
                <button type="button" onClick={() => { setDef(c.definition); setPreview(null); setName(c.name); setMsg("Kohort forma yüklendi."); }}
                  className="min-h-8 cursor-pointer rounded border border-[var(--t30)] px-2 text-[11px] text-[var(--sl300)] hover:text-white">Yükle</button>
                <a href={`/api/cohorts/${c.id}/export?format=csv`} className="min-h-8 rounded border border-[var(--t30)] px-2 py-1 text-[11px] text-[var(--ac-cyan300)]" title="De-identified CSV manifest">CSV</a>
                <a href={`/api/cohorts/${c.id}/export?format=json`} className="min-h-8 rounded border border-[var(--t30)] px-2 py-1 text-[11px] text-[var(--ac-cyan300)]" title="De-identified JSON manifest">JSON</a>
                <a href={`/api/cohorts/${c.id}/export?format=dicom-zip`} className="min-h-8 rounded border border-[var(--t30)] px-2 py-1 text-[11px] text-[var(--ac-cyan300)]" title="PACS'ten çekilip anonimleştirilmiş DICOM ZIP (PACS gerekli; en çok 25 çalışma / 250 instance, kırpma ZIP içinde yazılır)">DICOM ZIP</a>
                <button type="button" onClick={() => void loadStats(c)} disabled={busy !== ""} title="Kohort istatistiklerini gör"
                  className="min-h-8 cursor-pointer rounded border border-[var(--t30)] px-2 text-[11px] text-[var(--sl300)] hover:text-white disabled:opacity-40">İstatistik</button>
                <button type="button" onClick={() => void loadSchedule(c)} disabled={busy !== ""} title="Zamanlanmış dışa aktarım ayarını aç"
                  className="min-h-8 cursor-pointer rounded border border-[var(--t30)] px-2 text-[11px] text-[var(--ac-cyan300)] disabled:opacity-40">Zamanlama</button>
                <button type="button" onClick={() => void remove(c)} disabled={!canEdit || busy !== ""} title={canEdit ? "Kohortu sil" : "Silme yetkiniz yok"}
                  className="min-h-8 cursor-pointer rounded border border-rose-400/40 px-2 text-[11px] text-[var(--ac-rose300)] disabled:opacity-40">Sil</button>
              </span>
            </li>
          ))}
        </ul>
      )}

      {sched && (
        <div className="mt-3 rounded border border-[var(--t25)] bg-[var(--t08)] p-3 text-[11px] text-[var(--sl300)]" role="region" aria-label={`Zamanlama: ${sched.name}`}>
          <div className="mb-2 flex items-center gap-2">
            <h3 className="font-bold uppercase tracking-wide text-[var(--sl200)]">Zamanlanmış dışa aktarım — {sched.name}</h3>
            <button type="button" onClick={() => setSched(null)} className="ml-auto text-[10px] text-[var(--sl500)] hover:text-white">✕ kapat</button>
          </div>
          <p className="mb-2 text-[10px] text-[var(--sl600)]">
            Vadesi gelen turda <code>POST /api/cohorts/schedule/sweep</code> (Bearer <code>CRON_SECRET</code> ya da yönetici oturumu)
            çalıştırır; çıktı şifreli nesneye yazılır ve kayıt meta+SHA-256 ile saklanır. Kohort artık yoksa tur hata yazar ve atlar.
            {sched.nextDueAt ? <> Sonraki vade tahmini: <b>{when(sched.nextDueAt)}</b> ({sched.nextDueAt}).</> : null}
            {sched.schedule?.lastRunAt ? (
              <> Son koşu: {when(sched.schedule.lastRunAt)} · durum: {sched.schedule.lastStatus ?? "—"}
                {sched.schedule.lastStatus === "hata" && sched.schedule.lastError ? ` (${sched.schedule.lastError})` : ""}.</>
            ) : null}
          </p>
          <div className="flex flex-wrap items-end gap-2">
            <label className="flex items-center gap-1.5 text-[11px]">
              <input type="checkbox" checked={schedEnabled} disabled={!canEdit} onChange={(e) => setSchedEnabled(e.target.checked)} />
              Etkin
            </label>
            <label className="flex flex-col gap-1"><span className="text-[10px] text-[var(--sl500)]">Biçim</span>
              <select value={schedFormat} disabled={!canEdit} onChange={(e) => setSchedFormat(e.target.value as "csv" | "json")} className={`${field} min-h-9`}>
                <option value="csv">CSV manifest</option>
                <option value="json">JSON manifest</option>
              </select>
            </label>
            <label className="flex flex-col gap-1"><span className="text-[10px] text-[var(--sl500)]">Aralık (saat {COHORT_INTERVAL_BOUNDS.min}–{COHORT_INTERVAL_BOUNDS.max})</span>
              <input type="number" min={COHORT_INTERVAL_BOUNDS.min} max={COHORT_INTERVAL_BOUNDS.max} step="1" value={schedHours} disabled={!canEdit}
                onChange={(e) => setSchedHours(e.target.value)} className={`${field} w-24`} />
            </label>
            <button type="button" onClick={() => void saveSchedule()} disabled={!canEdit || schedBusy !== ""} title={canEdit ? "Zamanlamayı kaydet" : "Kaydetme yetkiniz yok"}
              className="min-h-9 cursor-pointer rounded bg-cyan-600 px-3 text-[11px] font-bold text-white disabled:opacity-40">
              {schedBusy === "save" ? "Kaydediliyor…" : "Kaydet"}
            </button>
            {sched.schedule && (
              <button type="button" onClick={() => void clearSchedule()} disabled={!canEdit || schedBusy !== ""} title="Zamanlama kaydını kaldır (geçmiş korunur)"
                className="min-h-9 cursor-pointer rounded border border-rose-400/40 px-2 text-[11px] text-[var(--ac-rose300)] disabled:opacity-40">Kaldır</button>
            )}
            <button type="button" onClick={() => void loadExports()} disabled={schedBusy !== ""} title="Geçmiş dışa aktarımları listele"
              className="min-h-9 cursor-pointer rounded border border-[var(--t30)] px-2 text-[11px] text-[var(--sl300)] hover:text-white disabled:opacity-40">
              {schedBusy === "exports" ? "Yükleniyor…" : "Dışa aktarım geçmişi"}
            </button>
          </div>
          {exports.length > 0 && (
            <ul className="mt-2 space-y-1">
              {exports.map((x) => (
                <li key={x.id} className="flex flex-wrap items-center gap-2 rounded border border-[var(--t18)] px-2 py-1.5">
                  <span className="font-mono">{x.fileName}</span>
                  <span className="text-[10px] text-[var(--sl500)]">{x.format.toUpperCase()} · {x.rowCount} satır{x.truncated ? " (kırpıldı)" : ""} · {x.size} B · {when(x.createdAt)} · sha256 <span className="font-mono">{x.sha256.slice(0, 12)}…</span></span>
                  <a href={`/api/cohorts/${sched.cohortId}/schedule/exports?download=${x.id}`} className="ml-auto rounded border border-[var(--t30)] px-2 py-1 text-[10px] text-[var(--ac-cyan300)]">İndir</a>
                </li>
              ))}
            </ul>
          )}
          {exports.length === 0 && schedBusy !== "exports" && sched.schedule && (
            <p className="mt-2 text-[10px] text-[var(--sl600)]">Kayıt yok — «Dışa aktarım geçmişi» ile dene.</p>
          )}
        </div>
      )}

      {savedStats && (
        <div className="mt-3 rounded border border-cyan-400/30 bg-cyan-500/[0.06] p-3 text-[11px] text-[var(--sl300)]">
          <div className="mb-1 flex items-center gap-2">
            <h3 className="font-bold uppercase tracking-wide text-[var(--ac-cyan200)]">Kohort istatistikleri — {savedStats.name}</h3>
            <button type="button" onClick={() => setSavedStats(null)} className="ml-auto text-[10px] text-[var(--sl500)] hover:text-white">✕ kapat</button>
          </div>
          <p className="mb-2">{cohortStatsSummary(savedStats.stats)}</p>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <div>
              <div className="mb-0.5 text-[10px] font-bold uppercase text-[var(--sl500)]">Modalite</div>
              <div className="flex flex-wrap gap-1">
                {Object.entries(savedStats.stats.byModality).sort((a, b) => b[1] - a[1]).map(([m, n]) => (
                  <span key={m} className="rounded bg-[var(--t20)] px-1.5 py-0.5 font-mono text-[10px]">{m}: {n}</span>
                ))}
              </div>
            </div>
            <div>
              <div className="mb-0.5 text-[10px] font-bold uppercase text-[var(--sl500)]">Durum</div>
              <div className="flex flex-wrap gap-1">
                {Object.entries(savedStats.stats.byWorkStatus).map(([s, n]) => (
                  <span key={s} className="rounded bg-[var(--t20)] px-1.5 py-0.5 text-[10px]">{s || "—"}: {n}</span>
                ))}
              </div>
            </div>
            <div>
              <div className="mb-0.5 text-[10px] font-bold uppercase text-[var(--sl500)]">Bölge (en çok {savedStats.stats.byBodyPart.length})</div>
              <div className="flex flex-wrap gap-1">
                {savedStats.stats.byBodyPart.map((b) => (
                  <span key={b.label} className="rounded bg-[var(--t20)] px-1.5 py-0.5 text-[10px]">{b.label}: {b.count}</span>
                ))}
              </div>
            </div>
            <div>
              <div className="mb-0.5 text-[10px] font-bold uppercase text-[var(--sl500)]">Kesit / triyaj</div>
              <div className="font-mono text-[10px]">
                kesit: {savedStats.stats.slices.total} toplam · {savedStats.stats.slices.min}–{savedStats.stats.slices.max} (ort {savedStats.stats.slices.median})
                <br />
                triyaj: {savedStats.stats.triage.min.toFixed(2)}–{savedStats.stats.triage.max.toFixed(2)} (ort {savedStats.stats.triage.mean.toFixed(2)}, yüksek {savedStats.stats.triage.high})
              </div>
            </div>
          </div>
        </div>
      )}
      <p className="mt-3 text-[10px] text-[var(--sl600)]">
        Sınır: en çok 5000 çalışma (üst sınır aşılırsa dışa aktarımda <code>x-cohort-truncated</code> başlığı yazılır), bölge araması
        SQL <code>lower()</code> ile yapılır (Türkçe İ/ı katlaması tam değildir), tanımda serbest metin bölge dışında yoktur.
      </p>
    </div>
  );
}
