/**
 * Sentetik RDSR (X-Ray Radiation Dose SR) üreteci — testler için.
 *
 * Neden ortak dosya: aynı baytlar hem saf ayrıştırma testinde (`tests/dose.test.ts`)
 * hem de PACS entegrasyon testinde (`tests/dose-pacs.integration.ts`) gerekiyor.
 * Kopyalanınca biri güncellenmeden diğeri yeşil kalır — bu yüzden tek kaynak.
 *
 * Üretilen belge: TID 10001, işlem «Batın BT», tek ışınlama olayı
 * (protokol «Batın portal venöz», CTDIvol 18,4 mGy, DLP 910 mGy·cm),
 * karakter kümesi ISO_IR 192 (UTF-8). Doğrulama değerleri bu sabitlerdir.
 */
import { concat, el, enc, newUid, str, uidEl } from "../src/lib/dicomWrite";
import { DOSE_CODES, SOP_RADIATION_DOSE_SR } from "../src/lib/dose";

/** Sentetik RDSR'nin sabit içeriği (testler bu değerleri doğrular). */
export const RDSR_SAMPLE = {
  procedure: "Batın BT",
  protocol: "Batın portal venöz",
  ctdiVol: 18.4,
  dlp: 910,
  templateId: "10001",
} as const;

const tag = (g: number, e: number) => ((g << 16) | e) >>> 0;
interface E { t: number; b: Uint8Array }
const S = (g: number, e: number, vr: string, v: string): E => ({ t: tag(g, e), b: vr === "UI" ? uidEl(g, e, v) : str(g, e, vr, v) });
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
const concept = (c: { value: string; scheme: string; meaning: string }): E =>
  SQ(0x0040, 0xa043, [item(S(0x0008, 0x0100, "SH", c.value), S(0x0008, 0x0102, "SH", c.scheme), S(0x0008, 0x0104, "LO", c.meaning))]);
const numItem = (meaning: string, value: number, unit: string, c = "99TEST"): Uint8Array[] =>
  item(
    S(0x0040, 0xa010, "CS", "CONTAINS"), S(0x0040, 0xa040, "CS", "NUM"),
    SQ(0x0040, 0xa300, [item(S(0x0040, 0xa30a, "DS", String(value)), SQ(0x0040, 0x08ea, [item(S(0x0008, 0x0100, "SH", unit), S(0x0008, 0x0102, "SH", "UCUM"), S(0x0008, 0x0104, "LO", unit))]))]),
    concept({ value: c, scheme: "DCM", meaning }),
  );
const textItem = (meaning: string, text: string, c = "99TEST"): Uint8Array[] =>
  item(S(0x0040, 0xa010, "CS", "CONTAINS"), S(0x0040, 0xa040, "CS", "TEXT"), S(0x0040, 0xa160, "UT", text), concept({ value: c, scheme: "DCM", meaning }));
const eventItem = (protocol: string, ctdi: number, dlp: number): Uint8Array[] =>
  item(
    S(0x0040, 0xa010, "CS", "CONTAINS"), S(0x0040, 0xa040, "CS", "CONTAINER"),
    concept({ value: DOSE_CODES.irradiationEvent.value, scheme: "DCM", meaning: DOSE_CODES.irradiationEvent.meaning }),
    S(0x0040, 0xa491, "CS", "COMPLETE"),
    SQ(0x0040, 0xa730, [
      textItem("Acquisition Protocol", protocol, "113764"),
      numItem("CTDIvol", ctdi, "mGy", DOSE_CODES.ctdiVol.value),
      numItem("DLP", dlp, "mGy.cm", DOSE_CODES.dlp.value),
    ]),
  );

/** Part-10 (DICM imzalı) sentetik RDSR baytları. */
export function buildRdsrBytes(): Uint8Array {
  const body = concat([
    S(0x0008, 0x0005, "CS", "ISO_IR 192"),
    S(0x0008, 0x0016, "UI", SOP_RADIATION_DOSE_SR), S(0x0008, 0x0018, "UI", newUid()),
    S(0x0008, 0x0020, "DA", "20261120"), S(0x0008, 0x0023, "DA", "20261120"),
    S(0x0008, 0x0030, "TM", "101500"), S(0x0008, 0x0033, "TM", "101500"),
    S(0x0008, 0x0060, "CS", "SR"), S(0x0008, 0x0070, "LO", "TEST"),
    S(0x0008, 0x0080, "LO", "TEST KLINIK"),
    S(0x0008, 0x1030, "LO", "CT Doz"), S(0x0008, 0x103e, "LO", "RDSR"),
    S(0x0020, 0x000d, "UI", "1.2.840.113619.2.55.1"), S(0x0020, 0x000e, "UI", "1.2.840.113619.2.55.2"),
    S(0x0020, 0x0010, "SH", "S1"), S(0x0020, 0x0011, "IS", "1"), S(0x0020, 0x0013, "IS", "1"),
    S(0x0040, 0xa040, "CS", "CONTAINER"),
    concept({ value: "126000", scheme: "DCM", meaning: "Imaging Measurement Report" }),
    S(0x0040, 0xa491, "CS", "COMPLETE"), S(0x0040, 0xa493, "CS", "VERIFIED"),
    S(0x0040, 0xdb00, "SH", RDSR_SAMPLE.templateId),
    SQ(0x0040, 0xa730, [
      item(S(0x0040, 0xa010, "CS", "CONTAINS"), S(0x0040, 0xa040, "CS", "TEXT"), S(0x0040, 0xa160, "UT", RDSR_SAMPLE.procedure),
        concept({ value: DOSE_CODES.procedureReported.value, scheme: "DCM", meaning: DOSE_CODES.procedureReported.meaning })),
      eventItem(RDSR_SAMPLE.protocol, RDSR_SAMPLE.ctdiVol, RDSR_SAMPLE.dlp),
    ]),
  ].sort((a, b) => a.t - b.t).map((x) => x.b));

  const meta = concat([
    el(0x0002, 0x0001, "OB", new Uint8Array([0, 1])),
    uidEl(0x0002, 0x0002, SOP_RADIATION_DOSE_SR), uidEl(0x0002, 0x0003, newUid()),
    uidEl(0x0002, 0x0010, "1.2.840.10008.1.2.1"), uidEl(0x0002, 0x0012, newUid()), str(0x0002, 0x0013, "SH", "ATIKVIEWER"),
  ]);
  const glen = new Uint8Array(4);
  new DataView(glen.buffer).setUint32(0, meta.length, true);
  return concat([new Uint8Array(128), enc.encode("DICM"), el(0x0002, 0x0000, "UL", glen), meta, body]);
}
