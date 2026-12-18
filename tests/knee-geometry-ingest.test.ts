/** Sentetik DICOM alımı: kesit meta verisi, piksel ve SOP sırası; model/klinik doğrulaması değil. */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { prepareKneeGeometry } from "../src/lib/kneeGeometryInput";
import { auditKneeInPlaneSpacing } from "../src/lib/kneeSpacingAudit";
import { kneeScan } from "../src/lib/kneeSeg";
import { gzipSync } from "fflate";
import { loadMedicalFiles } from "../src/lib/dicom";
import { concat, str, uidEl, us, el, enc } from "../src/lib/dicomWrite";
import { mergeSeriesData } from "../src/lib/dicomIngest";
import { subSeriesForRange } from "../src/lib/anonRange";

function file(z: number, opts: { iop?: string; spacing?: string; frames?: number; frame?: string; study?: string; series?: string; sopClass?: string } = {}): File {
  const sop = `1.2.3.4.${z + 1}`;
  const px = new Uint8Array(8 * (opts.frames ?? 1));
  new DataView(px.buffer).setInt16(0, z + 11, true);
  const bytes = concat([
    new Uint8Array(128), enc.encode("DICM"),
    uidEl(2, 0x10, "1.2.840.10008.1.2.1"),
    uidEl(8, 0x16, opts.sopClass ?? "1.2.840.10008.5.1.4.1.1.4"), uidEl(8, 0x18, sop),
    str(8, 0x60, "CS", "MR"), str(0x10, 0x20, "LO", "SYNTHETIC"),
    uidEl(0x20, 0xd, opts.study ?? "1.2.3"), uidEl(0x20, 0xe, opts.series ?? "1.2.3.4"),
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
  // Gerçek DICOM parser → kimlik kapısı → Python saf afin fonksiyonu (HTTP/model yok).
  const [valid] = await loadMedicalFiles([file(2), file(0), file(1)]);
  assert.deepEqual(auditKneeInPlaneSpacing(valid, [1, 0.5, 0.8]), { unavailable: [], different: [] });
  assert.deepEqual(auditKneeInPlaneSpacing(series, [1, 0.5, 0.8]), { unavailable: [], different: [2] }, "daha sonraki kesitteki aralık farklılığı saptanır");
  assert.deepEqual(auditKneeInPlaneSpacing(invalid, [1, invalid.pixelSpacing, invalid.pixelSpacingX!]), { unavailable: [0], different: [] }, "parser varsayılanı ham DS yerine kanıt sayılmaz");
  assert.deepEqual(auditKneeInPlaneSpacing(multi, [1, 0.5, 0.8]), { unavailable: [0, 1], different: [] }, "çok kare ham geometri yoksa karşılaştırılamaz");
  assert.deepEqual(auditKneeInPlaneSpacing({ ...valid, sliceGeometry: valid.sliceGeometry?.slice(0, 1) }, [1, 0.5, 0.8]), { unavailable: [1, 2], different: [] });
  const partial = valid.sliceGeometry!.map((g) => g ? { ...g } : null);
  partial[0]!.pixelSpacing = [0, 0.8];
  partial[1]!.pixelSpacing = [0.5, 0.9];
  partial[2]!.pixelSpacing = [Number.POSITIVE_INFINITY, 0.8];
  assert.deepEqual(auditKneeInPlaneSpacing({ ...valid, sliceGeometry: partial }, [1, 0.5, 0.8]), { unavailable: [0, 2], different: [1] }, "eksik/geçersiz değerler farklardan ayrı bildirilir");
  assert.deepEqual(auditKneeInPlaneSpacing(valid, [99, 0.8, 0.5]).different, [0, 1, 2], "satır ve sütun eksenleri karıştırılmaz; z bu denetimin kapsamı dışındadır");
  partial[0]!.pixelSpacing = new Array<number>(2);
  assert.deepEqual(auditKneeInPlaneSpacing({ ...valid, sliceGeometry: partial }, [1, 0.5, 0.8]).unavailable, [0, 2], "seyrek dizi geçerli sayılmaz");
  assert.throws(() => auditKneeInPlaneSpacing(valid, [1, 0, 0.8]));
  assert.throws(() => auditKneeInPlaneSpacing(valid, new Array<number>(3)));
  assert.throws(() => auditKneeInPlaneSpacing({ ...valid, slices: [] }, [1, 0.5, 0.8]));
  const [rounded] = await loadMedicalFiles([file(0, { spacing: "0.500041\\0.800049" })]);
  assert.deepEqual(auditKneeInPlaneSpacing(rounded, [1, 0.5, 0.8]), { unavailable: [], different: [] }, "karşılaştırma protokolün dört ondalığını kullanır");
  const prepared = prepareKneeGeometry(valid);
  assert.ok(prepared.ok, prepared.ok ? "" : prepared.reason);
  const py = `import sys,json
sys.path.insert(0,"ai-worker")
from knee_affine import dicom_zyx_to_ras_affine
x=json.load(sys.stdin)
print(json.dumps(dicom_zyx_to_ras_affine(x["positions"],x["orientations"],x["pixelSpacings"])))`;
  const run = (g: unknown) => spawnSync("python3", ["-c", py], { input: JSON.stringify(g), encoding: "utf8" });
  const bridge = run(prepared.geometry);
  assert.equal(bridge.status, 0, bridge.stderr);
  const affine = JSON.parse(bridge.stdout) as number[][];
  const coordinate = affine.slice(0, 3).map((row) => row[0] * 2 + row[1] * 3 + row[2] * 4 + row[3]);
  coordinate.forEach((v, i) => assert.ok(Math.abs(v - [-13.2, -21.5, 2][i]) < 1e-9));
  assert.equal(valid.sliceGeometry?.[0]?.studyInstanceUid, "1.2.3");
  assert.equal(valid.sliceGeometry?.[0]?.seriesInstanceUid, "1.2.3.4");
  assert.equal(valid.sliceGeometry?.[0]?.sopClassUid, "1.2.840.10008.5.1.4.1.1.4");
  const [mixedStudy] = await loadMedicalFiles([file(0), file(1, { study: "1.2.99" }), file(2)]);
  assert.equal(prepareKneeGeometry(mixedStudy).ok, false, "aynı seri UID'sindeki farklı çalışma reddedilir");
  const [missingStudy] = await loadMedicalFiles([file(0), file(1, { study: "" }), file(2)]);
  assert.equal(prepareKneeGeometry(missingStudy).ok, false, "bir kesitte çalışma UID yoksa reddedilir");
  const [mixedClass] = await loadMedicalFiles([file(0), file(1, { sopClass: "1.2.840.10008.5.1.4.1.1.4.1" }), file(2)]);
  assert.equal(prepareKneeGeometry(mixedClass).ok, false, "Enhanced ve klasik MR birlikte reddedilir");
  const cloned = valid.sliceGeometry!.map((g) => g ? { ...g } : null);
  cloned[1]!.seriesInstanceUid = "1.2.9";
  assert.equal(prepareKneeGeometry({ ...valid, sliceGeometry: cloned }).ok, false, "kesit seri UID uyuşmazlığı reddedilir");
  assert.equal(prepareKneeGeometry({ ...valid, sopClassUid: "1.2.840.10008.5.1.4.1.1.4.1" }).ok, false);
  assert.equal(prepareKneeGeometry({ ...valid, modality: "CT" }).ok, false);
  assert.equal(prepareKneeGeometry({ ...valid, isColor: true }).ok, false);
  const missing = prepareKneeGeometry({ ...valid, sliceGeometry: undefined });
  assert.equal(missing.ok, false);
  assert.equal(prepareKneeGeometry({ ...valid, frameOfRef: undefined }).ok, false);
  assert.equal(prepareKneeGeometry({ ...valid, sopUids: [valid.sopUids![1], valid.sopUids![0], valid.sopUids![2]] }).ok, false);
  assert.equal(prepareKneeGeometry({ ...valid, sopUids: [valid.sopUids![0], valid.sopUids![0], valid.sopUids![2]] }).ok, false);
  assert.equal(prepareKneeGeometry({ ...valid, ipp: [[99, 0, 0], ...valid.ipp!.slice(1)] }).ok, false);
  assert.equal(prepareKneeGeometry(series).ok, false, "karışık FoR/eksik IOP ret");
  const [differentSpacing] = await loadMedicalFiles([file(0), file(1, { spacing: "0.5\\0.9" }), file(2)]);
  const inconsistent = prepareKneeGeometry(differentSpacing);
  assert.ok(inconsistent.ok, "kimlik kapısı tek başına fiziksel geçerlilik değildir");
  assert.notEqual(run(inconsistent.geometry).status, 0, "Python değişken aralığı reddeder");
  const [irregular] = await loadMedicalFiles([file(0), file(1), file(3)]);
  const badSpacing = prepareKneeGeometry(irregular);
  assert.ok(badSpacing.ok);
  assert.notEqual(run(badSpacing.geometry).status, 0, "Python düzensiz IPP reddeder");
  // Gerçek istemci paketleme/başlığı + sahte worker. Denetim hâlâ çıkarım
  // hattının parçası değildir; burada yalnız sözleşme uçtan uca denenir.
  const oldFetch = globalThis.fetch;
  try {
    let header = "";
    globalThis.fetch = async (_url, init) => {
      header = new Headers(init?.headers).get("x-spacing") ?? "";
      return new Response(gzipSync(new Uint8Array(3 * 2 * 2)), { headers: { "x-dims": "3,2,2" } });
    };
    const output = await kneeScan(differentSpacing);
    assert.deepEqual(output.spacing, header.split(",").map(Number), "karşılaştırma gerçek istemci başlığını kullanır");
    assert.deepEqual(auditKneeInPlaneSpacing(differentSpacing, output.spacing), { unavailable: [], different: [1] }, "ilk kesitin aralığı gönderilirken sonraki kesit farkı saptanır");
    const match = await kneeScan(valid);
    const compareScript = `import json,sys
sys.path.insert(0,"ai-worker")
from knee_spacing_audit import compare_slice_spacing
x=json.load(sys.stdin)
g=x["geometry"]
print(json.dumps(compare_slice_spacing(g["positions"],g["orientations"],g["pixelSpacings"],x["spacing"])))`;
    const compare = (spacing: number[]) => spawnSync("python3", ["-c", compareScript], { input: JSON.stringify({ geometry: prepared.geometry, spacing }), encoding: "utf8" });
    const matchedZ = compare(match.spacing);
    assert.equal(matchedZ.status, 0, matchedZ.stderr);
    assert.equal(JSON.parse(matchedZ.stdout).within_wire_rounding, true, "gerçek istemci kesit aralığı deneysel afinle karşılaştırılır");
    const changed = await kneeScan({ ...valid, slicePositions: [0, 2, 4] });
    const mismatchedZ = compare(changed.spacing);
    assert.equal(mismatchedZ.status, 0, mismatchedZ.stderr);
    assert.equal(JSON.parse(mismatchedZ.stdout).within_wire_rounding, false, "istemci konumları ham IPP'den farklıysa kesit aralığı farkı saptanır");
    const [mixedMissing] = await loadMedicalFiles([file(0), file(1, { spacing: "0x1\\1" }), file(2)]);
    const outputMissing = await kneeScan(mixedMissing);
    assert.deepEqual(auditKneeInPlaneSpacing(mixedMissing, outputMissing.spacing), { unavailable: [1], different: [] }, "işçi girdisi pozitif olsa bile ham meta veri eksikliği korunur");
  } finally {
    globalThis.fetch = oldFetch;
  }
  console.log("Sentetik DICOM geometri alımı: PASS (çıkarım/klinik doğrulama değildir)");
}
main().catch((e) => { console.error(e); process.exitCode = 1; });
