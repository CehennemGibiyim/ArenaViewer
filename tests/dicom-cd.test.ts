/**
 * Hasta CD'si / DICOMDIR (w-export) — saf katman testi.
 * Çalıştırma: npm run test:dicom-cd
 *
 * Kapsam: DICOM başlık okuyucu (part-10, ham, implicit, deflated, bozuk),
 * CD ağacı + deterministik dosya adları, DICOMDIR yapısı (işaretçiler, kayıt
 * türleri, Referenced File ID), CD metin dosyaları ve sınırlar.
 *
 * DÜRÜSTLÜK: ticari görüntüleyici (RadiAnt/Weasis/Horos) uyumluluğu bu testin
 * kapsamı dışındadır; burada **yapısal** doğrulama yapılır.
 */
import { deflateSync } from "fflate";
import { el, str, uidEl, concat } from "../src/lib/dicomWrite";
import {
  cdKeyProblems, DEFLATED_EXPLICIT_VR_LE, EXPLICIT_VR_LE, readDicomKeys,
} from "../src/lib/dicomHeader";
import {
  buildCdIndexHtml, buildCdReadme, buildCdReportText, buildDicomDir, cdExportProblems, CD_FILES,
  CD_MAX_BYTES, CD_MAX_FILES, fileIdComponent, formatDicomDate, groupCdTree, inspectDicomDir,
  safeCdEntryName, type CdSourceFile,
} from "../src/lib/dicomCd";

let ok = 0;
function assert(name: string, cond: boolean) {
  if (!cond) throw new Error(`FAIL: ${name}`);
  ok += 1;
}

const enc = new TextEncoder();
const ulBytes = (n: number) => { const b = new Uint8Array(4); new DataView(b.buffer).setUint32(0, n, true); return b; };

interface SynthOpts {
  i?: number; patientId?: string; patientName?: string; studyUid?: string; seriesUid?: string;
  sopUid?: string; instanceNumber?: number; seriesNumber?: number; charset?: boolean;
  implicit?: boolean; datasetOverride?: Uint8Array; transferSyntax?: string;
}

/** 128 bayt önsöz + DICM. */
function preambleBytes(): Uint8Array {
  const p = new Uint8Array(132);
  p[128] = 0x44; p[129] = 0x49; p[130] = 0x43; p[131] = 0x4d;
  return p;
}

/** Dosya meta bilgisi (transfer sözdizimi verilebilir). */
function metaBytes(ts: string, i: number): Uint8Array {
  const metaBody = concat([
    el(0x0002, 0x0001, "OB", new Uint8Array([0x00, 0x01])),
    uidEl(0x0002, 0x0002, "1.2.840.10008.5.1.4.1.1.2"),
    uidEl(0x0002, 0x0003, `2.25.${1000 + i}`),
    uidEl(0x0002, 0x0010, ts),
  ]);
  return concat([el(0x0002, 0x0000, "UL", ulBytes(metaBody.length)), metaBody]);
}

/** Explicit VR LE veri kümesi. */
function explicitDataset(o: SynthOpts, i: number): Uint8Array {
  return concat([
    ...(o.charset === false ? [] : [str(0x0008, 0x0005, "CS", "ISO_IR 192")]),
    str(0x0008, 0x0016, "UI", "1.2.840.10008.5.1.4.1.1.2"),
    str(0x0008, 0x0018, "UI", o.sopUid ?? `2.25.${1000 + i}`),
    str(0x0008, 0x0020, "DA", "20260110"),
    str(0x0008, 0x0030, "TM", "091500"),
    str(0x0008, 0x0050, "SH", "ACC001"),
    str(0x0008, 0x0060, "CS", "CT"),
    str(0x0008, 0x1030, "LO", "Toraks BT"),
    str(0x0008, 0x103e, "LO", "Aksiyel 1 mm"),
    str(0x0010, 0x0010, "PN", o.patientName ?? "YILMAZ^AYŞE"),
    str(0x0010, 0x0020, "LO", o.patientId ?? "H-001"),
    str(0x0010, 0x0030, "DA", "19700101"),
    str(0x0010, 0x0040, "CS", "F"),
    str(0x0020, 0x000d, "UI", o.studyUid ?? "2.25.777"),
    str(0x0020, 0x000e, "UI", o.seriesUid ?? "2.25.888"),
    str(0x0020, 0x0010, "SH", "ST-1"),
    str(0x0020, 0x0011, "IS", String(o.seriesNumber ?? 3)),
    str(0x0020, 0x0013, "IS", String(o.instanceNumber ?? i + 1)),
    el(0x7fe0, 0x0010, "OW", new Uint8Array(16)),
  ]);
}

