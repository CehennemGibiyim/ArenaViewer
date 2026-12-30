/**
 * DICOM SR — TID 1500 (Imaging Measurement Report) ve kodlu ölçümler.
 *
 * Neden gerekli: `dicomSr.buildReportSr` **Basic Text SR** üretir; ölçümler serbest
 * metin olarak gider, PACS/izleyici bunları yeniden işleyemez. TID 1500'de her
 * ölçüm sayısal (NUM) olarak, izleme kimliği ve kodlu bulgu/bölge ile yazılır:
 *
 *   Imaging Measurement Report (126000)          ← kapsayıcı
 *    └─ Imaging Measurements (126010)
 *        └─ Measurement Group (125007)           ← her ölçüm için bir tane
 *            ├─ Tracking Identifier (112039, TEXT)
 *            ├─ Tracking Unique Identifier (112040, UIDREF)
 *            ├─ Finding (121071, CODE)
 *            ├─ Finding Site (363698007, CODE)
 *            ├─ Numeric Value (NUM: değer + birim kodu)
 *            ├─ Referenced Image (121191, IMAGE)
 *            └─ Rapor cümlesi (99ATIKVIEWER, TEXT) ← bağlı cümleler (r-link)
 *
 * Kodlama ilkesi: kod UYDURULMAZ. Standart kod yalnızca kesin bilinen yerlerde
 * (DICOM TID 1500/300 kodları) yazılır; bölge/bulgu kodları çağırandan gelir ve
 * bilinmeyenler `99ATIKVIEWER` özel şemasıyla işaretlenir. Lisanslı RadLex/SNOMED
 * sözlüğü kuruma bırakılmıştır.
 */
import { concat, el, enc, newUid, pad, str, uidEl } from "./dicomWrite";

import { mapCodeObject, type CodeTable } from "./codeMapping";
import { buildCdeBundle, mapCde, type CdeBundle } from "./rsnaCde";

export const SOP_COMPREHENSIVE_SR = "1.2.840.10008.5.1.4.1.1.88.33";

export interface Code {
  value: string;
  scheme: string;
  meaning: string;
}

/** TID 1500/300 standart kodları (DICOM standardı). */
export const CODES = {
  measurementReport: { value: "126000", scheme: "DCM", meaning: "Imaging Measurement Report" },
  imagingMeasurements: { value: "126010", scheme: "DCM", meaning: "Imaging Measurements" },
  measurementGroup: { value: "125007", scheme: "DCM", meaning: "Measurement Group" },
  trackingIdentifier: { value: "112039", scheme: "DCM", meaning: "Tracking Identifier" },
  trackingUid: { value: "112040", scheme: "DCM", meaning: "Tracking Unique Identifier" },
  finding: { value: "121071", scheme: "DCM", meaning: "Finding" },
  findingSite: { value: "363698007", scheme: "SCT", meaning: "Finding Site" },
  referencedImage: { value: "121191", scheme: "DCM", meaning: "Referenced Image" },
} as const;

/** Ölçüm türü kodları (NUM öğesinin kavram adı). */
export const QUANTITY = {
  length: { value: "410668003", scheme: "SCT", meaning: "Length" },
  volume: { value: "G-D705", scheme: "SRT", meaning: "Volume" },
  mean: { value: "112022", scheme: "DCM", meaning: "Mean" },
  max: { value: "56816-2", scheme: "LN", meaning: "Maximum" },
  suvMax: { value: "126105", scheme: "DCM", meaning: "SUV max" },
} as const satisfies Record<string, Code>;
export type QuantityId = keyof typeof QUANTITY;

/** Birim kodu eşlemesi (UCUM). */
export const UNITS: Record<string, Code> = {
  mm: { value: "mm", scheme: "UCUM", meaning: "millimeter" },
  cm: { value: "cm", scheme: "UCUM", meaning: "centimeter" },
  mm2: { value: "mm2", scheme: "UCUM", meaning: "square millimeter" },
  mm3: { value: "mm3", scheme: "UCUM", meaning: "cubic millimeter" },
  cm3: { value: "cm3", scheme: "UCUM", meaning: "cubic centimeter" },
  hu: { value: "[hnsf'U]", scheme: "UCUM", meaning: "Hounsfield unit" },
  suv: { value: "{SUVbw}", scheme: "UCUM", meaning: "SUV body weight" },
  pct: { value: "%", scheme: "UCUM", meaning: "percent" },
};

