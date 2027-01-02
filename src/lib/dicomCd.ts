/**
 * Hasta CD'si / DICOMDIR paketi (w-export) — **saf** katman.
 *
 * Neden: dışa aktarma menüsünde PNG/video/DICOM ZIP vardı ama bir görüntüleyicinin
 * (RadiAnt, Weasis, Horos) doğrudan açabildiği **CD ağacı** yoktu. Bu modül:
 *  1. Saklanan DICOM dosyalarının başlık anahtarlarından hasta → çalışma → seri →
 *     görüntü ağacını kurar (dosya adları CD kuralına göre: `DICOM/ST000001/…`,
 *     her bileşen ≤ 8 karakter).
 *  2. `DICOMDIR` (PS3.10 Media Storage Directory, Explicit VR LE) üretir:
 *     dosya kümesi başlığı + PATIENT/STUDY/SERIES/IMAGE kayıtları, `next` ve
 *     `lower-level` işaretçileri mutlak dosya ofsetleriyle.
 *  3. CD'nin köküne `README.TXT` ve `INDEX.HTML` koyar; çalışmanın onaylı raporu
 *     varsa `RAPOR.TXT` eklenir.
 *
 * DÜRÜST SINIRLAR:
 *  - DICOMDIR yapısı PS3.10'a göre üretilir ve **yapısal** testlerle doğrulanır;
 *    ticari görüntüleyicilerle (RadiAnt/Weasis/Horos) uyumluluk bu ortamda
 *    **test edilmedi**. Görüntüleyici yazılımı CD'ye **konmaz** (lisans/imza
 *    kurumun işidir); ağaç, görüntüleyicinin "DICOMDIR aç" akışına uygundur.
 *  - ISO 9660 kalıbı (`.iso`) üretilmez: DICOMDIR + dosya ağacı ZIP olarak
 *    indirilir, yazma/ISO hazırlama işletim sistemi aracıyla yapılır.
 *  - Kapsüllenmiş (sıkıştırılmış) piksel verisi olduğu gibi taşınır; dönüştürme
 *    yapılmaz. CD **kimlik verisi içerir** (hasta adı/numarası) — dışa aktarma
 *    yetkilendirilir ve denetime yazılır.
 */
import { concat, el, str, uidEl, us } from "./dicomWrite";
import { cdKeyProblems, DICOMDIR_SOP_CLASS_UID, EXPLICIT_VR_LE, type DicomKeys } from "./dicomHeader";

/** CD başına en fazla dosya (DICOMDIR işaretçi tablosu ve bellek sınırı için). */
export const CD_MAX_FILES = 4000;
/** CD başına en fazla toplam bayt (700 MB CD'nin güvenli sınırı). */
export const CD_MAX_BYTES = 700 * 1024 * 1024;
/** DICOMDIR'da tek kayıtta taşınacak en uzun metin (PS3.10 uzunluk sınırları). */
const MAX_KEY_TEXT = 64;

export interface CdImage {
  /** CD içi yol (uzantısız): `DICOM/ST000001/SE000001/IM000001`. */
  fileId: string;
  /** Sunucudaki kayıt kimliği (baytları eşlemek için; tekil). */
  sourceId: string;
  /** Sunucudaki özgün dosya adı (denetim/rapor için). */
  sourceName: string;
  keys: DicomKeys;
}

export interface CdSeries {
  seriesUid: string;
  seriesNumber: string;
  description: string;
  modality: string;
  images: CdImage[];
}

export interface CdStudy {
  studyUid: string;
  studyDate: string;
  studyTime: string;
  studyId: string;
  accessionNumber: string;
  description: string;
  series: CdSeries[];
}

export interface CdPatient {
  patientId: string;
  name: string;
  birthDate: string;
  sex: string;
  studies: CdStudy[];
}

export interface CdExcludedFile {
  id: string;
  name: string;
  reasons: string[];
}

export interface CdGrouping {
  patients: CdPatient[];
  excluded: CdExcludedFile[];
  /** Ağaca giren DICOM dosyası sayısı. */
  included: number;
  /** Tekrarlanan SOP Instance UID'ler (aynı dosya iki kez yüklenmiş olabilir). */
  duplicates: string[];
}

export interface CdSourceFile {
  /** Tekil kayıt kimliği (ör. depo dosya id'si). */
  id: string;
  name: string;
  keys: DicomKeys;
}

