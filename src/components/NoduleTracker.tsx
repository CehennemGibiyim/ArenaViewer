"use client";

import { useEffect, useMemo, useState, useRef } from "react";
import { ADVICE, KIND_LABEL, csvOf, daysBetween, summarize, type NoduleKind, type NoduleTrack } from "@/lib/lungrads";
import { followUpRecommendation, type NoduleContext, type NoduleRisk } from "@/lib/noduleFollowUp";
import { recist11, recistCsv } from "@/lib/recist";
import { fullRecist, RECIST_LIMITS, type CandidateLesion, type NonTargetStatus } from "@/lib/recistFull";
import { summarizeNoduleTracking, trackingCsv } from "@/lib/lesionTracking";
import { lesionMeasurementsBlock, lesionTransferKey, type LesionRecord } from "@/lib/lesionRegistry";
import MeasureHistoryPanel from "@/components/MeasureHistoryPanel";
import { useFocusTrap } from "@/lib/useFocusTrap";

export interface MeasurementChoice { label: string; mm: number; slice: number }
interface Props {
  patientId: string; patientName: string; studyDate: string;
  measurements: MeasurementChoice[];
  onClose: () => void;
}

const COLORS = ["#22d3ee", "#fbbf24", "#f472b6", "#a3e635", "#fb923c", "#a78bfa"];
const isoDate = (s: string) => { const d = (s || "").replace(/\D/g, "").slice(0, 8); return d.length === 8 ? `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}` : new Date().toISOString().slice(0, 10); };
const uid = () => Math.random().toString(36).slice(2, 9);
const key = (pid: string) => `atik-nodules:${pid}`;

