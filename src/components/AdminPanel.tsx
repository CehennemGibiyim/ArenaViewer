"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import type { UserInfo } from "@/lib/types";
import { AUTH_LABELS, PACS_PRESETS, type PacsAuthType, type PacsConfig } from "@/lib/pacsPresets";
import { logoutWithSso } from "@/lib/logoutClient";
import { REASON_CLASS_LABEL, isReasonClass } from "@/lib/findingReview";
import RetrievalQueuePanel from "@/components/RetrievalQueuePanel";
import OrgShortcutPolicyPanel from "@/components/OrgShortcutPolicyPanel";
import OrgDisplayPolicyPanel from "@/components/OrgDisplayPolicyPanel";
import HelpDock from "@/components/HelpDock";
import { ADMIN_TABS } from "@/lib/helpDock";
import {
  backupAge, backupState, formatBytes, formatMetricValue, maskShareToken, shareRemaining, shadowRows,
  summarizeChecks, type CheckLevel, type EnvCheck, type ParsedMetric,
} from "@/lib/adminHealth";
import type { DrillReport } from "@/lib/backupDrill";
import ErasurePanel from "@/components/ErasurePanel";
import IndicationCatalogPanel from "@/components/IndicationCatalogPanel";
import TemplatePackagesPanel from "@/components/TemplatePackagesPanel";
import IcdCodingPanel from "@/components/IcdCodingPanel";
import DictateDictionaryPanel from "@/components/DictateDictionaryPanel";
import ComplianceTraceCard from "@/components/ComplianceTraceCard";
import RestoreWizardPanel from "@/components/RestoreWizardPanel";

type Tab = "profile" | "sessions" | "users" | "audit" | "ai" | "stats" | "security" | "integration" | "providers" | "compliance" | "health" | "backup" | "sharing" | "policy" | "indications" | "packages" | "icd" | "dictate";
interface AuditRow { id: number; ts: string; username: string; action: string; entityType: string; entityId: string; details: string; hash: string }
interface UserRow { id: number; username: string; fullName: string; title: string; regNo: string; role: string; active: boolean; twoFactorEnabled: boolean; lastLoginAt: string | null; ldap?: boolean; ldapDn?: string; emailMasked?: string; memberships?: { org: string; role: string; source: string }[] }
interface SessionRow { id: string; userId: number; username: string; fullName: string; role: string; createdAt: string; lastSeenAt: string; expiresAt: string; revokedAt: string | null; ip: string; client: string; state: "aktif" | "suresi-dolmus" | "iptal-edilmis"; current: boolean }
interface RegistryRow { id?: number; org?: string; name: string; version: string; modality: string; task: string; stage: "aday" | "aktif" | "emekli"; trafficPercent: number; fingerprint: string; notes: string; updatedAt?: string }
interface ServingRunRow { id: number; task: string; model: string; bucket: number; engine: string; org?: string; studyUidShort: string; at: string }
interface RollbackTaskRow {
  task: string;
  applied: boolean;
  dryRun?: boolean;
  decision: "terfi" | "bekle" | "geri-al" | null;
  valid?: boolean;
  baseline: { name: string; version: string; n: number; approved: number; trafficPercent: number };
  canary: { name: string; version: string; n: number; approved: number; trafficPercent: number };
  delta: number | null;
  ci95: { lo: number; hi: number } | null;
  reasons: string[];
  note: string;
  summary?: string;
  plannedChange: { stage: string; trafficPercent: number } | null;
}
interface RollbackResp { ok?: boolean; dryRun?: boolean; evaluated?: number; appliedCount?: number; results?: RollbackTaskRow[]; note?: string; error?: string; policy?: { minCanaryN: number; margin: number } }
interface RegistryState { entries: RegistryRow[]; summary: Record<string, number>; issues: string[]; runs?: ServingRunRow[] | null }
interface PerfRow { engine: string; model?: string; cardVersion?: string; category: string; shown: number; approved: number; rejected: number; edited: number; pending: number; manualAdded: number; ppv: number | null }
interface AccessAnomalyRow { kind: string; key: string; actor: string; severity: "yuksek" | "orta" | "izle"; title: string; detail: string; count: number; windowMin: number | null; firstAt: string; lastAt: string; entityId?: string }
interface AccessAnomalyReport { generatedAt: string; windowDays: number; scannedAuditRows: number; scannedAttempts: number; anomalies: AccessAnomalyRow[]; alert: { total: number; high: number; sent: number }; note: string }

/** /api/admin/health yanıtı — tüm alanlar sunucudan; sır değeri taşınmaz. */
interface HealthOut {
  generatedAt: string;
  checks: EnvCheck[];
  summary: { ok: number; uyari: number; kritik: number; bilgi: number; total: number };
  health: { ready: boolean | null; live: boolean | null; error?: string };
  metrics: { ok: boolean; parsed: ParsedMetric[]; error?: string };
  /** Hız sınırı deposu (g-webhard): paylaşımlı mı, sağlığı ne? */
  rateStore?: {
    kind: "redis" | "memory";
    shared: boolean;
    warning: string | null;
    health: { ok: boolean; kind: "redis" | "memory"; detail: string } | null;
  };
  note: string;
}
/** Paylaşım bağlantısı satırı (sunucu `ShareRow`). */
interface ShareRowView {
  id: number; token: string; kind: string; reportId: number | null; createdByName: string;
  expiresAt: string; revokedAt: string | null; accessCount: number; maxAccessCount?: number | null; lastAccessAt: string | null; createdAt: string;
  /** Alıcı erişim kodu isteniyor mu? (özet/sayaç sunucuda kalır) */
  protected?: boolean;
}
interface ShadowRowView { engine: string; model: string; count: number; findings: number; firstAt: string | null; lastAt: string | null }

interface DisagreementCategory { engine: string; category: string; decided: number; approved: number; rejected: number; edited: number; disagreementRate: number | null }
interface DisagreementReason { engine: string; category: string; label: string; status: "reddedildi" | "duzenlendi"; reason: string; cls?: string; clsSource?: "hekim" | "oneri" }
interface ReasonClassDigest { cls: string; label: string; count: number }
interface DisagreementAlertInfo { total: number; sent: number; threshold: number; minDecided: number; reasonClasses: ReasonClassDigest[] }
/** Hekim geri bildirim döngüsü (a-feedback) — `GET /api/ai/feedback` yanıtı. */
interface FeedbackEngineRow {
  engine: string; shown: number; approved: number; rejected: number; edited: number; pending: number;
  missed: number; decidedAi: number; sensitivity: number | null; specificity: number | null;
  ppv: number | null; trueNegatives: number | null;
  sensitivityCI: [number, number] | null; ppvCI: [number, number] | null;
}
interface FeedbackCategoryRow {
  engine: string; category: string; shown: number; approved: number; rejected: number; edited: number;
  pending: number; decidedAi: number; ppv: number | null; ppvCI: [number, number] | null;
}
interface FeedbackReport {
  engines: FeedbackEngineRow[];
  rows: FeedbackCategoryRow[];
  falsePositives: { engine: string; category: string; label: string; reason: string; reasonClass?: string; reasonClassSource?: "hekim" | "oneri"; slice: number | null; studyRef: string | null; at: string | null; score: number | null }[];
  missed: { engine: string; category: string; label: string; slice: number | null; studyRef: string | null; at: string | null }[];
  totals: { aiShown: number; decided: number; approved: number; rejected: number; edited: number; missed: number; cleanStudies: number; sensitivity: number | null; specificity: number | null; ppv: number | null };
  thresholdCurve: { threshold: number; recall: number | null; precision: number | null; kept: number; dropped: number }[];
  suggestedThreshold: number | null; suggestedThresholdWhy: string;
  calibration?: CalibrationView;
  calibrationGroups?: CalibrationGroupView[];
  thresholds?: ThresholdView;
  lowConfidence?: LowConfRow[];
  warnings: string[]; note: string; generatedAt?: string;
  sample?: { reportsScanned: number; reportsApproved: number; findings: number; cleanStudies: number; limit: number };
  specificitySource?: string;
}

/** Kalibrasyon (a-uncert) — `GET /api/ai/feedback` içindeki `calibration`. */
interface CalibrationView {
  kind: "isotonic";
  blocks: { lo: number; hi: number; n: number; p: number }[];
  n: number; ok: boolean; reason: string; inSample: true; meanShift: number | null;
  ece: number | null; quality: "iyi" | "orta" | "zayif" | "bilinmiyor"; qualityNote: string;
  cases: number; minCases: number;
}
interface ThresholdView {
  chosen: { threshold: number; precision: number; recall: number; kept: number } | null;
  showAt: number; inspectAt: number; note: string;
}
interface LowConfRow {
  engine: string; category: string; label: string; raw: number; calibrated: number;
  why: string; slice: number | null; studyRef: string | null;
}
/** Motor/beyan edilen model + kategori kırılımı (a-uncert): `calibrationGroups`. */
interface CalibrationGroupView {
  engine: string; model: string; category: string; cases: number;
  calibration: CalibrationView;
  suggestedThreshold: { threshold: number; precision: number; recall: number; kept: number } | null;
}

interface DisagreementStats {
  categories: DisagreementCategory[];
  reasons: DisagreementReason[];
  tally: { decided: number; rejected: number; edited: number; rate: number | null; withReason: number };
  alert?: DisagreementAlertInfo | null;
  alertError?: string | null;
}
interface WorkflowStats {
  total: number; byStatus: Record<string, number>; byModality: Record<string, number>;
  approved: number; medianHours: number | null; p90Hours: number | null; meanHours: number | null;
  pendingDrafts: number; staleDrafts: { olderDays: number; count: number };
  perRadiologist: { name: string; approved: number; medianHours: number | null; p90Hours: number | null }[];
}
interface WeekBucket { weekStart: string; label: string; approved: number; medianHours: number | null; p90Hours: number | null }
interface PeerScoreBucket { score: 1 | 2 | 3; label: string; count: number; pct: number }
interface PeerStats {
  total: number; agreementRate: number | null;
  /** %95 Wilson aralığı (0–1); değerlendirme yoksa null. */
  agreementCi: { low: number; high: number } | null;
  byScore: PeerScoreBucket[];
  byDiscrepancy: { type: string; count: number }[];
  byReviewer: {
    name: string; count: number; known: number; disagreements: number;
    disagreementRate: number | null; agreementRate: number | null;
    agreementCi: { low: number; high: number } | null;
  }[];
  needsFollowUp: { id: number; reportId: number; reviewedByName: string; note: string; createdAt: string }[];
  note: string;
}
interface PeerTarget { ratePct: number; expected: number; reviewed: number; remaining: number; met: boolean; note: string }
/** İkinci okuma ataması (d-peer): örneklenen rapor → hekim. */
interface PeerAssignment {
  id: number; reportId: number; assignedTo: number | null; assignedToName: string;
  assignedBy: number | null; assignedByName: string; note: string; status: string;
  createdAt: string; completedAt: string | null;
  /** Zamanlanmış taramanın hatırlatma sayacı (0 = hiç hatırlatılmadı). */
  reminderCount?: number; lastReminderAt?: string | null; escalatedAt?: string | null;
}
interface PeerAssignPayload {
  assignments: PeerAssignment[];
  summary: { total: number; pending: number; completed: number; cancelled: number; overdue: number; meanDays: number | null; pendingBy: { name: string; count: number }[]; note: string };
  radiologists?: { id: number; name: string; role: string }[];
}
/** RADPEER kalite toplantısı (d-peer kalanı): gündemdeki vaka. */
interface PeerConfCase {
  reportId: number; reviewId: number | null; score: 1 | 2 | 3 | null;
  discrepancyType: string; decision: "tartisildi" | "eylem" | "egitim" | "kapatildi";
  owner: string; dueDate: string;
  /** Vaka notu yalnız uygulamada kalır; tutanak metnine girmez. */
  note: string;
}
/** Kuruma özel etiket (h-label kalanı). */
interface LabelVocabRow { id: string; label: string; tone: string; retired: boolean; createdByName: string; createdAt: string }
interface LabelVocabPayload {
  custom: LabelVocabRow[];
  vocabulary: { id: string; label: string; tone: string; custom: boolean; retired: boolean }[];
  tones: string[];
  limit: number;
  note: string;
  error?: string;
}
/** RADPEER kalite toplantısı kaydı. */
interface PeerConfRow {
  id: number; title: string; heldAt: string; chair: string; participants: string[];
  minutes: string; status: "planlandi" | "yapildi" | "iptal"; cancelReason: string;
  cases: PeerConfCase[]; createdByName: string;
  summary: { cases: number; actions: number; overdueActions: number; unscored: number };
}
interface PeerConfPayload {
  conferences: PeerConfRow[];
  /** Toplantıya girmemiş son ikinci okuma vakaları (gündem kuyruğu). */
  queue?: { reportId: number; reviewId: number; result: string; discrepancyType: string; reviewedByName: string }[];
  /** Yapılmış toplantılardan açık eylemler (termini geçenler önce). */
  actions?: { conferenceId: number; title: string; heldAt: string; reportId: number; owner: string; dueDate: string; overdue: boolean }[];
  privacyNote: string;
}
interface TatTarget { status: "hedef-icinde" | "sinirda" | "hedef-disi" | "bilinmiyor"; targetHours: number; ratio: number | null; note: string }
interface Status { keySource: string; plaintext: { studies: number; reports: number }; totals: Record<string, number>; retentionDraftDays: number }
type Settings = {
  retentionDraftDays: number;
  criticalWebhookUrl: string;
  /** Kritik bulgu kanalları: e-posta/SMS/çağrı/webhook (JSON dizi metni). */
  notifyChannels?: string;
  notifyChannelErrors?: string[];
  pacsBaseUrl: string;
  pacs: PacsForm;
  /** MWL ek uçları: ayrı DICOMweb MWL kökü ve/veya DIMSE C-FIND köprüsü. */
  pacsMwl?: { mwlRoot: string; dimseUrl: string };
  compliance: string;
  /** Paylaşım kurum politikası (f-share). */
  sharePolicy?: { requireCode: boolean; maxTtlHours: number; maxViewsCap: number | null };
  env: { llm: boolean; his: boolean; pacsAuth: boolean; keySource: string };
};
/** Sunucu sır alanlarını boş döndürür; varlıkları bu bayraklarla bildirir. */
type PacsForm = PacsConfig & { hasPassword: boolean; hasToken: boolean; hasHeader: boolean; hasClientKey: boolean };
type PacsTestOut = { ok: boolean; steps: { name: string; ok: boolean; http: number | null; ms: number; message: string }[] };

const COMPLIANCE = [
  { id: "intended", t: "Amaçlanan kullanım (intended use) belgesi", h: "Hangi modalite/endikasyon, hangi kullanıcı, karar desteği düzeyi." },
  { id: "class", t: "Tıbbi cihaz yazılımı sınıflandırması (AB MDR / TİTCK)", h: "Tanıyı etkileyen bilgi sağlayan yazılım genellikle düzenlemeye tabidir." },
  { id: "qms", t: "Kalite yönetim sistemi (ISO 13485)", h: "" },
  { id: "lifecycle", t: "Yazılım yaşam döngüsü (IEC 62304) ve sürüm yönetimi", h: "" },
  { id: "risk", t: "Risk yönetimi dosyası (ISO 14971)", h: "Otomasyon yanlılığı, yanlış negatif, veri bozulması." },
  { id: "clinical", t: "Klinik değerlendirme / performans çalışması", h: "Gölge mod + kendi verinizde duyarlılık/özgüllük (AI Performans sekmesi veri toplar)." },
  { id: "usability", t: "Kullanılabilirlik mühendisliği (IEC 62366)", h: "" },
  { id: "cyber", t: "Siber güvenlik: sızma testi, yedekleme, felaket kurtarma", h: "" },
  { id: "kvkk", t: "KVKK: VERBİS kaydı, aydınlatma metni, etki analizi", h: "/gizlilik şablonunu kurumunuza göre doldurun." },
  { id: "nes", t: "Nitelikli elektronik imza (NES) sağlayıcı entegrasyonu", h: "Mevcut onay parola ile yeniden doğrulamadır; NES değildir." },
  { id: "pacs", t: "PACS/HBYS bağlantı testleri (kurum ortamında)", h: "" },
  { id: "pms", t: "Satış sonrası gözetim ve olay bildirimi", h: "" },
];

