"use client";

/**
 * Veri sahibi silme/anonimleştirme başvuruları (t-privacy).
 *
 * Personel başvuruyu açar (gerekçe zorunlu), yönetici karar verir. Onayda
 * çalışmaların kimlik alanları anonimleştirilir; rapor serbest metni ve DICOM
 * pikselleri **otomatik temizlenmez** — panel bunu karar sonrası açıkça yazar.
 */
import { useCallback, useEffect, useState } from "react";
import { apiFetch } from "@/lib/csrfClient";

interface Row {
  id: number;
  patientId: string;
  accession: string;
  reason: string;
  status: string;
  requestedByName: string;
  decidedBy: number | null;
  decidedByName: string;
  decidedAt: string | null;
  decisionNote: string;
  affected: number;
  /** Onay sonrası kalan kimlik doğrulaması: -1 → koşmadı/bilinmiyor. */
  residualHits: number;
  residualRisk: string;
  verifiedAt: string | null;
  createdAt: string;
}

interface ScanHit { kind: string; field: string; masked: string; context: string }
interface ScanReport { reportId: number; studyId: number; hitCount: number; counts: Record<string, number>; hits: ScanHit[] }
interface ScanView { id: number; text: string; risk?: string; flagged: ScanReport[] }

const lab = "text-[11px] font-semibold text-[var(--sl400)]";
const inp = "mt-1 w-full rounded border border-[var(--t34)] bg-[var(--t17)] px-2 py-1 text-xs text-[var(--sl200)]";

