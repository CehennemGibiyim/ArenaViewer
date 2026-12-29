"use client";

/**
 * Radyasyon dozu paneli (yeni modül).
 *
 * RDSR (X-Ray Radiation Dose SR) dosyalarını **tarayıcıda** okur; dosya sunucuya
 * gönderilmez. Değerler yalnızca belgede yazılanlardır; etkin doz yaklaşık
 * hesaptır ve DRL değerleri örnektir (düzenlenebilir). Klinik karar aracı değildir.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useFocusTrap } from "@/lib/useFocusTrap";
import { apiFetch } from "@/lib/csrfClient";
import { DRL_ORIGIN_LABEL, resolveDrl, type DrlOrigin, type DrlSet } from "@/lib/doseDrl";
import { CUM_LEVEL_LABEL, type CumLevel, type CumThresholds } from "@/lib/doseCumulative";
import {
  EFFECTIVE_DOSE_REGIONS, ORNEK_DRL, SOP_RADIATION_DOSE_SR,
  compareToDrl, doseSummaryText, effectiveDoseMsv, extractDoseReport, summarizeDose,
  type DoseReport, type DoseSrPick, type DoseSummary, type EffectiveDoseRegion,
} from "@/lib/dose";

interface Entry {
  report: DoseReport;
  summary: DoseSummary;
  file: string;
  sample: boolean;
}

const DRL_KEY = "atik_drl";

/** Sunucudan gelen kümülatif doz yanıtı (hasta kimliği taşımaz). */
interface CumPayload {
  patientKnown: boolean;
  thresholds: CumThresholds;
  summary: { totalDlp: number; studyCount: number; level: CumLevel; remainingToNext?: number; note: string };
  studies: { studyUid: string; totalDlp: number; capturedAt?: string; source?: string }[];
  /** Hasta kimlik eşleştirmesi (r-dose): yalnız numaralar, ad yok. */
  identity?: {
    patientId: string;
    canonical: string;
    aliases: string[];
    merged: boolean;
    cycle: boolean;
  } | null;
  note: string;
}

/** Eşleştirme gerekçesi seçenekleri (serbest metin yerine denetlenebilir ifade). */
const ALIAS_REASONS = [
  "Aynı hasta (eski/yeni numara)",
  "Yazım farkı düzeltmesi",
  "Birleşen hasta kaydı",
] as const;

/** Yazım-varyantı fark nedenlerinin kullanıcı etiketi (sunucu kodu → TR). */
const VARIANT_REASON_LABEL: Record<string, string> = {
  case: "harf farkı",
  separators: "ayırıcı farkı",
  "leading-zeros": "baştaki sıfırlar",
};

/** `/api/dose/quality` yanıtı — yalnız sayaçlar, hasta kimliği yok. */
interface QualityPayload {
  windowDays: number;
  studies: number;
  withDrl: number;
  exceeded: number;
  ratePct: number;
  noRegion: number;
  noDrl: number;
  invalid: number;
  byRegion: {
    region: string; label: string; studies: number; exceeded: number;
    ratePct: number; medianDlp: number; maxDlp: number; drlDlp: number;
  }[];
  byStation: {
    station: string; protocol: string; studies: number; exceeded: number;
    ratePct: number; medianDlp: number; named: number;
  }[];
  byStationTotal: number;
  stationUnknown: number;
  regionSource: { kurum: number; sozluk: number; yok: number };
  /** DRL onay izi (sürüm gözden geçirmesi). */
  drlReview?: {
    pending: number; approved: number; rejected: number; revoked?: number; latestPending: boolean;
    mode?: "izin" | "zorunlu";
    latest?: { id: number; savedByName: string; savedAt: string; status: string };
  };
  unmatched: { label: string; studies: number }[];
  note: string;
}

/** `/api/dose/drl/history` yanıtı — DRL sürüm geçmişi. */
interface DrlHistoryPayload {
  rows: {
    id: number; scope: "kurum" | "genel";
    entries: { region: EffectiveDoseRegion; ctdiVol?: number; dlp?: number }[];
    changes: { region: string; field: "ctdiVol" | "dlp"; from?: number; to?: number }[];
    changeCount: number; savedByName: string; savedAt: string;
    status: "bekliyor" | "onaylandi" | "reddedildi" | "geri_alindi";
    savedById: number; approvedByName?: string; approvedAt?: string;
    rejectReason?: string; rejectedByName?: string; rejectedAt?: string;
    revokeReason?: string; revokedByName?: string; revokedAt?: string;
    canApprove: boolean;
    canRevoke: boolean;
    /** Kurum politikası geri almayı engelliyorsa gerekçe (düğme yok ≠ kural yok). */
    revokeError?: string;
  }[];
  skipped: number;
  counts: { eklendi: number; degisti: number; kaldirildi: number };
  review?: { pending: number; approved: number; rejected: number; revoked?: number; latestPending: boolean };
  /** Kurum geri alma politikası. */
  revoke?: { mode: "izin" | "ayri_kisi"; label: string };
  at?: string;
  effective?: { entries: { region: EffectiveDoseRegion; ctdiVol?: number; dlp?: number }[]; savedAt: string } | null;
  note?: string;
}

/** `/api/dose/drl/queue` yanıtı — onay bekleyen sürümler (yaşlarıyla). */
interface DrlQueuePayload {
  pending: number; mine: number; others: number; stale: number;
  oldestDays: number; oldestAt: string | null;
  items: {
    id: number; savedByName: string; savedAt: string;
    ageDays: number; stale: boolean; changeCount: number;
    canApprove: boolean; bySelf: boolean; blockedReason?: string;
  }[];
  mode?: "izin" | "zorunlu";
  ready: boolean;
  note: string | null;
  lastNotifyAt?: string | null;
  notifyChannels?: number;
  /** Kişi bazlı atama: kuyruk bildirimi kime yönlendiriliyor (yetki devri değil). */
  assignee?: string | null;
}

/** `/api/dose/drl/queue/assignee` yanıtı — atama + adaylar (e-posta adresi dönmez). */
interface DrlAssigneePayload {
  assignee: string | null;
  candidates: { username: string; role: string; hasEmail: boolean }[];
  note: string;
}

/** `/api/dose/region-map` yanıtı (kurum eşlemeleri). */
interface RegionMapPayload {
  entries: { match: string; region: EffectiveDoseRegion }[];
  scope: "kurum" | "genel" | "yok";
  canEdit: boolean;
  updatedBy?: string;
  updatedAt?: string;
  note?: string;
}

const cumLevelStyle: Record<CumLevel, string> = {
  normal: "border-emerald-400/40 bg-emerald-500/10 text-emerald-200",
  bilgi: "border-amber-400/40 bg-amber-400/10 text-amber-200",
  uyari: "border-rose-400/40 bg-rose-500/15 text-rose-200",
};

type DrlValues = Partial<Record<EffectiveDoseRegion, { ctdiVol?: number; dlp?: number }>>;

function defaults(): DrlValues {
  const out: DrlValues = {};
  for (const d of ORNEK_DRL) out[d.region] = { ctdiVol: d.ctdiVol, dlp: d.dlp };
  return out;
}

function loadDrl(): DrlValues {
  try {
    const raw = window.localStorage.getItem(DRL_KEY);
    if (!raw) return defaults();
    const parsed = JSON.parse(raw) as Record<string, { ctdiVol?: unknown; dlp?: unknown }>;
    const out: DrlValues = {};
    for (const r of EFFECTIVE_DOSE_REGIONS) {
      const v = parsed?.[r.id];
      const num = (x: unknown) => (typeof x === "number" && Number.isFinite(x) && x > 0 ? x : undefined);
      const ctdiVol = num(v?.ctdiVol); const dlp = num(v?.dlp);
      if (ctdiVol !== undefined || dlp !== undefined) out[r.id] = { ctdiVol, dlp };
    }
    return Object.keys(out).length ? out : defaults();
  } catch {
    return defaults();
  }
}

const levelStyle: Record<string, string> = {
  ustunde: "border-rose-400/40 bg-rose-500/15 text-rose-200",
  yakinda: "border-amber-400/40 bg-amber-400/10 text-amber-200",
  altinda: "border-emerald-400/40 bg-emerald-500/10 text-emerald-200",
};
const levelLabel: Record<string, string> = { ustunde: "DRL üstünde", yakinda: "DRL yakınında", altinda: "DRL altında" };

/**
 * @param studyUid Açık çalışmanın StudyInstanceUID'si. Verilirse PACS'tan
 *   RDSR **otomatik** aranır (QIDO-RS + WADO-RS); verilmezse yalnız dosya yolu.
 */
