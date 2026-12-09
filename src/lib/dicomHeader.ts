/**
 * DICOMDIR / hasta CD'si için **başlık anahtarları okuyucu** (w-export).
 *
 * Neden: sunucuda saklanan DICOM dosyalarından CD ağacı ve `DICOMDIR`
 * (PS3.10 Media Storage Directory) üretmek için hasta/çalışma/seri/görüntü
 * anahtarları gerekir. Tam bir görüntü çözücü (piksel) gerekmez; bu okuyucu
 * yalnız kimlik ve sıralama etiketlerini alır ve **piksel verisinde durur**.
 *
 * Dürüst sınırlar:
 *  - Yalnız küçük uçlu (implicit/explicit) ve büyük uçlu explicit transfer
 *    sözdizimleri ile sıkıştırılmış (deflated, 1.2.840.10008.1.2.1.99) veri
 *    desteklenir; kapsüllenmiş (JPEG/JPEG2000/RLE) veride başlık yine okunur,
 *    çünkü anahtarlar kapsülleme başlığından önce gelir.
 *  - Tanımsız uzunluklu dizilerin (SQ) içine girilmez; anahtarlar zaten diziden
 *    önce yer alır. Beklenmedik yapıda okuma **dürüstçe** durur ve uyarı üretir.
 *  - Metin kodlaması için SpecificCharacterSet sınırlı yorumlanır (UTF-8,
 *    ISO_IR 100/192); diğer kodlamalarda baytlar latin-1 gibi okunur.
 *  - Bu okuyucu **doğrulama aracı değildir**: bozuk bir dosya "geçerli DICOM"
 *    diye işaretlenmez; eksik zorunlu UID'ler `cdProblems` ile dışlanır.
 */

import { inflateSync } from "fflate";

export interface DicomKeys {
  /** Dosya DICOM gibi görünüyor mu (part-10 ya da tanınan VR yapısı). */
  isDicom: boolean;
  /** 128 bayt önsöz + "DICM" var mı. */
  part10: boolean;
  transferSyntaxUid: string;
  patientName: string;
  patientId: string;
  patientBirthDate: string;
  patientSex: string;
  studyInstanceUid: string;
  studyDate: string;
  studyTime: string;
  studyId: string;
  accessionNumber: string;
  studyDescription: string;
  seriesInstanceUid: string;
  seriesNumber: string;
  seriesDescription: string;
  modality: string;
  sopClassUid: string;
  sopInstanceUid: string;
  instanceNumber: string;
  /** Okuma sırasında karşılaşılan yapısal uyarılar (dürüstlük). */
  warnings: string[];
}

export type DicomKeyField = Exclude<keyof DicomKeys, "isDicom" | "part10" | "transferSyntaxUid" | "warnings">;

export const DICOMDIR_SOP_CLASS_UID = "1.2.840.10008.1.3.10";
export const EXPLICIT_VR_LE = "1.2.840.10008.1.2.1";
export const DEFLATED_EXPLICIT_VR_LE = "1.2.840.10008.1.2.1.99";

/** Etiket → anahtar alanı eşlemesi (yalnız CD/DICOMDIR için gerekenler). */
export const KEY_TAGS: Record<string, DicomKeyField> = {
  "00080016": "sopClassUid",
  "00080018": "sopInstanceUid",
  "00080020": "studyDate",
  "00080030": "studyTime",
  "00080050": "accessionNumber",
  "00080060": "modality",
  "00081030": "studyDescription",
  "0008103e": "seriesDescription",
  "00100010": "patientName",
  "00100020": "patientId",
  "00100030": "patientBirthDate",
  "00100040": "patientSex",
  "0020000d": "studyInstanceUid",
  "0020000e": "seriesInstanceUid",
  "00200010": "studyId",
  "00200011": "seriesNumber",
  "00200013": "instanceNumber",
};

/** DICOMDIR IMAGE kaydı için **zorunlu** anahtarlar. */
export const REQUIRED_CD_KEYS: readonly DicomKeyField[] = [
  "patientId", "studyInstanceUid", "seriesInstanceUid", "sopClassUid", "sopInstanceUid",
];