const ATIK = "99ATIKVIEWER";
export const atikCode = (value: string, meaning: string): Code => ({ value, scheme: ATIK, meaning });

/**
 * Hazır bölge kodları. Yalnızca yaygın SNOMED CT kavramları; başka bölgeler için
 * `atikCode()` ile özel kod üretilir (uydurma SNOMED kodu yazılmaz).
 */
export const SITES: Record<string, Code> = {
  akciger: { value: "39607008", scheme: "SCT", meaning: "Lung" },
  beyin: { value: "12738006", scheme: "SCT", meaning: "Brain" },
  karaciger: { value: "10200004", scheme: "SCT", meaning: "Liver" },
};

export interface Measurement {
  /** Bu ölçümün ait olduğu rapor cümleleri (r-link); Measurement Group altında TEXT öğesi olarak yazılır. */
  sentences?: string[];
  /** 0 tabanlı kesit indeksi — DICOM'a yazılmaz; cümle–ölçüm birleştirme anahtarıdır. */
  slice?: number;
  /** Kararlı izleme kimliği (ör. "NOD-1") */
  trackingId: string;
  /** İzleme UID'si; verilmezse üretilir */
  trackingUid?: string;
  value: number;
  /** Birim anahtarı (`UNITS`) veya UCUM kodu */
  unit: string;
  quantity: Code;
  finding: Code;
  site?: Code;
  image?: { seriesUid: string; sopClassUid: string; sopUid: string };
}

/**
 * Rapor cümlesi öğesinin kavram adı. Standart bir "rapor cümlesi" kavram kodu
 * bilinmediğinden **uydurma standart kod yazılmaz**: kurumlara açık özel şema
 * (99ATIKVIEWER) kullanılır; özel kodu bilmeyen izleyiciler öğeyi atlar, sayısal
 * ölçüm ağacı bozulmaz.
 */
export const REPORT_SENTENCE_CODE: Code = { value: "REPORT_SENTENCE", scheme: "99ATIKVIEWER", meaning: "Rapor cümlesi" };

/**
 * Ölçümsüz bulgu grubu konteyneri kavramı (özel şema). Sayısal ölçümü olmayan
 * bulgunun cümleleri Measurement Group (125007) içine **sokulmaz** — içinde
 * NUM olmayan grup uydurulmaz; ayrı özel-şema konteynerde yazılır, bilmeyen
 * izleyici bu bölümü atlar ve ölçüm ağacı bozulmaz.
 */
export const FINDING_GROUP_CODE: Code = { value: "FINDINGS_WITHOUT_MEASUREMENT", scheme: "99ATIKVIEWER", meaning: "Ölçümsüz bulgular" };

/** Sayısal ölçümü olmayan bulgunun SR girdisi (r-link devamı). */
export interface SrFindingGroup {
  /** Bulgu kimliği (izleme kimliği olarak yazılır) */
  findingId: string;
  /** Bulgu etiketi (kavram adı buradan türetilir) */
  label: string;
  /** Bulguya bağlı rapor cümleleri */
  sentences: string[];
  /** Kesit biliniyorsa görüntü başvurusu (SOP) */
  image?: { seriesUid: string; sopClassUid: string; sopUid: string };
}

/** Bulgu etiketinden kararlı kavram kodu türetir (özel şema; standart kod uydurulmaz). */
export function findingCodeOf(label: string): Code {
  const meaning = (label ?? "").trim().slice(0, 64) || "Bulgu";
  const value = meaning
    .toLocaleUpperCase("tr-TR")
    .replace(/[^\p{L}\p{N}]+/gu, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 32) || "FINDING";
  return { value, scheme: "99ATIKVIEWER", meaning };
}
/** Ölçüm grubu başına yazılan cümle tavanı ve cümle uzunluk sınırı (UT güvenliği). */
export const SR_SENTENCES_MAX = 8;
export const SR_SENTENCE_MAX_CHARS = 512;

/** Cümle listesini SR'ye yazılabilir biçime indirger: kırp, tekilleştir, tavanla. */
export function sanitizeSrSentences(raw?: readonly string[] | null): string[] {
  if (!raw) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const r of raw) {
    if (out.length >= SR_SENTENCES_MAX) break;
    const t = String(r ?? "").replace(/\s+/g, " ").trim().slice(0, SR_SENTENCE_MAX_CHARS);
    if (!t || seen.has(t)) continue;
    seen.add(t);
    out.push(t);
  }
  return out;
}

