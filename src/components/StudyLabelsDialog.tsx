"use client";

import { useEffect, useRef, useState } from "react";
import { apiFetch } from "@/lib/csrfClient";
import { useEscapeKey } from "@/lib/useEscapeKey";
import { useFocusTrap } from "@/lib/useFocusTrap";
import {
  mergeLabelVocabulary, type ActiveStudyLabel, type StudyLabelDefView, type StudyLabelEvent,
} from "@/lib/studyLabels";

interface Res {
  ok?: boolean;
  changed?: boolean;
  reason?: string | null;
  version?: number;
  labels?: ActiveStudyLabel[];
  history?: StudyLabelEvent[];
  vocabulary?: StudyLabelDefView[];
  /** Etiket eklendiğinde zil bildirimi yazıldı mı (yalnız acil/ikinci okuma). */
  notified?: boolean;
  dispatched?: { channels?: number; ok?: number };
  error?: string;
}

const TONE: Record<string, string> = {
  violet: "border-violet-400/50 bg-violet-500/15 text-[var(--ac-violet200)]",
  amber: "border-amber-400/50 bg-amber-500/15 text-[var(--ac-yellow200)]",
  rose: "border-rose-400/50 bg-rose-500/15 text-[var(--ac-rose200)]",
  sky: "border-sky-400/50 bg-sky-500/15 text-[var(--ac-cyan200)]",
  cyan: "border-cyan-400/50 bg-cyan-500/15 text-[var(--ac-cyan200)]",
  emerald: "border-emerald-400/50 bg-emerald-500/15 text-[var(--ac-emerald200)]",
  slate: "border-[var(--t39)] bg-[var(--t17)] text-[var(--sl300)]",
};

const actionLabel = (a: string) => (a === "kaldir" ? "kaldırdı" : "ekledi");
const when = (iso: string) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString("tr-TR");
};

/**
 * Ekip çalışma etiketleri (h-label).
 *
 * Etiketler sabit sözlükten seçilir (serbest metin YOK — hasta kimliği
 * taşıyamaz). Ekleme/kaldırma append-only geçmişe yazılır; sürüm numarası ve
 * "kim ne zaman" listesi ekip tarafından görülür. Yazma yalnız radyolog/
 * yöneticide; diğer roller salt okunur görür.
 */
