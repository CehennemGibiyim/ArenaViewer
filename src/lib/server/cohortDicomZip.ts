/**
 * Kohort → anonim DICOM ZIP orkestrasyonu (h-cohort).
 *
 * Hattın özeti: kohort satırlarından çalışma UID'leri → QIDO ile instance
 * listesi → WADO instance baytları → yerel ayrıştırıcı (`loadMedicalFiles`)
 * → mevcut anonim DICOM yazıcısı (`buildAnonymizedDicom`) → tek ZIP.
 * Sunucu tarafındadır; dosyalar bellekte biriktirilir, bu yüzden **sıkı
 * sınırlar** vardır ve aşımı sessiz kırpma yerine açıkça bildirilir
 * (`truncated` + nedenler `EXPORT_INFO.txt` içinde ve sonuç nesnesinde).
 *
 * Gizlilik sınırı: çıktı dosyalarında hasta adı/numarası yoktur, çalışma
 * başına **tek** anonim kimlik kullanılır (çalışma içi tutarlı, çalışmalar
 * arası eşlenemez), SOP/Series/Study UID'leri yeniden üretilir. Manifest
 * (CSV, de-identified) ZIP'in içinde de bulunur. Buna rağmen UID eşlemesi
 * PACS'te yaşadığından arşiv yeniden tanımlanabilir kabul edilir; erişim
 * yetki + denetim altındadır (çağıran rota uygular).
 *
 * Bağlantı bağımlılıkları (QIDO/WADO) enjekte edilir: bu modül safça test
 * edilebilir; gerçek PACS doğrulaması kurumda yapılır.
 */
import { zipSync } from "fflate";
import { loadMedicalFiles } from "@/lib/dicom";
import { buildAnonymizedDicom } from "@/lib/dicomWrite";
import { anonymizedPatientId } from "@/lib/dicomDeid";
import { scanCornersForBurnedIn } from "@/lib/burnedIn";
import { manifestCsv, type CohortManifestRow } from "@/lib/cohort";

/** Bellek içi ZIP sınırları (sessiz kırpma yok — hepsi sonuçta bildirilir). */
export const COHORT_ZIP_MAX_STUDIES = 25;
export const COHORT_ZIP_MAX_INSTANCES = 250;
export const COHORT_ZIP_MAX_BYTES = 256 * 1024 * 1024;
export const COHORT_ZIP_DEADLINE_MS = 240_000;

export interface CohortZipInstanceRef {
  seriesUid: string;
  sopUid: string;
}

export interface CohortZipDeps {
  /** Çalışmanın instance listesi (QIDO). */
  fetchStudyInstances(studyUid: string): Promise<CohortZipInstanceRef[]>;
  /** Tek instance'ın DICOM baytları (WADO). */
  fetchInstanceBytes(studyUid: string, seriesUid: string, sopUid: string): Promise<Uint8Array>;
}

export interface CohortZipFailure {
  /** Çalışma UID'si (manifestle aynı görünürlük sınıfı). */
  studyUid: string;
  reason: string;
}

export interface CohortZipResult {
  zip: Uint8Array;
  /** ZIP'e en az bir dosyası giren çalışma sayısı. */
  studies: number;
  /** Görüntü olarak işlenen instance sayısı. */
  instances: number;
  /** ZIP'teki anonim DICOM dosyası sayısı. */
  files: number;
  /** İndirilen kaynak baytı toplamı. */
  sourceBytes: number;
  /** Sınır aşıldı mı (çalışma/instance/bayt/süre). */
  truncated: boolean;
  /** Kırpma nedenleri (görünür, sessiz değil). */
  truncateReasons: string[];
  failures: CohortZipFailure[];
  /** Görüntü olmayan/desteklenmeyen instance sayısı (SR, PDF vb.). */
  skippedInstances: number;
  /** Köşe yazısı şüphesi bulunan örnek sayısı (üçleme; tespit değildir). */
  suspectInstances: number;
  /** Köşe taraması gerçekten koşan örnek sayısı (boyut yeterliyse). */
  scannedInstances: number;
}

export interface CohortZipOpts {
  maxStudies?: number;
  maxInstances?: number;
  maxBytes?: number;
  deadlineMs?: number;
  concurrency?: number;
}

const shortReason = (e: unknown): string => {
  const msg = e instanceof Error ? e.message : String(e ?? "bilinmeyen hata");
  return msg.replace(/\s+/g, " ").trim().slice(0, 160) || "bilinmeyen hata";
};

