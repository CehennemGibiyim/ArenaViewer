"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useFocusTrap } from "@/lib/useFocusTrap";
import type { StudyRow, UserInfo } from "@/lib/types";
import { apiFetch } from "@/lib/csrfClient";
import TriageQueue from "./TriageQueue";
import { parsePreviewMeta, decodeFrameToRgba } from "@/lib/pacsPreview";
import { DEFAULT_WORKLIST_PREFS, mergeWorklistPrefs, worklistPrefsFromStored, type WorklistPrefs } from "@/lib/worklistPrefs";

interface PacsStudy {
  studyUid: string;
  patientName: string;
  patientId: string;
  studyDate: string;
  modalities: string;
  description: string;
  instances: number;
}

/** `/api/his/mwl` yanıtındaki öge (sunucu tarafı `MwlItem` ile aynı alanlar). */
interface MwlRow {
  accession: string;
  patientId: string;
  patientName: string;
  patientSex: string;
  modality: string;
  bodyPart: string;
  description: string;
  scheduledStart: string;
  stationAeTitle: string;
  status: string;
  stepId: string;
  studyInstanceUid: string;
  priority: string;
}

const MWL_STATUS: Record<string, string> = { SCHEDULED: "Planlandı", ARRIVED: "Geldi", STARTED: "Başladı", COMPLETED: "Tamamlandı", CANCELLED: "İptal" };

interface Props {
  open: boolean;
  onClose: () => void;
  user: UserInfo;
  onOpenStudy: (s: StudyRow) => void;
  onOpenPacs: (s: PacsStudy) => void;
}

const STATUS_LABEL: Record<string, string> = { bekliyor: "Bekliyor", okunuyor: "Okunuyor", taslak: "Taslak", onayli: "Onaylı" };

function triageChip(level: string, score: number) {
  if (!level) return <span className="text-[var(--sl600)]">—</span>;
  const c = score > 0.8 ? "border-rose-500/50 bg-rose-500/20 text-[var(--ac-rose200)]" : score > 0.6 ? "border-orange-500/50 bg-orange-500/15 text-[var(--ac-orange200)]" : score > 0.4 ? "border-yellow-500/50 bg-yellow-500/15 text-[var(--ac-yellow200)]" : "border-emerald-500/40 bg-emerald-500/10 text-[var(--ac-emerald200)]";
  return <span className={`whitespace-nowrap rounded border px-1.5 py-0.5 font-mono text-[9.5px] font-bold ${c}`}>{level}</span>;
}

/** Aidoc/Lunit tarzı: yüksek skorlu vakalar için ayrı "kritik aday" rozeti. */
function criticalBadge(score: number) {
  if (score <= 0.8) return null;
  return <span className="ml-1 inline-flex items-center gap-1 whitespace-nowrap rounded border border-rose-400/60 bg-rose-500/25 px-1.5 py-0.5 font-mono text-[9.5px] font-black tracking-wide text-[var(--ac-rose100)]"><span className="h-1.5 w-1.5 animate-pulse rounded-full bg-rose-400" />KRİTİK ADAY</span>;
}