export default function DosePanel({ open, onClose, studyUid }: { open: boolean; onClose: () => void; studyUid?: string }) {
  // Erişilebilirlik: odak tuzağı tüm diyalog panellerinde zorunlu (a11y testi).
  const dialogRef = useRef<HTMLDivElement>(null);
  useFocusTrap(dialogRef);
  const [entries, setEntries] = useState<Entry[]>([]);
  const [active, setActive] = useState(0);
  const [region, setRegion] = useState<EffectiveDoseRegion | "">("");
  const [drl, setDrl] = useState<DrlValues>(() => (typeof window === "undefined" ? defaults() : loadDrl()));
  /**
   * Kurum DRL'si (sunucu). Kişisel `drl` değerlerinin **üstündedir**; ikisi de
   * yoksa örnek değerler kullanılır (`resolveDrl`). `null` = henüz yüklenmedi.
   */
  const [serverDrl, setServerDrl] = useState<DrlSet | null>(null);
  const [drlScope, setDrlScope] = useState<"kurum" | "genel" | "yok">("yok");
  const [canEditDrl, setCanEditDrl] = useState(false);
  /** Kaydedilmemiş düzenlemeler: panelde gösterilen değer, sunucuya gitmeden. */
  const [draft, setDraft] = useState<Partial<Record<EffectiveDoseRegion, { ctdiVol?: number; dlp?: number }>>>({});
  const [drlMsg, setDrlMsg] = useState("");
  const [drlBusy, setDrlBusy] = useState(false);
  /** Hastanın kayıtlı çalışmalarındaki kümülatif doz (sunucu). */
  const [cum, setCum] = useState<CumPayload | null>(null);
  const [cumBusy, setCumBusy] = useState(false);
  const [cumMsg, setCumMsg] = useState("");
  /** Kimlik eşleştirme (r-dose): başka numara → bu çalışmanın hastası. */
  const [aliasInput, setAliasInput] = useState("");
  const [aliasReason, setAliasReason] = useState<string>(ALIAS_REASONS[0]);
  const [aliasBusy, setAliasBusy] = useState(false);
  const [aliasMsg, setAliasMsg] = useState("");
  /** Yazım-varyantı önerileri (r-dose): yalnız aday; onay ayrı işlemdir. */
  const [suggestions, setSuggestions] = useState<{ forStudyUid: string; items: { patientId: string; reasons: string[] }[] }>({
    forStudyUid: "",
    items: [],
  });
  const [suggTick, setSuggTick] = useState(0);
  /** Kurum doz kalitesi (bölüm geneli DRL aşım oranı; hasta verisi yok). */
  const [quality, setQuality] = useState<QualityPayload | null>(null);
  const [qualityDays, setQualityDays] = useState(90);
  const [qualityMsg, setQualityMsg] = useState("");
  const [qualityTick, setQualityTick] = useState(0);
  /** Kurum bölge eşlemeleri (gövde bölümü metni → DRL bölgesi). */
  const [regionMap, setRegionMap] = useState<RegionMapPayload | null>(null);
  const [mapMsg, setMapMsg] = useState("");
  const [mapBusy, setMapBusy] = useState(false);
  /** DRL sürüm geçmişi (yalnız radyolog/yönetici görür). */
  const [history, setHistory] = useState<DrlHistoryPayload | null>(null);
  const [histOpen, setHistOpen] = useState(false);
  const [histBusy, setHistBusy] = useState(false);
  const [histMsg, setHistMsg] = useState("");
  const [histAt, setHistAt] = useState("");
  /** Kurum onay politikası (`izin` hemen geçerli / `zorunlu` onay şart). */
  const [approvalMode, setApprovalMode] = useState<"izin" | "zorunlu">("izin");
  const [approvalBusy, setApprovalBusy] = useState(false);
  /** Sürüm başına reddetme gerekçesi. */
  const [rejectDraft, setRejectDraft] = useState<Record<number, string>>({});
  /** Onay kuyruğu (yalnız radyolog/yönetici; uç rolü kendisi denetler). */
  const [queue, setQueue] = useState<DrlQueuePayload | null>(null);
  const [queueMsg, setQueueMsg] = useState("");
  const [notifyBusy, setNotifyBusy] = useState(false);
  /** Kuyruk ataması (kişi bazlı; radyolog/yönetici seçer). */
  const [assigneeBox, setAssigneeBox] = useState<DrlAssigneePayload | null>(null);
  /** Eşlenemeyen satır için seçilen bölge (kaydetmeden). */
  const [mapDraft, setMapDraft] = useState<Record<string, EffectiveDoseRegion | "">>({});
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  const closeRef = useRef<HTMLButtonElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!open) return;
    closeRef.current?.focus();
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") { e.preventDefault(); onClose(); } };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  const persistDrl = useCallback((next: DrlValues) => {
    setDrl(next);
    try { window.localStorage.setItem(DRL_KEY, JSON.stringify(next)); } catch { /* depolama kapalı */ }
  }, []);

  /**
   * Kurum DRL'sini sunucudan ister (durum yazmaz — effect'te senkron setState
   * `react-hooks/set-state-in-effect` kuralını tetikler; yanıt beklenir sonra yazılır).
   */
  const fetchDrl = useCallback(async () => {
    const r = await apiFetch("/api/dose/drl");
    if (!r.ok) return null;
    return (await r.json()) as DrlSet & { scope?: "kurum" | "genel" | "yok"; canEdit?: boolean; approvalMode?: "izin" | "zorunlu" };
  }, []);

  useEffect(() => {
    if (!open) return;
    let live = true;
    void (async () => {
      const body = await fetchDrl().catch(() => null);
      if (!live || !body) return; // çevrimdışı: kişisel/örnek değerlerle devam
      setServerDrl({ entries: body.entries ?? [], updatedAt: body.updatedAt, updatedBy: body.updatedBy });
      if (body.approvalMode === "izin" || body.approvalMode === "zorunlu") setApprovalMode(body.approvalMode);
      setDrlScope(body.scope ?? "yok");
      setCanEditDrl(Boolean(body.canEdit));
    })();
    return () => { live = false; };
  }, [open, fetchDrl]);


  /** Bölge başına geçerli değer: taslak → kurum → kişisel → örnek. */
  const resolvedDrl = useMemo(() => resolveDrl(serverDrl, drl), [serverDrl, drl]);
  const effectiveDrl = useCallback(
    (r: EffectiveDoseRegion) => draft[r] ?? resolvedDrl[r],
    [draft, resolvedDrl]
  );
  const originOf = useCallback(
    (r: EffectiveDoseRegion): DrlOrigin | "taslak" => (draft[r] ? "taslak" : resolvedDrl[r].origin),
    [draft, resolvedDrl]
  );

  /** DICOM ayrıştırıcıları tembel yüklenir; dosya ve PACS yolu aynılarını kullanır. */
  const loadParsers = useCallback(async () => {
    const [{ parseDicom }, { applyCharset }, { parseStructuredReport }] = await Promise.all([
      import("dicom-parser"), import("@/lib/dicomCharset"), import("@/lib/dicomSpecial"),
    ]);
    return { parseDicom, applyCharset, parseStructuredReport };
  }, []);

  /** Tek bir DICOM nesnesini RDSR olarak çözer; hata metni dönerse eklenmez. */
  const parseRdsr = useCallback(async (buf: Uint8Array, label: string): Promise<Entry | string> => {
    try {
      const { parseDicom, applyCharset, parseStructuredReport } = await loadParsers();
      const ds = applyCharset(parseDicom(buf));
      const sop = ds.string("x00080016") ?? "";
      const doc = parseStructuredReport(ds);
      const report = doc ? extractDoseReport(doc, { label }) : null;
      if (!report) {
        return `${label}: RDSR doz ölçümü bulunamadı${sop && sop !== SOP_RADIATION_DOSE_SR ? ` (SOP Class ${sop})` : ""}.`;
      }
      if (sop && sop !== SOP_RADIATION_DOSE_SR) {
        report.warnings.push(`SOP Class UID RDSR (…88.67) değil: ${sop}. Değerler yine de belgeden okundu.`);
      }
      return { report, summary: summarizeDose(report), file: label, sample: false };
    } catch (e) {
      return `${label}: okunamadı (${e instanceof Error ? e.message : "bilinmeyen hata"}).`;
    }
  }, [loadParsers]);

  /** Aynı SOP Instance ikinci kez eklenmez (dosya + PACS çakışması). */
  const knownSop = useCallback(() => new Set(entries.map((e) => e.report.sopInstanceUid).filter((x): x is string => !!x)), [entries]);

  const addFiles = useCallback(async (files: File[]) => {
    if (!files.length) return;
    setBusy(true); setError(""); setMsg("");
    try {
      const added: Entry[] = [];
      const problems: string[] = [];
      const seen = knownSop();
      for (const file of files) {
        const parsed = await parseRdsr(new Uint8Array(await file.arrayBuffer()), file.name);
        if (typeof parsed === "string") { problems.push(parsed); continue; }
        const sop = parsed.report.sopInstanceUid;
        if (sop && seen.has(sop)) { problems.push(`${file.name}: aynı RDSR zaten listede (SOP Instance ${sop}).`); continue; }
        if (sop) seen.add(sop);
        added.push(parsed);
      }
      if (added.length) {
        setEntries((prev) => [...prev, ...added]);
        setActive(entries.length + added.length - 1);
        setMsg(`${added.length} doz raporu okundu.`);
      }
      if (problems.length) setError(problems.join(" "));
    } finally {
      setBusy(false);
    }
  }, [entries.length, knownSop, parseRdsr]);

  /**
   * PACS'tan RDSR bulma: çalışmanın nesneleri QIDO-RS ile listelenir (sunucu),
   * yalnız RDSR + SOP Class'ı bilinmeyen adaylar WADO-RS ile indirilir ve
   * **tarayıcıda** çözülür. Hasta kimliği sunucuda kullanılmaz, panele yazılmaz.
   */
  const addFromPacs = useCallback(async () => {
    if (!studyUid) {
      setError("PACS'tan arama için bir çalışma açık olmalı (iş istasyonunda çalışma seçin).");
      return;
    }
    setBusy(true); setError(""); setMsg("");
    try {
      const res = await apiFetch(`/api/pacs/dose-sr?studyUid=${encodeURIComponent(studyUid)}`);
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        setError(`PACS'tan RDSR listesi alınamadı: ${body.error ?? `HTTP ${res.status}`}`);
        return;
      }
      const pick = (await res.json()) as DoseSrPick & { pacs?: string };
      const refs = [...pick.dose, ...pick.unknown];
      if (!refs.length) {
        setError(
          `Bu çalışmada RDSR bulunamadı (${pick.other} görüntü nesnesi tarandı). ` +
          `PACS doz SR üretmiyorsa dosya yoluyla okuyun.`
        );
        return;
      }
      const added: Entry[] = [];
      const problems: string[] = [];
      const seen = knownSop();
      for (const inst of refs) {
        const label = `PACS · …${inst.sopUid.slice(-12)}`;
        try {
          const r = await apiFetch(
            `/api/pacs/instance?${new URLSearchParams({ studyUid, seriesUid: inst.seriesUid, sopUid: inst.sopUid })}`
          );
          if (!r.ok) { problems.push(`${label}: indirilemedi (HTTP ${r.status}).`); continue; }
          const parsed = await parseRdsr(new Uint8Array(await r.arrayBuffer()), label);
          if (typeof parsed === "string") { problems.push(parsed); continue; }
          if (parsed.report.sopInstanceUid && seen.has(parsed.report.sopInstanceUid)) continue;
          if (parsed.report.sopInstanceUid) seen.add(parsed.report.sopInstanceUid);
          added.push(parsed);
        } catch (e) {
          problems.push(`${label}: ${e instanceof Error ? e.message : "bilinmeyen hata"}.`);
        }
      }
      if (added.length) {
        setEntries((prev) => [...prev, ...added]);
        setActive(entries.length + added.length - 1);
        const skipped = [pick.other ? `${pick.other} görüntü nesnesi atlandı` : "", pick.truncated ? `${pick.truncated} aday sınır nedeniyle indirilmedi` : ""]
          .filter(Boolean).join("; ");
        setMsg(`${added.length} RDSR PACS'tan alındı${skipped ? ` (${skipped})` : ""}.`);
      }
      if (problems.length) setError(problems.join(" "));
    } catch (e) {
      setError(`PACS'tan arama başarısız: ${e instanceof Error ? e.message : "bilinmeyen hata"}`);
    } finally {
      setBusy(false);
    }
  }, [entries.length, knownSop, parseRdsr, studyUid]);

  /** Örnek veri: dosya olmadan panelin davranışını göstermek için. */
  const addSample = useCallback(() => {
    const report: DoseReport = {
      id: `sample-${Date.now()}`,
      title: "ÖRNEK — Toraks BT doz raporu",
      templateId: "10001",
      procedure: "Toraks BT, kontrastsız (örnek)",
      events: [
        { index: 1, protocol: "Toraks rutin", ctdiVol: 12.4, dlp: 470, extras: [] },
        { index: 2, protocol: "Toraks takip", ctdiVol: 9.1, dlp: 215, extras: [] },
      ],
      warnings: ["Bu bir ÖRNEK kayıttır; hasta verisi değildir."],
    };
    setEntries((prev) => [...prev, { report, summary: summarizeDose(report), file: "örnek", sample: true }]);
    setActive(entries.length);
    setMsg("Örnek doz raporu eklendi (gerçek hasta verisi değildir).");
  }, [entries.length]);

  const current = entries[active];
  const summary = current?.summary;
  const regionDrl = region ? effectiveDrl(region) : undefined;
  const comparisons = useMemo(() => (summary ? compareToDrl(summary, { ctdiVol: regionDrl?.ctdiVol, dlp: regionDrl?.dlp }) : []), [summary, regionDrl]);
  const effective = summary && region ? effectiveDoseMsv(summary.totalDlp, region) : undefined;

  const summaryText = useCallback(() => {
    if (!current) return "";
    return doseSummaryText(current.report, current.summary, {
      region: region || undefined,
      drl: regionDrl ? { ctdiVol: regionDrl.ctdiVol, dlp: regionDrl.dlp } : undefined,
    });
  }, [current, region, regionDrl]);

  /** DRL alanı: kişisel değer + panelde görünen taslak birlikte güncellenir. */
  const setDrlField = useCallback((r: EffectiveDoseRegion, field: "ctdiVol" | "dlp", value: number | undefined) => {
    setDraft((d) => ({ ...d, [r]: { ...d[r], [field]: value } }));
    persistDrl({ ...drl, [r]: { ...drl[r], [field]: value } });
  }, [drl, persistDrl]);

  const resetDrlRegion = useCallback((r: EffectiveDoseRegion) => {
    const d = ORNEK_DRL.find((x) => x.region === r);
    persistDrl({ ...drl, [r]: { ctdiVol: d?.ctdiVol, dlp: d?.dlp } });
    setDraft((prev) => { const next = { ...prev }; delete next[r]; return next; });
  }, [drl, persistDrl]);

  /** Kümülatif toplamı çalışma için sunucudan ister (durum yazmaz). */
  const fetchCumulative = useCallback(async (uid: string) => {
    const r = await apiFetch(`/api/dose/records?studyUid=${encodeURIComponent(uid)}`);
    if (!r.ok) return null;
    return (await r.json()) as CumPayload;
  }, []);

  /**
   * Bu raporun doz özetini hastanın kaydına ekler (upsert) ve toplamı yeniler.
   * Yalnız **DLP'si olan** rapor eklenebilir: 0 eklemek kaydın var olduğu
   * yanılgısını yaratırdı (sunucu da reddeder, panel önce engeller).
   */
  const addCumulative = useCallback(async () => {
    if (!studyUid || !current) return;
    if (!current.summary.totalDlp) {
      setCumMsg("Bu raporda DLP yok; kümülatif toplama eklenemez.");
      return;
    }
    setCumBusy(true); setCumMsg("");
    try {
      const res = await apiFetch("/api/dose/records", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          studyUid,
          totalDlp: current.summary.totalDlp,
          meanCtdiVol: current.summary.meanCtdiVol,
          maxCtdiVol: current.summary.maxCtdiVol,
          eventCount: current.summary.eventCount,
          source: current.file.startsWith("PACS") ? "pacs" : current.sample ? "ornek" : "dosya",
        }),
      });
      const body = (await res.json().catch(() => ({}))) as CumPayload & { error?: string; saved?: { patientLinked?: boolean } };
      if (!res.ok) {
        setCumMsg(`Eklenemedi: ${body.error ?? `HTTP ${res.status}`}`);
        return;
      }
      setCum(body);
      setCumMsg(
        body.saved?.patientLinked === false
          ? "Kaydedildi; çalışma uygulamada kayıtlı olmadığı için hasta toplamı yalnız bu çalışmayı içeriyor."
          : `Kaydedildi — hasta toplamı ${body.summary.totalDlp.toFixed(1)} mGy·cm (${body.summary.studyCount} çalışma).`
      );
    } catch (e) {
      setCumMsg(`Eklenemedi: ${e instanceof Error ? e.message : "bilinmeyen hata"}`);
    } finally {
      setCumBusy(false);
    }
  }, [current, studyUid]);

  /**
   * Kimlik eşleştirmesi ekler: girilen **diğer** numara, bu çalışmanın kanonik
   * numarasına bağlanır. Kayıtlar değişmez; toplam yeniden hesaplanır.
   * Otomatik eşleştirme yok — hekimin açık işlemi ve gerekçesi gerekir.
   */
  const saveAlias = useCallback(async (other: string, reason: string): Promise<boolean> => {
    const canonical = cum?.identity?.canonical || cum?.identity?.patientId || "";
    if (!studyUid || !canonical) return false;
    setAliasBusy(true); setAliasMsg("");
    try {
      const res = await apiFetch("/api/dose/patient-aliases", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ alias: other, canonical, reason }),
      });
      const json = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) { setAliasMsg(`Eşleştirilemedi: ${json.error ?? `HTTP ${res.status}`}`); return false; }
      const fresh = await fetchCumulative(studyUid).catch(() => null);
      if (fresh) setCum(fresh);
      setSuggTick((t) => t + 1);
      setAliasMsg(`«${other}» numarası bu hastaya bağlandı; toplam yenilendi.`);
      return true;
    } catch (e) {
      setAliasMsg(`Eşleştirilemedi: ${e instanceof Error ? e.message : "bilinmeyen hata"}`);
      return false;
    } finally {
      setAliasBusy(false);
    }
  }, [cum, studyUid, fetchCumulative]);

  const linkAlias = useCallback(async () => {
    const other = aliasInput.trim();
    const canonical = cum?.identity?.canonical || cum?.identity?.patientId || "";
    if (!studyUid) return;
    if (!other || !canonical) { setAliasMsg("Eşleştirilecek hasta numarası girin."); return; }
    if (await saveAlias(other, aliasReason)) setAliasInput("");
  }, [aliasInput, aliasReason, cum, studyUid, saveAlias]);

  /** Öneriyi onaylar: gerekçe yazım farkıdır; birleştirme yine bu açık işlemle olur. */
  const linkSuggestion = useCallback(async (other: string) => {
    await saveAlias(other, ALIAS_REASONS[1]);
  }, [saveAlias]);

  /** Eşleştirmeyi kaldırır: toplam yeniden ayrışır (kayıtlar hiç değişmedi). */
  const unlinkAlias = useCallback(async (alias: string) => {
    if (!studyUid) return;
    setAliasBusy(true); setAliasMsg("");
    try {
      const res = await apiFetch(`/api/dose/patient-aliases?alias=${encodeURIComponent(alias)}`, { method: "DELETE" });
      const json = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) { setAliasMsg(`Kaldırılamadı: ${json.error ?? `HTTP ${res.status}`}`); return; }
      const fresh = await fetchCumulative(studyUid).catch(() => null);
      if (fresh) setCum(fresh);
      setSuggTick((t) => t + 1);
      setAliasMsg(`«${alias}» eşleştirmesi kaldırıldı.`);
    } catch (e) {
      setAliasMsg(`Kaldırılamadı: ${e instanceof Error ? e.message : "bilinmeyen hata"}`);
    } finally {
      setAliasBusy(false);
    }
  }, [studyUid, fetchCumulative]);

  // Kümülatif toplam: çalışma seçiliyken panel açılınca bir kez yüklenir.
  useEffect(() => {
    if (!open || !studyUid) { return; }
    let live = true;
    void (async () => {
      const body = await fetchCumulative(studyUid).catch(() => null);
      if (!live || !body) return;
      setCum(body);
    })();
    return () => { live = false; };
  }, [open, studyUid, fetchCumulative]);

  // Yazım-varyantı önerileri: kimlik bölümü görünürken (radyolog/yönetici)
  // aday listesini yükler. Salt okuma — hata/erişimsizlik sessizce boş liste.
  const identityPatientId = cum?.identity?.patientId ?? "";
  useEffect(() => {
    if (!open || !studyUid || !canEditDrl || !identityPatientId) return;
    let live = true;
    void (async () => {
      try {
        const res = await apiFetch(`/api/dose/patient-aliases/suggestions?studyUid=${encodeURIComponent(studyUid)}`);
        const body = (await res.json().catch(() => null)) as { suggestions?: { patientId: string; reasons: string[] }[] } | null;
        if (!live) return;
        setSuggestions({ forStudyUid: studyUid, items: res.ok && body?.suggestions ? body.suggestions : [] });
      } catch {
        if (live) setSuggestions({ forStudyUid: studyUid, items: [] });
      }
    })();
    return () => { live = false; };
  }, [open, studyUid, canEditDrl, identityPatientId, suggTick]);

  /**
   * Kurum DRL'sini kaydeder (radyolog/yönetici). Panelde görünen **taslak**
   * değerler gönderilir; başarıda sunucu seti yenilenir, taslak temizlenir.
   */
  const saveDrl = useCallback(async () => {
    setDrlBusy(true); setDrlMsg("");
    try {
      // Örnek değerler **kuruma yazılmaz**: basıldığında doğrulanmamış sayılar
      // kurumsal referans hâline gelirdi. Kullanıcı bir alanı düzenlediğinde
      // bölge "taslak" olur ve kayda girer; kurum/kişisel değerler zaten girer.
      const skippedSample = EFFECTIVE_DOSE_REGIONS.filter((r) => originOf(r.id) === "örnek").length;
      const entries = EFFECTIVE_DOSE_REGIONS
        .filter((r) => originOf(r.id) !== "örnek")
        .map((r) => ({ region: r.id, ...effectiveDrl(r.id) }))
        .filter((e) => e.ctdiVol !== undefined || e.dlp !== undefined)
        .map((e) => ({
          region: e.region,
          ...(e.ctdiVol === undefined ? {} : { ctdiVol: e.ctdiVol }),
          ...(e.dlp === undefined ? {} : { dlp: e.dlp }),
        }));
      if (!entries.length) {
        setDrlMsg("Kaydedilecek değer yok: örnek değerler kuruma yazılmaz — önce değerleri düzenleyin ya da kurum DRL'sini girin.");
        return;
      }
      const res = await apiFetch("/api/dose/drl", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ entries }),
      });
      const body = (await res.json().catch(() => ({}))) as {
        error?: string; entries?: DrlSet["entries"]; updatedAt?: string; updatedBy?: string;
        applied?: boolean; approvalMode?: "izin" | "zorunlu"; pendingId?: number; note?: string;
      };
      if (!res.ok) {
        setDrlMsg(res.status === 403
          ? "Kurum DRL'sini yalnız radyolog veya yönetici kaydedebilir."
          : `Kaydedilemedi: ${body.error ?? `HTTP ${res.status}`}`);
        return;
      }
      setDraft({});
      setQualityTick((n) => n + 1); // geçmiş ve (izin modunda) oran değişir
      if (body.applied === false) {
        // Onay zorunlu: canlı DRL **değişmedi** — sunucu değeri olduğu gibi kalır.
        setApprovalMode("zorunlu");
        setHistOpen(true); // bekleyen sürüm hemen görünsün
        setDrlMsg(
          (body.note ?? "DRL onaya gönderildi.") +
          ` (${entries.length} bölge)` +
          (skippedSample ? ` ${skippedSample} bölge örnek değerde kaldığı için yazılmadı.` : "")
        );
      } else {
        setServerDrl({ entries: body.entries ?? entries, updatedAt: body.updatedAt, updatedBy: body.updatedBy });
        setDrlScope("kurum");
        setDrlMsg(
          `Kurum DRL'si kaydedildi (${entries.length} bölge) — tüm kullanıcılar bu değerleri görür.` +
          (skippedSample ? ` ${skippedSample} bölge örnek değerde kaldığı için yazılmadı.` : "")
        );
      }
    } catch (e) {
      setDrlMsg(`Kaydedilemedi: ${e instanceof Error ? e.message : "bilinmeyen hata"}`);
    } finally {
      setDrlBusy(false);
    }
  }, [effectiveDrl, originOf]);


  /** Onay kuyruğu: panel açılınca ve her onay/ret/kayıttan sonra tazelenir. */
  useEffect(() => {
    if (!open || !canEditDrl) return;
    let live = true;
    void (async () => {
      const r = await apiFetch("/api/dose/drl/queue").catch(() => null);
      if (!live || !r || !r.ok) return; // rol yetmiyorsa kuyruk gösterilmez
      const body = (await r.json().catch(() => null)) as DrlQueuePayload | null;
      if (live && body) setQueue(body);
    })();
    return () => { live = false; };
  }, [open, canEditDrl, qualityTick]);

  /** Kuyruğu kurumun bildirim kanallarına iletir (tekrar koruması sunucuda). */
  const notifyQueue = useCallback(async () => {
    setNotifyBusy(true); setQueueMsg("");
    try {
      const r = await apiFetch("/api/dose/drl/queue/notify", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
      const body = (await r.json().catch(() => ({}))) as { note?: string; error?: string; lastAt?: string | null };
      if (!r.ok) {
        setQueueMsg(`Bildirilemedi: ${body.error ?? `HTTP ${r.status}`}`);
        return;
      }
      setQueueMsg(body.note ?? "Bildirim sonucu alınamadı.");
      if (body.lastAt) setQueue((q) => (q ? { ...q, lastNotifyAt: body.lastAt ?? null } : q));
    } catch (e) {
      setQueueMsg(`Bildirilemedi: ${e instanceof Error ? e.message : "bilinmeyen hata"}`);
    } finally {
      setNotifyBusy(false);
    }
  }, []);

  /** Kuyruk ataması: panel açıldığında ve atama değiştiğinde tazelenir. */
  useEffect(() => {
    if (!open || !canEditDrl) return;
    let live = true;
    void (async () => {
      const r = await apiFetch("/api/dose/drl/queue/assignee").catch(() => null);
      if (!r || !r.ok) return;
      const body = (await r.json().catch(() => null)) as DrlAssigneePayload | null;
      if (live && body) setAssigneeBox(body);
    })();
    return () => { live = false; };
  }, [open, canEditDrl, qualityTick]);

  /** Kuyruk bildiriminin kime yönlendirileceğini belirler (null = atamayı kaldır). */
  const changeAssignee = useCallback(async (username: string | null) => {
    setNotifyBusy(true); setQueueMsg("");
    try {
      const r = await apiFetch("/api/dose/drl/queue/assignee", {
        method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ username }),
      });
      const body = (await r.json().catch(() => ({}))) as { assignee?: string | null; note?: string; error?: string };
      if (!r.ok) {
        setQueueMsg(body.error ?? `Atama kaydedilemedi (HTTP ${r.status})`);
        return;
      }
      setAssigneeBox((b) => (b ? { ...b, assignee: body.assignee ?? null, note: body.note ?? b.note } : b));
      setQueue((q) => (q ? { ...q, assignee: body.assignee ?? null } : q));
      setQueueMsg(body.note ?? "Atama güncellendi.");
    } catch (e) {
      setQueueMsg(`Atama kaydedilemedi: ${e instanceof Error ? e.message : "bilinmeyen hata"}`);
    } finally {
      setNotifyBusy(false);
    }
  }, []);

  /** DRL sürüm geçmişi: açıldığında ve her DRL kaydından sonra tazelenir. */
  useEffect(() => {
    if (!open || !histOpen || !canEditDrl) return;
    let live = true;
    void (async () => {
      setHistBusy(true);
      const qs = new URLSearchParams({ limit: "20", ...(histAt ? { at: histAt } : {}) });
      const r = await apiFetch(`/api/dose/drl/history?${qs.toString()}`).catch(() => null);
      if (!live) return;
      if (!r || !r.ok) {
        const err = r ? ((await r.json().catch(() => ({}))) as { error?: string }).error : "";
        if (live) setHistMsg(err || "DRL geçmişi alınamadı.");
        setHistBusy(false);
        return;
      }
      const body = (await r.json().catch(() => null)) as DrlHistoryPayload | null;
      if (!live || !body) { setHistBusy(false); return; }
      setHistory(body);
      setHistMsg("");
      setHistBusy(false);
    })();
    return () => { live = false; };
  }, [open, histOpen, canEditDrl, histAt, qualityTick]);

  /** Kurum bölge eşlemesi (panel + kalite aynı kaynağı kullanır). */
  useEffect(() => {
    if (!open) return;
    let live = true;
    void (async () => {
      const r = await apiFetch("/api/dose/region-map").catch(() => null);
      if (!r || !r.ok) return;
      const body = (await r.json().catch(() => null)) as RegionMapPayload | null;
      if (live && body) setRegionMap(body);
    })();
    return () => { live = false; };
  }, [open, qualityTick]);

  /** Kurum doz kalitesi: pencere değişince ve DRL kaydedilince yenilenir. */
  useEffect(() => {
    if (!open) return;
    let live = true;
    void (async () => {
      const r = await apiFetch(`/api/dose/quality?days=${qualityDays}`).catch(() => null);
      if (!live) return;
      if (!r || !r.ok) {
        const err = r ? ((await r.json().catch(() => ({}))) as { error?: string }).error : "";
        if (live) setQualityMsg(err || "Kurum doz kalitesi alınamadı.");
        return;
      }
      const body = (await r.json().catch(() => null)) as QualityPayload | null;
      if (!live || !body) return;
      setQuality(body);
      setQualityMsg("");
    })();
    return () => { live = false; };
  }, [open, qualityDays, qualityTick]);

  /** DRL sürümünü onaylar (ikinci kişi; kaydeden kendi sürümünü onaylayamaz). */
  const approveVersion = useCallback(async (id: number, say: (s: string) => void = setHistMsg) => {
    setHistBusy(true); say("");
    try {
      const res = await apiFetch(`/api/dose/drl/history/${id}/approve`, { method: "POST" });
      const body = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) {
        say(res.status === 409 ? (body.error ?? "Bu sürüm onaylanamaz.") : `Onaylanamadı: ${body.error ?? `HTTP ${res.status}`}`);
        return;
      }
      say("Sürüm onaylandı — onay kaydı denetime yazıldı.");
      setQualityTick((n) => n + 1);
    } catch (e) {
      say(`Onaylanamadı: ${e instanceof Error ? e.message : "bilinmeyen hata"}`);
    } finally {
      setHistBusy(false);
    }
  }, []);

  /** Onay politikasını değiştirir (radyolog/yönetici). */
  const changeApprovalMode = useCallback(async (mode: "izin" | "zorunlu") => {
    setApprovalBusy(true); setDrlMsg("");
    try {
      const res = await apiFetch("/api/dose/drl/approval-mode", {
        method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ mode }),
      });
      const body = (await res.json().catch(() => ({}))) as { error?: string; note?: string };
      if (!res.ok) {
        setDrlMsg(res.status === 403 ? "Onay politikasını yalnız radyolog veya yönetici değiştirebilir." : `Değiştirilemedi: ${body.error ?? `HTTP ${res.status}`}`);
        return;
      }
      setApprovalMode(mode);
      setDrlMsg(body.note ?? "Onay politikası güncellendi.");
      setQualityTick((n) => n + 1);
    } catch (e) {
      setDrlMsg(`Değiştirilemedi: ${e instanceof Error ? e.message : "bilinmeyen hata"}`);
    } finally {
      setApprovalBusy(false);
    }
  }, []);

  /** Geri alma politikasını değiştirir (kurum kararı; radyolog/yönetici). */
  const changeRevokeMode = useCallback(async (mode: "izin" | "ayri_kisi") => {
    setHistBusy(true); setHistMsg("");
    try {
      const res = await apiFetch("/api/dose/drl/revoke-policy", {
        method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ mode }),
      });
      const body = (await res.json().catch(() => ({}))) as { error?: string; note?: string };
      if (!res.ok) {
        setHistMsg(res.status === 403 ? "Geri alma politikasını yalnız radyolog veya yönetici değiştirebilir." : `Değiştirilemedi: ${body.error ?? `HTTP ${res.status}`}`);
        return;
      }
      setHistMsg(body.note ?? "Geri alma politikası güncellendi.");
      setQualityTick((n) => n + 1);
    } catch (e) {
      setHistMsg(`Değiştirilemedi: ${e instanceof Error ? e.message : "bilinmeyen hata"}`);
    } finally {
      setHistBusy(false);
    }
  }, []);

  /** Onayı gerekçeyle geri alır (canlı DRL önceki onaylı sürüme döner). */
  const revokeVersion = useCallback(async (id: number) => {
    const reason = window.prompt(
      "Onayı geri alma gerekçesi (en az 3 karakter).\nCanlı DRL önceki onaylı sürüme döner; önceki yoksa kurum DRL'si silinir.",
      "",
    );
    if (reason === null) return;
    if (reason.trim().length < 3) {
      setHistMsg("Geri alma için en az 3 karakterlik gerekçe yazın.");
      return;
    }
    setHistBusy(true); setHistMsg("");
    try {
      const res = await apiFetch(`/api/dose/drl/history/${id}/revoke`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ reason: reason.trim() }),
      });
      const body = (await res.json().catch(() => ({}))) as { error?: string; note?: string };
      if (!res.ok) {
        setHistMsg(res.status === 409 ? (body.error ?? "Bu sürümün onayı geri alınamaz.") : `Geri alınamadı: ${body.error ?? `HTTP ${res.status}`}`);
        return;
      }
      setHistMsg(body.note ?? "Onay geri alındı.");
      setQualityTick((n) => n + 1);
    } catch (e) {
      setHistMsg(`Geri alınamadı: ${e instanceof Error ? e.message : "bilinmeyen hata"}`);
    } finally {
      setHistBusy(false);
    }
  }, []);

  /** Sürümü gerekçeyle reddeder (canlı DRL değişmez). */
  const rejectVersion = useCallback(async (id: number) => {
    const reason = (rejectDraft[id] ?? "").trim();
    if (reason.length < 3) {
      setHistMsg("Red için en az 3 karakterlik gerekçe yazın.");
      return;
    }
    setHistBusy(true); setHistMsg("");
    try {
      const res = await apiFetch(`/api/dose/drl/history/${id}/reject`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ reason }),
      });
      const body = (await res.json().catch(() => ({}))) as { error?: string; note?: string };
      if (!res.ok) {
        setHistMsg(res.status === 409 ? (body.error ?? "Bu sürüm reddedilemez.") : `Reddedilemedi: ${body.error ?? `HTTP ${res.status}`}`);
        return;
      }
      setHistMsg(body.note ?? "Sürüm reddedildi.");
      setRejectDraft((d) => ({ ...d, [id]: "" }));
      setQualityTick((n) => n + 1);
    } catch (e) {
      setHistMsg(`Reddedilemedi: ${e instanceof Error ? e.message : "bilinmeyen hata"}`);
    } finally {
      setHistBusy(false);
    }
  }, [rejectDraft]);

  /** Eşleme listesini kaydeder (yalnız radyolog/yönetici; uç rolü kendisi denetler). */
  const saveMap = useCallback(async (entries: { match: string; region: EffectiveDoseRegion }[], msg: string) => {
    setMapBusy(true); setMapMsg("");
    try {
      const res = await apiFetch("/api/dose/region-map", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ entries }),
      });
      const body = (await res.json().catch(() => ({}))) as { error?: string; entries?: RegionMapPayload["entries"]; scope?: RegionMapPayload["scope"] };
      if (!res.ok) {
        setMapMsg(res.status === 403 ? "Bölge eşlemesini yalnız radyolog veya yönetici kaydedebilir." : `Kaydedilemedi: ${body.error ?? `HTTP ${res.status}`}`);
        return;
      }
      setRegionMap((m) => ({ ...(m ?? { entries: [], scope: "kurum", canEdit: true }), entries: body.entries ?? entries, scope: body.scope ?? "kurum" }));
      setMapDraft({});
      setMapMsg(msg);
      setQualityTick((n) => n + 1); // yeni eşleme oranı değiştirir
    } catch (e) {
      setMapMsg(`Kaydedilemedi: ${e instanceof Error ? e.message : "bilinmeyen hata"}`);
    } finally {
      setMapBusy(false);
    }
  }, []);

  const copy = async () => {
    const text = summaryText();
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      setMsg("Özet panoya kopyalandı.");
    } catch {
      setMsg("Panoya kopyalanamadı; metni seçip elle kopyalayın.");
    }
  };

  const download = () => {
    const text = summaryText();
    if (!text) return;
    const blob = new Blob([text], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `doz-ozeti-${current?.report.id.slice(0, 24) ?? "rapor"}.txt`;
    a.click();
    URL.revokeObjectURL(url);
    setMsg("Özet metin dosyası indirildi.");
  };

  if (!open) return null;

  const card = "rounded-lg border border-[#223047] bg-[#0d141e] p-2.5";
  const labelCls = "text-[10px] font-bold uppercase tracking-wider text-slate-400";

  return (
    <div
      ref={dialogRef}
      className="fixed inset-0 z-[90] flex items-center justify-center bg-black/70 p-3"
      onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}
    >
      <div
        data-help-id="doz-panel" role="dialog"
        aria-modal="true"
        aria-labelledby="dose-title"
        aria-describedby="dose-disclaimer"
        className="max-h-[90vh] w-full max-w-3xl overflow-y-auto rounded-xl border border-[#223047] bg-[#0b1018] p-4 shadow-2xl"
      >
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <h2 id="dose-title" className="text-base font-black text-cyan-300">☢ Radyasyon dozu (RDSR)</h2>
            <p className="mt-1 max-w-xl text-[11px] leading-relaxed text-slate-400">
              X-Ray Radiation Dose SR dosyalarını tarayıcıda okur; CTDIvol ve DLP özetler. PACS&apos;tan RDSR
              <b className="text-slate-300"> otomatik</b> bulunabilir; dosya sunucuya yüklenmez (yalnız PACS&apos;tan indirilir).
            </p>
          </div>
          <button ref={closeRef} type="button" onClick={onClose} aria-label="Doz panelini kapat"
            className="cursor-pointer rounded border border-slate-500/40 px-2 py-1 text-xs font-bold text-slate-300 hover:bg-white/10 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-cyan-300">
            Kapat ✕
          </button>
        </div>

        <div className="mt-3 flex flex-wrap items-center gap-2">
          <label className="cursor-pointer rounded-md border border-cyan-400/50 bg-cyan-500/10 px-3 py-1.5 text-xs font-bold text-cyan-200 hover:bg-cyan-500/20 focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-cyan-300">
            RDSR dosyası seç
            <input
              ref={inputRef}
              type="file" multiple accept=".dcm,application/dicom" className="sr-only"
              onChange={(e) => { void addFiles([...(e.target.files ?? [])]); e.currentTarget.value = ""; }}
            />
          </label>
          <button
            type="button"
            data-help-id="doz-pacs-bul" onClick={() => void addFromPacs()}
            disabled={busy || !studyUid}
            title={studyUid
              ? "PACS'ta bu çalışmanın RDSR (X-Ray Radiation Dose SR) nesnelerini arar ve tarayıcıda çözer."
              : "Önce iş istasyonunda bir çalışma açın: PACS araması çalışma UID'si ister."}
            className="cursor-pointer rounded-md border border-amber-400/50 bg-amber-500/10 px-3 py-1.5 text-xs font-bold text-amber-200 hover:bg-amber-500/20 disabled:cursor-not-allowed disabled:opacity-40"
          >
            PACS&apos;tan bul (RDSR)
          </button>
          <button type="button" data-help-id="doz-ornek-ekle" onClick={addSample} className="cursor-pointer rounded-md border border-violet-400/40 px-3 py-1.5 text-xs font-bold text-violet-200 hover:bg-violet-400/10">Örnek özet ekle</button>
          {entries.length > 0 && (
            <button type="button" data-help-id="doz-listeyi-temizle" onClick={() => { setEntries([]); setActive(0); setError(""); setMsg(""); }}
              className="cursor-pointer rounded-md border border-rose-400/40 px-3 py-1.5 text-xs font-bold text-rose-200 hover:bg-rose-400/10">
              Listeyi temizle
            </button>
          )}
          <span role="status" aria-live="polite" className="text-[11px] text-slate-400">{busy ? "Okunuyor…" : msg}</span>
        </div>

        {error && <p role="alert" className="mt-2 rounded border border-rose-400/40 bg-rose-500/10 p-2 text-[11px] text-rose-200">{error}</p>}

        {entries.length === 0 && !error && (
          <p className="mt-4 rounded-lg border border-dashed border-[#223047] p-4 text-center text-xs text-slate-400">
            Henüz doz raporu yok. <b className="text-slate-300">PACS&apos;tan bul</b> ile çalışmanın RDSR&apos;sini arayın,
            dosya seçin veya örnek özeti ekleyin.{!studyUid && " (PACS araması için çalışma açık olmalı.)"}
          </p>
        )}

        {entries.length > 1 && (
          <div className="mt-3">
            <label className="block text-[11px] text-slate-400">
              Rapor
              <select aria-label="Doz raporu seç" value={active} onChange={(e) => setActive(Number(e.target.value))}
                className="ml-2 rounded border border-[#223047] bg-[#141b24] px-2 py-1 text-xs text-slate-200">
                {entries.map((e, i) => <option key={e.report.id + i} value={i}>{i + 1}. {e.file}</option>)}
              </select>
            </label>
          </div>
        )}

        {current && summary && (
          <div className="mt-3 space-y-3">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-xs font-black text-slate-200">{current.report.title}</h3>
              {current.sample && <span className="rounded border border-violet-400/40 bg-violet-500/10 px-1.5 py-0.5 text-[9px] font-bold text-violet-200">ÖRNEK VERİ</span>}
              {current.report.procedure && <span className="text-[11px] text-slate-400">{current.report.procedure}</span>}
            </div>

            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              <div className={card}><div className={labelCls}>Olay</div><div className="text-lg font-black text-slate-100">{summary.eventCount}</div></div>
              <div className={card}><div className={labelCls}>Toplam DLP</div><div className="text-lg font-black text-cyan-200">{summary.totalDlp === undefined ? "—" : summary.totalDlp.toFixed(1)}<span className="ml-1 text-[10px] font-normal text-slate-400">mGy·cm</span></div></div>
              <div className={card}><div className={labelCls}>Ort. CTDIvol</div><div className="text-lg font-black text-emerald-200">{summary.meanCtdiVol === undefined ? "—" : summary.meanCtdiVol.toFixed(2)}<span className="ml-1 text-[10px] font-normal text-slate-400">mGy</span></div></div>
              <div className={card}><div className={labelCls}>En yüksek CTDIvol</div><div className="text-lg font-black text-amber-200">{summary.maxCtdiVol === undefined ? "—" : summary.maxCtdiVol.toFixed(2)}<span className="ml-1 text-[10px] font-normal text-slate-400">mGy</span></div></div>
            </div>

            {summary.notes.length > 0 && (
              <ul className="list-disc space-y-0.5 pl-4 text-[10.5px] text-amber-200/90">
                {summary.notes.map((n, i) => <li key={i}>{n}</li>)}
              </ul>
            )}

            {current.report.events.length > 0 && (
              <div className="overflow-x-auto rounded-lg border border-[#223047]">
                <table className="w-full border-collapse text-[11px]">
                  <caption className="sr-only">Işınlama olayları ve doz değerleri</caption>
                  <thead>
                    <tr className="bg-[#111a26] text-left text-slate-400">
                      <th scope="col" className="px-2 py-1 font-bold">#</th>
                      <th scope="col" className="px-2 py-1 font-bold">Protokol / bölge</th>
                      <th scope="col" className="px-2 py-1 text-right font-bold">CTDIvol (mGy)</th>
                      <th scope="col" className="px-2 py-1 text-right font-bold">DLP (mGy·cm)</th>
                    </tr>
                  </thead>
                  <tbody>
                    {current.report.events.map((e) => (
                      <tr key={e.index} className="border-t border-[#182231] text-slate-200">
                        <td className="px-2 py-1 font-mono">{e.index}</td>
                        <td className="px-2 py-1">{e.protocol ?? "—"}{e.region ? <span className="text-slate-500"> · {e.region}</span> : null}</td>
                        <td className="px-2 py-1 text-right font-mono">{e.ctdiVol === undefined ? "—" : e.ctdiVol.toFixed(2)}</td>
                        <td className="px-2 py-1 text-right font-mono">{e.dlp === undefined ? "—" : e.dlp.toFixed(1)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            <div className="grid gap-2 sm:grid-cols-2">
              <label className="block text-[11px] text-slate-300">
                Bölge (etkin doz tahmini için)
                <select aria-label="Bölge" value={region} onChange={(e) => setRegion(e.target.value as EffectiveDoseRegion | "")}
                  className="mt-1 w-full rounded border border-[#223047] bg-[#141b24] px-2 py-1 text-xs text-slate-200">
                  <option value="">Seçilmedi</option>
                  {EFFECTIVE_DOSE_REGIONS.map((r) => <option key={r.id} value={r.id}>{r.label} (k={r.k})</option>)}
                </select>
              </label>
              <div className={card}>
                <div className={labelCls}>Yaklaşık etkin doz</div>
                <div className="text-lg font-black text-violet-200">
                  {effective === undefined ? "—" : `${effective.toFixed(2)} mSv`}
                </div>
                <p className="mt-0.5 text-[10px] leading-snug text-slate-500">DLP × bölge katsayısı; dozimetri ölçümü değildir.</p>
              </div>
            </div>

            {region && (
              <div className="rounded-lg border border-[#223047] bg-[#0d141e] p-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="flex flex-wrap items-center gap-2">
                    <span className={`text-[10px] font-black uppercase tracking-wider ${drlScope === "yok" ? "text-amber-300" : "text-emerald-300"}`}>
                      {drlScope === "yok" ? "Örnek DRL karşılaştırması" : "Kurumsal DRL karşılaştırması"}
                    </span>
                    <span
                      title={serverDrl?.updatedBy ? `Son kayıt: ${serverDrl.updatedBy} · ${serverDrl.updatedAt ?? ""}` : "Kaynak: bu tarayıcıdaki kişisel değer veya örnek"}
                      className="rounded border border-slate-500/40 bg-white/5 px-1.5 py-0.5 text-[9.5px] font-bold text-slate-300"
                    >
                      {originOf(region) === "taslak" ? "kaydedilmemiş değişiklik" : DRL_ORIGIN_LABEL[originOf(region) as DrlOrigin]}
                    </span>
                  </span>
                  <button type="button" data-help-id="drl-ornege-don" onClick={() => resetDrlRegion(region)}
                    className="cursor-pointer rounded border border-slate-500/40 px-2 py-0.5 text-[10px] text-slate-300 hover:bg-white/10">Örnek değere dön</button>
                </div>
                <div className="mt-2 grid grid-cols-2 gap-2">
                  <label className="block text-[11px] text-slate-300">CTDIvol DRL (mGy)
                    <input type="number" min={0} step="0.1" aria-label="CTDIvol DRL" value={regionDrl?.ctdiVol ?? ""}
                      onChange={(e) => setDrlField(region, "ctdiVol", e.target.value === "" ? undefined : Number(e.target.value))}
                      className="mt-1 w-full rounded border border-[#223047] bg-[#141b24] px-2 py-1 text-xs text-slate-200" />
                  </label>
                  <label className="block text-[11px] text-slate-300">DLP DRL (mGy·cm)
                    <input type="number" min={0} step="1" aria-label="DLP DRL" value={regionDrl?.dlp ?? ""}
                      onChange={(e) => setDrlField(region, "dlp", e.target.value === "" ? undefined : Number(e.target.value))}
                      className="mt-1 w-full rounded border border-[#223047] bg-[#141b24] px-2 py-1 text-xs text-slate-200" />
                  </label>
                </div>
                <div className="mt-2 flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    data-help-id="drl-kaydet"
                    onClick={() => void saveDrl()}
                    disabled={drlBusy || !canEditDrl}
                    title={canEditDrl
                      ? "Düzenlenmiş, kişisel ve mevcut kurum değerlerini kurum DRL'si olarak kaydeder; örnek değerler yazılmaz. Değişiklik denetime yazılır."
                      : "Kurum DRL'sini yalnız radyolog veya yönetici kaydedebilir."}
                    className="cursor-pointer rounded border border-emerald-400/50 bg-emerald-500/10 px-2.5 py-1 text-[10.5px] font-bold text-emerald-200 hover:bg-emerald-500/20 disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    {drlBusy ? "Kaydediliyor…" : "Kurum DRL'sine kaydet"}
                  </button>
                  {canEditDrl && (
                    <label className="flex items-center gap-1 text-[10px] text-slate-400">
                      Onay politikası
                      <select
                        aria-label="DRL onay politikası"
                        value={approvalMode}
                        disabled={approvalBusy}
                        onChange={(e) => void changeApprovalMode(e.target.value as "izin" | "zorunlu")}
                        className="rounded border border-[#223047] bg-[#141b24] px-1 py-0.5 text-[10px] text-slate-200"
                      >
                        <option value="izin">Kayıt hemen geçerli</option>
                        <option value="zorunlu">Onay zorunlu</option>
                      </select>
                    </label>
                  )}
                  <span role="status" aria-live="polite" className="text-[10px] text-slate-400">
                    {drlMsg || (!canEditDrl && "Kurum DRL'sini yalnız radyolog/yönetici kaydedebilir; kişisel değerleriniz bu tarayıcıda kalır.")}
                  </span>
                </div>
                {drlScope !== "yok" && (
                  <p className="mt-1 text-[10px] leading-snug text-slate-500">
                    Kurum seti: {serverDrl?.entries.length ?? 0} bölge
                    {serverDrl?.updatedBy ? ` · son kayıt ${serverDrl.updatedBy}` : ""}
                    {serverDrl?.updatedAt ? ` (${new Date(serverDrl.updatedAt).toLocaleString("tr-TR")})` : ""}.
                    Kurum değeri varsa kişisel/örnek değer onu ezmez.
                  </p>
                )}
                {comparisons.length === 0 ? (
                  <p className="mt-2 text-[11px] text-slate-500">Karşılaştırma için değer ve DRL gerekir.</p>
                ) : (
                  <table className="mt-2 w-full border-collapse text-[11px]">
                    <thead><tr className="text-left text-slate-400"><th scope="col" className="py-1 font-bold">Metrik</th><th scope="col" className="py-1 text-right font-bold">Değer</th><th scope="col" className="py-1 text-right font-bold">DRL</th><th scope="col" className="py-1 text-right font-bold">Oran</th><th scope="col" className="py-1 text-right font-bold">Durum</th></tr></thead>
                    <tbody>
                      {comparisons.map((c) => (
                        <tr key={c.metric} className="border-t border-[#182231]">
                          <td className="py-1 text-slate-200">{c.metric === "dlp" ? "DLP" : "CTDIvol"}</td>
                          <td className="py-1 text-right font-mono text-slate-200">{c.value.toFixed(2)}</td>
                          <td className="py-1 text-right font-mono text-slate-400">{c.drl}</td>
                          <td className="py-1 text-right font-mono text-slate-200">%{Math.round(c.ratio * 100)}</td>
                          <td className="py-1 text-right"><span className={`rounded border px-1.5 py-0.5 text-[10px] font-bold ${levelStyle[c.level]}`}>{levelLabel[c.level]}</span></td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
                <p className="mt-1.5 text-[10px] leading-snug text-slate-500">
                  {drlScope === "yok"
                    ? "DRL değerleri örnektir ve doğrulanmamıştır; bu tablo uygunluk/kalite kanıtı değildir."
                    : "Değerler kurumun girdiği DRL setidir; doğrulanmış dozimetri sonucu olduğu varsayılmaz, uygunluk kanıtı sayılmaz."}
                </p>
              </div>
            )}

            {/* Onay kuyruğu: bekleyen sürüm kimse fark etmezse eşik sessizce eski kalır. */}
            {canEditDrl && queue && queue.pending > 0 && (
              <div className={`rounded-lg border p-2.5 ${queue.stale > 0 ? "border-amber-400/40 bg-amber-400/5" : "border-[#223047] bg-[#0d141e]"}`}>
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-[10px] font-black uppercase tracking-wider text-slate-300">
                    Onay kuyruğu ({queue.pending})
                  </span>
                  {queue.stale > 0 && (
                    <span className="rounded bg-amber-500/20 px-1.5 py-0.5 text-[9.5px] font-bold text-amber-200">
                      {queue.stale} sürüm {queue.oldestDays} gündür bekliyor
                    </span>
                  )}
                  <button
                    type="button"
                    disabled={notifyBusy}
                    data-help-id="drl-bildir" onClick={() => void notifyQueue()}
                    title="Onay bekleyen sürümleri kurumun bildirim kanallarına (e-posta/SMS/pager/webhook) iletir. Tekrar koruması: aynı sürümler 24 saat, her durumda 60 dakika. Bildirim sürümü onaylamaz."
                    className="cursor-pointer rounded border border-cyan-400/40 px-1.5 py-0.5 text-[10px] font-bold text-cyan-200 hover:bg-cyan-400/10 disabled:opacity-40"
                  >Kanallara bildir</button>
                  <label className="flex items-center gap-1 text-[9.5px] text-slate-400">
                    Atanan kişi
                    <select
                      aria-label="Kuyruk bildirimi atanan kişi"
                      value={queue.assignee ?? assigneeBox?.assignee ?? ""}
                      disabled={notifyBusy || !assigneeBox}
                      onChange={(e) => void changeAssignee(e.target.value || null)}
                      className="rounded border border-[#223047] bg-[#141b24] px-1 py-0.5 text-[10px] text-slate-200 disabled:opacity-40"
                    >
                      <option value="">— atanmadı —</option>
                      {(assigneeBox?.candidates ?? []).map((c) => (
                        <option key={c.username} value={c.username}>
                          {c.username}{c.hasEmail ? "" : " (e-posta yok)"}
                        </option>
                      ))}
                    </select>
                  </label>
                  {queue.assignee && (
                    <span className="text-[9.5px] text-cyan-200/80" title="Atama yetki devri değildir: onay yine iki kişi kuralına tabidir.">
                      bildirim {queue.assignee} kişisine yönlendirilir
                    </span>
                  )}
                  {queue.lastNotifyAt && (
                    <span className="text-[9.5px] text-slate-500">son bildirim: {new Date(queue.lastNotifyAt).toLocaleString("tr-TR")}</span>
                  )}
                  <span role="status" aria-live="polite" className="text-[10px] text-slate-400">{queueMsg || queue.note}</span>
                </div>
                <ul className="mt-1.5 space-y-1">
                  {queue.items.map((it) => (
                    <li key={it.id} className="flex flex-wrap items-center gap-1.5 text-[10px] text-slate-300">
                      <span className="font-mono text-slate-500">#{it.id}</span>
                      <span>{it.savedByName || "—"}</span>
                      <span className="text-slate-500">{new Date(it.savedAt).toLocaleDateString("tr-TR")}</span>
                      <span className={it.stale ? "text-amber-200" : "text-slate-500"}>{it.ageDays} gün</span>
                      <span className="text-slate-500">· {it.changeCount} değişiklik</span>
                      {it.canApprove ? (
                        <button
                          type="button"
                          disabled={histBusy}
                          data-help-id="drl-onayla" onClick={() => void approveVersion(it.id, setQueueMsg)}
                          title="Sürümü onayla ve canlı DRL'e yaz (ikinci kişi kuralı)."
                          className="cursor-pointer rounded border border-emerald-400/50 bg-emerald-500/10 px-1.5 py-0.5 font-bold text-emerald-200 hover:bg-emerald-500/20 disabled:opacity-40"
                        >Onayla</button>
                      ) : (
                        <span className="text-slate-500">{it.blockedReason ?? "onay için ikinci kişi gerekir"}</span>
                      )}
                    </li>
                  ))}
                </ul>
                {queue.pending > queue.items.length && (
                  <p className="mt-1 text-[10px] text-slate-500">İlk {queue.items.length} sürüm gösteriliyor; tamamı DRL sürüm geçmişinde.</p>
                )}
              </div>
            )}

            {/* DRL sürüm geçmişi: «eşiği kim ne zaman değiştirdi» ve eski sürüme bakma. */}
            {canEditDrl && (
              <details
                className="rounded-lg border border-[#223047] bg-[#0d141e] p-2.5"
                open={histOpen}
                onToggle={(e) => setHistOpen((e.currentTarget as HTMLDetailsElement).open)}
              >
                <summary className="cursor-pointer text-[10px] font-black uppercase tracking-wider text-slate-300">
                  DRL sürüm geçmişi
                  {history && history.rows.length > 0 ? ` (${history.rows.length})` : ""}
                </summary>
                <div className="mt-1.5 flex flex-wrap items-center gap-2 text-[10px]">
                  <label className="flex items-center gap-1 text-slate-400">
                    Bu tarihte geçerli DRL
                    <input
                      type="datetime-local"
                      aria-label="Geçmiş tarihte geçerli DRL"
                      value={histAt}
                      onChange={(e) => setHistAt(e.target.value)}
                      className="rounded border border-[#223047] bg-[#141b24] px-1 py-0.5 text-[10px] text-slate-200"
                    />
                  </label>
                  {histAt && (
                    <button type="button" data-help-id="drl-bugune-don" onClick={() => setHistAt("")} className="cursor-pointer rounded border border-slate-500/40 px-1.5 py-0.5 text-slate-300 hover:bg-white/10">Bugüne dön</button>
                  )}
                  <span role="status" aria-live="polite" className="text-slate-500">
                    {histBusy ? "Yükleniyor…" : histMsg}
                  </span>
                  {/* Dışa aktarım (r-dose): kalite denetimi için dosya; hasta verisi yok. */}
                  <a
                    data-help-id="drl-dis-aktar" href={`/api/dose/drl/history/export?format=csv${histAt ? `&at=${encodeURIComponent(histAt)}` : ""}`}
                    download
                    className="rounded border border-slate-500/40 px-1.5 py-0.5 text-slate-300 hover:bg-white/10"
                    title="DRL sürüm geçmişini CSV olarak indir (hasta verisi yok)"
                  >⬇ CSV</a>
                  <a
                    data-help-id="drl-dis-aktar" href={`/api/dose/drl/history/export?format=json${histAt ? `&at=${encodeURIComponent(histAt)}` : ""}`}
                    download
                    className="rounded border border-slate-500/40 px-1.5 py-0.5 text-slate-300 hover:bg-white/10"
                    title="DRL sürüm geçmişini JSON olarak indir (o günkü eşikler dahil)"
                  >⬇ JSON</a>
                  <a
                    data-help-id="drl-dis-aktar" href={`/api/dose/drl/history/export?format=csv&notes=1${histAt ? `&at=${encodeURIComponent(histAt)}` : ""}`}
                    download
                    className="rounded border border-amber-400/40 px-1.5 py-0.5 text-amber-200 hover:bg-amber-400/10"
                    title="Gerekçe metinlerini de ekleyerek indir (operatör yazımı; kimlik içerebilir, kırpılır)"
                  >⬇ CSV + gerekçe</a>
                </div>
                {/* Geri alma politikası (r-dose): onayı veren kendi onayını geri alabilir mi? */}
                <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-[10px] text-slate-400">
                  <label className="flex items-center gap-1">
                    Onay geri alma kuralı
                    <select
                      aria-label="Onay geri alma kuralı"
                      value={history?.revoke?.mode ?? "izin"}
                      disabled={histBusy}
                      onChange={(e) => void changeRevokeMode(e.target.value as "izin" | "ayri_kisi")}
                      className="rounded border border-[#223047] bg-[#141b24] px-1 py-0.5 text-[10px] text-slate-200 disabled:opacity-40"
                    >
                      <option value="izin">Geri alma serbest (gerekçeli)</option>
                      <option value="ayri_kisi">Onayı veren geri alamaz (iki kişi)</option>
                    </select>
                  </label>
                  {history?.revoke?.mode === "ayri_kisi" && (
                    <span className="text-[9.5px] text-amber-200/80">
                      Tek kişilik kurulumda geri alma kilitlenir; iz (kim/ne zaman/neden) her durumda tutulur.
                    </span>
                  )}
                </div>

                {histAt && history?.effective && (
                  <div className="mt-1.5 rounded border border-cyan-400/30 bg-cyan-400/5 p-1.5 text-[10.5px] text-cyan-100">
                    <b>O tarihte geçerli sürüm</b> ({new Date(history.effective.savedAt).toLocaleString("tr-TR")}):
                    {" "}
                    {history.effective.entries.map((e) => `${e.region}${e.dlp !== undefined ? ` DLP ${e.dlp}` : ""}${e.ctdiVol !== undefined ? ` CTDIvol ${e.ctdiVol}` : ""}`).join(" · ") || "boş"}
                    <button
                      type="button"
                      data-help-id="drl-taslaga-yukle" onClick={() => {
                        setDraft(Object.fromEntries(history.effective!.entries.map((e) => [e.region, { ctdiVol: e.ctdiVol, dlp: e.dlp }])));
                        setDrlMsg("Eski sürüm taslağa yüklendi; «Kurum DRL'sine kaydet» demeden kurum değeri değişmez.");
                      }}
                      className="ml-2 cursor-pointer rounded border border-cyan-400/40 px-1.5 py-0.5 font-bold text-cyan-200 hover:bg-cyan-400/10"
                    >Taslağa yükle</button>
                  </div>
                )}
                {histAt && history && !history.effective && (
                  <p className="mt-1 text-[10px] text-amber-200">Bu tarihte kayıtlı DRL sürümü yok (geçmiş ilk kaydetmeyle başlar).</p>
                )}

                {history && history.rows.length === 0 ? (
                  <p className="mt-1.5 text-[10.5px] text-slate-500">{history.note}</p>
                ) : (
                  <ul className="mt-1.5 space-y-1">
                    {history?.rows.map((row) => (
                      <li key={row.id} className="rounded border border-[#182231] bg-[#101823] p-1.5 text-[10.5px] text-slate-300">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="font-mono text-slate-400">{new Date(row.savedAt).toLocaleString("tr-TR")}</span>
                          <span className="flex flex-wrap items-center gap-1 text-slate-500">
                            <span className={`rounded border px-1 py-0.5 text-[9.5px] font-bold ${
                              row.status === "onaylandi"
                                ? "border-emerald-400/40 bg-emerald-500/10 text-emerald-200"
                                : row.status === "reddedildi"
                                  ? "border-rose-400/40 bg-rose-500/10 text-rose-200"
                                  : row.status === "geri_alindi"
                                    ? "border-orange-400/40 bg-orange-500/10 text-orange-200"
                                    : "border-amber-400/40 bg-amber-400/10 text-amber-200"
                            }`}>
                              {row.status === "onaylandi"
                                ? "Onaylandı"
                                : row.status === "reddedildi"
                                  ? "Reddedildi"
                                  : row.status === "geri_alindi" ? "Onay geri alındı" : "Onay bekliyor"}
                            </span>
                            {row.savedByName || "—"} · {row.scope === "genel" ? "genel" : "kurum"} · {row.changeCount} değişiklik
                          </span>
                          {(row.status === "bekliyor" || row.status === "geri_alindi") && row.canApprove && (
                            <button
                              type="button"
                              disabled={histBusy}
                              data-help-id="drl-onayla" onClick={() => void approveVersion(row.id)}
                              title="İkinci kişi onayı: kaydeden kendi sürümünü onaylayamaz. Onay denetime yazılır."
                              className="cursor-pointer rounded border border-emerald-400/50 bg-emerald-500/10 px-1.5 py-0.5 text-[10px] font-bold text-emerald-200 hover:bg-emerald-500/20 disabled:opacity-40"
                            >Onayla</button>
                          )}
                          {row.status === "bekliyor" && !row.canApprove && row.savedById > 0 && (
                            <span className="text-[9.5px] text-slate-500">onayı/reddi başka radyolog verir</span>
                          )}
                          {row.canRevoke && (
                            <button
                              type="button"
                              disabled={histBusy}
                              data-help-id="drl-geri-al" onClick={() => void revokeVersion(row.id)}
                              title="Onayı geri al: canlı DRL önceki onaylı sürüme döner (önceki yoksa kurum DRL'si silinir). Gerekçe zorunludur."
                              className="cursor-pointer rounded border border-orange-400/50 bg-orange-500/10 px-1.5 py-0.5 text-[10px] font-bold text-orange-200 hover:bg-orange-500/20 disabled:opacity-40"
                            >Onayı geri al</button>
                          )}
                          {row.status === "onaylandi" && !row.canRevoke && row.revokeError && (
                            <span className="text-[9.5px] text-amber-200/80" title={row.revokeError}>
                              onayı veren geri alamaz — ikinci kişi gerekir
                            </span>
                          )}
                          {row.status === "bekliyor" && row.canApprove && (
                            <span className="flex items-center gap-1">
                              <input
                                value={rejectDraft[row.id] ?? ""}
                                onChange={(e) => setRejectDraft((d) => ({ ...d, [row.id]: e.target.value.slice(0, 300) }))}
                                placeholder="ret gerekçesi"
                                aria-label={`${row.id} numaralı sürüm için ret gerekçesi`}
                                className="w-32 rounded border border-[#223047] bg-[#141b24] px-1 py-0.5 text-[10px] text-slate-200"
                              />
                              <button
                                type="button"
                                disabled={histBusy}
                                data-help-id="drl-reddet" onClick={() => void rejectVersion(row.id)}
                                title="Ret gerekçesi zorunludur; canlı DRL değişmez. Red kaydı denetime ve geçmişe yazılır."
                                className="cursor-pointer rounded border border-rose-400/50 bg-rose-500/10 px-1.5 py-0.5 text-[10px] font-bold text-rose-200 hover:bg-rose-500/20 disabled:opacity-40"
                              >Reddet</button>
                            </span>
                          )}
                          <button
                            type="button"
                            data-help-id="drl-taslaga-yukle" onClick={() => {
                              setDraft(Object.fromEntries(row.entries.map((e) => [e.region, { ctdiVol: e.ctdiVol, dlp: e.dlp }])));
                              setDrlMsg("Sürüm taslağa yüklendi; kaydetmedikçe kurum değeri değişmez.");
                            }}
                            className="cursor-pointer rounded border border-slate-500/40 px-1.5 py-0.5 text-[10px] text-slate-300 hover:bg-white/10"
                          >Taslağa yükle</button>
                        </div>
                        {row.status === "reddedildi" && row.rejectReason && (
                          <p className="mt-1 rounded border border-rose-400/30 bg-rose-500/5 p-1 text-[10px] text-rose-200">
                            Ret gerekçesi{row.rejectedByName ? ` (${row.rejectedByName})` : ""}: {row.rejectReason}
                          </p>
                        )}
                        {row.status === "geri_alindi" && row.revokeReason && (
                          <p className="mt-1 rounded border border-orange-400/30 bg-orange-500/5 p-1 text-[10px] text-orange-200">
                            Onay geri alındı{row.revokedByName ? ` (${row.revokedByName})` : ""}: {row.revokeReason}
                          </p>
                        )}
                        {row.changes.length > 0 && (
                          <div className="mt-1 flex flex-wrap gap-1">
                            {row.changes.slice(0, 8).map((c, i) => (
                              <span key={`${c.region}-${c.field}-${i}`} className="rounded border border-slate-500/30 bg-white/5 px-1 py-0.5 font-mono text-[9.5px] text-slate-300">
                                {c.region}.{c.field}: {c.from ?? "—"} → {c.to ?? "—"}
                              </span>
                            ))}
                            {row.changes.length > 8 && <span className="text-[9.5px] text-slate-500">+{row.changes.length - 8}</span>}
                          </div>
                        )}
                      </li>
                    ))}
                  </ul>
                )}
                <p className="mt-1 text-[10px] leading-snug text-slate-500">
                  Geçmiş, kayıt anındaki değerleri saklar; kalite oranı o gün bu eşiklerle hesaplandı.
                  Sürüm yükleme yalnız <b className="text-slate-400">taslak</b> üretir; «onay zorunlu» modda kaydetmek canlı değeri
                  <b className="text-slate-400"> değiştirmez</b> — ikinci radyolog onaylayınca yazılır. Red canlı DRL&apos;i geri almaz;
                  «Onayı geri al» ise canlı DRL&apos;i <b className="text-slate-400">önceki onaylı sürüme</b> döndürür (önceki yoksa kurum DRL&apos;si silinir).
                </p>
              </details>
            )}

            {current.report.warnings.length > 0 && (
              <details className="rounded-lg border border-amber-400/30 bg-amber-400/5 p-2 text-[10.5px] text-amber-200">
                <summary className="cursor-pointer font-semibold">Belge uyarıları ({current.report.warnings.length})</summary>
                <ul className="mt-1 list-disc space-y-0.5 pl-4">{current.report.warnings.map((w, i) => <li key={i}>{w}</li>)}</ul>
              </details>
            )}

            <div className="flex flex-wrap items-center gap-2">
              <button type="button" data-help-id="doz-ozeti-kopyala" onClick={() => void copy()} className="cursor-pointer rounded bg-cyan-500 px-3 py-1.5 text-xs font-bold text-slate-950 hover:bg-cyan-400">Özeti kopyala</button>
              <button type="button" data-help-id="doz-txt-indir" onClick={download} className="cursor-pointer rounded border border-slate-500/40 px-3 py-1.5 text-xs font-bold text-slate-200 hover:bg-white/10">.txt indir</button>
            </div>
          </div>
        )}

        {/* Kümülatif hasta dozu: panelde giriş olsa da olmasa da görünür. */}
        {studyUid && (
          <div className="mt-3 rounded-lg border border-[#223047] bg-[#0d141e] p-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-[10px] font-black uppercase tracking-wider text-cyan-300">
                Hastanın kümülatif dozu (kayıtlı çalışmalar)
              </span>
              <button
                type="button"
                data-help-id="doz-toplama-ekle" onClick={() => void addCumulative()}
                disabled={cumBusy || !current}
                title="Bu raporun DLP özetini hastanın kaydına ekler. Aynı çalışma yeniden eklenirse satır GÜNCELLENİR (mükerrer toplam olmaz); DLP'si olmayan rapor eklenemez."
                className="cursor-pointer rounded border border-cyan-400/50 bg-cyan-500/10 px-2.5 py-1 text-[10.5px] font-bold text-cyan-200 hover:bg-cyan-500/20 disabled:cursor-not-allowed disabled:opacity-40"
              >
                {cumBusy ? "Ekleniyor…" : "Bu raporu toplama ekle"}
              </button>
            </div>
            {cumMsg && <p role="status" aria-live="polite" className="mt-1 text-[10px] text-slate-400">{cumMsg}</p>}

            {!cum ? (
              <p className="mt-2 text-[11px] text-slate-500">Kümülatif toplam yükleniyor…</p>
            ) : (
              <>
                <div className="mt-2 grid grid-cols-3 gap-2">
                  <div className={card}>
                    <div className={labelCls}>Toplam DLP</div>
                    <div className="text-lg font-black text-cyan-200">
                      {cum.summary.totalDlp.toFixed(1)}<span className="ml-1 text-[10px] font-normal text-slate-400">mGy·cm</span>
                    </div>
                  </div>
                  <div className={card}>
                    <div className={labelCls}>Çalışma</div>
                    <div className="text-lg font-black text-slate-100">{cum.summary.studyCount}</div>
                  </div>
                  <div className={card}>
                    <div className={labelCls}>Durum</div>
                    <span className={`mt-1 inline-block rounded border px-1.5 py-0.5 text-[10px] font-bold ${cumLevelStyle[cum.summary.level]}`}>
                      {CUM_LEVEL_LABEL[cum.summary.level]}
                    </span>
                  </div>
                </div>

                <p className="mt-1.5 text-[10px] leading-snug text-slate-500">
                  {cum.summary.note} Eşikler <b className="text-slate-400">kurum politikasıdır</b> (bilgi {cum.thresholds.infoDlp} / uyarı {cum.thresholds.warnDlp} mGy·cm), klinik sınır değildir.
                  {cum.summary.remainingToNext !== undefined ? ` Sonraki eşiğe ${cum.summary.remainingToNext.toFixed(1)} mGy·cm kaldı.` : ""}
                </p>
                {!cum.patientKnown && (
                  <p className="mt-1 rounded border border-amber-400/30 bg-amber-400/5 p-1.5 text-[10px] leading-snug text-amber-200">
                    {cum.note}
                  </p>
                )}

                {cum.studies.length > 0 && (
                  <ul className="mt-1.5 space-y-0.5 text-[10px] text-slate-400">
                    {cum.studies.slice(0, 5).map((x) => (
                      <li key={x.studyUid} className="flex flex-wrap justify-between gap-2">
                        <span className="font-mono">…{x.studyUid.slice(-16)}</span>
                        <span className="font-mono text-slate-300">{x.totalDlp.toFixed(1)} mGy·cm</span>
                        <span className="text-slate-500">{x.capturedAt ? x.capturedAt.slice(0, 10) : ""}{x.source && x.source !== "dosya" ? ` · ${x.source}` : ""}</span>
                      </li>
                    ))}
                    {cum.studies.length > 5 && <li className="text-slate-500">… ve {cum.studies.length - 5} çalışma daha</li>}
                  </ul>
                )}

                {/* Kimlik eşleştirme: aynı hastanın farklı numaralı çalışmaları. */}
                {canEditDrl && cum.identity && (
                  <div className="mt-2 rounded border border-[#223047] bg-[#0b1119] p-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-[10px] font-bold text-slate-300">Kimlik eşleştirme</span>
                      <span className="font-mono text-[10px] text-slate-500">kanonik: {cum.identity.canonical}</span>
                    </div>
                    <p className="mt-1 text-[10px] leading-snug text-slate-500">
                      Aynı hasta farklı numaralarla girildiyse numaraları burada eşleştirin; kümülatif toplam birleşir.
                      Çalışma kayıtlarındaki numaralar <b className="text-slate-400">değişmez</b> ve eşleştirme her an kaldırılabilir.
                      Otomatik eşleştirme yapılmaz. Yazımca benzer numaralar <b className="text-slate-400">önerilebilir</b>;
                      öneri tek başına birleştirmez, onayınız gerekir.
                    </p>
                    {cum.identity.cycle && (
                      <p role="alert" className="mt-1 rounded border border-rose-400/40 bg-rose-500/10 p-1 text-[10px] text-rose-200">
                        Eşleştirme deposunda döngü var; toplam yalnız bu numarayla hesaplandı. Eşleştirmeleri gözden geçirin.
                      </p>
                    )}
                    {cum.identity.aliases.length > 0 && (
                      <ul className="mt-1 flex flex-wrap gap-1">
                        {cum.identity.aliases.map((al) => (
                          <li key={al} className="flex items-center gap-1 rounded border border-cyan-400/30 bg-cyan-500/10 px-1.5 py-0.5 text-[10px] text-cyan-200">
                            <span className="font-mono">{al}</span>
                            <button
                              type="button"
                              data-help-id="alias-kaldir" onClick={() => void unlinkAlias(al)}
                              disabled={aliasBusy}
                              title="Eşleştirmeyi kaldır (toplam yeniden ayrışır)"
                              className="cursor-pointer text-cyan-300/80 hover:text-rose-300 disabled:opacity-40"
                            >
                              ✕
                            </button>
                          </li>
                        ))}
                      </ul>
                    )}
                    {!cum.identity.cycle && suggestions.forStudyUid === studyUid && suggestions.items.length > 0 && (
                      <div className="mt-1.5">
                        <p className="text-[10px] leading-snug text-slate-500">
                          <b className="text-amber-200/90">Önerilen benzer numaralar</b> — kayıtlı dozları olan, yazım
                          biçimi bu çalışmanınkine benzeyen numaralar. Aynı hasta oldukları kesin değildir;
                          bağlamak için onaylayın (gerekçe: {ALIAS_REASONS[1]}).
                        </p>
                        <ul className="mt-1 flex flex-wrap gap-1">
                          {suggestions.items.map((s) => (
                            <li key={s.patientId} className="flex items-center gap-1 rounded border border-amber-400/30 bg-amber-500/10 px-1.5 py-0.5 text-[10px] text-amber-200">
                              <span className="font-mono">{s.patientId}</span>
                              <span className="text-amber-300/70">
                                {s.reasons.map((r) => VARIANT_REASON_LABEL[r] ?? r).join(", ")}
                              </span>
                              <button
                                type="button"
                                data-help-id="alias-bagla" onClick={() => void linkSuggestion(s.patientId)}
                                disabled={aliasBusy}
                                title="Bu numarayı yazım farkı gerekçesiyle bu hastaya bağlar (otomatik birleştirme yok; her an kaldırılabilir)"
                                className="cursor-pointer font-bold text-amber-300/80 hover:text-amber-200 disabled:opacity-40"
                              >
                                Bağla
                              </button>
                            </li>
                          ))}
                        </ul>
                      </div>
                    )}
                    <div className="mt-1.5 flex flex-wrap items-center gap-1">
                      <input
                        value={aliasInput}
                        onChange={(e) => setAliasInput(e.target.value)}
                        placeholder="Diğer hasta numarası"
                        aria-label="Eşleştirilecek hasta numarası"
                        maxLength={64}
                        className="w-40 rounded border border-[#223047] bg-[#141b24] px-1.5 py-1 text-[10px] text-slate-200"
                      />
                      <select
                        value={aliasReason}
                        onChange={(e) => setAliasReason(e.target.value)}
                        aria-label="Eşleştirme gerekçesi"
                        className="rounded border border-[#223047] bg-[#141b24] px-1 py-1 text-[10px] text-slate-200"
                      >
                        {ALIAS_REASONS.map((r) => <option key={r} value={r}>{r}</option>)}
                      </select>
                      <button
                        type="button"
                        data-help-id="alias-eslestir" onClick={() => void linkAlias()}
                        disabled={aliasBusy || !aliasInput.trim()}
                        title="Girilen numarayı bu hastaya bağlar. Gerekçe denetime yazılır (numara yazılmaz)."
                        className="cursor-pointer rounded border border-cyan-400/50 bg-cyan-500/10 px-2 py-1 text-[10px] font-bold text-cyan-200 hover:bg-cyan-500/20 disabled:cursor-not-allowed disabled:opacity-40"
                      >
                        {aliasBusy ? "…" : "Eşleştir"}
                      </button>
                    </div>
                    {aliasMsg && <p role="status" aria-live="polite" className="mt-1 text-[10px] text-slate-400">{aliasMsg}</p>}
                  </div>
                )}
              </>
            )}
          </div>
        )}

        {/* Kurum doz kalitesi: bölüm geneli DRL aşım oranı (yalnız sayaç). */}
        <div className="mt-3 rounded-lg border border-[#223047] bg-[#0d141e] p-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-[10px] font-black uppercase tracking-wider text-violet-300">
              Kurum doz kalitesi (DRL aşımı)
            </span>
            <span className="flex items-center gap-2">
              <select
                aria-label="Kalite penceresi"
                value={qualityDays}
                onChange={(e) => setQualityDays(Number(e.target.value))}
                className="rounded border border-[#223047] bg-[#141b24] px-2 py-0.5 text-[10px] text-slate-200"
              >
                <option value={30}>Son 30 gün</option>
                <option value={90}>Son 90 gün</option>
                <option value={365}>Son 365 gün</option>
              </select>
              <button
                type="button"
                data-help-id="kalite-yenile" onClick={() => setQualityTick((n) => n + 1)}
                title="Kayıtlı çalışmaları yeniden toplar (doz panelinden yeni kayıt eklendiyse)."
                className="cursor-pointer rounded border border-slate-500/40 px-2 py-0.5 text-[10px] text-slate-300 hover:bg-white/10"
              >Yenile</button>
            </span>
          </div>

          {qualityMsg && <p role="status" aria-live="polite" className="mt-1 text-[10px] text-amber-200">{qualityMsg}</p>}
          {quality?.drlReview?.latestPending && (
            <p className="mt-1 rounded border border-amber-400/30 bg-amber-400/5 p-1.5 text-[10px] leading-snug text-amber-200">
              Son DRL sürümü <b>onay bekliyor</b> ({quality.drlReview.latest?.savedByName || "—"}).
              {quality.drlReview.mode === "zorunlu"
                ? " Onay zorunlu modda olduğu için oran hâlâ önceki onaylı DRL ile hesaplanıyor; ikinci radyolog onaylayınca yeni eşikler geçerli olur."
                : " Oran bu sürümle hesaplanıyor (onay izinli mod); ikinci radyolog onayladığında iz kapanır."}
            </p>
          )}
          {!quality ? (
            <p className="mt-2 text-[11px] text-slate-500">{qualityMsg ? "Kalite özeti yok." : "Kalite özeti yükleniyor…"}</p>
          ) : (
            <>
              <div className="mt-2 grid grid-cols-3 gap-2">
                <div className={card}>
                  <div className={labelCls}>Çalışma</div>
                  <div className="text-lg font-black text-slate-100">{quality.studies}</div>
                </div>
                <div className={card}>
                  <div className={labelCls}>DRL üstü</div>
                  <div className="text-lg font-black text-amber-200">{quality.exceeded}</div>
                </div>
                <div className={card}>
                  <div className={labelCls}>Aşım oranı</div>
                  <div className="text-lg font-black text-violet-200">%{quality.ratePct.toFixed(1).replace(".", ",")}</div>
                </div>
              </div>

              {quality.byRegion.length === 0 ? (
                <p className="mt-1.5 text-[10.5px] leading-snug text-slate-500">
                  Bu pencerede DRL&apos;si tanımlı bölgede kayıtlı çalışma yok. Doz panelindeki «Bu raporu toplama ekle» ile çalışma ekleyin; oran yalnız DRL&apos;si tanımlı bölgeleri sayar.
                </p>
              ) : (
                <table className="mt-2 w-full border-collapse text-[11px]">
                  <caption className="sr-only">Bölge bazlı DRL aşım oranları</caption>
                  <thead>
                    <tr className="text-left text-slate-400">
                      <th scope="col" className="py-1 font-bold">Bölge</th>
                      <th scope="col" className="py-1 text-right font-bold">Çalışma</th>
                      <th scope="col" className="py-1 text-right font-bold">DRL üstü</th>
                      <th scope="col" className="py-1 text-right font-bold">Oran</th>
                      <th scope="col" className="py-1 text-right font-bold">Medyan DLP</th>
                      <th scope="col" className="py-1 text-right font-bold">DRL</th>
                    </tr>
                  </thead>
                  <tbody>
                    {quality.byRegion.map((r) => (
                      <tr key={r.region} className="border-t border-[#182231]">
                        <td className="py-1 text-slate-200">{r.label}</td>
                        <td className="py-1 text-right font-mono text-slate-300">{r.studies}</td>
                        <td className="py-1 text-right font-mono text-amber-200">{r.exceeded}</td>
                        <td className={`py-1 text-right font-mono font-bold ${r.ratePct > 0 ? "text-amber-200" : "text-emerald-200"}`}>
                          %{r.ratePct.toFixed(1).replace(".", ",")}
                        </td>
                        <td className="py-1 text-right font-mono text-slate-300">{r.medianDlp.toFixed(1).replace(".", ",")}</td>
                        <td className="py-1 text-right font-mono text-slate-500">{r.drlDlp}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}

              <p className="mt-1.5 text-[10px] leading-snug text-slate-500">
                {quality.note}
                {quality.noDrl > 0 ? ` ${quality.noDrl} çalışmanın bölgesi için kurum DRL'si tanımlanmalı.` : ""}
              </p>

              {quality.byStation.length > 0 && (
                <details className="mt-2 rounded border border-[#223047] bg-[#101823] p-2" open={quality.byStation.some((x) => x.ratePct > 0)}>
                  <summary className="cursor-pointer text-[10px] font-black uppercase tracking-wider text-slate-300">
                    Cihaz / protokol kırılımı ({quality.byStationTotal}
                    {quality.byStationTotal > quality.byStation.length ? `, ilk ${quality.byStation.length}` : ""})
                  </summary>
                  <table className="mt-1.5 w-full border-collapse text-[11px]">
                    <caption className="sr-only">Cihaz ve protokol bazlı DRL aşım oranları</caption>
                    <thead>
                      <tr className="text-left text-slate-400">
                        <th scope="col" className="py-1 font-bold">Cihaz</th>
                        <th scope="col" className="py-1 font-bold">Protokol</th>
                        <th scope="col" className="py-1 text-right font-bold">Çalışma</th>
                        <th scope="col" className="py-1 text-right font-bold">DRL üstü</th>
                        <th scope="col" className="py-1 text-right font-bold">Oran</th>
                        <th scope="col" className="py-1 text-right font-bold">Medyan DLP</th>
                      </tr>
                    </thead>
                    <tbody>
                      {quality.byStation.map((x) => (
                        <tr key={`${x.station}|${x.protocol}`} className="border-t border-[#182231]">
                          <td className="py-1 text-slate-200">{x.station}</td>
                          <td className="py-1 text-slate-300">{x.protocol}</td>
                          <td className="py-1 text-right font-mono text-slate-300">{x.studies}</td>
                          <td className="py-1 text-right font-mono text-amber-200">{x.exceeded}</td>
                          <td className={`py-1 text-right font-mono font-bold ${x.ratePct > 0 ? "text-amber-200" : "text-emerald-200"}`}>
                            %{x.ratePct.toFixed(1).replace(".", ",")}
                          </td>
                          <td className="py-1 text-right font-mono text-slate-300">{x.medianDlp.toFixed(1).replace(".", ",")}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  <p className="mt-1 text-[10px] leading-snug text-slate-500">
                    Cihaz adı çalışma kaydından gelir (DICOM StationName / ProtocolName); adı olmayan {quality.stationUnknown} çalışma «—» altında toplanır.
                    Bölgeye eşlenemeyen çalışma bu kırılıma da girmez; cihaz adı hasta kimliği değildir.
                  </p>
                </details>
              )}

              {/* Bölge eşlemesi: sözlük yetmediğinde kurum kendi yazımını sabitler. */}
              <div className="mt-2 rounded border border-[#223047] bg-[#101823] p-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-[10px] font-black uppercase tracking-wider text-slate-300">Bölge eşlemesi</span>
                  <span className="text-[10px] text-slate-500">
                    {quality.regionSource.kurum} kurum · {quality.regionSource.sozluk} sözlük · {quality.regionSource.yok} eşlenemedi
                  </span>
                </div>

                {quality.unmatched.length > 0 ? (
                  <>
                    <p className="mt-1 text-[10px] leading-snug text-slate-400">
                      Bu bölümler DRL bölgesine eşlenemedi ve <b className="text-slate-300">orana girmiyor</b>. Kurum yazımını eşleyin (yalnız CT çalışmaları sayılır).
                    </p>
                    <ul className="mt-1 space-y-1">
                      {quality.unmatched.map((u) => (
                        <li key={u.label} className="flex flex-wrap items-center gap-1.5 text-[10.5px] text-slate-300">
                          <span className="min-w-24 font-mono">{u.label}</span>
                          <span className="text-slate-500">{u.studies} çalışma</span>
                          {regionMap?.canEdit ? (
                            <>
                              <select
                                aria-label={`${u.label} için DRL bölgesi`}
                                value={mapDraft[u.label] ?? ""}
                                onChange={(e) => setMapDraft((d) => ({ ...d, [u.label]: e.target.value as EffectiveDoseRegion | "" }))}
                                className="rounded border border-[#223047] bg-[#141b24] px-1 py-0.5 text-[10px] text-slate-200"
                              >
                                <option value="">Bölge seç…</option>
                                {EFFECTIVE_DOSE_REGIONS.map((r) => <option key={r.id} value={r.id}>{r.label}</option>)}
                              </select>
                              <button
                                type="button"
                                data-help-id="bolge-esle" disabled={mapBusy || !mapDraft[u.label]}
                                onClick={() => {
                                  const region = mapDraft[u.label];
                                  if (!region) return;
                                  void saveMap(
                                    [...(regionMap?.entries ?? []), { match: u.label, region }],
                                    `«${u.label}» → ${region} eşlemesi kaydedildi (tüm kullanıcılar bu eşlemeyi görür).`
                                  );
                                }}
                                className="cursor-pointer rounded border border-emerald-400/50 bg-emerald-500/10 px-1.5 py-0.5 text-[10px] font-bold text-emerald-200 hover:bg-emerald-500/20 disabled:cursor-not-allowed disabled:opacity-40"
                              >Eşle</button>
                            </>
                          ) : (
                            <span className="text-slate-500">(eşlemeyi radyolog/yönetici ekler)</span>
                          )}
                        </li>
                      ))}
                    </ul>
                  </>
                ) : (
                  <p className="mt-1 text-[10px] leading-snug text-slate-500">
                    Penceredeki tüm CT çalışmaları bir bölgeye eşlendi.
                  </p>
                )}

                {regionMap && regionMap.entries.length > 0 && (
                  <ul className="mt-1.5 flex flex-wrap gap-1">
                    {regionMap.entries.map((e) => (
                      <li key={e.match} className="flex items-center gap-1 rounded border border-slate-500/40 bg-white/5 px-1.5 py-0.5 text-[10px] text-slate-300">
                        <span className="font-mono">{e.match}</span>
                        <span className="text-slate-500">→</span>
                        <span>{EFFECTIVE_DOSE_REGIONS.find((r) => r.id === e.region)?.label ?? e.region}</span>
                        {regionMap.canEdit && (
                          <button
                            type="button"
                            data-help-id="bolge-esle-sil" aria-label={`${e.match} eşlemesini sil`}
                            disabled={mapBusy}
                            onClick={() => void saveMap(regionMap.entries.filter((x) => x.match !== e.match), `«${e.match}» eşlemesi silindi.`)}
                            className="cursor-pointer px-0.5 text-rose-300 hover:text-rose-200 disabled:opacity-40"
                          >×</button>
                        )}
                      </li>
                    ))}
                  </ul>
                )}
                {mapMsg && <p role="status" aria-live="polite" className="mt-1 text-[10px] text-slate-400">{mapMsg}</p>}
                {regionMap?.scope === "yok" && !regionMap.canEdit && (
                  <p className="mt-1 text-[10px] text-slate-500">Kurum eşlemesi tanımlı değil; sözlük anahtarları kullanılıyor.</p>
                )}
              </div>
            </>
          )}
        </div>

        <p id="dose-disclaimer" className="mt-3 rounded border border-amber-400/30 bg-amber-400/5 p-2 text-[10px] leading-relaxed text-amber-200">
          Bu panel bilgi amaçlıdır. Değerler yalnızca belgede yazılanlardır; eksik değer tahmin edilmez.
          Etkin doz yaklaşık göstergedir, DRL değerleri örnektir. Klinik karar veya dozimetri ölçümü yerine geçmez.
        </p>
      </div>
    </div>
  );
}