const text = (v: string, max = MAX_KEY_TEXT) => (v ?? "").trim().slice(0, max);
const num = (v: string) => (Number.isFinite(Number(v)) && v.trim() !== "" ? Number(v) : Number.MAX_SAFE_INTEGER);
const pad6 = (n: number) => String(n).padStart(6, "0");

/** Ad bileşeni: yalnız A-Z0-9 (PS3.10 File ID sınırı) ve ≤ 8 karakter. */
export function fileIdComponent(prefix: string, index: number): string {
  return `${prefix}${pad6(index)}`.slice(0, 8);
}

/**
 * Başlık anahtarlarından CD ağacını kurar ve **deterministik** dosya adları
 * atar. DICOMDIR zorunlu anahtarları eksik dosyalar ağaca girmez; nedeni
 * `excluded` listesinde döner (sessiz atlama yok).
 *
 * Sıralama: hasta numarası → çalışma tarihi/saati → seri numarası → görüntü
 * numarası; eşitlikte UID'ler belirleyicidir (çıktı tekrarlanabilir).
 */
export function groupCdTree(files: readonly CdSourceFile[]): CdGrouping {
  const excluded: CdExcludedFile[] = [];
  const duplicates: string[] = [];
  const seenSop = new Set<string>();
  const patients = new Map<string, CdPatient>();

  for (const f of files) {
    const problems = cdKeyProblems(f.keys);
    if (problems.length > 0) {
      excluded.push({ id: f.id, name: f.name, reasons: problems });
      continue;
    }
    if (seenSop.has(f.keys.sopInstanceUid)) {
      duplicates.push(f.keys.sopInstanceUid);
      continue;
    }
    seenSop.add(f.keys.sopInstanceUid);

    const pid = text(f.keys.patientId) || "BILINMEYEN";
    let patient = patients.get(pid);
    if (!patient) {
      patient = {
        patientId: pid,
        name: text(f.keys.patientName),
        birthDate: text(f.keys.patientBirthDate, 8),
        sex: text(f.keys.patientSex, 2),
        studies: [],
      };
      patients.set(pid, patient);
    }
    let study = patient.studies.find((s) => s.studyUid === f.keys.studyInstanceUid);
    if (!study) {
      study = {
        studyUid: f.keys.studyInstanceUid,
        studyDate: text(f.keys.studyDate, 8),
        studyTime: text(f.keys.studyTime, 16),
        studyId: text(f.keys.studyId, 16),
        accessionNumber: text(f.keys.accessionNumber, 16),
        description: text(f.keys.studyDescription, 64),
        series: [],
      };
      patient.studies.push(study);
    }
    let series = study.series.find((s) => s.seriesUid === f.keys.seriesInstanceUid);
    if (!series) {
      series = {
        seriesUid: f.keys.seriesInstanceUid,
        seriesNumber: text(f.keys.seriesNumber, 12),
        description: text(f.keys.seriesDescription, 64),
        modality: text(f.keys.modality, 16),
        images: [],
      };
      study.series.push(series);
    }
    // Dosya kimliği ağaç sıralamasından **sonra** atanır; burada geçici tutulur.
    series.images.push({ fileId: "", sourceId: f.id, sourceName: f.name, keys: f.keys });
  }

  const ordered = [...patients.values()]
    .sort((a, b) => a.patientId.localeCompare(b.patientId, "tr"))
    .map((p) => ({
      ...p,
      studies: p.studies
        .sort((a, b) => `${a.studyDate}${a.studyTime}`.localeCompare(`${b.studyDate}${b.studyTime}`) || a.studyUid.localeCompare(b.studyUid))
        .map((st, si) => ({
          ...st,
          series: st.series
            .sort((a, b) => num(a.seriesNumber) - num(b.seriesNumber) || a.seriesUid.localeCompare(b.seriesUid))
            .map((se, ei) => ({
              ...se,
              images: se.images
                .sort((a, b) => num(a.keys.instanceNumber) - num(b.keys.instanceNumber) || a.keys.sopInstanceUid.localeCompare(b.keys.sopInstanceUid))
                .map((im, ii) => ({ ...im, fileId: `DICOM/${fileIdComponent("ST", si + 1)}/${fileIdComponent("SE", ei + 1)}/${fileIdComponent("IM", ii + 1)}` })),
            })),
        })),
    }));

  const included = ordered.reduce((n, p) => n + p.studies.reduce((m, s) => m + s.series.reduce((k, se) => k + se.images.length, 0), 0), 0);
  return { patients: ordered, excluded, included, duplicates };
}