export default function WorklistModal({ open, onClose, user, onOpenStudy, onOpenPacs }: Props) {
  const [tab, setTab] = useState<"liste" | "triaj" | "pacs" | "mwl">("liste");
  const [rows, setRows] = useState<StudyRow[]>([]);
  const [q, setQ] = useState("");
  const [status, setStatus] = useState("");
  const [loading, setLoading] = useState(false);
  const [pacs, setPacs] = useState<PacsStudy[]>([]);
  const [pq, setPq] = useState("");
  const [pacsErr, setPacsErr] = useState("");
  const [mwl, setMwl] = useState<MwlRow[]>([]);
  const [mwlDate, setMwlDate] = useState("");
  const [mwlModality, setMwlModality] = useState("");
  const [mwlOpen, setMwlOpen] = useState(true);
  const [mwlErr, setMwlErr] = useState("");
  const [mwlBusy, setMwlBusy] = useState(false);
  const [mwlNote, setMwlNote] = useState("");
  const [mwlLoaded, setMwlLoaded] = useState(false);
  // metadata-first «ilk kare» önizlemesi: yalnız 1 kesit indirilir (PACS import değildir)
  const [preview, setPreview] = useState<{ patientName: string; patientId: string; modality: string } | null>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const previewRef = useRef<HTMLDivElement>(null);
  // Odak tuzağı: çalışma listesi ve üstteki PACS önizlemesi (i-a11y).
  useFocusTrap(dialogRef, open);
  useFocusTrap(previewRef, open && preview !== null);
  const [previewBusy, setPreviewBusy] = useState(false);
  const [previewErr, setPreviewErr] = useState("");
  const [previewShot, setPreviewShot] = useState<{ width: number; height: number; rgba: Uint8Array; wl: number; ww: number; min: number; max: number; frames: number } | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const canAssign = true;

  // Çalışma listesi görünümü hesapta (w-worklist): sekme + filtreler açılışta
  // yüklenir, değişiklik 700 ms sonra hesaba yazılır. Hasta kimliği saklanmaz;
  // arama metni kullanıcı yazdığı serbest metindir (≤80 karakter).
  const [worklistMsg, setWorklistMsg] = useState("");
  const wlHydrated = useRef(false);

  const load = useCallback(async () => {
    setLoading(true);
    const r = await apiFetch(`/api/studies?${new URLSearchParams({ q, status })}`);
    if (r.ok) setRows((await r.json()) as StudyRow[]);
    setLoading(false);
  }, [q, status]);
  useEffect(() => {
    if (open && tab === "liste") void (async () => { await load(); })();
  }, [open, tab, load]);

  useEffect(() => {
    if (!open || wlHydrated.current) return;
    void (async () => {
      try {
        const r = await apiFetch("/api/profile/preferences");
        if (!r.ok) { wlHydrated.current = true; return; }
        const d = (await r.json()) as { worklist?: unknown; worklistSource?: string };
        if (d.worklist && d.worklistSource === "hesap") {
          const p: WorklistPrefs = worklistPrefsFromStored(d.worklist);
          setTab(p.tab); setQ(p.q); setStatus(p.status); setMwlModality(p.mwlModality); setMwlOpen(p.mwlOpen);
          setWorklistMsg("Görünüm hesabınızdan yüklendi (cihazlar arası).");
        }
      } catch { /* çevrimdışı: varsayılan görünüm */ }
      finally { wlHydrated.current = true; }
    })();
  }, [open]);

  // Değişiklikleri hesaba yaz (debounce). Oturum yoksa sessizce yalnız bu oturum.
  useEffect(() => {
    if (!open || !wlHydrated.current) return;
    const snapshot: WorklistPrefs = mergeWorklistPrefs(DEFAULT_WORKLIST_PREFS, { tab, status, q, mwlModality, mwlOpen });
    const timer = setTimeout(() => {
      void (async () => {
        try {
          const r = await apiFetch("/api/profile/preferences", {
            method: "PATCH", headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ worklist: snapshot }),
          });
          if (!r.ok && r.status !== 401) {
            const d = (await r.json().catch(() => ({}))) as { error?: string };
            setWorklistMsg(`Görünüm kaydedilemedi (${d.error ?? `HTTP ${r.status}`}); yalnız bu oturumda geçerli.`);
          }
        } catch { setWorklistMsg("Görünüm kaydedilemedi (çevrimdışı); yalnız bu oturumda geçerli."); }
      })();
    }, 700);
    return () => clearTimeout(timer);
  }, [open, tab, status, q, mwlModality, mwlOpen]);

  const patch = async (id: number, body: Record<string, unknown>) => {
    await apiFetch(`/api/studies/${id}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    void load();
  };
  const searchPacs = async () => {
    setPacsErr("");
    const r = await apiFetch(`/api/pacs/studies?q=${encodeURIComponent(pq)}`);
    const d = await r.json();
    if (!r.ok) { setPacs([]); setPacsErr((d as { error?: string }).error ?? "PACS hatası"); return; }
    setPacs(d as PacsStudy[]);
  };

  // MWL: modalite konsolunun "bugünün işleri" listesi (DICOMweb ya da DIMSE köprüsü).
  const loadMwl = useCallback(async () => {
    setMwlBusy(true);
    setMwlErr("");
    const params = new URLSearchParams();
    if (mwlDate) params.set("date", mwlDate);
    if (mwlModality) params.set("modality", mwlModality);
    if (mwlOpen) params.set("open", "1");
    const r = await apiFetch(`/api/his/mwl?${params}`);
    const d = (await r.json().catch(() => ({}))) as { items?: MwlRow[]; error?: string };
    if (!r.ok) { setMwl([]); setMwlErr(d.error ?? "MWL sorgusu başarısız"); }
    else setMwl(d.items ?? []);
    setMwlBusy(false);
  }, [mwlDate, mwlModality, mwlOpen]);

  // Kullanıcı sekme/düğme ile istediğinde yüklenir (efekt içinde zincirleme durum
  // güncellemesi yapmamak için) — yerel sekme için aynı desen `load()` ile kullanılıyor.
  useEffect(() => {
    if (!open || tab !== "mwl" || mwlLoaded) return;
    void (async () => {
      await loadMwl();
      setMwlLoaded(true);
    })();
  }, [open, tab, mwlLoaded, loadMwl]);

  // metadata-first önizleme: instances → metadata → frames?raw=1 (yalnız 1 kesit).
  // Ana görüntüleyici içe aktarma hattına dokunmaz; tam lazy-pixel ayrı iştir.
  const openPreview = async (s: PacsStudy) => {
    if (previewBusy) return;
    setPreviewBusy(true);
    setPreviewErr("");
    setPreviewShot(null);
    setPreview({ patientName: s.patientName, patientId: s.patientId, modality: s.modalities });
    try {
      const li = await apiFetch(`/api/pacs/instances?studyUid=${encodeURIComponent(s.studyUid)}`);
      const list = (await li.json().catch(() => null)) as { seriesUid?: string; sopUid?: string }[] | { error?: string } | null;
      if (!li.ok || !Array.isArray(list) || list.length === 0 || !list[0]?.seriesUid || !list[0]?.sopUid) {
        throw new Error((!Array.isArray(list) && list?.error) || "Bu çalışmada görüntü bulunamadı");
      }
      const first = list[0] as { seriesUid: string; sopUid: string };
      const mr = await apiFetch(`/api/pacs/metadata?${new URLSearchParams({ studyUid: s.studyUid, seriesUid: first.seriesUid, sopUid: first.sopUid })}`);
      const meta = await mr.json().catch(() => null);
      if (!mr.ok) throw new Error((meta as { error?: string } | null)?.error ?? `Metadata alınamadı (${mr.status})`);
      const info = parsePreviewMeta(meta);
      const fr = await apiFetch(`/api/pacs/frames?${new URLSearchParams({ studyUid: s.studyUid, seriesUid: first.seriesUid, sopUid: first.sopUid, frames: "1", raw: "1" })}`);
      if (!fr.ok) {
        const d = (await fr.json().catch(() => null)) as { error?: string } | null;
        throw new Error(d?.error ?? `Kare alınamadı (${fr.status})`);
      }
      const bytes = new Uint8Array(await fr.arrayBuffer());
      const shot = decodeFrameToRgba(info, bytes);
      setPreviewShot({ width: shot.width, height: shot.height, rgba: shot.rgba, wl: shot.wl, ww: shot.ww, min: shot.sourceMin, max: shot.sourceMax, frames: info.numberOfFrames });
    } catch (e) {
      setPreviewErr(e instanceof Error ? e.message : "Önizleme başarısız");
    } finally {
      setPreviewBusy(false);
    }
  };
  useEffect(() => {
    if (!previewShot) return;
    const c = canvasRef.current;
    if (!c) return;
    c.width = previewShot.width;
    c.height = previewShot.height;
    const ctx = c.getContext("2d");
    if (!ctx) return;
    ctx.putImageData(new ImageData(new Uint8ClampedArray(previewShot.rgba), previewShot.width, previewShot.height), 0, 0);
  }, [previewShot]);

  // "Çalışmaya al": MWL ögesi yerel kayda dönüşür; görüntü PACS'ten geldiğinde
  // aynı StudyInstanceUID ile eşleşir (accession bazlı türetme yalnız yedek).
  const takeMwl = async (row: MwlRow) => {
    setMwlBusy(true);
    setMwlNote("");
    const r = await apiFetch("/api/his/mwl", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(row),
    });
    const d = (await r.json().catch(() => ({}))) as { error?: string; created?: boolean; id?: number };
    if (!r.ok) setMwlNote(d.error ?? "Çalışmaya alınamadı");
    else {
      setMwlNote(d.created ? `Yeni çalışma açıldı (#${d.id})` : `Mevcut çalışma güncellendi (#${d.id})`);
      setMwl((prev) => prev.map((x) => (x.stepId === row.stepId && x.accession === row.accession ? { ...x, status: "ARRIVED" } : x)));
    }
    setMwlBusy(false);
  };

  if (!open) return null;
  return (
    <div ref={dialogRef} tabIndex={-1} role="dialog" aria-modal="true" aria-label="Çalışma listesi" className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4 backdrop-blur-sm">
      <div className="flex h-full max-h-[88vh] w-full max-w-6xl flex-col overflow-hidden rounded-xl border border-[var(--t34)] bg-[var(--t05)] shadow-2xl">
        <div className="flex items-center gap-3 border-b border-[var(--t25)] px-4 py-3">
          <h2 className="text-sm font-black tracking-wide text-[var(--sl100)]">Çalışma listesi</h2>
          {(["liste", "triaj", "pacs", "mwl"] as const).map((t) => (
            <button key={t} onClick={() => setTab(t)} className={`cursor-pointer rounded px-3 py-1 text-xs font-bold ${tab === t ? "bg-cyan-400/15 text-[var(--ac-cyan300)] ring-1 ring-cyan-400/40" : "text-[var(--sl400)] hover:text-[var(--sl200)]"}`}>{t === "liste" ? "Yerel / HBYS" : t === "triaj" ? "AI Triaj" : t === "pacs" ? "PACS (DICOMweb)" : "İş listesi (MWL)"}</button>
          ))}
          <button type="button" onClick={onClose} aria-label="Çalışma listesini kapat" className="ml-auto cursor-pointer rounded border border-[var(--t39)] bg-[var(--t17)] px-2.5 py-1 text-xs text-[var(--sl300)] hover:text-white">✕</button>
        </div>

        {tab === "liste" && (
          <>
            <div className="flex flex-wrap items-center gap-2 border-b border-[var(--t25)] px-4 py-2 text-xs">
              <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Hasta, ID, açıklama ara…" className="w-64 rounded border border-[var(--t30)] bg-[var(--t10)] px-2 py-1.5 text-[var(--sl200)] placeholder:text-[var(--sl600)] focus:outline-none" />
              <select value={status} onChange={(e) => setStatus(e.target.value)} className="rounded border border-[var(--t30)] bg-[var(--t10)] px-2 py-1.5 text-[var(--sl200)]">
                <option value="">Tüm durumlar</option>
                {Object.entries(STATUS_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
              </select>
              <span className="text-[var(--sl500)]">Triyaj önceliğine göre sıralıdır (en acil üstte).</span>
              {worklistMsg && <span className="text-[10px] text-[var(--sl400)]">{worklistMsg}</span>}
              <button onClick={() => void load()} className="ml-auto cursor-pointer text-[var(--ac-cyan400)]">⟳ yenile</button>
            </div>
            <div className="min-h-0 flex-1 overflow-auto">
              <table className="w-full border-collapse text-[11px]">
                <thead className="sticky top-0 bg-[var(--t05)] text-left text-[var(--sl500)]">
                  <tr>{["Triyaj ▼", "Hasta", "ID", "Modalite", "Açıklama", "Tarih", "Durum", "Atanan", "Rapor", ""].map((h) => <th key={h} className="border-b border-[var(--t25)] px-3 py-2 font-semibold">{h}</th>)}</tr>
                </thead>
                <tbody>
                  {rows.length === 0 && <tr><td colSpan={10} className="px-3 py-8 text-center text-[var(--sl500)]">{loading ? "Yükleniyor…" : "Kayıt yok. Görüntü açıp ☁ ile sunucuya kaydedin veya HBYS/PACS'tan getirin."}</td></tr>}
                  {rows.map((s) => (
                    <tr key={s.id} className="hover:bg-[var(--t14)]">
                      <td className="border-b border-[var(--t18)] px-3 py-2">{triageChip(s.triageLevel, s.triageScore)}{criticalBadge(s.triageScore)}</td>
                      <td className="border-b border-[var(--t18)] px-3 py-2 font-semibold text-[var(--sl100)]">{s.patientName}</td>
                      <td className="border-b border-[var(--t18)] px-3 py-2 font-mono text-[var(--sl400)]">{s.patientId}</td>
                      <td className="border-b border-[var(--t18)] px-3 py-2 font-bold text-[var(--ac-cyan300)]">{s.modality}</td>
                      <td className="border-b border-[var(--t18)] px-3 py-2 text-[var(--sl300)]">{s.seriesDescription}<span className="ml-1 text-[var(--sl600)]">({s.sliceCount})</span></td>
                      <td className="border-b border-[var(--t18)] px-3 py-2 text-[var(--sl400)]">{s.studyDate}</td>
                      <td className="border-b border-[var(--t18)] px-3 py-2">
                        <select value={s.workStatus} disabled={!canAssign && s.workStatus === "onayli"} onChange={(e) => void patch(s.id, { workStatus: e.target.value })} className="rounded border border-[var(--t30)] bg-[var(--t10)] px-1 py-0.5 text-[var(--sl200)]">
                          {Object.entries(STATUS_LABEL).map(([k, v]) => <option key={k} value={k} disabled={k === "onayli" && !canAssign}>{v}</option>)}
                        </select>
                      </td>
                      <td className="border-b border-[var(--t18)] px-3 py-2 text-[var(--sl300)]">{s.assignedToName || (canAssign ? <button onClick={() => void patch(s.id, { assignTo: "me" })} className="cursor-pointer text-[var(--ac-cyan400)] hover:underline">bana ata</button> : "—")}</td>
                      <td className="border-b border-[var(--t18)] px-3 py-2">{s.reportStatus ? <span className={s.reportStatus === "onaylandi" ? "text-[var(--ac-emerald300)]" : "text-[var(--ac-rose300)]"}>{s.reportStatus === "onaylandi" ? "onaylı" : "taslak"}</span> : <span className="text-[var(--sl600)]">—</span>}</td>
                      <td className="border-b border-[var(--t18)] px-3 py-2 text-right">
                        {s.hasFiles ? <button onClick={() => { onOpenStudy(s); onClose(); }} className="cursor-pointer rounded bg-cyan-500 px-2.5 py-1 font-bold text-[var(--sl950)] hover:bg-cyan-400">Aç</button> : <span className="text-[10px] text-[var(--sl600)]">görüntü yok</span>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}

        {tab === "triaj" && <TriageQueue onOpenStudy={(s) => { onOpenStudy(s); onClose(); }} />}

        {tab === "mwl" && (
          <>
            <div className="flex flex-wrap items-center gap-2 border-b border-[var(--t25)] px-4 py-2 text-xs">
              <input type="date" value={mwlDate} onChange={(e) => setMwlDate(e.target.value)} aria-label="Planlanan tarih" className="rounded border border-[var(--t30)] bg-[var(--t10)] px-2 py-1.5 text-[var(--sl200)]" />
              <select value={mwlModality} onChange={(e) => setMwlModality(e.target.value)} aria-label="Modalite" className="rounded border border-[var(--t30)] bg-[var(--t10)] px-2 py-1.5 text-[var(--sl200)]">
                <option value="">Tüm modaliteler</option>
                {["CT", "MR", "CR", "DX", "US", "MG", "NM", "PT", "RF", "XA"].map((m) => <option key={m} value={m}>{m}</option>)}
              </select>
              <label className="flex items-center gap-1 text-[var(--sl400)]"><input type="checkbox" checked={mwlOpen} onChange={(e) => setMwlOpen(e.target.checked)} /> yalnız açık işler</label>
              <button onClick={() => void loadMwl()} className="cursor-pointer rounded bg-cyan-500 px-3 py-1.5 font-bold text-[var(--sl950)] hover:bg-cyan-400">{mwlBusy ? "Sorgulanıyor…" : "Sorgula"}</button>
              <span className="text-[var(--sl500)]">Tarih boşsa PACS bugünü döndürür. Kaynak: Yönetim → Entegrasyon → MWL kökü / DIMSE köprüsü.</span>
            </div>
            {mwlErr && <div className="border-b border-[var(--t25)] px-4 py-2 text-xs font-semibold text-[var(--ac-rose300)]">{mwlErr}</div>}
            {mwlNote && <div className="border-b border-[var(--t25)] px-4 py-2 text-xs font-semibold text-[var(--ac-emerald300)]">{mwlNote}</div>}
            <div className="min-h-0 flex-1 overflow-auto">
              <table className="w-full border-collapse text-[11px]">
                <thead className="sticky top-0 bg-[var(--t05)] text-left text-[var(--sl500)]"><tr>{["Başlangıç", "Hasta", "ID", "Modalite", "Açıklama", "İstek no", "İstasyon", "Durum", ""].map((h) => <th key={h} className="border-b border-[var(--t25)] px-3 py-2 font-semibold">{h}</th>)}</tr></thead>
                <tbody>
                  {mwl.length === 0 && <tr><td colSpan={9} className="px-3 py-8 text-center text-[var(--sl500)]">{mwlBusy ? "Sorgulanıyor…" : "Bu tarihte iş yok. HBYS'de istek oluşturulduğundan emin olun."}</td></tr>}
                  {mwl.map((m) => (
                    <tr key={`${m.stepId || m.accession}-${m.patientId}`} className="hover:bg-[var(--t14)]">
                      <td className="border-b border-[var(--t18)] px-3 py-2 font-mono text-[var(--sl400)]">{m.scheduledStart.replace("T", " ")}</td>
                      <td className="border-b border-[var(--t18)] px-3 py-2 font-semibold text-[var(--sl100)]">{m.patientName || "—"}{m.priority === "STAT" && <span className="ml-1 rounded border border-rose-400/60 bg-rose-500/20 px-1 font-mono text-[9px] font-black text-[var(--ac-rose100)]">STAT</span>}</td>
                      <td className="border-b border-[var(--t18)] px-3 py-2 font-mono text-[var(--sl400)]">{m.patientId}</td>
                      <td className="border-b border-[var(--t18)] px-3 py-2 font-bold text-[var(--ac-cyan300)]">{m.modality || "—"}</td>
                      <td className="border-b border-[var(--t18)] px-3 py-2 text-[var(--sl300)]">{m.description || m.bodyPart || "—"}</td>
                      <td className="border-b border-[var(--t18)] px-3 py-2 font-mono text-[var(--sl400)]">{m.accession || m.stepId}</td>
                      <td className="border-b border-[var(--t18)] px-3 py-2 text-[var(--sl400)]">{m.stationAeTitle || "—"}</td>
                      <td className="border-b border-[var(--t18)] px-3 py-2 text-[var(--sl300)]">{MWL_STATUS[m.status] ?? m.status}</td>
                      <td className="border-b border-[var(--t18)] px-3 py-2 text-right">
                        <button disabled={mwlBusy} onClick={() => void takeMwl(m)} className="cursor-pointer rounded bg-cyan-500 px-2.5 py-1 font-bold text-[var(--sl950)] hover:bg-cyan-400 disabled:opacity-50">Çalışmaya al</button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}

        {tab === "pacs" && (
          <>
            <div className="flex items-center gap-2 border-b border-[var(--t25)] px-4 py-2 text-xs">
              <input value={pq} onChange={(e) => setPq(e.target.value)} onKeyDown={(e) => e.key === "Enter" && void searchPacs()} placeholder="Hasta adı veya ID (QIDO-RS)…" className="w-72 rounded border border-[var(--t30)] bg-[var(--t10)] px-2 py-1.5 text-[var(--sl200)] placeholder:text-[var(--sl600)] focus:outline-none" />
              <button onClick={() => void searchPacs()} className="cursor-pointer rounded bg-cyan-500 px-3 py-1.5 font-bold text-[var(--sl950)]">Ara</button>
              <span className="text-[var(--sl500)]">PACS adresi: Yönetim → Entegrasyon.</span>
            </div>
            {pacsErr && <div className="border-b border-[var(--t25)] px-4 py-2 text-xs font-semibold text-[var(--ac-rose300)]">{pacsErr}</div>}
            <div className="min-h-0 flex-1 overflow-auto">
              <table className="w-full border-collapse text-[11px]">
                <thead className="sticky top-0 bg-[var(--t05)] text-left text-[var(--sl500)]"><tr>{["Hasta", "ID", "Tarih", "Modalite", "Açıklama", "Görüntü", ""].map((h) => <th key={h} className="border-b border-[var(--t25)] px-3 py-2 font-semibold">{h}</th>)}</tr></thead>
                <tbody>
                  {pacs.map((s) => (
                    <tr key={s.studyUid} className="hover:bg-[var(--t14)]">
                      <td className="border-b border-[var(--t18)] px-3 py-2 font-semibold text-[var(--sl100)]">{s.patientName}</td>
                      <td className="border-b border-[var(--t18)] px-3 py-2 font-mono text-[var(--sl400)]">{s.patientId}</td>
                      <td className="border-b border-[var(--t18)] px-3 py-2 text-[var(--sl400)]">{s.studyDate}</td>
                      <td className="border-b border-[var(--t18)] px-3 py-2 font-bold text-[var(--ac-cyan300)]">{s.modalities}</td>
                      <td className="border-b border-[var(--t18)] px-3 py-2 text-[var(--sl300)]">{s.description}</td>
                      <td className="border-b border-[var(--t18)] px-3 py-2 text-[var(--sl400)]">{s.instances}</td>
                      <td className="border-b border-[var(--t18)] px-3 py-2 text-right"><button onClick={() => void openPreview(s)} title="İlk kare önizleme — yalnız 1 kesit indirilir (tanılama için seriyi açın)" className="mr-1 cursor-pointer rounded border border-[var(--t39)] bg-[var(--t17)] px-2 py-1 text-[var(--sl200)] hover:border-cyan-400 hover:text-[var(--ac-cyan300)]">👁</button><button onClick={() => { onOpenPacs(s); onClose(); }} className="cursor-pointer rounded bg-cyan-500 px-2.5 py-1 font-bold text-[var(--sl950)] hover:bg-cyan-400">Getir ve aç</button></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
        {preview && (
          <div ref={previewRef} tabIndex={-1} role="dialog" aria-modal="true" aria-label="PACS önizlemesi" className="fixed inset-0 z-[60] flex items-center justify-center bg-black/70">
            <div className="w-[480px] max-w-[92vw] rounded-xl border border-[var(--t34)] bg-[var(--t05)] p-4 shadow-2xl">
              <div className="mb-2 flex items-center gap-2">
                <div className="text-xs font-black tracking-wide text-[var(--ac-cyan300)]">PACS önizleme — yalnız 1. kare</div>
                <button type="button" onClick={() => { setPreview(null); setPreviewShot(null); }} aria-label="PACS önizlemesini kapat" className="ml-auto cursor-pointer rounded border border-[var(--t39)] bg-[var(--t17)] px-2 py-0.5 text-xs text-[var(--sl300)] hover:text-white">✕</button>
              </div>
              <div className="mb-2 text-[10px] text-[var(--sl500)]">{preview.patientName || "—"} · {preview.patientId || "—"} · {preview.modality || "—"} — bu görüntü tanı amaçlı değildir; değerlendirme için seriyi açın.</div>
              {previewBusy && !previewShot && !previewErr && <div className="py-10 text-center text-xs text-[var(--sl400)]">İlk kesit PACS&apos;ten getiriliyor…</div>}
              {previewErr && <div className="rounded border border-rose-500/40 bg-rose-500/10 px-3 py-6 text-center text-xs font-semibold text-[var(--ac-rose300)]">{previewErr}</div>}
              {previewShot && (
                <>
                  <canvas ref={canvasRef} aria-label="İlk kesit önizleme" className="mx-auto block max-h-[52vh] w-auto max-w-full rounded border border-[var(--t30)] bg-black [image-rendering:pixelated]" />
                  <div className="mt-2 text-center font-mono text-[10px] text-[var(--sl500)]">{previewShot.width}×{previewShot.height}px{previewShot.frames > 1 ? ` · çok kareli (${previewShot.frames}), yalnız 1. kare gösterilir` : ""} · WL {Math.round(previewShot.wl)} / WW {Math.round(previewShot.ww)} · HU [{Math.round(previewShot.min)}, {Math.round(previewShot.max)}] · pencere PACS metadata&apos;sından (yoksa min/max yedeği)</div>
                </>
              )}
              <div className="mt-3 flex justify-end"><button onClick={() => { setPreview(null); setPreviewShot(null); }} className="cursor-pointer rounded bg-cyan-500 px-3 py-1.5 text-xs font-bold text-[var(--sl950)] hover:bg-cyan-400">Kapat</button></div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
