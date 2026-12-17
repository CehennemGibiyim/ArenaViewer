/** Sentetik DICOM kaynak eşleşmesi; gerçek hasta verisi veya klinik doğrulama yok. */
import assert from "node:assert/strict";
import { loadMedicalFiles } from "../src/lib/dicom";
import { concat, str, uidEl, us, el, enc } from "../src/lib/dicomWrite";
import { compareKneeWithSource } from "../src/lib/kneeSourceVerification";

function file(z: number, pixel = 10 + z): File {
  const px = new Uint8Array(8);
  new DataView(px.buffer).setInt16(0, pixel, true);
  const bytes = concat([
    new Uint8Array(128), enc.encode("DICM"), uidEl(2, 0x10, "1.2.840.10008.1.2.1"),
    uidEl(8, 0x16, "1.2.840.10008.5.1.4.1.1.4"), uidEl(8, 0x18, `1.2.3.4.${z + 1}`),
    str(8, 0x60, "CS", "MR"), str(0x10, 0x20, "LO", "SYNTHETIC"),
    uidEl(0x20, 0xd, "1.2.3"), uidEl(0x20, 0xe, "1.2.3.4"),
    str(0x20, 0x13, "IS", String(z + 1)), str(0x20, 0x32, "DS", `10\\20\\${z}`),
    str(0x20, 0x37, "DS", "1\\0\\0\\0\\1\\0"), uidEl(0x20, 0x52, "1.2.3.44"),
    us(0x28, 2, 1), str(0x28, 4, "CS", "MONOCHROME2"), us(0x28, 0x10, 2), us(0x28, 0x11, 2),
    str(0x28, 0x30, "DS", "0.5\\0.8"), us(0x28, 0x100, 16), us(0x28, 0x101, 16),
    us(0x28, 0x102, 15), us(0x28, 0x103, 1), el(0x7fe0, 0x10, "OW", px),
  ]);
  return new File([bytes.buffer as ArrayBuffer], `slice-${z}.dcm`);
}

async function main() {
  const [source] = await loadMedicalFiles([file(2), file(0), file(1)]);
  assert.equal((await compareKneeWithSource(source)).ok, true, "orijinal sentetik veriler eşleşir");
  assert.equal((await compareKneeWithSource({ ...source, files: source.files?.slice(0, 2) })).ok, false, "eksik kaynak reddedilir");
  assert.equal((await compareKneeWithSource({ ...source, files: undefined })).ok, false, "dosyasız seri reddedilir");
  const archive = new File([new Uint8Array([1])], "source.ZIP");
  const zipResult = await compareKneeWithSource({ ...source, files: [archive, ...source.files!.slice(1)] });
  assert.equal(zipResult.ok, false, "ZIP açılmadan reddedilir");
  if (!zipResult.ok) assert.match(zipResult.reason, /Arşivler/);
  const tooMany = Array.from({ length: 513 }, () => source.slices[0]);
  assert.equal((await compareKneeWithSource({ ...source, slices: tooMany, files: Array.from({ length: 513 }, () => source.files![0]) })).ok, false, "kesit sınırı aşımı reddedilir");
  const oversized = new File([new Uint8Array([1])], "oversized.dcm");
  Object.defineProperty(oversized, "size", { value: 1024 * 1024 * 1024 + 1 });
  assert.equal((await compareKneeWithSource({ ...source, files: [oversized, ...source.files!.slice(1)] })).ok, false, "kaynak boyut sınırı aşımı reddedilir");
  const largeFile = new File([new Uint8Array([1])], "large.dcm");
  Object.defineProperty(largeFile, "size", { value: 64 * 1024 * 1024 + 1 });
  const largeResult = await compareKneeWithSource({ ...source, files: [largeFile, ...source.files!.slice(1)] });
  assert.equal(largeResult.ok, false, "tek dosya sınırı reddedilir");
  if (!largeResult.ok) assert.match(largeResult.reason, /64 MiB/);
  const aggregateFile = new File([new Uint8Array([1])], "aggregate.dcm");
  Object.defineProperty(aggregateFile, "size", { value: 64 * 1024 * 1024 });
  const aggregate = await compareKneeWithSource({ ...source, slices: Array.from({ length: 17 }, () => source.slices[0]), files: Array.from({ length: 17 }, () => aggregateFile) });
  assert.equal(aggregate.ok, false, "toplam kaynak boyutu reddedilir");
  if (!aggregate.ok) assert.match(aggregate.reason, /toplam 1 GiB/);
  const copy = source.slices.map((v) => v.slice());
  copy[0][0] += 1;
  assert.equal((await compareKneeWithSource({ ...source, slices: copy })).ok, false, "tek piksel değişikliği reddedilir");
  const swapped = [...source.slices]; [swapped[0], swapped[1]] = [swapped[1], swapped[0]];
  assert.equal((await compareKneeWithSource({ ...source, slices: swapped })).ok, false, "piksel sırası değişimi reddedilir");
  const alteredFiles = [...source.files!]; alteredFiles[0] = file(0, 111);
  assert.equal((await compareKneeWithSource({ ...source, files: alteredFiles })).ok, false, "aynı SOP ama farklı dosya pikselleri reddedilir");
  assert.equal((await compareKneeWithSource({ ...source, sopUids: [...source.sopUids!].reverse() })).ok, false, "kimlik sırası değişimi reddedilir");
  const modifiedGeom = source.sliceGeometry!.map((g) => g && { ...g, pixelSpacing: [9, 9] });
  assert.equal((await compareKneeWithSource({ ...source, sliceGeometry: modifiedGeom })).ok, false, "tutarlı görünse de kaynak dışı geometri reddedilir");
  assert.equal((await compareKneeWithSource({ ...source, files: [...source.files!, file(3)] })).ok, false, "ek dosya reddedilir");
  assert.equal((await compareKneeWithSource({ ...source, files: [source.files![0], source.files![0], source.files![2]] })).ok, false, "yinelenen SOP kaynağı reddedilir");
  const ctrl = new AbortController(); ctrl.abort();
  assert.equal((await compareKneeWithSource(source, ctrl.signal)).ok, false, "iptal başarısız sonuç verir");
  // Okuma beklerken iptal sonucu beklememeli; gerçek Blob okumasını durdurduğu iddia edilmez.
  const original = source.files![0];
  let started!: () => void;
  const reading = new Promise<void>((resolve) => { started = resolve; });
  let release!: () => void;
  const released = new Promise<void>((resolve) => { release = resolve; });
  const slow = new File([await original.arrayBuffer()], original.name);
  Object.defineProperty(slow, "arrayBuffer", { value: async () => { started(); await released; return original.arrayBuffer(); } });
  const duringRead = new AbortController();
  const pending = compareKneeWithSource({ ...source, files: [slow, ...source.files!.slice(1)] }, duringRead.signal);
  await reading;
  duringRead.abort();
  const cancelled = await pending;
  release();
  assert.equal(cancelled.ok, false, "okuma sırasında iptal reddedilir");
  if (!cancelled.ok) assert.match(cancelled.reason, /iptal/);
  assert.equal((await compareKneeWithSource(source)).ok, true);
  source.slices[0][0] += 1;
  assert.equal((await compareKneeWithSource(source)).ok, false, "önceki sonuç daha sonraki mutasyonu kanıtlamaz");
  console.log("Diz kaynak karşılaştırması: PASS (sentetik; çıkarım veya klinik doğrulama değil)");
}
main().catch((error) => { console.error(error); process.exitCode = 1; });