/** Boyut/sayı sınırları: ihlal varsa **açık** gerekçe (sessiz kırpma yok). */
export function cdExportProblems(input: { fileCount: number; byteCount: number }): string[] {
  const problems: string[] = [];
  if (input.fileCount > CD_MAX_FILES) problems.push(`CD başına en fazla ${CD_MAX_FILES} dosya (${input.fileCount}).`);
  if (input.byteCount > CD_MAX_BYTES) problems.push(`CD başına en fazla ${Math.round(CD_MAX_BYTES / (1024 * 1024))} MB (${Math.round(input.byteCount / (1024 * 1024))} MB).`);
  if (input.fileCount === 0) problems.push("CD'ye konacak DICOM dosyası yok.");
  return problems;
}

// ── DICOMDIR ───────────────────────────────────────────────────────────────

const ul = (group: number, elem: number, value: number) => {
  const b = new Uint8Array(4);
  new DataView(b.buffer).setUint32(0, value, true);
  return el(group, elem, "UL", b);
};
const cs = (group: number, elem: number, value: string) => str(group, elem, "CS", value);

const IMPLEMENTATION_CLASS_UID = "2.25.307240000000000000000000000000001";
const IMPLEMENTATION_VERSION = "ATIKVIEWER_CD";

export interface DicomDirOptions {
  /** Dosya kümesi (DICOMDIR) SOP Instance UID'i — 2.25.… biçiminde. */
  fileSetUid: string;
  /** (0004,1130) File-set ID (≤16 karakter, A-Z0-9/_ ). */
  fileSetId?: string;
}

interface RecordSpec {
  type: "PATIENT" | "STUDY" | "SERIES" | "IMAGE";
  keys: Uint8Array[];
  fileId?: string;
  children: RecordSpec[];
}

function buildTree(patients: readonly CdPatient[]): RecordSpec[] {
  return patients.map((p) => ({
    type: "PATIENT" as const,
    keys: [
      str(0x0010, 0x0010, "PN", text(p.name, 64)),
      str(0x0010, 0x0020, "LO", text(p.patientId, 64)),
      ...(p.birthDate ? [str(0x0010, 0x0030, "DA", text(p.birthDate, 8))] : []),
      ...(p.sex ? [str(0x0010, 0x0040, "CS", text(p.sex, 2))] : []),
    ],
    children: p.studies.map((st) => ({
      type: "STUDY" as const,
      keys: [
        ...(st.studyDate ? [str(0x0008, 0x0020, "DA", text(st.studyDate, 8))] : []),
        ...(st.studyTime ? [str(0x0008, 0x0030, "TM", text(st.studyTime, 16))] : []),
        ...(st.accessionNumber ? [str(0x0008, 0x0050, "SH", text(st.accessionNumber, 16))] : []),
        ...(st.description ? [str(0x0008, 0x1030, "LO", text(st.description, 64))] : []),
        uidEl(0x0020, 0x000d, text(st.studyUid, 64)),
        ...(st.studyId ? [str(0x0020, 0x0010, "SH", text(st.studyId, 16))] : []),
      ],
      children: st.series.map((se) => ({
        type: "SERIES" as const,
        keys: [
          ...(se.modality ? [str(0x0008, 0x0060, "CS", text(se.modality, 16))] : []),
          uidEl(0x0020, 0x000e, text(se.seriesUid, 64)),
          ...(se.seriesNumber ? [str(0x0020, 0x0011, "IS", text(se.seriesNumber, 12))] : []),
        ],
        children: se.images.map((im) => ({
          type: "IMAGE" as const,
          keys: [
            uidEl(0x0008, 0x0016, text(im.keys.sopClassUid, 64)),
            uidEl(0x0008, 0x0018, text(im.keys.sopInstanceUid, 64)),
            ...(im.keys.instanceNumber ? [str(0x0020, 0x0013, "IS", text(im.keys.instanceNumber, 12))] : []),
          ],
          fileId: im.fileId,
          children: [],
        })),
      })),
    })),
  }));
}

function recordBytes(spec: RecordSpec, nextOffset: number, lowerOffset: number): Uint8Array {
  return concat([
    ul(0x0004, 0x1400, nextOffset),
    us(0x0004, 0x1410, 0xffff),
    ul(0x0004, 0x1420, lowerOffset),
    cs(0x0004, 0x1430, spec.type),
    ...spec.keys,
    ...(spec.fileId ? [str(0x0004, 0x1500, "CS", spec.fileId)] : []),
  ]);
}