/** Nodül takibi: aynı hastanın nodül ölçümleri zaman serisi olarak izlenir; Lung-RADS özeti ve hacim ikilenme süresi hesaplanır. */
export default function NoduleTracker({ patientId, patientName, studyDate, measurements, onClose }: Props) {
  const dialogRef = useRef<HTMLDivElement>(null);
  useFocusTrap(dialogRef);

  const [tracks, setTracks] = useState<NoduleTrack[]>([]);
  const [sel, setSel] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [date, setDate] = useState(isoDate(studyDate));
  const [diam, setDiam] = useState("");
  const [solid, setSolid] = useState("");
  const [note, setNote] = useState("");
  const [newLabel, setNewLabel] = useState("");
  const [newLoc, setNewLoc] = useState("");
  const [newKind, setNewKind] = useState<NoduleKind>("solid");
  const [msg, setMsg] = useState("");
  /** Kılavuz bağlamı: tarama (Lung-RADS) / rastlantısal (Fleischner 2017). */
  const [context, setContext] = useState<NoduleContext>("insidental");
  const [risk, setRisk] = useState<NoduleRisk>("dusuk");
  const [multiple, setMultiple] = useState(false);
  // RECIST 1.1 ölçütleri — hekim işaretler
  const [newLesion, setNewLesion] = useState(false);
  const [allGone, setAllGone] = useState(false);
  /** Hedef olarak seçilen lezyonlar (organ limiti denetimi için) */
  const [targets, setTargets] = useState<string[]>([]);
  /** Non-hedef lezyon durumu (lezyon başına) */
  const [nonTarget, setNonTarget] = useState<Record<string, NonTargetStatus>>({});
  // Sunucu ölçüm geçmişi (c-measure-history)
  const [showHistory, setShowHistory] = useState(false);
  const [historyKey, setHistoryKey] = useState(0);
  const [cloudMsg, setCloudMsg] = useState("");
  // Sunucu kayıt defteri (a-track): hasta bazlı, çok kullanıcılı ortak liste.
  const [serverMsg, setServerMsg] = useState("");
  const [authors, setAuthors] = useState<Record<string, string>>({});
  const versions = useRef<Record<string, string>>({});
  const synced = useRef<Record<string, string>>({});

  const trackToRecord = (t: NoduleTrack): LesionRecord => ({
    clientId: t.id, label: t.label, location: t.location, kind: t.kind, points: t.points,
  });

  // Açılış: önce sunucu listesi; erişilemezse yerel önbellek. Yerelde olup
  // sunucuda olmayan kayıtlar **bir kez** içe aktarılır (`source: local-import`).
  useEffect(() => {
    void (async () => {
      let local: NoduleTrack[] = [];
      try { const raw = localStorage.getItem(key(patientId)); local = raw ? (JSON.parse(raw) as NoduleTrack[]) : []; } catch { local = []; }
      let server: NoduleTrack[] = [];
      let meta: Record<string, string> = {};
      const apply = (rows: Array<{ clientId: string; label: string; location: string; kind: string; points: NoduleTrack["points"]; updatedAt?: string; updatedByName?: string }>) => {
        server = rows.map((r) => ({ id: r.clientId, label: r.label, location: r.location, kind: r.kind as NoduleTrack["kind"], points: Array.isArray(r.points) ? r.points : [] }));
        for (const r of rows) {
          if (r.updatedAt) versions.current[r.clientId] = r.updatedAt;
          if (r.updatedByName) meta[r.clientId] = r.updatedByName;
        }
      };
      try {
        const r = await fetch(`/api/lesions?patientKey=${encodeURIComponent(patientId)}`, { credentials: "same-origin" });
        if (r.ok) {
          const d = (await r.json()) as { lesions?: Parameters<typeof apply>[0] };
          apply(d.lesions ?? []);
          const have = new Set(server.map((t) => t.id));
          const missing = local.filter((t) => !have.has(t.id));
          for (const t of missing) {
            const p = await fetch("/api/lesions", {
              method: "POST", credentials: "same-origin",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({ patientKey: patientId, ...trackToRecord(t), source: "local-import" }),
            }).catch(() => null);
            if (!p || !p.ok) continue;
            const pd = (await p.json().catch(() => ({}))) as { lesion?: { updatedAt?: string; updatedByName?: string } };
            server.push(t);
            if (pd.lesion?.updatedAt) versions.current[t.id] = pd.lesion.updatedAt;
            if (pd.lesion?.updatedByName) meta[t.id] = pd.lesion.updatedByName;
          }
          if (missing.length > 0) setServerMsg(`☁ ${missing.length} yerel kayıt sunucuya aktarıldı`);
          setAuthors(meta);
        }
      } catch {
        // Sunucu yok: yerel önbellekle devam (çevrimdışı).
      }
      const list = server.length > 0 ? server : local;
      setTracks(list);
      setSel(list[0]?.id ?? null);
      for (const t of list) synced.current[t.id] = JSON.stringify(t);
      setLoaded(true);
    })();
  }, [patientId]);

  // Yerel değişiklikleri sunucuya yaz (800 ms debounce) + rapora aktarım bloğunu güncelle.
  useEffect(() => {
    if (!loaded) return;
    try { localStorage.setItem(lesionTransferKey(patientId), lesionMeasurementsBlock(tracks.map(trackToRecord))); } catch { /* kota */ }
    const changed = tracks.filter((t) => synced.current[t.id] !== JSON.stringify(t));
    if (changed.length === 0) return;
    const timer = setTimeout(() => {
      void (async () => {
        for (const t of changed) {
          try {
            const r = await fetch("/api/lesions", {
              method: "POST", credentials: "same-origin",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({ patientKey: patientId, ...trackToRecord(t), updatedAt: versions.current[t.id] }),
            });
            if (r.status === 409) { setServerMsg("☁ Çakışma: lezyon başka bir kullanıcıda daha yeni. Yeniden açın."); return; }
            if (!r.ok) { setServerMsg(`☁ yazılamadı (${r.status}) — yerel kayıt korunuyor`); continue; }
            const d = (await r.json()) as { lesion?: { updatedAt?: string; updatedByName?: string } };
            if (d.lesion?.updatedAt) versions.current[t.id] = d.lesion.updatedAt;
            if (d.lesion?.updatedByName) { setAuthors((m) => ({ ...m, [t.id]: d.lesion!.updatedByName! })); }
            synced.current[t.id] = JSON.stringify(t);
            setServerMsg("☁ sunucuya kaydedildi");
          } catch {
            setServerMsg("☁ sunucuya ulaşılamadı (yerel kayıt korunuyor)");
          }
        }
      })();
    }, 800);
    return () => clearTimeout(timer);
  }, [tracks, loaded, patientId]);
  useEffect(() => {
    if (!loaded) return;
    void (async () => {
      try { localStorage.setItem(key(patientId), JSON.stringify(tracks)); } catch { setMsg("Tarayıcı depolama alanı dolu; kayıt yapılamadı."); }
    })();
  }, [tracks, loaded, patientId]);

  // Ölçümleri sunucuya da yaz (tarayıcı kaydı tek başına cihaza bağlı kalmasın).
  useEffect(() => {
    if (!loaded || tracks.length === 0) return;
    const entries = tracks.flatMap((t) => t.points.map((p) => ({
      patientId, patientName, studyDate: p.date, label: t.label, anatomy: t.location,
      kind: t.kind, longMm: p.diameterMm,
    })));
    if (entries.length === 0) return;
    let live = true;
    void (async () => {
      try {
        const r = await fetch("/api/measurements", {
          method: "POST", credentials: "same-origin",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ entries }),
        });
        if (!live) return;
        const body = (await r.json().catch(() => ({}))) as { saved?: number; error?: string };
        setCloudMsg(r.ok ? `☁ ${body.saved ?? entries.length} ölçüm sunucuya yazıldı` : `☁ yazılamadı: ${body.error ?? r.status}`);
        if (r.ok) setHistoryKey((k) => k + 1);
      } catch {
        if (live) setCloudMsg("☁ sunucuya ulaşılamadı (yerel kayıt korunuyor)");
      }
    })();
    return () => { live = false; };
  }, [tracks, loaded, patientId, patientName]);

  const cur = tracks.find((t) => t.id === sel) ?? null;
  const sum = useMemo(() => (cur ? summarize(cur) : null), [cur]);
  // Kılavuz önerisi (a-track): bağlam + risk + nodül tipi. Özet niteliğindedir.
  const followUp = useMemo(() => {
    if (!cur || !sum) return null;
    return followUpRecommendation(
      {
        kind: cur.kind,
        diameterMm: sum.latest.diameterMm,
        solidMm: sum.latest.solidMm ?? 0,
        risk,
        multiple,
      },
      context,
    );
  }, [cur, sum, risk, multiple, context]);
  // RECIST 1.1: seçilen hedefler üzerinden toplam + non-hedef + genel yanıt.
  const candidates: CandidateLesion[] = useMemo(
    () => tracks.map((t) => ({
      id: t.id,
      label: t.label,
      organ: (t.location || "diğer").split(/[\s/]/)[0] || "diğer",
      sizeMm: [...t.points].sort((a, b) => b.date.localeCompare(a.date))[0]?.diameterMm ?? null,
      lymphNode: /lenf|nodu|nodal/i.test(`${t.label} ${t.location}`),
      selected: targets.includes(t.id),
    })),
    [tracks, targets],
  );
  const full = useMemo(
    () => fullRecist({
      tracks,
      candidates,
      nonTargetStatuses: Object.values(nonTarget),
      newLesion,
      allDisappeared: allGone,
    }),
    [tracks, candidates, nonTarget, newLesion, allGone],
  );
  // Çalışmalar arası eşleştirme (a-track): en yeni iki tarih, lenf nodu tablosu.
  const crossStudy = useMemo(
    () => summarizeNoduleTracking(tracks.map((t) => ({ id: t.id, label: t.label, location: t.location, points: t.points }))),
    [tracks],
  );
  const recist = useMemo(
    () => recist11(tracks.filter((t) => targets.length === 0 || targets.includes(t.id)), { newLesion, allDisappeared: allGone }),
    [tracks, targets, newLesion, allGone],
  );

  const addTrack = () => {
    const label = newLabel.trim() || `Nodül ${tracks.length + 1}`;
    const t: NoduleTrack = { id: uid(), label, location: newLoc.trim(), kind: newKind, points: [] };
    setTracks((x) => [...x, t]); setSel(t.id); setNewLabel(""); setNewLoc("");
  };
  const addPoint = () => {
    if (!cur) return;
    const d = parseFloat(diam.replace(",", "."));
    if (!Number.isFinite(d) || d <= 0 || d > 200) { setMsg("Geçerli bir çap (mm) girin."); return; }
    const s = solid ? parseFloat(solid.replace(",", ".")) : undefined;
    if (cur.points.some((p) => p.date === date)) { setMsg("Bu tarihte zaten ölçüm var; önce silin."); return; }
    setTracks((all) => all.map((t) => (t.id === cur.id ? { ...t, points: [...t.points, { date, diameterMm: d, solidMm: s, note: note.trim() || undefined }] } : t)));
    setDiam(""); setSolid(""); setNote(""); setMsg("");
  };
  const delPoint = (date0: string) => setTracks((all) => all.map((t) => (t.id === sel ? { ...t, points: t.points.filter((p) => p.date !== date0) } : t)));
  const delTrack = (id: string) => {
    setTracks((all) => all.filter((t) => t.id !== id));
    setSel((s) => (s === id ? null : s));
    void fetch("/api/lesions", {
      method: "DELETE", credentials: "same-origin",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ patientKey: patientId, clientId: id, updatedAt: versions.current[id] }),
    }).then((r) => {
      delete synced.current[id];
      setServerMsg(r.ok ? "☁ sunucudan silindi" : "☁ silme sunucuya yansımadı (yerel kayıt silindi)");
    }).catch(() => setServerMsg("☁ silme sunucuya ulaşamadı (yerel kayıt silindi)"));
  };

  // grafik — eksen üst sınırı, bileşen açılışında bir kez alınır (render'da saflık için)
  const [chartNow] = useState(() => Date.now());
  const all = tracks.flatMap((t) => t.points.map((p) => ({ t: new Date(p.date).getTime(), d: p.diameterMm })));
  const tMin = Math.min(...all.map((a) => a.t), chartNow), tMax = Math.max(...all.map((a) => a.t), tMin + 86400000 * 30);
  const dMax = Math.max(16, ...all.map((a) => a.d * 1.15));
  const X = (t: number) => 44 + ((t - tMin) / (tMax - tMin)) * 436, Y = (d: number) => 190 - (d / dMax) * 170;
  const sortedPts = (t: NoduleTrack) => [...t.points].sort((a, b) => a.date.localeCompare(b.date));

  const downloadCsv = () => {
    const cross = crossStudy.baselineDate && crossStudy.followUpDate
      ? "\n\nÇalışmalar arası eşleştirme (" + crossStudy.baselineDate + " → " + crossStudy.followUpDate + ")\n" + trackingCsv(crossStudy.result, crossStudy.nodes)
      : "";
    const body = csvOf(tracks) + (recist ? "\n\n" + recistCsv(recist) : "") + "\n\nRECIST 1.1 (genel)\n" + full.text + cross;
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob(["\ufeff" + body], { type: "text/csv;charset=utf-8" }));
    a.download = `nodul-takibi-${patientId}.csv`; document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 3000);
  };
  const inp = "rounded border border-[var(--t30)] bg-[var(--t10)] px-1.5 py-0.5 text-[var(--sl100)]";

  return (
    <div ref={dialogRef} tabIndex={-1} className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4" data-help-id="nodul-takibi" role="dialog" aria-modal="true" aria-label="Nodül takibi ve RECIST">
      <div className="flex max-h-full w-full max-w-4xl flex-col overflow-hidden rounded-xl border border-[var(--t39)] bg-[var(--t05)] text-xs text-[var(--sl200)] shadow-2xl">
        <div className="flex items-center justify-between border-b border-[var(--t25)] px-4 py-2">
          <div><span className="text-sm font-bold text-[var(--ac-cyan300)]">Nodül takibi</span> <span className="text-[var(--sl400)]">· {patientName} · {patientId}</span></div>
          <button onClick={onClose} className="cursor-pointer rounded border border-[var(--t39)] px-2 py-0.5 hover:bg-[var(--t26)]">✕ Kapat</button>
        </div>
        <div className="grid min-h-0 flex-1 gap-3 overflow-y-auto p-4 md:grid-cols-2">
          <div className="space-y-3">
            <div className="rounded-lg border border-[var(--t25)] p-2">
              <div className="mb-1 font-bold text-[var(--sl100)]">Nodüller</div>
              {tracks.length === 0 && <div className="text-[var(--sl500)]">Henüz nodül yok. Aşağıdan ekleyin.</div>}
              {tracks.map((t, i) => (
                <div key={t.id} className={`flex items-center justify-between rounded px-2 py-1 ${sel === t.id ? "bg-cyan-400/10 ring-1 ring-cyan-400/40" : ""}`}>
                  <button className="flex-1 cursor-pointer text-left" onClick={() => setSel(t.id)}><span className="mr-2 inline-block h-2 w-2 rounded-full" style={{ background: COLORS[i % COLORS.length] }} />{t.label}{t.location ? ` · ${t.location}` : ""} <span className="text-[var(--sl500)]">({KIND_LABEL[t.kind]}, {t.points.length} ölçüm{authors[t.id] ? ` · son: ${authors[t.id]}` : ""})</span></button>
                  <button aria-label={`${t.label} sil`} className="cursor-pointer px-1 text-[var(--sl500)] hover:text-[var(--ac-red400)]" onClick={() => { if (window.confirm(`${t.label} ve tüm ölçümleri silinsin mi?`)) delTrack(t.id); }}>🗑</button>
                </div>
              ))}
              <div className="mt-2 flex flex-wrap items-center gap-1.5 border-t border-[var(--t25)] pt-2">
                <input aria-label="Nodül adı" placeholder="Ad (ör. N1)" value={newLabel} onChange={(e) => setNewLabel(e.target.value)} className={`${inp} w-20`} />
                <input aria-label="Konum" placeholder="Konum (SÜL…)" value={newLoc} onChange={(e) => setNewLoc(e.target.value)} className={`${inp} w-24`} />
                <select aria-label="Tür" value={newKind} onChange={(e) => setNewKind(e.target.value as NoduleKind)} className={inp}>{(Object.keys(KIND_LABEL) as NoduleKind[]).map((k) => <option key={k} value={k}>{KIND_LABEL[k]}</option>)}</select>
                <button data-testid="add-nodule" onClick={addTrack} className="cursor-pointer rounded bg-cyan-500 px-2 py-0.5 font-bold text-black">＋ Nodül</button>
              </div>
            </div>
            {cur && (
              <div className="rounded-lg border border-[var(--t25)] p-2">
                <div className="mb-1 font-bold text-[var(--sl100)]">Ölçüm ekle · {cur.label}</div>
                <div className="flex flex-wrap items-center gap-1.5">
                  <input aria-label="Tarih" type="date" value={date} onChange={(e) => setDate(e.target.value)} className={inp} />
                  <input aria-label="Çap (mm)" placeholder="Çap mm" value={diam} onChange={(e) => setDiam(e.target.value)} className={`${inp} w-20`} />
                  {cur.kind === "partsolid" && <input aria-label="Solid bileşen (mm)" placeholder="Solid mm" value={solid} onChange={(e) => setSolid(e.target.value)} className={`${inp} w-20`} />}
                  <input aria-label="Not" placeholder="Not" value={note} onChange={(e) => setNote(e.target.value)} className={`${inp} w-28`} />
                  <button data-testid="add-point" onClick={addPoint} className="cursor-pointer rounded bg-cyan-500 px-2 py-0.5 font-bold text-black">Ekle</button>
                </div>
                {measurements.length > 0 && (
                  <div className="mt-2 flex flex-wrap items-center gap-1.5 text-[11px] text-[var(--sl400)]">Açık görüntüdeki ölçümden al:
                    {measurements.map((m, i) => <button key={i} onClick={() => setDiam(m.mm.toFixed(1))} className="cursor-pointer rounded border border-[var(--t39)] px-1.5 py-0.5 hover:bg-[var(--t26)]">{m.label} · K{m.slice + 1} · {m.mm.toFixed(1)} mm</button>)}
                  </div>
                )}
                {msg && <div className="mt-1 text-[var(--ac-amber300)]">{msg}</div>}
                <table className="mt-2 w-full text-left"><tbody>
                  {sortedPts(cur).map((p) => (
                    <tr key={p.date} className="border-t border-[var(--t25)]"><td className="py-0.5 font-mono">{p.date}</td><td className="font-mono text-[var(--ac-cyan300)]">{p.diameterMm.toFixed(1)} mm{p.solidMm ? ` (solid ${p.solidMm})` : ""}</td><td className="text-[var(--sl500)]">{p.note}</td><td className="text-right"><button aria-label={`${p.date} sil`} className="cursor-pointer text-[var(--sl500)] hover:text-[var(--ac-red400)]" onClick={() => delPoint(p.date)}>✕</button></td></tr>
                  ))}
                </tbody></table>
              </div>
            )}
          </div>
          <div className="space-y-3">
            <div className="rounded-lg border border-[var(--t25)] p-2">
              <div className="mb-1 font-bold text-[var(--sl100)]">Çap – zaman</div>
              <svg data-testid="nodule-chart" viewBox="0 0 500 215" className="w-full">
                <rect x="0" y="0" width="500" height="215" fill="var(--t02)" />
                {[6, 8, 15].filter((v) => v < dMax).map((v) => (
                  <g key={v}><line x1="44" x2="480" y1={Y(v)} y2={Y(v)} stroke="var(--t40)" strokeDasharray="4 4" /><text x="8" y={Y(v) + 3} fontSize="9" fill="var(--t42)">{v} mm</text></g>
                ))}
                <line x1="44" x2="480" y1="190" y2="190" stroke="var(--t41)" /><line x1="44" x2="44" y1="20" y2="190" stroke="var(--t41)" />
                <text x="44" y="206" fontSize="9" fill="var(--t44)">{new Date(tMin).toISOString().slice(0, 10)}</text>
                <text x="480" y="206" fontSize="9" fill="var(--t44)" textAnchor="end">{new Date(tMax).toISOString().slice(0, 10)}</text>
                <text x="8" y="14" fontSize="9" fill="var(--t44)">çap (mm)</text>
                {tracks.map((t, i) => {
                  const pts = sortedPts(t); const c = COLORS[i % COLORS.length];
                  return (
                    <g key={t.id} opacity={sel && sel !== t.id ? 0.45 : 1}>
                      <polyline fill="none" stroke={c} strokeWidth="2" points={pts.map((p) => `${X(new Date(p.date).getTime())},${Y(p.diameterMm)}`).join(" ")} />
                      {pts.map((p) => <circle key={p.date} cx={X(new Date(p.date).getTime())} cy={Y(p.diameterMm)} r="3.5" fill={c}><title>{`${t.label} · ${p.date} · ${p.diameterMm} mm`}</title></circle>)}
                    </g>
                  );
                })}
              </svg>
              <div className="text-[10px] text-[var(--sl500)]">Kesikli çizgiler: 6 / 8 / 15 mm (Lung-RADS solid nodül boyut eşikleri).</div>
            </div>
            {cur && sum && (
              <div className="rounded-lg border border-[var(--t25)] p-2 leading-relaxed" data-testid="nodule-summary">
                <div className="mb-1 font-bold text-[var(--sl100)]">Özet · {cur.label}</div>
                <div>Son ölçüm: <b className="text-[var(--ac-cyan300)]">{sum.latest.diameterMm.toFixed(1)} mm</b> ({sum.latest.date})</div>
                <div>İlk ölçümden değişim: <b>{sum.growthMm >= 0 ? "+" : ""}{sum.growthMm.toFixed(1)} mm</b>{sum.growth12mMm !== null && <> · son 12 ay: <b>{sum.growth12mMm >= 0 ? "+" : ""}{sum.growth12mMm.toFixed(1)} mm</b></>}</div>
                <div>Durum: <b>{{ baseline: "İlk (bazal)", new: "Yeni", growing: "Büyüyor", stable: "Stabil" }[sum.status]}</b>{sum.vdtDays !== null && <> · hacim ikilenme süresi ≈ <b>{Math.round(sum.vdtDays)} gün</b>{sum.vdtDays < 400 ? " (hızlı büyüme)" : ""}</>}</div>
                <div className="mt-1 rounded bg-cyan-400/10 px-2 py-1">Lung-RADS (özet eşik): <b className="text-[var(--ac-cyan200)]">{sum.category}</b> — {ADVICE[sum.category]}</div>
                <div className="mt-1 flex flex-wrap items-center gap-1.5 rounded border border-[var(--t30)] bg-[var(--t05)] px-2 py-1">
                  <span className="font-bold text-[var(--sl200)]">Kılavuz bağlamı:</span>
                  <select aria-label="Kılavuz bağlamı" value={context} onChange={(e) => setContext(e.target.value as NoduleContext)} className="rounded border border-[var(--t34)] bg-[var(--t17)] px-1.5 py-0.5">
                    <option value="insidental">Rastlantısal (Fleischner 2017)</option>
                    <option value="tarama">Tarama (Lung-RADS v2022)</option>
                  </select>
                  {context === "insidental" && (
                    <>
                      <select aria-label="Risk sınıfı" value={risk} onChange={(e) => setRisk(e.target.value as NoduleRisk)} className="rounded border border-[var(--t34)] bg-[var(--t17)] px-1.5 py-0.5">
                        <option value="dusuk">düşük risk</option>
                        <option value="yuksek">yüksek risk</option>
                      </select>
                      <label className="flex items-center gap-1 text-[10px] text-[var(--sl400)]">
                        <input type="checkbox" checked={multiple} onChange={(e) => setMultiple(e.target.checked)} /> birden çok nodül
                      </label>
                    </>
                  )}
                </div>
                {followUp && (
                  <div className="mt-1 rounded border border-violet-400/30 bg-violet-400/10 px-2 py-1 leading-relaxed" data-testid="nodule-guideline">
                    <div className="font-bold text-[var(--ac-violet200)]">{followUp.framework}</div>
                    <div className="mt-0.5">İzlem: <b>{followUp.followUpLabel}</b></div>
                    <ul className="mt-0.5 list-disc pl-4 text-[10.5px] text-[var(--sl300)]">
                      {followUp.actions.map((a) => <li key={a}>{a}</li>)}
                    </ul>
                    <div className="mt-0.5 text-[10px] text-[var(--sl500)]">{followUp.note}{followUp.caution ? ` Uyarı: ${followUp.caution}` : ""}</div>
                  </div>
                )}
                {cur.points.length > 1 && <div className="text-[var(--sl500)]">Toplam izlem süresi {Math.round(daysBetween(sum.first.date, sum.latest.date))} gün.</div>}
              </div>
            )}
            {recist && (
              <div className="rounded-lg border border-[var(--t25)] p-2 leading-relaxed" data-testid="recist-panel">
                <div className="mb-1 flex flex-wrap items-center justify-between gap-1 font-bold text-[var(--sl100)]">
                  <span>RECIST 1.1 · Hedef lezyon yanıtı</span>
                  <span
                    className={`rounded px-1.5 py-0.5 text-[10px] font-black ${
                      recist.response === "PD"
                        ? "bg-rose-500/20 text-[var(--ac-rose200)]"
                        : recist.response === "PR"
                          ? "bg-emerald-500/20 text-[var(--ac-emerald200)]"
                          : recist.response === "CR"
                            ? "bg-cyan-500/20 text-[var(--ac-cyan200)]"
                            : "bg-[var(--sl500)]/20 text-[var(--sl200)]"
                    }`}
                  >
                    {recist.responseLabel}
                  </span>
                </div>
                <div className="grid grid-cols-2 gap-x-3 gap-y-0.5 font-mono text-[11px]">
                  <div className="text-[var(--sl500)]">Bazal · {recist.baselineDate}</div>
                  <div className="text-right text-[var(--ac-cyan300)]">{recist.baselineSumMm.toFixed(1)} mm</div>
                  <div className="text-[var(--sl500)]">İzlem · {recist.followUpDate}</div>
                  <div className="text-right text-[var(--ac-cyan300)]">{recist.followUpSumMm.toFixed(1)} mm</div>
                  <div className="text-[var(--sl500)]">Değişim</div>
                  <div className="text-right">
                    {recist.deltaMm >= 0 ? "+" : ""}
                    {recist.deltaMm.toFixed(1)} mm ({recist.deltaPct === null ? "—" : `${recist.deltaPct >= 0 ? "+" : ""}${recist.deltaPct.toFixed(1)} %`})
                  </div>
                  <div className="text-[var(--sl500)]">Hedef lezyon</div>
                  <div className="text-right">
                    {recist.targetCount}
                    {recist.overLimit ? " (≤10 sınırı aşıldı)" : ""}
                  </div>
                </div>
                <div className="mt-1 rounded bg-[var(--t10)] px-2 py-1 text-[11px] text-[var(--sl300)]">{recist.criteria}</div>

                <div className="mt-1.5 rounded border border-[var(--t25)] p-1.5">
                  <div className="mb-1 flex items-center justify-between text-[10px] uppercase tracking-wider text-[var(--sl500)]">
                    <span>Hedef lezyon seçimi</span>
                    <span>{full.selection.targetCount}/{RECIST_LIMITS.total}{full.selection.targetCount > 0 ? ` · organ başına ≤${RECIST_LIMITS.perOrgan}` : ""}</span>
                  </div>
                  <div className="flex flex-wrap gap-1">
                    {tracks.map((t) => {
                      const on = targets.includes(t.id);
                      return (
                        <button key={t.id} type="button" onClick={() => setTargets((cur) => (on ? cur.filter((x) => x !== t.id) : [...cur, t.id]))}
                          className={`cursor-pointer rounded border px-1.5 py-0.5 text-[10px] ${on ? "border-cyan-400/60 bg-cyan-400/15 text-[var(--ac-cyan200)]" : "border-[var(--t39)] text-[var(--sl400)] hover:bg-[var(--t26)]"}`}>
                          {on ? "★ " : "☆ "}{t.label}
                        </button>
                      );
                    })}
                  </div>
                  {full.selection.issues.length > 0 && (
                    <ul className="mt-1 space-y-0.5 text-[10px]">
                      {full.selection.issues.map((i, k) => (
                        <li key={k} className={i.severity === "hata" ? "text-[var(--ac-rose300)]" : "text-[var(--ac-amber300)]"}>• {i.message}</li>
                      ))}
                    </ul>
                  )}
                </div>
                <div className="mt-1.5 grid gap-1 text-[11px] sm:grid-cols-2">
                  <div>
                    <span className="text-[var(--sl500)]">Non-hedef lezyonlar:</span>
                    {tracks.length === 0 && <span className="text-[var(--sl600)]"> —</span>}
                    {tracks.map((t) => (
                      <label key={t.id} className="mt-0.5 flex items-center justify-between gap-1">
                        <span className="truncate text-[var(--sl400)]">{t.label}</span>
                        <select
                          aria-label={`${t.label} non-hedef durumu`}
                          value={nonTarget[t.id] ?? ""}
                          onChange={(e) => setNonTarget((cur) => ({ ...cur, [t.id]: (e.target.value || "belirsiz") as NonTargetStatus }))}
                          className="rounded border border-[var(--t30)] bg-[var(--t10)] px-1 py-0 text-[10px] text-[var(--sl200)]"
                        >
                          <option value="">—</option>
                          <option value="kayboldu">kayboldu</option>
                          <option value="kalici">stabil</option>
                          <option value="artis">kesin ilerleme</option>
                          <option value="belirsiz">belirsiz</option>
                        </select>
                      </label>
                    ))}
                  </div>
                  <div className="rounded bg-[var(--t10)] px-2 py-1">
                    <div className="text-[var(--sl500)]">GENEL YANIT</div>
                    <div className="font-bold text-[var(--sl100)]">{full.overall.label}</div>
                    <div className="text-[10px] leading-snug text-[var(--sl400)]">{full.overall.reason}</div>
                    <div className="mt-0.5 text-[10px] text-[var(--sl500)]">Non-hedef: {full.nonTarget}</div>
                  </div>
                </div>

                <div className="mt-1.5 flex flex-wrap items-center gap-3 text-[11px]">
                  <label className="flex cursor-pointer items-center gap-1.5 text-[var(--sl300)]">
                    <input
                      type="checkbox"
                      checked={newLesion}
                      onChange={(e) => setNewLesion(e.target.checked)}
                      className="h-3.5 w-3.5 accent-rose-500"
                    />
                    İzlemde <b>yeni lezyon</b> var (hekim işareti → PD)
                  </label>
                  <label className="flex cursor-pointer items-center gap-1.5 text-[var(--sl300)]">
                    <input
                      type="checkbox"
                      checked={allGone}
                      onChange={(e) => setAllGone(e.target.checked)}
                      className="h-3.5 w-3.5 accent-cyan-500"
                    />
                    Tüm hedef lezyonlar <b>kayboldu</b> (→ CR)
                  </label>
                </div>

                <table className="mt-2 w-full text-left text-[11px]">
                  <thead>
                    <tr className="text-[10px] uppercase tracking-wider text-[var(--sl500)]">
                      <th className="py-0.5 font-semibold">Lezyon</th>
                      <th className="py-0.5 text-right font-semibold">Bazal</th>
                      <th className="py-0.5 text-right font-semibold">İzlem</th>
                      <th className="py-0.5 text-right font-semibold">Δ%</th>
                    </tr>
                  </thead>
                  <tbody>
                    {recist.lesions.map((l) => (
                      <tr key={l.label} className="border-t border-[var(--t25)]">
                        <td className="py-0.5">{l.label}</td>
                        <td className="py-0.5 text-right font-mono text-[var(--ac-cyan300)]">{l.baselineMm === null ? "—" : `${l.baselineMm.toFixed(1)} mm`}</td>
                        <td className="py-0.5 text-right font-mono text-[var(--ac-cyan300)]">{l.followUpMm === null ? "—" : `${l.followUpMm.toFixed(1)} mm`}</td>
                        <td className="py-0.5 text-right font-mono">
                          {l.deltaPct === null ? (
                            <span className="text-[var(--ac-amber300)]">bazal yok</span>
                          ) : (
                            `${l.deltaPct >= 0 ? "+" : ""}${l.deltaPct.toFixed(1)}`
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                <div className="mt-1.5 text-[10px] leading-relaxed text-[var(--sl500)]">
                  Hesap yalnız girilen en uzun çaplara dayanır. Hedef lezyon seçimi, organ başına ≤5 / toplam ≤10 sınırı,
                  lenf nodu (kısa eksen) ölçümleri ve non-hedef lezyonların değerlendirilmesi hekim sorumluluğundadır.
                  <span className="text-[var(--ac-amber300)]"> Klinik karar aracı değildir; sonuç radyoloji uzmanı tarafından doğrulanmalıdır.</span>
                </div>
              </div>
            )}
            <div className="rounded-lg border border-[var(--t25)] p-2 leading-relaxed" data-testid="cross-study-panel">
              <div className="flex flex-wrap items-center justify-between gap-1">
                <b className="text-[var(--sl100)]">Çalışmalar arası eşleştirme</b>
                <span className="text-[10px] text-[var(--sl500)]">
                  {crossStudy.baselineDate && crossStudy.followUpDate
                    ? `${crossStudy.baselineDate} → ${crossStudy.followUpDate}`
                    : "en az iki farklı tarihte ölçüm gerekir"}
                </span>
              </div>
              {crossStudy.pairs.length > 0 && (
                <table className="mt-1 w-full text-left text-[11px]">
                  <thead>
                    <tr className="text-[10px] uppercase tracking-wider text-[var(--sl500)]">
                      <th className="py-0.5 font-semibold">Lezyon</th>
                      <th className="py-0.5 font-semibold">Bölge</th>
                      <th className="py-0.5 text-right font-semibold">Bazal</th>
                      <th className="py-0.5 text-right font-semibold">İzlem</th>
                      <th className="py-0.5 text-right font-semibold">Δ mm</th>
                    </tr>
                  </thead>
                  <tbody>
                    {crossStudy.pairs.map((p, i) => (
                      <tr key={`${p.label}-${i}`} className="border-t border-[var(--t20)]">
                        <td className="py-0.5 text-[var(--sl200)]">{p.label}</td>
                        <td className="py-0.5 text-[var(--sl400)]">{p.anatomy}</td>
                        <td className="py-0.5 text-right font-mono text-[var(--sl300)]">{p.fromMm === null ? "—" : `${p.fromMm.toFixed(1)}`}</td>
                        <td className="py-0.5 text-right font-mono text-[var(--sl300)]">{p.toMm === null ? "—" : `${p.toMm.toFixed(1)}`}</td>
                        <td className={`py-0.5 text-right font-mono ${p.deltaMm && p.deltaMm > 0 ? "text-[var(--ac-amber300)]" : p.deltaMm && p.deltaMm < 0 ? "text-[var(--ac-emerald300)]" : "text-[var(--sl400)]"}`}>
                          {p.deltaMm === null ? "—" : `${p.deltaMm >= 0 ? "+" : ""}${p.deltaMm.toFixed(1)}`}
                          {p.pctChange !== null && <span className="ml-1 text-[9.5px] text-[var(--sl500)]">({p.pctChange >= 0 ? "+" : ""}{p.pctChange}%)</span>}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
              {(crossStudy.result.newOnes.length > 0 || crossStudy.result.disappeared.length > 0) && (
                <div className="mt-1 text-[10.5px]">
                  {crossStudy.result.newOnes.length > 0 && <div className="text-[var(--ac-rose300)]">Yeni: {crossStudy.result.newOnes.map((r) => `${r.location} (${r.anatomy})`).join(", ")}</div>}
                  {crossStudy.result.disappeared.length > 0 && <div className="text-[var(--sl400)]">Saptanmayan: {crossStudy.result.disappeared.map((r) => `${r.location} (${r.anatomy})`).join(", ")}</div>}
                </div>
              )}
              {crossStudy.nodes.length > 0 && (
                <div className="mt-1.5">
                  <div className="text-[10px] uppercase tracking-wider text-[var(--sl500)]">Lenf nodları (kısa eksen)</div>
                  <div className="mt-0.5 flex flex-wrap gap-1">
                    {crossStudy.nodes.map((n) => (
                      <span key={n.id} className={`rounded border px-1.5 py-0.5 text-[10px] ${n.category === "patolojik" ? "border-rose-400/50 text-[var(--ac-rose200)]" : n.category === "takip" ? "border-amber-400/50 text-[var(--ac-amber200)]" : "border-[var(--t35)] text-[var(--sl300)]"}`}>
                        {n.label} · {n.shortAxisMm === null ? "—" : `${n.shortAxisMm} mm`}
                      </span>
                    ))}
                  </div>
                </div>
              )}
              <div className="mt-1 text-[10px] leading-relaxed text-[var(--sl500)]">{crossStudy.note} Eşleştirme anatomi + lezyon adına dayalı kuraldır; aynı lezyon olduğu hekim tarafından doğrulanmalıdır.</div>
            </div>
            <div className="rounded border border-amber-400/30 bg-amber-400/5 p-2 text-[10px] leading-relaxed text-[var(--ac-amber200)]">
              Kategori, ACR Lung-RADS v2022 eşiklerinin ÖZETİ ve girilen çaplara dayanır. «Kılavuz bağlamı» **rastlantısal** seçilirse Fleischner 2017 özeti (nodül tipi + solid bileşen + risk sınıfı) gösterilir; **tarama** seçilirse Lung-RADS. Risk sınıfını kılavuz tanımına göre hekim belirler; uygulama risk hesaplamaz. Her iki öneri de **karar aracı değildir** — konum, morfoloji, önceki görüntüler, immünsüpresyon ve yerel protokol hekim değerlendirmesindedir. Klinik karar aracı değildir. Kayıtlar hasta bazında **sunucuda** tutulur (kurum kapsamlı, son değiştiren görünür); tarayıcı yalnız çevrimdışı önbellektir. En yeni ölçümler rapora otomatik aktarılır (aynı blok tekrar eklenmez).
            </div>
          </div>
        </div>
        <div className="flex items-center justify-between border-t border-[var(--t25)] px-4 py-2">
          <span className="text-[var(--sl500)]">{tracks.length} nodül · {tracks.reduce((a, t) => a + t.points.length, 0)} ölçüm{cloudMsg ? ` · ${cloudMsg}` : ""}{serverMsg ? ` · ${serverMsg}` : ""}</span>
          <div className="flex items-center gap-2">
            <button onClick={() => setShowHistory(true)} className="cursor-pointer rounded border border-[var(--t39)] px-3 py-1 hover:bg-[var(--t26)]">☁ Sunucu geçmişi</button>
            <button disabled={tracks.length === 0} onClick={downloadCsv} className="cursor-pointer rounded border border-[var(--t39)] px-3 py-1 font-bold hover:bg-[var(--t26)] disabled:opacity-40">CSV indir</button>
          </div>
        </div>
      </div>
      {showHistory && (
        <MeasureHistoryPanel patientId={patientId} refreshKey={historyKey} onClose={() => setShowHistory(false)} />
      )}
    </div>
  );
}
