"use client";

/**
 * Ölçümleri sunucu geçmişine yazma paneli (c-measure-history).
 *
 * Ekrandaki uzunluk/elipsoid/dikdörtgen ölçümlerini, **kullanıcının verdiği
 * etiketlerle** `measurement_history` tablosuna yazar. Etiketler trend
 * eşleşmesinin anahtarıdır (hasta + tarih + etiket tekil); bu yüzden aynı
 * lezyona sonraki tetkikte de aynı etiket verilmelidir.
 *
 * Uydurma değer yazılmaz: ölçülemeyen türler (açı/Cobb/ok/çokgen/elips) listede
 * görünmez, geçersiz ölçüler (0 mm / >500 mm) atlanır ve kaçının atlandığı yazılır.
 */
import { useMemo, useRef, useState } from "react";
import type { Annotation } from "@/lib/types";
import { apiFetch } from "@/lib/csrfClient";
import { useEscapeKey } from "@/lib/useEscapeKey";
import { useFocusTrap } from "@/lib/useFocusTrap";
import { KIND_LABEL } from "@/lib/geometry";
import { buildHistoryEntries, historyCandidates, scaleOrDefault } from "@/lib/measurementHistoryBridge";

interface Props {
  patientId: string;
  patientName?: string;
  /** ISO (yyyy-mm-dd). */
  studyDate: string;
  anatomy?: string;
  annotations: Annotation[];
  pxMm: number;
  onClose: () => void;
  /** Başarılı yazımdan sonra (trend panelini tazelemek için). */
  onSaved?: (saved: number) => void;
}