interface Placement {
  spec: RecordSpec;
  offset: number;
  size: number;
  nextOffset: number;
  lowerOffset: number;
}

/** DFS sırasında kayıtları yerleştirir; işaretçiler mutlak ofsettir. */
function layoutRecords(roots: RecordSpec[], baseOffset: number): { records: Placement[]; rootFirst: number; rootLast: number } {
  const records: Placement[] = [];
  const visit = (spec: RecordSpec): Placement => {
    const placeholder = recordBytes(spec, 0, 0);
    const placement: Placement = { spec, offset: 0, size: placeholder.length, nextOffset: 0, lowerOffset: 0 };
    records.push(placement);
    for (const child of spec.children) visit(child);
    return placement;
  };
  const rootPlacements = roots.map(visit);
  // Ofsetleri DFS sırasına göre ata.
  let cursor = baseOffset;
  for (const r of records) {
    r.offset = cursor;
    cursor += r.size;
  }
  // Sibling/lower işaretçileri: her düğümün çocukları DFS'te ardışık yerleşir.
  const wire = (spec: RecordSpec, selfOffset: number) => {
    const kids = records.filter((r) => spec.children.includes(r.spec));
    kids.forEach((kid, i) => {
      const next = kids[i + 1];
      kid.nextOffset = next ? next.offset : 0;
      kid.lowerOffset = kid.spec.children.length > 0 ? records.find((r) => r.spec === kid.spec.children[0])!.offset : 0;
      wire(kid.spec, kid.offset);
    });
    void selfOffset;
  };
  roots.forEach((spec) => {
    const self = records.find((r) => r.spec === spec)!;
    self.nextOffset = 0;
    self.lowerOffset = spec.children.length > 0 ? records.find((r) => r.spec === spec.children[0])!.offset : 0;
    wire(spec, self.offset);
  });
  // Kök düzeyindeki kayıtların next işaretçileri kardeş zincirini kurar.
  rootPlacements.forEach((r, i) => {
    r.nextOffset = rootPlacements[i + 1] ? rootPlacements[i + 1].offset : 0;
  });
  return {
    records,
    rootFirst: rootPlacements[0]?.offset ?? 0,
    rootLast: rootPlacements[rootPlacements.length - 1]?.offset ?? 0,
  };
}

/**
 * `DICOMDIR` üretir (PS3.10, Explicit VR Little Endian).
 *
 * Ofsetler dosyanın başından (128 bayt önsöz + `DICM` dahil) sayılır; kayıtlar
 * DFS sırasında yerleşir, `(0004,1400)` kardeş ve `(0004,1420)` alt-düzey
 * işaretçileri mutlaktır. `(0004,1200)/(0004,1202)` kök kayıtların ilk/son
 * ofsetini taşır.
 */
export function buildDicomDir(patients: readonly CdPatient[], opts: DicomDirOptions): Uint8Array {
  const tree = buildTree(patients);
  const fileSetId = /^[A-Z0-9_]{1,16}$/.test(opts.fileSetId ?? "") ? opts.fileSetId! : "ATIKVIEWER";

  const metaBody = concat([
    el(0x0002, 0x0001, "OB", new Uint8Array([0x00, 0x01])),
    uidEl(0x0002, 0x0002, DICOMDIR_SOP_CLASS_UID),
    uidEl(0x0002, 0x0003, opts.fileSetUid),
    uidEl(0x0002, 0x0010, EXPLICIT_VR_LE),
    uidEl(0x0002, 0x0012, IMPLEMENTATION_CLASS_UID),
    str(0x0002, 0x0013, "SH", IMPLEMENTATION_VERSION),
  ]);
  const meta = concat([ul(0x0002, 0x0000, metaBody.length), metaBody]);
  const preamble = new Uint8Array(132);
  preamble[128] = 0x44; preamble[129] = 0x49; preamble[130] = 0x43; preamble[131] = 0x4d; // DICM

  // Veri kümesi başlığı: ofset alanları sabit uzunlukta olduğundan kayıt başlangıcı
  // değerlerden bağımsız hesaplanabilir.
  const header = (rootFirst: number, rootLast: number) => concat([
    cs(0x0004, 0x1130, fileSetId),
    ul(0x0004, 0x1200, rootFirst),
    ul(0x0004, 0x1202, rootLast),
    us(0x0004, 0x1212, 0xffff),
  ]);
  const datasetStart = 132 + meta.length;
  const headerPlaceholder = header(0, 0);
  const recordsStart = datasetStart + headerPlaceholder.length;

  const { records, rootFirst, rootLast } = layoutRecords(tree, recordsStart);
  const recordBytesList = records.map((r) => recordBytes(r.spec, r.nextOffset, r.lowerOffset));
  const realHeader = header(rootFirst, rootLast);
  if (realHeader.length !== headerPlaceholder.length) {
    throw new Error("DICOMDIR başlık uzunluğu değişti (iç tutarsızlık).");
  }
  return concat([preamble, meta, realHeader, ...recordBytesList]);
}

