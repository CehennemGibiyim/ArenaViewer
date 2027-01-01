/**
 * Test yardımcısı: kapsüllenmiş (sıkıştırılmış) PixelData'lı sentetik DICOM
 * üretir (`dicomWrite.encapsulatedPixelData` + Explicit VR LE iskeleti).
 * codec-worker / codec-browser testleri gerçek fixture'ların yanına
 * sentezlenmiş renkli JPEG/RLE karelerini aynı yoldan geçirmek için kullanır.
 */
import { el, enc, encapsulatedPixelData, pad, str, uidEl, us, concat } from "../../src/lib/dicomWrite";

export interface EncapsulatedBuildOpts {
  /** Transfer Syntax UID (0002,0010) — kapsüllenmiş codec'i belirler. */
  ts: string;
  rows: number;
  cols: number;
  samples: number;
  photo: string;
  bits: number;
  /** Kare başına bir codestream (BOT ofsetleri otomatik). */
  frames: Uint8Array[];
  pixelRep?: number;
}

export function buildEncapsulatedDicom(o: EncapsulatedBuildOpts): Uint8Array {
  const meta = [
    el(0x0002, 0x0001, "OB", new Uint8Array([0, 1])),
    uidEl(0x0002, 0x0002, "1.2.840.10008.5.1.4.1.1.7"),
    uidEl(0x0002, 0x0003, "2.25.555001"),
    uidEl(0x0002, 0x0010, o.ts),
    uidEl(0x0002, 0x0012, "1.2.826.0.1.3680043.8.498.1"),
  ];
  const glen = new Uint8Array(4);
  new DataView(glen.buffer).setUint32(0, meta.reduce((a, p) => a + p.length, 0), true);
  const dataset = [
    uidEl(0x0008, 0x0016, "1.2.840.10008.5.1.4.1.1.7"),
    uidEl(0x0008, 0x0018, "2.25.555002"),
    str(0x0008, 0x0060, "CS", "OT"),
    uidEl(0x0020, 0x000d, "2.25.777"),
    uidEl(0x0020, 0x000e, "2.25.888"),
    us(0x0020, 0x0011, 1),
    us(0x0020, 0x0013, 1),
    us(0x0028, 0x0002, o.samples),
    str(0x0028, 0x0004, "CS", o.photo),
    ...(o.frames.length > 1
      ? [el(0x0028, 0x0008, "IS", pad(enc.encode(String(o.frames.length)), 0x20))]
      : []),
    us(0x0028, 0x0010, o.rows),
    us(0x0028, 0x0011, o.cols),
    us(0x0028, 0x0100, o.bits),
    us(0x0028, 0x0101, o.bits),
    us(0x0028, 0x0103, o.pixelRep ?? 0),
    encapsulatedPixelData(o.frames),
  ];
  return concat([new Uint8Array(128), enc.encode("DICM"), el(0x0002, 0x0000, "UL", glen), ...meta, ...dataset]);
}
