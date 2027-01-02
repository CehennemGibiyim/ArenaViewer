"use client";

import { buildReportSr, type EvidenceRef } from "@/lib/dicomSr";
import { dictationChunkStart, processDictation } from "@/lib/dictate";
import { applyDictionary, type DictEntry } from "@/lib/dictateDictionary";
import {
  DICTATED_FIELDS, addDictationUse, buildDictationEvidence, dictatedFields, evidenceSummary,
  reviewGate, textHashHex, type DictationLog, type ReviewedAnswer,
} from "@/lib/dictationEvidence";
import { appropriatenessFor, isValidIcd10 } from "@/lib/icd10";
import {
  ICD_APPROX_LABEL, emptyIcdCatalog, icdDisplayLine, rulesForScoring, suggestIcdWithInstitution,
  type InstitutionIcdCatalog,
} from "@/lib/icdCatalog";
import {
  SIGNATURE_METHODS, signatureNote, type SignatureMethod, type SignatureRecordView,
} from "@/lib/esign";
import { evaluateAddendum, summarizeAddendumSignatures } from "@/lib/reportAddendum";
import ReportDiffView from "@/components/ReportDiffView";
import { reportPlaceholders } from "@/lib/templateMacro";
import { filterTemplates, groupByIndication, indicationPicks, indicationSummary } from "@/lib/templateIndications";
import { DEFAULT_PREFS, isTemplateFavorite, toggleTemplateFavorite, type UserPrefs } from "@/lib/prefs";
import { loadStoredPrefs, saveStoredPrefs } from "@/lib/prefsStore";
import type { InstitutionIndication } from "@/lib/indicationCatalog";
import { cumNoteAutoMessage, decideCumNoteAuto, type CumNoteAutoMode } from "@/lib/doseNoteAuto";
import { pickStyleSample } from "@/lib/styleProfile";
import { findingHasRoi } from "@/lib/draftCitations";
import { REASON_CLASSES, REASON_CLASS_LABEL, REVIEW_REASON_MAX, classifyReason, isReasonClass, missingReviewReasons, needsReviewReason, normalizeReviewReason, reviewReasonLines } from "@/lib/findingReview";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useFocusTrap } from "@/lib/useFocusTrap";
import { fmtConf } from "@/lib/format";
import StructuredScorePanel from "@/components/StructuredScorePanel";
import PatientLetterModal from "@/components/PatientLetterModal";
import ReportTranslationModal from "@/components/ReportTranslationModal";
import LinkedFindingsText from "@/components/LinkedFindingsText";
import { measureSummary, measureSummaryText, parseMeasurements } from "@/lib/measureTable";
import { checkReportConsistency } from "@/lib/reportConsistency";
import { PEER_RESULTS, RESULT_LABELS, type PeerResult } from "@/lib/peerReview";
import { SHARE_TTL_HOURS, shareState } from "@/lib/share";
import ShareQrCard from "./ShareQrCard";
import { MACRO_GROUPS, macroById, macrosByGroup, type MacroGroup } from "@/lib/macros";
import type {
  Finding, FindingApprovalStatus, KeyImage, ModelCard, ReasonClass, ReportAddendum, ReportVersion, SavedReport, TemplateRow, UserInfo,
} from "@/lib/types";
import type { ScoreEntry } from "@/lib/scoreHistory";
import type { LoadedCtpSeries } from "@/lib/ctpSeries";

/** API'den dönen skor kayıt öğesi görünümü. */
type ScoreEntryView = Pick<
  ScoreEntry, "id" | "system" | "category" | "text" | "createdByName" | "reportStatus" | "status" | "createdAt"
>;
import { apiFetch } from "@/lib/csrfClient";
import { doseNoteLine, hasDoseNote, mergeDoseNote } from "@/lib/doseReportNote";
import { CUM_LEVEL_LABEL, type CumLevel, type CumThresholds } from "@/lib/doseCumulative";
import { INTENDED_USE, SHORT_DISCLAIMER, versionLine } from "@/lib/intendedUse";
import { buildLinkSnapshot, relinkSentence, resolveReportLinks, type StoredReportLink } from "@/lib/reportLinks";
import type { LinkedSentence } from "@/lib/sentenceLinks";

export interface ReportData {
  id?: number;
  status: "taslak" | "onaylandi";
  version?: number;
  studyUid: string;
  patientName: string;
  patientId: string;
  patientAge: string;
  patientSex: string;
  studyDate: string;
  modality: string;
  bodyPart: string;
  seriesDescription: string;
  institution: string;
  sliceCount: number;
  technique: string;
  findingsText: string;
  impression: string;
  recommendation: string;
  clinicalInfo: string;
  findings: Finding[];
  findingsApproval: Record<string, FindingApprovalStatus>;
  /** Reddedilen/düzenlenen bulgu gerekçeleri (bulgu id → metin); onay için zorunlu. */
  findingsReason: Record<string, string>;
  /** Onaylanan gerekçe sınıfları (bulgu id → sınıf); seçim yoksa kural önerisi gösterilir. */
  findingsReasonClass?: Record<string, ReasonClass>;
  /** Cümle → bulgu bağları (r-link): kayıtlı anlık görüntü + elle düzeltmeler. */
  findingLinks?: StoredReportLink[];
  engine: string;
  aiModel: string;
  modelCard: string;
  triageLevel: string;
  triageScore: number;
  approvedBy: string;
  doctorTitle: string;
  doctorRegNo: string;
  approvedAt: string | null;
  contentHash?: string;
  keyImageDataUrl: string;
  keyImages: KeyImage[];
  measurementsText: string;
  createdAt: string;
}

export type SaveResult = { ok: boolean; error?: string; data?: Partial<ReportData> };

/** `/api/dose/records` yanıtının raporda kullanılan kısmı (hasta kimliği yok). */
interface ReportDosePayload {
  thresholds: CumThresholds;
  summary: { totalDlp: number; studyCount: number; level: CumLevel };
}

interface Props {
  open: boolean;
  onClose: () => void;
  report: ReportData;
  user: UserInfo;
  onSave: (r: ReportData, action: "save" | "approve", opts?: {
    sendMeasurementSr?: boolean;
    /** r-dictate: dikte delili (yalnız onayda gönderilir). */
    dictation?: unknown;
  }) => Promise<SaveResult>;
  onGotoSlice?: (sliceNumber: number) => void;
  /** Cümleye tıklandığında ilgili bulguyu vurgular (r-link). */
  onGotoFinding?: (findingId: string, sliceNumber: number) => void;
  /** Sürüm geri yüklendiğinde üst bileşeni (Workstation) taze içerikle günceller. */
  onRestored?: (patch: Partial<ReportData>) => void;
  /** Anahtar kesitlerin DICOM başvuruları (SR kanıt listesi); yoksa SR başvurusuz üretilir. */
  srEvidence?: EvidenceRef | null;
  /** AUTH_MODE=hesap'ta onay sahibi oturumla doğrulanmış sayılır; demo modunda false. */
  sessionIdentity?: boolean;
  /** Hekimin geçmiş raporları — üslup örneği seçimi için (taslak izlenimde kullanılır). */
  priorReports?: SavedReport[];
  /**
   * Elektronik istem formundan (MWL/HBYS) gelen endikasyon. Klinik bilgi
   * boşsa uygunluk puanı **bu metinden** hesaplanır ve kaynağı yazılır;
   * klinik bilgi girilirse o önceliklidir (hekimin kendi metni).
   */
  orderIndication?: string;
  /** Aktif yüklü seri (a-stroke): skor panelinde CTP ROI eğrisi üretimi için. */
  ctpSeries?: LoadedCtpSeries | null;
  /** Eksik PACS lazy seriyi CTP öncesi tamamlama (a-stroke); panelden iletilir. */
  onPrepareCtpSeries?: () => Promise<boolean>;
}

// ───────── Web Speech API (Türkçe dikte) ─────────
interface SpeechRec {
  lang: string; continuous: boolean; interimResults: boolean;
  onresult: ((e: { resultIndex: number; results: ArrayLike<{ isFinal: boolean; 0: { transcript: string } }> }) => void) | null;
  onend: (() => void) | null; onerror: (() => void) | null; start(): void; stop(): void;
}
type SpeechCtor = new () => SpeechRec;

/**
 * Dikte komutları ve tıbbi sözlük `src/lib/dictate.ts` içinde uygulanır:
 * sayı sözcükleri, noktalama ("virgül", "iki nokta üst üste"), ölçü birimleri
 * ("milimetre" → mm) ve tipik ASR bozuklukları ("akciger" → akciğer).
 */
/** Kurum dikte sözlüğü oturum içinde bir kez çekilir (r-dictate). */
let dictateDictCache: DictEntry[] | null = null;

function MicButton({ onText, onClear, onUndo, onDictated }: {
  onText: (t: string) => void;
  onClear?: () => void;
  /** "geri al" komutu: son dikte eklemesini geri alır; başarıysa true döner. */
  onUndo?: () => boolean;
  /** r-dictate: kullanım kaydı (karakter + düzeltme sayısı) — delilin girdisi. */
  onDictated?: (chars: number, corrections: number) => void;
}) {
  const [on, setOn] = useState(false);
  const [hint, setHint] = useState("");
  const dict = useRef<DictEntry[] | null>(dictateDictCache);
  const rec = useRef<SpeechRec | null>(null);
  const stop = () => { rec.current?.stop(); };
  const toggle = () => {
    if (on) { stop(); return; }
    const w = window as unknown as { SpeechRecognition?: SpeechCtor; webkitSpeechRecognition?: SpeechCtor };
    const C = w.SpeechRecognition ?? w.webkitSpeechRecognition;
    if (!C) { alert("Bu tarayıcı konuşma tanımayı desteklemiyor (Chrome/Edge önerilir)."); return; }
    // Sözlük yüklenemezse dikte çalışmaya devam eder (özellik sessizce kaybolmaz).
    if (dict.current === null) {
      void fetch("/api/dictate/dictionary", { credentials: "same-origin" })
        .then((res) => (res.ok ? res.json() : null))
        .then((d: { entries?: DictEntry[] } | null) => {
          dict.current = Array.isArray(d?.entries) ? d.entries : [];
          dictateDictCache = dict.current;
        })
        .catch(() => { dict.current = []; });
    }
    const r = new C();
    r.lang = "tr-TR"; r.continuous = true; r.interimResults = false;
    r.onresult = (e) => {
      let s = "";
      for (let i = e.resultIndex; i < e.results.length; i++) if (e.results[i].isFinal) s += e.results[i][0].transcript;
      if (!s.trim()) return;
      const d = processDictation(s);
      if (d.commands.includes("temizle")) {
        onClear?.();
        setHint(" alan temizlendi");
      } else if (d.commands.includes("geriAl")) {
        setHint(onUndo?.() ? " son dikte geri alındı" : " geri alınacak dikte yok (alan o zamandan beri değişmiş olabilir)");
      } else {
        const corrected = applyDictionary(d.text, dict.current ?? []);
        // Düzeltme sayısı: sözlük/normalizasyon metni gerçekten değiştirdiyse 1.
        onDictated?.(corrected.length, corrected !== d.text ? 1 : 0);
        onText(corrected + " ");
        setHint(d.commands.length > 0 ? ` komut: ${d.commands.join(", ")}` : "");
      }
    };
    r.onend = () => { setOn(false); setHint(""); };
    r.onerror = () => { setOn(false); setHint(" dinleme hatası — tekrar deneyin"); };
    rec.current = r;
    r.start();
    setOn(true);
  };
  return (
    <span className="inline-flex items-center">
      <button type="button" data-help-id="rapor-dikte" onClick={toggle} title="Sesle dikte (Türkçe). Komutlar: nokta, virgül, iki nokta, yeni satır, yeni paragraf, temizle; sayılar ve tıbbi terimler otomatik düzeltilir." className={`ml-2 rounded px-1.5 text-[10px] font-bold ${on ? "animate-pulse bg-rose-500 text-white" : "bg-[var(--sl200)] text-[var(--sl700)] hover:bg-[var(--sl300)]"}`}>
        {on ? "● dinliyor" : "🎤 dikte"}
      </button>
      {hint && <span className="ml-1 text-[9px] italic text-[var(--sl500)]">{hint}</span>}
    </span>
  );
}

/** Rapor metin alanı. Modül seviyesinde tanımlıdır; render sırasında bileşen oluşturulmaz. */
function ReportField({ name, rows, value, editing, onChange, onMic, onClear, onUndo, onGotoSlice, onClose, field, onDictated }: {
  name: string;
  rows: number;
  value: string;
  editing: boolean;
  onChange: (v: string) => void;
  onMic: (t: string) => void;
  /** "temizle" sesli komutu bu alanı boşaltır. */
  onClear?: () => void;
  /** "geri al" sesli komutu son dikte eklemesini geri alır. */
  onUndo?: () => boolean;
  onGotoSlice?: (sliceNumber: number) => void;
  onClose: () => void;
  /** r-dictate: dikte kaydının anahtarı (alan başına delil). */
  field?: "technique" | "findingsText" | "impression" | "recommendation";
  /** r-dictate: dikte kullanımını kaydeder (alan + karakter + düzeltme). */
  onDictated?: (field: "technique" | "findingsText" | "impression" | "recommendation", chars: number, corrections: number) => void;
}) {
  const linkify = (text: string) =>
    text.split(/(Kesit \d+)/g).map((part, i) => {
      const m = /^Kesit (\d+)$/.exec(part);
      return m && onGotoSlice ? (
        <button key={i} type="button" className="font-semibold text-[#0e7490] underline decoration-dotted print:no-underline" data-help-id="kesite-git" onClick={() => { onGotoSlice(Number(m[1])); onClose(); }}>{part}</button>
      ) : (<span key={i}>{part}</span>);
    });
  return (
    <div>
      <div className="flex items-center font-bold uppercase text-[var(--sl900)]">{name}{editing && (
        <MicButton
          onText={onMic}
          onClear={onClear}
          onUndo={field ? onUndo : undefined}
          onDictated={field ? (chars, corrections) => onDictated?.(field, chars, corrections) : undefined}
        />
      )}</div>
      {editing ? <textarea aria-label={`${name} bölümü metni`} value={value} onChange={(e) => onChange(e.target.value)} rows={rows} className="mt-1 w-full rounded border border-[var(--sl300)] p-2 text-xs" /> : <p className="mt-0.5 whitespace-pre-wrap">{linkify(value)}</p>}
    </div>
  );
}

const STATUS_TR: Record<FindingApprovalStatus, string> = { onaylandi: "✓ Radyolog onayladı", reddedildi: "✗ Reddedildi", duzenlendi: "✎ Düzenlendi", bekliyor: "Onay bekliyor" };