/** Test için küçük bir DICOM dosyası (Explicit VR LE, isteğe bağlı implicit). */
function synth(o: SynthOpts = {}): Uint8Array {
  const i = o.i ?? 0;
  const ts = o.transferSyntax ?? (o.implicit ? "1.2.840.10008.1.2" : EXPLICIT_VR_LE);
  const dataset = o.datasetOverride ?? (o.implicit ? implicitDataset(o, i) : explicitDataset(o, i));
  return concat([preambleBytes(), metaBytes(ts, i), dataset]);
}

/** Implicit VR LE veri kümesi (VR baytı yok, 4 bayt uzunluk). */
function implicitDataset(o: SynthOpts, i: number): Uint8Array {
  const imp = (g: number, e: number, value: Uint8Array) => {
    const b = new Uint8Array(8 + value.length);
    const dv = new DataView(b.buffer);
    dv.setUint16(0, g, true); dv.setUint16(2, e, true); dv.setUint32(4, value.length, true);
    b.set(value, 8);
    return b;
  };
  const txt = (s: string) => enc.encode(s);
  return concat([
    imp(0x0008, 0x0016, txt("1.2.840.10008.5.1.4.1.1.2")),
    imp(0x0008, 0x0018, txt(o.sopUid ?? `2.25.${1000 + i}`)),
    imp(0x0008, 0x0020, txt("20260110")),
    imp(0x0008, 0x0060, txt("CT")),
    imp(0x0010, 0x0010, txt(o.patientName ?? "YILMAZ^AYŞE")),
    imp(0x0010, 0x0020, txt(o.patientId ?? "H-001")),
    imp(0x0020, 0x000d, txt(o.studyUid ?? "2.25.777")),
    imp(0x0020, 0x000e, txt(o.seriesUid ?? "2.25.888")),
    imp(0x0020, 0x0013, txt(String(o.instanceNumber ?? i + 1))),
    imp(0x7fe0, 0x0010, new Uint8Array(8)),
  ]);
}

// ── Başlık okuyucu ────────────────────────────────────────────────────────
const k = readDicomKeys(synth({ charset: true }));
assert("part-10 tanınır", k.isDicom && k.part10);
assert("transfer sözdizimi okunur", k.transferSyntaxUid === EXPLICIT_VR_LE);
assert("hasta adı UTF-8 çözülür", k.patientName === "YILMAZ^AYŞE");
assert("hasta numarası okunur", k.patientId === "H-001");
assert("çalışma UID okunur", k.studyInstanceUid === "2.25.777");
assert("seri UID okunur", k.seriesInstanceUid === "2.25.888");
assert("SOP UID okunur", k.sopInstanceUid === "2.25.1000");
assert("SOP sınıfı okunur", k.sopClassUid === "1.2.840.10008.5.1.4.1.1.2");
assert("seri/görüntü numarası okunur", k.seriesNumber === "3" && k.instanceNumber === "1");
assert("modalite okunur", k.modality === "CT");
assert("çalışma tarihi okunur", k.studyDate === "20260110");
assert("piksel verisinde durulur", k.warnings.length === 0, );

