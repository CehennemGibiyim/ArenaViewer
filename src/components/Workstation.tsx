"use client";

import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { TOOL_HINTS, primarySelection } from "@/lib/helpCenter";
import { logoutWithSso } from "@/lib/logoutClient";
import Viewport, { type HeatData, type OverlayData, type ScanState } from "./Viewport";
import RefPanel from "./RefPanel";
import RightPanel, { type FeedItem } from "./RightPanel";
import ReportPrintModal, { type ReportData, type SaveResult } from "./ReportPrintModal";
import WorklistModal from "./WorklistModal";
import NotificationsBell from "./NotificationsBell";
import VolumeView from "./VolumeView";
import HelpCenter from "./HelpCenter";
import HelpQuerySync from "./HelpQuerySync";
import { frameCountOf, frameDecodePlan, planLazySkeletons, skeletonToSeriesData, type FrameDecodePlan, type LazyPacsInstance } from "@/lib/lazySeries";
import { fillSkeletonFrames, fillSkeletonRgbaSlice, fillSkeletonSlice } from "@/lib/lazyFill";
import { colorFrameToGrayRgba } from "@/lib/photometric";
import { fetchFramesDecoded } from "@/lib/wadoClient";
import type { RawFrame } from "@/lib/codecs";
import ExportMenu from "./ExportMenu";
import NoduleTracker from "./NoduleTracker";
import PriorCompareSummary from "./PriorCompareSummary";
import DosePanel from "./DosePanel";
import FusionControl, { type FusionConfig } from "./FusionControl";
import { setRefLines } from "@/lib/panelRegistry";
import { notifyCriticalFinding } from "@/lib/notify";
import { appendLesionMeasurements, lesionTransferKey } from "@/lib/lesionRegistry";
import { appendCenterlineMeasurements, centerlineMeasurementsBlock, loadCenterlineEntries } from "@/lib/centerlineMeasure";
import SRViewer from "./SRViewer";
import VideoViewer from "./VideoViewer";
import PDFViewer from "./PDFViewer";
import ECGViewer from "./ECGViewer";
import HangingProtocolEditorModal from "./HangingProtocolEditorModal";
import SegEditor from "./SegEditor";
import LungQuantPanel from "./LungQuantPanel";
import CalciumPanel from "./CalciumPanel";
import KneeSegPanel from "./KneeSegPanel";
import NuclearPanel from "./NuclearPanel";
import TicPanel from "./TicPanel";
import { HIGH_CONTRAST_CLASS, HIGH_CONTRAST_STORAGE_KEY, SKIP_LINK_LABEL } from "@/lib/a11y";
import { canMirror, metaOf, MIRROR_CHANNEL, MIRROR_URL, readMirrorMessage, type MirrorMessage, type MirrorState } from "@/lib/mirror";
import ViewerErrorBoundary from "./ViewerErrorBoundary";
import FileSelectControl from "./FileSelectControl";
import { APP_BUILD } from "./ClientRecovery";
import ImportReportDialog, { type ImportReport } from "./ImportReportDialog";
import ExportImageDialog, { type ImageExport } from "./ExportImageDialog";
import { loadWindowPresets, readPreference, writePreference } from "@/lib/browserPreferences";
import { SPATIAL_CALIBRATION_KEY, calibrationKeyFor, calibrationMmPerPx, effectivePxMm, hasCalibration, parseCalibrationStore } from "@/lib/spatialCalibration";
import { SAMPLE_CASE_INFOS, buildSampleCase } from "@/lib/sampleCases";
import { assertNotAborted, withImportTimeout } from "@/lib/importOperation";
import { loadMedicalFiles, type ImportStats } from "@/lib/dicom";
import { loadInWaves } from "@/lib/streamLoad";
import { mergeSeriesData } from "@/lib/dicomIngest";
import { resolveProtocol, runEngine } from "@/lib/ai/engine";
import { runImageReview } from "@/lib/ai/imageReview";
import { modelCardFor, DEEP_MODEL_CARD, DEEP_BRAIN_MODEL_CARD } from "@/lib/modelCards";
import { deepScan, deepScanEligible, mergeDeepFindings, type DeepScanOutput } from "@/lib/deepScan";
import {
  CXR_CLASSES, cxrScan, cxrEligible, cxrResultsToFindings, decodeCxrHeat, type CxrResult,
} from "@/lib/cxrModel";
import { shadowModeEnabled, splitFindings, toShadowRecord } from "@/lib/shadowMode";
import { KIND_LABEL, annotationSummary, copyAnnotationToSlices, statsForAnnotation, suvVariantFactorsOf } from "@/lib/geometry";
import { zipAnonymized } from "@/lib/dicomWrite";
import { findMatchingHangingProtocol, loadUserProtocols, resolveHangingCellSeries, resolveProtocolList, saveUserProtocols } from "@/lib/hangingProtocols";
import {
  DEFAULT_SHORTCUTS, loadShortcuts, resolveAction, sanitizeShortcuts, type ShortcutAction,
} from "@/lib/shortcuts";
import { findMskProtocol, type MskMetric } from "@/lib/msk";
import { suvPresetsForSeries } from "@/lib/petWindows";
import { gspsToAnnotations, mergeGspsAnnotations, pickPresentationState } from "@/lib/gspsImport";
import GspsImportDialog, { type GspsImportOutcome } from "@/components/GspsImportDialog";
import { SHORT_DISCLAIMER, versionLine } from "@/lib/intendedUse";
import IntendedUseModal from "@/components/IntendedUseModal";
import LanguageMenu from "@/components/LanguageMenu";
import { useI18n } from "@/lib/i18n";
import type {
  AiMode, AiProtocol, AnalysisResult, Annotation, EngineKind, Finding, FindingApprovalStatus,
  HangingProtocolRule, HangingProtocolShare, ImageReview, KeyImage, Layout, Lesion, SavedReport, SeriesData, StudyRow, ToolName, UserInfo, WindowPreset,
} from "@/lib/types";
import { LAYOUTS, WINDOW_PRESETS, type LayoutPref, type UserPrefs } from "@/lib/prefs";
import LayoutPicker from "@/components/LayoutPicker";
import { apiFetch } from "@/lib/csrfClient";
import { annotationsToMeasurements, siteCode } from "@/lib/measurementExport";
import { buildMeasurementReportSr } from "@/lib/sr1500";
import { loadCodeTable } from "@/lib/codeTableClient";

type Rot = 0 | 90 | 180 | 270;
const CELLS: Record<Layout, number> = { "1x1": 1, "1x2": 2, "2x1": 2, "2x2": 4, "1x3": 3, "3x1": 3, "2x3": 6, "3x2": 6 };
const GRID: Record<Layout, string> = {
  "1x1": "grid-cols-1 grid-rows-1",
  "1x2": "grid-cols-2 grid-rows-1",
  "2x1": "grid-cols-1 grid-rows-2",
  "2x2": "grid-cols-2 grid-rows-2",
  "1x3": "grid-cols-3 grid-rows-1",
  "3x1": "grid-cols-1 grid-rows-3",
  "2x3": "grid-cols-3 grid-rows-2",
  "3x2": "grid-cols-2 grid-rows-3",
};

const E2E_FIXTURES = process.env.NEXT_PUBLIC_E2E_FIXTURES === "true";

/**
 * Kılavuz ekran görüntüsü çekimi (`scripts/guide-screenshots.mjs`, yalnız CI
 * `guide-screenshots` işinde tanımlanır): sentetik örnek serilerin kimlik
 * alanları (hasta adı/ID/kurum/tarih) nötr demo değerleriyle değiştirilir —
 * görsele gerçekçi kimlik sızmasın. Üretimde tanımsızdır, etki etmez.
 */
const GUIDE_CAPTURE = process.env.NEXT_PUBLIC_GUIDE_CAPTURE === "true";

const CT_PRESETS: WindowPreset[] = [
  { name: "Beyin", wl: 40, ww: 80 }, { name: "Akciğer", wl: -600, ww: 1500 }, { name: "Kemik", wl: 300, ww: 1500 },
  { name: "Yumuşak doku", wl: 50, ww: 350 }, { name: "Karaciğer", wl: 60, ww: 160 }, { name: "Mediasten", wl: 40, ww: 400 },
];

const TOOLS: { id: ToolName; label: string; hint: string }[] = [
  { id: "wl", label: "W/L" }, { id: "pan", label: "Kaydır" },
  { id: "zoom", label: "Zoom" }, { id: "length", label: "Uzunluk" },
  { id: "angle", label: "Açı" }, { id: "cobb", label: "Cobb" },
  { id: "rect", label: "Dikdörtgen" }, { id: "ellipse", label: "Elips" },
  { id: "polygon", label: "Çokgen" }, { id: "freehand", label: "Serbest" }, { id: "arrow", label: "Ok" },
  { id: "calib", label: "Kalibre" },
  { id: "ellipsoid", label: "Elipsoid" },
  { id: "deviation", label: "Sapma" },
  { id: "xref", label: "İmleç" },
  { id: "edit", label: "Düzenle" },
].map((t) => ({ ...(t as { id: ToolName; label: string }), hint: TOOL_HINTS[t.id] }));

const ts = () => new Date().toLocaleTimeString("tr-TR", { hour12: false });
const uid = () => Math.random().toString(36).slice(2, 10);
const seriesKey = (s: SeriesData) => `${s.seriesUid ?? s.description}|${s.slices.length}`;
const isTyping = (t: EventTarget | null) => t instanceof HTMLElement && ["INPUT", "TEXTAREA", "SELECT"].includes(t.tagName);

function renderSlice(s: SeriesData, slice: number, wl: number, ww: number, invert: boolean, maxSide: number): HTMLCanvasElement {
  const W = s.width, H = s.height;
  const src = document.createElement("canvas");
  src.width = W; src.height = H;
  const ctx = src.getContext("2d")!;
  const img = ctx.createImageData(W, H);
  const u32 = new Uint32Array(img.data.buffer);
  const sliceIdx = Math.min(slice, s.slices.length - 1);
  const isColor = s.isColor && s.rgbaSlices && s.rgbaSlices[sliceIdx];

  if (isColor) {
    u32.set(s.rgbaSlices![sliceIdx]);
  } else {
    const sl = s.slices[sliceIdx];
    const lo = wl - ww / 2, k = 255 / Math.max(1, ww);
    for (let i = 0; i < sl.length; i++) {
      let g = (sl[i] - lo) * k;
      g = g < 0 ? 0 : g > 255 ? 255 : g;
      if (invert) g = 255 - g;
      const gi = g | 0;
      u32[i] = 0xff000000 | (gi << 16) | (gi << 8) | gi;
    }
  }

  ctx.putImageData(img, 0, 0);
  const sc = Math.min(1, maxSide / Math.max(W, H));
  if (sc >= 1) return src;
  const out = document.createElement("canvas");
  out.width = Math.round(W * sc); out.height = Math.round(H * sc);
  out.getContext("2d")!.drawImage(src, 0, 0, out.width, out.height);
  return out;
}

function lesionToFinding(l: Lesion, i: number, s: SeriesData): Finding {
  const peak = Math.round((l.sliceStart + l.sliceEnd) / 2);
  const N = s.slices.length;
  return {
    id: `sim${i + 1}`, sliceIndex: peak, sliceStart: l.sliceStart, sliceEnd: l.sliceEnd, keySliceNumber: peak + 1,
    sliceRangeStr: l.sliceStart === l.sliceEnd ? `Kesit ${l.sliceStart + 1}` : `Kesit ${l.sliceStart + 1} – ${l.sliceEnd + 1} (${l.sliceEnd - l.sliceStart + 1} kesitte)`,
    zLocationMm: Number(((peak - N / 2) * (s.sliceThickness || 5)).toFixed(1)),
    anatomicalLocation: l.anatomicalLocation ?? s.bodyPart, densityOrSignal: l.densityOrSignal ?? "—", sizeMmStr: l.sizeMmStr ?? "—",
    bbox: l.bbox, label: l.label, detail: l.detail, category: l.category, severity: l.severity,
    confidence: l.confidence, confidenceKind: "simulated", source: "simulated-sample",
  };
}

function Thumb({ series }: { series: SeriesData }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const c = ref.current;
    if (!c) return;
    const src = renderSlice(series, Math.floor(series.slices.length / 2), series.defaultWL, series.defaultWW, false, 88);
    const ctx = c.getContext("2d")!;
    ctx.fillStyle = "#000"; ctx.fillRect(0, 0, 44, 44);
    ctx.drawImage(src, 0, 0, 44, 44);
  }, [series]);
  return <canvas ref={ref} width={44} height={44} className="shrink-0 rounded border border-[var(--t34)]" />;
}

function SeriesCard({ s, active, onClick }: { s: SeriesData; active: boolean; onClick: () => void }) {
  return (
    <button onClick={onClick} className={`mb-1.5 flex w-full cursor-pointer items-center gap-2.5 rounded-lg border p-2 text-left transition-all ${active ? "border-cyan-400/60 bg-cyan-400/10" : "border-[var(--t30)] bg-[var(--t10)] hover:border-[var(--t38)]"}`}>
      <Thumb series={s} />
      <div className="min-w-0 flex-1">
        <div className="flex items-center justify-between">
          <span className="font-mono text-[10px] font-black text-[var(--ac-cyan300)]">
            {s.modality}
            {s.mammo?.viewPosition ? <span className="ml-1 text-[var(--ac-emerald300)]">{s.mammo.laterality}{s.mammo.viewPosition}</span> : null}
          </span>
          <span className="font-mono text-[9px] font-bold text-[var(--sl400)]">
            {s.specialType === "sr" ? "Yapısal Rapor" : s.specialType === "pdf" ? "PDF Rapor" : s.specialType === "ecg" ? "12-Kanal EKG" : s.specialType === "video" ? "Video" : `${s.slices.length} kesit${s.mammo?.tomosynthesis ? " · DBT" : ""}`}
          </span>
        </div>
        <div className="truncate text-[11px] font-semibold text-[var(--sl200)]" title={s.description}>{s.description}</div>
        <div className="truncate text-[9.5px] text-[var(--sl400)]">{s.patientName}</div>
      </div>
    </button>
  );
}

const Btn = ({ on, onClick, children, title, disabled = false, tone = "cyan", ...rest }: { on?: boolean; onClick: () => void; children: React.ReactNode; title?: string; disabled?: boolean; tone?: "cyan" | "amber" | "emerald" | "violet" } & React.ButtonHTMLAttributes<HTMLButtonElement>) => {
  const t = { cyan: "bg-cyan-400/15 text-[var(--ac-cyan300)] ring-1 ring-cyan-400/50", amber: "bg-amber-400/15 text-[var(--ac-amber300)] ring-1 ring-amber-400/40", emerald: "bg-emerald-400/15 text-[var(--ac-emerald300)] ring-1 ring-emerald-400/40", violet: "bg-violet-400/15 text-[var(--ac-violet300)] ring-1 ring-violet-400/40" }[tone];
  return <button {...rest} type="button" title={title} aria-pressed={on} disabled={disabled} onClick={onClick} className={`shrink-0 cursor-pointer rounded-md px-2.5 py-2 text-xs font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-cyan-300 disabled:cursor-not-allowed disabled:opacity-40 ${on ? t : "text-[var(--sl300)] hover:bg-[var(--t23)]"}`}>{children}</button>;
};

