/**
 * c-sr-tid1500 — SR içerik ağacının **yapısal** doğrulaması.
 *
 * ## Neden bu test var
 *
 * `tests/sr1500.test.ts` belgeyi `dicom-parser` ile açıyor ama içerik ağacını
 * **ayrıştırmıyor**: kodların/izleme kimliklerinin baytlarda geçip geçmediğine
 * düz metin olarak bakıyordu. Bu yüzden gerçek bir yapı kusuru görünmedi:
 *
 * > `measurementGroupItem` tüm içerik öğelerini `item(...)` ile **tek bir
 * > item'a düzleştiriyordu** — bir ölçüm grubunda **5 adet (0040,A010)** ve
 * > **5 adet (0040,A040)** yinelenen attribute olarak yazılıyordu.
 *
 * DICOM PS3.3 C.17.3.2: `ContentSequence (0040,A730)` item'lardan oluşur; her
 * item bir içerik öğesidir, **ConceptName (0040,A043) ilk attribute**'tur ve
 * aynı item'da aynı etiket **iki kez olamaz**.
 *
 * Test edilen iddialar:
 *  1. Gerçek TID 1500 belgesi **yapısal sorun içermez**.
 *  2. Her içerik öğesi ayrı item'dır (kapsayıcı + ölçüm grupları + içerik).
 *  3. Her item'da ConceptName **ilk** attribute'tur.
 *  4. **Kusurlu belge yakalanır** — bu, doğrulayıcının gerçekten çalıştığının
 *     kanıtıdır (aksi hâlde «0 sorun» anlamsızdır).
 *  5. Uzun-VR listesi yazıcıyla (`dicomWrite.ts`) **tutarlıdır**; okuyucu kendi
 *     kusuruyla belgeyi yanlış yerde bırakamaz.
 *
 * Dürüst sınır: bu bir **tam DICOM doğrulayıcı değildir** (IOP/Module
 * zorunlulukları, VR uzunluk kuralları, karakter setleri denetlenmez). Yalnız
 * SR içerik ağacının yapısal kurallarını sınar; izleyicide (dcm4che/Weasis)
 * açılıp açılmadığını **kanıtlamaz**.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { buildMeasurementReportSr, QUANTITY, atikCode, type Measurement } from "../src/lib/sr1500";
import { walkSrTree, treeIssueLines } from "../src/lib/srTree";

let passed = 0;
const fails: string[] = [];
const ok = (c: boolean, msg: string) => { if (c) passed++; else fails.push(msg); };

const enc = new TextEncoder();
const pad = (b: Uint8Array) => (b.length % 2 ? new Uint8Array([...b, 0x20]) : b);
/** Minimal Explicit-VR LE yazıcı; uzun-VR listesi `dicomWrite.ts` ile aynı. */
const el = (g: number, e: number, vr: string, val: string) => {
  const v = pad(enc.encode(val));
  const long = ["OB", "OW", "OF", "SQ", "UT", "UN"].includes(vr);
  const h = new Uint8Array(long ? 12 : 8);
  const dv = new DataView(h.buffer);
  dv.setUint16(0, g, true); dv.setUint16(2, e, true);
  h[4] = vr.charCodeAt(0); h[5] = vr.charCodeAt(1);
  if (long) dv.setUint32(8, v.length, true); else dv.setUint16(6, v.length, true);
  return new Uint8Array([...h, ...v]);
};
const item = (parts: Uint8Array[]) => {
  const body = new Uint8Array(parts.flatMap((x) => [...x]));
  const h = new Uint8Array(8);
  const dv = new DataView(h.buffer);
  dv.setUint16(0, 0xfffe, true); dv.setUint16(2, 0xe000, true); dv.setUint32(4, body.length, true);
  return new Uint8Array([...h, ...body]);
};
const sq = (g: number, e: number, items: Uint8Array[]) => {
  const body = new Uint8Array(items.flatMap((x) => [...x]));
  const h = new Uint8Array(12);
  const dv = new DataView(h.buffer);
  dv.setUint16(0, g, true); dv.setUint16(2, e, true);
  h[4] = 0x53; h[5] = 0x51; dv.setUint32(8, body.length, true);
  return new Uint8Array([...h, ...body]);
};

// ── 1. Gerçek belge ─────────────────────────────────────────────────────────
const ms: Measurement[] = [
  {
    trackingId: "NOD-1", value: 12.5, unit: "mm", quantity: QUANTITY.length,
    finding: atikCode("NODULE", "Nodül"),
    site: { value: "SCT39607008", scheme: "SCT", meaning: "Akciğer" },
    image: { seriesUid: "1.2.3", sopClassUid: "1.2.840.10008.5.1.4.1.1.2", sopUid: "1.2.3.9" },
  },
  { trackingId: "VOL-1", value: 210, unit: "mm3", quantity: QUANTITY.volume, finding: atikCode("NODULE", "Nodül") },
  { trackingId: "HU-1", value: -45.25, unit: "hu", quantity: QUANTITY.mean, finding: atikCode("DENSITY", "Dansite") },
];
const sr = buildMeasurementReportSr({
  patientName: "Yılmaz^Ayşe", patientId: "TR-123", patientSex: "K",
  studyUid: "1.2.840.113619.2.9.9", studyDate: "2026-11-20", institution: "TEST",
  measurements: ms,
});
const tree = walkSrTree(sr);

