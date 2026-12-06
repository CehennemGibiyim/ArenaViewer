"use client";

import { useCallback, useEffect, useState } from "react";
import { apiFetch } from "@/lib/csrfClient";
import { triageCounts, triageGroup } from "@/lib/triageQueue";
import { DEFAULT_TRIAGE_POLICY, TRIAGE_MIN_GAP, type TriagePolicy } from "@/lib/triagePolicy";
import type { StudyRow } from "@/lib/types";

/** `/api/triage-queue` yanıtındaki politika bloğu. */
interface PolicyBlock {
  policy: TriagePolicy;
  source: "kurum" | "varsayilan";
  canEdit: boolean;
  note: string;
  invalid?: string;
}

export default function TriageQueue({ onOpenStudy }: { onOpenStudy: (s: StudyRow) => void }) {
  const [rows, setRows] = useState<StudyRow[]>([]);
  const [truncated, setTruncated] = useState(false);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState("hepsi");
  const [revision, setRevision] = useState(0);
  const refresh = useCallback(() => setRevision(n => n + 1), []);
  /** Eşikler sunucudan gelir: istemcide sabit eşik kalmaz. */
  const [policy, setPolicy] = useState<TriagePolicy>(DEFAULT_TRIAGE_POLICY);
  const [policyBlock, setPolicyBlock] = useState<PolicyBlock | null>(null);
  const [policyMsg, setPolicyMsg] = useState("");
  const [policyBusy, setPolicyBusy] = useState(false);
  const [draftKritik, setDraftKritik] = useState("");
  const [draftYuksek, setDraftYuksek] = useState("");
  useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      setLoading(true); setError(""); setRows([]); setTruncated(false);
      try {
        const response = await apiFetch("/api/triage-queue", { signal: controller.signal });
        if (!response.ok) {
          const body = await response.json().catch(() => ({})) as { error?: string };
          throw new Error(body.error || "Kuyruk yüklenemedi");
        }
        const data = await response.json() as { items: StudyRow[]; truncated: boolean; policy?: PolicyBlock };
        if (!controller.signal.aborted) {
          setRows(data.items);
          setTruncated(data.truncated);
          if (data.policy) {
            setPolicyBlock(data.policy);
            setPolicy(data.policy.policy);
            setDraftKritik(String(data.policy.policy.kritik));
            setDraftYuksek(String(data.policy.policy.yuksek));
          }
        }
      } catch (e) {
        if (!controller.signal.aborted) { setRows([]); setTruncated(false); setError(e instanceof Error ? e.message : "Kuyruk yüklenemedi. Bağlantıyı kontrol edip yeniden deneyin."); }
      } finally { if (!controller.signal.aborted) setLoading(false); }
    })();
    return () => controller.abort();
  }, [revision]);
  const counts = triageCounts(rows, policy);
  const visible = filter === "hepsi" ? rows : rows.filter(s => triageGroup(s, policy) === filter);

  /** Kurum eşiklerini kaydeder (radyolog/yönetici; uç rolü kendisi denetler). */
  const savePolicy = async () => {
    setPolicyBusy(true); setPolicyMsg("");
    try {
      const r = await apiFetch("/api/ai/triage-policy", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ kritik: Number(draftKritik), yuksek: Number(draftYuksek) }),
      });
      const body = (await r.json().catch(() => ({}))) as { error?: string; policy?: TriagePolicy; note?: string };
      if (!r.ok) {
        setPolicyMsg(r.status === 403 ? "Eşikleri yalnız radyolog veya yönetici değiştirebilir." : `Kaydedilemedi: ${body.error ?? `HTTP ${r.status}`}`);
        return;
      }
      if (body.policy) {
        setPolicy(body.policy);
        setPolicyBlock(p => (p ? { ...p, policy: body.policy!, source: "kurum", note: body.note ?? p.note } : p));
      }
      setPolicyMsg(body.note ?? "Eşikler kaydedildi.");
      refresh();
    } catch (e) {
      setPolicyMsg(`Kaydedilemedi: ${e instanceof Error ? e.message : "bilinmeyen hata"}`);
    } finally {
      setPolicyBusy(false);
    }
  };
  const labels = { kritik: "Kritik aday", yuksek: "Yüksek aday", diger: "Diğer analizler", "analiz-yok": "Analiz yok / triyaj üretmez" };
  return <div className="flex min-h-0 flex-1 flex-col">
    <div className="space-y-2 border-b border-[var(--t25)] px-4 py-3 text-xs text-[var(--sl300)]">
      <p className="text-[var(--ac-amber200)]">Araştırma / demo: AI önceliği klinik olarak doğrulanmamıştır. Tanı veya acil karar yerine geçmez; tüm çalışmalar hekimce değerlendirilmelidir.</p>
      <p>
        Eşikler: <b>{policyBlock?.note ?? `Kritik > ${policy.kritik}, yüksek > ${policy.yuksek}`}</b>
        {policyBlock?.invalid && <span className="text-[var(--ac-amber300)]"> (kayıtlı politika okunamadı: {policyBlock.invalid})</span>}
      </p>
      {policyBlock?.canEdit && (
        <div className="flex flex-wrap items-center gap-2">
          <label>Kritik &gt; <input
            type="number" step="0.01" min="0" max="1"
            aria-label="Kritik eşiği"
            value={draftKritik}
            onChange={e => setDraftKritik(e.target.value)}
            className="w-16 rounded border border-[var(--t30)] bg-[var(--t10)] px-1 py-0.5"
          /></label>
          <label>Yüksek &gt; <input
            type="number" step="0.01" min="0" max="1"
            aria-label="Yüksek eşiği"
            value={draftYuksek}
            onChange={e => setDraftYuksek(e.target.value)}
            className="w-16 rounded border border-[var(--t30)] bg-[var(--t10)] px-1 py-0.5"
          /></label>
          <button
            onClick={() => void savePolicy()}
            disabled={policyBusy}
            title={`Kurum eşikleri 0–1 arası, kritik > yüksek, arada en az ${TRIAGE_MIN_GAP} olmalı. Değişiklik denetime yazılır; triyaj klinik önceliklendirme değildir.`}
            className="rounded border border-cyan-500/40 px-2 py-0.5 font-bold text-[var(--ac-cyan300)] hover:bg-cyan-500/10 disabled:opacity-40"
          >Eşikleri kaydet</button>
          {policyMsg && <span role="status" aria-live="polite" className="text-[var(--sl400)]">{policyMsg}</span>}
        </div>
      )}
      <p>Onaylı iş durumu dışındaki çalışmalar mevcut AI skoruna göre sıralanır. Skor çalışma kaydındaki son analiz veya rapor bilgisinden gelir; analiz edilmemiş çalışmalar da listelenir. Rapor durumu ayrıca gösterilir.</p>
      <div className="flex flex-wrap items-center gap-3">
        <label>Göster: <select aria-label="Triyaj filtresi" value={filter} onChange={e => setFilter(e.target.value)} className="rounded border border-[var(--t30)] bg-[var(--t10)] px-2 py-1">
          <option value="hepsi">Tümü ({rows.length})</option>
          {Object.entries(labels).map(([key, label]) => <option key={key} value={key}>{label} ({counts[key as keyof typeof counts]})</option>)}
        </select></label>
        <button onClick={refresh} className="text-[var(--ac-cyan400)]">⟳ yenile</button>
        {truncated && <span className="text-[var(--ac-amber300)]">İlk 500 çalışma gösteriliyor; sayılar tüm kuyruğu temsil etmez.</span>}
      </div>
    </div>
    {error && <p role="alert" className="px-4 py-2 text-xs text-[var(--ac-rose300)]">{error}</p>}
    <div className="min-h-0 flex-1 overflow-auto">
      <table className="w-full border-collapse text-left text-[11px]">
        <thead className="sticky top-0 bg-[var(--t05)] text-[var(--sl500)]"><tr>{["AI önceliği", "Hasta / ID", "Çalışma", "Motor", "İş / rapor", ""].map(h => <th key={h} className="border-b border-[var(--t25)] px-3 py-2">{h}</th>)}</tr></thead>
        <tbody>
          {visible.map(s => <tr key={s.id} className="border-b border-[var(--t18)] text-[var(--sl300)]">
            <td className="px-3 py-2"><span className={triageGroup(s, policy) === "kritik" ? "font-bold text-[var(--ac-rose300)]" : triageGroup(s, policy) === "yuksek" ? "font-bold text-[var(--ac-orange300)]" : ""}>{labels[triageGroup(s, policy)]}</span><div>{s.triageLevel || "—"}</div></td>
            <td className="px-3 py-2">{s.patientName}<div className="text-[var(--sl500)]">{s.patientId}</div></td>
            <td className="px-3 py-2">{s.modality} · {s.seriesDescription}<div className="text-[var(--sl500)]">{s.studyDate}</div></td>
            <td className="px-3 py-2">{s.aiEngine || "—"}{s.aiEngine === "simulated-sample" && <div className="text-[var(--ac-amber300)]">Simülasyon</div>}</td>
            <td className="px-3 py-2">{s.workStatus} / {s.reportStatus ?? "rapor yok"}<div>{s.assignedToName || "Atanmamış"}</div></td>
            <td className="px-3 py-2">{s.hasFiles ? <button onClick={() => onOpenStudy(s)} className="rounded bg-cyan-500 px-2 py-1 font-bold text-[var(--sl950)]">Aç</button> : <span className="text-[var(--sl500)]">Görüntü yok</span>}</td>
          </tr>)}
          {!visible.length && <tr><td colSpan={6} className="px-3 py-8 text-center text-[var(--sl500)]">{loading ? "Yükleniyor…" : error ? "" : "Gösterilecek çalışma yok."}</td></tr>}
        </tbody>
      </table>
    </div>
  </div>;
}
