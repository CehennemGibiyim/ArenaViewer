"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useFocusTrap } from "@/lib/useFocusTrap";
import type { StudyRow, UserInfo } from "@/lib/types";
import { apiFetch } from "@/lib/csrfClient";
import { appropriatenessFor } from "@/lib/icd10";
import { rulesForScoring, type InstitutionAppropriatenessRule } from "@/lib/icdCatalog";
import TriageQueue from "./TriageQueue";
import TriageImpactPanel from "./TriageImpactPanel";
import StudyLabelsDialog from "./StudyLabelsDialog";
import CohortPanel from "./CohortPanel";
import { parsePreviewMeta, decodeFrameToRgba } from "@/lib/pacsPreview";
import { DEFAULT_WORKLIST_PREFS, WORKLIST_COLUMNS, mergeWorklistPrefs, worklistPrefsFromStored, type WorklistColumn, type WorklistPrefs } from "@/lib/worklistPrefs";
import {
  clearOfflineCache, formatRemaining, offlineCopyStatus, offlineOptInKey, peekOfflineCache,
  readOfflineCache, writeOfflineCache,
  type OfflineWorklistCache,
} from "@/lib/offlineWorklist";

/** localStorage erişimi kapalıysa (gizli mod/politika) çökmeden `null` döner. */
function safeStorage(): Storage | null {
  try { return typeof window === "undefined" ? null : window.localStorage; } catch { return null; }
}

/** Etiket rozeti (GET /api/study-labels): sayaç + renk (h-label kalanı). */
interface LabelBadge {
  id: string;
  label: string;
  tone: string;
  count: number;
  custom?: boolean;
  retired?: boolean;
}

const LABEL_TONE: Record<string, string> = {
  violet: "border-violet-400/50 bg-violet-500/15 text-[var(--ac-violet200)]",
  amber: "border-amber-400/50 bg-amber-500/15 text-[var(--ac-yellow200)]",
  rose: "border-rose-400/50 bg-rose-500/15 text-[var(--ac-rose200)]",
  sky: "border-sky-400/50 bg-sky-500/15 text-[var(--ac-cyan200)]",
  cyan: "border-cyan-400/50 bg-cyan-500/15 text-[var(--ac-cyan200)]",
  emerald: "border-emerald-400/50 bg-emerald-500/15 text-[var(--ac-emerald200)]",
  slate: "border-[var(--t39)] bg-[var(--t17)] text-[var(--sl300)]",
};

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
  /** İstem formu endikasyonu (d-icd): uygunluk puanı bundan hesaplanır. */
  indication?: string;
}

const MWL_STATUS: Record<string, string> = { SCHEDULED: "Planlandı", ARRIVED: "Geldi", STARTED: "Başladı", COMPLETED: "Tamamlandı", CANCELLED: "İptal" };

/**
 * İstem formu endikasyonu + yaklaşık uygunluk puanı (d-icd).
 *
 * Puan yalnız **eşleşme varsa** gösterilir; eşleşme yoksa neden yazılır
 * (sessiz «0» ya da uydurma puan yok). Kurum kuralları önce denenir.
 */
function MwlIndicationCell({ row, rules }: { row: MwlRow; rules: InstitutionAppropriatenessRule[] }) {
  const ind = (row.indication ?? "").trim();
  if (!ind) {
    return (
      <span className="text-[10px] italic text-[var(--sl500)]" title="İstem formunda endikasyon alanı boş (0040,1002)">
        endikasyon yok
      </span>
    );
  }
  const a = appropriatenessFor(row.modality, row.bodyPart, ind, { institutionRules: rulesForScoring(rules) });
  const tone = a.score == null
    ? "text-[var(--sl400)]"
    : a.score >= 7 ? "text-[var(--ac-emerald300)]" : a.score >= 4 ? "text-[var(--ac-amber300)]" : "text-[var(--ac-rose300)]";
  return (
    <div className="max-w-[18rem]">
      <div className="truncate" title={ind}>{ind}</div>
      <div className={`mt-0.5 text-[9.5px] font-semibold ${tone}`} title={a.note}>
        {a.score == null ? `uygunluk puanlanmadı · ${a.note}` : `uygunluk ${a.score}/9${a.source === "kurum" ? " · kurum kuralı" : ""}`}
      </div>
    </div>
  );
}

interface Props {
  open: boolean;
  onClose: () => void;
  user: UserInfo;
  onOpenStudy: (s: StudyRow) => void;
  onOpenPacs: (s: PacsStudy) => void;
}

const STATUS_LABEL: Record<string, string> = { bekliyor: "Bekliyor", okunuyor: "Okunuyor", taslak: "Taslak", onayli: "Onaylı" };

/** "liste" tablosunun kullanıcıya açık sütunları (w-worklist): kimlikler sunucuda saklanan tercihten gelir. */
const LISTE_COLUMN_LABELS: Record<WorklistColumn, string> = {
  triaj: "Triyaj ▼", hasta: "Hasta", id: "ID", modalite: "Modalite", aciklama: "Açıklama",
  tarih: "Tarih", durum: "Durum", atanan: "Atanan", rapor: "Rapor",
};
const LISTE_COLUMNS = WORKLIST_COLUMNS.map((id) => ({ id, label: LISTE_COLUMN_LABELS[id] }));