export default function Workstation({ user, sessionIdentity = false }: { user: UserInfo; sessionIdentity?: boolean }) {
  const { t } = useI18n();
  // ───── Seriler ─────
  const [loaded, setLoaded] = useState<SeriesData[]>([]);
  const [samples, setSamples] = useState<SeriesData[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [progress, setProgress] = useState<{ count: number; total: number } | null>(null);
  const [dragging, setDragging] = useState(false);
  const [toastMsg, setToastMsg] = useState("");
  // Bağlamsal yardım (help-center-live): araç çubuğundaki ? düğmesi bu paneli açar.
  const [helpOpen, setHelpOpen] = useState(false);
  /** Kılavuzdan gelen "bunu ekranda göster" isteği (`?yardim=<çapa>`); bir kez uygulanır. */
  const [helpAnchorQuery, setHelpAnchorQuery] = useState<string | null>(null);
  /** Dış istek uygulandı: parametreyi bırak ki panel yeniden açılınca tekrarlanmasın. */
  const clearHelpAnchorQuery = useCallback(() => setHelpAnchorQuery(null), []);
  /** Sağ panelde açık sekme — bağlamsal yardımın "şu an seçili" bilgisi için. */
  const [rightTab, setRightTab] = useState<"ai" | "rapor" | "olcum" | "dicom" | "gecmis">("ai");

  // ───── Görünüm & Hanging Protocols ─────
  const [slice, setSlice] = useState(0);
  const [wl, setWl] = useState(40);
  const [ww, setWw] = useState(80);
  const [invert, setInvert] = useState(false);
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [tool, setTool] = useState<ToolName>("wl");
  /** MSK ölçüm yardımcısı: seçili protokol, toplanan nokta sayısı ve sonuçlar. */
  // Yüksek kontrast teması (i-a11y) — cihazda saklanır
  const [highContrast, setHighContrast] = useState(false);
  // Nükleer tıp analizi (a-nm)
  const [nuclearOpen, setNuclearOpen] = useState(false);
  // Amaçlanan kullanım / Hakkında (t-disclaimer)
  const [aboutOpen, setAboutOpen] = useState(false);
  // ROI tabanlı TIC (v-fusion)
  const [ticOpen, setTicOpen] = useState(false);
  // Akciğer kantitasyonu (a-lungquant)
  const [lungQuantOpen, setLungQuantOpen] = useState(false);
  // Koroner kalsiyum piksel taraması (a-calcium)
  const [calciumOpen, setCalciumOpen] = useState(false);
  // Diz MR segmentasyonu (a-knee) — araştırma amaçlı
  const [kneeSegOpen, setKneeSegOpen] = useState(false);
  // Radyasyon dozu (RDSR): CTDIvol/DLP + DRL karşılaştırması — yalnız belgede yazılan değerler
  const [doseOpen, setDoseOpen] = useState(false);
  const [mskProtocolId, setMskProtocolId] = useState<string | null>(null);
  const [mskPointCount, setMskPointCount] = useState(0);
  const [mskResults, setMskResults] = useState<MskMetric[] | null>(null);
  const [hoverVal, setHoverVal] = useState<number | null>(null);
  const [fusionCfg, setFusionCfg] = useState<FusionConfig | null>(null);
  const [refLinesOn, setRefLinesOn] = useState(true);
  const [noduleOpen, setNoduleOpen] = useState(false);
  const [segOpen, setSegOpen] = useState(false);
  const [rotation, setRotation] = useState<Rot>(0);
  const [flipH, setFlipH] = useState(false);
  const [flipV, setFlipV] = useState(false);
  const [cine, setCine] = useState(false);
  // Klavye kısayolları tarayıcı tercihinden okunur (Tercihler sayfasından düzenlenir).
  const [shortcuts, setShortcuts] = useState<Record<ShortcutAction, string[]>>(DEFAULT_SHORTCUTS);
  const [fps, setFps] = useState(9);
  const [presets, setPresets] = useState<WindowPreset[]>([]);
  const [layout, setLayout] = useState<Layout>("1x1");
  const [refIds, setRefIds] = useState<(string | null)[]>([null, null, null, null, null]);
  const [refWins, setRefWins] = useState<({ wl: number; ww: number } | undefined)[]>([undefined, undefined, undefined, undefined, undefined]);
  const [syncPanels, setSyncPanels] = useState(true);
  // Görünüm kilidi (v-compare): kesit senkronuna ek olarak zoom/kaydırma da paylaşılır.
  const [viewSync, setViewSync] = useState(false);
  // Önceki tetkikle interval değişim özeti (a-prior): karşılaştırma modunda
  // açılan önceki serinin banner özeti.
  const [priorSummary, setPriorSummary] = useState<{ priorSeries: { patientId: string; studyDate: string } } | null>(null);
  const [autoLayout, setAutoLayout] = useState(true);
  /** Kayıtlı pencere ön ayarı (F3) — protokol belirtmezse uygulanır. */
  const [defaultWindow, setDefaultWindow] = useState<string>("");
  const [mpr, setMpr] = useState(false);
  const [mprInitialTab, setMprInitialTab] = useState<"not" | "3b">("not");
  const [showOverlays, setShowOverlays] = useState(true);
  const [hangingModalOpen, setHangingModalOpen] = useState(false);
  // v-hanging: sunucuda saklanan özel protokoller (hesap) + kurum paylaşımları; sunucuya ulaşılamazsa yerel kopya sürer.
  const [serverMine, setServerMine] = useState<HangingProtocolRule[] | null>(null);
  const [sharedProtocols, setSharedProtocols] = useState<HangingProtocolShare[]>([]);
  const [hangingServerMode, setHangingServerMode] = useState(false);
  const [hangingOrgLabel, setHangingOrgLabel] = useState("");
  const resolveAllProtocols = useCallback(() => resolveProtocolList(serverMine ?? loadUserProtocols(), sharedProtocols.map((s) => s.protocol)), [serverMine, sharedProtocols]);
  const [showSeriesPanel, setShowSeriesPanel] = useState(true);
  const [showRightPanel, setShowRightPanel] = useState(true);
  const [pngImage, setPngImage] = useState<ImageExport | null>(null);
  const closePng = useCallback(() => setPngImage(null), []);
  const [importWarnings, setImportWarnings] = useState<string[]>([]);
  const [importReport, setImportReport] = useState<ImportReport | null>(null);
  const [lastReport, setLastReport] = useState<ImportReport | null>(null);
  const closeImportReport = useCallback(() => setImportReport(null), []);
  const [savingFiles, setSavingFiles] = useState(false);
  const importRef = useRef<AbortController | null>(null);

  // ───── Ölçüm / Anahtar Kesit ─────
  const [annotations, setAnnotations] = useState<Annotation[]>([]);
  const [keyImages, setKeyImages] = useState<KeyImage[]>([]);
  // Mekânsal kalibrasyon: seri UID'i anahtarlı, bu cihazda kalıcı (m-calib).
  const [pxOverride, setPxOverride] = useState<Record<string, number>>(() => parseCalibrationStore(readPreference(SPATIAL_CALIBRATION_KEY)));

  // ───── AI Durumu ─────
  const [status, setStatus] = useState<"idle" | "infer" | "scanning" | "done">("idle");
  const [mode, setMode] = useState<AiMode>("kapsamli");
  const [protocol, setProtocol] = useState<AiProtocol>("auto");
  const [clinicalNote, setClinicalNote] = useState("");
  /** İstem formundan (MWL/HBYS) gelen endikasyon (d-icd); klinik bilgi boşsa
   * uygunluk puanı buradan hesaplanır ve rapor ekranında kaynağı yazılır. */
  const [orderIndication, setOrderIndication] = useState("");
  const [analysis, setAnalysis] = useState<AnalysisResult | null>(null);
  const [revealed, setRevealed] = useState<Set<string>>(new Set());
  const [feed, setFeed] = useState<FeedItem[]>([]);
  const [scan, setScan] = useState<ScanState | null>(null);
  const [activeFinding, setActiveFinding] = useState<string | null>(null);
  const [liveFindings, setLiveFindings] = useState<Finding[]>([]);
  const [masks, setMasks] = useState<OverlayData["masks"] | null>(null);
  /** CXR modelinden gelen çözülmüş ısı haritaları (bulgu id anahtarlı). */
  const [heats, setHeats] = useState<Map<string, HeatData> | null>(null);
  const [heatOpacity, setHeatOpacity] = useState(0.6);
  /** CXR model olasılıkları (panel tablosu için; rapora işlenmez). */
  const [cxr, setCxr] = useState<CxrResult | null>(null);
  const [overlayOpacity, setOverlayOpacity] = useState(0.35);
  const [engineNotes, setEngineNotes] = useState<string[]>([]);
  /** Gölge modda bu oturumda rapora girmeyen AI adayı sayısı (yalnızca bilgi amaçlı). */
  const [shadowHidden, setShadowHidden] = useState(0);
  const runRef = useRef(0);

  // ───── Rapor & Modallar ─────
  const [reportOpen, setReportOpen] = useState(false);
  const [activeReport, setActiveReport] = useState<ReportData | null>(null);
  const [worklistOpen, setWorklistOpen] = useState(false);
  const [patientReports, setPatientReports] = useState<SavedReport[]>([]);
  const [priorStudies, setPriorStudies] = useState<StudyRow[]>([]);

  const all = useMemo(() => E2E_FIXTURES ? [...loaded, ...samples] : loaded, [loaded, samples]);
  const series = all.find((s) => s.id === activeId) ?? null;
  const isImageSeries = !!series && (!series.specialType || series.specialType === "image") && series.slices.length > 0;
  /** İskelet indiriliyor: ölçüm/export/analiz eylemleri kilitli (lazy-pixel Adım 2) */
  const lazyPending = series?.lazyPending ?? 0;
  // DICOM SR kanıt listesi: anahtar kesitlerin SOP Instance UID'leri (yalnızca gerçek DICOM serilerinde)
  const srEvidence = useMemo(() => {
    if (!series?.sopUids || !series.sopClassUid || !series.seriesUid) return null;
    const uids = keyImages.map((k) => series.sopUids![k.slice]).filter(Boolean);
    return uids.length ? { seriesUid: series.seriesUid, sopClassUid: series.sopClassUid, sopUids: uids } : null;
  }, [series, keyImages]);
  const fusion = useMemo(() => {
    if (!fusionCfg || !series || !isImageSeries) return null;
    const o = all.find((x) => x.id === fusionCfg.seriesId);
    return o && o.id !== series.id ? { ...fusionCfg, series: o } : null;
  }, [fusionCfg, all, series, isImageSeries]);
  const pxMm = series ? effectivePxMm(series.pixelSpacing, pxOverride[calibrationKeyFor(series)]) : 1;
  const noduleMeasurements = useMemo(() => {
    if (!series) return [];
    const manual = annotations.flatMap((a) => {
      const p = a.points;
      if (a.kind === "length" && p.length >= 2) return [{ label: "Uzunluk", mm: Math.hypot(p[0].x - p[1].x, p[0].y - p[1].y) * pxMm, slice: a.slice }];
      if ((a.kind === "ellipse" || a.kind === "ellipsoid") && p.length >= 2) return [{ label: a.kind === "ellipse" ? "Elips" : "Elipsoid", mm: ((Math.abs(p[1].x - p[0].x) + Math.abs(p[1].y - p[0].y)) / 2) * pxMm, slice: a.slice }];
      return [];
    });
    // Otomatik karşılaştırma kaynağı: AI aday odaklarının bbox'ından türetilen çaplar
    // (kural tabanlı + derin AI). NoduleTracker'da "AI ·" etiketiyle görünür; ölçümü
    // takibe yine hekim seçerek ekler.
    const auto = (analysis?.findings ?? [])
      .filter((f) => f.bbox && f.category !== "Sistem" && f.category !== "ROI")
      .map((f) => {
        const mmX = f.bbox!.w * series.width * (series.pixelSpacingX || pxMm);
        const mmY = f.bbox!.h * series.height * pxMm;
        return { label: `AI · ${f.label.slice(0, 24)}`, mm: (mmX + mmY) / 2, slice: f.sliceIndex };
      })
      .filter((m) => Number.isFinite(m.mm) && m.mm > 0 && m.mm < 400);
    return [...manual, ...auto];
  }, [annotations, series, pxMm, analysis]);
  const resolved = series ? resolveProtocol(series, protocol) : "none";
  const reportStatus: "taslak" | "onaylandi" = activeReport && series && activeReport.studyUid === series.studyUid ? activeReport.status : "taslak";

  useEffect(() => {
    // Tercihi cihazdan oku ve <html>'e uygula. Durum yalnız mikro görevde
    // güncellenir (React Compiler: efekt gövdesinde eşzamanlı setState yok).
    let on = false;
    try { on = localStorage.getItem(HIGH_CONTRAST_STORAGE_KEY) === "1"; } catch { /* depolama kapalı */ }
    document.documentElement.classList.toggle(HIGH_CONTRAST_CLASS, on);
    if (on) queueMicrotask(() => setHighContrast(true));
  }, []);

  const toggleHighContrast = useCallback(() => {
    setHighContrast((prev) => {
      const next = !prev;
      document.documentElement.classList.toggle(HIGH_CONTRAST_CLASS, next);
      try { localStorage.setItem(HIGH_CONTRAST_STORAGE_KEY, next ? "1" : "0"); } catch { /* yoksay */ }
      return next;
    });
  }, []);

  const toast = useCallback((m: string, ms = 5000) => {
    setToastMsg(m);
    if (ms) setTimeout(() => setToastMsg((c) => (c === m ? "" : c)), ms);
  }, []);
  /** İskelet indiriliyor: ölçüm/export/analiz eylemleri kilitli (lazy-pixel Adım 2) */
  const lazyGate = useCallback((what: string) => { if (series?.lazyPending) { toast(`${what} — çalışma yükleniyor (${series.lazyPending} kesit kaldı). Kesitler inmeden yapılamaz.`, 5000); return true; } return false; }, [series?.lazyPending, toast]);

  const pushFeed = (text: string, kind: FeedItem["kind"] = "info") => setFeed((f) => [...f, { t: ts(), text, kind }]);

  useEffect(() => {
    const close = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      setMpr(false); setHangingModalOpen(false); setWorklistOpen(false); setPngImage(null); setReportOpen(false); setLungQuantOpen(false); setNuclearOpen(false); setTicOpen(false); setDoseOpen(false); setCalciumOpen(false);
    };
    window.addEventListener("keydown", close);
    return () => window.removeEventListener("keydown", close);
  }, []);

  // ───── Başlangıç Yüklemeleri ─────
  // Tercihler ve E2E düzlemleri bir sonraki tıka ertelenir: effect gövdesinde senkron
  // setState çağırmak React 19'da ardışık render zincirine yol açar (react-hooks/set-state-in-effect).
  useEffect(() => {
    const boot = window.setTimeout(() => {
      setPresets(loadWindowPresets());
      if (window.innerWidth < 900) setShowRightPanel(false);
      if (window.innerWidth < 640) setShowSeriesPanel(false);
      if (!E2E_FIXTURES) return;
      const fixtures = SAMPLE_CASE_INFOS.flatMap((info) => {
        try {
          const fixture = buildSampleCase(info.id);
          return fixture ? [fixture] : [];
        } catch (error) {
          console.error(`E2E fixture açılamadı: ${info.id}`, error);
          return [];
        }
      });
      setSamples(GUIDE_CAPTURE ? fixtures.map((f) => ({
        ...f,
        patientName: "Sentetik Demo Hastası",
        patientId: "DEMO-0000",
        institution: "Demo Kurum",
        studyDate: "20260101",
      })) : fixtures);
      const initial = fixtures[0];
      if (initial) {
        setActiveId(initial.id);
        setSlice(Math.floor(initial.slices.length / 2));
        setWl(initial.defaultWL);
        setWw(initial.defaultWW);
      }
    }, 0);
    return () => window.clearTimeout(boot);
  }, []);

  const resetView = useCallback((s: SeriesData) => {
    setSlice(Math.floor(s.slices.length / 2));
    setWl(s.defaultWL);
    setWw(s.defaultWW);
    setZoom(1);
    setPan({ x: 0, y: 0 });
    setInvert(false);
    setRotation(0);
    setFlipH(false);
    setFlipV(false);
  }, []);

  // ───── Hanging Protocol Motoru Uygulama ─────
  const applyHangingProtocolRule = useCallback((rule: HangingProtocolRule, currentSeries: SeriesData, allAvailable: SeriesData[]) => {
    if (currentSeries.specialType && currentSeries.specialType !== "image") {
      toast("Bu nesne bir görüntü serisi değil. Düzen uygulamak için BT, MR veya grafi seçin.");
      return;
    }
    setLayout(rule.layout);
    const newRefIds: (string | null)[] = [null, null, null, null, null];
    const newRefWins: ({ wl: number; ww: number } | undefined)[] = [undefined, undefined, undefined, undefined, undefined];
    for (const cell of rule.cells) {
      const wanted = cell.windowPreset?.toLowerCase();
      const preset = [...CT_PRESETS, ...presets].find((p) => p.name.toLowerCase() === wanted);
      const window = cell.customWL ?? (preset ? { wl: preset.wl, ww: preset.ww } : undefined);
      if (cell.cellIndex === 0) {
        if (window) { setWl(window.wl); setWw(window.ww); }
      } else if (cell.cellIndex > 0 && cell.cellIndex <= 5) {
        const match = resolveHangingCellSeries(cell, currentSeries, allAvailable);
        newRefIds[cell.cellIndex - 1] = match?.id ?? null;
        newRefWins[cell.cellIndex - 1] = window;
      }
    }
    setRefIds(newRefIds);
    setRefWins(newRefWins);
    toast(`Düzen uygulandı: ${rule.name} (${rule.layout.replace("x", "×")})`, 4000);
  }, [toast, presets]);

  const applyAutoLayout = useCallback((s: SeriesData, available: SeriesData[]) => {
    const matchedRule = findMatchingHangingProtocol(s, available, resolveAllProtocols());
    if (matchedRule) applyHangingProtocolRule(matchedRule, s, available);
    else {
      setLayout("1x1");
      setRefIds([null, null, null, null, null]);
      setRefWins([undefined, undefined, undefined, undefined, undefined]);
      toast(s.specialType && s.specialType !== "image"
        ? "Belge ve EKG nesneleri kendi görüntüleyicisinde açılır; otomatik ızgara yalnızca görüntü serilerine uygulanır."
        : "Bu incelemeye eşleşen protokol yok; tek panel kullanılıyor. Protokoller menüsünden özel düzen seçebilirsiniz.");
    }
  }, [applyHangingProtocolRule, resolveAllProtocols, toast]);

  const toggleAutoLayout = () => {
    const enabled = !autoLayout;
    setAutoLayout(enabled);
    if (!enabled) toast("Otomatik düzen kapatıldı; mevcut panel düzeni korunuyor.", 3500);
    else if (series) applyAutoLayout(series, all);
    else toast("Otomatik düzen açık. Bir görüntü serisi seçildiğinde uygulanacak.");
  };

  const mskSelect = (id: string | null) => {
    setMskProtocolId(id);
    setMskResults(null);
    setMskPointCount(0);
    if (id) { setCine(false); setTool("msk"); toast(`${findMskProtocol(id)?.title ?? "MSK"}: ${findMskProtocol(id)?.points.length ?? 0} adlandırılmış noktayı görüntüye tıklayın.`); }
    else setTool("wl");
  };

  /** MSK noktaları tamamlanınca protokoldeki hesaplamaları çalıştırır. */
  const onMskPoints = (pts: { x: number; y: number }[], _slice: number) => {
    const proto = mskProtocolId ? findMskProtocol(mskProtocolId) : null;
    if (!proto) return;
    const map: Record<string, { x: number; y: number }> = {};
    proto.points.forEach((ptDef, i) => { if (pts[i]) map[ptDef.id] = pts[i]; });
    try {
      const metrics = proto.compute(map, pxMm || 1);
      setMskResults(metrics);
      setMskPointCount(0);
      toast(`${metrics.length} ölçüm hesaplandı (${proto.title}).`);
    } catch {
      toast("MSK ölçümü için eksik nokta var.");
    }
  };

  /** Ölçüm özetini panoya kopyalar ve akışa yazar (rapor metni dış işlemde). */
  const mskAddToFindings = () => {
    if (!mskResults || !series) return;
    const line = `MSK ölçümü (${findMskProtocol(mskProtocolId ?? "")?.title ?? "protokol"}): ${mskResults.map((m) => `${m.name} ${m.value.toFixed(1)} ${m.unit}`).join("; ")}. Ölçüm yardımcısıdır; tanısal değildir.`;
    pushFeed(line, "finding");
    void navigator.clipboard?.writeText(line).catch(() => {});
    toast("MSK ölçüm özeti akışa yazıldı ve kopyalandı.");
  };

  const requestMpr = (initialTab: "not" | "3b" = "not") => {
    if (lazyGate("MPR yapılamaz")) return;
    if (!series || !isImageSeries) { toast("MPR için önce çok kesitli bir BT veya MR görüntü serisi seçin."); return; }
    if (!["CT", "MR"].includes(series.modality) || series.isColor) { toast("MPR yalnızca gri tonlamalı, hacim oluşturan BT/MR serileri için kullanılabilir."); return; }
    if (series.slices.length < 3) { toast("MPR için aynı seride en az 3 kesit gerekir."); return; }
    setCine(false);
    setMprInitialTab(initialTab);
    setMpr(true);
  };

  const selectSeries = useCallback((s: SeriesData, siblings: SeriesData[] = []) => {
    runRef.current++;
    setActiveId(s.id);
    resetView(s);
    setAnnotations([]);
    setKeyImages([]);
    setStatus("idle");
    // Önceki seride elle seçilen BT/ölçüm protokolü yeni hastaya taşınmaz.
    setProtocol("auto");
    setAnalysis(null);
    setRevealed(new Set());
    setLiveFindings([]);
    setMasks(null);
    setHeats(null);
    setCxr(null);
    setShadowHidden(0);
    setEngineNotes([]);
    setFeed([]);
    setScan(null);
    setActiveFinding(null);
    setCine(false);
    setMpr(false);
    setPngImage(null);
    setHoverVal(null);
    setActiveReport(null);
    if (autoLayout) applyAutoLayout(s, [...siblings, ...all]);
  }, [resetView, autoLayout, applyAutoLayout, all]);

  // ───── Kalıcı Ölçüm & Anahtar Kesit ─────
  const stateKey = series ? `${series.studyUid}|${seriesKey(series)}` : "";
  const loadedKey = useRef("");
  useEffect(() => {
    if (!series) return;
    loadedKey.current = "";
    const key = stateKey;
    const controller = new AbortController();
    const notLoaded = (why?: string) => toast(`Kayıtlı ölçüm ve anahtar kesitler yüklenemedi; bu seride yapılanlar kaydedilmiyor. ${why ?? "Sayfayı yenileyin."}`, 8000);
    apiFetch(`/api/state?${new URLSearchParams({ studyUid: series.studyUid, seriesKey: seriesKey(series) })}`, { signal: controller.signal })
      .then(async (r) => {
        const d = (await r.json().catch(() => null)) as { annotations?: Annotation[]; keyImages?: KeyImage[]; error?: string } | null;
        if (controller.signal.aborted) return;
        if (!r.ok || !d) {
          // `loadedKey` boş kalır: okunamayan kaydın üzerine boş liste yazılmaz.
          notLoaded(d?.error);
          return;
        }
        setAnnotations(Array.isArray(d.annotations) ? d.annotations : []);
        setKeyImages(Array.isArray(d.keyImages) ? d.keyImages : []);
        loadedKey.current = key;
      })
      .catch(() => { if (!controller.signal.aborted) notLoaded(); });
    return () => controller.abort();
    // stateKey seriden türetilir (studyUid + seriesKey); seri kimliği değişimlerini zaten kapsar.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stateKey]);

  useEffect(() => {
    if (!series || loadedKey.current !== stateKey) return;
    const t = setTimeout(() => {
      apiFetch("/api/state", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ studyUid: series.studyUid, seriesKey: seriesKey(series), annotations, keyImages }) }).catch(() => {});
    }, 1200);
    return () => clearTimeout(t);
  }, [annotations, keyImages, stateKey, series]);

  // ───── Hasta Bağlamı / Önceki Tetkikler ─────
  const refreshContext = useCallback(async () => {
    if (!series) return;
    try {
      const [r, s] = await Promise.all([apiFetch(`/api/reports?patientId=${encodeURIComponent(series.patientId)}`), apiFetch("/api/studies")]);
      if (r.ok) setPatientReports((await r.json()) as SavedReport[]);
      if (s.ok) setPriorStudies(((await s.json()) as StudyRow[]).filter((x) => x.patientId === series.patientId && x.studyUid !== series.studyUid));
    } catch {}
  }, [series]);
  useEffect(() => {
    void (async () => { await refreshContext(); })();
  }, [refreshContext]);

  // ───── Cine & Kısayollar ─────
  useEffect(() => {
    if (!cine || !series || series.slices.length < 2) return;
    const iv = setInterval(() => setSlice((p) => (p + 1) % series.slices.length), 1000 / fps);
    return () => clearInterval(iv);
  }, [cine, series, fps]);

  const captureKey = useCallback(() => {
    if (lazyGate("Anahtar kesit eklenemez")) return;
    if (!series || (series.specialType && series.specialType !== "image")) { toast("Anahtar kesit için bir görüntü serisi seçin."); return; }
    if (keyImages.length >= 8) { toast("En fazla 8 anahtar kesit"); return; }
    if (keyImages.some((k) => k.slice === slice)) { toast("Bu kesit zaten anahtar kesit"); return; }
    const note = (annotations.find((a) => a.slice === slice && a.kind === "arrow")?.text ?? "").slice(0, 40);
    try {
      const base = renderSlice(series, slice, wl, ww, invert, 640);
      const W = base.width;
      const H = base.height;
      const comp = document.createElement("canvas");
      comp.width = W;
      comp.height = H;
      const ctx = comp.getContext("2d");
      if (!ctx) throw new Error("canvas yok");
      ctx.drawImage(base, 0, 0, W, H);
      const scale = W / series.width;
      const SEV_COLOR: Record<string, string> = { kritik: "#ff3366", yuksek: "#ff6b6b", orta: "#ffd93d", dusuk: "#4cc9f0", normal: "#38b000" };
      // AI bulguları çiz
      for (const f of liveFindings) {
        if (!revealed.has(f.id)) continue;
        if (slice < f.sliceStart || slice > f.sliceEnd) continue;
        const box = f.sliceBoxes?.[slice] ?? f.bbox;
        if (!box) continue;
        const col = SEV_COLOR[f.severity] ?? "#4cc9f0";
        const x = box.x * W;
        const y = box.y * H;
        const bw = box.w * W;
        const bh = box.h * H;
        ctx.save();
        ctx.strokeStyle = col;
        ctx.lineWidth = 2;
        ctx.setLineDash([6, 4]);
        ctx.strokeRect(x, y, bw, bh);
        ctx.setLineDash([]);
        ctx.fillStyle = "rgba(5,8,12,0.85)";
        const txt = `[K${f.keySliceNumber}] ${f.label}`;
        ctx.font = "bold 10px ui-monospace, monospace";
        const tw = ctx.measureText(txt).width;
        ctx.fillRect(x, y - 16, tw + 10, 14);
        ctx.fillStyle = col;
        ctx.fillText(txt, x + 5, y - 6);
        ctx.restore();
      }
      // Ölçümler çiz
      ctx.save();
      ctx.lineWidth = 1.5;
      ctx.font = "600 10px ui-monospace, monospace";
      for (const a of annotations) {
        if (a.slice !== slice) continue;
        const P = a.points.map((p) => ({ x: p.x * scale, y: p.y * scale }));
        const color = a.kind === "length" || a.kind === "calib" ? "#ffd60a" : a.kind === "angle" || a.kind === "cobb" ? "#ff66c4" : a.kind === "arrow" ? "#7dd3fc" : a.kind === "rect" || a.kind === "ellipse" || a.kind === "polygon" || a.kind === "freehand" ? "#b388ff" : "#34d399";
        ctx.strokeStyle = color;
        ctx.fillStyle = color;
        if (a.kind === "length" || a.kind === "calib" || a.kind === "arrow") {
          if (P[0] && P[1]) { ctx.beginPath(); ctx.moveTo(P[0].x, P[0].y); ctx.lineTo(P[1].x, P[1].y); ctx.stroke(); }
        } else if (a.kind === "rect" && P[0] && P[1]) {
          ctx.strokeRect(P[0].x, P[0].y, P[1].x - P[0].x, P[1].y - P[0].y);
        } else if ((a.kind === "ellipse" || a.kind === "ellipsoid") && P[0] && P[1]) {
          const cx = (P[0].x + P[1].x)/2, cy = (P[0].y + P[1].y)/2;
          const rx = Math.abs(P[1].x - P[0].x)/2, ry = Math.abs(P[1].y - P[0].y)/2;
          ctx.beginPath();
          ctx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI*2);
          ctx.stroke();
        }
      }
      ctx.restore();
      const dataUrl = comp.toDataURL("image/jpeg", 0.9);
      setKeyImages((k) => [...k, { id: uid(), slice, note, dataUrl }].sort((a, b) => a.slice - b.slice));
      toast(`★ Kesit ${slice + 1} anahtar kesit olarak eklendi (işaretli)`, 2500);
    } catch {
      const dataUrl = renderSlice(series, slice, wl, ww, invert, 320).toDataURL("image/jpeg", 0.85);
      setKeyImages((k) => [...k, { id: uid(), slice, note, dataUrl }].sort((a, b) => a.slice - b.slice));
      toast(`★ Kesit ${slice + 1} anahtar kesit olarak eklendi`, 2500);
    }
  }, [series, keyImages, slice, wl, ww, invert, annotations, liveFindings, revealed, toast, lazyGate]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!series || !isImageSeries || reportOpen || hangingModalOpen || worklistOpen || mpr || pngImage || isTyping(e.target) || e.ctrlKey || e.metaKey) return;
      // Kullanıcı tanımlı kısayollar (src/lib/shortcuts.ts); atanmamış tuş yok sayılır.
      const action = resolveAction(e.key, shortcuts);
      if (action === "sliceUp") setSlice((p) => Math.max(0, p - 1));
      else if (action === "sliceDown") setSlice((p) => Math.min(series.slices.length - 1, p + 1));
      else if (action === "rotate") setRotation((r) => ((r + 90) % 360) as Rot);
      else if (action === "flipH") setFlipH((v) => !v);
      else if (action === "flipV") setFlipV((v) => !v);
      else if (action === "keyImage") captureKey();
      else if (action === "invert") setInvert((v) => !v);
      else if (action === "resetView") resetView(series);
      else if (action === "zoomIn") setZoom((z) => Math.min(12, Math.round(z * 1.2 * 100) / 100));
      else if (action === "zoomOut") setZoom((z) => Math.max(0.15, Math.round((z / 1.2) * 100) / 100));
      else if (action === "nextSeries" || action === "prevSeries") {
        // Tek seri varsa sessizce hiçbir şey yapmaz (yanlış seriye geçiş yok).
        if (all.length > 1) {
          const i = all.findIndex((x) => x.id === activeId);
          const dir = action === "nextSeries" ? 1 : -1;
          const pick = all[(i + dir + all.length) % all.length];
          if (pick) selectSeries(pick);
        }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [series, captureKey, isImageSeries, reportOpen, hangingModalOpen, worklistOpen, mpr, pngImage, shortcuts, all, activeId, selectSeries, resetView]);

  // Kısayol tercihi açılışta ve sekme geri geldiğinde tazelenir.
  //
  // f-prefs: **kurum politikası ve kilidi canlı uygulanır**. Cihaz kopyası anında
  // yüklenir; sunucudan etkin harita (kişisel > kurum > varsayılan, kilitli
  // eylemler kurumdan) gelirse o kazanır. Sunucu yoksa cihaz kopyası kalır —
  // v-hanging sunucu senkronu: hesap modunda kendi listesini indirir (yerel kopya üzerine yazar), paylaşımları alır.
  useEffect(() => {
    let live = true;
    void (async () => {
      const r = await apiFetch("/api/hanging-protocols").catch(() => null);
      if (!live || !r || !r.ok) return;
      const body = (await r.json().catch(() => null)) as { mine?: HangingProtocolRule[]; shared?: HangingProtocolShare[]; org?: string } | null;
      if (!body || !Array.isArray(body.mine)) return;
      setHangingServerMode(true);
      setHangingOrgLabel(typeof body.org === "string" ? body.org : "");
      setServerMine(body.mine);
      setSharedProtocols(Array.isArray(body.shared) ? body.shared : []);
      saveUserProtocols(body.mine);
    })();
    return () => { live = false; };
  }, []);

  // çevrimdışı görüntüleme tuşsuz kalmaz.
  useEffect(() => {
    let live = true;
    const refresh = () => {
      setShortcuts(loadShortcuts());
      void (async () => {
        const r = await apiFetch("/api/profile/preferences").catch(() => null);
        if (!r || !r.ok) return;
        const body = (await r.json().catch(() => null)) as { shortcuts?: Record<string, string[]> } | null;
        if (!live || !body?.shortcuts) return;
        setShortcuts(sanitizeShortcuts(body.shortcuts));
      })();
    };
    refresh();
    window.addEventListener("focus", refresh);
    return () => { live = false; window.removeEventListener("focus", refresh); };
  }, []);

  // ───── Canlı XA/US akışı (DICOMweb STOW-RS alımı → besleme yoklaması) ─────
  // Depolanmış bir çalışma Worklistten açıldığında ve içinde XA/US serisi varsa
  // görünen düğmeyle açılır; ~2 sn'de bir /api/ingest/feed yoklanır, yeni
  // örnekler çekilip açık seriye ARD ARDA eklenir (id korunur). DIMSE C-STORE
  // DEĞİLDİR: örnekler modalite/ağ geçidinin STOW-RS POST'uyla gelmelidir.
  const [liveSource, setLiveSource] = useState<{ studyUid: string; modalities: string[] } | null>(null);
  const [liveOn, setLiveOn] = useState(false);
  const [liveCount, setLiveCount] = useState(0);
  const liveCursorRef = useRef(0);
  const liveInfoRef = useRef<{ studyUid: string } | null>(null);
  const liveBusyRef = useRef(false);

  // ───── Dosya / Klasör / PACS ─────
  const beginImport = useCallback(() => {
    importRef.current?.abort();
    const controller = new AbortController();
    importRef.current = controller;
    setImportWarnings([]);
    setLiveOn(false);
    setLiveSource(null);
    setLiveCount(0);
    return controller;
  }, []);

  const cancelImport = useCallback(() => {
    importRef.current?.abort();
    importRef.current = null;
    setProgress(null);
    toast("Yükleme iptal edildi. Menüleri kullanmaya devam edebilirsiniz.");
  }, [toast]);

  useEffect(() => () => importRef.current?.abort(), []);

  // Canlı akış yoklaması: feed'den yeni storedFiles id'lerini al, baytları çek,
  // parse et, açık XA/US serisine ARD ARDA ekle (seri id'si korunur).
  useEffect(() => {
    if (!liveOn || !liveSource) return;
    let stop = false;
    const tick = async () => {
      if (stop || liveBusyRef.current) return;
      liveBusyRef.current = true;
      try {
        const r = await apiFetch(`/api/ingest/feed?studyUid=${encodeURIComponent(liveSource.studyUid)}&after=${liveCursorRef.current}`);
        if (!r.ok) return;
        const body = (await r.json()) as { files?: { id: number; name: string }[] };
        const files = body.files ?? [];
        if (files.length === 0) return;
        liveCursorRef.current = files.reduce((m, f) => Math.max(m, f.id), liveCursorRef.current);
        const arr: File[] = [];
        for (let i = 0; i < files.length; i += 4) {
          const part = await Promise.all(files.slice(i, i + 4).map(async (f) => {
            const res = await apiFetch(`/api/storage/file/${f.id}`);
            return res.ok ? new File([await res.blob()], f.name) : null;
          }));
          for (const f of part) if (f) arr.push(f);
        }
        if (arr.length === 0) return;
        const parsed = await loadMedicalFiles(arr);
        if (parsed.length === 0) return;
        setLoaded((prev) => mergeSeriesData(prev, parsed).series);
        setLiveCount((c) => c + arr.length);
        setFeed((f) => [...f, { t: ts(), text: `Canlı akış: ${arr.length} yeni örnek açık seriye eklendi.`, kind: "done" as const }]);
      } catch {
        /* yoklama hatası sessiz; bir sonraki turda yine denenir */
      } finally {
        liveBusyRef.current = false;
      }
    };
    const t = setInterval(() => { void tick(); }, 2000);
    void tick();
    return () => { stop = true; clearInterval(t); };
  }, [liveOn, liveSource]);

  // Kademeli (streaming) yüklemede açılan geçici serilerin kimlikleri: nihai parse
  // bunların yerini alır, böylece seri listesinde kopya kalmaz.
  const previewIdsRef = useRef<Set<string>>(new Set());

  /**
   * Parse edilmiş serileri yerleştirir (rapor + seçim + bildirim). Hem dosya
   * yüklemesi hem kademeli PACS akışı bu tek yolu kullanır; `previewIdsRef`
   * geçici önizleme serilerini değiştirir (kopya bırakmaz).
   */
  const commitParsed = useCallback((
    parsed: SeriesData[],
    total: number,
    stats: ImportStats | null,
    warns: string[],
    source: ImportReport["source"],
  ) => {
    const preview = new Set(previewIdsRef.current);
    previewIdsRef.current.clear();
    const report: ImportReport = {
      stats: stats ?? { total, skippedNonMedical: 0, dicom: 0, images: 0, unreadable: 0, noPixel: 0, unsupported: {}, failed: {}, seriesOpened: parsed.length, ms: 0 },
      warnings: warns,
      source,
    };
    setImportWarnings(warns);
    setLastReport(report);
    if (parsed.length === 0) { setToastMsg(""); setImportReport(report); return; }
    const st = report.stats;
    // Bazı seriler açıldı ama bir kısmı çözülemediyse sessiz kalma: raporu kendiliğinden göster.
    if (Object.keys(st.failed).length || Object.keys(st.unsupported).length) setImportReport(report);
    setLoaded((prev) => [...parsed, ...prev.filter((x) => !preview.has(x.id))]);
    const sorted = [...parsed].sort((a, b) => b.slices.length - a.slices.length);
    selectSeries(sorted[0], parsed);
    toast(`${total} dosyadan ${parsed.length} seri açıldı${warns.length ? "; bazı dosyalar atlandı — ayrıntı için seri listesindeki “Yükleme raporu”." : "."}`, 6000);
  }, [selectSeries, toast]);

  const processFiles = useCallback(async (files: FileList | File[] | null, existing?: AbortController, source: ImportReport["source"] = "dosya") => {
    const arr = Array.from(files ?? []);
    const emptyStats = (): ImportStats => ({ total: 0, skippedNonMedical: 0, dicom: 0, images: 0, unreadable: 0, noPixel: 0, unsupported: {}, failed: {}, seriesOpened: 0, ms: 0 });
    if (arr.length === 0) {
      const r: ImportReport = { stats: emptyStats(), warnings: [], source };
      setImportReport(r); setLastReport(r);
      return;
    }
    const controller = existing ?? beginImport();
    if (controller.signal.aborted) return;
    setProgress({ count: 0, total: arr.length });
    toast(`${arr.length} dosya alındı — hasta görüntüleri okunuyor…`, 0);
    let stats: ImportStats | null = null;
    try {
      const warns: string[] = [];
      const parsed = await loadMedicalFiles(arr, (c, t) => {
        if (importRef.current === controller && !controller.signal.aborted) setProgress({ count: c, total: t });
      }, (w) => warns.push(w), { signal: controller.signal, onStats: (st) => { stats = st; } });
      if (controller.signal.aborted || importRef.current !== controller) return;
      commitParsed(parsed, arr.length, stats, warns, source);
    } catch (e) {
      setToastMsg("");
      if (!controller.signal.aborted && importRef.current === controller) {
        const r: ImportReport = { stats: { ...emptyStats(), total: arr.length }, warnings: [`Yükleme başarısız: ${e instanceof Error ? e.message : "dosya okunamadı"}`], source };
        setImportReport(r); setLastReport(r);
      }
    } finally {
      if (importRef.current === controller) { importRef.current = null; setProgress(null); }
    }
  }, [beginImport, toast, commitParsed]);

  const onDrop = async (e: React.DragEvent) => {
    e.preventDefault(); setDragging(false);
    const items = e.dataTransfer.items;
    if (!items?.length) return void processFiles(e.dataTransfer.files, undefined, "sürükle-bırak");
    const files: File[] = [];
    const walk = async (entry: FileSystemEntry): Promise<void> => {
      if (entry.isFile) await new Promise<void>((res) => (entry as FileSystemFileEntry).file((f) => { files.push(f); res(); }, () => res()));
      else if (entry.isDirectory) {
        const rd = (entry as FileSystemDirectoryEntry).createReader();
        for (;;) {
          const ents = await new Promise<FileSystemEntry[]>((res) => rd.readEntries((x) => res(x), () => res([])));
          if (!ents.length) break;
          for (const en of ents) await walk(en);
        }
      }
    };
    const jobs: Promise<void>[] = [];
    for (let i = 0; i < items.length; i++) {
      const it = items[i];
      const en = typeof it.webkitGetAsEntry === "function" ? it.webkitGetAsEntry() : null;
      if (en) jobs.push(walk(en)); else { const f = it.getAsFile(); if (f) files.push(f); }
    }
    await Promise.all(jobs);
    void processFiles(files, undefined, "sürükle-bırak");
  };

  const ensureStudy = useCallback(async (s: SeriesData): Promise<number | null> => {
    try {
      const r = await apiFetch("/api/studies", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ studyUid: s.studyUid, patientName: s.patientName, patientId: s.patientId, patientAge: s.patientAge, patientSex: s.patientSex, studyDate: s.studyDate, institution: s.institution, modality: s.modality, bodyPart: s.bodyPart, seriesDescription: s.description, sliceCount: s.slices.length }) });
      return r.ok ? ((await r.json()) as { id: number }).id : null;
    } catch { return null; }
  }, []);

  const saveToServer = async () => {
    if (process.env.NEXT_PUBLIC_STATIC_DEMO === "true") { toast("Statik demoda sunucu yok; dosyalar tarayıcınızdan dışarı çıkmaz. Sunucuya kaydetmek için tam sürümü (Docker/Render) kullanın."); return; }
    if (!series) { toast("Önce bir seri açın."); return; }
    if (savingFiles) return;
    if (!series.files?.length) { toast("Bu serinin orijinal DICOM dosyaları mevcut değil. Sunucuya kaydetmek için yerel DICOM dosyalarını açın."); return; }
    setSavingFiles(true);
    try {
      const id = await withImportTimeout(ensureStudy(series), undefined, 30000);
      if (!id) throw new Error("Çalışma kaydedilemedi");
      const files = series.files;
      let done = 0;
      for (let i = 0; i < files.length; i += 3) {
        await Promise.all(files.slice(i, i + 3).map(async (f, j) => {
          const last = i + j === files.length - 1 ? `&last=1&n=${files.length}` : "";
          const res = await apiFetch(`/api/storage/upload?studyId=${id}&name=${encodeURIComponent(f.name)}${last}`, { method: "POST", body: f, signal: AbortSignal.timeout(60000) });
          if (!res.ok) throw new Error(`${f.name} kaydedilemedi (${res.status})`);
          done++;
          toast(`Sunucuya kaydediliyor: ${done}/${files.length}`, 0);
        }));
      }
      toast(`${files.length} dosya sunucuya kaydedildi (şifreli).`);
      void refreshContext();
    } catch (e) { toast(`Kayıt başarısız: ${e instanceof Error ? e.message : "sunucu hatası"}`, 8000); }
    finally { setSavingFiles(false); }
  };

  const loadFromServer = useCallback(async (s: StudyRow, controller: AbortController, onManifest?: (m: { studyUid: string; maxId: number }) => void): Promise<SeriesData[]> => {
    const signal = controller.signal;
    const r = await withImportTimeout(apiFetch(`/api/storage/study/${s.id}`, { signal }), signal);
    if (!r.ok) throw new Error("Çalışma dosyaları alınamadı");
    const { files, studyUid } = (await r.json()) as { files: { id: number; name: string }[]; studyUid?: string };
    onManifest?.({ studyUid: studyUid ?? s.studyUid, maxId: files.reduce((m, f) => Math.max(m, f.id), 0) });
    const out: File[] = [];
    for (let i = 0; i < files.length; i += 4) {
      assertNotAborted(signal);
      const part = await Promise.all(files.slice(i, i + 4).map(async (f) => {
        const res = await withImportTimeout(apiFetch(`/api/storage/file/${f.id}`, { signal }), signal);
        if (!res.ok) throw new Error(`${f.name} alınamadı`);
        return new File([await res.blob()], f.name);
      }));
      out.push(...part);
      if (importRef.current === controller) setProgress({ count: out.length, total: files.length });
    }
    return loadMedicalFiles(out, undefined, undefined, { signal });
  }, []);

  const openStored = async (s: StudyRow) => {
    const controller = beginImport();
    setProgress({ count: 0, total: s.sliceCount || 1 });
    try {
      const parsed = await loadFromServer(s, controller, (m) => { liveCursorRef.current = m.maxId; liveInfoRef.current = { studyUid: m.studyUid }; });
      if (controller.signal.aborted || importRef.current !== controller) return;
      if (!parsed.length) throw new Error("Çalışma görüntüleri okunamadı");
      if (parsed.some((p) => p.modality === "XA" || p.modality === "US")) setLiveSource({ studyUid: liveInfoRef.current?.studyUid ?? s.studyUid, modalities: [...new Set(parsed.filter((p) => p.modality === "XA" || p.modality === "US").map((p) => p.modality))] });
      else setLiveSource(null);
      setLoaded((p) => [...parsed, ...p]);
      selectSeries([...parsed].sort((a, b) => b.slices.length - a.slices.length)[0], parsed);
      // İstem endikasyonu (d-icd): klinik bilgi boşsa ön doldur, doluysa **ezme**.
      const ind = (s.indication ?? "").trim();
      setOrderIndication(ind);
      if (ind) {
        setClinicalNote((cur) => {
          if (cur.trim()) return cur;
          toast("İstem endikasyonu klinik bilgi alanına aktarıldı (hekim düzenleyebilir).");
          return ind;
        });
      }
    } catch (e) { if (!controller.signal.aborted) toast(e instanceof Error ? e.message : "Çalışma açılamadı"); }
    finally { if (importRef.current === controller) { importRef.current = null; setProgress(null); } }
  };

  const openPrior = async (s: StudyRow) => {
    const controller = beginImport();
    setProgress({ count: 0, total: s.sliceCount || 1 });
    try {
      const parsed = await loadFromServer(s, controller);
      if (controller.signal.aborted || importRef.current !== controller) return;
      if (!parsed.length) throw new Error("Önceki çalışma okunamadı");
      const big = [...parsed].sort((a, b) => b.slices.length - a.slices.length)[0];
      setLoaded((p) => [...parsed, ...p]);
      setLayout("1x2"); setRefIds([big.id, null, null, null, null]); setRefWins([undefined, undefined, undefined, undefined, undefined]); setSyncPanels(true);
      toast("Önceki çalışma sağ panelde açıldı (konuma göre senkron).");
    } catch (e) { if (!controller.signal.aborted) toast(e instanceof Error ? e.message : "Önceki çalışma açılamadı"); }
    finally { if (importRef.current === controller) { importRef.current = null; setProgress(null); } }
  };

  const openPacsLegacy = async (s: { studyUid: string }) => {
    const controller = beginImport();
    const signal = controller.signal;
    setProgress({ count: 0, total: 1 });
    let openedIds: string[] = [];
    try {
      const li = await withImportTimeout(apiFetch(`/api/pacs/instances?studyUid=${encodeURIComponent(s.studyUid)}`, { signal }), signal);
      const list = (await li.json()) as { seriesUid: string; sopUid: string }[] | { error: string };
      if (!li.ok || !Array.isArray(list)) throw new Error((list as { error: string }).error ?? "PACS hatası");
      // Kademeli (streaming) yükleme: geometrik dalgalar; ilk dalga gelir gelmez
      // görüntü açılır, kalan kesitler arka planda sürer (v-perf).
      const idBySeriesKey = new Map<string, string>();
      let previewShown = false;
      const res = await loadInWaves<File>({
        total: list.length,
        concurrency: 4,
        first: 12,
        factor: 4,
        maxWaves: 4,
        signal,
        fetchOne: async (i) => {
          const x = list[i];
          const r = await withImportTimeout(apiFetch(`/api/pacs/instance?${new URLSearchParams({ studyUid: s.studyUid, seriesUid: x.seriesUid, sopUid: x.sopUid })}`, { signal }), signal, 60000);
          if (!r.ok) throw new Error("Görüntü alınamadı");
          return new File([await r.blob()], `${x.sopUid}.dcm`);
        },
        onWave: async ({ items, loaded }) => {
          if (importRef.current !== controller || signal.aborted) return;
          setProgress({ count: loaded, total: list.length });
          const arrived = items.filter((f): f is File => !!f);
          if (!arrived.length) return;
          // Önizleme: yalnız seri kimliği korunarak yerinde güncellenir (aktif seri
          // kimliği değişmez, seri listesinde kopya oluşmaz).
          const parsed = await loadMedicalFiles(arrived, undefined, undefined, { signal });
          if (importRef.current !== controller || signal.aborted) return;
          const mapped = parsed.map((p) => {
            const key = p.seriesUid ?? `id:${p.id}`;
            const extant = idBySeriesKey.get(key);
            if (extant) return { ...p, id: extant };
            idBySeriesKey.set(key, p.id);
            return p;
          });
          if (!mapped.length) return;
          const newIds = new Set(mapped.map((m) => m.id));
          setLoaded((prev) => [...mapped, ...prev.filter((x) => !previewIdsRef.current.has(x.id))]);
          previewIdsRef.current = newIds;
          if (!previewShown) {
            previewShown = true;
            const big = [...mapped].sort((a, b) => b.slices.length - a.slices.length)[0];
            selectSeries(big, mapped);
            toast(`İlk ${loaded}/${list.length} kesit açıldı — kalan yükleniyor…`, 4000);
          }
        },
      });
      const files = res.ordered;
      if (!files.length) throw new Error("PACS çalışmasında görüntü bulunamadı");
      if (res.aborted || importRef.current !== controller) return;
      // Yarıdan fazlası alınamadıysa "eksik çalışma" sessizce açılmaz: net hata verilir.
      if (res.failed.length > files.length) {
        throw new Error(`PACS yanıtı eksik: ${res.failed.length}/${list.length} kesit alınamadı`);
      }
      if (res.failed.length) {
        toast(`${res.failed.length} kesit alınamadı — çalışma kalan ${files.length} kesitle açıldı.`, 8000);
      }
      let stats: ImportStats | null = null;
      const warns: string[] = [];
      const parsed = await loadMedicalFiles(files, undefined, (w) => warns.push(w), { signal, onStats: (st) => { stats = st; } });
      if (parsed.length === 0) throw new Error("PACS çalışmasında görüntü bulunamadı");
      if (importRef.current !== controller) return;
      commitParsed(parsed, files.length, stats, warns, "PACS");
    } catch (e) { if (!signal.aborted) toast(e instanceof Error ? e.message : "PACS hatası", 8000); }
    finally { if (importRef.current === controller) { importRef.current = null; setProgress(null); } }
  };

  /**
   * PACS açılışı (metadata-first iskelet yolu, lazy-pixel Adım 2):
   * QIDO listesi + seyrek iskeletiyle (dolmamış slotlar tek paylaşılan sıfır
   * diziyi gösterir) görüntü ANINDA açılır, pikseller dalgalar hâlinde slot
   * değiştirerek doldurulur. **Tüm seriler** için iskelet
   * kurulur (çok serili çalışma artık eski yola düşmez); yalnız iskelet
   * kurulamayan seriler gerekçesiyle atlanır ve bildirilir.
   */
  const openPacs = async (s: { studyUid: string; modality?: string; modalities?: string; description?: string; patientName?: string; patientId?: string; studyDate?: string }) => {
    const controller = beginImport();
    const signal = controller.signal;
    setProgress({ count: 0, total: 1 });
    let openedIds: string[] = [];
    try {
      const li = await withImportTimeout(apiFetch(`/api/pacs/instances?studyUid=${encodeURIComponent(s.studyUid)}`, { signal }), signal);
      const list = (await li.json().catch(() => null)) as LazyPacsInstance[] | { error?: string } | null;
      if (!li.ok || !Array.isArray(list) || !list.length) throw new Error((list as { error?: string } | null)?.error ?? "PACS hatası");
      try {
      // Tüm seriler için iskelet: karışık çalışmada bile görüntü anında açılır.
      // Bellek tavanı toplam üzerinden uygulanır (planLazySkeletons).
      const plan = planLazySkeletons({
        instances: list,
        studyUid: s.studyUid,
        modality: (s.modality || s.modalities?.split("\\")[0] || "CT").slice(0, 16),
        description: s.description || "PACS serisi",
        pixelSpacing: list.find((i) => i.pixelSpacing)?.pixelSpacing,
      });
      if (plan.fallback) {
        toast("Hızlı açılış kurulamadı (QIDO'da Rows/Columns yok) — kademeli tam yükleme kullanılıyor.", 5000);
        return await openPacsLegacy(s);
      }
      if (plan.skipped.length) {
        // Sessiz eksik seri yok: açılmayanlar gerekçesiyle bildirilir.
        const ilk = plan.skipped.slice(0, 2).map((k) => `${k.seriesUid.slice(-8)} (${k.reason})`).join("; ");
        toast(`${plan.skipped.length} seri hızlı açılamadı, atlandı: ${ilk}${plan.skipped.length > 2 ? "…" : ""}`, 10000);
      }
      const made = plan.entries.map((e) => ({
        sk: e.skeleton,
        sd: skeletonToSeriesData(e.skeleton, { patientName: s.patientName, patientId: s.patientId, studyDate: s.studyDate }),
        instances: e.instances,
        // pending = KESİT (kare) sayısı: çok kareli örnek tek indirmeyle N kesit doldurur.
        pending: e.skeleton.slices.length,
        filledFrames: 0,
      }));
      const primary = made[0];
      openedIds = made.map((m) => m.sd.id);
      setLoaded((p) => [...made.map((m) => m.sd), ...p]);
      selectSeries(primary.sd, [primary.sd]);
      // Tüm serilerin kesitleri tek dalga akışında dolar; SOP → (seri, kesit aralığı)
      // eşlemesi. Çok kareli örnek tek WADO indirmesiyle kendi aralığını doldurur.
      const sopTargets = new Map<string, { m: number; start: number; count: number }>();
      const akis: { m: number; inst: LazyPacsInstance }[] = [];
      made.forEach((x, m) => {
        for (const r of x.sk.frameRanges) sopTargets.set(r.sopUid, { m, start: r.start, count: r.count });
        x.instances.forEach((inst) => akis.push({ m, inst }));
      });
      const totalFrames = made.reduce((a, x) => a + x.sk.slices.length, 0);
      setProgress({ count: 0, total: totalFrames });
      toast(
        made.length > 1
          ? `Çalışma açıldı — ${made.length} seri, ${totalFrames} kesit yükleniyor…`
          : `Çalışma açıldı — ${totalFrames} kesit yükleniyor…`,
        4000,
      );
      const filled = new Set<number>();
      let bad = 0;
      // Kare düzeyinde çözülmüş çok kareli örnekler: indeks → (plan + kare no → piksel).
      // Plan; renkli karede gri+RGBA dönüşümü için dolum anında da gerekir.
      const decodedStash = new Map<number, { frames: Map<number, RawFrame>; plan: FrameDecodePlan }>();
      const res = await loadInWaves<File>({
        total: akis.length,
        concurrency: 4,
        first: 12,
        factor: 4,
        maxWaves: 4,
        signal,
        fetchOne: async (i) => {
          const x = akis[i];
          // Sıkıştırılmış çok kareli örnek (e-wado-frame): instance'ın tamamı
          // yerine kareler `/frames/` ile çekilir ve codec ile çözülür.
          // Plan yoksa (TS/bit bilgisi QIDO'da yok) ya da hiç kare
          // çözülemezse aşağıdaki tam indirme yolu aynen kullanılır.
          const plan = frameDecodePlan(x.inst);
          if (plan) {
            try {
              const n = frameCountOf(x.inst);
              const r = await fetchFramesDecoded(
                { studyUid: s.studyUid, seriesUid: x.inst.seriesUid, sopUid: x.inst.sopUid, frames: Array.from({ length: n }, (_, k) => k + 1) },
                { ts: plan.ts, info: plan.info, signal },
              );
              if (r.frames.size > 0) {
                decodedStash.set(i, { frames: r.frames, plan });
                return new File([], "kare-cozuldu");
              }
            } catch { /* tam indirme yoluna düş */ }
          }
          const r = await withImportTimeout(apiFetch(`/api/pacs/instance?${new URLSearchParams({ studyUid: s.studyUid, seriesUid: x.inst.seriesUid, sopUid: x.inst.sopUid })}`, { signal }), signal, 60000);
          if (!r.ok) throw new Error("Görüntü alınamadı");
          return new File([await r.blob()], `${x.inst.sopUid}.dcm`);
        },
        onWave: async ({ items }) => {
          if (importRef.current !== controller || signal.aborted) return;
          const changed = new Set<number>();
          // items kümülatif dizidir (dalga 2, dalga 1'i yeniden içerir): yalnız YENİ gelenleri parse et.
          for (let i = 0; i < items.length; i++) {
            const f = items[i];
            if (!f || filled.has(i)) continue;
            filled.add(i);
            try {
              const decoded = decodedStash.get(i);
              if (decoded) {
                // Kare düzeyinde çözülmüş örnek: dosyayı parse etmeden
                // kareleri doğrudan aralıklarına yaz (boyut planla aynı
                // QIDO satır/ sütundan; uyuşmazlıkta slot değişmez).
                const hedef = sopTargets.get(akis[i].inst.sopUid);
                const x = hedef ? made[hedef.m] : undefined;
                if (!hedef || !x) { bad++; continue; }
                let got = 0;
                for (const [frameNo, raw] of decoded.frames) {
                  const idx = hedef.start + frameNo - 1;
                  if (decoded.plan.info.samples === 3) {
                    // Renkli kare: tam yoldaki gri+RGBA çifti (`dicom.ts toPixels`
                    // aynası). Kapsüllenmişte yalnız RLE ham YBR kalır — ybrRaw
                    // kuralı tam yolla aynı (1.2.840.10008.1.2.5 = RLE).
                    const conv = colorFrameToGrayRgba(raw, x.sk.width * x.sk.height, {
                      photometric: decoded.plan.photometric ?? "RGB",
                      bitsStored: decoded.plan.info.bitsStored,
                      ybrRaw: decoded.plan.ts === "1.2.840.10008.1.2.5",
                    });
                    if (!conv) { bad++; continue; }
                    const g = fillSkeletonSlice(x.sd.slices, idx, conv.gray);
                    const rr = x.sd.rgbaSlices ? fillSkeletonRgbaSlice(x.sd.rgbaSlices, idx, conv.rgba) : "incompatible";
                    if (g === "filled" && rr === "filled") got++;
                    else bad++;
                    continue;
                  }
                  // 8-bit kareler `loadMedicalFiles` yolundaki gibi Int16'ya
                  // genişletilir (packPixels sözleşmesi: kesit tipleri
                  // Float32/Int16/Uint16); değerler birebir aynıdır.
                  const px = raw instanceof Uint8Array ? Int16Array.from(raw) : raw;
                  if (fillSkeletonSlice(x.sd.slices, idx, px) === "filled") got++;
                  else bad++;
                }
                if (got === 0) { bad++; continue; }
                x.pending -= got;
                x.filledFrames += got;
                changed.add(hedef.m);
                continue;
              }
              const parsed = await loadMedicalFiles([f], undefined, undefined, { signal, timeoutMs: 30000 });
              const ps = parsed[0];
              if (!ps) { bad++; continue; }
              const sop = ps.sopUids?.[0];
              const hedef = sop ? sopTargets.get(sop) : undefined;
              // Eşleşmeyen SOP → kesit doldurulamaz; uyumsuz sayılır.
              if (!hedef) { bad++; continue; }
              const x = made[hedef.m];
              if (ps.width !== x.sk.width || ps.height !== x.sk.height) { bad++; continue; }
              // Çok kareli örnek: N kare kendi aralığına yazılır (tek indirme = N kesit).
              const out = fillSkeletonFrames(x.sd.slices, hedef.start, ps.slices);
              if (out.filled === 0) { bad++; continue; }
              if (out.incompatible > 0) bad += out.incompatible;
              // Renkli iskelette RGBA tamponu da aynı aralığa yazılır (tam yol
              // gri+RGBA çifti); yoksa renkli seri saydam siyah kalırdı.
              if (ps.isColor && ps.rgbaSlices && x.sd.rgbaSlices) {
                for (let k = 0; k < ps.rgbaSlices.length; k++) {
                  if (fillSkeletonRgbaSlice(x.sd.rgbaSlices, hedef.start + k, ps.rgbaSlices[k]) === "incompatible") bad++;
                }
              }
              x.pending -= out.filled;
              x.filledFrames += out.filled;
              changed.add(hedef.m);
            } catch { /* tek dosya hatası kesit atlanır, sayaç pending'de kalır */ bad++; }
          }
          if (changed.size) {
            const framesDone = made.reduce((a, x) => a + x.filledFrames, 0);
            setProgress({ count: framesDone, total: totalFrames });
            setLoaded((prev) => prev.map((seri) => {
              const m = made.findIndex((x) => x.sd.id === seri.id);
              return m >= 0 ? { ...seri, lazyPending: made[m].pending } : seri;
            }));
          }
        },
      });
      if (res.aborted || importRef.current !== controller) return;
      setLoaded((prev) => prev.map((seri) => {
        const m = made.findIndex((x) => x.sd.id === seri.id);
        return m >= 0 ? { ...seri, lazyPending: made[m].pending } : seri;
      }));
      const kalan = made.reduce((a, x) => a + x.pending, 0);
      if (kalan > 0) toast(`${kalan} kesit indirilip doldurulamadı${bad ? ` (${bad} uyumsuz kesit)` : ""}; eksik kesitler siyah kalır, analiz/dışa aktarım kilitlidir. Çalışmayı yeniden açmayı deneyin.`, 9000);
      else toast(made.length > 1 ? `${made.length} seri tamamen yüklendi.` : "Çalışma tamamen yüklendi.", 4000);
      return;
      } catch (skelErr) {
        console.warn("[lazy] iskelet yolu başarısız, eski yola düşülüyor:", skelErr);
        // İskelet serileri ekrana açıldıysa eski yolun serileriyle çift kayıt oluşmasın
        if (openedIds.length) setLoaded((prev) => prev.filter((x) => !openedIds.includes(x.id)));
        toast("Hızlı açılış kurulamadı (örn. QIDO'da Rows/Columns yok) — kademeli tam yükleme kullanılıyor.", 5000);
        return await openPacsLegacy(s);
      }
    } catch (e) {
      if (!signal.aborted) toast(e instanceof Error ? e.message : "PACS hatası", 8000);
    } finally {
      if (importRef.current === controller) { importRef.current = null; setProgress(null); }
    }
  };

  const download = (blob: Blob, name: string) => {
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
  };
  const exportPng = () => {
    if (lazyGate("PNG kaydedilemez")) return;
    if (!series || !isImageSeries) { toast("PNG dışa aktarmak için bir görüntü serisi seçin. PDF/SR/EKG bu işlemde görüntü kesiti değildir."); return; }
    try {
      const canvas = renderSlice(series, slice, wl, ww, invert, 2048);
      setPngImage({ dataUrl: canvas.toDataURL("image/png"), filename: `kesit-${slice + 1}.png`, sliceLabel: `${series.modality} · ${series.description} · Kesit ${slice + 1}/${series.slices.length}` });
    } catch (e) { toast(`PNG hazırlanamadı: ${e instanceof Error ? e.message : "görüntü hatası"}`); }
  };
  // a-stroke: PACS lazy seride eksik kareleri tam indirip iskeletlere yazmak.
  // Başarı yalnız TÜM kareler dolarsa true; kısmi dolgu eğri üretimine yetmez
  // (panel mevcut diziyi yeniden okur, zaman dizisi de bu sırada dolar).
  const ensureCtpSeriesFilled = useCallback(async (): Promise<boolean> => {
    const sd = series;
    if (!sd) return false;
    if (!sd.lazyPending) return true;
    if (sd.slices.length > 256 || !sd.sopUids?.length || !sd.studyUid || !sd.seriesUid) return false;
    const sopUids = sd.sopUids;
    const times: (number | null)[] = new Array(sd.slices.length).fill(null);
    sd.acquisitionTimesSec?.forEach((t, i) => { if (i < times.length) times[i] = t; });
    let filledTotal = 0;
    for (const sop of new Set(sopUids)) {
      try {
        const r = await apiFetch(`/api/pacs/instance?${new URLSearchParams({ studyUid: sd.studyUid, seriesUid: sd.seriesUid, sopUid: sop })}`);
        if (!r.ok) continue;
        const f = new File([await r.blob()], `${sop}.dcm`);
        const parsed = await loadMedicalFiles([f]);
        const ps = parsed[0];
        if (!ps) continue;
        const start = sopUids.indexOf(sop);
        const out = fillSkeletonFrames(sd.slices, start, ps.slices);
        filledTotal += out.filled;
        ps.acquisitionTimesSec?.forEach((t, k) => {
          const idx = start + k;
          if (idx < times.length && t !== null) times[idx] = t;
        });
      } catch { /* tek örnek hatası: kalanlarla devam; sonuç eksikse false döner */ }
    }
    const remaining = Math.max(0, sd.lazyPending - filledTotal);
    setLoaded((prev) => prev.map((s) => (s.id === sd.id ? { ...s, lazyPending: remaining, acquisitionTimesSec: times } : s)));
    return remaining === 0;
  }, [series]);

  const exportAnon = () => {
    if (lazyGate("Anonim DICOM ZIP kaydedilemez")) return;
    if (!series || !isImageSeries) { toast("Anonim DICOM dışa aktarımı için bir görüntü serisi seçin."); return; }
    if (!window.confirm("DICOM yeniden yazılacak; bazı kimlik etiketleri çıkarılır. Piksellerde ve metinde kimlik kalabilir, anonimlik doğrulanmaz. Paylaşmadan önce yetkili inceleme gerekir. Devam?")) return;
    try {
      download(new Blob([zipAnonymized(series).slice().buffer as ArrayBuffer], { type: "application/zip" }), `anonim-${series.modality}-${series.slices.length}kesit.zip`);
      toast("Anonim DICOM indirmesi istendi. Önizleme indirmeyi engellerse uygulamayı yeni sekmede açın.", 6500);
    } catch (e) { toast(`Dışa aktarma başarısız: ${e instanceof Error ? e.message : "bilinmeyen hata"}`); }
  };
  const toggleFullscreen = async () => {
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else if (document.fullscreenEnabled && document.documentElement.requestFullscreen) await document.documentElement.requestFullscreen();
      else toast("Bu önizleme tam ekran izni vermiyor. Uygulamayı yeni sekmede açabilirsiniz.");
    } catch { toast("Tarayıcı tam ekran iznini engelledi. Yeni sekmede tekrar deneyebilirsiniz."); }
  };

  // ───── İkinci ekran (v-multimon) ─────
  // Ana pencere seriyi ve görünüm durumunu BroadcastChannel ile yayınlar; alıcı
  // `/ayna` penceresidir. Veri sunucuya gitmez, yalnız aynı kökenli pencereler görür.
  const mirrorChRef = useRef<BroadcastChannel | null>(null);
  /** Son gönderilen kesidin anahtarı (`seri|kesit|lazyPending`) — aynı kesit iki kez gitmesin. */
  const mirrorSliceRef = useRef<string>("");
  const [mirrorOn, setMirrorOn] = useState(false);

  /**
   * Yayının tam görüntüsünü gönderir: künye + görüntülenen kesit + durum.
   *
   * Tek bir yerden çağrılır (yeni abone «hello» dediğinde veya yayın/durum
   * değiştiğinde) ki ikinci pencere kaçırdığı mesajları her zaman telafi
   * edebilsin. `BroadcastChannel` geçmiş tutmadığı için bu, boş ekranın
   * (yalnız «yayın bekleniyor») tek gerçek çözümüdür.
   */
  const publishMirror = useCallback((bc: BroadcastChannel, s: SeriesData) => {
    const state: MirrorState = {
      slice, wl, ww, invert, zoom, pan,
      label: `${s.modality} · ${s.description}`,
    };
    bc.postMessage({ type: "series", series: metaOf(s), state } satisfies MirrorMessage);
    const idx = Math.max(0, Math.min(slice, s.slices.length - 1));
    const sl = s.slices[idx];
    if (sl) {
      mirrorSliceRef.current = `${s.id}|${idx}|${s.lazyPending ?? 0}`;
      bc.postMessage({
        type: "slice", index: idx, pixels: sl,
        rgba: s.isColor ? s.rgbaSlices?.[idx] : undefined,
      } satisfies MirrorMessage);
    }
  }, [slice, wl, ww, invert, zoom, pan]);

  const toggleMirror = () => {
    if (mirrorChRef.current) {
      mirrorChRef.current.postMessage({ type: "bye" } satisfies MirrorMessage);
      mirrorChRef.current.close();
      mirrorChRef.current = null;
      setMirrorOn(false);
      toast("İkinci ekran yayını durduruldu.");
      return;
    }
    const guard = canMirror(series);
    if (!guard.ok) { toast(guard.reason ?? "Yayın yapılamıyor."); return; }
    if (typeof BroadcastChannel === "undefined") { toast("Bu tarayıcı çoklu pencere yayınını desteklemiyor."); return; }
    const bc = new BroadcastChannel(MIRROR_CHANNEL);
    // Alıcı açıldığında «hello» der; geçmiş mesaj olmadığı için tam durumu
    // yeniden gönderiyoruz. Güncel seri/durum `mirrorRespondRef` üzerinden
    // okunur (kapak bayatlamaz: kesit değişince de doğru cevap gider).
    bc.onmessage = (ev: MessageEvent) => {
      const m = readMirrorMessage(ev.data);
      if (m?.type !== "hello") return;
      mirrorRespondRef.current();
    };
    mirrorChRef.current = bc;
    setMirrorOn(true);
    // basePath farkındalıklı adres: GitHub Pages demosunda `/ArenaViewer/ayna/`
    // (ham "/ayna" orada 404 verir).
    const w = window.open(MIRROR_URL, "atikviewer-mirror", "width=1280,height=900");
    if (!w) {
      // Açılır pencere engellendi: doğru adresi bildir (ana çalışma kaybolmasın).
      toast(`Tarayıcı açılır pencereyi engelledi. Adresi yeni sekmede açın: ${MIRROR_URL}`, 9000);
    } else {
      toast("İkinci ekran açıldı — pencereyi başka bir monitöre sürükleyebilirsiniz.", 6000);
    }
  };

  /** «hello» yanıtı: her zaman EN GÜNCEL seri/durumu gönderir. */
  const mirrorRespondRef = useRef<() => void>(() => {});
  useEffect(() => {
    mirrorRespondRef.current = () => {
      const bc = mirrorChRef.current;
      if (!bc || !series || !canMirror(series).ok) return;
      publishMirror(bc, series);
    };
  }, [series, publishMirror]);

  // Künye: seri değişince (ve yayın açılınca) pikselsiz künye gider.
  useEffect(() => {
    const bc = mirrorChRef.current;
    if (!bc || !mirrorOn || !series) return;
    const guard = canMirror(series);
    if (!guard.ok) {
      void (async () => { if (guard.reason) toast(guard.reason, 7000); })();
      return;
    }
    const state: MirrorState = { slice, wl, ww, invert, zoom, pan, label: `${series.modality} · ${series.description}` };
    bc.postMessage({ type: "series", series: metaOf(series), state } satisfies MirrorMessage);
    // Kesit pikselleri ayrı efektten gider (aynı karede iki kez gönderilmesin).
  }, [series, mirrorOn, wl, ww, zoom, pan, slice, invert, toast]);

  // Kesit değişince yalnız o kesidin pikselleri gider (tüm seri değil).
  useEffect(() => {
    const bc = mirrorChRef.current;
    if (!bc || !mirrorOn || !series) return;
    const idx = Math.max(0, Math.min(slice, series.slices.length - 1));
    const key = `${series.id}|${idx}|${series.lazyPending ?? 0}`;
    if (mirrorSliceRef.current === key) return;
    const sl = series.slices[idx];
    if (!sl) return;
    mirrorSliceRef.current = key;
    bc.postMessage({
      type: "slice", index: idx, pixels: sl,
      rgba: series.isColor ? series.rgbaSlices?.[idx] : undefined,
    } satisfies MirrorMessage);
  }, [slice, series, mirrorOn]);

  // Görünüm değişimleri: yalnız küçük durum nesnesi gider.
  useEffect(() => {
    const bc = mirrorChRef.current;
    if (!bc || !mirrorOn) return;
    const state: MirrorState = {
      slice, wl, ww, invert, zoom, pan,
      label: series ? `${series.modality} · ${series.description}` : undefined,
    };
    bc.postMessage({ type: "state", state } satisfies MirrorMessage);
  }, [slice, wl, ww, invert, zoom, pan, mirrorOn, series]);

  useEffect(() => () => { mirrorChRef.current?.close(); }, []);

  // ───── AI Analizi ─────
  /**
   * bbox'lı yüksek öncelikli bulguları (derin AI dahil) anahtar kesit önerisine
   * dönüştürür: kesit render edilir, kutu renkli çizilir, üst sınır korunur.
   */
  const suggestKeyImages = (s: SeriesData, findings: Finding[]) => {
    try {
      const sevRank: Record<string, number> = { kritik: 4, yuksek: 3, orta: 2, dusuk: 1, normal: 0 };
      const candidates = findings
        .filter((f) => f.category !== "Sistem" && f.category !== "ROI" && f.bbox)
        .sort((a, b) => (sevRank[b.severity] ?? 0) - (sevRank[a.severity] ?? 0))
        .slice(0, 4);
    // Bulgu kesitleri yazdırmada küçük görseliyle görünecek: manuel yıldızlar dolu
    // olsa bile bbox'lı bulgular için anahtar kesit eklenir (sert üst sınır 8 = KI_MAX).
    const toAdd = candidates
      .filter((f) => !keyImages.some((k) => k.slice === f.sliceIndex))
      .slice(0, Math.max(0, 8 - keyImages.length));
      for (const f of toAdd) {
        try {
          const base = renderSlice(s, f.sliceIndex, s.defaultWL, s.defaultWW, false, 640);
          const W = base.width; const H = base.height;
          const comp = document.createElement("canvas"); comp.width = W; comp.height = H;
          const ctx = comp.getContext("2d"); if (!ctx) continue;
          ctx.drawImage(base, 0, 0, W, H);
          const SEV_COLOR: Record<string, string> = { kritik: "#ff3366", yuksek: "#ff6b6b", orta: "#ffd93d", dusuk: "#4cc9f0", normal: "#38b000" };
          const box = f.sliceBoxes?.[f.sliceIndex] ?? f.bbox;
          if (box) {
            ctx.save(); ctx.strokeStyle = SEV_COLOR[f.severity] || "#ff3366"; ctx.lineWidth = 2.5; ctx.strokeRect(box.x*W, box.y*H, box.w*W, box.h*H);
            ctx.fillStyle = "rgba(5,8,12,0.9)"; const txt = `[K${f.keySliceNumber}] ${f.label.slice(0,40)}`;
            ctx.font = "bold 10px ui-monospace, monospace"; const tw = ctx.measureText(txt).width;
            ctx.fillRect(box.x*W, box.y*H-16, tw+10, 14); ctx.fillStyle = SEV_COLOR[f.severity]||"#ff3366"; ctx.fillText(txt, box.x*W+5, box.y*H-6); ctx.restore();
          }
          const dataUrl = comp.toDataURL("image/jpeg", 0.9);
          setKeyImages((k) => [...k, { id: uid(), slice: f.sliceIndex, note: f.label.slice(0,30), dataUrl }].sort((a,b)=>a.slice-b.slice));
        } catch { /* tek kesit hatası ana akışı bozmasın */ }
      }
      if (toAdd.length > 0) toast(`${toAdd.length} anahtar kesit otomatik önerildi`, 2500);
    } catch { /* öneri hatası analiz sonucunu bozmasın */ }
  };

  const startAnalysis = async () => {
    if (lazyGate("AI analizi yapılamaz")) return;
    if (!series || !isImageSeries) { toast("Belge/EKG için piksel analizi yapılamaz; önce bir görüntü serisi seçin."); return; }
    const s = series;
    const run = ++runRef.current;
    const N = s.slices.length;
    setStatus("infer"); setAnalysis(null); setRevealed(new Set()); setLiveFindings([]); setMasks(null); setHeats(null); setCxr(null); setShadowHidden(0); setEngineNotes([]);
    setActiveFinding(null); setFeed([]); setCine(false);
    setScan({ active: false, sliceProgress: 0, scannedSlices: 0, totalSlices: N, phaseLabel: "Hazırlanıyor" });
    pushFeed(`Oturum: ${s.modality} · ${s.description} · ${N} kesit`);
    void ensureStudy(s);

    const proto = resolveProtocol(s, protocol);
    const pace = Math.max(25, Math.min(140, 4200 / N));
    let engine: EngineKind = "no-model";
    let findings: Finding[] = [];
    let maskMap: OverlayData["masks"] = new Map();
    let review: ImageReview | undefined;
    let notes: string[] = [];
    const frameName = ["US", "XA", "RF", "XC"].includes(s.modality.toUpperCase()) ? "Kare" : "Kesit";

    const sweep = async (k: number) => {
      const t0 = performance.now();
      while (runRef.current === run) {
        const p = Math.min(1, (performance.now() - t0) / pace);
        setScan({ active: true, sliceProgress: p, scannedSlices: k, totalSlices: N, phaseLabel: `${frameName} ${k + 1}/${N} inceleniyor` });
        if (p >= 1) break;
        await new Promise((r) => requestAnimationFrame(r));
      }
    };

    try {
      const cxrAllowed = protocol !== "none" && protocol !== "review" && cxrEligible(s) === null;
      if (proto === "none") {
        pushFeed("Otomatik inceleme kapalı (seçiminiz). Görüntüleri radyolog değerlendirmelidir.", "info");
      } else if (cxrAllowed) {
        // Direkt grafi: yerel derin CXR modeli. Kare bazlı ölçüm (image-review) bunun
        // YERİNE geçer; sonuç model bulgularıdır ve raporlaştırılır.
        engine = "cxr-model";
        pushFeed(
          `CXR: ${s.modality} serisi yerel derin modele gönderilecek (Medical_X DenseNet121 · Apache-2.0 · ücretsiz · hasta verisi dışarı çıkmaz). ` +
          `${N > 1 ? `Çok kareli seri: yalnızca temsilci kare değerlendirilir (${N} kare).` : "Tek kare."}`,
          "info",
        );
      } else if (proto === "image-review") {
        engine = "image-review";
        pushFeed(`${s.modality} için ${N} ${frameName.toLowerCase()} gerçek piksel verisinden ölçülecek; klinik tanı/triyaj değildir.`, "info");
        setStatus("scanning");
        const out = await runImageReview(s, {
          aborted: () => runRef.current !== run,
          onSlice: async (k) => { setSlice(k); await sweep(k); },
        });
        if (!out || runRef.current !== run) return;
        review = out.review;
        findings = out.findings;
        notes = out.notes;
      } else if (s.lesions.length > 0 && protocol === "auto") {
        engine = "simulated-sample";
        pushFeed("DEMO: Bulgu etiketleri önceden tanımlıdır; şimdi her karede gerçek piksel ölçümü yapılıyor.", "warn");
        setStatus("scanning");
        const out = await runImageReview(s, {
          aborted: () => runRef.current !== run,
          onSlice: async (k) => { setSlice(k); await sweep(k); },
        });
        if (!out || runRef.current !== run) return;
        review = out.review;
        notes = out.notes;
        findings = s.lesions.map((l, i) => lesionToFinding(l, i, s));
      } else {
        engine = "cv-heuristic";
        pushFeed(`BT protokolü: ${proto === "ct-head" ? "beyin — kanama adayı" : "toraks — nodül adayı"} (kural tabanlı, klinik doğrulama yok).`);
        setStatus("scanning");
        const out = await runEngine(s, proto, {
          aborted: () => runRef.current !== run,
          onSlice: async (k) => { setSlice(k); await sweep(k); },
        });
        if (!out || runRef.current !== run) return;
        findings = out.findings; maskMap = out.masks; notes = out.notes;
      }
    } catch (error) {
      if (runRef.current !== run) return;
      pushFeed(`Görüntü incelemesi başarısız: ${error instanceof Error ? error.message : "işlem hatası"}`, "warn");
      setStatus("idle"); setScan(null);
      return;
    }

    if (runRef.current !== run) return;

    // ───── Derin AI: yerel MONAI nodül modeli ile gerçek HU hacmi çıkarımı (ücretsiz, yerel) ─────
    let deepOut: DeepScanOutput | null = null;
    const deepProto = proto === "ct-chest" || proto === "ct-head" ? proto : null;
    if (deepProto && runRef.current === run) {
      const reason = deepScanEligible(s);
      if (reason) {
        pushFeed(`Derin AI (${deepProto === "ct-head" ? "beyin kanama" : "nodül"} modeli) atlandı: ${reason}.`, "warn");
      } else {
        setScan({ active: true, sliceProgress: 1, scannedSlices: N, totalSlices: N, phaseLabel: "Derin AI çıkarımı (yerel model)" });
        pushFeed(
          deepProto === "ct-head"
            ? `🧠 Derin AI: ${N} kesitlik HU hacmi yerel beyin modeline gönderiliyor (ct-head-hemorrhage-detection · yerel çıkarım · ücretsiz · CPU birkaç dakika sürebilir)…`
            : `🧠 Derin AI: ${N} kesitlik HU hacmi yerel modele gönderiliyor (MONAI lung_nodule_ct_detection · yerel çıkarım · ücretsiz)…`
        );
        try {
          deepOut = await deepScan(s, undefined, deepProto);
          if (runRef.current !== run) return;
          const noun = deepProto === "ct-head" ? "kanama adayı" : "nodül adayı";
          pushFeed(
            deepOut.findings.length > 0
              ? `✓ Derin AI tamamlandı: ${deepOut.elapsedMs} ms · ${deepOut.findings.length} ${noun} bulundu (model skoru eşiği ≥ %${Math.round((deepOut.scoreThresh || 0.3) * 100)})`
              : `✓ Derin AI tamamlandı: ${deepOut.elapsedMs} ms · model bu seride ${noun} işaretlemedi (bu, normal olduğu anlamına gelmez)`,
            "done"
          );
        } catch (e) {
          if (runRef.current !== run) return;
          pushFeed(`Derin AI çalıştırılamadı: ${e instanceof Error ? e.message : "hata"} — kural tabanlı adaylar korunuyor.`, "warn");
        }
      }
    }
    // ───── Derin AI: akciğer grafisi (CXR) sınıflandırma + ısı haritası ─────
    if (engine === "cxr-model" && runRef.current === run) {
      setScan({ active: true, sliceProgress: 1, scannedSlices: N, totalSlices: N, phaseLabel: "CXR derin sınıflandırma (yerel model)" });
      pushFeed(`🩻 Derin AI: grafi yerel CXR modeline gönderiliyor (Medical_X DenseNet121 · yerel ONNX · ücretsiz)…`);
      try {
        const res = await cxrScan(s);
        if (runRef.current !== run) return;
        findings = cxrResultsToFindings(res, s);
        // Bulgu id'leri cxrResultsToFindings ile birebir aynı sırada üretilir:
        // pozitif sınıflar prob'a göre azalan ve ilk 8 ile sınırlıdır.
        const positiveSorted = [...res.scores]
          .filter((c) => Number(c.prob) >= CXR_CLASSES[c.index]?.threshold)
          .sort((a, b) => b.prob - a.prob)
          .slice(0, 8);
        const heatMap = new Map<string, HeatData>();
        positiveSorted.forEach((c, i) => {
          const h = res.heats.find((hh) => hh.index === c.index);
          if (h) heatMap.set(`cx${i + 1}`, decodeCxrHeat(h));
        });
        setHeats(heatMap);
        setCxr(res);
        const pos = res.scores.filter((c) => c.positive);
        pushFeed(
          pos.length
            ? `✓ CXR modeli tamamlandı: ${res.elapsedMs} ms · ${pos.length} aday bulgu (${pos.map((c) => `${c.labelTr} %${Math.round(c.prob * 100)}`).join(", ")})`
            : `✓ CXR modeli tamamlandı: ${res.elapsedMs} ms · hiçbir sınıf eşiği geçmedi (bu, normal olduğu anlamına gelmez)`,
          "done",
        );
        for (const f of findings) pushFeed(`🩻 [${f.sliceRangeStr}] ${f.label} — ${f.densityOrSignal}`, "finding");
        if (heatMap.size === 0) pushFeed("Isı haritası üretilmedi (pozitif sınıf yok).", "warn");
      } catch (e) {
        if (runRef.current !== run) return;
        pushFeed(`CXR modeli çalıştırılamadı: ${e instanceof Error ? e.message : "hata"} — görüntüler radyolog tarafından değerlendirilmelidir.`, "warn");
      }
    }

    if (runRef.current !== run) return;
    if (deepOut && deepOut.findings.length > 0) {
      const merged = mergeDeepFindings(findings, deepOut.findings);
      findings = merged.findings;
      for (const id of merged.dropped) maskMap.delete(id);
      for (const f of deepOut.findings) pushFeed(`🧠 [${f.sliceRangeStr}] ${f.label} — skor %${Math.round(f.confidence * 100)}, çap ${f.sizeMmStr}`, "finding");
    }

    const stat = [...annotations].reverse().find((a) => a.stats);
    let result: AnalysisResult;
    try {
      const res = await apiFetch("/api/analyze", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          studyUid: s.studyUid, engine, aiTask: engine, findings, review, clinicalNote,
          meta: { modality: s.modality, bodyPart: s.bodyPart, seriesDescription: s.description, sliceCount: N, sliceThickness: s.sliceThickness },
          roi: stat?.stats ? { mean: stat.stats.mean, std: stat.stats.std, slice: stat.slice } : null,
        }),
      });
      if (!res.ok) throw new Error(((await res.json()) as { error?: string }).error ?? "analiz başarısız");
      result = (await res.json()) as AnalysisResult;
    } catch (e) {
      pushFeed(`Sunucu analizi başarısız: ${e instanceof Error ? e.message : "hata"}`, "warn");
      setStatus("idle"); setScan(null);
      return;
    }
    if (runRef.current !== run) return;

    if (deepOut && deepOut.findings.length > 0) {
      result = {
        ...result,
        model: `${result.model} + ${deepProto === "ct-head" ? "ct-head-hemorrhage-detection" : "MONAI lung_nodule_ct_detection"} (yerel, ücretsiz)`,
        modelCard: deepProto === "ct-head" ? DEEP_BRAIN_MODEL_CARD : DEEP_MODEL_CARD,
      };
    }

    // ── Gölge mod: doğrulanmamış AI adayları rapora girmez, yalnızca kayda alınır. ──
    // Bulguların kendileri diske/sunucuya gönderilmez; yalnızca etiket/şiddet/skor özeti.
    const shadowActive = shadowModeEnabled();
    if (shadowActive) {
      const { report, hidden } = splitFindings(result.findings, true);
      if (hidden.length > 0) {
        setShadowHidden((n) => n + hidden.length);
        try {
          const rec = toShadowRecord(engine || "unknown", result.model, s.studyUid, s.modality, hidden);
          await apiFetch("/api/shadow", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(rec),
          });
        } catch {
          /* kayıt hatası akışı durdurmaz */
        }
        pushFeed(`◑ GÖLGE MOD: ${hidden.length} yapay zeka adayı rapora GİRMEDİ; yalnızca değerlendirme için kaydedildi.`, "info");
        notes.push(`Gölge mod açık: AI adayları rapora işlenmedi (${hidden.length}). Model henüz doğrulanmadığı için ekran/rapor AI bulgusu göstermez.`);
        result = { ...result, findings: report };
      }
    }

    setLiveFindings(result.findings); setMasks(maskMap); setRevealed(new Set(result.findings.map((f) => f.id)));
    setAnalysis(result); setEngineNotes(notes); setStatus("done");
    // a-modelops: sunucunun kayıt defterinden atadığı sürüm (kanarya izi).
    if (result.serving) {
      pushFeed(`🧩 Hizmet veren model: ${result.serving.name} ${result.serving.version} · trafik %${Math.round(result.serving.trafficPercent)} · kova ${result.serving.bucket} (atama sunucuda, deterministik)`, "info");
    } else if (result.servingNote) {
      pushFeed(`🧩 Model ataması: ${result.servingNote}`, "info");
    }
    setScan({ active: false, sliceProgress: 1, scannedSlices: N, totalSlices: N, phaseLabel: "Tamamlandı" });
    if (engine === "image-review" && result.review) {
      for (const index of result.review.keyFrames) {
        const metric = result.review.frames[index];
        pushFeed(`📊 ${frameName} ${index + 1}/${N}: ${result.review.mode === "color" ? `renkli alan %${metric.colorCoverage ?? 0} (kırmızı %${metric.redCoverage ?? 0}, mavi %${metric.blueCoverage ?? 0})` : `ortalama ${metric.mean}, kontrast ${metric.contrast}, kare farkı %${metric.changeFromPrevious}`}`, "info");
      }
      pushFeed(`✓ ${N} ${frameName.toLowerCase()} piksellerden ölçüldü · hastalık tanısı/acil klinik triyaj yapılmadı.`, "done");
    } else {
      for (const f of result.findings) if (f.category !== "Sistem" && f.category !== "ROI") pushFeed(`⚑ [Kesit ${f.keySliceNumber}/${N}] ${f.label} — ${f.densityOrSignal}, ${f.sizeMmStr}`, "finding");
      pushFeed(`✓ ${N} kesit işlendi · ${result.findings.filter((f) => f.category !== "Sistem" && f.category !== "ROI").length} aday odak · triyaj: ${result.triage.level}`, "done");
      if (result.triage.score > 0.8) pushFeed("⚠ Kritik aday odak: bildirim oluşturuldu (zil simgesi).", "warn");
      // Masaüstü bildirimi (a-notify): izin önce sorulur; izin yoksa sessizce geçilir.
      const crit = result.findings.find((f) => f.severity === "kritik" || f.severity === "yuksek");
      if (crit) void notifyCriticalFinding({ label: crit.label, location: crit.anatomicalLocation, detail: crit.densityOrSignal, studyUid: s.studyUid });
    }
    setActiveReport(buildReport(result));
    const top = result.findings.find((f) => f.category !== "Sistem" && f.category !== "ROI");
    if (top) { setSlice(top.sliceIndex); setActiveFinding(top.id); }
    // Otomatik anahtar kesit önerisi: bbox'lı, yüksek öncelikli bulgular (derin AI dahil)
    if (engine !== "image-review") suggestKeyImages(s, result.findings);
    void refreshContext();
  };

  /** Tüm yüklenen görüntü serilerini birlikte AI ile analiz eder (çoklu-görüntü akışı). */
  const startAnalysisAll = useCallback(async () => {
    if (lazyGate("Toplu AI analizi yapılamaz")) return;
    const imageSeries = loaded.filter((s) => !(s.specialType && s.specialType !== "image") && !s.lazyPending);
    if (imageSeries.length === 0) { toast(loaded.length ? "Kesitleri inen analiz edilebilir seri yok — indirme sürüyor olabilir." : "Analiz edilebilir görüntü serisi yok."); return; }
    if (imageSeries.length === 1) { await startAnalysis(); return; }
    toast(`Tüm seriler birlikte analiz ediliyor (${imageSeries.length} seri)...`, 3000);
    try {
      setStatus("infer");
      let result: AnalysisResult;
      if (process.env.NEXT_PUBLIC_STATIC_DEMO === "true") {
        // Statik web (GitHub Pages): sunucu yok — birleşik analiz tarayıcıda GERÇEK
        // kural tabanlı AI ile çalışır (temsili/uydurma sonuç değil, gerçek piksel verisi).
        pushFeed(`Statik web: ${imageSeries.length} seri tarayıcıda kural tabanlı AI ile taranıyor…`, "info");
        const merged: Finding[] = [];
        let ctSeries = 0;
        for (const ms of imageSeries) {
          const mp = resolveProtocol(ms, "auto");
          if (mp === "ct-head" || mp === "ct-chest") {
            ctSeries++;
            pushFeed(`BT protokolü (${mp === "ct-head" ? "beyin — kanama adayı" : "toraks — nodül adayı"}): ${ms.description} · ${ms.slices.length} kesit…`);
            const out = await runEngine(ms, mp, { aborted: () => false, onSlice: async () => {} });
            if (!out) continue;
            for (const f of out.findings) {
              merged.push({ ...f, id: `ms-${merged.length}-${f.id}`, detail: `[${ms.modality} · ${ms.description}] ${f.detail}` });
            }
          } else {
            // BT olmayan seri: dedektör uygulanamaz — uydurma bulgu üretme, dürüst sistem notu bırak.
            merged.push({
              id: `ms-sys-${merged.length}`,
              sliceIndex: 0, sliceStart: 0, sliceEnd: ms.slices.length - 1, keySliceNumber: 1,
              sliceRangeStr: ms.slices.length > 1 ? `Kesit 1 – ${ms.slices.length}` : "Kesit 1",
              anatomicalLocation: "—", densityOrSignal: "—", sizeMmStr: "—", bbox: null,
              label: `${ms.modality} serisi değerlendirildi`,
              detail: "Kural tabanlı BT dedektörü yalnızca BT protokollerinde çalışır; bu seri için otomatik aday işaretleme yapılmadı. Görüntüler radyolog tarafından değerlendirilmelidir.",
              category: "Sistem", severity: "normal", confidence: 0, confidenceKind: "none", source: "cv-heuristic",
            } as Finding);
          }
        }
        pushFeed(`✓ ${imageSeries.length} seri tarandı · ${merged.filter((f) => f.category !== "Sistem").length} aday odak (tarayıcıda, gerçek piksel verisi)`, "done");
        const staticMeta = {
          modality: imageSeries[0].modality,
          bodyPart: imageSeries[0].bodyPart,
          seriesDescription: `${imageSeries.length} seri birlikte değerlendirildi (${ctSeries} BT)`,
          sliceCount: imageSeries.reduce((n, x) => n + x.slices.length, 0),
          sliceThickness: imageSeries[0].sliceThickness,
        };
        const sres = await apiFetch("/api/analyze", {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            studyUid: series?.studyUid || imageSeries[0].studyUid,
            engine: "cv-heuristic", aiTask: "cv-heuristic", findings: merged, clinicalNote, meta: staticMeta,
          }),
        });
        if (!sres.ok) throw new Error(((await sres.json()) as { error?: string }).error || "Birleşik analiz başarısız");
        result = (await sres.json()) as AnalysisResult;
      } else {
        const seriesPayload = imageSeries.map((s) => {
          const reps: string[] = [];
          try {
            const mid = Math.floor(s.slices.length / 2);
            reps.push(renderSlice(s, mid, s.defaultWL, s.defaultWW, false, 512).toDataURL("image/jpeg", 0.7));
            if (s.slices.length > 1) reps.push(renderSlice(s, Math.floor(s.slices.length / 4), s.defaultWL, s.defaultWW, false, 512).toDataURL("image/jpeg", 0.7));
          } catch { /* kare render edilemezse o seri temsili görselsiz gönderilir */ }
          return {
            seriesUid: s.seriesUid,
            modality: s.modality,
            description: s.description,
            bodyPart: s.bodyPart,
            sliceCount: s.slices.length,
            representativeImages: reps,
          };
        });
        const rep = await apiFetch("/api/multi-analyze", {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            studyUid: series?.studyUid || imageSeries[0].studyUid,
            clinicalNote,
            series: seriesPayload,
          }),
        });
        if (!rep.ok) throw new Error(((await rep.json()) as { error?: string }).error || "Birleşik analiz başarısız");
        result = (await rep.json()) as AnalysisResult;
      }

      // ───── Derin AI: uygun BT serilerinde yerel MONAI nodül çıkarımı (ücretsiz, yerel) ─────
      let mergedFindings = result.findings;
      let deepRan = false;
      let deepSeries: SeriesData | null = null;
      const deepAdded: Finding[] = [];
      const eligible = imageSeries
        .map((s) => ({ s, p: resolveProtocol(s, "auto") }))
        .filter((e) => (e.p === "ct-chest" || e.p === "ct-head") && !deepScanEligible(e.s))
        .slice(0, 3); // en fazla 3 seri (süre sınırı)
      for (const { s: ds, p: dpRaw } of eligible) {
        if (dpRaw !== "ct-chest" && dpRaw !== "ct-head") continue;
        const dp = dpRaw;
        setScan({ active: true, sliceProgress: 1, scannedSlices: ds.slices.length, totalSlices: ds.slices.length, phaseLabel: "Derin AI çıkarımı (yerel model)" });
        pushFeed(`🧠 Derin AI (birleşik): ${ds.description} · ${ds.slices.length} kesit yerel modele gönderiliyor (${dp === "ct-head" ? "beyin kanama modeli" : "MONAI"} · ücretsiz)…`);
        try {
          const out = await deepScan(ds, undefined, dp);
          const m = mergeDeepFindings(mergedFindings, out.findings);
          mergedFindings = m.findings;
          deepRan = true;
          deepSeries = ds;
          for (const f of out.findings) {
            if (m.findings.some((x) => x.id === f.id)) deepAdded.push(f);
            pushFeed(`🧠 [${f.sliceRangeStr}] ${f.label} — skor %${Math.round(f.confidence * 100)}, çap ${f.sizeMmStr}`, "finding");
          }
          pushFeed(`✓ Derin AI tamamlandı: ${out.elapsedMs} ms · ${out.findings.length} aday (hekim onayı bekliyor)`, "done");
        } catch (e) {
          pushFeed(`Derin AI çalıştırılamadı: ${e instanceof Error ? e.message : "hata"} — kural tabanlı adaylar korunuyor.`, "warn");
        }
      }
      const brainUsed = deepSeries !== null && resolveProtocol(deepSeries, "auto") === "ct-head";
      const finalResult: AnalysisResult = deepRan
        ? {
            ...result,
            findings: mergedFindings,
            model: `${result.model} + ${brainUsed ? "ct-head-hemorrhage-detection" : "MONAI lung_nodule_ct_detection"} (yerel, ücretsiz)`,
            modelCard: brainUsed ? DEEP_BRAIN_MODEL_CARD : DEEP_MODEL_CARD,
          }
        : result;

      // Derin AI bulguları bu akışta yalnızca istemciye ekleniyordu; sunucu bunları
      // görmediği için kritik bildirim/webhook, triyaj güncellemesi ve denetim kaydı
      // kaçırılıyordu (tek seri akışı derin bulguları /api/analyze'e gönderiyor).
      // Birleşik sonucu bir kez daha /api/analyze'e gönderip bu farkı kapatıyoruz.
      if (
        deepRan &&
        deepAdded.length > 0 &&
        process.env.NEXT_PUBLIC_STATIC_DEMO !== "true" &&
        imageSeries.length > 0
      ) {
        try {
          await apiFetch("/api/analyze", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              studyUid: series?.studyUid || imageSeries[0].studyUid,
              engine: "cv-heuristic",
              aiTask: "cv-heuristic",
              findings: finalResult.findings,
              clinicalNote,
              meta: {
                modality: "MULTI",
                bodyPart: imageSeries.map((s) => s.bodyPart).filter(Boolean).join(" / ") || "-",
                seriesDescription: `${imageSeries.length} seri birlikte değerlendirildi (derin AI dahil)`,
                sliceCount: imageSeries.reduce((n, x) => n + (x.slices.length || 0), 0) || 1,
              },
            }),
          });
        } catch {
          /* bildirim/triyaj yan etkisi zorunlu değil; görüntüleme akışı devam eder */
        }
      }

      setLiveFindings(finalResult.findings);
      setRevealed(new Set(finalResult.findings.map((f) => f.id)));
      setAnalysis(finalResult);
      setStatus("done");
      // Maske örtüsü bu motor için geçersizdir; CXR ısı haritası bulgularla birlikte
      // kalır (aynı liste besliyor). Motor değişince startAnalysis temizler.
      setMasks(null);
      setEngineNotes([]);
      setActiveReport(buildReport(finalResult));
      toast(`Birleşik analiz tamamlandı: ${finalResult.findings.length} bulgu${deepRan ? " (derin AI dahil)" : ""}`, 3000);
      // Derin AI bulguları anahtar kesitlere dönüştürülür (rapor bulgularına aktarım buildReport ile)
      if (deepSeries && deepAdded.length > 0) suggestKeyImages(deepSeries, deepAdded);
      const top = finalResult.findings.find((f) => f.category !== "Sistem" && f.category !== "ROI");
      if (top) { setSlice(top.sliceIndex); setActiveFinding(top.id); }
      void refreshContext();
    } catch (e) {
      setStatus("idle");
      toast(e instanceof Error ? e.message : "Birleşik analiz hatası");
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loaded, clinicalNote, series, refreshContext, lazyGate]);

  const measurementsText = useMemo(() => {
    const unit = series?.unit ?? "SI";
    return [...annotations].filter((a) => a.kind !== "arrow").sort((a, b) => a.slice - b.slice).map((a) => `Kesit ${a.slice + 1} · ${KIND_LABEL[a.kind]}: ${annotationSummary(a, pxMm, unit, series?.suv?.factor, suvVariantFactorsOf(series?.suv))}`).join("\n");
  }, [annotations, pxMm, series]);

  /**
   * Nodül takibindeki en yeni lezyon ölçümlerini rapor `measurementsText`ine
   * **idempotent** ekler (a-track). Tarayıcı köprüsü: NoduleTracker yazar.
   * Yalnız etiket/konum/mm taşınır; hasta kimliği rapora yazılmaz.
   */
  const lesionMeasurementsBlockFor = (patientId: string) => {
    try { return localStorage.getItem(lesionTransferKey(patientId)) ?? ""; } catch { return ""; }
  };
  const withLesionMeasurements = (text: string) =>
    series ? appendLesionMeasurements(text, lesionMeasurementsBlockFor(series.patientId)).text : text;
  /** Kavisli MPR merkez hattı ölçümlerini (bu cihazda kayıtlı) rapor ölçümlerine ekler (v-mpr). */
  const withCenterlineMeasurements = (text: string) =>
    series ? appendCenterlineMeasurements(text, centerlineMeasurementsBlock(loadCenterlineEntries(series.studyUid))).text : text;

  const buildReport = (r: AnalysisResult | null): ReportData => {
    const s = series!;
    const approvals: Record<string, FindingApprovalStatus> = {};
    for (const f of r?.findings ?? []) approvals[f.id] = f.category === "Sistem" || f.category === "ROI" ? "onaylandi" : "bekliyor";
    const engine = r?.engine ?? "no-model";
    return {
      status: "taslak", studyUid: s.studyUid, patientName: s.patientName, patientId: s.patientId, patientAge: s.patientAge, patientSex: s.patientSex,
      studyDate: s.studyDate, modality: s.modality, bodyPart: s.bodyPart, seriesDescription: s.description, institution: s.institution, sliceCount: s.slices.length,
      technique: r?.technique ?? `${s.description} serisi (${s.slices.length} kesit${s.sliceThickness ? `, ${s.sliceThickness} mm` : ""}) değerlendirildi.`,
      findingsText: r?.findingsText ?? "", impression: r?.impression ?? "", recommendation: r?.recommendation ?? "",
      clinicalInfo: clinicalNote, findings: r?.findings ?? [], findingsApproval: approvals, findingsReason: {}, findingsReasonClass: {}, engine,
      aiModel: r?.model ?? "Model bağlı değil", modelCard: JSON.stringify(r?.modelCard ?? modelCardFor("no-model")),
      triageLevel: r?.triage.level ?? "", triageScore: r?.triage.score ?? 0, approvedBy: "", doctorTitle: "", doctorRegNo: "", approvedAt: null,
      keyImageDataUrl: "", keyImages, measurementsText: withCenterlineMeasurements(withLesionMeasurements(measurementsText)), createdAt: new Date().toISOString(),
    };
  };

  const openReport = () => {
    if (!series) { toast("Rapor için önce bir seri seçin."); return; }
    if (!isImageSeries) { toast("Bu nesne belge/EKG görüntüleyicisinde açık. Yeni radyoloji raporu için bir görüntü serisi seçin."); return; }
    if (activeReport && activeReport.studyUid === series.studyUid) {
      if (activeReport.status === "taslak") setActiveReport({ ...activeReport, keyImages, measurementsText: activeReport.id ? "" : withCenterlineMeasurements(withLesionMeasurements(measurementsText)) });
    } else setActiveReport(buildReport(analysis));
    setReportOpen(true);
  };

  const openSaved = async (id: number) => {
    const r = await apiFetch(`/api/reports/${id}`);
    if (!r.ok) { alert("Rapor açılamadı"); return; }
    const { report: x } = (await r.json()) as { report: SavedReport };
    let kis: KeyImage[] = [];
    let single = x.keyImageDataUrl;
    if (single.startsWith("[")) { try { kis = JSON.parse(single) as KeyImage[]; single = kis[0]?.dataUrl ?? ""; } catch { single = ""; } }
    setActiveReport({
      id: x.id, status: x.status, version: x.version, studyUid: x.studyUid, patientName: x.patientName, patientId: x.patientId, patientAge: x.patientAge, patientSex: x.patientSex,
      studyDate: x.studyDate, modality: x.modality, bodyPart: x.bodyPart, seriesDescription: x.seriesDescription, institution: x.institution, sliceCount: 0,
      technique: x.technique, findingsText: x.findingsText, impression: x.impression, recommendation: x.recommendation, clinicalInfo: x.clinicalInfo,
      findings: x.findingsJson, findingsApproval: x.findingsApproval, findingsReason: x.findingsReason ?? {}, findingsReasonClass: x.findingsReasonClass ?? {}, findingLinks: x.findingLinks ?? [], engine: x.engine, aiModel: x.aiModel, modelCard: x.modelCard, triageLevel: x.triageLevel, triageScore: x.triageScore,
      approvedBy: x.approvedBy, doctorTitle: x.doctorTitle, doctorRegNo: x.doctorRegNo, approvedAt: x.approvedAt, contentHash: x.contentHash,
      keyImageDataUrl: single, keyImages: kis, measurementsText: "", createdAt: x.createdAt,
    });
    setReportOpen(true);
  };

  const saveReport = async (r: ReportData, action: "save" | "approve", opts?: { sendMeasurementSr?: boolean; dictation?: unknown }): Promise<SaveResult> => {
    let findingsText = r.findingsText;
    if (r.measurementsText.trim() && !findingsText.includes("ÖLÇÜMLER")) findingsText += `\n\nÖLÇÜMLER\n${r.measurementsText}`;
    // Kayıtta ilk 4 anahtar kesit saklanır; bulgu kesitleri öne alınır ki raporu
    // yeniden açtığınızda "Yazdır" çıktısında o kesitlerin küçük görseli kaybolmasın.
    const fSlices = new Set(r.findings.filter((f) => f.bbox && f.category !== "Sistem" && f.category !== "ROI").map((f) => f.sliceIndex));
    const prioritizedKi = [...r.keyImages].sort((a, b) => Number(fSlices.has(b.slice)) - Number(fSlices.has(a.slice)));
    const kiPayload = prioritizedKi.length ? JSON.stringify(prioritizedKi.slice(0, 4)) : r.keyImageDataUrl;
    let res: Response;
    try {
      res = await apiFetch("/api/reports", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          reportId: r.id, action,
          study: { studyUid: r.studyUid, patientName: r.patientName, patientId: r.patientId, patientAge: r.patientAge, patientSex: r.patientSex, studyDate: r.studyDate, institution: r.institution, modality: r.modality, bodyPart: r.bodyPart, seriesDescription: r.seriesDescription, sliceCount: r.sliceCount || 1 },
          report: { mode, clinicalInfo: r.clinicalInfo, technique: r.technique, findingsText, impression: r.impression, recommendation: r.recommendation, findingsJson: r.findings, findingsApproval: r.findingsApproval, findingsReason: r.findingsReason, findingsReasonClass: r.findingsReasonClass ?? {}, findingLinks: r.findingLinks ?? [], triageLevel: r.triageLevel, triageScore: r.triageScore, aiModel: r.aiModel, engine: r.engine, modelCard: r.modelCard, keyImageDataUrl: kiPayload, institution: r.institution, measurementsText,
            // r-dictate: dikte delili (yalnız onayda; sunucu şema dışı gövdeyi düşürür).
            ...(action === "approve" && opts?.dictation ? { dictation: opts.dictation } : {}) },
        }),
      });
    } catch { return { ok: false, error: "Sunucuya ulaşılamadı" }; }
    const d = (await res.json()) as { error?: string; reportId: number; status: "taslak" | "onaylandi"; version: number; approvedAt: string | null; approvedBy: string; doctorTitle: string; doctorRegNo: string; contentHash: string };
    if (!res.ok) return { ok: false, error: d.error };
    const data: Partial<ReportData> = { id: d.reportId, status: d.status, version: d.version, approvedAt: d.approvedAt, approvedBy: d.approvedBy, doctorTitle: d.doctorTitle, doctorRegNo: d.doctorRegNo, contentHash: d.contentHash, findingsText, measurementsText: "" };
    setActiveReport({ ...r, ...data });
    void refreshContext();
    if (action === "approve" && opts?.sendMeasurementSr) {
      // Onaydan sonra ÖLÇÜM SR'ı (TID 1500) — kullanıcı onay ekranında opt-in işaretledi.
      // Hata onayı geri almaz; yalnız bildirilir (dışa aktar menüsünden elle de yapılabilir).
      void (async () => {
        try {
          const toB64 = (u8: Uint8Array) => {
            let s = "";
            const CHUNK = 0x8000;
            for (let i = 0; i < u8.length; i += CHUNK) s += String.fromCharCode(...u8.subarray(i, i + CHUNK));
            return btoa(s);
          };
          if (!series) { toast("Onaylandı; seri açık olmadığından TID 1500 SR PACS'e gönderilmedi.", 8000); return; }
          if (!series.sopUids?.length || !series.seriesUid || !series.sopClassUid) {
            toast("Onaylandı; seride SOP Instance UID bilgisi yok — TID 1500 SR PACS'e gönderilemedi.", 8000); return;
          }
          const lm = loadCodeTable();
          const table = lm?.table ?? null;
          const measurements = annotationsToMeasurements(annotations, {
            pxMm: pxMm > 0 ? pxMm : 1,
            site: series.bodyPart ? siteCode(series.bodyPart, table) : undefined,
            series: { seriesUid: series.seriesUid, sopClassUid: series.sopClassUid, sopUids: series.sopUids },
          });
          if (!measurements.length) {
            toast("Onaylandı; sayısal ölçüm (uzunluk/elipsoid/ROI/çokgen) olmadığından TID 1500 SR gönderilmedi.", 8000); return;
          }
          const bytes = buildMeasurementReportSr({
            patientName: series.patientName, patientId: series.patientId, patientSex: series.patientSex,
            studyUid: series.studyUid, studyDate: series.studyDate, institution: series.institution,
            title: `${series.modality} ${series.bodyPart || series.description} ölçümleri`,
            measurements,
            codeTable: table,
          });
          const r2 = await apiFetch("/api/pacs/stow", {
            method: "POST", headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ kind: "sr1500", reportId: d.reportId, instances: [{ name: "TID1500.dcm", data: toB64(bytes) }] }),
          });
          const d2 = (await r2.json().catch(() => ({}))) as { stored?: number; failed?: number; pacs?: string; error?: string };
          if (r2.ok) toast(`TID 1500 ölçüm SR'ı PACS'e gönderildi — ${d2.stored ?? 1} nesne (${d2.pacs ?? "PACS"}).`, 7000);
          else toast(`Onaylandı; ancak TID 1500 SR gönderilemedi: ${d2.error ?? "hata"}. Dışa aktar menüsünden elle gönderin.`, 9000);
        } catch (e) {
          toast(`Onaylandı; TID 1500 SR gönderiminde hata: ${e instanceof Error ? e.message : String(e)}`, 9000);
        }
      })();
    }
    return { ok: true, data };
  };

  const gotoFinding = (f: Finding) => { setSlice(f.sliceIndex); setActiveFinding(f.id); };
  const addAnnotation = (a: Omit<Annotation, "id">) => { if (lazyGate("Ölçüm/anotasyon eklenemez")) return; setAnnotations((p) => [...p, { ...a, id: uid() }]); };
  // ───── PR/GSPS ölçüm içe aktarma (m-persist) ─────
  const [gspsDialog, setGspsDialog] = useState<GspsImportOutcome | null>(null);
  const importGsps = () => {
    if (!series) return;
    if (lazyGate("PR ölçümleri içe aktarılamaz")) return;
    const doc = pickPresentationState(series.gsps, series.seriesUid ?? "");
    if (!doc) {
      toast("Bu seride ölçüm taşıyan PR (sunum durumu) yok. PR dosyasını seriyle birlikte yükleyin.", 6000);
      return;
    }
    const res = gspsToAnnotations(doc, series.sopUids);
    // GSPS ROI istatistiği taşımaz: yüklü piksellerden yeniden hesapla (piksel yoksa boş kalır).
    let statsComputed = 0;
    const enriched = res.annotations.map((a) => {
      const st = statsForAnnotation(series, a as Annotation);
      if (!st) return a;
      statsComputed++;
      return { ...a, stats: st };
    });
    const { added, duplicates } = mergeGspsAnnotations(annotations, enriched);
    if (added.length > 0) setAnnotations((prev) => [...prev, ...added.map((a) => ({ ...a, id: uid() }))]);
    const notes = statsComputed > 0
      ? [...res.notes, `ROI istatistikleri ${statsComputed} ölçümde piksellerden yeniden hesaplandı.`]
      : res.notes;
    setGspsDialog({ label: doc.label, added: added.length, duplicates, ...res, notes });
    if (added.length > 0) toast(`${added.length} GSPS ölçümü çalışmaya alındı.`, 5000);
  };

  /** Anotasyonu aynı piksel konumlarıyla serinin tüm kesitlerine kopyalar (m-persist). */
  const copyAnnotationToAllSlices = (a: Annotation) => {
    if (!series || lazyGate("Anotasyon kopyalanamaz")) return;
    const clones = copyAnnotationToSlices(a, series.slices.map((_, i) => i), annotations, uid)
      .map((c) => { const st = statsForAnnotation(series, c); return st ? { ...c, stats: st } : c; });
    if (clones.length === 0) { toast("Kopyalanacak başka kesit yok (aynı ölçüm zaten her kesitte var).", 4500); return; }
    setAnnotations((prev) => [...prev, ...clones]);
    toast(`Anotasyon ${clones.length} kesite kopyalandı.`, 4500);
  };

  /** Kalibrasyon deposunu günceller ve bu cihazda kalıcı yazar. */
  const updateCalibrations = (next: Record<string, number>) => {
    setPxOverride(next);
    const persistent = writePreference(SPATIAL_CALIBRATION_KEY, next);
    if (!persistent) toast("Kalibrasyon yalnız bu oturumda geçerli; tarayıcı kalıcı depolamaya izin vermiyor.", 5000);
  };

  const calibrate = (pxLen: number) => {
    if (!series) return;
    const v = Number((window.prompt("Çizdiğiniz doğrunun gerçek uzunluğu (mm)", "10") ?? "").replace(",", "."));
    if (!v || v <= 0) return;
    const factor = calibrationMmPerPx(pxLen, v);
    if (factor === null) {
      toast("Kalibrasyon reddedildi: çizgi uzunluğu geçersiz (sıfır piksellik çizgiden ölçek kurulamaz).", 5000);
      return;
    }
    updateCalibrations({ ...pxOverride, [calibrationKeyFor(series)]: factor });
    toast(`Kalibrasyon: ${factor.toFixed(4)} mm/piksel (önceki ${effectivePxMm(series.pixelSpacing, undefined).toFixed(4)})`);
  };

  const resetCalibration = () => {
    if (!series) return;
    const key = calibrationKeyFor(series);
    if (!hasCalibration(pxOverride, key)) return;
    const next = { ...pxOverride };
    delete next[key];
    updateCalibrations(next);
    toast(`Kalibrasyon kaldırıldı; PixelSpacing (${series.pixelSpacing.toFixed(4)} mm/piksel) geçerli.`);
  };
  const savePreset = () => {
    const name = window.prompt("Pencere ön ayarı adı", `Özel ${Math.round(wl)}/${Math.round(ww)}`);
    if (!name) return;
    const next = [...presets, { name, wl, ww }];
    setPresets(next);
    const persistent = writePreference("atik_presets", next);
    toast(persistent ? "Pencere ön ayarı kaydedildi." : "Pencere ön ayarı bu sekmede kaydedildi; tarayıcı kalıcı depolamaya izin vermiyor.");
  };

  // Pencere ön ayarları tüm modalitelerde listelenir: aynı isimler MR/US grafide de
  // yardımcı olur; özel AR/Onc olayları kullanıcı kendi ayarını kaydedebilir.
  // PET serisinde SUV factor varsa hazır SUV pencereleri de listelenir (modality birimine çevrilir).
  const suvWindows = useMemo<WindowPreset[]>(() => suvPresetsForSeries(series?.suv?.factor), [series?.suv?.factor]);
  const allPresets = useMemo<WindowPreset[]>(
    () => (series ? [...CT_PRESETS, ...suvWindows, ...presets] : CT_PRESETS),
    [series, suvWindows, presets],
  );
  const overlay: OverlayData | null = masks || heats
    ? { masks: masks ?? new Map(), opacity: overlayOpacity, heats: heats ?? undefined, heatOpacity }
    : null;
  const cells = CELLS[layout];
  const refLabel = ["Panel 2", "Panel 3", "Panel 4", "Panel 5", "Panel 6"];

  // Kayıtlı temayı ilk açılışta uygula (seçicide de göster). localStorage yalnız istemcide
  // olduğu için lazy initial state kullanılır — effect içinde setState gerekmez.
  const [themeSel, setThemeSel] = useState<string>(() => {
    if (typeof window === "undefined") return "";
    try {
      const t = window.localStorage.getItem("atik-theme");
      if (t) document.documentElement.setAttribute("data-theme", t);
      return t ?? "";
    } catch { return ""; }
  });

  /** f-prefs: kurum görünüm politikası temayı kilitlediyse seçici kapalıdır. */
  const [themeLocked, setThemeLocked] = useState(false);

  // Sunucudaki tercihler (F3): yalnız açılışta; istasyonda elle değiştirilebilir.
  useEffect(() => {
    apiFetch("/api/profile/preferences").then((r) => (r.ok ? r.json() : null)).then((d: {
      prefs?: UserPrefs;
      display?: { locked?: string[]; values?: { theme?: string } };
    } | null) => {
      const p = d?.prefs;
      // f-prefs: kurum görünüm politikası — kilit her zaman kazanır, seçici kapanır.
      const locked = d?.display?.locked ?? [];
      if (locked.includes("theme")) setThemeLocked(true);
      const orgTheme = d?.display?.values?.theme;
      if (locked.includes("theme") && orgTheme) {
        setThemeSel(orgTheme);
        document.documentElement.setAttribute("data-theme", orgTheme);
        try { localStorage.setItem("atik-theme", orgTheme); } catch { /* depolama kapalı */ }
      }
      if (!p) return;
      if ((LAYOUTS as readonly string[]).includes(p.layout)) setLayout(p.layout as Layout);
      if ((WINDOW_PRESETS as readonly string[]).includes(p.defaultWindow) && p.defaultWindow !== "") setDefaultWindow(p.defaultWindow);
    }).catch(() => { /* tercih alınamazsa yerel davranış */ });
  }, []);

  // Tercih edilen pencere ön ayarı (F3): yalnızca seri anahtarı değiştiğinde,
  // otomatik protokol kapalıysa uygulanır (elle W/L daha sonra üstün kalır).
  const prefWinKey = useRef("");
  const effectiveSeriesKey = series ? seriesKey(series) : "";
  if (effectiveSeriesKey !== prefWinKey.current) {
    prefWinKey.current = effectiveSeriesKey;
    if (series && !autoLayout && defaultWindow) {
      const p = allPresets.find((x) => x.name.toLowerCase() === defaultWindow.toLowerCase());
      if (p) { setWl(p.wl); setWw(p.ww); }
    }
  }

  return (
    <div data-testid="workstation" className="relative isolate flex h-dvh w-full flex-col overflow-hidden bg-[var(--t02)] text-[var(--sl200)]" onDragOver={(e) => { e.preventDefault(); setDragging(true); }} onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragging(false); }} onDrop={onDrop}>
      {dragging && <div className="pointer-events-none absolute inset-0 z-50 flex flex-col items-center justify-center border-4 border-dashed border-cyan-400 bg-cyan-950/80 backdrop-blur-sm"><div className="text-4xl">📂</div><div className="mt-3 text-lg font-bold text-white">DICOM klasörünü / dosyaları / ZIP&apos;i bırakın</div></div>}
      {progress && (
        <div className="pointer-events-none absolute left-1/2 top-28 z-30 w-[min(420px,92vw)] -translate-x-1/2">
          <div role="status" aria-label="Dosya yükleme ilerlemesi" className="pointer-events-auto rounded-xl border border-cyan-500/40 bg-[var(--t47)]/95 p-4 shadow-2xl">
            <div className="flex items-center justify-between gap-3">
              <div className="text-sm font-bold text-[var(--ac-cyan200)]">Hasta görüntüleri okunuyor…</div>
              <button type="button" onClick={cancelImport} className="rounded border border-[var(--sl500)]/40 px-2 py-1 text-xs text-[var(--sl300)] hover:bg-white/10">Yüklemeyi iptal et</button>
            </div>
            <div className="mt-2 font-mono text-xs text-[var(--sl300)]">{progress.count} / {progress.total}</div>
            <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-[var(--t28)]"><div className="h-full bg-gradient-to-r from-cyan-400 to-emerald-400" style={{ width: `${(progress.count / Math.max(1, progress.total)) * 100}%` }} /></div>
            <p className="mt-2 text-[10px] text-[var(--sl400)]">Menüleri kullanabilirsiniz. Takılırsa yüklemeyi iptal edin.</p>
          </div>
        </div>
      )}
      {toastMsg && <div data-testid="action-feedback" role="status" aria-live="polite" className="pointer-events-none fixed bottom-9 left-1/2 z-[80] w-max max-w-[min(640px,92vw)] -translate-x-1/2 rounded-lg border border-cyan-400/40 bg-[var(--t06)]/95 px-4 py-2 text-center text-xs font-semibold leading-relaxed text-[var(--ac-cyan100)] shadow-xl">{toastMsg}</div>}

      {/* ── Üst Çubuk 1 ── */}
      <a href="#viewer-main" className="skip-link">{SKIP_LINK_LABEL}</a>
      <header aria-label="Ana işlemler" className="relative z-20 flex shrink-0 flex-wrap items-center gap-1.5 border-b border-[var(--t25)] bg-[var(--t05)] px-2 py-1.5 print:hidden">
        <div className="mr-1 flex shrink-0 items-center gap-2">
          {/* Yerel AI tarama animasyonu (GIF); next/image ek ağ katmanı sağlamaz.
              basePath (GitHub Pages) ön eki eklenmezse /icons/404 verir. */}
          {/* eslint-disable-next-line @next/next/no-img-element -- yerel animasyonlu GIF */}
          <img src={`${process.env.NEXT_PUBLIC_BASE_PATH ?? ""}/icons/ai-scan.gif`} alt="Radyoloji AI tarama animasyonu" className="h-7 w-7 rounded" />
          <div className="flex h-7 w-7 items-center justify-center rounded bg-gradient-to-br from-cyan-400 to-emerald-500 font-black text-[#06131a]">A</div>
          <span className="font-mono text-sm font-black tracking-[0.18em] text-[var(--sl100)]">ATIK<span className="text-[var(--ac-cyan400)]">VIEWER</span></span>
          <span className="rounded border border-[var(--sl700)] px-1 py-0.5 font-mono text-[8px] text-[var(--sl500)]">{APP_BUILD.split("-").slice(-1)[0]}</span>
          <a href={`/?fresh=${APP_BUILD}`} title="Arayüz paketini temiz biçimde yeniden yükle" className="rounded px-1.5 py-1 text-[10px] text-[var(--sl400)] hover:bg-white/10 hover:text-white">↻ Yenile</a>
          <select
            aria-label={t("theme.label")}
            data-help-id="tema-sec"
            disabled={themeLocked}
            title={themeLocked ? "Tema kurum politikasıyla kilitli" : undefined}
            value={themeSel}
            onChange={(e) => { const t = e.target.value; if (t) document.documentElement.setAttribute("data-theme", t); else document.documentElement.removeAttribute("data-theme"); setThemeSel(t); try { localStorage.setItem("atik-theme", t); } catch { /* depolama kapalıysa sessizce geç */ } }}
            className={`rounded-md border border-[var(--t30)] bg-[var(--t10)] px-1.5 py-1 text-[10px] text-[var(--sl300)] ${themeLocked ? "opacity-60" : ""}`}
          >
            <option value="">{t("theme.dark")}</option>
            <option value="clinic-blue">{t("theme.clinicBlue")}</option>
            <option value="slate-light">{t("theme.light")}</option>
            <option value="high-contrast">{t("theme.highContrast")}</option>
          </select>
          <LanguageMenu />
        </div>
        <FileSelectControl helpId="dosya-ac" onFiles={(files) => void processFiles(files, undefined, "dosya")} />
        <FileSelectControl directory helpId="klasor-ac" onFiles={(files) => void processFiles(files, undefined, "klasör")} />
        <Btn onClick={() => setWorklistOpen(true)} title="Çalışma listesi / PACS" data-help-id="calisma-listesi">📋 Liste</Btn>
        <Btn disabled={savingFiles} onClick={() => void saveToServer()} title="Görüntüleri şifreli olarak sunucuya kaydet" data-help-id="sunucuya-kaydet">{savingFiles ? "Kaydediliyor…" : "☁ Sunucuya kaydet"}</Btn>
        <div className="mx-1 h-6 w-px shrink-0 bg-[var(--t30)]" />

        <Btn on={showSeriesPanel} onClick={() => setShowSeriesPanel((v) => !v)} title="Seri listesini göster/gizle" data-help-id="seriler-paneli">Seriler</Btn>
        <Btn on={showRightPanel} onClick={() => setShowRightPanel((v) => !v)} title="AI, rapor, ölçüm ve DICOM panelini göster/gizle" data-help-id="inceleme-paneli">AI / Rapor paneli</Btn>

        {/* i-mobile: kaydırmalı düzen seçici (dokunmatikte görünür, ok tuşlarıyla da gezinir) */}
        <LayoutPicker
          value={layout as LayoutPref}
          onChange={(l) => { setLayout(l as Layout); setAutoLayout(false); }}
          iconOnly
          helpId="izgara-duzeni"
          className="max-w-[16rem] shrink-0"
        />

        {/* Hanging Protocols Selector & Editor */}
        <Btn on={autoLayout} tone="violet" onClick={toggleAutoLayout} title="Hanging protocol: modaliteye göre otomatik düzen" data-help-id="oto-duzen">
          Oto-düzen
        </Btn>
        <Btn tone="violet" onClick={() => setHangingModalOpen(true)} data-help-id="asma-protokolu-dugme" title="Özel Asma Protokolü Kuralları Editörü">
          ⚙ Protokoller
        </Btn>
        <Btn on={syncPanels} tone="violet" data-help-id="senkron-dugme" onClick={() => { setSyncPanels((v) => !v); toast(syncPanels ? "Paneller arası kesit senkronu kapatıldı." : "Paneller arası kesit senkronu açıldı."); }} title="Paneller arası kesit senkronu (anatomik konuma göre)">
          Senkron
        </Btn>
        <Btn on={viewSync} tone="violet" data-help-id="gorunum-kilit" onClick={() => { setViewSync((v) => !v); toast(viewSync ? "Görünüm kilidi kapatıldı: her panel kendi zoom/kaydırmasını kullanır." : "Görünüm kilidi açıldı: ana panel ve önceki tetkik paneli zoom/kaydırmayı paylaşır."); }} title="Görünüm kilidi (zoom + kaydır): ana panel ve önceki tetkik paneli aynı görünümü paylaşır; iki tarafta da değiştirilebilir">
          Görünüm
        </Btn>
        {cells > 1 && refIds.some((id) => id) && series && (
          <Btn onClick={() => {
            const refId = refIds.find((x) => x);
            if (!refId) return;
            const prior = loaded.find((s) => s.id === refId);
            if (!prior) return;
            setPriorSummary({ priorSeries: { patientId: prior.patientId, studyDate: prior.studyDate } });
          }} tone="violet" title="Önceki tetkik ile interval değişim özeti (tracking kayıtları üzerinden)" data-help-id="interval-ozeti">
            Interval özeti
          </Btn>
        )}
        <Btn onClick={() => requestMpr("not")} title="Çok düzlemli yeniden kesit: aksiyel, koronal, sagittal ve MIP" data-help-id="mpr">
          MPR
        </Btn>
        <Btn onClick={() => requestMpr("3b")} title="3B hacim görünümünü doğrudan aç (WebGL2 gerekir)" data-testid="open-3d-volume" data-help-id="3b-hacim">
          3B Hacim
        </Btn>
        <div className="mx-1 h-6 w-px shrink-0 bg-[var(--t30)]" />
        <Btn onClick={exportPng} data-help-id="png-dugme" title="Geçerli kesiti PNG kaydet">PNG</Btn>
        <Btn onClick={exportAnon} data-help-id="anonim-dugme" title="Anonimleştirilmiş DICOM (ZIP)">Anonim DICOM</Btn>
        <Btn onClick={() => { if (lazyGate("Nodül takibi yapılamaz")) return; if (!series || !isImageSeries) { toast("Önce bir görüntü serisi açın."); return; } setNoduleOpen(true); }} data-help-id="nodul-takibi" title="Nodül takibi: ölçüm özeti ve tahmini hacim ikilenme süresi (otomatik öneriler kapalı)">Nodül takibi</Btn>
        <Btn onClick={() => { if (lazyGate("Segmentasyon yapılamaz")) return; if (!series || !isImageSeries) { toast("Segmentasyon için bir görüntü serisi açın."); return; } setSegOpen(true); }} title="Segmentasyon editörü: fırça/silgi, eşik dolgusu, bölge büyütme, hacim (mL); geometri doğrulanırsa SEG/RTSTRUCT indirme, PACS gönderimi kapalı" data-help-id="segmentasyon">🧩 Segmentasyon</Btn>
        <ExportMenu series={isImageSeries ? series : null} wl={wl} ww={ww} invert={invert} slice={slice} rotation={rotation} flipH={flipH} flipV={flipV} keyImages={keyImages} annotations={annotations} pxMm={pxMm} bodyPart={series?.bodyPart ?? ""} linkText={activeReport && series && activeReport.studyUid === series.studyUid ? activeReport.findingsText : undefined} linkTargets={activeReport && series && activeReport.studyUid === series.studyUid ? activeReport.findings : undefined} storedLinks={activeReport && series && activeReport.studyUid === series.studyUid ? activeReport.findingLinks : undefined} toast={toast} />
        <Btn onClick={() => void toggleFullscreen()} title="Tam ekran" data-help-id="tam-ekran">⛶</Btn>
        <Btn
          onClick={toggleMirror}
          data-help-id="ikinci-ekran"
          title={mirrorOn ? "İkinci ekran yayınını durdur" : "Aktif seriyi ikinci pencerede/ekranda canlı yayınla (WL/WW, kesit, zoom)"}
          className={mirrorOn ? "border-emerald-400/60 text-[var(--ac-emerald200)]" : undefined}
        >🖥 {mirrorOn ? "Yayın açık" : "İkinci ekran"}</Btn>
        {liveSource && (
          <Btn
            onClick={() => {
              const next = !liveOn;
              setLiveOn(next);
              toast(next ? `Canlı XA/US akışı açık — ${liveSource.modalities.join("/")} örnekleri ~2 sn'de bir eklenir (STOW-RS alımı).` : "Canlı akış durduruldu.", next ? 5000 : 2500);
            }}
            title="DICOMweb STOW-RS ile depolanmış çalışmaya gelen yeni XA/US örneklerini ~2 sn'de bir yokla ve açık seriye ekle. DIMSE C-STORE değildir; modalite/ağ geçidi STOW-RS POST kullanmalıdır."
            className={liveOn ? "border-emerald-400/60 text-[var(--ac-emerald200)]" : undefined}
            data-testid="live-flow-toggle"
          >{liveOn ? "● Canlı" : "○ Canlı XA/US"}{liveCount > 0 ? ` +${liveCount}` : ""}</Btn>
        )}
        <div className="ml-auto flex min-w-0 flex-wrap items-center gap-2">
          <span className="rounded border border-amber-400/40 bg-amber-400/10 px-2 py-1 text-[9px] font-bold tracking-wide text-[var(--ac-amber300)]">KLİNİK KARAR İÇİN KULLANILAMAZ</span>
          <Link href="/paketler" prefetch={false} title="Windows · Linux · macOS kurulum paketleri ve dosya yolları" className="rounded-lg border border-emerald-400/50 bg-emerald-500/10 px-2.5 py-1.5 text-xs font-bold text-[var(--ac-emerald200)] hover:bg-emerald-500/20">📦 Kurulum</Link>
          <Link href="/kiyaslama" prefetch={false} className="rounded-lg border border-violet-400/50 bg-violet-500/10 px-2.5 py-1.5 text-xs font-bold text-[var(--ac-violet200)] hover:bg-violet-500/20">📊 Kıyaslama</Link>
          <Link href="/yonetim" prefetch={false} data-help-id="yonetim" className="rounded-lg border border-[var(--sl500)]/50 px-2.5 py-1.5 text-xs font-bold text-[var(--sl200)] hover:bg-[var(--sl500)]/10">⚙ Yönetim</Link>
          <Link href="/tercihler" prefetch={false} data-help-id="tercihler" title="Kullanıcı tercihleri (düzen, pencere ön ayarı, otomatik protokol)" className="rounded-lg border border-[var(--sl500)]/50 px-2.5 py-1.5 text-xs font-bold text-[var(--sl200)] hover:bg-[var(--sl500)]/10">🧰 Tercihler</Link>
          <Link href="/resimlianlatim" prefetch={false} title="Resimli anlatım: adım adım görsel kullanım kılavuzu" data-testid="guide-link" className="rounded-lg border border-cyan-400/50 bg-cyan-500/10 px-2.5 py-1.5 text-xs font-bold text-[var(--ac-cyan200)] hover:bg-cyan-500/20">🖼 Resimli anlatım</Link>
          {/* Bağlamsal yardım: ekranın kendisinden kayıt seçilir (kılavuzla aynı kaynak) */}
          <button
            type="button"
            onClick={() => setHelpOpen((v) => !v)}
            title="Bağlamsal yardım: ekrandaki düğme ne yapar, kılavuzun hangi bölümüne bakmalı"
            aria-pressed={helpOpen}
            aria-controls="help-center"
            data-testid="help-toggle"
            data-help-id="yardim"
            className={`rounded-lg border px-2.5 py-1.5 text-xs font-bold ${helpOpen ? "border-cyan-400/70 bg-cyan-400/20 text-[var(--ac-cyan200)]" : "border-[var(--sl500)]/50 text-[var(--sl300)] hover:bg-[var(--sl500)]/10"}`}
          >?</button>
          <button onClick={() => void logoutWithSso()} title="Oturumu kapat" className="rounded-lg border border-rose-400/40 px-2.5 py-1.5 text-xs font-bold text-[var(--ac-rose300)] hover:bg-rose-400/10">⎋ Çıkış</button>
          <NotificationsBell />
          <button onClick={openReport} className="cursor-pointer rounded-lg border border-cyan-400/60 bg-gradient-to-r from-cyan-500/20 to-emerald-500/20 px-3 py-1.5 text-xs font-bold text-[var(--ac-cyan200)] hover:text-white">📄 Rapor <span className={`ml-1 rounded-full px-1.5 text-[9px] font-black ${reportStatus === "onaylandi" ? "bg-emerald-500 text-[var(--sl950)]" : "bg-rose-500 text-white"}`}>{reportStatus === "onaylandi" ? "ONAYLI" : "TASLAK"}</span></button>
          <Link href="/yonetim" prefetch={false} title="Rapor imzasında görünecek hekim adı — düzenlemek için tıklayın" className="text-right leading-tight hover:opacity-80">
            <div className="text-[11px] font-semibold text-[var(--sl200)]">{user.title} {user.fullName}</div>
            <div className="text-[9px] uppercase tracking-wider text-[var(--sl500)]">{user.regNo ? `sicil ${user.regNo}` : "sicil tanımsız"}</div>
          </Link>
        </div>
      </header>

      {/* ── Üst Çubuk 2: Araçlar & Kontroller ── */}
      <div aria-label="Görüntü araçları" className="relative z-10 flex shrink-0 flex-wrap items-center gap-1 border-b border-[var(--t25)] bg-[var(--t04)] px-2 py-1 print:hidden">
        {TOOLS.map((t) => (
          <Btn
            key={t.id}
            on={tool === t.id}
            title={t.hint}
            onClick={() => setTool(t.id)}
            data-help-id={`olcum-${t.id}`}
            // Seçili araç erişilebilir biçimde de bildirilir (renkle sınırlı değil).
            aria-current={tool === t.id ? "true" : undefined}
          >{t.label}</Btn>
        ))}
        {series && series.modality !== "US" && series.slices.length > 0 && (
          <Btn on={tool === "msk"} tone="violet" title="MSK ölçüm protokolleri: adlandırılmış noktalar, ölçümler ve aralık yorumu (ölçüm yardımcısı)" onClick={() => { if (tool !== "msk" && lazyGate("MSK ölçümü yapılamaz")) return; mskSelect(tool === "msk" ? null : (mskProtocolId ?? "wrist-pa")); }}>🦴 MSK</Btn>
        )}
        {series && series.slices.length > 0 && (series.modality === "PT" || series.modality === "NM" || series.suv) && (
          <Btn on={nuclearOpen} data-help-id="nukleer-panel" title="Nükleer tıp: eşik tabanlı MTV/SUVpeak ve TIC (zaman-aktivite) sınıflandırması" onClick={() => { if (lazyGate("Nükleer analiz yapılamaz")) return; setNuclearOpen((v) => !v); }}>🧪 Nükleer</Btn>
        )}
        <Btn on={doseOpen} tone="amber" data-help-id="doz-panel" title="Radyasyon dozu: RDSR (X-Ray Radiation Dose SR) dosyası oku; CTDIvol/DLP, etkin doz (yaklaşık) ve DRL karşılaştırması. Değerler yalnız belgede yazılanlardır; dozimetri ölçümü değildir." onClick={() => setDoseOpen((v) => !v)}>☢ Doz</Btn>
        <Btn on={aboutOpen} data-help-id="hakkinda-panel" title="Hakkında: amaçlanan kullanım, amaçlanmayan kullanımlar, sınırlar ve sürüm bilgisi" onClick={() => setAboutOpen((v) => !v)}>ℹ️ Hakkında</Btn>
        {series && series.slices.length > 0 && all.length > 1 && (
          <Btn on={ticOpen} data-help-id="tic-panel" title="ROI tabanlı TIC: aynı bölgeyi dinamik serilerde ölç, wash-out/plato/progresif sınıfla" onClick={() => { if (lazyGate("TIC analizi yapılamaz")) return; setTicOpen((v) => !v); }}>📈 TIC</Btn>
        )}
        {series && series.modality === "MR" && series.slices.length >= 12 && series.slices.length > 0 && (
          <Btn on={kneeSegOpen} tone="amber" data-help-id="diz-panel" title="Diz MR segmentasyonu: menisküs/kıkırdak/kemik (nnU-Net, MIT, araştırma amaçlı — yırtık tanısı konmaz)" onClick={() => { if (lazyGate("Diz segmentasyonu yapılamaz")) return; setKneeSegOpen((v) => !v); }}>🦵 Diz MR</Btn>
        )}
        {series && series.modality === "CT" && series.slices.length > 1 && (
          <Btn on={lungQuantOpen} data-help-id="akciger-panel" title="Akciğer kantitasyonu: LAA-950, ortalama HU, PD15, hacim ve kesit dağılımı (kural tabanlı)" onClick={() => { if (lazyGate("Akciğer kantitasyonu yapılamaz")) return; setLungQuantOpen((v) => !v); }}>🫁 Akciğer</Btn>
        )}
        {series && series.modality === "CT" && series.slices.length > 1 && (
          <Btn on={calciumOpen} tone="amber" data-help-id="kalsiyum-panel" title="Koroner kalsiyum: piksellerden eşik + bağlantı analiziyle Agatston (ROI kutulu, model değil)" onClick={() => { if (lazyGate("Kalsiyum taraması yapılamaz")) return; setCalciumOpen((v) => !v); }}>🫀 Kalsiyum</Btn>
        )}
        <div className="mx-1 h-5 w-px shrink-0 bg-[var(--t30)]" />
        <Btn on={highContrast} tone="amber" title="Yüksek kontrast teması (ikincil metinleri AA eşiğine çıkarır)" onClick={toggleHighContrast}>◐ Kontrast</Btn>
        <Btn on={invert} tone="amber" onClick={() => setInvert((v) => !v)}>Ters</Btn>
        <Btn onClick={() => setRotation((r) => ((r + 90) % 360) as Rot)} data-help-id="don-dugme" title="R">⟳ Döndür</Btn>
        <Btn on={flipH} onClick={() => setFlipH((v) => !v)} data-help-id="cevir-dugme" title="H">⇆</Btn>
        <Btn on={flipV} onClick={() => setFlipV((v) => !v)} title="V">⇅</Btn>
        <Btn onClick={() => { if (series) { resetView(series); toast("Görüntü ayarları sıfırlandı.", 2500); } else toast("Önce bir görüntü serisi açın."); }}>Sıfırla</Btn>
        {series?.overlays && series.overlays.length > 0 && (
          <Btn on={showOverlays} tone="emerald" data-help-id="katman-dugme" onClick={() => setShowOverlays((v) => !v)} title="DICOM Katmanlarını (6000-601e) Göster/Gizle">
            Katman (60xx)
          </Btn>
        )}
        {series?.gsps && series.gsps.length > 0 && (
          <Btn on={false} tone="violet" data-help-id="gsps-ice-alma" onClick={importGsps} title="PR (sunum durumu) belgesindeki ölçümleri çalışmaya al — kesit eşleşmesi SOP Instance UID ile yapılır">
            PR ölçümünü al ({series.gsps.reduce((n, g) => n + g.graphics.length, 0)})
          </Btn>
        )}
        {series && series.slices.length > 1 && (
          <>
            <Btn on={cine} tone="emerald" onClick={() => { if (!cine && lazyGate("Cine oynatılamaz")) return; setCine((c) => !c); }}>{cine ? "■ Durdur" : "▶ Cine"}</Btn>
            <label className="flex shrink-0 items-center gap-1 text-[10px] text-[var(--sl400)]">
              <input type="range" min={2} max={30} value={fps} onChange={(e) => setFps(Number(e.target.value))} className="w-16" />
              {fps} fps
            </label>
          </>
        )}
        <div className="mx-1 h-5 w-px shrink-0 bg-[var(--t30)]" />
        <select aria-label="Pencere ön ayarı" data-help-id="pencere-onayari" value="" onChange={(e) => { const p = allPresets.find((x) => x.name === e.target.value); if (p) { setWl(p.wl); setWw(p.ww); } }} className="shrink-0 rounded-md border border-[var(--t30)] bg-[var(--t10)] px-2 py-1 text-xs text-[var(--sl200)] focus:outline-none">
          <option value="" disabled>Pencere</option>{allPresets.map((p) => <option key={p.name} value={p.name}>{p.name} ({p.wl}/{p.ww})</option>)}
        </select>
        <Btn onClick={savePreset}>＋ Ön ayar</Btn>
        <div className="mx-1 h-5 w-px shrink-0 bg-[var(--t30)]" />
        <FusionControl all={all} primary={isImageSeries ? series : null} cfg={fusionCfg} onChange={(c) => { if (c && lazyGate("Füzyon yapılamaz")) return; setFusionCfg(c); }} slice={slice} />
        <Btn on={refLinesOn} tone="violet" data-help-id="capraz-referans" onClick={() => { setRefLinesOn((v) => { setRefLines(!v); return !v; }); }} title="Çapraz referans çizgileri: diğer panellerin kesit düzlemlerini bu görüntüde çizgi olarak göster">Ref. çizgi</Btn>
        <Btn tone="amber" onClick={captureKey} title="Anahtar kesit ekle (K)" data-help-id="anahtar-kesit">★ Anahtar kesit{keyImages.length ? ` (${keyImages.length})` : ""}</Btn>
        {series && hasCalibration(pxOverride, calibrationKeyFor(series)) && <button onClick={resetCalibration} title="Kalibrasyonu kaldır (PixelSpacing'e dön)" className="shrink-0 cursor-pointer rounded border border-emerald-400/30 px-1.5 py-0.5 text-[10px] text-[var(--ac-emerald300)]">kalibre</button>}
      </div>

      <div className="flex min-h-0 flex-1">
        {/* Sol Panel: Seriler */}
        {showSeriesPanel && <aside aria-label="Seri listesi" className="flex w-48 shrink-0 flex-col border-r border-[var(--t25)] bg-[var(--t05)] print:hidden">
          <div className="flex items-center justify-between border-b border-[var(--t25)] px-3 py-2 text-[10px] font-bold uppercase tracking-widest text-[var(--sl400)]">
            <span>Seriler ({all.length})</span>
            {loaded.length > 0 && <button onClick={() => { setLoaded([]); setActiveId(null); setRefIds([null, null, null, null, null]); toast("Açılan dosyalar listeden kaldırıldı; sunucudaki kayıtlar silinmedi."); }} className="cursor-pointer text-[9.5px] normal-case text-[var(--ac-rose400)] hover:underline">Temizle</button>}
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto p-2">
            {lastReport && <button type="button" onClick={() => setImportReport(lastReport)} className="mb-2 w-full rounded-lg border border-cyan-400/30 bg-cyan-400/5 px-2 py-1.5 text-left text-[10.5px] font-semibold text-[var(--ac-cyan200)] hover:bg-cyan-400/10">Yükleme raporu: {lastReport.stats.total} dosya → {lastReport.stats.seriesOpened} seri</button>}
            {importWarnings.length > 0 && <details className="mb-2 rounded-lg border border-amber-400/30 bg-amber-400/5 p-2 text-[10px] text-[var(--ac-amber200)]"><summary className="cursor-pointer font-semibold">Yükleme uyarıları ({importWarnings.length})</summary><ul className="mt-1 space-y-1">{importWarnings.map((w, i) => <li key={i}>{w}</li>)}</ul></details>}
            {loaded.length > 0 && <div className="mb-1 px-1 text-[9px] font-bold uppercase tracking-widest text-[var(--ac-emerald400)]">Açılan ({loaded.length})</div>}
            {loaded.map((s) => <SeriesCard key={s.id} s={s} active={s.id === activeId || refIds.includes(s.id)} onClick={() => selectSeries(s)} />)}
            {E2E_FIXTURES && samples.map((s) => <SeriesCard key={s.id} s={s} active={s.id === activeId || refIds.includes(s.id)} onClick={() => selectSeries(s)} />)}
            {all.length === 0 && <p className="px-1 py-3 text-center text-[10px] leading-relaxed text-[var(--sl500)]">Henüz görüntü yüklenmedi. Hasta DICOM dosyası/klasörü açın veya çalışma listesinden bir inceleme seçin.</p>}
          </div>
          {series && series.slices.length > 1 && !series.specialType && (
            <div className="border-t border-[var(--t25)] bg-[var(--t49)] p-3">
              <div className="mb-1 flex justify-between font-mono text-[11px] font-bold"><span className="text-[var(--ac-cyan400)]">KESİT {slice + 1}</span><span className="text-[var(--sl400)]">/ {series.slices.length}</span></div>
              <div className="relative w-full py-1">
                <input aria-label={`Kesit seçici (1–${series.slices.length})`} type="range" min={0} max={series.slices.length - 1} value={slice} onChange={(e) => setSlice(Number(e.target.value))} className="w-full cursor-pointer" />
                {liveFindings.map((f) => revealed.has(f.id) && f.category !== "Sistem" && f.category !== "ROI" ? (
                  <button key={f.id} onClick={() => setSlice(f.sliceIndex)} title={`Kesit ${f.keySliceNumber}: ${f.label}`} className="absolute top-1/2 h-3.5 w-3.5 -translate-x-1/2 -translate-y-1/2 cursor-pointer rounded-full border-2 border-[var(--sl900)] shadow-md hover:scale-125" style={{ left: `${(f.sliceIndex / Math.max(1, series.slices.length - 1)) * 100}%`, backgroundColor: slice === f.sliceIndex ? "#22d3ee" : f.severity === "kritik" ? "#ff3b5c" : f.severity === "yuksek" ? "#ff9f1c" : "#ffd60a" }} />
                ) : null)}
                {keyImages.map((k) => <button key={k.id} onClick={() => setSlice(k.slice)} title={`★ Kesit ${k.slice + 1}`} className="absolute -bottom-1 -translate-x-1/2 cursor-pointer text-[10px] leading-none text-[var(--ac-amber300)]" style={{ left: `${(k.slice / Math.max(1, series.slices.length - 1)) * 100}%` }}>★</button>)}
              </div>
            </div>
          )}
        </aside>}

        {/* Orta: Ana Görüntüleme & Çoklu Izgara / Özel Nesneler */}
        <main id="viewer-main" tabIndex={-1} aria-label="Görüntüleme alanı" className="relative min-w-0 flex-1 outline-none">
          <ViewerErrorBoundary resetKey={series?.id ?? "empty"}>
          {series?.specialType === "video" && series.videoData ? (
            <VideoViewer video={series.videoData} />
          ) : series?.specialType === "sr" && series.srData ? (
            <SRViewer sr={series.srData} onJumpToSlice={(s) => setSlice(s - 1)} />
          ) : series?.specialType === "pdf" && series.pdfData ? (
            <PDFViewer pdf={series.pdfData} />
          ) : series?.specialType === "ecg" && series.ecgData ? (
            <ECGViewer ecg={series.ecgData} />
          ) : (
            <div className={`grid h-full w-full gap-px bg-[var(--t25)] ${GRID[layout]}`}>
              <div className="relative min-h-0 min-w-0 bg-[var(--t01)]">
                <Viewport
                  series={series} slice={slice} wl={wl} ww={ww} invert={invert} zoom={zoom} pan={pan} tool={tool} rotation={rotation} flipH={flipH} flipV={flipV} pxMm={pxMm}
                  scan={scan} findings={liveFindings} revealedIds={revealed} activeFindingId={activeFinding} overlay={overlay} showDicomOverlays={showOverlays} annotations={annotations}
                  mskPointCount={mskProtocolId ? findMskProtocol(mskProtocolId)?.points.length ?? 0 : 0} onMskPoints={onMskPoints} snapRadius={4}
                  onSlice={setSlice} onWL={(a, b) => { setWl(a); setWw(b); }} onZoom={setZoom} onPan={setPan}
                  onAddAnnotation={addAnnotation} onUpdateAnnotation={(a) => setAnnotations((prev) => prev.map((x) => (x.id === a.id ? a : x)))} onCalibrate={calibrate} onHover={setHoverVal} panelId="main" fusion={fusion}
                />
                {series && (
                  <>
                    <div className="pointer-events-none absolute left-3 top-2 font-mono text-[10.5px] leading-relaxed text-[var(--ac-cyan200)]/80"><div className="font-bold text-white">{series.patientName}</div><div>{series.modality} · {series.description}</div><div className="text-[var(--sl400)]">ID: {series.patientId}</div>{series.mammo && (series.mammo.laterality || series.mammo.viewPosition || series.mammo.tomosynthesis) && <div className="font-bold text-[var(--ac-emerald300)]">{[series.mammo.laterality === "R" ? "SAĞ MEME" : series.mammo.laterality === "L" ? "SOL MEME" : "", series.mammo.viewPosition, series.mammo.tomosynthesis ? "DBT" : ""].filter(Boolean).join(" · ")}</div>}{series.mammo?.implant && <div className="text-[var(--ac-amber300)]">Meme implantı bildirilmiş</div>}</div>
                    <div className="pointer-events-none absolute right-3 top-2 text-right font-mono text-[10.5px] leading-relaxed text-[var(--ac-cyan200)]/80"><div className="font-bold text-[var(--ac-cyan300)]">Kesit {slice + 1}/{series.slices.length}{series.sliceThickness ? ` · ${series.sliceThickness} mm` : ""}</div><div>Zoom %{Math.round(zoom * 100)}</div>{hoverVal !== null && <div className="font-bold text-[var(--ac-emerald300)]">{hoverVal.toFixed(0)} {series.unit}{series.suv?.factor ? ` · SUV ${(hoverVal * series.suv.factor).toFixed(2)}` : ""}</div>}{series.suv && !series.suv.factor && <div className="text-[var(--ac-amber300)]" title={series.suv.note}>SUV yok: {series.suv.note}</div>}</div>
                    <div className="pointer-events-none absolute bottom-2 left-3 font-mono text-[10.5px] text-[var(--ac-cyan200)]/80">{series.isColor ? "True Color (RGB)" : `WL ${Math.round(wl)} · WW ${Math.round(ww)}`}{invert ? " · TERS" : ""} · {pxMm.toFixed(3)} mm/px</div>
                    {lazyPending > 0 && <div className="pointer-events-none absolute bottom-2 right-3 rounded-lg border border-amber-400/50 bg-amber-400/15 px-2.5 py-1.5 font-mono text-[10.5px] font-bold text-[var(--ac-amber200)] shadow-lg shadow-amber-950/40"><span className="inline-block animate-pulse">◉</span> Kesitler indiriliyor — {series.slices.length - lazyPending}/{series.slices.length} · kalan {lazyPending}
                      <span className="block text-[8.5px] font-normal text-[var(--ac-amber200)]/70">İnen kesitler yerinde doldurulur; ölçüm/analiz/dışa aktarım kilitlidir</span></div>}
                  </>
                )}
                {!series && <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-2"><div className="text-xl font-bold text-[var(--sl200)]">DICOM klasörü / dosya / ZIP sürükleyin veya açın</div><div className="text-xs text-[var(--sl500)]">Sıkıştırılmış (JPEG, JPEG 2000, JPEG-LS, RLE, True Color) ve DICOM video (MPEG-2/MPEG-4/HEVC), SR, PDF, ECG nesneler desteklenir.</div></div>}
              </div>
              {Array.from({ length: cells - 1 }, (_, i) => (
                <div key={i} className="min-h-0 min-w-0 bg-[var(--t01)]">
                  <RefPanel
                    allSeries={all} seriesId={refIds[i]} onSeriesChange={(id) => setRefIds((r) => r.map((x, k) => (k === i ? id : x)))}
                    primary={series} primarySlice={slice} syncSlice={syncPanels} panelId={`ref${i + 1}`} windowOverride={refWins[i]} tool={tool} invert={invert}
                    rotation={rotation} flipH={flipH} flipV={flipV} onPrimarySlice={(n) => series && setSlice(Math.max(0, Math.min(series.slices.length - 1, n)))} label={refLabel[i]}
                    viewSync={viewSync} syncZoom={zoom} syncPan={pan} onViewSync={(z, pn) => { setZoom(Math.min(12, Math.max(0.15, z))); setPan(pn); }}
                  />
                </div>
              ))}
            </div>
          )}
          </ViewerErrorBoundary>
        </main>

        {showRightPanel && <aside aria-label="İnceleme paneli" className="w-[300px] shrink-0 xl:w-[340px] 2xl:w-[380px] print:hidden">
          <ViewerErrorBoundary resetKey={series?.id ?? "empty"} label="İnceleme paneli">
          <RightPanel
            user={user} allSeries={all} series={series} currentSlice={slice} status={status} scan={scan} mode={mode} setMode={setMode}
            clinicalNote={clinicalNote} setClinicalNote={setClinicalNote} protocol={protocol} setProtocol={setProtocol} resolved={resolved}
            analysis={analysis} revealedIds={revealed} feed={feed} engineNotes={engineNotes}
            onStart={() => void startAnalysis()} onGotoFinding={gotoFinding} activeFindingId={activeFinding}
            overlayOpacity={overlayOpacity} setOverlayOpacity={setOverlayOpacity} hasMasks={!!masks && masks.size > 0}
            hasHeats={!!heats && heats.size > 0} heatOpacity={heatOpacity} setHeatOpacity={setHeatOpacity} cxr={cxr}
            shadowMode={shadowModeEnabled() && shadowHidden > 0} shadowCount={shadowHidden}
            annotations={annotations} pxMm={pxMm} onDeleteAnnotation={(id) => setAnnotations((a) => a.filter((x) => x.id !== id))} onClearAnnotations={() => setAnnotations([])} onCopyAnnotationToSlices={copyAnnotationToAllSlices} onGotoSlice={setSlice}
            keyImages={keyImages} onRemoveKeyImage={(id) => setKeyImages((k) => k.filter((x) => x.id !== id))}
            patientReports={patientReports} priorStudies={priorStudies} onOpenSaved={(id) => void openSaved(id)} onOpenPrior={(s) => void openPrior(s)} onRefreshReports={() => void refreshContext()} onTabChange={setRightTab}
            onOpenReportModal={openReport} currentReportStatus={reportStatus}
            onStartAll={() => void startAnalysisAll()}
            loadedCount={loaded.filter((s) => !(s.specialType && s.specialType !== "image")).length}
            mskProtocolId={mskProtocolId} onMskSelect={(id) => mskSelect(id)} mskPointCount={mskPointCount}
            mskDisabledReason={!series || series.modality === "US" ? "MSK ölçüm yardımcısı yalnızca piksel içeren BT/MR/grafi serilerinde kullanılır." : null}
            mskResults={mskResults} onMskAddToFindings={() => mskAddToFindings()}
          />
          </ViewerErrorBoundary>
        </aside>}
      </div>

      <footer className="flex min-h-7 shrink-0 flex-wrap items-center gap-x-4 gap-y-1 border-t border-[var(--t25)] bg-[var(--t05)] px-3 font-mono text-[10px] text-[var(--sl400)] print:hidden">
        <span className={status === "scanning" ? "font-bold text-[var(--ac-emerald400)]" : ""}>{status === "idle" ? t("status.ready") : status === "infer" ? t("status.preparing") : status === "scanning" ? `${t("status.analyzing")}: ${scan?.phaseLabel ?? ""}` : `${t("status.done")} — ${analysis?.engine ?? ""}`}</span>
        {series && (
          <>
            <span>{series.width}×{series.height} · {series.isColor ? "RGB" : series.slices[0]?.constructor.name.replace("Array", "")}</span>
            <span>Ölçüm: {annotations.length}</span>
            <span>★ {keyImages.length}</span>
            {series.overlays && series.overlays.length > 0 && <span className="text-[var(--ac-emerald400)]">Katman: {series.overlays.length}</span>}
          </>
        )}
        <button
          type="button"
          onClick={() => setAboutOpen(true)}
          data-testid="status-disclaimer"
          title="Amaçlanan kullanım ve sürüm bilgisi"
          className="ml-auto hidden cursor-pointer text-[var(--ac-amber300)]/80 underline decoration-dotted underline-offset-2 hover:text-[var(--ac-amber200)] lg:inline"
        >
          {SHORT_DISCLAIMER} · v{versionLine()}
        </button>
      </footer>

      {activeReport && <ReportPrintModal open={reportOpen} onClose={() => setReportOpen(false)} report={activeReport} user={user} orderIndication={orderIndication} onSave={saveReport} onRestored={(patch) => setActiveReport((cur) => (cur ? { ...cur, ...patch } : cur))} onGotoSlice={(n) => setSlice(Math.max(0, n - 1))} onGotoFinding={(id, n) => { setSlice(Math.max(0, n - 1)); if (liveFindings.some((f) => f.id === id)) setActiveFinding(id); }} srEvidence={srEvidence} sessionIdentity={sessionIdentity} priorReports={patientReports} ctpSeries={series && series.slices.length >= 3 ? { slices: series.slices, width: series.width, height: series.height, pixelSpacing: series.pixelSpacing, pixelSpacingX: series.pixelSpacingX, sliceThickness: series.sliceThickness, acquisitionTimesSec: series.acquisitionTimesSec, complete: !series.lazyPending } : null} onPrepareCtpSeries={ensureCtpSeriesFilled} />}
      <WorklistModal open={worklistOpen} onClose={() => setWorklistOpen(false)} user={user} onOpenStudy={(s) => void openStored(s)} onOpenPacs={(s) => void openPacs(s)} />
      {mpr && series && <div className="fixed inset-0 z-50 bg-[var(--t02)]"><ViewerErrorBoundary resetKey={series.id} label="MPR" onClose={() => setMpr(false)}><VolumeView series={series} wl={wl} ww={ww} invert={invert} initialTab={mprInitialTab} onClose={() => setMpr(false)} /></ViewerErrorBoundary></div>}
      {noduleOpen && series && <NoduleTracker patientId={series.patientId} patientName={series.patientName} studyDate={series.studyDate} measurements={noduleMeasurements} onClose={() => setNoduleOpen(false)} />}
      {priorSummary && series && (
        <PriorCompareSummary
          currentSeries={{ patientId: series.patientId, patientName: series.patientName, studyDate: series.studyDate }}
          priorSeries={priorSummary.priorSeries}
          onClose={() => setPriorSummary(null)}
        />
      )}
      {series && ticOpen && (
        <TicPanel
          series={series}
          all={all}
          slice={slice}
          annotations={annotations}
          onClose={() => setTicOpen(false)}
          onAddToFindings={(text) => { pushFeed(text, "finding"); toast("TIC özeti akışa yazıldı ve kopyalandı."); }}
        />
      )}
      {doseOpen && <DosePanel open={doseOpen} onClose={() => setDoseOpen(false)} studyUid={series?.studyUid} />}
      {aboutOpen && <IntendedUseModal onClose={() => setAboutOpen(false)} />}
      {/* Kılavuzdan gelen "bu adımı ekranda bul" isteği (`?yardim=<çapa>`):
          paneli açar ve çapayı panele iletir. Vurgu kararı panelin içinde ve
          dürüstlük kurallarıyla (modal açık / öğe yok) verilir. */}
      {/* `useSearchParams` statik dışa aktarımda Suspense sınırı ister (Pages
          derlemesi bu yüzden kırılıyordu); sınır burada, küçük bileşenin
          çevresinde tutulur — görüntüleyici ağacı askıya alınmaz. */}
      <Suspense fallback={null}>
        <HelpQuerySync onRequest={(a) => { setHelpAnchorQuery(a); setHelpOpen(true); }} />
      </Suspense>
      <HelpCenter
        open={helpOpen}
        onClose={() => setHelpOpen(false)}
        hint={TOOL_HINTS[tool] ?? ""}
        selection={primarySelection(tool, rightTab)}
        showAnchor={helpAnchorQuery}
        onAnchorApplied={clearHelpAnchorQuery}
      />
      {gspsDialog && <GspsImportDialog outcome={gspsDialog} onClose={() => setGspsDialog(null)} />}
      {series && nuclearOpen && (
        <NuclearPanel
          series={series}
          onClose={() => setNuclearOpen(false)}
          onAddToFindings={(text) => { pushFeed(text, "finding"); void navigator.clipboard?.writeText(text).catch(() => {}); toast("Nükleer tıp özeti akışa yazıldı ve kopyalandı."); }}
        />
      )}
      {series && lungQuantOpen && (
        <LungQuantPanel
          series={series}
          onClose={() => setLungQuantOpen(false)}
          onAddToFindings={(text) => { pushFeed(text, "finding"); void navigator.clipboard?.writeText(text).catch(() => {}); toast("Akciğer kantitasyonu akışa yazıldı ve kopyalandı."); }}
        />
      )}
      {series && calciumOpen && (
        <CalciumPanel
          series={series}
          slice={slice}
          onClose={() => setCalciumOpen(false)}
          onAddToFindings={(text) => { pushFeed(text, "finding"); void navigator.clipboard?.writeText(text).catch(() => {}); toast("Kalsiyum özeti akışa yazıldı ve kopyalandı."); }}
        />
      )}
      {series && kneeSegOpen && (
        <KneeSegPanel
          series={series}
          onClose={() => setKneeSegOpen(false)}
          toast={toast}
          onAddToFindings={(text) => { pushFeed(text, "finding"); void navigator.clipboard?.writeText(text).catch(() => {}); toast("Diz segmentasyonu özeti akışa yazıldı ve kopyalandı."); }}
        />
      )}
      {segOpen && series && (
        <SegEditor
          series={series}
          slice={slice}
          wl={wl}
          ww={ww}
          invert={invert}
          pxMm={pxMm}
          onClose={() => setSegOpen(false)}
          toast={toast}
        />
      )}
      {pngImage && <ExportImageDialog image={pngImage} onClose={closePng} />}
      {importReport && <ImportReportDialog report={importReport} onClose={closeImportReport} />}
      {hangingModalOpen && <HangingProtocolEditorModal
        key={series?.studyUid ?? ""}
        open={hangingModalOpen}
        onClose={() => setHangingModalOpen(false)}
        onApplyProtocol={(rule) => { if (series) applyHangingProtocolRule(rule, series, all); else toast("Düzen uygulamak için önce bir seri seçin."); }}
        sharedProtocols={sharedProtocols}
        onMineSaved={async (mine) => {
          setServerMine(mine);
          if (!hangingServerMode) return;
          const r = await apiFetch("/api/hanging-protocols", { method: "PUT", body: JSON.stringify({ protocols: mine }) }).catch(() => null);
          if (r && !r.ok) toast("Protokoller yalnızca bu cihazda saklandı; sunucuya yazılamadı.", 5000);
        }}
        onShareToggle={hangingServerMode ? async (protocol, currentlyShared) => {
          const r = await apiFetch("/api/hanging-protocols", { method: "POST", body: JSON.stringify({ action: currentlyShared ? "unshare" : "share", protocolId: protocol.id }) }).catch(() => null);
          if (!r || !r.ok) {
            toast(currentlyShared ? "Paylaşım kaldırılamadı; sunucu yanıt vermedi." : "Protokol paylaşılamadı; sunucu yanıt vermedi.", 5000);
            return;
          }
          const body = (await r.json().catch(() => null)) as { shared?: HangingProtocolShare[] } | null;
          if (Array.isArray(body?.shared)) setSharedProtocols(body.shared);
          toast(currentlyShared ? "Paylaşım kaldırıldı." : "Protokol kurumla paylaşıldı.", 4000);
        } : undefined}
      />}
    </div>
  );
}
