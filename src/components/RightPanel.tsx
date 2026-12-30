"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { fmtConf } from "@/lib/format";
import { KIND_LABEL, annotationSummary, suvVariantFactorsOf } from "@/lib/geometry";
import { formatMemoryBytes, seriesSliceBytes } from "@/lib/byteLru";
import ReviewMetrics from "./ReviewMetrics";
import ColorMapPanel from "./ColorMapPanel";
import MammoComparePanel from "./MammoComparePanel";
import { frameIndexFor, isMammoSeries, pairLabel, pairMammoSeries, type MammoPair } from "@/lib/mammoCompare";
import MeasureHistoryPanel from "./MeasureHistoryPanel";
import MeasurementHistoryWriter from "./MeasurementHistoryWriter";
import { historyCandidates } from "@/lib/measurementHistoryBridge";
import { priorDelta } from "@/lib/priorCompare";
import { BAND_LABEL, uncertaintyBand, uncertaintyNote } from "@/lib/uncertainty";
import type {
  AiMode, AiProtocol, AnalysisResult, Annotation, Finding, KeyImage, SavedReport, SeriesData, StudyRow, UserInfo,
} from "@/lib/types";
import type { ScanState } from "./Viewport";
import type { CxrResult } from "@/lib/cxrModel";
import { ASSESSMENT_LABEL, MSK_PROTOCOLS, findMskProtocol } from "@/lib/msk";

const SEV: Record<string, { color: string; bg: string; label: string }> = {
  kritik: { color: "#ff3b5c", bg: "rgba(255,59,92,0.14)", label: "KRİTİK" },
  yuksek: { color: "#ff9f1c", bg: "rgba(255,159,28,0.13)", label: "YÜKSEK" },
  orta: { color: "#ffd60a", bg: "rgba(255,214,10,0.12)", label: "ORTA" },
  dusuk: { color: "#4cc9f0", bg: "rgba(76,201,240,0.11)", label: "DÜŞÜK" },
  normal: { color: "#2ee6a8", bg: "rgba(46,230,168,0.11)", label: "BİLGİ" },
};

const MODES: { id: AiMode; icon: string; title: string; sub: string }[] = [
  { id: "kapsamli", icon: "▤", title: "Kapsamlı rapor", sub: "Kesit bazlı bulgular" },
  { id: "triyaj", icon: "⚠", title: "Acil triyaj", sub: "Kritik aday taraması" },
  { id: "ayirici", icon: "⇄", title: "Ayırıcı tanı", sub: "Olasılık + gerekçe" },
  { id: "hasta", icon: "☺", title: "Hasta özeti", sub: "Anlaşılır açıklama" },
];

export interface FeedItem {
  t: string;
  text: string;
  kind: "info" | "finding" | "done" | "warn";
}
type Status = "idle" | "infer" | "scanning" | "done";
type PanelTab = "ai" | "rapor" | "olcum" | "dicom" | "gecmis" | "mammo";

interface Props {
  user: UserInfo;
  series: SeriesData | null;
  /** Çalışma alanındaki tüm seriler (mamografi sağ-sol eşleştirmesi için). */
  allSeries?: SeriesData[];
  currentSlice: number;
  status: Status;
  scan: ScanState | null;
  mode: AiMode;
  setMode: (m: AiMode) => void;
  clinicalNote: string;
  setClinicalNote: (s: string) => void;
  protocol: AiProtocol;
  setProtocol: (p: AiProtocol) => void;
  resolved: "ct-head" | "ct-chest" | "image-review" | "none";
  analysis: AnalysisResult | null;
  revealedIds: Set<string>;
  feed: FeedItem[];
  engineNotes: string[];
  onStart: () => void;
  onGotoFinding: (f: Finding) => void;
  activeFindingId: string | null;
  overlayOpacity: number;
  setOverlayOpacity: (n: number) => void;
  hasMasks: boolean;
  /** CXR modelinden gelen çözülmüş ısı haritaları (bulgu id anahtarlı). */
  hasHeats?: boolean;
  heatOpacity?: number;
  setHeatOpacity?: (n: number) => void;
  /** CXR model olasılıkları (14 sınıf); yoksa null. */
  cxr?: CxrResult | null;
  /** Gölge modda rapora girmeyen AI adayı sayısı > 0 ise gösterge görünür. */
  shadowMode?: boolean;
  shadowCount?: number;
  annotations: Annotation[];
  pxMm: number;
  onDeleteAnnotation: (id: string) => void;
  onClearAnnotations: () => void;
  /** Anotasyonu serinin tüm kesitlerine kopyalar (m-persist). */
  onCopyAnnotationToSlices?: (a: Annotation) => void;
  onGotoSlice: (i: number) => void;
  keyImages: KeyImage[];
  onRemoveKeyImage: (id: string) => void;
  patientReports: SavedReport[];
  priorStudies: StudyRow[];
  onOpenSaved: (id: number) => void;
  onOpenPrior: (s: StudyRow) => void;
  onRefreshReports: () => void;
  /** Açık sekme değişince üst bileşene bildirilir (bağlamsal yardım seçimi). */
  onTabChange?: (tab: "ai" | "rapor" | "olcum" | "dicom" | "gecmis") => void;
  onOpenReportModal: () => void;
  currentReportStatus: "taslak" | "onaylandi";
  onStartAll?: () => void;
  loadedCount?: number;
  /** MSK ölçüm yardımcısı (a-msk). */
  mskProtocolId: string | null;
  onMskSelect: (id: string | null) => void;
  mskPointCount: number;
  mskDisabledReason?: string | null;
  mskResults?: { name: string; value: number; unit: string; assessment: "normal" | "sınırda" | "anormal" | "yetersiz"; note: string }[] | null;
  onMskAddToFindings?: () => void;
  mskAppendNote?: string | null;
}


const PROTO_LABEL = {
  "ct-head": "BT Beyin · kanama adayı (kural tabanlı)",
  "ct-chest": "BT Toraks · nodül adayı (kural tabanlı)",
  "image-review": "Her karede gerçek piksel ölçümü · tanı / triyaj yok",
  none: "Otomatik inceleme kapalı (seçiminiz)",
} as const;

