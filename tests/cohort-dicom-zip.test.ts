/**
 * h-cohort — kohorttan anonim DICOM ZIP orkestrasyonu (`cohortDicomZip`).
 *
 * Sahte QIDO/WADO enjeksiyonuyla: gerçek sentetik DICOM baytları ayrıştırılır,
 * anonimleştirilir ve ZIP'lenir. Doğrulanır:
 *  - hasta adı/numarası çıktı dosyalarında YOK; çalışma başına tek ANON kimlik;
 *  - SOP UID'leri yeniden üretilmiş; piksel + geometri korunmuş;
 *  - sınırlar (çalışma/instance/bayt/süre) **sessiz kırpma yapmadan** bildirilir;
 *  - bozuk instance yalnız kendini başarısız sayar; hiçbiri olmazsa hata;
 *  - görüntü olmayan instance ZIP'e girmez.
 *
 * Çalıştırma: npm run test:cohort-dicom-zip (DATABASE_URL stub yeterli —
 * modül DB'ye dokunmaz; gerçek PACS uçtan uca doğrulaması kurumdadır).
 */
import { unzipSync } from "fflate";
import { parseDicom } from "dicom-parser";
import { el, pad, uidEl, us } from "../src/lib/dicomWrite";
import {
  buildCohortDicomZip,
  type CohortZipDeps,
} from "../src/lib/server/cohortDicomZip";
import type { CohortManifestRow } from "../src/lib/cohort";

const enc = new TextEncoder();
const cs = (g: number, e: number, v: string) => el(g, e, "CS", pad(enc.encode(v), 0x20));
const lo = (g: number, e: number, v: string) => el(g, e, "LO", pad(enc.encode(v), 0x20));
const pn = (g: number, e: number, v: string) => el(g, e, "PN", pad(enc.encode(v), 0x20));
const concatAll = (parts: Uint8Array[]) => {
  const out = new Uint8Array(parts.reduce((a, p) => a + p.length, 0));
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
};

/** Minimal, ayrıştırılabilir monokrom CT örneği (2×2, 8-bit); kimlik etiketli. */
function ctDicom(sopUid: string): Uint8Array {
  const meta = [
    el(0x0002, 0x0001, "OB", new Uint8Array([0, 1])),
    uidEl(0x0002, 0x0002, "1.2.840.10008.5.1.4.1.1.2"),
    uidEl(0x0002, 0x0003, sopUid),
    uidEl(0x0002, 0x0010, "1.2.840.10008.1.2.1"),
    uidEl(0x0002, 0x0012, "1.2.826.0.1.3680043.8.498.1"),
  ];
  const glen = new Uint8Array(4);
  new DataView(glen.buffer).setUint32(0, meta.reduce((a, p) => a + p.length, 0), true);
  const dataset = [
    uidEl(0x0008, 0x0016, "1.2.840.10008.5.1.4.1.1.2"),
    uidEl(0x0008, 0x0018, sopUid),
    cs(0x0008, 0x0060, "CT"),
    lo(0x0008, 0x1030, "Gizli Protokol"),
    uidEl(0x0020, 0x000d, "1.2.3.studyA"),
    uidEl(0x0020, 0x000e, "1.2.3.seriesA"),
    us(0x0020, 0x0011, 1),
    us(0x0020, 0x0013, 1),
    pn(0x0010, 0x0010, "Gizli Hasta"),
    lo(0x0010, 0x0020, "HASTA-991"),
    lo(0x0010, 0x0030, "19800101"),
    us(0x0028, 0x0002, 1),
    cs(0x0028, 0x0004, "MONOCHROME2"),
    us(0x0028, 0x0010, 2),
    us(0x0028, 0x0011, 2),
    us(0x0028, 0x0100, 8),
    us(0x0028, 0x0101, 8),
    us(0x0028, 0x0102, 7),
    us(0x0028, 0x0103, 0),
    el(0x7fe0, 0x0010, "OB", pad(new Uint8Array([10, 20, 30, 40]), 0)),
  ];
  return concatAll([new Uint8Array(128), enc.encode("DICM"), el(0x0002, 0x0000, "UL", glen), ...meta, ...dataset]);
}