export default function StudyLabelsDialog({
  studyId, studyName, canEdit, onClose,
}: {
  studyId: number;
  studyName: string;
  canEdit: boolean;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useFocusTrap(ref);
  useEscapeKey(onClose);
  const [labels, setLabels] = useState<ActiveStudyLabel[]>([]);
  const [history, setHistory] = useState<StudyLabelEvent[]>([]);
  const [version, setVersion] = useState(0);
  const [loading, setLoading] = useState(true);
  /** Sözlük sunucudan gelir: yerleşik + kuruma özel (emekliler dahil). */
  const [vocabulary, setVocabulary] = useState<StudyLabelDefView[]>(() => mergeLabelVocabulary([]));
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState("");
  const [msg, setMsg] = useState("");

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const r = await apiFetch(`/api/studies/${studyId}/labels`);
        const d = (await r.json().catch(() => ({}))) as Res;
        if (!r.ok) throw new Error(d.error ?? `HTTP ${r.status}`);
        if (cancelled) return;
        setLabels(d.labels ?? []);
        setHistory(d.history ?? []);
        setVersion(d.version ?? 0);
        if (Array.isArray(d.vocabulary) && d.vocabulary.length) setVocabulary(d.vocabulary);
      } catch (e) {
        if (!cancelled) setErr(e instanceof Error ? e.message : "Etiketler yüklenemedi");
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, [studyId]);

  const apply = (d: Res) => {
    if (d.labels) setLabels(d.labels);
    if (d.history) setHistory(d.history);
    if (typeof d.version === "number") setVersion(d.version);
    if (Array.isArray(d.vocabulary) && d.vocabulary.length) setVocabulary(d.vocabulary);
  };

  const toggle = async (id: string) => {
    if (!canEdit || busy) return;
    const active = labels.some((l) => l.id === id);
    setBusy(id);
    setErr("");
    setMsg("");
    try {
      const r = active
        ? await apiFetch(`/api/studies/${studyId}/labels?labelId=${encodeURIComponent(id)}`, { method: "DELETE" })
        : await apiFetch(`/api/studies/${studyId}/labels`, {
            method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ labelId: id }),
          });
      const d = (await r.json().catch(() => ({}))) as Res;
      if (!r.ok) throw new Error(d.error ?? `HTTP ${r.status}`);
      apply(d);
      if (!d.changed) setMsg(d.reason === "zaten" ? "Etiket zaten ekli." : d.reason === "yok" ? "Etiket zaten kaldırılmış." : "Değişiklik yok.");
      else if (active) setMsg("Etiket kaldırıldı (geçmişe yazıldı).");
      else {
        const chan = d.dispatched?.channels ? ` ${d.dispatched.ok ?? 0}/${d.dispatched.channels} kanala iletildi.` : "";
        setMsg(d.notified ? `Etiket eklendi; zil bildirimi yazıldı.${chan}` : "Etiket eklendi; ekip görebilir.");
      }
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Etiket değiştirilemedi");
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="fixed inset-0 z-[70] flex items-center justify-center bg-black/80 p-4 backdrop-blur-sm">
      <div ref={ref} tabIndex={-1} role="dialog" aria-modal="true" aria-label="Ekip çalışma etiketleri" className="flex max-h-[88vh] w-full max-w-lg flex-col overflow-hidden rounded-xl border border-[var(--t34)] bg-[var(--t05)] shadow-2xl">
        <div className="flex items-center gap-3 border-b border-[var(--t25)] px-4 py-3">
          <h2 className="text-sm font-black tracking-wide text-[var(--sl100)]">🏷 Ekip etiketleri</h2>
          <span className="truncate text-[11px] text-[var(--sl500)]">{studyName}</span>
          <button type="button" onClick={onClose} aria-label="Etiket penceresini kapat" className="ml-auto min-h-9 cursor-pointer rounded border border-[var(--t39)] bg-[var(--t17)] px-2.5 py-1 text-xs text-[var(--sl300)] hover:text-white">✕</button>
        </div>
        <div className="min-h-0 flex-1 overflow-auto px-4 py-3">
          <div className="mb-2 flex items-center gap-2 text-[11px] text-[var(--sl500)]">
            <span>Sürüm <b className="font-mono text-[var(--sl300)]">{version}</b></span>
            <span aria-live="polite" className="truncate">{msg}</span>
          </div>
          {err && <div role="alert" className="mb-2 rounded border border-rose-400/40 bg-rose-500/10 px-2 py-1.5 text-[11px] font-semibold text-[var(--ac-rose200)]">{err}</div>}
          {loading ? <div className="py-6 text-center text-xs text-[var(--sl500)]">Yükleniyor…</div> : (
            <div className="flex flex-wrap gap-2">
              {vocabulary.map((d) => {
                const active = labels.some((l) => l.id === d.id);
                const usable = canEdit && (!d.retired || active);
                return (
                  <button
                    key={d.id}
                    type="button"
                    aria-pressed={active}
                    disabled={!usable || busy !== null}
                    data-help-id="etiket-ac-kapat" onClick={() => void toggle(d.id)}
                    title={
                      !canEdit ? "Yalnız radyolog/yönetici etiket değiştirebilir"
                        : d.retired && !active ? "Emekli etiket yeni işaretlemede kullanılmaz"
                        : active ? "Etiketi kaldır" : "Etiketi ekle"
                    }
                    className={`min-h-9 cursor-pointer rounded-full border px-3 text-xs font-bold transition ${active ? TONE[d.tone] : "border-[var(--t30)] text-[var(--sl400)] hover:text-[var(--sl200)]"} disabled:cursor-not-allowed disabled:opacity-50`}
                  >
                    {busy === d.id ? "…" : active ? "✓ " : "+ "}{d.label}
                    {d.custom ? <span className="ml-1 text-[9px] font-normal opacity-70">kurum</span> : null}
                    {d.retired ? <span className="ml-1 text-[9px] font-normal opacity-70">emekli</span> : null}
                  </button>
                );
              })}
            </div>
          )}
          {!canEdit && <p className="mt-3 text-[10px] text-[var(--sl500)]">Salt okunur: etiket ekleme/kaldırma radyolog ve yönetici yetkisindedir.</p>}
          <h3 className="mt-4 border-t border-[var(--t18)] pt-3 text-[11px] font-bold uppercase tracking-wide text-[var(--sl500)]">Geçmiş (silinmez)</h3>
          {history.length === 0 ? <p className="mt-1 text-[11px] text-[var(--sl600)]">Henüz etiket olayı yok.</p> : (
            <ol className="mt-1 space-y-1">
              {history.map((h) => (
                <li key={h.seq} className="flex items-baseline gap-2 text-[11px] text-[var(--sl400)]">
                  <span className="font-mono text-[10px] text-[var(--sl600)]">#{h.seq}</span>
                  <span className="font-semibold text-[var(--sl200)]">{h.authorName || "—"}</span>
                  <span>{vocabulary.find((d) => d.id === h.labelId)?.label ?? h.labelId} {actionLabel(h.action)}</span>
                  <span className="ml-auto shrink-0 text-[10px] text-[var(--sl600)]">{when(h.createdAt)}</span>
                </li>
              ))}
            </ol>
          )}
        </div>
        <div className="border-t border-[var(--t25)] px-4 py-2 text-[10px] text-[var(--sl500)]">
          Etiketler iş akışı işaretidir, klinik karar değildir; serbest metin/not alanı yoktur. Her değişiklik denetim kaydına yazılır.
        </div>
      </div>
    </div>
  );
}
