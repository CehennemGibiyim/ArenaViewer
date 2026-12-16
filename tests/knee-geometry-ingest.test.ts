/** Sentetik DICOM alımı: kesit meta verisi, piksel ve SOP sırası; model/klinik doğrulaması değil. */
import assert from "node:assert/strict";
import { loadMedicalFiles } from "../src/lib/dicom";
import { concat, str, uidEl, us, el, enc } from "../src/lib/dicomWrite";
import { mergeSeriesData } from "../src/lib/dicomIngest";
import { subSeriesForRange } from "../src/lib/anonRange";

function file(z: number, opts: { iop?: string; spacing?: string; frames?: number; frame?: string } = {}): File {
  const sop = `1.2.3.4.${z + 1}`;
  const px = new Uint8Array(8 * (opts.frames ?? 1));
  new DataView(px.buffer).setInt16(0, z + 11, true);
  const bytes = concat([
    new Uint8Array(128), enc.encode("DICM"),
    uidEl(2, 0x10, "1.2.840.10008.1.2.1"),
    uidEl(8, 0x16, "1.2.840.10008.5.1.4.1.1.4"), uidEl(8, 0x18, sop),
    str(8, 0x60, "CS", "MR"), str(0x10, 0x20, "LO", "SYNTHETIC"),
    uidEl(0x20, 0xd, "1.2.3"), uidEl(0x20, 0xe, "1.2.3.4"),
    str(0x20, 0x13, "IS", String(z + 1)), str(0x20, 0x32, "DS", `10\\20\\${z}`),
    str(0x20, 0x37, "DS", opts.iop ?? "1\\0\\0\\0\\1\\0"),
    uidEl(0x20, 0x52, opts.frame ?? "1.2.3.44"),
    us(0x28, 2, 1), str(0x28, 4, "CS", "MONOCHROME2"),
    ...(opts.frames ? [str(0x28, 8, "IS", String(opts.frames))] : []),
    us(0x28, 0x10, 2), us(0x28, 0x11, 2), str(0x28, 0x30, "DS", opts.spacing ?? "0.5\\0.8"),
    us(0x28, 0x100, 16), us(0x28, 0x101, 16), us(0x28, 0x102, 15), us(0x28, 0x103, 1),
    el(0x7fe0, 0x10, "OW", px),
  ]);
  return new File([bytes.buffer as ArrayBuffer], `slice-${z}.dcm`);
}

async function main() {
  const [series] = await loadMedicalFiles([file(2, { spacing: "0.5\\0.9", frame: "1.2.3.55" }), file(0), file(1, { iop: "1\\0\\0\\0\\1\\" })]);
  assert.equal(series.slices.length, 3);
  assert.deepEqual(series.slices.map((s) => s[0]), [11, 12, 13]);
  assert.deepEqual(series.sliceGeometry?.map((x) => x?.ipp?.[2]), [0, 1, 2]);
  assert.deepEqual(series.sliceGeometry?.map((x) => x?.sopInstanceUid), ["1.2.3.4.1", "1.2.3.4.2", "1.2.3.4.3"]);
  assert.deepEqual(series.sliceGeometry?.[0]?.iop, [1, 0, 0, 0, 1, 0]);
  assert.equal(series.sliceGeometry?.[1]?.iop, null, "eksik DS bileşeni sıfır yapılmaz");
  assert.deepEqual(series.sliceGeometry?.[2]?.pixelSpacing, [0.5, 0.9]);
  assert.equal(series.sliceGeometry?.[2]?.frameOfReferenceUid, "1.2.3.55");
  const sub = subSeriesForRange(series, 2, 3);
  assert.deepEqual(sub.sliceGeometry, series.sliceGeometry?.slice(1));
  assert.deepEqual(sub.ipp, series.ipp?.slice(1));
  assert.deepEqual(sub.slices.map((s) => s[0]), [12, 13]);
  assert.equal(subSeriesForRange({ ...series, sliceGeometry: [null] }, 2, 3).sliceGeometry, undefined);
  const goodMerge = mergeSeriesData([subSeriesForRange(series, 1, 1)], [sub]);
  assert.deepEqual(goodMerge.series[0].sliceGeometry, series.sliceGeometry);
  const missingMerge = mergeSeriesData([{ ...sub, sliceGeometry: undefined }], [sub]);
  assert.equal(missingMerge.series[0].sliceGeometry, undefined, "eksik geometri yanlış hizalı bir dizi oluşturmaz");
  const [invalid] = await loadMedicalFiles([file(0, { spacing: "0x1\\1", frame: "" })]);
  assert.equal(invalid.sliceGeometry?.[0]?.pixelSpacing, null, "DICOM DS dışı sayı kabul edilmez");
  assert.equal(invalid.sliceGeometry?.[0]?.frameOfReferenceUid, null, "eksik FoR uydurulmaz");
  const [multi] = await loadMedicalFiles([file(0, { frames: 2 })]);
  assert.equal(multi.slices.length, 2);
  assert.deepEqual(multi.sliceGeometry, [null, null], "çok kare için üst düzey geometri kareye kopyalanmaz");
  console.log("Sentetik DICOM geometri alımı: PASS (çıkarım/klinik doğrulama değildir)");
}
main().catch((e) => { console.error(e); process.exitCode = 1; });
