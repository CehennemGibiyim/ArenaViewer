/**
 * c-seg-rtstruct geometri kapısı: yazıcı varsayımlarına sıkı doğrulama.
 * Fantomlar sentetiktir; gerçek PACS geometrisi kurumda doğrulanır.
 */
import { buildRtStruct, buildSegDocument } from "../src/lib/dicomSeg";
import { verifySegGeometry } from "../src/lib/segGeometry";
import { emptyMask, type SegMask } from "../src/lib/segmentation";
import type { SeriesData, SliceGeometryMetadata } from "../src/lib/types";

let failed = 0;
const ok = (cond: boolean, msg: string) => {
  if (cond) console.log(`PASS ${msg}`);
  else { failed++; console.error(`FAIL ${msg}`); }
};

const geoSlice = (i: number, over: Partial<SliceGeometryMetadata> = {}): SliceGeometryMetadata => ({
  ipp: [10.5, -20, -120.5 + i * 2.5],
  iop: [1, 0, 0, 0, 1, 0],
  pixelSpacing: [0.8, 0.7],
  frameOfReferenceUid: "1.2.3.for",
  studyInstanceUid: "1.2.3.study",
  seriesInstanceUid: "1.2.3.series",
  sopClassUid: "1.2.840.10008.5.1.4.1.1.2",
  sopInstanceUid: `1.2.3.sop.${i + 1}`,
  ...over,
});

const phantom = (over: Partial<SeriesData> = {}, slicesGeo?: SliceGeometryMetadata[]): SeriesData => ({
  id: "s1", modality: "CT", description: "Toraks", bodyPart: "TORAKS",
  patientName: "TEST^HASTA", patientId: "TEST-P001", patientAge: "050Y", patientSex: "M",
  studyDate: "2026-01-27", institution: "TEST", studyUid: "1.2.3.study",
  width: 16, height: 16, pixelSpacing: 0.7, sliceThickness: 2.5,
  slices: [new Int16Array(256), new Int16Array(256), new Int16Array(256)],
  sliceGeometry: slicesGeo ?? [geoSlice(0), geoSlice(1), geoSlice(2)],
  sopUids: ["1.2.3.sop.1", "1.2.3.sop.2", "1.2.3.sop.3"],
  ...over,
} as unknown as SeriesData);

// ── geçerli eksenel seri ──
{
  const v = verifySegGeometry(phantom());
  ok(v.ok, "eksenel tekdüze seri doğrulanır");
  ok(v.geometry?.pxMm === 0.7 && v.geometry?.pyMm === 0.8, "px/py mm: DICOM [satır,sütun] sırasından türetilir");
  ok(v.geometry?.dz === 2.5, "dz kesit adımlarından türetilir");
  ok(v.geometry?.origin[2] === -120.5, "origin ilk kesit IPP'sidir");
  ok(v.sliceSopUids?.[1] === "1.2.3.sop.2", "kesit SOP eşlemesi kurulur");
  ok(v.frameOfReferenceUid === "1.2.3.for" && v.seriesUid === "1.2.3.series", "FOR + seri UID taşınır");
}

// ── azalan sıralama da geçerli (işaretli dz) ──
{
  const v = verifySegGeometry(phantom({},
    [geoSlice(0, { ipp: [10.5, -20, -115.5] }), geoSlice(1, { ipp: [10.5, -20, -118] }), geoSlice(2, { ipp: [10.5, -20, -120.5] })]));
  ok(v.ok && v.geometry?.dz === -2.5, "azalan z: dz işaretli doğrulanır");
}