export default function MeasurementHistoryWriter({
  patientId, patientName, studyDate, anatomy, annotations, pxMm, onClose, onSaved,
}: Props) {
  const dialogRef = useRef<HTMLDivElement>(null);
  useFocusTrap(dialogRef);
  useEscapeKey(onClose);

  const scale = useMemo(() => scaleOrDefault(pxMm), [pxMm]);
  const { candidates, skipped } = useMemo(
    () => historyCandidates(annotations, scale.pxMm),
    [annotations, scale.pxMm],
  );

  const [labels, setLabels] = useState<Record<string, string>>({});
  const [selected, setSelected] = useState<Set<string>>(() => new Set(candidates.map((c) => c.id)));
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  const [error, setError] = useState("");

  const toggle = (id: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const effectiveLabel = (id: string, fallback: string) => labels[id] ?? fallback;

  const save = async () => {
    if (busy) return;
    setBusy(true); setMsg(""); setError("");
    try {
      const { entries, skipped: buildSkipped } = buildHistoryEntries({
        candidates,
        labels,
        selectedIds: [...selected],
        patientId,
        patientName,
        studyDate,
        anatomy,
      });
      if (entries.length === 0) {
        setError("Yazılacak geçerli ölçüm yok. En az bir ölçüm seçin ve etiket girin.");
        return;
      }
      const r = await apiFetch("/api/measurements", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ entries }),
      });
      const d = (await r.json().catch(() => ({}))) as { ok?: boolean; saved?: number; rejected?: number[]; error?: string };
      if (!r.ok || !d.ok) throw new Error(d.error ?? `Sunucu hatası (${r.status})`);
      const savedN = d.saved ?? entries.length;
      const rejectedN = Array.isArray(d.rejected) ? d.rejected.length : 0;
      const notes = [
        `${savedN} ölçüm sunucuya yazıldı.`,
        rejectedN > 0 ? `${rejectedN} kayıt sunucuda reddedildi.` : "",
        buildSkipped + skipped > 0 ? `${buildSkipped + skipped} ölçüm geçersiz olduğu için atlandı.` : "",
      ].filter(Boolean);
      setMsg(notes.join(" "));
      onSaved?.(savedN);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Ölçümler yazılamadı");
    } finally {
      setBusy(false);
    }
  };

  const hasPatient = patientId.trim().length > 0;
  const dateOk = /^\d{4}-\d{2}-\d{2}$/.test(studyDate.trim().slice(0, 10));

  return (
    <div
      ref={dialogRef}
      tabIndex={-1}
      role="dialog"
      aria-modal="true"
      aria-label="Ölçümleri sunucu geçmişine yaz"
      className="fixed inset-0 z-[70] flex items-center justify-center bg-black/70 p-4"
      data-testid="measure-history-writer"
    >
      <div className="flex max-h-[88vh] w-full max-w-2xl flex-col overflow-hidden rounded-xl border border-[var(--t39)] bg-[var(--t05)] text-xs text-[var(--sl200)] shadow-2xl">
        <div className="flex items-center justify-between border-b border-[var(--t25)] px-4 py-2">
          <div>
            <b className="text-sm text-[var(--sl100)]">Ölçümleri sunucu geçmişine yaz</b>
            <div className="text-[10px] text-[var(--sl500)]">
              {patientId || "hasta kimliği yok"} · {studyDate || "tarih yok"} · {candidates.length} yazılabilir ölçüm
            </div>
          </div>
          <button type="button" onClick={onClose} aria-label="Kapat" className="cursor-pointer rounded border border-[var(--t39)] px-2 py-0.5 hover:bg-[var(--t26)]">✕</button>
        </div>

        <div className="min-h-0 flex-1 overflow-auto px-4 py-3">
          {!hasPatient || !dateOk ? (
            <p className="rounded border border-rose-400/40 bg-rose-400/10 px-2 py-1.5 text-[11px] text-[var(--ac-rose200)]">
              Hasta kimliği ve geçerli tetkik tarihi olmadan ölçüm yazılamaz; trend eşleşmesi bu alanlara bağlıdır.
            </p>
          ) : candidates.length === 0 ? (
            <p className="text-[11px] text-[var(--sl400)]">
              Ekranda yazılabilir ölçüm yok. Yalnız uzunluk, elipsoid ve dikdörtgen ölçümleri geçmişe yazılır;
              açı/Cobb/ok ve yalnız alan veren çokgen/elips kaydedilmez.
            </p>
          ) : (
            <>
              <p className="text-[10.5px] leading-relaxed text-[var(--sl400)]">
                Etiket, aynı lezyonun sonraki tetkiklerde eşleşmesini sağlar. <b>Sürümler arasında aynı etiketi kullanın</b>;
                etiketi değiştirirseniz trend yeni bir seri olarak başlar.
              </p>
              {scale.assumed && (
                <p className="mt-1 rounded border border-amber-400/40 bg-amber-400/10 px-2 py-1 text-[10.5px] text-[var(--ac-amber200)]">
                  Piksel/mm ölçeği seride yok; ölçüler 1 px = 1 mm varsayımıyla hesaplandı. Kalibrasyon yapılmadan
                  yazılan değerler karşılaştırma için güvenilir değildir.
                </p>
              )}
              <ul className="mt-2 space-y-1.5">
                {candidates.map((c) => (
                  <li key={c.id} className="flex flex-wrap items-center gap-2 rounded border border-[var(--t25)] bg-[var(--t10)] px-2 py-1.5">
                    <label className="flex items-center gap-1.5">
                      <input
                        type="checkbox"
                        checked={selected.has(c.id)}
                        onChange={() => toggle(c.id)}
                        aria-label={`${KIND_LABEL[c.kind]} ölçümünü yaz`}
                      />
                      <span className="font-mono text-[10px] text-[var(--sl500)]">K{c.slice + 1}</span>
                    </label>
                    <span className="w-24 shrink-0 text-[10.5px] text-[var(--sl300)]">{KIND_LABEL[c.kind]}</span>
                    <span className="w-20 shrink-0 font-mono text-[10.5px] font-bold text-[var(--ac-cyan200)]">{c.longMm} mm</span>
                    <span className="w-16 shrink-0 font-mono text-[10px] text-[var(--sl400)]">{c.hu === null ? "—" : `${c.hu} HU`}</span>
                    <input
                      value={effectiveLabel(c.id, c.defaultLabel)}
                      onChange={(e) => setLabels((prev) => ({ ...prev, [c.id]: e.target.value }))}
                      maxLength={128}
                      aria-label={`${KIND_LABEL[c.kind]} ölçümünün etiketi`}
                      className="min-w-0 flex-1 rounded border border-[var(--t30)] bg-[var(--t05)] px-1.5 py-0.5 text-[11px] text-[var(--sl100)]"
                    />
                  </li>
                ))}
              </ul>
            </>
          )}

          {msg && <p className="mt-2 text-[11px] font-semibold text-[var(--ac-emerald300)]" role="status">✓ {msg}</p>}
          {error && <p className="mt-2 text-[11px] font-semibold text-[var(--ac-rose300)]" role="alert">{error}</p>}
          <p className="mt-2 text-[10px] leading-relaxed text-[var(--sl500)]">
            Yazılan ölçümler denetim kaydına işlenir ve trend panelinde (☁ Sunucu geçmişi) lezyon bazlı görünür.
            Değerler hekim ölçümüdür; otomatik tanı değildir.
          </p>
        </div>

        <div className="flex shrink-0 items-center justify-end gap-2 border-t border-[var(--t25)] px-4 py-2">
          <button type="button" onClick={onClose} className="cursor-pointer rounded border border-[var(--t39)] px-3 py-1 hover:bg-[var(--t26)]">Kapat</button>
          <button
            type="button"
            data-help-id="gecmis-kaydet" onClick={() => void save()}
            disabled={busy || selected.size === 0 || !hasPatient || !dateOk}
            className="cursor-pointer rounded bg-cyan-500 px-3 py-1 font-bold text-[var(--sl950)] hover:bg-cyan-400 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {busy ? "Yazılıyor…" : `${selected.size} ölçümü yaz`}
          </button>
        </div>
      </div>
    </div>
  );
}