export default function RightPanel(p: Props) {
  const { series, status, scan, analysis, revealedIds, feed } = p;
  const [tab, setTab] = useState<PanelTab>("ai");
  const [mammoPairKey, setMammoPairKey] = useState<string | null>(null);
  // c-measure-history: ekran ölçümlerini sunucu geçmişine yazma / geçmişi görme
  const [measureHistoryOpen, setMeasureHistoryOpen] = useState(false);
  const [measureWriterOpen, setMeasureWriterOpen] = useState(false);
  const [measureHistoryKey, setMeasureHistoryKey] = useState(0);
  const [measureMsg, setMeasureMsg] = useState("");
  const [cardOpen, setCardOpen] = useState(false);
  const feedRef = useRef<HTMLDivElement>(null);
  useEffect(() => { feedRef.current?.scrollTo({ top: feedRef.current.scrollHeight }); }, [feed]);
  useEffect(() => {
    if (tab === "gecmis") p.onRefreshReports();
    // p kimliği her render'da değiştiği için bilinçli olarak yalnızca sekme izlenir.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab]);

  const revealed = analysis?.findings.filter((f) => revealedIds.has(f.id)) ?? [];
  const busy = status === "infer" || status === "scanning";
  const unit = series?.unit ?? "SI";
  const measurable = useMemo(() => historyCandidates(p.annotations, p.pxMm).candidates.length, [p.annotations, p.pxMm]);
  const priors = p.patientReports.filter((r) => !series || r.studyUid !== series.studyUid).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const isMammo = Boolean(series && isMammoSeries(series));
  const mammoPairs = useMemo(() => pairMammoSeries(p.allSeries ?? (series ? [series] : [])).pairs, [p.allSeries, series]);
  const pairKeyOf = (pair: MammoPair) => `${pair.view}|${pair.tomosynthesis ? "dbt" : "2d"}|${pair.right.id}|${pair.left.id}`;
  const activeMammoPair = series ? mammoPairs.find((pair) => pair.right.id === series.id || pair.left.id === series.id) ?? null : null;
  const selectedMammoPair = (mammoPairKey ? mammoPairs.find((pair) => pairKeyOf(pair) === mammoPairKey) : null) ?? activeMammoPair ?? mammoPairs[0] ?? null;
  const activeTab: PanelTab = tab === "mammo" && !isMammo ? "ai" : tab;

  return (
    <div className="flex h-full w-full flex-col border-l border-[var(--t25)] bg-[var(--t05)]">
      <div className="flex shrink-0 border-b border-[var(--t25)]">
        {([["ai", "Vision AI"], ["rapor", "Rapor"], ["olcum", `Ölçüm${p.annotations.length ? ` (${p.annotations.length})` : ""}`], ["dicom", "DICOM"], ["gecmis", "Geçmiş"]] as const).map(([id, label]) => (
          <button
            key={id}
            onClick={() => { setTab(id); p.onTabChange?.(id); }}
            data-help-id={`panel-${id}`}
            aria-current={activeTab === id ? "true" : undefined}
            className={`flex-1 cursor-pointer px-1 py-2.5 text-[11px] font-semibold tracking-wide ${activeTab === id ? "border-b-2 border-cyan-400 text-[var(--ac-cyan300)]" : "text-[var(--sl400)] hover:text-[var(--sl200)]"}`}>{label}</button>
        ))}
        {isMammo && (
          <button
            type="button"
            onClick={() => setTab("mammo")}
            aria-current={tab === "mammo" ? "true" : undefined}
            className={`flex-1 cursor-pointer px-1 py-2.5 text-[11px] font-semibold tracking-wide ${tab === "mammo" ? "border-b-2 border-cyan-400 text-[var(--ac-cyan300)]" : "text-[var(--sl400)] hover:text-[var(--sl200)]"}`}>Mamografi</button>
        )}
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto p-3">
        {activeTab === "ai" && (
          <div className="flex flex-col gap-3">
            <div className="grid grid-cols-2 gap-2">
              {MODES.map((m) => (
                <button key={m.id} onClick={() => p.setMode(m.id)} className={`cursor-pointer rounded-lg border p-2.5 text-left ${p.mode === m.id ? "border-cyan-400/60 bg-cyan-400/10" : "border-[var(--t30)] bg-[var(--t10)] hover:border-[var(--t38)]"}`}>
                  <div className="text-base text-[var(--ac-cyan300)]">{m.icon}</div>
                  <div className="mt-1 text-xs font-bold text-[var(--sl100)]">{m.title}</div>
                  <div className="mt-0.5 text-[10px] leading-tight text-[var(--sl500)]">{m.sub}</div>
                </button>
              ))}
            </div>

            <label className="text-[10px] font-bold uppercase tracking-widest text-[var(--sl500)]">
              Analiz protokolü
              <select value={p.protocol} onChange={(e) => p.setProtocol(e.target.value as AiProtocol)} className="mt-1 w-full rounded-lg border border-[var(--t30)] bg-[var(--t10)] px-2 py-1.5 text-xs normal-case tracking-normal text-[var(--sl200)] focus:outline-none">
                <option value="auto">Otomatik (BT adayı / diğerlerinde kesit incelemesi)</option>
                <option value="review">Tüm karelerde görüntü ölçümü (tanısal değil)</option>
                <option value="ct-head">BT Beyin — kanama adayı</option>
                <option value="ct-chest">BT Toraks — nodül adayı</option>
                <option value="none">İncelemeyi kapat</option>
              </select>
              <span className={`mt-1 block text-[10.5px] normal-case tracking-normal ${p.resolved === "none" || p.resolved === "image-review" ? "text-[var(--ac-amber300)]" : "text-[var(--ac-emerald300)]"}`}>→ {PROTO_LABEL[p.resolved]}{p.resolved === "image-review" && " · MR/US/grafi için hastalık modeli değil"}</span>
            </label>
            {p.mode === "triyaj" && p.resolved === "image-review" && (
              <p className="rounded-lg border border-amber-400/40 bg-amber-400/5 p-2 text-[10.5px] leading-relaxed text-[var(--ac-amber200)]">
                US/MR/grafi için acil klinik sınıflandırıcı bağlı değil. Başlatıldığında yalnızca kare bazlı görüntü ölçümleri gösterilir; acil/normal kararı verilmez.
              </p>
            )}

            <textarea aria-label="Klinik bilgi / hekim notu" value={p.clinicalNote} onChange={(e) => p.setClinicalNote(e.target.value)} placeholder="Klinik bilgi / hekim notu…" rows={2} className="w-full resize-none rounded-lg border border-[var(--t30)] bg-[var(--t10)] p-2.5 text-xs text-[var(--sl200)] placeholder:text-[var(--sl600)] focus:border-cyan-400/50 focus:outline-none" />

            <button onClick={p.onStart} disabled={!series || busy || !!(series.specialType && series.specialType !== "image")} data-help-id="ai-analiz-baslat" className="cursor-pointer rounded-lg bg-gradient-to-r from-cyan-500 to-emerald-500 px-4 py-2.5 text-sm font-bold text-[#06131a] shadow-lg disabled:opacity-40">
              {busy ? "Kareler tek tek işleniyor…" : p.resolved === "image-review" ? `▶ ${status === "done" ? "Yeniden incele" : "Görüntü incelemesini başlat"} (${series?.slices.length ?? 0} kare)` : status === "done" ? "⟳ Yeniden analiz et" : `▶ Analizi başlat (${series?.slices.length ?? 0} kesit)`}
            </button>
            {p.onStartAll && (p.loadedCount ?? 0) > 1 && (
              <button onClick={p.onStartAll} disabled={busy} className="cursor-pointer rounded-lg border border-violet-400/50 bg-violet-500/10 px-4 py-2 text-xs font-bold text-[var(--ac-violet200)] hover:bg-violet-500/20 disabled:opacity-40">
                ✨ Tüm yüklenen serileri birlikte AI ile analiz et ({p.loadedCount} seri)
              </button>
            )}

            {busy && scan && (
              <div className="rounded-lg border border-emerald-400/30 bg-emerald-400/5 p-3">
                <div className="flex items-center justify-between text-[11px] font-semibold text-[var(--ac-emerald300)]">
                  <span>{scan.phaseLabel}</span>
                  <span className="rounded border border-emerald-500/40 bg-emerald-950 px-2 py-0.5 font-mono text-xs font-bold">Kesit {Math.min(scan.scannedSlices + 1, scan.totalSlices)} / {scan.totalSlices}</span>
                </div>
                <div className="mt-2 h-2 overflow-hidden rounded-full bg-[var(--t50)]"><div className="h-full rounded-full bg-gradient-to-r from-cyan-400 to-emerald-400" style={{ width: `${((scan.scannedSlices + scan.sliceProgress) / Math.max(1, scan.totalSlices)) * 100}%` }} /></div>
                <div className="mt-1.5 font-mono text-[10px] text-[var(--sl500)]">{p.resolved === "image-review" ? "Her karede gerçek pikseller: parlaklık · kontrast · varsa kırmızı/mavi renk oranı" : "BT pikselleri: doku maskesi → aday odak incelemesi"}</div>
              </div>
            )}

            {feed.length > 0 && (
              <div className="rounded-lg border border-[var(--t30)] bg-[var(--t45)]">
                <div className="border-b border-[var(--t30)] px-3 py-1.5 text-[10px] font-bold uppercase tracking-widest text-[var(--sl400)]">Analiz günlüğü</div>
                <div ref={feedRef} className="max-h-40 overflow-y-auto p-2 font-mono text-[10.5px] leading-relaxed">
                  {feed.map((it, i) => (
                    <div key={i} className="flex gap-2"><span className="shrink-0 text-[var(--sl600)]">{it.t}</span><span className={it.kind === "finding" ? "font-semibold text-[var(--ac-amber300)]" : it.kind === "done" ? "font-bold text-[var(--ac-emerald300)]" : it.kind === "warn" ? "font-bold text-[var(--ac-rose300)]" : "text-[var(--sl400)]"}>{it.text}</span></div>
                  ))}
                </div>
              </div>
            )}

            {status === "done" && analysis && (
              <>
                <div className={`rounded-lg border p-2.5 text-[11px] leading-snug ${analysis.engine === "cv-heuristic" || analysis.engine === "cxr-model" || analysis.engine === "image-review" ? "border-cyan-400/40 bg-cyan-400/10 text-[var(--ac-cyan100)]" : analysis.engine === "no-model" ? "border-[var(--sl500)]/40 bg-[var(--sl500)]/10 text-[var(--sl300)]" : "border-amber-400/40 bg-amber-400/10 text-[var(--ac-amber200)]"}`}>
                  <div className="font-bold">{analysis.engine === "cxr-model" ? "🧠 Yerel derin CXR sınıflandırması tamamlandı (14 bulgu)" : analysis.engine === "image-review" ? `📊 ${analysis.review?.frameCount ?? 0} karede gerçek piksel incelemesi tamamlandı` : analysis.engine === "cv-heuristic" ? "ℹ Kural tabanlı BT aday odakları (derin öğrenme değil)" : analysis.engine === "no-model" ? "ℹ Otomatik inceleme kapalı" : "⚠ DEMO — önceden tanımlı örnek bulgular"}</div>
                  <p className="mt-0.5">
                    {analysis.engine === "cxr-model" ? "Grafik yerel ONNX modeline gönderildi; 14 torasik bulgu için olasılıklar ve isı haritası üretildi. Skorlar kalibre değildir; lokalizasyon kutusu YOKTUR ve klinik doğrulama yapılmamıştır."
                      : analysis.engine === "image-review" ? "Her karenin parlaklık/kontrast ve varsa renkli piksel dağılımı ölçüldü. Bu tanısal AI, hastalık saptaması veya acil klinik triyaj değildir; görüntüleri hekim değerlendirmelidir."
                      : analysis.engine === "cv-heuristic" ? "BT piksellerinden aday odaklar hesaplandı (HU, boyut, hacim). Klinik doğrulama yok; yanlış pozitif/negatif olabilir."
                        : analysis.engine === "no-model" ? "İnceleme bu seri için kapalı. Boş sonuç 'normal' demek değildir." : "Bulgular örnek vakaya önceden tanımlanmıştır; gerçek model çıktısı değildir."}
                  </p>
                  <button onClick={() => setCardOpen((v) => !v)} className="mt-1 cursor-pointer text-[10.5px] font-bold underline">{analysis.engine === "image-review" ? (cardOpen ? "Ölçüm yöntemini gizle" : "Ölçüm yöntemini göster") : analysis.engine === "cxr-model" ? (cardOpen ? "CXR model kartını gizle" : "CXR model kartını göster") : (cardOpen ? "Model kartını gizle" : "Model kartını göster")}</button>
                  {cardOpen && (
                    <div className="mt-1.5 space-y-1 rounded bg-black/30 p-2 text-[10.5px] text-[var(--sl200)]">
                      <div><b>{analysis.modelCard.name}</b> v{analysis.modelCard.version}</div>
                      <div><b>Amaç:</b> {analysis.modelCard.intendedUse}</div>
                      <div><b>Yöntem:</b> {analysis.modelCard.method}</div>
                      <div><b>Sınırlılıklar:</b><ul className="list-disc pl-4">{analysis.modelCard.limitations.map((l) => <li key={l}>{l}</li>)}</ul></div>
                      <div><b>Doğrulama:</b> {analysis.modelCard.validation}</div>
                    </div>
                  )}
                </div>
                {p.engineNotes.map((n) => <div key={n} className="rounded border border-amber-400/30 bg-amber-400/5 p-2 text-[10.5px] text-[var(--ac-amber200)]">⚠ {n}</div>)}
                {analysis.engine === "image-review" && (
                  <div role="note" className="rounded-lg border border-amber-400/35 bg-amber-400/5 p-2.5 text-[10.5px] leading-relaxed text-[var(--ac-amber100)]">
                    {p.mode === "triyaj" ? "⚠ Bu modalitede tanısal acil triyaj modeli bağlı değil. Ölçümler görüntüyü incelemek içindir; acil/normal kararı vermez." : "Klinik triyaj yapılmadı. Tanı ve acil değerlendirme radyoloğa aittir."}
                  </div>
                )}
                {analysis.review && <ReviewMetrics review={analysis.review} currentSlice={p.currentSlice} unit={unit} onGotoSlice={p.onGotoSlice} />}
                {(analysis.engine === "cv-heuristic" || analysis.engine === "cxr-model" || analysis.engine === "simulated-sample") && (
                  <div className="rounded-lg border p-3" style={{ borderColor: analysis.triage.score > 0.8 ? "#ff3b5c66" : analysis.triage.score > 0.6 ? "#ff9f1c55" : "#2ee6a844", background: analysis.triage.score > 0.8 ? "rgba(255,59,92,0.08)" : "rgba(46,230,168,0.05)" }}>
                    <div className="flex items-center justify-between"><span className="text-xs font-black tracking-wide text-[var(--sl100)]">TRİYAJ: {analysis.triage.level}</span><span className="font-mono text-[10px] text-[var(--sl400)]">öncelik {analysis.triage.score.toFixed(2)}</span></div>
                    <p className="mt-1 text-[11px] leading-snug text-[var(--sl300)]">{analysis.triage.note}</p>
                  </div>
                )}
                {p.cxr && (
                  <div className="rounded-lg border border-rose-400/25 bg-rose-400/5 p-2.5">
                    <div className="mb-1.5 flex items-center justify-between">
                      <span className="text-[10px] font-bold uppercase tracking-widest text-[var(--ac-rose200)]">CXR model olasılıkları (tüm sınıflar)</span>
                      <span className="font-mono text-[9.5px] text-[var(--sl500)]">{p.cxr.elapsedMs} ms · {p.cxr.model}</span>
                    </div>
                    <div className="grid grid-cols-2 gap-x-3 gap-y-1">
                      {[...p.cxr.scores].sort((a, b) => b.prob - a.prob).map((c) => (
                        <div key={c.index} className="flex items-center gap-1.5 text-[10px]" title={`eşik %${Math.round(c.threshold * 100)}`}>
                          <span className={`w-11 shrink-0 truncate font-mono ${c.positive ? "font-bold text-[var(--ac-rose200)]" : "text-[var(--sl500)]"}`}>{c.labelTr}</span>
                          <div className="h-1.5 flex-1 overflow-hidden rounded bg-black/40">
                            <div className={`h-full ${c.positive ? "bg-rose-400" : "bg-[var(--sl600)]"}`} style={{ width: `${Math.min(100, c.prob * 100)}%` }} />
                          </div>
                          <span className={`w-8 shrink-0 text-right font-mono ${c.positive ? "text-[var(--ac-rose200)]" : "text-[var(--sl500)]"}`}>%{Math.round(c.prob * 100)}</span>
                          <span className="w-14 shrink-0 rounded border px-1 py-px text-center font-mono text-[8.5px] font-bold" style={{ color: "var(--t60)", background: "var(--t59)", borderColor: "#6b3fa055" }} title={uncertaintyNote(uncertaintyBand(c.prob, c.threshold), c.prob, c.threshold)}>{BAND_LABEL[uncertaintyBand(c.prob, c.threshold)]}</span>
                        </div>
                      ))}
                    </div>
                    <p className="mt-1.5 text-[9.5px] leading-relaxed text-[var(--sl500)]">Kalibre olasılık değildir; sınıf eşikleri kaynak doğrulama split&apos;inden alınmadır. Model lokalizasyon kutusu üretmez.</p>
                  </div>
                )}
                {p.hasMasks && (
                  <label className="flex items-center gap-2 text-[11px] text-[var(--sl300)]">AI maske örtüsü
                    <input type="range" min={0} max={0.8} step={0.05} value={p.overlayOpacity} onChange={(e) => p.setOverlayOpacity(Number(e.target.value))} className="flex-1" />
                    <span className="w-8 font-mono text-[var(--ac-cyan300)]">{Math.round(p.overlayOpacity * 100)}%</span>
                  </label>
                )}
                {p.shadowMode && (
                  <div role="note" className="rounded-lg border border-violet-400/35 bg-violet-400/5 p-2.5 text-[10.5px] leading-relaxed text-[var(--violet-hi)]">
                    <b>Gölge mod aktif:</b> bu oturumda {p.shadowCount ?? 0} yapay zeka adayı rapora girilmedi; yalnızca değerlendirme için kaydedildi.
                    Model henüz klinik doğrulamasını tamamlamadığı için ekran ve rapor AI bulgusu göstermez.
                  </div>
                )}
                {p.hasHeats && (
                  <label className="flex items-center gap-2 text-[11px] text-[var(--sl300)]">CXR ısı haritası
                    <input type="range" min={0} max={0.9} step={0.05} value={p.heatOpacity ?? 0} onChange={(e) => p.setHeatOpacity?.(Number(e.target.value))} className="flex-1" />
                    <span className="w-8 font-mono text-[var(--ac-rose300)]">{Math.round((p.heatOpacity ?? 0) * 100)}%</span>
                  </label>
                )}
              </>
            )}

            {revealed.length > 0 && (
              <div className="flex flex-col gap-2">
                <div className="text-[10px] font-bold uppercase tracking-widest text-[var(--sl400)]">{analysis?.engine === "image-review" ? "Temsilî kareler / inceleme noktaları" : "Bulgular"} ({revealed.length})</div>
                {revealed.map((f) => {
                  const sv = SEV[f.severity];
                  const here = p.currentSlice >= f.sliceStart && p.currentSlice <= f.sliceEnd;
                  const peak = p.currentSlice === f.sliceIndex;
                  const delta = priorDelta(f, priors);
                  return (
                    <div key={f.id} className={`rounded-xl border p-3 ${peak ? "bg-[var(--t52)] ring-2 ring-cyan-400" : here ? "bg-[var(--t53)] ring-1 ring-cyan-500/60" : "bg-[var(--t06)]"}`} style={{ borderColor: peak ? "#22d3ee" : `${sv.color}55` }}>
                      <div className="flex items-center justify-between gap-2 border-b border-[var(--t31)] pb-2">
                        <div className="flex items-center gap-1.5">
                          <span className="rounded border border-cyan-500/50 bg-cyan-950 px-2 py-0.5 font-mono text-xs font-black text-[var(--ac-cyan300)]">KESİT {f.keySliceNumber}</span>
                          <span className="font-mono text-[10px] text-[var(--sl400)]">({f.sliceRangeStr})</span>
                        </div>
                        <span className="rounded px-2 py-0.5 font-mono text-[9px] font-black" style={{ color: sv.color, background: sv.bg, border: `1px solid ${sv.color}66` }}>{f.category === "Sistem" ? "BİLGİ" : sv.label}</span>
                      </div>
                      <div className="mt-2 text-xs font-bold text-[var(--sl100)]">{f.label}</div>
                      {f.category !== "Sistem" && <div className="mt-0.5 text-[10px] font-medium text-[var(--ac-cyan300)]/90">📍 {f.anatomicalLocation}</div>}
                      <p className="mt-1.5 rounded border border-[var(--t27)] bg-[var(--t45)]/80 p-2 text-[11px] leading-relaxed text-[var(--sl300)]">{f.detail}</p>
                      {f.category !== "Sistem" && (
                        <div className="mt-2 grid grid-cols-2 gap-1 border-t border-[var(--t27)] pt-1.5 font-mono text-[9.5px] text-[var(--sl400)]">
                          <div><span className="text-[var(--sl500)]">Dansite/sinyal: </span><span className="font-semibold text-[var(--sl200)]">{f.densityOrSignal}</span></div>
                          <div><span className="text-[var(--sl500)]">Boyut: </span><span className="font-semibold text-[var(--sl200)]">{f.sizeMmStr}</span></div>
                          {f.metrics?.volumeMl !== undefined && <div><span className="text-[var(--sl500)]">Hacim: </span><span className="font-semibold text-[var(--sl200)]">{f.metrics.volumeMl} mL</span></div>}
                          {fmtConf(f) && <div className="col-span-2"><span className="text-[var(--sl500)]">Güven: </span><span className="font-semibold text-[var(--sl200)]">{fmtConf(f)}</span></div>}
                          {f.source === "ai-model" && f.threshold !== undefined && Number.isFinite(f.threshold) && (
                            <div className="col-span-2 rounded border border-violet-400/25 bg-violet-400/5 p-1 text-[9.5px] leading-snug text-[var(--ac-violet200)]" title="Skor−eşik mesafesine göre belirsizlik bandı; kalibrasyon değildir.">{uncertaintyNote(uncertaintyBand(f.confidence, f.threshold), f.confidence, f.threshold)}</div>
                          )}
                        </div>
                      )}
                      {delta && <div className="mt-1.5 rounded border border-violet-400/30 bg-violet-400/5 p-1.5 text-[10px] text-[var(--ac-violet200)]">↺ {delta}</div>}
                      {f.category !== "Sistem" && (
                        <div className="mt-2.5 flex items-center justify-between">
                          {peak ? <span className="flex items-center gap-1 rounded border border-cyan-500/40 bg-cyan-950/60 px-2 py-0.5 text-[10px] font-bold text-[var(--ac-cyan300)]"><span className="h-1.5 w-1.5 animate-pulse rounded-full bg-cyan-400" />Şu anki kesitte</span> : <span className="text-[9.5px] text-[var(--sl500)]">z {f.zLocationMm !== undefined ? `${f.zLocationMm > 0 ? "+" : ""}${f.zLocationMm} mm` : "—"}</span>}
                          <button onClick={() => p.onGotoFinding(f)} className="cursor-pointer rounded bg-cyan-500 px-3 py-1 text-[11px] font-bold text-[var(--sl950)] hover:bg-cyan-400">Kesit {f.keySliceNumber}&apos;e git ⤴</button>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}

            {status === "done" && analysis && (
              <button onClick={p.onOpenReportModal} className="cursor-pointer rounded-lg border border-cyan-400/40 bg-gradient-to-r from-cyan-500/20 to-emerald-500/20 p-2.5 text-xs font-bold text-[var(--ac-cyan200)] hover:border-cyan-400">📄 Raporu aç (doğrula / onayla / yazdır)</button>
            )}
            {status === "done" && analysis && p.mode === "ayirici" && (
              <div className="rounded-lg border border-[var(--t30)] bg-[var(--t10)] p-3">
                <div className="mb-2 text-[10px] font-bold uppercase tracking-widest text-[var(--sl400)]">Ayırıcı tanı (bilgi amaçlı)</div>
                {analysis.differentials.length === 0 && <p className="text-[11px] text-[var(--sl400)]">Bu seri için üretilemedi.</p>}
                {analysis.differentials.map((d) => (
                  <div key={d.dx} className="mb-2">
                    <div className="flex items-center justify-between text-[11px]"><span className="font-semibold text-[var(--sl200)]">{d.dx}</span><span className="font-mono text-[var(--ac-cyan300)]">~%{Math.round(d.probability * 100)}</span></div>
                    <div className="mt-0.5 h-1 overflow-hidden rounded bg-[var(--t50)]"><div className="h-full bg-cyan-400/70" style={{ width: `${d.probability * 100}%` }} /></div>
                    <p className="mt-0.5 text-[10px] text-[var(--sl400)]">{d.rationale}</p>
                  </div>
                ))}
                <p className="text-[10px] text-[var(--sl500)]">Olasılıklar bilgi amaçlı kabaca değerlerdir; kalibre edilmiş model çıktısı değildir.</p>
              </div>
            )}
            {status === "done" && analysis && p.mode === "hasta" && (
              <div className="rounded-lg border border-emerald-400/25 bg-emerald-400/5 p-3"><div className="mb-1 text-[10px] font-bold uppercase tracking-widest text-[var(--ac-emerald300)]">Hasta dostu özet</div><p className="text-[11.5px] leading-relaxed text-[var(--sl200)]">{analysis.patientSummary}</p></div>
            )}
            {!series && <p className="mt-4 text-center text-xs text-[var(--sl500)]">Önce bir seri açın.</p>}
          </div>
        )}

        {activeTab === "rapor" && (
          <div className="flex flex-col gap-2.5">
            <div className={`flex items-center justify-between rounded-lg border p-2.5 ${p.currentReportStatus === "onaylandi" ? "border-emerald-500/40 bg-emerald-500/10 text-[var(--ac-emerald300)]" : "border-rose-500/40 bg-rose-500/10 text-[var(--ac-rose300)]"}`}>
              <div className="text-xs font-bold">{p.currentReportStatus === "onaylandi" ? "✓ ONAYLI · KİLİTLİ" : "⚠ ONAYLANMAMIŞ TASLAK"}</div>
              <button onClick={p.onOpenReportModal} className="cursor-pointer rounded bg-cyan-500 px-2.5 py-1 text-[11px] font-bold text-[var(--sl950)] hover:bg-cyan-400">{p.currentReportStatus === "onaylandi" ? "İncele / addendum" : "Aç / onayla"}</button>
            </div>
            {analysis ? (
              <pre className="whitespace-pre-wrap rounded-lg border border-[var(--t30)] bg-[var(--t45)] p-3 font-mono text-[10.5px] leading-relaxed text-[var(--sl200)]">{`TEKNİK\n${analysis.technique}\n\nBULGULAR\n${analysis.findingsText}\n\nSONUÇ/İZLENİM\n${analysis.impression}\n\nÖNERİ\n${analysis.recommendation}`}</pre>
            ) : <p className="mt-4 text-center text-xs text-[var(--sl500)]">Rapor için önce analiz çalıştırın veya raporu boş şablonla açın.</p>}
            {!analysis && <button onClick={p.onOpenReportModal} className="cursor-pointer rounded border border-cyan-400/40 px-3 py-2 text-xs font-bold text-[var(--ac-cyan300)]">📄 Raporu aç</button>}
          </div>
        )}

        {activeTab === "olcum" && (
          <div className="flex flex-col gap-3">
            {/* MSK ölçüm yardımcısı: adlandırılmış anatomik noktalar + aralık yorumu. Tanısal model değildir. */}
            <div className="rounded-lg border border-violet-400/30 bg-violet-400/5 p-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[10px] font-bold uppercase tracking-widest text-[var(--ac-violet200)]">MSK ölçüm protokolü</span>
                {p.mskProtocolId && (
                  <button onClick={() => p.onMskSelect(null)} className="cursor-pointer text-[10px] text-[var(--sl400)] hover:text-[var(--ac-rose300)]">bırak</button>
                )}
              </div>
              {!p.mskProtocolId ? (
                <>
                  {p.mskDisabledReason && <p className="mt-1 text-[10.5px] text-[var(--ac-amber300)]">{p.mskDisabledReason}</p>}
                  <div className="mt-1.5 grid gap-1">
                    {MSK_PROTOCOLS.map((m) => (
                      <button key={m.id} onClick={() => p.onMskSelect(m.id)} className="cursor-pointer rounded border border-[var(--t33)] bg-[var(--t56)] px-2 py-1.5 text-left text-[10.5px] text-[var(--violet-hi)] hover:border-violet-400/60 hover:bg-[var(--t57)]">
                        <div className="font-bold">{m.title}</div>
                        <div className="text-[9.5px] text-[var(--sl500)]">{m.points.length} adlandırılmış nokta · {m.modality}</div>
                      </button>
                    ))}
                  </div>
                </>
              ) : (
                <>
                  <p className="mt-1 text-[10.5px] font-bold text-[var(--violet-hi)]">{findMskProtocol(p.mskProtocolId)?.title}</p>
                  <ol className="mt-1 space-y-1">
                    {(findMskProtocol(p.mskProtocolId)?.points ?? []).map((pt, i) => (
                      <li key={pt.id} className="rounded px-1.5 py-1 text-[10px] text-[var(--sl300)]">
                        {i + 1}. {pt.label} <span className="opacity-60">· {pt.hint}</span>
                      </li>
                    ))}
                  </ol>
                  {p.mskResults && p.mskResults.length > 0 && (
                    <div className="mt-2 space-y-1 border-t border-violet-400/20 pt-2">
                      {p.mskResults.map((r) => (
                        <div key={r.name} className="text-[10.5px]">
                          <div className="flex items-baseline justify-between gap-2">
                            <span className="font-semibold text-[var(--sl200)]">{r.name}</span>
                            <span className="font-mono font-bold text-[var(--ac-violet200)]">{r.value.toFixed(1)} {r.unit}</span>
                          </div>
                          <div className="text-[9.5px] text-[var(--sl500)]">{ASSESSMENT_LABEL[r.assessment]} · {r.note}</div>
                        </div>
                      ))}
                      <p className="text-[9.5px] italic text-[var(--sl500)]">Ölçüm yardımcısıdır; tanı ve klinik karar hekime aittir.</p>
                      {p.onMskAddToFindings && <button onClick={p.onMskAddToFindings} className="mt-1 w-full cursor-pointer rounded bg-violet-500/20 px-2 py-1 text-[10px] font-bold text-[var(--violet-hi)] hover:bg-violet-500/30">Özetle ve kopyala</button>}
                    </div>
                  )}
                  {!p.mskResults && <p className="mt-1 text-[10px] text-[var(--sl500)]">Noktaları görüntüye tıklayarak işaretleyin; belirgin kenarlara otomatik yapışır.</p>}
                </>
              )}
            </div>

            <div className="rounded-lg border border-cyan-400/30 bg-cyan-400/5 p-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[10px] font-bold uppercase tracking-widest text-[var(--ac-cyan200)]">Sunucu ölçüm geçmişi</span>
                <span className="text-[10px] text-[var(--sl500)]">{measurable} yazılabilir</span>
              </div>
              <p className="mt-1 text-[10.5px] leading-relaxed text-[var(--sl400)]">
                Uzunluk, elipsoid ve dikdörtgen ölçümlerini hasta geçmişine yazın; trend paneli aynı etiketleri eşler.
              </p>
              <div className="mt-1.5 flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => { setMeasureMsg(""); setMeasureWriterOpen(true); }}
                  disabled={!series || measurable === 0}
                  title={measurable === 0 ? "Yazılabilir ölçüm yok (uzunluk/elipsoid/dikdörtgen çizin)" : "Ölçümleri etiketleriyle sunucuya yaz"}
                  className="cursor-pointer rounded border border-cyan-400/50 px-2 py-1 text-[10.5px] font-bold text-[var(--ac-cyan200)] hover:bg-cyan-400/10 disabled:cursor-not-allowed disabled:opacity-40"
                >☁ Ölçümleri geçmişe yaz</button>
                <button
                  type="button"
                  data-help-id="olcum-gecmisi"
                  onClick={() => { setMeasureHistoryKey((k) => k + 1); setMeasureHistoryOpen(true); }}
                  disabled={!series}
                  className="cursor-pointer rounded border border-[var(--t39)] px-2 py-1 text-[10.5px] text-[var(--sl300)] hover:bg-[var(--t26)] disabled:cursor-not-allowed disabled:opacity-40"
                >☁ Sunucu geçmişi</button>
              </div>
              {measureMsg && <p className="mt-1 text-[10.5px] text-[var(--ac-emerald300)]" role="status">✓ {measureMsg}</p>}
            </div>

            <div className="flex items-center justify-between"><span className="text-[10px] font-bold uppercase tracking-widest text-[var(--sl400)]">Ölçümler ({p.annotations.length})</span>{p.annotations.length > 0 && <button onClick={p.onClearAnnotations} className="cursor-pointer text-[10px] text-[var(--ac-rose400)] hover:underline">Tümünü sil</button>}</div>
            {p.annotations.length === 0 && <p className="text-[11px] text-[var(--sl500)]">Araç çubuğundan uzunluk, açı, ROI, ok vb. seçip görüntü üzerinde çizin. Ölçümler çalışmayla birlikte sunucuya kaydedilir ve rapora eklenir.</p>}
            {[...p.annotations].sort((a, b) => a.slice - b.slice).map((a) => (
              <div key={a.id} className="flex items-start gap-2 rounded-lg border border-[var(--t30)] bg-[var(--t10)] p-2 text-[11px]">
                <button onClick={() => p.onGotoSlice(a.slice)} className="cursor-pointer rounded border border-cyan-500/40 bg-cyan-950 px-1.5 py-0.5 font-mono text-[10px] font-bold text-[var(--ac-cyan300)]">K{a.slice + 1}</button>
                <div className="min-w-0 flex-1"><div className="font-semibold text-[var(--sl200)]">{KIND_LABEL[a.kind]}</div><div className="font-mono text-[10.5px] text-[var(--sl400)]">{annotationSummary(a, p.pxMm, unit, series?.suv?.factor, suvVariantFactorsOf(series?.suv))}</div></div>
                {p.onCopyAnnotationToSlices && <button onClick={() => p.onCopyAnnotationToSlices?.(a)} className="cursor-pointer text-[var(--sl500)] hover:text-[var(--ac-cyan300)]" title="Tüm kesitlere kopyala">⧉</button>}
                <button onClick={() => p.onDeleteAnnotation(a.id)} className="cursor-pointer text-[var(--sl500)] hover:text-[var(--ac-rose400)]" title="Sil">✕</button>
              </div>
            ))}
            <div className="text-[10px] font-bold uppercase tracking-widest text-[var(--sl400)]">Anahtar kesitler ({p.keyImages.length})</div>
            {p.keyImages.length === 0 && <p className="text-[11px] text-[var(--sl500)]">Araç çubuğundaki ★ ile geçerli kesiti anahtar kesit olarak ekleyin (rapora en fazla 4 tanesi girer).</p>}
            <div className="grid grid-cols-2 gap-2">
              {p.keyImages.map((k) => (
                <div key={k.id} className="relative overflow-hidden rounded-lg border border-[var(--t30)] bg-black">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={k.dataUrl} alt={`Kesit ${k.slice + 1}`} className="aspect-square w-full cursor-pointer object-contain" onClick={() => p.onGotoSlice(k.slice)} />
                  <div className="flex items-center justify-between bg-[var(--t05)] px-1.5 py-1 text-[10px] text-[var(--sl300)]"><span>Kesit {k.slice + 1}{k.note ? ` · ${k.note}` : ""}</span><button type="button" onClick={() => p.onRemoveKeyImage(k.id)} aria-label={`Anahtar görüntüyü kaldır (kesit ${k.slice + 1})`} className="cursor-pointer text-[var(--sl500)] hover:text-[var(--ac-rose400)]">✕</button></div>
                </div>
              ))}
            </div>
            {measureHistoryOpen && series && (
              <MeasureHistoryPanel
                patientId={series.patientId}
                refreshKey={measureHistoryKey}
                onClose={() => setMeasureHistoryOpen(false)}
              />
            )}
            {measureWriterOpen && series && (
              <MeasurementHistoryWriter
                patientId={series.patientId}
                patientName={series.patientName}
                studyDate={series.studyDate}
                anatomy={series.bodyPart}
                annotations={p.annotations}
                pxMm={p.pxMm}
                onClose={() => setMeasureWriterOpen(false)}
                onSaved={(n) => { setMeasureHistoryKey((k) => k + 1); setMeasureMsg(`${n} ölçüm sunucuya yazıldı.`); }}
              />
            )}
          </div>
        )}

        {activeTab === "mammo" && series && (
          <div className="flex flex-col gap-3">
            {mammoPairs.length > 0 && selectedMammoPair ? (
              <>
                {mammoPairs.length > 1 && (
                  <div className="flex flex-wrap gap-1.5">
                    {mammoPairs.map((pair) => {
                      const key = pairKeyOf(pair);
                      const active = key === pairKeyOf(selectedMammoPair);
                      return (
                        <button
                          key={key}
                          type="button"
                          onClick={() => setMammoPairKey(key)}
                          className={`cursor-pointer rounded border px-2 py-1 text-[10.5px] font-bold ${active ? "border-cyan-400/60 bg-cyan-400/10 text-[var(--ac-cyan300)]" : "border-[var(--t30)] bg-[var(--t10)] text-[var(--sl300)] hover:border-[var(--t38)]"}`}
                        >{pairLabel(pair)}</button>
                      );
                    })}
                  </div>
                )}
                <MammoComparePanel
                  pair={selectedMammoPair}
                  slice={series.id === selectedMammoPair.right.id ? frameIndexFor(selectedMammoPair.right.slices.length, selectedMammoPair.left.slices.length, p.currentSlice) : p.currentSlice}
                  wl={series.defaultWL}
                  ww={series.defaultWW}
                />
              </>
            ) : (
              <div className="rounded-lg border border-amber-400/40 bg-amber-400/10 px-3 py-2 text-[11.5px] leading-relaxed text-[var(--ac-amber200)]">
                Bu mamografi serisi için aynı pozdaki karşı taraf (R/L) bulunamadı. Ayna, Blink ve Fark karşılaştırması için sağ ve sol meme serilerini birlikte yükleyin.
              </div>
            )}
          </div>
        )}

        {activeTab === "dicom" && (
          !series ? <p className="mt-6 text-center text-xs text-[var(--sl500)]">Önce bir görüntü açın.</p> : (
            <>
              <ColorMapPanel series={series} />
              <div className="px-1 pb-2 font-mono text-[10.5px] text-[var(--sl400)]" title="Kesit dizilerinin toplam bellek karşılığı (yalnız tipik dizi baytları; tarayıcı üst yükü hariç)">Kesit belleği: ~{formatMemoryBytes(seriesSliceBytes(series.slices, series.rgbaSlices))} · {series.slices.length} kesit</div>
              <table className="w-full border-collapse font-mono text-[10.5px]">
              <thead><tr className="text-left text-[var(--sl400)]"><th className="border-b border-[var(--t30)] py-1.5 pr-2">Tag</th><th className="border-b border-[var(--t30)] py-1.5 pr-2">Ad</th><th className="border-b border-[var(--t30)] py-1.5">Değer</th></tr></thead>
              <tbody>
                {series.tags.map((t, i) => (
                  <tr key={i} className="hover:bg-[var(--t14)]"><td className="border-b border-[var(--t18)] py-1 pr-2 text-[var(--ac-cyan400)]/80">{t.tag}</td><td className="border-b border-[var(--t18)] py-1 pr-2 text-[var(--sl400)]">{t.name}</td><td className="max-w-[140px] truncate border-b border-[var(--t18)] py-1 text-[var(--sl200)]" title={t.value}>{t.value}</td></tr>
                ))}
              </tbody>
              </table>
            </>
          )
        )}

        {activeTab === "gecmis" && (
          <div className="flex flex-col gap-2">
            <div className="flex items-center justify-between"><span className="text-[10px] font-bold uppercase tracking-widest text-[var(--sl400)]">Bu hastanın çalışmaları ({p.priorStudies.length})</span><button onClick={p.onRefreshReports} className="cursor-pointer text-[10px] text-[var(--ac-cyan400)]">⟳ yenile</button></div>
            {p.priorStudies.length === 0 && <p className="text-[11px] text-[var(--sl500)]">Sunucuya kayıtlı başka çalışma yok. (Çalışma Listesi → ☁ Sunucuya kaydet ile geçmiş oluşur.)</p>}
            {p.priorStudies.map((s) => (
              <div key={s.id} className="rounded-lg border border-[var(--t30)] bg-[var(--t10)] p-2 text-[11px]">
                <div className="font-bold text-[var(--sl100)]">{s.modality} · {s.seriesDescription}</div>
                <div className="text-[var(--sl400)]">{s.studyDate} · {s.sliceCount} kesit · {s.workStatus}</div>
                {s.hasFiles ? <button onClick={() => p.onOpenPrior(s)} className="mt-1.5 cursor-pointer rounded bg-violet-500/20 px-2 py-0.5 text-[10.5px] font-bold text-[var(--ac-violet200)] hover:bg-violet-500/30">Karşılaştırma panelinde aç</button> : <span className="mt-1 block text-[10px] text-[var(--sl500)]">Görüntüler sunucuda yok</span>}
              </div>
            ))}
            <div className="mt-2 text-[10px] font-bold uppercase tracking-widest text-[var(--sl400)]">Raporlar ({p.patientReports.length})</div>
            {p.patientReports.map((r) => (
              <div key={r.id} className="rounded-lg border border-[var(--t30)] bg-[var(--t10)] p-2.5">
                <div className="flex items-center justify-between"><span className="text-xs font-bold text-[var(--sl100)]">#{r.id} · {r.modality} — {r.seriesDescription}</span><span className={`rounded px-1.5 py-0.5 text-[9px] font-black ${r.status === "onaylandi" ? "border border-emerald-500/30 bg-emerald-500/20 text-[var(--ac-emerald300)]" : "border border-rose-500/30 bg-rose-500/20 text-[var(--ac-rose300)]"}`}>{r.status === "onaylandi" ? "ONAYLI" : "TASLAK"} v{r.version}</span></div>
                <div className="mt-1 text-[10px] text-[var(--sl400)]">{new Date(r.createdAt).toLocaleString("tr-TR")}{r.approvedBy ? ` · ${r.approvedBy}` : ""}</div>
                <button onClick={() => p.onOpenSaved(r.id)} className="mt-2 cursor-pointer rounded border border-cyan-500/40 bg-cyan-500/20 px-2.5 py-1 text-[10.5px] font-bold text-[var(--ac-cyan300)] hover:bg-cyan-500/30">🖨 Aç / yazdır</button>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