export interface Sr1500Input {
  patientName: string; patientId: string; patientSex: string; patientAge?: string;
  studyUid: string; studyDate: string; institution: string; studyModality?: string;
  title?: string;
  measurements: Measurement[];
  /** Sayısal ölçümü olmayan ve cümlesi bağlı bulgular (r-link); verilmezse bölüm yazılmaz. */
  findingGroups?: SrFindingGroup[];
  approvedBy?: string; doctorTitle?: string; approvedAt?: string | null;
  /**
   * Kurumun lisanslı RadLex/SNOMED CT eşleme tablosu (`src/lib/codeMapping.ts`).
   * Verilirse yalnız `99ATIKVIEWER` özel kodları eşlenir; standart kodlar korunur.
   */
  codeTable?: CodeTable | null;
  /**
   * RSNA CDE paketi (`src/lib/rsnaCde.ts`). Kurum tablosu bir kodu çözemediyse
   * son şans olarak CDE eşlemesi denenir; ikisi de yoksa kod `99ATIKVIEWER`
   * olarak **aynen** yazılır. Verilmezse çekirdek paket kullanılmaz (davranış
   * eskisiyle aynı kalır) — çağıran açıkça istemeli.
   */
  cdeBundle?: CdeBundle | null;
}

// ── DICOM yazım yardımcıları (dicomSr ile aynı desen) ──
interface E { t: number; b: Uint8Array }
const tag = (g: number, e: number) => ((g << 16) | e) >>> 0;
const S = (g: number, e: number, vr: string, v: string): E => ({ t: tag(g, e), b: vr === "UI" ? uidEl(g, e, v) : str(g, e, vr, v) });
const UT = (g: number, e: number, v: string): E => ({ t: tag(g, e), b: el(g, e, "UT", pad(enc.encode(v), 0x20)) });
const SQ = (g: number, e: number, items: Uint8Array[][]): E => {
  const parts: Uint8Array[] = [];
  for (const it of items) {
    const body = concat(it);
    const h = new Uint8Array(8);
    const dv = new DataView(h.buffer);
    dv.setUint16(0, 0xfffe, true); dv.setUint16(2, 0xe000, true); dv.setUint32(4, body.length, true);
    parts.push(h, body);
  }
  return { t: tag(g, e), b: el(g, e, "SQ", concat(parts)) };
};
const item = (...els: E[]): Uint8Array[] => els.slice().sort((a, b) => a.t - b.t).map((x) => x.b);
/**
 * Tek içerik öğesi (content item) üretir: `(0040,A730)` içine **tek** item olarak
 * girer ve **Concept Name (0040,A043) DICOM'da ilk öğe olmak zorundadır**
 * (PS3.3 C.17.3.2.1: ConceptName, ilk attribute'dur; ValueType, ConceptName'den
 * sonra gelir).
 *
 * DÜZELTİLEN KUSUR: eski `SQe` tüm alt içerik öğelerini `item(...)` ile **tek
 * bir item'a düzleştiriyordu**. Sonuç: bir ölçüm grubunda 5 adet (0040,A010) ve
 * 5 adet (0040,A040) **yinelenen** attribute, sırası da etikete göre
 * karışmış (A010 → A040 → A043) hâlde yazılıyordu. DICOM SR'de her content item
 * ayrı bir item'dır ve ConceptName ilk gelir; düzleştirilmiş yapı izleyicide
 * ölçüm grubu olarak **açılamaz**.
 */
const contentItem = (els: E[]): Uint8Array[] => {
  // DICOM SR: ConceptName (0040,A043) **ilk** attribute olmalı (PS3.3 C.17.3.2.1).
  // `item()` etikete göre sıralar ve A040 < A043 olduğu için ConceptName ikinci
  // sıraya düşüyordu; bu yüzden önce ConceptName, sonra kalanlar (kendi içinde
  // etiket sırasıyla) yazılır.
  const cn = els.filter((x) => x.t === tag(0x0040, 0xa043));
  const rest = els.filter((x) => x.t !== tag(0x0040, 0xa043));
  return [...cn.map((x) => x.b), ...item(...rest)];
};
const build = (els: E[]): Uint8Array => concat(els.slice().sort((a, b) => a.t - b.t).map((x) => x.b));

const codeItem = (c: Code): Uint8Array[] =>
  item(S(0x0008, 0x0100, "SH", c.value), S(0x0008, 0x0102, "SH", c.scheme), S(0x0008, 0x0104, "LO", c.meaning));