interface Task {
  studyIdx: number;
  studyUid: string;
  instIdx: number;
  ref: CohortZipInstanceRef;
}

/**
 * Kohort satırlarından anonim DICOM ZIP üretir.
 * Hiç görüntü dosyası üretilemezse hata fırlatır (boş ZIP «başarı» değildir).
 */
export async function buildCohortDicomZip(
  rows: readonly CohortManifestRow[],
  deps: CohortZipDeps,
  opts: CohortZipOpts = {},
): Promise<CohortZipResult> {
  const maxStudies = Math.max(1, Math.floor(opts.maxStudies ?? COHORT_ZIP_MAX_STUDIES));
  const maxInstances = Math.max(1, Math.floor(opts.maxInstances ?? COHORT_ZIP_MAX_INSTANCES));
  const maxBytes = Math.max(1, Math.floor(opts.maxBytes ?? COHORT_ZIP_MAX_BYTES));
  const deadlineMs = Math.max(0, Math.floor(opts.deadlineMs ?? COHORT_ZIP_DEADLINE_MS));
  const concurrency = Math.max(1, Math.min(8, Math.floor(opts.concurrency ?? 3)));
  const startedAt = Date.now();

  const truncateReasons: string[] = [];
  const failures: CohortZipFailure[] = [];
  let truncated = false;
  const markTruncated = (reason: string) => {
    truncated = true;
    if (!truncateReasons.includes(reason)) truncateReasons.push(reason);
  };

  // Çalışma listesi (görünüm sırası korunur, ilk karşılaşma kazanır).
  const studyUids: string[] = [];
  const seenStudy = new Set<string>();
  for (const r of rows) {
    const uid = String(r?.studyUid ?? "").trim();
    if (uid && !seenStudy.has(uid)) { seenStudy.add(uid); studyUids.push(uid); }
  }
  if (studyUids.length > maxStudies) {
    markTruncated(`çalışma sayısı sınırı: ${maxStudies} (toplam ${studyUids.length})`);
  }
  const takenStudies = studyUids.slice(0, maxStudies);

  // Görev listesi: QIDO sorguları çalışmalar arasında sırayla (ucuz), instance indirmeleri havuzlu.
  const tasks: Task[] = [];
  for (let si = 0; si < takenStudies.length; si++) {
    const studyUid = takenStudies[si];
    try {
      const refs = await deps.fetchStudyInstances(studyUid);
      refs.forEach((ref, ii) => tasks.push({ studyIdx: si, studyUid, instIdx: ii, ref }));
    } catch (e) {
      failures.push({ studyUid, reason: `instance listesi alınamadı: ${shortReason(e)}` });
    }
  }
  if (tasks.length > maxInstances) markTruncated(`instance sayısı sınırı: ${maxInstances} (toplam ${tasks.length})`);

  // Çalışma başına tek anonim kimlik (görev sırasından bağımsız, önceden üretilir).
  const studyAnonId = takenStudies.map(() => anonymizedPatientId());
  const entries: Record<string, Uint8Array> = {};
  let files = 0;
  let instances = 0;
  let skippedInstances = 0;
  let suspectInstances = 0;
  let scannedInstances = 0;
  let sourceBytes = 0;
  let cursor = 0;
  let stopped = false;

  const runTask = async (t: Task): Promise<void> => {
    if (stopped) return;
    if (Date.now() - startedAt > deadlineMs) {
      markTruncated("süre sınırına ulaşıldı");
      stopped = true;
      return;
    }
    let bytes: Uint8Array;
    try {
      bytes = await deps.fetchInstanceBytes(t.studyUid, t.ref.seriesUid, t.ref.sopUid);
    } catch (e) {
      failures.push({ studyUid: t.studyUid, reason: shortReason(e) });
      return;
    }
    if (bytes.length > maxBytes) {
      failures.push({ studyUid: t.studyUid, reason: `instance çok büyük (${bytes.length} bayt)` });
      return;
    }
    if (sourceBytes + bytes.length > maxBytes) {
      markTruncated(`toplam bayt sınırı: ${maxBytes}`);
      stopped = true;
      return;
    }
    sourceBytes += bytes.length;

    let seriesList;
    try {
      seriesList = await loadMedicalFiles([new File([bytes as BlobPart], `${t.ref.sopUid}.dcm`, { type: "application/dicom" })]);
    } catch (e) {
      failures.push({ studyUid: t.studyUid, reason: shortReason(e) });
      return;
    }
    const series = seriesList.find((s) => s.slices.length > 0 && s.width > 0 && s.height > 0);
    if (!series) { skippedInstances++; return; }

    // Köşe yazısı üçlemesi (w-deid): tespit değildir, piksel temizlenmez;
    // şüphe yalnız EXPORT_INFO/denetime sayaç olarak yansır, örnek yine de yazılır.
    const scan = scanCornersForBurnedIn(series.slices, series.width, series.height);
    if (scan.sampledSlices.length > 0) scannedInstances++;
    if (scan.suspect) suspectInstances++;

    const prefix = `study-${String(t.studyIdx + 1).padStart(2, "0")}/inst-${String(t.instIdx + 1).padStart(3, "0")}`;
    // Yazıcıdaki bayt doğrulama kapısı hata fırlatırsa instance izole başarısız sayılır
    // (bütün dışa aktarım düşmez; gerekçe ZIP/denetim sayımlarına yansır).
    let made: ReturnType<typeof buildAnonymizedDicom>;
    try {
      made = buildAnonymizedDicom(series, studyAnonId[t.studyIdx]);
    } catch (e) {
      failures.push({ studyUid: t.studyUid, reason: shortReason(e) });
      return;
    }
    for (const f of made) { entries[`${prefix}/${f.name}`] = f.bytes; files++; }
    instances++;
  };

  const worker = async (): Promise<void> => {
    while (!stopped) {
      const idx = cursor++;
      if (idx >= Math.min(tasks.length, maxInstances)) return;
      await runTask(tasks[idx]);
    }
  };
  await Promise.all(Array.from({ length: concurrency }, () => worker()));

  if (files === 0) {
    throw new Error(
      `Anonim DICOM ZIP üretilemedi: hiç görüntü instance'ı indirilemedi/çözülemedi ` +
      `(başarısız: ${failures.length}, görüntü olmayan: ${skippedInstances})` +
      (truncateReasons.length ? `; kırpma: ${truncateReasons.join("; ")}` : "") +
      ". PACS bağlantısını ve QIDO/WADO ayarlarını denetleyin.",
    );
  }

  const exportedStudies = new Set(Object.keys(entries).map((k) => Number(k.slice("study-".length, k.indexOf("/")))));
  const manifestRows = rows.filter((r) => {
    const si = takenStudies.indexOf(String(r?.studyUid ?? "").trim());
    return si >= 0 && exportedStudies.has(si + 1);
  });
  entries["manifest.csv"] = new TextEncoder().encode(`\uFEFF${manifestCsv(manifestRows)}`);
  entries["EXPORT_INFO.txt"] = new TextEncoder().encode([
    "Kohort anonim DICOM ZIP dışa aktarımı",
    `Üretim: ${new Date().toISOString()}`,
    `Çalışma (dosyası olan): ${exportedStudies.size} / denenen ${takenStudies.length}`,
    `Görüntü örneği (instance): ${instances} · atlanan (görüntü olmayan): ${skippedInstances} · başarısız: ${failures.length}`,
    `DICOM dosyası: ${files}`,
    `Köşe yazısı üçlemesi: taranan ${scannedInstances} örnek · şüphe ${suspectInstances} (tespit değildir; şüpheli örnekleri dosyalar açılmadan önce elle inceleyin).`,
    `Kaynak baytı: ${sourceBytes}`,
    `Kırpma: ${truncated ? truncateReasons.join("; ") : "yok"}`,
    "",
    "Dosyalar anonimleştirilmiştir: hasta adı/numarası yok, UID'ler yeniden üretilmiştir,",
    "çalışma içinde tek anonim kimlik kullanılmıştır. Piksel verisi ve anatomik etiketler korunur.",
    "Uyarı: UID eşlemesi PACS'te yaşadığından bu arşiv yeniden tanımlanabilir kabul edilir;",
    "kurum politikasına göre saklayın ve erişimi sınırlayın.",
    "",
  ].join("\n"));

  return {
    zip: zipSync(entries, { level: 0 }),
    studies: exportedStudies.size,
    instances,
    files,
    sourceBytes,
    truncated,
    truncateReasons,
    failures,
    skippedInstances,
    suspectInstances,
    scannedInstances,
  };
}