const implicit = readDicomKeys(synth({ implicit: true, charset: false }));
assert("implicit VR anahtarları okunur", implicit.isDicom && implicit.patientId === "H-001" && implicit.transferSyntaxUid === "1.2.840.10008.1.2");

// Deflated veri kümesi: meta explicit, veri kümesi sıkıştırılmış.
const deflated = concat([
  preambleBytes(),
  metaBytes(DEFLATED_EXPLICIT_VR_LE, 9),
  deflateSync(explicitDataset({ i: 9 }, 9)),
]);
const defKeys = readDicomKeys(deflated);
assert("deflated veri kümesi açılır", defKeys.isDicom && defKeys.transferSyntaxUid === DEFLATED_EXPLICIT_VR_LE);
assert("deflated uyarısı açık", defKeys.warnings.some((w) => w.includes("deflated")));

const text = readDicomKeys(enc.encode("bu bir metin dosyası, DICOM değil"));
assert("DICOM olmayan dosya işaretlenir", !text.isDicom);
assert("DICOM olmayan dosyada neden var", text.warnings.length > 0);
const tiny = readDicomKeys(new Uint8Array(4));
assert("çok küçük dosya reddedilir", !tiny.isDicom && tiny.warnings.length > 0);

const noIds = readDicomKeys(synth({ patientId: "", studyUid: "" }));
assert("eksik anahtarlar sorun listelenir", cdKeyProblems(noIds).some((p) => p.includes("patientId")));
assert("bozuk DICOM sorun listelenir", cdKeyProblems(text).includes("DICOM değil"));

// Ham (part-10 olmayan) veri kümesi
const rawDs = synth({});
const rawKeys = readDicomKeys(rawDs.subarray(132 + 0));
const part10 = rawKeys.part10 === false;
assert("önsözsüz dosyada part-10 uyarısı", part10 && rawKeys.warnings.some((w) => w.includes("part-10")));

// ── Ağaç ve dosya adları ──────────────────────────────────────────────────
const sources: CdSourceFile[] = [
  { id: "1", name: "a.dcm", keys: readDicomKeys(synth({ i: 0, instanceNumber: 2 })) },
  { id: "2", name: "b.dcm", keys: readDicomKeys(synth({ i: 1, instanceNumber: 1 })) },
  { id: "3", name: "c.dcm", keys: readDicomKeys(synth({ i: 2, seriesUid: "2.25.999", seriesNumber: 1 })) },
  { id: "4", name: "dup.dcm", keys: readDicomKeys(synth({ i: 0 })) },
  { id: "5", name: "not.txt", keys: readDicomKeys(enc.encode("metin")) },
];
const g = groupCdTree(sources);
assert("tek hasta altında toplanır", g.patients.length === 1);
assert("iki seri ayrılır", g.patients[0]!.studies[0]!.series.length === 2);
assert("seri numarasına göre sıralanır", g.patients[0]!.studies[0]!.series[0]!.seriesUid === "2.25.999");
assert("görüntü numarasına göre sıralanır", g.patients[0]!.studies[0]!.series[1]!.images[0]!.keys.instanceNumber === "1");
assert("dahil edilen dosya sayısı", g.included === 3);
assert("DICOM olmayan dışlanır", g.excluded.some((e) => e.name === "not.txt" && e.reasons.includes("DICOM değil")));
assert("yinelenen SOP atlanır", g.duplicates.length === 1);
assert("dosya kimliği 4 parçalı", /^DICOM\/ST\d{6}\/SE\d{6}\/IM\d{6}$/.test(g.patients[0]!.studies[0]!.series[0]!.images[0]!.fileId));
assert("dosya kimliği bileşeni ≤8", fileIdComponent("ST", 123456).length <= 8 && fileIdComponent("IM", 7) === "IM000007");
assert("dosya kimlikleri tekil", new Set(g.patients.flatMap((p) => p.studies.flatMap((s) => s.series.flatMap((se) => se.images.map((im) => im.fileId))))).size === g.included);