/** Dar ekranda gizlenen sütunlar tercihen görünür olsa bile mevcut davranış korunur. */
function responsiveColumnClass(id: WorklistColumn): string {
  return id === "tarih" ? "hidden sm:table-cell" : id === "atanan" || id === "rapor" ? "hidden md:table-cell" : "";
}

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
  const [tab, setTab] = useState<"liste" | "triaj" | "pacs" | "mwl" | "kohort">("liste");
  const [rows, setRows] = useState<StudyRow[]>([]);
  const [q, setQ] = useState("");
  const [status, setStatus] = useState("");
  const [loading, setLoading] = useState(false);
  const [pacs, setPacs] = useState<PacsStudy[]>([]);
  const [pq, setPq] = useState("");
  const [pacsErr, setPacsErr] = useState("");
  const [mwl, setMwl] = useState<MwlRow[]>([]);
  /** Kurum uygunluk kuralları (d-icd); okunamazsa yalnız yerleşik kurallar. */
  const [icdRules, setIcdRules] = useState<InstitutionAppropriatenessRule[]>([]);
  const [mwlDate, setMwlDate] = useState("");
  const [mwlModality, setMwlModality] = useState("");
  const [mwlOpen, setMwlOpen] = useState(true);
  const [worklistColumns, setWorklistColumns] = useState<Record<WorklistColumn, boolean>>({ ...DEFAULT_WORKLIST_PREFS.columns });
  const [columnsOpen, setColumnsOpen] = useState(false);
  const [mwlErr, setMwlErr] = useState("");
  const [mwlBusy, setMwlBusy] = useState(false);
  const [mwlNote, setMwlNote] = useState("");
  const [mwlLoaded, setMwlLoaded] = useState(false);
  // metadata-first «ilk kare» önizlemesi: yalnız 1 kesit indirilir (PACS import değildir)
  const [preview, setPreview] = useState<{ patientName: string; patientId: string; modality: string } | null>(null);
  /** Etiket filtresi + rozetler (h-label kalanı): sayılar kurum kapsamlıdır. */
  const [labelFilter, setLabelFilter] = useState("");
  const [labelBadges, setLabelBadges] = useState<LabelBadge[]>([]);
  const dialogRef = useRef<HTMLDivElement>(null);
  const previewRef = useRef<HTMLDivElement>(null);
  // Odak tuzağı: çalışma listesi ve üstteki PACS önizlemesi (i-a11y).
  useFocusTrap(dialogRef, open);
  useFocusTrap(previewRef, open && preview !== null);
  // Kurum uygunluk kuralları (d-icd): MWL satırındaki puanı kurum tablosu belirler.
  // Okunamazsa liste yalnız yerleşik kurallarla çalışır (ekran kilitlenmez).
  useEffect(() => {
    if (!open) return;
    apiFetch("/api/study-labels")
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { badges?: LabelBadge[] } | null) => setLabelBadges(Array.isArray(d?.badges) ? d!.badges : []))
      .catch(() => {});
    apiFetch("/api/templates/icd")
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { rules?: InstitutionAppropriatenessRule[] } | null) =>
        setIcdRules(Array.isArray(d?.rules) ? d!.rules : []))
      .catch(() => {});
  }, [open]);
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
  // Çevrimdışı çalışma listesi (i-mobile): varsayılan KAPALI, cihazda süreli ve
  // maskeli kopya. Yalnız görüntüleme içindir; çalışma açma/paylaşım çevrimdışı
  // çalışmaz. Sunucuya ya da PACS'a hiçbir şey yazılmaz.
  const [offlineOn, setOfflineOn] = useState(false);
  const offlineOnRef = useRef(false);
  const [offlineCache, setOfflineCache] = useState<OfflineWorklistCache | null>(null);
  const [offlineMeta, setOfflineMeta] = useState<{ savedAt: number; count: number } | null>(null);
  const [offlineErr, setOfflineErr] = useState("");
  // Kalan süre sayacı: 30 sn'de bir tazelenir; kopya dolduğunda kullanıcı bunu
  // «sessizce kaybolmuş liste» olarak değil, açık bir durum olarak görür.
  const [nowTick, setNowTick] = useState(() => Date.now());
  // Ekip etiketleri (h-label): yalnız sunucu listesinde, satır başına açılır.
  const [labelRow, setLabelRow] = useState<StudyRow | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const r = await apiFetch(`/api/studies?${new URLSearchParams({ q, status, ...(labelFilter ? { label: labelFilter } : {}) })}`);
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const data = (await r.json()) as StudyRow[];
      setRows(data);
      setOfflineCache(null);
      // Kopya yalnız filtresiz tam listeden alınır: filtrelenmiş bir alt küme
      // "çevrimdışıyken tüm işler" yanılgısı yaratırdı.
      const st = safeStorage();
      if (st && offlineOnRef.current && !q && !status) {
        try {
          const c = writeOfflineCache(st, user.id, data);
          setOfflineMeta({ savedAt: c.savedAt, count: c.items.length });
          setOfflineErr("");
        } catch {
          setOfflineErr("Çevrimdışı kopya yazılamadı (tarayıcı depolaması dolu veya kapalı).");
        }
      } else if (!offlineOnRef.current) {
        setOfflineErr("");
      }
    } catch {
      let cache: OfflineWorklistCache | null = null;
      // «Kopya yok» ile «kopya vardı, süresi doldu» ayrı mesajlardır: ikincisi
      // yeniden bağlanınca tazeleneceğini söyler, birincisi söylemez. Bu yüzden
      // silen okumadan **önce** kayda bakılır.
      let expired = false;
      try {
        const st = safeStorage();
        const peeked = st ? peekOfflineCache(st, user.id) : null;
        expired = !!peeked && offlineCopyStatus(peeked.savedAt).state === "suresi_gecte";
        cache = st ? readOfflineCache(st, user.id) : null;
      } catch { cache = null; expired = false; }
      setRows([]);
      setOfflineCache(cache);
      setOfflineErr(cache
        ? "Sunucuya ulaşılamadı — aşağıdaki **çevrimdışı kopya** gösteriliyor (salt okunur)."
        : expired
          ? "Sunucuya ulaşılamadı; bu cihazdaki çevrimdışı kopyanın **24 saatlik süresi doldu** ve silindi. Yeniden bağlanınca tazelenir."
          : "Sunucuya ulaşılamadı; bu cihazda geçerli çevrimdışı kopya yok.");
    } finally {
      setLoading(false);
    }
  }, [q, status, labelFilter, user.id]);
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
          setWorklistColumns({ ...p.columns });
          setWorklistMsg("Görünüm hesabınızdan yüklendi (cihazlar arası).");
        }
      } catch { /* çevrimdışı: varsayılan görünüm */ }
      finally { wlHydrated.current = true; }
    })();
  }, [open]);

  // Çevrimdışı kopya tercihi cihazda tutulur (hesap tercihine yazılmaz: cihaz
  // başına bir karardır). Modal açılınca hidrasyon asenkron yapılır.
  useEffect(() => {
    if (!open) return;
    void (async () => {
      await Promise.resolve();
      try {
        const st = safeStorage();
        if (!st) return;
        const on = st.getItem(offlineOptInKey(user.id)) === "1";
        offlineOnRef.current = on;
        setOfflineOn(on);
        const found = on ? peekOfflineCache(st, user.id) : null;
        const c = on ? readOfflineCache(st, user.id) : null;
        setOfflineMeta(c ? { savedAt: c.savedAt, count: c.items.length } : null);
        if (on && !c) {
          // Kopya yok/süresi doldu: sessiz kalmak «çevrimdışıyken elimde ne var»
          // sorusunu yanıtsız bırakırdı. Ayar açık kalır, kullanıcıya söylenir.
          const expired = !!found && offlineCopyStatus(found.savedAt).state === "suresi_gecte";
          setOfflineErr(expired
            ? "Çevrimdışı kopyanın 24 saatlik süresi doldu ve silindi; sunucuya bağlanınca tazelenecek."
            : found
              ? ""
              : "Bu cihazda henüz çevrimdışı kopya yok; filtre temizken liste bir sonraki yüklemede saklanır.");
        }
      } catch { /* depolama kapalı: çevrimdışı kopya kullanılamaz */ }
    })();
  }, [open, user.id]);

  // Kalan süre sayacı yalnız modal açıkken ve kopya varken çalışır (boşuna
  // zamanlayıcı tutmamak için); kapanışta temizlenir.
  useEffect(() => {
    if (!open || !offlineMeta) return;
    const t = setInterval(() => setNowTick(Date.now()), 30_000);
    return () => clearInterval(t);
  }, [open, offlineMeta]);

  const toggleOffline = () => {
    const st = safeStorage();
    if (!st) { setOfflineErr("Tarayıcı depolaması kullanılamıyor; çevrimdışı kopya açılamaz."); return; }
    const next = !offlineOn;
    try {
      if (next) {
        st.setItem(offlineOptInKey(user.id), "1");
        offlineOnRef.current = true;
        if (rows.length && !q && !status) {
          const c = writeOfflineCache(st, user.id, rows);
          setOfflineMeta({ savedAt: c.savedAt, count: c.items.length });
          setWorklistMsg("Çevrimdışı kopya bu cihaza kaydedildi (maskeli, 24 saat).");
        } else {
          setWorklistMsg("Çevrimdışı kopya açıldı; filtre temizken liste bir sonraki yüklemede saklanır.");
        }
        setOfflineErr("");
      } else {
        offlineOnRef.current = false;
        st.removeItem(offlineOptInKey(user.id));
        clearOfflineCache(st, user.id);
        setOfflineCache(null);
        setOfflineMeta(null);
        setWorklistMsg("Çevrimdışı kopya kapatıldı ve bu cihazdan silindi.");
        setOfflineErr("");
      }
      setOfflineOn(next);
    } catch {
      setOfflineErr("Çevrimdışı kopya ayarı yazılamadı (depolama kapalı/dolu).");
    }
  };

  const clearOfflineCopy = () => {
    const st = safeStorage();
    try { if (st) clearOfflineCache(st, user.id); } catch { /* yoksay */ }
    setOfflineCache(null);
    setOfflineMeta(null);
    setWorklistMsg("Çevrimdışı kopya bu cihazdan silindi.");
    setOfflineErr("");
  };

  const toggleListeColumn = (column: WorklistColumn, visible: boolean) => {
    const next = { ...worklistColumns, [column]: visible };
    if (!visible && WORKLIST_COLUMNS.every((c) => !next[c])) {
      setWorklistMsg("En az bir sütun görünür kalmalı; son sütun gizlenemez.");
      return;
    }
    setWorklistColumns(next);
    setWorklistMsg("Sütun görünürlüğü hesaba kaydedilecek.");
  };

  const resetListeColumns = () => {
    setWorklistColumns({ ...DEFAULT_WORKLIST_PREFS.columns });
    setWorklistMsg("Sütun görünürlüğü varsayılanlara döndürülecek.");
  };

  // Değişiklikleri hesaba yaz (debounce). Oturum yoksa sessizce yalnız bu oturum.
  useEffect(() => {
    if (!open || !wlHydrated.current) return;
    const snapshot: WorklistPrefs = mergeWorklistPrefs(DEFAULT_WORKLIST_PREFS, { tab, status, q, mwlModality, mwlOpen, columns: worklistColumns });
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
  }, [open, tab, status, q, mwlModality, mwlOpen, worklistColumns]);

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
      const indNote = (row.indication ?? "").trim() ? " · istem endikasyonu kayda işlendi" : "";
      setMwlNote(`${d.created ? "Yeni çalışma açıldı" : "Mevcut çalışma güncellendi"} (#${d.id})${indNote}`);
      setMwl((prev) => prev.map((x) => (x.stepId === row.stepId && x.accession === row.accession ? { ...x, status: "ARRIVED" } : x)));
    }
    setMwlBusy(false);
  };

  const offlineRows = (offlineCache?.items ?? []).filter((it) => {
    const needle = q.trim().toLocaleLowerCase("tr-TR");
    if (!needle) return status === "" || it.workStatus === status;
    const hay = `${it.patientLabel} ${it.patientRef} ${it.modality}`.toLocaleLowerCase("tr-TR");
    return hay.includes(needle) && (status === "" || it.workStatus === status);
  });
  const offlineAge = offlineCache ? new Date(offlineCache.savedAt).toLocaleString("tr-TR") : "";
  // Kalan süre: cihaz saatiyle hesaplanır (dürüst sınır: sunucu saati doğrulanmaz).
  const offlineKalan = offlineCopyStatus(offlineMeta?.savedAt ?? null, nowTick);
  const visibleListeColumns = LISTE_COLUMNS.filter((c) => worklistColumns[c.id]);
  const listeColSpan = visibleListeColumns.length + 1; // + işlem (aç/etiket) sütunu

  if (!open) return null;
  return (
    <div ref={dialogRef} tabIndex={-1} data-help-id="calisma-listesi-modal" role="dialog" aria-modal="true" aria-label="Çalışma listesi" className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4 backdrop-blur-sm">
      <div className="flex h-full max-h-[88vh] w-full max-w-6xl flex-col overflow-hidden rounded-xl border border-[var(--t34)] bg-[var(--t05)] shadow-2xl">
        <div className="flex items-center gap-3 border-b border-[var(--t25)] px-4 py-3">
          <h2 className="text-sm font-black tracking-wide text-[var(--sl100)]">Çalışma listesi</h2>
          <div className="flex min-w-0 items-center gap-1 overflow-x-auto">
          {(["liste", "triaj", "pacs", "mwl", "kohort"] as const).map((t) => (
            <button key={t} data-help-id="liste-sekme" onClick={() => setTab(t)} className={`min-h-9 shrink-0 rounded px-3 py-1.5 text-xs font-bold ${tab === t ? "bg-cyan-400/15 text-[var(--ac-cyan300)] ring-1 ring-cyan-400/40" : "text-[var(--sl400)] hover:text-[var(--sl200)]"}`}>{t === "liste" ? "Yerel / HBYS" : t === "triaj" ? "AI Triaj" : t === "pacs" ? "PACS (DICOMweb)" : t === "mwl" ? "İş listesi (MWL)" : "Kohort"}</button>
          ))}
          </div>
          <button type="button" onClick={onClose} aria-label="Çalışma listesini kapat" className="ml-auto min-h-9 cursor-pointer rounded border border-[var(--t39)] bg-[var(--t17)] px-2.5 py-1 text-xs text-[var(--sl300)] hover:text-white">✕</button>
        </div>

        {tab === "liste" && (
          <>
            <div className="flex flex-wrap items-center gap-2 border-b border-[var(--t25)] px-4 py-2 text-xs">
              <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Hasta, ID, açıklama ara…" aria-label="Çalışma listesinde ara" className="min-h-9 w-full rounded border border-[var(--t30)] bg-[var(--t10)] px-2 py-1.5 text-[var(--sl200)] placeholder:text-[var(--sl600)] focus:outline-none sm:w-64" />
              <select value={status} onChange={(e) => setStatus(e.target.value)} aria-label="Durum filtresi" className="min-h-9 rounded border border-[var(--t30)] bg-[var(--t10)] px-2 py-1.5 text-[var(--sl200)]">
                <option value="">Tüm durumlar</option>
                {Object.entries(STATUS_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
              </select>
              <button type="button" data-help-id="liste-sutunlar" onClick={() => setColumnsOpen((v) => !v)} aria-expanded={columnsOpen} aria-controls="worklist-columns-panel" className="min-h-9 cursor-pointer rounded border border-[var(--t30)] bg-[var(--t10)] px-2 text-[var(--sl300)] hover:text-[var(--sl100)]" title="Liste sütunlarının görünürlüğünü seç (hesabınızda saklanır)">Sütunlar</button>
              <span className="hidden text-[var(--sl500)] sm:inline">Triyaj önceliğine göre sıralıdır (en acil üstte).</span>
              <label className="flex min-h-9 cursor-pointer items-center gap-1.5 rounded border border-[var(--t30)] bg-[var(--t10)] px-2 text-[var(--sl300)]" title="Yalnız bu cihazda, maskeli ve 24 saat geçerli salt-okunur kopya. Sunucuya/PACS'a yazılmaz; çıkışta silinir.">
                <input type="checkbox" checked={offlineOn} onChange={toggleOffline} className="h-4 w-4" />
                çevrimdışı kopya
              </label>
              {offlineMeta && offlineKalan.state !== "yok" && (
                <span
                  className={`min-h-9 self-center px-1 text-[10px] font-semibold ${offlineKalan.state === "suresi_gecte" ? "text-[var(--ac-rose300)]" : offlineKalan.state === "yakinda_doluyor" ? "text-[var(--ac-yellow200)]" : "text-[var(--sl500)]"}`}
                  data-offline-remaining={offlineKalan.state}
                >
                  {offlineKalan.state === "suresi_gecte"
                    ? "kopyanın süresi doldu"
                    : `kalan ${formatRemaining(offlineKalan.remainingMs)}${offlineKalan.state === "yakinda_doluyor" ? " — süre doluyor" : ""}`}
                </span>
              )}
              {offlineMeta && offlineKalan.state !== "yok" && (
                <button type="button" data-help-id="liste-kopya-sil" onClick={clearOfflineCopy} className="min-h-9 cursor-pointer rounded border border-[var(--t30)] px-2 text-[10px] text-[var(--sl400)] hover:text-[var(--ac-rose300)]" title={`Son kopya: ${new Date(offlineMeta.savedAt).toLocaleString("tr-TR")} · ${offlineMeta.count} satır`}>kopyayı sil</button>
              )}
              {worklistMsg && <span className="text-[10px] text-[var(--sl400)]">{worklistMsg}</span>}
              <button data-help-id="liste-yenile" onClick={() => void load()} className="ml-auto min-h-9 cursor-pointer px-1 text-[var(--ac-cyan400)]">⟳ yenile</button>
            </div>
            {columnsOpen && (
              <div id="worklist-columns-panel" className="flex flex-wrap items-center gap-2 border-b border-[var(--t22)] px-4 py-2 text-[11px]" role="group" aria-label="Liste sütun görünürlüğü">
                <span className="text-[var(--sl500)]">Gösterilecek sütunlar:</span>
                {LISTE_COLUMNS.map((col) => (
                  <label key={col.id} className="flex min-h-7 cursor-pointer items-center gap-1.5 rounded border border-[var(--t30)] bg-[var(--t10)] px-2 text-[var(--sl300)]">
                    <input type="checkbox" checked={worklistColumns[col.id]} onChange={(e) => toggleListeColumn(col.id, e.target.checked)} aria-label={`${col.label} sütununu göster`} className="h-4 w-4" />
                    {col.label}
                  </label>
                ))}
                <button type="button" data-help-id="liste-sutun-goster" onClick={resetListeColumns} className="min-h-7 cursor-pointer rounded border border-[var(--t30)] px-2 text-[var(--sl400)] hover:text-[var(--ac-cyan300)]">tümünü göster</button>
                <span className="text-[var(--sl600)]">tercih hesabınızda saklanır; hasta bilgisi yazılmaz</span>
              </div>
            )}
            {labelBadges.length > 0 && (
              <div className="flex flex-wrap items-center gap-1.5 border-b border-[var(--t22)] px-4 py-1.5 text-[10.5px]" role="group" aria-label="Etikete göre süz">
                <span className="text-[var(--sl500)]">Etiket:</span>
                <button
                  type="button"
                  data-help-id="liste-filtre-temizle" onClick={() => setLabelFilter("")}
                  aria-pressed={labelFilter === ""}
                  className={`min-h-7 cursor-pointer rounded-full border px-2 ${labelFilter === "" ? "border-cyan-400/50 bg-cyan-500/15 text-[var(--ac-cyan300)]" : "border-[var(--t30)] text-[var(--sl400)] hover:text-[var(--sl200)]"}`}
                >Tümü{rows.length ? ` (${rows.length})` : ""}</button>
                {labelBadges.filter((b) => !b.retired).map((b) => (
                  <button
                    key={b.id}
                    type="button"
                    data-help-id="liste-etiket-filtre" onClick={() => setLabelFilter((cur) => (cur === b.id ? "" : b.id))}
                    aria-pressed={labelFilter === b.id}
                    title={`${b.label} — ${b.count} çalışma${b.custom ? " (kurum etiketi)" : ""}`}
                    className={`min-h-7 cursor-pointer rounded-full border px-2 ${labelFilter === b.id ? LABEL_TONE[b.tone] ?? LABEL_TONE.slate : "border-[var(--t30)] text-[var(--sl400)] hover:text-[var(--sl200)]"}`}
                  >{b.label} <span className="font-mono opacity-80">{b.count}</span></button>
                ))}
                {labelFilter && <span className="text-[var(--sl600)]">süzgeç açık — yalnız bu etiketi taşıyan çalışmalar</span>}
              </div>
            )}
            {offlineOn && !offlineCache && (
              <div className="border-b border-[var(--t25)] px-4 py-1.5 text-[10px] text-[var(--sl500)]">
                Çevrimdışı kopyada ad baş harfleri, hasta no son iki karakteri, tarih ve sınırlı meta veri bulunur; seri açıklaması, görüntü, rapor metni ve çalışma UID’si saklanmaz. Kopya anonim değildir ve cihazda şifresizdir. Süre dolumu okunurken denetlenir; çıkışta veya «kopyayı sil» ile silinir. Kurum değişikliği ve yetki iptali çevrimdışında doğrulanamaz; paylaşılan cihazlarda kullanmayın.
              </div>
            )}
            {offlineErr && <div className="border-b border-[var(--t25)] bg-amber-500/10 px-4 py-1.5 text-[11px] font-semibold text-[var(--ac-yellow200)]">{offlineErr}</div>}
            {offlineCache && (
              <div className="border-b border-[var(--t25)] bg-cyan-500/10 px-4 py-1.5 text-[11px] font-semibold text-[var(--ac-cyan300)]">
                📴 Çevrimdışı kopya — {offlineAge} · {offlineCache.items.length} satır · yalnız görüntüleme, hasta bilgileri maskeli.
              </div>
            )}
            <div className="min-h-0 flex-1 overflow-auto">
              <table className="w-full border-collapse text-[11px]">
                <thead className="sticky top-0 bg-[var(--t05)] text-left text-[var(--sl500)]">
                  <tr>
                    {visibleListeColumns.map((col) => (
                      <th key={col.id} className={`border-b border-[var(--t25)] px-3 py-2 font-semibold ${responsiveColumnClass(col.id)}`}>{col.label}</th>
                    ))}
                    <th className="border-b border-[var(--t25)] px-3 py-2 font-semibold" />
                  </tr>
                </thead>
                <tbody>
                  {offlineCache && offlineRows.length === 0 && <tr><td colSpan={listeColSpan} className="px-3 py-8 text-center text-[var(--sl500)]">Çevrimdışı kopyada eşleşen kayıt yok.</td></tr>}
                  {!offlineCache && rows.length === 0 && <tr><td colSpan={listeColSpan} className="px-3 py-8 text-center text-[var(--sl500)]">{loading ? "Yükleniyor…" : "Kayıt yok. Görüntü açıp ☁ ile sunucuya kaydedin veya HBYS/PACS'tan getirin."}</td></tr>}
                  {offlineCache && offlineRows.map((it) => (
                    <tr key={`off-${it.id}`} className="hover:bg-[var(--t14)]">
                      {worklistColumns.triaj && <td className="border-b border-[var(--t18)] px-3 py-2 text-[var(--sl600)]">—</td>}
                      {worklistColumns.hasta && <td className="border-b border-[var(--t18)] px-3 py-2 font-semibold text-[var(--sl100)]">{it.patientLabel}</td>}
                      {worklistColumns.id && <td className="border-b border-[var(--t18)] px-3 py-2 font-mono text-[var(--sl400)]">{it.patientRef}</td>}
                      {worklistColumns.modalite && <td className="border-b border-[var(--t18)] px-3 py-2 font-bold text-[var(--ac-cyan300)]">{it.modality || "—"}</td>}
                      {worklistColumns.aciklama && <td className="max-w-[220px] truncate border-b border-[var(--t18)] px-3 py-2 text-[var(--sl300)]">— <span className="text-[var(--sl600)]">({it.sliceCount})</span></td>}
                      {worklistColumns.tarih && <td className="hidden border-b border-[var(--t18)] px-3 py-2 text-[var(--sl400)] sm:table-cell">{it.studyDate}</td>}
                      {worklistColumns.durum && <td className="border-b border-[var(--t18)] px-3 py-2 text-[var(--sl300)]">{STATUS_LABEL[it.workStatus] ?? it.workStatus ?? "—"}</td>}
                      {worklistColumns.atanan && <td className="hidden border-b border-[var(--t18)] px-3 py-2 text-[var(--sl600)] md:table-cell">—</td>}
                      {worklistColumns.rapor && <td className="hidden border-b border-[var(--t18)] px-3 py-2 md:table-cell">{it.reportStatus ? <span className={it.reportStatus === "onaylandi" ? "text-[var(--ac-emerald300)]" : "text-[var(--ac-rose300)]"}>{it.reportStatus === "onaylandi" ? "onaylı" : "taslak"}</span> : <span className="text-[var(--sl600)]">—</span>}</td>}
                      <td className="border-b border-[var(--t18)] px-3 py-2 text-right text-[10px] text-[var(--sl600)]">çevrimdışı</td>
                    </tr>
                  ))}
                  {!offlineCache && rows.map((s) => (
                    <tr key={s.id} className="hover:bg-[var(--t14)]">
                      {worklistColumns.triaj && <td className="border-b border-[var(--t18)] px-3 py-2">{triageChip(s.triageLevel, s.triageScore)}{criticalBadge(s.triageScore)}</td>}
                      {worklistColumns.hasta && (
                      <td className="border-b border-[var(--t18)] px-3 py-2 font-semibold text-[var(--sl100)]">
                        {s.patientName}
                        {!!s.labels?.length && (
                          <span className="mt-0.5 flex flex-wrap gap-1">
                            {s.labels.slice(0, 3).map((id) => {
                              const b = labelBadges.find((x) => x.id === id);
                              return (
                                <span key={id} className={`rounded-full border px-1.5 py-0.5 text-[9px] font-bold ${LABEL_TONE[b?.tone ?? "slate"] ?? LABEL_TONE.slate}`}>
                                  {b?.label ?? id}
                                </span>
                              );
                            })}
                            {s.labels.length > 3 && <span className="text-[9px] text-[var(--sl500)]">+{s.labels.length - 3}</span>}
                          </span>
                        )}
                      </td>
                      )}
                      {worklistColumns.id && <td className="border-b border-[var(--t18)] px-3 py-2 font-mono text-[var(--sl400)]">{s.patientId}</td>}
                      {worklistColumns.modalite && <td className="border-b border-[var(--t18)] px-3 py-2 font-bold text-[var(--ac-cyan300)]">{s.modality}</td>}
                      {worklistColumns.aciklama && <td className="border-b border-[var(--t18)] px-3 py-2 text-[var(--sl300)]">{s.seriesDescription}<span className="ml-1 text-[var(--sl600)]">({s.sliceCount})</span></td>}
                      {worklistColumns.tarih && <td className="hidden border-b border-[var(--t18)] px-3 py-2 text-[var(--sl400)] sm:table-cell">{s.studyDate}</td>}
                      {worklistColumns.durum && (
                      <td className="border-b border-[var(--t18)] px-3 py-2">
                        <select aria-label={`${s.patientId} çalışma durumu`} value={s.workStatus} disabled={!canAssign && s.workStatus === "onayli"} onChange={(e) => void patch(s.id, { workStatus: e.target.value })} className="rounded border border-[var(--t30)] bg-[var(--t10)] px-1 py-0.5 text-[var(--sl200)]">
                          {Object.entries(STATUS_LABEL).map(([k, v]) => <option key={k} value={k} disabled={k === "onayli" && !canAssign}>{v}</option>)}
                        </select>
                      </td>
                      )}
                      {worklistColumns.atanan && <td className="hidden border-b border-[var(--t18)] px-3 py-2 text-[var(--sl300)] md:table-cell">{s.assignedToName || (canAssign ? <button data-help-id="liste-kendine-ata" onClick={() => void patch(s.id, { assignTo: "me" })} className="cursor-pointer text-[var(--ac-cyan400)] hover:underline">bana ata</button> : "—")}</td>}
                      {worklistColumns.rapor && <td className="hidden border-b border-[var(--t18)] px-3 py-2 md:table-cell">{s.reportStatus ? <span className={s.reportStatus === "onaylandi" ? "text-[var(--ac-emerald300)]" : "text-[var(--ac-rose300)]"}>{s.reportStatus === "onaylandi" ? "onaylı" : "taslak"}</span> : <span className="text-[var(--sl600)]">—</span>}</td>}
                      <td className="border-b border-[var(--t18)] px-3 py-2 text-right">
                        <span className="inline-flex items-center gap-1">
                          <button
                            type="button"
                            data-help-id="liste-etiketler" onClick={() => setLabelRow(s)}
                            title="Ekip etiketleri (tümör konseyi, ikinci okuma…)"
                            aria-label={`Ekip etiketleri: ${s.patientName}`}
                            className="min-h-9 cursor-pointer rounded border border-[var(--t30)] px-2 py-1 text-xs text-[var(--sl300)] hover:border-cyan-400/50 hover:text-[var(--ac-cyan300)]"
                          >🏷</button>
                          {s.hasFiles ? <button data-help-id="liste-calismayi-ac" onClick={() => { onOpenStudy(s); onClose(); }} className="min-h-9 cursor-pointer rounded bg-cyan-500 px-3 py-1 font-bold text-[var(--sl950)] hover:bg-cyan-400">Aç</button> : <span className="text-[10px] text-[var(--sl600)]">görüntü yok</span>}
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}

        {tab === "triaj" && (
          <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
            <TriageQueue onOpenStudy={(s) => { onOpenStudy(s); onClose(); }} />
            <div className="border-t border-[var(--t25)] px-4 py-3">
              <TriageImpactPanel />
            </div>
          </div>
        )}

        {tab === "kohort" && <CohortPanel canEdit={user.role === "radyolog" || user.role === "yonetici"} />}

        {tab === "mwl" && (
          <>
            <div className="flex flex-wrap items-center gap-2 border-b border-[var(--t25)] px-4 py-2 text-xs">
              <input type="date" value={mwlDate} onChange={(e) => setMwlDate(e.target.value)} aria-label="Planlanan tarih" className="rounded border border-[var(--t30)] bg-[var(--t10)] px-2 py-1.5 text-[var(--sl200)]" />
              <select value={mwlModality} onChange={(e) => setMwlModality(e.target.value)} aria-label="Modalite" className="rounded border border-[var(--t30)] bg-[var(--t10)] px-2 py-1.5 text-[var(--sl200)]">
                <option value="">Tüm modaliteler</option>
                {["CT", "MR", "CR", "DX", "US", "MG", "NM", "PT", "RF", "XA"].map((m) => <option key={m} value={m}>{m}</option>)}
              </select>
              <label className="flex items-center gap-1 text-[var(--sl400)]"><input type="checkbox" checked={mwlOpen} onChange={(e) => setMwlOpen(e.target.checked)} /> yalnız açık işler</label>
              <button data-help-id="mwl-yukle" onClick={() => void loadMwl()} className="cursor-pointer rounded bg-cyan-500 px-3 py-1.5 font-bold text-[var(--sl950)] hover:bg-cyan-400">{mwlBusy ? "Sorgulanıyor…" : "Sorgula"}</button>
              <span className="text-[var(--sl500)]">Tarih boşsa PACS bugünü döndürür. Kaynak: Yönetim → Entegrasyon → MWL kökü / DIMSE köprüsü.</span>
            </div>
            {mwlErr && <div className="border-b border-[var(--t25)] px-4 py-2 text-xs font-semibold text-[var(--ac-rose300)]">{mwlErr}</div>}
            {mwlNote && <div className="border-b border-[var(--t25)] px-4 py-2 text-xs font-semibold text-[var(--ac-emerald300)]">{mwlNote}</div>}
            <div className="min-h-0 flex-1 overflow-auto">
              <table className="w-full border-collapse text-[11px]">
                <thead className="sticky top-0 bg-[var(--t05)] text-left text-[var(--sl500)]"><tr>{["Başlangıç", "Hasta", "ID", "Modalite", "Açıklama", "Endikasyon / uygunluk", "İstek no", "İstasyon", "Durum", ""].map((h) => <th key={h} className="border-b border-[var(--t25)] px-3 py-2 font-semibold">{h}</th>)}</tr></thead>
                <tbody>
                  {mwl.length === 0 && <tr><td colSpan={10} className="px-3 py-8 text-center text-[var(--sl500)]">{mwlBusy ? "Sorgulanıyor…" : "Bu tarihte iş yok. HBYS'de istek oluşturulduğundan emin olun."}</td></tr>}
                  {mwl.map((m) => (
                    <tr key={`${m.stepId || m.accession}-${m.patientId}`} className="hover:bg-[var(--t14)]">
                      <td className="border-b border-[var(--t18)] px-3 py-2 font-mono text-[var(--sl400)]">{m.scheduledStart.replace("T", " ")}</td>
                      <td className="border-b border-[var(--t18)] px-3 py-2 font-semibold text-[var(--sl100)]">{m.patientName || "—"}{m.priority === "STAT" && <span className="ml-1 rounded border border-rose-400/60 bg-rose-500/20 px-1 font-mono text-[9px] font-black text-[var(--ac-rose100)]">STAT</span>}</td>
                      <td className="border-b border-[var(--t18)] px-3 py-2 font-mono text-[var(--sl400)]">{m.patientId}</td>
                      <td className="border-b border-[var(--t18)] px-3 py-2 font-bold text-[var(--ac-cyan300)]">{m.modality || "—"}</td>
                      <td className="border-b border-[var(--t18)] px-3 py-2 text-[var(--sl300)]">{m.description || m.bodyPart || "—"}</td>
                      <td className="border-b border-[var(--t18)] px-3 py-2 text-[var(--sl300)]"><MwlIndicationCell row={m} rules={icdRules} /></td>
                      <td className="border-b border-[var(--t18)] px-3 py-2 font-mono text-[var(--sl400)]">{m.accession || m.stepId}</td>
                      <td className="border-b border-[var(--t18)] px-3 py-2 text-[var(--sl400)]">{m.stationAeTitle || "—"}</td>
                      <td className="border-b border-[var(--t18)] px-3 py-2 text-[var(--sl300)]">{MWL_STATUS[m.status] ?? m.status}</td>
                      <td className="border-b border-[var(--t18)] px-3 py-2 text-right">
                        <button disabled={mwlBusy} data-help-id="mwl-al" onClick={() => void takeMwl(m)} className="cursor-pointer rounded bg-cyan-500 px-2.5 py-1 font-bold text-[var(--sl950)] hover:bg-cyan-400 disabled:opacity-50">Çalışmaya al</button>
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
              <input aria-label="PACS hasta adı veya ID ara (QIDO-RS)" value={pq} onChange={(e) => setPq(e.target.value)} onKeyDown={(e) => e.key === "Enter" && void searchPacs()} placeholder="Hasta adı veya ID (QIDO-RS)…" className="w-72 rounded border border-[var(--t30)] bg-[var(--t10)] px-2 py-1.5 text-[var(--sl200)] placeholder:text-[var(--sl600)] focus:outline-none" />
              <button data-help-id="liste-pacs-ara" onClick={() => void searchPacs()} className="cursor-pointer rounded bg-cyan-500 px-3 py-1.5 font-bold text-[var(--sl950)]">Ara</button>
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
                      <td className="hidden border-b border-[var(--t18)] px-3 py-2 text-[var(--sl400)] sm:table-cell">{s.studyDate}</td>
                      <td className="border-b border-[var(--t18)] px-3 py-2 font-bold text-[var(--ac-cyan300)]">{s.modalities}</td>
                      <td className="border-b border-[var(--t18)] px-3 py-2 text-[var(--sl300)]">{s.description}</td>
                      <td className="border-b border-[var(--t18)] px-3 py-2 text-[var(--sl400)]">{s.instances}</td>
                      <td className="border-b border-[var(--t18)] px-3 py-2 text-right"><button data-help-id="liste-onizle" onClick={() => void openPreview(s)} title="İlk kare önizleme — yalnız 1 kesit indirilir (tanılama için seriyi açın)" className="mr-1 cursor-pointer rounded border border-[var(--t39)] bg-[var(--t17)] px-2 py-1 text-[var(--sl200)] hover:border-cyan-400 hover:text-[var(--ac-cyan300)]">👁</button><button data-help-id="liste-pacs-ac" onClick={() => { onOpenPacs(s); onClose(); }} className="min-h-9 cursor-pointer rounded bg-cyan-500 px-3 py-1 font-bold text-[var(--sl950)] hover:bg-cyan-400">Getir ve aç</button></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
        {labelRow && (
          <StudyLabelsDialog
            studyId={labelRow.id}
            studyName={`${labelRow.modality || "—"} · ${labelRow.studyDate || "—"} · ${labelRow.patientName || "—"}`}
            canEdit={user.role === "radyolog" || user.role === "yonetici"}
            onClose={() => {
              setLabelRow(null);
              // Etiket değişmiş olabilir: satır rozetleri ve sayaçlar tazelenir.
              void load();
              apiFetch("/api/study-labels")
                .then((r) => (r.ok ? r.json() : null))
                .then((d: { badges?: LabelBadge[] } | null) => setLabelBadges(Array.isArray(d?.badges) ? d!.badges : []))
                .catch(() => {});
            }}
          />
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
