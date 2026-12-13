"use client";

/**
 * w-pacs — IHE SWF uyum matrisi paneli (Yönetim → Entegrasyon).
 *
 * Her SWF işlemi için bizde çalışan yolu, kaynak dosyayı ve testi gösterir;
 * **iç tutarlılık denetimini** canlı olarak basar (kaynak/test diskte yoksa
 * satır işaretlenir). Amaç iddia değil, kanıt görünürlüğü.
 *
 * Dürüst sınırlar (ekranda da yazılı):
 *  - Bu bir **uyum kanıtı değildir**; IHE bağlantı testi (Connectathon) yapılmadı.
 *  - `tam` yalnız «bizde çalışan bir yol var» demektir; IHE onayı değildir.
 *  - Gerçek PACS uyumu kurumun bağlantı testinde doğrulanır.
 */
import { useCallback, useEffect, useState } from "react";
import { apiFetch } from "@/lib/csrfClient";

interface Tx {
  id: string;
  name: string;
  actor: string;
  level: "full" | "partial" | "absent";
  levelLabel: string;
  ours: string;
  source?: string;
  test?: string;
  gap?: string;
}

interface Audit {
  total: number;
  full: number;
  partial: number;
  absent: number;
  claimable: number;
  summary: string;
  problems: { id: string; problems: string[] }[];
}

const card = "rounded-xl border border-[var(--t30)] bg-[var(--t06)] p-4";

const LEVEL_STYLE: Record<Tx["level"], string> = {
  full: "border-emerald-400/40 bg-emerald-400/10 text-[var(--ac-emerald300)]",
  partial: "border-amber-400/40 bg-amber-400/10 text-amber-200",
  absent: "border-rose-400/30 bg-rose-400/10 text-rose-200",
};

export default function SwfMatrixPanel({ onFlash }: { onFlash: (m: string) => void }) {
  const [rows, setRows] = useState<Tx[]>([]);
  const [audit, setAudit] = useState<Audit | null>(null);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const r = await apiFetch("/api/pacs/swf");
      const d = (await r.json().catch(() => ({}))) as { transactions?: Tx[]; audit?: Audit; error?: string };
      if (!r.ok) { setErr(d.error ?? `Sunucu hatası (${r.status})`); return; }
      setErr("");
      setRows(d.transactions ?? []);
      setAudit(d.audit ?? null);
    } catch {
      setErr("Ağ hatası — SWF matrisi okunamadı.");
    }
  }, []);

  useEffect(() => { void Promise.resolve().then(load); }, [load]);

  const download = async () => {
    setBusy(true);
    try {
      const r = await apiFetch("/api/pacs/swf?format=md");
      if (!r.ok) { setErr(`Rapor indirilemedi (${r.status})`); return; }
      const text = await r.text();
      const blob = new Blob([text], { type: "text/markdown" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = "ihe-swf-uyum-matrisi.md";
      a.click();
      URL.revokeObjectURL(url);
      onFlash("SWF uyum matrisi indirildi (denetime yazıldı).");
    } catch {
      setErr("Ağ hatası — rapor indirilemedi.");
    } finally {
      setBusy(false);
    }
  };

  const badIds = new Set(audit?.problems.map((p) => p.id) ?? []);

  return (
    <div className={card}>
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="text-sm font-bold text-[var(--sl100)]">IHE SWF — uyum matrisi</h2>
        <button
          type="button"
          disabled={busy}
          className="cursor-pointer rounded-lg border border-cyan-400/40 px-2.5 py-1 text-[11px] font-bold text-[var(--ac-cyan200)] hover:bg-cyan-400/10 disabled:opacity-50"
          onClick={() => void download()}
        >
          {busy ? "İndiriliyor…" : "Raporu indir (.md)"}
        </button>
      </div>
      <p className="mt-1 text-[11px] leading-relaxed text-[var(--sl400)]">
        Her satır bizde <b>çalışan yolu</b>, kaynak dosyayı ve testi gösterir. <b>Bu bir uyum kanıtı değildir</b> —
        IHE bağlantı testi (Connectathon) yapılmadı; «tam» yalnız bizde çalışan bir yol olduğunu söyler.
        Gerçek PACS uyumu kurumun bağlantı testinde doğrulanır.
      </p>

      {err && <p className="mt-2 rounded border border-rose-400/30 bg-rose-400/10 px-2 py-1 text-[11px] text-rose-200" role="alert">{err}</p>}
      {audit && (
        <p className="mt-2 text-[11px] text-[var(--sl300)]">
          <b>{audit.summary}</b>
          {audit.problems.length > 0 && (
            <span className="ml-1 text-amber-300">— kanıtsız satır var, aşağıda işaretli.</span>
          )}
        </p>
      )}

      <ul className="mt-3 space-y-1.5">
        {rows.map((t) => (
          <li key={t.id} className={`rounded border p-2 text-[11px] ${badIds.has(t.id) ? "border-amber-400/50 bg-amber-400/5" : "border-[var(--t30)] bg-[var(--t10)]"}`}>
            <div className="flex flex-wrap items-baseline gap-1.5">
              <span className={`rounded border px-1.5 py-0.5 text-[10px] font-bold ${LEVEL_STYLE[t.level]}`}>{t.id}</span>
              <b className="text-[var(--sl200)]">{t.name}</b>
              <span className="text-[10px] text-[var(--sl500)]">({t.actor})</span>
            </div>
            <div className="mt-0.5 text-[var(--sl300)]">{t.ours}</div>
            {(t.source || t.test) && (
              <div className="mt-0.5 font-mono text-[10px] text-[var(--sl500)]">
                {t.source}
                {t.test ? ` · test: ${t.test}` : ""}
              </div>
            )}
            {t.gap && <div className="mt-0.5 text-[10px] text-amber-300">eksik: {t.gap}</div>}
          </li>
        ))}
      </ul>
    </div>
  );
}