// ── DICOMDIR doğrulama (yapısal; testler ve denetim için) ────────────────────

export type DicomDirRecordType = "PATIENT" | "STUDY" | "SERIES" | "IMAGE";

export interface DicomDirRecord {
  offset: number;
  type: string;
  nextOffset: number;
  lowerOffset: number;
  fileId: string;
  /** Kayıttaki anahtar etiketleri (hex) — içerik yorumlanmaz. */
  tags: string[];
}

export interface DicomDirInspection {
  part10: boolean;
  transferSyntaxUid: string;
  sopClassUid: string;
  fileSetId: string;
  rootFirst: number;
  rootLast: number;
  consistency: number;
  records: DicomDirRecord[];
  problems: string[];
}

/**
 * Üretilen DICOMDIR'ı **yeniden okur** ve yapısal tutarlılığı denetler: kayıt
 * ofsetleri dosya sınırında mı, `next`/`lower` gerçek bir kayda mı işaret ediyor,
 * Referenced File ID var mı. Ticari görüntüleyici uyumluluğu bu denetimin
 * kapsamı dışındadır.
 */
export function inspectDicomDir(bytes: Uint8Array): DicomDirInspection {
  const out: DicomDirInspection = {
    part10: false, transferSyntaxUid: "", sopClassUid: "", fileSetId: "",
    rootFirst: 0, rootLast: 0, consistency: 0, records: [], problems: [],
  };
  if (!(bytes.length > 132 && bytes[128] === 0x44 && bytes[129] === 0x49 && bytes[130] === 0x43 && bytes[131] === 0x4d)) {
    out.problems.push("DICM öneki yok.");
    return out;
  }
  out.part10 = true;
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const readEl = (pos: number): { tag: number; vr: string; len: number; header: number } => {
    const group = dv.getUint16(pos, true);
    const elem = dv.getUint16(pos + 2, true);
    const vr = String.fromCharCode(bytes[pos + 4] ?? 0, bytes[pos + 5] ?? 0);
    const long = new Set(["OB", "OW", "OF", "SQ", "UT", "UN", "OD", "OL", "UC", "UR", "SV", "UV"]).has(vr);
    const len = long ? dv.getUint32(pos + 8, true) : dv.getUint16(pos + 6, true);
    return { tag: (group << 16) | elem, vr, len, header: long ? 12 : 8 };
  };

  // Meta grubu.
  let pos = 132;
  while (pos + 8 <= bytes.length) {
    const e = readEl(pos);
    if ((e.tag >>> 16) !== 0x0002) break;
    if (e.tag === 0x00020002) {
      out.sopClassUid = new TextDecoder().decode(bytes.subarray(pos + e.header, pos + e.header + e.len)).replace(/\0+$/, "").trim();
    }
    if (e.tag === 0x00020010) {
      out.transferSyntaxUid = new TextDecoder().decode(bytes.subarray(pos + e.header, pos + e.header + e.len)).replace(/\0+$/, "").trim();
    }
    pos += e.header + e.len;
  }
  const datasetStart = pos;
  if (!out.sopClassUid) out.problems.push("Dosya meta bilgisinde SOP Class UID yok.");
  if (out.transferSyntaxUid !== EXPLICIT_VR_LE) out.problems.push(`Beklenmeyen transfer sözdizimi: ${out.transferSyntaxUid || "yok"}.`);

  // Veri kümesi başlığı.
  pos = datasetStart;
  while (pos + 8 <= bytes.length) {
    const e = readEl(pos);
    if (e.tag === 0x00041130) out.fileSetId = new TextDecoder().decode(bytes.subarray(pos + e.header, pos + e.header + e.len)).replace(/\0+$/, "").trim();
    if (e.tag === 0x00041200) out.rootFirst = dv.getUint32(pos + e.header, true);
    if (e.tag === 0x00041202) out.rootLast = dv.getUint32(pos + e.header, true);
    if (e.tag === 0x00041212) out.consistency = dv.getUint16(pos + e.header, true);
    pos += e.header + e.len;
    if (e.tag === 0x00041212) break;
  }
  // Ağaç derinlik-önce gezilir: her kayıttan sonra alt düzey (lower-level) ve
  // kardeş (next) yığına eklenir. Yalnız `next` zinciri izlenseydi alt kayıtlar
  // (STUDY/SERIES/IMAGE) görülmezdi.
  const stack: number[] = [out.rootFirst];
  const guard = new Set<number>();
  while (stack.length > 0) {
    const cur = stack.pop()!;
    if (!(cur > 0 && cur < bytes.length) || guard.has(cur)) continue;
    guard.add(cur);
    const rec: DicomDirRecord = { offset: cur, type: "", nextOffset: 0, lowerOffset: 0, fileId: "", tags: [] };
    let p = cur;
    const limit = Math.min(bytes.length, cur + 4096);
    while (p + 8 <= limit) {
      const e = readEl(p);
      if (e.tag === 0x00041400) {
        if (rec.tags.length > 0) break; // sonraki kaydın başı
        rec.nextOffset = dv.getUint32(p + e.header, true);
      } else if (e.tag === 0x00041410) {
        if (dv.getUint16(p + e.header, true) !== 0xffff) out.problems.push(`Kayıt ${cur}: in-use bayrağı 0xFFFF değil.`);
      } else if (e.tag === 0x00041420) {
        rec.lowerOffset = dv.getUint32(p + e.header, true);
      } else if (e.tag === 0x00041430) {
        rec.type = new TextDecoder().decode(bytes.subarray(p + e.header, p + e.header + e.len)).replace(/[\s\0]+$/, "");
      } else if (e.tag === 0x00041500) {
        rec.fileId = new TextDecoder().decode(bytes.subarray(p + e.header, p + e.header + e.len)).replace(/[\s\0]+$/, "");
      } else {
        rec.tags.push(e.tag.toString(16).padStart(8, "0"));
      }
      p += e.header + e.len;
    }
    if (!rec.type) out.problems.push(`Kayıt ${cur}: Directory Record Type yok.`);
    if (rec.nextOffset !== 0 && rec.nextOffset >= bytes.length) out.problems.push(`Kayıt ${cur}: next işaretçisi dosya dışında.`);
    if (rec.lowerOffset !== 0 && rec.lowerOffset >= bytes.length) out.problems.push(`Kayıt ${cur}: lower-level işaretçisi dosya dışında.`);
    out.records.push(rec);
    if (rec.nextOffset) stack.push(rec.nextOffset);
    if (rec.lowerOffset) stack.push(rec.lowerOffset);
  }
  if (out.rootFirst === 0) out.problems.push("Kök dizin kaydı işaretçisi (0004,1200) sıfır.");
  if (out.consistency !== 0xffff) out.problems.push("File-set Consistency Flag 0xFFFF değil.");
  if (out.records.length === 0) out.problems.push("Hiç dizin kaydı okunamadı.");
  if (out.rootLast !== 0 && !out.records.some((r) => r.offset === out.rootLast)) {
    out.problems.push("(0004,1202) son kök kaydı işaret etmiyor.");
  }
  return out;
}