const conceptName = (c: Code): E => SQ(0x0040, 0xa043, [codeItem(c)]);

const pn = (name: string) => (name || "").trim().replace(/\s+/g, "^").slice(0, 60);
const digits = (s: string) => (s || "").replace(/\D/g, "");
const dicomDate = (s: string, fallback = new Date()) => { const d = digits(s).slice(0, 8); return d.length === 8 ? d : fallback.toISOString().slice(0, 10).replace(/-/g, ""); };
const nowTM = (d = new Date()) => d.toISOString().slice(11, 19).replace(/:/g, "");
const nowDA = (d = new Date()) => d.toISOString().slice(0, 10).replace(/-/g, "");

/** Sayısal değeri DS (≤16 karakter) biçimine getirir. */
export function dsValue(v: number): string {
  if (!Number.isFinite(v)) return "0";
  let s = Math.abs(v) >= 1 ? v.toFixed(3).replace(/\.?0+$/, "") : v.toPrecision(5);
  if (s.includes("e")) s = v.toFixed(6).replace(/\.?0+$/, "");
  return s.slice(0, 16);
}

/** Birim anahtarını koda çevirir; bilinmeyen anahtar UCUM kodu olarak geçer. */
export function unitCode(unit: string): Code {
  const k = (unit || "").trim();
  return UNITS[k] ?? { value: k || "1", scheme: "UCUM", meaning: k || "no units" };
}

/** Ölçümleri doğrular; geçersizleri nedeniyle ayırır (gönderim öncesi gösterilir). */
export function validateMeasurements(ms: Measurement[]): { ok: Measurement[]; rejected: { index: number; reason: string }[] } {
  const ok: Measurement[] = [];
  const rejected: { index: number; reason: string }[] = [];
  ms.forEach((m, index) => {
    if (!m.trackingId?.trim()) { rejected.push({ index, reason: "İzleme kimliği boş" }); return; }
    if (!Number.isFinite(m.value)) { rejected.push({ index, reason: "Değer sayısal değil" }); return; }
    if (!m.unit?.trim()) { rejected.push({ index, reason: "Birim yok" }); return; }
    if (!m.finding?.value || !m.finding?.scheme) { rejected.push({ index, reason: "Bulgu kodu yok" }); return; }
    ok.push(m);
  });
  return { ok, rejected };
}

/**
 * TID 300 ölçüm grubunun içerik öğesi: (0040,A010) CONTAINS + 125007 konteyneri.
 * Export edilir; testler ve SR incelemesi aynı üreticiyi kullanır.
 */
export function measurementGroupItem(m: Measurement, codeTable?: CodeTable | null, cdeBundle?: CdeBundle | null): Uint8Array[] {
  const unit = unitCode(m.unit);
  // Kod sırası: kurum tablosu → RSNA CDE → özel 99ATIKVIEWER (uydurma yok).
  const resolve = (c: Code): Code => {
    const byTable = mapCodeObject(c, codeTable).code;
    if (byTable.scheme !== ATIK) return byTable;
    if (!cdeBundle) return byTable;
    return mapCde(c.meaning, byTable, cdeBundle).code;
  };
  const finding = resolve(m.finding);
  const site = m.site ? resolve(m.site) : undefined;
  const quantity = resolve(m.quantity);
  /**
   * Her içerik öğesi **kendi item'ında**: ConceptName ilk, sonra ValueType ve
   * değer. (Eski sürüm hepsini tek item'a düzleştiriyordu — bkz. `contentItem`.)
   */
  const children: Uint8Array[][] = [
    // İzleme kimliği (TEXT)
    contentItem([conceptName(CODES.trackingIdentifier), S(0x0040, 0xa040, "CS", "TEXT"), S(0x0040, 0xa160, "UT", m.trackingId.slice(0, 64))]),
    // İzleme UID'si (UIDREF)
    contentItem([conceptName(CODES.trackingUid), S(0x0040, 0xa040, "CS", "UIDREF"), S(0x0040, 0xa124, "UI", m.trackingUid ?? newUid())]),
    // Bulgu (CODE)
    contentItem([conceptName(CODES.finding), S(0x0040, 0xa040, "CS", "CODE"), SQ(0x0040, 0xa168, [codeItem(finding)])]),
  ];
  if (site) {
    children.push(contentItem([conceptName(CODES.findingSite), S(0x0040, 0xa040, "CS", "CODE"), SQ(0x0040, 0xa168, [codeItem(site)])]));
  }
  // Sayısal değer (NUM): Measured Value Sequence (0040,A300) + birim
  children.push(contentItem([
    conceptName(quantity), S(0x0040, 0xa040, "CS", "NUM"),
    SQ(0x0040, 0xa300, [item(S(0x0040, 0xa30a, "DS", dsValue(m.value)), SQ(0x0040, 0x08ea, [codeItem(unit)]))]),
  ]));
  if (m.image) {
    children.push(contentItem([
      conceptName(CODES.referencedImage), S(0x0040, 0xa040, "CS", "IMAGE"),
      SQ(0x0008, 0x1199, [item(S(0x0008, 0x1150, "UI", m.image.sopClassUid), S(0x0008, 0x1155, "UI", m.image.sopUid))]),
    ]));
  }
  // r-link: bu ölçüme bağlı rapor cümleleri (TEXT). Konteyner çocukları bu
  // kurucuda CONTAINS ilişkisiyle yazılır (diğer öğeler gibi); kavram kodu
  // özel şemadandır, standart kod uydurulmaz.
  for (const sentence of sanitizeSrSentences(m.sentences)) {
    children.push(contentItem([
      conceptName(REPORT_SENTENCE_CODE), S(0x0040, 0xa040, "CS", "TEXT"), S(0x0040, 0xa160, "UT", sentence),
    ]));
  }
  // Ölçüm grubu: CONTAINER + içerik öğeleri. ConceptName **ilk** (contentItem).
  return contentItem([
    conceptName(CODES.measurementGroup),
    S(0x0040, 0xa040, "CS", "CONTAINER"),
    S(0x0040, 0xa050, "CS", "SEPARATE"),
    S(0x0040, 0xa491, "CS", "COMPLETE"),
    SQ(0x0040, 0xa730, children),
  ]);
}