export default function ErasurePanel() {
  const [rows, setRows] = useState<Row[]>([]);
  const [canDecide, setCanDecide] = useState(false);
  const [form, setForm] = useState({ patientId: "", accession: "", reason: "" });
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<Record<number, string>>({});
  const [scan, setScan] = useState<ScanView | null>(null);
  const [scanning, setScanning] = useState(0);

  const load = useCallback(async () => {
    const r = await apiFetch("/api/privacy/erasure");
    if (!r.ok) { setMsg(((await r.json().catch(() => ({}))) as { error?: string }).error ?? `Liste alınamadı (${r.status})`); return; }
    const d = (await r.json()) as { rows?: Row[]; canDecide?: boolean };
    setRows(d.rows ?? []);
    setCanDecide(!!d.canDecide);
  }, []);

  // Yükleme bir microtask'a ertelenir: effect gövdesinde senkron setState yok.
  useEffect(() => { void Promise.resolve().then(load); }, [load]);

  const submit = async () => {
    setBusy(true); setMsg("");
    try {
      const r = await apiFetch("/api/privacy/erasure", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(form),
      });
      const d = (await r.json().catch(() => ({}))) as { ok?: boolean; error?: string; note?: string };
      if (!r.ok || !d.ok) throw new Error(d.error ?? `HTTP ${r.status}`);
      setMsg(d.note ?? "Başvuru kaydedildi.");
      setForm({ patientId: "", accession: "", reason: "" });
      await load();
    } catch (e) { setMsg(e instanceof Error ? e.message : "Başvuru açılamadı"); }
    finally { setBusy(false); }
  };

  /** Kimlik taraması: yalnız okur, hiçbir metni değiştirmez; sonuç maskelidir. */
  const runScan = async (row: Row) => {
    setScanning(row.id);
    setScan(null);
    try {
      const r = await apiFetch("/api/privacy/erasure/scan", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ patientId: row.patientId, accession: row.accession || undefined }),
      });
      const d = (await r.json().catch(() => ({}))) as {
        ok?: boolean; error?: string; text?: string;
        scan?: { risk?: string; summary?: string; flagged?: ScanReport[] };
      };
      if (!r.ok || !d.ok || !d.scan) {
        setScan({ id: row.id, text: d.error ?? `Tarama başarısız (${r.status})`, flagged: [] });
        return;
      }
      setScan({ id: row.id, text: d.text ?? d.scan.summary ?? "", risk: d.scan.risk, flagged: d.scan.flagged ?? [] });
    } catch {
      setScan({ id: row.id, text: "Ağ hatası — tarama yapılamadı.", flagged: [] });
    } finally {
      setScanning(0);
    }
  };

  const decide = async (id: number, decision: "onaylandi" | "reddedildi") => {
    setBusy(true); setMsg("");
    try {
      const r = await apiFetch(`/api/privacy/erasure/${id}`, {
        method: "PATCH", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ decision, note: note[id] ?? "" }),
      });
      const d = (await r.json().catch(() => ({}))) as { ok?: boolean; error?: string; note?: string; leakText?: string };
      if (!r.ok || !d.ok) throw new Error(d.error ?? `HTTP ${r.status}`);
      setMsg(d.note ?? "Karar kaydedildi.");
      if (d.leakText) setScan({ id, text: d.leakText, flagged: [] });
      await load();
    } catch (e) { setMsg(e instanceof Error ? e.message : "Karar kaydedilemedi"); }
    finally { setBusy(false); }
  };

  return (
    <div className="rounded-xl border border-[var(--t30)] bg-[var(--t05)] p-4 md:col-span-2">
      <h2 className="text-sm font-bold text-[var(--sl100)]">Veri sahibi başvuruları (silme / anonimleştirme)</h2>
      <p className="mt-1 text-[11px] leading-relaxed text-[var(--sl400)]">
        KVKK m.7/m.11 kapsamında veri sahibinin başvurusu buradan açılır; kararı <b>yalnız yönetici</b> verir.
        Onayda eşleşen çalışmaların ad/hasta no/yaş alanları anonimleştirilir (<code>ANONIM</code> / <code>TR-000000</code>).
        <b> Sınır:</b> rapor serbest metni, DICOM pikselleri ve yedekler otomatik temizlenmez; bunlar için elle inceleme ve
        yedek imha prosedürü gerekir (bkz. <code>docs/VERI_SAHIBI_BASVURUSU.md</code>). Kayıtlar silinmez, anonimleştirilir
        (tıbbi saklama yükümlülüğü). Onaydan hemen sonra tarama <b>yeniden</b> koşar: rapor metni, ekler, sürüm geçmişi,
        imza meta verisi ve ikinci okuma notunda kimlik kalıp kalmadığı «Kalan kimlik» sütununda görünür.
      </p>
      <div className="mt-3 grid gap-2 sm:grid-cols-3">
        <label className={lab}>Hasta numarası
          <input value={form.patientId} onChange={(e) => setForm({ ...form, patientId: e.target.value })} className={inp} placeholder="TR-000123" />
        </label>
        <label className={lab}>Erişim numarası (isteğe bağlı)
          <input value={form.accession} onChange={(e) => setForm({ ...form, accession: e.target.value })} className={inp} placeholder="ACC-..." />
        </label>
        <label className={lab}>Gerekçe (en az 10 karakter)
          <input value={form.reason} onChange={(e) => setForm({ ...form, reason: e.target.value })} className={inp} placeholder="Veri sahibinin ../../.. tarihli başvurusu" />
        </label>
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <button onClick={() => void submit()} disabled={busy || !form.patientId.trim() || form.reason.trim().length < 10}
          className="cursor-pointer rounded bg-cyan-500 px-3 py-1.5 text-xs font-bold text-[var(--sl950)] hover:bg-cyan-400 disabled:opacity-40">
          Başvuru aç
        </button>
        <button onClick={() => void load()} className="cursor-pointer rounded border border-[var(--sl500)]/40 px-3 py-1.5 text-xs font-bold text-[var(--sl200)] hover:bg-[var(--sl500)]/10">Yenile</button>
        {msg && <span role="status" className="text-[11px] text-[var(--sl300)]">{msg}</span>}
      </div>

      <div className="mt-3 overflow-x-auto">
        <table className="w-full text-[11px]">
          <thead className="bg-[var(--t06)] text-left text-[var(--sl500)]">
            <tr>{["#", "Hasta", "Gerekçe", "Açan", "Durum", "Karar", "Etkilenen", "Kalan kimlik", "İşlem"].map((h) => <th key={h} className="border-b border-[var(--t25)] px-2 py-1.5 font-semibold">{h}</th>)}</tr>
          </thead>
          <tbody>
            {rows.map((x) => (
              <tr key={x.id} className="align-top hover:bg-[var(--t14)]">
                <td className="px-2 py-1.5 font-mono text-[var(--sl500)]">{x.id}</td>
                <td className="px-2 py-1.5 text-[var(--sl200)]">{x.patientId}{x.accession ? ` / ${x.accession}` : ""}</td>
                <td className="max-w-[16rem] px-2 py-1.5 text-[var(--sl400)]">{x.reason}</td>
                <td className="px-2 py-1.5 text-[var(--sl400)]">{x.requestedByName}</td>
                <td className={`px-2 py-1.5 font-bold ${x.status === "onaylandi" ? "text-[var(--ac-emerald300)]" : x.status === "reddedildi" ? "text-[var(--ac-rose300)]" : "text-[var(--ac-amber300)]"}`}>{x.status}</td>
                <td className="px-2 py-1.5 text-[10px] text-[var(--sl500)]">
                  {x.decidedBy ? `${x.decidedByName} · ${x.decidedAt ? new Date(x.decidedAt).toLocaleString("tr-TR") : ""}` : "—"}
                  {x.decisionNote && <div className="italic text-[var(--sl400)]">{x.decisionNote}</div>}
                </td>
                <td className="px-2 py-1.5 text-[var(--sl300)]">{x.status === "talep" ? "—" : x.affected}</td>
                <td className="px-2 py-1.5">
                  {x.status !== "onaylandi" ? (
                    <span className="text-[10px] text-[var(--sl500)]">—</span>
                  ) : x.residualRisk === "tarama-yapilamadi" ? (
                    <span className="rounded bg-amber-400/15 px-1.5 py-0.5 text-[10px] font-bold text-[var(--ac-amber300)]" title="Kimlik iğnesi üretilemedi ya da tarama hata verdi; elle inceleme gerekir.">doğrulanamadı</span>
                  ) : x.residualHits < 0 ? (
                    <span className="text-[10px] text-[var(--sl500)]">doğrulanmadı</span>
                  ) : x.residualHits === 0 ? (
                    <span className="rounded bg-emerald-400/15 px-1.5 py-0.5 text-[10px] font-bold text-[var(--ac-emerald300)]" title="Serbest metinde kimlik eşleşmesi kalmadı; garanti değildir (kısaltma/takma ad/piksel yazısı taranmaz).">eşleşme yok</span>
                  ) : (
                    <span className="rounded bg-rose-400/15 px-1.5 py-0.5 text-[10px] font-bold text-[var(--ac-rose300)]" title="Metinde kimlik kaldı; elle redaksiyon/ek not gerekir.">{x.residualHits} eşleşme ({x.residualRisk})</span>
                  )}
                  {x.verifiedAt && <span className="mt-0.5 block text-[9.5px] text-[var(--sl500)]">{new Date(x.verifiedAt).toLocaleString("tr-TR")}</span>}
                </td>
                <td className="px-2 py-1.5">
                  {x.status === "talep" && canDecide ? (
                    <div className="flex flex-col gap-1">
                      <input aria-label={`Talep ${x.id} karar notu`} value={note[x.id] ?? ""} onChange={(e) => setNote({ ...note, [x.id]: e.target.value })} placeholder="Karar notu (isteğe bağlı)" className="rounded border border-[var(--t34)] bg-[var(--t17)] px-1.5 py-1 text-[10.5px] text-[var(--sl200)]" />
                      <button
                        onClick={() => void runScan(x)}
                        disabled={scanning === x.id}
                        className="cursor-pointer self-start rounded border border-cyan-400/40 bg-cyan-400/10 px-2 py-1 text-[10.5px] font-bold text-[var(--ac-cyan200)] hover:bg-cyan-400/20 disabled:opacity-40"
                        title="Rapor metinlerinde hasta adı/no geçiyor mu? Yalnız okur, metni değiştirmez."
                      >{scanning === x.id ? "Taranıyor…" : "🔎 Kimlik tara"}</button>
                      <div className="flex gap-1">
                        <button onClick={() => void decide(x.id, "onaylandi")} disabled={busy} className="cursor-pointer rounded border border-emerald-400/40 bg-emerald-400/10 px-2 py-1 text-[10.5px] font-bold text-[var(--ac-emerald300)] hover:bg-emerald-400/20 disabled:opacity-40">Onayla</button>
                        <button onClick={() => void decide(x.id, "reddedildi")} disabled={busy} className="cursor-pointer rounded border border-rose-400/40 bg-rose-400/10 px-2 py-1 text-[10.5px] font-bold text-[var(--ac-rose300)] hover:bg-rose-400/20 disabled:opacity-40">Reddet</button>
                      </div>
                    </div>
                  ) : <span className="text-[10px] text-[var(--sl500)]">{x.status === "talep" ? "yönetici kararı bekliyor" : "sonuçlandı"}</span>}
                </td>
              </tr>
            ))}
            {rows.length === 0 && <tr><td colSpan={9} className="px-2 py-4 text-center text-[var(--sl500)]">Başvuru yok.</td></tr>}
          </tbody>
        </table>
      </div>

      {scan && (
        <div className="mt-3 rounded border border-[var(--t30)] bg-[var(--t08)] p-2 text-[10.5px] text-[var(--sl300)]">
          <div className="flex flex-wrap items-center gap-2">
            <b>Kimlik taraması</b>
            {scan.risk && <span className={`rounded px-1.5 py-0.5 text-[10px] font-bold ${scan.risk === "yuksek" ? "bg-rose-400/15 text-[var(--ac-rose300)]" : scan.risk === "orta" ? "bg-amber-400/15 text-[var(--ac-amber300)]" : "bg-emerald-400/15 text-[var(--ac-emerald300)]"}`}>risk: {scan.risk}</span>}
            <button onClick={() => setScan(null)} className="ml-auto cursor-pointer text-[10px] text-[var(--sl500)]">kapat</button>
          </div>
          <p className="mt-1 whitespace-pre-wrap leading-relaxed">{scan.text}</p>
          {scan.flagged.length > 0 && (
            <ul className="mt-1 max-h-48 space-y-1 overflow-auto">
              {scan.flagged.slice(0, 8).map((f) => (
                <li key={f.reportId} className="rounded border border-[var(--t24)] px-2 py-1">
                  <b>rapor #{f.reportId}</b> (çalışma #{f.studyId}) · {f.hitCount} eşleşme
                  {Object.entries(f.counts).filter(([, n]) => n > 0).map(([k, n]) => <span key={k}> · {k}: {n}</span>)}
                  {f.hits.slice(0, 2).map((h, i) => (
                    <span key={i} className="block truncate font-mono text-[10px] text-[var(--sl400)]" title={h.context}>{h.field}: {h.masked} — {h.context}</span>
                  ))}
                </li>
              ))}
            </ul>
          )}
          <p className="mt-1 text-[10px] text-[var(--sl500)]">
            Tarama sezgiseldir ve <b>hiçbir metni değiştirmez</b>; DICOM pikselleri ve yedekler ayrıca elle incelenmelidir.
            Sonuç &quot;temiz&quot; garantisi değildir.
          </p>
        </div>
      )}
    </div>
  );
}