/** 200×200, sol-üst köşede yazı benzeri parlak bloklar taşıyan örnek (üçleme fantomu). */
function ctDicomText(sopUid: string): Uint8Array {
  const W = 200, H = 200;
  const px = new Uint8Array(W * H);
  const rects: [number, number, number, number][] = [[2, 2, 9, 6], [13, 2, 22, 6], [26, 2, 33, 6], [2, 10, 18, 14], [22, 10, 40, 14]];
  for (const [x0, y0, x1, y1] of rects) for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) px[y * W + x] = 255;
  const meta = [
    el(0x0002, 0x0001, "OB", new Uint8Array([0, 1])),
    uidEl(0x0002, 0x0002, "1.2.840.10008.5.1.4.1.1.2"),
    uidEl(0x0002, 0x0003, sopUid),
    uidEl(0x0002, 0x0010, "1.2.840.10008.1.2.1"),
    uidEl(0x0002, 0x0012, "1.2.826.0.1.3680043.8.498.1"),
  ];
  const glen = new Uint8Array(4);
  new DataView(glen.buffer).setUint32(0, meta.reduce((a, p) => a + p.length, 0), true);
  const dataset = [
    uidEl(0x0008, 0x0016, "1.2.840.10008.5.1.4.1.1.2"),
    uidEl(0x0008, 0x0018, sopUid),
    cs(0x0008, 0x0060, "CT"),
    uidEl(0x0020, 0x000d, "1.2.3.studyT"),
    uidEl(0x0020, 0x000e, "1.2.3.seriesT"),
    us(0x0020, 0x0013, 1),
    us(0x0028, 0x0002, 1),
    cs(0x0028, 0x0004, "MONOCHROME2"),
    us(0x0028, 0x0010, H),
    us(0x0028, 0x0011, W),
    us(0x0028, 0x0100, 8),
    us(0x0028, 0x0101, 8),
    us(0x0028, 0x0102, 7),
    us(0x0028, 0x0103, 0),
    el(0x7fe0, 0x0010, "OB", pad(px, 0)),
  ];
  return concatAll([new Uint8Array(128), enc.encode("DICM"), el(0x0002, 0x0000, "UL", glen), ...meta, ...dataset]);
}

/** PixelData'sız, görüntü olmayan (PDF) örnek — ZIP'e girmemeli. */
function pdfDicom(sopUid: string): Uint8Array {
  const meta = [
    el(0x0002, 0x0001, "OB", new Uint8Array([0, 1])),
    uidEl(0x0002, 0x0002, "1.2.840.10008.5.1.4.1.1.104.1"),
    uidEl(0x0002, 0x0003, sopUid),
    uidEl(0x0002, 0x0010, "1.2.840.10008.1.2.1"),
    uidEl(0x0002, 0x0012, "1.2.826.0.1.3680043.8.498.1"),
  ];
  const glen = new Uint8Array(4);
  new DataView(glen.buffer).setUint32(0, meta.reduce((a, p) => a + p.length, 0), true);
  const dataset = [
    uidEl(0x0008, 0x0016, "1.2.840.10008.5.1.4.1.1.104.1"),
    uidEl(0x0008, 0x0018, sopUid),
    cs(0x0008, 0x0060, "OT"),
    pn(0x0010, 0x0010, "Gizli Hasta"),
    lo(0x0010, 0x0020, "HASTA-991"),
  ];
  return concatAll([new Uint8Array(128), enc.encode("DICM"), el(0x0002, 0x0000, "UL", glen), ...meta, ...dataset]);
}

const row = (studyUid: string): CohortManifestRow => ({
  studyUid, modality: "CT", bodyPart: "baş", studyDate: "20260101",
  sliceCount: 2, workStatus: "onayli", triageScore: 0, reportStatus: "taslak",
});

