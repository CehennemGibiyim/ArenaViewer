"use client";

/**
 * PACS geri çekme (DIMSE C-FIND/C-MOVE) kuyruğu — w-pacs.
 *
 * Yönetici hedef AET + çalışma UID'leri vererek bir C-MOVE işi kuyruğa yazar;
 * gerçek DIMSE taşıması köprü sürecinde (`npm run dimse:bridge`) dcm4che
 * `movescu` ile yapılır. Panel yalnız meta veri gösterir: hasta kimliği ve
 * görüntü baytı bu uçtan dönmez, kuyrukta saklanmaz.
 *
 * Sayaçlar PACS'in alt işlem yanıtlarından gelir; tutarsız rapor başarı olarak
 * gösterilmez — sunucu uyarı listesi döndürür ve panel bunu aynen yazar.
 */
import { useCallback, useEffect, useState } from "react";
import { apiFetch } from "@/lib/csrfClient";

interface Job {
  batchId: string;
  destinationAet: string;
  level: string;
  total: number;
  completed: number;
  failed: number;
  warning: number;
  remaining: number;
  percent: number;
  status: string;
  statusCodeHex: string;
  attempts: number;
  lastError: string;
  createdAt: string;
}

const lab = "text-[11px] font-semibold text-[var(--sl400)]";
const inp = "mt-1 w-full rounded border border-[var(--t34)] bg-[var(--t17)] px-2 py-1 text-xs text-[var(--sl200)]";
const btn = "cursor-pointer rounded px-2.5 py-1 text-[11px] font-bold disabled:opacity-50";

const STATUS_LABEL: Record<string, string> = {
  queued: "kuyrukta",
  running: "sürüyor",
  retrieved: "tamamlandı",
  partial: "kısmi",
  failed: "başarısız",
  cancelled: "iptal",
};