// ── CD metin dosyaları ─────────────────────────────────────────────────────

const esc = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");

/** DICOM DA (YYYYMMDD) → okunur tarih; tanınmazsa ham değer. */
export function formatDicomDate(v: string): string {
  const m = /^(\d{4})(\d{2})(\d{2})$/.exec(v.trim());
  return m ? `${m[3]}.${m[2]}.${m[1]}` : (v || "—");
}

export interface CdIndexMeta {
  generatedAt: string;
  org?: string;
  reportIncluded: boolean;
  excludedCount: number;
}

/**
 * CD kökü için `INDEX.HTML` — tarayıcıda açılan, dosya ağacını ve (varsa)
 * raporu listeleyen tek dosya. İçerik HTML olarak kaçırılır (XSS yok).
 */
export function buildCdIndexHtml(patients: readonly CdPatient[], meta: CdIndexMeta): string {
  const rows = patients.flatMap((p) => p.studies.flatMap((st) => st.series.map((se) => ({
    patient: p.name || p.patientId,
    patientId: p.patientId,
    studyDate: formatDicomDate(st.studyDate),
    description: st.description || se.description || "—",
    modality: se.modality || "—",
    seriesNumber: se.seriesNumber || "—",
    images: se.images.length,
    firstFile: se.images[0]?.fileId ?? "",
  }))));
  const totalImages = rows.reduce((n, r) => n + r.images, 0);
  return `<!DOCTYPE html>
<html lang="tr">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>ATIKVIEWER · Hasta CD'si</title>
<style>
body{font-family:system-ui,Segoe UI,Arial,sans-serif;margin:24px;background:#0f172a;color:#e2e8f0}
h1{font-size:20px;margin:0 0 4px}
p{color:#94a3b8;font-size:13px;line-height:1.5}
table{border-collapse:collapse;margin-top:16px;width:100%;font-size:12.5px}
th,td{border:1px solid #334155;padding:6px 8px;text-align:left;vertical-align:top}
th{background:#1e293b}
code{color:#7dd3fc;font-size:12px}
.warn{margin-top:16px;border:1px solid #b45309;background:#451a03;padding:10px;border-radius:8px;font-size:12.5px;color:#fcd34d}
</style>
</head>
<body>
<h1>ATIKVIEWER · Hasta CD'si</h1>
<p>Oluşturma: ${esc(meta.generatedAt)}${meta.org ? ` · Kurum: ${esc(meta.org)}` : ""} · ${patients.length} hasta · ${rows.length} seri · ${totalImages} görüntü</p>
<p>Bu CD bir DICOMDIR içerir. RadiAnt, Weasis veya Horos gibi bir görüntüleyicide <b>DICOMDIR</b> dosyasını açın; ağaç kendiliğinden listelenir. Görüntüleyici yazılımı bu CD'ye <b>konmamıştır</b>.</p>
<table>
<thead><tr><th>Hasta</th><th>Hasta no</th><th>Tarih</th><th>Açıklama</th><th>Modalite</th><th>Seri</th><th>Görüntü</th></tr></thead>
<tbody>
${rows.map((r) => `<tr><td>${esc(r.patient)}</td><td>${esc(r.patientId)}</td><td>${esc(r.studyDate)}</td><td>${esc(r.description)}</td><td>${esc(r.modality)}</td><td>${esc(r.seriesNumber)}</td><td>${r.images}</td></tr>`).join("\n")}
</tbody>
</table>
<p>Rapor: ${meta.reportIncluded ? "<b>RAPOR.TXT</b> dosyasında (onaylı rapor metni)." : "onaylı rapor bulunmadığı için eklenmedi."}${meta.excludedCount > 0 ? ` · ${meta.excludedCount} dosya CD'ye alınmadı (bozuk/DICOM olmayan); ayrıntı README.TXT.` : ""}</p>
<div class="warn">Bu CD <b>kimlik verisi</b> içerir (hasta adı/numarası, tetkik bilgileri). Yalnız hastaya/ yetkili sağlık personeline verin. CD içeriği paylaşıldığında KVKK kapsamında kişisel veri aktarımıdır.</div>
</body>
</html>
`;
}

/** CD kökü için `README.TXT` — ne var, nasıl açılır, sınırlar. */
export function buildCdReadme(input: {
  generatedAt: string;
  org?: string;
  studies: number;
  series: number;
  images: number;
  excluded: readonly CdExcludedFile[];
  reportIncluded: boolean;
  source?: string;
}): string {
  const lines: string[] = [
    "ATIKVIEWER · HASTA CD'Sİ",
    "========================",
    `Oluşturma: ${input.generatedAt}`,
    input.org ? `Kurum: ${input.org}` : "Kurum: —",
    input.source ? `Kaynak: ${input.source}` : "",
    "",
    "İÇERİK",
    `  DICOMDIR              CD dizin kaydı (PS3.10 Media Storage Directory)`,
    `  INDEX.HTML            Bu CD'nin içerik listesi (tarayıcıda açılır)`,
    `  DICOM/…               ${input.images} DICOM dosyası (${input.studies} çalışma, ${input.series} seri)`,
    input.reportIncluded ? "  RAPOR.TXT             Onaylı rapor metni" : "",
    "  SHA256SUMS.TXT        CD içeriğinin SHA-256 özetleri (sha256sum -c ile doğrulanır)",
    "  SHA256SUMS.TXT.sig    SHA256SUMS.TXT'nin HMAC imzası (varsa; kurum anahtarıyla doğrulanır)",
    "",
    "NASIL AÇILIR",
    "  RadiAnt, Weasis, Horos veya benzeri bir DICOM görüntüleyicide DICOMDIR dosyasını açın.",
    "  Görüntüleyici yazılımı bu CD'ye konmamıştır (lisans ve kurulum kurumun sorumluluğundadır).",
    "  DICOMDIR yapısı PS3.10'a göre üretildi ve yapısal olarak doğrulandı; ticari görüntüleyicilerle",
    "  uyumluluk bu ortamda TEST EDİLMEDİ. Sorun olursa DICOM/ klasöründeki dosyalar tek tek açılabilir.",
    "",
    "SINIRLAR",
    "  - Piksel verisi olduğu gibi taşınır (dönüştürme/sıkıştırma yapılmadı).",
    "  - ISO 9660 kalıbı üretilmedi; bu paket ZIP olarak indirildi, CD/DVD yazma işletim sistemi aracıyla yapılır.",
    "  - CD YALNIZ BU ÇALIŞMAYA ait dosyaları içerir; aynı hastanın diğer çalışmaları eklenmez.",
    "",
    "GİZLİLİK",
    "  Bu CD kimlik verisi içerir. Yalnız hastaya veya yetkili sağlık personeline verin.",
    "  Dışa aktarma işlemi kurum denetim kaydına yazılmıştır.",
    "",
  ];
  if (input.excluded.length > 0) {
    lines.push("CD'YE ALINMAYAN DOSYALAR (bozuk/DICOM olmayan/anahtar eksik)");
    for (const e of input.excluded.slice(0, 50)) lines.push(`  - ${e.name}: ${e.reasons.join(", ")}`);
    if (input.excluded.length > 50) lines.push(`  … ve ${input.excluded.length - 50} dosya daha.`);
    lines.push("");
  }
  return `${lines.filter((l, i) => !(l === "" && lines[i - 1] === "")).join("\r\n")}\r\n`;
}

