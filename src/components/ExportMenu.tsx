"use client";

import { useEffect, useRef, useState } from "react";
import type { Annotation, KeyImage, SeriesData } from "@/lib/types";
import { exportPngZip, exportCineVideo } from "@/lib/exportMedia";
import { cineVideoFileName } from "@/lib/videoCodec";
import { buildKeyObjectSelection, buildPresentationState } from "@/lib/dicomSr";
import { planKeyObject } from "@/lib/pacsSend";
import { planAnonStow } from "@/lib/stowPayload";
import { subSeriesForRange, rangeLength } from "@/lib/anonRange";
import { buildAnonymizedDicom, zipAnonymized } from "@/lib/dicomWrite";
import { deidSummary, deidWarnings, sanitizeDeidMetadata } from "@/lib/dicomDeid";
import { annotationsToMeasurements, exportCoverage, siteCode } from "@/lib/measurementExport";
import { buildMeasurementReportSr } from "@/lib/sr1500";
import { walkSrTree } from "@/lib/srTree";
import { writableAnnotationCount } from "@/lib/gspsGraphics";
import { buildRtStruct, buildSegDocument, sliceSopMap } from "@/lib/dicomSeg";
import { emptyMask, makeSegmentDef, maskFromJson, paint, prune, unionMasks, type SegMask } from "@/lib/segmentation";
import { apiFetch } from "@/lib/csrfClient";
import { sendDerivedToPacs } from "@/lib/sendDerived";
import { type CodeTable, parseCodeTable } from "@/lib/codeMapping";
import { loadCodeTable, CODE_MAP_KEY } from "@/lib/codeTableClient";
import { licenseGate, LICENSE_CLAIM_VERSION, LICENSE_KINDS, claimSummary, claimNote, type LicenseClaim, type LicenseKind } from "@/lib/codeLicense";
import { buildCdeBundle, cdeCoverage, parseCdeBundle, type CdeBundle } from "@/lib/rsnaCde";
import { COVERAGE_NOTE, buildCoverageReport, coverageCsv, coverageTemplate } from "@/lib/codeCoverage";
import { writePreference } from "@/lib/browserPreferences";
import ShareImageDialog from "@/components/ShareImageDialog";
import { useI18n } from "@/lib/i18n";
import { useFocusTrap } from "@/lib/useFocusTrap";

interface QueueItem {
  id: number;
  kind: string;
  studyUid: string;
  fileName: string;
  attempts: number;
  lastError: string;
  lastAttemptAt: string | null;
  createdAt: string;
  owner: string;
  exhausted?: boolean;
}

interface Props {
  series: SeriesData | null;
  wl: number; ww: number; invert: boolean; slice: number;
  rotation?: 0 | 90 | 180 | 270;
  flipH?: boolean; flipV?: boolean;
  keyImages: KeyImage[];
  /** Ekran ölçümleri (TID 1500 yapılandırılmış SR için) */
  annotations?: Annotation[];
  /** Piksel→mm ölçeği */
  pxMm?: number;
  /** Bölge (bulgu yeri kodu için) */
  bodyPart?: string;
  toast: (m: string, ms?: number) => void;
}

function download(blob: Blob, name: string) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob); a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}