// ── kilit gerekçeleri ──
const bad = (s: SeriesData, needle: string, label: string) => {
  const v = verifySegGeometry(s);
  ok(!v.ok && v.reasons.some((r) => r.includes(needle)), `${label} (${v.reasons[0] ?? ""})`);
};
bad(phantom({ sliceGeometry: undefined }), "sliceGeometry", "geometri metadatası yoksa kilitli");
bad(phantom({}, [geoSlice(0), null as never, geoSlice(2)]), "çok kareli", "null kesit metadatası kilitli");
bad(phantom({}, [geoSlice(0, { iop: [0.9848, 0, -0.1736, 0, 1, 0] }), geoSlice(1), geoSlice(2)]), "eksenel", "eğik yön (gantry tilt) kilitli");
bad(phantom({}, [geoSlice(0), geoSlice(1, { ipp: [10.5, -20, -119] }), geoSlice(2, { ipp: [10.5, -20, -114] })]), "tekdüze", "tekdüze olmayan aralık kilitli");
bad(phantom({}, [geoSlice(0), geoSlice(1, { ipp: [11.5, -20, -118] }), geoSlice(2)]), "kayıyor", "IPP x kayması kilitli");
bad(phantom({}, [geoSlice(0), geoSlice(1, { pixelSpacing: [0.8, 0.9] }), geoSlice(2)]), "PixelSpacing", "tutarsız piksel aralığı kilitli");
bad(phantom({}, [geoSlice(0), geoSlice(1, { frameOfReferenceUid: "1.2.3.other" }), geoSlice(2)]), "FrameOfReferenceUID", "tutarsız FOR kilitli");
bad(phantom({}, [geoSlice(0), geoSlice(1, { sopInstanceUid: "1.2.3.sop.1" }), geoSlice(2)]), "benzersiz", "yinelenen SOP kilitli");

// ── tek kesit ──
{
  const one = phantom({ slices: [new Int16Array(256)] }, [geoSlice(0)]);
  const v = verifySegGeometry(one);
  ok(v.ok && v.geometry?.dz === 2.5, "tek kesitte dz kalınlıktan alınır");
  const noThick = verifySegGeometry(phantom({ slices: [new Int16Array(256)], sliceThickness: 0, sliceSpacing: undefined }, [geoSlice(0)]));
  ok(!noThick.ok && noThick.reasons.some((r) => r.includes("Tek kesitte")), "tek kesitte aralık türetilemezse kilitli");
}

// ── yazıcı entegrasyonu: doğrulanmış geometriyle SEG/RTSTRUCT ──
{
  const v = verifySegGeometry(phantom());
  ok(v.ok && !!v.geometry, "kurulum: geometri doğrulandı");
  if (v.ok && v.geometry) {
    const W = 16, H = 16;
    const mask: SegMask = emptyMask(W, H);
    for (let f = 0; f < 3; f++) {
      const a = new Uint8Array(W * H);
      for (let y = 4; y < 10; y++) for (let x = 4; x < 10; x++) a[y * W + x] = 1;
      mask.slices.set(f, a);
    }
    const base = {
      patientName: "TEST^HASTA", patientId: "TEST-P001", patientSex: "M",
      studyUid: "1.2.3.study", studyDate: "2026-01-27", institution: "TEST",
      source: { seriesUid: v.seriesUid ?? "", sopClassUid: v.sopClassUid ?? "", sopUids: v.sourceSopUids },
      frameOfReferenceUid: v.frameOfReferenceUid, geometry: v.geometry, width: W, height: H,
    };
    const def = { segmentNumber: 1, label: "Hedef", color: [34, 211, 238] as [number, number, number], algorithmType: "MANUAL" as const, algorithmName: "test" };
    const segBytes = buildSegDocument({ ...base, segments: [{ def, mask }] });
    const segText = Buffer.from(segBytes).toString("latin1");
    ok(Buffer.from(segBytes.slice(128, 132)).toString("latin1") === "DICM", "SEG DICM imzalı");
    ok(segText.includes("-120.500") && segText.includes("-115.500"), "SEG çerçeve IPP z'leri kaynakla eşleşir");
    const rtBytes = buildRtStruct({ ...base, rois: [{ def, mask }], sliceSopUids: v.sliceSopUids });
    const rtText = Buffer.from(rtBytes).toString("latin1");
    ok(rtText.includes("1.2.3.sop.1") && rtText.includes("1.2.3.sop.3"), "RTSTRUCT ContourImageSequence kaynak SOP'ları taşır");
  }
}

if (failed) { console.error(`${failed} SEG geometri testi başarısız`); process.exit(1); }
console.log("Tüm SEG geometri (c-seg-rtstruct) testleri geçti.");
