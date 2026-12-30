/**
 * De-identification üçleme taramaları (w-deid): serbest metinde bilinen
 * kimlik değeri taraması + köşe yazısı şüphesi (triage — tespit değildir).
 * Sentetik kesitler mekanizmayı doğrular; gerçek burned-in korpus yoktur.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { deidIdentityWarnings, deidSummary } from "../src/lib/dicomDeid";
import { sampledSliceIndices, scanCornersForBurnedIn } from "../src/lib/burnedIn";

let failed = 0;
const ok = (cond: boolean, msg: string) => {
  if (cond) console.log(`PASS ${msg}`);
  else { failed++; console.error(`FAIL ${msg}`); }
};

// ── kimlik değeri taraması ──
const src = {
  patientName: "YILMAZ^AYSE",
  patientId: "12345678",
  tags: [{ tag: "0008,0050", name: "AccessionNumber", value: "ACC-99887" }],
};
const clean = deidIdentityWarnings(src, { studyDescription: "TORAKS BT", bodyPart: "CHEST", protocolName: "standart" });
ok(clean.length === 0, "temiz metinlerde uyarı yok");

const byId = deidIdentityWarnings(src, { studyDescription: "kontrol 12345678 için" });
ok(byId.length === 1 && byId[0]!.includes("Çalışma açıklaması") && byId[0]!.includes("kimlik numarası"), "kimlik numarası metinde yakalanır");
ok(!byId[0]!.includes("12345678"), "uyarı kimlik değerinin kendisini yazmaz");

const byName = deidIdentityWarnings(src, { protocolName: "Ayşe Yılmaz çekimi" });
ok(byName.length === 1 && byName[0]!.includes("hasta adı parçası"), "ad parçası (PN biçimi çözülür) yakalanır");
ok(!byName[0]!.toLocaleLowerCase("tr").includes("yılmaz"), "uyarıda hasta adı görünmez");

const byAcc = deidIdentityWarnings(src, { studyDescription: "ACC-99887 dosyası" });
ok(byAcc.length === 1 && byAcc[0]!.includes("erişim numarası"), "erişim numarası etiketten alınıp yakalanır");

const shortTok = deidIdentityWarnings({ patientName: "AL^VELI", patientId: "" }, { studyDescription: "ALT KARIN US" });
ok(shortTok.length === 0, "kısa ad parçası (AL) sıradan sözcükte yanlış alarm vermez");
const longTok = deidIdentityWarnings({ patientName: "AL^MEHMET", patientId: "" }, { studyDescription: "mehmet kontrolü" });
ok(longTok.length === 1, "yeterince uzun ad parçası yakalanır");

const tr = deidIdentityWarnings({ patientName: "İPEK^SU", patientId: "" }, { studyDescription: "ipek su çekimi" });
ok(tr.length === 1, "Türkçe İ/i dönüşümü eşleşir");

ok(deidIdentityWarnings({}, { studyDescription: "12345678" }).length === 0, "kaynak kimlik yoksa tarama sessiz (uydurma yok)");
ok(deidIdentityWarnings(src, {}).length === 0, "boş metinlerde uyarı yok");

// ── köşe yazısı şüphesi ──
const W = 200, H = 200;
const blank = () => new Int16Array(W * H);
const withRects = (rects: [number, number, number, number][], v: number) => {
  const s = blank();
  for (const [x0, y0, x1, y1] of rects) for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) s[y * W + x] = v;
  return s;
};
// sol-üst köşe bloğu: 50×24; 'yazı' benzeri küçük parlak bloklar
const textTopLeft = withRects([[2, 2, 9, 6], [13, 2, 22, 6], [26, 2, 33, 6], [2, 10, 18, 14], [22, 10, 40, 14]], 1000);
const r1 = scanCornersForBurnedIn([textTopLeft], W, H);
ok(r1.suspect && r1.corners.some((c) => c.corner === "sol-ust" && c.sliceIndex === 0 && c.tailSign === "+"), "koyu zeminde parlak yazı işaretleri üçlenir (sol-üst)");

const r2 = scanCornersForBurnedIn([blank()], W, H);
ok(!r2.suspect && r2.sampledSlices.join() === "0", "düz siyah kesitte şüphe yok (tarama yine de koşar)");

const gradient = new Int16Array(W * H);
for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) gradient[y * W + x] = x;
const r3 = scanCornersForBurnedIn([gradient], W, H);
ok(!r3.suspect, "yumuşak gradyan köşe (anatomi benzeri) üçlenmez — susulur");

const whiteBox = blank();
for (let y = 0; y < 24; y++) for (let x = 150; x < 200; x++) whiteBox[y * W + x] = 500;
const r4 = scanCornersForBurnedIn([whiteBox], W, H);
ok(!r4.suspect, "düz açık kutu (yazısız) üçlenmez");

const whiteBoxText = Int16Array.from(whiteBox);
for (const [x0, x1] of [[155, 163], [168, 180], [185, 195]] as const) for (let y = 4; y < 9; y++) for (let x = x0; x < x1; x++) whiteBoxText[y * W + x] = 0;
const r5 = scanCornersForBurnedIn([whiteBoxText], W, H);
ok(r5.suspect && r5.corners.some((c) => c.corner === "sag-ust" && c.tailSign === "-"), "açık kutuda koyu yazı işaretleri üçlenir (sağ-üst, −)");

const midText = withRects([[90, 90, 110, 110]], 1000);
ok(!scanCornersForBurnedIn([midText], W, H).suspect, "ortadaki işaret köşe sayılmaz");

const small = scanCornersForBurnedIn([new Int16Array(32 * 32)], 32, 32);
ok(!small.suspect && small.sampledSlices.length === 0 && small.note.includes("küçük"), "küçük görüntüde tarama yapılmaz ve söylenir");

// örnekleme: ilk/orta/son
ok(sampledSliceIndices(5).join() === "0,2,4" && sampledSliceIndices(1).join() === "0" && sampledSliceIndices(0).length === 0, "kesit örneklemi ilk/orta/son");
const five = [blank(), blank(), textTopLeft, blank(), blank()];
const r6 = scanCornersForBurnedIn(five, W, H);
ok(r6.suspect && r6.corners.every((c) => c.sliceIndex === 2), "şüphe yalnız örüntülü kesitte raporlanır");
ok(!scanCornersForBurnedIn([blank(), textTopLeft, blank(), blank(), blank()], W, H).suspect, "örneklem dışı kesitteki işaret görülmez (sınır belgeli)");

// ── kaynak sözleşmeleri ──
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (p: string) => readFileSync(path.join(root, p), "utf8");
ok(read("src/components/ExportMenu.tsx").includes("scanCornersForBurnedIn"), "ExportMenu köşe üçlemesini koşar");
ok(read("src/components/ExportMenu.tsx").includes("deidIdentityWarnings"), "ExportMenu kimlik değeri taramasını gösterir");
ok(read("docs/VERI_SAHIBI_BASVURUSU.md").includes("üçleme"), "prosedür üçlemeyi anlatır");
ok(deidSummary().includes("köşe yazısı üçlemesi"), "özet köşe üçlemesini söyler");

if (failed) { console.error(`${failed} deid-scan testi başarısız`); process.exit(1); }
console.log("Tüm deid-scan (kimlik değeri + köşe üçlemesi) testleri geçti.");