/** Dışa aktarma: cine video (WebM), kesit PNG ZIP, anahtar kesit DICOM KO. */
export default function ExportMenu({ series, wl, ww, invert, slice, rotation = 0, flipH = false, flipV = false, keyImages, annotations = [], pxMm = 1, bodyPart = "", toast }: Props) {
  const queueRef = useRef<HTMLDivElement>(null);
  const dlgRef = useRef<HTMLDivElement>(null);

  const [open, setOpen] = useState(false);
  const [dlg, setDlg] = useState<"video" | "zip" | "anon" | null>(null);
  const [from, setFrom] = useState(1);
  const [to, setTo] = useState(1);
  const [fps, setFps] = useState(12);
  const [side, setSide] = useState(512);
  // Etiket düzenleyici (w-deid): yalnız kimlik taşımayan açıklama alanları.
  const [anonMeta, setAnonMeta] = useState({ studyDescription: "", bodyPart: "", protocolName: "" });
  const [prog, setProg] = useState<{ done: number; total: number } | null>(null);
  const [sending, setSending] = useState<"ko" | "pr" | "anon" | "seg" | "rtstruct" | null>(null);
  // Hasta CD'si (w-export): sunucu DICOMDIR + DICOM ağacını ZIP olarak üretir.
  const [cdBusy, setCdBusy] = useState(false);
  const [stowDlg, setStowDlg] = useState(false);
  const [queueCount, setQueueCount] = useState<number | null>(null);
  const [queueOpen, setQueueOpen] = useState(false);
  // Odak tuzağı: yalnız açık olan katman (i-a11y).
  useFocusTrap(queueRef, queueOpen);
  useFocusTrap(dlgRef, dlg !== null);
  const [queueItems, setQueueItems] = useState<QueueItem[]>([]);
  const [queueBusy, setQueueBusy] = useState(false);
  const [shareOpen, setShareOpen] = useState(false);
  const { t } = useI18n();

  const refreshQueue = async () => {
    try {
      const r = await apiFetch("/api/pacs/stow/queue", { method: "GET" });
      if (!r.ok) { setQueueCount(null); return; }
      const d = (await r.json().catch(() => ({}))) as { items?: QueueItem[] };
      setQueueItems(d.items ?? []);
      setQueueCount(d.items?.length ?? 0);
    } catch {
      setQueueCount(null);
    }
  };
  const flushQueue = async () => {
    setQueueBusy(true);
    try {
      const r = await apiFetch("/api/pacs/stow/queue", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "flush" }),
      });
      const d = (await r.json().catch(() => ({}))) as { tried?: number; sent?: number; failed?: number; error?: string };
      if (!r.ok) toast(`Kuyruk gönderilemedi: ${d.error ?? "PACS yapılandırılmamış ya da hatalı"}`, 8000);
      else toast(`Kuyruk: ${d.sent ?? 0} gönderildi, ${d.failed ?? 0} başarısız (${d.tried ?? 0} denendi).`, 8000);
    } finally {
      setQueueBusy(false);
      await refreshQueue();
    }
  };
  const discardQueued = async (id: number) => {
    setQueueBusy(true);
    try {
      const r = await apiFetch("/api/pacs/stow/queue", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "discard", id }),
      });
      if (!r.ok) { const d = (await r.json().catch(() => ({}))) as { error?: string }; toast(`Kaldırılamadı: ${d.error ?? "hata"}`, 6000); }
    } finally {
      setQueueBusy(false);
      await refreshQueue();
    }
  };
  // Menü açıldığında kuyruk sayacını tazele — setState'i mikro göreve ertele
  // (linter: effect gövdesinde senkron setState yasak), sıra dışı render engellenir.
  useEffect(() => { if (!open) return; const t = setTimeout(() => void refreshQueue(), 0); return () => clearTimeout(t); }, [open]);
  const [stowType, setStowType] = useState<"ko" | "pr" | "anon-all" | "anon-range">("anon-all");
  const [stowFrom, setStowFrom] = useState(1);
  const [stowTo, setStowTo] = useState(1);
  const [codeMap, setCodeMap] = useState<CodeTable | null>(() => (typeof window === "undefined" ? null : loadCodeTable()?.table ?? null));
  const [codeClaim, setCodeClaim] = useState<LicenseClaim | null>(() => (typeof window === "undefined" ? null : loadCodeTable()?.claim ?? null));
  /** Lisans kapısına takılan dosya — beyan seçilince yüklenir. */
  const [pendingCode, setPendingCode] = useState<{ text: string; name: string; table: CodeTable; needs: LicenseKind[]; reason: string } | null>(null);
  const [claimKind, setClaimKind] = useState<LicenseKind | null>(null);
  const codeFileRef = useRef<HTMLInputElement | null>(null);
  // RSNA CDE paketi: kurum dosyası (varsa) çekirdek paketin üzerine biner.
  const [cdeFile, setCdeFile] = useState<CdeBundle | null>(null);
  const cdeFileRef = useRef<HTMLInputElement | null>(null);
  const [cdeOpen, setCdeOpen] = useState(false);
  /** Kod eşleme kapsam raporu (c-sr-tid1500) — belgeye çıkacak kodların kapsamı. */
  const [coverageOpen, setCoverageOpen] = useState(false);
  const abort = useRef<AbortController | null>(null);
  const n = series?.slices.length ?? 0;
  const imageOk = !!series && (!series.specialType || series.specialType === "image") && n > 0;

  const openDlg = (k: "video" | "zip" | "anon") => {
    if (series?.lazyPending) { toast("Çalışma yükleniyor — kesitler inmeden bu işlem yapılamaz.", 6000); return; }
    if (!imageOk) { toast("Önce bir görüntü serisi açın."); return; }
    setFrom(1); setTo(n); setDlg(k); setOpen(false);
  };
  const run = async () => {
    if (series?.lazyPending) { toast("Çalışma yükleniyor — kesitler inmeden bu işlem yapılamaz.", 6000); return; }
    if (!series || !dlg) return;
    const f = Math.max(1, Math.min(n, from)) - 1, t = Math.max(f + 1, Math.min(n, to)) - 1;
    abort.current = new AbortController();
    setProg({ done: 0, total: t - f + 1 });
    const o = { wl, ww, invert, maxSide: side, from: f, to: t, fps, onProgress: (done: number, total: number) => setProg({ done, total }), signal: abort.current.signal };
    try {
      if (dlg === "video") {
        const { blob, choice } = await exportCineVideo(series, o);
        download(blob, cineVideoFileName(series.modality, f, t, choice));
        toast(`Video indirildi — ${choice.label} (${choice.container.toUpperCase()}).`, 5000);
      }
      else { download(new Blob([(await exportPngZip(series, o)).slice().buffer as ArrayBuffer], { type: "application/zip" }), `kesitler-${series.modality}-${f + 1}-${t + 1}.zip`); toast("Kesitler ZIP olarak indirildi.", 4000); }
      setDlg(null);
    } catch (e) { toast(`Dışa aktarma başarısız: ${e instanceof Error ? e.message : "hata"}`, 6000); }
    finally { setProg(null); }
  };
  const exportCd = async () => {
    setOpen(false);
    const studyUid = series?.studyUid?.trim();
    if (!studyUid) {
      toast("Bu seride çalışma UID'si yok; hasta CD'si yalnız sunucudaki gerçek çalışmalar için üretilir.", 7000);
      return;
    }
    setCdBusy(true);
    try {
      const r = await apiFetch(`/api/studies/cd?studyUid=${encodeURIComponent(studyUid)}`);
      if (!r.ok) {
        const j = (await r.json().catch(() => ({}))) as { error?: string };
        toast(j.error ?? "Hasta CD'si üretilemedi.", 9000);
        return;
      }
      const blob = await r.blob();
      const files = r.headers.get("x-cd-files") ?? "?";
      const excluded = Number(r.headers.get("x-cd-excluded") ?? "0");
      const report = r.headers.get("x-cd-report") === "1";
      download(blob, `hasta-cd-${studyUid.slice(0, 16).replace(/[^A-Za-z0-9._-]+/g, "-")}.zip`);
      toast(
        `Hasta CD'si hazır: ${files} DICOM dosyası + DICOMDIR + INDEX.HTML${report ? " + RAPOR.TXT" : ""}`
        + `${excluded ? ` · ${excluded} dosya CD'ye alınmadı (nedeni README.TXT)` : ""}.`,
        9000,
      );
    } catch (e) {
      toast(`Hasta CD'si indirilemedi: ${e instanceof Error ? e.message : "hata"}`, 8000);
    } finally {
      setCdBusy(false);
    }
  };

  const exportKo = () => {
    if (series?.lazyPending) { toast("Çalışma yükleniyor — kesitler inmeden bu işlem yapılamaz.", 6000); return; }
    setOpen(false);
    if (!series || !imageOk) { toast("Önce bir görüntü serisi açın."); return; }
    if (keyImages.length === 0) { toast("Önce en az bir anahtar kesit (★) ekleyin."); return; }
    if (!series.sopUids || !series.sopClassUid || !series.seriesUid) { toast("Bu seride SOP Instance UID bilgisi yok (örnek vaka veya UID'siz görüntü); KO yalnızca gerçek DICOM serileri için üretilir.", 7000); return; }
    const items = keyImages.filter((k) => series.sopUids![k.slice]).map((k) => ({ sopUid: series.sopUids![k.slice], note: k.note }));
    const bytes = buildKeyObjectSelection({
      patientName: series.patientName, patientId: series.patientId, patientSex: series.patientSex, studyUid: series.studyUid, studyDate: series.studyDate, institution: series.institution,
      seriesUid: series.seriesUid, sopClassUid: series.sopClassUid, items,
    });
    download(new Blob([bytes.slice().buffer as ArrayBuffer], { type: "application/dicom" }), `KO-${series.modality}-${items.length}-anahtar-kesit.dcm`);
    toast(`DICOM Key Object (${items.length} anahtar kesit) indirildi.`, 5000);
  };

  const exportPr = () => {
    if (series?.lazyPending) { toast("Çalışma yükleniyor — kesitler inmeden bu işlem yapılamaz.", 6000); return; }
    setOpen(false);
    if (!series || !imageOk) { toast("Önce bir görüntü serisi açın."); return; }
    if (!series.sopUids || !series.sopClassUid || !series.seriesUid) { toast("Bu seride SOP Instance UID bilgisi yok (örnek vaka veya UID'siz görüntü); PR yalnızca gerçek DICOM serileri için üretilir.", 7000); return; }
    const bytes = buildPresentationState({
      patientName: series.patientName, patientId: series.patientId, patientSex: series.patientSex, studyUid: series.studyUid, studyDate: series.studyDate, institution: series.institution,
      seriesUid: series.seriesUid, sopClassUid: series.sopClassUid, sopUids: series.sopUids,
      wl, ww, invert, rotation, flipH, flipV,
      annotations,
    });
    download(new Blob([bytes.slice().buffer as ArrayBuffer], { type: "application/dicom" }), `PR-${series.modality}-sunum-durumu.dcm`);
    const written = writableAnnotationCount(annotations, series.sopUids);
    const skipped = annotations.length - written;
    toast(`DICOM sunum durumu (GSPS/PR) indirildi — ${written} anotasyon grafik katmanı olarak yazıldı${skipped > 0 ? `, ${skipped} anotasyon atlandı (kesit/UID eşleşmedi)` : ""}. Rapor belgesi değildir.`, 7000);
  };

  /**
   * Anonim seriyi PACS'e gönderir (e-stow). Baytlar TARAYICIDA sıfırdan üretilir
   * (kimlik/özel etiket taşımaz); sunucu yalnız STOW-RS'i çağırır.
   */
  const sendAnonToPacs = async (range?: { from: number; to: number }) => {
    setOpen(false);
    if (series?.lazyPending) { toast("Çalışma yükleniyor — kesitler inmeden bu işlem yapılamaz.", 6000); return; }
    setStowDlg(false);
    if (!series) { toast("Önce bir görüntü serisi açın."); return; }
    if (!series.sopUids?.length) { toast("Bu seride SOP Instance UID bilgisi yok; anonim gönderim yalnız gerçek DICOM serilerinde yapılır.", 7000); return; }
    // Seçili parça (1 tabanlı kapalı aralık) kesilir; dilim sınırları rangeLength/subSeriesForRange içinde düzeltilir.
    const total = series.slices.length;
    const num = (v: number, fallback: number) => (Number.isFinite(v) ? Math.trunc(v) : fallback);
    const from = range ? Math.max(1, num(range.from, 1)) : 1;
    const to = range ? Math.min(total, Math.max(from, num(range.to, total))) : total;
    const target = range ? subSeriesForRange(series, from, to) : series;
    const rangeNote = range ? ` — kesit ${from}–${to}` : "";
    try {
      // Baytlar tarayıcıda sıfırdan üretilir: orijinal etiket/UID/kimlik taşınmaz.
      const anon = buildAnonymizedDicom({ ...target, patientName: "", patientId: "" } as typeof series);
      const plan = planAnonStow(anon.map((a) => ({ name: a.name, bytes: a.bytes })), target.sopUids);
      if (!plan.ok) { toast(plan.reason ?? "Gönderim hazırlanamadı", 7000); return; }
      setSending("anon");
      const r = await apiFetch("/api/pacs/stow", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ kind: "anon", studyUid: series.studyUid, instances: plan.instances, ...(range ? { selection: { from, to, total } } : {}) }),
      });
      const d = (await r.json().catch(() => ({}))) as { stored?: number; failed?: number; text?: string; error?: string; pacs?: string };
      if (!r.ok && r.status !== 207) throw new Error(d.error ?? "Gönderilemedi");
      toast(`${d.text ?? `${d.stored ?? 0} örnek gönderildi`} (${d.pacs ?? "PACS"})${rangeNote}.`, 8000);
    } catch (e) { toast(`Anonim gönderim başarısız: ${e instanceof Error ? e.message : "hata"}`, 8000); }
    finally { setSending(null); }
  };

  /** Kurum eşleme dosyasını (CSV/TSV/JSON) okur, doğrular ve tarayıcıda saklar. */
  const importCodeMap = async (file: File | null | undefined) => {
    setOpen(false);
    if (!file) return;
    try {
      const text = await file.text();
      const table = parseCodeTable(text, { source: file.name });
      if (table.accepted === 0) {
        toast(`Eşleme dosyası kullanılamadı: ${table.errors.slice(0, 2).join("; ") || "geçerli satır yok"}.`, 9000);
        return;
      }
      // Lisans kapısı: SCT/RID satırı varsa beyan şart (fail-closed).
      const schemes = [...new Set([...table.entries.values()].map((e) => e.scheme))];
      const gate = licenseGate(schemes, codeClaim);
      if (!gate.ok) {
        setPendingCode({ text, name: file.name, table, needs: gate.needs, reason: gate.reason });
        toast("Lisans beyanı gerekli — açılan pencerede kapsamı seçin.", 8000);
        return;
      }
      commitCodeMap(text, file.name, table, gate.kind, gate.claim);
    } catch (e) {
      toast(`Eşleme dosyası okunamadı: ${e instanceof Error ? e.message : "hata"}`, 8000);
    }
  };
  const commitCodeMap = (text: string, source: string, table: CodeTable, kind: LicenseKind, claim: LicenseClaim | null) => {
    writePreference(CODE_MAP_KEY, { text, source, claim });
    setCodeMap(table);
    setCodeClaim(claim);
    setPendingCode(null);
    const warn = table.errors.length ? ` ${table.errors.length} satır reddedildi` : "";
    const dup = table.warnings.length ? `, ${table.warnings.length} uyarı` : "";
    const lic = claim ? ` Lisans: ${claimSummary(claim)}.` : kind === "lisans-gerekmez" ? " Lisanslı sözlük kodu yok." : "";
    toast(`${source}: ${table.accepted} kod eşlemesi yüklendi${warn}${dup}.${lic} SR çıktısında yalnız özel kodlar bu tabloyla değiştirilir.`, 11000);
  };
  const clearCodeMap = () => {
    setOpen(false);
    writePreference(CODE_MAP_KEY, null);
    setCodeMap(null);
    setCodeClaim(null);
    toast("Kurum kod eşlemesi kaldırıldı; SR belgesinde özel kodlar 99ATIKVIEWER olarak yazılır.", 7000);
  };

  /** Kurum RSNA CDE dosyasını (JSON) okur; geçersiz satırlar satır numarasıyla bildirilir. */
  const importCde = async (file: File | null | undefined) => {
    setOpen(false);
    if (!file) return;
    try {
      const bundle = parseCdeBundle(await file.text(), { source: file.name });
      if (bundle.entries.length === 0) {
        toast(`CDE dosyası kullanılamadı: ${bundle.errors.slice(0, 2).join("; ") || "geçerli satır yok"}.`, 9000);
        return;
      }
      setCdeFile(bundle);
      setCdeOpen(true);
      const warn = bundle.errors.length ? ` ${bundle.errors.length} satır reddedildi` : "";
      toast(`${file.name}: ${bundle.entries.length} CDE eşlemesi yüklendi${warn}. Bu oturumda SR çıktısında özel kodlar CDE ile değiştirilir.`, 9000);
    } catch (e) {
      toast(`CDE dosyası okunamadı: ${e instanceof Error ? e.message : "hata"}`, 8000);
    }
  };
  const clearCde = () => {
    setOpen(false);
    setCdeFile(null);
    setCdeOpen(false);
    toast("Kurum CDE paketi kaldırıldı; SR çıktısında yalnız DICOM standart kodları ve 99ATIKVIEWER kullanılır.", 7000);
  };

  /** Ölçümler → DICOM Comprehensive SR (TID 1500): sayısal ölçüm ağacı. */
  const exportSr1500 = () => {
    if (series?.lazyPending) { toast("Çalışma yükleniyor — kesitler inmeden bu işlem yapılamaz.", 6000); return; }
    setOpen(false);
    if (!series) { toast("Önce bir görüntü serisi açın."); return; }
    const table = codeMap ?? loadCodeTable()?.table ?? null;
    const measurements = annotationsToMeasurements(annotations, {
      pxMm: pxMm > 0 ? pxMm : 1,
      site: bodyPart ? siteCode(bodyPart, table) : undefined,
      series: { seriesUid: series.seriesUid, sopClassUid: series.sopClassUid, sopUids: series.sopUids },
    });
    if (measurements.length === 0) {
      toast("Yapılandırılmış SR için sayısal ölçüm gerekir (uzunluk, elipsoid, ROI, çokgen). Açı/Cobb/ok yazılmaz.", 7000);
      return;
    }
    const bytes = buildMeasurementReportSr({
      patientName: series.patientName, patientId: series.patientId, patientSex: series.patientSex,
      studyUid: series.studyUid, studyDate: series.studyDate, institution: series.institution,
      title: `${series.modality} ${bodyPart || series.description} ölçümleri`,
      measurements,
      codeTable: table,
      cdeBundle: cdeFile ? buildCdeBundle(cdeFile) : null,
    });
    // c-sr-tid1500: indirmeden **önce** içerik ağacını yapısal olarak doğrula.
    // Kusur bulunursa indirme yine yapılır (kullanıcı engellenmez) ama uyarı
    // toast'ta **açıkça** görünür — sessizce bozuk belge indirilmez.
    const tree = walkSrTree(bytes);
    const treeWarn = tree.issues.length
      ? ` ⚠ Yapı doğrulaması ${tree.issues.length} sorun bildirdi (${tree.issues[0].kind}); belge izleyicide açılmayabilir.`
      : "";
    download(new Blob([bytes.slice().buffer as ArrayBuffer], { type: "application/dicom" }), `SR1500-${series.modality}-${measurements.length}-olcum.dcm`);
    const cov = exportCoverage(annotations);
    const mappedNote = table ? `, kurum kod eşlemesi: ${table.accepted} terim` : ", kod eşlemesi yok (özel kodlar 99ATIKVIEWER)";
    // CDE kapsamı: kaç bulgu/bölge teriminin ortak veri öğesi karşılığı var.
    const terms = [...new Set(measurements.flatMap((m) => [m.finding.meaning, m.site?.meaning, m.quantity.meaning].filter((x): x is string => !!x)))];
    const cdeNote = cdeFile ? `, CDE: ${cdeCoverage(terms, buildCdeBundle(cdeFile)).mapped}/${terms.length} terim` : "";
    // Lisans dipnotu: SCT/RID kodları kullanıldıysa beyanın türü SR notunda görünür.
    const licNote = table ? ` Lisans: ${claimNote(codeClaim?.kind ?? "lisans-gerekmez")}` : "";
    toast(`TID 1500 SR indirildi: ${measurements.length} sayısal ölçüm${cov.skipped.length ? ` (yazılmayan: ${cov.skipped.join(", ")})` : ""}${mappedNote}${cdeNote}.${licNote}${treeWarn}`, treeWarn ? 12000 : 9000);
  };

  /**
   * Ekran işaretlerinden segmentasyon → DICOM SEG / RTSTRUCT.
   * Kaynak: kapalı şekiller (elips/dikdörtgen/çokgen) ve uzunluk/elipsoid
   * işaretlerinin orta noktasına küçük fırça izi. AI örtüsü düzenlenebilir maske değildir.
   */
  const exportSeg = async (kind: "seg" | "rtstruct", destination: "download" | "pacs" = "download") => {
    if (series?.lazyPending) { toast("Çalışma yükleniyor — kesitler inmeden bu işlem yapılamaz.", 6000); return; }
    setOpen(false);
    if (!series) { toast("Önce bir görüntü serisi açın."); return; }
    if (!series.seriesUid || !series.sopClassUid || !series.sopUids?.length) {
      toast("Bu seride SOP Instance UID bilgisi yok; SEG/RTSTRUCT yalnızca gerçek DICOM serileri için üretilir.", 7000);
      return;
    }
    const w = series.width, h = series.height;
    const shapes = annotations.filter((a) => ["ellipse", "rect", "polygon", "length", "ellipsoid"].includes(a.kind));
    // Segmentasyon editöründe elle çizilen maske de dışa aktarıma katılır
    // (tarayıcıda `segmask:<seriesId>` altında saklanır).
    let manual: SegMask | null = null;
    try {
      const raw = localStorage.getItem(`segmask:${series.id}`);
      if (raw) {
        const parsed = maskFromJson(JSON.parse(raw));
        if (parsed.width === w && parsed.height === h && parsed.slices.size) manual = parsed;
      }
    } catch { /* bozuk kayıt: yok say */ }
    if (!shapes.length && !manual) { toast("Önce görüntü üzerinde bir şekil işaretleyin ya da Segmentasyon editöründe alan çizin.", 6000); return; }
    let mask = emptyMask(w, h);
    const brush = (cx: number, cy: number, r: number) => paint(mask, 0, Math.round(cx), Math.round(cy), r);
    for (const a of shapes) {
      const p = a.points;
      if (!p.length) continue;
      if (a.kind === "polygon") {
        // Çokgen: köşeler arasını doldur (kenar çizgisi + iç dolgu yaklaşımı).
        for (let i = 0; i < p.length; i++) {
          const q = p[(i + 1) % p.length];
          const steps = Math.max(1, Math.round(Math.hypot(q.x - p[i].x, q.y - p[i].y)));
          for (let k = 0; k <= steps; k++) brush(p[i].x + ((q.x - p[i].x) * k) / steps, p[i].y + ((q.y - p[i].y) * k) / steps, 1);
        }
      } else if (p.length >= 2) {
        const cx = (p[0].x + p[1].x) / 2, cy = (p[0].y + p[1].y) / 2;
        const r = Math.max(2, Math.round(Math.min(Math.abs(p[1].x - p[0].x), Math.abs(p[1].y - p[0].y)) / 2));
        brush(cx, cy, Math.min(r, 40));
      }
    }
    prune(mask);
    if (manual) {
      const merged = unionMasks(mask, manual);
      if (merged) mask = merged;
      else toast("Elle çizilen maske boyutu seriyle uyuşmadı; yalnız işaretlerden üretilen maske kullanıldı.", 7000);
    }
    prune(mask);
    if (!mask.slices.size) { toast("İşaretlerden maske üretilemedi (kesit/koordinat eksik).", 6000); return; }
    const geo = {
      pxMm: pxMm > 0 ? pxMm : 1,
      pyMm: series.pixelSpacing > 0 ? series.pixelSpacing : 1,
      dz: (series.sliceSpacing ?? series.sliceThickness) > 0 ? (series.sliceSpacing ?? series.sliceThickness) : 1,
      origin: (series.ipp?.[0] ?? [0, 0, 0]) as [number, number, number],
    };
    const base = {
      patientName: series.patientName, patientId: series.patientId, patientSex: series.patientSex,
      studyUid: series.studyUid, studyDate: series.studyDate, institution: series.institution,
      source: { seriesUid: series.seriesUid, sopClassUid: series.sopClassUid, sopUids: series.sopUids },
      frameOfReferenceUid: series.frameOfRef, geometry: geo, width: w, height: h,
    };
    const def = makeSegmentDef(1, bodyPart ? `${bodyPart} işaretli alan` : "İşaretli alan", "MANUAL");
    // Elle çizilen maske varsa segment adı onu da kapsar.
    const bytes = kind === "seg"
      ? buildSegDocument({ ...base, segments: [{ def, mask }] })
      : buildRtStruct({ ...base, rois: [{ def, mask }], sliceSopUids: sliceSopMap(series.sopUids) });
    const ext = kind === "seg" ? "SEG" : "RTSTRUCT";
    if (destination === "pacs") {
      if (!series.studyUid) { toast("Çalışma UID'si yok; PACS'e gönderilemez.", 6000); return; }
      setSending(kind);
      try {
        const out = await sendDerivedToPacs(kind, bytes, series.studyUid, `${ext}-${series.modality}-${mask.slices.size}-kesit.dcm`);
        if (out.ok) toast(`${ext} PACS'e gönderildi — ${out.stored} nesne (${out.pacs ?? "PACS"}). Araştırma amaçlıdır; PACS kabulü kurumunuza bağlıdır.`, 7000);
        else toast(`PACS'e gönderilemedi: ${out.error}${out.queued ? ` — ${out.queued} nesne yeniden deneme kuyruğuna alındı (Dışa aktar ▾ → ⏳ Kuyruk)` : ""}`, 9000);
      } finally {
        setSending(null);
      }
      return;
    }
    download(new Blob([bytes.slice().buffer as ArrayBuffer], { type: "application/dicom" }), `${ext}-${series.modality}-${mask.slices.size}-kesit.dcm`);
    toast(`${ext} indirildi (${mask.slices.size} kesit). Hekim düzenlemesine açıktır; AI örtüsü maske değildir.`, 7000);
  };

  /** KO/PR nesnesini PACS'e STOW-RS ile gönderir (rapor SR'ı rapor penceresinden gider). */
  const sendToPacs = async (kind: "ko" | "pr") => {
    setOpen(false);
    setStowDlg(false);
    if (series?.lazyPending) { toast("Çalışma yükleniyor — kesitler inmeden bu işlem yapılamaz.", 6000); return; }
    if (!series) { toast("Önce bir görüntü serisi açın."); return; }
    const plan = planKeyObject(keyImages, series);
    if (!plan.ok) { toast(plan.reason ?? "Gönderilemedi", 7000); return; }
    setProg(null);
    setSending(kind);
    try {
      const r = await apiFetch("/api/pacs/stow", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          kind, studyUid: series.studyUid, seriesKey: `${series.seriesUid ?? series.description}|${series.slices.length}`,
          seriesUid: series.seriesUid, sopClassUid: series.sopClassUid, sopUids: series.sopUids,
        }),
      });
      const d = (await r.json().catch(() => ({}))) as { stored?: number; pacs?: string; error?: string; message?: string };
      if (!r.ok) throw new Error(d.error ?? "PACS'e gönderilemedi");
      toast(`${kind === "ko" ? "Anahtar kesit (KO)" : "Sunum durumu (PR)"} PACS'e gönderildi — ${d.stored ?? 1} nesne (${d.pacs ?? "PACS"}).`, 6000);
      if (plan.skipped.length) toast(`${plan.skipped.length} kesit UID eşlemesi olmadığı için atlandı.`, 6000);
    } catch (e) { toast(`PACS'e gönderilemedi: ${e instanceof Error ? e.message : "hata"}`, 8000); }
    finally { setSending(null); }
  };

  const item = "block w-full cursor-pointer px-3 py-1.5 text-left hover:bg-[var(--t26)]";
  return (
    <div className="relative shrink-0">
      <input
        aria-label="Kod eşleme dosyası (CSV/JSON)"
        ref={codeFileRef}
        type="file"
        accept=".csv,.tsv,.txt,.json,text/csv,application/json"
        className="hidden"
        data-codemap-input="1"
        onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; void importCodeMap(f); }}
      />
      <input
        aria-label="RSNA CDE paketi (JSON)"
        ref={cdeFileRef}
        type="file"
        accept=".json,application/json"
        className="hidden"
        data-cde-input="1"
        onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; void importCde(f); }}
      />
      <button type="button" onClick={() => setOpen((o) => !o)} data-help-id="disa-aktar-menu" className="cursor-pointer rounded-md border border-[var(--t39)] bg-[var(--t15)] px-2 py-1 text-[11px] font-semibold text-[var(--sl300)] hover:bg-[var(--t26)]">Dışa aktar ▾</button>
      {open && (
        <div className="absolute left-0 top-full z-40 mt-1 w-64 rounded-lg border border-[var(--t39)] bg-[var(--t05)] py-1 text-[11px] text-[var(--sl200)] shadow-2xl">
          <button className={item} onClick={() => openDlg("video")}>🎞 Cine video (MP4/WebM)…</button>
          <button className={item} onClick={() => openDlg("zip")}>🖼 Kesitler → PNG (ZIP)…</button>
          <button className={item} onClick={() => openDlg("anon")} title="Sıfırdan yazılmış anonim DICOM serisi; kimlik etiketi, orijinal UID ve kurum bilgisi taşınmaz">🧬 Anonim DICOM (ZIP)…</button>
          <button className={item} disabled={cdBusy} onClick={() => void exportCd()} title="Sunucuda DICOMDIR + DICOM ağacı + INDEX.HTML içeren ZIP üretir. Kimlik verisi içerir; yalnız radyolog/yönetici, denetime yazılır. ISO kalıbı ve görüntüleyici yazılımı paketlenmez.">💿 Hasta CD&apos;si (DICOMDIR, ZIP){cdBusy ? "…" : ""}</button>
          <button className={item} onClick={exportKo}>★ Anahtar kesitler → DICOM KO</button>
          <button className={item} onClick={exportPr} title="Pencere, döndürme ve çevirme ayarlarını GSPS belgesi olarak kaydeder">🖼 Görünüm → DICOM PR (sunum durumu)</button>
          <div className="my-1 border-t border-[var(--t30)]" />
          <button className={item} data-help-id="pacs-gonder" disabled={sending !== null} onClick={() => { setStowType("anon-all"); setStowFrom(1); setStowTo(n); setStowDlg(true); setOpen(false); }} title="Nesne türü (KO / PR / anonim seri) ve anonim gönderimde kesit aralığını seçerek gönderir">☁ PACS&apos;e gönder (STOW)…</button>
          <button className={item} disabled={sending !== null} onClick={() => void exportSeg("seg", "pacs")} title="İşaretli alanlardan üretilen DICOM SEG'i PACS'e STOW-RS ile geri yazar">☁ SEG → PACS&apos;e gönder (STOW)</button>
          <button className={item} disabled={sending !== null} onClick={() => void exportSeg("rtstruct", "pacs")} title="İşaretli alanlardan üretilen RTSTRUCT'u PACS'e STOW-RS ile geri yazar">☁ RTSTRUCT → PACS&apos;e gönder (STOW)</button>
          <button className={item} onClick={() => { setOpen(false); setQueueOpen(true); void refreshQueue(); }} title="PACS'a yazılamayan SEG/RTSTRUCT nesnelerini listeler, yeniden dener veya kaldırır (A0.3)">⏳ Gönderim kuyruğu{queueCount !== null ? ` (${queueCount})` : ""}</button>
          <button className={item} disabled={sending !== null} onClick={() => void exportSeg("seg")} title="İşaretli alanlardan DICOM Segmentasyon (SEG, 1 bit/piksel) üretir">🧩 Segmentasyon → DICOM SEG</button>
          <button className={item} disabled={sending !== null} onClick={() => void exportSeg("rtstruct")} title="İşaretli alanlardan RTSTRUCT (ROI konturları) üretir">🧩 Segmentasyon → RTSTRUCT</button>
          <button className={item} onClick={exportSr1500} title="Ölçümleri TID 1500 yapılandırılmış rapor (Comprehensive SR) olarak indirir">📐 Ölçümler → DICOM SR (TID 1500)</button>
          <button className={item} disabled={!series} onClick={() => { setOpen(false); setShareOpen(true); }} title={t("share.title")}>🔗 {t("share.menu")}</button>
          <button className={item} onClick={() => codeFileRef.current?.click()} title="Kurumun lisanslı RadLex/SNOMED CT eşleme dosyası (CSV/TSV/JSON) — yalnız özel 99ATIKVIEWER kodları değiştirilir">🔖 Kurum kod eşlemesi yükle…{codeMap ? ` (${codeMap.accepted})` : ""}</button>
          {codeMap && <button className={item} onClick={clearCodeMap} title="Saklanan eşleme tablosunu siler">🗑 Kurum kod eşlemesini kaldır</button>}
          <button className={item} data-help-id="kod-kapsam" onClick={() => { setOpen(false); setCoverageOpen(true); }} title="TID 1500 belgesinde hangi terimlerin standart kodla, hangilerinin 99ATIKVIEWER özel koduyla yazılacağını gösterir; eşlenmeyen terimler için boş şablon indirilir">📊 Kod eşleme kapsamı…{annotations.length ? "" : " (ölçüm yok)"}</button>
          <button className={item} onClick={() => cdeFileRef.current?.click()} title="RSNA ortak veri öğeleri (CDE) paketi (JSON) — yalnız özel 99ATIKVIEWER kodlarını standart koda çevirir; kurum dosyası çekirdek paketi geçersiz kılar">🏷 RSNA CDE paketi yükle…{cdeFile ? ` (${cdeFile.entries.length})` : ""}</button>
          {cdeFile && <button className={item} onClick={() => { setOpen(false); setCdeOpen(true); }} title="Yüklenen CDE paketindeki eşlemeleri ve reddedilen satırları gösterir">🏷 CDE paketi ayrıntısı…</button>}
          {cdeFile && <button className={item} onClick={clearCde} title="Kurum CDE paketini bu oturumdan kaldırır (saklanmaz)">🗑 CDE paketini kaldır</button>}
          <div className="px-3 py-1 text-[10px] leading-relaxed text-[var(--sl500)]">Video/PNG görüntü verisini olduğu gibi aktarır; kimlik bilgisi içermez ama anonimleştirme/DICOM etiketi taşımaz. <b>Hasta CD&apos;si</b> ise sunucudaki dosyaları kimlik bilgisiyle birlikte paketler.</div>
        </div>
      )}
      {shareOpen && series && (
        <ShareImageDialog series={series} wl={wl} ww={ww} invert={invert} slice={slice} toast={toast} onClose={() => setShareOpen(false)} />
      )}
      {pendingCode && (
        <div role="dialog" aria-modal="true" aria-label="Kod sözlüğü lisans beyanı" data-testid="code-license-dialog" className="fixed inset-0 z-50 flex items-center justify-center bg-black/60">
          <div className="max-h-[80vh] w-[32rem] overflow-auto rounded-xl border border-[var(--t39)] bg-[var(--t05)] p-4 text-xs text-[var(--sl200)] shadow-2xl">
            <div className="mb-1 text-sm font-bold text-[var(--ac-cyan300)]">Lisans beyanı gerekli</div>
            <p className="mb-2 leading-relaxed text-[var(--sl400)]">{pendingCode.reason}</p>
            <p className="mb-2 text-[11px] leading-relaxed text-[var(--sl500)]">
              Dosya: <b>{pendingCode.name}</b> · {pendingCode.table.accepted} satır. SNOMED CT ve RadLex ücretsiz kopyalanabilir
              sözlükler değildir; yazılım sözlük dağıtmaz, kurumun kendi lisanslı kopyasını okur. Beyan reddedilirse dosya yüklenmez.
            </p>
            <div className="space-y-1">
              {LICENSE_KINDS.filter((k) => pendingCode.needs.includes(k.id)).map((k) => (
                <label key={k.id} className="flex cursor-pointer gap-2 rounded-md border border-[var(--t30)] bg-[var(--t05)] p-2 hover:bg-[var(--t10)]">
                  <input type="radio" name="code-license-kind" value={k.id} checked={claimKind === k.id} onChange={() => setClaimKind(k.id)} className="mt-0.5" />
                  <span>
                    <b className="text-[var(--sl200)]">{k.label}</b>
                    <span className="block text-[10.5px] leading-relaxed text-[var(--sl500)]">{k.text}</span>
                  </span>
                </label>
              ))}
            </div>
            <div className="mt-3 flex flex-wrap gap-2">
              <button
                className={`${item} border border-emerald-400/40 text-[var(--ac-emerald300)]`}
                disabled={!claimKind}
                onClick={() => {
                  if (!claimKind) return;
                  const claim: LicenseClaim = { kind: claimKind, by: "oturum kullanıcısı", at: new Date().toISOString(), version: LICENSE_CLAIM_VERSION };
                  commitCodeMap(pendingCode.text, pendingCode.name, pendingCode.table, claimKind, claim);
                }}
              >
                ✔ Beyan ediyorum ve yükle
              </button>
              <button className={`${item} border border-[var(--t39)]`} onClick={() => { setPendingCode(null); setClaimKind(null); toast("Yükleme iptal edildi; mevcut kod eşlemesi değişmedi.", 7000); }}>
                Vazgeç
              </button>
            </div>
          </div>
        </div>
      )}
      {coverageOpen && series && (() => {
        // Kapsam, SR belgesine **gerçekten** giren ölçümler üzerinden hesaplanır
        // (aynı `annotationsToMeasurements` + aynı kod tablosu) — ekranda başka
        // sayı, belgede başka kod olmasın.
        const table = codeMap ?? loadCodeTable()?.table ?? null;
        const ms = annotationsToMeasurements(annotations, {
          pxMm: pxMm > 0 ? pxMm : 1,
          site: bodyPart ? siteCode(bodyPart, table) : undefined,
          series: { seriesUid: series.seriesUid, sopClassUid: series.sopClassUid, sopUids: series.sopUids ?? [] },
        });
        const rep = buildCoverageReport(ms, table);
        const tone = rep.coverage === 100 ? "text-[var(--ac-emerald300)]" : rep.coverage === 0 ? "text-[var(--ac-rose300)]" : "text-[var(--ac-amber300)]";
        return (
          <div role="dialog" aria-modal="true" aria-label="Kod eşleme kapsamı" data-testid="coverage-dialog" className="fixed inset-0 z-50 flex items-center justify-center bg-black/60">
            <div className="max-h-[80vh] w-[30rem] overflow-auto rounded-xl border border-[var(--t39)] bg-[var(--t05)] p-4 text-xs text-[var(--sl200)] shadow-2xl">
              <div className="mb-2 text-sm font-bold text-[var(--ac-cyan300)]">Kod eşleme kapsamı</div>
              <div className={`mb-2 rounded border border-[var(--t35)] bg-[var(--t11)] p-2 text-[11px] ${tone}`} data-testid="coverage-summary">{rep.summary}</div>
              <div className="mb-2 text-[10.5px] text-[var(--sl400)]">
                Tablo: <b>{rep.tableLoaded ? `${rep.tableSource} (${rep.tableAccepted} satır)` : "yüklenmemiş"}</b>
                {!rep.tableLoaded && " — özel terimler standart koda çevrilmiyor."}
                {rep.tableErrors.length > 0 && <span className="text-[var(--ac-rose300)]"> · {rep.tableErrors.length} satır reddedildi</span>}
              </div>
              {rep.rows.length === 0 && <p className="text-[11px] text-[var(--sl500)]">Belgede kodlanacak ölçüm yok. Ekranda sayısal ölçüm (uzunluk/elipsoid/ROI/çokgen) işaretleyin.</p>}
              {rep.rows.length > 0 && (
                <table className="w-full text-[10.5px]">
                  <thead><tr className="text-[var(--sl500)]"><th className="text-left">Terim</th><th className="text-left">Yer</th><th className="text-left">Kod</th><th className="text-right">Adet</th></tr></thead>
                  <tbody>
                    {rep.rows.slice(0, 60).map((r, i) => (
                      <tr key={`${r.slot}-${r.value}-${i}`} className="border-t border-[var(--t25)]">
                        <td className="py-0.5">{r.meaning}</td>
                        <td className="text-[var(--sl500)]">{r.slot}</td>
                        <td className={r.state === "ozel-kaldi" ? "text-[var(--ac-rose300)]" : r.state === "eslendi" ? "text-[var(--ac-emerald300)]" : "text-[var(--sl400)]"}>
                          {r.state === "ozel-kaldi" ? "99ATIKVIEWER (özel)" : `${r.scheme}:${r.value}`}
                        </td>
                        <td className="text-right">{r.occurrences}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
              <p className="mt-2 text-[10px] leading-snug text-[var(--sl500)]">{COVERAGE_NOTE}</p>
              <div className="mt-3 flex flex-wrap justify-end gap-2">
                <button className="cursor-pointer rounded border border-[var(--t39)] px-2 py-1" disabled={rep.rows.length === 0} onClick={() => download(new Blob([coverageCsv(rep)], { type: "text/csv;charset=utf-8" }), `kod-kapsami-${rep.coverage}.csv`)}>⬇ Kapsam CSV</button>
                <button className="cursor-pointer rounded border border-[var(--t39)] px-2 py-1" disabled={rep.missing.length === 0} title="Eşlenmeyen terimler için kurum eşleme şablonu — kod kolonu BOŞ bırakılır, kod tahmin edilmez" onClick={() => download(new Blob([coverageTemplate(rep)], { type: "text/csv;charset=utf-8" }), "kod-esleme-sablonu.csv")}>⬇ Eksikler için şablon</button>
                <button className="cursor-pointer rounded bg-[var(--t17)] px-3 py-1 font-bold" onClick={() => setCoverageOpen(false)}>Kapat</button>
              </div>
            </div>
          </div>
        );
      })()}
      {cdeFile && cdeOpen && (
        <div role="dialog" aria-modal="true" aria-label="RSNA CDE paketi" data-testid="cde-dialog" className="fixed inset-0 z-50 flex items-center justify-center bg-black/60">
          <div className="max-h-[70vh] w-96 overflow-auto rounded-xl border border-[var(--t39)] bg-[var(--t05)] p-4 text-xs text-[var(--sl200)] shadow-2xl">
            <div className="mb-2 text-sm font-bold text-[var(--ac-cyan300)]">RSNA CDE paketi</div>
            <p className="mb-2 text-[11px] text-[var(--sl400)]">
              Sürüm {buildCdeBundle(cdeFile).version} · {cdeFile.entries.length} eşleme · kaynak: {cdeFile.entries[0]?.source ?? "kurum dosyası"}.
              Yalnız özel (99ATIKVIEWER) kodlar standart koda çevrilir; çevrilemeyen terim özel şema olarak kalır.
            </p>
            {cdeFile.errors.length > 0 && (
              <div className="mb-2 rounded border border-[var(--ac-amber300)]/40 bg-[var(--ac-amber300)]/10 p-2 text-[11px] text-[var(--ac-amber300)]">
                {cdeFile.errors.length} satır reddedildi: {cdeFile.errors.slice(0, 5).join("; ")}
              </div>
            )}
            <table className="w-full text-[11px]">
              <thead><tr className="text-[var(--sl500)]"><th className="text-left">Anahtar</th><th className="text-left">Kod</th><th className="text-left">Şema</th></tr></thead>
              <tbody>
                {cdeFile.entries.slice(0, 50).map((e) => (
                  <tr key={`${e.id}-${e.key}`} className="border-t border-[var(--t25)]">
                    <td className="py-0.5">{e.key}</td><td>{e.code.value}</td><td>{e.code.scheme}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <button className="mt-3 cursor-pointer rounded border border-[var(--t39)] bg-[var(--t17)] px-2 py-1" onClick={() => setCdeOpen(false)}>Kapat</button>
          </div>
        </div>
      )}
      {dlg && (
        <div ref={dlgRef} tabIndex={-1} role="dialog" aria-modal="true" aria-label={dlg === "video" ? "Cine video dışa aktarma" : "Kesitleri PNG olarak dışa aktarma"} className="fixed inset-0 z-50 flex items-center justify-center bg-black/60">
          <div className="w-80 rounded-xl border border-[var(--t39)] bg-[var(--t05)] p-4 text-xs text-[var(--sl200)] shadow-2xl">
            <div className="mb-3 text-sm font-bold text-[var(--ac-cyan300)]">{dlg === "video" ? "Cine video (MP4/WebM)" : "Kesitler → PNG (ZIP)"}</div>
            <div className="space-y-2">
              <label className="flex items-center justify-between">İlk kesit<input aria-label="İlk kesit" type="number" min={1} max={n} value={from} onChange={(e) => setFrom(Number(e.target.value))} className="w-20 rounded border border-[var(--t30)] bg-[var(--t10)] px-1 py-0.5" /></label>
              <label className="flex items-center justify-between">Son kesit<input aria-label="Son kesit" type="number" min={1} max={n} value={to} onChange={(e) => setTo(Number(e.target.value))} className="w-20 rounded border border-[var(--t30)] bg-[var(--t10)] px-1 py-0.5" /></label>
              {dlg === "video" && <label className="flex items-center justify-between">Kare/sn<input aria-label="Kare hızı" type="number" min={1} max={30} value={fps} onChange={(e) => setFps(Math.max(1, Math.min(30, Number(e.target.value))))} className="w-20 rounded border border-[var(--t30)] bg-[var(--t10)] px-1 py-0.5" /></label>}
              <label className="flex items-center justify-between">Boyut (px)
                <select aria-label="Boyut" value={side} onChange={(e) => setSide(Number(e.target.value))} className="w-24 rounded border border-[var(--t30)] bg-[var(--t10)] px-1 py-0.5"><option value={256}>256</option><option value={512}>512</option><option value={1024}>1024</option></select>
              </label>
              <div className="text-[10px] text-[var(--sl500)]">Geçerli pencere (WL {Math.round(wl)} / WW {Math.round(ww)}){invert ? ", ters" : ""} uygulanır. Şu an {slice + 1}. kesitte.</div>
              {dlg === "video" && <div className="text-[10px] text-[var(--sl500)]">Kapsayıcı tarayıcının desteklediği en iyi biçimden seçilir: MP4 (H.264) → WebM (VP9/VP8). İndirme uzantısı gerçek biçimi taşır.</div>}
              {prog && <div className="h-2 overflow-hidden rounded bg-[var(--t25)]"><div className="h-full bg-cyan-400" style={{ width: `${(prog.done / prog.total) * 100}%` }} /></div>}
            </div>
            <div className="mt-4 flex justify-end gap-2">
              <button className="cursor-pointer rounded border border-[var(--t39)] px-3 py-1" onClick={() => { abort.current?.abort(); setDlg(null); }}>{prog ? "İptal" : "Kapat"}</button>
              <button data-testid="export-run" disabled={!!prog} className="cursor-pointer rounded bg-cyan-500 px-3 py-1 font-bold text-black disabled:opacity-50" onClick={() => void run()}>{prog ? `${prog.done}/${prog.total}` : "Dışa aktar"}</button>
            </div>
          </div>
        </div>
      )}
      {dlg === "anon" && series && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60">
          <div ref={dlgRef} tabIndex={-1} role="dialog" aria-modal="true" aria-label="Anonim DICOM dışa aktarma" className="w-[22rem] rounded-xl border border-[var(--t39)] bg-[var(--t05)] p-4 text-xs text-[var(--sl200)] shadow-2xl">
            <div className="mb-2 text-sm font-bold text-[var(--ac-cyan300)]">Anonim DICOM (ZIP)</div>
            <p className="text-[10px] leading-snug text-[var(--sl500)]">
              Seri <b>sıfırdan</b> yazılır: hasta adı/doğum tarihi/accession/kurum ve orijinal UID&apos;ler taşınmaz,
              UID&apos;ler yeniden üretilir, PS3.15 işaretleri eklenir. Piksele gömülü yazı <b>taranmaz</b>.
            </p>
            <div className="mt-2 space-y-2">
              <label className="block">Çalışma açıklaması (isteğe bağlı)
                <input aria-label="Çalışma açıklaması" value={anonMeta.studyDescription} maxLength={64}
                  onChange={(e) => setAnonMeta({ ...anonMeta, studyDescription: e.target.value })}
                  placeholder="ANONIMLESTIRILMIS CALISMA" className="mt-0.5 w-full rounded border border-[var(--t30)] bg-[var(--t10)] px-1.5 py-1" />
              </label>
              <label className="block">Bölge (isteğe bağlı)
                <input aria-label="Bölge" value={anonMeta.bodyPart} maxLength={16}
                  onChange={(e) => setAnonMeta({ ...anonMeta, bodyPart: e.target.value })}
                  placeholder="CHEST" className="mt-0.5 w-full rounded border border-[var(--t30)] bg-[var(--t10)] px-1.5 py-1" />
              </label>
              <label className="block">Protokol adı (isteğe bağlı)
                <input aria-label="Protokol adı" value={anonMeta.protocolName} maxLength={64}
                  onChange={(e) => setAnonMeta({ ...anonMeta, protocolName: e.target.value })}
                  placeholder="—" className="mt-0.5 w-full rounded border border-[var(--t30)] bg-[var(--t10)] px-1.5 py-1" />
              </label>
              <div className="text-[10px] text-[var(--sl500)]">Kimlik alanları düzenlenemez; düzenleyici yalnız kimlik taşımayan açıklamalar içindir.</div>
              {deidWarnings(anonMeta).map((w) => (
                <div key={w} className="rounded border border-amber-500/40 bg-amber-500/10 px-1.5 py-1 text-[10px] text-amber-300">⚠ {w}</div>
              ))}
            </div>
            <div className="mt-3 flex justify-end gap-2">
              <button className="cursor-pointer rounded border border-[var(--t39)] px-3 py-1" onClick={() => setDlg(null)}>Kapat</button>
              <button data-testid="export-anon" className="cursor-pointer rounded bg-cyan-500 px-3 py-1 font-bold text-black"
                onClick={() => {
                  try {
                    const clean = sanitizeDeidMetadata(anonMeta);
                    download(new Blob([zipAnonymized(series, clean).slice().buffer as ArrayBuffer], { type: "application/zip" }), `anonim-${series.modality}-${series.slices.length}kesit.zip`);
                    toast(`Anonim DICOM hazır: ${deidSummary(clean)}`, 7000);
                    setDlg(null);
                  } catch (e) { toast(`Anonim DICOM oluşturulamadı: ${e instanceof Error ? e.message : "hata"}`, 7000); }
                }}>Dışa aktar</button>
            </div>
          </div>
        </div>
      )}
      {queueOpen && (
        <div role="presentation" className="fixed inset-0 z-50 flex items-center justify-center bg-black/60" onClick={() => setQueueOpen(false)}>
          <div ref={queueRef} tabIndex={-1} role="dialog" aria-modal="true" aria-label="PACS gönderim kuyruğu" className="max-h-[80vh] w-[34rem] overflow-auto rounded-xl border border-[var(--t39)] bg-[var(--t05)] p-4 text-xs text-[var(--sl200)] shadow-2xl" onClick={(e) => e.stopPropagation()}>
            <div className="mb-2 flex items-center justify-between">
              <div className="text-sm font-bold text-[var(--ac-cyan300)]">⏳ PACS gönderim kuyruğu</div>
              <button onClick={() => setQueueOpen(false)} aria-label="Kapat" className="cursor-pointer rounded border border-[var(--t39)] px-2 py-0.5">✕</button>
            </div>
            <p className="mb-2 text-[10px] leading-snug text-[var(--sl500)]">PACS&apos;a yazılamayan SEG/RTSTRUCT nesneleri sunucuda AES-256-GCM ile şifreli olarak bekler. İçerik reddi (0008,1198) alan nesneler kendiliğinden iyileşmez — son hata satırını okuyup kaldırabilirsiniz. Yönetici tümü, diğer roller yalnız kendi nesnelerini görür.</p>
            {queueItems.length === 0 ? (
              <div className="rounded border border-[var(--t25)] p-3 text-center text-[var(--sl500)]">Kuyruk boş.</div>
            ) : (
              <ul className="space-y-1.5">
                {queueItems.map((it) => (
                  <li key={it.id} className="flex items-start justify-between gap-2 rounded border border-[var(--t25)] p-2">
                    <div className="min-w-0">
                      <div className="font-semibold">{it.kind === "seg" ? "🧩 SEG" : "🗂️ RTSTRUCT"} · {it.fileName || "(isimsiz)"}{it.exhausted ? " · vazgeçildi (8/8)" : ""}</div>
                      <div className="truncate text-[10px] text-[var(--sl500)]">study {it.studyUid} · {new Date(it.createdAt).toLocaleString("tr-TR")}{it.owner ? ` · ${it.owner}` : ""} · deneme {it.attempts}</div>
                      {it.lastError && <div className="mt-0.5 line-clamp-2 text-[10px] text-[var(--ac-amber300)]/90">{it.lastError}</div>}
                    </div>
                    <button className="shrink-0 cursor-pointer rounded border border-rose-400/40 px-2 py-1 text-[var(--ac-rose200)] hover:bg-rose-400/10" onClick={() => void discardQueued(it.id)}>Kaldır</button>
                  </li>
                ))}
              </ul>
            )}
            <div className="mt-3 flex justify-end gap-2">
              <button className="cursor-pointer rounded border border-[var(--t39)] px-3 py-1" onClick={() => setQueueOpen(false)}>Kapat</button>
              <button disabled={queueBusy || queueItems.length === 0} className="cursor-pointer rounded bg-cyan-500 px-3 py-1 font-bold text-black disabled:opacity-50" onClick={() => void flushQueue()}>{queueBusy ? "Gönderiliyor…" : "Tümünü tekrar dene"}</button>
            </div>
          </div>
        </div>
      )}
      {stowDlg && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60">
          <div className="w-96 rounded-xl border border-[var(--t39)] bg-[var(--t05)] p-4 text-xs text-[var(--sl200)] shadow-2xl">
            <div className="mb-3 text-sm font-bold text-[var(--ac-cyan300)]">PACS&apos;e gönder (STOW-RS)</div>
            <fieldset className="space-y-1.5">
              <label className="flex cursor-pointer items-start gap-2 rounded border border-transparent p-1 hover:border-[var(--t30)]">
                <input type="radio" name="stow-type" className="mt-0.5" checked={stowType === "ko"} onChange={() => setStowType("ko")} />
                <span><b>KO</b> — anahtar kesitler (PACS&apos;te QIDO-RS ile doğrulanır)</span>
              </label>
              <label className="flex cursor-pointer items-start gap-2 rounded border border-transparent p-1 hover:border-[var(--t30)]">
                <input type="radio" name="stow-type" className="mt-0.5" checked={stowType === "pr"} onChange={() => setStowType("pr")} />
                <span><b>PR</b> — görünüm/sunum durumu (pencere, ters, döndürme, çevirme)</span>
              </label>
              <label className="flex cursor-pointer items-start gap-2 rounded border border-transparent p-1 hover:border-[var(--t30)]">
                <input type="radio" name="stow-type" className="mt-0.5" checked={stowType === "anon-all"} onChange={() => setStowType("anon-all")} />
                <span><b>Anonim seri</b> — tüm kesitler ({n}); baytlar tarayıcıda üretilir, kimlik taşınmaz</span>
              </label>
              <label className="flex cursor-pointer items-start gap-2 rounded border border-transparent p-1 hover:border-[var(--t30)]">
                <input type="radio" name="stow-type" className="mt-0.5" checked={stowType === "anon-range"} onChange={() => setStowType("anon-range")} />
                <span><b>Anonim seri</b> — yalnız kesit aralığı (seri parçası)</span>
              </label>
              {stowType === "anon-range" && (
                <div className="flex flex-wrap items-center gap-2 border-l border-[var(--t30)] py-1 pl-6">
                  <label className="flex items-center gap-1">İlk<input aria-label="İlk kesit" type="number" min={1} max={n} value={stowFrom} onChange={(e) => setStowFrom(Number(e.target.value))} className="w-16 rounded border border-[var(--t30)] bg-[var(--t10)] px-1 py-0.5" /></label>
                  <label className="flex items-center gap-1">Son<input aria-label="Son kesit" type="number" min={1} max={n} value={stowTo} onChange={(e) => setStowTo(Number(e.target.value))} className="w-16 rounded border border-[var(--t30)] bg-[var(--t10)] px-1 py-0.5" /></label>
                  <span className="text-[var(--sl500)]">{rangeLength(stowFrom, stowTo, n)} kesit gönderilecek</span>
                </div>
              )}
            </fieldset>
            <p className="mt-2 text-[10px] leading-snug text-[var(--sl500)]">Rapor SR&apos;ı bu menüden gönderilmez — onaylı rapor ekranındaki «PACS&apos;e gönder» kullanılır. Her gönderim denetim kaydına yazılır. Anonim gönderimde dilimler 1&apos;den numaralanır, kesit konumları korunur.</p>
            <div className="mt-3 flex justify-end gap-2">
              <button className="cursor-pointer rounded border border-[var(--t39)] px-3 py-1" onClick={() => setStowDlg(false)}>Vazgeç</button>
              <button disabled={sending !== null || n === 0 || (stowType === "anon-range" && rangeLength(stowFrom, stowTo, n) === 0)} className="cursor-pointer rounded bg-cyan-500 px-3 py-1 font-bold text-black disabled:opacity-50" onClick={() => void (stowType === "ko" ? sendToPacs("ko") : stowType === "pr" ? sendToPacs("pr") : stowType === "anon-all" ? sendAnonToPacs() : sendAnonToPacs({ from: stowFrom, to: stowTo }))}>{sending ? "Gönderiliyor…" : "Gönder"}</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