export default function ReportPrintModal({ open, onClose, report: initial, user, onSave, onGotoSlice, onGotoFinding, srEvidence = null, sessionIdentity = false, priorReports = [], onRestored, orderIndication = "", ctpSeries = null, onPrepareCtpSeries }: Props) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const confirmRef = useRef<HTMLDivElement>(null);
  const [report, setReport] = useState<ReportData>(initial);
  // r-dictate: oturum süresince dikte kullanımı; onayda delile dönüşür.
  const [dictLog, setDictLog] = useState<DictationLog>({});
  // "geri al" sesli komutu: son dikte eklemesinin anlık görüntüsü (alan + önce/sonra).
  const [micUndo, setMicUndo] = useState<{ field: "technique" | "findingsText" | "impression" | "recommendation"; prev: string; next: string } | null>(null);
  const [reviewed, setReviewed] = useState<ReviewedAnswer>("bos");
  const noteDictation = useCallback((field: "technique" | "findingsText" | "impression" | "recommendation", chars: number, corrections: number) => {
    setDictLog((log) => addDictationUse(log, field, chars, { corrections }));
  }, []);
  // r-link: bağlar metinden otomatik hesaplanır, kayıtlı **elle** düzeltmeler
  // yeniden uygulanır. Kaydetmede tam anlık görüntü rapora yazılır.
  const linkTargets = useMemo(
    () => report.findings.map((f) => ({
      id: f.id, label: `${f.label} ${f.anatomicalLocation}`.trim(),
      keySliceNumber: f.keySliceNumber, sliceIndex: f.sliceIndex,
    })),
    [report.findings],
  );
  // Tek kaynak `report.findingLinks`: otomatik bağ metinden türetilir, elle
  // düzeltmeler kayıttan uygulanır — ayrı ekran durumu tutulmaz (kayma olmaz).
  const links: LinkedSentence[] = useMemo(
    () => resolveReportLinks(report.findingsText, linkTargets, report.findingLinks ?? []).links,
    [report.findingsText, linkTargets, report.findingLinks],
  );
  const [editing, setEditing] = useState(false);
  const [dialog, setDialog] = useState(false);
  const [busy, setBusy] = useState(false);
  // Odak tuzağı: rapor penceresi ve üstteki onay diyaloğu (i-a11y).
  useFocusTrap(dialogRef, open);
  useFocusTrap(confirmRef, open && dialog);
  // Rapor gövdesi çeviri önizlemesi (i18n-report-body)
  const [translateOpen, setTranslateOpen] = useState(false);
  // Hasta mektubu (d-patient-letter)
  const [letterOpen, setLetterOpen] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  /** Hastanın kayıtlı çalışmalarındaki kümülatif doz (rapora not eklemek için). */
  const [cumDose, setCumDose] = useState<ReportDosePayload | null>(null);
  const [cumBusy, setCumBusy] = useState(false);
  const [cumMsg, setCumMsg] = useState("");
  /** Kurum politikası: kümülatif doz cümlesi taslağa otomatik eklensin mi? */
  const [cumAuto, setCumAuto] = useState<CumNoteAutoMode>("kapali");
  /** Otomatik ekleme rapor başına **bir kez** (aynı raporda döngü yok). */
  const cumAutoDone = useRef<string>("");
  // Klinik soru (a-vlm): varsayılan KAPALI; açılırsa sunucu kimlik kalıplarını
  // reddeder ve yalnız ekranlanmış metin LLM istemine girer.
  const [useClinicalQuestion, setUseClinicalQuestion] = useState(false);
  const [clinicalQuestion, setClinicalQuestion] = useState("");
  const [draftMsg, setDraftMsg] = useState("");
  /** Taslak izlenimin hekim üslubuna yüzeysel yakınlığı (r-genai). */
  const [styleNote, setStyleNote] = useState("");
  /**
   * r-genai — üslup skorunun doğrulanması: skorun hangi bozulmalara **duyarsız**
   * olduğunu gösterir. Skorun kendisi değişmez; yüksek skorun «iyi rapor»
   * sanılmaması için uyarı satırı olarak basılır.
   */
  const [styleValidationNote, setStyleValidationNote] = useState("");
  /** Taslağın dayandığı kesitler — yalnız gerçekten eşleşen bulgular (r-style-cite). */
  const [citations, setCitations] = useState<{ label: string; slice: number; via: string; id?: string | null; roi?: boolean }[]>([]);
  const [citeTotal, setCiteTotal] = useState(0);
  /** Taslakta hiçbir doğrulanmış bulguya dayanmayan cümle sayısı (yüzeysel denetim). */
  const [uncitedSentences, setUncitedSentences] = useState(0);

  // Kümülatif doz: raporun çalışması için bir kez (panelde toplanmış özetler).
  useEffect(() => {
    if (!open || !initial.studyUid) return;
    let live = true;
    void (async () => {
      const r = await apiFetch(`/api/dose/records?studyUid=${encodeURIComponent(initial.studyUid)}`).catch(() => null);
      if (!r || !r.ok) return;
      const body = (await r.json().catch(() => null)) as ReportDosePayload | null;
      if (!live || !body) return;
      setCumDose(body);
    })();
    return () => { live = false; };
  }, [open, initial.studyUid]);

  // Kurum politikası: rapor penceresi açılınca bir kez okunur.
  useEffect(() => {
    if (!open) return;
    let live = true;
    void (async () => {
      const r = await apiFetch("/api/dose/cum-note-auto").catch(() => null);
      if (!r || !r.ok) return;
      const b = (await r.json().catch(() => null)) as { mode?: CumNoteAutoMode } | null;
      if (live && b?.mode) setCumAuto(b.mode);
    })();
    return () => { live = false; };
  }, [open]);

  /**
   * Politika açıksa ve kayıtlı doz varsa cümleyi **taslağa** ekler. Rapor
   * başına bir kez çalışır; raporda zaten cümle varsa dokunmaz ve bunu yazar
   * (sessiz değişiklik yok). Toplam değişince güncelleme hekimin düğmesindedir.
   */
  useEffect(() => {
    if (!open || !cumDose || cumAuto !== "acik") return;
    const key = `${initial.studyUid}:${report.id ?? "yeni"}:${report.version ?? ""}`;
    if (cumAutoDone.current === key) return;
    const d = decideCumNoteAuto({
      mode: cumAuto,
      status: report.status,
      studyCount: cumDose.summary.studyCount,
      recommendation: report.recommendation,
    });
    cumAutoDone.current = key;
    const dose = cumDose.summary;
    const thresholds = cumDose.thresholds;
    const recommendation = report.recommendation;
    // Durum güncellemeleri mikro-görevde: effect gövdesinde eşzamanlı setState yok.
    void Promise.resolve().then(() => {
      if (!d.insert) {
        if (d.reason === "zaten-var" || d.reason === "doz-yok") setCumMsg(cumNoteAutoMessage(d.reason));
        return;
      }
      const line = doseNoteLine({
        totalDlp: dose.totalDlp,
        studyCount: dose.studyCount,
        level: dose.level,
        thresholds,
      });
      setReport((r) => ({ ...r, recommendation: mergeDoseNote(recommendation, line) }));
      setCumMsg(cumNoteAutoMessage("hazir"));
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, cumDose, cumAuto, report.status, report.recommendation, report.studyUid, report.id, report.version]);

  const [templates, setTemplates] = useState<TemplateRow[]>([]);
  /** Kuruma özel endikasyon kataloğu (r-template): öneri listesini genişletir. */
  const [instIndications, setInstIndications] = useState<InstitutionIndication[]>([]);
  /** Eklenen ICD-10 kodları (rapora yazılan öneriler; kodlama hekime aittir). */
  const [icdCodes, setIcdCodes] = useState<string[]>([]);
  /** Kurum kodlama veritabanı (d-icd): kendi kodları + kendi uygunluk kuralları. */
  const [icdCatalog, setIcdCatalog] = useState<InstitutionIcdCatalog>(() => emptyIcdCatalog());
  // Elektronik imza kaydı (kayıt/denetim; NES sağlayıcısı yoksa nesne nitelikli değildir)
  const [sigOpen, setSigOpen] = useState(false);
  const [sigMethod, setSigMethod] = useState<SignatureMethod>("hesap-parola-mfa");
  const [sigAck, setSigAck] = useState(false);
  const [sigBusy, setSigBusy] = useState(false);
  const [sigMsg, setSigMsg] = useState("");
  const [sigRecords, setSigRecords] = useState<SignatureRecordView[]>([]);
  // NES sağlayıcı durumu: nitelikli yöntem yalnız canlı sağlayıcı + makbuz
  // doğrulama anahtarı birlikte varsa seçilebilir (sahte servis nitelikli imza üretmez).
  const [nesStatus, setNesStatus] = useState<{ mode: string; receiptVerificationConfigured: boolean; note: string } | null>(null);
  const [tplQuery, setTplQuery] = useState("");
  // Şablon favorileri (kullanıcı tercihi): cihaz kopyası + sunucu PATCH.
  const [tplFavs, setTplFavs] = useState<string[]>(() => loadStoredPrefs()?.templateFavorites ?? []);
  const [tplFavOnly, setTplFavOnly] = useState(false);
  const [tplSel, setTplSel] = useState("");
  const [tplFavError, setTplFavError] = useState("");
  const [versions, setVersions] = useState<ReportVersion[]>([]);
  const [addenda, setAddenda] = useState<ReportAddendum[]>([]);
  // Yapılandırılmış skorlama kayıt öğeleri (r-structured-score geçmişi).
  const [scoreEntries, setScoreEntries] = useState<ScoreEntryView[]>([]);
  const [addText, setAddText] = useState("");
  const [showVersions, setShowVersions] = useState(false);
  const [diffPair, setDiffPair] = useState<number | null>(null);
  const [restoreBusy, setRestoreBusy] = useState(false);
  const [restoreMsg, setRestoreMsg] = useState("");
  // ikinci okuma (peer review)
  const [peerList, setPeerList] = useState<{ id: number; result: string; discrepancyType: string; note: string; reviewedByName: string; createdAt: string }[]>([]);
  const [peerResult, setPeerResult] = useState<PeerResult>("uyumlu");
  const [peerType, setPeerType] = useState("");
  const [peerNote, setPeerNote] = useState("");
  const [peerMsg, setPeerMsg] = useState("");
  // süreli paylaşım bağlantısı
  const [shares, setShares] = useState<{ token: string; reportId: number | null; expiresAt: string | Date; revokedAt: string | Date | null; accessCount: number; maxAccessCount?: number | null; createdAt: string | Date; protected?: boolean }[]>([]);
  const [shareTtl, setShareTtl] = useState<number>(24);
  // Alıcı erişim kodu (f-share): boş bırakılırsa bağlantı eski davranışla açıktır.
  const [shareCode, setShareCode] = useState("");
  // Bağlantı düzeyi kod zorunluluğu (f-share): kurum politikasına eklenir, gevşetemez.
  const [shareRequireCode, setShareRequireCode] = useState(false);
  // Azami görüntüleme sayısı (f-share): boş = sınırsız.
  const [shareMaxViews, setShareMaxViews] = useState("");
  const [shareMsg, setShareMsg] = useState("");
  // Son oluşturulan bağlantının QR'ı (kod QR'a gömülmez; kart ayrı gösterir).
  const [shareQr, setShareQr] = useState<{ url: string; code: string } | null>(null);
  // createdAt yoksa yazdırma başlığında tutulacak yedik zaman damgası (mount anında bir kez).
  const [createdFallback] = useState(() => Date.now());

  // Rapor açılışında veya ilk veri değiştiğinde formu sıfırla (render sırasında korumalı durum güncellemesi).
  const [prevForm, setPrevForm] = useState<{ initial: ReportData; open: boolean }>({ initial, open });
  if (prevForm.initial !== initial || prevForm.open !== open) {
    setPrevForm({ initial, open });
    setReport(initial);
    setError("");
    setEditing(false);
    setIcdCodes([]);
    setSigOpen(false);
    setSigRecords([]);
  }

  // ICD-10 önerileri: rapor metnine göre yaklaşık eşleme (hekim onayı şart).
  const icdText = `${report.findingsText ?? ""} ${report.impression ?? ""}`;
  // Şablon yer tutucuları ([BOYUT] vb.): onay öncesi görünür olmalı.
  const leftPlaceholders = reportPlaceholders(report);
  // Kurum kodları listede önce gelir; yerleşik yaklaşık eşleme arkadan eklenir.
  const icdSuggest = useMemo(
    () => suggestIcdWithInstitution(icdText, icdCatalog.entries, 5),
    [icdText, icdCatalog.entries],
  );
  /** Uygunluk girdisi: hekimin klinik bilgisi > istem formu endikasyonu. */
  const indicationText = (report.clinicalInfo ?? "").trim() || String(orderIndication ?? "").trim();
  const indicationSource = (report.clinicalInfo ?? "").trim()
    ? "klinik bilgi"
    : String(orderIndication ?? "").trim() ? "istem formu (MWL/HBYS)" : "";
  const icdAppropriate = useMemo(
    () => (indicationText
      ? appropriatenessFor(report.modality, report.bodyPart, indicationText, {
        institutionRules: rulesForScoring(icdCatalog.rules),
      })
      : null),
    [indicationText, report.modality, report.bodyPart, icdCatalog.rules],
  );
  // Rapor metni ↔ kayıtlı ölçümler tutarlılığı (kural tabanlı; onayı engellemez).
  // w-pacs: TID 1500 gönderimi **varsayılan** — PACS yapılandırılmışsa açık,
  // değilse kapalı. Varsayılan sunucudan bir kez okunur (yalnız evet/hayır);
  // kullanıcı onay ekranında değiştirirse o tercih korunur.
  const [srAutoSend, setSrAutoSend] = useState(false);
  const [srPrefTouched, setSrPrefTouched] = useState(false);
  // w-pacs: PACS yapılandırması yalnız «evet/hayır» olarak okunur. Hata
  // yutulur — bu bilgi okunamazsa kutu kapalı kalır (güvenli taraf), onay
  // akışı bundan etkilenmez. Kullanıcı kutuyu değiştirdiyse varsayılan ezmez.
  const [srPrefHint, setSrPrefHint] = useState("");
  useEffect(() => {
    if (!open) return;
    let alive = true;
    void Promise.resolve().then(async () => {
      const r = await apiFetch("/api/pacs/ready").catch(() => null);
      if (!alive || !r?.ok) return;
      const d = (await r.json().catch(() => null)) as { configured?: boolean; reason?: string } | null;
      if (!alive || !d) return;
      setSrPrefHint(d.reason ?? "");
      setSrAutoSend((cur) => (srPrefTouched ? cur : !!d.configured));
    });
    return () => { alive = false; };
  }, [open, srPrefTouched]);
  const consistencySource = `${report.clinicalInfo ?? ""}\n${report.technique ?? ""}\n${report.findingsText ?? ""}\n${report.impression ?? ""}\n${report.recommendation ?? ""}`;
  const consistency = useMemo(
    () => checkReportConsistency(consistencySource, report.measurementsText ?? ""),
    [consistencySource, report.measurementsText],
  );

  const loadSignatures = useCallback(async (id: number) => {
    try {
      const r = await apiFetch(`/api/reports/${id}/signature`);
      if (!r.ok) return;
      const d = (await r.json()) as {
        records?: SignatureRecordView[];
        nes?: { mode: string; receiptVerificationConfigured: boolean; note: string };
      };
      setSigRecords(Array.isArray(d.records) ? d.records : []);
      if (d.nes) setNesStatus(d.nes);
    } catch { /* kayıt listesi yüklenemezse sessiz geç */ }
  }, []);

  const signReport = useCallback(async () => {
    if (!report.id) return;
    setSigBusy(true);
    setSigMsg("");
    try {
      const r = await apiFetch(`/api/reports/${report.id}/signature`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ method: sigMethod }),
      });
      const d = (await r.json().catch(() => ({}))) as { error?: string };
      if (!r.ok) setSigMsg(d.error ?? "İmza kaydı oluşturulamadı.");
      else { setSigAck(false); await loadSignatures(report.id); setSigMsg("İmza kaydı denetim zincirine işlendi."); }
    } catch { setSigMsg("Ağ hatası — imza kaydı oluşturulamadı."); }
    finally { setSigBusy(false); }
  }, [report.id, sigMethod, loadSignatures]);

  /** Saklanan makbuzu yeniden doğrular; sonuç denetim zincirine yazılır. */
  const reverifyReceipts = useCallback(async () => {
    if (!report.id) return;
    setSigBusy(true);
    setSigMsg("");
    try {
      const r = await apiFetch(`/api/reports/${report.id}/signature/verify`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: "{}",
      });
      const d = (await r.json().catch(() => ({}))) as {
        ok?: boolean; error?: string; skipped?: number;
        results?: { auditId: number; status: string; summary: string; warnings: string[] }[];
      };
      if (!r.ok || !d.ok) { setSigMsg(d.error ?? `Doğrulama başarısız (${r.status})`); return; }
      const first = d.results?.[0];
      setSigMsg(
        `Doğrulama: ${d.results?.length ?? 0} kayıt · ${first ? first.summary : ""}`
        + `${d.skipped ? ` · ${d.skipped} kayıt delil taşımadığı için atlandı` : ""}`,
      );
      await loadSignatures(report.id);
    } catch { setSigMsg("Ağ hatası — makbuz doğrulanamadı."); }
    finally { setSigBusy(false); }
  }, [report.id, loadSignatures]);

  const loadDetail = useCallback(async (id: number) => {
    const r = await apiFetch(`/api/reports/${id}`);
    if (!r.ok) return;
    const d = (await r.json()) as { versions: ReportVersion[]; addenda: ReportAddendum[] };
    setVersions(d.versions);
    setAddenda(d.addenda);
    void loadSignatures(id);
    // Skor kayıt öğelerini yükle (r-structured-score geçmişi).
    apiFetch(`/api/reports/${id}/score-entries`).then((sr) => (sr.ok ? sr.json() : null)).then((sd: { entries?: ScoreEntryView[] } | null) => {
      if (sd?.entries) setScoreEntries(sd.entries);
    }).catch(() => {});
    apiFetch("/api/shares").then((sr) => (sr.ok ? sr.json() : null)).then((sd: { shares?: typeof shares } | null) => {
      if (sd?.shares) setShares(sd.shares.filter((x) => x.reportId === id));
    }).catch(() => {});
    apiFetch(`/api/reports/${id}/peer-reviews`).then((pr) => (pr.ok ? pr.json() : null)).then((pd: { reviews?: typeof peerList } | null) => {
      if (pd?.reviews) setPeerList(pd.reviews);
    }).catch(() => {});
  }, [loadSignatures]);
  useEffect(() => {
    if (!open) return;
    apiFetch("/api/templates").then((r) => (r.ok ? r.json() : [])).then((t: TemplateRow[]) => setTemplates(t)).catch(() => {});
    // Kurum kataloğu okunamazsa rapor ekranı çalışmaya devam eder (yerleşik öneriler).
    apiFetch("/api/templates/indications")
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { entries?: InstitutionIndication[] } | null) => setInstIndications(Array.isArray(d?.entries) ? d.entries : []))
      .catch(() => {});
    // Kurum kodlama veritabanı (d-icd) okunamazsa ekran yerleşik eşlemeyle çalışır.
    apiFetch("/api/templates/icd")
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { entries?: unknown; rules?: unknown } | null) => {
        setIcdCatalog({
          entries: Array.isArray(d?.entries) ? (d!.entries as InstitutionIcdCatalog["entries"]) : [],
          rules: Array.isArray(d?.rules) ? (d!.rules as InstitutionIcdCatalog["rules"]) : [],
        });
      })
      .catch(() => {});
  }, [open]);
  useEffect(() => {
    void (async () => {
      if (open && report.id) await loadDetail(report.id);
      else { setVersions([]); setAddenda([]); }
    })();
  }, [open, report.id, report.version, loadDetail]);

  const card = useMemo<ModelCard | null>(() => { try { return report.modelCard ? (JSON.parse(report.modelCard) as ModelCard) : null; } catch { return null; } }, [report.modelCard]);

  // Endikasyon sözlüğü (r-template): öneriler modalite + bölgeye göre gelir,
  // seçim süzgeci yazım/boşluk farkından etkilenmez.
  const [tplIndication, setTplIndication] = useState("");
  const tplPicks = useMemo(
    () => indicationPicks(templates, report.modality, report.bodyPart, instIndications),
    [templates, report.modality, report.bodyPart, instIndications],
  );
  const tplFiltered = filterTemplates(templates, { modality: report.modality, q: tplQuery, indication: tplIndication, favorites: tplFavs, favoritesOnly: tplFavOnly });
  const tplGroups = useMemo(
    () => groupByIndication(filterTemplates(templates, { modality: report.modality, q: tplQuery, favoritesOnly: tplFavOnly, favorites: tplFavs }), tplPicks),
    [templates, report.modality, tplQuery, tplPicks, tplFavOnly, tplFavs],
  );

  /** Son uygulanan şablonu favorilere ekler/kaldırır; cihaz + sunucu yazar, hata görünür. */
  const toggleTplFav = async () => {
    if (!tplSel) return;
    const next = toggleTemplateFavorite(tplFavs, tplSel);
    setTplFavs(next);
    setTplFavError("");
    const deviceOk = saveStoredPrefs({ ...(loadStoredPrefs() ?? DEFAULT_PREFS), templateFavorites: next } as UserPrefs);
    if (!deviceOk) setTplFavError("Favori bu cihaza kaydedilemedi (tarayıcı depolaması kapalı).");
    try {
      const r = await apiFetch("/api/profile/preferences", {
        method: "PATCH", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ templateFavorites: next }),
      });
      const d = (await r.json().catch(() => ({}))) as { ok?: boolean; prefs?: UserPrefs; error?: string };
      if (r.ok && d.prefs) {
        setTplFavs(d.prefs.templateFavorites);
        saveStoredPrefs({ ...(loadStoredPrefs() ?? DEFAULT_PREFS), templateFavorites: d.prefs.templateFavorites } as UserPrefs);
      } else if (!deviceOk) {
        setTplFavError(`Favori kaydedilemedi: ${d.error ?? `HTTP ${r.status}`}`);
      } else {
        setTplFavError("Favori bu cihazda saklandı; sunucuya yazılamadı (oturum/demo?).");
      }
    } catch {
      if (deviceOk) setTplFavError("Favori bu cihazda saklandı; sunucuya ulaşılamadı.");
    }
  };

  /**
   * Ek metni yazılmadan ÖNCE aynı saf politika çalıştırılır (sunucu da aynı
   * kararı verir): boş/anlamsız ya da rapordaki metnin aynısı olan ek
   * kaydedilemez. Kullanıcı hatayı sunucuya gitmeden görür.
   */
  const addDecision = useMemo(() => evaluateAddendum({
    text: addText,
    status: report.status,
    reportTexts: [report.technique, report.findingsText, report.impression, report.recommendation],
    snapshotRaw: versions[0]?.snapshot ?? null,
  }), [addText, report.status, report.technique, report.findingsText, report.impression, report.recommendation, versions]);

  /** Eklerin imza kaydıyla eşleşmesi: imzasız ek sessizce "tamam" sayılmaz. */
  const addSeal = useMemo(
    () => summarizeAddendumSignatures(addenda.map((a) => ({ id: a.id })), sigRecords.map((r) => r.addendumId)),
    [addenda, sigRecords],
  );

  if (!open) return null;
  const approved = report.status === "onaylandi";
  const canWrite = true;
  const pending = report.findings.filter((f) => (report.findingsApproval[f.id] ?? "bekliyor") === "bekliyor").length;
  const missingReasons = missingReviewReasons(report.findings, report.findingsApproval, report.findingsReason);
  const reasonLines = reviewReasonLines(report.findings, report.findingsApproval, report.findingsReason, report.findingsReasonClass);
  // Yazarken ham metin tutulur (boşluk silinmesin); kırpma/sadeleştirme kayıt ve çıktı anında yapılır.
  const setReason = (id: string, text: string) =>
    set("findingsReason", { ...report.findingsReason, [id]: text.slice(0, REVIEW_REASON_MAX) });
  const setReasonClass = (id: string, cls: ReasonClass) =>
    set("findingsReasonClass", { ...(report.findingsReasonClass ?? {}), [id]: cls });
  const set = <K extends keyof ReportData>(k: K, v: ReportData[K]) => setReport((r) => ({ ...r, [k]: v }));
  const append = (k: "technique" | "findingsText" | "impression" | "recommendation") => (t: string) => {
    // Cümle başı büyük harf parça başında da uygulanır (önceki metin bilinir);
    // durum arada ilerlediyse `undoMic`'in birebir karşılaştırması güvenle no-op olur.
    const prev = report[k];
    const next = (prev + (prev && !prev.endsWith(" ") && !prev.endsWith("\n") ? " " : "") + dictationChunkStart(prev, t)).trimStart();
    setMicUndo({ field: k, prev, next });
    setReport((r) => ({ ...r, [k]: (r[k] + (r[k] && !r[k].endsWith(" ") && !r[k].endsWith("\n") ? " " : "") + dictationChunkStart(r[k], t)).trimStart() }));
  };
  /** "geri al": son dikte eklemesini geri alır. Alan o zamandan beri değiştiyse (elle yazıldı/silindi) dokunmaz. */
  const undoMic = (): boolean => {
    if (!micUndo || report[micUndo.field] !== micUndo.next) return false;
    set(micUndo.field, micUndo.prev);
    setMicUndo(null);
    return true;
  };

  /**
   * Kümülatif doz cümlesini **Öneri** alanına ekler.
   *
   * Kayıtlı doz yoksa cümle eklenmez: «0 çalışmada toplam 0,0 mGy·cm» yazmak
   * raporda anlamsız bir gürültü olur; hekime önce doz panelinden kaydetmesini
   * söyleyen bir mesaj bırakılır. Cümle idempotenttir (ikinci basış çoğaltmaz).
   */
  const insertDoseNote = async () => {
    setCumBusy(true); setCumMsg("");
    try {
      let data = cumDose;
      if (!data) {
        const r = await apiFetch(`/api/dose/records?studyUid=${encodeURIComponent(initial.studyUid)}`);
        const body = (await r.json().catch(() => ({}))) as ReportDosePayload & { error?: string };
        if (!r.ok) { setCumMsg(`Kümülatif doz alınamadı: ${body.error ?? `HTTP ${r.status}`}`); return; }
        data = body;
        setCumDose(body);
      }
      if (!data.summary.studyCount) {
        setCumMsg("Bu hasta için kayıtlı doz yok: doz panelinde «Bu raporu toplama ekle» ile kaydedin.");
        return;
      }
      const line = doseNoteLine({
        totalDlp: data.summary.totalDlp,
        studyCount: data.summary.studyCount,
        level: data.summary.level,
        thresholds: data.thresholds,
      });
      const had = hasDoseNote(report.recommendation);
      set("recommendation", mergeDoseNote(report.recommendation, line));
      setCumMsg(had ? "Kümülatif doz cümlesi güncellendi (tek cümle)." : "Kümülatif doz notu Öneri alanına eklendi.");
    } catch (e) {
      setCumMsg(`Kümülatif doz alınamadı: ${e instanceof Error ? e.message : "bilinmeyen hata"}`);
    } finally {
      setCumBusy(false);
    }
  };

  const cycle = (id: string) => {
    const order: FindingApprovalStatus[] = ["bekliyor", "onaylandi", "reddedildi", "duzenlendi"];
    const cur = report.findingsApproval[id] ?? "bekliyor";
    set("findingsApproval", { ...report.findingsApproval, [id]: order[(order.indexOf(cur) + 1) % order.length] });
  };

  /** Elle bağ düzeltmesi: tek kaynak rapor nesnesidir (ekran türetilir). */
  const relink = (index: number, findingId: string | null) => {
    const next = relinkSentence(links, index, findingId, linkTargets);
    setReport((r) => ({ ...r, findingLinks: buildLinkSnapshot(next) }));
  };

  const save = async (action: "save" | "approve") => {
    setBusy(true); setError("");
    // r-dictate: dikte kullanıldıysa onaydan önce gözden geçirme sorusu yanıtlanmalı.
    if (action === "approve") {
      const gate = reviewGate(dictLog, reviewed);
      if (gate) { setBusy(false); setError(gate); return; }
    }
    // Delil: alan özetleri (SHA-256) + gözden geçirme cevabı. Dikte yoksa undefined.
    let dictation: unknown;
    if (action === "approve" && dictatedFields(dictLog).length > 0) {
      const hashes: Partial<Record<(typeof DICTATED_FIELDS)[number], string>> = {};
      for (const f of dictatedFields(dictLog)) hashes[f] = await textHashHex(report[f]);
      dictation = buildDictationEvidence({ log: dictLog, hashes, reviewed, reviewedAt: reviewed === "bos" ? null : new Date() });
    }
    const res = await onSave(report, action, action === "approve"
      ? { sendMeasurementSr: srAutoSend, ...(dictation ? { dictation } : {}) }
      : undefined);
    setBusy(false);
    if (!res.ok) { setError(res.error ?? "İşlem başarısız"); return; }
    if (res.data) setReport((r) => ({ ...r, ...res.data }));
    setDialog(false); setEditing(false);
  };

  const applyTemplate = (id: string) => {
    const t = templates.find((x) => String(x.id) === id);
    if (!t) return;
    setReport((r) => ({ ...r, technique: t.technique || r.technique, findingsText: t.findings || r.findingsText, impression: t.impression || r.impression, recommendation: t.recommendation || r.recommendation }));
  };
  const saveTemplate = async () => {
    const name = window.prompt("Şablon adı", `${report.modality} ${report.bodyPart} — özel`);
    if (!name) return;
    const r = await apiFetch("/api/templates", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name, modality: report.modality, bodyPart: report.bodyPart, technique: report.technique, findings: report.findingsText, impression: report.impression, recommendation: report.recommendation }) });
    if (r.ok) apiFetch("/api/templates").then((x) => x.json()).then((t: TemplateRow[]) => setTemplates(t));
  };
  const draftImpression = async () => {
    setBusy(true); setError(""); setDraftMsg(""); setStyleNote(""); setCitations([]); setCiteTotal(0);
    const r = await apiFetch("/api/reports/draft-impression", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        modality: report.modality, bodyPart: report.bodyPart,
        styleSample: pickStyleSample(
          priorReports.map((r) => ({ impression: r.impression, bodyPart: report.bodyPart, modality: report.modality, status: r.status })),
          { bodyPart: report.bodyPart, modality: report.modality },
        ),
        findings: report.findings.map((f) => ({ label: f.label, detail: f.detail, slice: f.keySliceNumber, category: f.category, severity: f.severity, status: report.findingsApproval[f.id] ?? "bekliyor", id: f.id, roi: findingHasRoi(f) })),
        ...(useClinicalQuestion ? { includeClinicalQuestion: true, clinicalQuestion } : {}),
      }),
    });
    setBusy(false);
    const d = (await r.json()) as {
      text?: string; source?: string; error?: string; clinicalQuestionIncluded?: boolean;
      styleMatch?: { score: number; verdict: string; confidence: string; note: string } | null;
      styleValidation?: { summary: string; note: string; passed: number; measured: number } | null;
      citations?: { label: string; slice: number; via: string; id?: string | null; roi?: boolean }[];
      cited?: number;
      citeTotal?: number;
      uncitedSentences?: number;
    };
    if (!r.ok || !d.text) { setError(d.error ?? "Taslak üretilemedi"); return; }
    if (d.styleMatch) setStyleNote(d.styleMatch.note);
    // Doğrulama yalnız ölçüm yapıldıysa gösterilir; «duyarsız» ise uyarı tonunda.
    setStyleValidationNote(d.styleValidation?.note ?? "");
    if (Array.isArray(d.citations)) { setCitations(d.citations); setCiteTotal(d.citeTotal ?? 0); }
    setUncitedSentences(d.uncitedSentences ?? 0);
    if (useClinicalQuestion) {
      setDraftMsg(d.clinicalQuestionIncluded
        ? "Klinik soru LLM istemine dâhil edildi (kimlik kalıpları sunucuda reddedilir)."
        : "Klinik soru gönderilmedi (LLM yapılandırılmamış olabilir); taslak yalnız doğrulanmış bulgulara dayanır.");
    }
    set("impression", `${d.text}\n[Taslak — ${d.source === "llm" ? "LLM" : "kural tabanlı"}; hekim doğrulaması gerekir]`);
  };
  /** Yapılandırılmış skordan gelen takip/biyopsi görevini kaydeder. */
  const createScoreTask = async (t: { message: string; intervalDays: number | null; severity?: string }) => {
    if (!report.id) { setError("Önce raporu taslak olarak kaydedin; görevler yalnız kayıtlı rapora bağlanır."); return; }
    const days = t.intervalDays ?? 0;
    const due = new Date(Date.now() + days * 86400000).toISOString().slice(0, 10);
    const r = await apiFetch("/api/notifications", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        studyUid: report.studyUid,
        message: t.message.slice(0, 2000),
        modality: report.modality,
        bodyRegion: report.bodyPart,
        recommendedIntervalDays: t.intervalDays,
        severity: t.severity ?? "",
        dueDate: due,
        reportId: report.id,
      }),
    });
    if (!r.ok) setError(((await r.json().catch(() => ({}))) as { error?: string }).error ?? "Görev oluşturulamadı");
  };

  const addMissed = () => {
    const label = window.prompt("AI'nın kaçırdığı bulgu (kısa ad)");
    if (!label) return;
    const slice = Number(window.prompt("Kesit numarası", "1") ?? "1") || 1;
    const f: Finding = {
      id: `m${Date.now()}`, sliceIndex: slice - 1, sliceStart: slice - 1, sliceEnd: slice - 1, keySliceNumber: slice, sliceRangeStr: `Kesit ${slice}`,
      anatomicalLocation: "Hekim girişi", densityOrSignal: "—", sizeMmStr: "—", bbox: null, label, detail: "Radyolog tarafından eklenen bulgu (AI tarafından saptanmadı).",
      category: "Hekim", severity: "orta", confidence: 0, confidenceKind: "none", source: "manual",
    };
    setReport((r) => ({ ...r, findings: [...r.findings, f], findingsApproval: { ...r.findingsApproval, [f.id]: "onaylandi" }, findingsText: `${r.findingsText}\n\n+ ${label} [Kesit ${slice}] (radyolog eklemesi)` }));
  };

  /** İkinci okuma kaydı gönderir (yalnızca onaylı rapor). */
  const sendPeerReview = async () => {
    if (!report.id) return;
    setBusy(true); setPeerMsg(""); setError("");
    try {
      const r = await apiFetch(`/api/reports/${report.id}/peer-reviews`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ result: peerResult, discrepancyType: peerType, note: peerNote }),
      });
      const d = (await r.json().catch(() => ({}))) as { ok?: boolean; error?: string; advice?: string };
      if (!r.ok) throw new Error(d.error ?? "Kaydedilemedi");
      setPeerMsg(d.advice ?? "İkinci okuma kaydedildi.");
      setPeerNote("");
      await loadDetail(report.id);
    } catch (e) { setError(e instanceof Error ? e.message : "Kaydedilemedi"); }
    finally { setBusy(false); }
  };

  /** Süreli paylaşım bağlantısı oluşturur ve panoya kopyalar. */
  const createShare = async () => {
    if (!report.id) return;
    if (shareRequireCode && !shareCode.trim()) { setError("Bu bağlantı kod korumalı isteniyor; 6 haneli kod girin."); return; }
    setBusy(true); setShareMsg(""); setError(""); setShareQr(null);
    try {
      const r = await apiFetch("/api/shares", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ kind: "report", reportId: report.id, ttlHours: shareTtl, accessCode: shareCode.trim() || undefined, requireCode: shareRequireCode ? true : undefined, maxViews: shareMaxViews ? Number(shareMaxViews) : undefined }) });
      const d = (await r.json().catch(() => ({}))) as { ok?: boolean; url?: string; error?: string; protected?: boolean; maxViews?: number | null };
      if (!r.ok || !d.url) throw new Error(d.error ?? "Bağlantı oluşturulamadı");
      const note = `${d.protected ? " Bağlantı kodla korunuyor; kodu alıcıya ayrı kanaldan iletin." : ""}${d.maxViews ? ` En fazla ${d.maxViews} kez açılabilir.` : ""}`;
      setShareQr({ url: d.url, code: d.protected ? shareCode.trim() : "" });
      try { await navigator.clipboard.writeText(`${window.location.origin}${d.url}`); setShareMsg(`Bağlantı kopyalandı.${note}`); }
      catch { setShareMsg(`Bağlantı: ${d.url}${note}`); }
      await loadDetail(report.id);
    } catch (e) { setError(e instanceof Error ? e.message : "Bağlantı oluşturulamadı"); }
    finally { setBusy(false); }
  };

  /** Bağlantıyı kapatır. */
  const revokeShare = async (token: string) => {
    setBusy(true); setShareMsg(""); setError("");
    try {
      const r = await apiFetch(`/api/shares/${token}`, { method: "DELETE" });
      if (!r.ok) throw new Error(((await r.json().catch(() => ({}))) as { error?: string }).error ?? "Kapatılamadı");
      setShareMsg("Bağlantı kapatıldı.");
      if (report.id) await loadDetail(report.id);
    } catch (e) { setError(e instanceof Error ? e.message : "Kapatılamadı"); }
    finally { setBusy(false); }
  };

  /** Raporu DICOM Basic Text SR olarak indirir (onaylıysa "VERIFIED" işaretli; elektronik imza değildir). */
  const downloadSr = () => {
    try {
      const bytes = buildReportSr({
        patientName: report.patientName, patientId: report.patientId, patientSex: report.patientSex, patientAge: report.patientAge,
        studyUid: report.studyUid, studyDate: report.studyDate, institution: report.institution, studyModality: report.modality,
        clinicalInfo: report.clinicalInfo, technique: report.technique, findings: report.findingsText, impression: report.impression, recommendation: report.recommendation,
        measurements: report.measurementsText, approvedBy: report.approvedBy, doctorTitle: report.doctorTitle, approvedAt: report.approvedAt, evidence: srEvidence,
        addenda: addenda.map((a) => ({ text: a.text, createdAt: a.createdAt, createdByName: a.createdByName })),
      });
      const a = document.createElement("a");
      a.href = URL.createObjectURL(new Blob([bytes.slice().buffer as ArrayBuffer], { type: "application/dicom" }));
      a.download = `rapor-${report.id ?? "taslak"}.sr.dcm`;
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 3000);
    } catch (e) { setError(e instanceof Error ? e.message : "DICOM SR oluşturulamadı"); }
  };

  /** FHIR dosyasını fetch ile alıp indirir (sunucuda da, statik demoda da çalışır). */
  const downloadFhir = async (id: number) => {
    try {
      const r = await apiFetch(`/api/reports/${id}/fhir`);
      if (!r.ok) throw new Error(((await r.json()) as { error?: string }).error ?? "FHIR dışa aktarılamadı");
      const blob = new Blob([await r.text()], { type: "application/fhir+json" });
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = `rapor-${id}.fhir.json`;
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 2000);
    } catch (e) { setError(e instanceof Error ? e.message : "FHIR dışa aktarılamadı"); }
  };

  /** Raporu sunucudan STOW-RS ile PACS'e gönderir (DICOM SR). */
  const sendToPacs = async (id: number) => {
    setBusy(true); setError("");
    try {
      const r = await apiFetch("/api/pacs/stow", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ reportId: id }) });
      const d = (await r.json().catch(() => ({}))) as { ok?: boolean; message?: string; stored?: number; pacs?: string; error?: string };
      if (!r.ok) throw new Error(d.error ?? "PACS'e gönderilemedi");
      setNotice(`PACS'e gönderildi: ${d.stored ?? 1} nesne kaydedildi (${d.pacs ?? "PACS"}).`);
    } catch (e) { setError(e instanceof Error ? e.message : "PACS'e gönderilemedi"); }
    finally { setBusy(false); }
  };

  /**
   * Yazdırma: rapor kâğıdı, uygulama düzeninin (sabit yükseklik/overflow) dışında,
   * body'nin doğrudan çocuğu olan geçici bir #print-root içine kopyalanır; böylece
   * tarayıcı yazdırma önizlemesi boş sayfa yerine raporun tamamını (çok sayfa) basar.
   */
  const printReport = () => {
    const paper = document.getElementById("report-paper");
    if (!paper) { window.print(); return; }
    const clone = paper.cloneNode(true) as HTMLElement;
    // Düzenleme modundaki alanların değerleri kopyaya geçmez; düz metne çevrilir.
    const src = paper.querySelectorAll("textarea, input, select");
    clone.querySelectorAll("textarea, input, select").forEach((el, i) => {
      const v = (src[i] as HTMLInputElement | undefined)?.value ?? "";
      const span = document.createElement("div");
      span.style.whiteSpace = "pre-wrap";
      span.textContent = v;
      el.replaceWith(span);
    });
    const root = document.createElement("div");
    root.id = "print-root";
    root.appendChild(clone);
    document.body.appendChild(root);
    const cleanup = () => { root.remove(); window.removeEventListener("afterprint", cleanup); };
    window.addEventListener("afterprint", cleanup);
    // Görseller (anahtar kesit) yüklenmeden yazdırmayı başlatma
    const imgs = Array.from(root.querySelectorAll("img")).filter((im) => !im.complete);
    void Promise.all(imgs.map((im) => new Promise<void>((res) => { im.onload = im.onerror = () => res(); })))
      .then(() => setTimeout(() => window.print(), 50));
  };

  const addAddendum = async () => {
    if (!report.id || !addDecision.ok) return;
    setBusy(true);
    const r = await apiFetch(`/api/reports/${report.id}/addenda`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text: addText }) });
    setBusy(false);
    if (r.ok) { setAddText(""); void loadDetail(report.id); } else setError(((await r.json()) as { error?: string }).error ?? "Addendum eklenemedi");
  };

  const signAddendum = async (addendumId: number) => {
    if (!report.id) return;
    setBusy(true); setError("");
    try {
      const r = await apiFetch(`/api/reports/${report.id}/signature`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ method: sigMethod, addendumId }) });
      const d = (await r.json().catch(() => ({}))) as { error?: string };
      if (!r.ok) setError(d.error ?? "Ek için imza kaydı oluşturulamadı");
      else void loadSignatures(report.id);
    } catch { setError("Ağ hatası — imza kaydı oluşturulamadı"); } finally { setBusy(false); }
  };

  // Eski sürüme geri yükleme: geçmişe dokunulmaz; içerik YENİ sürüm olarak yazılır ve rapor taslağa döner.
  const restoreVersion = async (versionNo: number) => {
    if (!report.id) return;
    if (!window.confirm(`v${versionNo} içeriğine dönülsün mü? Mevcut içerik silinmez; yeni sürüm olarak kaydedilir ve rapor TASLAĞA döner (yeniden onay gerekir).`)) return;
    setRestoreBusy(true); setRestoreMsg("");
    try {
      const r = await apiFetch(`/api/reports/${report.id}/restore`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ versionNo }) });
      const d = (await r.json().catch(() => ({}))) as {
        error?: string; version?: number; restoredFrom?: number; technique?: string; findingsText?: string;
        impression?: string; recommendation?: string; findingsJson?: Finding[]; findingsApproval?: Record<string, FindingApprovalStatus>;
        findingsReason?: Record<string, string>; findingsReasonClass?: Record<string, ReasonClass>; findingLinks?: StoredReportLink[]; engine?: string; findingsPreserved?: boolean;
      };
      if (!r.ok) { setRestoreMsg(d.error ?? "Geri yükleme başarısız"); return; }
      const patch: Partial<ReportData> = {
        status: "taslak", version: d.version, technique: d.technique, findingsText: d.findingsText,
        impression: d.impression, recommendation: d.recommendation,
        ...(Array.isArray(d.findingsJson) ? { findings: d.findingsJson } : {}),
        ...(d.findingsApproval ? { findingsApproval: d.findingsApproval } : {}),
        ...(d.findingsReason ? { findingsReason: d.findingsReason } : {}),
        ...(d.findingsReasonClass ? { findingsReasonClass: d.findingsReasonClass } : {}),
        ...(Array.isArray(d.findingLinks) ? { findingLinks: d.findingLinks } : {}),
        ...(d.engine ? { engine: d.engine } : {}),
        contentHash: "", approvedAt: null, approvedBy: "", doctorTitle: "", doctorRegNo: "", measurementsText: "",
      };
      setReport((rr) => ({ ...rr, ...patch }));
      setEditing(true); setDiffPair(null);
      onRestored?.(patch);
      setRestoreMsg(`v${d.restoredFrom} içeriği yeni sürüm v${d.version} olarak geri yüklendi (taslak).${d.findingsPreserved ? " Bu eski sürümde tam bulgu kaydı yok: metin alanları geri yüklendi, bulgu tablosu ve onayları korundu." : " Bulgu tablosu da geri yüklendi; yeniden gözden geçirip onaylayın."}`);
      void loadDetail(report.id);
    } catch { setRestoreMsg("Ağ hatası — geri yükleme başarısız"); } finally { setRestoreBusy(false); }
  };

  const findingSlices = new Set(report.findings
    .filter((f) => f.category !== "Sistem" && f.category !== "ROI" && f.category !== "Görüntü ölçümü" && f.bbox)
    .map((f) => f.sliceIndex));
  const evidenceImages = report.keyImages.filter((image) => findingSlices.has(image.slice));
  const images = evidenceImages.length > 0
    ? evidenceImages.slice(0, 4).map((k) => ({ src: k.dataUrl, cap: `Kesit ${k.slice + 1}${k.note ? ` · ${k.note}` : ""}` }))
    : findingSlices.size === 0 && report.keyImages.length === 0 && report.keyImageDataUrl
      ? [{ src: report.keyImageDataUrl, cap: "Anahtar kesit" }]
      : [];

  return (
    <div ref={dialogRef} tabIndex={-1} role="dialog" aria-modal="true" aria-label="Rapor ve onay penceresi" className="fixed inset-0 z-50 flex items-center justify-center bg-black/85 p-2 backdrop-blur-sm sm:p-4 print:static print:z-auto print:bg-white print:p-0">
      <div className="flex h-full max-h-[96vh] w-full max-w-5xl flex-col overflow-hidden rounded-xl border border-[var(--t34)] bg-[var(--t07)] shadow-2xl print:max-h-none print:h-auto print:border-none print:bg-white print:shadow-none">
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[var(--t30)] bg-[var(--t05)] px-4 py-3 print:hidden">
          <div className="flex items-center gap-3">
            <span className="font-mono text-xs font-bold uppercase tracking-wider text-[var(--ac-cyan400)]">Radyoloji raporu</span>
            <span className={`rounded-full border px-2.5 py-0.5 text-[11px] font-bold ${approved ? "border-emerald-500/40 bg-emerald-500/20 text-[var(--ac-emerald400)]" : "border-rose-500/40 bg-rose-500/20 text-[var(--ac-rose300)]"}`}>
              {approved ? `✓ ONAYLANDI · v${report.version ?? 1} · KİLİTLİ` : "⚠ ONAYLANMAMIŞ TASLAK"}
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {!approved && canWrite && (
              <>
                <button data-help-id="rapor-duzenle" onClick={() => setEditing(!editing)} className={`cursor-pointer rounded-lg px-3 py-1.5 text-xs font-bold ${editing ? "bg-amber-500 text-[var(--sl950)]" : "border border-[var(--t39)] bg-[var(--t17)] text-[var(--sl200)] hover:bg-[var(--t26)]"}`}>{editing ? "Düzenlemeyi bitir" : "✎ Düzenle"}</button>
                <button disabled={busy} data-help-id="rapor-kaydet" onClick={() => void save("save")} className="cursor-pointer rounded-lg border border-cyan-400/40 px-3 py-1.5 text-xs font-bold text-[var(--ac-cyan300)] hover:bg-cyan-400/10 disabled:opacity-50">💾 Taslağı kaydet</button>
                <button onClick={() => setDialog(true)} data-help-id="rapor-onayla" className="cursor-pointer rounded-lg bg-gradient-to-r from-emerald-500 to-teal-500 px-4 py-1.5 text-xs font-bold text-[var(--sl950)] hover:from-emerald-400 hover:to-teal-400">✓ Onayla</button>
              </>
            )}
            <button type="button" onClick={downloadSr} data-help-id="rapor-disa-aktar" disabled={!approved} title={approved ? "Radyoloji raporu → DICOM Basic Text SR" : "Sadece radyoloji uzmanı onayı sonrası alınabilir"} className={`rounded-lg border px-3 py-1.5 text-xs font-bold ${approved ? "cursor-pointer border-[var(--t39)] bg-[var(--t17)] text-[var(--sl200)] hover:bg-[var(--t26)]" : "cursor-not-allowed border-[var(--t39)] bg-[var(--t17)]/50 text-[var(--sl500)] opacity-60"}`}>DICOM SR ⬇</button>
            {report.id && <button type="button" data-help-id="imza-paneli-ac" onClick={() => { setSigOpen((v) => !v); setSigMsg(""); if (!sigOpen) void loadSignatures(report.id!); }} title="Elektronik imza kaydı (NES değildir; içerik SHA-256 ile mühürlenir)" className={`rounded-lg border px-3 py-1.5 text-xs font-bold ${sigOpen ? "border-emerald-400/60 bg-emerald-500/10 text-[var(--ac-emerald200)]" : "cursor-pointer border-[var(--t39)] bg-[var(--t17)] text-[var(--sl200)] hover:bg-[var(--t26)]"}`}>✍ İmza kaydı</button>}
            {report.id && <button type="button" data-help-id="rapor-fhir-indir" onClick={() => void downloadFhir(report.id!)} disabled={!approved} title={approved ? "FHIR DiagnosticReport indir" : "Sadece radyoloji uzmanı onayı sonrası alınabilir"} className={`rounded-lg border px-3 py-1.5 text-xs font-bold ${approved ? "cursor-pointer border-[var(--t39)] bg-[var(--t17)] text-[var(--sl200)] hover:bg-[var(--t26)]" : "cursor-not-allowed border-[var(--t39)] bg-[var(--t17)]/50 text-[var(--sl500)] opacity-60"}`}>FHIR ⬇</button>}
            {report.id && <button type="button" data-help-id="rapor-pacs-gonder" onClick={() => void sendToPacs(report.id!)} disabled={!approved || busy} title={approved ? "Raporu DICOM SR olarak yapılandırılmış PACS'e gönder (STOW-RS)" : "Sadece radyoloji uzmanı onayı sonrası gönderilebilir"} className={`rounded-lg border px-3 py-1.5 text-xs font-bold ${approved ? "cursor-pointer border-violet-400/50 bg-violet-500/10 text-[var(--ac-violet200)] hover:bg-violet-500/20" : "cursor-not-allowed border-[var(--t39)] bg-[var(--t17)]/50 text-[var(--sl500)] opacity-60"}`}>PACS’e gönder ⇧</button>}
            <button onClick={() => setTranslateOpen(true)} data-help-id="rapor-ceviri" title="Cümle tablosuyla çeviri önizlemesi; tablo ve çeviri onayı doğrulanmaz, uzman incelemesi gerekir" className="cursor-pointer rounded-lg border border-sky-400/50 px-3 py-1.5 text-xs font-bold text-[var(--ac-sky200)] hover:bg-sky-400/10">🌐 Rapor çevirisi</button>
            <button data-help-id="rapor-mektup" onClick={() => setLetterOpen(true)} title="Hasta dostu sonuç mektubu (TR/EN/DE, sade dil)" className="cursor-pointer rounded-lg border border-emerald-400/50 px-3 py-1.5 text-xs font-bold text-[var(--ac-emerald200)] hover:bg-emerald-400/10">💬 Hasta mektubu</button>
            <button data-help-id="rapor-yazdir" onClick={approved ? printReport : undefined} disabled={!approved} title={approved ? "Yazdır / PDF olarak kaydet" : "Sadece radyoloji uzmanı onayı sonrası alınabilir"} className={`rounded-lg px-3.5 py-1.5 text-xs font-bold ${approved ? "cursor-pointer bg-cyan-500 text-[var(--sl950)] hover:bg-cyan-400" : "cursor-not-allowed bg-[var(--sl600)] text-[var(--sl400)] opacity-60"}`}>🖨 Yazdır / PDF</button>
            <button type="button" onClick={onClose} aria-label="Rapor penceresini kapat" className="cursor-pointer rounded-lg border border-[var(--t39)] bg-[var(--t17)] p-1.5 text-xs text-[var(--sl400)] hover:text-[var(--sl100)]">✕</button>
          </div>
        </div>

        {(error || (!approved && canWrite && (pending > 0 || missingReasons.length > 0))) && (
          <div className="shrink-0 space-y-1 border-b border-[var(--t30)] bg-[var(--t05)] px-4 py-2 text-[11px] print:hidden">
            {error && <div className="font-semibold text-[var(--ac-rose300)]">⚠ {error}</div>}
            {!approved && pending > 0 && <div className="text-[var(--ac-amber300)]">{pending} bulgu henüz gözden geçirilmedi — tablodaki durum düğmesine tıklayarak Onayla/Reddet/Düzenlendi olarak işaretleyin. Onay için hepsi işaretlenmeli.</div>}
            {!approved && missingReasons.length > 0 && <div className="text-[var(--ac-rose300)]">{missingReasons.length} reddedilen/düzenlenen bulgu için gerekçe yazılmalı (tablodaki kutu) — gerekçe yoksa rapor onaylanamaz (taslak kaydı yapılabilir).</div>}
          </div>
        )}

        {sigOpen && report.id && (
          <div className="shrink-0 space-y-2 border-b border-[var(--t30)] bg-[var(--t05)] px-4 py-3 text-[11px] print:hidden">
            <div className="flex items-center justify-between">
              <span className="font-bold uppercase tracking-wider text-[var(--sl300)]">Elektronik imza kaydı</span>
              <button type="button" onClick={() => setSigOpen(false)} aria-label="İmza panelini kapat" className="cursor-pointer text-[var(--sl500)] hover:text-[var(--sl200)]">✕</button>
            </div>
            <p className="text-[var(--sl500)]">
              Kayıt; içeriğin SHA-256 hash değeri, imza sahibi, zaman ve yöntemi denetim zincirine yazar.
              Nitelikli elektronik imza (NES) için akreditasyonlu bir sağlayıcı entegrasyonu gerekir.
            </p>
            {!approved && <p className="font-semibold text-[var(--ac-amber300)]">Rapor henüz onaylanmadı: onaylanmamış içeriğe imza kaydı düşürülemez.</p>}
            {nesStatus && (
              <p className={`rounded border px-2 py-1 text-[10.5px] ${nesStatus.mode === "live" && nesStatus.receiptVerificationConfigured ? "border-emerald-400/30 bg-emerald-400/5 text-[var(--ac-emerald300)]" : "border-amber-400/30 bg-amber-400/5 text-[var(--ac-amber200)]"}`}>
                NES: <b>{nesStatus.mode}</b> · makbuz doğrulama anahtarı: <b>{nesStatus.receiptVerificationConfigured ? "tanımlı" : "tanımsız"}</b> — {nesStatus.note}
              </p>
            )}
            <label className="block">
              <span className="mb-1 block font-bold text-[var(--sl400)]">Yöntem</span>
              <select value={sigMethod} onChange={(e) => setSigMethod(e.target.value as SignatureMethod)} className="w-full rounded-lg border border-[var(--t34)] bg-[var(--t10)] px-2 py-1.5 text-xs text-[var(--sl200)]">
                {SIGNATURE_METHODS.map((m) => {
                  const nesReady = nesStatus?.mode === "live" && nesStatus.receiptVerificationConfigured;
                  const disabled = m.qualified && !nesReady;
                  const suffix = m.qualified
                    ? nesReady ? " (sağlayıcı canlı · makbuz doğrulaması hazır)" : " (sağlayıcı/makbuz anahtarı yok)"
                    : "";
                  return <option key={m.id} value={m.id} disabled={disabled}>{m.label}{suffix}</option>;
                })}
              </select>
            </label>
            <label className="flex items-start gap-2 text-[var(--sl400)]">
              <input type="checkbox" checked={sigAck} onChange={(e) => setSigAck(e.target.checked)} className="mt-0.5" />
              <span>Kaydın <b>nesne nitelikli elektronik imza olmadığını</b>, yalnızca içerik değişikliğini saptayan bir kayıt olduğunu anladım.</span>
            </label>
            <div className="flex flex-wrap items-center gap-2">
              <button data-help-id="imza-at" onClick={() => void signReport()} disabled={sigBusy || !approved || !sigAck} className="cursor-pointer rounded-lg bg-emerald-500 px-3 py-1.5 text-xs font-bold text-[var(--sl950)] hover:bg-emerald-400 disabled:cursor-not-allowed disabled:opacity-40">{sigBusy ? "Kaydediliyor…" : "✍ Kaydı oluştur"}</button>
              {sigMsg && <span className="text-[var(--sl300)]">{sigMsg}</span>}
            </div>
            {sigRecords.length > 0 && (
              <>
                <div className="flex flex-wrap items-center gap-2 border-t border-[var(--t30)] pt-2">
                  <button type="button" data-help-id="makbuz-dogrula" onClick={() => void reverifyReceipts()} disabled={sigBusy}
                    title="Saklanan NES makbuzunu bugünkü anahtarla yeniden doğrular; sonuç denetim zincirine yazılır"
                    className="cursor-pointer rounded border border-cyan-400/50 bg-cyan-500/10 px-2 py-1 text-[10.5px] font-bold text-[var(--ac-cyan200)] hover:bg-cyan-500/20 disabled:opacity-40">
                    ⟲ Makbuzları yeniden doğrula
                  </button>
                  <span className="text-[10px] text-[var(--sl500)]">İptal (OCSP/CRL) çevrimiçi sorgulanmaz; delil yoksa «kontrol edilemedi» yazar. Sertifika profili denetlenir (imzalayan CA olamaz, ara halka CA olmalı, EKU belge imzalamayla bağdaşmalı); zaman damgası saklanır ama doğrulanmaz.</span>
                </div>
                <ul className="space-y-1">
                  {sigRecords.slice(-5).map((r, i) => {
                    const v = r.verification;
                    const badge = !v
                      ? { text: "makbuz delili yok", cls: "border-[var(--sl500)]/40 text-[var(--sl400)]" }
                      : v.status === "dogrulandi"
                        ? { text: "makbuz doğrulandı", cls: "border-emerald-400/40 bg-emerald-400/10 text-[var(--ac-emerald300)]" }
                        : v.status === "iptal"
                          ? { text: "sertifika iptal", cls: "border-rose-400/40 bg-rose-400/10 text-[var(--ac-rose300)]" }
                          : { text: v.status === "dogrulanmadi" ? "makbuz doğrulanmadı" : "doğrulanamadı", cls: "border-amber-400/40 bg-amber-400/10 text-[var(--ac-amber200)]" };
                    return (
                      <li key={`${r.signedAt}-${i}`} className="rounded border border-[var(--t25)] bg-[var(--t10)] px-2 py-1 text-[10px] text-[var(--sl400)]">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className={`rounded border px-1.5 py-0.5 text-[9.5px] font-bold ${badge.cls}`}>{badge.text}</span>
                          {r.qualified
                            ? <span className="rounded border border-emerald-400/40 px-1.5 py-0.5 text-[9.5px] font-bold text-[var(--ac-emerald300)]">NES nitelikli</span>
                            : <span className="text-[9.5px] text-[var(--sl500)]">nitelikli DEĞİL</span>}
                          <span className="font-mono">{r.method} · {r.signedAt}</span>
                        </div>
                        <div className="mt-0.5 font-mono">{signatureNote(r)}</div>
                        {v && (
                          <div className="mt-0.5 space-y-0.5 text-[9.5px]">
                            <div>anahtar: {v.keyFingerprint} · alg: {v.alg || "—"}{v.signerSubject ? ` · ${v.signerSubject}` : ""}</div>
                            <div>delil özeti: <span className="font-mono">{v.evidenceHash.slice(0, 16)}…</span> · içerik bağı: {v.digestMatches ? "eşleşiyor" : "EŞLEŞMİYOR"}</div>
                            {v.reasons.length > 0 && <div className="text-[var(--ac-rose300)]">neden: {v.reasons.join(", ")}</div>}
                            {v.warnings.length > 0 && <div className="text-[var(--ac-amber300)]">uyarı: {v.warnings.join(", ")}</div>}
                          </div>
                        )}
                      </li>
                    );
                  })}
                </ul>
              </>
            )}
          </div>
        )}

        {editing && (
          <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-[var(--t30)] bg-[var(--t05)] px-4 py-2 text-xs print:hidden">
            <input
              value={tplQuery}
              onChange={(e) => setTplQuery(e.target.value)}
              placeholder="Şablon ara (bölge, endikasyon, protokol)…"
              aria-label="Şablon ara"
              className="w-56 rounded border border-[var(--t30)] bg-[var(--t10)] px-2 py-1 text-[var(--sl200)] outline-none focus:border-cyan-400/50"
            />
            <select
              value={tplIndication}
              onChange={(e) => setTplIndication(e.target.value)}
              aria-label="Endikasyon"
              title="Öneriler modalite ve gövde bölgesine göre gelir; liste kuruma özel metinleri de içerir."
              className="max-w-64 rounded border border-[var(--t30)] bg-[var(--t10)] px-2 py-1 text-[var(--sl200)]"
            >
              <option value="">Tüm endikasyonlar</option>
              {tplPicks.map((ind) => {
                const count = tplGroups.find((g) => g.indication === ind)?.count ?? 0;
                return <option key={ind} value={ind}>{ind}{count ? ` (${count})` : ""}</option>;
              })}
            </select>
            <select aria-label="Rapor şablonu" defaultValue="" onChange={(e) => { setTplSel(e.target.value); applyTemplate(e.target.value); e.target.value = ""; }} className="max-w-72 rounded border border-[var(--t30)] bg-[var(--t10)] px-2 py-1 text-[var(--sl200)]">
              <option value="" disabled>Şablon uygula…</option>
              {tplFiltered.map((t) => (
                <option key={t.id} value={t.id}>
                  {isTemplateFavorite(tplFavs, String(t.id)) ? "★ " : ""}{t.name}{t.indication ? ` — ${t.indication}` : ""}{t.protocol ? ` · ${t.protocol}` : ""}
                </option>
              ))}
            </select>
            <button type="button" data-testid="tpl-favorite-toggle" data-help-id="sablon-favori" disabled={!tplSel} onClick={() => void toggleTplFav()} title={tplSel ? "Son uygulanan şablonu favorilere ekler/kaldırır" : "Önce bir şablon uygulayın"} className="rounded border border-[var(--t39)] px-2 py-1 text-[var(--sl200)] hover:bg-[var(--t26)] disabled:opacity-40">
              {tplSel && isTemplateFavorite(tplFavs, tplSel) ? "★ Favorilerde" : "☆ Favorilere ekle"}
            </button>
            <label className="flex items-center gap-1 text-[var(--sl300)]" title="Şablon listesinde yalnız favoriler gösterilir">
              <input type="checkbox" data-testid="tpl-favorites-only" checked={tplFavOnly} onChange={(e) => setTplFavOnly(e.target.checked)} /> ★ Yalnız favoriler
            </label>
            {tplFavError && <span data-testid="tpl-favorite-error" className="text-[11px] text-[var(--ac-rose300)]">{tplFavError}</span>}
            <select
              defaultValue=""
              onChange={(e) => {
                const m = macroById(e.target.value);
                if (!m) return;
                const target = m.group === "teknik" ? "technique" : m.group === "bulgu" ? "findingsText" : "recommendation";
                append(target)(`${m.text} `);
                e.target.value = "";
              }}
              aria-label="Makro ekle"
              className="max-w-56 rounded border border-[var(--t30)] bg-[var(--t10)] px-2 py-1 text-[var(--sl200)]"
            >
              <option value="" disabled>Makro ekle…</option>
              {(Object.keys(MACRO_GROUPS) as MacroGroup[]).map((g) => (
                <optgroup key={g} label={MACRO_GROUPS[g]}>
                  {macrosByGroup(g).map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}
                </optgroup>
              ))}
            </select>
            <span className="text-[10px] text-[var(--sl500)]" data-testid="tpl-indication-summary">{indicationSummary(tplGroups)}</span>
            <button data-help-id="rapor-sablon-kaydet" onClick={() => void saveTemplate()} className="rounded border border-[var(--t39)] px-2 py-1 text-[var(--sl200)] hover:bg-[var(--t26)]">Şablon olarak kaydet</button>
            <button disabled={busy} data-help-id="rapor-taslak" onClick={() => void draftImpression()} className="rounded border border-violet-400/40 px-2 py-1 font-bold text-[var(--ac-violet200)] hover:bg-violet-400/10 disabled:opacity-50">✨ Taslak izlenim üret</button>
            <button data-help-id="rapor-ai-bulgu-ekle" onClick={addMissed} className="rounded border border-amber-400/40 px-2 py-1 font-bold text-[var(--ac-amber200)] hover:bg-amber-400/10">＋ AI&apos;nın kaçırdığı bulgu</button>
            <button
              type="button"
              disabled={cumBusy}
              data-help-id="rapor-doz-notu" onClick={() => void insertDoseNote()}
              title="Hastanın kayıtlı çalışmalarındaki toplam DLP cümlesini Öneri alanına ekler; eşikler kurum politikasıdır ve cümle bunu yazar. İkinci basışta cümle güncellenir, çoğaltılmaz."
              className="rounded border border-cyan-400/40 px-2 py-1 font-bold text-cyan-200 hover:bg-cyan-400/10 disabled:opacity-50"
            >
              ☢ Kümülatif doz notu
            </button>
            {(user.role === "radyolog" || user.role === "yonetici") && (
              <label
                className="flex min-h-9 items-center gap-1 rounded border border-[var(--t30)] px-2 text-[10px] text-[var(--sl400)]"
                title="Kurum politikası (varsayılan kapalı): yalnız taslak raporda, kayıtlı doz varsa ve raporda doz cümlesi yoksa cümle otomatik eklenir. Onaylı rapor değiştirilmez."
              >
                <input
                  type="checkbox"
                  checked={cumAuto === "acik"}
                  disabled={cumBusy}
                  onChange={async (e) => {
                    const next: CumNoteAutoMode = e.target.checked ? "acik" : "kapali";
                    setCumBusy(true);
                    try {
                      const r = await apiFetch("/api/dose/cum-note-auto", {
                        method: "PUT",
                        headers: { "content-type": "application/json" },
                        body: JSON.stringify({ mode: next }),
                      });
                      const b = (await r.json().catch(() => ({}))) as { error?: string; note?: string };
                      if (!r.ok) { setCumMsg(`Politika yazılamadı: ${b.error ?? `HTTP ${r.status}`}`); return; }
                      setCumAuto(next);
                      setCumMsg(b.note ?? "Politika güncellendi.");
                    } finally {
                      setCumBusy(false);
                    }
                  }}
                />
                Otomatik ekle (kurum)
              </label>
            )}
            {cumDose && cumDose.summary.studyCount > 0 && (
              <span className={cumDose.summary.level === "normal" ? "text-[var(--sl500)]" : "text-[var(--ac-amber200)]"}>
                Hastanın kayıtlı dozu: {cumDose.summary.totalDlp.toFixed(1).replace(".", ",")} mGy·cm ({cumDose.summary.studyCount} çalışma · {CUM_LEVEL_LABEL[cumDose.summary.level]})
              </span>
            )}
            {cumMsg && <span role="status" aria-live="polite" className="text-[var(--sl500)]">{cumMsg}</span>}
            <label className="flex min-h-9 items-center gap-1 rounded border border-[var(--t30)] px-2 text-[var(--sl300)]" title="Yalnız metin (bulgular + soru) LLM'e gider; görüntü gönderilmez. Sunucu yaygın kimlik kalıplarını reddeder.">
              <input type="checkbox" checked={useClinicalQuestion} onChange={(e) => setUseClinicalQuestion(e.target.checked)} className="h-4 w-4" />
              Klinik soruyu LLM taslağına ekle
            </label>
            {useClinicalQuestion && (
              <input
                value={clinicalQuestion}
                onChange={(e) => setClinicalQuestion(e.target.value)}
                maxLength={300}
                placeholder="ör. Kontrastsız BT görüntüsünde akut kanama var mı?"
                aria-label="Klinik soru"
                className="min-h-9 min-w-[240px] flex-1 rounded border border-[var(--t30)] bg-[var(--t10)] px-2 py-1 text-[var(--sl200)] placeholder:text-[var(--sl600)] focus:outline-none"
              />
            )}
            {draftMsg && <span role="status" aria-live="polite" className="text-[10px] text-[var(--ac-cyan200)]">{draftMsg}</span>}
            {styleNote && <span role="status" aria-live="polite" className="text-[10px] text-[var(--sl400)]" data-testid="style-match">{styleNote}</span>}
            {styleValidationNote && (
              <span
                role="status"
                aria-live="polite"
                data-testid="style-validation"
                className={`block text-[10px] ${/DUYARSIZ/.test(styleValidationNote) ? "text-amber-300" : "text-[var(--sl500)]"}`}
              >
                {styleValidationNote}
              </span>
            )}
            {citations.length > 0 && (
              <span role="status" aria-live="polite" className="flex flex-wrap items-center gap-1 text-[10px] text-[var(--sl400)]" data-testid="draft-citations">
                <span>Kesit alıntıları ({citations.length}/{citeTotal} bulgu):</span>
                {citations.map((c) => {
                  const canFinding = Boolean(c.id && onGotoFinding);
                  const canGo = canFinding || Boolean(onGotoSlice);
                  return (
                    <button
                      key={`${c.slice}-${c.label}`}
                      type="button"
                      data-help-id="kesite-git"
                      onClick={() => {
                        if (!canGo) return;
                        if (canFinding) onGotoFinding?.(c.id as string, c.slice);
                        else onGotoSlice?.(c.slice);
                        onClose();
                      }}
                      disabled={!canGo}
                      title={`${c.label} — ${c.roi ? "ROI kutusu görüntüde vurgulanır; " : ""}${c.via === "kesit" ? "taslakta kesit numarası geçiyor" : "bulgu etiketi taslakta geçiyor"}`}
                      className="rounded border border-[var(--t30)] px-1 py-0.5 font-mono text-[10px] text-[var(--ac-cyan200)] hover:bg-[var(--t10)] disabled:opacity-60"
                    >Kesit {c.slice}{c.roi ? " · ROI" : ""}</button>
                  );
                })}
                <span className="text-[var(--sl500)]">— yalnız taslakta gerçekten geçen bulgular; alıntı tıbbi doğrulama değildir. ROI işaretli alıntı, bulgu hâlâ görüntüdeyse kutusunu vurgular.</span>
              </span>
            )}
            {uncitedSentences > 0 && (
              <span role="status" data-testid="draft-uncited" className="rounded border border-amber-400/40 bg-amber-400/10 px-1.5 py-0.5 font-semibold text-[var(--ac-amber200)]" title="Bu cümleler doğrulanmış bulgu etiketi/kesit numarasıyla eşleşmedi; yüzeysel denetimdir, tıbbi doğrulama değildir">
                ⚠ {uncitedSentences} cümle bulgu alıntısı taşımıyor — doğrulanmadı
              </span>
            )}
            <span className="text-[var(--sl500)]">Taslak izlenim yalnızca doğruladığınız bulgulara dayanır; klinik soru açıksa yalnız ekranlanmış metin LLM istemine gider, görüntü gönderilmez. Serbest metne ad/hasta no yazmayın.</span>
          </div>
        )}

        {editing && (
          <div className="shrink-0 border-b border-[var(--t30)] bg-[var(--t05)] px-4 py-2 print:hidden">
            <StructuredScorePanel
              modality={report.modality}
              bodyPart={report.bodyPart}
              ctpSeries={ctpSeries}
              onPrepareCtpSeries={onPrepareCtpSeries}
              onApply={(t) => setReport((r) => ({ ...r, impression: `${r.impression}${r.impression && !r.impression.endsWith("\n") ? "\n" : ""}${t}` }))}
              onScoreEntry={(e) => {
                if (!report.id) return;
                void apiFetch(`/api/reports/${report.id}/score-entries`, {
                  method: "POST",
                  headers: { "Content-Type": "application/json" },
                  body: JSON.stringify({ system: e.system, category: e.category, text: e.text }),
                }).then((r) => {
                  if (r.ok) {
                    apiFetch(`/api/reports/${report.id}/score-entries`).then((sr) => (sr.ok ? sr.json() : null)).then((sd: { entries?: ScoreEntryView[] } | null) => {
                      if (sd?.entries) setScoreEntries(sd.entries);
                    });
                  }
                }).catch(() => {});
              }}
              onCreateTask={createScoreTask}
            />
          </div>
        )}

        <div className="flex-1 overflow-y-auto bg-[var(--t02)] p-3 sm:p-6 print:overflow-visible print:bg-white print:p-0">
          <div id="report-paper" className="relative mx-auto min-h-[1050px] w-full max-w-[800px] rounded-sm bg-white p-8 text-[var(--sl900)] shadow-2xl sm:p-12 print:m-0 print:w-full print:max-w-none print:p-8 print:shadow-none" style={{ fontFamily: "'Segoe UI', Roboto, Helvetica, Arial, sans-serif" }}>
            <div className="pointer-events-none absolute inset-0 z-0 flex select-none items-center justify-center overflow-hidden">
              <div className={`-rotate-[32deg] whitespace-nowrap font-black uppercase tracking-[0.2em] ${approved ? "text-emerald-500/[0.05]" : "text-rose-500/[0.12]"}`} style={{ fontSize: approved ? 60 : 52 }}>{approved ? "ONAYLANDI" : "ONAYLANMAMIŞ TASLAK"}</div>
            </div>

            <div className="relative z-10 flex min-h-[960px] flex-col justify-between">
              <div>
                <div className="flex items-end justify-between border-b-[3px] border-[#0e7490] pb-2">
                  <h1 className="text-2xl font-black tracking-wider text-[#0e7490]">ATIKVIEWER</h1>
                  <div className="text-right">
                    <div className="text-xs font-black uppercase tracking-wider text-[var(--sl800)]">Radyoloji raporu</div>
                    <div className="font-mono text-[11px] text-[var(--sl600)]">{new Date(report.createdAt || createdFallback).toLocaleString("tr-TR")}</div>
                  </div>
                </div>

                <div className="mt-4 grid grid-cols-3 gap-x-4 gap-y-2 border-b border-[var(--sl200)] pb-3 text-[11px]">
                  {([["Hasta adı", report.patientName], ["Hasta ID", report.patientId], ["Yaş", report.patientAge || "-"], ["Cinsiyet", report.patientSex || "-"], ["Çalışma tarihi", report.studyDate || "-"], ["Modalite", report.modality], ["Çalışma açıklaması", report.seriesDescription], ["Vücut bölgesi", report.bodyPart], ["Kurum", report.institution]] as const).map(([k, v]) => (
                    <div key={k}><span className="font-bold text-[var(--sl900)]">{k}: </span><span className="text-[var(--sl800)]">{v}</span></div>
                  ))}
                </div>

                <div className="mt-3">
                  {!approved ? (
                    <p className="text-[11.5px] font-bold text-[#b91c1c]">Bu rapor radyolog tarafından henüz onaylanmamıştır. Tanı amaçlı kullanılamaz.</p>
                  ) : (
                    <div className="rounded border border-emerald-200 bg-emerald-50 px-2.5 py-1 text-[11.5px] font-bold text-emerald-800">
                      ✓ Radyolog tarafından onaylanmıştır. <span className="font-normal text-emerald-700">({report.doctorTitle} {report.approvedBy} · {report.approvedAt ? new Date(report.approvedAt).toLocaleString("tr-TR") : ""})</span>
                    </div>
                  )}
                  {report.engine === "simulated-sample" && <p className="mt-1 text-[10.5px] font-bold text-amber-700">DEMO: Bulgular örnek vakaya önceden tanımlanmış simülasyondur.</p>}
                </div>

                <div className="mt-5">
                  <h2 className="text-sm font-black uppercase tracking-wide text-[#0e7490]">Rapor</h2>
                  <div className="mt-1 h-0.5 w-full bg-[var(--sl200)]" />
                  <div className="mt-3 grid grid-cols-1 items-start gap-5 md:grid-cols-12">
                    <div className="flex flex-col gap-3 text-[11.5px] leading-relaxed text-[var(--sl800)] md:col-span-8">
                      {report.clinicalInfo && <div><div className="font-bold uppercase text-[var(--sl900)]">Klinik bilgi</div><p className="mt-0.5 whitespace-pre-wrap">{report.clinicalInfo}</p></div>}
                      <ReportField name="Teknik" field="technique" onDictated={noteDictation} rows={3} value={report.technique} editing={editing} onChange={(v) => set("technique", v)} onMic={append("technique")} onClear={() => set("technique", "")} onUndo={undoMic} onGotoSlice={onGotoSlice} onClose={onClose} />
                      <ReportField name="Kesit bazlı bulgular" field="findingsText" onDictated={noteDictation} rows={8} value={report.findingsText} editing={editing} onChange={(v) => set("findingsText", v)} onMic={append("findingsText")} onClear={() => set("findingsText", "")} onUndo={undoMic} onGotoSlice={onGotoSlice} onClose={onClose} />
                      {onGotoFinding && (
                        <LinkedFindingsText
                          text={report.findingsText}
                          findings={linkTargets}
                          links={links}
                          onRelink={editing ? relink : undefined}
                          onGoto={(id, n) => { onGotoFinding(id, n); onClose(); }}
                        />
                      )}
                      {links.some((l) => l.manual) && (
                        <p className="hidden text-[10px] text-[var(--sl600)] print:block">
                          Cümle → bulgu bağlantısı: {links.filter((l) => l.findingId).length}/{links.length} cümle bağlı
                          ({links.filter((l) => l.manual).length} elle düzeltme).
                        </p>
                      )}
                      <ReportField name="Sonuç/İzlenim" field="impression" onDictated={noteDictation} rows={3} value={report.impression} editing={editing} onChange={(v) => set("impression", v)} onMic={append("impression")} onClear={() => set("impression", "")} onUndo={undoMic} onGotoSlice={onGotoSlice} onClose={onClose} />
                      <ReportField name="Öneri" field="recommendation" onDictated={noteDictation} rows={2} value={report.recommendation} editing={editing} onChange={(v) => set("recommendation", v)} onMic={append("recommendation")} onClear={() => set("recommendation", "")} onUndo={undoMic} onGotoSlice={onGotoSlice} onClose={onClose} />

                      {editing && (
                        <div className="rounded border border-[var(--sl300)] bg-[var(--sl50)] p-2">
                          <div className="text-[10px] font-bold uppercase tracking-wide text-[var(--sl700)]">ICD-10 önerileri</div>
                          <p className="mt-0.5 text-[10px] leading-snug text-[var(--sl500)]">
                            {ICD_APPROX_LABEL} Üzerine basarak izlenim satırına eklenir.
                            {icdCatalog.entries.length > 0 && (
                              <> Kurum kodlama veritabanı: {icdCatalog.entries.length} kod
                                {icdCatalog.rules.length > 0 ? ` · ${icdCatalog.rules.length} uygunluk kuralı` : ""}.</>
                            )}
                          </p>
                          {indicationText && (
                            <p className="mt-0.5 text-[9.5px] text-[var(--sl500)]">
                              Endikasyon kaynağı: {indicationSource}
                            </p>
                          )}
                          {icdAppropriate?.score != null && (
                            <p className="mt-1 text-[10.5px] font-bold text-[#0e7490]">
                              İstem uygunluğu: {icdAppropriate.score}/9 — {icdAppropriate.note}
                              {icdAppropriate.source === "kurum" && " [kurum kuralı]"}
                            </p>
                          )}
                          {indicationText && icdAppropriate?.score == null && (
                            <p className="mt-1 text-[10px] italic text-[var(--sl500)]">
                              Uygunluk puanlanmadı: {icdAppropriate?.note}
                            </p>
                          )}
                          {icdSuggest.length === 0 ? (
                            <p className="mt-1 text-[10.5px] italic text-[var(--sl400)]">Metinde eşleşen öneri yok.</p>
                          ) : (
                            <div className="mt-1 flex flex-wrap gap-1">
                              {icdSuggest.map((c) => {
                                const added = icdCodes.includes(c.code);
                                return (
                                  <button key={`${c.source}:${c.code}:${c.label}`} type="button" disabled={added || !isValidIcd10(c.code)}
                                    title={icdDisplayLine(c)}
                                    data-help-id="icd-kod-ekle" onClick={() => {
                                      setIcdCodes((p) => [...p, c.code]);
                                      set("impression", `${report.impression}${report.impression && !report.impression.endsWith("\n") ? "\n" : ""}ICD-10: ${c.code} — ${c.label}`);
                                    }}
                                    className={`rounded px-1.5 py-0.5 text-[10px] font-semibold ${added ? "bg-emerald-100 text-emerald-700" : "bg-white text-[var(--sl700)] ring-1 ring-[var(--sl300)] hover:bg-[var(--sl100)]"}`}>
                                    {added ? "✓ " : ""}{c.source === "kurum" ? "◆ " : ""}{c.code} · {c.label}
                                  </button>
                                );
                              })}
                            </div>
                          )}
                        </div>
                      )}
                      {report.measurementsText && (() => {
                        const rows = parseMeasurements(report.measurementsText);
                        const sum = measureSummary(rows);
                        return (
                          <div>
                            <div className="font-bold uppercase text-[var(--sl900)]">Ölçümler</div>
                            <div className="mt-0.5 text-[9.5px] text-[var(--sl600)]">{measureSummaryText(sum)}</div>
                            <table className="mt-1 w-full border-collapse text-[10.5px]">
                              <thead>
                                <tr className="border-b border-[var(--sl300)] text-left text-[9.5px] uppercase text-[var(--sl600)]">
                                  <th className="py-0.5 pr-2 font-bold">Kesit</th>
                                  <th className="py-0.5 pr-2 font-bold">Ölçüm</th>
                                  <th className="py-0.5 pr-2 font-bold">Değer</th>
                                  <th className="py-0.5 font-bold">Ayrıntı</th>
                                </tr>
                              </thead>
                              <tbody>
                                {rows.map((r, i) => (
                                  <tr key={i} className="border-b border-[var(--sl100)] align-top">
                                    <td className="py-0.5 pr-2 font-mono">{r.slice ?? "—"}</td>
                                    <td className="py-0.5 pr-2">{r.kind || "—"}</td>
                                    <td className="py-0.5 pr-2 font-mono">{r.value || "—"}</td>
                                    <td className="py-0.5 text-[var(--sl600)]">{r.detail || r.raw}</td>
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                          </div>
                        );
                      })()}
                      <p className="mt-1 text-[10px] italic text-[var(--sl500)]">{report.engine === "image-review" ? "Bu protokol hastalık sınıflandırması yapmaz; kare başına piksel ölçümleri yazdırma raporuna dahil edilmemiştir. Görüntüler radyolog tarafından değerlendirilmelidir." : "Bu çıktı yapay zeka/kural tabanlı veya DEMO desteklidir; hekim doğrulaması gerekir."}</p>
                    </div>
                    <div className="flex flex-col items-center gap-2 md:col-span-4">
                      {images.length === 0 && <div className="flex h-40 w-full items-center justify-center rounded border border-dashed border-[var(--sl300)] text-[10px] text-[var(--sl400)]">Anahtar kesit yok</div>}
                      {images.map((im, i) => (
                        <figure key={i} className="w-full max-w-[230px]">
                          {/* eslint-disable-next-line @next/next/no-img-element */}
                          <img src={im.src} alt={im.cap} className="block aspect-square w-full rounded-md border-2 border-[var(--sl900)] bg-black object-contain" />
                          <figcaption className="mt-0.5 text-center font-mono text-[9.5px] font-bold text-[var(--sl600)]">{im.cap}</figcaption>
                        </figure>
                      ))}
                    </div>
                  </div>
                </div>

                <div className="mt-6">
                  <h2 className="text-sm font-black uppercase tracking-wide text-[#0e7490]">{report.engine === "image-review" ? "Otomatik tanısal bulgu yok" : "AI aday bulguları / DEMO ve hekim doğrulaması"}</h2>
                  <div className="mt-1 h-0.5 w-full bg-[var(--sl200)]" />
                  {report.engine === "image-review" ? (
                    <p className="mt-2 text-[11px] italic text-[var(--sl600)]">Bu analiz yalnızca piksel dağılımı ölçtü; hastalık adayı üretmedi. Tanısal bulgular radyolog tarafından belirlenmelidir.</p>
                  ) : <table className="mt-2 w-full border-collapse text-[11px]">
                    <thead><tr className="border-b border-[var(--sl300)] text-left font-bold text-[var(--sl600)]"><th className="w-[22%] py-1.5 pr-2">Bulgu / konum</th><th className="w-[18%] py-1.5 pr-2">Kesit</th><th className="w-[40%] py-1.5 pr-2">Açıklama / ölçüm</th><th className="w-[20%] py-1.5 text-right">Radyolog</th></tr></thead>
                    <tbody>
                      {report.findings.length === 0 && <tr><td colSpan={4} className="py-2 italic text-[var(--sl500)]">Bulgu kaydı yok.</td></tr>}
                      {report.findings.filter((f) => report.engine !== "image-review" || (f.category !== "Görüntü ölçümü" && f.category !== "Sistem")).map((f, i) => {
                        const st = report.findingsApproval[f.id] ?? (approved ? "onaylandi" : "bekliyor");
                        const storedCls = report.findingsReasonClass?.[f.id];
                        const shownCls: ReasonClass = isReasonClass(storedCls) ? storedCls : classifyReason(report.findingsReason[f.id] ?? "");
                        return (
                          <tr key={f.id} className="border-b border-[var(--sl200)] align-top">
                            <td className="py-2.5 pr-2 font-bold"><div>{i + 1}. {f.label}</div><div className="mt-0.5 text-[9.5px] font-normal text-[var(--sl500)]">{f.anatomicalLocation}</div></td>
                            <td className="py-2.5 pr-2"><div className="font-bold text-[#0e7490]">{onGotoSlice && f.category !== "Sistem" ? <button type="button" className="underline decoration-dotted print:no-underline" data-help-id="kesite-git" onClick={() => { onGotoSlice(f.keySliceNumber); onClose(); }}>Kesit {f.keySliceNumber}</button> : `Kesit ${f.keySliceNumber}`}</div><div className="font-mono text-[10px] text-[var(--sl600)]">{f.sliceRangeStr}</div>{f.zLocationMm !== undefined && <div className="font-mono text-[9px] text-[var(--sl400)]">z {f.zLocationMm > 0 ? "+" : ""}{f.zLocationMm} mm</div>}</td>
                            <td className="py-2.5 pr-2 leading-snug text-[var(--sl700)]"><div>{f.detail}</div><div className="mt-1 font-mono text-[9.5px] text-[var(--sl500)]">{f.densityOrSignal} · {f.sizeMmStr}{fmtConf(f) ? ` · ${fmtConf(f)}` : ""}{f.metrics?.volumeMl !== undefined ? ` · V ${f.metrics.volumeMl} mL` : ""}</div></td>
                            <td className="py-2.5 text-right font-bold">
                              {!approved && canWrite ? (
                                <button type="button" data-help-id="bulgu-dongusu" onClick={() => cycle(f.id)} className={`cursor-pointer rounded border px-2 py-0.5 text-[10px] font-bold print:border-none ${st === "onaylandi" ? "border-emerald-300 bg-emerald-50 text-emerald-800" : st === "reddedildi" ? "border-rose-300 bg-rose-50 text-rose-800" : st === "duzenlendi" ? "border-amber-300 bg-amber-50 text-amber-800" : "border-[var(--sl300)] bg-[var(--sl100)] text-[var(--sl700)]"}`}>{STATUS_TR[st]}</button>
                              ) : <span>{STATUS_TR[st]}</span>}
                              {!approved && canWrite && needsReviewReason(st) && (
                                <div className="mt-1 print:hidden">
                                  <textarea
                                    value={report.findingsReason[f.id] ?? ""}
                                    onChange={(e) => setReason(f.id, e.target.value)}
                                    rows={2}
                                    maxLength={REVIEW_REASON_MAX}
                                    placeholder={st === "reddedildi" ? "Ret gerekçesi (zorunlu)" : "Düzenleme gerekçesi (zorunlu)"}
                                    aria-label={`${f.label} için gözden geçirme gerekçesi`}
                                    className={`w-40 max-w-full resize-y rounded border px-1.5 py-1 text-left text-[10px] font-normal ${normalizeReviewReason(report.findingsReason[f.id]) ? "border-[var(--sl300)] text-[var(--sl700)]" : "border-amber-400 bg-amber-50 text-amber-900"}`}
                                  />
                                  <div className="mt-1">
                                    <select
                                      value={shownCls}
                                      onChange={(e) => setReasonClass(f.id, e.target.value as ReasonClass)}
                                      aria-label={`${f.label} için gerekçe sınıfı`}
                                      className="w-40 max-w-full rounded border border-[var(--sl300)] bg-white px-1.5 py-1 text-left text-[10px] font-normal text-[var(--sl700)]"
                                    >
                                      {REASON_CLASSES.map((c) => (
                                        <option key={c} value={c}>{REASON_CLASS_LABEL[c]}</option>
                                      ))}
                                    </select>
                                    {!isReasonClass(storedCls) && normalizeReviewReason(report.findingsReason[f.id]) && (
                                      <div className="mt-0.5 text-[9px] text-[var(--sl500)]">Önerilen sınıf — değiştirebilirsiniz; seçim kaydedilir.</div>
                                    )}
                                  </div>
                                </div>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>}
                  {reasonLines.length > 0 && (
                    <div className="mt-2 text-[10px] leading-snug text-[var(--sl600)]">
                      <div className="font-bold uppercase text-[var(--sl700)]">Hekim gözden geçirme gerekçeleri</div>
                      <ul className="mt-0.5 list-disc pl-4">
                        {reasonLines.map((r) => (
                          <li key={r.id}><b>{r.label}</b> — {r.status === "reddedildi" ? "reddedildi" : "düzenlendi"}: {r.reason} <span className="text-[var(--sl500)]">[{r.clsLabel}{r.clsSource === "oneri" ? " · öneri" : ""}]</span></li>
                        ))}
                      </ul>
                    </div>
                  )}
                </div>

                {card && (
                  <div className="mt-4 rounded border border-[var(--sl200)] bg-[var(--sl50)] p-2.5 text-[10px] leading-snug text-[var(--sl600)]">
                    <div className="font-bold text-[var(--sl700)]">Yapay zeka yöntemi: {card.name} v{card.version}</div>
                    <div><b>Amaç:</b> {card.intendedUse}</div>
                    <div><b>Yöntem:</b> {card.method}</div>
                    <div><b>Sınırlılıklar:</b> {card.limitations.join(" · ")}</div>
                    <div><b>Klinik doğrulama:</b> {card.validation}</div>
                  </div>
                )}

                {addenda.length > 0 && (
                  <div className="mt-4">
                    <h2 className="text-sm font-black uppercase tracking-wide text-[#0e7490]">Ek raporlar (addendum)</h2>
                    <div className="mt-1 h-0.5 w-full bg-[var(--sl200)]" />
                    {addenda.map((a) => {
                      const sigs = sigRecords.filter((r) => r.addendumId === a.id);
                      return (
                        <div key={a.id} className="mt-2 text-[11px] text-[var(--sl800)]">
                          <div className="font-mono text-[9.5px] text-[var(--sl500)]">{new Date(a.createdAt).toLocaleString("tr-TR")} · {a.createdByName}</div>
                          <p className="whitespace-pre-wrap">{a.text}</p>
                          {sigs.length > 0 ? (
                            <div className="mt-0.5 font-mono text-[9px] leading-snug text-emerald-800">{sigs.map((sg, i) => <div key={i}>✍ {signatureNote(sg)}</div>)}</div>
                          ) : (
                            <div className="mt-0.5 flex flex-wrap items-center gap-2 print:hidden">
                              <span className="font-mono text-[9px] text-amber-700">İmza kaydı yok</span>
                              {canWrite && <button data-help-id="ekrapor-imzala" onClick={() => void signAddendum(a.id)} disabled={busy} className="cursor-pointer rounded border border-emerald-600 px-1.5 py-0.5 text-[9.5px] font-bold text-emerald-800 hover:bg-emerald-50 disabled:opacity-40" title={`Yöntem: ${sigMethod}`}>✍ Bu eki imzala</button>}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}

                {scoreEntries.length > 0 && (
                  <div className="mt-4">
                    <h2 className="text-sm font-black uppercase tracking-wide text-[#0e7490]"> Yapılandırılmış skor kayıtları</h2>
                    <div className="mt-1 h-0.5 w-full bg-[var(--sl200)]" />
                    {scoreEntries.map((e) => (
                      <div key={e.id} className="mt-2 text-[11px] text-[var(--sl800)]">
                        <div className="font-mono text-[9.5px] text-[var(--sl500)]">
                          {new Date(e.createdAt).toLocaleString("tr-TR")} · {e.createdByName} · {e.system} ({e.category})
                          {e.status === "eklendi-ek" ? " · ek olarak eklendi" : e.status === "eklendi" ? " · rapora eklendi" : " · taslak"}
                        </div>
                        <p className="whitespace-pre-wrap">{e.text}</p>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div className="mt-12 pt-4">
                <div className="grid grid-cols-2 gap-8 text-[11.5px]">
                  <div>
                    <div className="font-bold text-[var(--sl900)]">Raporlayan hekim:</div>
                    <div className="mt-1 font-semibold text-[var(--sl800)]">{approved ? `${report.doctorTitle} ${report.approvedBy}` : "(onay bekleniyor)"}</div>
                    {approved && <div className="text-[10px] text-[var(--sl600)]">Sicil/diploma: {report.doctorRegNo}</div>}
                    <div className="mt-6 w-48 border-b border-[var(--sl400)]" />
                  </div>
                  <div>
                    <div className="font-bold text-[var(--sl900)]">İmza / Kaşe:</div>
                    {approved ? (
                      <div className="mt-1 inline-block rounded border border-emerald-300 bg-emerald-50 p-1.5 font-mono text-[9.5px] text-emerald-800">
                        <div className="font-bold">✓ Yerel onay (kimlik doğrulaması yapılmadı)</div>
                        <div>SHA-256: {report.contentHash?.slice(0, 24)}…</div>
                        <div className="text-[9px] text-emerald-700">Kimlik doğrulanmamıştır; nitelikli elektronik imza (NES) değildir.</div>
                      </div>
                    ) : <div className="mt-1 text-[10px] italic text-[var(--sl500)]">(onay bekleniyor)</div>}
                    <div className="mt-6 w-48 border-b border-[var(--sl400)]" />
                  </div>
                </div>
                <div className="mt-6 border-t border-[var(--sl200)] pt-2 text-[9.5px] text-[var(--sl500)]">
                  <div>Bu rapordaki yapay zeka destekli bölümler taslak niteliğindedir ve sorumlu hekim onayı gerektirir.</div>
                  <div className="mt-0.5">{SHORT_DISCLAIMER} · {INTENDED_USE.product} sürüm {versionLine()}</div>
                  <div className="mt-0.5">{INTENDED_USE.regulatory}</div>
                </div>
              </div>
            </div>
          </div>

          <div className="mx-auto mt-4 max-w-[800px] space-y-3 print:hidden">
            {approved && canWrite && report.id && (
              <div className="rounded-lg border border-[var(--t30)] bg-[var(--t05)] p-3">
                <div className="text-xs font-bold text-[var(--sl200)]">Addendum ekle (onaylı rapor değiştirilemez; düzeltme ek olarak kaydedilir)</div>
                <textarea aria-label="Addendum (ek düzeltme) metni" value={addText} onChange={(e) => setAddText(e.target.value)} rows={3} className="mt-2 w-full rounded border border-[var(--t30)] bg-[var(--t10)] p-2 text-xs text-[var(--sl200)]" placeholder="Ek bulgu / düzeltme metni…" />
                {addDecision && !addDecision.ok && (
                  <p className="mt-1 rounded border border-amber-500/40 bg-amber-500/10 p-1.5 text-[10px] leading-snug text-[var(--ac-amber200)]">{addDecision.message}</p>
                )}
                {addenda.length > 0 && (
                  <p className={`mt-1 text-[10px] leading-snug ${addSeal.state === "imzasiz" ? "text-[var(--ac-amber300)]" : "text-[var(--ac-emerald300)]"}`}>{addSeal.note}</p>
                )}
                <button disabled={busy || !!addDecision} data-help-id="ekrapor-ekle" onClick={() => void addAddendum()} className="mt-2 cursor-pointer rounded bg-cyan-500 px-3 py-1 text-xs font-bold text-[var(--sl950)] disabled:opacity-40">Addendum kaydet</button>
                <span className="ml-2 text-[10px] text-[var(--sl500)]">Ek, rapordaki metinlerin aynısı olamaz; imza kaydı eke ayrıca düşülür.</span>
              </div>
            )}
            {approved && report.id && (
              <div className="rounded-lg border border-[var(--t30)] bg-[var(--t05)] p-3 text-xs text-[var(--sl300)]">
                <div className="font-bold text-[var(--sl200)]">İkinci okuma / peer review</div>
                <div className="mt-1 text-[11px] text-[var(--sl400)]">Raporu oluşturan hekim bu kaydı ekleyemez; kayıtlar denetimde görünür.</div>
                <div className="mt-2 flex flex-wrap items-center gap-2">
                  <select aria-label="İkinci okuma sonucu" value={peerResult} onChange={(e) => setPeerResult(e.target.value as PeerResult)} className="rounded border border-[var(--t34)] bg-[var(--t17)] px-2 py-1 text-xs text-[var(--sl200)]">
                    {PEER_RESULTS.map((r) => <option key={r} value={r}>{RESULT_LABELS[r]}</option>)}
                  </select>
                  <select aria-label="Uyuşmazlık türü" value={peerType} onChange={(e) => setPeerType(e.target.value)} className="rounded border border-[var(--t34)] bg-[var(--t17)] px-2 py-1 text-xs text-[var(--sl200)]">
                    <option value="">(tür seç)</option>
                    {["eksik bulgu", "fazladan bulgu", "ölçüm/yerelizasyon hatası", "yanlış yorum", "teknik/kalite", "diğer"].map((t) => <option key={t} value={t}>{t}</option>)}
                  </select>
                  <input aria-label="Akran değerlendirme notu" value={peerNote} onChange={(e) => setPeerNote(e.target.value)} maxLength={4000} placeholder={peerResult === "uyumsuz" ? "Açıklama zorunlu…" : "Not (opsiyonel)"} className="min-w-40 flex-1 rounded border border-[var(--t34)] bg-[var(--t17)] px-2 py-1 text-xs text-[var(--sl200)]" />
                  <button disabled={busy || (peerResult === "uyumsuz" && peerNote.trim().length < 5)} data-help-id="akran-inceleme" onClick={() => void sendPeerReview()} className="cursor-pointer rounded bg-violet-500 px-3 py-1 text-xs font-bold text-[var(--sl950)] hover:bg-violet-400 disabled:opacity-40">Kaydet</button>
                </div>
                {peerMsg && <div className="mt-2 text-[var(--ac-emerald300)]">✓ {peerMsg}</div>}
                <ul className="mt-2 space-y-1.5">
                  {peerList.length === 0 && <li className="text-[var(--sl500)]">Henüz ikinci okuma kaydı yok.</li>}
                  {peerList.map((p) => (
                    <li key={p.id} className="rounded border border-[var(--t25)] bg-[var(--t10)] px-2 py-1.5">
                      <span className="font-mono text-[10.5px] text-[var(--ac-cyan300)]">{p.result}</span>
                      {p.discrepancyType && <span className="ml-2 text-[10.5px] text-[var(--ac-amber300)]">{p.discrepancyType}</span>}
                      <span className="ml-2 text-[10.5px] text-[var(--sl500)]">{p.reviewedByName} · {new Date(p.createdAt).toLocaleString("tr-TR")}</span>
                      {p.note && <div className="mt-0.5 whitespace-pre-wrap text-[11px] text-[var(--sl300)]">{p.note}</div>}
                    </li>
                  ))}
                </ul>
              </div>
            )}
            {approved && report.id && (
              <div className="rounded-lg border border-[var(--t30)] bg-[var(--t05)] p-3 text-xs text-[var(--sl300)]">
                <div className="font-bold text-[var(--sl200)]">Süreli paylaşım bağlantısı</div>
                <div className="mt-1 text-[11px] text-[var(--sl400)]">Salt okunur rapor özeti + anahtar kesitler; her erişim denetimde işlenir, süresi gelince ya da siz kapatana kadar geçerlidir.</div>
                <div className="mt-2 flex flex-wrap items-center gap-2">
                  <select aria-label="Bağlantı süresi" value={shareTtl} onChange={(e) => setShareTtl(Number(e.target.value))} className="rounded border border-[var(--t34)] bg-[var(--t17)] px-2 py-1 text-xs text-[var(--sl200)]">
                    {SHARE_TTL_HOURS.map((h) => <option key={h} value={h}>{h >= 24 ? `${h / 24} gün` : `${h} saat`}</option>)}
                  </select>
                  <label className="flex items-center gap-1.5 text-[11px] text-[var(--sl400)]">
                    Görüntüleme
                    <select aria-label="Azami görüntüleme sayısı" value={shareMaxViews} onChange={(e) => setShareMaxViews(e.target.value)} className="rounded border border-[var(--t34)] bg-[var(--t17)] px-2 py-1 text-xs text-[var(--sl200)]">
                      <option value="">sınırsız</option>
                      {[1, 3, 5, 10, 25, 100].map((n) => <option key={n} value={n}>{n} kez</option>)}
                    </select>
                  </label>
                  <label className="flex items-center gap-1.5 text-[11px] text-[var(--sl400)]">
                    Erişim kodu
                    <input
                      aria-label="Alıcı erişim kodu (isteğe bağlı, 6 hane)"
                      inputMode="numeric"
                      autoComplete="off"
                      maxLength={6}
                      value={shareCode}
                      onChange={(e) => setShareCode(e.target.value.replace(/\D/g, "").slice(0, 6))}
                      placeholder="isteğe bağlı"
                      className="w-24 rounded border border-[var(--t34)] bg-[var(--t17)] px-2 py-1 font-mono text-xs tracking-[0.2em] text-[var(--sl200)]"
                    />
                  </label>
                  <label className="flex items-center gap-1.5 text-[11px] text-[var(--sl400)]" title="Bu bağlantı kod korumalı olur; kurum politikasından bağımsızdır, onu gevşetemez">
                    <input type="checkbox" checked={shareRequireCode} onChange={(e) => setShareRequireCode(e.target.checked)} />
                    Kod zorunlu (bu bağlantı)
                  </label>
                  <button disabled={busy} data-help-id="paylasim-link-olustur" onClick={() => void createShare()} className="cursor-pointer rounded bg-cyan-500 px-3 py-1 text-xs font-bold text-[var(--sl950)] hover:bg-cyan-400 disabled:opacity-40">Bağlantı oluştur + kopyala</button>
                </div>
                {shareMsg && <div className="mt-2 text-[var(--ac-emerald300)]">✓ {shareMsg}</div>}
                {shareQr && <div className="mt-2"><ShareQrCard key={shareQr.url} url={shareQr.url} code={shareQr.code} compact /></div>}
                <ul className="mt-2 space-y-1.5">
                  {shares.length === 0 && <li className="text-[var(--sl500)]">Bu rapor için bağlantı yok.</li>}
                  {shares.map((sh) => {
                    const st = shareState(sh);
                    return (
                      <li key={sh.token} className="flex flex-wrap items-center gap-2 rounded border border-[var(--t25)] bg-[var(--t10)] px-2 py-1.5">
                        <span className="font-mono text-[10.5px] text-[var(--ac-cyan300)]">…{sh.token.slice(-8)}</span>
                        <span className={`text-[10.5px] font-bold ${st === "aktif" ? "text-[var(--ac-emerald300)]" : st === "kapatildi" ? "text-[var(--ac-rose300)]" : "text-[var(--ac-amber300)]"}`}>{st === "aktif" ? "aktif" : st}</span>
                        {sh.protected && <span className="rounded bg-[var(--t25)] px-1 text-[9.5px] font-bold text-[var(--sl300)]" title="Alıcı erişim kodu gerekir">🔒 kodlu</span>}
                        <span className="text-[10.5px] text-[var(--sl500)]">{new Date(sh.expiresAt).toLocaleString("tr-TR")} · {sh.accessCount} erişim{sh.maxAccessCount ? ` · en fazla ${sh.maxAccessCount} açılış` : ""}</span>
                        {st === "aktif" && <button data-help-id="paylasim-link-kapat" onClick={() => void revokeShare(sh.token)} className="ml-auto cursor-pointer rounded border border-rose-400/40 px-2 py-0.5 text-[10.5px] font-bold text-[var(--ac-rose200)] hover:bg-rose-400/10">Kapat</button>}
                      </li>
                    );
                  })}
                </ul>
              </div>
            )}
            {report.id && (
              <div className="rounded-lg border border-[var(--t30)] bg-[var(--t05)] p-3 text-xs text-[var(--sl300)]">
                <button data-help-id="surum-gecmisi-ac" onClick={() => setShowVersions((v) => !v)} className="font-bold text-[var(--sl200)]">{showVersions ? "▾" : "▸"} Sürüm geçmişi ({versions.length})</button>
                {showVersions && (
                  <>
                    <ul className="mt-2 space-y-1.5 text-[10.5px]">
                      {versions.map((v) => {
                        const prev = versions.find((x) => x.versionNo === v.versionNo - 1);
                        const canDiff = !!v.snapshot && !!prev?.snapshot;
                        const isCurrent = v.versionNo === report.version;
                        const canRestore = !isCurrent && !!v.snapshot && report.status !== "onaylandi" && !restoreBusy;
                        return (
                          <li key={v.id} className="rounded border border-[var(--t25)] bg-[var(--t10)] p-1.5">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <span className="font-mono text-[var(--sl300)]">v{v.versionNo} · {v.action} · {v.createdByName} · {new Date(v.createdAt).toLocaleString("tr-TR")}{isCurrent && <span className="ml-1 rounded bg-cyan-500/20 px-1 text-[9px] text-[var(--ac-cyan300)]">GÜNCEL</span>}</span>
                              <span className="flex shrink-0 items-center gap-1.5">
                                {canDiff && (
                                  <button data-help-id="surum-sec" onClick={() => setDiffPair((cur) => (cur === v.versionNo ? null : v.versionNo))} title={`v${v.versionNo - 1} ile metin farkı`} className="cursor-pointer rounded border border-[var(--t39)] px-1.5 py-0.5 text-[9.5px] font-bold text-[var(--sl200)] hover:bg-[var(--t26)]">{diffPair === v.versionNo ? "Farkı kapat" : "↔ Öncekiyle fark"}</button>
                                )}
                                {!isCurrent && (
                                  <button data-help-id="surum-geri-yukle" onClick={() => void restoreVersion(v.versionNo)} disabled={!canRestore} title={report.status === "onaylandi" ? "Onaylı rapor geri yüklenemez; addendum ekleyin" : !v.snapshot ? "Bu sürümün anlık görüntüsü yok" : `v${v.versionNo} içeriğini yeni sürüm olarak geri yükle`} className="cursor-pointer rounded border border-amber-600/60 px-1.5 py-0.5 text-[9.5px] font-bold text-[var(--ac-amber300)] hover:bg-amber-500/10 disabled:cursor-not-allowed disabled:opacity-40">↩ Bu sürüme dön</button>
                                )}
                              </span>
                            </div>
                            {diffPair === v.versionNo && prev && (
                              <div className="mt-1.5 border-t border-[var(--t30)] pt-1.5">
                                <div className="mb-1 font-mono text-[9px] text-[var(--sl500)]">v{(v.versionNo - 1)} → v{v.versionNo}</div>
                                <ReportDiffView aRaw={prev.snapshot} bRaw={v.snapshot} />
                              </div>
                            )}
                          </li>
                        );
                      })}
                    </ul>
                    {restoreMsg && <p className="mt-2 rounded border border-amber-500/40 bg-amber-500/10 p-1.5 text-[10px] leading-snug text-[var(--ac-amber200)]">{restoreMsg}</p>}
                    <p className="mt-1.5 text-[9px] leading-snug text-[var(--sl500)]">«Bu sürüme dön» geçmişi değiştirmez; seçilen içerik yeni bir sürüm olarak kaydedilir ve rapor taslağa döner. Fark, teknik/bulgular/izlenim/öneri metinlerini karşılaştırır; klinik anlam çıkarımı yapılmaz.</p>
                  </>
                )}
              </div>
            )}
          </div>
        </div>
      </div>

      {dialog && (
        <div ref={confirmRef} tabIndex={-1} role="dialog" aria-modal="true" aria-label="Raporu onayla" className="fixed inset-0 z-[60] flex items-center justify-center bg-black/75 p-4">
          <div className="w-full max-w-md rounded-xl border border-emerald-500/40 bg-[var(--t47)] p-5 shadow-2xl">
            <h3 className="text-sm font-bold uppercase tracking-wider text-[var(--sl100)]">Raporu onayla</h3>
            <p className="mt-2 text-xs leading-relaxed text-[var(--sl400)]">
              Onaylandıktan sonra rapor <b>kilitlenir</b>; değişiklik yalnızca addendum ile yapılır.
            </p>
            {leftPlaceholders.length > 0 && (
              <p className="mt-3 rounded-md border border-amber-400/40 bg-amber-400/10 p-2.5 text-[11px] leading-relaxed text-[var(--ac-amber200)]">
                ⚠ Raporunda doldurulmamış şablon alanları var: {leftPlaceholders.map((x) => `[${x}]`).join(", ")}. Onaydan önce eksiksiz olması önerilir.
              </p>
            )}
            {(consistency.unmatchedText.length > 0 || consistency.unmatchedMeasurements.length > 0) ? (
              <div className="mt-3 rounded-md border border-amber-400/40 bg-amber-400/10 p-2.5 text-[11px] leading-relaxed text-[var(--ac-amber100)]">
                <b>⚖ Metin ↔ ölçüm kontrolü:</b> {consistency.note}
                {consistency.unmatchedText.length > 0 && (
                  <div className="mt-1">Metinde var, ölçüm bölümünde yok: {consistency.unmatchedText.slice(0, 6).map((x) => x.raw).join(", ")}</div>
                )}
                {consistency.unmatchedMeasurements.length > 0 && (
                  <div className="mt-0.5">Ölçüldü ama metinde geçmiyor: {consistency.unmatchedMeasurements.slice(0, 6).map((x) => x.raw).join(", ")}</div>
                )}
                <div className="mt-1 text-[10px] text-[var(--ac-amber200)]/80">Kural tabanlı ön denetimdir; klinik anlam da taşımayabilir. Onayı engellemez.</div>
              </div>
            ) : consistency.textCount + consistency.measurementCount > 0 ? (
              <p className="mt-3 rounded-md border border-emerald-500/30 bg-emerald-500/5 p-2.5 text-[11px] text-[var(--ac-emerald200)]">✓ Metindeki ölçüler kayıtlı ölçümlerle uyumlu ({consistency.matched}/{consistency.textCount}).</p>
            ) : null}
            <div className="mt-3 rounded-md border border-[var(--t34)] bg-[var(--t17)] p-2.5 text-xs text-[var(--sl200)]">
              <div className="font-bold">{user.title} {user.fullName}</div>
              <div className="text-[var(--sl400)]">Sicil/diploma: {user.regNo || <span className="text-[var(--ac-amber300)]">tanımlı değil</span>}</div>
              <a href={`${process.env.NEXT_PUBLIC_BASE_PATH ?? ""}/yonetim`} className="mt-1 inline-block text-[11px] text-[var(--ac-cyan400)] hover:underline">Hekim profilini düzenle →</a>
            </div>
            <p className="mt-3 rounded-md border border-amber-400/40 bg-amber-400/10 p-2.5 text-[11px] leading-relaxed text-[var(--ac-amber200)]">
              {sessionIdentity
                ? <>Onay sahibi <b>{user.fullName}</b> olarak oturumla doğrulanmıştır; rapora bu ad yazılır ve içerik SHA-256 ile mühürlenir. Bu, nitelikli elektronik imza (NES) değildir.</>
                : <>⚠ Uygulamada oturumsuz demo modundayız: bu onay kimlik doğrulaması yapmaz. Rapora yukarıdaki ad yazılır ve içerik SHA-256 ile mühürlenir; NES değildir.</>}
            </p>
            {dictatedFields(dictLog).length > 0 && (
              <div className="mt-3 rounded-md border border-cyan-400/40 bg-cyan-400/10 p-2.5 text-[11px] leading-relaxed text-[var(--ac-cyan100)]" data-testid="dictation-review">
                <b>🎤 Dikte kullanıldı:</b>{" "}
                {evidenceSummary(buildDictationEvidence({
                  log: dictLog,
                  hashes: {},
                  reviewed,
                  reviewedAt: reviewed === "bos" ? null : new Date(),
                }))}
                <div className="mt-1.5 flex flex-wrap gap-3">
                  {([["evet", "Okudum, sorumluluğu bende"], ["hayir", "Okumadım"]] as const).map(([val, label]) => (
                    <label key={val} className="flex cursor-pointer items-center gap-1.5">
                      <input
                        type="radio"
                        name="dictation-review"
                        checked={reviewed === val}
                        onChange={() => setReviewed(val)}
                      />
                      {label}
                    </label>
                  ))}
                </div>
                <div className="mt-1 text-[10px] text-[var(--ac-cyan200)]/80">
                  Bu işaret bir e-imza değildir; delile (imza bloğu) yazılır. Metin sunucuya özetiyle bağlanır
                  (SHA-256); konuşmayı tanıyan motor sunucuda değil, bu tarayıcıda çalışır.
                </div>
              </div>
            )}
            {report.measurementsText?.trim() && (
              <label className="mt-3 flex cursor-pointer items-start gap-2 rounded-md border border-[var(--t34)] bg-[var(--t17)] p-2.5 text-[11px] leading-snug text-[var(--sl200)] hover:border-cyan-500/50">
                <input type="checkbox" className="mt-0.5" checked={srAutoSend} onChange={(e) => { setSrPrefTouched(true); setSrAutoSend(e.target.checked); }} />
                <span><b>Ölçümleri TID 1500 SR olarak PACS&apos;e gönder (STOW-RS)</b><br />
                <span className="text-[var(--sl400)]">Onay başarıyla kaydedildikten sonra, sayısal ölçümlerden Comprehensive SR üretilip PACS&apos;e gönderilir. Sunucu nesneyi iletir ve denetime yazar; ölçüm içeriği doğrulanmaz. Gönderim başarısız olursa rapor yine onaylı kalır.</span>
                {srPrefHint && <span className="mt-0.5 block text-[10px] text-[var(--sl500)]">{srPrefHint}</span>}</span>
              </label>
            )}
            {error && <div className="mt-2 text-xs font-semibold text-[var(--ac-rose300)]">{error}</div>}
            <div className="mt-4 flex justify-end gap-2">
              <button onClick={() => { setDialog(false); setError(""); }} className="cursor-pointer rounded-lg border border-[var(--t34)] px-3.5 py-1.5 text-xs text-[var(--sl300)] hover:bg-[var(--t26)]">İptal</button>
              <button disabled={busy || pending > 0 || missingReasons.length > 0 || !user.fullName.trim()} data-help-id="rapor-onayla-ver" onClick={() => void save("approve")} className="cursor-pointer rounded-lg bg-emerald-500 px-4 py-1.5 text-xs font-bold text-[var(--sl950)] hover:bg-emerald-400 disabled:opacity-40">{busy ? "Onaylanıyor…" : "✓ Onayla ve kilitle"}</button>
            </div>
            {pending > 0 && <div className="mt-2 text-[11px] text-[var(--ac-amber300)]">{pending} bulgu gözden geçirilmedi.</div>}
            {missingReasons.length > 0 && <div className="mt-2 text-[11px] text-[var(--ac-rose300)]">{missingReasons.length} bulgu için ret/düzenleme gerekçesi eksik; onay için gerekçe zorunlu.</div>}
          </div>
        </div>
      )}
      {translateOpen && (
        <ReportTranslationModal
          source={{
            reportId: report.id,
            clinicalInfo: report.clinicalInfo,
            technique: report.technique,
            findingsText: report.findingsText,
            impression: report.impression,
            recommendation: report.recommendation,
            patientName: report.patientName,
            studyDate: report.studyDate,
            modality: report.modality,
            approved: approved,
          }}
          onClose={() => setTranslateOpen(false)}
        />
      )}
      {letterOpen && (
        <PatientLetterModal
          source={{
            patientName: report.patientName,
            studyDate: report.studyDate,
            modality: report.modality,
            bodyPart: report.bodyPart,
            findingsText: report.findingsText,
            impression: report.impression,
            recommendation: report.recommendation,
            institution: report.institution,
            approvedBy: report.approvedBy,
            doctorTitle: report.doctorTitle,
            approved: report.status === "onaylandi",
          }}
          onClose={() => setLetterOpen(false)}
        />
      )}
    </div>
  );
}