/**
 * Ölçümsüz bulgu grubu öğesi: kavram adı bulgunun kendi kodu, çocukları
 * izleme kimliği + varsa görüntü başvurusu + bağlı cümleler. **NUM yoktur**
 * (ölçüm uydurulmaz). Testler ve kök belge aynı üreticiyi kullanır.
 */
export function findingGroupItem(g: SrFindingGroup): Uint8Array[] {
  const children: Uint8Array[][] = [
    contentItem([conceptName(CODES.trackingIdentifier), S(0x0040, 0xa040, "CS", "TEXT"), S(0x0040, 0xa160, "UT", g.findingId.slice(0, 64))]),
  ];
  if (g.image) {
    children.push(contentItem([
      conceptName(CODES.referencedImage), S(0x0040, 0xa040, "CS", "IMAGE"),
      SQ(0x0008, 0x1199, [item(S(0x0008, 0x1150, "UI", g.image.sopClassUid), S(0x0008, 0x1155, "UI", g.image.sopUid))]),
    ]));
  }
  for (const sentence of sanitizeSrSentences(g.sentences)) {
    children.push(contentItem([
      conceptName(REPORT_SENTENCE_CODE), S(0x0040, 0xa040, "CS", "TEXT"), S(0x0040, 0xa160, "UT", sentence),
    ]));
  }
  return contentItem([
    conceptName(findingCodeOf(g.label)),
    S(0x0040, 0xa040, "CS", "CONTAINER"),
    S(0x0040, 0xa050, "CS", "SEPARATE"),
    S(0x0040, 0xa491, "CS", "COMPLETE"),
    SQ(0x0040, 0xa730, children),
  ]);
}

function wrap(sopClass: string, sopUid: string, body: Uint8Array): Uint8Array {
  const meta = concat([
    el(0x0002, 0x0001, "OB", new Uint8Array([0, 1])),
    uidEl(0x0002, 0x0002, sopClass), uidEl(0x0002, 0x0003, sopUid),
    uidEl(0x0002, 0x0010, "1.2.840.10008.1.2.1"), uidEl(0x0002, 0x0012, newUid()), str(0x0002, 0x0013, "SH", "ATIKVIEWER"),
  ]);
  const glen = new Uint8Array(4);
  new DataView(glen.buffer).setUint32(0, meta.length, true);
  return concat([new Uint8Array(128), enc.encode("DICM"), el(0x0002, 0x0000, "UL", glen), meta, body]);
}

/**
 * Ölçüm raporu → DICOM Comprehensive SR (TID 1500).
 * `measurements` boşsa boş kapsayıcı yazılmaz: çağıran doğrulamalıdır.
 */
