"use client";

import { useCallback, useEffect, useState } from "react";
import { apiFetch } from "@/lib/csrfClient";
import { DEFAULT_TRIAGE_POLICY, TRIAGE_MIN_GAP, type TriagePolicy } from "@/lib/triagePolicy";
import type { ThresholdImpactReport } from "@/lib/triageDecision";

/**
 * Eşik değişikliği geri dönük etki paneli (a-triage).
 *
 * Kullanıcı yeni eşik kombinasyonu girer; sunucu geçmiş çalışmaların
 * ne kadarının grup değiştireceğini **sadece rapor** eder. Geçmiş oranlar
 * yeniden etiketlenmez — bu bir önizleme aracıdır.
 *
 * Ayrıca mevcut triyaj karar kayıtları listelenir (bağımsız kayıtlar,
 * eşik değişse bile korunur).
 *
 * Dürüstlük: triyaj klinik önceliklendirme değildir; rapor demo/araştırma.
 */

interface DecisionRecord {
  studyId: number;
  studyUid: string;
  patientId: string;
  score: number;
  engine: string;
  thresholds: TriagePolicy;
  group: string;
  reason: string;
  modelVersion: string;
  recordedAt: string;
}

const GROUP_LABEL: Record<string, string> = {
  kritik: "Kritik aday",
  yuksek: "Yüksek aday",
  diger: "Diğer",
  "analiz-yok": "Analiz yok",
};