const LONG_VRS = new Set(["OB", "OW", "OF", "SQ", "UT", "UN", "OD", "OL", "OV", "UC", "UR", "SV", "UV"]);
const KNOWN_VRS = new Set([
  "AE", "AS", "AT", "CS", "DA", "DS", "DT", "FL", "FD", "IS", "LO", "LT", "OB", "OD", "OF", "OL",
  "OV", "OW", "PN", "SH", "SL", "SQ", "SS", "ST", "SV", "TM", "UC", "UI", "UL", "UN", "UR", "US",
  "UT", "UV",
]);
const PIXEL_DATA = 0x7fe00010;
const MAX_ELEMENTS = 20_000;
const MAX_VALUE_BYTES = 1_024;

export const emptyKeys = (): DicomKeys => ({
  isDicom: false,
  part10: false,
  transferSyntaxUid: "",
  patientName: "", patientId: "", patientBirthDate: "", patientSex: "",
  studyInstanceUid: "", studyDate: "", studyTime: "", studyId: "", accessionNumber: "", studyDescription: "",
  seriesInstanceUid: "", seriesNumber: "", seriesDescription: "", modality: "",
  sopClassUid: "", sopInstanceUid: "", instanceNumber: "",
  warnings: [],
});

function decodeText(bytes: Uint8Array, charset: string): string {
  let label = "iso-8859-1";
  if (/ISO_IR 192|UTF-8/i.test(charset)) label = "utf-8";
  else if (/ISO_IR 100|ISO 2022 IR 100/i.test(charset)) label = "iso-8859-9";
  let s: string;
  try {
    s = new TextDecoder(label).decode(bytes);
  } catch {
    s = new TextDecoder("iso-8859-1").decode(bytes);
  }
  return s.replace(/\0+$/g, "").replace(/\s+$/g, "").replace(/^\s+/g, "");
}

interface Cursor {
  elements: number;
  charset: string;
  /** Piksel verisi görüldüyse okuma bilinçli olarak durdu. */
  stoppedAtPixels: boolean;
}

/** Etiketleri okur; `undefined` dönerse yapı tanınmadı (çağıran uyarı yazar). */
function walk(
  bytes: Uint8Array,
  start: number,
  end: number,
  explicitVR: boolean,
  littleEndian: boolean,
  out: DicomKeys,
  cur: Cursor,
): boolean {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let pos = start;
  while (pos + 8 <= end) {
    if (cur.elements++ > MAX_ELEMENTS) {
      out.warnings.push("Etiket sayısı sınırı aşıldı; okuma durduruldu.");
      return true;
    }
    const group = littleEndian ? dv.getUint16(pos, true) : dv.getUint16(pos, false);
    const elem = littleEndian ? dv.getUint16(pos + 2, true) : dv.getUint16(pos + 2, false);
    if (group === 0xfffe) return true; // öğe/sıra sınırlayıcı: veri kümesi bitti
    const tag = (group << 16) | elem;
    if (tag === PIXEL_DATA) {
      cur.stoppedAtPixels = true;
      return true;
    }

    let vr = "";
    let length: number;
    let header: number;
    if (explicitVR) {
      const a = bytes[pos + 4] ?? 0;
      const b = bytes[pos + 5] ?? 0;
      vr = String.fromCharCode(a, b);
      if (!KNOWN_VRS.has(vr)) {
        out.warnings.push(`Bilinmeyen VR (${vr}) etiket ${hex(tag)}; okuma durduruldu.`);
        return true;
      }
      if (LONG_VRS.has(vr)) {
        length = dv.getUint32(pos + 8, littleEndian);
        header = 12;
      } else {
        length = littleEndian ? dv.getUint16(pos + 6, true) : dv.getUint16(pos + 6, false);
        header = 8;
      }
    } else {
      length = littleEndian ? dv.getUint32(pos + 4, true) : dv.getUint32(pos + 4, false);
      header = 8;
    }

    if (length === 0xffffffff) {
      // Tanımsız uzunluk: dizilerin içine girilmez.
      out.warnings.push(`Tanımsız uzunluklu öğe ${hex(tag)}; dizi içine girilmedi.`);
      return true;
    }
    const valueStart = pos + header;
    if (valueStart + length > end) {
      out.warnings.push(`Öğe ${hex(tag)} dosya sınırını aşıyor; okuma durduruldu.`);
      return true;
    }

    if (group === 0x0008 && elem === 0x0005) cur.charset = decodeText(bytes.subarray(valueStart, valueStart + Math.min(length, 64)), "");

    const field = KEY_TAGS[hex(tag)];
    if (field) {
      const n = Math.min(length, MAX_VALUE_BYTES);
      const value = decodeText(bytes.subarray(valueStart, valueStart + n), cur.charset);
      // İlk değer kazanır (aynı etiket yinelenirse sessizce ezilmez).
      if (!out[field]) out[field] = value;
    }

    pos = valueStart + length;
  }
  return true;
}