export function buildMeasurementReportSr(input: Sr1500Input): Uint8Array {
  const sop = newUid();
  const now = new Date();
  const groups = input.measurements.map((m) => measurementGroupItem(m, input.codeTable, input.cdeBundle));
  const findingGroups = (input.findingGroups ?? []).map((g) => findingGroupItem(g));
  const els: E[] = [
    S(0x0008, 0x0005, "CS", "ISO_IR 192"),
    S(0x0008, 0x0016, "UI", SOP_COMPREHENSIVE_SR), S(0x0008, 0x0018, "UI", sop),
    S(0x0008, 0x0020, "DA", dicomDate(input.studyDate, now)), S(0x0008, 0x0023, "DA", nowDA(now)),
    S(0x0008, 0x0030, "TM", "000000"), S(0x0008, 0x0033, "TM", nowTM(now)),
    S(0x0008, 0x0060, "CS", "SR"), S(0x0008, 0x0070, "LO", "AtikViewer"),
    S(0x0008, 0x0080, "LO", (input.institution || "").slice(0, 60)),
    S(0x0008, 0x103e, "LO", input.title?.slice(0, 64) || "Yapılandırılmış ölçümler (TID 1500)"),
    S(0x0010, 0x0010, "PN", pn(input.patientName)), S(0x0010, 0x0020, "LO", (input.patientId || "").slice(0, 60)),
    S(0x0010, 0x0040, "CS", /^[MFO]$/.test(input.patientSex) ? input.patientSex : ""),
    S(0x0018, 0x1020, "LO", "AtikViewer"),
    S(0x0020, 0x000d, "UI", input.studyUid), S(0x0020, 0x000e, "UI", newUid()),
    S(0x0020, 0x0010, "SH", "1"), S(0x0020, 0x0011, "IS", "950"), S(0x0020, 0x0013, "IS", "1"),
    // Kapsayıcı: Imaging Measurement Report (126000)
    S(0x0040, 0xa040, "CS", "CONTAINER"),
    conceptName(CODES.measurementReport),
    S(0x0040, 0xa050, "CS", "SEPARATE"),
    S(0x0040, 0xa491, "CS", "COMPLETE"),
    S(0x0040, 0xa493, "CS", input.approvedAt && input.approvedBy ? "VERIFIED" : "UNVERIFIED"),
    SQ(0x0040, 0xa730, [
      // TID 1500 Measurements konteyneri: ConceptName ilk, ölçüm grupları içeride.
      contentItem([
        conceptName(CODES.imagingMeasurements),
        S(0x0040, 0xa040, "CS", "CONTAINER"),
        S(0x0040, 0xa050, "CS", "SEPARATE"),
        S(0x0040, 0xa491, "CS", "COMPLETE"),
        SQ(0x0040, 0xa730, groups),
      ]),
      // Ölçümsüz bulgular (r-link): yalnız bulgu grubu varsa yazılır.
      ...(findingGroups.length ? [contentItem([
        conceptName(FINDING_GROUP_CODE),
        S(0x0040, 0xa040, "CS", "CONTAINER"),
        S(0x0040, 0xa050, "CS", "SEPARATE"),
        S(0x0040, 0xa491, "CS", "COMPLETE"),
        SQ(0x0040, 0xa730, findingGroups),
      ])] : []),
    ]),
  ];
  if (input.approvedAt && input.approvedBy) {
    const dt = digits(String(input.approvedAt).replace(/\.\d+/, "")).slice(0, 14).padEnd(14, "0");
    const w = (input.approvedBy || "").trim().split(/\s+/).filter(Boolean);
    const doctor = w.length ? `${w[w.length - 1]}^${w.slice(0, -1).join(" ")}^^${(input.doctorTitle || "").trim()}` : "";
    els.push(SQ(0x0040, 0xa073, [item(
      S(0x0040, 0xa027, "LO", (input.institution || "AtikViewer").slice(0, 60)),
      S(0x0040, 0xa030, "DT", dt),
      S(0x0040, 0xa075, "PN", doctor.slice(0, 60)),
    )]));
  }
  return wrap(SOP_COMPREHENSIVE_SR, sop, build(els));
}

/** SR metninde geçen kodları (denetim/rapor için) listeler. */
export function codeSummary(ms: Measurement[]): string[] {
  return ms.map((m) => `${m.trackingId}: ${m.finding.scheme}/${m.finding.value} (${m.finding.meaning}) · ${m.quantity.meaning} ${dsValue(m.value)} ${unitCode(m.unit).value}`);
}