// ── DICOMDIR yapısı ───────────────────────────────────────────────────────
const dd = buildDicomDir(g.patients, { fileSetUid: "2.25.424242", fileSetId: "ATIKVIEWER" });
const insp = inspectDicomDir(dd);
assert("DICOMDIR DICM öneki", insp.part10);
assert("DICOMDIR SOP sınıfı", insp.sopClassUid === "1.2.840.10008.1.3.10");
assert("DICOMDIR explicit VR LE", insp.transferSyntaxUid === EXPLICIT_VR_LE);
assert("dosya kümesi kimliği", insp.fileSetId === "ATIKVIEWER");
assert("tutarlılık bayrağı 0xFFFF", insp.consistency === 0xffff);
assert("yapısal sorun yok", insp.problems.length === 0, );
const byOffset = [...insp.records].sort((a, b) => a.offset - b.offset);
assert("kayıt türleri (ofset sırası)", byOffset.map((r) => r.type).join(",") === "PATIENT,STUDY,SERIES,IMAGE,SERIES,IMAGE,IMAGE");
assert("kayıt sayıları", byOffset.filter((r) => r.type === "SERIES").length === 2 && byOffset.filter((r) => r.type === "IMAGE").length === 3);
const seriesRecs = byOffset.filter((r) => r.type === "SERIES");
const imageRecs = byOffset.filter((r) => r.type === "IMAGE");
assert("seri alt-düzeyi ilk görüntüye", seriesRecs[0]!.lowerOffset === imageRecs[0]!.offset);
assert("seri kardeşi ikinci seriye", seriesRecs[0]!.nextOffset === seriesRecs[1]!.offset);
assert("ikinci serinin alt-düzeyi son iki görüntü", seriesRecs[1]!.lowerOffset === imageRecs[1]!.offset);
assert("kök ilk kayıt hasta", insp.records[0]!.type === "PATIENT" && insp.rootFirst === insp.records[0]!.offset);
assert("kök son kayıt = tek hasta", insp.rootLast === insp.records[0]!.offset);
assert("IMAGE kayıtları dosya kimliği taşır", insp.records.filter((r) => r.type === "IMAGE").every((r) => r.fileId.startsWith("DICOM/")));
const plannedIds = g.patients.flatMap((p) => p.studies.flatMap((s) => s.series.flatMap((se) => se.images.map((im) => im.fileId))));
const dcmIds = insp.records.filter((r) => r.type === "IMAGE").map((r) => r.fileId);
assert("DICOMDIR kimlikleri ağaçla aynı", dcmIds.every((id) => plannedIds.includes(id)) && dcmIds.length === plannedIds.length);
assert("alt-düzey işaretçisi çocuk kayda gider", insp.records.find((r) => r.type === "PATIENT")!.lowerOffset === insp.records[1]!.offset);
assert("kardeş işaretçisi dosya sınırında değil", insp.records.every((r) => r.nextOffset === 0 || insp.records.some((x) => x.offset === r.nextOffset)));
assert("DICOMDIR deterministik", buildDicomDir(g.patients, { fileSetUid: "2.25.424242", fileSetId: "ATIKVIEWER" }).length === dd.length);

// İki hasta: kök zinciri ve rootLast.
const twoPatients = groupCdTree([
  { id: "a", name: "a.dcm", keys: readDicomKeys(synth({ i: 0, patientId: "H-001", studyUid: "2.25.1" })) },
  { id: "b", name: "b.dcm", keys: readDicomKeys(synth({ i: 1, patientId: "H-002", studyUid: "2.25.2" })) },
]);
const insp2 = inspectDicomDir(buildDicomDir(twoPatients.patients, { fileSetUid: "2.25.424243" }));
const roots = insp2.records.filter((r) => r.type === "PATIENT");
assert("iki hasta kök kaydı", roots.length === 2);
assert("kök zinciri ikinciyi işaret eder", insp2.rootFirst === roots[0]!.offset && roots[0]!.nextOffset === roots[1]!.offset);
assert("rootLast ikinci hasta", insp2.rootLast === roots[1]!.offset && insp2.problems.length === 0);