ok(tree.issues.length === 0, `gerçek belgede yapısal sorun yok (${treeIssueLines(tree).join(" | ")})`);
ok(tree.elements.length > 50, `ağaç gerçekten yüründü (${tree.elements.length} eleman)`);
ok(tree.items >= 30, `içerik öğeleri ayrı item'lar (${tree.items} item)`);
ok(tree.containers >= 3, `kapsayıcılar yazıldı (${tree.containers} CONTAINER)`);

// ── 2. Her item'da ConceptName ilk ──────────────────────────────────────────
{
  // Yalnız **içerik öğeleri**: içinde ConceptName (0040,A043) bulunan item'lar.
  // Kod öğeleri (0008,0100/0102/0104) de item'dır ama içerik öğesi değildir.
  const els = tree.elements;
  let checked = 0, bad = 0;
  for (let i = 0; i < els.length; i++) {
    if (els[i].tag !== "0040,a043") continue;
    let j = i - 1;
    while (j >= 0 && !els[j].isItem) j--;
    if (j < 0) continue;
    const first = els[j + 1];
    if (!first || first.isItem || first.isDelimiter) continue;
    checked++;
    if (first.tag !== "0040,a043") bad++;
  }
  ok(checked >= 10, `denetlenen içerik öğesi yeterli (${checked})`);
  ok(bad === 0, `her içerik öğesinin ilk attribute'u ConceptName (${bad} ihlal)`);
}

// ── 3. Yinelenen attribute yok (asıl kusur buydu) ───────────────────────────
ok(!tree.issues.some((i) => i.kind === "duplicate-attribute"), "hiçbir item'da yinelenen attribute yok");

// ── 4. Kusurlu belge YAKALANIR (doğrulayıcının kanıtı) ──────────────────────
{
  // Eski üreticinin kalıbı: tek item içinde 2× A010 + 2× A040, ConceptName sonda.
  const badGroup = item([
    el(0x0040, 0xa010, "CS", "HAS OBS CONTEXT"),
    el(0x0040, 0xa040, "CS", "TEXT"),
    el(0x0040, 0xa160, "UT", "NOD-1"),
    el(0x0040, 0xa040, "CS", "CODE"),
    el(0x0040, 0xa010, "CS", "CONTAINS"),
    sq(0x0040, 0xa043, [item([el(0x0008, 0x0100, "SH", "125007")])]),
  ]);
  const bad = sq(0x0040, 0xa730, [badGroup]);
  const r = walkSrTree(bad);
  ok(r.issues.some((i) => i.kind === "duplicate-attribute" && i.detail.includes("0040,a040")), "yinelenen A040 yakalanır");
  ok(r.issues.some((i) => i.kind === "duplicate-attribute" && i.detail.includes("0040,a010")), "yinelenen A010 yakalanır");
  ok(r.issues.some((i) => i.kind === "concept-name-not-first"), "ConceptName sırası ihlali yakalanır");
  ok(r.issues.length >= 3, `kusurlu belgede en az 3 sorun (${r.issues.length})`);
}

// ── 5. Boş item yakalanır ───────────────────────────────────────────────────
{
  const r = walkSrTree(sq(0x0040, 0xa730, [item([])]));
  ok(r.issues.some((i) => i.kind === "item-empty"), "boş item yakalanır");
}

// ── 6. Okuyucu ↔ yazıcı uzun-VR tutarlılığı ────────────────────────────────
{
  const writer = readFileSync(path.join(process.cwd(), "src/lib/dicomWrite.ts"), "utf8");
  const m = writer.match(/const LONG_VR = new Set\(\[([^\]]+)\]\)/);
  ok(!!m, "yazıcıda LONG_VR listesi bulunur");
  const writerVrs = (m?.[1] ?? "").split(",").map((x) => x.trim().replace(/"/g, "")).filter(Boolean);
  const reader = readFileSync(path.join(process.cwd(), "src/lib/srTree.ts"), "utf8");
  const m2 = reader.match(/const LONG_VR = new Set\(\[([^\]]+)\]\)/);
  ok(!!m2, "okuyucuda LONG_VR listesi bulunur");
  const readerVrs = (m2?.[1] ?? "").split(",").map((x) => x.trim().replace(/"/g, "")).filter(Boolean);
  ok(
    writerVrs.length === readerVrs.length && writerVrs.every((v) => readerVrs.includes(v)),
    `okuyucu ve yazıcı uzun-VR listesi aynı (yazıcı: ${writerVrs.join("/")} · okuyucu: ${readerVrs.join("/")})`,
  );
  // Düzeltilen kusur: okuyucuda fazladan VR'ler vardı → UT kısa yazılırken uzun sanılıyordu.
  ok(!readerVrs.includes("OD") && !readerVrs.includes("OL") && !readerVrs.includes("UC"), "fazladan uzun-VR yok (OD/OL/UC)");
}

// ── 7. Belge hâlâ kullanılabilir: izleme kimlikleri ve kodlar baytlarda ────
{
  const text = Buffer.from(sr).toString("latin1");
  for (const m of ms) ok(text.includes(m.trackingId), `izleme kimliği belgede: ${m.trackingId}`);
  ok(text.includes("125007"), "Measurement Group kodu (125007) belgede");
  ok(text.includes("112039") && text.includes("112040"), "izleme kimliği/UID kodları belgede");
  ok(text.includes("99ATIKVIEWER"), "özel kod şeması korunuyor");
}

console.log(`\nsr-tree: ${passed} PASS, ${fails.length} FAIL`);
if (fails.length) { for (const f of fails) console.log(`  ✗ ${f}`); process.exit(1); }
console.log("SR içerik ağacı yapısal olarak doğrulandı (tam DICOM doğrulayıcı değildir).");