async function api<T>(url: string, init?: RequestInit): Promise<{ ok: boolean; data: T }> {
  const r = await apiFetch(url, init);
  return { ok: r.ok, data: (await r.json().catch(() => ({}))) as T };
}
const json = (method: string, body: unknown): RequestInit => ({ method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
import { formatHours } from "@/lib/workflowStats";
import { apiFetch } from "@/lib/csrfClient";
import IntegrationProviders from "./IntegrationProviders";
import ResultPullSchedulePanel from "./ResultPullSchedulePanel";
import FhirSeriesPanel from "./FhirSeriesPanel";
import SwfMatrixPanel from "./SwfMatrixPanel";
import BiasAuditPanel from "./BiasAuditPanel";
import StandardizationPanel from "./StandardizationPanel";
import type { StandardizationReport } from "@/lib/modelStandardization";
import { riskDossierSummary } from "@/lib/mdrRisk";
import { CONFERENCE_STATUS_LABELS, DECISION_LABELS, PEER_DECISIONS } from "@/lib/peerConference";
import { RISK_REGISTER } from "@/lib/riskRegister";

const card = "rounded-xl border border-[var(--t30)] bg-[var(--t06)] p-4";

/** Risk özeti sabittir ve sunucudaki uyum dosyasıyla aynı modülden gelir (ISO 14971). */
const RISK = riskDossierSummary(RISK_REGISTER);
const input = "rounded-lg border border-[var(--t30)] bg-[var(--t10)] px-2.5 py-1.5 text-xs text-[var(--sl100)] focus:border-cyan-400/50 focus:outline-none";
const btn = "cursor-pointer rounded-lg px-3 py-1.5 text-xs font-bold";
/** Paylaşım listesindeki süresi dolmuş bağlantılar için tek satır bilgi. */
function expiredHint(rows: { expiresAt: string; revokedAt: string | null }[]): string {
  const now = new Date();
  const n = rows.filter((r) => !r.revokedAt && new Date(r.expiresAt) <= now).length;
  return n > 0 ? `${n} bağlantının süresi dolmuş (kapatılmasa da erişilemez).` : "";
}

const LEVEL_STYLE: Record<CheckLevel, string> = {
  ok: "border-emerald-500/40 bg-emerald-500/10 text-[var(--ac-emerald200)]",
  uyari: "border-amber-500/40 bg-amber-500/10 text-[var(--ac-amber200)]",
  kritik: "border-rose-500/50 bg-rose-500/10 text-[var(--ac-rose200)]",
  bilgi: "border-[var(--t32)] bg-[var(--t10)] text-[var(--sl300)]",
};
type CanaryResp = {
  decision: "terfi" | "bekle" | "geri-al";
  delta: number | null;
  ci95: { lo: number; hi: number } | null;
  baselineRate: number | null;
  canaryRate: number | null;
  reasons: string[];
  note: string;
};
const LEVEL_LABEL: Record<CheckLevel, string> = { ok: "TAMAM", uyari: "UYARI", kritik: "KRİTİK", bilgi: "BİLGİ" };

export default function AdminPanel({ user }: { user: UserInfo }) {
  const [tab, setTab] = useState<Tab>("profile");
  const [msg, setMsg] = useState("");
  // Model kayıt defteri (a-modelops)
  const [registry, setRegistry] = useState<RegistryState | null>(null);
  /** t-validation: sürüm bazlı eşik izleme (değerlendirme geçmişi üzerinden). */
  const [thresholds, setThresholds] = useState<{
    rows: { modelVersion: string; latestAt: string; n: number; overall: string; warnings: string[]; metrics: { key: string; label: string; value: number | null; threshold: number | null; status: string }[] }[];
    /** a-modelops: sürümler arası vaka standardizasyonu (yoksa null). */
    standardized?: { sensitivity: StandardizationReport; specificity: StandardizationReport } | null;
    standardizedNote?: string;
    summary: string; honest: string; error?: string;
  } | null>(null);
  const [thrBusy, setThrBusy] = useState(false);
  const [thrMsg, setThrMsg] = useState("");
  const [regForm, setRegForm] = useState({ name: "", version: "", modality: "CT", task: "cv-heuristic", stage: "aday" as RegistryRow["stage"], trafficPercent: "0", notes: "", reason: "", qualityRef: "" });
  const [regBusy, setRegBusy] = useState(false);
  // Dört göz onayı (a-modelops): aşama/trafik değişikliği ikinci yönetici ister.
  type ApprovalRow = {
    id: number; name: string; version: string; fromStage: string; toStage: string;
    fromTraffic: number; toTraffic: number; reason: string; status: string; qualityRef: string;
    requestedById: number; requestedByName: string; createdAt: string; expiresAt: string;
    approvals: { byName: string; at: string; decision: "onay" | "ret"; note: string }[];
    canDecide: boolean; expiringSoon: boolean;
  };
  const [appr, setAppr] = useState<{ policy: string; ttlHours: number; pending: number; missingQualityRef?: number; requests: ApprovalRow[]; me: { id: number; name: string } } | null>(null);
  const [apprBusy, setApprBusy] = useState(0);
  // Eski (referanssız) taleplerde kararı veren, bağı onay anında tamamlar.
  const [apprRefs, setApprRefs] = useState<Record<number, string>>({});
  const loadApprovals = useCallback(async () => {
    const r = await api<{ policy: string; ttlHours: number; pending: number; missingQualityRef?: number; requests: ApprovalRow[]; me: { id: number; name: string }; error?: string }>("/api/ai/registry/requests");
    if (r.ok) setAppr(r.data);
  }, []);
  const decideApproval = async (row: ApprovalRow, decision: "onay" | "ret") => {
    const id = row.id;
    const ref = (apprRefs[id] ?? "").trim();
    if (decision === "onay" && !row.qualityRef && !ref) {
      flash("Bu talepte kurum kalite dosyası referansı yok: onaydan önce referansı yazın (bağ onay anında kurulur) ya da referanslı yeni talep açılmasını isteyin.");
      return;
    }
    setApprBusy(id);
    const r = await api<{ ok?: boolean; applied?: boolean; request?: ApprovalRow; error?: string; warning?: string }>(`/api/ai/registry/requests/${id}`, json("POST", { decision, ...(ref ? { qualityRef: ref } : {}) }));
    setApprBusy(0);
    if (r.data?.warning) { flash(r.data.warning); await loadApprovals(); return; }
    if (!r.ok) { flash(r.data?.error ?? "Karar kaydedilemedi."); await loadApprovals(); return; }
    flash(decision === "onay"
      ? (r.data.applied ? "Onaylandı ve kayıt defterine uygulandı." : "Onay kaydedildi (uygulanmadı; kayıt defteri değişmiş).")
      : "Talep reddedildi.");
    await Promise.all([loadApprovals(), loadRegistry()]);
  };
  // Kanarya değerlendirmesi (a-modelops): iki kolun onay sayıları → karar.
  const [canaryForm, setCanaryForm] = useState({ bN: "", bOk: "", bEce: "", cN: "", cOk: "", cEce: "" });
  const [canaryBusy, setCanaryBusy] = useState(false);
  const [canary, setCanary] = useState<CanaryResp | null>(null);
  // Otomatik geri alma (a-modelops): karar gerçek koşulardan + rapor durumundan.
  const [rbBusy, setRbBusy] = useState(false);
  const [rb, setRb] = useState<RollbackResp | null>(null);
  const [notifyTesting, setNotifyTesting] = useState(false);
  // Bildirim teslim kuyruğu (a-notify): başarısız kanal gönderimleri sonlu
  // geri çekilmeyle yeniden denenir; ölü mektup sayısı burada görünür.
  const [outbox, setOutbox] = useState<{ summary: { pending: number; dead: number; delivered: number; due: number; nextAt: string | null; lastError: string | null }; items: { key: string; channelId: string; kind: string; target: string; attempts: number; state: string; nextAt: string; lastError: string | null; event: string }[]; skipped: number } | null>(null);
  const [outboxBusy, setOutboxBusy] = useState(false);
  const loadOutbox = useCallback(async () => {
    const r = await api<{ summary: { pending: number; dead: number; delivered: number; due: number; nextAt: string | null; lastError: string | null }; items: { key: string; channelId: string; kind: string; target: string; attempts: number; state: string; nextAt: string; lastError: string | null; event: string }[]; skipped: number; error?: string }>("/api/notifications/outbox");
    if (r.ok) setOutbox(r.data);
  }, []);
  const [notifyTest, setNotifyTest] = useState<{ results: { id: string; kind: string; ok: boolean; status: number | null; ms: number; error?: string }[] } | null>(null);
  // Mobil/web push (a-notify): gerçek Web Push abonelikleri. Abone olma
  // tarayıcı izni ister; panel yalnız durumu gösterir ve dürüst sınırları yazar.
  const [pushState, setPushState] = useState<{
    vapidConfigured: boolean; publicKey: string; vapidErrors: string[];
    settings: { enabled: boolean; minSeverity: string; ttl: number };
    subscriptions: { tag: string; createdAt: string; lastOkAt: string | null; failCount: number; label: string }[];
    summary: { total: number; active: number; dead: number; failing: number };
    readiness: { ready: boolean; reason: string }; limits: string[];
  } | null>(null);
  const [pushBusy, setPushBusy] = useState(false);
  const [pushMsg, setPushMsg] = useState("");
  const [pushThisDevice, setPushThisDevice] = useState(false);
  const loadPush = useCallback(async () => {
    const r = await api<NonNullable<typeof pushState>>("/api/notifications/push/status");
    if (r.ok) setPushState(r.data);
    const { currentSubscription } = await import("@/lib/pushClient");
    setPushThisDevice(Boolean(await currentSubscription().catch(() => null)));
  }, []);
  const flash = (m: string) => { setMsg(m); setTimeout(() => setMsg(""), 4000); };
  const loadRegistry = useCallback(async () => {
    const r = await api<RegistryState>("/api/ai/registry?runs=1&limit=10");
    if (r.ok) setRegistry(r.data);
  }, []);

  // hekim profili (rapor imzasında görünecek ad)
  const [prof, setProf] = useState({ fullName: user.fullName, title: user.title, regNo: user.regNo });
  const loadProfile = useCallback(async () => {
    const r = await api<{ user: UserInfo }>("/api/profile");
    if (r.ok && r.data.user) setProf({ fullName: r.data.user.fullName, title: r.data.user.title, regNo: r.data.user.regNo });
  }, []);
  // çoklu üyelik (kurum/rol) — etkin kurum oturumda tutulur
  type MembershipRow = { org: string; role: string; source: string; label: string; active: boolean };
  const [memb, setMemb] = useState<{ rows: MembershipRow[]; activeOrg: string; role: string; invalid: string[] } | null>(null);
  const [membMsg, setMembMsg] = useState("");
  const [membPick, setMembPick] = useState("");
  const loadMembership = useCallback(async () => {
    const r = await api<{ memberships: MembershipRow[]; activeOrg: string; role: string; invalid: string[] }>("/api/profile/membership");
    if (r.ok) {
      setMemb({ rows: r.data.memberships ?? [], activeOrg: r.data.activeOrg ?? "", role: r.data.role, invalid: r.data.invalid ?? [] });
      setMembPick(r.data.activeOrg ?? "");
    }
  }, []);
  const switchOrg = async () => {
    if (!membPick) return;
    const r = await api<{ ok?: boolean; error?: string; label?: string }>("/api/profile/membership", json("POST", { org: membPick }));
    if (!r.ok) { setMembMsg(r.data.error ?? "Kurum değiştirilemedi"); return; }
    setMembMsg(`Etkin kurum: ${r.data.label ?? membPick} — yetkiler yeni role göre uygulanır.`);
    // Rol değiştiği için arayüz yeniden yüklenir (izinler sunucuda; önbellek bayat kalmasın).
    setTimeout(() => window.location.reload(), 600);
  };

  // denetim
  const [audit, setAudit] = useState<AuditRow[]>([]);
  const [aq, setAq] = useState("");
  const [chain, setChain] = useState<{ ok: boolean; count: number; brokenAtId?: number; reason?: string } | null>(null);
  type ChunkVerifyOut = { ok: boolean; done: boolean; checked: number; firstId: number | null; lastId: number | null; lastHash: string; brokenAtId: number | null; reason: string; nextFromId: number | null; error?: string };
  // Bağımsız zincir doğrulaması (w-audit): tüm tabloyu tek isteğe sığdırmadan,
  // imleçle parça parça; her parça önceki parçanın son özetine çapalanır.
  const [vfy, setVfy] = useState<{ running: boolean; ok: boolean; checked: number; firstId: number | null; lastId: number | null; brokenAtId: number | null; reason: string; lastHash: string } | null>(null);
  const verifyChainChunked = async () => {
    setVfy({ running: true, ok: true, checked: 0, firstId: null, lastId: null, brokenAtId: null, reason: "", lastHash: "" });
    let fromId: number | null = null;
    let checked = 0;
    let firstId: number | null = null;
    let lastId: number | null = null;
    let lastHash = "";
    for (let i = 0; i < 100; i++) {
      const cursor: number | null = fromId;
      const q: string = `/api/audit/verify?batch=5000&maxChunks=5${cursor ? `&fromId=${cursor}` : ""}`;
      const r = await api<ChunkVerifyOut>(q);
      if (!r.ok || r.data.error) {
        setVfy({ running: false, ok: false, checked, firstId, lastId, lastHash, brokenAtId: null, reason: r.data.error ?? "Doğrulama çağrısı başarısız (yönetici yetkisi gerekir)" });
        return;
      }
      const d: ChunkVerifyOut = r.data;
      checked += d.checked;
      if (d.firstId !== null && firstId === null) firstId = d.firstId;
      if (d.lastId !== null) lastId = d.lastId;
      if (d.lastHash) lastHash = d.lastHash;
      if (!d.ok) {
        setVfy({ running: false, ok: false, checked, firstId, lastId, lastHash, brokenAtId: d.brokenAtId, reason: d.reason });
        return;
      }
      if (d.done || d.nextFromId === null) {
        setVfy({ running: false, ok: true, checked, firstId, lastId, lastHash, brokenAtId: null, reason: d.reason });
        return;
      }
      fromId = d.nextFromId;
      setVfy({ running: true, ok: true, checked, firstId, lastId, lastHash, brokenAtId: null, reason: `tarama sürüyor… (${checked} kayıt)` });
    }
    setVfy({ running: false, ok: true, checked, firstId, lastId, lastHash, brokenAtId: null, reason: "Tarama sınırına ulaşıldı; kalanı için yeniden çalıştırın." });
  };
  const [siem, setSiem] = useState<{ pending: number; failed: number; sent: number; abandoned: number; configured: boolean; maxAttempts: number } | null>(null);
  const [siemMsg, setSiemMsg] = useState("");
  const loadAudit = useCallback(async () => { const r = await api<AuditRow[]>(`/api/audit?limit=300&q=${encodeURIComponent(aq)}`); if (r.ok) setAudit(r.data); }, [aq]);
  const loadArchive = async () => {
    const r = await api<{ days: number; batch: number; dir: string; archives: { key: string; size: number }[]; storage: string; worm: { enabled: boolean; required: boolean; mode: string; days: number; bucketHost: string; issues: { severity: string; code: string; message: string }[]; summary: string } }>("/api/audit/archive");
    if (r.ok) setArch(r.data);
  };
  /** Arşivi WORM (S3 Object Lock) kovasına aktarır; kapalıysa sunucu 409 + neden döner. */
  const uploadWormNow = async () => {
    setArchBusy(true); setWormMsg("");
    const r = await api<{ ran: boolean; summary: string; reason: string; uploaded: { key: string }[]; failed: { sourceKey: string; error: string }[] }>("/api/audit/archive/worm", { method: "POST" });
    setArchBusy(false);
    if (!r.ok) {
      const d = r.data as unknown as { reason?: string; summary?: string; error?: string };
      setWormMsg(`WORM aktarımı yapılmadı: ${d.reason ?? d.summary ?? d.error ?? "yapılandırma/yetki hatası"}`);
      return;
    }
    setWormMsg(`${r.data.summary}${r.data.failed.length ? " — hatalı nesneler için günlüğe bakın" : ""}`);
    await loadArchive();
  };
  /** Saklama koşusunu elle tetikler (zamanlayıcı kurumdadır; uç idempotent değil, kopyalar). */
  const runArchiveNow = async () => {
    setArchBusy(true); setArchMsg("");
    const r = await api<{ archived: number; summary: string; purge: string }>("/api/audit/archive", { method: "POST" });
    setArchBusy(false);
    if (!r.ok) { setArchMsg("Arşiv koşusu başarısız (yetki ya da depolama hatası)."); return; }
    setArchMsg(r.data.summary);
    await loadArchive(); await loadAudit();
  };
  /** Silme planını okur: hangi ay ayrılabilir, hangisi kilitli ve neden. DDL ÇALIŞMAZ. */
  const loadPurgePlan = async () => {
    setPurgeBusy(true); setArchMsg("");
    const r = await api<{ plan: { status: string; summary: string; months: { month: string; state: string; archivedRows: number; reason: string }[]; cutoff: string | null }; summary: string }>("/api/audit/archive/purge");
    setPurgeBusy(false);
    if (!r.ok) { setArchMsg("Silme planı okunamadı (yetki ya da bağlantı hatası)."); return; }
    setPurgePlan(r.data.plan);
    setArchMsg(r.data.summary);
  };
  const verifyArchiveNow = async () => {
    setArchBusy(true); setArchMsg("");
    const r = await api<{ ok: boolean; summary: string; archives: { name: string; rows: number; signatureOk: boolean; chainOk: boolean }[] }>("/api/audit/archive/verify");
    setArchBusy(false);
    if (!r.ok) { setArchMsg("Doğrulama çağrısı başarısız."); return; }
    setArchMsg(r.data.summary);
  };

  const loadSiem = useCallback(async () => { const r = await api<{ pending: number; failed: number; sent: number; abandoned: number; configured: boolean; maxAttempts: number }>("/api/audit/export?siem=stats"); if (r.ok) setSiem(r.data); }, []);
  // AI
  const [perf, setPerf] = useState<{ rows: PerfRow[]; note: string; studies?: number; draftReports?: number; disagreement?: DisagreementStats } | null>(null);
  const [fb, setFb] = useState<FeedbackReport | null>(null);
  const [fbError, setFbError] = useState("");
  const [fbPkgMsg, setFbPkgMsg] = useState("");
  // Sistem sağlığı (g-metrics + ortam denetimi) — Yönetim → Sağlık
  // Denetim arşivi (g-audit-export): saklama politikası + doğrulama
  const [arch, setArch] = useState<{ days: number; batch: number; dir: string; archives: { key: string; size: number }[]; storage: string; worm?: { enabled: boolean; required: boolean; mode: string; days: number; bucketHost: string; issues: { severity: string; code: string; message: string }[]; summary: string } } | null>(null);
  const [wormMsg, setWormMsg] = useState("");
  const [archMsg, setArchMsg] = useState("");
  /** Saklama silme PLANI (g-audit-export): uygulama DDL çalıştırmaz, DBA betiği üretir. */
  const [purgePlan, setPurgePlan] = useState<{ status: string; summary: string; months: { month: string; state: string; archivedRows: number; reason: string }[]; cutoff: string | null } | null>(null);
  const [purgeBusy, setPurgeBusy] = useState(false);
  const [archBusy, setArchBusy] = useState(false);
  const [health, setHealth] = useState<HealthOut | null>(null);
  const [healthBusy, setHealthBusy] = useState(false);
  const [healthErr, setHealthErr] = useState("");
  const loadHealth = useCallback(async () => {
    setHealthBusy(true); setHealthErr("");
    const r = await api<HealthOut & { error?: string }>("/api/admin/health");
    if (r.ok) setHealth(r.data);
    else setHealthErr(r.data?.error ?? "Sistem sağlığı okunamadı");
    setHealthBusy(false);
  }, []);
  // Yedekleme / DR tatbikatı — Yönetim → Yedekleme
  /**
   * Sürüm izleme: hangi kayıtlı model için bakılacağını **kayıt defterinden** seçer
   * (uydurma model adı yok). Hiç model yoksa istek atılmaz.
   */
  const loadThresholds = async (model?: string) => {
    const target = model ?? registry?.entries?.[0]?.name ?? "";
    if (!target) { setThrMsg("Kayıt defterinde model yok — önce aday kaydedin."); return; }
    setThrBusy(true); setThrMsg("");
    const r = await api<{ rows: never[]; summary: string; honest: string; error?: string }>(`/api/ai/thresholds?model=${encodeURIComponent(target)}`);
    setThrBusy(false);
    if (!r.ok) { setThrMsg(r.data?.error ?? "Sürüm izleme okunamadı."); return; }
    setThresholds(r.data);
  };
  // t-automation: model sahibine teslim paketi — üretim sunucuda denetime yazılır (sayaçlarla).
  const loadFeedbackPackage = async () => {
    setFbPkgMsg("Paket üretiliyor…");
    const r = await api<{ ok: boolean; package: { totals: { reasons: number; reasonsBySource: { hekim: number; oneri: number } } }; text: string; error?: string }>("/api/ai/feedback-package");
    if (!r.ok) { setFbPkgMsg(r.data?.error ?? "Paket üretilemedi."); return null; }
    return r.data;
  };
  const downloadFeedbackPackage = async () => {
    const d = await loadFeedbackPackage();
    if (!d) return;
    const el = document.createElement("a");
    el.href = URL.createObjectURL(new Blob([JSON.stringify(d.package, null, 2)], { type: "application/json" }));
    el.download = `model-geri-bildirim-paketi-${new Date().toISOString().slice(0, 10)}.json`;
    el.click();
    URL.revokeObjectURL(el.href);
    setFbPkgMsg(`Paket indirildi: ${d.package.totals.reasons} gerekçe (${d.package.totals.reasonsBySource.hekim} hekim seçimi, ${d.package.totals.reasonsBySource.oneri} öneri). Üretim denetime yazıldı.`);
  };
  const copyFeedbackSummary = async () => {
    const d = await loadFeedbackPackage();
    if (!d) return;
    try {
      await navigator.clipboard.writeText(d.text);
      setFbPkgMsg("Özet panoya kopyalandı. Üretim denetime yazıldı.");
    } catch {
      setFbPkgMsg("Pano kullanılamadı; JSON paketini indirin.");
    }
  };
  type LastDrill = { at: string; summary: string; semanticsVersion?: number };
  const [drill, setDrill] = useState<{ last: LastDrill | null; readiness: { level: CheckLevel; text: string }; store: string } | null>(null);
  const [drillBusy, setDrillBusy] = useState(false);
  const [drillOut, setDrillOut] = useState<DrillReport | null>(null);
  const [drillErr, setDrillErr] = useState("");
  const loadDrill = useCallback(async () => {
    const r = await api<{ last: LastDrill | null; readiness: { level: CheckLevel; text: string }; store: string; error?: string }>("/api/admin/backup/drill");
    if (r.ok) setDrill({ last: r.data.last, readiness: r.data.readiness, store: r.data.store });
  }, []);
  const runDrillNow = async (restoreTrial: boolean) => {
    setDrillBusy(true); setDrillErr(""); setDrillOut(null);
    const r = await api<{ ok: boolean; report: DrillReport; readiness: { level: CheckLevel; text: string }; error?: string }>("/api/admin/backup/drill", json("POST", { restoreTrial }));
    setDrillBusy(false);
    if (!r.ok) { setDrillErr(r.data?.error ?? "Tatbikat koşulamadı"); return; }
    setDrillOut(r.data.report);
    flash(r.data.report.ok ? "Yerel dosya denetimi geçti; yedek kurtarılabilirliği doğrulanmadı." : "Tatbikat HATALI — ayrıntı ekranda.");
    await loadDrill();
  };
  // Nesne deposu duruşu (Versioning + Object Lock + yazma sondası)
  type PostureCheckView = { id: string; label: string; state: CheckLevel; detail: string };
  type PostureView = { level: CheckLevel; text: string; checks: PostureCheckView[]; probed: boolean; at: string; kind: string; errors: string[]; error?: string };
  const [posture, setPosture] = useState<PostureView | null>(null);
  const [postureBusy, setPostureBusy] = useState(false);
  const [postureErr, setPostureErr] = useState("");
  const loadPosture = useCallback(async (probe: boolean) => {
    setPostureBusy(true); setPostureErr("");
    const r = await api<PostureView>("/api/admin/backup/posture" + (probe ? "?probe=1" : ""));
    setPostureBusy(false);
    if (r.ok) setPosture(r.data);
    else setPostureErr(r.data?.error ?? "Duruş denetimi alınamadı");
  }, []);
  // DR defteri (hash zincirli kayıt + CSV/JSONL dışa aktarma)
  type LedgerEntryView = { seq: number; at: string; by: string; kind: string; summary: string; hash: string };
  type LedgerVerifyView = { ok: boolean; entries: number; brokenAt: number | null; truncated: boolean; reason: string };
  const [ledger, setLedger] = useState<{ verify: LedgerVerifyView; entries: LedgerEntryView[] } | null>(null);
  const [ledgerMsg, setLedgerMsg] = useState("");
  const loadLedger = useCallback(async () => {
    const r = await api<{ verify: LedgerVerifyView; entries: LedgerEntryView[]; error?: string }>("/api/admin/backup/ledger");
    if (r.ok) setLedger({ verify: r.data.verify, entries: r.data.entries });
    else setLedgerMsg(r.data?.error ?? "DR defteri okunamadı");
  }, []);
  const appendLedger = async () => {
    const r = await api<{ added: boolean; reason?: string; verify: LedgerVerifyView; error?: string }>(
      "/api/admin/backup/ledger", json("POST", { note: "" }),
    );
    if (!r.ok) { setLedgerMsg(r.data?.error ?? "Deftere işlenemedi"); return; }
    setLedgerMsg(r.data.added ? "Son tatbikat deftere işlendi (hash zinciriyle)." : (r.data.reason ?? "Kayıt eklenmedi."));
    await loadLedger();
  };
  // Paylaşım bağlantıları — Yönetim → Paylaşım
  const [shares, setShares] = useState<ShareRowView[]>([]);
  const [sharesErr, setSharesErr] = useState("");
  const [shareBusy, setShareBusy] = useState("");
  const loadShares = useCallback(async () => {
    setSharesErr("");
    const r = await api<{ shares: ShareRowView[]; error?: string }>("/api/shares");
    if (r.ok) setShares(r.data.shares ?? []);
    else setSharesErr(r.data?.error ?? "Paylaşım bağlantıları okunamadı");
  }, []);
  const revokeShareNow = async (token: string) => {
    setShareBusy(token);
    const r = await api<{ ok?: boolean; error?: string }>(`/api/shares/${token}`, { method: "DELETE" });
    setShareBusy("");
    flash(r.ok ? "Paylaşım bağlantısı kapatıldı." : r.data?.error ?? "Bağlantı kapatılamadı");
    await loadShares();
  };
  // Gölge mod özeti (t-validation) — Yönetim → AI sekmesindeki kart
  const [shadow, setShadow] = useState<{ total: number; summary: ShadowRowView[]; error?: string } | null>(null);
  const loadShadow = useCallback(async () => {
    const r = await api<{ total: number; summary: ShadowRowView[]; error?: string }>("/api/shadow/summary");
    if (r.ok) setShadow({ total: r.data.total ?? 0, summary: r.data.summary ?? [] });
    else setShadow({ total: 0, summary: [], error: r.data?.error ?? "Gölge mod özeti alınamadı" });
  }, []);
  // iş akışı istatistikleri (F4)
  const [stats, setStats] = useState<WorkflowStats | null>(null);
  const [statsNote, setStatsNote] = useState("");
  // Haftalık TAT trendi ve hedef eşiği (f-tat)
  const [weekly, setWeekly] = useState<WeekBucket[]>([]);
  const [tatTargetState, setTatTargetState] = useState<TatTarget | null>(null);
  const [tatAlertList, setTatAlertList] = useState<string[]>([]);
  const [targetHours, setTargetHours] = useState("24");
  const [trendModality, setTrendModality] = useState("");
  // İkinci okuma gözetim panosu (d-peer)
  const [peer, setPeer] = useState<{ stats: PeerStats; target: PeerTarget; samplePct: number; approvedReports: number; queue: number[]; note: string } | null>(null);
  const [peerPct, setPeerPct] = useState("5");
  const targetHoursRef = useRef("24");
  const trendModalityRef = useRef("");
  useEffect(() => { targetHoursRef.current = targetHours; }, [targetHours]);
  useEffect(() => { trendModalityRef.current = trendModality; }, [trendModality]);
  const loadStats = useCallback(async (target = "24", modality = "") => {
    const params = new URLSearchParams();
    if (Number(target) > 0) params.set("targetHours", target);
    if (modality) params.set("modality", modality);
    const q = params.toString() ? `?${params.toString()}` : "";
    const r = await api<{ stats: WorkflowStats; note: string; weekly?: WeekBucket[]; target?: TatTarget; alerts?: string[] }>(`/api/reports/stats${q}`);
    if (r.ok && r.data.stats) {
      setStats(r.data.stats);
      setStatsNote(r.data.note);
      setWeekly(r.data.weekly ?? []);
      setTatTargetState(r.data.target ?? null);
      setTatAlertList(r.data.alerts ?? []);
    }
  }, []);
  // İkinci okuma atamaları (yönetici tümünü görür) + atanabilir hekim listesi.
  const [peerAssignState, setPeerAssignState] = useState<PeerAssignPayload | null>(null);
  const [peerAssignForm, setPeerAssignForm] = useState<{ reportId: string; assignedTo: string; note: string }>({ reportId: "", assignedTo: "", note: "" });
  const [peerAssignMsg, setPeerAssignMsg] = useState("");
  /** Yaş hesabı için yükleme anı (render sırasında Date.now() çağrılmaz — purity kuralı). */
  const [peerAssignAt, setPeerAssignAt] = useState(0);
  const loadPeerAssign = useCallback(async () => {
    const r = await api<PeerAssignPayload>("/api/reports/peer-assignments?scope=all&radiologists=1");
    if (r.ok) { setPeerAssignState(r.data); setPeerAssignAt(Date.now()); }
  }, []);
  const assignPeer = async () => {
    const reportId = Number(peerAssignForm.reportId);
    const assignedTo = Number(peerAssignForm.assignedTo);
    if (!Number.isInteger(reportId) || reportId <= 0) { setPeerAssignMsg("Geçerli bir rapor numarası girin (örneklem kuyruğundan seçin)."); return; }
    if (!Number.isInteger(assignedTo) || assignedTo <= 0) { setPeerAssignMsg("İkinci okuyucu seçin."); return; }
    const r = await api<{ ok?: boolean; notified?: boolean; dispatched?: { channels: number; ok: number }; error?: string }>(
      `/api/reports/${reportId}/peer-assign`,
      json("POST", { assignedTo, note: peerAssignForm.note })
    );
    const d = r.data.dispatched;
    const channelNote = !d ? "" : d.channels === 0 ? " · dış kanal tanımlı değil (yalnız zil)" : ` · ${d.ok}/${d.channels} kanala iletildi`;
    setPeerAssignMsg(
      r.ok
        ? `Rapor #${reportId} atandı${r.data.notified === false ? " (zil bildirimi yazılamadı: çalışma UID'i yok)" : ""}${channelNote}.`
        : r.data.error ?? "Atama yapılamadı"
    );
    if (r.ok) { setPeerAssignForm((f) => ({ ...f, reportId: "", note: "" })); await loadPeerAssign(); }
  };
  const cancelPeerAssign = async (id: number) => {
    const r = await api<{ ok?: boolean; error?: string }>(`/api/reports/peer-assignments/${id}`, json("PATCH", { status: "iptal" }));
    setPeerAssignMsg(r.ok ? "Atama iptal edildi." : r.data.error ?? "İptal edilemedi");
    await loadPeerAssign();
  };
  const loadPeer = useCallback(async () => {
    const r = await api<{ stats: PeerStats; target: PeerTarget; samplePct: number; approvedReports: number; queue: number[]; note: string }>("/api/reports/peer-stats");
    if (r.ok) { setPeer(r.data); setPeerPct(String(r.data.samplePct ?? 5)); }
  }, []);
  // RADPEER kalite toplantısı (d-peer kalanı): toplantı → gündem → karar/tutanak.
  const [peerConf, setPeerConf] = useState<PeerConfPayload | null>(null);
  const [peerConfForm, setPeerConfForm] = useState({ title: "", heldAt: "", chair: "", participants: "" });
  const [peerConfOpen, setPeerConfOpen] = useState<number | null>(null);
  const [peerConfCaseForm, setPeerConfCaseForm] = useState({
    reportId: "", decision: "tartisildi" as PeerConfCase["decision"], owner: "", dueDate: "", note: "",
  });
  const [peerConfCancelReason, setPeerConfCancelReason] = useState("");
  const [peerConfMinutesDraft, setPeerConfMinutesDraft] = useState("");
  const [peerConfMsg, setPeerConfMsg] = useState("");
  const loadPeerConf = useCallback(async () => {
    const r = await api<PeerConfPayload>("/api/reports/peer-conferences?queue=1");
    if (r.ok) setPeerConf(r.data);
  }, []);
  const openPeerConf = (row: PeerConfRow) => {
    setPeerConfOpen(row.id);
    setPeerConfMinutesDraft(row.minutes);
    setPeerConfCancelReason("");
    setPeerConfMsg("");
  };
  const createPeerConf = async () => {
    if (!peerConfForm.title.trim()) { setPeerConfMsg("Toplantı başlığı zorunlu."); return; }
    const r = await api<{ conference?: PeerConfRow; error?: string }>(
      "/api/reports/peer-conferences",
      json("POST", {
        title: peerConfForm.title,
        heldAt: peerConfForm.heldAt,
        chair: peerConfForm.chair,
        participants: peerConfForm.participants,
      })
    );
    if (!r.ok || !r.data.conference) { setPeerConfMsg(r.data.error ?? "Toplantı oluşturulamadı"); return; }
    setPeerConfMsg(`Toplantı oluşturuldu (#${r.data.conference.id}). Gündeme vaka ekleyin.`);
    setPeerConfForm((f) => ({ ...f, title: "", participants: "" }));
    const made = r.data.conference;
    await loadPeerConf();
    openPeerConf(made);
  };
  const addPeerConfCase = async () => {
    if (peerConfOpen === null) return;
    const reportId = Number(peerConfCaseForm.reportId);
    if (!Number.isInteger(reportId) || reportId <= 0) { setPeerConfMsg("Geçerli bir rapor numarası girin (kuyruktan seçebilirsiniz)."); return; }
    const r = await api<{ error?: string }>(`/api/reports/peer-conferences/${peerConfOpen}`, json("POST", {
      reportId,
      decision: peerConfCaseForm.decision,
      owner: peerConfCaseForm.owner,
      dueDate: peerConfCaseForm.dueDate,
      note: peerConfCaseForm.note,
    }));
    setPeerConfMsg(r.ok ? `Rapor #${reportId} gündeme eklendi.` : r.data.error ?? "Vaka eklenemedi");
    if (r.ok) {
      setPeerConfCaseForm((f) => ({ ...f, reportId: "", owner: "", dueDate: "", note: "" }));
      await loadPeerConf();
    }
  };
  const removePeerConfCase = async (reportId: number) => {
    if (peerConfOpen === null) return;
    const r = await api<{ error?: string }>(`/api/reports/peer-conferences/${peerConfOpen}?reportId=${reportId}`, { method: "DELETE" });
    setPeerConfMsg(r.ok ? `Rapor #${reportId} gündemden çıkarıldı.` : r.data.error ?? "Vaka çıkarılamadı");
    await loadPeerConf();
  };
  const setPeerConfStatus = async (status: "yapildi" | "iptal") => {
    if (peerConfOpen === null) return;
    const r = await api<{ conference?: PeerConfRow; error?: string }>(
      `/api/reports/peer-conferences/${peerConfOpen}`,
      json("PATCH", { status, ...(status === "iptal" ? { cancelReason: peerConfCancelReason } : {}) })
    );
    setPeerConfMsg(
      r.ok
        ? status === "yapildi"
          ? "Toplantı yapıldı olarak kapatıldı (geri alınamaz; düzeltme yeni toplantıyla)."
          : "Toplantı iptal edildi (yeniden açılamaz)."
        : r.data.error ?? "Durum değiştirilemedi"
    );
    await loadPeerConf();
  };
  const savePeerConfMinutes = async () => {
    if (peerConfOpen === null) return;
    const r = await api<{ error?: string }>(`/api/reports/peer-conferences/${peerConfOpen}`, json("PATCH", { minutes: peerConfMinutesDraft }));
    setPeerConfMsg(r.ok ? "Tutanak kaydedildi." : r.data.error ?? "Tutanak kaydedilemedi");
    await loadPeerConf();
  };
  const copyPeerConfMinutes = async () => {
    if (peerConfOpen === null) return;
    const r = await api<{ text?: string; privacyNote?: string; error?: string }>(
      `/api/reports/peer-conferences/${peerConfOpen}/minutes`
    );
    if (!r.ok || !r.data.text) { setPeerConfMsg(r.data.error ?? "Tutanak metni alınamadı"); return; }
    const text = r.data.text;
    void navigator.clipboard?.writeText(text)
      .then(() => setPeerConfMsg(`Tutanak metni kopyalandı — ${r.data.privacyNote ?? "paylaşmadan önce gözden geçirin."}`))
      .catch(() => setPeerConfMsg("Kopyalanamadı — metni seçip elle kopyalayın."));
  };
  // Kurum etiket sözlüğü (h-label kalanı): silme yok — emekliye ayır/geri aç.
  const [labelVocab, setLabelVocab] = useState<LabelVocabPayload | null>(null);
  const [labelForm, setLabelForm] = useState({ label: "", tone: "slate", id: "" });
  const [labelMsg, setLabelMsg] = useState("");
  const [labelRename, setLabelRename] = useState<{ id: string; label: string } | null>(null);
  const loadLabelVocab = useCallback(async () => {
    const r = await api<LabelVocabPayload>("/api/admin/study-labels");
    if (r.ok) setLabelVocab(r.data);
    else setLabelVocab({ custom: [], vocabulary: [], tones: [], limit: 0, note: "", error: r.data.error ?? "Etiket sözlüğü okunamadı" });
  }, []);
  const createLabel = async () => {
    if (labelForm.label.trim().length < 2) { setLabelMsg("Etiket adı en az 2 karakter olmalı."); return; }
    const r = await api<{ ok?: boolean; label?: { id: string; label: string }; error?: string }>(
      "/api/admin/study-labels",
      json("POST", { label: labelForm.label, tone: labelForm.tone, ...(labelForm.id.trim() ? { id: labelForm.id } : {}) })
    );
    setLabelMsg(r.ok ? `Etiket eklendi: ${r.data.label?.label ?? labelForm.label} (${r.data.label?.id ?? ""}).` : r.data.error ?? "Etiket eklenemedi");
    if (r.ok) setLabelForm({ label: "", tone: "slate", id: "" });
    await loadLabelVocab();
  };
  const toggleLabelRetired = async (id: string, retired: boolean) => {
    const r = await api<{ ok?: boolean; error?: string }>("/api/admin/study-labels", json("PATCH", { id, retired }));
    setLabelMsg(r.ok ? (retired ? "Etiket emekliye ayrıldı; geçmiş kayıtlar görünür kalır." : "Etiket yeniden kullanılabilir.") : r.data.error ?? "Durum değiştirilemedi");
    await loadLabelVocab();
  };
  const saveLabelRename = async () => {
    if (!labelRename) return;
    const r = await api<{ ok?: boolean; error?: string }>("/api/admin/study-labels", json("PATCH", { id: labelRename.id, label: labelRename.label }));
    setLabelMsg(r.ok ? "Etiket adı güncellendi." : r.data.error ?? "Ad güncellenemedi");
    if (r.ok) setLabelRename(null);
    await loadLabelVocab();
  };
  /** Açık toplantı (gündem paneli); listede yoksa (silinmiş) null. */
  const openConf = peerConf?.conferences.find((c) => c.id === peerConfOpen) ?? null;
  // güvenlik / ayarlar
  const [status, setStatus] = useState<Status | null>(null);
  const [settings, setSettings] = useState<Settings | null>(null);
  const [comp, setComp] = useState<Record<string, string>>({});
  // PACS formu (ayarlar ayrı state'te tutulur ki test/Kaydet sırasında elle düzenler kaybolmasın)
  const [pacs, setPacs] = useState<PacsForm | null>(null);
  const [pacsHint, setPacsHint] = useState("");
  // Anahtar halkası (g-kms): kimlikler + rotasyon durumu; `newKey` yalnız bir kez gösterilir.
  const [keyring, setKeyring] = useState<{ current: string; keys: { kid: string; since: string; current: boolean }[]; rotation: { summary: string; pending: number } } | null>(null);
  // Harici KMS / imzalı anahtar sarmalama (g-kms)
  type KmsView = {
    configured: boolean; canWrap: boolean; source: "env" | "file" | null; provider: string | null;
    endpointHost: string | null; keys: { kid: string; keyId: string; createdAt: string }[];
    error: string | null; usingKms: boolean;
    ring: { current: string; source: string; keys: { kid: string; since: string; current: boolean }[] };
  };
  const [kms, setKms] = useState<KmsView | null>(null);
  const [kmsMsg, setKmsMsg] = useState("");
  const [kmsWrapped, setKmsWrapped] = useState<{ kid: string; fullConfig: string } | null>(null);
  const loadKms = useCallback(async () => {
    const r = await api<KmsView>("/api/admin/kms");
    if (r.ok) setKms(r.data);
  }, []);
  const [newKey, setNewKey] = useState<{ key?: string; kid: string; dataEncryptionKeys?: string; dataEncryptionKeysWrapped?: string; note: string } | null>(null);
  const [rotateBusy, setRotateBusy] = useState(false);
  const [mwlEndpoints, setMwlEndpoints] = useState<{ mwlRoot: string; dimseUrl: string }>({ mwlRoot: "", dimseUrl: "" });
  const [pacsTest, setPacsTest] = useState<PacsTestOut | null>(null);
  const [pacsTesting, setPacsTesting] = useState(false);
  // kullanıcı hesapları (F1) ve MFA kurulumu (F2)
  const [userList, setUserList] = useState<UserRow[]>([]);
  const [userMsg, setUserMsg] = useState("");
  // Yönetici tarafından üretilen tek kullanımlık parola sıfırlama bağlantısı.
  // E-posta tanımlıysa kullanıcı kendi kendine sıfırlama isteyebilir; aksi halde
  // bağlantı yönetici tarafından güvenli kanaldan iletilir.
  const [resetLink, setResetLink] = useState<{ username: string; url: string; expiresAt: string } | null>(null);
  const [showUserForm, setShowUserForm] = useState(false);
  const [userForm, setUserForm] = useState({ username: "", fullName: "", title: "", regNo: "", role: "radyolog", password: "", email: "" });
  // E-posta satır içi düzenleme (yalnız yönetici; tam adres istemciye gelmez).
  const [emailEdit, setEmailEdit] = useState<{ id: number; value: string } | null>(null);
  // Kurum üyeliği satır içi ekleme (kurum kodu + o kurumdaki rol).
  const [orgEdit, setOrgEdit] = useState<{ id: number; org: string; role: string } | null>(null);
  const [mfa, setMfa] = useState<{ enabled: boolean; secret?: string; qr?: string } | null>(null);
  const [mfaCode, setMfaCode] = useState("");
  const [mfaBusy, setMfaBusy] = useState(false);
  const userFlash = (m: string) => { setUserMsg(m); setTimeout(() => setUserMsg(""), 4500); };
  const loadSettings = useCallback(async () => {
    const [s, st] = await Promise.all([api<Settings>("/api/settings"), api<Status>("/api/admin/status")]);
    if (s.ok) {
      setSettings(s.data);
      setPacs(s.data.pacs);
      setMwlEndpoints(s.data.pacsMwl ?? { mwlRoot: "", dimseUrl: "" });
      try { setComp(JSON.parse(s.data.compliance || "{}")); } catch { setComp({}); }
    }
    if (st.ok) setStatus(st.data);
    // Durum ayarlayıcıları kararlıdır; React Compiler çıkarımı için açıkça yazılır.
  }, [setComp, setMwlEndpoints, setPacs]);

  const loadUsers = useCallback(async () => {
    const r = await api<{ users: UserRow[] }>("/api/users");
    if (r.ok) setUserList(r.data.users);
  }, []);
  const loadKeyring = useCallback(async () => {
    const r = await api<{ current: string; keys: { kid: string; since: string; current: boolean }[]; rotation: { summary: string; pending: number } }>("/api/admin/keyring");
    if (r.ok) setKeyring(r.data);
  }, []);
  // Erişim anomalileri (KVKK): son 7 günün denetim + giriş denemesi taraması
  const [anomaly, setAnomaly] = useState<AccessAnomalyReport | null>(null);
  const [anomalyBusy, setAnomalyBusy] = useState(false);
  const [anomalyError, setAnomalyError] = useState("");
  const loadAnomalies = useCallback(async () => {
    setAnomalyBusy(true);
    setAnomalyError("");
    const r = await api<AccessAnomalyReport & { error?: string }>("/api/security/access-anomaly");
    if (r.ok) setAnomaly(r.data);
    else setAnomalyError(r.data?.error ?? "Erişim anomalisi raporu alınamadı");
    setAnomalyBusy(false);
  }, []);

  // oturum yönetimi (w-auth): açık oturumlar, bu cihaz işareti, iptal
  const [sessRows, setSessRows] = useState<SessionRow[]>([]);
  const [sessAll, setSessAll] = useState(false);
  const [sessMsg, setSessMsg] = useState("");
  const [sessSupported, setSessSupported] = useState(true);
  const loadSessions = useCallback(async () => {
    const r = await api<{ supported: boolean; sessions: SessionRow[]; note?: string }>(`/api/auth/sessions?history=1&scope=${sessAll ? "all" : "own"}`);
    if (r.ok) {
      setSessRows(r.data.sessions ?? []);
      setSessSupported(r.data.supported !== false);
      if (r.data.note) setSessMsg(r.data.note);
    }
  }, [sessAll]);
  const sessionAction = async (body: Record<string, unknown>) => {
    const r = await api<{ ok?: boolean; revoked?: number; deleted?: number; error?: string }>("/api/auth/sessions", json("POST", body));
    setSessMsg(r.ok ? `İşlem tamam: ${r.data.revoked ?? r.data.deleted ?? 0} oturum kapatıldı.` : r.data.error ?? "Hata");
    void loadSessions();
  };

  const loadMfa = useCallback(async () => {
    const r = await api<{ enabled: boolean; secret?: string; qr?: string }>("/api/profile/totp");
    if (r.ok) setMfa({ enabled: r.data.enabled });
  }, []);

  useEffect(() => {
    void (async () => {
      if (tab === "profile") { await loadProfile(); await loadMfa(); await loadMembership(); }
      if (tab === "sessions") await loadSessions();
      if (tab === "users") await loadUsers();
      if (tab === "audit") { await loadAudit(); await loadSiem(); await loadArchive(); }
      if (tab === "ai") {
        await loadApprovals();
        const r = await api<{ rows: PerfRow[]; note: string; studies?: number; draftReports?: number; disagreement?: DisagreementStats }>("/api/ai/performance");
        if (r.ok) setPerf(r.data);
        // Duyarlılık/özgüllük + yanlış pozitif listesi (a-feedback). Ayrı uç: pano yükü büyümesin.
        const f = await api<FeedbackReport>("/api/ai/feedback");
        if (f.ok) { setFb(f.data); setFbError(""); }
        else setFbError((f.data as unknown as { error?: string })?.error ?? "Geri bildirim özeti alınamadı.");

        await loadRegistry();
        await loadShadow();
      }
      if (tab === "health") await loadHealth();
      if (tab === "backup") { await loadDrill(); await loadPosture(false); await loadLedger(); }
      if (tab === "sharing") { await loadShares(); await loadSettings(); }
      if (tab === "stats") { await loadStats(targetHoursRef.current, trendModalityRef.current); await loadPeer(); await loadPeerAssign(); await loadPeerConf(); await loadLabelVocab(); }
      if (["security", "integration", "compliance"].includes(tab)) await loadSettings();
      if (tab === "integration") { await loadOutbox(); await loadPush(); }
      if (tab === "security") { await loadKeyring(); await loadAnomalies(); await loadKms(); }
    })();
  }, [tab, loadProfile, loadAudit, loadSiem, loadStats, loadSettings, loadUsers, loadMfa, loadMembership, loadKeyring, loadSessions, loadRegistry, loadPeer, loadPeerAssign, loadPeerConf, loadLabelVocab, loadAnomalies, loadHealth, loadDrill, loadShares, loadShadow, loadOutbox, loadPush, loadPosture, loadLedger, loadKms, loadApprovals]);

  const saveSettings = async (patch: Record<string, unknown>) => {
    const r = await api<{ error?: string }>("/api/settings", json("PUT", patch));
    flash(r.ok ? "Kaydedildi" : r.data.error ?? "Hata");
    void loadSettings();
  };
  // Paylaşım kurum politikası (f-share): kod zorunluluğu + TTL tavanı + görüntüleme tavanı.
  // Düzenleme yoksa sunucudaki politika gösterilir (efektle eşitleme yok).
  const [sharePolEdit, setSharePolEdit] = useState<{ requireCode: boolean; maxTtlHours: number; maxViewsCap: number | null } | null>(null);
  const [sharePolBusy, setSharePolBusy] = useState(false);
  const sharePol = sharePolEdit ?? settings?.sharePolicy ?? { requireCode: false, maxTtlHours: 720, maxViewsCap: null };
  const setSharePol = (fn: (p: { requireCode: boolean; maxTtlHours: number; maxViewsCap: number | null }) => { requireCode: boolean; maxTtlHours: number; maxViewsCap: number | null }) =>
    setSharePolEdit((cur) => fn(cur ?? settings?.sharePolicy ?? { requireCode: false, maxTtlHours: 720, maxViewsCap: null }));
  const saveSharePolicy = async () => {
    setSharePolBusy(true);
    await saveSettings({ sharePolicy: sharePol });
    setSharePolBusy(false);
    setSharePolEdit(null);
    await loadSettings();
  };

  // PACS: formu sunucuya yazar, ardından depolanmış ayarla bağlantı testi çalıştırır.
  const pacsPayload = (c: PacsForm) => ({
    name: c.name,
    kind: c.kind,
    qidoRoot: c.qidoRoot.trim(),
    wadoRoot: c.wadoRoot.trim(),
    allowSelfSigned: c.allowSelfSigned,
    limit: c.limit,
    includefield: c.includefield,
    notes: c.notes,
    auth: { type: c.auth.type, username: c.auth.username, password: c.auth.password, token: c.auth.token, headerName: c.auth.headerName, headerValue: c.auth.headerValue },
    tls: { caPem: c.tls.caPem, clientCertPem: c.tls.clientCertPem, clientKeyPem: c.tls.clientKeyPem },
  });

  const savePacs = async (): Promise<boolean> => {
    if (!pacs) return false;
    const r = await api<{ error?: string }>("/api/settings", json("PUT", { pacs: pacsPayload(pacs), pacsMwl: mwlEndpoints }));
    if (!r.ok) { flash(r.data.error ?? "PACS kaydedilemedi"); return false; }
    flash("PACS kaydedildi");
    return true;
  };

  const testPacs = async () => {
    if (!pacs) return;
    setPacsTesting(true);
    setPacsTest(null);
    if (!(await savePacs())) { setPacsTesting(false); return; }
    const r = await api<PacsTestOut & { error?: string }>("/api/pacs/test");
    setPacsTest(
      r.ok
        ? r.data
        : { ok: false, steps: [{ name: "Test", ok: false, http: null, ms: 0, message: r.data.error ?? "Test çalıştırılamadı" }] },
    );
    setPacsTesting(false);
  };
  const saveProfile = async () => {
    const r = await api<{ error?: string }>("/api/profile", json("PATCH", prof));
    flash(r.ok ? "Profil kaydedildi" : r.data.error ?? "Hata");
    void loadProfile();
  };

  // ── Kullanıcı hesapları (F1) ────────────────────────────────────────────────
  const createUser = async () => {
    const r = await api<{ ok?: boolean; id?: number; error?: string }>("/api/users", json("POST", userForm));
    if (!r.ok) { userFlash(r.data.error ?? "Kullanıcı oluşturulamadı"); return; }
    userFlash(`Kullanıcı oluşturuldu (#${r.data.id}).`);
    setUserForm({ username: "", fullName: "", title: "", regNo: "", role: "radyolog", password: "", email: "" });
    setShowUserForm(false);
    void loadUsers();
  };
  const issueResetLink = async (u: UserRow) => {
    const r = await api<{ ok?: boolean; url?: string; username?: string; expiresAt?: string; error?: string; note?: string }>(
      `/api/admin/users/${u.id}/reset-link`, { method: "POST" });
    if (r.ok && r.data.url) {
      setResetLink({ username: r.data.username ?? u.username, url: r.data.url, expiresAt: r.data.expiresAt ?? "" });
      userFlash("Sıfırlama bağlantısı üretildi — tek kullanımlık, 30 dk.");
    } else {
      userFlash(r.data.error ?? "Bağlantı üretilemedi");
    }
  };

  const patchUser = async (u: UserRow, patch: Record<string, unknown>) => {
    const r = await api<{ ok?: boolean; error?: string }>("/api/users", json("PATCH", { id: u.id, ...patch }));
    userFlash(r.ok ? "Kaydedildi" : r.data.error ?? "Hata");
    void loadUsers();
  };

  // ── MFA kurulumu (F2) ───────────────────────────────────────────────────────
  const startMfa = async () => {
    const r = await api<{ secret?: string; qr?: string }>("/api/profile/totp");
    if (r.ok && r.data.secret) setMfa({ enabled: false, secret: r.data.secret, qr: r.data.qr });
  };
  const enableMfa = async () => {
    if (!mfa?.secret) return;
    setMfaBusy(true);
    const r = await api<{ ok?: boolean; error?: string }>("/api/profile/totp", json("POST", { secret: mfa.secret, code: mfaCode }));
    setMfaBusy(false);
    if (!r.ok) { userFlash(r.data.error ?? "Kod doğrulanamadı"); return; }
    userFlash("İki faktörlü doğrulama açıldı.");
    setMfaCode("");
    void loadMfa();
  };
  const disableMfa = async () => {
    const r = await api<{ ok?: boolean; error?: string }>("/api/profile/totp", { method: "DELETE" });
    userFlash(r.ok ? "İki faktörlü doğrulama kapatıldı" : r.data.error ?? "Hata");
    void loadMfa();
  };

  // Denetim kaydını (ekrandaki filtreli/sınırlı liste) CSV olarak indir
  const exportAuditCsv = () => {
    const esc = (v: string) => `"${v.replace(/"/g, '""')}"`;
    const head = ["#", "Zaman", "Kullanıcı", "İşlem", "Kayıt", "Ayrıntı", "Hash"];
    const rows = audit.map((a) => [
      String(a.id),
      new Date(a.ts).toLocaleString("tr-TR"),
      a.username,
      a.action,
      `${a.entityType}${a.entityId ? `#${a.entityId}` : ""}`,
      a.details,
      a.hash,
    ].map(esc).join(","));
    const csv = "\ufeff" + [head.map(esc).join(","), ...rows].join("\r\n");
    const el = document.createElement("a");
    el.href = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
    el.download = `denetim-kaydi-${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(el);
    el.click();
    el.remove();
    setTimeout(() => URL.revokeObjectURL(el.href), 3000);
    flash(`CSV indirildi (${audit.length} kayıt${aq ? ", filtreli" : ""}). Tüm geçmiş için arama kutusunu boş bırakıp yenileyin.`);
  };

  // Sekme listesi tek kaynakta (`helpDock.ADMIN_TABS`): yardım kayıtları aynı
  // listeyi okur, böylece ekrandaki sekme ile kaydı ayrışamaz.
  const tabs: [Tab, string][] = ADMIN_TABS.map((t) => [t.id as Tab, t.label]);

  const savePeerPct = async () => {
    const n = Number(peerPct);
    if (!Number.isFinite(n)) { flash("Örneklem oranı sayı olmalı."); return; }
    await saveSettings({ peerReviewSamplePct: Math.max(0, Math.min(100, Math.round(n))) });
    await loadPeer();
    await loadPeerAssign();
  };

  const checkCanary = async () => {
    const num = (v: string) => Number(v.replace(",", "."));
    const body = {
      baseline: { n: num(canaryForm.bN), approved: num(canaryForm.bOk), ...(canaryForm.bEce.trim() ? { ece: num(canaryForm.bEce) } : {}) },
      canary: { n: num(canaryForm.cN), approved: num(canaryForm.cOk), ...(canaryForm.cEce.trim() ? { ece: num(canaryForm.cEce) } : {}) },
    };
    setCanaryBusy(true);
    const r = await api<CanaryResp & { error?: string }>("/api/ai/registry/canary", json("POST", body));
    setCanaryBusy(false);
    if (!r.ok) { flash(r.data?.error ?? "Kanarya değerlendirmesi başarısız."); return; }
    setCanary(r.data);
  };

  const runAutoRollback = async (apply: boolean) => {
    setRbBusy(true);
    const r = await api<RollbackResp>("/api/ai/registry/rollback", json("POST", { dryRun: !apply }));
    setRbBusy(false);
    if (!r.ok) { flash(r.data?.error ?? "Geri alma değerlendirmesi başarısız."); return; }
    setRb(r.data);
    await loadRegistry();
    flash(apply
      ? `${r.data.appliedCount ?? 0} kanarya geri alındı (yalnız geri-al kararı).`
      : `Kuru değerlendirme: ${r.data.evaluated ?? 0} görev incelendi, kayıt değişmedi.`);
  };

  const saveModel = async () => {
    setRegBusy(true);
    const r = await api<RegistryState & { error?: string; code?: string; request?: { id: number } }>("/api/ai/registry", json("POST", {
      ...regForm,
      trafficPercent: Number(regForm.trafficPercent.replace(",", ".")),
      reason: regForm.reason,
      qualityRef: regForm.qualityRef,
    }));
    setRegBusy(false);
    if (!r.ok) {
      // Dört göz: aşama/trafik değişikliği sessizce uygulanmaz; talep açılır ve
      // ikinci yönetici beklenir. Panelde talebi görünür kıl.
      if (r.data?.code === "onay-gerekli") {
        flash(r.data.request ? `Onay talebi #${r.data.request.id} açıldı — ikinci yönetici onayı bekleniyor.` : (r.data.error ?? "Onay gerekiyor."));
        await loadApprovals();
        return;
      }
      flash(r.data?.error ?? "Model kaydı başarısız.");
      return;
    }
    setRegistry({ entries: r.data.entries ?? [], summary: r.data.summary ?? {}, issues: r.data.issues ?? [] });
    flash(`${regForm.name} ${regForm.version} kaydedildi (${regForm.stage}).`);
  };

  return (
    <div className="doc-page min-h-dvh w-full bg-[var(--t02)] text-[var(--sl200)]">
      <header className="sticky top-0 z-20 flex items-center gap-3 border-b border-[var(--t25)] bg-[var(--t05)]/95 px-5 py-3 backdrop-blur print:hidden">
        <Link href="/" className="rounded-md border border-cyan-400/40 bg-cyan-500/10 px-3 py-1.5 text-xs font-bold text-[var(--ac-cyan300)] hover:bg-cyan-500/20">← Görüntüleyici</Link>
        <h1 className="font-mono text-sm font-black tracking-[0.15em] text-[var(--sl100)]">ATIK<span className="text-[var(--ac-cyan400)]">VIEWER</span> · YÖNETİM</h1>
        <span className="ml-auto flex items-center gap-3">
          <span className="text-xs text-[var(--sl400)]" title={`Rol: ${user.role}`}>{user.title} {user.fullName} · <span className="font-mono text-[10px] text-[var(--sl500)]">{user.role}</span></span>
          <Link href="/resimlianlatim" prefetch={false} className="rounded-md border border-cyan-400/40 bg-cyan-500/10 px-2.5 py-1 text-[11px] font-bold text-[var(--ac-cyan300)] hover:bg-cyan-500/20" title="Resimli anlatım: adım adım görsel kullanım kılavuzu">🖼 Kılavuz</Link>
          <HelpDock tabId={tab} />
          <button className={`${btn} border border-rose-400/40 text-[var(--ac-rose300)] hover:bg-rose-400/10`} onClick={() => void logoutWithSso()}>⎋ Çıkış</button>
        </span>
      </header>
      <main className="mx-auto max-w-6xl px-5 py-6">
        <div className="flex flex-wrap gap-1.5 print:hidden">
          {tabs.map(([id, l]) => <button key={id} onClick={() => setTab(id)} aria-current={tab === id ? "true" : undefined} data-help-id={`yonetim-${id}`} className={`${btn} ${tab === id ? "bg-cyan-400/15 text-[var(--ac-cyan300)] ring-1 ring-cyan-400/40" : "text-[var(--sl400)] hover:text-[var(--sl200)]"}`}>{l}</button>)}
        </div>
        {/* Ekran okuyucu: işlem sonuçları sessizce değişmesin (canlı bölge). */}
        {msg && <div role="status" aria-live="polite" className="mt-3 rounded-lg border border-cyan-400/30 bg-cyan-400/10 px-3 py-2 text-xs font-semibold text-[var(--ac-cyan200)]">{msg}</div>}

        {tab === "profile" && (
          <div className="mt-4 grid gap-4 md:grid-cols-2">
            <div className={card}>
              <h2 className="text-sm font-bold text-[var(--sl100)]">Profil — hekim bilgileri</h2>
              <p className="mt-2 text-xs leading-relaxed text-[var(--sl400)]">
                Bu bilgiler onaylanan raporların imza satırına yazılır. Hesabınız oturumla
                bağlıdır; bu ad raporlarda kimliğinizi temsil eder.
              </p>
              <div className="mt-3 grid gap-2">
                <label className="text-[11px] font-semibold text-[var(--sl400)]">Ad soyad
                  <input value={prof.fullName} onChange={(e) => setProf({ ...prof, fullName: e.target.value })} className={`${input} mt-1 w-full`} placeholder="Ayşe Kaya" />
                </label>
                <div className="grid grid-cols-2 gap-2">
                  <label className="text-[11px] font-semibold text-[var(--sl400)]">Unvan
                    <input value={prof.title} onChange={(e) => setProf({ ...prof, title: e.target.value })} className={`${input} mt-1 w-full`} placeholder="Uzm. Dr." />
                  </label>
                  <label className="text-[11px] font-semibold text-[var(--sl400)]">Sicil / diploma no
                    <input value={prof.regNo} onChange={(e) => setProf({ ...prof, regNo: e.target.value })} className={`${input} mt-1 w-full`} placeholder="148291" />
                  </label>
                </div>
              </div>
              <button className={`${btn} mt-3 bg-cyan-500 text-[var(--sl950)]`} onClick={() => void saveProfile()}>Kaydet</button>
              <div className="mt-3 rounded-lg border border-[var(--t34)] bg-[var(--t10)] p-2.5 text-xs">
                <div className="text-[10px] uppercase tracking-widest text-[var(--sl500)]">Rapordaki görünüm</div>
                <div className="mt-1 font-semibold text-[var(--sl100)]">{prof.title} {prof.fullName || "(ad girilmedi)"}</div>
                <div className="text-[var(--sl400)]">Sicil/diploma: {prof.regNo || "—"}</div>
              </div>
            </div>
            <div className={card}>
              <h2 className="text-sm font-bold text-[var(--ac-emerald300)]">İki faktörlü doğrulama (MFA)</h2>
              <p className="mt-2 text-xs leading-relaxed text-[var(--sl400)]">
                Girişe ek olarak, authenticator uygulamasındaki zaman tabanlı kod (TOTP) istenir.
                Yönetici hesapları için MFA <b>zorunlu</b>dur
                {` (${process.env.REQUIRE_TOTP_FOR_ROLES ?? "yonetici"})`}.
              </p>
              {userMsg && tab === "profile" && <div className="mt-2 rounded-lg border border-cyan-400/30 bg-cyan-400/10 px-3 py-2 text-xs font-semibold text-[var(--ac-cyan200)]">{userMsg}</div>}
              {!mfa && <p className="mt-3 text-xs text-[var(--sl500)]">Durum yüklenmedi.</p>}
              {mfa?.enabled && (
                <div className="mt-3 rounded-lg border border-emerald-500/40 bg-emerald-500/10 p-3 text-xs text-[var(--ac-emerald200)]">
                  ✓ MFA açık. Girişlerde kod istenir.
                  <button className={`${btn} mt-2 border border-rose-400/40 text-[var(--ac-rose300)] hover:bg-rose-400/10`} onClick={() => void disableMfa()}>MFA&apos;yı kapat</button>
                </div>
              )}
              {!mfa?.enabled && !mfa?.qr && (
                <button className={`${btn} mt-3 bg-emerald-500 text-[var(--sl950)]`} onClick={() => void startMfa()}>MFA kurulumunu başlat</button>
              )}
              {!mfa?.enabled && mfa?.qr && (
                <div className="mt-3 space-y-2">
                  {/* eslint-disable-next-line @next/next/no-img-element -- QR kod önceden üretilmiş veri URL'si; statik dosya değil */}
                  <img src={mfa.qr} alt="MFA QR kodu" className="h-40 w-40 rounded-lg border border-[var(--t34)] bg-white p-1" />
                  <p className="font-mono text-[10px] break-all text-[var(--sl400)]">{mfa.secret}</p>
                  <label className="block text-[11px] font-semibold text-[var(--sl400)]">Doğrulama kodu
                    <input value={mfaCode} onChange={(e) => setMfaCode(e.target.value.replace(/\s/g, ""))} inputMode="numeric" autoComplete="one-time-code" maxLength={6} className={`${input} mt-1 w-40 tracking-[0.4em]`} placeholder="000000" />
                  </label>
                  <div className="flex gap-2">
                    <button className={`${btn} bg-emerald-500 text-[var(--sl950)] disabled:opacity-40`} disabled={mfaBusy || mfaCode.length !== 6} onClick={() => void enableMfa()}>Doğrula ve aç</button>
                    <button className={`${btn} border border-[var(--sl400)]/40 text-[var(--sl300)]`} onClick={() => setMfa({ enabled: false })}>Vazgeç</button>
                  </div>
                </div>
              )}
              <p className="mt-3 text-[11px] text-[var(--sl500)]">Rapor onayı hâlâ kimlik kanıtı değildir; içerik SHA-256 ile mühürlenir, denetim zinciri değişikliği saptar.</p>
            </div>
            <div className={`${card} md:col-span-2`}>
              <h2 className="text-sm font-bold text-[var(--sl100)]">Kurum üyelikleri (çoklu üyelik)</h2>
              <p className="mt-2 text-xs leading-relaxed text-[var(--sl400)]">
                Birden çok kurumda farklı rollerle çalışıyorsanız etkin kurumu buradan seçin.
                Yetki <b>seçilen üyeliğin rolünden</b> gelir ve yalnız <b>üye olduğunuz</b> kuruma
                geçebilirsiniz; seçim bu cihazın oturumunda saklanır (diğer cihazları etkilemez).
                Üyelik ataması yönetici ya da IdP grup eşlemesiyle yapılır — kullanıcı kendi rolünü
                yükseltemez.
              </p>
              {!memb && <p className="mt-3 text-xs text-[var(--sl500)]">Yükleniyor…</p>}
              {memb && memb.rows.length === 0 && (
                <p className="mt-3 text-xs text-[var(--sl500)]">Tanımlı üyelik yok — hesabınızın taban rolü geçerli.</p>
              )}
              {memb && memb.rows.length > 0 && (
                <div className="mt-3 flex flex-wrap items-end gap-2">
                  <label className="text-[11px] font-semibold text-[var(--sl400)]">Etkin kurum
                    <select aria-label="Etkin kurum" value={membPick} onChange={(e) => setMembPick(e.target.value)} className={`${input} mt-1 block`}>
                      <option value="">(taban rol)</option>
                      {memb.rows.map((m) => <option key={m.org} value={m.org}>{m.label}{m.active ? " — etkin" : ""}</option>)}
                    </select>
                  </label>
                  <button className={`${btn} bg-cyan-500 text-[var(--sl950)] disabled:opacity-40`} disabled={!membPick || membPick === memb.activeOrg} onClick={() => void switchOrg()}>Kurumu değiştir</button>
                  <span className="text-[11px] text-[var(--sl500)]">Şu anki rol: <b className="text-[var(--sl200)]">{memb.role}</b></span>
                </div>
              )}
              {memb && memb.invalid.length > 0 && (
                <div className="mt-2 rounded border border-amber-400/30 bg-amber-400/5 px-2 py-1 text-[10px] text-[var(--ac-amber200)]">
                  Geçersiz üyelik satırları: {memb.invalid.join(", ")}
                </div>
              )}
              {membMsg && <div className="mt-2 text-[11px] font-semibold text-[var(--ac-cyan200)]">{membMsg}</div>}
            </div>
          </div>
        )}

        {tab === "sessions" && (
          <div className="mt-4 space-y-3">
            <div className={`${card} flex flex-wrap items-center gap-2`}>
              <h2 className="text-sm font-bold text-[var(--sl100)]">Açık oturumlar</h2>
              <p className="w-full text-[11px] leading-relaxed text-[var(--sl400)]">
                Her giriş sunucuda bir oturum kaydı oluşturur; buradan kapatılan oturumun çerezi
                süresi dolmamış olsa bile <b>anında geçersiz</b> olur. Liste yalnız IP, istemci ve zaman gösterir — oturum anahtarı hiçbir zaman dışarı verilmez.
              </p>
              <label className="flex items-center gap-1 text-[11px] text-[var(--sl400)]">
                <input type="checkbox" checked={sessAll} onChange={(e) => setSessAll(e.target.checked)} disabled={user.role !== "yonetici"} /> tüm kullanıcıların oturumları (yönetici)
              </label>
              <button className={`${btn} ml-auto border border-[var(--sl500)]/40 text-[var(--sl300)]`} onClick={() => void loadSessions()}>↻ Yenile</button>
            </div>
            {sessMsg && <div className="rounded-lg border border-cyan-400/30 bg-cyan-400/10 px-3 py-2 text-xs font-semibold text-[var(--ac-cyan200)]">{sessMsg}</div>}
            {!sessSupported && (
              <div className="rounded-lg border border-amber-400/30 bg-amber-400/5 p-3 text-xs text-[var(--ac-amber200)]">
                Sunucu tarafı oturum kaydı etkin değil. Şemayı uygulayın: <code>npx drizzle-kit push</code>. O zamana kadar oturumlar yalnız imzalı çerezle taşınır.
              </div>
            )}
            {sessSupported && sessRows.length === 0 && <p className="text-xs text-[var(--sl500)]">Kayıtlı oturum yok.</p>}
            {sessSupported && sessRows.length > 0 && (
              <div className="overflow-x-auto rounded-xl border border-[var(--t25)]">
                <table className="w-full text-left text-[11px]">
                  <thead className="bg-[var(--t10)] text-[var(--sl400)]">
                    <tr>
                      <th className="px-2 py-1.5">Kullanıcı</th><th className="px-2 py-1.5">İstemci</th><th className="px-2 py-1.5">IP</th>
                      <th className="px-2 py-1.5">Başlangıç</th><th className="px-2 py-1.5">Son görülme</th><th className="px-2 py-1.5">Bitiş</th>
                      <th className="px-2 py-1.5">Durum</th><th className="px-2 py-1.5" />
                    </tr>
                  </thead>
                  <tbody>
                    {sessRows.map((r) => (
                      <tr key={r.id} className={`border-t border-[var(--t21)] ${r.current ? "bg-cyan-400/5" : ""}`}>
                        <td className="px-2 py-1.5">{r.fullName}<div className="text-[10px] text-[var(--sl500)]">{r.username} · {r.role}</div></td>
                        <td className="px-2 py-1.5 text-[var(--sl400)]">{r.client}</td>
                        <td className="px-2 py-1.5 font-mono text-[10px] text-[var(--sl500)]">{r.ip || "—"}</td>
                        <td className="px-2 py-1.5 text-[var(--sl400)]">{new Date(r.createdAt).toLocaleString("tr-TR")}</td>
                        <td className="px-2 py-1.5 text-[var(--sl400)]">{new Date(r.lastSeenAt).toLocaleString("tr-TR")}</td>
                        <td className="px-2 py-1.5 text-[var(--sl400)]">{new Date(r.expiresAt).toLocaleString("tr-TR")}</td>
                        <td className="px-2 py-1.5">
                          <span className={r.state === "aktif" ? "text-[var(--ac-emerald300)]" : r.state === "iptal-edilmis" ? "text-[var(--ac-rose300)]" : "text-[var(--sl500)]"}>
                            {r.state === "aktif" ? "aktif" : r.state === "iptal-edilmis" ? "iptal edildi" : "süresi doldu"}
                          </span>
                          {r.current && <span className="ml-1 rounded bg-cyan-400/20 px-1 text-[9px] text-[var(--ac-cyan200)]">bu cihaz</span>}
                        </td>
                        <td className="px-2 py-1.5 text-right">
                          {r.state === "aktif" && (
                            <button className={`${btn} border border-rose-400/40 px-2 py-0.5 text-[var(--ac-rose300)] hover:bg-rose-400/10`} onClick={() => void sessionAction({ action: "revoke", id: Number(r.id) })}>
                              {r.current ? "Bu cihazı kapat" : "Kapat"}
                            </button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            {sessSupported && (
              <div className="flex flex-wrap gap-2">
                <button className={`${btn} border border-amber-400/40 text-[var(--ac-amber300)] hover:bg-amber-400/10`} onClick={() => void sessionAction({ action: "revoke-others" })}>Bu cihaz dışındaki tüm oturumlarımı kapat</button>
                <button className={`${btn} border border-[var(--sl500)]/40 text-[var(--sl300)]`} onClick={() => void sessionAction({ action: "purge-expired" })}>Süresi dolmuş kayıtları temizle (90 gün)</button>
              </div>
            )}
          </div>
        )}

        {tab === "users" && (
          <div className="mt-4 space-y-3">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-sm font-bold text-[var(--sl100)]">Kullanıcı hesapları ve roller</h2>
              <button className={`${btn} ml-auto bg-cyan-500 text-[var(--sl950)]`} onClick={() => setShowUserForm((v) => !v)}>+ Yeni kullanıcı</button>
            </div>
            {userMsg && <div className="rounded-lg border border-cyan-400/30 bg-cyan-400/10 px-3 py-2 text-xs font-semibold text-[var(--ac-cyan200)]">{userMsg}</div>}
            {resetLink && (
              <div className="space-y-1 rounded-lg border border-amber-400/40 bg-amber-400/10 px-3 py-2 text-[11px] text-[var(--ac-amber200)]">
                <div className="font-bold">{resetLink.username} için tek kullanımlık bağlantı (30 dk)</div>
                <code className="block select-all break-all rounded bg-[var(--t50)] px-2 py-1 font-mono text-[10.5px] text-[var(--sl100)]">{resetLink.url}</code>
                <div className="flex items-center gap-2">
                  <button className={`${btn} border border-amber-400/40`} onClick={() => { void navigator.clipboard?.writeText(resetLink.url).then(() => userFlash("Bağlantı kopyalandı")).catch(() => userFlash("Kopyalanamadı — elle seçin")); }}>Kopyala</button>
                  <button className={`${btn} border border-[var(--sl400)]/40`} onClick={() => setResetLink(null)}>Kapat</button>
                  <span className="text-[10px] text-[var(--sl500)]">Bağlantı yalnız bir kez gösterilir; güvenli kanaldan iletin.</span>
                </div>
              </div>
            )}
            {showUserForm && (
              <div className={`${card} grid gap-2 sm:grid-cols-2 lg:grid-cols-3`}>
                <label className="text-[11px] font-semibold text-[var(--sl400)]">Kullanıcı adı
                  <input value={userForm.username} onChange={(e) => setUserForm({ ...userForm, username: e.target.value })} className={`${input} mt-1 w-full`} placeholder="ornek.doktor" />
                </label>
                <label className="text-[11px] font-semibold text-[var(--sl400)]">Ad soyad
                  <input value={userForm.fullName} onChange={(e) => setUserForm({ ...userForm, fullName: e.target.value })} className={`${input} mt-1 w-full`} placeholder="Ayşe Kaya" />
                </label>
                <label className="text-[11px] font-semibold text-[var(--sl400)]">Unvan
                  <input value={userForm.title} onChange={(e) => setUserForm({ ...userForm, title: e.target.value })} className={`${input} mt-1 w-full`} placeholder="Uzm. Dr." />
                </label>
                <label className="text-[11px] font-semibold text-[var(--sl400)]">Sicil
                  <input value={userForm.regNo} onChange={(e) => setUserForm({ ...userForm, regNo: e.target.value })} className={`${input} mt-1 w-full`} />
                </label>
                <label className="text-[11px] font-semibold text-[var(--sl400)]">Rol
                  <select value={userForm.role} onChange={(e) => setUserForm({ ...userForm, role: e.target.value })} className={`${input} mt-1 w-full`}>
                    <option value="radyolog">radyolog</option>
                    <option value="teknisyen">teknisyen</option>
                    <option value="arator">arator (salt okunur)</option>
                    <option value="yonetici">yonetici</option>
                  </select>
                </label>
                <label className="text-[11px] font-semibold text-[var(--sl400)]">Parola (en az 12, üç sınıf)
                  <input type="password" value={userForm.password} onChange={(e) => setUserForm({ ...userForm, password: e.target.value })} className={`${input} mt-1 w-full`} />
                </label>
                <label className="text-[11px] font-semibold text-[var(--sl400)]">E-posta (isteğe bağlı, kendi kendine sıfırlama)
                  <input type="email" value={userForm.email} onChange={(e) => setUserForm({ ...userForm, email: e.target.value })} className={`${input} mt-1 w-full`} placeholder="ad.soyad@kurum.gov.tr" />
                </label>
                <div className="sm:col-span-2 lg:col-span-3">
                  <button className={`${btn} bg-cyan-500 text-[var(--sl950)] disabled:opacity-40`} disabled={!userForm.username.trim() || userForm.fullName.trim().length < 3 || userForm.password.length < 12} onClick={() => void createUser()}>Oluştur</button>
                </div>
              </div>
            )}
            <div className={`${card} overflow-x-auto p-0`}>
              <table className="w-full text-[11px]">
                <thead className="bg-[var(--t06)] text-left text-[var(--sl500)]"><tr>{["#", "Kullanıcı", "Kimlik", "Ad soyad", "E-posta", "Rol", "Kurum", "MFA", "Son giriş", "Durum", ""].map((h) => <th key={h} className="border-b border-[var(--t25)] px-3 py-2 font-semibold">{h}</th>)}</tr></thead>
                <tbody>
                  {userList.map((u) => (
                    <tr key={u.id} className="hover:bg-[var(--t14)]">
                      <td className="px-3 py-2 font-mono text-[var(--sl500)]">{u.id}</td>
                      <td className="px-3 py-2 text-[var(--sl200)]">{u.username}{u.id === user.id ? " (siz)" : ""}</td>
                      <td className="px-3 py-2" title={u.ldapDn || ""}>
                        {u.ldap ? (
                          <span className="inline-flex items-center gap-1 rounded border border-cyan-400/40 bg-cyan-400/10 px-1.5 py-0.5 text-[10px] font-bold text-[var(--ac-cyan300)]">🏥 dizin</span>
                        ) : (
                          <span className="text-[10px] text-[var(--sl500)]">yerel</span>
                        )}
                      </td>
                      <td className="px-3 py-2 text-[var(--sl300)]">{[u.title, u.fullName].filter(Boolean).join(" ") || "—"}</td>
                      <td className="px-3 py-2">
                        {emailEdit?.id === u.id ? (
                          <span className="flex items-center gap-1">
                            <input
                              aria-label={`${u.username} e-posta adresi`}
                              value={emailEdit.value}
                              onChange={(e) => setEmailEdit({ id: u.id, value: e.target.value })}
                              placeholder="ad@kurum.gov.tr"
                              className="w-40 rounded border border-[var(--t30)] bg-[var(--t10)] px-1.5 py-1 text-[10.5px] text-[var(--sl100)]"
                            />
                            <button className="cursor-pointer text-[10px] font-bold text-[var(--ac-emerald300)]" onClick={() => { void patchUser(u, { email: emailEdit.value }); setEmailEdit(null); }}>kaydet</button>
                            <button className="cursor-pointer text-[10px] text-[var(--sl500)]" onClick={() => setEmailEdit(null)}>iptal</button>
                          </span>
                        ) : (
                          <span className="flex items-center gap-1">
                            <span className="text-[10px] text-[var(--sl400)]" title="Adres şifreli saklanır; yalnız maskeli görünür">{u.emailMasked || "—"}</span>
                            <button className="cursor-pointer text-[10px] text-[var(--ac-cyan300)]" onClick={() => setEmailEdit({ id: u.id, value: "" })}>düzenle</button>
                          </span>
                        )}
                      </td>
                      <td className="px-3 py-2">
                        <select aria-label={`${u.username} rolü`} value={u.role} onChange={(e) => void patchUser(u, { role: e.target.value })} className="rounded border border-[var(--t30)] bg-[var(--t10)] px-1.5 py-1 text-[10.5px] text-[var(--sl100)]">
                          <option value="radyolog">radyolog</option><option value="teknisyen">teknisyen</option><option value="arator">arator (salt okunur)</option><option value="yonetici">yonetici</option>
                        </select>
                      </td>
                      <td className="px-3 py-2" data-testid={`user-orgs-${u.username}`}>
                        <div className="flex flex-wrap items-center gap-1">
                          {(u.memberships ?? []).map((m) => (
                            <span key={m.org} className="inline-flex items-center gap-1 rounded border border-[var(--t30)] bg-[var(--t10)] px-1.5 py-0.5 text-[10px] text-[var(--sl200)]" title={m.source === "yerel" ? "Yönetici atadı" : `Dizinden eşitlenir (${m.source}); kaldırılırsa sonraki girişte geri gelir`}>
                              {m.org} · {m.role}
                              <button aria-label={`${u.username} kullanıcısını ${m.org} kurumundan çıkar`} className="cursor-pointer text-[var(--ac-rose300)]" onClick={() => void patchUser(u, { membershipRemove: m.org })}>✕</button>
                            </span>
                          ))}
                          {orgEdit?.id === u.id ? (
                            <span className="flex items-center gap-1">
                              <input aria-label={`${u.username} kurum kodu`} value={orgEdit.org} onChange={(e) => setOrgEdit({ ...orgEdit, org: e.target.value })} placeholder="kurum-kodu" className="w-24 rounded border border-[var(--t30)] bg-[var(--t10)] px-1.5 py-1 text-[10.5px] text-[var(--sl100)]" />
                              <select aria-label={`${u.username} kurumdaki rolü`} value={orgEdit.role} onChange={(e) => setOrgEdit({ ...orgEdit, role: e.target.value })} className="rounded border border-[var(--t30)] bg-[var(--t10)] px-1 py-1 text-[10.5px] text-[var(--sl100)]">
                                <option value="radyolog">radyolog</option><option value="teknisyen">teknisyen</option><option value="arator">arator (salt okunur)</option><option value="yonetici">yonetici</option>
                              </select>
                              <button className="cursor-pointer text-[10px] font-bold text-[var(--ac-emerald300)] disabled:opacity-40" disabled={!orgEdit.org.trim()} onClick={() => { void patchUser(u, { membership: { org: orgEdit.org, role: orgEdit.role } }); setOrgEdit(null); }}>kaydet</button>
                              <button className="cursor-pointer text-[10px] text-[var(--sl500)]" onClick={() => setOrgEdit(null)}>iptal</button>
                            </span>
                          ) : (
                            <button className="cursor-pointer text-[10px] text-[var(--ac-cyan300)]" title="Kurum izolasyonu açıkken üyeliği olmayan hesap çalışma göremez" onClick={() => setOrgEdit({ id: u.id, org: "", role: u.role })}>kurum ekle</button>
                          )}
                        </div>
                      </td>
                      <td className={`px-3 py-2 ${u.twoFactorEnabled ? "text-[var(--ac-emerald300)]" : "text-[var(--sl500)]"}`}>{u.twoFactorEnabled ? "açık" : "kapalı"}</td>
                      <td className="px-3 py-2 font-mono text-[10px] text-[var(--sl500)]">{u.lastLoginAt ? new Date(u.lastLoginAt).toLocaleString("tr-TR") : "—"}</td>
                      <td className="px-3 py-2">
                        <button onClick={() => void patchUser(u, { active: !u.active })} className={`${btn} border ${u.active ? "border-rose-400/40 text-[var(--ac-rose300)] hover:bg-rose-400/10" : "border-emerald-400/40 text-[var(--ac-emerald300)] hover:bg-emerald-400/10"}`}>{u.active ? "Pasif yap" : "Etkinleştir"}</button>
                      </td>
                      <td className="px-3 py-2">
                        {u.ldap ? (
                          <button onClick={() => void patchUser(u, { unlinkLdap: true })} className={`${btn} border border-amber-400/40 text-[var(--ac-amber300)] hover:bg-amber-400/10`} title="Dizin bağlantısını çözer; kullanıcı yeniden yerel parolayla girer">Dizini çöz</button>
                        ) : (
                          <div className="flex flex-wrap gap-1">
                            <button onClick={() => void issueResetLink(u)} className={`${btn} border border-cyan-400/40 text-[var(--ac-cyan300)] hover:bg-cyan-400/10`} title="Tek kullanımlık sıfırlama bağlantısı üretir; parolayı yönetici görmez">Sıfırlama bağlantısı</button>
                            <button onClick={() => { const p = window.prompt("Yeni parola (en az 12 karakter, üç sınıf):"); if (p) void patchUser(u, { password: p }); }} className={`${btn} border border-[var(--sl400)]/40 text-[var(--sl300)] hover:bg-[var(--sl400)]/10`}>Parola ata</button>
                          </div>
                        )}
                      </td>
                    </tr>
                  ))}
                  {userList.length === 0 && <tr><td colSpan={11} className="px-3 py-6 text-center text-[var(--sl500)]">Kullanıcı yok.</td></tr>}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {tab === "audit" && (
          <div className="mt-4 space-y-3">
            <div className="flex flex-wrap items-center gap-2 print:hidden">
              <input aria-label="Denetim kayıtlarında ara (kullanıcı, işlem, kayıt)" value={aq} onChange={(e) => setAq(e.target.value)} onKeyDown={(e) => e.key === "Enter" && void loadAudit()} placeholder="Ara: kullanıcı, işlem, kayıt…" className={`${input} w-72`} />
              <button className={`${btn} bg-cyan-500 text-[var(--sl950)]`} onClick={() => void loadAudit()}>Ara</button>
              <button className={`${btn} border border-emerald-400/40 text-[var(--ac-emerald300)] hover:bg-emerald-400/10`} onClick={async () => { const r = await api<{ ok: boolean; count: number; brokenAtId?: number; reason?: string }>("/api/audit?verify=1"); setChain(r.data); }}>🔗 Hash zincirini doğrula</button>
              <button className={`${btn} border border-[var(--sl400)]/40 text-[var(--sl200)] hover:bg-[var(--sl400)]/10`} title="Ekrandaki filtreli listeyi CSV olarak indir" onClick={exportAuditCsv}>⬇ CSV</button>
              <button className={`${btn} border border-violet-400/40 text-[var(--ac-violet200)] hover:bg-violet-400/10`} title="Kuyruk kendiliğinden boşalır; bu düğme bekleyen ve vazgeçilen olayları şimdi dener (AUDIT_SIEM_URL gerekir)" onClick={async () => { const r = await api<{ configured: boolean; tried: number; sent: number; failed: number; error?: string }>("/api/audit/export", json("POST", {})); setSiemMsg(r.ok ? (r.data.configured ? `SIEM: ${r.data.sent}/${r.data.tried} gönderildi${r.data.failed ? `, ${r.data.failed} başarısız` : ""}${r.data.error ? ` (${r.data.error})` : ""}` : "AUDIT_SIEM_URL tanımlı değil — olaylar kuyrukta birikiyor.") : "Kuyruk boşaltılamadı (yönetici yetkisi gerekir)"); void loadSiem(); }}>📡 SIEM kuyruğu</button>
              <button className={`${btn} border border-[var(--sl400)]/40 text-[var(--sl200)] hover:bg-[var(--sl400)]/10`} title="Yazdırma penceresinden 'PDF olarak kaydet' seçin" onClick={() => { document.body.classList.add("print-audit"); window.addEventListener("afterprint", () => document.body.classList.remove("print-audit"), { once: true }); window.print(); }}>🖨 PDF</button>
            </div>
            {siem && (
              <p className="text-[11px] text-[var(--sl400)]">
                SIEM teslimatı: {siem.configured ? <b className="text-[var(--ac-emerald300)]">etkin (AUDIT_SIEM_URL)</b> : <b className="text-[var(--ac-amber300)]">yapılandırılmadı — olaylar kuyrukta</b>} ·
                kuyruk <b className="text-[var(--sl200)]">{siem.pending}</b> · yeniden denenecek <b className="text-[var(--ac-amber300)]">{siem.failed}</b> · gönderildi <b className="text-[var(--ac-emerald300)]">{siem.sent}</b> · vazgeçilen <b className="text-[var(--ac-rose300)]">{siem.abandoned}</b> (en fazla {siem.maxAttempts} deneme)
              </p>
            )}
            {siemMsg && <p className="text-[11px] text-[var(--ac-cyan300)]">{siemMsg}</p>}
            {chain && <div data-help-id="kart-denetim-zinciri" className={`rounded-lg border px-3 py-2 text-xs font-semibold ${chain.ok ? "border-emerald-500/40 bg-emerald-500/10 text-[var(--ac-emerald300)]" : "border-rose-500/50 bg-rose-500/10 text-[var(--ac-rose300)]"}`}>{chain.ok ? `✓ Zincir bütün: ${chain.count} kayıt, değişiklik/silme yok.` : `✗ Zincir bozuk (kayıt #${chain.brokenAtId}): ${chain.reason}`}</div>}

            {/* Bağımsız doğrulama + imzalı kanıt raporu (w-audit) */}
            <div className={`${card} space-y-1.5`} data-testid="audit-verify">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <b className="text-xs text-[var(--sl200)]">Bağımsız zincir doğrulaması ve kanıt raporu</b>
                <span className="text-[10.5px] text-[var(--sl500)]">parçalı · bağımsız araç: <code>npm run audit-verify</code></span>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button className={`${btn} border border-emerald-400/40 text-[var(--ac-emerald300)] hover:bg-emerald-400/10 disabled:opacity-40`} disabled={!!vfy?.running} onClick={() => void verifyChainChunked()} title="Tabloyu id imleciyle parça parça tarar; her parça önceki özetin devamı olmalı">
                  {vfy?.running ? "⏳ Taranıyor…" : "⛓ Parçalı zincir doğrula"}
                </button>
                <a className={`${btn} border border-violet-400/40 text-[var(--ac-violet200)] hover:bg-violet-400/10`} href="/api/audit/verify/report" download title="HMAC-SHA256 imzalı makine-okur kanıt raporu (AUDIT_ARCHIVE_KEY)">
                  ⬇ İmzalı kanıt raporu
                </a>
              </div>
              {vfy && (
                <p className={`text-[10.5px] leading-relaxed ${vfy.ok ? "text-[var(--ac-emerald300)]" : "text-[var(--ac-rose300)]"}`}>
                  {vfy.running ? `⏳ ${vfy.reason}` : vfy.ok
                    ? `✓ ${vfy.checked} kayıt doğrulandı${vfy.firstId && vfy.lastId ? ` (id ${vfy.firstId}–${vfy.lastId})` : ""}; son özet ${vfy.lastHash.slice(0, 12)}…`
                    : `✗ Doğrulama başarısız${vfy.brokenAtId ? ` (kayıt #${vfy.brokenAtId})` : ""}: ${vfy.reason}`}
                </p>
              )}
              <p className="text-[10px] leading-relaxed text-[var(--sl500)]">
                Kanıt raporu; doğrulanan aralığı, son özeti ve zamanı taşır. İmza, kurumun <code>AUDIT_ARCHIVE_KEY</code> sırrına dayanır; anahtar yoksa rapor
                imzasız döner (imzalı denmez). Dış zaman damgası/noter yoktur; dosya hâlinde doğrulama için <code>npm run audit-verify -- --file …</code>.
              </p>
            </div>
            {/* Şifreli arşiv + saklama politikası (g-audit-export) */}
            <div className={`${card} space-y-1.5`} data-testid="audit-archive">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <b className="text-xs text-[var(--sl200)]">Şifreli arşiv ve saklama politikası</b>
                <span className="text-[10.5px] text-[var(--sl500)]">
                  {arch ? (arch.days ? `${arch.days} gün canlı` : "politika kapalı") + ` · ${arch.archives.length} arşiv · ${arch.storage}` : "yükleniyor…"}
                </span>
              </div>
              {arch && !arch.days && (
                <p className="text-[10.5px] leading-relaxed text-[var(--ac-amber300)]">
                  <code>AUDIT_RETENTION_DAYS</code> tanımlı değil: hiçbir kayıt arşivlenmez veya silinmez. Saklama süresi ülke mevzuatına göre
                  değiştiği için varsayılan verilmez (yanlışlıkla veri kaybı olmasın).
                </p>
              )}
              <div className="flex flex-wrap items-center gap-2">
                <button className={`${btn} border border-cyan-400/40 text-[var(--ac-cyan300)] hover:bg-cyan-400/10 disabled:opacity-40`} disabled={archBusy} onClick={() => void runArchiveNow()}>🗄 Arşiv koşusunu çalıştır</button>
                <button className={`${btn} border border-emerald-400/40 text-[var(--ac-emerald300)] hover:bg-emerald-400/10 disabled:opacity-40`} disabled={archBusy} onClick={() => void verifyArchiveNow()}>🔐 Arşivi doğrula (imza + zincir)</button>
                <button className={`${btn} border border-violet-400/40 text-[var(--ac-violet300)] hover:bg-violet-400/10 disabled:opacity-40`} disabled={archBusy || !arch?.worm?.enabled} onClick={() => void uploadWormNow()} title={arch?.worm?.enabled ? "Arşivi Object Lock'lı kovaya yükler (gövde + imzalı manifesto)" : "WORM yapılandırılmadı"}>📤 WORM&apos;a aktar</button>
                <button className={`${btn} border border-amber-400/40 text-[var(--ac-amber300)] hover:bg-amber-400/10 disabled:opacity-40`} disabled={purgeBusy || !arch?.days} onClick={() => void loadPurgePlan()} title={arch?.days ? "Hangi ay ayrılabilir, hangisi kilitli — DBA için imzalı betik" : "Saklama politikası kapalı"}>🧾 Silme planı (DBA betiği)</button>
                <span className="text-[10px] text-[var(--sl500)]">arşive kopyalar; denetim tablosu DELETE işlemine kapalı olduğu için silmez</span>
              </div>
              {purgePlan && (
                <div className="space-y-1 rounded-md border border-amber-400/30 bg-amber-400/5 p-2" data-testid="audit-purge-plan">
                  <p className="text-[10.5px] leading-relaxed text-[var(--ac-amber200)]">
                    <b>Silme planı:</b> {purgePlan.status === "kapali" ? "politika kapalı" : `${purgePlan.months.filter((m) => m.state === "silinebilir").length} ay ayrılabilir · ${purgePlan.months.length - purgePlan.months.filter((m) => m.state === "silinebilir").length} ay kilitli`}
                    {purgePlan.cutoff && <> · eşik {purgePlan.cutoff.slice(0, 10)}</>}
                  </p>
                  {purgePlan.months.length > 0 && (
                    <div className="max-h-28 space-y-0.5 overflow-auto text-[10px] text-[var(--sl400)]">
                      {purgePlan.months.map((m) => (
                        <div key={m.month} className="truncate">
                          <span className="font-mono">{m.month}</span> · <b>{m.state}</b> · {m.state === "silinebilir" ? `${m.archivedRows} satır arşivde` : m.reason}
                        </div>
                      ))}
                    </div>
                  )}
                  <p className="text-[10px] text-[var(--sl500)]">Uygulama DDL ÇALIŞTIRMAZ: betik kurumun DBA&apos;sına verilir (DETACH + soğuk şema; DROP ayrı karar).</p>
                </div>
              )}
              {archMsg && <p className="text-[10.5px] leading-relaxed text-[var(--ac-cyan300)]">{archMsg}</p>}
              {arch?.worm && (
                <p className={`text-[10.5px] leading-relaxed ${arch.worm.enabled ? "text-[var(--sl400)]" : arch.worm.required ? "text-[var(--ac-rose300)]" : "text-[var(--sl500)]"}`} data-testid="audit-worm">
                  <b>WORM:</b> {arch.worm.summary}
                  {arch.worm.issues.length > 0 && <span> · {arch.worm.issues[0]!.message}</span>}
                </p>
              )}
              {wormMsg && <p className="text-[10.5px] leading-relaxed text-[var(--ac-violet200)]" role="status" aria-live="polite">{wormMsg}</p>}
              {arch && arch.archives.length > 0 && (
                <div className="max-h-32 space-y-0.5 overflow-auto font-mono text-[10px] text-[var(--sl400)]">
                  {arch.archives.map((a) => <div key={a.key} className="truncate">{a.key.replace(arch.dir + "/", "")} · {(a.size / 1024).toFixed(1)} KB</div>)}
                </div>
              )}
            </div>
            <div className={`${card} audit-print max-h-[60vh] overflow-auto p-0`}>
              <table className="w-full text-[11px]">
                <thead className="sticky top-0 bg-[var(--t06)] text-left text-[var(--sl500)]"><tr>{["#", "Zaman", "Kullanıcı", "İşlem", "Kayıt", "Ayrıntı", "Hash"].map((h) => <th key={h} className="border-b border-[var(--t25)] px-3 py-2 font-semibold">{h}</th>)}</tr></thead>
                <tbody>
                  {audit.map((a) => (
                    <tr key={a.id} className="hover:bg-[var(--t14)]">
                      <td className="border-b border-[var(--t18)] px-3 py-1.5 font-mono text-[var(--sl500)]">{a.id}</td>
                      <td className="whitespace-nowrap border-b border-[var(--t18)] px-3 py-1.5 text-[var(--sl400)]">{new Date(a.ts).toLocaleString("tr-TR")}</td>
                      <td className="border-b border-[var(--t18)] px-3 py-1.5 text-[var(--sl200)]">{a.username}</td>
                      <td className={`border-b border-[var(--t18)] px-3 py-1.5 font-mono font-bold ${/denied|failed|delete|purge/.test(a.action) ? "text-[var(--ac-rose300)]" : /approve/.test(a.action) ? "text-[var(--ac-emerald300)]" : "text-[var(--ac-cyan300)]"}`}>{a.action}</td>
                      <td className="border-b border-[var(--t18)] px-3 py-1.5 text-[var(--sl400)]">{a.entityType}{a.entityId ? `#${a.entityId}` : ""}</td>
                      <td className="max-w-[260px] truncate border-b border-[var(--t18)] px-3 py-1.5 font-mono text-[10px] text-[var(--sl500)]" title={a.details}>{a.details}</td>
                      <td className="border-b border-[var(--t18)] px-3 py-1.5 font-mono text-[10px] text-[var(--sl600)]">{a.hash}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {tab === "ai" && (
          <div className="mt-4 space-y-3">
            <div className="rounded-lg border border-amber-400/30 bg-amber-400/5 p-3 text-xs text-[var(--ac-amber200)]">{perf?.note ?? "Yükleniyor…"}</div>
            {/* Gölge mod (t-validation): AI adayları rapora girmeden ölçülür — /api/shadow/summary */}
            <div className={`${card} space-y-1.5`} data-testid="shadow-summary" data-help-id="ai-golge">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <b className="text-xs text-[var(--sl200)]">Gölge mod özeti</b>
                <span className="text-[10.5px] text-[var(--sl500)]">
                  {shadow ? `${shadow.total} kayıt · ${shadowRows(shadow.summary).totalFindings} aday bulgu` : "yükleniyor…"}
                  {shadowRows(shadow?.summary ?? []).lastAt ? ` · son ${new Date(shadowRows(shadow?.summary ?? []).lastAt!).toLocaleString("tr-TR")}` : ""}
                </span>
              </div>
              <p className="text-[10.5px] leading-snug text-[var(--sl500)]">
                NEXT_PUBLIC_AI_SHADOW_MODE=true iken AI adayları rapora/ekrana girmez; yalnız kaydedilir. Bu tablo, doğrulanmamış modelin
                üretimde sessizce ölçülmesini sağlar — burada gösterilen sayılar klinik doğruluk değildir.
              </p>
              {shadow?.error && <p className="text-[10.5px] text-[var(--ac-amber300)]">{shadow.error}</p>}
              {shadow && shadow.summary.length > 0 && (
                <div className="overflow-x-auto">
                  <table className="w-full text-[11px]">
                    <thead className="text-left text-[var(--sl500)]"><tr>{["Motor", "Model", "Kayıt", "Aday bulgu", "İlk", "Son"].map((h) => <th key={h} className="border-b border-[var(--t25)] px-2 py-1.5 font-semibold">{h}</th>)}</tr></thead>
                    <tbody>
                      {shadow.summary.map((r) => (
                        <tr key={`${r.engine}${r.model}`}>
                          <td className="border-b border-[var(--t18)] px-2 py-1 font-mono text-[10.5px] text-[var(--ac-cyan300)]">{r.engine}</td>
                          <td className="border-b border-[var(--t18)] px-2 py-1">{r.model}</td>
                          <td className="border-b border-[var(--t18)] px-2 py-1 font-mono">{r.count}</td>
                          <td className="border-b border-[var(--t18)] px-2 py-1 font-mono text-[var(--ac-amber300)]">{r.findings}</td>
                          <td className="border-b border-[var(--t18)] px-2 py-1 text-[10px] text-[var(--sl500)]">{r.firstAt ? new Date(r.firstAt).toLocaleString("tr-TR") : "—"}</td>
                          <td className="border-b border-[var(--t18)] px-2 py-1 text-[10px] text-[var(--sl500)]">{r.lastAt ? new Date(r.lastAt).toLocaleString("tr-TR") : "—"}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
            <div className={`${card} overflow-x-auto p-0`}>
              <table className="w-full text-[11.5px]">
                <thead className="text-left text-[var(--sl500)]"><tr>{["Model (beyan edilen)", "Kart sürümü", "Kategori", "Gösterilen", "Onaylanan", "Reddedilen", "Düzenlenen", "Bekleyen", "Kesinlik (PPV)", "AI'nın kaçırdığı (hekim ekledi)"].map((h) => <th key={h} className="border-b border-[var(--t25)] px-3 py-2 font-semibold">{h}</th>)}</tr></thead>
                <tbody>
                  {(perf?.rows ?? []).length === 0 && <tr><td colSpan={10} className="px-3 py-6 text-center text-[var(--sl500)]">
                    Henüz hekim geri bildirimi yok. Raporlarda bulguları Onayla/Reddet olarak işaretledikçe dolar.
                  </td></tr>}
                  {(perf?.rows ?? []).map((r) => (
                    <tr key={`${r.model ?? r.engine}${r.category}`} className="hover:bg-[var(--t14)]">
                      <td className="border-b border-[var(--t18)] px-3 py-2 font-mono text-[var(--ac-cyan300)]" title={`Motor: ${r.engine}`}>{r.model ?? r.engine}</td>
                      <td className="border-b border-[var(--t18)] px-3 py-2 text-[var(--sl400)]">{r.cardVersion ?? "—"}</td><td className="border-b border-[var(--t18)] px-3 py-2">{r.category}</td>
                      <td className="border-b border-[var(--t18)] px-3 py-2">{r.shown}</td><td className="border-b border-[var(--t18)] px-3 py-2 text-[var(--ac-emerald300)]">{r.approved}</td><td className="border-b border-[var(--t18)] px-3 py-2 text-[var(--ac-rose300)]">{r.rejected}</td><td className="border-b border-[var(--t18)] px-3 py-2 text-[var(--ac-amber300)]">{r.edited}</td><td className="border-b border-[var(--t18)] px-3 py-2">{r.pending}</td>
                      <td className="border-b border-[var(--t18)] px-3 py-2 font-bold">{r.ppv === null ? "—" : `%${Math.round(r.ppv * 100)}`}</td><td className="border-b border-[var(--t18)] px-3 py-2">{r.manualAdded}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <div className="px-3 py-2 text-[10.5px] text-[var(--sl500)]">
                {perf
                  ? `${perf.studies ?? 0} çalışma · her çalışma için yalnız en son rapor sayılır`
                    + (perf.draftReports ? ` · ${perf.draftReports} taslak (hekim kararı bekliyor)` : "")
                  : "yükleniyor…"}
              </div>
            </div>

            {/* Hekim geri bildirim döngüsü (a-feedback): duyarlılık / özgüllük + yanlış pozitif listesi.
                Kaynak: yalnız onaylı raporlardaki hekim kararları. Altın standart yok → "hekimle uyum". */}
            <div className={`${card} space-y-2`} data-testid="feedback-loop">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <b className="text-xs text-[var(--sl200)]">Duyarlılık · özgüllük · yanlış pozitifler</b>
                <span className="text-[10.5px] text-[var(--sl500)]">
                  {fb
                    ? `${fb.totals.decided} karar · ${fb.totals.missed} "AI kaçırdı" · ${fb.totals.cleanStudies} temiz çalışma`
                    : fbError || "yükleniyor…"}
                </span>
              </div>
              {fb && fb.warnings.length > 0 && (
                <ul className="space-y-0.5 text-[10.5px] text-[var(--ac-amber300)]">
                  {fb.warnings.map((w) => <li key={w}>• {w}</li>)}
                </ul>
              )}
              {fb && (
                <>
                  <div className="grid gap-2 sm:grid-cols-3">
                    {([
                      ["Duyarlılık", fb.totals.sensitivity, "AI'nın yakaladığı / (yakaladığı + hekimin eklediği)"],
                      ["Özgüllük", fb.totals.specificity, "Temiz çalışma / (temiz + reddedilen). Altın standart yok: 'onaylı raporda bulgu yok' proxy'si"],
                      ["Kesinlik (PPV)", fb.totals.ppv, "(Onay + düzenleme) / (onay + düzenleme + ret)"],
                    ] as [string, number | null, string][]).map(([label, v, hint]) => (
                      <div key={label} className="rounded-lg border border-[var(--t25)] bg-[var(--t10)] px-3 py-2" title={hint}>
                        <div className="text-[10px] uppercase tracking-wide text-[var(--sl500)]">{label}</div>
                        <div className="font-mono text-lg font-bold text-[var(--sl100)]">{v === null ? "—" : `%${Math.round(v * 100)}`}</div>
                        <div className="text-[9.5px] leading-tight text-[var(--sl600)]">{hint}</div>
                      </div>
                    ))}
                  </div>
                  <div className="overflow-x-auto">
                    <table className="w-full text-[11px]">
                      <thead className="text-left text-[var(--sl500)]"><tr>{["Motor", "Gösterilen", "Duyarlılık (%95 GA)", "Özgüllük", "Kesinlik", "Kaçırdığı"].map((h) => <th key={h} className="border-b border-[var(--t25)] px-2 py-1.5 font-semibold">{h}</th>)}</tr></thead>
                      <tbody>
                        {fb.engines.length === 0 && <tr><td colSpan={6} className="px-2 py-3 text-center text-[var(--sl500)]">Onaylı raporda AI adayı yok.</td></tr>}
                        {fb.engines.map((e) => (
                          <tr key={e.engine} className="hover:bg-[var(--t14)]">
                            <td className="border-b border-[var(--t18)] px-2 py-1 font-mono text-[10.5px] text-[var(--ac-cyan300)]">{e.engine}</td>
                            <td className="border-b border-[var(--t18)] px-2 py-1 font-mono">{e.shown}</td>
                            <td className="border-b border-[var(--t18)] px-2 py-1 font-mono">
                              {e.sensitivity === null ? "—" : `%${Math.round(e.sensitivity * 100)}`}
                              {e.sensitivityCI && <span className="ml-1 text-[9.5px] text-[var(--sl500)]">[%{Math.round(e.sensitivityCI[0] * 100)}–%{Math.round(e.sensitivityCI[1] * 100)}]</span>}
                            </td>
                            <td className="border-b border-[var(--t18)] px-2 py-1 font-mono">{e.specificity === null ? "—" : `%${Math.round(e.specificity * 100)}`}</td>
                            <td className="border-b border-[var(--t18)] px-2 py-1 font-mono">{e.ppv === null ? "—" : `%${Math.round(e.ppv * 100)}`}</td>
                            <td className="border-b border-[var(--t18)] px-2 py-1 font-mono text-[var(--ac-amber300)]">{e.missed}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  {fb.thresholdCurve.length > 0 && (
                    <div className="space-y-1">
                      <div className="text-[10.5px] text-[var(--sl400)]">
                        Eşik eğrisi {fb.suggestedThreshold !== null
                          ? <>— öneri <b className="font-mono text-[var(--ac-cyan300)]">{fb.suggestedThreshold.toFixed(1)}</b></>
                          : "— öneri yok"}
                      </div>
                      <div className="overflow-x-auto">
                        <table className="w-full text-[10.5px]">
                          <thead className="text-left text-[var(--sl500)]"><tr>{["Eşik", "Kesinlik", "Duyarlılık", "Tutulan", "Elenen"].map((h) => <th key={h} className="border-b border-[var(--t25)] px-2 py-1 font-semibold">{h}</th>)}</tr></thead>
                          <tbody>
                            {fb.thresholdCurve.map((p) => (
                              <tr key={p.threshold} className={p.threshold === fb.suggestedThreshold ? "bg-cyan-500/10" : ""}>
                                <td className="border-b border-[var(--t18)] px-2 py-1 font-mono">{p.threshold.toFixed(1)}</td>
                                <td className="border-b border-[var(--t18)] px-2 py-1 font-mono">{p.precision === null ? "—" : `%${Math.round(p.precision * 100)}`}</td>
                                <td className="border-b border-[var(--t18)] px-2 py-1 font-mono">{p.recall === null ? "—" : `%${Math.round(p.recall * 100)}`}</td>
                                <td className="border-b border-[var(--t18)] px-2 py-1 font-mono">{p.kept}</td>
                                <td className="border-b border-[var(--t18)] px-2 py-1 font-mono text-[var(--sl500)]">{p.dropped}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                      <p className="text-[10px] leading-snug text-[var(--sl500)]">{fb.suggestedThresholdWhy}</p>
                    </div>
                  )}
                  <div className="grid gap-2 lg:grid-cols-2">
                    <div>
                      <div className="mb-1 text-[10.5px] font-semibold text-[var(--ac-rose300)]">Yanlış pozitifler ({fb.falsePositives.length})</div>
                      <div className="max-h-44 overflow-y-auto rounded border border-[var(--t25)]">
                        <table className="w-full text-[10.5px]">
                          <tbody>
                            {fb.falsePositives.length === 0 && <tr><td className="px-2 py-3 text-center text-[var(--sl500)]">Reddedilen aday yok.</td></tr>}
                            {fb.falsePositives.map((f, i) => (
                              <tr key={`${f.engine}${f.label}${i}`} className="hover:bg-[var(--t14)]">
                                <td className="border-b border-[var(--t18)] px-2 py-1 align-top">
                                  <div className="font-semibold text-[var(--sl200)]">{f.label}</div>
                                  <div className="text-[9.5px] text-[var(--sl500)]">{f.engine} · {f.category}{f.slice !== null ? ` · kesit ${f.slice}` : ""}{f.score !== null ? ` · skor ${f.score.toFixed(2)}` : ""}</div>
                                </td>
                                <td className="border-b border-[var(--t18)] px-2 py-1 align-top text-[var(--sl400)]">{f.reason}{f.reasonClass && isReasonClass(f.reasonClass) ? <span className="text-[var(--sl500)]"> · {REASON_CLASS_LABEL[f.reasonClass]}{f.reasonClassSource === "oneri" ? " (öneri)" : ""}</span> : null}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </div>
                    <div>
                      <div className="mb-1 text-[10.5px] font-semibold text-[var(--ac-amber300)]">AI&apos;nın kaçırdıkları ({fb.totals.missed})</div>
                      <div className="max-h-44 overflow-y-auto rounded border border-[var(--t25)]">
                        <table className="w-full text-[10.5px]">
                          <tbody>
                            {fb.missed.length === 0 && <tr><td className="px-2 py-3 text-center text-[var(--sl500)]">Hekim henüz &quot;AI kaçırdı&quot; bulgusu eklemedi.</td></tr>}
                            {fb.missed.map((m, i) => (
                              <tr key={`${m.engine}${m.label}${i}`} className="hover:bg-[var(--t14)]">
                                <td className="border-b border-[var(--t18)] px-2 py-1">
                                  <div className="font-semibold text-[var(--sl200)]">{m.label}</div>
                                  <div className="text-[9.5px] text-[var(--sl500)]">{m.engine}{m.slice !== null ? ` · kesit ${m.slice}` : ""}</div>
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  </div>
                  <p className="text-[10px] leading-snug text-[var(--sl500)]">
                    {fb.note}
                    {fb.sample && <> Örneklem: {fb.sample.reportsApproved}/{fb.sample.reportsScanned} onaylı rapor.</>}
                    {fb.specificitySource && fb.specificitySource !== "yok" && <> Özgüllük kaynağı: {fb.specificitySource}.</>}
                  </p>
                </>
              )}
            </div>

            {/* Kalibrasyon (a-uncert): ısotonik eşleme + ECE + eşik önerisi + düşük güven kuyruğu. */}
            <div className={`${card} space-y-2`} data-testid="calibration">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <b className="text-xs text-[var(--sl200)]">Güven kalibrasyonu (ısotonik) ve incelenecek adaylar</b>
                <span className="text-[10.5px] text-[var(--sl500)]">
                  {fb?.calibration
                    ? `${fb.calibration.cases} etiketli bulgu · ${fb.calibration.ok ? `${fb.calibration.blocks.length} blok` : "eşleme yok"}`
                    : "yükleniyor…"}
                </span>
              </div>
              {fb?.calibration && (
                <>
                  <p className="text-[10.5px] leading-snug text-[var(--ac-amber300)]">
                    Üstteki eşleme farklı AI kaynaklarının kararlarını havuzlar; aşağıdaki kırılım motor/beyan edilen model
                    ve bulgu kategorisine göre aynı örneklemde hesaplanır. Sürüm ancak beyan edilen model metninde
                    (örn. ad@sürüm) yer alırsa ayrılır; ayrı sürüm alanı yoksa sürüm kırılımı uydurulmaz.
                    Sonuçlar aynı örneklemdeki hekim onayıyla ilgilidir, klinik doğruluk veya dış doğrulama değildir.
                    Bu değerlere göre klinik karar vermeyin.
                  </p>
                  {!fb.calibration.ok ? (
                    <p className="text-[10.5px] leading-snug text-[var(--ac-amber300)]">
                      {fb.calibration.reason} Skorlar <b>düzeltilmeden</b> gösterilir; ekrandaki yüzde kalibre olasılık değildir.
                    </p>
                  ) : (
                    <>
                      <div className="grid gap-2 sm:grid-cols-3">
                        <div className="rounded-lg border border-[var(--t25)] bg-[var(--t10)] px-3 py-2">
                          <div className="text-[10px] uppercase tracking-wide text-[var(--sl500)]">ECE (kalibrasyon hatası)</div>
                          <div className="font-mono text-lg font-bold text-[var(--sl100)]">{fb.calibration.ece === null ? "—" : fb.calibration.ece.toFixed(3)}</div>
                          <div className="text-[9.5px] leading-tight text-[var(--sl600)]">{fb.calibration.qualityNote}</div>
                        </div>
                        <div className="rounded-lg border border-[var(--t25)] bg-[var(--t10)] px-3 py-2">
                          <div className="text-[10px] uppercase tracking-wide text-[var(--sl500)]">Ortalama düzeltme</div>
                          <div className="font-mono text-lg font-bold text-[var(--sl100)]">{fb.calibration.meanShift === null ? "—" : `%${(fb.calibration.meanShift * 100).toFixed(1)}`}</div>
                          <div className="text-[9.5px] leading-tight text-[var(--sl600)]">|kalibre − ham| ortalaması: skoru ne kadar düzeltiyoruz</div>
                        </div>
                        <div className="rounded-lg border border-[var(--t25)] bg-[var(--t10)] px-3 py-2">
                          <div className="text-[10px] uppercase tracking-wide text-[var(--sl500)]">Önerilen eşik</div>
                          <div className="font-mono text-lg font-bold text-[var(--ac-cyan300)]">{fb.thresholds?.chosen ? fb.thresholds.chosen.threshold.toFixed(2) : "—"}</div>
                          <div className="text-[9.5px] leading-tight text-[var(--sl600)]">
                            {fb.thresholds?.chosen
                              ? `kesinlik %${Math.round(fb.thresholds.chosen.precision * 100)} · duyarlılık %${Math.round(fb.thresholds.chosen.recall * 100)}`
                              : fb.thresholds?.note ?? "yeterli veri yok"}
                          </div>
                        </div>
                      </div>
                      <div className="overflow-x-auto">
                        <table className="w-full text-[10.5px]">
                          <thead className="text-left text-[var(--sl500)]"><tr>{["Skor aralığı", "n", "Kalibre olasılık"].map((h) => <th key={h} className="border-b border-[var(--t25)] px-2 py-1 font-semibold">{h}</th>)}</tr></thead>
                          <tbody>
                            {fb.calibration.blocks.map((b, i) => (
                              <tr key={i}>
                                <td className="border-b border-[var(--t18)] px-2 py-1 font-mono">{b.lo === b.hi ? b.lo.toFixed(2) : `${b.lo.toFixed(2)}–${b.hi.toFixed(2)}`}</td>
                                <td className="border-b border-[var(--t18)] px-2 py-1 font-mono">{b.n}</td>
                                <td className="border-b border-[var(--t18)] px-2 py-1 font-mono">%{Math.round(b.p * 100)}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                      <p className="text-[10px] leading-snug text-[var(--sl500)]">
                        {fb.thresholds?.note} Isotonik eşleme <b>örneklem-içidir</b> (eğitim = ölçüm verisi): dış doğrulama değildir.
                        PAV tek blok üretirse eşleme reddedilir ve skor düzeltilmez; kısmi ters ilişkiler bloklarda birleştirilebilir.
                      </p>
                    </>
                  )}
                  <div>
                    <div className="mb-1 text-[10.5px] font-semibold text-[var(--sl300)]">
                      Model / bulgu kırılımı ({fb.calibrationGroups?.length ?? 0}) — yalnız raporlama; eşik/karar havuz eşlemeyi kullanır
                    </div>
                    {(fb.calibrationGroups ?? []).length === 0 ? (
                      <p className="text-[10px] leading-snug text-[var(--sl500)]">Kırılım için etiketli bulgu yok.</p>
                    ) : (
                      <div className="max-h-56 overflow-auto rounded border border-[var(--t25)]">
                        <table className="w-full text-[10.5px]">
                          <thead className="text-left text-[var(--sl500)]">
                            <tr>{["Motor / model", "Kategori", "Etiketli n", "ECE", "Kalite", "Eşleme", "Eşik önerisi"].map((h) => <th key={h} className="border-b border-[var(--t25)] px-2 py-1 font-semibold">{h}</th>)}</tr>
                          </thead>
                          <tbody>
                            {fb.calibrationGroups!.map((g, i) => (
                              <tr key={i} className="hover:bg-[var(--t14)]">
                                <td className="border-b border-[var(--t18)] px-2 py-1">
                                  <div className="font-semibold text-[var(--sl200)]">{g.model}</div>
                                  <div className="text-[9.5px] text-[var(--sl500)]">{g.engine}</div>
                                </td>
                                <td className="border-b border-[var(--t18)] px-2 py-1 text-[var(--sl300)]">{g.category}</td>
                                <td className="border-b border-[var(--t18)] px-2 py-1 font-mono text-[var(--sl300)]">{g.cases}</td>
                                <td className="border-b border-[var(--t18)] px-2 py-1 font-mono text-[var(--sl300)]">{g.calibration.ece === null ? "—" : g.calibration.ece.toFixed(3)}</td>
                                <td className="border-b border-[var(--t18)] px-2 py-1 text-[var(--sl300)]">{g.calibration.quality}</td>
                                <td className="border-b border-[var(--t18)] px-2 py-1 text-[var(--sl300)]">
                                  {g.calibration.ok
                                    ? `${g.calibration.blocks.length} blok`
                                    : <span title={g.calibration.reason}>eşleme yok</span>}
                                </td>
                                <td className="border-b border-[var(--t18)] px-2 py-1 font-mono text-[var(--sl300)]">
                                  {g.suggestedThreshold
                                    ? <span title={`kesinlik %${Math.round(g.suggestedThreshold.precision * 100)} · duyarlılık %${Math.round(g.suggestedThreshold.recall * 100)} · grup önerisi, raporlama amaçlı`}>{g.suggestedThreshold.threshold.toFixed(2)}</span>
                                    : "—"}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}
                    <p className="mt-1 text-[9.5px] leading-snug text-[var(--sl500)]">
                      30 etiketten az grupta eşleme ve ECE gösterilmez; gerekçe «Eşleme» hücresine işaretlenince görünür. Kırılım örneklem-içidir; grup eşik önerisi yalnız raporlamadır, havuz eşiği/kararı değiştirmez.
                    </p>
                  </div>
                  <div>
                    <div className="mb-1 text-[10.5px] font-semibold text-[var(--ac-amber300)]">
                      Hekim incelesin — geçmiş adaylar ({fb.lowConfidence?.length ?? 0}); bekleyen iş kuyruğu değildir
                    </div>
                    <div className="max-h-40 overflow-y-auto rounded border border-[var(--t25)]">
                      <table className="w-full text-[10.5px]">
                        <tbody>
                          {(fb.lowConfidence ?? []).length === 0 && <tr><td className="px-2 py-3 text-center text-[var(--sl500)]">İncelenecek aday yok (yeterli skorlu aday ya da kalibrasyon bekleniyor).</td></tr>}
                          {(fb.lowConfidence ?? []).map((r, i) => (
                            <tr key={i} className="hover:bg-[var(--t14)]">
                              <td className="border-b border-[var(--t18)] px-2 py-1">
                                <div className="font-semibold text-[var(--sl200)]">{r.label}</div>
                                <div className="text-[9.5px] text-[var(--sl500)]">
                                  {r.engine} · {r.category}
                                  {r.slice !== null ? ` · kesit ${r.slice}` : ""}
                                  {" · "}ham %{Math.round(r.raw * 100)} → kalibre %{Math.round(r.calibrated * 100)}
                                </div>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                </>
              )}
            </div>

            {/* AI uyuşmazlık uyarısı banner'ı (src/lib/disagreementAlert.ts) */}
            {perf?.disagreement?.alert && perf.disagreement.alert.total > 0 && (
              <div role="alert" className="rounded-lg border border-rose-500/50 bg-rose-500/10 p-3" data-testid="ai-disagreement-alert">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <b className="text-xs font-black text-[var(--ac-rose300)]">⚠ {perf.disagreement.alert.total} kategoride AI↔hekim uyuşmazlığı eşiği (%{Math.round(perf.disagreement.alert.threshold * 100)} / ≥{perf.disagreement.alert.minDecided} karar) aşıldı</b>
                  <span className="text-[10.5px] font-mono text-[var(--ac-rose200)]/80">{perf.disagreement.alert.sent > 0 ? `${perf.disagreement.alert.sent} bildirim kanallara gönderildi` : "yeni eşik aşımı yok (mevcut uyarılar görüldü)"}</span>
                </div>
                <div className="mt-1.5 flex flex-wrap gap-x-3 gap-y-0.5 text-[10.5px] text-[var(--ac-rose200)]/90">
                  {perf.disagreement.alert.reasonClasses.map((d) => <span key={d.cls}>{d.label}: <b>{d.count}</b></span>)}
                </div>
                <p className="mt-1 text-[9.5px] leading-snug text-[var(--ac-rose200)]/60">Gerekçe sınıflandırması kural tabanlıdır (LLM yok). Modelin yeniden eğitilmesi kurumun model sahibi sürecindedir; bu uyarı modeli değiştirmez. Ayrıntı: Yönetim → AI ve denetim kaydı «ai.disagreement_alert».</p>
              </div>
            )}
            {perf?.disagreement?.alertError && (
              <div role="status" className="rounded-lg border border-amber-500/40 bg-amber-500/10 p-2 text-[10.5px] text-[var(--ac-amber200)]">AI uyuşmazlık uyarısı üretilemedi: {perf.disagreement.alertError}</div>
            )}

            {/* AI önerisi ↔ hekim kararı uyuşmazlığı (src/lib/aiDisagreement.ts) */}
            <div className={`${card} space-y-2`}>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <b className="text-xs text-[var(--sl200)]">AI önerisi ↔ hekim kararı uyuşmazlığı</b>
                <span className="text-[10.5px] text-[var(--sl500)]">
                  {perf?.disagreement
                    ? `${perf.disagreement.tally.decided} karar · ${perf.disagreement.tally.rejected} ret · ${perf.disagreement.tally.edited} düzenleme · uyuşmazlık ${perf.disagreement.tally.rate === null ? "—" : `%${Math.round(perf.disagreement.tally.rate * 100)}`} · ${perf.disagreement.tally.withReason} gerekçe`
                    : "veri yok"}
                </span>
              </div>
              <p className="text-[10.5px] leading-snug text-[var(--sl500)]">
                Uyuşmazlık = hekimin reddettiği veya düzenlediği bulgu. Bu oran klinik doğruluk (duyarlılık/özgüllük) değildir; yalnız hekim kararlarına dayanır.
              </p>
              <div className="overflow-x-auto">
                <table className="w-full text-[11px]">
                  <thead className="text-left text-[var(--sl500)]"><tr>{["Motor", "Kategori", "Karar", "Ret", "Düzenleme", "Uyuşmazlık"].map((h) => <th key={h} className="border-b border-[var(--t25)] px-3 py-2 font-semibold">{h}</th>)}</tr></thead>
                  <tbody>
                    {(perf?.disagreement?.categories ?? []).length === 0 && <tr><td colSpan={6} className="px-3 py-4 text-center text-[var(--sl500)]">Henüz karar verilmiş bulgu yok. Raporda bulguları Onayla/Reddet/Düzenlendi olarak işaretleyin.</td></tr>}
                    {(perf?.disagreement?.categories ?? []).map((c) => (
                      <tr key={`${c.engine}|${c.category}`} className="hover:bg-[var(--t14)]">
                        <td className="border-b border-[var(--t18)] px-3 py-2 font-mono text-[var(--ac-cyan300)]">{c.engine}</td>
                        <td className="border-b border-[var(--t18)] px-3 py-2">{c.category}</td>
                        <td className="border-b border-[var(--t18)] px-3 py-2">{c.decided}</td>
                        <td className="border-b border-[var(--t18)] px-3 py-2 text-[var(--ac-rose300)]">{c.rejected}</td>
                        <td className="border-b border-[var(--t18)] px-3 py-2 text-[var(--ac-amber300)]">{c.edited}</td>
                        <td className={`border-b border-[var(--t18)] px-3 py-2 font-bold ${(c.disagreementRate ?? 0) >= 0.5 ? "text-[var(--ac-rose300)]" : "text-[var(--sl200)]"}`}>{c.disagreementRate === null ? "—" : `%${Math.round(c.disagreementRate * 100)}`}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {(perf?.disagreement?.alert?.reasonClasses?.length ?? 0) > 0 && (
                <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[10.5px] text-[var(--sl400)]">
                  <span className="font-semibold text-[var(--sl300)]">Gerekçe sınıfları (model geri besleme özeti; hekim seçimi öncelikli, yoksa kural önerisi):</span>
                  {perf!.disagreement!.alert!.reasonClasses.map((d) => <span key={d.cls}>{d.label}: <b className="text-[var(--sl200)]">{d.count}</b></span>)}
                </div>
              )}
              {(perf?.disagreement?.reasons ?? []).length > 0 && (
                <div className="space-y-1">
                  <b className="text-[11px] text-[var(--sl300)]">Hekim gerekçeleri (en çok 20)</b>
                  <ul className="space-y-0.5 text-[10.5px] leading-snug text-[var(--sl400)]">
                    {(perf?.disagreement?.reasons ?? []).map((x, i) => (
                      <li key={`${x.category}-${i}`}>
                        <span className="font-mono text-[var(--sl500)]">{x.engine}</span> · <span className="text-[var(--sl300)]">{x.category}</span> ·{" "}
                        <span className={x.status === "reddedildi" ? "text-[var(--ac-rose300)]" : "text-[var(--ac-amber300)]"}>{x.status === "reddedildi" ? "ret" : "düzenleme"}</span>{" "}
                        — <b className="text-[var(--sl300)]">{x.label}</b>: {x.reason}
                        {x.cls && isReasonClass(x.cls) ? <span className="text-[var(--sl500)]"> · {REASON_CLASS_LABEL[x.cls]}{x.clsSource === "oneri" ? " (öneri)" : ""}</span> : null}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              <div className="flex flex-wrap items-center gap-2 border-t border-[var(--t25)] pt-2">
                <button type="button" onClick={() => void downloadFeedbackPackage()} className="cursor-pointer rounded border border-cyan-400/40 px-2 py-1 text-[10.5px] font-bold text-[var(--ac-cyan300)] hover:bg-cyan-400/10">
                  ⬇ Model sahibi paketi (JSON)
                </button>
                <button type="button" onClick={() => void copyFeedbackSummary()} className="cursor-pointer rounded border border-[var(--t30)] px-2 py-1 text-[10.5px] font-bold text-[var(--sl300)] hover:bg-[var(--t10)]">
                  Özeti kopyala
                </button>
                <span className="text-[10px] text-[var(--sl500)]">sınıflı gerekçe özeti + kalibrasyon; üretim denetime yazılır</span>
                {fbPkgMsg && <span role="status" className="text-[10.5px] text-[var(--ac-cyan300)]">{fbPkgMsg}</span>}
              </div>
            </div>
          </div>
        )}

        {tab === "ai" && (
          <div className="mt-4 space-y-3">
            {/* t-validation: alt grup yanlılık denetimi (referans + çoklu karşılaştırma). */}
            <BiasAuditPanel />
            {/* a-modelops: vaka karışımı standardizasyonu hesaplayıcısı. */}
            <StandardizationPanel />
            {/* t-validation: sürüm bazlı eşik izleme — değerlendirme geçmişi üzerinden. */}
            <div className={`${card} space-y-1.5`} data-testid="model-thresholds">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <b className="text-xs text-[var(--sl200)]">Sürüm bazlı performans eşiği izleme</b>
                <span className="text-[10.5px] text-[var(--sl500)]">
                  {thresholds ? `${thresholds.rows.length} sürüm` : "yüklenmedi"}
                </span>
              </div>
              <p className="text-[10.5px] leading-relaxed text-[var(--sl500)]">
                Değerlendirme geçmişi (`/api/ai/evaluate`) her sürüm için saklanır; kurum eşiği tanımlıysa değerler eşiğe
                göre işaretlenir ve <b>önceki sürüme göre kötüleşme</b> uyarı üretir. Eşik yoksa yalnız değerler yazılır —
                «geçti» denmez. n&lt;30 ise hüküm verilmez.
              </p>
              <div className="flex flex-wrap items-center gap-2">
                <button className={`${btn} border border-cyan-400/40 text-[var(--ac-cyan300)] hover:bg-cyan-400/10 disabled:opacity-40`} disabled={thrBusy || !(registry?.entries?.length)} onClick={() => void loadThresholds()} title="Kayıt defterindeki ilk model için sürüm tablosunu okur">
                  📈 Sürüm izlemeyi yükle
                </button>
                <span className="text-[10px] text-[var(--sl500)]">eşik bir uyarıdır; sürümü otomatik durdurmaz</span>
              </div>
              {thrMsg && <p className="text-[10.5px] leading-relaxed text-[var(--ac-amber300)]">{thrMsg}</p>}
              {thresholds && (
                <>
                  <p className="text-[10.5px] leading-relaxed text-[var(--sl300)]">{thresholds.summary}</p>
                  {thresholds.rows.length > 0 && (
                    <div className="max-h-40 overflow-auto rounded border border-[var(--t25)]">
                      <table className="w-full text-[10.5px]">
                        <thead className="bg-[var(--t06)] text-left text-[var(--sl500)]">
                          <tr>{["Sürüm", "Zaman", "n", "Durum", "Metrikler"].map((h) => <th key={h} className="border-b border-[var(--t25)] px-2 py-1 font-semibold">{h}</th>)}</tr>
                        </thead>
                        <tbody>
                          {thresholds.rows.map((r) => (
                            <tr key={r.modelVersion} className="hover:bg-[var(--t14)]">
                              <td className="border-b border-[var(--t18)] px-2 py-1 font-mono">{r.modelVersion}</td>
                              <td className="border-b border-[var(--t18)] px-2 py-1">{r.latestAt.slice(0, 10)}</td>
                              <td className="border-b border-[var(--t18)] px-2 py-1">{r.n}</td>
                              <td className={`border-b border-[var(--t18)] px-2 py-1 font-semibold ${r.overall === "altinda" ? "text-[var(--ac-rose300)]" : r.overall === "gecerli" ? "text-[var(--ac-emerald300)]" : "text-[var(--ac-amber300)]"}`}>{r.overall}</td>
                              <td className="border-b border-[var(--t18)] px-2 py-1 text-[10px] text-[var(--sl400)]">
                                {r.metrics.map((m) => `${m.label}: ${m.value === null ? "—" : m.value}${m.threshold !== null ? ` (eşik ${m.threshold})` : ""} · ${m.status}`).join(" · ") || "metrik yok"}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                  {thresholds.rows.some((r) => r.warnings.length > 0) && (
                    <ul className="rounded border border-amber-400/40 bg-amber-400/10 px-2 py-1 text-[10.5px] text-[var(--ac-amber200)]">
                      {thresholds.rows.flatMap((r) => r.warnings.map((w) => <li key={`${r.modelVersion}:${w}`}>• [{r.modelVersion}] {w}</li>)).slice(0, 6)}
                    </ul>
                  )}
                  {thresholds.standardized && (
                    <div className="space-y-1.5" data-testid="model-standardized">
                      <b className="text-[11px] text-[var(--sl200)]">Vaka karışımı standardizasyonu (değerlendirme geçmişinden)</b>
                      {(["sensitivity", "specificity"] as const).map((key) => {
                        const rep = thresholds.standardized![key];
                        const pct = (v: number | null) => (v === null ? "—" : `%${(v * 100).toFixed(1)}`);
                        return (
                          <div key={key} className="space-y-1">
                            <div className="text-[10.5px] font-semibold text-[var(--sl300)]">{key === "sensitivity" ? "Duyarlılık (@0,5)" : "Özgüllük (@0,5)"} — havuzlanmış ağırlıklar</div>
                            <div className="overflow-auto rounded border border-[var(--t25)]">
                              <table className="w-full text-[10.5px]">
                                <thead className="bg-[var(--t06)] text-left text-[var(--sl500)]">
                                  <tr>{["Sürüm", "Ham", "Standardize", "Not"].map((h) => <th key={h} className="border-b border-[var(--t25)] px-2 py-1 font-semibold">{h}</th>)}</tr>
                                </thead>
                                <tbody>
                                  {rep.results.map((r) => (
                                    <tr key={`${key}:${r.version}`}>
                                      <td className="border-b border-[var(--t18)] px-2 py-1 font-mono">{r.version}</td>
                                      <td className="border-b border-[var(--t18)] px-2 py-1">{pct(r.crude)}</td>
                                      <td className="border-b border-[var(--t18)] px-2 py-1 font-semibold text-[var(--ac-cyan300)]">{pct(r.standardized)}</td>
                                      <td className="border-b border-[var(--t18)] px-2 py-1 text-[10px] text-[var(--sl400)]">{r.standardized !== null ? "—" : (r.reason ?? "hesaplanamadı")}</td>
                                    </tr>
                                  ))}
                                </tbody>
                              </table>
                            </div>
                            <p className="text-[10px] leading-snug text-[var(--sl400)]">{rep.summary}</p>
                          </div>
                        );
                      })}
                      {thresholds.standardizedNote && <p className="text-[10px] leading-snug text-[var(--sl500)]">{thresholds.standardizedNote}</p>}
                    </div>
                  )}
                  <p className="text-[10px] leading-snug text-[var(--sl500)]">{thresholds.honest}</p>
                </>
              )}
            </div>
            <div className={`${card} space-y-2`}>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <b className="text-xs text-[var(--sl200)]">Model kayıt defteri</b>
                <span className="text-[10.5px] text-[var(--sl500)]">
                  {registry ? `aday ${registry.summary.aday ?? 0} · aktif ${registry.summary.aktif ?? 0} · emekli ${registry.summary.emekli ?? 0}` : "yükleniyor…"}
                </span>
              </div>
              {(registry?.issues ?? []).length > 0 && (
                <ul className="rounded border border-amber-400/40 bg-amber-400/10 px-2 py-1 text-[10.5px] text-[var(--ac-amber200)]">
                  {(registry?.issues ?? []).slice(0, 5).map((i) => <li key={i}>• {i}</li>)}
                </ul>
              )}
              <div className="overflow-x-auto">
                <table className="w-full text-[11.5px]">
                  <thead className="text-left text-[var(--sl500)]"><tr>{["Model", "Sürüm", "Modalite", "Görev", "Kapsam", "Aşama", "Trafik", "Parmak izi", "Güncelleme"].map((h) => <th key={h} className="border-b border-[var(--t25)] px-2 py-1.5 font-semibold">{h}</th>)}</tr></thead>
                  <tbody>
                    {(registry?.entries ?? []).length === 0 && <tr><td colSpan={9} className="px-2 py-4 text-center text-[var(--sl500)]">Henüz model kaydı yok. Aşağıdaki formla ilk sürümü ekleyin.</td></tr>}
                    {(registry?.entries ?? []).map((r) => (
                      <tr key={`${r.name}@${r.version}`} className="hover:bg-[var(--t14)]">
                        <td className="border-b border-[var(--t18)] px-2 py-1.5 font-mono text-[var(--ac-cyan300)]">{r.name}</td>
                        <td className="border-b border-[var(--t18)] px-2 py-1.5">{r.version}</td>
                        <td className="border-b border-[var(--t18)] px-2 py-1.5">{r.modality || "—"}</td>
                        <td className="border-b border-[var(--t18)] px-2 py-1.5">{r.task || "—"}</td>
                        <td className="border-b border-[var(--t18)] px-2 py-1.5" data-testid="registry-scope" title={r.org ? "Kurum kopyası — platform kaydını gölgeler" : "Platform geneli kayıt"}>
                          {r.org
                            ? <span className="rounded bg-cyan-400/15 px-1.5 py-0.5 font-mono text-[10px] font-bold text-[var(--ac-cyan200)]">{r.org}</span>
                            : <span className="text-[10px] text-[var(--sl500)]">platform</span>}
                        </td>
                        <td className={`border-b border-[var(--t18)] px-2 py-1.5 font-bold ${r.stage === "aktif" ? "text-[var(--ac-emerald300)]" : r.stage === "emekli" ? "text-[var(--sl500)]" : "text-[var(--ac-amber300)]"}`}>{r.stage}</td>
                        <td className="border-b border-[var(--t18)] px-2 py-1.5">%{r.trafficPercent}</td>
                        <td className="max-w-[140px] truncate border-b border-[var(--t18)] px-2 py-1.5 font-mono text-[10px] text-[var(--sl500)]" title={r.fingerprint}>{r.fingerprint || "—"}</td>
                        <td className="border-b border-[var(--t18)] px-2 py-1.5 text-[10px] text-[var(--sl500)]">{r.updatedAt ? new Date(r.updatedAt).toLocaleString("tr-TR") : "—"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <div className="grid gap-1.5 md:grid-cols-6">
                <input aria-label="Model adı" className={input} placeholder="model adı" value={regForm.name} onChange={(e) => setRegForm((f) => ({ ...f, name: e.target.value }))} />
                <input aria-label="Model sürümü" className={input} placeholder="sürüm" value={regForm.version} onChange={(e) => setRegForm((f) => ({ ...f, version: e.target.value }))} />
                <input aria-label="Modalite (ör. CT)" className={input} placeholder="modalite (CT)" value={regForm.modality} onChange={(e) => setRegForm((f) => ({ ...f, modality: e.target.value }))} />
                <input aria-label="Model görevi (ör. cv-heuristic)" className={input} placeholder="görev (cv-heuristic)" value={regForm.task} onChange={(e) => setRegForm((f) => ({ ...f, task: e.target.value }))} />
                <select aria-label="Model aşaması" className={input} value={regForm.stage} onChange={(e) => setRegForm((f) => ({ ...f, stage: e.target.value as RegistryRow["stage"] }))}>
                  {["aday", "aktif", "emekli"].map((st) => <option key={st} value={st}>{st}</option>)}
                </select>
                <div className="flex items-center gap-1">
                  <input aria-label="Trafik payı (%)" className={`${input} w-full`} placeholder="trafik %" value={regForm.trafficPercent} onChange={(e) => setRegForm((f) => ({ ...f, trafficPercent: e.target.value }))} />
                  <button disabled={regBusy || !regForm.name.trim() || !regForm.version.trim()} onClick={() => void saveModel()} className={`${btn} shrink-0 bg-cyan-400/15 text-[var(--ac-cyan200)] ring-1 ring-cyan-400/40 disabled:opacity-40`}>Kaydet</button>
                </div>
              </div>
              <input
                aria-label="Değişiklik gerekçesi (en az 10 karakter)"
                className={input}
                placeholder="Gerekçe (aşama/trafik değişikliğinde zorunlu, en az 10 karakter)"
                value={regForm.reason}
                onChange={(e) => setRegForm((f) => ({ ...f, reason: e.target.value }))}
              />
              <input
                aria-label="Kurum kalite dosyası referansı"
                data-testid="model-quality-ref-input"
                className={input}
                placeholder="Kurum kalite dosyası referansı (aşama/trafik değişikliğinde zorunlu, örn. QF-2026-014 Rev C)"
                value={regForm.qualityRef}
                onChange={(e) => setRegForm((f) => ({ ...f, qualityRef: e.target.value }))}
              />
              <div className="text-[10px] leading-relaxed text-[var(--sl500)]">
                Aşama veya trafik payı değişikliği <b>ikinci bir yöneticinin onayını</b> gerektirir (dört göz): kaydet düğmesi onay talebi açar, değişiklik onayla birlikte uygulanır. Talep <b>kurum kalite dosyası referansınızla</b> açılır; referans talep/karar/uygulama denetim kayıtlarına birlikte yazılır. Not/modalite/görev düzeltmeleri doğrudan kaydedilir; kurum <code>MODEL_CHANGE_APPROVAL=serbest</code> ile kuralı kapatabilir. Acil geri alma muaftır (denetime kim/ne zaman/neden yazılır).
                Aynı ad + sürüm üzerine yazılır; aşama değişiklikleri denetim izine ({`model.activate`} / {`model.register`}) yazılır.
                <b>Kapsam:</b> kurum etiketi taşıyan satır <b>sizin kopyanızdır</b> ve aynı ad+sürümdeki platform kaydını gölgeler; «platform» satırları buradan değişmez — değişikliğiniz kopya olarak yazılır, her kurum kendi kopyasıyla çalışır. Atama ve koşu izleri de kurum bağlamındadır.
                A/B ataması tohum (ör. çalışma UID&apos;si) ile deterministiktir; aynı çalışma her zaman aynı modele düşer.
                Atama artık <b>gerçek çıkarım isteğine</b> bağlıdır: <code>/api/analyze</code> görev anahtarıyla (varsayılan: motor adı; istemci <code>aiTask</code> ile açıkça verebilir) kayıt defterinden sürüm seçer ve yanıtta <code>serving</code> alanıyla döner.
                Aynı görevde iki aktif sürüm varsa kanarya izi oluşur; otomatik geri alma yalnız kötüleşen kanaryayı geri alır.
              </div>
            </div>

            <div className={`${card} space-y-2`} data-testid="model-approvals">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <b className="text-xs text-[var(--sl200)]">Model değişikliği onay talepleri (dört göz)</b>
                <span className="text-[10.5px] text-[var(--sl500)]">
                  {appr ? `politika: ${appr.policy} · bekleyen ${appr.pending} · süre ${appr.ttlHours} sa${appr.missingQualityRef ? ` · referanssız bekleyen ${appr.missingQualityRef}` : ""}` : "yükleniyor…"}
                </span>
              </div>
              {appr && appr.policy === "serbest" && (
                <p className="rounded border border-amber-400/40 bg-amber-400/10 px-2 py-1 text-[10.5px] text-[var(--ac-amber200)]">
                  Dört göz kuralı <b>kapalı</b> (<code>MODEL_CHANGE_APPROVAL=serbest</code>): yönetici tek başına aşama/trafik değiştirebilir.
                  Üretimde <code>zorunlu</code> önerilir.
                </p>
              )}
              {(appr?.requests ?? []).length === 0 && <p className="text-[10.5px] text-[var(--sl500)]">Onay talebi yok.</p>}
              {(appr?.requests ?? []).slice(0, 8).map((r) => (
                <div key={r.id} className="rounded-lg border border-[var(--t25)] bg-[var(--t08)] px-2.5 py-2">
                  <div className="flex flex-wrap items-center gap-2 text-[11px]">
                    <span className="font-mono text-[var(--ac-cyan300)]">#{r.id}</span>
                    <b className="text-[var(--sl200)]">{r.name}@{r.version}</b>
                    <span className="text-[var(--sl400)]">{r.fromStage}/%{r.fromTraffic} → <b className={r.status === "onaylandi" || r.status === "uygulandi" ? "text-[var(--ac-emerald300)]" : "text-[var(--ac-amber300)]"}>{r.toStage}/%{r.toTraffic}</b></span>
                    <span className={`rounded px-1.5 py-0.5 text-[10px] font-bold ${r.status === "bekliyor" ? "bg-amber-400/15 text-[var(--ac-amber200)]" : r.status === "reddedildi" ? "bg-rose-400/15 text-[var(--ac-rose300)]" : r.status === "suresi-doldu" ? "bg-[var(--sl400)]/15 text-[var(--sl400)]" : "bg-emerald-400/15 text-[var(--ac-emerald300)]"}`}>{r.status}</span>
                    {r.expiringSoon && <span className="text-[10px] text-[var(--ac-amber300)]">⏳ süre doluyor</span>}
                    <span className="ml-auto text-[10px] text-[var(--sl500)]">isteyen: {r.requestedByName} · {new Date(r.createdAt).toLocaleString("tr-TR")}</span>
                  </div>
                  <p className="mt-1 text-[10.5px] leading-relaxed text-[var(--sl400)]">{r.reason}</p>
                  <p className="mt-1 text-[10px]" data-testid="model-quality-ref">
                    {r.qualityRef
                      ? <span className="text-[var(--sl500)]">Kalite dosyası: <span className="font-mono text-[var(--sl300)]">{r.qualityRef}</span></span>
                      : <span className="text-[var(--ac-amber300)]">Kalite dosyası referansı yok (alan eklenmeden önce açılmış talep) — bağ kurulmadan uygulanamaz.</span>}
                  </p>
                  {r.approvals.length > 0 && (
                    <p className="mt-1 text-[10px] text-[var(--sl500)]">
                      {r.approvals.map((a) => `${a.decision === "onay" ? "✓" : "✗"} ${a.byName} (${new Date(a.at).toLocaleString("tr-TR")})`).join(" · ")}
                    </p>
                  )}
                  {r.status === "bekliyor" && (
                    r.canDecide ? (
                      <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                        {!r.qualityRef && (
                          <input
                            aria-label={`Talep ${r.id} için kalite dosyası referansı`}
                            className={`${input} w-56`}
                            placeholder="kalite dosyası referansı (onayla bağlanır)"
                            value={apprRefs[r.id] ?? ""}
                            onChange={(e) => setApprRefs((m) => ({ ...m, [r.id]: e.target.value }))}
                          />
                        )}
                        <button disabled={apprBusy === r.id} onClick={() => void decideApproval(r, "onay")} className={`${btn} border border-emerald-400/40 text-[var(--ac-emerald300)] hover:bg-emerald-400/10 disabled:opacity-40`}>✓ Onayla ve uygula</button>
                        <button disabled={apprBusy === r.id} onClick={() => void decideApproval(r, "ret")} className={`${btn} border border-rose-400/40 text-[var(--ac-rose300)] hover:bg-rose-400/10 disabled:opacity-40`}>✗ Reddet</button>
                      </div>
                    ) : (
                      <p className="mt-1 text-[10px] text-[var(--ac-amber300)]">Sen talep ettin: dört göz kuralı gereği onayı <b>başka bir yönetici</b> vermeli.</p>
                    )
                  )}
                </div>
              ))}
              <p className="text-[10px] leading-relaxed text-[var(--sl500)]">
                Onayla birlikte kayıt defteri talep anındaki durumdaysa değişiklik uygulanır; bu arada değişmişse uygulanmaz (yeniden talep gerekir).
                Süresi geçen talep karara kapalıdır. Her talep/karar denetim zincirine kalite dosyası referansıyla birlikte yazılır; referanssız (eski) talep, karar anında referans verilerek bağlanmadan uygulanamaz.
              </p>
            </div>

            <div className={`${card} space-y-2`} data-testid="canary-check">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <b className="text-xs text-[var(--sl200)]">Kanarya değerlendirmesi</b>
                <span className="text-[10.5px] text-[var(--sl500)]">hekim onay sayıları → terfi / bekle / geri-al</span>
              </div>
              <div className="grid gap-1.5 md:grid-cols-7">
                <input aria-label="Bazal n" className={input} placeholder="bazal n" value={canaryForm.bN} onChange={(e) => setCanaryForm((f) => ({ ...f, bN: e.target.value }))} />
                <input aria-label="Bazal onay" className={input} placeholder="bazal onay" value={canaryForm.bOk} onChange={(e) => setCanaryForm((f) => ({ ...f, bOk: e.target.value }))} />
                <input aria-label="Bazal ECE" className={input} placeholder="ECE (isteğe bağlı)" value={canaryForm.bEce} onChange={(e) => setCanaryForm((f) => ({ ...f, bEce: e.target.value }))} />
                <input aria-label="Kanarya n" className={input} placeholder="kanarya n" value={canaryForm.cN} onChange={(e) => setCanaryForm((f) => ({ ...f, cN: e.target.value }))} />
                <input aria-label="Kanarya onay" className={input} placeholder="kanarya onay" value={canaryForm.cOk} onChange={(e) => setCanaryForm((f) => ({ ...f, cOk: e.target.value }))} />
                <input aria-label="Kanarya ECE" className={input} placeholder="ECE (isteğe bağlı)" value={canaryForm.cEce} onChange={(e) => setCanaryForm((f) => ({ ...f, cEce: e.target.value }))} />
                <button disabled={canaryBusy} onClick={() => void checkCanary()} className={`${btn} bg-violet-400/15 text-[var(--ac-violet200)] ring-1 ring-violet-400/40 disabled:opacity-40`}>Değerlendir</button>
              </div>
              {canary && (
                <div className={`rounded border px-2 py-1.5 text-[11px] leading-relaxed ${canary.decision === "geri-al" ? "border-rose-400/40 bg-rose-400/10" : canary.decision === "terfi" ? "border-emerald-400/40 bg-emerald-400/10" : "border-[var(--t32)] bg-[var(--t08)]"}`}>
                  <div className="font-bold">
                    Karar: {canary.decision === "geri-al" ? "GERİ AL" : canary.decision === "terfi" ? "TERFİ" : "BEKLE"}
                    {canary.ci95 && <> · fark {canary.delta !== null ? `${(canary.delta * 100).toFixed(1)} puan` : "—"} (%95 GA {(canary.ci95.lo * 100).toFixed(1)}…{(canary.ci95.hi * 100).toFixed(1)})</>}
                  </div>
                  <ul className="mt-1 list-disc pl-4 text-[10.5px] text-[var(--sl400)]">{canary.reasons.map((r) => <li key={r}>{r}</li>)}</ul>
                  <div className="mt-0.5 text-[10px] text-[var(--sl500)]">{canary.note}</div>
                </div>
              )}
              <div className="text-[10px] leading-relaxed text-[var(--sl500)]">
                Oranlar hekimin AI önerisini onaylamasına dayanır (klinik doğruluk değildir). Karar trafiği <b>değiştirmez</b>; kayıt defterindeki aşama/trafik insan onayıyla güncellenir ve denetime {"model.canary_check"} yazılır.
              </div>
            </div>

            <div className={`${card} space-y-2`} data-testid="model-serving">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <b className="text-xs text-[var(--sl200)]">Hizmet veren model · çıkarım izi</b>
                <span className="text-[10.5px] text-[var(--sl500)]">atama /api/analyze içinde, tohum = çalışma UID&apos;si</span>
              </div>
              {(registry?.runs ?? []).length === 0 ? (
                <div className="text-[11px] text-[var(--sl500)]">
                  Henüz koşu kaydı yok. Kayıt yalnız <b>sunucu analizinde</b> ve çalışma UID&apos;siyle yazılır; tarayıcı-içi (statik) demo sunucu kayıt defterini kullanmaz.
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-[11px]">
                    <thead className="text-left text-[var(--sl500)]"><tr>{["Görev", "Model", "Kova", "Motor", "Çalışma", "Zaman"].map((h) => <th key={h} className="border-b border-[var(--t25)] px-2 py-1 font-semibold">{h}</th>)}</tr></thead>
                    <tbody>
                      {(registry?.runs ?? []).map((r) => (
                        <tr key={r.id}>
                          <td className="border-b border-[var(--t18)] px-2 py-1">{r.task || "—"}</td>
                          <td className="border-b border-[var(--t18)] px-2 py-1 font-mono text-[var(--ac-cyan300)]">{r.model}</td>
                          <td className="border-b border-[var(--t18)] px-2 py-1">{r.bucket}</td>
                          <td className="border-b border-[var(--t18)] px-2 py-1 text-[var(--sl400)]">{r.engine || "—"}</td>
                          <td className="border-b border-[var(--t18)] px-2 py-1 font-mono text-[10px] text-[var(--sl500)]">{r.studyUidShort || "—"}</td>
                          <td className="border-b border-[var(--t18)] px-2 py-1 text-[10px] text-[var(--sl500)]">{new Date(r.at).toLocaleString("tr-TR")}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
              <div className="flex flex-wrap items-center gap-2 border-t border-[var(--t18)] pt-2">
                <b className="text-[11px] text-[var(--sl300)]">Otomatik geri alma</b>
                <button disabled={rbBusy} onClick={() => void runAutoRollback(false)} className={`${btn} bg-[var(--t10)] text-[var(--sl200)] ring-1 ring-[var(--t32)] disabled:opacity-40`}>Kuru değerlendir</button>
                <button disabled={rbBusy || (rb?.results ?? []).every((r) => r.decision !== "geri-al")} onClick={() => void runAutoRollback(true)} className={`${btn} bg-rose-500/15 text-[var(--ac-rose200)] ring-1 ring-rose-400/40 disabled:opacity-40`}>Geri almayı uygula</button>
                <span className="text-[10px] text-[var(--sl500)]">Uygulama yalnız <b>geri-al</b> kararını işler (trafik 0, aşama aday); terfi insan kararıdır.</span>
              </div>
              {rb && (
                <div className="space-y-1 rounded border border-[var(--t32)] bg-[var(--t08)] px-2 py-1.5 text-[10.5px] text-[var(--sl300)]">
                  {(rb.results ?? []).length === 0 && <div>{rb.note ?? "Değerlendirilecek görev yok."}</div>}
                  {(rb.results ?? []).map((r) => (
                    <div key={r.task}>
                      <span className="font-mono text-[var(--sl400)]">{r.task}</span> ·{" "}
                      bazal {r.baseline.name}@{r.baseline.version} {r.baseline.n ? `%${(100 * r.baseline.approved / r.baseline.n).toFixed(1)} (n=${r.baseline.n})` : "n=0"} ·{" "}
                      kanarya {r.canary.name}@{r.canary.version} {r.canary.n ? `%${(100 * r.canary.approved / r.canary.n).toFixed(1)} (n=${r.canary.n})` : "n=0"} →{" "}
                      <b className={r.decision === "geri-al" ? "text-[var(--ac-rose300)]" : "text-[var(--sl200)]"}>{r.decision ?? "—"}</b>
                      {r.decision === "geri-al" && (r.applied ? <span className="ml-1 text-[var(--ac-rose300)]">(uygulandı)</span> : r.dryRun ? <span className="ml-1 text-[var(--sl500)]">(kuru — kayıt değişmedi)</span> : null)}
                      <div className="text-[10px] text-[var(--sl500)]">{r.reasons.slice(0, 2).join(" ") || r.note}</div>
                    </div>
                  ))}
                  {rb.note && <div className="text-[10px] text-[var(--sl500)]">{rb.note}</div>}
                </div>
              )}
              <div className="text-[10px] leading-relaxed text-[var(--sl500)]">
                Onay = çalışmanın <b>son raporu</b> `onaylandi`; raporu olmayan koşu onaysız sayılır. Onay oranı klinik doğruluk değildir, vaka karışımı düzeltmesi yoktur ve karar n&lt;{rb?.policy?.minCanaryN ?? 50} örnekte verilmez. Kayıt defteri ve bu uç <b>platform geneli</b>dir (kurum bazlı değil).
              </div>
            </div>
          </div>
        )}

        {tab === "stats" && (
          <div className="mt-4 space-y-3">
            <div className="rounded-lg border border-cyan-400/25 bg-cyan-400/5 p-3 text-xs text-[var(--ac-cyan200)]">{statsNote}</div>
            <div className={`${card} space-y-2`}>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <b className="text-xs text-[var(--sl200)]">Haftalık TAT trendi</b>
                <div className="flex items-center gap-1 text-[11px] text-[var(--sl400)]">
                  <span>Hedef (saat)</span>
                  <input value={targetHours} onChange={(e) => setTargetHours(e.target.value)} className={`${input} w-16`} aria-label="Hedef TAT (saat)" />
                  <select value={trendModality} onChange={(e) => setTrendModality(e.target.value)} aria-label="Modalite süzgeci" className={`${input} w-24`}>
                    <option value="">tümü</option>
                    {Object.keys(stats?.byModality ?? {}).sort().map((m) => <option key={m} value={m}>{m}</option>)}
                  </select>
                  <button onClick={() => void loadStats(targetHours, trendModality)} className={`${btn} bg-cyan-400/15 text-[var(--ac-cyan200)] ring-1 ring-cyan-400/40`}>Uygula</button>
                  {tatTargetState && (
                    <span className={`ml-2 rounded px-1.5 py-0.5 text-[10px] font-black ${tatTargetState.status === "hedef-icinde" ? "bg-emerald-500/20 text-[var(--ac-emerald200)]" : tatTargetState.status === "sinirda" ? "bg-amber-500/20 text-[var(--ac-amber200)]" : tatTargetState.status === "hedef-disi" ? "bg-rose-500/20 text-[var(--ac-rose200)]" : "bg-[var(--sl500)]/20 text-[var(--sl300)]"}`}>
                      {tatTargetState.status === "hedef-icinde" ? "HEDEF İÇİNDE" : tatTargetState.status === "sinirda" ? "SINIRDA" : tatTargetState.status === "hedef-disi" ? "HEDEF DIŞI" : "VERİ YOK"}
                    </span>
                  )}
                </div>
              </div>
              <svg viewBox="0 0 620 120" className="w-full" role="img" aria-label="Haftalık TAT trendi">
                {(() => {
                  const max = Math.max(1, ...weekly.map((w) => w.medianHours ?? 0), Number(targetHours) || 24);
                  const bw = 620 / Math.max(1, weekly.length);
                  const targetY = 100 - ((Number(targetHours) || 24) / max) * 90;
                  return (
                    <>
                      {weekly.map((w, i) => {
                        const h = ((w.medianHours ?? 0) / max) * 90;
                        const over = w.medianHours !== null && w.medianHours > (Number(targetHours) || 24);
                        return (
                          <g key={w.weekStart}>
                            <rect x={i * bw + 4} y={100 - h} width={Math.max(2, bw - 8)} height={Math.max(0.5, h)} fill={over ? "#fb7185" : "#22d3ee"} opacity="0.75">
                              <title>{`${w.label}: medyan ${w.medianHours ?? "—"} sa · ${w.approved} rapor`}</title>
                            </rect>
                            <text x={i * bw + bw / 2} y={114} textAnchor="middle" fontSize="9" fill="var(--t42)">{w.label}</text>
                          </g>
                        );
                      })}
                      <line x1="0" y1={targetY} x2="620" y2={targetY} stroke="#fbbf24" strokeWidth="1" strokeDasharray="4 3" />
                    </>
                  );
                })()}
              </svg>
              <div className="text-[10px] text-[var(--sl500)]">Çubuklar onaylanan raporların haftalık medyan TAT değeri; kesikli çizgi hedef ({targetHours} sa). Boş haftalar ölçüm yok demektir.</div>
              {tatAlertList.length > 0 && (
                <ul className="rounded border border-amber-400/40 bg-amber-400/10 px-2 py-1 text-[10.5px] text-[var(--ac-amber200)]">
                  {tatAlertList.map((a) => <li key={a}>• {a}</li>)}
                </ul>
              )}
            </div>
            <div className={`${card} space-y-2`}>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <b className="text-xs text-[var(--sl200)]">İkinci okuma (RADPEER)</b>
                <div className="flex items-center gap-1 text-[11px] text-[var(--sl400)]">
                  <span>Örneklem %</span>
                  <input value={peerPct} onChange={(e) => setPeerPct(e.target.value)} className={`${input} w-16`} aria-label="İkinci okuma örneklem oranı" />
                  <button onClick={() => void savePeerPct()} className={`${btn} bg-cyan-400/15 text-[var(--ac-cyan200)] ring-1 ring-cyan-400/40`}>Kaydet</button>
                  {peer && (
                    <span className={`ml-2 rounded px-1.5 py-0.5 text-[10px] font-black ${peer.target.met ? "bg-emerald-500/20 text-[var(--ac-emerald200)]" : "bg-amber-500/20 text-[var(--ac-amber200)]"}`}>
                      {peer.target.met ? "HEDEF TAMAM" : `${peer.target.remaining} RAPOR KALDI`}
                    </span>
                  )}
                </div>
              </div>
              {!peer && <div className="text-[11px] text-[var(--sl500)]">Yükleniyor…</div>}
              {peer && (
                <>
                  <div className="text-[10.5px] text-[var(--sl500)]">
                    {peer.stats.note} · onaylı rapor {peer.approvedReports} · hedef {peer.target.expected} okuma ({peer.target.reviewed} yapıldı)
                  </div>
                  <div className="grid gap-2 md:grid-cols-3">
                    <div>
                      <div className="text-[10px] uppercase tracking-wider text-[var(--sl500)]">RADPEER dağılımı</div>
                      {peer.stats.byScore.map((b) => (
                        <div key={b.score} className="mt-1">
                          <div className="flex justify-between text-[10.5px] text-[var(--sl400)]"><span>{b.label}</span><span className="font-mono">{b.count} (%{b.pct})</span></div>
                          <div className="mt-0.5 h-1.5 rounded bg-[var(--t17)]">
                            <div className={`h-1.5 rounded ${b.score === 3 ? "bg-rose-400" : b.score === 2 ? "bg-amber-400" : "bg-emerald-400"}`} style={{ width: `${Math.min(100, b.pct)}%` }} />
                          </div>
                        </div>
                      ))}
                    </div>
                    <div>
                      <div className="text-[10px] uppercase tracking-wider text-[var(--sl500)]">Uyuşmazlık türleri</div>
                      {peer.stats.byDiscrepancy.length === 0 && <div className="mt-1 text-[10.5px] text-[var(--sl500)]">Anlamlı fark kaydı yok.</div>}
                      {peer.stats.byDiscrepancy.map((d) => <div key={d.type} className="mt-1 flex justify-between text-[10.5px] text-[var(--sl400)]"><span>{d.type}</span><span className="font-mono">{d.count}</span></div>)}
                    </div>
                    <div>
                      <div className="text-[10px] uppercase tracking-wider text-[var(--sl500)]">Uyum oranı (%95 GA)</div>
                      {peer.stats.agreementRate === null || !peer.stats.agreementCi ? (
                        <div className="mt-1 text-[10.5px] text-[var(--sl500)]">Değerlendirme yok.</div>
                      ) : (
                        <>
                          <div className="mt-1 font-mono text-sm font-black text-[var(--sl200)]">
                            %{(peer.stats.agreementRate * 100).toFixed(1)}
                            <span className="ml-1 text-[10px] font-normal text-[var(--sl500)]">
                              GA %{(peer.stats.agreementCi.low * 100).toFixed(1)}–%{(peer.stats.agreementCi.high * 100).toFixed(1)}
                            </span>
                          </div>
                          {/* Aralık şeridi: nokta = oran, çubuk = güven aralığı.
                              Küçük örnekte çubuk geniştir — bu **bilinçli** gösterilir. */}
                          <div className="relative mt-1 h-2 rounded bg-[var(--t17)]" role="img"
                            aria-label={`Uyum oranı yüzde ${(peer.stats.agreementRate * 100).toFixed(1)}, yüzde 95 güven aralığı yüzde ${(peer.stats.agreementCi.low * 100).toFixed(1)} ile ${(peer.stats.agreementCi.high * 100).toFixed(1)}`}>
                            <div className="absolute inset-y-0 rounded bg-cyan-400/30"
                              style={{ left: `${peer.stats.agreementCi.low * 100}%`, width: `${Math.max(0.8, (peer.stats.agreementCi.high - peer.stats.agreementCi.low) * 100)}%` }} />
                            <div className="absolute -top-0.5 h-3 w-1 rounded bg-[var(--ac-cyan200)]"
                              style={{ left: `calc(${peer.stats.agreementRate * 100}% - 2px)` }} />
                          </div>
                          <div className="mt-1 text-[10px] leading-snug text-[var(--sl500)]">
                            Küçük örnekte aralık geniştir; %{((peer.stats.agreementCi.high - peer.stats.agreementCi.low) * 100).toFixed(0)} genişlik.
                          </div>
                        </>
                      )}
                    </div>
                    <div>
                      <div className="text-[10px] uppercase tracking-wider text-[var(--sl500)]">Hekim başına</div>
                      {peer.stats.byReviewer.length === 0 && <div className="mt-1 text-[10.5px] text-[var(--sl500)]">Kayıt yok.</div>}
                      {peer.stats.byReviewer.slice(0, 5).map((r) => (
                        <div key={r.name} className="mt-1 flex justify-between gap-2 text-[10.5px] text-[var(--sl400)]">
                          <span className="truncate">{r.name}</span>
                          <span className="whitespace-nowrap font-mono">
                            {r.count} okuma · {r.disagreements} uyumsuz
                            {r.agreementRate !== null && r.agreementCi
                              ? ` · uyum %${Math.round(r.agreementRate * 100)} (GA %${Math.round(r.agreementCi.low * 100)}–%${Math.round(r.agreementCi.high * 100)})`
                              : " · uyum —"}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                  {peer.stats.needsFollowUp.length > 0 && (
                    <div className="rounded border border-rose-400/40 bg-rose-400/10 px-2 py-1 text-[10.5px] text-[var(--ac-rose200)]">
                      Takip gerektiren {peer.stats.needsFollowUp.length} uyumsuz okuma: {peer.stats.needsFollowUp.map((r) => `#${r.reportId} (${r.reviewedByName || "isimsiz"})`).join(", ")}
                    </div>
                  )}
                  {peer.queue.length > 0 && (
                    <div className="text-[10px] text-[var(--sl500)]">Örneklem kuyruğu (ilk 50): {peer.queue.slice(0, 12).join(", ")}{peer.queue.length > 12 ? "…" : ""}</div>
                  )}
                  <div className="text-[10px] text-[var(--sl500)]">{peer.note}</div>

                  {/* İkinci okuma ataması: örneklenen rapor bir hekime atanır, hekim raporu
                      okuyunca atama kendiliğinden kapanır (peer_reviews kaydı doğunca). */}
                  <div className="rounded border border-[var(--t22)] bg-[var(--t08)] p-2">
                    <div className="flex flex-wrap items-center gap-2 text-[10.5px] text-[var(--sl300)]">
                      <b className="text-[11px] text-[var(--sl200)]">İkinci okuma ataması</b>
                      <input value={peerAssignForm.reportId} onChange={(e) => setPeerAssignForm((f) => ({ ...f, reportId: e.target.value }))}
                        placeholder="rapor no" aria-label="İkinci okumaya atanacak rapor numarası" className={`${input} w-24`} />
                      <select value={peerAssignForm.assignedTo} onChange={(e) => setPeerAssignForm((f) => ({ ...f, assignedTo: e.target.value }))}
                        aria-label="İkinci okuyucu" className={`${input} w-48`}>
                        <option value="">Okuyucu seçin…</option>
                        {(peerAssignState?.radiologists ?? []).map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
                      </select>
                      <input value={peerAssignForm.note} onChange={(e) => setPeerAssignForm((f) => ({ ...f, note: e.target.value }))}
                        placeholder="gerekçe (isteğe bağlı)" aria-label="Atama gerekçesi" className={`${input} w-40`} maxLength={200} />
                      <button onClick={() => void assignPeer()} className={`${btn} bg-cyan-400/15 text-[var(--ac-cyan200)] ring-1 ring-cyan-400/40`}>Ata</button>
                      {peer.queue.length > 0 && (
                        <button onClick={() => setPeerAssignForm((f) => ({ ...f, reportId: String(peer.queue[0]) }))}
                          className={`${btn} bg-[var(--t12)] text-[var(--sl300)]`}>Kuyruktan doldur</button>
                      )}
                    </div>
                    {peerAssignState && <div className="mt-1 text-[10px] text-[var(--sl500)]">{peerAssignState.summary.note}</div>}
                    {peerAssignMsg && <div className="mt-1 text-[10.5px] text-[var(--ac-amber200)]">{peerAssignMsg}</div>}
                    {!!peerAssignState?.assignments.filter((x) => x.status === "bekliyor").length && (
                      <ul className="mt-1 space-y-0.5">
                        {peerAssignState.assignments.filter((x) => x.status === "bekliyor").slice(0, 8).map((x) => (
                          <li key={x.id} className="flex items-center justify-between gap-2 text-[10.5px] text-[var(--sl400)]">
                            <span className="truncate">
                              #{x.reportId} → <b className="text-[var(--sl200)]">{x.assignedToName}</b>
                              {x.note ? ` · ${x.note}` : ""}
                              <span className="ml-1 text-[var(--sl500)]">
                                ({Math.max(0, Math.floor((peerAssignAt - Date.parse(x.createdAt)) / 86_400_000))} gün
                                {x.reminderCount ? ` · ${x.reminderCount} hatırlatma` : ""}
                                {x.escalatedAt ? " · yükseltildi" : ""})
                              </span>
                            </span>
                            <button onClick={() => void cancelPeerAssign(x.id)} className={`${btn} bg-rose-400/15 text-[var(--ac-rose200)]`}>İptal</button>
                          </li>
                        ))}
                      </ul>
                    )}
                    {peerAssignState?.summary.overdue ? (
                      <div className="mt-1 rounded border border-amber-400/40 bg-amber-400/10 px-2 py-1 text-[10.5px] text-[var(--ac-amber200)]">
                        {peerAssignState.summary.overdue} atama 14 günü aştı — hatırlatın.
                      </div>
                    ) : null}
                  </div>

                  {/* RADPEER kalite toplantısı (konferans): gündem → karar → tutanak.
                      Vaka notu yalnız bu ekranda görünür; tutanak metni (rapor numarası
                      ve vaka notu olmadan) panoya kopyalanır. */}
                  <div className="rounded border border-[var(--t22)] bg-[var(--t08)] p-2">
                    <div className="flex flex-wrap items-center gap-2 text-[10.5px] text-[var(--sl300)]">
                      <b className="text-[11px] text-[var(--sl200)]">Kalite toplantısı (konferans)</b>
                      <input value={peerConfForm.title} onChange={(e) => setPeerConfForm((f) => ({ ...f, title: e.target.value }))}
                        placeholder="toplantı başlığı" aria-label="Kalite toplantısı başlığı" maxLength={120} className={`${input} w-48`} />
                      <input type="date" value={peerConfForm.heldAt} onChange={(e) => setPeerConfForm((f) => ({ ...f, heldAt: e.target.value }))}
                        aria-label="Kalite toplantısı tarihi" className={`${input} w-36`} />
                      <input value={peerConfForm.chair} onChange={(e) => setPeerConfForm((f) => ({ ...f, chair: e.target.value }))}
                        placeholder="başkan" aria-label="Toplantı başkanı" maxLength={80} className={`${input} w-32`} />
                      <input value={peerConfForm.participants} onChange={(e) => setPeerConfForm((f) => ({ ...f, participants: e.target.value }))}
                        placeholder="katılımcılar (virgülle)" aria-label="Toplantı katılımcıları" className={`${input} w-48`} />
                      <button onClick={() => void createPeerConf()} className={`${btn} bg-cyan-400/15 text-[var(--ac-cyan200)] ring-1 ring-cyan-400/40`}>Toplantı oluştur</button>
                    </div>
                    {peerConfMsg && <div className="mt-1 text-[10.5px] text-[var(--ac-amber200)]">{peerConfMsg}</div>}
                    {peerConf && peerConf.conferences.length === 0 && (
                      <div className="mt-1 text-[10.5px] text-[var(--sl500)]">
                        Kayıtlı kalite toplantısı yok. Toplantı oluşturup gündeme ikinci okuma vakalarını ekleyin.
                      </div>
                    )}
                    {!!peerConf?.conferences.length && (
                      <ul className="mt-1 space-y-0.5">
                        {peerConf.conferences.slice(0, 8).map((c) => (
                          <li key={c.id} className="flex flex-wrap items-center justify-between gap-2 text-[10.5px] text-[var(--sl400)]">
                            <span className="min-w-0 truncate">
                              <span className={`mr-1 rounded px-1 py-0.5 text-[9.5px] font-black ${c.status === "yapildi" ? "bg-emerald-500/20 text-[var(--ac-emerald200)]" : c.status === "iptal" ? "bg-rose-500/20 text-[var(--ac-rose200)]" : "bg-cyan-400/15 text-[var(--ac-cyan200)]"}`}>
                                {CONFERENCE_STATUS_LABELS[c.status]}
                              </span>
                              {c.heldAt} · <b className="text-[var(--sl200)]">{c.title}</b>
                              {c.chair ? ` · başkan ${c.chair}` : ""}
                              <span className="ml-1 text-[var(--sl500)]">
                                ({c.summary.cases} vaka · {c.summary.actions} eylem
                                {c.summary.overdueActions ? ` · ${c.summary.overdueActions} gecikmiş` : ""}
                                {c.summary.unscored ? ` · ${c.summary.unscored} puansız` : ""})
                              </span>
                              {c.status === "iptal" && c.cancelReason ? <span className="ml-1 text-[var(--sl500)]">— iptal: {c.cancelReason}</span> : null}
                            </span>
                            <button onClick={() => (peerConfOpen === c.id ? setPeerConfOpen(null) : openPeerConf(c))}
                              className={`${btn} bg-[var(--t12)] text-[var(--sl300)]`}>
                              {peerConfOpen === c.id ? "Kapat" : "Gündem"}
                            </button>
                          </li>
                        ))}
                      </ul>
                    )}
                    {openConf && (
                      <div className="mt-2 space-y-2 rounded border border-[var(--t22)] p-2">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <b className="text-[11px] text-[var(--sl200)]">Gündem #{openConf.id} — {openConf.heldAt} · {openConf.title}</b>
                          <div className="flex flex-wrap items-center gap-1">
                            {openConf.status === "planlandi" && (
                              <>
                                <input value={peerConfCancelReason} onChange={(e) => setPeerConfCancelReason(e.target.value)}
                                  placeholder="iptal gerekçesi" aria-label="İptal gerekçesi" maxLength={200} className={`${input} w-36`} />
                                <button onClick={() => void setPeerConfStatus("iptal")} className={`${btn} bg-rose-400/15 text-[var(--ac-rose200)]`}>İptal</button>
                                <button onClick={() => void setPeerConfStatus("yapildi")} className={`${btn} bg-emerald-400/15 text-[var(--ac-emerald200)]`}>Yapıldı olarak kapat</button>
                              </>
                            )}
                            <button onClick={() => void copyPeerConfMinutes()} className={`${btn} bg-[var(--t12)] text-[var(--sl300)]`}>Tutanak metnini kopyala</button>
                          </div>
                        </div>
                        {openConf.cases.length === 0 ? (
                          <div className="text-[10.5px] text-[var(--sl500)]">Gündem boş — aşağıdan vaka ekleyin.</div>
                        ) : (
                          <ul className="space-y-0.5">
                            {openConf.cases.map((x, i) => (
                              <li key={x.reportId} className="flex flex-wrap items-center justify-between gap-2 text-[10.5px] text-[var(--sl400)]">
                                <span className="min-w-0">
                                  {i + 1}. <b className="text-[var(--sl200)]">#{x.reportId}</b>
                                  <span className="ml-1">{x.score ? `RADPEER ${x.score}` : "puan yok"}</span>
                                  <span className="ml-1 text-[var(--sl300)]">{DECISION_LABELS[x.decision]}</span>
                                  {x.discrepancyType ? <span className="ml-1 text-[var(--sl500)]">· fark: {x.discrepancyType}</span> : null}
                                  {x.decision === "eylem" ? <span className="ml-1 text-[var(--ac-amber200)]">· sorumlu {x.owner} · termin {x.dueDate}</span> : null}
                                  {x.note ? (
                                    <span className="ml-1 max-w-[22rem] truncate align-bottom italic text-[var(--sl500)]" title={x.note}>
                                      · not: {x.note}
                                    </span>
                                  ) : null}
                                </span>
                                {openConf.status === "planlandi" && (
                                  <button onClick={() => void removePeerConfCase(x.reportId)} className={`${btn} bg-rose-400/15 text-[var(--ac-rose200)]`}>Çıkar</button>
                                )}
                              </li>
                            ))}
                          </ul>
                        )}
                        {openConf.status === "planlandi" && (
                          <div className="flex flex-wrap items-center gap-1 border-t border-[var(--t17)] pt-1 text-[10.5px]">
                            <input value={peerConfCaseForm.reportId} onChange={(e) => setPeerConfCaseForm((f) => ({ ...f, reportId: e.target.value }))}
                              placeholder="rapor no" aria-label="Gündem rapor numarası" className={`${input} w-24`} />
                            {!!peerConf?.queue?.length && (
                              <button onClick={() => setPeerConfCaseForm((f) => ({ ...f, reportId: String(peerConf.queue?.[0]?.reportId ?? "") }))}
                                className={`${btn} bg-[var(--t12)] text-[var(--sl300)]`}>Kuyruktan doldur</button>
                            )}
                            <select value={peerConfCaseForm.decision} onChange={(e) => setPeerConfCaseForm((f) => ({ ...f, decision: e.target.value as PeerConfCase["decision"] }))}
                              aria-label="Vaka kararı" className={`${input} w-52`}>
                              {PEER_DECISIONS.map((d) => <option key={d} value={d}>{DECISION_LABELS[d]}</option>)}
                            </select>
                            <input value={peerConfCaseForm.owner} onChange={(e) => setPeerConfCaseForm((f) => ({ ...f, owner: e.target.value }))}
                              placeholder="sorumlu" aria-label="Eylem sorumlusu" maxLength={80} className={`${input} w-32`} />
                            <input type="date" value={peerConfCaseForm.dueDate} onChange={(e) => setPeerConfCaseForm((f) => ({ ...f, dueDate: e.target.value }))}
                              aria-label="Eylem termini" className={`${input} w-36`} />
                            <input value={peerConfCaseForm.note} onChange={(e) => setPeerConfCaseForm((f) => ({ ...f, note: e.target.value }))}
                              placeholder="vaka notu (tutanağa girmez)" aria-label="Vaka notu" maxLength={300} className={`${input} w-52`} />
                            <button onClick={() => void addPeerConfCase()} className={`${btn} bg-cyan-400/15 text-[var(--ac-cyan200)] ring-1 ring-cyan-400/40`}>Gündeme ekle</button>
                          </div>
                        )}
                        {openConf.status !== "iptal" && (
                          <div className="space-y-1">
                            <label htmlFor={`peer-conf-minutes-${openConf.id}`} className="block text-[10px] text-[var(--sl500)]">
                              Toplantı tutanağı (kurum notu — hasta bilgisi içerebilir; paylaşmadan önce gözden geçirin)
                            </label>
                            <textarea aria-label="Toplantı tutanağı" id={`peer-conf-minutes-${openConf.id}`} value={peerConfMinutesDraft}
                              onChange={(e) => setPeerConfMinutesDraft(e.target.value)} rows={3} maxLength={4000}
                              className={`${input} w-full`} placeholder="Toplantı notu…" />
                            <div className="flex flex-wrap items-center gap-2">
                              <button onClick={() => void savePeerConfMinutes()} className={`${btn} bg-[var(--t12)] text-[var(--sl300)]`}>Tutanak kaydet</button>
                              <span className="text-[10px] text-[var(--sl500)]">
                                Vaka notları ve rapor numaraları tutanak metnine/dışa aktarıma girmez; kurum notu ayrı başlıkla eklenir.
                              </span>
                            </div>
                          </div>
                        )}
                        {openConf.status === "yapildi" && <div className="text-[10px] text-[var(--sl500)]">Yapılmış toplantı değişmez; düzeltme yeni toplantıyla kayda geçer.</div>}
                      </div>
                    )}
                    {!!peerConf?.actions?.length && (
                      <div className="mt-1 rounded border border-amber-400/40 bg-amber-400/10 px-2 py-1 text-[10.5px] text-[var(--ac-amber200)]">
                        Açık eylemler: {peerConf.actions.slice(0, 6).map((a) => `#${a.reportId} → ${a.owner} (${a.dueDate || "termin yok"}${a.overdue ? ", gecikmiş" : ""})`).join(" • ")}
                        {peerConf.actions.length > 6 ? ` … (+${peerConf.actions.length - 6})` : ""}
                      </div>
                    )}
                    {peerConf?.privacyNote && <div className="mt-1 text-[10px] text-[var(--sl500)]">{peerConf.privacyNote}</div>}
                  </div>
                </>
              )}
            </div>
            <div className={`${card} space-y-2`}>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <b className="text-xs text-[var(--sl200)]">Ekip çalışma etiketleri</b>
                {labelVocab && labelVocab.limit > 0 && (
                  <span className="text-[10px] text-[var(--sl500)]">{labelVocab.custom.length}/{labelVocab.limit} kurum etiketi</span>
                )}
              </div>
              <div className="text-[10.5px] text-[var(--sl500)]">
                Yerleşik etiketler (tümör konseyi, ikinci okuma, acil, takip, eğitim, araştırma, kalite) kodla gelir; kurum kendi etiketlerini
                buradan tanımlar. Serbest metin/not yoktur. <b>Silme yoktur:</b> etiket emekliye ayrılır — geçmiş kayıtlar görünür kalır.
              </div>
              <div className="flex flex-wrap items-center gap-1 text-[10.5px]">
                <input value={labelForm.label} onChange={(e) => setLabelForm((f) => ({ ...f, label: e.target.value }))}
                  placeholder="etiket adı (ör. Meme konseyi)" aria-label="Yeni etiket adı" maxLength={40} className={`${input} w-48`} />
                <input value={labelForm.id} onChange={(e) => setLabelForm((f) => ({ ...f, id: e.target.value }))}
                  placeholder="kimlik (isteğe bağlı)" aria-label="Yeni etiket kimliği" maxLength={40} className={`${input} w-40`} />
                <select value={labelForm.tone} onChange={(e) => setLabelForm((f) => ({ ...f, tone: e.target.value }))}
                  aria-label="Etiket rengi" className={`${input} w-28`}>
                  {(labelVocab?.tones?.length ? labelVocab.tones : ["slate"]).map((t) => <option key={t} value={t}>{t}</option>)}
                </select>
                <button onClick={() => void createLabel()} className={`${btn} bg-cyan-400/15 text-[var(--ac-cyan200)] ring-1 ring-cyan-400/40`}>Etiket ekle</button>
              </div>
              {labelMsg && <div className="text-[10.5px] text-[var(--ac-amber200)]">{labelMsg}</div>}
              {labelVocab?.error && <div className="text-[10.5px] text-[var(--ac-rose200)]">{labelVocab.error}</div>}
              {labelVocab && labelVocab.custom.length === 0 && (
                <div className="text-[10.5px] text-[var(--sl500)]">Kurum etiketi tanımlı değil; yedi yerleşik etiket kullanılıyor.</div>
              )}
              {!!labelVocab?.custom.length && (
                <ul className="space-y-1">
                  {labelVocab.custom.map((c) => (
                    <li key={c.id} className="flex flex-wrap items-center gap-2 text-[10.5px] text-[var(--sl400)]">
                      <span className="min-w-0 truncate">
                        <b className="text-[var(--sl200)]">{c.label}</b>
                        <span className="ml-1 font-mono text-[10px] text-[var(--sl500)]">{c.id}</span>
                        <span className="ml-1 text-[var(--sl600)]">· {c.tone}</span>
                        {c.retired ? <span className="ml-1 rounded bg-[var(--sl500)]/20 px-1 text-[9.5px] font-black text-[var(--sl300)]">EMEKLİ</span> : null}
                        {c.createdByName ? <span className="ml-1 text-[var(--sl600)]">· {c.createdByName}</span> : null}
                      </span>
                      {labelRename?.id === c.id ? (
                        <span className="flex items-center gap-1">
                          <input value={labelRename.label} onChange={(e) => setLabelRename({ id: c.id, label: e.target.value })}
                            aria-label={`${c.label} için yeni ad`} maxLength={40} className={`${input} w-40`} />
                          <button onClick={() => void saveLabelRename()} className={`${btn} bg-emerald-400/15 text-[var(--ac-emerald200)]`}>Kaydet</button>
                          <button onClick={() => setLabelRename(null)} className={`${btn} bg-[var(--t12)] text-[var(--sl300)]`}>Vazgeç</button>
                        </span>
                      ) : (
                        <>
                          <button onClick={() => setLabelRename({ id: c.id, label: c.label })} className={`${btn} bg-[var(--t12)] text-[var(--sl300)]`}>Adı düzelt</button>
                          <button onClick={() => void toggleLabelRetired(c.id, !c.retired)}
                            className={`${btn} ${c.retired ? "bg-emerald-400/15 text-[var(--ac-emerald200)]" : "bg-rose-400/15 text-[var(--ac-rose200)]"}`}>
                            {c.retired ? "Geri aç" : "Emekliye ayır"}
                          </button>
                        </>
                      )}
                    </li>
                  ))}
                </ul>
              )}
              {labelVocab?.note && <div className="text-[10px] text-[var(--sl500)]">{labelVocab.note}</div>}
            </div>
            {!stats && <div className={`${card}`}>Yükleniyor…</div>}
            {stats && (
              <>
                <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                  {[
                    ["Toplam rapor", String(stats.total)],
                    ["Onaylanan", String(stats.approved)],
                    ["Ortalama TAT", formatHours(stats.meanHours)],
                    ["Medyan TAT", formatHours(stats.medianHours)],
                    ["p90 TAT", formatHours(stats.p90Hours)],
                    ["Bekleyen taslak", String(stats.pendingDrafts)],
                    [`${stats.staleDrafts.olderDays}+ gündür taslak`, String(stats.staleDrafts.count)],
                    ["Modalite çeşidi", String(Object.keys(stats.byModality).length)],
                  ].map(([l, v]) => (
                    <div key={l} className={card}>
                      <div className="text-[10px] uppercase tracking-wide text-[var(--sl500)]">{l}</div>
                      <div className="mt-1 font-mono text-xl font-black text-[var(--ac-cyan300)]">{v}</div>
                    </div>
                  ))}
                </div>
                <div className="grid gap-3 md:grid-cols-2">
                  <div className={`${card} overflow-x-auto`}>
                    <h3 className="mb-2 text-xs font-bold text-[var(--sl200)]">Durum dağılımı</h3>
                    <table className="w-full text-[11.5px]">
                      <tbody>{Object.entries(stats.byStatus).sort((a, b) => b[1] - a[1]).map(([k, v]) => (
                        <tr key={k}><td className="py-1 pr-3 text-[var(--sl300)]">{k}</td><td className="py-1 text-right font-mono text-[var(--ac-cyan300)]">{v}</td></tr>
                      ))}</tbody>
                    </table>
                  </div>
                  <div className={`${card} overflow-x-auto`}>
                    <h3 className="mb-2 text-xs font-bold text-[var(--sl200)]">Modalite dağılımı</h3>
                    <table className="w-full text-[11.5px]">
                      <tbody>{Object.entries(stats.byModality).sort((a, b) => b[1] - a[1]).map(([k, v]) => (
                        <tr key={k}><td className="py-1 pr-3 text-[var(--sl300)]">{k}</td><td className="py-1 text-right font-mono text-[var(--ac-cyan300)]">{v}</td></tr>
                      ))}</tbody>
                    </table>
                  </div>
                </div>
                <div className={`${card} overflow-x-auto`}>
                  <h3 className="mb-2 text-xs font-bold text-[var(--sl200)]">Hekim başına onaylanan rapor ve TAT</h3>
                  <table className="w-full text-[11.5px]">
                    <thead className="text-left text-[var(--sl500)]"><tr>{["Hekim", "Onaylanan", "Medyan TAT", "p90 TAT"].map((h) => <th key={h} className="border-b border-[var(--t25)] px-3 py-2 font-semibold">{h}</th>)}</tr></thead>
                    <tbody>
                      {stats.perRadiologist.length === 0 && <tr><td colSpan={4} className="px-3 py-4 text-center text-[var(--sl500)]">Henüz onaylanmış rapor yok.</td></tr>}
                      {stats.perRadiologist.map((r) => (
                        <tr key={r.name} className="hover:bg-[var(--t14)]">
                          <td className="border-b border-[var(--t18)] px-3 py-2 text-[var(--sl200)]">{r.name}</td>
                          <td className="border-b border-[var(--t18)] px-3 py-2 font-mono text-[var(--ac-emerald300)]">{r.approved}</td>
                          <td className="border-b border-[var(--t18)] px-3 py-2 font-mono">{formatHours(r.medianHours)}</td>
                          <td className="border-b border-[var(--t18)] px-3 py-2 font-mono">{formatHours(r.p90Hours)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </>
            )}
          </div>
        )}

        {tab === "security" && status && settings && (
          <div className="mt-4 grid gap-4 md:grid-cols-2">
            <ErasurePanel />
            <div className={card}>
              <h2 className="text-sm font-bold text-[var(--sl100)]">Şifreleme (hareketsiz veri)</h2>
              <p className="mt-2 text-xs leading-relaxed text-[var(--sl300)]">Hasta adı/kimliği, klinik bilgi, anahtar kesit görüntüleri ve sunucuda saklanan DICOM dosyaları <b>AES-256-GCM</b> ile şifrelenir. Anahtar kaynağı: <b className={status.keySource === "env" || status.keySource === "kms" ? "text-[var(--ac-emerald300)]" : "text-[var(--ac-amber300)]"}>{status.keySource === "env" ? "ortam değişkeni (DATA_ENCRYPTION_KEY)" : status.keySource === "kms" ? "harici KMS (sarmalanmış anahtarlar)" : status.keySource === "yok" ? "alınamadı — şifreli kayıtlar okunamıyor (aşağıdaki KMS kartına bakın)" : "sunucu dosyası (.data/enc.key)"}</b>.</p>
              {status.keySource === "file" && <p className="mt-2 rounded border border-amber-400/30 bg-amber-400/5 p-2 text-[11px] text-[var(--ac-amber200)]">Üretimde anahtarı veritabanı/diskten ayrı bir KMS veya gizli yönetim servisinde tutup <code>DATA_ENCRYPTION_KEY</code> (base64, 32 bayt) olarak verin. Anahtar kaybolursa veri geri alınamaz.</p>}
              <div className="mt-3 text-xs text-[var(--sl300)]">Düz metin kalan kayıt: <b className={status.plaintext.studies + status.plaintext.reports ? "text-[var(--ac-rose300)]" : "text-[var(--ac-emerald300)]"}>{status.plaintext.studies} çalışma · {status.plaintext.reports} rapor</b></div>
              <button disabled={status.plaintext.studies + status.plaintext.reports === 0} className={`${btn} mt-3 bg-cyan-500 text-[var(--sl950)] disabled:opacity-40`} onClick={async () => { const r = await api<{ studies: number; reports: number; error?: string }>("/api/admin/encrypt-legacy", { method: "POST" }); flash(r.ok ? `Şifrelendi: ${r.data.studies} çalışma, ${r.data.reports} rapor` : r.data.error ?? "Hata"); void loadSettings(); }}>Mevcut kayıtları şifrele</button>
            </div>
            <div className={card}>
              <h2 className="text-sm font-bold text-[var(--sl100)]">Anahtar rotasyonu (KMS)</h2>
              <p className="mt-2 text-xs leading-relaxed text-[var(--sl300)]">
                Kayıtlar anahtar kimliği taşır (<code>enc:v2:&lt;kimlik&gt;:…</code>); böylece eski anahtarla şifrelenmiş veri,
                yeni anahtar eklenerek <b>kayıpsız</b> yeniden şifrelenebilir. Sıra: ① yeni anahtar üret → ② <code>.env</code>
                içindeki <code>DATA_ENCRYPTION_KEYS</code> değerine ekle → ③ servisi yeniden başlat → ④ &quot;Rotasyonu çalıştır&quot;
                → ⑤ doğrulandıktan sonra eski anahtarı listeden çıkar.
              </p>
              <div className="mt-3 space-y-1 text-[11px] text-[var(--sl400)]">
                {(keyring?.keys ?? []).map((k) => (
                  <div key={k.kid} className="flex items-center gap-2">
                    <code className={k.current ? "text-[var(--ac-emerald300)]" : "text-[var(--ac-amber300)]"}>{k.kid}</code>
                    <span>{k.current ? "aktif (yazar)" : "yalnız okuma"}</span>
                  </div>
                ))}
                {!keyring && <span>Anahtar halkası okunamadı (Yönetim → Güvenlik sekmesini yenileyin).</span>}
              </div>
              {keyring?.rotation && (
                <p className="mt-2 text-[11px] text-[var(--sl300)]">Rotasyon durumu: <b>{keyring.rotation.summary}</b></p>
              )}
              {newKey && (
                <div className="mt-2 rounded border border-cyan-400/30 bg-cyan-400/5 p-2 text-[10.5px] text-[var(--ac-cyan100)]">
                  {newKey.key && (
                    <>
                      <div className="font-bold">Yeni anahtar (yalnız bir kez gösterilir — güvenli kasaya yazın):</div>
                      <code className="mt-1 block break-all text-[10px] text-[var(--ac-cyan200)]">{newKey.key}</code>
                    </>
                  )}
                  <div className="mt-1 text-[var(--sl300)]">{newKey.dataEncryptionKeysWrapped ? "DATA_ENCRYPTION_KEYS_WRAPPED" : "DATA_ENCRYPTION_KEYS"} =</div>
                  <code className="block break-all text-[10px] text-[var(--sl200)]">{newKey.dataEncryptionKeysWrapped ?? newKey.dataEncryptionKeys}</code>
                  <div className="mt-1 text-[var(--sl300)]">{newKey.note}</div>
                </div>
              )}
              <div className="mt-3 flex flex-wrap gap-2">
                <button className={`${btn} bg-[var(--sl700)] text-[var(--sl100)]`} onClick={async () => {
                  const r = await api<{ key: string; kid: string; dataEncryptionKeys: string; note: string; error?: string }>("/api/admin/keyring", json("POST", { action: "generate" }));
                  if (r.ok) { setNewKey(r.data); flash(`Yeni anahtar üretildi (${r.data.kid})`); } else flash(r.data.error ?? "Anahtar üretilemedi");
                }}>Yeni anahtar üret</button>
                <button className={`${btn} bg-cyan-500 text-[var(--sl950)] disabled:opacity-40`} disabled={rotateBusy || (keyring?.rotation?.pending ?? 0) === 0} onClick={async () => {
                  setRotateBusy(true);
                  const r = await api<{ written: number; remaining: number; percent: number; note: string; error?: string }>("/api/admin/keyring", json("POST", { action: "rotate" }));
                  setRotateBusy(false);
                  flash(r.ok ? `${r.data.written} kayıt/dosya yeniden şifrelendi (%${r.data.percent}, kalan ${r.data.remaining}). ${r.data.note}` : r.data.error ?? "Rotasyon başarısız");
                  void loadKeyring();
                }}>{rotateBusy ? "Rotasyon…" : "Rotasyonu çalıştır"}</button>
                <button className={`${btn} bg-[var(--sl700)] text-[var(--sl100)] disabled:opacity-40`} disabled={(keyring?.keys.length ?? 0) < 2} onClick={async () => {
                  const r = await api<{ kid: string; dataEncryptionKeys?: string; dataEncryptionKeysWrapped?: string; note: string; error?: string }>("/api/admin/keyring", json("POST", { action: "drop-old" }));
                  flash(r.ok ? "Eski anahtarlar çıkarılabilir — yeni değeri .env'e yazın" : r.data.error ?? "Atma başarısız");
                  if (r.ok) setNewKey(r.data);
                }}>Eski anahtarları çıkar</button>
              </div>
            </div>
            <div className={card} data-testid="kms-card">
              <h2 className="text-sm font-bold text-[var(--sl100)]">Harici KMS — imzalı anahtar sarmalama</h2>
              <p className="mt-2 text-xs leading-relaxed text-[var(--sl300)]">
                Ana anahtar (KEK) <b>uygulamaya hiç gelmez</b>: veri anahtarları KMS/Vault üzerinde sarmalanır, yapılandırmada yalnız
                <code> kms:v1:…</code> kayıtları durur. Açılışta her kayıt çözülür, anahtar kimliği doğrulanır ve halka
                <b> yalnız bellekte</b> kurulur; istek/yanıt imzası (HMAC-SHA256) tutmazsa çözme yapılmaz.
              </p>
              <div className="mt-3 space-y-1 text-[11px] text-[var(--sl400)]" data-testid="kms-status">
                {!kms && <span>KMS durumu okunamadı (sekmeyi yenileyin).</span>}
                {kms && !kms.configured && <span className="text-[var(--ac-amber300)]">KMS yapılandırılmadı — anahtarlar ortam değişkeni/dosyadan okunuyor (sarmalama yok). {kms.canWrap ? "Bağlantı ayarları hazır: «Yeni DEK üret + sarmala» ile ilk anahtarı üretin." : "Önce KMS_ENDPOINT, KMS_TOKEN, KMS_HMAC_KEY ve KMS_KEY_ID değişkenlerini verin."}</span>}
                {kms?.configured && (
                  <>
                    <div>Sağlayıcı: <b className="text-[var(--sl200)]">{kms.provider}</b>{kms.endpointHost ? <> · <code>{kms.endpointHost}</code></> : null} · kaynak: <b>{kms.source === "file" ? ".data/enc.keys.wrapped" : "DATA_ENCRYPTION_KEYS_WRAPPED"}</b></div>
                    <div>Halka: {kms.usingKms ? <b className="text-[var(--ac-emerald300)]">KMS üzerinden kuruldu ({kms.keys.length} anahtar)</b> : <b className="text-[var(--ac-amber300)]">henüz KMS üzerinden kurulmadı</b>}</div>
                    <div className="space-y-0.5">
                      {kms.keys.map((k) => (
                        <div key={k.kid} className="flex items-center gap-2">
                          <code className={k.kid === kms.ring.current ? "text-[var(--ac-emerald300)]" : "text-[var(--ac-amber300)]"}>{k.kid}</code>
                          <span>KEK {k.keyId} · {k.createdAt.slice(0, 10)}{k.kid === kms.ring.current ? " · aktif" : ""}</span>
                        </div>
                      ))}
                      {!kms.keys.length && <span>Kayıt çözülemedi — biçim hatası.</span>}
                    </div>
                    {kms.error && <div className="text-[var(--ac-rose300)]">Hata: {kms.error}</div>}
                  </>
                )}
              </div>
              {kmsMsg && <div className="mt-2 rounded border border-amber-400/30 bg-amber-400/5 p-2 text-[10.5px] text-[var(--ac-amber200)]">{kmsMsg}</div>}
              {kmsWrapped && (
                <div className="mt-2 rounded border border-cyan-400/30 bg-cyan-400/5 p-2 text-[10.5px] text-[var(--ac-cyan100)]">
                  <div className="font-bold">Sarmalanmış yeni anahtar ({kmsWrapped.kid}) — DEK açık verilmez:</div>
                  <code className="mt-1 block break-all text-[10px] text-[var(--ac-cyan200)]">DATA_ENCRYPTION_KEYS_WRAPPED={kmsWrapped.fullConfig}</code>
                </div>
              )}
              <div className="mt-3 flex flex-wrap gap-2">
                <button data-testid="kms-probe" className={`${btn} bg-cyan-500 text-[var(--sl950)] disabled:opacity-40`} disabled={!kms?.configured} onClick={async () => {
                  const r = await api<{ ok: boolean; results: { kid: string; ok: boolean; error?: string }[]; error?: string }>("/api/admin/kms", json("POST", { action: "probe" }));
                  setKmsMsg(r.ok ? `KMS doğrulandı: ${r.data.results.length} anahtar çözüldü.` : (r.data.error ?? r.data.results?.find((x) => !x.ok)?.error ?? "KMS doğrulanamadı"));
                  void loadKms();
                }}>KMS bağlantısını dene (unwrap)</button>
                <button className={`${btn} bg-[var(--sl700)] text-[var(--sl100)] disabled:opacity-40`} disabled={!kms?.configured} onClick={async () => {
                  const r = await api<{ ok: boolean; kids: string[]; error?: string }>("/api/admin/kms", json("POST", { action: "init" }));
                  setKmsMsg(r.ok ? `Halka KMS üzerinden kuruldu (${r.data.kids.length} anahtar).` : (r.data.error ?? "Kurulamadı"));
                  void loadKms(); void loadKeyring();
                }}>Halkayı KMS üzerinden kur</button>
                <button className={`${btn} bg-[var(--sl700)] text-[var(--sl100)] disabled:opacity-40`} disabled={!kms?.canWrap} onClick={async () => {
                  const r = await api<{ kid: string; fullConfig: string; note: string; error?: string }>("/api/admin/kms", json("POST", { action: "generate" }));
                  if (r.ok) { setKmsWrapped({ kid: r.data.kid, fullConfig: r.data.fullConfig }); setKmsMsg(r.data.note); }
                  else setKmsMsg(r.data.error ?? "Sarmalama başarısız");
                }}>Yeni DEK üret + sarmala</button>
              </div>
              <p className="mt-2 text-[10px] leading-relaxed text-[var(--sl500)]">
                Sınır: KEK anahtarının HSM arkasında tutulması, KMS politikası/erişim denetimi ve KMS denetim kaydı kurumdadır. Bu ekran
                yalnız istemci tarafını, imza doğrulamasını ve halka kurulumunu yönetir; <code>KMS_STRICT_START=1</code> ile
                çözme hatasında açılış durdurulur.
              </p>
            </div>
            <div className={card}>
              <h2 className="text-sm font-bold text-[var(--sl100)]">Saklama politikası</h2>
              <p className="mt-2 text-xs text-[var(--sl300)]">Onaylanmamış taslak raporlar bu süreden sonra silinir (0 = otomatik silme kapalı). Onaylı raporlar silinmez.</p>
              <div className="mt-3 flex items-center gap-2">
                <input aria-label="Taslak rapor saklama süresi (gün)" type="number" min={0} defaultValue={settings.retentionDraftDays} id="ret" className={`${input} w-24`} />
                <span className="text-xs text-[var(--sl400)]">gün</span>
                <button className={`${btn} bg-cyan-500 text-[var(--sl950)]`} onClick={() => void saveSettings({ retentionDraftDays: Number((document.getElementById("ret") as HTMLInputElement).value) })}>Kaydet</button>
                <button className={`${btn} border border-rose-400/40 text-[var(--ac-rose300)] hover:bg-rose-400/10`} onClick={async () => { if (!window.confirm("Süresi dolan taslaklar kalıcı olarak silinecek. Devam?")) return; const r = await api<{ deleted: number; error?: string }>("/api/admin/purge-drafts", { method: "POST" }); flash(r.ok ? `${r.data.deleted} taslak silindi` : r.data.error ?? "Hata"); }}>Süresi dolanları sil</button>
              </div>
              <h2 className="mt-5 text-sm font-bold text-[var(--sl100)]">Kayıt sayıları</h2>
              <div className="mt-2 grid grid-cols-3 gap-2 text-center text-xs">{Object.entries(status.totals).map(([k, v]) => <div key={k} className="rounded border border-[var(--t30)] bg-[var(--t10)] p-2"><div className="text-lg font-black text-[var(--ac-cyan300)]">{v}</div><div className="text-[var(--sl500)]">{k}</div></div>)}</div>
              <Link href="/gizlilik" className="mt-4 inline-block text-xs text-[var(--ac-cyan400)] hover:underline">KVKK aydınlatma metni şablonu →</Link>
            </div>
            <div className={`${card} md:col-span-2`} data-testid="access-anomaly-panel">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="text-sm font-bold text-[var(--sl100)]">Erişim anomalileri (KVKK)</h2>
                  <p className="mt-1 text-[10.5px] text-[var(--sl500)]">Son {anomaly?.windowDays ?? 7} gün tarandı · {anomaly ? `${anomaly.scannedAuditRows} denetim satırı + ${anomaly.scannedAttempts} başarısız giriş` : "yükleniyor…"}</p>
                </div>
                <button className={`${btn} border border-[var(--sl600)]/60 text-[var(--sl200)] hover:bg-[var(--sl700)]/40 disabled:opacity-40`} disabled={anomalyBusy} onClick={() => void loadAnomalies()}>{anomalyBusy ? "Taranıyor…" : "Yeniden tara"}</button>
              </div>
              {anomalyError && <p role="alert" className="mt-2 rounded border border-amber-500/40 bg-amber-500/10 p-2 text-[11px] text-[var(--ac-amber200)]">{anomalyError}</p>}
              {anomaly && anomaly.alert.sent > 0 && <p role="alert" className="mt-2 rounded border border-rose-500/40 bg-rose-500/10 p-2 text-[10.5px] text-[var(--ac-rose200)]">{anomaly.alert.sent} yeni yüksek anomalide bildirimler kanallara iletildi (denetim kaydı: «security.access_anomaly»).</p>}
              {anomaly && anomaly.anomalies.length === 0 && <p className="mt-3 text-xs font-semibold text-[var(--ac-emerald300)]">Son {anomaly.windowDays} günde kural dışı erişim deseni tespit edilmedi.</p>}
              {anomaly && anomaly.anomalies.length > 0 && (
                <ul className="mt-3 space-y-2">
                  {anomaly.anomalies.map((a) => {
                    const sev = a.severity === "yuksek"
                      ? "border-rose-500/50 bg-rose-500/10 text-[var(--ac-rose300)]"
                      : a.severity === "orta"
                        ? "border-amber-500/40 bg-amber-500/10 text-[var(--ac-amber300)]"
                        : "border-[var(--sl600)]/60 bg-[var(--sl700)]/20 text-[var(--sl300)]";
                    return (
                      <li key={a.key} className="rounded-lg border border-[var(--t30)] bg-[var(--t10)] p-2.5" data-testid="access-anomaly-item">
                        <div className="flex flex-wrap items-center gap-2 text-[10.5px]">
                          <span className={`rounded border px-1.5 py-0.5 font-bold uppercase ${sev}`}>{a.severity}</span>
                          <b className="text-[var(--sl100)]">{a.title}</b>
                          <code className="text-[var(--sl500)]">{a.actor}</code>
                          <span className="ml-auto font-mono text-[var(--sl500)]">{a.count} olay{a.windowMin ? ` / ${a.windowMin} dk` : ""}</span>
                        </div>
                        <p className="mt-1.5 text-[10.5px] leading-snug text-[var(--sl400)]">{a.detail}</p>
                        {a.firstAt && (
                          <p className="mt-1 font-mono text-[9.5px] text-[var(--sl600)]">{new Date(a.firstAt).toLocaleString("tr-TR")} → {new Date(a.lastAt).toLocaleString("tr-TR")}</p>
                        )}
                      </li>
                    );
                  })}
                </ul>
              )}
              {anomaly && <p className="mt-3 text-[9.5px] leading-snug text-[var(--sl600)]">{anomaly.note}</p>}
            </div>
          </div>
        )}

        {tab === "health" && (
          <div className="mt-4 space-y-3">
            <div className={`${card} flex flex-wrap items-center gap-2`} data-help-id="kart-sistem-sagligi">
              <b className="text-sm text-[var(--sl100)]">Sistem sağlığı ve ortam denetimi</b>
              <span className="text-[11px] text-[var(--sl500)]">
                Değerler bu sunucudan okunur; sırlar (anahtar, parola, jeton) hiçbir zaman gösterilmez.
              </span>
              <button className={`${btn} ml-auto bg-cyan-500 text-[var(--sl950)] disabled:opacity-40`} disabled={healthBusy} onClick={() => void loadHealth()}>
                {healthBusy ? "Okunuyor…" : "↻ Yenile"}
              </button>
            </div>
            {healthErr && <div className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-[var(--ac-rose200)]">{healthErr}</div>}
            {health && (
              <>
                <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
                  {([
                    ["Tamam", health.summary.ok, "ok"],
                    ["Uyarı", health.summary.uyari, "uyari"],
                    ["Kritik", health.summary.kritik, "kritik"],
                    ["Bilgi", health.summary.bilgi, "bilgi"],
                  ] as [string, number, CheckLevel][]).map(([l, n, lvl]) => (
                    <div key={l} className={`rounded-xl border p-3 ${LEVEL_STYLE[lvl]}`}>
                      <div className="text-[10px] font-bold uppercase tracking-widest opacity-80">{l}</div>
                      <div className="mt-0.5 font-mono text-2xl font-black">{n}</div>
                    </div>
                  ))}
                </div>
                <div className={`${card} flex flex-wrap items-center gap-3 text-xs`}>
                  <span className="font-semibold text-[var(--sl300)]">Uçlar:</span>
                  <span className={`rounded px-2 py-0.5 font-mono text-[10.5px] ${health.health.live ? "bg-emerald-500/15 text-[var(--ac-emerald300)]" : "bg-rose-500/15 text-[var(--ac-rose300)]"}`}>
                    liveness {health.health.live === null ? "bilinmiyor" : health.health.live ? "yanıt veriyor" : "YANIT YOK"}
                  </span>
                  <span className={`rounded px-2 py-0.5 font-mono text-[10.5px] ${health.health.ready ? "bg-emerald-500/15 text-[var(--ac-emerald300)]" : "bg-rose-500/15 text-[var(--ac-rose300)]"}`}>
                    readiness {health.health.ready === null ? "bilinmiyor" : health.health.ready ? "hazır" : "HAZIR DEĞİL"}
                  </span>
                  <span className={`rounded px-2 py-0.5 font-mono text-[10.5px] ${health.metrics.ok ? "bg-emerald-500/15 text-[var(--ac-emerald300)]" : "bg-amber-500/15 text-[var(--ac-amber300)]"}`}>
                    /api/metrics {health.metrics.ok ? `${health.metrics.parsed.length} seri` : health.metrics.error ?? "okunamadı"}
                  </span>
                  <span className="ml-auto text-[10.5px] text-[var(--sl500)]">okuma: {new Date(health.generatedAt).toLocaleString("tr-TR")}</span>
                </div>
                <div className="grid gap-2 md:grid-cols-2">
                  {health.checks.map((c) => (
                    <div key={c.id} className={`rounded-lg border p-3 ${LEVEL_STYLE[c.level]}`}>
                      <div className="flex flex-wrap items-baseline justify-between gap-2">
                        <b className="text-[12px] text-[var(--sl100)]">{c.label}</b>
                        <span className="rounded border border-current/30 px-1.5 py-0.5 font-mono text-[9px] font-black">{LEVEL_LABEL[c.level]}</span>
                      </div>
                      <div className="mt-0.5 font-mono text-[11px]">{c.value}</div>
                      <p className="mt-1 text-[10.5px] leading-relaxed opacity-90">{c.hint}</p>
                      {c.doc && <p className="mt-0.5 font-mono text-[9.5px] opacity-70">belge: {c.doc}</p>}
                    </div>
                  ))}
                </div>
                <div className={`${card} space-y-2`}>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <b className="text-xs text-[var(--sl200)]">Prometheus metrikleri (ayrıştırılmış)</b>
                    <span className="text-[10.5px] text-[var(--sl500)]">kaynak: /api/metrics · yalnız toplu sayımlar</span>
                  </div>
                  <p className="text-[10.5px] text-[var(--sl500)]">
                    Hazır pano/kazıma/günlük örnekleri: <code className="font-mono">ops/observability/</code> — kurulum ve dürüst sınırlar:
                    <code className="ml-1 font-mono">docs/OBSERVABILITY_KURULUM.md</code>. Örnekler canlı bir yığında çalıştırılmadı.
                  </p>
                  {!health.metrics.ok && <p className="text-[11px] text-[var(--ac-amber300)]">Metrik ucu okunamadı: {health.metrics.error ?? "bilinmeyen hata"}</p>}
                  {health.metrics.ok && health.metrics.parsed.length === 0 && <p className="text-[11px] text-[var(--sl500)]">Metrik döndü ama seri yok.</p>}
                  {health.metrics.parsed.map((m) => (
                    <div key={m.name} className="rounded border border-[var(--t25)] p-2">
                      <div className="flex flex-wrap items-baseline justify-between gap-2">
                        <code className="font-mono text-[11px] text-[var(--ac-cyan300)]">{m.name}</code>
                        <span className="rounded border border-[var(--t32)] px-1.5 py-0.5 font-mono text-[9px] text-[var(--sl400)]">{m.type}</span>
                      </div>
                      {m.help && <div className="text-[10px] text-[var(--sl500)]">{m.help}</div>}
                      <div className="mt-1 flex flex-wrap gap-x-3 gap-y-0.5 font-mono text-[10.5px] text-[var(--sl300)]">
                        {m.points.map((p, i) => (
                          <span key={i}>
                            {Object.keys(p.labels).length > 0 && <span className="text-[var(--sl500)]">{Object.entries(p.labels).map(([k, v]) => `${k}=${v}`).join(" ")}{" "}</span>}
                            <b className="text-[var(--ac-cyan200)]">{formatMetricValue(p.value)}</b>
                          </span>
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
                {health.rateStore && (
                  <div className={`${card} space-y-1`}>
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <b className="text-xs text-[var(--sl200)]">Hız sınırı deposu</b>
                      <span className="text-[10.5px] text-[var(--sl500)]">
                        {health.rateStore.shared ? "paylaşımlı (örnekler arası)" : "süreç belleği"}
                      </span>
                    </div>
                    <div className="flex flex-wrap items-center gap-2 font-mono text-[11px]">
                      <span className={health.rateStore.shared ? "text-[var(--ac-emerald300)]" : "text-[var(--ac-amber300)]"}>
                        {health.rateStore.kind}
                      </span>
                      {health.rateStore.health && (
                        <span className={health.rateStore.health.ok ? "text-[var(--ac-emerald300)]" : "text-[var(--ac-red300)]"}>
                          {health.rateStore.health.ok ? "sağlıklı" : "FAIL-OPEN"}
                        </span>
                      )}
                    </div>
                    {health.rateStore.health && (
                      <p className="text-[10.5px] leading-relaxed text-[var(--sl400)]">{health.rateStore.health.detail}</p>
                    )}
                    {health.rateStore.warning && (
                      <p className="text-[10.5px] leading-relaxed text-[var(--ac-amber300)]">{health.rateStore.warning}</p>
                    )}
                    {!health.rateStore.shared && (
                      <p className="text-[10px] leading-relaxed text-[var(--sl500)]">
                        Tek örnekte sorun değil; birden çok örnekte gerçek sınır örnek sayısıyla çarpılır — REDIS_URL tanımlayın.
                      </p>
                    )}
                  </div>
                )}
                <p className="text-[10.5px] leading-relaxed text-[var(--sl500)]">{health.note}</p>
              </>
            )}
            {!health && !healthBusy && <p className="text-xs text-[var(--sl500)]">Sağlık verisi yüklenmedi.</p>}
          </div>
        )}

        {tab === "backup" && (
          <div className="mt-4 space-y-3">
            <div className={`${card} flex flex-wrap items-center gap-2`}>
              <b className="text-sm text-[var(--sl100)]">Yedekleme ve felaket kurtarma (DR) tatbikatı</b>
              <span className="text-[11px] text-[var(--sl500)]">depo: {drill?.store ?? "…"}</span>
              <div className="ml-auto flex flex-wrap gap-2">
                <button className={`${btn} bg-cyan-500 text-[var(--sl950)] disabled:opacity-40`} disabled={drillBusy} onClick={() => void runDrillNow(true)}>
                  {drillBusy ? "Koşuluyor…" : "▶ Tatbikatı koş (geri yükleme provası ile)"}
                </button>
                <button className={`${btn} border border-[var(--sl400)]/40 text-[var(--sl300)] disabled:opacity-40`} disabled={drillBusy} onClick={() => void runDrillNow(false)}>
                  Özet denetimi (provasız)
                </button>
                <button className={`${btn} border border-emerald-400/40 text-[var(--ac-emerald300)] hover:bg-emerald-400/10`} onClick={async () => {
                  try {
                    const res = await fetch(`${process.env.NEXT_PUBLIC_BASE_PATH ?? ""}/api/admin/backup?download=1`, { cache: "no-store" });
                    if (!res.ok) {
                      const body = await res.json().catch(() => null);
                      flash(typeof body?.error === "string" ? body.error : "Manifest indirilemedi.");
                      return;
                    }
                    const url = URL.createObjectURL(await res.blob());
                    const link = document.createElement("a");
                    link.href = url;
                    link.download = "yedek-manifest.json";
                    document.body.appendChild(link);
                    link.click();
                    link.remove();
                    setTimeout(() => URL.revokeObjectURL(url), 1000);
                  } catch {
                    flash("Manifest indirilemedi; bağlantıyı kontrol edin.");
                  }
                }}>⤓ Manifest indir</button>
              </div>
            </div>
            <p className="rounded-lg border border-amber-400/30 bg-amber-400/5 p-2.5 text-[11px] leading-relaxed text-[var(--ac-amber200)]">
              Manifest indirme kayıtlı nesne eksikse veya okunamazsa hata verir; kısmi manifest indirmez. Bu denetim mevcut kayıtlı dosyaları denetler ve isteğe bağlı baytları belleğe yazıp geri okur; depoya
              yazmaz, dosya silmez. Eksik veya boş kayıt başarılı sayılmaz. <b>Bu işlem gerçek yedek veya geri yükleme
              kanıtı değildir:</b> bağımsız yedek, veritabanı, anahtarlar ve izole ortamda geri yükleme ayrıca doğrulanmalıdır
              (docs/YEDEK_VE_DR.md).
            </p>
            <RestoreWizardPanel flash={flash} user={user?.username ?? ""} />
            <div className={`${card} space-y-2`} data-testid="dr-posture-card" data-help-id="kart-yedek-tatbikat">
              <div className="flex flex-wrap items-center gap-2">
                <b className="text-sm text-[var(--sl100)]">Nesne deposu duruşu (Versioning / Object Lock)</b>
                <span className="text-[11px] text-[var(--sl500)]">{posture ? (posture.kind === "s3" ? "S3" : "yerel disk") : "…"}</span>
                <div className="ml-auto flex flex-wrap gap-2">
                  <button data-testid="dr-posture-read" className={`${btn} border border-[var(--sl400)]/40 text-[var(--sl300)] disabled:opacity-40`} disabled={postureBusy} onClick={() => void loadPosture(false)}>
                    Duruşu oku
                  </button>
                  <button data-testid="dr-posture-probe" className={`${btn} border border-cyan-400/50 text-[var(--ac-cyan200)] hover:bg-cyan-400/10 disabled:opacity-40`} disabled={postureBusy} onClick={() => void loadPosture(true)}>
                    {postureBusy ? "Denetleniyor…" : "Duruşu denetle (yazma sondası)"}
                  </button>
                </div>
              </div>
              {postureErr && <div className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-[var(--ac-rose200)]">{postureErr}</div>}
              {posture && (
                <div className={`rounded-lg border p-3 text-xs ${LEVEL_STYLE[posture.level]}`} data-testid="dr-posture">
                  <div><b className="mr-2">{LEVEL_LABEL[posture.level]}</b>{posture.text}</div>
                  <ul className="mt-1.5 space-y-0.5">
                    {posture.checks.map((c) => (
                      <li key={c.id} className="leading-relaxed">
                        <span className="mr-1 font-mono text-[10px] font-black">{LEVEL_LABEL[c.state]}</span>
                        <b>{c.label}:</b> {c.detail}
                      </li>
                    ))}
                  </ul>
                  {posture.errors.length > 0 && (
                    <ul className="mt-1 space-y-0.5 text-[10.5px] opacity-90">{posture.errors.map((e) => <li key={e}>• {e}</li>)}</ul>
                  )}
                </div>
              )}
              <p className="text-[10.5px] leading-relaxed text-[var(--sl500)]">
                «Yazma sondası» depoya küçük bir sonda nesnesi yazar, <code>PUT ?retention</code> ile <code>s3:PutObjectRetention</code> yetkisini
                kanıtlar ve nesneyi siler (GOVERNANCE + bypass). Sonda yalnız düğmeyle çalışır ve <code>backup.posture</code> denetimine yazılır.
                Yerel disk arka ucunda Object Lock/sürümleme <b>yoktur</b> — panel bunu yeşil saymaz.
              </p>
            </div>
            {drillErr && <div className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-[var(--ac-rose200)]">{drillErr}</div>}
            {drill?.readiness && (
              <div className={`rounded-lg border p-3 text-xs ${LEVEL_STYLE[drill.readiness.level]}`}>
                <b className="mr-2">{LEVEL_LABEL[drill.readiness.level]}</b>{drill.readiness.text}
                {drill.last && <span className="ml-2 text-[10.5px] opacity-80">son denetim: {new Date(drill.last.at).toLocaleString("tr-TR")} · {drill.last.summary}</span>}
              </div>
            )}
            {drillOut && (() => {
              const r = drillOut;
              return (
                <div className="space-y-3">
                  <div className={`rounded-lg border px-3 py-2 text-xs font-semibold ${r.ok ? "border-emerald-500/40 bg-emerald-500/10 text-[var(--ac-emerald200)]" : "border-rose-500/50 bg-rose-500/10 text-[var(--ac-rose200)]"}`}>
                    {r.ok ? "✓" : "✗"} {r.summary}
                  </div>
                  {r.restoreTrial && (
                    <p className="text-[11px] text-[var(--sl300)]">
                      Geri yükleme provası: {r.restoreTrial.ran ? (r.restoreTrial.ok ? "başarılı" : "BAŞARISIZ") : "yapılmadı"} · yazılan {r.restoreTrial.written} · başarısız {r.restoreTrial.failed}
                    </p>
                  )}
                  {(r.notes?.length ?? 0) > 0 && (
                    <ul className="space-y-0.5 text-[11px] text-[var(--ac-amber200)]">{r.notes.map((n) => <li key={n}>• {n}</li>)}</ul>
                  )}
                  {r.extra.length > 0 && (
                    <p className="text-[10.5px] text-[var(--sl500)]">Manifestte olmayan dosyalar: {r.extra.slice(0, 12).join(", ")}{r.extra.length > 12 ? "…" : ""}</p>
                  )}
                  <div className={`${card} max-h-[50vh] overflow-auto p-0`}>
                    <table className="w-full text-[11px]">
                      <thead className="sticky top-0 bg-[var(--t06)] text-left text-[var(--sl500)]">
                        <tr>{["Dosya", "Durum", "Boyut", "Beklenen özet", "Okunan özet"].map((h) => <th key={h} className="border-b border-[var(--t25)] px-2 py-1.5 font-semibold">{h}</th>)}</tr>
                      </thead>
                      <tbody>
                        {r.results.map((f) => (
                          <tr key={f.key}>
                            <td className="max-w-[280px] truncate border-b border-[var(--t18)] px-2 py-1 font-mono text-[10px] text-[var(--sl300)]" title={f.key}>{f.key}</td>
                            <td className={`border-b border-[var(--t18)] px-2 py-1 font-bold ${f.state === "saglam" ? "text-[var(--ac-emerald300)]" : "text-[var(--ac-rose300)]"}`}>{f.state}</td>
                            <td className="border-b border-[var(--t18)] px-2 py-1 font-mono text-[10px] text-[var(--sl400)]">{formatBytes(f.size)}</td>
                            <td className="border-b border-[var(--t18)] px-2 py-1 font-mono text-[9.5px] text-[var(--sl500)]">{f.expected ? `${f.expected.slice(0, 16)}…` : "—"}</td>
                            <td className="border-b border-[var(--t18)] px-2 py-1 font-mono text-[9.5px] text-[var(--sl500)]">{f.actual ? `${f.actual.slice(0, 16)}…` : "—"}</td>
                          </tr>
                        ))}
                        {r.results.length === 0 && <tr><td colSpan={5} className="px-2 py-4 text-center text-[var(--sl500)]">Doğrulanacak dosya yok — depo boş olabilir.</td></tr>}
                      </tbody>
                    </table>
                  </div>
                </div>
              );
            })()}
            <div className={`${card} space-y-2`} data-testid="dr-ledger-card">
              <div className="flex flex-wrap items-center gap-2">
                <b className="text-sm text-[var(--sl100)]">DR defteri (hash zincirli)</b>
                <span className="text-[11px] text-[var(--sl500)]">
                  {ledger ? `${ledger.verify.entries} kayıt · ${ledger.verify.ok ? "zincir bütün" : `ZİNCİR KIRIK (sıra ${ledger.verify.brokenAt})`}${ledger.verify.truncated ? " · kırpılmış" : ""}` : "…"}
                </span>
                <div className="ml-auto flex flex-wrap gap-2">
                  <button data-testid="dr-ledger-append" className={`${btn} border border-emerald-400/40 text-[var(--ac-emerald200)] hover:bg-emerald-400/10`} onClick={() => void appendLedger()}>
                    Son tatbikatı deftere işle
                  </button>
                  <a className={`${btn} border border-[var(--sl400)]/40 text-[var(--sl300)]`} href={`${process.env.NEXT_PUBLIC_BASE_PATH ?? ""}/api/admin/backup/ledger?format=csv`}>⤓ CSV</a>
                  <a className={`${btn} border border-[var(--sl400)]/40 text-[var(--sl300)]`} href={`${process.env.NEXT_PUBLIC_BASE_PATH ?? ""}/api/admin/backup/ledger?format=jsonl`}>⤓ JSONL</a>
                </div>
              </div>
              {ledgerMsg && <div className="rounded-lg border border-amber-400/30 bg-amber-400/5 px-3 py-2 text-[11px] text-[var(--ac-amber200)]">{ledgerMsg}</div>}
              {ledger && ledger.entries.length > 0 ? (
                <div className="max-h-[32vh] overflow-auto rounded border border-[var(--t25)]">
                  <table className="w-full text-[11px]">
                    <thead className="sticky top-0 bg-[var(--t06)] text-left text-[var(--sl500)]">
                      <tr>{["Sıra", "Zaman", "İşleyen", "Tür", "Özet", "Kayıt özeti"].map((h) => <th key={h} className="border-b border-[var(--t25)] px-2 py-1.5 font-semibold">{h}</th>)}</tr>
                    </thead>
                    <tbody>
                      {[...ledger.entries].reverse().slice(0, 20).map((e) => (
                        <tr key={e.seq}>
                          <td className="border-b border-[var(--t18)] px-2 py-1 font-mono text-[10px] text-[var(--sl400)]">{e.seq}</td>
                          <td className="border-b border-[var(--t18)] px-2 py-1 text-[10.5px] text-[var(--sl300)]">{new Date(e.at).toLocaleString("tr-TR")}</td>
                          <td className="border-b border-[var(--t18)] px-2 py-1 text-[10.5px] text-[var(--sl300)]">{e.by}</td>
                          <td className="border-b border-[var(--t18)] px-2 py-1 font-mono text-[10px] text-[var(--sl400)]">{e.kind}</td>
                          <td className="max-w-[320px] truncate border-b border-[var(--t18)] px-2 py-1 text-[10.5px] text-[var(--sl400)]" title={e.summary}>{e.summary}</td>
                          <td className="border-b border-[var(--t18)] px-2 py-1 font-mono text-[9.5px] text-[var(--sl500)]">{e.hash.slice(0, 12)}…</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <p className="text-[11px] text-[var(--sl500)]">Defter boş — tatbikat koştuktan sonra «Son tatbikatı deftere işle» ile kayıt ekleyin. Aynı kayıt iki kez işlenmez.</p>
              )}
              <p className="text-[10.5px] leading-relaxed text-[var(--sl500)]">
                Her kayıt önceki kaydın özetini taşır; satır değişirse zincir kırılır ve panel bunu gösterir. Bu defter uygulama içi bütünlük kanıtıdır —
                kurumun kendi (e-imzalı) DR defterine aktarım ve dış zaman damgası kurumun sorumluluğundadır.
              </p>
            </div>
            <div className={`${card} space-y-1 text-[11px] leading-relaxed text-[var(--sl400)]`}>
              <b className="text-[var(--sl200)]">DR kontrol listesi</b>
              <ul className="list-disc space-y-0.5 pl-4">
                <li>Veritabanı: <code>pg_dump</code> günlük; geri yükleme ayrı sunucuda denenmeli.</li>
                <li>Şifreleme anahtarı: <code>DATA_ENCRYPTION_KEYS</code> yedekten <b>ayrı</b> saklanır (anahtarsız yedek açılamaz).</li>
                <li>Nesne deposu: sürümleme + Object Lock (WORM); duruşu «Duruşu denetle (yazma sondası)» ile kanıtlayın.</li>
                <li>Tatbikat kaydı: her çalıştırma denetim zincirine <code>backup.drill</code> olarak, deftere işlenen kayıt <code>backup.ledger</code> olarak yazılır.</li>
              </ul>
            </div>
          </div>
        )}

        {tab === "indications" && (
          <div className="mt-4">
            <IndicationCatalogPanel onFlash={flash} />
          </div>
        )}
        {tab === "packages" && (
          <div className="mt-4">
            <TemplatePackagesPanel onFlash={flash} />
          </div>
        )}
        {tab === "icd" && (
          <div className="mt-4">
            <IcdCodingPanel onFlash={flash} />
          </div>
        )}
        {tab === "dictate" && (
          <div className="mt-4">
            <DictateDictionaryPanel onFlash={flash} />
          </div>
        )}
        {tab === "sharing" && (
          <div className="mt-4 space-y-3">
            <div className={`${card} flex flex-wrap items-center gap-2`}>
              <b className="text-sm text-[var(--sl100)]">Süreli paylaşım bağlantıları</b>
              <span className="text-[11px] text-[var(--sl500)]">yalnız onaylı rapor paylaşılır; her erişim sayılır ve denetlenir</span>
              <button className={`${btn} ml-auto border border-[var(--sl500)]/40 text-[var(--sl300)]`} onClick={() => void loadShares()}>↻ Yenile</button>
            </div>
            <div className={`${card} space-y-2`} data-testid="share-policy">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <b className="text-xs text-[var(--sl200)]">Kurum politikası · erişim kodu, süre ve görüntüleme</b>
                <span className="text-[10.5px] text-[var(--sl500)]">yalnız yeni bağlantılara uygulanır</span>
              </div>
              <div className="flex flex-wrap items-center gap-2 text-[11px]">
                <label className="flex items-center gap-1">
                  <input type="checkbox" checked={sharePol.requireCode} onChange={(e) => setSharePol((p) => ({ ...p, requireCode: e.target.checked }))} />
                  Erişim kodu zorunlu
                </label>
                <label className="flex items-center gap-1">
                  En fazla süre
                  <select
                    className={input}
                    value={sharePol.maxTtlHours}
                    onChange={(e) => setSharePol((p) => ({ ...p, maxTtlHours: Number(e.target.value) }))}
                  >
                    {[24, 72, 168, 720].map((h) => <option key={h} value={h}>{h} saat ({Math.round(h / 24)} gün)</option>)}
                  </select>
                </label>
                <label className="flex items-center gap-1">
                  Görüntüleme tavanı
                  <select
                    className={input}
                    value={sharePol.maxViewsCap ?? ""}
                    onChange={(e) => setSharePol((p) => ({ ...p, maxViewsCap: e.target.value === "" ? null : Number(e.target.value) }))}
                  >
                    <option value="">tavan yok</option>
                    {[1, 3, 5, 10, 25, 100].map((n) => <option key={n} value={n}>en fazla {n} görüntüleme</option>)}
                  </select>
                </label>
                <button disabled={sharePolBusy} onClick={() => void saveSharePolicy()} className={`${btn} bg-cyan-400/15 text-[var(--ac-cyan200)] ring-1 ring-cyan-400/40 disabled:opacity-40`}>Politikayı kaydet</button>
              </div>
              <p className="text-[10px] leading-relaxed text-[var(--sl500)]">
                Kod zorunluysa paylaşım oluşturma isteği kodsuz reddedilir (400 <code>kod-zorunlu</code>); süre tavanı aşılırsa 400 <code>sure-politika</code>;
                görüntüleme tavanı varsa tavan üstü **ve sınırsız** bağlantı da reddedilir (400 <code>goruntuleme-politika</code>).
                Politika değişikliği denetime <code>share.policy</code> olarak yazılır; mevcut bağlantılar geriye dönük kapatılmaz (gerekirse tek tek kapatın).
                Kod 6 hanelidir ve tek faktördür — kimlik doğrulaması değildir.
              </p>
            </div>
            {sharesErr && <div className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-[var(--ac-rose200)]">{sharesErr}</div>}
            {(() => {
              const now = new Date();
              const active = shares.filter((x) => !x.revokedAt && new Date(x.expiresAt) > now).length;
              const revoked = shares.filter((x) => x.revokedAt).length;
              const expired = shares.length - active - revoked;
              const accesses = shares.reduce((n, x) => n + (x.accessCount ?? 0), 0);
              return (
                <div className="grid gap-2 grid-cols-2 lg:grid-cols-4">
                  {[["Bağlantı", shares.length], ["Aktif", active], ["Kapatıldı", revoked], ["Erişim (toplam)", accesses]].map(([l, v]) => (
                    <div key={String(l)} className={card}>
                      <div className="text-[10px] uppercase tracking-wide text-[var(--sl500)]">{l}</div>
                      <div className="mt-0.5 font-mono text-xl font-black text-[var(--ac-cyan300)]">{String(v)}</div>
                    </div>
                  ))}
                </div>
              );
            })()}
            {expiredHint(shares) && <p className="text-[10.5px] text-[var(--sl500)]">{expiredHint(shares)}</p>}
            <div className={`${card} overflow-x-auto p-0`}>
              <table className="w-full text-[11px]">
                <thead className="bg-[var(--t06)] text-left text-[var(--sl500)]">
                  <tr>{["Token", "Oluşturan", "Rapor", "Oluşturma", "Bitiş", "Durum", "Erişim", ""].map((h) => <th key={h} className="border-b border-[var(--t25)] px-2 py-1.5 font-semibold">{h}</th>)}</tr>
                </thead>
                <tbody>
                  {shares.map((x) => {
                    const rem = shareRemaining(x.expiresAt, x.revokedAt);
                    return (
                      <tr key={x.id} className="hover:bg-[var(--t14)]">
                        <td className="border-b border-[var(--t18)] px-2 py-1.5 font-mono text-[10px] text-[var(--sl300)]" title="Tam token yalnız oluşturma anında gösterilir">
                          {maskShareToken(x.token)}
                          {x.protected && <span className="ml-1" title="Alıcı erişim kodu gerekir">🔒</span>}
                          <a className="ml-1 text-[var(--ac-cyan400)] hover:underline" href={`${process.env.NEXT_PUBLIC_BASE_PATH ?? ""}/paylas/${x.token}`} target="_blank" rel="noreferrer">aç ↗</a>
                        </td>
                        <td className="border-b border-[var(--t18)] px-2 py-1.5 text-[var(--sl300)]">{x.createdByName || "—"}</td>
                        <td className="border-b border-[var(--t18)] px-2 py-1.5 font-mono text-[10px] text-[var(--sl400)]">{x.reportId ? `#${x.reportId}` : x.kind}</td>
                        <td className="border-b border-[var(--t18)] px-2 py-1.5 text-[10px] text-[var(--sl500)]">{new Date(x.createdAt).toLocaleString("tr-TR")}</td>
                        <td className="border-b border-[var(--t18)] px-2 py-1.5 text-[10px] text-[var(--sl500)]">{new Date(x.expiresAt).toLocaleString("tr-TR")}</td>
                        <td className={`border-b border-[var(--t18)] px-2 py-1.5 font-semibold ${x.revokedAt ? "text-[var(--sl500)]" : rem.hours === 0 ? "text-[var(--sl500)]" : "text-[var(--ac-emerald300)]"}`}>{rem.text}</td>
                        <td className="border-b border-[var(--t18)] px-2 py-1.5 font-mono text-[10px] text-[var(--sl400)]">
                          {x.accessCount}{x.maxAccessCount != null && <span className="text-[var(--sl500)]">/{x.maxAccessCount}</span>}{x.lastAccessAt ? <span className="ml-1 text-[var(--sl600)]">(son {new Date(x.lastAccessAt).toLocaleDateString("tr-TR")})</span> : null}
                        </td>
                        <td className="border-b border-[var(--t18)] px-2 py-1.5 text-right">
                          {!x.revokedAt && new Date(x.expiresAt) > new Date() ? (
                            <button className={`${btn} border border-rose-400/40 px-2 py-0.5 text-[var(--ac-rose300)] hover:bg-rose-400/10 disabled:opacity-40`} disabled={shareBusy === x.token} onClick={() => void revokeShareNow(x.token)}>Kapat</button>
                          ) : <span className="text-[10px] text-[var(--sl600)]">—</span>}
                        </td>
                      </tr>
                    );
                  })}
                  {shares.length === 0 && <tr><td colSpan={8} className="px-3 py-6 text-center text-[var(--sl500)]">Kayıtlı paylaşım bağlantısı yok. Rapor ekranındaki “Paylaş” düğmesi ya da görüntüleyicideki `Dışa aktar ▾ → Anonim kesit paylaş` ile oluşturulur.</td></tr>}
                </tbody>
              </table>
            </div>
            <p className="text-[10.5px] leading-relaxed text-[var(--sl500)]">
              Token tam olarak yalnız oluşturulduğu anda gösterilir; burada ilk 8 karakter görünür (denetim kaydıyla aynı).
              Bağlantı kapatıldığında süresi dolmamış olsa bile erişim anında reddedilir (410); görüntü paylaşımlarında
              kapalı bağlantının anonim JPEG paketi nesne deposundan da silinir. Görüntüleme limiti konan
              bağlantılarda limit dolunca yeni açılış 410 döner; o oturumun kareleri bir süre daha sunulur.
            </p>
          </div>
        )}

        {tab === "providers" && <IntegrationProviders />}

        {tab === "policy" && (
          <div className="space-y-4">
            <OrgShortcutPolicyPanel />
            <OrgDisplayPolicyPanel />
          </div>
        )}

        {tab === "integration" && settings && (
          <div className="mt-4 grid gap-4 md:grid-cols-2">
            <div className="md:col-span-2">
              <ResultPullSchedulePanel />
            </div>
            <div className="md:col-span-2">
              <FhirSeriesPanel />
            </div>
            <div className="md:col-span-2">
              <SwfMatrixPanel onFlash={flash} />
            </div>
            <div className={card}>
              <h2 className="text-sm font-bold text-[var(--sl100)]">PACS — DICOMweb (QIDO-RS / WADO-RS)</h2>
              {pacs && (
                <div className="mt-3 grid gap-2">
                  <div className="flex items-center gap-2">
                    <select
                      aria-label="PACS önceden ayarla"
                      className={`${input} shrink-0`}
                      value=""
                      onChange={(e) => {
                        const p = PACS_PRESETS[Number(e.target.value)];
                        if (!p) return;
                        setPacs({ ...pacs, ...p.fill, kind: p.kind, auth: { ...pacs.auth, ...(p.fill.auth ?? {}) } });
                        setPacsHint(p.hint);
                      }}
                    >
                      <option value="">Önceden ayarla…</option>
                      {PACS_PRESETS.map((p, i) => (
                        <option key={p.label} value={i}>{p.label}</option>
                      ))}
                    </select>
                    <input aria-label="PACS bağlantı adı" className={`${input} flex-1`} placeholder="Bağlantı adı (ör. Radyoloji PACS)" value={pacs.name} onChange={(e) => setPacs({ ...pacs, name: e.target.value })} />
                  </div>
                  <input aria-label="QIDO-RS kök adresi" className={input} placeholder="QIDO-RS kökü — ör. https://pacs.kurum.local/dicom-web" value={pacs.qidoRoot} onChange={(e) => setPacs({ ...pacs, qidoRoot: e.target.value })} />
                  <input aria-label="WADO-RS kök adresi (boşsa QIDO kökü kullanılır)" className={input} placeholder="WADO-RS kökü (farklıysa; boş bırakılırsa QIDO kökü kullanılır)" value={pacs.wadoRoot} onChange={(e) => setPacs({ ...pacs, wadoRoot: e.target.value })} />
                  <div className="flex flex-wrap items-center gap-2">
                    <select aria-label="Kimlik tipi" className={`${input} shrink-0`} value={pacs.auth.type} onChange={(e) => setPacs({ ...pacs, auth: { ...pacs.auth, type: e.target.value as PacsAuthType } })}>
                      {Object.entries(AUTH_LABELS).map(([k, v]) => (
                        <option key={k} value={k}>{v}</option>
                      ))}
                    </select>
                    {pacs.auth.type === "basic" && (
                      <>
                        <input aria-label="PACS kullanıcı adı" className={`${input} w-32`} placeholder="Kullanıcı adı" value={pacs.auth.username} onChange={(e) => setPacs({ ...pacs, auth: { ...pacs.auth, username: e.target.value } })} />
                        <input aria-label="PACS parolası" type="password" className={`${input} w-36`} placeholder={pacs.hasPassword ? "•••• (kayıtlı)" : "Parola"} value={pacs.auth.password} onChange={(e) => setPacs({ ...pacs, auth: { ...pacs.auth, password: e.target.value } })} />
                      </>
                    )}
                    {pacs.auth.type === "bearer" && (
                      <input aria-label="PACS bearer jetonu" type="password" className={`${input} flex-1`} placeholder={pacs.hasToken ? "•••• (kayıtlı)" : "Bearer token / OIDC jetonu"} value={pacs.auth.token} onChange={(e) => setPacs({ ...pacs, auth: { ...pacs.auth, token: e.target.value } })} />
                    )}
                    {pacs.auth.type === "header" && (
                      <>
                        <input aria-label="Kimlik başlığı adı (ör. X-Api-Key)" className={`${input} w-40`} placeholder="Başlık adı (X-Api-Key)" value={pacs.auth.headerName} onChange={(e) => setPacs({ ...pacs, auth: { ...pacs.auth, headerName: e.target.value } })} />
                        <input aria-label="Kimlik başlığı değeri" type="password" className={`${input} flex-1`} placeholder={pacs.hasHeader ? "•••• (kayıtlı)" : "Başlık değeri"} value={pacs.auth.headerValue} onChange={(e) => setPacs({ ...pacs, auth: { ...pacs.auth, headerValue: e.target.value } })} />
                      </>
                    )}
                  </div>
                  <details className="rounded border border-[var(--t25)] p-2">
                    <summary className="cursor-pointer text-[11px] text-[var(--sl400)]">TLS / mTLS — kurumsal PACS (opsiyonel){pacs.tls.clientCertPem || pacs.hasClientKey ? " · kayıtlı" : ""}</summary>
                    <div className="mt-2 grid gap-1.5">
                      <textarea aria-label="Kurumsal CA sertifikası (PEM)" className={`${input} h-14 w-full font-mono text-[10px]`} placeholder="CA (PEM) — kurumsal CA'nın kök/ara sertifikası; boşsa sistem CA'ları kullanılır" value={pacs.tls.caPem} onChange={(e) => setPacs({ ...pacs, tls: { ...pacs.tls, caPem: e.target.value } })} />
                      <textarea aria-label="İstemci sertifikası (PEM)" className={`${input} h-14 w-full font-mono text-[10px]`} placeholder="İstemci sertifikası (PEM) — mTLS isteyen PACS'lar için; anahtarla birlikte verilmeli" value={pacs.tls.clientCertPem} onChange={(e) => setPacs({ ...pacs, tls: { ...pacs.tls, clientCertPem: e.target.value } })} />
                      <textarea aria-label="İstemci özel anahtarı (PEM)" className={`${input} h-14 w-full font-mono text-[10px]`} placeholder={pacs.hasClientKey ? "•••• (kayıtlı — değiştirmek için yapıştırın)" : "İstemci özel anahtarı (PEM) — sunucuda AES-256-GCM ile şifreli saklanır"} value={pacs.tls.clientKeyPem} onChange={(e) => setPacs({ ...pacs, tls: { ...pacs.tls, clientKeyPem: e.target.value } })} />
                      <p className="text-[10px] leading-snug text-[var(--sl500)]">AET/IP beyaz listesi, VPN ve AE başlığı PACS altyapısının işidir — notlar alanına yazın. CA/istemci sertifikası gizli değildir; özel anahtar şifrelenir ve yönetim ekranına geri gösterilmez. mTLS için sertifika ve anahtar birlikte girilmelidir.</p>
                    </div>
                  </details>
                  <label className="flex flex-wrap items-center gap-3 text-[11px] text-[var(--sl400)]">
                    <span className="flex items-center gap-1"><input type="checkbox" checked={pacs.allowSelfSigned} onChange={(e) => setPacs({ ...pacs, allowSelfSigned: e.target.checked })} /> self-signed sertifikaya izin ver</span>
                    <span className="flex items-center gap-1"><input type="checkbox" checked={pacs.includefield} onChange={(e) => setPacs({ ...pacs, includefield: e.target.checked })} /> includefield kullan</span>
                    <span className="flex items-center gap-1">sonuç sınırı
                      <input type="number" min={1} max={1000} className={input} style={{ width: 72 }} value={pacs.limit} onChange={(e) => setPacs({ ...pacs, limit: Number(e.target.value) || 50 })} />
                    </span>
                  </label>
                  <input aria-label="Modality Worklist kök adresi" className={input} placeholder="MWL kökü (farklıysa) — ör. https://pacs/dcm4chee-arc/aets/AET/rs" value={mwlEndpoints.mwlRoot} onChange={(e) => setMwlEndpoints({ ...mwlEndpoints, mwlRoot: e.target.value })} />
                  <input aria-label="DIMSE C-FIND köprü adresi" className={input} placeholder="DIMSE C-FIND köprüsü — ör. http://127.0.0.1:2580/cfind" value={mwlEndpoints.dimseUrl} onChange={(e) => setMwlEndpoints({ ...mwlEndpoints, dimseUrl: e.target.value })} />
                  <p className="text-[10.5px] text-[var(--sl500)]">İş listesi (MWL) bu sırayla denenir: MWL kökü → DICOMweb → DIMSE köprüsü. Köprü süreci: <code className="text-[var(--sl400)]">npm run mwl:cfind</code>. Köprü ayarını kaydetmek için aşağıdaki Kaydet düğmesi tüm alanları yazar.</p>
                  <textarea aria-label="PACS kurum notları (AE başlığı, port, conformance)" className={`${input} h-16 w-full resize-none`} placeholder="Kurum notları (AE başlığı, port, conformance statement vb.)" value={pacs.notes} onChange={(e) => setPacs({ ...pacs, notes: e.target.value })} />
                  {pacsHint && <p className="text-[11px] text-[var(--ac-cyan300)]/90">💡 {pacsHint}</p>}
                  <div className="flex flex-wrap items-center gap-2">
                    <button className={`${btn} bg-cyan-500 text-[var(--sl950)]`} onClick={() => void savePacs()}>Kaydet</button>
                    <button className={`${btn} bg-[var(--sl700)] text-[var(--sl100)] disabled:opacity-50`} disabled={pacsTesting} onClick={() => void testPacs()}>
                      {pacsTesting ? "Test ediliyor…" : "Bağlantıyı test et"}
                    </button>
                    <span className="text-[10.5px] text-[var(--sl500)]">{settings.env.pacsAuth ? "ortam: PACS_AUTH_HEADER tanımlı" : "ortam: PACS_AUTH_HEADER yok"}</span>
                  </div>
                  <RetrievalQueuePanel />
                  {pacsTest && (
                    <ul className="grid gap-1">
                      {pacsTest.steps.map((s, i) => (
                        <li key={`${s.name}-${i}`} className={`rounded border px-2 py-1 text-[11px] ${s.ok ? "border-emerald-500/30 bg-emerald-500/10 text-[var(--ac-emerald200)]" : "border-rose-500/30 bg-rose-500/10 text-[var(--ac-rose200)]"}`}>
                          <b>{s.name}</b> {s.http !== null ? `· HTTP ${s.http}` : "· ağ"}{s.ms ? ` · ${s.ms} ms` : ""} — {s.message}
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              )}
              <p className="mt-3 text-[11px] text-[var(--sl500)]">
                Kimlik bilgileri sunucuda AES-256-GCM ile şifrelenir; istekler tarayıcıdan değil uygulama sunucusundan gider (CORS/PHI riski yok).
                DIMSE (C-FIND/C-MOVE) **doğrudan** desteklenmez: geri çekme işleri yukarıdaki kuyruğa yazılır ve taşımayı köprü süreci
                (<code>npm run dimse:bridge</code>, dcm4che <code>findscu</code>/<code>movescu</code>) yapar. Kuyruk yalnız meta veri tutar (hasta kimliği
                ve görüntü baytı saklanmaz). DICOMweb uçları doğrudan kullanılabilir.
              </p>
            </div>
            <div className={card}>
              <h2 className="text-sm font-bold text-[var(--sl100)]">Kritik bulgu bildirimi (e-posta · SMS · çağrı · webhook)</h2>
              <input aria-label="Kritik bulgu webhook adresi" id="hook" defaultValue={settings.criticalWebhookUrl} placeholder="https://… (eski tek webhook, POST JSON)" className={`${input} mt-3 w-full`} />
              <p className="mt-2 text-[11px] text-[var(--sl500)]">Kritik/yüksek aday bulguda uygulama içi bildirim + aşağıdaki kanallara POST. Aynı olay tüm kanallara <b>kimliksiz</b> gider (önem, çalışma UID, modalite, kısa mesaj) — hasta adı/numarası gönderilmez. Kurumun SMTP relay&apos;i, SMS/pager ağ geçidi veya mobil-push köprüsü tek bir HTTP uç noktası olarak tanımlanır.</p>
              <textarea aria-label="Bildirim kanalları (JSON)" id="chans" defaultValue={settings.notifyChannels} rows={8} spellCheck={false}
                placeholder={'[\n  {"kind":"email","url":"https://mail.kurum.local/notify","to":"radyolog@kurum.local","minSeverity":"yuksek"},\n  {"kind":"sms","url":"https://sms.kurum.local/send","to":"+90555…"},\n  {"kind":"pager","url":"https://pager.kurum.local/push","to":"0042","minSeverity":"kritik"},\n  {"kind":"webhook","url":"https://bridge.kurum.local/push","minSeverity":"orta"}\n]'}
                className={`${input} mt-3 w-full font-mono text-[11px]`} />
              <p className="mt-1 text-[10.5px] text-[var(--sl500)]">Varsayılan eşikler: webhook/e-posta <b>yüksek</b>, SMS/çağrı <b>kritik</b>. <code>enabled:false</code> ile kanalı kapatabilirsiniz. Geçersiz kayıt listeyi bozmaz; hata mesajı gösterilir.</p>
              {!!settings.notifyChannelErrors?.length && (
                <ul className="mt-2 space-y-0.5 text-[11px] text-[var(--ac-amber300)]">{settings.notifyChannelErrors.map((e, i) => <li key={i}>⚠ {e}</li>)}</ul>
              )}
              {notifyTest && (
                <ul className="mt-2 space-y-0.5 text-[11px]">
                  {notifyTest.results.length === 0 && <li className="text-[var(--sl400)]">Tanımlı kanal yok — test gönderilmedi.</li>}
                  {notifyTest.results.map((r) => (
                    <li key={r.id} className={r.ok ? "text-[var(--ac-emerald300)]" : "text-[var(--ac-rose300)]"}>
                      {r.ok ? "✓" : "✕"} {r.id} ({r.kind}) {r.status !== null ? `· HTTP ${r.status}` : "· ağ"} · {r.ms} ms{r.error ? ` — ${r.error}` : ""}
                    </li>
                  ))}
                </ul>
              )}
              <div className="mt-3 flex gap-2">
                <button className={`${btn} bg-cyan-500 text-[var(--sl950)]`} onClick={() => void saveSettings({ criticalWebhookUrl: (document.getElementById("hook") as HTMLInputElement).value, notifyChannels: (document.getElementById("chans") as HTMLTextAreaElement).value })}>Kaydet</button>
                <button className={`${btn} border border-cyan-400/40 text-[var(--ac-cyan200)] hover:bg-cyan-400/10`} disabled={notifyTesting}
                  onClick={async () => {
                    setNotifyTesting(true); setNotifyTest(null);
                    const r = await api<{ error?: string; results: { id: string; kind: string; ok: boolean; status: number | null; ms: number; error?: string }[] }>("/api/notifications/test", { method: "POST" });
                    setNotifyTesting(false);
                    if (!r.ok) { flash(r.data.error ?? "Test gönderilemedi"); setNotifyTest({ results: [] }); return; }
                    setNotifyTest({ results: r.data.results });
                    flash(r.data.results.every((x) => x.ok) ? "Test iletildi" : "Bazı kanallar başarısız");
                  }}>{notifyTesting ? "Gönderiliyor…" : "Test gönder"}</button>
              </div>
              <div className="mt-3 rounded border border-[var(--t25)] p-2" data-testid="notify-outbox">
                <div className="flex flex-wrap items-center gap-2">
                  <b className="text-[11px] text-[var(--sl200)]">Teslim kuyruğu</b>
                  <span className="text-[10px] text-[var(--sl500)]">
                    başarısız gönderim 30 sn → 2 dk → 10 dk yeniden denenir; 4. hatada ölü mektup
                  </span>
                  <button className={`${btn} ml-auto border border-[var(--sl500)]/40 text-[var(--sl300)]`} onClick={() => void loadOutbox()} aria-label="Teslim kuyruğunu yenile" title="Teslim kuyruğunu yenile">↻</button>
                  <button className={`${btn} border border-cyan-400/40 text-[var(--ac-cyan200)] hover:bg-cyan-400/10`} disabled={outboxBusy}
                    onClick={async () => {
                      setOutboxBusy(true);
                      const r = await api<{ ran?: boolean; due?: number; sent?: number; failed?: number; dead?: number; remaining?: number; error?: string }>("/api/notifications/outbox/retry", { method: "POST" });
                      setOutboxBusy(false);
                      flash(r.ok ? `Kuyruk: ${r.data.due ?? 0} vade, ${r.data.sent ?? 0} iletildi, ${r.data.failed ?? 0} başarısız${r.data.error ? ` — ${r.data.error}` : ""}` : (r.data.error ?? "Kuyruk denenemedi (CRON_SECRET gerekebilir)"));
                      await loadOutbox();
                    }}>{outboxBusy ? "Deneniyor…" : "Şimdi dene"}</button>
                </div>
                {outbox && (
                  <div className="mt-1.5 text-[10.5px] text-[var(--sl400)]">
                    {outbox.summary.pending} bekleyen · {outbox.summary.due} vadesi gelmiş · {outbox.summary.dead} ölü mektup · {outbox.summary.delivered} teslim
                    {outbox.summary.nextAt ? ` · sonraki deneme ${new Date(outbox.summary.nextAt).toLocaleString("tr-TR")}` : ""}
                    {outbox.summary.lastError ? ` · son hata: ${outbox.summary.lastError}` : ""}
                    {outbox.skipped > 0 ? ` · ${outbox.skipped} bozuk satır atlandı` : ""}
                  </div>
                )}
                {outbox && outbox.items.length > 0 && (
                  <ul className="mt-1 space-y-0.5 text-[10px]">
                    {outbox.items.map((it) => (
                      <li key={it.key} className={it.state === "olu" ? "text-[var(--ac-rose300)]" : it.state === "bekliyor" ? "text-[var(--ac-amber300)]" : "text-[var(--sl500)]"}>
                        {it.state === "olu" ? "✕ ölü" : it.state === "bekliyor" ? "⏳" : "✓"} {it.channelId} ({it.kind} → {it.target}) · {it.attempts}. deneme · {it.event}
                        {it.lastError ? ` — ${it.lastError}` : ""}
                      </li>
                    ))}
                  </ul>
                )}
                <p className="mt-1 text-[10px] text-[var(--sl500)]">Kuyruk yalnız kimliksiz olay gövdesini saklar; hedef adres maskeli gösterilir, denetime sayaç yazılır.</p>
              </div>
              {/* ── Mobil/web push (a-notify) ─────────────────────────────── */}
              <div className="mt-3 rounded border border-[var(--t25)] p-2" data-testid="push-subscriptions">
                <div className="flex flex-wrap items-center gap-2">
                  <b className="text-[11px] text-[var(--sl200)]">Mobil / web push</b>
                  <span className="text-[10px] text-[var(--sl500)]">VAPID · RFC 8291 aes128gcm · sağlayıcı SDK&apos;sı yok</span>
                  <button className={`${btn} ml-auto border border-[var(--sl500)]/40 text-[var(--sl300)]`} onClick={() => void loadPush()} aria-label="Push durumunu yenile" title="Push durumunu yenile">↻</button>
                </div>
                {!pushState ? (
                  <p className="mt-1 text-[10.5px] text-[var(--sl500)]">Durum yükleniyor…</p>
                ) : (
                  <>
                    <p className="mt-1 text-[10.5px] text-[var(--sl400)]">
                      {pushState.vapidConfigured
                        ? <b className="text-[var(--ac-emerald300)]">VAPID tanımlı</b>
                        : <b className="text-[var(--ac-amber300)]">VAPID tanımlı değil — push gönderilmez</b>}
                      {" · "}{pushState.settings.enabled ? "push açık" : "push kapalı"}
                      {" · eşik "}<b>{pushState.settings.minSeverity}</b>
                      {" · TTL "}{Math.round(pushState.settings.ttl / 60)} dk
                      {" · "}{pushState.summary.active} etkin abone
                      {pushState.summary.dead > 0 ? ` · ${pushState.summary.dead} ölü (temizlenir)` : ""}
                      {pushState.summary.failing > 0 ? ` · ${pushState.summary.failing} hatalı` : ""}
                      {" · hazırlık: "}{pushState.readiness.ready ? "✓" : `✗ ${pushState.readiness.reason}`}
                    </p>
                    {!pushState.vapidConfigured && (
                      <p className="mt-1 text-[10px] text-[var(--ac-amber300)]">
                        Kurulum: <code>VAPID_PUBLIC_KEY</code>, <code>VAPID_PRIVATE_KEY</code>, <code>VAPID_SUBJECT</code> ortam değişkenlerini tanımlayın.
                        Anahtar üretmek için <code>npm run vapid:keys</code>.
                      </p>
                    )}
                    {pushState.subscriptions.length > 0 && (
                      <ul className="mt-1 space-y-0.5 text-[10px]">
                        {pushState.subscriptions.map((sub) => (
                          <li key={sub.tag} className={sub.failCount > 0 ? "text-[var(--ac-amber300)]" : "text-[var(--sl400)]"}>
                            📱 {sub.label || "Cihaz"} · <code>{sub.tag}</code>
                            {" · "}{sub.lastOkAt ? `son teslim ${new Date(sub.lastOkAt).toLocaleString("tr-TR")}` : "henüz teslim yok"}
                            {sub.failCount > 0 ? ` · ${sub.failCount} hata` : ""}
                            <button className="ml-2 underline decoration-dotted" onClick={async () => {
                              setPushBusy(true);
                              const r = await api<{ removed?: boolean; error?: string }>("/api/notifications/push/unsubscribe", { method: "POST", body: JSON.stringify({ tag: sub.tag }) });
                              setPushBusy(false);
                              flash(r.ok ? "Abonelik silindi" : (r.data.error ?? "Silinemedi"));
                              await loadPush();
                            }} disabled={pushBusy}>sil</button>
                          </li>
                        ))}
                      </ul>
                    )}
                    <div className="mt-2 flex flex-wrap items-center gap-2">
                      <button className={`${btn} border border-cyan-400/40 text-[var(--ac-cyan200)] hover:bg-cyan-400/10`} disabled={pushBusy}
                        onClick={async () => {
                          setPushBusy(true); setPushMsg("");
                          const { subscribeToPush } = await import("@/lib/pushClient");
                          const r = await subscribeToPush();
                          setPushBusy(false);
                          setPushMsg(r.ok ? `Bu cihaz abone edildi (${r.tag ?? "kayıt"})` : (r.error ?? "Abone olunamadı"));
                          await loadPush();
                        }}>{pushBusy ? "İşleniyor…" : pushThisDevice ? "Bu cihazı yenile" : "Bu cihazı abone et"}</button>
                      {pushThisDevice && (
                        <button className={`${btn} border border-[var(--sl500)]/40 text-[var(--sl300)]`} disabled={pushBusy}
                          onClick={async () => {
                            setPushBusy(true); setPushMsg("");
                            const { unsubscribeFromPush } = await import("@/lib/pushClient");
                            const r = await unsubscribeFromPush();
                            setPushBusy(false);
                            setPushMsg(r.ok ? "Bu cihazın aboneliği kaldırıldı" : (r.error ?? "Kaldırılamadı"));
                            await loadPush();
                          }}>Bu cihazı çıkar</button>
                      )}
                      <span className="text-[10px] text-[var(--sl500)]">abone olmak tarayıcı bildirim izni ister</span>
                    </div>
                    {pushMsg && <p className="mt-1 text-[10.5px] text-[var(--ac-cyan300)]">{pushMsg}</p>}
                    <ul className="mt-1.5 space-y-0.5 text-[10px] text-[var(--sl500)]">
                      {pushState.limits.map((l, i) => <li key={i}>SINIR: {l}</li>)}
                    </ul>
                  </>
                )}
              </div>
            </div>
            <div className={card}>
              <h2 className="text-sm font-bold text-[var(--sl100)]">HBYS / RIS istem alımı</h2>
              <p className="mt-2 text-xs text-[var(--sl300)]">Durum: {settings.env.his ? <b className="text-[var(--ac-emerald300)]">etkin (HIS_API_KEY tanımlı)</b> : <b className="text-[var(--ac-amber300)]">kapalı — HIS_API_KEY tanımlayın</b>}</p>
              <pre className="mt-2 overflow-x-auto rounded bg-[var(--t45)] p-2 text-[10.5px] text-[var(--sl300)]">{`POST /api/his/orders\nx-api-key: <HIS_API_KEY>\n{"patientName":"…","patientId":"…","accessionNumber":"A123",\n "modality":"CT","bodyPart":"BEYİN","description":"Beyin BT"}`}</pre>
              <p className="mt-2 text-[11px] text-[var(--sl500)]">HL7 v2 (MLLP) alıcısı ayrı süreçle çalışır: <code>npm run hl7:mllp</code> (ORM^O01/ORU^R01 → ACK + sipariş). Modality Worklist: <code>npm run mwl:cfind</code> köprüsü ve Çalışma listesi → İş listesi (MWL). Rapor çıktısı: <code>/api/reports/&#123;id&#125;/fhir</code> (FHIR R4 DiagnosticReport).</p>
            </div>
            <div className={card}>
              <h2 className="text-sm font-bold text-[var(--sl100)]">Üretken yapay zeka (taslak izlenim)</h2>
              <p className="mt-2 text-xs text-[var(--sl300)]">Durum: {settings.env.llm ? <b className="text-[var(--ac-emerald300)]">etkin (LLM_API_URL + LLM_API_KEY)</b> : <b className="text-[var(--ac-amber300)]">yapılandırılmadı — kural tabanlı yedek kullanılır</b>}</p>
              <p className="mt-2 text-[11px] text-[var(--sl500)]">OpenAI uyumlu uç nokta. Yalnızca hekimin doğruladığı bulgu metinleri gönderilir; hasta adı/kimliği gönderilmez. Çıktı her zaman &quot;taslak&quot; etiketlidir. KVKK açısından yurt dışı aktarımı değerlendirin.</p>
            </div>
          </div>
        )}

        {tab === "compliance" && settings && (
          <div className="mt-4 space-y-2">
            <div className="rounded-xl border border-[var(--t30)] bg-[var(--t06)] p-4">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-sm font-bold text-[var(--sl100)]">Risk dosyası (ISO 14971) — otomatik özet</h2>
                <span className="rounded-full border border-cyan-400/40 bg-cyan-400/10 px-2 py-0.5 text-[10.5px] font-bold text-[var(--ac-cyan200)]">IEC 62304 önerisi: Sınıf {RISK.safetyClass}</span>
              </div>
              <div className="mt-2 grid grid-cols-2 gap-1 text-[11px] text-[var(--sl300)] sm:grid-cols-4">
                <div><span className="text-[var(--sl500)]">Toplam risk</span><div className="font-bold text-[var(--sl100)]">{RISK.total}</div></div>
                <div><span className="text-[var(--sl500)]">Başlangıçta kabul edilemez</span><div className="font-bold text-[var(--sl100)]">{RISK.initialUnacceptable}</div></div>
                <div><span className="text-[var(--sl500)]">ALARP</span><div className="font-bold text-[var(--ac-amber300)]">{RISK.residual.alarp}</div></div>
                <div><span className="text-[var(--sl500)]">Kalan kabul edilemez</span><div className={`font-bold ${RISK.residual["kabul-edilemez"] ? "text-[var(--ac-rose300)]" : "text-[var(--ac-emerald300)]"}`}>{RISK.residual["kabul-edilemez"]}</div></div>
              </div>
              <p className="mt-2 text-[11px] leading-relaxed text-[var(--sl400)]">
                {RISK.safetyClassRationale} Sınıf <b>öneridir</b>; resmî atama ve risk kabulü üreticidedir.
              </p>
              {RISK.unacceptableIds.length > 0 && (
                <p className="mt-1 rounded border border-rose-400/30 bg-rose-400/5 p-1.5 text-[11px] text-[var(--ac-rose200)]">
                  Kalan riski kabul edilemez: <b>{RISK.unacceptableIds.join(", ")}</b> — <code>docs/RISK_YONETIMI.md</code> §6 yazılı kabul gerekçesi olmadan kullanılamaz.
                </p>
              )}
              <p className="mt-1 text-[10.5px] text-[var(--sl500)]">
                Tablolar <code>npm run mdr:check</code> ile denetlenir (ÖKP = O × Ş, RR ≤ başlangıç, kabul gerekçesi, belge kayması). Bu kart sertifika/beyan değildir.
              </p>
            </div>
            <ComplianceTraceCard />
            <div className="flex flex-wrap items-center gap-3 rounded-lg border border-cyan-400/40 bg-cyan-400/5 p-3 text-xs text-[var(--sl200)]">
              <div className="min-w-0 flex-1">
                <b className="text-[var(--sl100)]">Uyum dosyası (kanıt özeti)</b>
                <div className="text-[11px] leading-relaxed text-[var(--sl400)]">
                  Amaçlanan kullanım, sınıflandırma durumu, test→gereksinim izlenebilirliği ve açık P0 maddeleri tek dosyada.
                  Testler dosya üretilirken çalıştırılmaz; atıflar test sonucu değildir. Sertifika/beyan değildir; indirme denetime yazılır.
                </div>
              </div>
              <button type="button" onClick={() => {
                // API indirmesi: bağlantı öğesi programatik tetiklenir (Content-Disposition eki).
                const a = document.createElement("a");
                a.href = "/api/admin/compliance/dossier?format=md";
                a.download = "";
                document.body.appendChild(a);
                a.click();
                a.remove();
              }} className="cursor-pointer rounded border border-cyan-400/50 px-2 py-1 text-[11px] font-bold text-[var(--ac-cyan200)] hover:bg-cyan-400/10">⬇ Markdown</button>
              <button type="button" onClick={() => {
                const a = document.createElement("a");
                a.href = "/api/admin/compliance/dossier?format=json";
                a.download = "";
                document.body.appendChild(a);
                a.click();
                a.remove();
              }} className="cursor-pointer rounded border border-[var(--t39)] px-2 py-1 text-[11px] text-[var(--sl300)] hover:bg-[var(--t26)]">⬇ JSON</button>
            </div>
            <div className="rounded-lg border border-amber-400/30 bg-amber-400/5 p-3 text-xs leading-relaxed text-[var(--ac-amber200)]">Aşağıdakiler <b>kodla tamamlanamayan</b>, kurum/üretici tarafından yürütülmesi gereken süreçlerdir. Bu liste yalnızca takip içindir; hukuki/regülasyon danışmanlığı değildir. Bulgu gösteren yapay zeka yazılımı çoğu yargı alanında tıbbi cihaz yazılımı sayılır.</div>
            {COMPLIANCE.map((c) => (
              <div key={c.id} className={`${card} flex items-center gap-3 py-3`}>
                <div className="min-w-0 flex-1"><div className="text-[12.5px] font-bold text-[var(--sl100)]">{c.t}</div>{c.h && <div className="text-[11px] text-[var(--sl500)]">{c.h}</div>}</div>
                <select aria-label={`${c.t} uyum durumu`} value={comp[c.id] ?? "yapilmadi"} onChange={(e) => { const n = { ...comp, [c.id]: e.target.value }; setComp(n); void saveSettings({ compliance: JSON.stringify(n) }); }} className={input}>
                  <option value="yapilmadi">Yapılmadı</option><option value="devam">Devam ediyor</option><option value="tamam">Tamamlandı</option>
                </select>
              </div>
            ))}
          </div>
        )}
      </main>
    </div>
  );
}