// Başlık uzunluğu değişmezse ofsetler kaymaz: boş hasta ağacı desteklenmez.
const emptyInsp = inspectDicomDir(buildDicomDir([], { fileSetUid: "2.25.1" }));
assert("boş ağaçta kayıt yok ve sorun bildirilir", emptyInsp.records.length === 0 && emptyInsp.problems.length > 0);

// ── CD metinleri ──────────────────────────────────────────────────────────
assert("tarih biçimi", formatDicomDate("20260110") === "10.01.2026");
assert("tanınmayan tarih ham döner", formatDicomDate("bilinmiyor") === "bilinmiyor");
const html = buildCdIndexHtml(twoPatients.patients, { generatedAt: "2026-01-10 09:00", reportIncluded: true, excludedCount: 1 });
assert("INDEX hasta listesi", html.includes("H-001") && html.includes("H-002"));
assert("INDEX DICOMDIR yönergesi", html.includes("DICOMDIR"));
assert("INDEX rapor bilgisi", html.includes("RAPOR.TXT"));
assert("INDEX dışlanan dosya uyarısı", html.includes("1 dosya CD'ye alınmadı"));
const xssPatient = groupCdTree([{
  id: "x", name: "x.dcm",
  keys: readDicomKeys(synth({ i: 5, patientId: "H<1>", patientName: "<script>alert(1)</script>" })),
}]).patients;
const xss = buildCdIndexHtml(xssPatient, { generatedAt: "x", reportIncluded: false, excludedCount: 0 });
assert("INDEX HTML kaçışı", !xss.includes("<script>alert") && xss.includes("&lt;script&gt;"));
const readme = buildCdReadme({ generatedAt: "x", studies: 1, series: 2, images: 3, excluded: [{ id: "9", name: "bozuk.dcm", reasons: ["DICOM değil"] }], reportIncluded: false });
assert("README dışlanan dosyayı yazar", readme.includes("bozuk.dcm") && readme.includes("DICOM değil"));
assert("README görüntüleyici sınırını yazar", readme.includes("TEST EDİLMEDİ"));
assert("README ISO sınırını yazar", /ISO/.test(readme));
assert("README gizlilik uyarısı", readme.includes("kimlik verisi"));
const report = buildCdReportText({ patientName: "A", patientId: "H-1", studyDate: "20260110", modality: "CT", findings: "f", impression: "i", recommendation: "r", approvedBy: "Dr", approvedAt: "10.01.2026" });
assert("RAPOR bölümleri", report.includes("BULGULAR") && report.includes("SONUÇ") && report.includes("ÖNERİ"));
assert("RAPOR onay bilgisi", report.includes("Onaylayan: Dr"));
assert("CD dosya adları sabit", CD_FILES.dicomDir === "DICOMDIR" && CD_FILES.readme === "README.TXT");

// ── Sınırlar / güvenlik ───────────────────────────────────────────────────
assert("dosya sınırı", cdExportProblems({ fileCount: CD_MAX_FILES + 1, byteCount: 1 }).length === 1);
assert("boyut sınırı", cdExportProblems({ fileCount: 1, byteCount: CD_MAX_BYTES + 1 }).length === 1);
assert("boş CD reddedilir", cdExportProblems({ fileCount: 0, byteCount: 0 }).length === 1);
assert("sınır içi kabul", cdExportProblems({ fileCount: 10, byteCount: 1024 }).length === 0);
assert("yol gezinmesi temizlenir", safeCdEntryName("../../etc/passwd") === "etc/passwd");
assert("ters eğik çizgi normalize", safeCdEntryName("DICOM\\ST1\\IM1") === "DICOM/ST1/IM1");

console.log(`dicom-cd: ${ok} assert OK`);