export interface CdReportText {
  patientName: string;
  patientId: string;
  studyDate: string;
  modality: string;
  findings: string;
  impression: string;
  recommendation: string;
  approvedBy: string;
  approvedAt: string;
}

/** Onaylı rapor metni (düz metin; CD alıcısı için). */
export function buildCdReportText(r: CdReportText): string {
  const lines = [
    "RAPOR (ONAYLI)",
    "==============",
    `Hasta: ${r.patientName || "—"}  ·  Hasta no: ${r.patientId || "—"}`,
    `Tarih: ${formatDicomDate(r.studyDate)}  ·  Modalite: ${r.modality || "—"}`,
    `Onaylayan: ${r.approvedBy || "—"}  ·  Onay: ${r.approvedAt || "—"}`,
    "",
    "BULGULAR",
    r.findings || "—",
    "",
    "SONUÇ",
    r.impression || "—",
    "",
    "ÖNERİ",
    r.recommendation || "—",
    "",
    "Bu metin ATIKVIEWER'dan dışa aktarılmıştır. Görüntüler ve rapor birlikte değerlendirilmelidir.",
    "",
  ];
  return lines.join("\r\n");
}

/** CD'de kullanılacak dosya adları (ASCII, güvenli). */
export const CD_FILES = {
  dicomDir: "DICOMDIR",
  index: "INDEX.HTML",
  readme: "README.TXT",
  report: "RAPOR.TXT",
  sha256: "SHA256SUMS.TXT",
  sha256Sig: "SHA256SUMS.TXT.sig",
} as const;

/**
 * Standart `sha256sum` biçiminde CD içerik özeti manifesti üretir.
 * Yollar sıralanır ve CRLF ile ayrılır (Windows ve Unix araçlarıyla uyumlu).
 */
export function buildCdSha256Manifest(rows: readonly { path: string; sha256: string }[]): string {
  const lines = [...rows]
    .sort((a, b) => a.path.localeCompare(b.path, "en"))
    .map((r) => `${r.sha256.toLowerCase()}  ${r.path}`);
  return lines.length > 0 ? `${lines.join("\r\n")}\r\n` : "";
}

/** ZIP içi yol → güvenli ad (path traversal ve Türkçe karakter sorunu yok). */
export function safeCdEntryName(name: string): string {
  return name
    .replace(/\\/g, "/")
    .split("/")
    .filter((part) => part !== "" && part !== "." && part !== "..")
    .join("/");
}