const hex = (tag: number) => tag.toString(16).padStart(8, "0");

/** Baytlardan CD/DICOMDIR anahtarlarını okur; bozuk/ DICOM olmayan veride `isDicom=false`. */
export function readDicomKeys(input: Uint8Array | ArrayBuffer): DicomKeys {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  const out = emptyKeys();
  if (bytes.length < 8) {
    out.warnings.push("Dosya DICOM başlığı için çok küçük.");
    return out;
  }
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const cur: Cursor = { elements: 0, charset: "", stoppedAtPixels: false };

  let datasetStart = 0;
  let data: Uint8Array = bytes;
  if (bytes.length >= 132 && bytes[128] === 0x44 && bytes[129] === 0x49 && bytes[130] === 0x43 && bytes[131] === 0x4d) {
    out.part10 = true;
    out.isDicom = true;
    // Dosya meta bilgisi her zaman explicit VR küçük uçludur.
    const meta = emptyKeys();
    const metaCur: Cursor = { elements: 0, charset: "", stoppedAtPixels: false };
    walk(bytes, 132, bytes.length, true, true, meta, metaCur);
    let pos = 132;
    while (pos + 8 <= bytes.length) {
      const group = dv.getUint16(pos, true);
      if (group !== 0x0002) break;
      const elem = dv.getUint16(pos + 2, true);
      const vr = String.fromCharCode(bytes[pos + 4] ?? 0, bytes[pos + 5] ?? 0);
      const long = LONG_VRS.has(vr);
      const len = long ? dv.getUint32(pos + 8, true) : dv.getUint16(pos + 6, true);
      const header = long ? 12 : 8;
      if (group === 0x0002 && elem === 0x0010) {
        out.transferSyntaxUid = decodeText(bytes.subarray(pos + header, pos + header + Math.min(len, 64)), "");
      }
      pos += header + len;
      if (len === 0xffffffff) break;
    }
    datasetStart = pos;
    // Sıkıştırılmış (deflated) veri kümesi: aç ve yeniden çöz.
    if (out.transferSyntaxUid === DEFLATED_EXPLICIT_VR_LE) {
      try {
        data = inflateSync(bytes.subarray(datasetStart));
        datasetStart = 0;
        out.warnings.push("Sıkıştırılmış (deflated) veri kümesi açıldı.");
      } catch {
        out.warnings.push("Sıkıştırılmış veri kümesi açılamadı; anahtarlar dosya meta bilgisinden okunamadı.");
        return out;
      }
    }
  } else {
    // Part-10 olmayan ham veri kümesi: VR yapısından explicit/implicit tahmin edilir.
    const vrBytes = `${String.fromCharCode(bytes[4] ?? 0)}${String.fromCharCode(bytes[5] ?? 0)}`;
    if (!KNOWN_VRS.has(vrBytes)) {
      out.warnings.push("DICM öneki yok ve VR yapısı tanınmadı; DICOM olmayan dosya.");
      return out;
    }
    out.isDicom = true;
    out.warnings.push("Dosya part-10 değil (önsöz/DICM yok); anahtarlar ham veri kümesinden okundu.");
  }

  if (!out.transferSyntaxUid) out.transferSyntaxUid = EXPLICIT_VR_LE;
  const implicit = out.transferSyntaxUid === "1.2.840.10008.1.2";
  const bigEndian = out.transferSyntaxUid === "1.2.840.10008.1.2.2";
  const explicitVR = !implicit;
  walk(data, datasetStart, data.length, explicitVR, !bigEndian, out, cur);

  if (!cur.stoppedAtPixels && !out.warnings.some((w) => w.includes("piksel"))) {
    // Piksel verisi görülmediyse bu bir görüntü dosyası olmayabilir (SR/PR gibi).
    out.warnings.push("Piksel verisi (7FE0,0010) görülmedi; nesne görüntü dışı olabilir.");
  }
  return out;
}

/** DICOMDIR'a giremeyecek dosya için **neden** (boş dizi = uygun). */
export function cdKeyProblems(keys: DicomKeys): string[] {
  const problems: string[] = [];
  if (!keys.isDicom) problems.push("DICOM değil");
  for (const f of REQUIRED_CD_KEYS) {
    if (!keys[f]) problems.push(`${f} eksik`);
  }
  return problems;
}