export default function TriageImpactPanel() {
  const [decisions, setDecisions] = useState<DecisionRecord[]>([]);
  const [loadingDecisions, setLoadingDecisions] = useState(true);

  const [oldKritik, setOldKritik] = useState(String(DEFAULT_TRIAGE_POLICY.kritik));
  const [oldYuksek, setOldYuksek] = useState(String(DEFAULT_TRIAGE_POLICY.yuksek));
  const [newKritik, setNewKritik] = useState("");
  const [newYuksek, setNewYuksek] = useState("");
  const [report, setReport] = useState<ThresholdImpactReport | null>(null);
  const [reportError, setReportError] = useState("");
  const [reportBusy, setReportBusy] = useState(false);

  useEffect(() => {
    let live = true;
    void (async () => {
      setLoadingDecisions(true);
      try {
        const r = await apiFetch("/api/ai/triage-decisions");
        if (!r.ok) {
          const body = (await r.json().catch(() => ({}))) as { error?: string };
          throw new Error(body.error ?? "Karar kayıtları yüklenemedi");
        }
        const d = (await r.json()) as { decisions?: DecisionRecord[] };
        if (live) setDecisions(d.decisions ?? []);
      } catch {
        if (live) setDecisions([]);
      } finally {
        if (live) setLoadingDecisions(false);
      }
    })();
    return () => { live = false; };
  }, []);

  const loadDecisions = useCallback(() => {
    setLoadingDecisions(true);
    void (async () => {
      try {
        const r = await apiFetch("/api/ai/triage-decisions");
        if (!r.ok) {
          const body = (await r.json().catch(() => ({}))) as { error?: string };
          throw new Error(body.error ?? "Karar kayıtları yüklenemedi");
        }
        const d = (await r.json()) as { decisions?: DecisionRecord[] };
        setDecisions(d.decisions ?? []);
      } catch {
        setDecisions([]);
      } finally {
        setLoadingDecisions(false);
      }
    })();
  }, []);

  const runImpact = async () => {
    setReportBusy(true);
    setReportError("");
    setReport(null);
    try {
      const params = new URLSearchParams();
      params.set("oldKritik", oldKritik);
      params.set("oldYuksek", oldYuksek);
      params.set("newKritik", newKritik);
      params.set("newYuksek", newYuksek);
      const r = await apiFetch(`/api/ai/triage-impact?${params.toString()}`);
      const body = (await r.json().catch(() => ({}))) as { error?: string; summary?: string };
      if (!r.ok) {
        setReportError(body.error ?? `HTTP ${r.status}`);
        return;
      }
      setReport(body as unknown as ThresholdImpactReport);
    } catch (e) {
      setReportError(e instanceof Error ? e.message : "Rapor üretilemedi");
    } finally {
      setReportBusy(false);
    }
  };

  return (
    <div className="space-y-3">
      <p className="text-[var(--ac-amber200)]">
        Araştırma / demo: triyaj klinik önceliklendirme değildir. Eşik değişikliği etkisi yalnızca bir rapordur;
        geçmiş oranlar yeniden etiketlenmez.
      </p>

      {/* ── Eşik değişikliği geri dönük etki ── */}
      <div className="rounded border border-[var(--t30)] bg-[var(--t10)] p-3 text-xs">
        <h3 className="mb-2 text-[11px] font-bold uppercase tracking-wide text-[var(--sl500)]">
          Eşik değişikliği geri dönük etki
        </h3>
        <p className="mb-2 text-[var(--sl400)]">
          Bugünki eşikler değişse, mevcut kuyruktaki çalışmaların ne kadarının grup değiştireceğini öncedengörün.
          Geçmiş kayıtlar ve oranlar değişmez.
        </p>
        <div className="flex flex-wrap items-end gap-3">
          <label className="flex flex-col gap-1">
            <span className="text-[10px] text-[var(--sl500)]">Eski kritik&gt;</span>
            <input
              type="number" step="0.01" min="0" max="1"
              aria-label="Eski kritik eşiği"
              value={oldKritik}
              onChange={(e) => setOldKritik(e.target.value)}
              className="w-20 rounded border border-[var(--t30)] bg-[var(--t08)] px-1 py-1"
            />
          </label>
          <label className="flex flex-col gap-1">
            <span className="text-[10px] text-[var(--sl500)]">Eski yüksek&gt;</span>
            <input
              type="number" step="0.01" min="0" max="1"
              aria-label="Eski yüksek eşiği"
              value={oldYuksek}
              onChange={(e) => setOldYuksek(e.target.value)}
              className="w-20 rounded border border-[var(--t30)] bg-[var(--t08)] px-1 py-1"
            />
          </label>
          <label className="flex flex-col gap-1">
            <span className="text-[10px] text-[var(--sl500)]">Yeni kritik&gt;</span>
            <input
              type="number" step="0.01" min="0" max="1"
              aria-label="Yeni kritik eşiği"
              value={newKritik}
              onChange={(e) => setNewKritik(e.target.value)}
              className="w-20 rounded border border-[var(--t30)] bg-[var(--t08)] px-1 py-1"
            />
          </label>
          <label className="flex flex-col gap-1">
            <span className="text-[10px] text-[var(--sl500)]">Yeni yüksek&gt;</span>
            <input
              type="number" step="0.01" min="0" max="1"
              aria-label="Yeni yüksek eşiği"
              value={newYuksek}
              onChange={(e) => setNewYuksek(e.target.value)}
              className="w-20 rounded border border-[var(--t30)] bg-[var(--t08)] px-1 py-1"
            />
          </label>
          <button
            onClick={() => void runImpact()}
            disabled={reportBusy}
            title={`Eşikler 0–1 arası, kritik > yüksek, arada en az ${TRIAGE_MIN_GAP} olmalı.`}
            className="rounded border border-cyan-500/40 px-3 py-1 font-bold text-[var(--ac-cyan300)] hover:bg-cyan-500/10 disabled:opacity-40"
          >
            {reportBusy ? "Hesaplanıyor…" : "Etkiyi hesapla"}
          </button>
        </div>
        {reportError && <p role="alert" className="mt-2 text-[var(--ac-rose300)]">{reportError}</p>}
      </div>

      {report && (
        <div className="rounded border border-[var(--t30)] bg-[var(--t08)] p-3 text-xs">
          <div className="mb-2 flex flex-wrap gap-3 text-[11px]">
            <span>
              Eski: <b className="font-mono">{report.oldPolicy.kritik} / {report.oldPolicy.yuksek}</b>
            </span>
            <span>
              Yeni: <b className="font-mono">{report.newPolicy.kritik} / {report.newPolicy.yuksek}</b>
            </span>
            <span>
              Değerlendi: <b>{report.total}</b> · Değişecek: <b className="text-[var(--ac-amber300)]">{report.changedCount}</b>
            </span>
          </div>
          <p className="mb-2 text-[var(--sl300)]">{report.summary}</p>
          {report.transitions.length > 0 && (
            <div className="flex flex-wrap gap-1">
              {report.transitions.map((t, i) => (
                <span
                  key={`${t.from}-${t.to}-${i}`}
                  className="rounded border border-[var(--t35)] bg-[var(--t15)] px-2 py-0.5 text-[10px] text-[var(--sl300)]"
                >
                  {GROUP_LABEL[t.from] ?? t.from} → {GROUP_LABEL[t.to] ?? t.to} ({t.count})
                </span>
              ))}
            </div>
          )}
          {report.items.length > 0 && (
            <details className="mt-2">
              <summary className="cursor-pointer text-[10px] text-[var(--sl500)]">detay ({report.items.length} çalışma)</summary>
              <div className="mt-1 max-h-48 overflow-auto">
                <table className="w-full border-collapse text-left text-[10px]">
                  <thead className="text-[var(--sl500)]">
                    <tr>
                      <th className="px-2 py-1">UID</th>
                      <th className="px-2 py-1 text-right">Skor</th>
                      <th className="px-2 py-1">Eski</th>
                      <th className="px-2 py-1">Yeni</th>
                    </tr>
                  </thead>
                  <tbody>
                    {report.items.map((i) => (
                      <tr key={i.studyId} className="border-t border-[var(--t20)]">
                        <td className="px-2 py-0.5 font-mono">{i.studyUid}</td>
                        <td className="px-2 py-0.5 text-right font-mono">{i.score.toFixed(2)}</td>
                        <td className="px-2 py-0.5">{GROUP_LABEL[i.oldGroup] ?? i.oldGroup}</td>
                        <td className={`px-2 py-0.5 ${i.changed ? "text-[var(--ac-amber300)]" : ""}`}>{GROUP_LABEL[i.newGroup] ?? i.newGroup}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </details>
          )}
        </div>
      )}

      {/* ── Bağımsız triyaj karar kayıtları ── */}
      <div className="rounded border border-[var(--t30)] bg-[var(--t10)] p-3 text-xs">
        <div className="mb-2 flex items-center justify-between">
          <h3 className="text-[11px] font-bold uppercase tracking-wide text-[var(--sl500)]">
            Bağımsız triyaj karar kayıtları
          </h3>
          <button onClick={loadDecisions} className="text-[var(--ac-cyan400)]">⟳ yenile</button>
        </div>
        <p className="mb-2 text-[var(--sl400)]">
          Triyaj grubuna varıldığında o anki eşikler, skor ve neden metni birlikte kayıt edilir.
          Eşikler değişse bile geçmiş kayıtlar korunur.
        </p>
        {loadingDecisions && <p className="py-2 text-[var(--sl500)]">Yükleniyor…</p>}
        {!loadingDecisions && decisions.length === 0 && (
          <p className="py-2 text-[var(--sl500)]">Henüz triyaj kararı kayıtlı değil.</p>
        )}
        {!loadingDecisions && decisions.length > 0 && (
          <div className="space-y-1">
            {decisions.slice(0, 20).map((d) => (
              <div key={d.studyId} className="rounded border border-[var(--t25)] bg-[var(--t08)] px-2 py-1.5">
                <div className="flex flex-wrap items-center gap-2 text-[10.5px]">
                  <b className="text-[var(--sl200)]">{d.studyUid}</b>
                  <span className="font-mono text-[var(--sl400)]">skor {d.score.toFixed(2)}</span>
                  <span className={`rounded px-1.5 py-0.5 text-[9.5px] ${
                    d.group === "kritik" ? "bg-rose-400/15 text-[var(--ac-rose200)]" :
                    d.group === "yuksek" ? "bg-orange-400/15 text-[var(--ac-orange300)]" :
                    "bg-[var(--t20)] text-[var(--sl400)]"
                  }`}>{GROUP_LABEL[d.group] ?? d.group}</span>
                  <span className="text-[var(--sl500)]">eşik {d.thresholds.kritik}/{d.thresholds.yuksek}</span>
                  <span className="text-[var(--sl500)]">{d.recordedAt.slice(0, 10)}</span>
                </div>
                <div className="mt-0.5 text-[10px] text-[var(--sl400)]">{d.reason}</div>
              </div>
            ))}
            {decisions.length > 20 && <p className="pt-1 text-[10px] text-[var(--sl500)]">+{decisions.length - 20} kayıt daha (tüm liste sunucuda)</p>}
          </div>
        )}
      </div>
    </div>
  );
}
