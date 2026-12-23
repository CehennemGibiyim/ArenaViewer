/**
 * DIMSE C-FIND / C-MOVE sözleşmesi + geri çekme kuyruğu (w-pacs) testleri.
 *
 * Ağ gerekmez: durum kodu sınıflandırması, sorgu doğrulama, C-FIND yanıtı
 * normalleştirme, C-MOVE planı/sayaç denetimi ve köprü sözleşmesi saf
 * fonksiyonlar üzerinden sınanır; uç/köprü dosyalarının değişmezleri (yetki,
 * denetim, hasta kimliği sızmaması) kaynak metninden denetlenir.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  DIMSE_STATUS, MAX_CFIND_RESULTS, MAX_CMOVE_TARGETS,
  applyCMoveReport, buildCFindQuery, classifyDimseStatus, dimseText, evaluateCMoveReport,
  isRetryableDimse, isValidAet, parseCFindReport, planCMove, retrievalProgress,
  retrievalStatusFrom, shouldRetryRetrieval, validateRetrievalRequest,
  type RetrievalJob,
} from "../src/lib/dimse";
import { maskQueryText, publicRetrievalJob } from "../src/lib/server/dimseRepo";
import { buildFindscuCommand, planFromCFindReport, validateBridgeReport } from "../scripts/dimse-bridge";

let failed = 0;
const ok = (cond: boolean, msg: string) => {
  if (cond) console.log(`PASS ${msg}`);
  else { failed++; console.error(`FAIL ${msg}`); }
};
const eq = (a: unknown, b: unknown, msg: string) =>
  ok(JSON.stringify(a) === JSON.stringify(b), `${msg} (beklenen ${JSON.stringify(b)}, gelen ${JSON.stringify(a)})`);

const root = join(__dirname, "..");
const read = (p: string) => readFileSync(join(root, p), "utf8");

// ── durum kodları ──────────────────────────────────────────────────────────
eq(classifyDimseStatus("C-FIND", DIMSE_STATUS.SUCCESS).kind, "success", "0x0000 C-FIND başarı");
eq(classifyDimseStatus("C-FIND", DIMSE_STATUS.PENDING).reason, "more-results", "0xFF00 sonuçlar sürüyor");
eq(classifyDimseStatus("C-FIND", DIMSE_STATUS.PENDING_WARNING).kind, "warning", "0xFF01 uyarı (isteğe bağlı anahtar)");
eq(classifyDimseStatus("C-FIND", DIMSE_STATUS.CANCEL).kind, "cancel", "0xFE00 iptal");
eq(classifyDimseStatus("C-FIND", DIMSE_STATUS.NOT_AUTHORIZED).reason, "unauthorized", "0x0124 yetki yok");
eq(classifyDimseStatus("C-FIND", DIMSE_STATUS.NOT_AUTHORIZED).permanent, true, "yetki hatası kalıcı");
eq(classifyDimseStatus("C-FIND", DIMSE_STATUS.SOP_CLASS_UNSUPPORTED).permanent, true, "desteklenmeyen SOP kalıcı");
eq(classifyDimseStatus("C-MOVE", DIMSE_STATUS.MOVE_DESTINATION_UNKNOWN).reason, "destination-unknown", "0xA801 hedef AET bilinmiyor");
eq(classifyDimseStatus("C-MOVE", DIMSE_STATUS.MOVE_DESTINATION_UNKNOWN).permanent, true, "hedef bilinmiyor kalıcı");
eq(classifyDimseStatus("C-MOVE", DIMSE_STATUS.SUBOPERATIONS_FAILED).reason, "sub-operations-failed", "0xB000 alt işlem hatası");
eq(classifyDimseStatus("C-FIND", DIMSE_STATUS.SUBOPERATIONS_FAILED).reason, "unknown", "0xB000 C-FIND'da tanımsız → unknown");
eq(classifyDimseStatus("C-FIND", DIMSE_STATUS.OUT_OF_RESOURCES).reason, "out-of-resources", "0xA700 kaynak tükendi");
eq(classifyDimseStatus("C-MOVE", DIMSE_STATUS.UNABLE_TO_PROCESS).reason, "processing-failure", "0xC000 işlem hatası");
eq(classifyDimseStatus("C-FIND", 0x1234).reason, "unknown", "bilinmeyen kod sınıflandırılır");
eq(isRetryableDimse(classifyDimseStatus("C-FIND", DIMSE_STATUS.OUT_OF_RESOURCES)), true, "kaynak tükendi yeniden denenir");
eq(isRetryableDimse(classifyDimseStatus("C-FIND", DIMSE_STATUS.NOT_AUTHORIZED)), false, "yetki hatası yeniden denenmez");
eq(isRetryableDimse(classifyDimseStatus("C-FIND", DIMSE_STATUS.SUCCESS)), false, "başarı yeniden denenmez");
eq(isRetryableDimse(classifyDimseStatus("C-FIND", DIMSE_STATUS.CANCEL)), false, "iptal yeniden denenmez");
ok(classifyDimseStatus("C-FIND", DIMSE_STATUS.PENDING).label.includes("sürüyor"), "durum etiketi Türkçe");

// ── C-FIND sorgu doğrulama ─────────────────────────────────────────────────
const q1 = buildCFindQuery({ level: "STUDY", patientId: "P-42", modality: "ct,mr", limit: 25 });
ok(q1.ok, "hasta kimliği + modalite ile sorgu geçerli");
if (q1.ok) {
  eq(q1.keys.QueryRetrieveLevel, "STUDY", "düzey anahtarı yazılır");
  eq(q1.keys.Modality, "CT\\MR", "modalite listesi büyük harf + ters bölü");
  eq(q1.keys.limit, "25", "limit anahtarı yazılır");
  ok(q1.text.includes("PatientID=P-42"), "okunur özette filtre görünür");
}
const qDate = buildCFindQuery({ level: "STUDY", dateFrom: "20260101", dateTo: "20260131" });
ok(qDate.ok, "tarih aralığı tek başına yeterli");
if (qDate.ok) eq(qDate.keys.StudyDate, "20260101-20260131", "tarih aralığı DICOM biçiminde");
const qUid = buildCFindQuery({ level: "STUDY", studyUid: "1.2.840.113619.2.55.3" });
ok(qUid.ok, "UID ile sorgu geçerli");

const reject = (q: Parameters<typeof buildCFindQuery>[0], label: string) => {
  const r = buildCFindQuery(q);
  ok(!r.ok, label);
  return r.ok ? "" : r.error;
};
ok(reject({ level: "STUDY" }, "boş sorgu reddedilir").includes("Boş sorgu"), "boş sorgu gerekçesi açık");
ok(reject({ level: "PATIENT" }, "PATIENT düzeyi PatientID ister").includes("PatientID"), "PATIENT düzeyi filtresiz reddedilir");
ok(reject({ level: "STUDY", patientId: "**" }, "yalnız joker PatientID reddedilir").includes("joker"), "joker-only kimlik reddedilir");
ok(reject({ level: "STUDY", studyUid: "1.2.x" }, "geçersiz UID reddedilir").includes("StudyInstanceUID"), "geçersiz UID yakalanır");
ok(reject({ level: "SERIES", patientId: "P1" }, "SERIES düzeyi StudyInstanceUID ister").includes("StudyInstanceUID"), "SERIES eksik UID reddedilir");
ok(reject({ level: "IMAGE", studyUid: "1.2.3" }, "IMAGE düzeyi seri UID ister").includes("SeriesInstanceUID"), "IMAGE eksik seri UID reddedilir");
ok(reject({ level: "STUDY", dateFrom: "20260101" }, "tek taraflı tarih reddedilir").includes("birlikte"), "tek taraflı tarih reddedilir");
ok(reject({ level: "STUDY", dateFrom: "20260230", dateTo: "20260301" }, "geçersiz takvim tarihi reddedilir").includes("YYYYMMDD"), "olmayan gün yakalanır");
ok(reject({ level: "STUDY", dateFrom: "20260131", dateTo: "20260101" }, "ters tarih reddedilir").includes("sonra"), "ters aralık reddedilir");
ok(reject({ level: "STUDY", dateFrom: "20240101", dateTo: "20260101" }, "366 günden uzun aralık reddedilir").includes("366"), "aşırı aralık reddedilir");
ok(reject({ level: "STUDY", patientId: "P1", limit: 0 }, "limit 0 reddedilir").includes("limit"), "alt limit denetlenir");
ok(reject({ level: "STUDY", patientId: "P1", limit: MAX_CFIND_RESULTS + 1 }, "limit üst sınırı").includes("limit"), "üst limit denetlenir");
ok(reject({ level: "STUDY", patientId: "P1", modality: "CT,MR,US,PT,NM,XA" }, "5'ten çok modalite").includes("5"), "modalite sınırı");
ok(reject({ level: "STUDY", patientId: "P 1; DROP TABLE" }, "enjeksiyon benzeri kimlik").includes("karakter"), "tehlikeli karakter reddedilir");
ok(reject({ level: "STUDY", aeTitle: "çok-uzun-başlık-123" }, "geçersiz AET").includes("AE"), "AET biçimi denetlenir");
ok(isValidAet("ORTHANC"), "AET geçerli");
ok(!isValidAet("orthanc"), "küçük harfli AET reddedilir");
ok(!isValidAet(""), "boş AET reddedilir");
eq(MAX_CFIND_RESULTS, 500, "sonuç tavanı sabit 500");

// ── C-FIND yanıtı ──────────────────────────────────────────────────────────
const dicomJson = {
  results: [
    {
      "0020000D": { Value: ["1.2.3.4"] },
      "00100020": { Value: ["P-1"] },
      "00080050": { Value: ["ACC-9"] },
      "00080020": { Value: ["20260115"] },
      "00080061": { Value: ["CT", "MR"] },
      "00081030": { Value: ["Beyin BT"] },
      "00201206": { Value: [3] },
      "00201208": { Value: ["412"] },
    },
    {
      studyUid: "1.2.3.5",
      patientId: "P-2",
      studyDate: "20260116",
      modality: "US",
      seriesCount: "2",
    },
    { "0020000D": { Value: ["1.2.3.4"] } },
    { studyUid: "bozuk-uid" },
    { patientId: "P-3" },
    "satır",
  ],
};
const parsed = parseCFindReport(dicomJson);
eq(parsed.studies.length, 2, "iki geçerli çalışma ayrıştırılır");
eq(parsed.duplicates, 1, "yinelenen çalışma sayılır");
eq(parsed.invalid.length, 3, "geçersiz ögeler gizlenmez");
eq(parsed.studies[0].patientId, "P-1", "DICOM JSON etiketi çözülür");
eq(parsed.studies[0].modalities, ["CT", "MR"], "modalite listesi korunur");
eq(parsed.studies[0].instances, 412, "örnek sayısı sayıya çevrilir");
eq(parsed.studies[1].seriesCount, 2, "sade anahtar biçimi de kabul edilir");
eq(parsed.studies[1].modalities, ["US"], "tek modalite listeye döner");
eq(parseCFindReport({ results: "yok" }).invalid[0].includes("results"), true, "bozuk sarmalayıcı raporlanır");
eq(parseCFindReport(null).studies.length, 0, "boş girdi çalışma üretmez");
const many = { results: Array.from({ length: 600 }, (_, i) => ({ studyUid: `1.2.3.${i}`, patientId: `P${i}` })) };
eq(parseCFindReport(many).studies.length, MAX_CFIND_RESULTS, "sonuç tavanı uygulanır");

// ── C-MOVE planı ───────────────────────────────────────────────────────────
const plan = planCMove([{ studyUid: "1.2.3" }, { studyUid: "1.2.3" }, { studyUid: "1.2.4" }, { studyUid: "bozuk" }], "ORTHANC");
ok(plan.ok, "geçerli plan üretilir");
if (plan.ok) {
  eq(plan.plan.studyUids, ["1.2.3", "1.2.4"], "yinelenen ve geçersiz UID ayıklanır");
  eq(plan.plan.skipped.length, 2, "atlananlar bildirilir");
  ok(plan.plan.command.includes("--dest ORTHANC"), "komut hedef AET'yi taşır");
  eq(plan.plan.destinationAet, "ORTHANC", "hedef AET korunur");
}
const noAet = planCMove([{ studyUid: "1.2.3" }], "bad aet!");
ok(!noAet.ok && noAet.error.includes("AET"), "geçersiz hedef AET reddedilir");
const noStudies = planCMove([], "ORTHANC");
ok(!noStudies.ok && noStudies.error.includes("çalışma"), "boş liste reddedilir");
const onlyBad = planCMove([{ studyUid: "x.y" }], "ORTHANC");
ok(!onlyBad.ok, "tamamı geçersizse plan üretilmez");
const limited = planCMove(Array.from({ length: 3 }, (_, i) => ({ studyUid: `1.2.9.${i}` })), "ORTHANC", { limit: 2 });
ok(limited.ok && limited.plan.studyUids.length === 2 && limited.plan.skipped.length === 1, "hedef sınırı uygulanır");
eq(MAX_CMOVE_TARGETS, 200, "hedef tavanı sabit 200");
const tooMany = planCMove([], "ORTHANC", { limit: MAX_CMOVE_TARGETS + 1 });
ok(!tooMany.ok, "aşırı limit reddedilir");

// ── C-MOVE raporu ──────────────────────────────────────────────────────────
const fullOk = evaluateCMoveReport({ status: 0, completed: 3, failed: 0, warning: 0, remaining: 0 }, 3);
eq(fullOk.consistent, true, "tam başarı sayaçları tutarlı");
eq(fullOk.issues.length, 0, "tam başarıda uyarı yok");
eq(fullOk.counters.completed, 3, "tamam sayısı korunur");
const partial = evaluateCMoveReport({ status: DIMSE_STATUS.SUBOPERATIONS_FAILED, completed: 2, failed: 1, warning: 0, remaining: 0 }, 3);
eq(partial.consistent, true, "kısmi hata sayaçları tutarlı");
eq(partial.classification.permanent, false, "alt işlem hatası yeniden denenebilir");
const mismatch = evaluateCMoveReport({ status: 0, completed: 1, failed: 0, warning: 0, remaining: 0 }, 3);
eq(mismatch.consistent, false, "eksik sayaç tutarsız sayılır");
ok(mismatch.issues.some((i) => i.includes("uyuşmuyor")), "tutarsızlık metinde görünür");
const negative = evaluateCMoveReport({ completed: -1, failed: 0 });
ok(negative.issues.some((i) => i.includes("negatif")), "negatif sayaç reddedilir");
const fractional = evaluateCMoveReport({ completed: 1.5 });
ok(fractional.issues.some((i) => i.includes("ondalık")), "ondalık sayaç reddedilir");
const destUnknown = evaluateCMoveReport({ status: DIMSE_STATUS.MOVE_DESTINATION_UNKNOWN });
eq(destUnknown.classification.permanent, true, "hedef bilinmiyor kalıcı hata");
eq(retrievalStatusFrom(destUnknown.counters, destUnknown.classification, destUnknown.consistent), "failed", "kalıcı hata işi başarısız yapar");

// ── iş yaşam döngüsü ───────────────────────────────────────────────────────
const baseJob: RetrievalJob = {
  batchId: "b-1",
  destinationAet: "ORTHANC",
  queryText: "C-FIND STUDY",
  studyUids: ["1.2.3", "1.2.4", "1.2.5"],
  total: 3,
  counters: { completed: 0, failed: 0, warning: 0, remaining: 3 },
  status: "queued",
  statusCode: 0,
  attempts: 0,
  lastError: "",
  createdAt: new Date("2026-01-01T00:00:00Z"),
  lastAttemptAt: null,
};
const running = applyCMoveReport(baseJob, { status: DIMSE_STATUS.PENDING, completed: 1, failed: 0, warning: 0, remaining: 2 }, new Date("2026-01-01T00:05:00Z"));
eq(running.job.status, "running", "kalan varken iş sürüyor");
eq(running.job.attempts, 1, "deneme sayısı artar");
eq(running.percent, 33, "yüzde gerçek sayaçlardan");
const done = applyCMoveReport(baseJob, { status: 0, completed: 3, failed: 0, warning: 0, remaining: 0 });
eq(done.job.status, "retrieved", "tamamlanan iş retrieved");
eq(done.job.lastError, "", "başarıda hata metni temizlenir");
eq(done.percent, 100, "tam başarıda yüzde 100");
const partialJob = applyCMoveReport(baseJob, { status: DIMSE_STATUS.SUBOPERATIONS_FAILED, completed: 2, failed: 1, warning: 0, remaining: 0, failures: [{ studyUid: "1.2.5", message: "hedef dolu" }] });
eq(partialJob.job.status, "partial", "kısmi iş partial");
ok(partialJob.job.lastError.includes("1.2.5"), "başarısız çalışma hataya yazılır");
ok(partialJob.issues.length > 0, "uyarı listesi döner");
const inconsistent = applyCMoveReport(baseJob, { status: 0, completed: 1, failed: 0, warning: 0, remaining: 0 });
eq(inconsistent.job.status, "running", "tutarsız rapor başarı yapmaz");
ok(inconsistent.job.lastError.includes("uyuşmuyor"), "tutarsızlık hata metnine yazılır");
const cancelled = applyCMoveReport(baseJob, { status: DIMSE_STATUS.CANCEL, completed: 1, failed: 0, warning: 0, remaining: 2 });
eq(cancelled.job.status, "cancelled", "iptal durumu korunur");
const allFailed = applyCMoveReport(baseJob, { status: 0, completed: 0, failed: 3, warning: 0, remaining: 0 });
eq(allFailed.job.status, "failed", "tamamı başarısızsa failed");
const warned = applyCMoveReport(baseJob, { status: 0, completed: 2, failed: 0, warning: 1, remaining: 0 });
eq(warned.job.status, "retrieved", "uyarılı alt işlem başarıyı engellemez");
eq(warned.percent, 100, "uyarılı iş de kapanır");

eq(retrievalProgress(done.job).percent, 100, "ilerleme özeti tamam");
eq(retrievalProgress(baseJob).percent, 0, "başlangıçta yüzde 0");
const zeroTotal = retrievalProgress({ ...baseJob, total: 0, counters: { completed: 0, failed: 0, warning: 0, remaining: 0 } });
eq(zeroTotal.percent, 0, "sıfır toplamda bölme hatası yok");

ok(shouldRetryRetrieval({ ...baseJob, status: "failed", statusCode: DIMSE_STATUS.OUT_OF_RESOURCES, attempts: 1 }), "geçici hata yeniden denenir");
ok(!shouldRetryRetrieval({ ...baseJob, status: "failed", statusCode: DIMSE_STATUS.MOVE_DESTINATION_UNKNOWN, attempts: 1 }), "hedef bilinmiyor denenmez");
ok(!shouldRetryRetrieval({ ...baseJob, status: "failed", statusCode: DIMSE_STATUS.OUT_OF_RESOURCES, attempts: 5 }), "deneme sınırı uygulanır");
ok(!shouldRetryRetrieval({ ...baseJob, status: "retrieved", statusCode: 0, attempts: 0 }), "tamamlanmış iş denenmez");

const text = dimseText(done.job);
ok(text.includes("ORTHANC") && text.includes("3/3"), "özet hedef ve sayaçları taşır");
ok(text.includes("Kurum PACS uyumluluğu"), "özet doğrulama sınırını yazar");
ok(dimseText({ ...baseJob, statusCode: DIMSE_STATUS.MOVE_DESTINATION_UNKNOWN }).includes("hedef AET bilinmiyor"), "durum kodu okunur etiketlenir");

// ── API isteği ─────────────────────────────────────────────────────────────
const req = validateRetrievalRequest({
  destinationAet: "ORTHANC",
  query: { level: "STUDY", studyUid: "1.2.3" },
  studies: [{ studyUid: "1.2.3" }, { studyUid: "1.2.3" }],
});
ok(req.ok, "geçerli geri çekme isteği kabul edilir");
if (req.ok) {
  eq(req.plan.studyUids, ["1.2.3"], "istekte yinelenen çalışma tekilleşir");
  ok(req.queryText.includes("C-FIND"), "sorgu özeti üretilir");
}
const badBody = (b: unknown) => { const r = validateRetrievalRequest(b); return r.ok ? "" : r.error; };
ok(badBody(null).includes("nesne"), "nesne olmayan gövde reddedilir");
ok(badBody({ query: { level: "STUDY", studyUid: "1.2.3" }, studies: [{ studyUid: "1.2.3" }] }).includes("destinationAet"), "hedef AET zorunlu");
ok(badBody({ destinationAet: "ORTHANC", query: { level: "STUDY" }, studies: [{ studyUid: "1.2.3" }] }).includes("Boş sorgu"), "boş C-FIND sorgusu reddedilir");
ok(badBody({ destinationAet: "ORTHANC", query: { level: "STUDY", studyUid: "1.2.3" }, studies: [] }).includes("studies"), "boş çalışma listesi reddedilir");
ok(badBody({ destinationAet: "ORTHANC", query: { level: "STUDY", studyUid: "1.2.3" }, studies: [{}] }).includes("studyUid"), "studyUid zorunlu");
ok(badBody({ destinationAet: "ORTHANC", query: { level: "STUDY", studyUid: "1.2.3" }, studies: [{ studyUid: "1.2.3" }], batchId: "kötü id!" }).includes("batchId"), "geçersiz batchId reddedilir");

// ── köprü sözleşmesi ───────────────────────────────────────────────────────
const cmd = buildFindscuCommand({ level: "STUDY", patientId: "P-1", dateFrom: "20260101", dateTo: "20260102" }, { host: "pacs.local", port: 11112, calledAet: "PACS1" });
ok(cmd.ok, "findscu komutu üretilir");
if (cmd.ok) {
  ok(cmd.command.startsWith("findscu"), "komut adı doğru");
  ok(cmd.command.includes("-m PatientID=P-1"), "hasta filtresi komuta girer");
  ok(cmd.command.includes("pacs.local 11112"), "host/port komuta girer");
  ok(!cmd.command.includes("-m limit"), "limit PACS anahtarı olarak gönderilmez");
}
const emptyCmd = buildFindscuCommand({ level: "STUDY" });
ok(!emptyCmd.ok && emptyCmd.error.includes("Boş sorgu"), "boş sorgu komuta dönüşmez");
const injHost = buildFindscuCommand({ level: "STUDY", patientId: "P1" }, { host: "evil; rm -rf /" });
ok(!injHost.ok, "host enjeksiyonu reddedilir");
const badPort = buildFindscuCommand({ level: "STUDY", patientId: "P1" }, { port: 99999 });
ok(!badPort.ok, "geçersiz port reddedilir");
const badAet = buildFindscuCommand({ level: "STUDY", patientId: "P1" }, { calledAet: "a;b" });
ok(!badAet.ok, "geçersiz çağrılan AET reddedilir");

const fromReport = planFromCFindReport(dicomJson, "ORTHANC");
ok(fromReport.ok, "C-FIND raporundan plan çıkar");
if (fromReport.ok) {
  eq(fromReport.plan.studyUids, ["1.2.3.4", "1.2.3.5"], "plan geçerli UID'leri taşır");
  eq(fromReport.found, 2, "bulunan çalışma sayısı raporlanır");
  ok(fromReport.invalid.length > 0, "geçersiz ögeler köprüde görünür");
}
const noFound = planFromCFindReport({ results: [] }, "ORTHANC");
ok(!noFound.ok && noFound.error.includes("geçerli çalışma"), "boş C-FIND plan üretmez");

ok(validateBridgeReport({ status: 0, completed: 2, failed: 0, warning: 0, remaining: 0 }).ok, "geçerli köprü raporu kabul");
ok(!validateBridgeReport({ completed: -1 }).ok, "negatif sayaç köprüde reddedilir");
ok(!validateBridgeReport({ completed: "iki" }).ok, "sayı olmayan sayaç reddedilir");
ok(!validateBridgeReport({ failures: "x" }).ok, "failures dizi değilse reddedilir");
ok(!validateBridgeReport(null).ok, "nesne olmayan rapor reddedilir");

// ── maskeleme + genel görünüm ──────────────────────────────────────────────
const masked = maskQueryText({ level: "STUDY", patientId: "P-42", accession: "ACC-1", dateFrom: "20260101", dateTo: "20260102" });
ok(!masked.includes("P-42"), "hasta kimliği maskelenir");
ok(!masked.includes("ACC-1"), "erişim numarası maskelenir");
ok(masked.includes("StudyDate"), "tarih filtresi görünür kalır");
ok(maskQueryText({ level: "STUDY" }).includes("doğrulanamadı"), "geçersiz sorgu maskede de reddedilir");
const pub = publicRetrievalJob({ ...done.job, id: 7, level: "STUDY" });
eq(pub.percent, 100, "genel görünüm yüzdeyi taşır");
eq(pub.statusCodeHex, "0x0000", "durum kodu hex olarak verilir");
ok(!("owner" in pub), "genel görünüm sahibi sızdırmaz");

// ── kaynak değişmezleri ────────────────────────────────────────────────────
const route = read("src/app/api/pacs/retrieve/route.ts");
ok(route.includes('authorize(req, ["radyolog", "yonetici"])'), "geri çekme ucu hekim/yöneticiye açık");
ok(route.includes("pacs.retrieve_queue") && route.includes("pacs.retrieve_report"), "kuyruk ve rapor denetime yazılır");
ok(route.includes("maskQueryText"), "denetimde hasta kimliği maskelenir");
ok(route.includes("tutarsız") || route.includes("Tutarsız"), "tutarsız rapor uyarısı yanıtta");
ok(!/patientName|PatientName|payload/.test(route), "uç hasta adı/payload taşımaz");
ok(route.includes("dcm4che movescu") && route.includes("doğrulanmalıdır"), "yanıt DIMSE sınırını yazar");

const repo = read("src/lib/server/dimseRepo.ts");
ok(repo.includes("CREATE TABLE IF NOT EXISTS pacs_retrieval_jobs"), "kuyruk tablosu çalışma anında hazırlanır");
ok(repo.includes("studyUids: JSON.stringify"), "çalışma UID listesi JSON olarak saklanır");
ok(!repo.includes("payloadCipher"), "görüntü baytı saklanmaz");
ok(repo.includes("pacs.retrieve_report") && repo.includes("await audit"), "rapor denetimi DB katmanında");
ok(repo.includes("MASKED"), "sorgu maskesi sabit değer kullanır");

const schema = read("src/db/schema.ts");
ok(schema.includes('pgTable(\n  "pacs_retrieval_jobs"') || schema.includes('"pacs_retrieval_jobs"'), "drizzle şemasında tablo tanımlı");
const retrievalAt = schema.indexOf("export const pacsRetrievalJobs");
const retrievalTable = schema.slice(retrievalAt, schema.indexOf("\n);\n", retrievalAt));
ok(retrievalTable.length > 0 && !/patient/i.test(retrievalTable), "geri çekme tablosunda hasta kimliği kolonu yok");

const script = read("scripts/dimse-bridge.ts");
ok(script.includes("buildFindscuCommand") && script.includes("planFromCFindReport"), "köprü sorgu/plan üretir");
ok(script.includes("validateBridgeReport"), "köprü raporu doğrular");
ok(script.includes("--report"), "köprü rapor modu belgeli");
ok(!/execSync|spawnSync/.test(script), "köprü komutu kendi çalıştırmaz (dcm4che ayrı süreç)");

const panel = read("src/components/RetrievalQueuePanel.tsx");
ok(panel.includes("/api/pacs/retrieve"), "arayüz kuyruk ucunu çağırır");
ok(panel.includes("npm run dimse:bridge"), "arayüz köprü sürecini gösterir");
ok(panel.includes("meta veri") && panel.includes("hasta kimliği"), "arayüz veri sınırını yazar");
ok(panel.includes("tutarsız rapor başarı sayılmaz"), "arayüz tutarsız sayaç uyarısını yazar");
const admin = read("src/components/AdminPanel.tsx");
ok(admin.includes("RetrievalQueuePanel"), "panel yönetim ekranına bağlanmış");
ok(!/DIMSE \(C-FIND\/C-MOVE\) doğrudan desteklenmez — yalnızca/.test(admin), "eski 'DIMSE yok' notu güncellendi");
ok(admin.includes("dimse:bridge"), "yönetim notu köprüyü belgeler");

const readme = read("README.md");
const pkg = read("package.json");
ok((readme.includes("dimse:bridge") || readme.includes("C-MOVE")) === true, "README köprüyü belgeler");
ok((pkg.includes("dimse:bridge")), "package.json köprü betiğini tanımlar");

if (failed > 0) { console.error(`\n${failed} test başarısız`); process.exit(1); }
console.log("\nTüm DIMSE C-FIND/C-MOVE testleri geçti");