function fakeDeps(map: Record<string, { seriesUid: string; sopUid: string; bytes: Uint8Array }[]>, delayMs = 0): CohortZipDeps {
  return {
    async fetchStudyInstances(studyUid) {
      return (map[studyUid] ?? []).map(({ seriesUid, sopUid }) => ({ seriesUid, sopUid }));
    },
    async fetchInstanceBytes(studyUid, _seriesUid, sopUid) {
      if (delayMs > 0) await new Promise((r) => setTimeout(r, delayMs));
      const hit = (map[studyUid] ?? []).find((x) => x.sopUid === sopUid);
      if (!hit) throw new Error("bulunamadı");
      return hit.bytes;
    },
  };
}

let failed = 0;
const ok = (cond: boolean, msg: string) => {
  if (cond) console.log(`PASS ${msg}`);
  else { failed++; console.error(`FAIL ${msg}`); }
};

async function main() {
  const sopA1 = "1.2.3.sopA1", sopA2 = "1.2.3.sopA2", sopB1 = "1.2.3.sopB1";
  const deps = fakeDeps({
    "1.2.3.studyA": [
      { seriesUid: "1.2.3.seriesA", sopUid: sopA1, bytes: ctDicom(sopA1) },
      { seriesUid: "1.2.3.seriesA", sopUid: sopA2, bytes: ctDicom(sopA2) },
    ],
    "1.2.3.studyB": [
      { seriesUid: "1.2.3.seriesB", sopUid: sopB1, bytes: ctDicom(sopB1) },
    ],
  });
  const rows = [row("1.2.3.studyA"), row("1.2.3.studyB")];
  const out = await buildCohortDicomZip(rows, deps);
  ok(out.studies === 2 && out.instances === 3 && out.files === 3 && !out.truncated && out.failures.length === 0,
    "mutlu yol: 2 çalışma, 3 instance, 3 dosya, kırpma yok");

  const entries = unzipSync(out.zip);
  const names = Object.keys(entries).sort();
  ok(names.includes("manifest.csv") && names.includes("EXPORT_INFO.txt"), "ZIP manifest + bilgi dosyası içerir");
  const dicomNames = names.filter((n) => n.endsWith(".dcm"));
  ok(dicomNames.length === 3, "3 anonim DICOM dosyası var");

  const manifestText = new TextDecoder().decode(entries["manifest.csv"]);
  ok(manifestText.includes("1.2.3.studyA") && !manifestText.includes("Gizli") && !manifestText.includes("HASTA-991"),
    "manifest kimlik içermez");
  const infoText = new TextDecoder().decode(entries["EXPORT_INFO.txt"]);
  ok(infoText.includes("Kırpma: yok") && !infoText.includes("Gizli"), "EXPORT_INFO dürüst ve temiz");

  const parsed = dicomNames.map((n) => ({ n, ds: parseDicom(entries[n]) }));
  const byStudy = new Map<string, string[]>();
  for (const { n, ds } of parsed) {
    const study = n.split("/")[0];
    byStudy.set(study, [...(byStudy.get(study) ?? []), ds.string("x00100020") ?? ""]);
    const name = ds.string("x00100010") ?? "";
    ok(!name.includes("Gizli"), `hasta adı yok (${n})`);
    ok(/^ANON-/.test(ds.string("x00100020") ?? ""), `kimlik ANON biçiminde (${n})`);
  }
  const sops = parsed.map(({ ds }) => ds.string("x00080018") ?? "");
  ok(!sops.includes(sopA1) && !sops.includes(sopA2) && !sops.includes(sopB1), "SOP UID'leri yeniden üretilmiş");
  const studyAIds = byStudy.get("study-01") ?? [];
  const studyBIds = byStudy.get("study-02") ?? [];
  ok(studyAIds.length === 2 && studyAIds[0] === studyAIds[1], "çalışma içinde tek anonim kimlik");
  ok(studyBIds.length === 1 && studyBIds[0] !== studyAIds[0], "çalışmalar arası kimlik farklı");
  ok(parsed.every(({ ds }) => ds.uint16("x00280010") === 2 && !!ds.elements["x7fe00010"]), "geometri + piksel korunmuş");

  // ── Sınırlar ──
  const cappedStudies = await buildCohortDicomZip(rows, deps, { maxStudies: 1 });
  ok(cappedStudies.truncated && cappedStudies.studies === 1 && /çalışma sayısı sınırı/.test(cappedStudies.truncateReasons.join(";")),
    "çalışma sınırı kırpması bildirilir");
  const cappedInst = await buildCohortDicomZip(rows, deps, { maxInstances: 2 });
  ok(cappedInst.truncated && cappedInst.instances === 2 && /instance sayısı sınırı/.test(cappedInst.truncateReasons.join(";")),
    "instance sınırı kırpması bildirilir");

  // ── Hata izolasyonu + görüntü olmayan ──
  const mixedDeps = fakeDeps({
    "1.2.3.studyA": [
      { seriesUid: "1.2.3.seriesA", sopUid: sopA1, bytes: ctDicom(sopA1) },
      { seriesUid: "1.2.3.seriesA", sopUid: "1.2.3.bozuk", bytes: new Uint8Array([1, 2, 3]) },
      { seriesUid: "1.2.3.seriesA", sopUid: "1.2.3.pdf1", bytes: pdfDicom("1.2.3.pdf1") },
    ],
  });
  const mixed = await buildCohortDicomZip([row("1.2.3.studyA")], mixedDeps);
  ok(mixed.files === 1, "bozuk instance yalnız kendini etkiler (iyi instance ZIP'te)");
  ok(mixed.skippedInstances + mixed.failures.length === 2, "bozuk + görüntü olmayan ZIP'e girmez");

  // ── Tamamı başarısızsa hata (boş ZIP başarı değildir) ──
  const allBad = fakeDeps({
    "1.2.3.studyA": [{ seriesUid: "s", sopUid: "x", bytes: new Uint8Array([9]) }],
  });
  let threw = false;
  try { await buildCohortDicomZip([row("1.2.3.studyA")], allBad); }
  catch (e) { threw = /üretilemedi/.test(String(e)); }
  ok(threw, "hiç görüntü yoksa açık hata");

  // ── Bayt sınırı: tek instance bile sınır üstündeyse başarısız sayılır ──
  let threw2 = false;
  try { await buildCohortDicomZip(rows, deps, { maxBytes: 10 }); }
  catch (e) { threw2 = /üretilemedi/.test(String(e)); }
  ok(threw2, "bayt sınırı aşılırsa dosya üretilmez, hata verilir");

  // ── Süre sınırı ──
  const slowDeps = fakeDeps({
    "1.2.3.studyA": [sopA1, sopA2, "1.2.3.sopA3", "1.2.3.sopA4"].map((sopUid) => ({
      seriesUid: "1.2.3.seriesA", sopUid, bytes: ctDicom(sopUid),
    })),
  }, 40);
  const timed = await buildCohortDicomZip([row("1.2.3.studyA")], slowDeps, { concurrency: 1, deadlineMs: 100 });
  ok(timed.truncated && /süre/.test(timed.truncateReasons.join(";")) && timed.files >= 1 && timed.files < 4,
    "süre sınırı kırpması bildirilir");

  // ── Köşe yazısı üçlemesi: şüpheli örnek sayılır, yine de yazılır ──
  const textDeps = fakeDeps({
    "1.2.3.studyT": [{ seriesUid: "1.2.3.seriesT", sopUid: "1.2.3.sopT1", bytes: ctDicomText("1.2.3.sopT1") }],
  });
  const tout = await buildCohortDicomZip([row("1.2.3.studyT")], textDeps);
  ok(tout.scannedInstances === 1 && tout.suspectInstances === 1, "üçleme: köşe işaretli örnek şüpheli sayılır");
  ok(tout.files === 1 && tout.failures.length === 0, "üçleme: şüpheli örnek yine de anonim yazılır (temizlik iddiası yok)");
  const tInfo = new TextDecoder().decode(unzipSync(tout.zip)["EXPORT_INFO.txt"]);
  ok(tInfo.includes("şüphe 1"), "üçleme: şüphe EXPORT_INFO'ya sayaçla yazılır");

  if (failed) { console.error(`${failed} kohort-DICOM-ZIP testi başarısız`); process.exit(1); }
  console.log("Tüm kohort DICOM ZIP testleri geçti.");
}

void main();