export default function RetrievalQueuePanel() {
  const [jobs, setJobs] = useState<Job[]>([]);
  const [dest, setDest] = useState("");
  const [level, setLevel] = useState("STUDY");
  const [patientId, setPatientId] = useState("");
  const [dateFrom, setDateFrom] = useState("");
  const [dateTo, setDateTo] = useState("");
  const [uids, setUids] = useState("");
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const r = await apiFetch("/api/pacs/retrieve?limit=10");
    if (!r.ok) return;
    const d = (await r.json().catch(() => null)) as { jobs?: Job[] } | null;
    setJobs(d?.jobs ?? []);
  }, []);

  useEffect(() => {
    void Promise.resolve().then(load);
  }, [load]);

  const submit = async () => {
    const studies = uids
      .split(/[\s,;]+/)
      .map((x) => x.trim())
      .filter(Boolean)
      .map((studyUid) => ({ studyUid }));
    if (!studies.length) {
      setMsg("En az bir StudyInstanceUID girin.");
      return;
    }
    setBusy(true);
    setMsg("Kuyruğa yazılıyor…");
    try {
      const query: Record<string, string> = { level };
      if (patientId.trim()) query.patientId = patientId.trim();
      if (dateFrom.trim() && dateTo.trim()) {
        query.dateFrom = dateFrom.trim();
        query.dateTo = dateTo.trim();
      }
      if (!query.patientId && !query.dateFrom) {
        // Sorgu anahtarı zorunlu: ilk çalışma UID'si tek başına filtre olur.
        query.studyUid = studies[0].studyUid;
      }
      const r = await apiFetch("/api/pacs/retrieve", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ destinationAet: dest.trim(), query, studies }),
      });
      const d = (await r.json().catch(() => ({}))) as { ok?: boolean; error?: string; batchId?: string; total?: number; duplicate?: boolean; command?: string; note?: string };
      if (!r.ok || !d.ok) {
        setMsg(d.error ?? `Sunucu hatası (${r.status})`);
        return;
      }
      setMsg(
        `${d.duplicate ? "Var olan iş" : "Kuyruğa yazıldı"}: ${d.batchId} · ${d.total ?? studies.length} çalışma.\n` +
          `Köprü komutu: ${d.command ?? "-"}\n${d.note ?? ""}`
      );
      await load();
    } catch {
      setMsg("Ağ hatası — iş kuyruğa yazılamadı.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mt-4 rounded border border-[var(--t24)] bg-[var(--t8)] p-3">
      <h3 className="text-[12px] font-bold text-[var(--sl200)]">PACS geri çekme kuyruğu (DIMSE C-MOVE köprüsü)</h3>
      <p className="mt-1 text-[10.5px] text-[var(--sl500)]">
        Kuyruk yalnız <b>meta veri</b> tutar (çalışma UID, hedef AET, sayaçlar); hasta kimliği ve görüntü baytı saklanmaz.
        Taşımayı köprü süreci yapar: <code className="text-[var(--sl400)]">npm run dimse:bridge</code>. Sayaçlar PACS&apos;in alt işlem
        yanıtlarından gelir; tutarsız rapor başarı sayılmaz.
      </p>
      <div className="mt-2 grid gap-2 sm:grid-cols-2">
        <label className={lab}>Hedef AET (C-MOVE destination)
          <input className={inp} value={dest} onChange={(e) => setDest(e.target.value.toUpperCase())} placeholder="ORTHANC" />
        </label>
        <label className={lab}>Sorgu düzeyi
          <select className={inp} value={level} onChange={(e) => setLevel(e.target.value)}>
            {["STUDY", "SERIES", "IMAGE"].map((l) => <option key={l} value={l}>{l}</option>)}
          </select>
        </label>
        <label className={lab}>Hasta kimliği (isteğe bağlı, C-FIND filtresi)
          <input className={inp} value={patientId} onChange={(e) => setPatientId(e.target.value)} placeholder="P-1042" />
        </label>
        <label className={lab}>Tarih aralığı (isteğe bağlı, ≤366 gün)
          <span className="flex gap-1">
            <input className={inp} value={dateFrom} onChange={(e) => setDateFrom(e.target.value)} placeholder="20260101" inputMode="numeric" />
            <input className={inp} value={dateTo} onChange={(e) => setDateTo(e.target.value)} placeholder="20260131" inputMode="numeric" />
          </span>
        </label>
      </div>
      <label className={`${lab} mt-2 block`}>StudyInstanceUID listesi (satır/boşluk/virgülle ayrılmış)
        <textarea className={`${inp} h-16 resize-none font-mono`} value={uids} onChange={(e) => setUids(e.target.value)} placeholder={"1.2.840.113619.2.55.3...\n1.2.840.113619.2.55.4..."} />
      </label>
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <button type="button" className={`${btn} bg-cyan-500 text-[var(--sl950)]`} disabled={busy} onClick={() => void submit()}>
          {busy ? "Yazılıyor…" : "C-MOVE işini kuyruğa yaz"}
        </button>
        <button type="button" className={`${btn} bg-[var(--sl700)] text-[var(--sl100)]`} onClick={() => void load()}>Yenile</button>
        <span className="text-[10px] text-[var(--sl500)]">DICOMweb yedek yolu değildir; kurum PACS uyumluluğu ayrıca doğrulanmalıdır.</span>
      </div>
      {msg && <p className="mt-2 whitespace-pre-wrap rounded bg-[var(--t10)] p-2 text-[10.5px] text-[var(--sl300)]">{msg}</p>}
      {jobs.length > 0 && (
        <ul className="mt-2 grid gap-1">
          {jobs.map((j) => (
            <li key={j.batchId} className="rounded border border-[var(--t24)] px-2 py-1 text-[10.5px] text-[var(--sl300)]">
              <b>{j.destinationAet}</b> · {j.batchId} · {STATUS_LABEL[j.status] ?? j.status} · {j.completed}/{j.total}
              {j.failed ? ` · ${j.failed} hata` : ""}{j.warning ? ` · ${j.warning} uyarı` : ""} · %{j.percent} · {j.statusCodeHex}
              {j.lastError && <span className="block text-[var(--ac-amber200)]">! {j.lastError}</span>}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
